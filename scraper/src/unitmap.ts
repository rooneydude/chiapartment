import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeProjector } from "../../shared/src/geo";
import {
  convexHull,
  facingBearingDeg,
  facingFromNormal,
  normalizeRing,
  pointInRing,
  ringCentroid,
  type Vec2,
} from "../../shared/src/placement";
import type { BuildingConfig, Facing, UnitMapSidecar, UnitPositionEntry } from "../../shared/src/types";
import { fetchSightmapPayload, unitName, type SightmapPayload } from "./adapters/sightmap";
import type { AdapterContext } from "./adapters/types";
import { makeFixtureFetch } from "./fixtures";
import { httpFetch } from "./http";
import { loadConfig } from "./run";

/**
 * Where each apartment is, from the building's own floor map on SightMap.
 *
 * A SightMap feed names a GeoJSON file (data.unit_map.geojson_url) that draws
 * EVERY apartment of the building, listed or not: its outline in longitude
 * and latitude, on its floor, under a label. That gives, for each apartment:
 *
 *   - its floor. The map stacks its floors in equal storeys from the lowest
 *     one it draws, so a floor's place in the stack gives its number, also
 *     where the building names it otherwise (Exhibit's "4M" sits where a
 *     fifth floor would) and across floors with no apartments (The
 *     Sinclair's sixth);
 *   - its outer walls: the stretches of its outline that nothing else on its
 *     floor lies beyond. A wall onto the corridor has the apartments across
 *     the corridor beyond it; one onto the street has nothing. The longest
 *     stretch facing one way is where its windows are, and says which way
 *     they look.
 *
 * The map draws apartments only: no corridor, core, garage or ramp. So a
 * wall onto one of those has nothing drawn beyond it either, and would pass
 * for an outer wall. Two things tell it apart:
 *
 *   - the building stands over it. Beyond a podium apartment's wall onto
 *     the garage, the tower's floors stand over the ground; beyond a wall
 *     onto the street, nothing does. A wall with at least three floors above
 *     standing over the ground beyond it (2 to 8 m out: past a balcony, or a
 *     top floor that juts out a little) is used only when the apartment has
 *     no other outer wall. Where the building stands over only part of a
 *     wall, the rest is the wall, and its middle is the middle of that rest;
 *   - it looks across the building. When the two longest outer walls are
 *     about as long, the one on the building's edge is taken over one that
 *     looks across the outline round all its floors (an Exhibit apartment on
 *     the street, whose back wall is onto the garage).
 *
 * An exact tie goes to the first in compass order, not to the way the
 * outline happens to be drawn.
 *
 * The labels are the apartment numbers, though not always spelled as the
 * feed spells them (The Sinclair's map says "213" for the feed's "0213").
 * The feed names its listed apartments by the same ids as the map, so the
 * spelling is learned from them, and the map is written only when one
 * spelling fits every listed apartment found on it: labels that cannot be
 * matched to the feed's numbers would put apartments in the wrong place.
 *
 * Every run writes the whole map anew (data/unitmaps/<id>.json); a run that
 * cannot read it leaves the file as it was. Nothing here depends on how the
 * tower is drawn: the 3D view puts each apartment on the face of the drawn
 * tower that looks the way its wall does (shared/src/unitLayout.ts).
 */

/** Outer walls are sampled this far apart. */
const SAMPLE_M = 0.5;
/** Less outer wall than this facing one way is a corner or a sliver, not where the windows are. */
export const MIN_FRONTAGE_M = 1.5;
/** Edges shorter than this are drawing noise. */
const MIN_EDGE_M = 0.25;
/** A wall has the building standing over the ground beyond it when this many floors above do... */
export const UNDER_FLOORS_MIN = 3;
/** ...at one of these distances out from it (metres). */
const UNDER_PROBE_M = [2, 3, 4, 5, 6, 7, 8] as const;
/** Outer walls this close in length (the larger of the two) are about as long. */
const NEAR_TIE_SHARE = 0.1;
const NEAR_TIE_M = 0.5;
/** Of two such walls, the one that looks this much less far across the building is on its edge. */
const ACROSS_GAP_M = 2;

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);
const isId = (x: unknown): x is string | number =>
  (typeof x === "string" && x.trim() !== "") || (typeof x === "number" && Number.isFinite(x));

// ---------------------------------------------------------------------------
// Reading the map
// ---------------------------------------------------------------------------

/** One apartment as SightMap's map draws it. */
export interface MapUnit {
  unitId: string;
  label: string;
  floorId: string;
  /** Bottom and top of its storey, in the map's own units (3 a storey on the maps seen). */
  base: number;
  top: number;
  /** Outline, [lon, lat]; the first point is not repeated at the end. */
  ring: [number, number][];
}

/**
 * The apartments the map draws. An apartment drawn as more than one shape
 * (none of the maps seen does that) keeps its lowest. `skipped` names what
 * could not be read: no label, no usable outline, or no storey.
 */
export function readMapUnits(json: unknown): { units: MapUnit[]; skipped: string[] } {
  if (!isRecord(json) || json["type"] !== "FeatureCollection" || !Array.isArray(json["features"])) {
    throw new Error("the unit map is not a GeoJSON FeatureCollection");
  }
  const labels = new Map<string, string>();
  const shapes: { unitId: string; floorId: unknown; base: unknown; top: unknown; geometry: unknown }[] = [];
  for (const f of json["features"] as unknown[]) {
    if (!isRecord(f) || !isRecord(f["properties"])) continue;
    const p = f["properties"];
    if (!isId(p["unit_id"])) continue;
    const unitId = String(p["unit_id"]);
    if (p["type"] === "UnitLabel" && isId(p["unit_label"])) labels.set(unitId, String(p["unit_label"]).trim());
    if (p["type"] === "Unit") {
      shapes.push({ unitId, floorId: p["floor_id"], base: p["extrusion_base"], top: p["extrusion_height"], geometry: f["geometry"] });
    }
  }
  const byId = new Map<string, MapUnit>();
  const skipped: string[] = [];
  for (const s of shapes) {
    const label = labels.get(s.unitId);
    const ring = outerRing(s.geometry);
    if (
      label === undefined ||
      label === "" ||
      ring === null ||
      !isId(s.floorId) ||
      typeof s.base !== "number" ||
      typeof s.top !== "number" ||
      !Number.isFinite(s.base) ||
      !Number.isFinite(s.top) ||
      s.top <= s.base
    ) {
      skipped.push(label ? `#${label}` : `id ${s.unitId}`);
      continue;
    }
    const unit: MapUnit = { unitId: s.unitId, label, floorId: String(s.floorId), base: s.base, top: s.top, ring };
    const had = byId.get(s.unitId);
    if (!had || unit.base < had.base) byId.set(s.unitId, unit);
  }
  return { units: [...byId.values()], skipped };
}

/** A Polygon's outer ring, as [lon, lat] pairs without the closing point; null if it is not one. */
function outerRing(geometry: unknown): [number, number][] | null {
  if (!isRecord(geometry) || geometry["type"] !== "Polygon" || !Array.isArray(geometry["coordinates"])) return null;
  const outer = (geometry["coordinates"] as unknown[])[0];
  if (!Array.isArray(outer)) return null;
  const ring: [number, number][] = [];
  for (const pt of outer as unknown[]) {
    if (!Array.isArray(pt)) return null;
    const [lon, lat] = pt as unknown[];
    if (typeof lon !== "number" || typeof lat !== "number" || !Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    if (Math.abs(lon) > 180 || Math.abs(lat) > 90) return null;
    ring.push([lon, lat]);
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first && last && ring.length > 1 && first[0] === last[0] && first[1] === last[1]) ring.pop();
  return ring.length >= 3 ? ring : null;
}

// ---------------------------------------------------------------------------
// Floors
// ---------------------------------------------------------------------------

export interface FloorNumbering {
  floor: (u: MapUnit) => number;
  /** The building's own name for the floor, where it is not the number ("4M"). */
  floorLabel: (u: MapUnit) => string | undefined;
}

/**
 * Each apartment's floor number: the lowest numbered floor on the map plus
 * the storeys above it. Refused (a reason, not a guess) when the storeys are
 * not all one height, or the floors the building numbers do not all agree
 * with their place in the stack.
 */
export function floorNumbering(
  units: readonly MapUnit[],
  floors: readonly { id: string | number; filter_short_label?: string | null }[],
): FloorNumbering | { problem: string } {
  if (units.length === 0) return { problem: "the map draws no apartments" };
  const storey = units[0]!.top - units[0]!.base;
  if (units.some((u) => Math.abs(u.top - u.base - storey) > 1e-6)) {
    return { problem: "the map's storeys are not all one height, so its floors cannot be counted" };
  }
  const level = (u: MapUnit): number => u.base / storey;
  if (units.some((u) => Math.abs(level(u) - Math.round(level(u))) > 1e-6 || level(u) < -1e-6)) {
    return { problem: "the map's storeys do not stack evenly, so its floors cannot be counted" };
  }
  const labelOf = new Map<string, string>();
  for (const f of floors) {
    if (isId(f.id) && typeof f.filter_short_label === "string") labelOf.set(String(f.id), f.filter_short_label.trim());
  }
  let offset: number | null = null;
  const levelOfFloor = new Map<string, number>();
  for (const u of units) {
    const l = Math.round(level(u));
    const seen = levelOfFloor.get(u.floorId);
    if (seen !== undefined && seen !== l) {
      return { problem: `the map draws floor ${labelOf.get(u.floorId) ?? u.floorId} at two heights` };
    }
    levelOfFloor.set(u.floorId, l);
    const label = labelOf.get(u.floorId);
    if (label === undefined || !/^\d{1,3}$/.test(label)) continue;
    const k = Number(label) - l;
    if (offset === null) offset = k;
    else if (offset !== k) {
      return { problem: `floor ${label} is not where the map's other numbered floors put it` };
    }
  }
  if (offset === null) return { problem: "the map names no floor by number, so its floors cannot be counted" };
  const first = offset;
  if (units.some((u) => first + Math.round(level(u)) < 1)) {
    return { problem: "the map's floors would count below the first" };
  }
  return {
    floor: (u) => first + Math.round(level(u)),
    floorLabel: (u) => {
      const label = labelOf.get(u.floorId);
      return label !== undefined && label !== "" && label !== String(first + Math.round(level(u))) ? label : undefined;
    },
  };
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

/** How a map label becomes the apartment number the feed uses. */
export type LabelRule = { kind: "as-is" } | { kind: "zero-pad"; width: number };

export const describeLabelRule = (rule: LabelRule): string =>
  rule.kind === "as-is" ? "as on the map" : `zero-padded to ${rule.width} digits`;

/** The rule a unit map's `check.labels` describes (describeLabelRule read back); null for any other text. */
export function parseLabelRule(text: string): LabelRule | null {
  if (text === "as on the map") return { kind: "as-is" };
  const padded = /^zero-padded to ([1-9]\d?) digits$/.exec(text);
  return padded ? { kind: "zero-pad", width: Number(padded[1]) } : null;
}

export function applyLabelRule(rule: LabelRule, label: string): string {
  return rule.kind === "zero-pad" && /^\d+$/.test(label) && label.length < rule.width ? label.padStart(rule.width, "0") : label;
}

const sameRule = (a: LabelRule, b: LabelRule): boolean =>
  a.kind === b.kind && (a.kind === "as-is" || (b.kind === "zero-pad" && a.width === b.width));

export interface LabelRuleChoice {
  rule: LabelRule;
  /**
   * Set when the listed apartments fit more than one spelling, and those
   * spell some of the map's labels differently: those labels, the spellings
   * not used, and where the one used came from — the previous map, or the
   * one width every listed number has.
   */
  unsettled?: { labels: string[]; others: LabelRule[]; from: "previous map" | "feed width" };
}

/**
 * The spelling that turns the map's label of every listed apartment into the
 * number the feed gives it — as on the map, or zero-padded to the feed's
 * width — or null when none fits them all.
 *
 * The listings can fit both: every listed label already as long as its
 * number (The Sinclair, on a day it lists nothing below floor 10). Where the
 * two would spell some of the map's other labels differently ("905": #905 or
 * #0905), the listings cannot tell which the feed uses. The map then keeps
 * the spelling it had (`previous`, while that still fits the listings), else
 * pads to the one width every listed number has — the spelling the listings
 * point to — so that its keys do not change from one day to the next with
 * what happens to be listed. Where the spellings agree on every label, the
 * previous one is kept too: the file then says the same as before.
 */
export function learnLabelRule(
  pairs: readonly { label: string; number: string }[],
  context: { mapLabels?: readonly string[]; previous?: LabelRule | null } = {},
): LabelRuleChoice | null {
  if (pairs.length === 0) return null;
  const fits = (rule: LabelRule) => pairs.every((p) => applyLabelRule(rule, p.label) === p.number);
  const previous = context.previous && fits(context.previous) ? context.previous : null;
  const widths = new Set(pairs.map((p) => p.number.length));
  const candidates: LabelRule[] = [...(previous ? [previous] : []), { kind: "as-is" }];
  if (widths.size === 1) candidates.push({ kind: "zero-pad", width: [...widths][0]! });
  const fitting = candidates.filter((rule, i) => fits(rule) && candidates.findIndex((r) => sameRule(r, rule)) === i);
  const first = fitting[0];
  if (!first) return null;
  const labels = (context.mapLabels ?? []).filter((label) =>
    fitting.some((rule) => applyLabelRule(rule, label) !== applyLabelRule(first, label)),
  );
  if (labels.length === 0) return { rule: first };
  // With no previous spelling, only "as on the map" and the feed's width are left.
  const rule = previous ?? fitting.find((r) => r.kind === "zero-pad") ?? first;
  const others = fitting.filter((r) => !sameRule(r, rule));
  return { rule, unsettled: { labels, others, from: previous ? "previous map" : "feed width" } };
}

/**
 * What a unit map says when the listings did not settle the spelling of its
 * labels (LabelRuleChoice.unsettled): which labels, and how they are spelled.
 */
export function describeUnsettled(choice: LabelRuleChoice, listed: number): string | null {
  if (!choice.unsettled) return null;
  const { labels, others, from } = choice.unsettled;
  const example = labels[0]!;
  const spellings = [choice.rule, ...others].map((r) => `#${applyLabelRule(r, example)}`).join(" or ");
  return (
    `None of the ${listed} listed apartment${listed === 1 ? "" : "s"} shows how the feed writes ` +
    `${labels.length} of the map's labels, such as “${example}” (${spellings}): ` +
    (from === "previous map"
      ? `they are spelled as the previous map spelled them, ${describeLabelRule(choice.rule)}.`
      : `they are ${describeLabelRule(choice.rule)}, the length of every number the feed lists.`)
  );
}

// ---------------------------------------------------------------------------
// Outer walls
// ---------------------------------------------------------------------------

/** Does a ray from `o` along `d` cross any edge of `ring`? */
function rayHits(o: Vec2, d: Vec2, ring: readonly Vec2[]): boolean {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const den = d[0] * ey - d[1] * ex;
    if (Math.abs(den) < 1e-12) continue;
    const ax = a[0] - o[0];
    const ay = a[1] - o[1];
    const t = (ax * ey - ay * ex) / den;
    const u = (ax * d[1] - ay * d[0]) / den;
    if (t > 1e-9 && u >= 0 && u <= 1) return true;
  }
  return false;
}

/** Where a ray from `o` along `d` leaves the convex ring `hull`: 0 when `o` is not inside it. */
function distanceAcross(o: Vec2, d: Vec2, hull: readonly Vec2[]): number {
  if (hull.length < 3 || !pointInRing(o, [...hull])) return 0;
  let out = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const den = d[0] * ey - d[1] * ex;
    if (Math.abs(den) < 1e-12) continue;
    const ax = a[0] - o[0];
    const ay = a[1] - o[1];
    const t = (ax * ey - ay * ex) / den;
    const u = (ax * d[1] - ay * d[0]) / den;
    if (t > 0 && u >= 0 && u <= 1) out = Math.max(out, t);
  }
  return out;
}

/** An apartment outline with its bounding box, for quick inside tests. */
export interface PlanShape {
  ring: Vec2[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function planShape(ring: readonly Vec2[]): PlanShape {
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  return { ring: [...ring], minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

const insideShape = (q: Vec2, s: PlanShape): boolean =>
  q[0] >= s.minX && q[0] <= s.maxX && q[1] >= s.minY && q[1] <= s.maxY && pointInRing(q, s.ring);

/** The rest of the building, as seen from one apartment's floor. */
export interface Surroundings {
  /** The apartments drawn on each floor above it, one list per floor. */
  above: readonly (readonly PlanShape[])[];
  /** The convex outline round every apartment on every floor. */
  hull: readonly Vec2[];
}

/** Do at least `UNDER_FLOORS_MIN` floors above stand over the ground somewhere 2 to 8 m beyond `p` along `n`? */
function underFloorsAbove(p: Vec2, n: Vec2, above: Surroundings["above"]): boolean {
  if (above.length < UNDER_FLOORS_MIN) return false;
  for (const d of UNDER_PROBE_M) {
    const q: Vec2 = [p[0] + n[0] * d, p[1] + n[1] * d];
    let over = 0;
    for (const floor of above) {
      if (floor.some((s) => insideShape(q, s)) && ++over >= UNDER_FLOORS_MIN) return true;
    }
  }
  return false;
}

export interface Frontage {
  facing: Facing;
  /** Middle of the outer wall that faces that way (plan metres). */
  midpoint: Vec2;
  lengthM: number;
  /**
   * Why the apartment's longest outer wall was not the one taken: the
   * building stands over the ground beyond it ("under"), or it nearly ties
   * with one on the building's edge and looks across the building ("across").
   */
  passedOver?: "under" | "across";
}

/** Outer wall facing one way: its length, the sum of its samples' points, and how far they look across the building. */
interface WallSum {
  length: number;
  x: number;
  y: number;
  across: number;
}
const emptySum = (): WallSum => ({ length: 0, x: 0, y: 0, across: 0 });

/**
 * The apartment's longest outer wall facing one way: its outline, sampled
 * every half metre, where a ray straight out meets nothing else on its
 * floor. Null when no way it faces has `MIN_FRONTAGE_M` of such wall.
 *
 * Given the rest of the building, a wall that the floors above stand over
 * (a garage, ramp or core beyond it) is taken only when the apartment has
 * no other, and of two walls about as long the one on the building's edge
 * is taken (see the top of this file). `unit`, `others` and the
 * surroundings are in plan metres.
 */
export function outerFrontage(
  unit: readonly Vec2[],
  others: readonly (readonly Vec2[])[],
  surroundings?: Surroundings,
): Frontage | null {
  const ring = normalizeRing([...unit]);
  const all = new Map<Facing, WallSum>();
  const open = new Map<Facing, WallSum>();
  const add = (sums: Map<Facing, WallSum>, facing: Facing, p: Vec2, length: number, across: number) => {
    const sum = sums.get(facing) ?? emptySum();
    sum.length += length;
    sum.x += p[0] * length;
    sum.y += p[1] * length;
    sum.across += across * length;
    sums.set(facing, sum);
  };
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < MIN_EDGE_M) continue;
    // Counter-clockwise ring: outward is to the right of a → b.
    const n: Vec2 = [(b[1] - a[1]) / length, -(b[0] - a[0]) / length];
    const facing = facingFromNormal(n);
    const k = Math.max(1, Math.round(length / SAMPLE_M));
    for (let s = 0; s < k; s++) {
      const t = (s + 0.5) / k;
      const p: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      // A hair outside, so that a neighbour's shared wall counts as beyond.
      const from: Vec2 = [p[0] + n[0] * 0.05, p[1] + n[1] * 0.05];
      if (others.some((o) => rayHits(from, n, o))) continue;
      const across = surroundings ? distanceAcross(from, n, surroundings.hull) : 0;
      add(all, facing, p, length / k, across);
      if (!surroundings || !underFloorsAbove(p, n, surroundings.above)) add(open, facing, p, length / k, across);
    }
  }
  const longest = (sums: Map<Facing, WallSum>, edgeFirst: boolean): [Facing, WallSum] | null => {
    const ranked = [...sums]
      .filter(([, sum]) => sum.length >= MIN_FRONTAGE_M)
      .sort(([fa, a], [fb, b]) => b.length - a.length || facingBearingDeg(fa) - facingBearingDeg(fb));
    const lead = ranked[0];
    if (!lead || !edgeFirst) return lead ?? null;
    const acrossOf = ([, sum]: [Facing, WallSum]) => sum.across / sum.length;
    const edge = ranked
      .filter(([, sum]) => lead[1].length - sum.length <= Math.max(NEAR_TIE_M, NEAR_TIE_SHARE * lead[1].length))
      .reduce((best, c) => (acrossOf(c) < acrossOf(best) ? c : best));
    return acrossOf(lead) - acrossOf(edge) > ACROSS_GAP_M ? edge : lead;
  };
  const chosen = longest(open, true) ?? longest(all, true);
  if (!chosen) return null;
  const [facing, sum] = chosen;
  const frontage: Frontage = { facing, midpoint: [sum.x / sum.length, sum.y / sum.length], lengthM: sum.length };
  const plain = longest(all, false)![0];
  if (facing !== plain) frontage.passedOver = longest(open, false)?.[0] === facing ? "under" : "across";
  return frontage;
}

// ---------------------------------------------------------------------------
// The whole map
// ---------------------------------------------------------------------------

const round7 = (v: number): number => Math.round(v * 1e7) / 1e7;

export type UnitMapResult = { sidecar: UnitMapSidecar; log: string[] } | { problem: string; log: string[] };

/** The unit map of one building, from its feed and its GeoJSON map — or why there is none. */
export function buildUnitMap(args: {
  building: Pick<BuildingConfig, "id" | "lat" | "lon">;
  payload: SightmapPayload;
  geojson: unknown;
  geojsonUrl: string;
  capturedAt: string;
  /** The spelling of labels the building's previous unit map used, if there is one. */
  previous?: LabelRule | null;
}): UnitMapResult {
  const log: string[] = [];
  const data = args.payload?.data;
  if (!data || !Array.isArray(data.units) || !Array.isArray(data.floors)) {
    return { problem: "the SightMap API answered without its units and floors", log };
  }
  const { units, skipped } = readMapUnits(args.geojson);
  if (skipped.length > 0) {
    log.push(`the map draws ${skipped.length} apartment shape(s) with no label, outline or storey: ${skipped.slice(0, 8).join(", ")}`);
  }
  const numbering = floorNumbering(units, data.floors);
  if ("problem" in numbering) return { problem: numbering.problem, log };

  // The listed apartments, found on the map by the ids both use.
  const onMap = new Map(units.map((u) => [u.unitId, u]));
  const pairs: { label: string; number: string }[] = [];
  const listedNotOnMap: string[] = [];
  for (const listed of data.units) {
    const number = unitName(listed);
    if (!number) continue;
    const drawn = onMap.get(String(listed.id));
    if (drawn) pairs.push({ label: drawn.label, number });
    else listedNotOnMap.push(number);
  }
  if (pairs.length === 0) {
    return { problem: "no apartment listed today is on the map, so its labels cannot be checked against the feed's apartment numbers", log };
  }
  const choice = learnLabelRule(pairs, { mapLabels: units.map((u) => u.label), previous: args.previous ?? null });
  if (choice === null) {
    const odd = pairs
      .filter((p) => p.label !== p.number)
      .slice(0, 4)
      .map((p) => `“${p.label}” for #${p.number}`);
    return { problem: `the map's labels do not match the feed's apartment numbers in one consistent way (${odd.join(", ")})`, log };
  }
  const { rule } = choice;
  const undecided = describeUnsettled(choice, pairs.length);

  const keyOf = new Map<MapUnit, string>();
  const taken = new Set<string>();
  for (const u of units) {
    const key = applyLabelRule(rule, u.label);
    if (taken.has(key)) return { problem: `two apartments on the map would both be #${key}`, log };
    taken.add(key);
    keyOf.set(u, key);
  }

  // Plan metres around the building's address, written back as lon/lat.
  const projector = makeProjector({ lat: args.building.lat, lon: args.building.lon });
  const plan = new Map<MapUnit, Vec2[]>(
    units.map((u) => [u, normalizeRing(u.ring.map(([lon, lat]): Vec2 => projector.toLocal(lon, lat)))]),
  );
  const onFloor = new Map<number, MapUnit[]>();
  for (const u of units) {
    const f = numbering.floor(u);
    onFloor.set(f, [...(onFloor.get(f) ?? []), u]);
  }
  const shapesOnFloor = new Map([...onFloor].map(([f, here]) => [f, here.map((u) => planShape(plan.get(u)!))]));
  const hull = convexHull([...plan.values()].flat());
  const entries: [string, UnitPositionEntry][] = [];
  let withoutOuterWall = 0;
  const passedOver = { under: [] as string[], across: [] as string[] };
  for (const [floor, here] of onFloor) {
    const surroundings: Surroundings = {
      above: [...shapesOnFloor].filter(([f]) => f > floor).map(([, shapes]) => shapes),
      hull,
    };
    for (const u of here) {
      const ring = plan.get(u)!;
      const frontage = outerFrontage(
        ring,
        here.filter((o) => o !== u).map((o) => plan.get(o)!),
        surroundings,
      );
      if (!frontage) withoutOuterWall += 1;
      if (frontage?.passedOver) passedOver[frontage.passedOver].push(keyOf.get(u)!);
      const [lon, lat] = projector.fromLocal(...(frontage ? frontage.midpoint : ringCentroid(ring)));
      const floorLabel = numbering.floorLabel(u);
      entries.push([
        keyOf.get(u)!,
        {
          lon: round7(lon),
          lat: round7(lat),
          ...(frontage ? { facing: frontage.facing } : {}),
          floor,
          ...(floorLabel ? { floorLabel } : {}),
        },
      ]);
    }
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  log.push(
    `unit map: ${entries.length} apartments on ${onFloor.size} floors; labels ${describeLabelRule(rule)} ` +
      `(${pairs.length} listed apartment${pairs.length === 1 ? "" : "s"} checked)` +
      (withoutOuterWall > 0 ? `; ${withoutOuterWall} with no outer wall on the map` : ""),
  );
  if (undecided) log.push(undecided);
  const some = (keys: string[]) => {
    const sorted = [...keys].sort();
    return `${sorted.slice(0, 8).map((k) => `#${k}`).join(", ")}${sorted.length > 8 ? ", …" : ""}`;
  };
  if (passedOver.under.length > 0) {
    log.push(
      `${passedOver.under.length} apartment(s) marked on another wall than their longest outer one, which the floors above stand over (a garage, ramp or core beyond it): ${some(passedOver.under)}`,
    );
  }
  if (passedOver.across.length > 0) {
    log.push(
      `${passedOver.across.length} apartment(s) with two outer walls about as long marked on the one at the building's edge: ${some(passedOver.across)}`,
    );
  }
  if (listedNotOnMap.length > 0) log.push(`listed but not on the map: ${listedNotOnMap.map((n) => `#${n}`).join(", ")}`);
  return {
    sidecar: {
      schemaVersion: 2,
      buildingId: args.building.id,
      source: { sightmapId: String(data.id), geojsonUrl: args.geojsonUrl, capturedAt: args.capturedAt },
      check: {
        labels: describeLabelRule(rule),
        ...(undecided ? { undecided } : {}),
        listedOnMap: pairs.length,
        listedNotOnMap,
      },
      units: Object.fromEntries(entries),
    },
    log,
  };
}

// ---------------------------------------------------------------------------
// Generator
// ---------------------------------------------------------------------------

/** The GeoJSON map's address, from the feed: on SightMap's own servers, or an error. */
export function geojsonUrlOf(payload: SightmapPayload): string {
  const raw = (payload?.data?.unit_map as { geojson_url?: unknown } | undefined)?.geojson_url;
  if (typeof raw !== "string" || raw === "") throw new Error("the feed names no GeoJSON unit map");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("the feed's unit map address is not a URL");
  }
  if (url.protocol !== "https:" || !(url.hostname === "sightmap.com" || url.hostname.endsWith(".sightmap.com"))) {
    throw new Error(`the feed's unit map is not on SightMap's own servers (${url.hostname})`);
  }
  return url.toString();
}

/**
 * The spelling of labels the building's unit map on disk used (its
 * `check.labels`), or null: no file, one that cannot be read, or one for
 * another building.
 */
export function previousLabelRule(path: string, buildingId: string): LabelRule | null {
  if (!existsSync(path)) return null;
  try {
    const old: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isRecord(old) || old["buildingId"] !== buildingId) return null;
    const check = old["check"];
    return isRecord(check) && typeof check["labels"] === "string" ? parseLabelRule(check["labels"]) : null;
  } catch {
    return null;
  }
}

async function generateForBuilding(
  root: string,
  building: BuildingConfig,
  opts: { fixtures: boolean; now: () => Date },
): Promise<void> {
  const ctx: AdapterContext = {
    fetch: opts.fixtures ? makeFixtureFetch(join(root, "scraper", "fixtures", building.id)) : httpFetch,
    log: (msg) => console.log(`  [${building.id}] ${msg}`),
  };
  const payload = await fetchSightmapPayload(building, ctx);
  const geojsonUrl = geojsonUrlOf(payload);
  const res = await ctx.fetch(geojsonUrl);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching the unit map`);
  const geojson: unknown = await res.json();
  const outPath = join(root, "data", "unitmaps", `${building.id}.json`);
  const result = buildUnitMap({
    building,
    payload,
    geojson,
    geojsonUrl,
    capturedAt: opts.now().toISOString(),
    previous: previousLabelRule(outPath, building.id),
  });
  for (const line of result.log) ctx.log(line);
  if ("problem" in result) throw new Error(result.problem);
  mkdirSync(join(root, "data", "unitmaps"), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(result.sidecar, null, 2)}\n`);
  ctx.log(`wrote ${outPath}`);
}

/**
 * Write the unit map of every SightMap building (or of those named). One that
 * cannot be read keeps its file as it was and the others are still written;
 * the command then ends in an error that names it.
 */
export async function generateUnitmaps(
  root: string,
  opts: { fixtures: boolean; buildings: string[] | null; now?: () => Date },
): Promise<void> {
  const config = loadConfig(root);
  const targets = config.buildings.filter(
    (b) => b.adapter === "sightmap" && (opts.buildings === null || opts.buildings.includes(b.id)),
  );
  if (targets.length === 0) {
    console.log("No sightmap-adapter buildings matched; nothing to do.");
    return;
  }
  const failed: string[] = [];
  for (const building of targets) {
    console.log(`Unit map for ${building.name}...`);
    try {
      await generateForBuilding(root, building, { fixtures: opts.fixtures, now: opts.now ?? (() => new Date()) });
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      console.log(`  [${building.id}] unit map not updated: ${why}`);
      failed.push(`${building.name} (${why})`);
    }
  }
  if (failed.length > 0) {
    throw new Error(`unit map not updated for ${failed.join("; ")}: its file is left as it was`);
  }
}

import { floorName, parseUnitNumber, stackFromPlan } from "./parse";
import {
  EYE_HEIGHT_M,
  FACING_VECTORS,
  MARKER_INSET_M,
  facadePoint,
  facingFromNormal,
  normalizeRing,
  type UnitPlacement,
  type Vec2,
} from "./placement";
import type { BuildingGeometry, Facing, UnitMapping } from "./types";

/**
 * Where every listed unit goes on a tower, for the 3D scene — and how sure
 * we are of it. Positions stay honest; a listing gets one of four marks:
 *
 *   plate    one floor on one face — exact (from the building's floor map,
 *            data/unitmaps) or approximate (from its hand-made stack table);
 *   belt     the floor is known but the side is not: a band around that floor;
 *   riser    the stack is known but the floor is not (Stead 220 lists
 *            floor-plan stacks, not apartments): a strip up one face;
 *   unplaced nothing to go on — the listing is counted, never drawn somewhere
 *            invented.
 *
 * Pure plan geometry in metres (x east, y north); no three.js.
 */

/** Mark width by size bucket (studio, 1, 2, 3+ beds): a glyph, not real frontage. */
export const BED_WIDTH_M = [5, 7, 10, 13] as const;
/** Footprint edges shorter than this are notches, not facades. */
export const MIN_FACADE_EDGE_M = 6;
/** A floor-map point this close to the tower's drawn outline (or inside it) is in the tower… */
export const IN_TOWER_M = 1.5;
/** …and this close to the base's, in the base: OpenStreetMap's outlines are drawn less exactly than the floor maps. */
export const IN_BASE_M = 3;
/** A face within this angle of the way an apartment's wall looks is the side it is on. */
const SAME_SIDE_COS = Math.cos((67.5 * Math.PI) / 180);
/** An apartment's wall further than this behind the face drawn for it is named on its label. */
export const NOTED_SETBACK_M = 3;
/** A floor may reach this far above the top of the base drawn for it (rounding, and OpenStreetMap's heights). */
const BASE_TOP_SLACK_M = 0.5;
const RISER_WIDTH_M = 3;
const MIN_GAP_M = 1;
const MIN_WIDTH_M = 3;

export type MarkKind = "plate" | "belt" | "riser" | "unplaced";

/** The minimum a listing needs to be placed (units and also-listed rows alike). */
export interface LayoutListing {
  unitNumber: string | null;
  floorplanName: string;
  /** null when the site publishes no bed count. */
  beds: number | null;
}

/** An apartment's place on the building's own floor map (data/unitmaps), in plan metres. */
export interface ExactPosition {
  /** The middle of the outer wall its windows are on (see UnitPositionEntry) — or of the apartment, when the map gives it none. */
  point: Vec2;
  /** Which way that wall faces; null when the map gives it no outer wall. */
  facing: Facing | null;
  /** Its floor, from the map. */
  floor: number;
  /** The building's own name for that floor, where it is not the number ("4M"). */
  floorLabel?: string;
}

export interface UnitMark {
  /** Same identity as `listingKey` ("u:<unit>" or "fp:<beds>:<plan>"). */
  key: string;
  unitNumber: string | null;
  kind: MarkKind;
  confidence: UnitPlacement["confidence"];
  floor: number | null;
  /** Vertical extent in metres above ground. */
  zMin: number | null;
  zMax: number | null;
  facing: Facing | null;
  /** Unit outward normal of the face the mark sits on. */
  normal: Vec2 | null;
  /** Mark centre on the facade line. */
  center: Vec2 | null;
  /** Unit vector along the facade. */
  tangent: Vec2 | null;
  widthM: number;
  /** exact only: how far behind the face drawn for it the apartment's wall is (negative: in front of it). */
  setbackM?: number;
  /** exact only: on the tower, or on the base the tower stands on (an apartment in Exhibit's low east wing). */
  part?: "tower" | "base";
  /** The building's own name for the floor, where it is not the number ("4M"). */
  floorLabel?: string;
  /** belt only: [index, count] among the floor-only listings sharing the floor. */
  beltSlot?: [number, number];
  /** Why the listing is not on a face — for tooltips and the legend. */
  note?: string;
}

interface Edge {
  a: Vec2;
  b: Vec2;
  length: number;
  /** Unit outward normal (ring is CCW). */
  normal: Vec2;
}

function edgesOf(ring: Vec2[]): Edge[] {
  const r = normalizeRing(ring);
  const out: Edge[] = [];
  for (let i = 0; i < r.length; i++) {
    const a = r[i]!;
    const b = r[(i + 1) % r.length]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const length = Math.hypot(dx, dy);
    if (length < 1e-9) continue;
    // `|| 0` normalizes -0 to 0.
    out.push({ a, b, length, normal: [dy / length || 0, -dx / length || 0] });
  }
  return out;
}

/** Closest point of an edge to `p`, as distance along the edge and distance from it. */
function projectOnEdge(e: Edge, p: Vec2): { along: number; point: Vec2; distance: number } {
  const dx = e.b[0] - e.a[0];
  const dy = e.b[1] - e.a[1];
  const t = Math.max(
    0,
    Math.min(1, ((p[0] - e.a[0]) * dx + (p[1] - e.a[1]) * dy) / (e.length * e.length)),
  );
  const point: Vec2 = [e.a[0] + dx * t, e.a[1] + dy * t];
  return { along: t * e.length, point, distance: Math.hypot(p[0] - point[0], p[1] - point[1]) };
}

export interface FacadeHit {
  facing: Facing;
  normal: Vec2;
  /** Nearest point on the facade line. */
  point: Vec2;
  distanceM: number;
  edgeLengthM: number;
}

/** The facade (an edge of at least `minEdgeM`) nearest to a plan point; null if there is none. */
export function nearestFacade(
  ring: Vec2[],
  p: Vec2,
  minEdgeM: number = MIN_FACADE_EDGE_M,
): FacadeHit | null {
  let best: FacadeHit | null = null;
  for (const e of edgesOf(ring)) {
    if (e.length < minEdgeM) continue;
    const hit = projectOnEdge(e, p);
    if (best === null || hit.distance < best.distanceM) {
      best = {
        facing: facingFromNormal(e.normal),
        normal: e.normal,
        point: hit.point,
        distanceM: hit.distance,
        edgeLengthM: e.length,
      };
    }
  }
  return best;
}

/** Total facade length per 8-way facing (edges of at least `minEdgeM`). */
export function ringFacades(
  ring: Vec2[],
  minEdgeM: number = MIN_FACADE_EDGE_M,
): { facing: Facing; lengthM: number }[] {
  const byFacing = new Map<Facing, number>();
  for (const e of edgesOf(ring)) {
    if (e.length < minEdgeM) continue;
    const facing = facingFromNormal(e.normal);
    byFacing.set(facing, (byFacing.get(facing) ?? 0) + e.length);
  }
  return [...byFacing.entries()].map(([facing, lengthM]) => ({ facing, lengthM }));
}

/**
 * The face of `ring` that looks the way `facing` does (within 67.5°, so a
 * north-east wall may sit on a north or an east face) and is nearest to `p`;
 * null when no face of at least `minEdgeM` looks that way. `setbackM`: how
 * far `p` lies behind that face's line (negative: in front of it).
 */
export function facadeFacing(
  ring: Vec2[],
  p: Vec2,
  facing: Facing,
  minEdgeM: number = MIN_FACADE_EDGE_M,
): (FacadeHit & { setbackM: number }) | null {
  const want = FACING_VECTORS[facing];
  let best: (FacadeHit & { setbackM: number }) | null = null;
  for (const e of edgesOf(ring)) {
    if (e.length < minEdgeM || e.normal[0] * want[0] + e.normal[1] * want[1] < SAME_SIDE_COS) continue;
    const hit = projectOnEdge(e, p);
    if (best === null || hit.distance < best.distanceM) {
      best = {
        facing: facingFromNormal(e.normal),
        normal: e.normal,
        point: hit.point,
        distanceM: hit.distance,
        edgeLengthM: e.length,
        setbackM: (e.a[0] - p[0]) * e.normal[0] + (e.a[1] - p[1]) * e.normal[1],
      };
    }
  }
  return best;
}

/** How far `p` is from the area `ring` encloses: 0 inside it. */
export function distanceToRing(p: Vec2, ring: Vec2[]): number {
  const r = normalizeRing(ring);
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const a = r[i]!;
    const b = r[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  if (inside) return 0;
  let best = Infinity;
  for (const e of edgesOf(r)) best = Math.min(best, projectOnEdge(e, p).distance);
  return best;
}

const sizeBucket = (beds: number | null): number => (beds === null ? 1 : Math.min(Math.max(beds, 0), 3));

/**
 * What a mark's label says about its position, or null when it needs no
 * word: a mark from the building's floor map, on the face its wall looks out
 * of. Such a mark is still qualified when the wall lies well behind that face
 * (a floor that steps back from the simple outline the tower is drawn on).
 */
export function markPositionNote(mark: UnitMark): string | null {
  switch (mark.kind) {
    case "belt":
      return `floor ${mark.floorLabel ?? mark.floor}, side unknown`;
    case "riser":
      return "floor not published, side estimated";
    case "unplaced":
      return "not placed on the tower";
    case "plate":
      if (mark.confidence !== "exact") return "side estimated";
      return mark.setbackM !== undefined && mark.setbackM > NOTED_SETBACK_M
        ? `set back ${Math.round(mark.setbackM)} m from this face`
        : null;
  }
}

/**
 * Which way the selected unit faces, as the compass says it: the side its
 * mark claims — none for a band round its floor, whatever the stack table
 * says — so the compass never names a side the tower does not show it on.
 * A unit with no mark (not listed, not on the floor map): the side its
 * beacon stands on, if it has one. Never a guess.
 */
export function selectionFacing(mark: UnitMark | null, placement: UnitPlacement | null): Facing | null {
  if (mark) return mark.kind === "plate" ? mark.facing : null;
  const dir = placement?.viewCamera?.dir;
  return dir ? facingFromNormal([dir[0], dir[1]]) : null;
}

/**
 * The selected unit's place for the scene — its beacon just inside its
 * plate, its floor, the view out of its windows — taken from the mark drawn
 * for it, so that all of them are where the mark is.
 */
export function placementOfMark(mark: UnitMark): UnitPlacement {
  const onBase = mark.part === "base" ? ({ onBase: true } as const) : {};
  if (mark.floor === null || mark.zMin === null || mark.zMax === null) {
    return { floor: null, confidence: "none", marker: null, floorSlab: null, viewCamera: null };
  }
  const floorSlab = { zMin: mark.zMin, zMax: mark.zMax };
  if (mark.kind !== "plate" || !mark.center || !mark.normal) {
    return { floor: mark.floor, confidence: "floor-only", marker: null, floorSlab, viewCamera: null, ...onBase };
  }
  const [x, y] = mark.center;
  const [nx, ny] = mark.normal;
  return {
    floor: mark.floor,
    confidence: mark.confidence,
    marker: [x - nx * MARKER_INSET_M, y - ny * MARKER_INSET_M, (mark.zMin + mark.zMax) / 2],
    floorSlab,
    viewCamera: { position: [x + nx * 0.5, y + ny * 0.5, mark.zMin + EYE_HEIGHT_M], dir: [nx, ny, 0] },
    ...onBase,
  };
}

/**
 * The mark of an apartment on the building's floor map: on its floor, on the
 * face of the drawn tower (or of the base it stands on) that looks the way
 * its outer wall does, level with that wall.
 */
function exactMark(
  base: UnitMark,
  exact: ExactPosition,
  g: BuildingGeometry,
  tower: Vec2[],
  podium: TowerBaseOutline | null,
): UnitMark {
  const { floor } = exact;
  const named = exact.floorLabel ?? String(floor);
  if (!Number.isInteger(floor) || floor < 1 || floor > g.floors) {
    return { ...base, note: `the building's floor map puts it on floor ${named}, outside this ${g.floors}-floor model` };
  }
  const zMin = g.groundFloorOffsetM + (floor - 1) * g.floorHeightM;
  const zMax = zMin + g.floorHeightM;
  const onFloor: UnitMark = {
    ...base,
    floor,
    zMin,
    zMax,
    ...(exact.floorLabel ? { floorLabel: exact.floorLabel } : {}),
  };
  const where = partAt(exact.point, tower, podium);
  const inTower = where === "tower";
  const inBase = where === "base";
  if (inBase && zMax > podium!.heightM + BASE_TOP_SLACK_M) {
    return {
      ...base,
      note: `the building's floor map puts it beside the tower on floor ${named}, above the ${podium!.heightM} m base drawn here`,
    };
  }
  const part: "tower" | "base" | null = inTower ? "tower" : inBase ? "base" : null;
  if (part === null) {
    return { ...base, note: "the building's floor map puts it outside the outline drawn here" };
  }
  const hit = exact.facing ? facadeFacing(part === "tower" ? tower : podium!.ring, exact.point, exact.facing) : null;
  if (hit) {
    return {
      ...onFloor,
      kind: "plate",
      confidence: "exact",
      part,
      facing: hit.facing,
      normal: hit.normal,
      center: hit.point,
      tangent: [-hit.normal[1], hit.normal[0]],
      setbackM: Math.round(hit.setbackM * 10) / 10,
    };
  }
  const why = exact.facing
    ? `no face of the ${part === "tower" ? "tower" : "base"} drawn here looks ${exact.facing}, the way its outer wall does`
    : "the building's floor map gives it no outer wall";
  // A band goes round the tower: an apartment in the base gets none.
  return part === "tower"
    ? { ...onFloor, kind: "belt", confidence: "floor-only", note: `${why}, so no side is claimed` }
    : { ...base, note: `it is in the base beside the tower, and ${why}` };
}

/** The base a tower stands on, as drawn: its outline in plan metres and its height. */
export interface TowerBaseOutline {
  ring: Vec2[];
  heightM: number;
}

/**
 * Which part of the drawn building a point of the floor map is in: the tower
 * (within IN_TOWER_M of its outline), else the base (within IN_BASE_M of
 * its), else neither.
 */
export function partAt(point: Vec2, tower: Vec2[], base: TowerBaseOutline | null | undefined): "tower" | "base" | null {
  if (distanceToRing(point, tower) <= IN_TOWER_M) return "tower";
  if (base && base.ring.length >= 3 && distanceToRing(point, base.ring) <= IN_BASE_M) return "base";
  return null;
}

/**
 * The floors on which the building's floor map puts an apartment in the
 * base (not in the tower), at or below the base's top: the floors whose band
 * also goes round the base.
 */
export function baseFloors(
  positions: Iterable<ExactPosition>,
  g: BuildingGeometry,
  tower: Vec2[],
  base: TowerBaseOutline | null | undefined,
): Set<number> {
  const floors = new Set<number>();
  if (!base) return floors;
  for (const p of positions) {
    if (!Number.isInteger(p.floor) || p.floor < 1 || p.floor > g.floors) continue;
    const zMax = g.groundFloorOffsetM + p.floor * g.floorHeightM;
    if (zMax > base.heightM + BASE_TOP_SLACK_M) continue;
    if (partAt(p.point, tower, base) === "base") floors.add(p.floor);
  }
  return floors;
}

export function layoutListings(args: {
  listings: readonly LayoutListing[];
  mapping: UnitMapping | undefined;
  geometry: BuildingGeometry;
  /** The tower's footprint in plan metres. */
  ring: Vec2[];
  /** The base the tower stands on, where one is drawn (an OpenStreetMap lot wider than the tower). */
  base?: TowerBaseOutline | null;
  /** A unit's place on the building's floor map, when there is one. */
  exactFor?: (unitNumber: string) => ExactPosition | undefined;
}): UnitMark[] {
  const { listings, mapping, geometry: g, ring } = args;
  const podium = args.base && args.base.ring.length >= 3 ? args.base : null;
  const out: UnitMark[] = [];

  for (const u of listings) {
    const base: UnitMark = {
      key: u.unitNumber ? `u:${u.unitNumber}` : `fp:${u.beds}:${u.floorplanName}`,
      unitNumber: u.unitNumber,
      kind: "unplaced",
      confidence: "none",
      floor: null,
      zMin: null,
      zMax: null,
      facing: null,
      normal: null,
      center: null,
      tangent: null,
      widthM: BED_WIDTH_M[sizeBucket(u.beds)]!,
    };
    // The building's own floor map beats every reading of the unit number.
    const exact = u.unitNumber ? args.exactFor?.(u.unitNumber) : undefined;
    if (exact) {
      out.push(exactMark(base, exact, g, ring, podium));
      continue;
    }
    if (!mapping) {
      out.push({ ...base, note: "no unit-number scheme is configured for this building" });
      continue;
    }

    const parsed = parseUnitNumber(u.unitNumber, mapping);
    const { floor, stack } = parsed;
    if (floor === null || floor < 1 || floor > g.floors) {
      // A floor plan that IS a stack (Stead 220): a riser on its mapped face.
      const planStack = !u.unitNumber ? stackFromPlan(u.floorplanName, mapping) : null;
      const info = planStack ? mapping.stacks[planStack] : undefined;
      const fp = info ? facadePoint(ring, info.facing, info.u) : null;
      if (fp) {
        out.push({
          ...base,
          kind: "riser",
          confidence: "stack",
          zMin: g.groundFloorOffsetM,
          zMax: g.groundFloorOffsetM + g.floors * g.floorHeightM,
          facing: facingFromNormal(fp.normal),
          normal: fp.normal,
          center: fp.point,
          tangent: [-fp.normal[1], fp.normal[0]],
          widthM: RISER_WIDTH_M,
        });
      } else {
        out.push({
          ...base,
          note:
            floor === null
              ? "the leasing site publishes no unit number or floor for this listing"
              : `floor ${floorName(parsed)} is outside this ${g.floors}-floor model`,
        });
      }
      continue;
    }

    const zMin = g.groundFloorOffsetM + (floor - 1) * g.floorHeightM;
    const onFloor: UnitMark = {
      ...base,
      floor,
      zMin,
      zMax: zMin + g.floorHeightM,
      ...(parsed.floorLabel ? { floorLabel: parsed.floorLabel } : {}),
    };

    const info = stack ? mapping.stacks[stack] : undefined;
    const fp = info ? facadePoint(ring, info.facing, info.u) : null;
    if (fp) {
      out.push({
        ...onFloor,
        kind: "plate",
        confidence: "stack",
        facing: facingFromNormal(fp.normal),
        normal: fp.normal,
        center: fp.point,
        tangent: [-fp.normal[1], fp.normal[0]],
      });
    } else {
      out.push({
        ...onFloor,
        kind: "belt",
        confidence: "floor-only",
        note: stack
          ? `stack ${stack} is not mapped to a side of the building`
          : "the unit number carries no stack",
      });
    }
  }

  // Floor-only listings sharing a floor split its band between them.
  const beltsByFloor = new Map<number, UnitMark[]>();
  for (const m of out) {
    if (m.kind !== "belt" || m.floor === null) continue;
    beltsByFloor.set(m.floor, [...(beltsByFloor.get(m.floor) ?? []), m]);
  }
  for (const marks of beltsByFloor.values()) {
    marks.forEach((m, i) => {
      m.beltSlot = [i, marks.length];
    });
  }

  declutter(out, edgesOf(ring), podium ? edgesOf(podium.ring) : []);
  return out;
}

/**
 * Marks that share a floor and a straight facade run (or risers sharing a
 * face) must not overlap: approximate marks are nudged apart along the
 * facade, exact ones keep their place (see arrangeAlongEdge for the one
 * exception, at a facade's end), and when a facade is simply too short the
 * marks shrink instead. Marks on the base are laid out along the base's faces.
 */
function declutter(marks: UnitMark[], towerEdges: Edge[], baseEdges: Edge[]): void {
  const groups = new Map<string, { edge: Edge; marks: UnitMark[] }>();
  for (const m of marks) {
    if ((m.kind !== "plate" && m.kind !== "riser") || !m.normal || !m.center) continue;
    const onBase = m.part === "base";
    const edges = onBase ? baseEdges : towerEdges;
    // The edge the centre lies on: same outward normal, nearest — and never a
    // notch when a real facade matches.
    let edgeIndex = -1;
    let best = Infinity;
    edges.forEach((e, i) => {
      if (e.normal[0] * m.normal![0] + e.normal[1] * m.normal![1] < 0.99) return;
      const d = projectOnEdge(e, m.center!).distance + (e.length < MIN_FACADE_EDGE_M ? 1000 : 0);
      if (d < best - 1e-6) {
        best = d;
        edgeIndex = i;
      }
    });
    if (edgeIndex < 0) continue;
    const groupKey = `${onBase ? "base:" : ""}${m.kind === "riser" ? "riser" : m.floor}:${edgeIndex}`;
    const group = groups.get(groupKey) ?? { edge: edges[edgeIndex]!, marks: [] };
    group.marks.push(m);
    groups.set(groupKey, group);
  }

  for (const { edge: e, marks: group } of groups.values()) {
    const t: Vec2 = [(e.b[0] - e.a[0]) / e.length, (e.b[1] - e.a[1]) / e.length];
    const along = (m: UnitMark): number =>
      (m.center![0] - e.a[0]) * t[0] + (m.center![1] - e.a[1]) * t[1];
    const items: Slot[] = group
      .map((m) => ({
        m,
        s: along(m),
        w: Math.min(m.widthM, Math.max(MIN_WIDTH_M, e.length - 2 * EDGE_PAD_M)),
        fixed: m.confidence === "exact",
      }))
      .sort((a, b) => a.s - b.s);
    arrangeAlongEdge(items, e.length);
    for (const it of items) {
      it.m.center = [e.a[0] + t[0] * it.s, e.a[1] + t[1] * it.s];
      it.m.widthM = Math.round(it.w * 10) / 10;
    }
  }
}

/** Marks keep this far from a facade's ends. */
const EDGE_PAD_M = 0.5;

interface Slot {
  m: UnitMark;
  /** Centre, metres along the edge. */
  s: number;
  w: number;
  /** An exact position: it never moves. */
  fixed: boolean;
}

/**
 * Lay marks out along one facade (sorted by position): no overlaps, a gap
 * between neighbours, everything on the facade, and a cluster of approximate
 * marks kept centred on where its units really are. An exact mark keeps its
 * place — unless its glyph would hang off the end of the facade (a corner
 * unit, whose floor-plan point projects onto the facade's very end): then it
 * sits flush with that end.
 */
function arrangeAlongEdge(items: Slot[], length: number): void {
  const n = items.length;
  const lo = (it: Slot): number => EDGE_PAD_M + it.w / 2;
  const hi = (it: Slot): number => Math.max(lo(it), length - EDGE_PAD_M - it.w / 2);
  const need = (a: Slot, b: Slot): number => (a.w + b.w) / 2 + MIN_GAP_M;

  // Too many marks for this facade: they all get narrower (never below the minimum).
  const room = length - 2 * EDGE_PAD_M - MIN_GAP_M * (n - 1);
  const wanted = items.reduce((sum, it) => sum + it.w, 0);
  if (wanted > room) {
    const f = Math.max(room, 0) / wanted;
    for (const it of items) it.w = Math.max(MIN_WIDTH_M, it.w * f);
  }
  // A mark is a glyph on ONE face: half of it past the corner would float in
  // the air or sink into the next wall.
  for (const it of items) if (it.fixed) it.s = Math.min(Math.max(it.s, lo(it)), hi(it));
  // Two exact marks cannot move apart; where they collide they narrow instead.
  for (let i = 1; i < n; i++) {
    const a = items[i - 1]!;
    const b = items[i]!;
    if (!a.fixed || !b.fixed) continue;
    const have = b.s - a.s;
    if (have >= need(a, b)) continue;
    const f = Math.max(0.3, (have - MIN_GAP_M) / ((a.w + b.w) / 2));
    a.w = Math.max(MIN_WIDTH_M, a.w * f);
    b.w = Math.max(MIN_WIDTH_M, b.w * f);
  }
  for (const it of items) if (!it.fixed) it.s = Math.min(Math.max(it.s, lo(it)), hi(it));

  // Symmetric relaxation: overlapping neighbours part by equal amounts, so a
  // group stays centred on its true position.
  for (let pass = 0; pass < 16; pass++) {
    let moved = 0;
    for (let i = 1; i < n; i++) {
      const a = items[i - 1]!;
      const b = items[i]!;
      const push = need(a, b) - (b.s - a.s);
      if (push <= 1e-6 || (a.fixed && b.fixed)) continue;
      if (!a.fixed && !b.fixed) {
        a.s -= push / 2;
        b.s += push / 2;
      } else if (a.fixed) {
        b.s += push;
      } else {
        a.s -= push;
      }
      moved = Math.max(moved, push);
    }
    if (moved < 1e-4) break;
  }

  // Exact guarantee: one sweep each way pushes the movable marks clear of
  // their neighbours and back onto the facade.
  let cursor = EDGE_PAD_M;
  for (const it of items) {
    if (!it.fixed) it.s = Math.max(it.s, cursor + it.w / 2);
    cursor = it.s + it.w / 2 + MIN_GAP_M;
  }
  cursor = length - EDGE_PAD_M;
  for (let i = n - 1; i >= 0; i--) {
    const it = items[i]!;
    if (!it.fixed) it.s = Math.min(it.s, cursor - it.w / 2);
    cursor = it.s - it.w / 2 - MIN_GAP_M;
  }
  // Only when the facade is hopelessly short can a mark still stick out: pin it.
  for (const it of items) if (!it.fixed) it.s = Math.min(Math.max(it.s, lo(it)), hi(it));
}

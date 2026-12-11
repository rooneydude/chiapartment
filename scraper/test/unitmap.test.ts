import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { makeProjector } from "../../shared/src/geo";
import { convexHull, type Vec2 } from "../../shared/src/placement";
import { resolveSite } from "../../shared/src/site";
import type { SkylineCollection, UnitMapSidecar } from "../../shared/src/types";
import { distanceToRing, layoutListings, placementOfMark } from "../../shared/src/unitLayout";
import { unitName, type SightmapPayload } from "../src/adapters/sightmap";
import { loadConfig } from "../src/run";
import {
  applyLabelRule,
  buildUnitMap,
  describeLabelRule,
  describeUnsettled,
  floorNumbering,
  generateUnitmaps,
  geojsonUrlOf,
  learnLabelRule,
  MIN_FRONTAGE_M,
  outerFrontage,
  parseLabelRule,
  planShape,
  previousLabelRule,
  readMapUnits,
  type LabelRule,
  type MapUnit,
} from "../src/unitmap";

const ROOT = join(import.meta.dirname, "..", "..");
const config = loadConfig(ROOT);
const CAPTURED_AT = "2026-12-11T12:00:00.000Z";
const SIGHTMAP_IDS = ["1225-old-town", "the-sinclair", "exhibit-on-superior"] as const;

interface ManifestEntry {
  match: string;
  file: string;
}

/**
 * A building's feed and its GeoJSON map, as captured in its fixtures: the
 * map at the address the feed names, as `npm run unitmap -- --fixtures`
 * reads it — never a copy of one an earlier feed named.
 */
function fixture(id: string) {
  const dir = join(ROOT, "scraper", "fixtures", id);
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as ManifestEntry[];
  const api = manifest.find((e) => /\/sightmaps\/\d+$/.test(e.match));
  if (!api) throw new Error(`the fixtures of ${id} hold no feed`);
  const payload = JSON.parse(readFileSync(join(dir, api.file), "utf8")) as SightmapPayload;
  const named = geojsonUrlOf(payload);
  const map = manifest.find((e) => e.match === named);
  if (!map) {
    throw new Error(`the fixtures of ${id} hold no copy of the map its feed names (${named}): fetch it, and add it to the manifest`);
  }
  return {
    building: config.buildings.find((b) => b.id === id)!,
    payload,
    geojson: JSON.parse(readFileSync(join(dir, map.file), "utf8")) as {
      type: string;
      features: { properties: Record<string, unknown>; geometry: unknown }[];
    },
    geojsonUrl: map.match,
  };
}
type Fixture = ReturnType<typeof fixture>;

function build(id: string, change?: (f: Fixture) => void, previous?: LabelRule) {
  const f = fixture(id);
  change?.(f);
  return buildUnitMap({ ...f, capturedAt: CAPTURED_AT, ...(previous ? { previous } : {}) });
}

function sidecarOf(id: string, change?: (f: Fixture) => void, previous?: LabelRule): { sidecar: UnitMapSidecar; log: string[] } {
  const result = build(id, change, previous);
  if ("problem" in result) throw new Error(`${id}: ${result.problem}`);
  return result;
}

const countBy = <T,>(items: readonly T[], key: (t: T) => string): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const t of items) out[key(t)] = (out[key(t)] ?? 0) + 1;
  return out;
};

// ---------------------------------------------------------------------------
// Reading the map
// ---------------------------------------------------------------------------

/** One apartment of a GeoJSON map: its outline on a floor, and its label. */
function drawn(unitId: string, label: string | null, floorId: string, base: number, ring: [number, number][], storey = 3) {
  return [
    {
      type: "Feature",
      properties: { type: "Unit", unit_id: unitId, floor_id: floorId, extrusion_base: base, extrusion_height: base + storey },
      geometry: { type: "Polygon", coordinates: [[...ring, ring[0]]] },
    },
    ...(label === null
      ? []
      : [{ type: "Feature", properties: { type: "UnitLabel", unit_id: unitId, unit_label: label }, geometry: { type: "Point", coordinates: ring[0] } }]),
  ];
}
const square = (lon: number, lat: number): [number, number][] => [
  [lon, lat],
  [lon + 0.0001, lat],
  [lon + 0.0001, lat + 0.0001],
  [lon, lat + 0.0001],
];

describe("readMapUnits", () => {
  it("reads each apartment's label, floor, storey and outline (without the closing point)", () => {
    const { units, skipped } = readMapUnits({
      type: "FeatureCollection",
      features: [...drawn("11", "1001", "f10", 24, square(-87.63, 41.9)), ...drawn("12", " 1002 ", "f10", 24, square(-87.6301, 41.9))],
    });
    expect(skipped).toEqual([]);
    expect(units).toEqual([
      { unitId: "11", label: "1001", floorId: "f10", base: 24, top: 27, ring: square(-87.63, 41.9) },
      { unitId: "12", label: "1002", floorId: "f10", base: 24, top: 27, ring: square(-87.6301, 41.9) },
    ]);
  });

  it("names what it cannot read, and keeps an apartment drawn twice at its lowest", () => {
    const { units, skipped } = readMapUnits({
      type: "FeatureCollection",
      features: [
        ...drawn("1", null, "f2", 0, square(-87.63, 41.9)),
        ...drawn("2", "202", "f2", 0, square(-87.63, 41.9), 0),
        {
          type: "Feature",
          properties: { type: "Unit", unit_id: "3", floor_id: "f2", extrusion_base: 0, extrusion_height: 3 },
          geometry: { type: "MultiPolygon", coordinates: [] },
        },
        { type: "Feature", properties: { type: "UnitLabel", unit_id: "3", unit_label: "203" }, geometry: null },
        ...drawn("4", "304", "f3", 3, square(-87.63, 41.9)),
        ...drawn("4", "304", "f2", 0, square(-87.63, 41.9)),
      ],
    });
    expect(skipped).toEqual(["id 1", "#202", "#203"]);
    expect(units).toMatchObject([{ unitId: "4", label: "304", floorId: "f2", base: 0 }]);
  });

  it("refuses a file that is not a GeoJSON FeatureCollection", () => {
    expect(() => readMapUnits({ type: "Feature" })).toThrow("the unit map is not a GeoJSON FeatureCollection");
    expect(() => readMapUnits(null)).toThrow("the unit map is not a GeoJSON FeatureCollection");
  });
});

// ---------------------------------------------------------------------------
// Floors
// ---------------------------------------------------------------------------

const unitOn = (label: string, floorId: string, base: number, storey = 3): MapUnit => ({
  unitId: `${floorId}-${label}`,
  label,
  floorId,
  base,
  top: base + storey,
  ring: square(-87.63, 41.9),
});
const floorsCalled = (...labels: string[]) => labels.map((l) => ({ id: `f${l}`, filter_short_label: l }));

describe("floorNumbering", () => {
  it("counts storeys up from the lowest numbered floor, and keeps the building's name where it is not the number", () => {
    // Exhibit on Superior: "4M" is drawn where a fifth floor would be.
    const units = [unitOn("201", "f2", 0), unitOn("301", "f3", 3), unitOn("401", "f4", 6), unitOn("04M01", "f4M", 9), unitOn("601", "f6", 12)];
    const n = floorNumbering(units, floorsCalled("2", "3", "4", "4M", "6"));
    if ("problem" in n) throw new Error(n.problem);
    expect(units.map(n.floor)).toEqual([2, 3, 4, 5, 6]);
    expect(units.map(n.floorLabel)).toEqual([undefined, undefined, undefined, "4M", undefined]);
  });

  it("counts a floor with no apartments on the map as a storey all the same", () => {
    // The Sinclair has no sixth floor of apartments: its seventh is drawn two storeys above the fifth.
    const units = [unitOn("201", "f2", 0), unitOn("501", "f5", 9), unitOn("701", "f7", 15)];
    const n = floorNumbering(units, floorsCalled("2", "5", "7"));
    if ("problem" in n) throw new Error(n.problem);
    expect(units.map(n.floor)).toEqual([2, 5, 7]);
  });

  it("refuses to number floors it would have to guess at", () => {
    const problem = (units: MapUnit[], floors = floorsCalled("1", "2", "3", "7")) => {
      const n = floorNumbering(units, floors);
      return "problem" in n ? n.problem : null;
    };
    expect(problem([])).toBe("the map draws no apartments");
    expect(problem([unitOn("101", "f1", 0), unitOn("201", "f2", 3, 4)])).toBe(
      "the map's storeys are not all one height, so its floors cannot be counted",
    );
    expect(problem([unitOn("101", "f1", 0), unitOn("201", "f2", 1.5)])).toBe(
      "the map's storeys do not stack evenly, so its floors cannot be counted",
    );
    expect(problem([unitOn("101", "f1", 0), unitOn("102", "f1", 3)])).toBe("the map draws floor 1 at two heights");
    expect(problem([unitOn("101", "f1", 0), unitOn("701", "f7", 15)])).toBe(
      "floor 7 is not where the map's other numbered floors put it",
    );
    expect(problem([unitOn("L1", "fL", 0)], floorsCalled("L"))).toBe(
      "the map names no floor by number, so its floors cannot be counted",
    );
    expect(problem([unitOn("L1", "fL", 0), unitOn("101", "f1", 3)], floorsCalled("L", "1"))).toBe(
      "the map's floors would count below the first",
    );
  });
});

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

describe("label rules", () => {
  it("learns the one spelling that turns every listed apartment's label into its number", () => {
    expect(learnLabelRule([{ label: "1001", number: "1001" }, { label: "04M02", number: "04M02" }])).toEqual({ rule: { kind: "as-is" } });
    // The Sinclair's map says "213" for the feed's "0213".
    const choice = learnLabelRule([
      { label: "213", number: "0213" },
      { label: "1205", number: "1205" },
    ]);
    expect(choice).toEqual({ rule: { kind: "zero-pad", width: 4 } });
    expect(describeLabelRule(choice!.rule)).toBe("zero-padded to 4 digits");
    expect(describeLabelRule({ kind: "as-is" })).toBe("as on the map");
  });

  // On a day The Sinclair lists nothing below floor 10, every listed label is
  // as long as its number: both spellings fit, and they differ on the map's
  // three-digit labels.
  const tallOnly = [
    { label: "1205", number: "1205" },
    { label: "3101", number: "3101" },
  ];
  const mapLabels = ["213", "905", "1205", "3101", "04M02"];
  const pad4 = { kind: "zero-pad", width: 4 } as const;
  const asIs = { kind: "as-is" } as const;

  it("keeps the previous map's spelling when the listings fit two that spell the map's labels differently", () => {
    expect(learnLabelRule(tallOnly, { mapLabels, previous: pad4 })).toEqual({
      rule: pad4,
      unsettled: { labels: ["213", "905"], others: [asIs], from: "previous map" },
    });
    expect(learnLabelRule(tallOnly, { mapLabels, previous: asIs })).toEqual({
      rule: asIs,
      unsettled: { labels: ["213", "905"], others: [pad4], from: "previous map" },
    });
  });

  it("with no previous map, pads to the one length every listed number has", () => {
    expect(learnLabelRule(tallOnly, { mapLabels })).toEqual({
      rule: pad4,
      unsettled: { labels: ["213", "905"], others: [asIs], from: "feed width" },
    });
    expect(learnLabelRule(tallOnly, { mapLabels, previous: null })).toEqual(learnLabelRule(tallOnly, { mapLabels }));
  });

  it("lets the listings overrule the previous spelling when they settle it", () => {
    // "213" listed as #0213: only padding fits, whatever the previous map did.
    const settled = [...tallOnly, { label: "213", number: "0213" }];
    expect(learnLabelRule(settled, { mapLabels, previous: asIs })).toEqual({ rule: pad4 });
    // "905" listed as #905: the map's own spelling is the only one that fits.
    expect(learnLabelRule([...tallOnly, { label: "905", number: "905" }], { mapLabels, previous: pad4 })).toEqual({ rule: asIs });
  });

  it("where the spellings agree on every label of the map, keeps the previous one, so the file says what it said", () => {
    const fourDigits = ["1205", "3101", "0213", "04M02"];
    expect(learnLabelRule(tallOnly, { mapLabels: fourDigits })).toEqual({ rule: asIs });
    expect(learnLabelRule(tallOnly, { mapLabels: fourDigits, previous: pad4 })).toEqual({ rule: pad4 });
    expect(learnLabelRule(tallOnly, { mapLabels: fourDigits, previous: asIs })).toEqual({ rule: asIs });
  });

  it("says which labels the listings left open, and how they are spelled", () => {
    expect(describeUnsettled(learnLabelRule(tallOnly, { mapLabels, previous: asIs })!, 2)).toBe(
      "None of the 2 listed apartments shows how the feed writes 2 of the map's labels, such as “213” (#213 or #0213): they are spelled as the previous map spelled them, as on the map.",
    );
    expect(describeUnsettled(learnLabelRule(tallOnly.slice(0, 1), { mapLabels })!, 1)).toBe(
      "None of the 1 listed apartment shows how the feed writes 2 of the map's labels, such as “213” (#0213 or #213): they are zero-padded to 4 digits, the length of every number the feed lists.",
    );
    expect(describeUnsettled(learnLabelRule(tallOnly, { mapLabels: ["1205"] })!, 2)).toBeNull();
  });

  it("reads back the spelling a map's check describes, and nothing else", () => {
    for (const rule of [asIs, pad4, { kind: "zero-pad", width: 12 } as const]) {
      expect(parseLabelRule(describeLabelRule(rule))).toEqual(rule);
    }
    for (const text of ["", "as on the map ", "zero-padded to 0 digits", "zero-padded to 4 digit", "zero-padded to 123 digits", "zero-padded to x digits"]) {
      expect(parseLabelRule(text)).toBeNull();
    }
  });

  it("learns nothing when no one spelling fits them all, or there is nothing to learn from", () => {
    expect(learnLabelRule([{ label: "A213", number: "0213" }])).toBeNull();
    expect(learnLabelRule([{ label: "213", number: "0213" }, { label: "PH1", number: "PH-1" }])).toBeNull();
    expect(learnLabelRule([])).toBeNull();
  });

  it("pads only labels that are all digits and short of the width", () => {
    const pad = { kind: "zero-pad", width: 4 } as const;
    expect(["213", "0213", "12345", "PH1", "04M02"].map((l) => applyLabelRule(pad, l))).toEqual([
      "0213",
      "0213",
      "12345",
      "PH1",
      "04M02",
    ]);
    expect(applyLabelRule({ kind: "as-is" }, "213")).toBe("213");
  });
});

// ---------------------------------------------------------------------------
// Outer walls
// ---------------------------------------------------------------------------

const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

describe("outerFrontage", () => {
  // Two rows of 10 m apartments either side of a 2 m corridor (plan metres).
  const north = [box(0, 6, 10, 14), box(10, 6, 20, 14), box(20, 6, 30, 14)];
  const south = [box(0, -4, 10, 4), box(10, -4, 20, 4), box(20, -4, 30, 4)];
  const floor = [...north, ...south];
  const frontageOf = (unit: Vec2[], others = floor) => outerFrontage(unit, others.filter((o) => o !== unit));

  it("finds the wall onto the street: not the one onto the corridor, nor those shared with neighbours", () => {
    expect(frontageOf(north[1]!)).toEqual({ facing: "N", midpoint: [15, 14], lengthM: 10 });
    const s = frontageOf(south[1]!)!;
    expect(s.facing).toBe("S");
    expect(s.midpoint[0]).toBeCloseTo(15);
    expect(s.midpoint[1]).toBeCloseTo(-4);
  });

  it("takes the longest outer wall of a corner apartment, whichever way its outline runs", () => {
    const corner = frontageOf(north[2]!)!;
    expect(corner).toMatchObject({ facing: "N", lengthM: 10 });
    expect(corner.midpoint[0]).toBeCloseTo(25);
    // Drawn clockwise, the same.
    expect(outerFrontage([...north[2]!].reverse(), floor.filter((o) => o !== north[2]))).toMatchObject({ facing: "N", lengthM: 10 });
  });

  it("finds no outer wall for an apartment closed in on every side, or with less than the minimum open", () => {
    const middle = box(10, 10, 20, 20);
    const around = (eastTop: number) => [box(0, 10, 10, 20), box(10, 0, 20, 10), box(10, 20, 20, 30), box(20, 10, 30, eastTop)];
    expect(outerFrontage(middle, around(20))).toBeNull();
    // The neighbour to the east stops 1 m short: 1 m of open wall is a sliver, not where windows are.
    expect(MIN_FRONTAGE_M).toBe(1.5);
    expect(outerFrontage(middle, around(19))).toBeNull();
    // 2 m open is a window.
    const open = outerFrontage(middle, around(18))!;
    expect(open).toMatchObject({ facing: "E" });
    expect(open.lengthM).toBeCloseTo(2);
    expect(open.midpoint[1]).toBeCloseTo(19);
  });

  // A podium apartment along the street (x < 0), between neighbours, with nothing drawn to its east: the map
  // draws no corridor, core or garage. A corner apartment covers 3 m of its street wall, so the wall onto the
  // garage (10 m) is longer than the one onto the street (7 m).
  const liner = box(0, 0, 6, 10);
  const linerFloor = [box(0, 10, 6, 18), box(0, -8, 6, 0), box(-8, 0, 0, 3)];
  /** `count` floors whose apartments stand over the ground of `ring`: by default from 3 m east of the liner on. */
  const floorsOver = (count: number, ring = box(9, -8, 30, 18)) => Array.from({ length: count }, () => [planShape(ring)]);
  const hullOf = (rings: Vec2[][]) => convexHull(rings.flat());

  it("does not take a wall the floors above stand over: a podium apartment's back wall onto the garage", () => {
    // Read without the rest of the building, the garage wall is the longest.
    expect(outerFrontage(liner, linerFloor)).toMatchObject({ facing: "E", lengthM: 10 });
    const around = { above: floorsOver(3), hull: hullOf([liner, ...linerFloor, box(9, -8, 30, 18)]) };
    const street = outerFrontage(liner, linerFloor, around)!;
    expect(street).toMatchObject({ facing: "W", passedOver: "under" });
    expect(street.lengthM).toBeCloseTo(7);
    expect(street.midpoint[0]).toBeCloseTo(0);
    expect(street.midpoint[1]).toBeCloseTo(6.5);
    // Two floors are not enough: a canopy, a bridge, or a top floor jutting out.
    expect(outerFrontage(liner, linerFloor, { above: floorsOver(2), hull: [] })).toMatchObject({ facing: "E" });
    // Nor are floors that jut out less than 2 m past the wall.
    expect(outerFrontage(liner, linerFloor, { above: floorsOver(5, box(0, -8, 7.5, 18)), hull: [] })).toMatchObject({ facing: "E" });
    // An apartment whose only outer wall the floors above stand over is still marked on it.
    const closedIn = [box(0, 10, 6, 18), box(0, -8, 6, 0), box(-8, -8, 0, 18)];
    expect(outerFrontage(liner, closedIn, { above: floorsOver(3), hull: [] })).toMatchObject({ facing: "E", lengthM: 10 });
  });

  it("of two outer walls about as long, takes the one on the building's edge over one that looks across it", () => {
    // 8 m onto the street at y = 6, 8.5 m at y = 0 onto an undrawn garage that the building's outline goes round.
    const unit = box(0, 0, 8.5, 6);
    const floorHere = [box(-8, 0, 0, 6), box(8.5, 0, 16, 6), box(-4, 6, 0.5, 12)];
    const across = { above: [], hull: box(-10, -30, 20, 6) };
    expect(outerFrontage(unit, floorHere)).toMatchObject({ facing: "S" });
    expect(outerFrontage(unit, floorHere, across)).toMatchObject({ facing: "N", lengthM: 8, passedOver: "across" });
    // Not when the other is clearly longer...
    const deep = box(0, 0, 12, 6);
    expect(outerFrontage(deep, [box(-8, 0, 0, 6), box(12, 0, 20, 6), box(-4, 6, 3, 12)], across)).toMatchObject({ facing: "S" });
    // ...nor when both are on the edge.
    expect(outerFrontage(unit, floorHere, { above: [], hull: box(-10, 0, 20, 6) })).toMatchObject({ facing: "S" });
  });

  it("settles an exact tie by compass order, whichever corner the outline starts at", () => {
    const between = [box(0, 10, 6, 18), box(0, -8, 6, 0)];
    for (let start = 0; start < 4; start++) {
      const ring = [...liner.slice(start), ...liner.slice(0, start)];
      expect(outerFrontage(ring, between), `outline starting at corner ${start}`).toMatchObject({ facing: "E", lengthM: 10 });
      expect(outerFrontage([...ring].reverse(), between)).toMatchObject({ facing: "E", lengthM: 10 });
    }
  });
});

// ---------------------------------------------------------------------------
// The whole map, from the captured feeds
// ---------------------------------------------------------------------------

describe("buildUnitMap on the captured maps", () => {
  it("1225 Old Town: all 250 apartments, floors 4 to 16, labels as on the map", () => {
    const { sidecar, log } = sidecarOf("1225-old-town");
    const entries = Object.values(sidecar.units);
    expect(entries).toHaveLength(250);
    expect([...new Set(entries.map((e) => e.floor))].sort((a, b) => a - b)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(countBy(entries, (e) => e.facing ?? "none")).toEqual({ W: 123, E: 102, S: 13, N: 12 });
    expect(sidecar).toMatchObject({
      schemaVersion: 2,
      buildingId: "1225-old-town",
      source: {
        sightmapId: "87594",
        geojsonUrl: "https://cdn.sightmap.com/assets/jl/w0/jlw03719w2y/fc/e9/fce9ad8d3013195248157eba57691583.geojson",
        capturedAt: CAPTURED_AT,
      },
      check: { labels: "as on the map", listedOnMap: 15, listedNotOnMap: [] },
    });
    expect(log).toEqual(["unit map: 250 apartments on 13 floors; labels as on the map (15 listed apartments checked)"]);
    // The upper floors step back from the street: 1605 is straight above 1208.
    expect(sidecar.units["1605"]).toEqual({ ...sidecar.units["1208"], floor: 16 });
  });

  it("The Sinclair: all 390 apartments, no sixth floor, the map's labels zero-padded to the feed's numbers", () => {
    const { sidecar } = sidecarOf("the-sinclair");
    const entries = Object.values(sidecar.units);
    expect(entries).toHaveLength(390);
    const floors = new Set(entries.map((e) => e.floor));
    expect(floors.size).toBe(33);
    expect(floors.has(6)).toBe(false);
    expect(Math.min(...floors)).toBe(2);
    expect(Math.max(...floors)).toBe(35);
    expect(countBy(entries, (e) => e.facing ?? "none")).toEqual({ N: 184, S: 174, W: 32 });
    expect(sidecar.check).toEqual({ labels: "zero-padded to 4 digits", listedOnMap: 14, listedNotOnMap: [] });
    // The map's "213".
    expect(sidecar.units["0213"]).toMatchObject({ floor: 2, facing: "W" });
    expect(sidecar.units["213"]).toBeUndefined();
  });

  // The Sinclair lists nothing below floor 10 on a few days in a hundred: its
  // 83 apartments on floors 2-9 have three-digit labels on the map ("213"),
  // and the listings then fit both spellings of them.
  const floor10Up = (f: Fixture) => {
    f.payload.data.units = f.payload.data.units.filter((u) => Number(unitName(u)!.slice(0, 2)) >= 10);
  };

  it("The Sinclair, on a day it lists nothing below floor 10: the same keys as on any other day", () => {
    const today = sidecarOf("the-sinclair").sidecar;
    const below10 = Object.entries(today.units).filter(([, e]) => e.floor < 10);
    expect(below10).toHaveLength(83);
    expect(below10.every(([k]) => /^0\d{3}$/.test(k))).toBe(true);
    const listed = fixture("the-sinclair").payload.data.units.filter((u) => Number(unitName(u)!.slice(0, 2)) >= 10).length;
    expect(listed).toBeGreaterThan(0);
    expect(listed).toBeLessThan(today.check.listedOnMap);
    const undecided = (from: string) =>
      new RegExp(`^None of the ${listed} listed apartments shows how the feed writes 83 of the map's labels, such as “(\\d{3})” \\((#0?\\1) or (#0?\\1)\\): ${from}$`);

    // No previous map: padded to the length of every number listed, as on the days that settle it.
    const fresh = sidecarOf("the-sinclair", floor10Up);
    expect(fresh.sidecar.units).toEqual(today.units);
    expect(fresh.sidecar.check).toEqual({
      labels: "zero-padded to 4 digits",
      undecided: expect.stringMatching(undecided("they are zero-padded to 4 digits, the length of every number the feed lists\\.")),
      listedOnMap: listed,
      listedNotOnMap: [],
    });
    expect(fresh.sidecar.check.undecided).toMatch(/\(#0(\d{3}) or #\1\)/);
    expect(fresh.log).toContain(fresh.sidecar.check.undecided);

    // The previous map's spelling is kept, whichever it was.
    const kept = sidecarOf("the-sinclair", floor10Up, { kind: "zero-pad", width: 4 });
    expect(kept.sidecar.units).toEqual(today.units);
    expect(kept.sidecar.check.undecided).toMatch(undecided("they are spelled as the previous map spelled them, zero-padded to 4 digits\\."));
    const unpadded = sidecarOf("the-sinclair", floor10Up, { kind: "as-is" });
    expect(unpadded.sidecar.check.labels).toBe("as on the map");
    expect(unpadded.sidecar.check.undecided).toMatch(undecided("they are spelled as the previous map spelled them, as on the map\\."));
    expect(unpadded.sidecar.units["213"]).toEqual(today.units["0213"]);
    expect(unpadded.sidecar.units["0213"]).toBeUndefined();

    // A day that lists one of them settles it, whatever the previous map said.
    const settled = sidecarOf("the-sinclair", undefined, { kind: "as-is" });
    expect(settled.sidecar).toEqual(today);
    expect(settled.sidecar.check.undecided).toBeUndefined();
    expect(settled.log.some((line) => line.startsWith("None of the"))).toBe(false);
  });

  it("The Sinclair: the podium apartments beside the car ramp face the street, as their stacks do above", () => {
    const { sidecar, log } = sidecarOf("the-sinclair");
    // Their east walls are longer, but floors 7 to 35 stand over the ramp beyond them.
    for (const floor of ["02", "03", "04", "05"]) {
      expect(sidecar.units[`${floor}03`], `#${floor}03`).toMatchObject({ facing: "S" });
      expect(sidecar.units[`${floor}04`], `#${floor}04`).toMatchObject({ facing: "N" });
    }
    expect(sidecar.units["0703"]).toMatchObject({ facing: "S" });
    expect(sidecar.units["0704"]).toMatchObject({ facing: "N" });
    // The top floors jut out a little over the 05 stack's south walls; they keep them.
    expect(sidecar.units["2705"]).toMatchObject({ facing: "S" });
    expect(log).toContain(
      "8 apartment(s) marked on another wall than their longest outer one, which the floors above stand over (a garage, ramp or core beyond it): #0203, #0204, #0303, #0304, #0403, #0404, #0503, #0504",
    );
  });

  it("Exhibit on Superior: all 298 apartments, its mezzanine 4M counted as the fifth floor", () => {
    const { sidecar } = sidecarOf("exhibit-on-superior");
    const entries = Object.entries(sidecar.units);
    expect(entries).toHaveLength(298);
    expect(countBy(entries, ([, e]) => e.facing ?? "none")).toEqual({ N: 88, E: 84, S: 62, W: 64 });
    expect(sidecar.check).toEqual({ labels: "as on the map", listedOnMap: 18, listedNotOnMap: [] });
    const fifth = entries.filter(([, e]) => e.floor === 5).map(([unit]) => unit);
    expect(fifth).toEqual(["04M01", "04M02", "04M03", "04M04"]);
    expect(entries.filter(([, e]) => e.floorLabel !== undefined).every(([, e]) => e.floorLabel === "4M" && e.floor === 5)).toBe(true);
    expect(new Set(entries.map(([, e]) => e.floor)).size).toBe(33);
  });

  it("Exhibit on Superior: the apartments along the garage face the street, not the garage", () => {
    const { sidecar, log } = sidecarOf("exhibit-on-superior");
    // The west row of floors 3, 4 and 4M: their east walls tie with the street ones, onto the core and the
    // garage that the tower's floors stand over.
    for (const unit of ["0302", "0303", "0402", "0403", "04M02", "04M03"]) {
      expect(sidecar.units[unit], `#${unit}`).toMatchObject({ facing: "W" });
    }
    // The row along W Superior St on floor 2: the back walls onto the garage are about as long.
    for (const unit of ["0205", "0206", "0207"]) expect(sidecar.units[unit], `#${unit}`).toMatchObject({ facing: "N" });
    expect(log).toContain(
      "3 apartment(s) marked on another wall than their longest outer one, which the floors above stand over (a garage, ramp or core beyond it): #0302, #0402, #04M02",
    );
    expect(log).toContain("1 apartment(s) with two outer walls about as long marked on the one at the building's edge: #0206");
  });

  it("draws every apartment in the 3D view on its side, never behind the base, nor viewed from inside the base", () => {
    const skyline = JSON.parse(readFileSync(join(ROOT, "data", "skyline.geojson"), "utf8")) as SkylineCollection;
    const projector = makeProjector(skyline.meta.origin);
    for (const id of SIGHTMAP_IDS) {
      const { sidecar } = sidecarOf(id);
      const building = config.buildings.find((b) => b.id === id)!;
      const site = resolveSite(building, config.buildings, skyline);
      const base = site.outline.base!;
      const marks = layoutListings({
        listings: Object.keys(sidecar.units).map((unitNumber) => ({ unitNumber, floorplanName: "", beds: 1 })),
        mapping: building.unitMapping,
        geometry: building.geometry,
        ring: site.ring,
        base,
        exactFor: (unit) => {
          const e = sidecar.units[unit];
          if (!e) return undefined;
          return { point: projector.toLocal(e.lon, e.lat), facing: e.facing ?? null, floor: e.floor };
        },
      });
      expect(marks.length, id).toBe(Object.keys(sidecar.units).length);
      for (const m of marks) {
        const name = `${id} #${m.unitNumber}`;
        expect(m, name).toMatchObject({ kind: "plate", confidence: "exact", facing: sidecar.units[m.unitNumber!]!.facing });
        // Below the base's top, what stands in front of the mark is not the base…
        if (m.zMin! < base.heightM) {
          const front: Vec2 = [m.center![0] + m.normal![0] * 0.6, m.center![1] + m.normal![1] * 0.6];
          expect(distanceToRing(front, base.ring), `${name}: drawn behind the base`).toBeGreaterThan(0);
        }
        // …and its window view does not start inside the base.
        const eye = placementOfMark(m).viewCamera!.position;
        if (eye[2] < base.heightM) {
          expect(distanceToRing([eye[0], eye[1]], base.ring), `${name}: viewed from inside the base`).toBeGreaterThan(0);
        }
      }
    }
  });

  it("puts every apartment listed today on the map, close to the building, in a stable order", () => {
    for (const id of SIGHTMAP_IDS) {
      const f = fixture(id);
      const { sidecar } = sidecarOf(id);
      for (const listed of f.payload.data!.units!) {
        expect(sidecar.units[unitName(listed)!], `${id} #${unitName(listed)}`).toBeDefined();
      }
      const projector = makeProjector({ lat: f.building.lat, lon: f.building.lon });
      for (const [unit, e] of Object.entries(sidecar.units)) {
        expect(Math.hypot(...projector.toLocal(e.lon, e.lat)), `${id} #${unit}`).toBeLessThan(120);
      }
      // Written the same way every time: a day's change shows only what changed.
      expect(JSON.stringify(sidecarOf(id).sidecar)).toBe(JSON.stringify(sidecar));
    }
  });

  it("still writes the map when a listed apartment is missing from it, and names that apartment", () => {
    const f = fixture("exhibit-on-superior");
    const listed = f.payload.data!.units!.find((u) => unitName(u) === "1001")!;
    const { sidecar, log } = sidecarOf("exhibit-on-superior", (g) => {
      g.geojson.features = g.geojson.features.filter((feat) => String(feat.properties["unit_id"]) !== String(listed.id));
    });
    expect(Object.keys(sidecar.units)).toHaveLength(297);
    expect(sidecar.check).toEqual({ labels: "as on the map", listedOnMap: 17, listedNotOnMap: ["1001"] });
    expect(log).toContain("listed but not on the map: #1001");
  });

  it("writes no map that would put apartments in the wrong place", () => {
    const problem = (id: string, change: (f: Fixture) => void): string | null => {
      const result = build(id, change);
      return "problem" in result ? result.problem : null;
    };
    // A listed apartment whose label does not spell its number either way.
    expect(
      problem("exhibit-on-superior", (f) => {
        f.payload.data!.units![0]!.unit_number = `X${String(f.payload.data!.units![0]!.unit_number)}`;
      }),
    ).toMatch(/^the map's labels do not match the feed's apartment numbers in one consistent way \(“\d+” for #X\d+\)$/);
    // No apartment listed today is on the map: nothing to check the labels against.
    expect(
      problem("exhibit-on-superior", (f) => {
        for (const u of f.payload.data!.units!) u.id = `gone-${String(u.id)}`;
      }),
    ).toBe("no apartment listed today is on the map, so its labels cannot be checked against the feed's apartment numbers");
    // Two labels that spell the same number.
    expect(
      problem("the-sinclair", (f) => {
        const listedIds = new Set(f.payload.data!.units!.map((u) => String(u.id)));
        const other = f.geojson.features.find(
          (feat) => feat.properties["type"] === "UnitLabel" && !listedIds.has(String(feat.properties["unit_id"])),
        )!;
        other.properties["unit_label"] = "0213";
      }),
    ).toBe("two apartments on the map would both be #0213");
    // Floors it cannot count.
    expect(
      problem("the-sinclair", (f) => {
        const unit = f.geojson.features.find((feat) => feat.properties["type"] === "Unit")!;
        unit.properties["extrusion_height"] = Number(unit.properties["extrusion_base"]) + 4;
      }),
    ).toBe("the map's storeys are not all one height, so its floors cannot be counted");
    // A feed without its apartments.
    expect(
      problem("the-sinclair", (f) => {
        Reflect.deleteProperty(f.payload.data!, "units");
      }),
    ).toBe("the SightMap API answered without its units and floors");
  });
});

describe("geojsonUrlOf", () => {
  const feed = (geojson_url: unknown): SightmapPayload => ({ data: { unit_map: { geojson_url } } }) as unknown as SightmapPayload;

  it("takes the map's address from the feed, on SightMap's own servers", () => {
    expect(geojsonUrlOf(feed("https://cdn.sightmap.com/assets/a/b.geojson"))).toBe("https://cdn.sightmap.com/assets/a/b.geojson");
    expect(geojsonUrlOf(feed("https://sightmap.com/b.geojson"))).toBe("https://sightmap.com/b.geojson");
  });

  it("refuses an address anywhere else, or none", () => {
    expect(() => geojsonUrlOf(feed("http://cdn.sightmap.com/a.geojson"))).toThrow("the feed's unit map is not on SightMap's own servers (cdn.sightmap.com)");
    expect(() => geojsonUrlOf(feed("https://evil-sightmap.com/a.geojson"))).toThrow("(evil-sightmap.com)");
    expect(() => geojsonUrlOf(feed("https://cdn.sightmap.com.example.org/a.geojson"))).toThrow("not on SightMap's own servers");
    expect(() => geojsonUrlOf(feed("not a url"))).toThrow("the feed's unit map address is not a URL");
    expect(() => geojsonUrlOf(feed(undefined))).toThrow("the feed names no GeoJSON unit map");
    expect(() => geojsonUrlOf({} as SightmapPayload)).toThrow("the feed names no GeoJSON unit map");
  });
});

// ---------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------

describe("generateUnitmaps (fixtures)", () => {
  const TMP = join(tmpdir(), `chiapartment-unitmap-${process.pid}`);
  afterAll(() => rmSync(TMP, { recursive: true, force: true }));
  const now = () => new Date(CAPTURED_AT);

  /** A checkout with the real config and the SightMap buildings' fixtures. */
  function checkout(name: string): string {
    const root = join(TMP, name);
    mkdirSync(join(root, "scraper", "fixtures"), { recursive: true });
    cpSync(join(ROOT, "buildings.json"), join(root, "buildings.json"));
    for (const id of SIGHTMAP_IDS) {
      cpSync(join(ROOT, "scraper", "fixtures", id), join(root, "scraper", "fixtures", id), { recursive: true });
    }
    return root;
  }
  const written = (root: string, id: string): string => readFileSync(join(root, "data", "unitmaps", `${id}.json`), "utf8");

  it("writes each SightMap building's whole map anew", async () => {
    const root = checkout("all");
    await generateUnitmaps(root, { fixtures: true, buildings: null, now });
    for (const id of SIGHTMAP_IDS) {
      expect(written(root, id)).toBe(`${JSON.stringify(sidecarOf(id).sidecar, null, 2)}\n`);
    }
    expect(existsSync(join(root, "data", "unitmaps", "the-leo.json"))).toBe(false);
  });

  it("keeps the spelling of the map on disk when the day's listings cannot settle it", async () => {
    const root = checkout("kept");
    // The Sinclair's feed on a day it lists nothing below floor 10.
    const dir = join(root, "scraper", "fixtures", "the-sinclair");
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as ManifestEntry[];
    const api = manifest.find((e) => /\/sightmaps\/\d+$/.test(e.match))!;
    const feed = JSON.parse(readFileSync(join(dir, api.file), "utf8")) as SightmapPayload;
    feed.data.units = feed.data.units.filter((u) => Number(unitName(u)!.slice(0, 2)) >= 10);
    writeFileSync(join(dir, api.file), JSON.stringify(feed));
    const path = join(root, "data", "unitmaps", "the-sinclair.json");
    mkdirSync(join(root, "data", "unitmaps"), { recursive: true });

    // On disk, a map that spelled the labels as the map does: kept.
    const asOnTheMap = sidecarOf("the-sinclair", undefined, { kind: "as-is" }).sidecar;
    writeFileSync(path, `${JSON.stringify({ ...asOnTheMap, check: { ...asOnTheMap.check, labels: "as on the map" } }, null, 2)}\n`);
    await generateUnitmaps(root, { fixtures: true, buildings: ["the-sinclair"], now });
    const kept = JSON.parse(written(root, "the-sinclair")) as UnitMapSidecar;
    expect(kept.check.labels).toBe("as on the map");
    expect(kept.check.undecided).toContain("they are spelled as the previous map spelled them, as on the map.");
    expect(kept.units["213"]).toBeDefined();
    expect(kept.units["0213"]).toBeUndefined();

    // Then the committed one, padded: kept, and the keys are today's.
    writeFileSync(path, `${JSON.stringify(sidecarOf("the-sinclair").sidecar, null, 2)}\n`);
    await generateUnitmaps(root, { fixtures: true, buildings: ["the-sinclair"], now });
    const padded = JSON.parse(written(root, "the-sinclair")) as UnitMapSidecar;
    expect(padded.units).toEqual(sidecarOf("the-sinclair").sidecar.units);
    expect(padded.check.undecided).toContain("they are spelled as the previous map spelled them, zero-padded to 4 digits.");

    // No map on disk: padded too, for the length of the numbers listed.
    rmSync(path);
    await generateUnitmaps(root, { fixtures: true, buildings: ["the-sinclair"], now });
    const fresh = JSON.parse(written(root, "the-sinclair")) as UnitMapSidecar;
    expect(fresh.units).toEqual(padded.units);
    expect(fresh.check.undecided).toContain("they are zero-padded to 4 digits, the length of every number the feed lists.");
  });

  it("reads the previous spelling only from a readable map of the same building", () => {
    const dir = join(TMP, "previous");
    mkdirSync(dir, { recursive: true });
    const at = (name: string, text: string | null): string => {
      const path = join(dir, name);
      if (text !== null) writeFileSync(path, text);
      return path;
    };
    const map = (buildingId: string, check: unknown) => JSON.stringify({ schemaVersion: 2, buildingId, check, units: {} });
    expect(previousLabelRule(at("padded.json", map("the-sinclair", { labels: "zero-padded to 4 digits" })), "the-sinclair")).toEqual({
      kind: "zero-pad",
      width: 4,
    });
    expect(previousLabelRule(at("as-is.json", map("the-sinclair", { labels: "as on the map" })), "the-sinclair")).toEqual({ kind: "as-is" });
    expect(previousLabelRule(at("missing.json", null), "the-sinclair")).toBeNull();
    expect(previousLabelRule(at("other.json", map("1225-old-town", { labels: "as on the map" })), "the-sinclair")).toBeNull();
    expect(previousLabelRule(at("broken.json", '{"buildingId": "the-sinc'), "the-sinclair")).toBeNull();
    expect(previousLabelRule(at("no-check.json", map("the-sinclair", undefined)), "the-sinclair")).toBeNull();
    expect(previousLabelRule(at("odd.json", map("the-sinclair", { labels: "padded somehow" })), "the-sinclair")).toBeNull();
    expect(previousLabelRule(at("list.json", "[]"), "the-sinclair")).toBeNull();
  });

  it("writes only the buildings named", async () => {
    const root = checkout("named");
    await generateUnitmaps(root, { fixtures: true, buildings: ["the-sinclair"], now });
    expect(existsSync(join(root, "data", "unitmaps", "the-sinclair.json"))).toBe(true);
    expect(existsSync(join(root, "data", "unitmaps", "1225-old-town.json"))).toBe(false);
  });

  it("leaves a map it cannot read as it was, writes the others, and says which failed", async () => {
    const root = checkout("one-fails");
    const dir = join(root, "scraper", "fixtures", "exhibit-on-superior");
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as ManifestEntry[];
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest.filter((e) => !e.match.endsWith(".geojson"))));
    mkdirSync(join(root, "data", "unitmaps"), { recursive: true });
    writeFileSync(join(root, "data", "unitmaps", "exhibit-on-superior.json"), "the map as it was\n");
    await expect(generateUnitmaps(root, { fixtures: true, buildings: null, now })).rejects.toThrow(
      "unit map not updated for Exhibit on Superior (HTTP 404 fetching the unit map): its file is left as it was",
    );
    expect(written(root, "exhibit-on-superior")).toBe("the map as it was\n");
    expect(written(root, "the-sinclair")).toBe(`${JSON.stringify(sidecarOf("the-sinclair").sidecar, null, 2)}\n`);
    expect(written(root, "1225-old-town")).toBe(`${JSON.stringify(sidecarOf("1225-old-town").sidecar, null, 2)}\n`);
  });
});

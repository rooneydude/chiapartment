import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { makeProjector } from "../../shared/src/geo";
import type { Vec2 } from "../../shared/src/placement";
import type { UnitMapSidecar } from "../../shared/src/types";
import { unitName, type SightmapPayload } from "../src/adapters/sightmap";
import { loadConfig } from "../src/run";
import {
  applyLabelRule,
  buildUnitMap,
  describeLabelRule,
  floorNumbering,
  generateUnitmaps,
  geojsonUrlOf,
  learnLabelRule,
  MIN_FRONTAGE_M,
  outerFrontage,
  readMapUnits,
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

/** A building's feed and its GeoJSON map, as captured in its fixtures. */
function fixture(id: string) {
  const dir = join(ROOT, "scraper", "fixtures", id);
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as ManifestEntry[];
  const api = manifest.find((e) => /\/sightmaps\/\d+$/.test(e.match));
  const map = manifest.find((e) => e.match.endsWith(".geojson"));
  if (!api || !map) throw new Error(`the fixtures of ${id} hold no feed or no unit map`);
  return {
    building: config.buildings.find((b) => b.id === id)!,
    payload: JSON.parse(readFileSync(join(dir, api.file), "utf8")) as SightmapPayload,
    geojson: JSON.parse(readFileSync(join(dir, map.file), "utf8")) as {
      type: string;
      features: { properties: Record<string, unknown>; geometry: unknown }[];
    },
    geojsonUrl: map.match,
  };
}
type Fixture = ReturnType<typeof fixture>;

function build(id: string, change?: (f: Fixture) => void) {
  const f = fixture(id);
  change?.(f);
  return buildUnitMap({ ...f, capturedAt: CAPTURED_AT });
}

function sidecarOf(id: string, change?: (f: Fixture) => void): { sidecar: UnitMapSidecar; log: string[] } {
  const result = build(id, change);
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
    expect(learnLabelRule([{ label: "1001", number: "1001" }, { label: "04M02", number: "04M02" }])).toEqual({ kind: "as-is" });
    // The Sinclair's map says "213" for the feed's "0213".
    const rule = learnLabelRule([
      { label: "213", number: "0213" },
      { label: "1205", number: "1205" },
    ]);
    expect(rule).toEqual({ kind: "zero-pad", width: 4 });
    expect(describeLabelRule(rule!)).toBe("zero-padded to 4 digits");
    expect(describeLabelRule({ kind: "as-is" })).toBe("as on the map");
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
    expect(countBy(entries, (e) => e.facing ?? "none")).toEqual({ N: 180, S: 170, W: 32, E: 8 });
    expect(sidecar.check).toEqual({ labels: "zero-padded to 4 digits", listedOnMap: 14, listedNotOnMap: [] });
    // The map's "213".
    expect(sidecar.units["0213"]).toMatchObject({ floor: 2, facing: "W" });
    expect(sidecar.units["213"]).toBeUndefined();
  });

  it("Exhibit on Superior: all 298 apartments, its mezzanine 4M counted as the fifth floor", () => {
    const { sidecar } = sidecarOf("exhibit-on-superior");
    const entries = Object.entries(sidecar.units);
    expect(entries).toHaveLength(298);
    expect(countBy(entries, ([, e]) => e.facing ?? "none")).toEqual({ N: 87, E: 87, S: 63, W: 61 });
    expect(sidecar.check).toEqual({ labels: "as on the map", listedOnMap: 18, listedNotOnMap: [] });
    const fifth = entries.filter(([, e]) => e.floor === 5).map(([unit]) => unit);
    expect(fifth).toEqual(["04M01", "04M02", "04M03", "04M04"]);
    expect(entries.filter(([, e]) => e.floorLabel !== undefined).every(([, e]) => e.floorLabel === "4M" && e.floor === 5)).toBe(true);
    expect(new Set(entries.map(([, e]) => e.floor)).size).toBe(33);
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

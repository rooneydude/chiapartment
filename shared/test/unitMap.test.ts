import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseUnitNumber } from "../src/parse";
import { BuildingsConfigSchema } from "../src/types";
import { readUnitMap } from "../src/unitMap";

const map = (units: unknown, extra: Record<string, unknown> = {}): unknown => ({
  schemaVersion: 2,
  buildingId: "exhibit-on-superior",
  source: { sightmapId: "1", geojsonUrl: "https://cdn.sightmap.com/x.geojson", capturedAt: "2026-12-11T00:00:00.000Z" },
  check: { labels: "as on the map", listedOnMap: 1, listedNotOnMap: [] },
  units,
  ...extra,
});

describe("readUnitMap", () => {
  it("reads every usable position, with its facing and the building's own name for the floor", () => {
    const read = readUnitMap(
      map({
        "1001": { lon: -87.62, lat: 41.895, facing: "NE", floor: 10 },
        "04M02": { lon: -87.62, lat: 41.895, facing: "S", floor: 5, floorLabel: "4M" },
        "0203": { lon: -87.62, lat: 41.895, floor: 2 },
      }),
      "exhibit-on-superior",
    );
    expect(read).not.toBeNull();
    expect({ ...read!.units }).toEqual({
      "1001": { lon: -87.62, lat: 41.895, facing: "NE", floor: 10 },
      "04M02": { lon: -87.62, lat: 41.895, facing: "S", floor: 5, floorLabel: "4M" },
      "0203": { lon: -87.62, lat: 41.895, floor: 2 },
    });
    expect(read!.source.sightmapId).toBe("1");
  });

  it("refuses a file in the old format, for another building, or with no list of apartments", () => {
    // Version 1 placed apartments by fitting a floor-plan picture to the outline, and put some on the wrong side.
    expect(readUnitMap(map({}, { schemaVersion: 1 }), "exhibit-on-superior")).toBeNull();
    expect(readUnitMap(map({}), "the-sinclair")).toBeNull();
    expect(readUnitMap(map([]), "exhibit-on-superior")).toBeNull();
    expect(readUnitMap(map(null), "exhibit-on-superior")).toBeNull();
    expect(readUnitMap(null, "exhibit-on-superior")).toBeNull();
    expect(readUnitMap("not a map", "exhibit-on-superior")).toBeNull();
  });

  it("leaves out an entry that is not a usable position, and keeps the rest", () => {
    const read = readUnitMap(
      map({
        ok: { lon: -87.62, lat: 41.895, floor: 3 },
        noFloor: { lon: -87.62, lat: 41.895 },
        halfFloor: { lon: -87.62, lat: 41.895, floor: 3.5 },
        badLon: { lon: -187.62, lat: 41.895, floor: 3 },
        textLat: { lon: -87.62, lat: "41.895", floor: 3 },
        nanLat: { lon: -87.62, lat: Number.NaN, floor: 3 },
        oddFacing: { lon: -87.62, lat: 41.895, floor: 3, facing: "north" },
        notAnObject: 7,
        emptyLabel: { lon: -87.62, lat: 41.895, floor: 3, floorLabel: "" },
      }),
      "exhibit-on-superior",
    )!;
    expect(Object.keys(read.units).sort()).toEqual(["emptyLabel", "ok"]);
    expect(read.units["emptyLabel"]).toEqual({ lon: -87.62, lat: 41.895, floor: 3 });
  });

  it("looks up an apartment by any name, never an object's built-in property", () => {
    const read = readUnitMap(
      JSON.parse(
        JSON.stringify(map({})).replace(
          '"units":{}',
          '"units":{"__proto__":{"lon":-87.62,"lat":41.895,"floor":4},"0401":{"lon":-87.62,"lat":41.895,"floor":4}}',
        ),
      ),
      "exhibit-on-superior",
    )!;
    expect(read.units["__proto__"]).toEqual({ lon: -87.62, lat: 41.895, floor: 4 });
    expect(read.units["0401"]).toEqual({ lon: -87.62, lat: 41.895, floor: 4 });
    expect(read.units["constructor"]).toBeUndefined();
    expect(read.units["toString"]).toBeUndefined();
  });
});

describe("the committed floor maps and the unit numbers agree", () => {
  // The table, the floor filter and every mark not on a map read an
  // apartment's floor from its number alone (parseUnitNumber with the
  // building's unitMapping); the 3D view puts it where the map does. They
  // must say the same floor — Exhibit's "04M01" is on its "4M", the fifth
  // storey, in both.
  const ROOT = join(import.meta.dirname, "..", "..");
  const config = BuildingsConfigSchema.parse(JSON.parse(readFileSync(join(ROOT, "buildings.json"), "utf8")));
  const files = readdirSync(join(ROOT, "data", "unitmaps")).filter((f) => f.endsWith(".json"));

  it("has a map for each of the three SightMap buildings", () => {
    expect(files.sort()).toEqual(["1225-old-town.json", "exhibit-on-superior.json", "the-sinclair.json"]);
  });

  for (const file of files) {
    it(`${file}: each apartment's number says the floor the map draws it on, under the building's own name`, () => {
      const id = file.replace(/\.json$/, "");
      const mapping = config.buildings.find((b) => b.id === id)?.unitMapping;
      expect(mapping, id).toBeDefined();
      const read = readUnitMap(JSON.parse(readFileSync(join(ROOT, "data", "unitmaps", file), "utf8")), id);
      expect(read).not.toBeNull();
      const entries = Object.entries(read!.units);
      expect(entries.length).toBeGreaterThan(200);
      const named = (floor: number | null, label: string | undefined) => (label ? `${label} (storey ${floor})` : String(floor));
      const disagree = entries.flatMap(([unit, entry]) => {
        const parsed = parseUnitNumber(unit, mapping!);
        return parsed.floor === entry.floor && parsed.floorLabel === entry.floorLabel
          ? []
          : [`${unit}: map ${named(entry.floor, entry.floorLabel)}, number ${named(parsed.floor, parsed.floorLabel)}`];
      });
      expect(disagree).toEqual([]);
    });
  }
});

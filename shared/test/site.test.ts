import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeRing, pointInRing, ringCentroid, ringSignedArea, type Vec2 } from "../src/placement";
import { configuredHeight, resolveSite, towerOutline } from "../src/site";
import {
  BuildingGeometrySchema,
  BuildingsConfigSchema,
  isBuildingFeature,
  type SkylineCollection,
  type SkylineFeature,
} from "../src/types";

const ROOT = join(import.meta.dirname, "..", "..");
const config = BuildingsConfigSchema.parse(JSON.parse(readFileSync(join(ROOT, "buildings.json"), "utf8")));
const skyline = JSON.parse(readFileSync(join(ROOT, "data", "skyline.geojson"), "utf8")) as SkylineCollection;
const building = (id: string) => config.buildings.find((b) => b.id === id)!;
const osmFeature = (osmId: number): SkylineFeature =>
  skyline.features.filter(isBuildingFeature).find((f) => f.properties.osmId === osmId)!;

/** Side lengths of a ring, in order. */
const sides = (ring: Vec2[]): number[] =>
  ring.map((p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    return Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) * 10) / 10;
  });
/** How far a point is from a ring's outline, 0 when it is inside. */
const outsideBy = (p: Vec2, ring: Vec2[]): number => {
  if (pointInRing(p, ring)) return 0;
  let best = Infinity;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t)));
  });
  return best;
};

describe("a tower drawn on its own outline, with its lot as the base it stands on", () => {
  it("the base's height is required with a footprint and an OSM outline, and needs both", () => {
    const footprint = [
      [-87.63, 41.9],
      [-87.6299, 41.9],
      [-87.6299, 41.9001],
    ];
    expect(BuildingGeometrySchema.safeParse({ floors: 10, osmWayId: 1, footprint }).success).toBe(false);
    expect(BuildingGeometrySchema.safeParse({ floors: 10, osmWayId: 1, footprint, baseHeightM: 12 }).success).toBe(true);
    expect(BuildingGeometrySchema.safeParse({ floors: 10, footprint }).success).toBe(true);
    expect(BuildingGeometrySchema.safeParse({ floors: 10, footprint, baseHeightM: 12 }).success).toBe(false);
    expect(BuildingGeometrySchema.safeParse({ floors: 10, osmWayId: 1, baseHeightM: 12 }).success).toBe(false);
  });

  it("the outlines measured from the apartments' own shapes: each tower stands within its lot", () => {
    const expected: Record<string, { sides: number[]; base: number; osmId: number }> = {
      // Every apartment, floors 2–35, in a slab along the block's south side.
      "the-sinclair": { sides: [53.1, 25.4, 53.1, 25.4], base: 10, osmId: 389457630 },
      // Floors 6–34; the low east wing (floor 2) is the base.
      "exhibit-on-superior": { sides: [28.2, 24.6, 28.2, 24.6], base: 11.2, osmId: 380661007 },
      // Floors 4–16 in a 24 m slab; the lot's OSM outline is twice as wide.
      "1225-old-town": { sides: [94.2, 24.1, 94.2, 24.1], base: 15.6, osmId: 210717478 },
    };
    for (const [id, want] of Object.entries(expected)) {
      const o = towerOutline(building(id), skyline);
      expect(o.source, id).toBe("footprint");
      expect([...sides(o.ring)].sort(), id).toEqual([...want.sides].sort());
      expect(ringSignedArea(o.ring), `${id}: counter-clockwise`).toBeGreaterThan(0);
      expect(o.feature?.properties.osmId, id).toBe(want.osmId);
      expect(o.base?.osmId, id).toBe(want.osmId);
      expect(o.base?.heightM, id).toBe(want.base);
      // The lot outline and the apartments' outlines agree to within a couple of metres.
      for (const corner of o.ring) expect(outsideBy(corner, o.base!.ring), id).toBeLessThan(2);
      expect(Math.abs(ringSignedArea(o.base!.ring)), id).toBeGreaterThan(Math.abs(ringSignedArea(o.ring)) * 1.5);
    }
    // The base is the part with no apartments above it: lower than the tower's lowest apartment floor.
    const g = building("1225-old-town").geometry;
    expect(towerOutline(building("1225-old-town"), skyline).base!.heightM).toBeCloseTo(g.groundFloorOffsetM + 3 * g.floorHeightM, 6);
  });

  it("a building with only an OSM outline stands on it; one with neither, on a box at its address", () => {
    const leo = towerOutline(building("the-leo"), skyline);
    expect(leo.source).toBe("osm");
    expect(leo.base).toBeNull();
    expect(leo.ring).toEqual(normalizeRing(osmFeature(210680449).geometry.coordinates[0]!));

    // Stead 220's OSM way is not in the skyline file.
    const stead = towerOutline(building("stead-220"), skyline);
    expect(stead.source).toBe("box");
    expect(stead.feature).toBeNull();
    expect([...sides(stead.ring)].sort()).toEqual([25, 25, 35, 35]);
  });

  it("without a skyline file, the tower stands at the origin on its own outline", () => {
    const sinclair = towerOutline(building("the-sinclair"), null);
    expect(sinclair.source).toBe("footprint");
    expect(sinclair.base).toBeNull();
    // The building's coordinates are the tower's centre.
    const c = ringCentroid(sinclair.ring);
    expect(Math.hypot(c[0], c[1])).toBeLessThan(3);
    const box = towerOutline(building("the-leo"), null);
    expect(box.source).toBe("box");
    expect(ringCentroid(box.ring)).toEqual([0, 0]);
  });
});

describe("the city around a tower", () => {
  const site = resolveSite(building("the-leo"), config.buildings, skyline);
  const buildingsIn = site.cityFeatures.filter(isBuildingFeature);
  const byId = new Map(buildingsIn.map((f) => [f.properties.osmId, f]));

  it("draws each tracked tower on its own outline at its configured height", () => {
    expect(site.tracked.map((t) => t.building.id).sort()).toEqual(
      ["1225-old-town", "exhibit-on-superior", "old-town-park-1", "old-town-park-2", "old-town-park-3", "the-leo", "the-sinclair"].sort(),
    );
    for (const t of site.tracked) {
      expect(t.height, t.building.id).toBe(configuredHeight(t.building));
      expect(t.outline, t.building.id).toEqual(towerOutline(t.building, skyline));
    }
  });

  it("leaves a tower's own OSM outline out of the city, and keeps a lot as the base at the base's height", () => {
    for (const towerOsm of [210680449, 405410178, 590824742, 718976937]) expect(byId.has(towerOsm), String(towerOsm)).toBe(false);
    for (const [osmId, heightM] of [
      [210717478, 15.6],
      [389457630, 10],
      [380661007, 11.2],
    ] as const) {
      const base = byId.get(osmId);
      expect(base?.properties.height, String(osmId)).toBe(heightM);
      expect(base?.properties.minHeight, String(osmId)).toBe(0);
      // OSM's level count for a lot is the tower's: not the base's.
      expect(base?.properties, String(osmId)).not.toHaveProperty("levels");
      expect(base?.geometry, String(osmId)).toEqual(osmFeature(osmId).geometry);
    }
    // 1225's lot is tagged 49 m in OSM: drawn that tall it would hide the tower.
    expect(osmFeature(210717478).properties.height).toBe(49);
    // The skyline itself is left as it was.
    expect(osmFeature(389457630).properties).toMatchObject({ height: 10, minHeight: 0 });
  });

  it("keeps every other feature, and names every tower's and base's outline so none is labelled as a landmark", () => {
    const others = (fs: readonly { geometry: { type: string }; properties: object }[]) =>
      fs.filter((f) => !("height" in f.properties)).length;
    expect(others(site.cityFeatures)).toBe(others(skyline.features));
    expect(buildingsIn.length).toBe(skyline.features.filter(isBuildingFeature).length - 4);
    expect([...site.trackedOsmIds].sort()).toEqual(
      [210680449, 210717478, 380661007, 389457630, 405410178, 590824742, 718976937].sort(),
    );
  });

  it("puts the tower the page is about on its own outline, and centres the scene on it", () => {
    const sinclair = resolveSite(building("the-sinclair"), config.buildings, skyline);
    expect(sinclair.ring).toEqual(towerOutline(building("the-sinclair"), skyline).ring);
    expect(sinclair.feature?.properties.osmId).toBe(389457630);
    expect(pointInRing(sinclair.center, sinclair.ring)).toBe(true);
    expect(sinclair.radius).toBeCloseTo(Math.hypot(53.1, 25.4) / 2, 0);
    expect(sinclair.height).toBe(5 + 35 * 3.1);
  });

  it("without a skyline file: no city and no other towers", () => {
    const alone = resolveSite(building("the-sinclair"), config.buildings, null);
    expect(alone.tracked).toEqual([]);
    expect(alone.cityFeatures).toEqual([]);
    expect(alone.trackedOsmIds.size).toBe(0);
    expect(alone.outline.source).toBe("footprint");
  });
});

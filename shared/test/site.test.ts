import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bandRound, isSimpleRing, normalizeRing, pointInRing, ringCentroid, ringSignedArea, type Vec2 } from "../src/placement";
import { makeProjector } from "../src/geo";
import { configuredHeight, resolveSite, towerOutline } from "../src/site";
import {
  BuildingConfigSchema,
  BuildingGeometrySchema,
  BuildingsConfigSchema,
  isBuildingFeature,
  type SkylineCollection,
  type SkylineFeature,
} from "../src/types";
import { layoutListings, markPositionNote } from "../src/unitLayout";
import { inBand, pointsOut } from "./helpers/band";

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

/** Area two rings share, sampled on a 0.25 m grid laid over the first. */
const overlapArea = (a: Vec2[], b: Vec2[]): number => {
  const step = 0.25;
  const [xs, ys] = [a.map((p) => p[0]), a.map((p) => p[1])];
  const [bx, by] = [b.map((p) => p[0]), b.map((p) => p[1])];
  const [bx0, bx1, by0, by1] = [Math.min(...bx), Math.max(...bx), Math.min(...by), Math.max(...by)];
  let n = 0;
  for (let x = Math.min(...xs) + step / 2; x < Math.max(...xs); x += step) {
    if (x < bx0 || x > bx1) continue;
    for (let y = Math.min(...ys) + step / 2; y < Math.max(...ys); y += step) {
      if (y >= by0 && y <= by1 && pointInRing([x, y], a) && pointInRing([x, y], b)) n++;
    }
  }
  return n * step * step;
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
    // The base's own outline is drawn in the lot's place: it needs the lot, and the base's height.
    const baseOutline = footprint;
    expect(BuildingGeometrySchema.safeParse({ floors: 10, osmWayId: 1, footprint, baseHeightM: 12, baseOutline }).success).toBe(true);
    expect(BuildingGeometrySchema.safeParse({ floors: 10, osmWayId: 1, footprint, baseOutline }).success).toBe(false);
    expect(BuildingGeometrySchema.safeParse({ floors: 10, footprint, baseHeightM: 12, baseOutline }).success).toBe(false);
    expect(BuildingGeometrySchema.safeParse({ floors: 10, osmWayId: 1, baseOutline }).success).toBe(false);
  });

  it("refuses an outline or a base that cannot be right: [lat, lon] pairs, no area, a base as tall as the tower", () => {
    type Ring = [number, number][];
    const raw = (JSON.parse(readFileSync(join(ROOT, "buildings.json"), "utf8")) as { buildings: { id: string; geometry: Record<string, unknown> }[] }).buildings.find(
      (b) => b.id === "the-sinclair",
    )!;
    const footprint = raw.geometry["footprint"] as Ring;
    const baseOutline = raw.geometry["baseOutline"] as Ring;
    const swapped = (ring: Ring): Ring => ring.map(([lon, lat]) => [lat, lon]);
    const issues = (geometry: Record<string, unknown>): string[] => {
      const r = BuildingConfigSchema.safeParse({ ...raw, geometry: { ...raw.geometry, ...geometry } });
      return r.success ? [] : r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    };
    expect(issues({})).toEqual([]);
    // Pasted the way most map tools copy them: still in range, thousands of kilometres off.
    expect(issues({ footprint: swapped(footprint) })).toEqual([
      "geometry.footprint.0: point 0 of footprint lies more than 300 m from the building's lat/lon; outlines are [lon, lat] pairs — is it written [lat, lon]?",
    ]);
    expect(issues({ baseOutline: swapped(baseOutline) })).toEqual([
      "geometry.baseOutline.0: point 0 of baseOutline lies more than 300 m from the building's lat/lon; outlines are [lon, lat] pairs — is it written [lat, lon]?",
    ]);
    // One corner typed a few hundred metres off is caught as well.
    const slip = footprint.map(([lon, lat], i): [number, number] => (i === 2 ? [lon, lat + 0.004] : [lon, lat]));
    expect(issues({ footprint: slip })).toEqual([
      "geometry.footprint.2: point 2 of footprint lies more than 300 m from the building's lat/lon; outlines are [lon, lat] pairs — is it written [lat, lon]?",
    ]);
    // Three copies of one corner, or corners in a line: no area.
    const p = footprint[0]!;
    expect(issues({ footprint: [p, p, p] })).toEqual([
      "geometry.footprint: footprint encloses almost no area (under 10 m²): its points repeat, or lie in a line",
    ]);
    expect(issues({ baseOutline: [p, [p[0] + 0.001, p[1]], [p[0] + 0.002, p[1]]] })).toEqual([
      "geometry.baseOutline: baseOutline encloses almost no area (under 10 m²): its points repeat, or lie in a line",
    ]);
    // An outline that touches or crosses itself: a corner on another edge, or two corners swapped.
    const [c0, c1, c2, c3] = footprint as [Ring[number], Ring[number], Ring[number], Ring[number]];
    expect(issues({ footprint: [c0, c1, c2, [(c0[0] + c1[0]) / 2, (c0[1] + c1[1]) / 2], c3] })).toEqual([
      "geometry.footprint: footprint touches or crosses itself: its corners must go round the outline once, in order, none on another edge",
    ]);
    expect(issues({ baseOutline: [baseOutline[0]!, baseOutline[2]!, baseOutline[1]!, ...baseOutline.slice(3)] })).toEqual([
      "geometry.baseOutline: baseOutline touches or crosses itself: its corners must go round the outline once, in order, none on another edge",
    ]);
    // A corner written twice in a row, or the closing point written twice: the repeat is named.
    expect(issues({ footprint: [c0, c1, c1, c2, c3] })).toEqual([
      "geometry.footprint.2: point 2 of footprint repeats point 1: write each corner once (the first may be written again at the end)",
    ]);
    const n = baseOutline.length;
    expect(issues({ baseOutline: [...baseOutline, baseOutline[0]!, baseOutline[0]!] })).toEqual([
      `geometry.baseOutline.${n + 1}: point ${n + 1} of baseOutline repeats point ${n}: write each corner once (the first may be written again at the end)`,
    ]);
    expect(issues({ footprint: [c0, c0, c1, c2, c3] })).toEqual([
      "geometry.footprint.1: point 1 of footprint repeats point 0: write each corner once (the first may be written again at the end)",
    ]);
    // Written again once at the end, the first corner is no repeat.
    expect(issues({ baseOutline: [...baseOutline, baseOutline[0]!] })).toEqual([]);
    // A corner written again under 3 cm off (copied with other rounding, say) is a repeat too, and so is a closing
    // point that near the first: at buildings.json's seven decimals, one unit of the last is 11.1 mm of latitude here,
    // and two units on a diagonal are 2.8 cm. Each is named, its distance rounded down, so none reads as at the limit;
    // 3.3 cm from the corner before it, a corner is a corner. (A degree of latitude is 110,574 m; of longitude, here,
    // 82,856 m.)
    const repeats = (corner: [number, number]) => issues({ footprint: [c0, c1, corner, c2, c3] });
    const repeatOf1 = (distance: string) => [
      `geometry.footprint.2: point 2 of footprint repeats point 1 (${distance} from it): write each corner once (the first may be written again at the end)`,
    ];
    expect(repeats([c1[0], c1[1] + 4e-10])).toEqual(repeatOf1("under 0.1 mm"));
    expect(repeats([c1[0], c1[1] + 1e-8])).toEqual(repeatOf1("1.1 mm"));
    expect(repeats([c1[0], c1[1] + 1e-7])).toEqual(repeatOf1("11.0 mm"));
    expect(repeats([c1[0] + 2e-7, c1[1] + 2e-7])).toEqual(repeatOf1("27.6 mm"));
    expect(repeats([c1[0], c1[1] + 2.7095e-7])).toEqual(repeatOf1("29.9 mm"));
    expect(repeats([c1[0], c1[1] - 3e-7])).toEqual([]);
    const closing = (distance: string) => [
      `geometry.footprint.4: the last point of footprint lies ${distance} from the first: to close the outline, write the first point again exactly, or leave it out`,
    ];
    expect(issues({ footprint: [c0, c1, c2, c3, [c0[0], c0[1] + 3e-8]] })).toEqual(closing("3.3 mm"));
    expect(issues({ footprint: [c0, c1, c2, c3, [c0[0], c0[1] + 1e-7]] })).toEqual(closing("11.0 mm"));
    // The Sinclair's roof is at 5 + 35 × 3.1 = 113.5 m.
    expect(issues({ baseHeightM: 500 })).toEqual([
      "geometry.baseHeightM: a base 500 m tall would stand as high as the tower's roof (113.5 m) and hide it",
    ]);
    expect(issues({ baseHeightM: 113.5 })).toHaveLength(1);
    expect(issues({ baseHeightM: 113 })).toEqual([]);
  });

  it("the outlines measured from the apartments' own shapes: each tower stands within its lot", () => {
    const expected: Record<string, { sides: number[]; base: number; osmId: number; source: "lot" | "outline" }> = {
      // Every apartment, floors 2–35, in a slab along the block's south side; the
      // garage east of it, under the floor-6 pool deck, is the base.
      "the-sinclair": { sides: [53.1, 25.4, 53.1, 25.4], base: 20.5, osmId: 389457630, source: "outline" },
      // Floors 2–34 (4M after 4); the east wing (floor-2 apartments, a garage on
      // floors 3 to 4M, the pool deck on floor 6) is the base.
      "exhibit-on-superior": { sides: [28.2, 24.6, 28.2, 24.6], base: 20.5, osmId: 380661007, source: "outline" },
      // Floors 4–16 in a 24 m slab; the lot's OSM outline is twice as wide.
      "1225-old-town": { sides: [94.2, 24.1, 94.2, 24.1], base: 15.6, osmId: 210717478, source: "lot" },
    };
    for (const [id, want] of Object.entries(expected)) {
      const o = towerOutline(building(id), skyline);
      const lot = normalizeRing(osmFeature(want.osmId).geometry.coordinates[0]!);
      expect(o.source, id).toBe("footprint");
      expect([...sides(o.ring)].sort(), id).toEqual([...want.sides].sort());
      expect(ringSignedArea(o.ring), `${id}: counter-clockwise`).toBeGreaterThan(0);
      expect(o.feature?.properties.osmId, id).toBe(want.osmId);
      expect(o.base?.osmId, id).toBe(want.osmId);
      expect(o.base?.heightM, id).toBe(want.base);
      expect(o.base?.source, id).toBe(want.source);
      expect(ringSignedArea(o.base!.ring), `${id}: base counter-clockwise`).toBeGreaterThan(0);
      // The lot outline and the apartments' outlines agree to within a couple of metres.
      for (const corner of o.ring) expect(outsideBy(corner, lot), id).toBeLessThan(2);
      if (want.source === "lot") {
        expect(o.base!.ring, id).toEqual(lot);
      } else {
        // A podium beside the tower: part of the lot, and none of the tower.
        for (const corner of o.base!.ring) expect(outsideBy(corner, lot), id).toBeLessThan(0.05);
        expect(overlapArea(o.ring, o.base!.ring), id).toBeLessThan(0.5);
        // It stands against the tower: most of one face of the tower (the east one) is a stretch of its wall.
        const against = o.ring.map((a, i) => {
          const b = o.ring[(i + 1) % o.ring.length]!;
          const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const steps = Math.ceil(length / 0.25);
          const points = Array.from({ length: steps }, (_, k): Vec2 => [
            a[0] + ((b[0] - a[0]) * (k + 0.5)) / steps,
            a[1] + ((b[1] - a[1]) * (k + 0.5)) / steps,
          ]);
          return (points.filter((p) => outsideBy(p, o.base!.ring) < 0.05).length * length) / steps;
        });
        expect(Math.max(...against), id).toBeGreaterThan(20);
      }
      expect(Math.abs(ringSignedArea(o.base!.ring)), id).toBeGreaterThan(Math.abs(ringSignedArea(o.ring)) * 1.5);
    }
    // The base is the part with no apartments in the tower above it… 1225's lot: below floor 4.
    const g = building("1225-old-town").geometry;
    expect(towerOutline(building("1225-old-town"), skyline).base!.heightM).toBeCloseTo(g.groundFloorOffsetM + 3 * g.floorHeightM, 6);
    // …the podiums: up to their pool decks, on floor 6's floor (Exhibit's 4M is its fifth storey).
    for (const id of ["the-sinclair", "exhibit-on-superior"]) {
      const bg = building(id).geometry;
      expect(towerOutline(building(id), skyline).base!.heightM, id).toBeCloseTo(bg.groundFloorOffsetM + 5 * bg.floorHeightM, 6);
    }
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
      ["1225-old-town", "1250-lasalle", "exhibit-on-superior", "old-town-park-1", "old-town-park-2", "old-town-park-3", "the-leo", "the-sinclair"].sort(),
    );
    for (const t of site.tracked) {
      expect(t.height, t.building.id).toBe(configuredHeight(t.building));
      expect(t.outline, t.building.id).toEqual(towerOutline(t.building, skyline));
    }
  });

  it("leaves a tower's own OSM outline out of the city, and keeps a lot as the base at the base's height", () => {
    for (const towerOsm of [210679443, 210680449, 405410178, 590824742, 718976937]) expect(byId.has(towerOsm), String(towerOsm)).toBe(false);
    for (const [osmId, heightM, id] of [
      [210717478, 15.6, "1225-old-town"],
      [389457630, 20.5, "the-sinclair"],
      [380661007, 20.5, "exhibit-on-superior"],
    ] as const) {
      const base = byId.get(osmId);
      expect(base?.properties.height, String(osmId)).toBe(heightM);
      expect(base?.properties.minHeight, String(osmId)).toBe(0);
      // OSM's level count for a lot is the tower's: not the base's.
      expect(base?.properties, String(osmId)).not.toHaveProperty("levels");
      // The lot is drawn as it is, or on the base's own outline (closed), in its place.
      const drawn = towerOutline(building(id), skyline).base!;
      expect(base?.geometry, String(osmId)).toEqual(
        drawn.source === "lot"
          ? osmFeature(osmId).geometry
          : { type: "Polygon", coordinates: [[...drawn.ring, drawn.ring[0]]] },
      );
    }
    expect([...site.baseOsmIds].sort()).toEqual([210717478, 380661007, 389457630]);
    // 1225's lot is tagged 49 m in OSM: drawn that tall it would hide the tower.
    expect(osmFeature(210717478).properties.height).toBe(49);
    // The skyline itself is left as it was.
    expect(osmFeature(389457630).properties).toMatchObject({ height: 10, minHeight: 0 });
  });

  it("rings the ground the building covers, its tower and base joined into one outline, for the halo", () => {
    for (const id of ["the-sinclair", "exhibit-on-superior", "1225-old-town", "the-leo", "1250-lasalle"]) {
      const s = resolveSite(building(id), config.buildings, skyline);
      const parts = [s.ring, ...(s.outline.base ? [s.outline.base.ring] : [])];
      expect(ringSignedArea(s.groundRing), id).toBeGreaterThan(0);
      expect(isSimpleRing(s.groundRing), id).toBe(true);
      // Every corner of the tower and base is on or inside it (a corner a few cm off the other's wall is taken onto it)…
      for (const p of parts.flat()) expect(outsideBy(p, s.groundRing), id).toBeLessThan(0.25);
      // …and it takes in no other ground: no more than the tower and base cover, give or take those few cm.
      const covered = parts.reduce((sum, r) => sum + Math.abs(ringSignedArea(r)), 0) - (parts[1] ? overlapArea(parts[0]!, parts[1]) : 0);
      expect(ringSignedArea(s.groundRing), id).toBeLessThan(covered + 2);
      // No neighbouring building stands on it.
      for (const f of s.cityFeatures.filter(isBuildingFeature).filter((f) => !s.baseOsmIds.has(f.properties.osmId))) {
        const ring = f.geometry.coordinates[0]!.slice(0, -1) as Vec2[];
        if (!ring.some((p) => Math.hypot(p[0] - s.center[0], p[1] - s.center[1]) < 200)) continue;
        expect(overlapArea(s.groundRing, ring), `${id}: osm ${f.properties.osmId}`).toBeLessThan(1);
      }
    }
    // The Sinclair's garage runs 80 m north along the tower's east end: the outline turns the corner between them.
    const sinclair = resolveSite(building("the-sinclair"), config.buildings, skyline);
    expect(pointInRing([555.8, 586.2], sinclair.groundRing)).toBe(false);
    // Without a base, the tower's own outline.
    const leo = resolveSite(building("the-leo"), config.buildings, skyline);
    expect(leo.outline.base).toBeNull();
    expect(ringSignedArea(leo.groundRing)).toBeCloseTo(ringSignedArea(normalizeRing(leo.ring)), 6);
    for (const p of leo.ring) expect(leo.groundRing.some((q) => q[0] === p[0] && q[1] === p[1])).toBe(true);
  });

  it("draws the halo 5 m wide round the building and its base", () => {
    for (const b of config.buildings) {
      const s = resolveSite(b, config.buildings, skyline);
      const parts = [s.ring, ...(s.outline.base ? [s.outline.base.ring] : [])];
      /** How far a point lies from the tower or its base: 0 on or in either. */
      const fromBuilding = (p: Vec2) => Math.min(...parts.map((r) => outsideBy(p, r)));
      const band = bandRound(s.groundRing, 5);
      expect(band.inner, b.id).toEqual(normalizeRing(s.groundRing));
      expect(isSimpleRing(band.outer), b.id).toBe(true);
      // Its edge, every 5 cm of it, runs 5 m out from the tower or its base: less a chord's sag round a corner's
      // arc (4 cm), and give or take the few millimetres a wall moved where the two were joined.
      const edge = band.outer.flatMap((a, i) => {
        const c = band.outer[(i + 1) % band.outer.length]!;
        const steps = Math.max(1, Math.ceil(Math.hypot(c[0] - a[0], c[1] - a[1]) / 0.05));
        return Array.from({ length: steps }, (_, k): Vec2 => [a[0] + ((c[0] - a[0]) * k) / steps, a[1] + ((c[1] - a[1]) * k) / steps]);
      });
      const reach = edge.map(fromBuilding);
      expect(Math.min(...reach), b.id).toBeGreaterThan(4.95);
      expect(Math.max(...reach), b.id).toBeLessThan(5.01);
      // It covers the ground 4.7 m out from every wall of the tower and its base and round every outside corner,
      // wherever that ground is clear of both (by half a metre: joining them can move a wall by up to 25 cm).
      const out = parts.flatMap((r) => pointsOut(r, 4.7)).filter((p) => fromBuilding(p) >= 0.5);
      expect(out.length, b.id).toBeGreaterThan(100);
      for (const p of out) expect(inBand(band, p), `${b.id}: ${p[0].toFixed(1)}, ${p[1].toFixed(1)}`).toBe(true);
      // Sampled every 0.5 m, every point of the halo is within 5 m of the tower or its base.
      const [xs, ys] = [band.outer.map((p) => p[0]), band.outer.map((p) => p[1])];
      let farthest = 0;
      for (let x = Math.min(...xs) + 0.25; x < Math.max(...xs); x += 0.5)
        for (let y = Math.min(...ys) + 0.25; y < Math.max(...ys); y += 0.5) {
          if (!inBand(band, [x, y])) continue;
          farthest = Math.max(farthest, fromBuilding([x, y]));
        }
      expect(farthest, b.id).toBeLessThan(5.01);
    }
  });

  it("keeps every other feature, and names every tower's and base's outline so none is labelled as a landmark", () => {
    const others = (fs: readonly { geometry: { type: string }; properties: object }[]) =>
      fs.filter((f) => !("height" in f.properties)).length;
    expect(others(site.cityFeatures)).toBe(others(skyline.features));
    expect(buildingsIn.length).toBe(skyline.features.filter(isBuildingFeature).length - 5);
    expect([...site.trackedOsmIds].sort()).toEqual(
      [210679443, 210680449, 210717478, 380661007, 389457630, 405410178, 590824742, 718976937].sort(),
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

  it("draws a tower given only its own outline once, where it stands, in its own scene and in the others", () => {
    // The Leo given its own outline and no OSM way to stand on (allowed: "the building's only outline"):
    // OSM's corners of it, written as a footprint is, in [lon, lat].
    const leo = building("the-leo");
    const LEO_WAY = 210680449;
    const lot = skyline.features.filter(isBuildingFeature).find((f) => f.properties.osmId === LEO_WAY)!;
    expect(lot.properties.trackedId).toBe("the-leo");
    const corners = lot.geometry.coordinates[0]!.slice(0, -1) as Vec2[];
    const projector = makeProjector(skyline.meta.origin);
    const { osmWayId: _way, ...geometry } = leo.geometry;
    const footprintOnly = BuildingConfigSchema.parse({
      ...leo,
      geometry: { ...geometry, footprint: corners.map(([x, y]) => projector.fromLocal(x, y)) },
    });
    const all = config.buildings.map((b) => (b.id === "the-leo" ? footprintOnly : b));
    /** The Leo as a scene lists it among its towers: once, for every tower listed is drawn. */
    const leoIn = (s: ReturnType<typeof resolveSite>) => {
      const listed = s.tracked.filter((t) => t.building.id === "the-leo");
      expect(listed, s.building.id).toHaveLength(1);
      return listed[0]!;
    };
    /** How far apart a ring's corners and OSM's corners of the Leo are, at worst, either way round. */
    const offOsm = (ring: Vec2[]): number => {
      const apart = (from: Vec2[], to: Vec2[]) =>
        Math.max(...from.map((p) => Math.min(...to.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])))));
      return Math.max(apart(ring, corners), apart(corners, ring));
    };

    // Its address lies in an OSM outline the skyline tags as its own: that block is not drawn beside it,
    // and the tower stands on its footprint, on OSM's corners.
    expect(offOsm(resolveSite(footprintOnly, all, skyline).ring)).toBeLessThan(1e-6);
    for (const page of [footprintOnly, building("1225-old-town")]) {
      const s = resolveSite(page, all, skyline);
      expect(s.cityFeatures.some((f) => isBuildingFeature(f) && f.properties.osmId === LEO_WAY), page.id).toBe(false);
      expect(leoIn(s).outline.source, page.id).toBe("footprint");
      expect(offOsm(leoIn(s).outline.ring), page.id).toBeLessThan(1e-6);
      expect(s.trackedOsmIds.has(LEO_WAY), page.id).toBe(true);
    }

    // No OSM outline at all (a tower OSM does not have yet): on its footprint all the same, in its own scene and in
    // the others.
    const withoutIt: SkylineCollection = {
      ...skyline,
      features: skyline.features.filter((f) => !(isBuildingFeature(f) && f.properties.osmId === LEO_WAY)),
    };
    const own = resolveSite(footprintOnly, all, withoutIt);
    expect(own.outline).toMatchObject({ source: "footprint", feature: null, base: null });
    expect(offOsm(own.ring)).toBeLessThan(1e-6);
    expect(leoIn(own).outline.ring).toEqual(own.ring);
    const elsewhere = resolveSite(building("1225-old-town"), all, withoutIt);
    expect(leoIn(elsewhere).outline).toMatchObject({ source: "footprint", feature: null, base: null });
    expect(offOsm(leoIn(elsewhere).outline.ring)).toBeLessThan(1e-6);
    expect(leoIn(elsewhere).height).toBe(configuredHeight(leo));
    // Stead 220 stands on a box at its address, a guess: not drawn in another building's scene.
    expect(elsewhere.tracked.some((t) => t.building.id === "stead-220")).toBe(false);
  });

  it("without a skyline file: no city and no other towers", () => {
    const alone = resolveSite(building("the-sinclair"), config.buildings, null);
    expect(alone.tracked).toEqual([]);
    expect(alone.cityFeatures).toEqual([]);
    expect(alone.trackedOsmIds.size).toBe(0);
    expect(alone.outline.source).toBe("footprint");
  });
});

describe("a tower whose listing site gives no position for an apartment: 1250 LaSalle", () => {
  const WAY = 210679443;
  const b = building("1250-lasalle");
  const site = resolveSite(b, config.buildings, skyline);

  it("stands on its own OSM outline, with no base, as tall as the map data says the outline is", () => {
    expect(site.outline).toMatchObject({ source: "osm", base: null });
    expect(site.feature?.properties.osmId).toBe(WAY);
    expect(site.ring).toEqual(normalizeRing(osmFeature(WAY).geometry.coordinates[0]!));
    // 18 floors of 2.6 m above 2.2 m.
    expect(osmFeature(WAY).properties.height).toBe(49);
    expect(site.height).toBeCloseTo(49, 6);
    // Its lat/lon is the outline's centre.
    const address = makeProjector(skyline.meta.origin).toLocal(b.lon, b.lat);
    const centre = ringCentroid(site.ring);
    expect(pointInRing(address, site.ring)).toBe(true);
    expect(Math.hypot(address[0] - centre[0], address[1] - centre[1])).toBeLessThan(1);
    // Drawn once: as a tower in its own scene and in another's, its outline not also among the city's buildings.
    for (const page of [b, building("the-leo")]) {
      const s = resolveSite(page, config.buildings, skyline);
      expect(s.tracked.filter((t) => t.building.id === b.id), page.id).toHaveLength(1);
      expect(s.cityFeatures.some((f) => isBuildingFeature(f) && f.properties.osmId === WAY), page.id).toBe(false);
      expect(s.trackedOsmIds.has(WAY), page.id).toBe(true);
      expect(s.baseOsmIds.has(WAY), page.id).toBe(false);
    }
  });

  it("draws each apartment as a band round its floor, the side unknown", () => {
    // The eleven apartments offered on the page kept in scraper/fixtures/1250-lasalle.
    const offered = ["0807", "1005", "0412", "1012", "0604", "0511", "0612", "1712", "0408", "1008", "1713"];
    const marks = layoutListings({
      listings: offered.map((unitNumber) => ({ unitNumber, floorplanName: "1 Bed", beds: 1 })),
      mapping: b.unitMapping,
      geometry: b.geometry,
      ring: site.ring,
    });
    expect(marks.map((m) => [m.unitNumber, m.kind, m.confidence, m.floor])).toEqual(
      offered.map((unitNumber) => [unitNumber, "belt", "floor-only", Number(unitNumber.slice(0, 2))]),
    );
    // No side, no spot on a wall: nothing is claimed that the listing site does not say.
    expect(marks.every((m) => m.facing === null && m.center === null && m.normal === null)).toBe(true);
    expect(marks.map(markPositionNote)).toEqual(offered.map((unitNumber) => `floor ${Number(unitNumber.slice(0, 2))}, side unknown`));
    // Each band lies on its own floor, within the tower: floor 17 of 18 ends 2.6 m below the top.
    for (const m of marks) {
      expect(m.zMin, m.unitNumber!).toBeCloseTo(2.2 + (m.floor! - 1) * 2.6, 6);
      expect(m.zMax, m.unitNumber!).toBeCloseTo(2.2 + m.floor! * 2.6, 6);
    }
    expect(Math.max(...marks.map((m) => m.zMax!))).toBeCloseTo(site.height - 2.6, 6);
    // Apartments on one floor share its band.
    expect(marks.filter((m) => m.floor === 10).map((m) => m.beltSlot)).toEqual([
      [0, 3],
      [1, 3],
      [2, 3],
    ]);
  });
});

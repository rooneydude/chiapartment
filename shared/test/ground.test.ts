import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { makeProjector } from "../src/geo";
import { convexHull, isSimpleRing, pointInRing, ringSignedArea, unionOutlines, type Vec2 } from "../src/placement";
import { resolveSite } from "../src/site";
import { BuildingConfigSchema, BuildingsConfigSchema, type SkylineCollection } from "../src/types";

// The real join, unless a test has it lose part of the building, as a join that could not trace an outline would.
vi.mock("../src/placement", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/placement")>();
  return { ...actual, unionOutlines: vi.fn(actual.unionOutlines) };
});

const ROOT = join(import.meta.dirname, "..", "..");
const config = BuildingsConfigSchema.parse(JSON.parse(readFileSync(join(ROOT, "buildings.json"), "utf8")));
const skyline = JSON.parse(readFileSync(join(ROOT, "data", "skyline.geojson"), "utf8")) as SkylineCollection;
const sinclair = config.buildings.find((b) => b.id === "the-sinclair")!;

/** The Sinclair drawn on these outlines instead (plan metres about its address), in a skyline holding only its lot. */
const drawnOn = (towerM: Vec2[], baseM: Vec2[]) => {
  const origin = { lat: sinclair.lat, lon: sinclair.lon };
  const lonLat = (ring: Vec2[]) => ring.map(([x, y]) => makeProjector(origin).fromLocal(x, y));
  const building = BuildingConfigSchema.parse({
    ...sinclair,
    geometry: { ...sinclair.geometry, footprint: lonLat(towerM), baseOutline: lonLat(baseM) },
  });
  const lot: [number, number][] = [[-40, -40], [40, -40], [40, 40], [-40, 40], [-40, -40]];
  const city: SkylineCollection = {
    ...skyline,
    meta: { ...skyline.meta, origin },
    features: [
      {
        type: "Feature",
        properties: { osmId: sinclair.geometry.osmWayId!, height: 10, minHeight: 0 },
        geometry: { type: "Polygon", coordinates: [lot] },
      },
    ],
  };
  return resolveSite(building, [building], city);
};

/** `ring` with its wall from corner `at` moved `m` metres in, along the walls either side of it. */
const wallMovedIn = (ring: Vec2[], at: number, m: number): Vec2[] => {
  const n = ring.length;
  const [a, b] = [ring[at]!, ring[(at + 1) % n]!];
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const inward: Vec2 = [(-(b[1] - a[1]) / length) * m, ((b[0] - a[0]) / length) * m];
  return ring.map((p, k): Vec2 => (k === at || k === (at + 1) % n ? [p[0] + inward[0], p[1] + inward[1]] : p));
};

/** How far a point lies outside a ring: 0 inside it. */
const outsideBy = (p: Vec2, ring: Vec2[]): number => {
  if (pointInRing(p, ring)) return 0;
  return Math.min(
    ...ring.map((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
      return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
    }),
  );
};

describe("the ground a building's halo rings", () => {
  const site = resolveSite(sinclair, config.buildings, skyline);
  const [tower, garage] = [site.ring, site.outline.base!.ring];

  it("is never one part of the building alone: should the join leave a part out, it is their convex hull", () => {
    // The Sinclair's tower and garage, joined: one outline, round both.
    for (const p of [...tower, ...garage]) expect(outsideBy(p, site.groundRing)).toBeLessThan(0.25);
    // A join that loses the garage gives the tower's outline alone. Where the exact join, tried next, does too, the
    // halo rings both, on their hull…
    vi.mocked(unionOutlines).mockReturnValueOnce([tower]).mockReturnValueOnce([tower]);
    const lost = resolveSite(sinclair, config.buildings, skyline);
    expect(lost.groundRing).toEqual(convexHull([...tower, ...garage]));
    for (const p of [...tower, ...garage]) expect(outsideBy(p, lost.groundRing)).toBeLessThan(1e-9);
    // …and where it does not, it rings what the exact join gives. (The Sinclair's garage, as drawn, lies 2 to 5 mm off
    // the tower's walls and meets it at one corner: joined exactly, they are two outlines, so that join is mocked here.)
    expect(unionOutlines([tower, garage], 0)).toHaveLength(2);
    const [joined] = unionOutlines([tower, garage]);
    vi.mocked(unionOutlines).mockClear();
    vi.mocked(unionOutlines).mockReturnValueOnce([tower]).mockReturnValueOnce([joined!]);
    expect(resolveSite(sinclair, config.buildings, skyline).groundRing).toEqual(joined);
    expect(vi.mocked(unionOutlines).mock.calls.map((call) => call[1])).toEqual([0.25, 0]);
  });

  it("is the exact join where the 25 cm join snaps a corner's few centimetres of overlap to a touch", () => {
    // A tower one of whose corners reaches 7 cm into its base, near the base's edge. The 25 cm join puts that corner
    // on the base's edge: the two then touch only there, and come back as two outlines.
    const drawn = drawnOn(
      [[-17.799, -14.8344], [-13.4873, 18.8402], [17.799, 14.8344], [13.4873, -18.8402]],
      [[24.855, 15.7892], [21.5114, 13.2975], [13.0506, 16.6239], [19.1332, 29.6377]],
    );
    const parts = [drawn.ring, drawn.outline.base!.ring];
    expect(drawn.outline.base!.source).toBe("outline");
    expect(unionOutlines(parts)).toHaveLength(2);
    // Joined exactly, as drawn, they are one outline round both: the halo rings that, not their hull.
    const [exact, ...rest] = unionOutlines(parts, 0);
    expect(rest).toEqual([]);
    expect(isSimpleRing(exact!)).toBe(true);
    expect(drawn.groundRing).toEqual(exact);
    expect(ringSignedArea(drawn.groundRing)).toBeCloseTo(1166.3, 0);
    expect(ringSignedArea(convexHull(parts.flat()))).toBeGreaterThan(1470);
  });

  it("is the hull where the join leaves out a wing of the garage 3 m wide, and the join where it leaves out a 40 cm sliver", () => {
    const [joined] = unionOutlines([tower, garage]);
    const ring = joined!;
    const n = ring.length;
    // The garage's corner farthest from the tower, and a wing cut from it: 10 m along the wall before it, 3 m along
    // the wall after it. A circle 2.5 m across fits in the wing, so the check finds it missing.
    const fromTower = (p: Vec2) => Math.min(...tower.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1])));
    const at = ring.reduce((best, p, i) => (fromTower(p) > fromTower(ring[best]!) ? i : best), 0);
    const [before, corner, after] = [ring[(at + n - 1) % n]!, ring[at]!, ring[(at + 1) % n]!];
    const toward = (p: Vec2, m: number): Vec2 => {
      const length = Math.hypot(p[0] - corner[0], p[1] - corner[1]);
      return [((p[0] - corner[0]) / length) * m, ((p[1] - corner[1]) / length) * m];
    };
    const [u, v] = [toward(before, 10), toward(after, 3)];
    const wingless: Vec2[] = [
      ...ring.slice(0, at),
      [corner[0] + u[0], corner[1] + u[1]],
      [corner[0] + u[0] + v[0], corner[1] + u[1] + v[1]],
      [corner[0] + v[0], corner[1] + v[1]],
      ...ring.slice(at + 1),
    ];
    expect(isSimpleRing(wingless)).toBe(true);
    expect(ringSignedArea(ring) - ringSignedArea(wingless)).toBeCloseTo(30, 0);
    vi.mocked(unionOutlines).mockReturnValueOnce([wingless]).mockReturnValueOnce([wingless]);
    expect(resolveSite(sinclair, config.buildings, skyline).groundRing).toEqual(convexHull([...tower, ...garage]));

    // The garage's wall from that corner moved 40 cm in: ground under the half metre the check looks in from a
    // part's walls, as a join may drop between two parts. It is kept.
    const slivered = wallMovedIn(ring, at, 0.4);
    expect(ringSignedArea(ring) - ringSignedArea(slivered)).toBeGreaterThan(0.4 * 30);
    vi.mocked(unionOutlines).mockReturnValueOnce([slivered]);
    expect(resolveSite(sinclair, config.buildings, skyline).groundRing).toEqual(slivered);
  });

  it("takes the join as it is where it only moves a wall in, as far as its 25 cm snap may", () => {
    const [joined] = unionOutlines([tower, garage]);
    // Its longest wall, moved 25 cm in.
    const n = joined!.length;
    const at = joined!.reduce((best, a, i) => {
      const length = (k: number) => Math.hypot(joined![(k + 1) % n]![0] - joined![k]![0], joined![(k + 1) % n]![1] - joined![k]![1]);
      return length(i) > length(best) ? i : best;
    }, 0);
    const snapped = wallMovedIn(joined!, at, 0.25);
    // Moved in along the walls either side of it, not out (but for the millimetre its corners are off square).
    for (const p of snapped) expect(outsideBy(p, joined!)).toBeLessThan(0.01);
    vi.mocked(unionOutlines).mockReturnValueOnce([snapped]);
    expect(resolveSite(sinclair, config.buildings, skyline).groundRing).toEqual(snapped);
  });
});

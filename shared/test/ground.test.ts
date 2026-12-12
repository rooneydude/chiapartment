import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { makeProjector } from "../src/geo";
import { convexHull, isSimpleRing, pointInRing, ringSignedArea, unionOutlines, type Vec2 } from "../src/placement";
import { resolveSite, takesIn } from "../src/site";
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
    // A join that loses the garage gives the tower's outline alone. Where the exact join, tried next, and the join
    // taking each part's own corners under 25 cm apart as one, tried last, do too, the halo rings both, on their hull…
    vi.mocked(unionOutlines).mockReturnValueOnce([tower]).mockReturnValueOnce([tower]).mockReturnValueOnce([tower]);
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
    // the wall after it. The check always finds a wing 2 m wide and 2 m deep, so it finds this one missing.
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
    vi.mocked(unionOutlines).mockReturnValueOnce([wingless]).mockReturnValueOnce([wingless]).mockReturnValueOnce([wingless]);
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

  it("is the hull where the join leaves out ground of the tower, not only of its base", () => {
    const [joined] = unionOutlines([tower, garage]);
    const ring = joined!;
    // The joined outline's wall farthest from the garage is the tower's: moved 3 m in, it leaves out a strip of it.
    const n = ring.length;
    const fromGarage = (k: number) => {
      const [a, b] = [ring[k]!, ring[(k + 1) % n]!];
      return Math.min(...garage.map((q) => Math.min(Math.hypot(q[0] - a[0], q[1] - a[1]), Math.hypot(q[0] - b[0], q[1] - b[1]))));
    };
    const at = ring.reduce((best, _, k) => (fromGarage(k) > fromGarage(best) ? k : best), 0);
    const stripped = wallMovedIn(ring, at, 3);
    expect(takesIn(stripped, garage)).toBe(true);
    expect(takesIn(stripped, tower)).toBe(false);
    vi.mocked(unionOutlines).mockReturnValueOnce([stripped]).mockReturnValueOnce([stripped]).mockReturnValueOnce([stripped]);
    expect(resolveSite(sinclair, config.buildings, skyline).groundRing).toEqual(convexHull([...tower, ...garage]));
  });

  it("is the join, not the hull, where a tower's wall steps a few centimetres beside its base's corner, whichever corner its outline starts at", () => {
    // The tower's east wall steps 21 cm in at its middle; the base's corner lies 1 cm off the step's inner corner and
    // 20 cm from its outer one. Taken to be the outer corner, it leaves the inner one apart from it and laid on both
    // its edges: two outlines, both at 25 cm and exactly (the parts are a centimetre apart). Joined with each part's
    // own corners that near taken as one, they are one outline round both. So too with the base 15 cm off the step:
    // that join closes a gap as wide as the first closes, up to 25 cm.
    const tower: Vec2[] = [[-10, -15], [0, -15], [0, -5], [-0.21, -5], [-0.21, 5], [-10, 5]];
    for (const [off, x] of [[1, -0.2], [15, -0.06]] as const) {
      const base: Vec2[] = [[x, -4.99], [10, -4.99], [10, 15], [x, 15]];
      for (let k = 0; k < tower.length; k++) {
        const drawn = drawnOn([...tower.slice(k), ...tower.slice(0, k)], base);
        const parts = [drawn.ring, drawn.outline.base!.ring];
        const name = `base ${off} cm off, outline starting at corner ${k}`;
        expect(drawn.groundRing, name).not.toEqual(convexHull(parts.flat()));
        expect(ringSignedArea(drawn.groundRing), name).toBeGreaterThan(400);
        expect(ringSignedArea(drawn.groundRing), name).toBeLessThan(403);
        for (const p of parts.flat()) expect(outsideBy(p, drawn.groundRing), name).toBeLessThan(0.25);
      }
    }
  });
});

describe("the check that a join takes in a part's ground", () => {
  /** A 20 m by 12 m part turned `angle` degrees and moved off the grid's lines by `dx`, `dy`. */
  const part = (angle: number, dx: number, dy: number): Vec2[] => {
    const [c, s] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
    const corners: Vec2[] = [[0, 0], [20, 0], [20, 12], [0, 12]];
    return corners.map(([x, y]): Vec2 => [103.17 + dx + x * c - y * s, -51.29 + dy + x * s + y * c]);
  };
  /** `ring` with a wing `w` metres along each wall cut from its corner `at`. */
  const wingCut = (ring: Vec2[], at: number, w: number): Vec2[] => {
    const n = ring.length;
    const [before, corner, after] = [ring[(at + n - 1) % n]!, ring[at]!, ring[(at + 1) % n]!];
    const toward = (p: Vec2): Vec2 => {
      const length = Math.hypot(p[0] - corner[0], p[1] - corner[1]);
      return [((p[0] - corner[0]) / length) * w, ((p[1] - corner[1]) / length) * w];
    };
    const [u, v] = [toward(before), toward(after)];
    return [
      ...ring.slice(0, at),
      [corner[0] + u[0], corner[1] + u[1]],
      [corner[0] + u[0] + v[0], corner[1] + u[1] + v[1]],
      [corner[0] + v[0], corner[1] + v[1]],
      ...ring.slice(at + 1),
    ];
  };
  const turns = Array.from({ length: 18 }, (_, k) => k * 5);
  const offsets = [0, 0.3, 0.6];

  it("finds a wing 2 m wide and 2 m deep cut from any corner, and a strip 2 m deep cut from any wall, at any angle", () => {
    for (const angle of turns) {
      for (const dx of offsets) {
        for (const dy of offsets) {
          const ring = part(angle, dx, dy);
          for (let at = 0; at < 4; at++) {
            expect(takesIn(wingCut(ring, at, 2), ring), `wing at corner ${at}, ${angle}°, ${dx}, ${dy}`).toBe(false);
            expect(takesIn(wallMovedIn(ring, at, 2), ring), `strip from wall ${at}, ${angle}°, ${dx}, ${dy}`).toBe(false);
          }
        }
      }
    }
  });

  it("keeps a sliver under half a metre deep along any wall, and the part itself", () => {
    for (const angle of turns) {
      for (const dx of offsets) {
        for (const dy of offsets) {
          const ring = part(angle, dx, dy);
          expect(takesIn(ring, ring)).toBe(true);
          for (let at = 0; at < 4; at++) expect(takesIn(wallMovedIn(ring, at, 0.45), ring), `wall ${at}, ${angle}°`).toBe(true);
        }
      }
    }
  });
});

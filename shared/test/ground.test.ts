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
    // taking each part's own corners under 25 cm apart as one where the other part has a corner beside them, tried
    // last, do too, the halo rings both, on their hull…
    vi.mocked(unionOutlines).mockClear();
    vi.mocked(unionOutlines).mockReturnValueOnce([tower]).mockReturnValueOnce([tower]).mockReturnValueOnce([tower]);
    const lost = resolveSite(sinclair, config.buildings, skyline);
    expect(lost.groundRing).toEqual(convexHull([...tower, ...garage]));
    for (const p of [...tower, ...garage]) expect(outsideBy(p, lost.groundRing)).toBeLessThan(1e-9);
    expect(vi.mocked(unionOutlines).mock.calls.map((call) => [call[1], call[2]])).toEqual([
      [0.25, { mergeOwnCorners: false }],
      [0, { mergeOwnCorners: false }],
      [0.25, { mergeOwnCorners: "beside another" }],
    ]);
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

  /** A tower whose east wall steps `step` metres in at its middle. */
  const stepped = (step: number): Vec2[] => [[-10, -15], [0, -15], [0, -5], [-step, -5], [-step, 5], [-10, 5]];
  /** `ring` starting at its corner `k`. */
  const from = (ring: Vec2[], k: number): Vec2[] => [...ring.slice(k), ...ring.slice(0, k)];

  it("is the join, not the hull, where a tower's wall steps a few centimetres beside its base's corner, whichever corners the outlines start at", () => {
    // The tower's east wall steps 21 cm in at its middle; the base's corner lies 1 cm off the step's inner corner and
    // 20 cm from its outer one. Taken to be the outer corner, it leaves the inner one apart from it and laid on both
    // its edges: two outlines, both at 25 cm and exactly (the parts are a centimetre apart). Joined with the step's two
    // corners taken as one, as the base's corner lies beside them, they are one outline round both. So too with the
    // base 15 cm off the step, and with a step 24 cm deep and the base's corner 1 cm off its outer corner, 23 cm from
    // its inner one: there a last join under 24 cm would leave the step's corners apart, and the halo ring the hull.
    // And with the base's corner halfway along a 24 cm step and 18 cm off it, 21.6 cm from each of its corners.
    for (const [step, x, y, name] of [
      [0.21, -0.2, -4.99, "21 cm step, the base 1 cm off it"],
      [0.21, -0.06, -4.99, "21 cm step, the base 15 cm off it"],
      [0.24, -0.01, -4.99, "24 cm step, the base 1 cm off its outer corner"],
      [0.24, -0.12, -4.82, "24 cm step, the base's corner 21.6 cm from each of its corners"],
    ] as const) {
      let lastJoins = 0;
      for (let k = 0; k < 6; k++) {
        for (let j = 0; j < 4; j++) {
          vi.mocked(unionOutlines).mockClear();
          const drawn = drawnOn(from(stepped(step), k), from([[x, y], [10, y], [10, 15], [x, 15]], j));
          if (vi.mocked(unionOutlines).mock.calls.length === 3) lastJoins++;
          const parts = [drawn.ring, drawn.outline.base!.ring];
          const what = `${name}, outlines starting at corners ${k} and ${j}`;
          expect(drawn.groundRing, what).not.toEqual(convexHull(parts.flat()));
          expect(ringSignedArea(drawn.groundRing), what).toBeGreaterThan(399.5);
          expect(ringSignedArea(drawn.groundRing), what).toBeLessThan(403);
          for (const p of parts.flat()) expect(outsideBy(p, drawn.groundRing), what).toBeLessThan(0.25);
        }
      }
      // In some order, only the last join joins them.
      expect(lastJoins, name).toBeGreaterThan(0);
    }
  });

  it("takes a step's corners as one at the outer corner beside the base's corner, and gives the hull where the inner one comes first", () => {
    // A step 24.9 cm deep, the base flush with the tower's outer wall and 3 cm off: the base's corner lies 3 cm from
    // the step's outer corner and 25.1 cm from its inner one. Where the outer corner comes first in the tower's
    // outline, the inner one is taken to it, beside the base's corner, and they join. Where the outline starts at the
    // inner corner, the outer one would be taken to the inner, out of the base corner's reach: they are kept apart,
    // and the halo rings the hull (in that one order of the six).
    for (let k = 0; k < 6; k++) {
      for (let j = 0; j < 4; j++) {
        const drawn = drawnOn(from(stepped(0.249), k), from([[0, -4.97], [10, -4.97], [10, 15], [0, 15]], j));
        const parts = [drawn.ring, drawn.outline.base!.ring];
        const what = `outlines starting at corners ${k} and ${j}`;
        if (k === 3) expect(drawn.groundRing, what).toEqual(convexHull(parts.flat()));
        else expect(drawn.groundRing, what).not.toEqual(convexHull(parts.flat()));
      }
    }
  });

  it("takes a cluster of a part's corners beside the other part's corner as one where that corner can join them, in every order", () => {
    // A case of the sixth check's fuzz, to a tenth of a millimetre: a tower whose west wall has three corners within
    // 21 cm of each other (a chamfer and a jog), the base's corner 8 cm from the last of them, 24 cm from the middle
    // one and 28.5 cm from the first, and the two parts' walls a few centimetres apart beside them. Only the last join
    // makes one outline of them. Taken as one at the first corner, the three would move 21 cm from the base's corner,
    // out of its reach, and that join would leave two outlines: the halo would ring the hull, in 20 of the 28 orders.
    // Taken as one only at a corner the base's corner lies beside, they join in every order.
    const tower: Vec2[] = [
      [9.9875, 12.9868],
      [-13.991, 8.524],
      [-12.4026, -0.0103],
      [-12.4329, -0.0543],
      [-12.5995, -0.0853],
      [-10.1913, -13.0247],
      [13.991, -8.524],
    ];
    const base: Vec2[] = [[-12.6528, -0.1472], [-29.0346, -3.1503], [-26.6213, -16.117], [-10.1182, -13.4854]];
    let lastJoins = 0;
    for (let k = 0; k < tower.length; k++) {
      for (let j = 0; j < base.length; j++) {
        vi.mocked(unionOutlines).mockClear();
        const drawn = drawnOn(from(tower, k), from(base, j));
        if (vi.mocked(unionOutlines).mock.calls.length === 3) lastJoins++;
        const parts = [drawn.ring, drawn.outline.base!.ring];
        const what = `outlines starting at corners ${k} and ${j}`;
        expect(drawn.groundRing, what).not.toEqual(convexHull(parts.flat()));
        for (const p of parts.flat()) expect(outsideBy(p, drawn.groundRing), what).toBeLessThan(0.25);
      }
    }
    expect(lastJoins).toBeGreaterThan(0);
  });

  it("is the hull where the step beside the base's corner is deeper than 25 cm, its corners too far apart to take as one", () => {
    // A step 27 cm deep, the base's corner 1 cm off its outer corner and 26 cm from its inner one: the base stands 26 cm
    // off the tower's upper wall all along it, further than any join closes, so the halo rings their hull.
    for (let k = 0; k < 6; k++) {
      for (let j = 0; j < 4; j++) {
        const drawn = drawnOn(from(stepped(0.27), k), from([[-0.01, -4.99], [10, -4.99], [10, 15], [-0.01, 15]], j));
        const parts = [drawn.ring, drawn.outline.base!.ring];
        expect(drawn.groundRing, `outlines starting at corners ${k} and ${j}`).toEqual(convexHull(parts.flat()));
      }
    }
  });

  it("keeps a fin or strip of either part narrower than 25 cm where it lies away from the other part, in every order", () => {
    // The 24 cm step above, with a fin 24 cm wide and 6 m long on the tower's far wall and a strip 15 cm wide and 6 m
    // long on the base's. Taking each part's own corners under 25 cm apart as one wherever they lie, the last join
    // would drop both whole (no point of the ground check's grid lies half a metre inside either), and the fin would
    // stand 6 m out of the ground, through the 5 m halo. Taken as one only beside the other part's corner, they keep
    // their ground.
    const tower: Vec2[] = [...stepped(0.24), [-10, -4.88], [-16, -4.88], [-16, -5.12], [-10, -5.12]];
    const base: Vec2[] = [[-0.01, -4.99], [10, -4.99], [10, 4.925], [16, 4.925], [16, 5.075], [10, 5.075], [10, 15], [-0.01, 15]];
    let lastJoins = 0;
    for (let k = 0; k < tower.length; k++) {
      for (let j = 0; j < base.length; j++) {
        vi.mocked(unionOutlines).mockClear();
        const drawn = drawnOn(from(tower, k), from(base, j));
        if (vi.mocked(unionOutlines).mock.calls.length === 3) lastJoins++;
        const parts = [drawn.ring, drawn.outline.base!.ring];
        const what = `outlines starting at corners ${k} and ${j}`;
        expect(drawn.groundRing, what).not.toEqual(convexHull(parts.flat()));
        for (const p of parts.flat()) expect(outsideBy(p, drawn.groundRing), what).toBeLessThan(0.25);
      }
    }
    expect(lastJoins).toBeGreaterThan(0);
  });

  it("is the hull where a join leaves out a fin or strip too narrow for the grid, its far corners over half a metre out", () => {
    // A join that leaves out a fin 20 cm wide on the tower's far wall, or a strip 20 cm wide on the base's: no point of
    // the ground check's grid lies half a metre inside either, so only their corners show them gone. 6 m and 53 cm
    // long, they are gone, and the halo rings the hull. 47 cm long, no further out than the grid lets a wall be moved
    // in, the join is taken.
    const plain: Vec2[] = [[-10, -15], [0, -15], [0, 5], [-10, 5]];
    const square: Vec2[] = [[0, -5], [10, -5], [10, 15], [0, 15]];
    const without = drawnOn(plain, square);
    const [finless] = unionOutlines([without.ring, without.outline.base!.ring]);
    for (const [length, gone] of [[6, true], [0.53, true], [0.47, false]] as const) {
      const fin: Vec2[] = [...plain, [-10, -4.9], [-10 - length, -4.9], [-10 - length, -5.1], [-10, -5.1]];
      const strip: Vec2[] = [[0, -5], [10, -5], [10, 4.9], [10 + length, 4.9], [10 + length, 5.1], [10, 5.1], [10, 15], [0, 15]];
      for (const [what, tower, base] of [["a fin", fin, square], ["a strip", plain, strip]] as const) {
        vi.mocked(unionOutlines).mockClear();
        for (let i = 0; i < (gone ? 3 : 1); i++) vi.mocked(unionOutlines).mockReturnValueOnce([finless!]);
        const drawn = drawnOn(tower, base);
        const parts = [drawn.ring, drawn.outline.base!.ring];
        const name = `${what} ${length} m long`;
        expect(drawn.groundRing, name).toEqual(gone ? convexHull(parts.flat()) : finless);
        expect(vi.mocked(unionOutlines).mock.calls, name).toHaveLength(gone ? 3 : 1);
      }
    }
  });
});

describe("the check that a join takes in a part's ground", () => {
  /**
   * A part `w` by `h` metres, turned `angle` degrees. (Where it stands does not matter: the check's grid starts at
   * the part's own box, and moves with it.)
   */
  const part = (w: number, h: number, angle: number): Vec2[] => {
    const [c, s] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
    const corners: Vec2[] = [[0, 0], [w, 0], [w, h], [0, h]];
    return corners.map(([x, y]): Vec2 => [103.17 + x * c - y * s, -51.29 + x * s + y * c]);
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
  const turns = Array.from({ length: 90 }, (_, k) => k);
  // Sizes that put a wing or strip at its hardest against the grid: a grid 1.2 m apart misses a wing on the second at
  // some angles, a check that looks 0.65 m in from the walls misses one on the third, and a grid 1.2 m apart one way
  // only misses one on the fourth, at 45 degrees.
  const sizes: [number, number][] = [[20, 12], [20, 12.29], [20.37, 12], [20.2, 12]];

  it("finds a wing 2 m wide and 2 m deep cut from any corner, and a strip 2 m deep cut from any wall, at any angle", () => {
    for (const [w, h] of sizes) {
      for (const angle of turns) {
        const ring = part(w, h, angle);
        for (let at = 0; at < 4; at++) {
          expect(takesIn(wingCut(ring, at, 2), ring), `${w} × ${h} m, wing at corner ${at}, ${angle}°`).toBe(false);
          expect(takesIn(wallMovedIn(ring, at, 2), ring), `${w} × ${h} m, strip from wall ${at}, ${angle}°`).toBe(false);
        }
      }
    }
  });

  it("keeps a sliver under half a metre deep along any wall, and the part itself", () => {
    for (const [w, h] of sizes) {
      for (const angle of turns) {
        const ring = part(w, h, angle);
        expect(takesIn(ring, ring)).toBe(true);
        for (let at = 0; at < 4; at++) {
          expect(takesIn(wallMovedIn(ring, at, 0.45), ring), `${w} × ${h} m, wall ${at}, ${angle}°`).toBe(true);
        }
      }
    }
  });
});

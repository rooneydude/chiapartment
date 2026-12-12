import { describe, expect, it } from "vitest";
import {
  bandRound,
  facadeParam,
  facadePoint,
  facingFromNormal,
  floorBand,
  isSimpleRing,
  makeBoxRing,
  normalizeRing,
  offsetRing,
  orientedBoxRing,
  placeStackBand,
  placeUnit,
  pointInRing,
  ringCentroid,
  ringSignedArea,
  unionOutlines,
  type Vec2,
} from "../src/placement";
import { BuildingGeometrySchema, UnitMappingSchema } from "../src/types";
import { inBand, pointsOut } from "./helpers/band";

const square: Vec2[] = [
  [0, 0],
  [20, 0],
  [20, 20],
  [0, 20],
];

describe("ring helpers", () => {
  it("computes signed area and centroid", () => {
    expect(ringSignedArea(square)).toBe(400);
    expect(ringCentroid(square)).toEqual([10, 10]);
  });

  it("normalizes clockwise + closed rings to open CCW", () => {
    const closedCW: Vec2[] = [
      [0, 0],
      [0, 20],
      [20, 20],
      [20, 0],
      [0, 0],
    ];
    const n = normalizeRing(closedCW);
    expect(n).toHaveLength(4);
    expect(ringSignedArea(n)).toBeGreaterThan(0);
  });
});

describe("pointInRing", () => {
  const notch: Vec2[] = [
    [0, 0],
    [20, 0],
    [20, 20],
    [10, 20],
    [10, 10],
    [0, 10],
  ];

  it("tells inside from outside, concave corners included", () => {
    expect(pointInRing([5, 5], notch)).toBe(true);
    expect(pointInRing([15, 15], notch)).toBe(true);
    expect(pointInRing([5, 15], notch)).toBe(false); // the cut-out corner
    expect(pointInRing([25, 5], notch)).toBe(false);
    expect(pointInRing([-1, 5], notch)).toBe(false);
  });

  it("does not care about winding or a repeated closing point", () => {
    const clockwise = [...notch].reverse();
    const closed: Vec2[] = [...notch, notch[0]!];
    for (const ring of [clockwise, closed]) {
      expect(pointInRing([5, 5], ring)).toBe(true);
      expect(pointInRing([5, 15], ring)).toBe(false);
    }
  });
});

describe("facadePoint", () => {
  it("finds the middle of the east facade", () => {
    const fp = facadePoint(square, "E", 0.5);
    expect(fp).not.toBeNull();
    expect(fp!.point[0]).toBeCloseTo(20);
    expect(fp!.point[1]).toBeCloseTo(10);
    expect(fp!.normal[0]).toBeCloseTo(1);
    expect(fp!.normal[1]).toBeCloseTo(0);
  });

  it("walks u along the south facade", () => {
    const fp = facadePoint(square, "S", 0.25);
    expect(fp!.point[0]).toBeCloseTo(5);
    expect(fp!.point[1]).toBeCloseTo(0);
  });
});

describe("placeUnit", () => {
  const geometry = BuildingGeometrySchema.parse({
    floors: 30,
    floorHeightM: 3,
    groundFloorOffsetM: 6,
  });
  const mapping = UnitMappingSchema.parse({
    scheme: "floor-prefix",
    stacks: { "05": { facing: "E", u: 0.5 } },
  });

  it("places a mapped stack fully: marker, slab, view camera", () => {
    const p = placeUnit("2305", mapping, geometry, square);
    expect(p.confidence).toBe("stack");
    expect(p.floor).toBe(23);
    // z: 6 + 22*3 = 72 .. 75
    expect(p.floorSlab).toEqual({ zMin: 72, zMax: 75 });
    // marker inset 2m from east facade midpoint, mid-floor height
    expect(p.marker![0]).toBeCloseTo(18);
    expect(p.marker![1]).toBeCloseTo(10);
    expect(p.marker![2]).toBeCloseTo(73.5);
    // view camera just outside the facade at eye height, looking east
    expect(p.viewCamera!.position[0]).toBeCloseTo(20.5);
    expect(p.viewCamera!.position[2]).toBeCloseTo(73.5, 0);
    expect(p.viewCamera!.dir).toEqual([1, 0, 0]);
  });

  it("degrades to floor-only for unmapped stacks", () => {
    const p = placeUnit("2399", mapping, geometry, square);
    expect(p.confidence).toBe("floor-only");
    expect(p.floorSlab).not.toBeNull();
    expect(p.marker).toBeNull();
    expect(p.viewCamera).toBeNull();
  });

  it("rejects floors above the building", () => {
    const p = placeUnit("9905", mapping, geometry, square);
    expect(p.confidence).toBe("none");
    expect(p.floorSlab).toBeNull();
  });

  it("handles missing mapping/unit", () => {
    expect(placeUnit("2305", undefined, geometry, square).confidence).toBe("none");
    expect(placeUnit(null, mapping, geometry, square).confidence).toBe("none");
  });

  it("makeBoxRing produces a CCW ring of the right size", () => {
    const ring = makeBoxRing(100, 50, 40, 20);
    expect(ringSignedArea(ring)).toBe(800);
    expect(ringCentroid(ring)).toEqual([100, 50]);
  });
  // A unit on the building's floor map is placed from the mark drawn for it:
  // see placementOfMark in unitLayout.test.ts.
});

describe("facingFromNormal / facadeParam", () => {
  it("snaps normals to compass facings", () => {
    expect(facingFromNormal([0, 1])).toBe("N");
    expect(facingFromNormal([1, 0.05])).toBe("E");
    expect(facingFromNormal([0.7, -0.7])).toBe("SE");
  });

  it("round-trips facadePoint through facadeParam", () => {
    const fp = facadePoint(square, "E", 0.25)!;
    const back = facadeParam(square, fp.point)!;
    expect(back.facing).toBe("E");
    expect(back.u).toBeCloseTo(0.25, 5);
    expect(back.normal[0]).toBeCloseTo(1);
  });
});

describe("placeStackBand / orientedBoxRing", () => {
  const geometry = BuildingGeometrySchema.parse({
    floors: 10,
    floorHeightM: 3,
    groundFloorOffsetM: 4,
  });

  it("builds a ground-to-roof band on the mapped facade", () => {
    const mapping = UnitMappingSchema.parse({
      stacks: { "03": { facing: "S", u: 0.25 } },
    });
    const band = placeStackBand("03", mapping, geometry, square)!;
    expect(band.facing).toBe("S");
    expect(band.point[0]).toBeCloseTo(5);
    expect(band.point[1]).toBeCloseTo(0);
    expect(band.zMin).toBe(4);
    expect(band.zMax).toBe(34);
  });

  it("returns null with no mapping or facade", () => {
    expect(placeStackBand("99", UnitMappingSchema.parse({}), geometry, square)).toBeNull();
  });

  it("orientedBoxRing is CCW and centered at the point", () => {
    const ring = orientedBoxRing([10, 0], [0, -1], 8, 4);
    expect(ringSignedArea(ring)).toBeCloseTo(32);
    const [cx, cy] = ringCentroid(ring);
    expect(cx).toBeCloseTo(10);
    expect(cy).toBeCloseTo(0);
  });
});

describe("floorBand", () => {
  // The Leo: 21 floors of 3.1 m over a 4 m ground storey, on no base; its roof is at 69.1 m.
  const leo = BuildingGeometrySchema.parse({ floors: 21, floorHeightM: 3.1, groundFloorOffsetM: 4 });
  // Exhibit on Superior: 34 floors of 3.1 m over a 5 m ground storey; its floor map puts apartments
  // in the base on floor 2.
  const exhibit = BuildingGeometrySchema.parse({ floors: 34, floorHeightM: 3.1, groundFloorOffsetM: 5 });
  const heights = (band: ReturnType<typeof floorBand>) =>
    band && {
      tower: [band.tower.zMin, band.tower.zMax].map((z) => Number(z.toFixed(6))),
      base: band.base.map((run) => [run.zMin, run.zMax].map((z) => Number(z.toFixed(6)))),
    };

  it("rings the tower from the bottom of the lowest floor taken in to the top of the highest", () => {
    expect(heights(floorBand(5, 5, leo))).toEqual({ tower: [16.4, 19.5], base: [] });
    expect(heights(floorBand(null, 3, leo))).toEqual({ tower: [4, 13.3], base: [] });
    expect(heights(floorBand(-3, null, leo))).toEqual({ tower: [4, 69.1], base: [] });
  });

  it("stops at the roof where the range runs past the top, as where it is left open", () => {
    const roof = leo.groundFloorOffsetM + leo.floors * leo.floorHeightM;
    expect(floorBand(20, 25, leo)!.tower).toEqual({ zMin: 4 + 19 * 3.1, zMax: roof });
    expect(floorBand(20, null, leo)).toEqual(floorBand(20, 25, leo));
    expect(floorBand(21, 21, leo)!.tower.zMax).toBe(roof);
  });

  it("rings whole floors: 1.5 up starts at floor 2, and 1.5 to 2.5 is floor 2 alone", () => {
    expect(heights(floorBand(1.5, 2.5, leo))).toEqual({ tower: [7.1, 10.2], base: [] });
    expect(floorBand(1.5, null, leo)).toEqual(floorBand(2, null, leo));
    expect(floorBand(null, 3.9, leo)).toEqual(floorBand(null, 3, leo));
  });

  it("rings nothing where no filter is set or it takes in no floor", () => {
    expect(floorBand(null, null, leo)).toBeNull();
    for (const [lowest, highest] of [
      [22, null], // past the top
      [22, 25], // above the top
      [0, 0], // below the first floor
      [1.5, 1.7], // between two floors
      [12, 10], // the lowest above the highest
    ] as const) {
      expect(floorBand(lowest, highest, leo), `${lowest} to ${highest ?? "the top"}`).toBeNull();
    }
  });

  it("rings the base on the floors taken in where it holds apartments, and only there", () => {
    const onTwo = new Set([2]);
    expect(heights(floorBand(2, 2, exhibit, onTwo))).toEqual({ tower: [8.1, 11.2], base: [[8.1, 11.2]] });
    expect(floorBand(1.5, 2.5, exhibit, onTwo)).toEqual(floorBand(2, 2, exhibit, onTwo));
    expect(heights(floorBand(null, 4, exhibit, onTwo))).toEqual({ tower: [5, 17.4], base: [[8.1, 11.2]] });
    expect(floorBand(3, null, exhibit, onTwo)!.base).toEqual([]);
    expect(floorBand(1, 1, exhibit, onTwo)!.base).toEqual([]);
    // No floor map, no base apartments: the base is not ringed.
    expect(floorBand(2, 2, exhibit)!.base).toEqual([]);
  });

  it("rings each run of base floors as one span, cut where the range ends", () => {
    const inBase = new Set([2, 3, 5, 7, 8, 12]);
    const bottom = (floor: number) => Number((5 + (floor - 1) * 3.1).toFixed(6));
    expect(heights(floorBand(1, 9, exhibit, inBase))!.base).toEqual([
      [bottom(2), bottom(4)],
      [bottom(5), bottom(6)],
      [bottom(7), bottom(9)],
    ]);
    expect(heights(floorBand(3, 7, exhibit, inBase))!.base).toEqual([
      [bottom(3), bottom(4)],
      [bottom(5), bottom(6)],
      [bottom(7), bottom(8)],
    ]);
    // A run up to the top floor ends at the roof.
    const roof = exhibit.groundFloorOffsetM + exhibit.floors * exhibit.floorHeightM;
    expect(floorBand(30, null, exhibit, new Set([33, 34]))!.base).toEqual([{ zMin: 5 + 32 * 3.1, zMax: roof }]);
  });
});

describe("outlines joined, and a band round an outline", () => {
  const box = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  /** How far `p` lies from the edge of `ring`. */
  const fromEdge = (p: Vec2, ring: Vec2[]): number =>
    Math.min(
      ...ring.map((a, i) => {
        const b = ring[(i + 1) % ring.length]!;
        const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
        const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
      }),
    );
  /** How far each point of `edge`, every 5 cm along it, lies from the edge of `ring`. */
  const reachOf = (edge: Vec2[], ring: Vec2[]): number[] =>
    edge.flatMap((a, i) => {
      const b = edge[(i + 1) % edge.length]!;
      const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.05));
      return Array.from({ length: steps }, (_, k) => fromEdge([a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps], ring));
    });
  /** Points of the band (inside `outer`, outside `inner` and every gap), on a grid. */
  const bandPoints = (band: { outer: Vec2[]; inner: Vec2[]; gaps: Vec2[][] }, step: number): Vec2[] => {
    const [xs, ys] = [band.outer.map((p) => p[0]), band.outer.map((p) => p[1])];
    const points: Vec2[] = [];
    for (let x = Math.min(...xs) + step / 2; x < Math.max(...xs); x += step)
      for (let y = Math.min(...ys) + step / 2; y < Math.max(...ys); y += step) {
        const p: Vec2 = [x, y];
        if (pointInRing(p, band.outer) && !pointInRing(p, band.inner) && !band.gaps.some((g) => pointInRing(p, g))) {
          points.push(p);
        }
      }
    return points;
  };

  it("joins outlines that share an edge, and keeps the outer of two nested ones", () => {
    const joined = unionOutlines([box(0, 0, 10, 10), box(10, 0, 20, 10)]);
    expect(joined).toHaveLength(1);
    expect(ringSignedArea(joined[0]!)).toBeCloseTo(200, 6);
    expect(joined[0]!).toHaveLength(4); // the shared edge's corners lie on straight lines: dropped
    const nested = unionOutlines([box(2, 2, 4, 4), box(0, 0, 10, 10)]);
    expect(nested).toEqual([normalizeRing(box(0, 0, 10, 10))]);
  });

  it("gives one outline per group that does not touch, the largest first", () => {
    const apart = unionOutlines([box(0, 0, 1, 1), box(5, 5, 8, 8)]);
    expect(apart.map((r) => ringSignedArea(r))).toEqual([9, 1]);
  });

  it("joins overlapping outlines through the points where their edges cross", () => {
    const [joined, ...rest] = unionOutlines([box(0, 0, 2, 2), box(1, 1, 3, 3)]);
    expect(rest).toEqual([]);
    expect(ringSignedArea(joined!)).toBeCloseTo(7, 9);
    for (const crossing of [
      [2, 1],
      [1, 2],
    ]) {
      expect(joined!.some((p) => Math.hypot(p[0] - crossing[0]!, p[1] - crossing[1]!) < 1e-9)).toBe(true);
    }
    expect(isSimpleRing(joined!)).toBe(true);
  });

  it("closes a gap or an overlap of a few centimetres between outlines drawn to abut, leaving no slit", () => {
    // A podium drawn beside a tower: its west edge 5 cm off the tower's east edge at one end, 4 cm into it at the other.
    const tower = box(0, 0, 10, 30);
    const podium: Vec2[] = [
      [10.05, -1],
      [25, -1],
      [25, 31],
      [9.96, 31],
    ];
    const joined = unionOutlines([tower, podium]);
    expect(joined).toHaveLength(1);
    expect(isSimpleRing(joined[0]!)).toBe(true);
    // No corner of the joined outline lies within the tower's east face, where the two meet.
    expect(joined[0]!.filter((p) => p[0] > 9 && p[0] < 11 && p[1] > 0.3 && p[1] < 29.7)).toEqual([]);
    expect(ringSignedArea(joined[0]!)).toBeCloseTo(300 + 15 * 32, -1);
    // Taken exactly, the two would meet in a single point at most, leaving a slit or two outlines.
    const exact = unionOutlines([tower, podium], 0);
    expect(exact.length !== 1 || !isSimpleRing(exact[0]!) || exact[0]!.some((p) => p[0] > 9 && p[0] < 11 && p[1] > 0.3 && p[1] < 29.7)).toBe(true);
    // A podium whose corners lie 5 cm off the tower's, beyond the ends of its walls: they are taken to be the tower's.
    const offCorner = unionOutlines([tower, [[10.03, -0.04], [25, -0.04], [25, 30.04], [10.03, 30.04]]]);
    expect(offCorner).toHaveLength(1);
    expect(offCorner[0]!.filter((p) => p[0] > 9.9 && p[0] < 10.1)).toEqual([
      [10, 0],
      [10, 30],
    ]);
  });

  it("takes an outline that crosses itself as the ground it closes round", () => {
    const bowTie: Vec2[] = [
      [0, 0],
      [2, 2],
      [2, 0],
      [0, 2],
    ];
    expect(isSimpleRing(bowTie)).toBe(false);
    expect(unionOutlines([bowTie]).map((r) => ringSignedArea(r))).toEqual([1, 1]);
  });

  it("joins an outline that touches itself, runs back along itself, or narrows to a needle", () => {
    // A corner (15, 20) on the outline's own top edge: the notch it cuts is left out.
    const touch: Vec2[] = [[0, 0], [20, 0], [20, 20], [10, 20], [10, 10], [15, 20], [0, 20]];
    // The bottom edge runs to 20, back to 15, then on to 25.
    const back: Vec2[] = [[0, 0], [20, 0], [15, 0], [25, 0], [25, 30], [0, 30]];
    // A spike whose corner (5, 0.0015) lies 1.5 mm from the outline's own bottom edge, and a notch whose tip stops 0.5 mm short of it.
    const needle: Vec2[] = [[20, 0], [5, 0.0015], [5, 10], [0, 10], [0, 0]];
    const waist: Vec2[] = [[0, 0], [20, 0], [20, 20], [15, 20], [10, 0.0005], [5, 20], [0, 20]];
    for (const [name, ring, area] of [
      ["touch", touch, 375],
      ["back", back, 750],
      ["needle", needle, 50 + (15 * 0.0015) / 2],
      ["waist", waist, 400 - (10 * 19.9995) / 2],
    ] as const) {
      const joined = unionOutlines([ring]);
      expect(joined, name).toHaveLength(1);
      expect(ringSignedArea(joined[0]!), name).toBeCloseTo(area, 6);
    }
    // A notch whose tip reaches the bottom edge: an outline either side of it, the two meeting at the tip.
    const pinched: Vec2[] = [[0, 0], [20, 0], [20, 20], [15, 20], [10, 0], [5, 20], [0, 20]];
    expect(unionOutlines([pinched]).map((r) => ringSignedArea(r))).toEqual([150, 150]);
  });

  it("keeps a narrow neck or strip of one outline whole: its own corners are not snapped together", () => {
    const w = 0.2;
    // Two 10 × 4.5 m blocks joined by a neck 1 m long and 20 cm wide, its corners facing each other across it.
    const neck: Vec2[] = [
      [0, 0], [10, 0], [10, 4.5], [5 + w / 2, 4.5], [5 + w / 2, 5.5], [10, 5.5],
      [10, 10], [0, 10], [0, 5.5], [5 - w / 2, 5.5], [5 - w / 2, 4.5], [0, 4.5],
    ];
    // A notch whose tip stops 0.5 mm above a corner of the bottom edge.
    const overCorner: Vec2[] = [[0, 0], [10, 0], [20, 0], [20, 15], [10, 0.0005], [0, 15]];
    for (const [name, ring, area] of [
      ["neck", neck, 90 + w],
      ["over a corner", overCorner, 300 - (20 * (15 - 0.0005)) / 2],
      ["strip", box(0, 0, 40, w), 40 * w],
    ] as const) {
      const joined = unionOutlines([ring]);
      expect(joined, name).toHaveLength(1);
      expect(ringSignedArea(joined[0]!), name).toBeCloseTo(area, 6);
    }
    // The strip beside another outline that keeps well away from it.
    expect(unionOutlines([box(0, 0, 30, 30), box(50, 0, 90, w)]).map((r) => ringSignedArea(r))).toEqual([900, 40 * w]);
  });

  it("joins a base whose neck has both its corners near one corner of the tower, given first, without pinching it", () => {
    // The base's 20 cm neck stops 5 cm short of the tower's corner, a corner of it 11 cm from that corner on either
    // side. The first is taken to be the tower's corner; the second, then, is not, but lies on the tower's wall. Taken
    // to be the tower's corner as well, it would pinch the neck to a point there, and the base would come away.
    const base: Vec2[] = [[10.05, 10.1], [10.05, 9.9], [20, 9.9], [20, 0], [30, 0], [30, 20], [20, 20], [20, 10.1]];
    const joined = unionOutlines([box(0, 0, 10, 10), base]);
    expect(joined).toHaveLength(1);
    // The tower, the block and the neck, less a sliver of the neck where it narrows to its first corner.
    expect(ringSignedArea(joined[0]!)).toBeCloseTo(100 + 200 + 9.95 * 0.2, 0);
    for (const p of [[10.5, 9.95], [15, 9.95], [15, 10], [19.9, 10.05]] as Vec2[]) expect(pointInRing(p, joined[0]!), `${p}`).toBe(true);
  });

  it("tells a simple ring from one that crosses or touches itself", () => {
    expect(isSimpleRing(box(0, 0, 1, 1))).toBe(true);
    expect(
      isSimpleRing([
        [0, 0],
        [4, 0],
        [4, 4],
        [2, 0],
        [0, 4],
      ]),
    ).toBe(false);
  });

  // An L, with an outside corner on an arc and an inside corner (at 10, 10).
  const ell: Vec2[] = [
    [0, 0],
    [30, 0],
    [30, 10],
    [10, 10],
    [10, 30],
    [0, 30],
  ];

  it("bands an outline at the same width all the way round, on arcs round its outside corners", () => {
    const band = bandRound(ell, 4);
    expect(band.inner).toEqual(normalizeRing(ell));
    expect(band.gaps).toEqual([]);
    expect(isSimpleRing(band.outer)).toBe(true);
    // Every corner of the band's edge lies 4 m out (a corner snapped onto a strip's edge, a few cm less).
    for (const p of band.outer) {
      expect(fromEdge(p, ell)).toBeGreaterThan(3.9);
      expect(fromEdge(p, ell)).toBeLessThan(4 + 1e-9);
    }
    // And all the band's ground is within 4 m of the outline, round the outside corner too.
    const points = bandPoints(band, 0.5);
    expect(Math.max(...points.map((p) => fromEdge(p, ell)))).toBeLessThan(4 + 1e-9);
    expect(points.some((p) => p[0] > 30 && p[1] > 10)).toBe(true); // the arc round the corner at 30, 10
    // The inside corner is filled to its mitre, 4 m out from both walls.
    expect(pointInRing([13.9, 13.9], band.outer)).toBe(true);
    expect(pointInRing([14.1, 14.1], band.outer)).toBe(false);
  });

  it("bands a recess where pushing each edge out on its own would fold the band over itself", () => {
    // Old Town Park's second building (OSM, plan metres): its north-west corner is cut away, 8.5 m by 8 m. The step's
    // floor is drawn in two pieces, and the first, 4 m long, is shorter than the band is wide: with each edge pushed
    // out on its own, that piece runs backwards, folding the band over itself.
    const stepped: Vec2[] = [
      [373.4, 383.2],
      [362.5, 383],
      [362.3, 391],
      [314.8, 389.9],
      [314.9, 381.7],
      [310.8, 381.6],
      [306.4, 381.6],
      [307.6, 325.6],
      [342.1, 326.3],
      [341.4, 357.9],
      [373.9, 358.6],
    ];
    expect(isSimpleRing(offsetRing(stepped, 5))).toBe(false);
    const band = bandRound(stepped, 5);
    expect(band.inner).toEqual(normalizeRing(stepped));
    expect(isSimpleRing(band.outer)).toBe(true);
    expect(Math.max(...bandPoints(band, 0.5).map((p) => fromEdge(p, stepped)))).toBeLessThan(5 + 1e-9);
    // It covers the ground 4.7 m out from every wall, the step's short pieces too, and round every outside corner.
    const out = pointsOut(stepped, 4.7).filter((p) => !pointInRing(p, stepped) && fromEdge(p, stepped) > 0.01);
    expect(out.length).toBeGreaterThan(400);
    for (const p of out) expect(inBand(band, p), `${p}`).toBe(true);
  });

  it("keeps the band's edge 5 m out to within a few centimetres where a step is about as deep as the band", () => {
    // Two OSM outlines from the skyline (plan metres) where the band's edge strayed furthest from 5 m when its pieces
    // were snapped 25 cm together: out to 5.29 m past the first's 5 m step, in to 4.73 m along the second's short jogs.
    const stepped: Vec2[] = [
      [-859.3, -2148.8], [-859.7, -2133.6], [-860, -2121.6], [-783.2, -2120.5], [-783.1, -2152.6], [-820.6, -2153.2], [-820.8, -2148],
    ];
    const jogged: Vec2[] = [
      [-533.4, 27.8], [-524.5, 33.2], [-525, 34.3], [-485.2, 58.1], [-477.7, 45.7], [-479.4, 44.7], [-460.3, 14.2], [-458.3, 15.5],
      [-393.9, -87.9], [-343.3, -169.5], [-340.4, -261.1], [-339.4, -294], [-384.3, -295.3], [-396.8, -226.6], [-467, -125.9],
      [-494.7, -79], [-504.1, -63.2], [-521.5, -24.3], [-521, -24], [-516, -20.7], [-520.1, -14], [-518, -12.6], [-528.1, 14.1],
      [-526.5, 15.2], [-527.9, 17.7], [-529.4, 16.9],
    ];
    for (const [name, ring] of [["stepped", stepped], ["jogged", jogged]] as const) {
      const band = bandRound(ring, 5);
      expect(band.inner, name).toEqual(normalizeRing(ring));
      expect(isSimpleRing(band.outer), name).toBe(true);
      // Every point of the band's edge, every 5 cm: 5 m from the outline, less a chord's sag round a corner's arc.
      const along = reachOf(band.outer, ring);
      expect(Math.max(...along), name).toBeLessThan(5.01);
      expect(Math.min(...along), name).toBeGreaterThan(4.95);
    }
  });

  it("bands an outline whose corners lie a few millimetres apart as it bands one without them", () => {
    // A corner cut off 3 mm long, and a slot 3 mm wide and 12 m deep. The band's pieces are joined taking corners
    // under 5 mm apart as one, an outline's own corners too: else they fail to join round the cut, and the band falls
    // back to the hull's, 7 m out past that corner, or a sliver of the slot's ground is left out of the band.
    const e = 0.003;
    const cut: Vec2[] = [[0, 0], [20 - e, 0], [20, e], [20, 10], [0, 10]];
    const slot: Vec2[] = [[0, 0], [30, 0], [30, 20], [15 + e / 2, 20], [15 + e / 2, 8], [15 - e / 2, 8], [15 - e / 2, 20], [0, 20]];
    const inSlot: Vec2[] = [9, 11, 13, 15, 17, 19].map((y): Vec2 => [15, y]);
    for (const deg of [0, 7, 30, 45, 63, 90, 135, 200]) {
      const [cos, sin] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
      const turn = (r: Vec2[]): Vec2[] => r.map(([x, y]): Vec2 => [cos * x - sin * y, sin * x + cos * y]);
      for (const [name, ring] of [[`cut corner, turned ${deg} degrees`, turn(cut)], [`slot, turned ${deg} degrees`, turn(slot)]] as const) {
        const band = bandRound(ring, 5);
        expect(band.inner, name).toEqual(normalizeRing(ring));
        expect(isSimpleRing(band.outer), name).toBe(true);
        expect(band.gaps, name).toEqual([]);
        const along = reachOf(band.outer, ring);
        expect(Math.max(...along), name).toBeLessThan(5.01);
        expect(Math.min(...along), name).toBeGreaterThan(4.95);
      }
      const band = bandRound(turn(slot), 5);
      for (const p of turn(inSlot)) expect(inBand(band, p), `${p}, turned ${deg} degrees`).toBe(true);
    }
  });

  it("leaves out a courtyard the band closes round without covering it", () => {
    // A U whose arms come within 6 m of each other at the opening: a 5 m band closes it.
    const u: Vec2[] = [
      [0, 0],
      [60, 0],
      [60, 60],
      [33, 60],
      [33, 50],
      [50, 50],
      [50, 10],
      [10, 10],
      [10, 50],
      [27, 50],
      [27, 60],
      [0, 60],
    ];
    const band = bandRound(u, 5);
    expect(band.inner).toEqual(normalizeRing(u));
    expect(band.gaps).toHaveLength(1);
    expect(pointInRing([30, 30], band.gaps[0]!)).toBe(true);
    expect(pointInRing([30, 30], band.outer)).toBe(true);
    expect(Math.max(...bandPoints(band, 0.5).map((p) => fromEdge(p, u)))).toBeLessThan(5 + 1e-9);
    // It covers the ground 4.7 m out from every wall, the courtyard's included, and round every outside corner.
    const out = pointsOut(u, 4.7).filter((p) => !pointInRing(p, u) && fromEdge(p, u) > 0.01);
    expect(out.some((p) => p[0] > 10 && p[0] < 50 && p[1] > 10 && p[1] < 50)).toBe(true);
    for (const p of out) expect(inBand(band, p), `${p}`).toBe(true);
  });
});

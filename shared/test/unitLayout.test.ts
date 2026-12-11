import { describe, expect, it } from "vitest";
import { makeBoxRing, placeUnit, type Vec2 } from "../src/placement";
import { BuildingGeometrySchema, UnitMappingSchema, type Facing } from "../src/types";
import {
  BED_WIDTH_M,
  baseFloors,
  distanceToRing,
  facadeFacing,
  layoutListings,
  markPositionNote,
  nearestFacade,
  partAt,
  placementOfMark,
  selectionFacing,
  ringFacades,
  type ExactPosition,
  type LayoutListing,
  type TowerBaseOutline,
  type UnitMark,
} from "../src/unitLayout";

// A 40 m × 40 m tower centred on the origin: faces at x = ±20, y = ±20.
const ring = makeBoxRing(0, 0, 40, 40);
const geometry = BuildingGeometrySchema.parse({ floors: 10, floorHeightM: 3, groundFloorOffsetM: 6 });
const mapping = UnitMappingSchema.parse({
  stackDigits: 2,
  stackFromPlanRegex: "Unit\\s*(\\d+)",
  stacks: {
    "01": { facing: "N", u: 0.5 },
    "02": { facing: "E", u: 0.5 },
    "03": { facing: "N", u: 0.5 },
    "04": { facing: "N", u: 0.5 },
  },
});

const unit = (unitNumber: string | null, beds: number | null = 1, floorplanName = "A1"): LayoutListing => ({
  unitNumber,
  floorplanName,
  beds,
});
const layout = (
  listings: LayoutListing[],
  exactFor?: (u: string) => ExactPosition | undefined,
  base?: TowerBaseOutline,
): UnitMark[] =>
  layoutListings({ listings, mapping, geometry, ring, ...(exactFor ? { exactFor } : {}), ...(base ? { base } : {}) });
/** A place on the building's floor map. */
const at = (point: Vec2, facing: Facing | null, floor: number, floorLabel?: string): ExactPosition => ({
  point,
  facing,
  floor,
  ...(floorLabel ? { floorLabel } : {}),
});
// The lot the tower stands on reaches 20 m further east: a low wing, 12 m high.
const wing: TowerBaseOutline = { ring: makeBoxRing(10, 0, 60, 40), heightM: 12 };

describe("layoutListings", () => {
  it("puts a unit on its floor and on the face its stack is mapped to (approximate)", () => {
    const [m] = layout([unit("0501", 0)]);
    expect(m).toMatchObject({
      key: "u:0501",
      kind: "plate",
      confidence: "stack",
      floor: 5,
      zMin: 18, // 6 m podium + four 3 m floors below
      zMax: 21,
      facing: "N",
      widthM: BED_WIDTH_M[0],
    });
    expect(m!.center![0]).toBeCloseTo(0);
    expect(m!.center![1]).toBeCloseTo(20);
    expect(m!.normal![1]).toBeCloseTo(1);
    // The tangent runs along the facade.
    expect(Math.abs(m!.tangent![0])).toBeCloseTo(1);
    expect(m!.tangent![1]).toBeCloseTo(0);
  });

  it("claims only a floor when the stack is not mapped to a side", () => {
    const [m] = layout([unit("0709")]);
    expect(m).toMatchObject({ kind: "belt", confidence: "floor-only", floor: 7, facing: null, center: null });
    expect(m!.note).toBe("stack 09 is not mapped to a side of the building");
    expect(m!.beltSlot).toEqual([0, 1]);
  });

  it("shares a floor's band between several floor-only listings", () => {
    const marks = layout([unit("0709"), unit("0710"), unit("0811")]);
    expect(marks.map((m) => m.beltSlot)).toEqual([
      [0, 2],
      [1, 2],
      [0, 1],
    ]);
  });

  it("draws a floor-plan stack as a riser up its face, floor unknown", () => {
    const [m] = layout([unit(null, 0, "Large Studio - Unit 02")]);
    expect(m).toMatchObject({
      key: "fp:0:Large Studio - Unit 02",
      kind: "riser",
      confidence: "stack",
      floor: null,
      zMin: 6,
      zMax: 36,
      facing: "E",
    });
    expect(m!.center![0]).toBeCloseTo(20);
  });

  it("never invents a position: unknown floors and unmapped plans stay unplaced, with the reason", () => {
    const marks = layout([unit("1501"), unit(null, 2, "Penthouse"), unit("PH")]);
    expect(marks.map((m) => [m.kind, m.confidence])).toEqual([
      ["unplaced", "none"],
      ["unplaced", "none"],
      ["unplaced", "none"],
    ]);
    expect(marks[0]!.note).toBe("floor 15 is outside this 10-floor model");
    expect(marks[1]!.note).toMatch(/publishes no unit number or floor/);
    expect(marks.every((m) => m.center === null && m.zMin === null)).toBe(true);
    // Without a unit-number scheme nothing can be placed at all.
    const bare = layoutListings({ listings: [unit("0501")], mapping: undefined, geometry, ring });
    expect(bare[0]).toMatchObject({ kind: "unplaced", note: "no unit-number scheme is configured for this building" });
  });

  it("keeps a key for rows whose bed count the site does not publish", () => {
    const [m] = layout([unit(null, null, "Townhome")]);
    expect(m!.key).toBe("fp:null:Townhome");
    expect(m!.widthM).toBe(BED_WIDTH_M[1]);
  });
});

describe("layoutListings: apartments on the building's floor map", () => {
  it("puts an apartment on its floor, on the face its outer wall looks out of, level with that wall", () => {
    // 3 m inside the east face, a little north of centre, on floor 6.
    const [m] = layout([unit("0609", 2)], () => at([17, 5], "E", 6));
    expect(m).toMatchObject({
      kind: "plate",
      confidence: "exact",
      part: "tower",
      floor: 6,
      zMin: 21,
      zMax: 24,
      facing: "E",
      normal: [1, 0],
      widthM: BED_WIDTH_M[2],
      setbackM: 3,
    });
    expect(m!.center![0]).toBeCloseTo(20);
    expect(m!.center![1]).toBeCloseTo(5);
  });

  it("takes the floor from the map, not from the unit number, and keeps the building's own name for it", () => {
    // Exhibit on Superior's mezzanine: its "4M" is the fifth storey.
    const mezzanine = () => at([0, 18], "N", 5, "4M");
    const [m] = layout([unit("04M02")], mezzanine);
    expect(m).toMatchObject({ kind: "plate", confidence: "exact", floor: 5, floorLabel: "4M", facing: "N", zMin: 18 });
    // The map needs no unit-number scheme at all.
    const [bare] = layoutListings({ listings: [unit("04M02")], mapping: undefined, geometry, ring, exactFor: mezzanine });
    expect(bare).toMatchObject({ kind: "plate", confidence: "exact", floor: 5 });
  });

  it("uses the face the wall looks out of, not the nearest face", () => {
    // 10 m from the west face and 30 m from the east one — but its windows look east.
    const [m] = layout([unit("0501")], () => at([-10, 0], "E", 5));
    expect(m).toMatchObject({ kind: "plate", confidence: "exact", facing: "E", setbackM: 30 });
    expect(m!.center![0]).toBeCloseTo(20);
    expect(m!.center![1]).toBeCloseTo(0);
  });

  it("lets a wall that looks diagonally sit on either face beside it, the nearer one", () => {
    expect(layout([unit("0501")], () => at([5, 18], "NE", 5))[0]).toMatchObject({ facing: "N" });
    expect(layout([unit("0501")], () => at([18, 5], "NE", 5))[0]).toMatchObject({ facing: "E" });
  });

  it("measures a wall in front of the face drawn as a negative setback", () => {
    // 1 m outside the drawn east face: still the tower (OpenStreetMap and the map disagree by that much).
    const [m] = layout([unit("0501")], () => at([21, 0], "E", 5));
    expect(m).toMatchObject({ kind: "plate", part: "tower", facing: "E", setbackM: -1 });
  });

  it("claims only the floor when no face drawn looks the way the wall does, or the map gives it no outer wall", () => {
    // A slab 40 m long and 4 m deep: its 4 m ends are too short to be faces.
    const slab = makeBoxRing(0, 0, 40, 4);
    const marks = layoutListings({
      listings: [unit("0501"), unit("0502")],
      mapping,
      geometry,
      ring: slab,
      exactFor: (u) => (u === "0501" ? at([19, 0], "E", 5) : at([0, 0], null, 5)),
    });
    expect(marks[0]).toMatchObject({ kind: "belt", confidence: "floor-only", floor: 5, center: null, facing: null });
    expect(marks[0]!.note).toBe(
      "no face of the tower drawn here looks E, the way its outer wall does, so no side is claimed",
    );
    // Stack 02 is mapped to the east face: the map's word wins all the same.
    expect(marks[1]).toMatchObject({ kind: "belt", confidence: "floor-only", floor: 5 });
    expect(marks[1]!.note).toBe("the building's floor map gives it no outer wall, so no side is claimed");
    expect(marks.map((m) => m.beltSlot)).toEqual([
      [0, 2],
      [1, 2],
    ]);
  });

  it("never draws an apartment the map puts outside the outline drawn, or outside the model's floors", () => {
    const marks = layout([unit("0501"), unit("0502"), unit("0503")], (u) =>
      u === "0501" ? at([30, 0], "E", 5) : u === "0502" ? at([0, 18], "N", 12, "11M") : at([0, 18], "N", 0),
    );
    expect(marks.map((m) => [m.kind, m.confidence])).toEqual([
      ["unplaced", "none"],
      ["unplaced", "none"],
      ["unplaced", "none"],
    ]);
    expect(marks[0]!.note).toBe("the building's floor map puts it outside the outline drawn here");
    expect(marks[1]!.note).toBe("the building's floor map puts it on floor 11M, outside this 10-floor model");
    expect(marks[2]!.note).toBe("the building's floor map puts it on floor 0, outside this 10-floor model");
    expect(marks.every((m) => m.center === null && m.zMin === null)).toBe(true);
  });

  it("puts an apartment in the base beside the tower on the base's face", () => {
    const [m] = layout([unit("0201", 1)], () => at([37, 0], "E", 2), wing);
    expect(m).toMatchObject({
      kind: "plate",
      confidence: "exact",
      part: "base",
      floor: 2,
      zMin: 9,
      zMax: 12,
      facing: "E",
      setbackM: 3,
    });
    expect(m!.center![0]).toBeCloseTo(40);
    expect(m!.center![1]).toBeCloseTo(0);
    // Without the base drawn, there is no wall to put it on.
    expect(layout([unit("0201")], () => at([37, 0], "E", 2))[0]).toMatchObject({
      kind: "unplaced",
      note: "the building's floor map puts it outside the outline drawn here",
    });
  });

  it("keeps an apartment in the base off the picture when it is above the base drawn, or has no side", () => {
    const marks = layout(
      [unit("0301"), unit("0202")],
      (u) => (u === "0301" ? at([37, 0], "E", 3) : at([37, 0], null, 2)),
      wing,
    );
    expect(marks.map((m) => m.kind)).toEqual(["unplaced", "unplaced"]);
    expect(marks[0]!.note).toBe(
      "the building's floor map puts it beside the tower on floor 3, above the 12 m base drawn here",
    );
    expect(marks[1]!.note).toBe(
      "it is in the base beside the tower, and the building's floor map gives it no outer wall",
    );
  });

  it("lays marks in the base out along the base's faces, apart from the tower's", () => {
    // Same floor, both looking east: one on the tower's east face, one on the base's, level with it.
    const marks = layout(
      [unit("0201", 2), unit("0203", 2)],
      (u) => (u === "0201" ? at([18, 0], "E", 2) : at([38, 0], "E", 2)),
      wing,
    );
    expect(marks.map((m) => m.part)).toEqual(["tower", "base"]);
    expect(marks[0]!.center![0]).toBeCloseTo(20);
    expect(marks[1]!.center![0]).toBeCloseTo(40);
    // Neither was moved or narrowed for the other.
    expect(marks.every((m) => Math.abs(m.center![1]) < 1e-6 && m.widthM === BED_WIDTH_M[2])).toBe(true);
  });
});

describe("markPositionNote", () => {
  it("says nothing of a mark on the face its wall looks out of, unless that wall is set well back from it", () => {
    const [onFace, setBack, slightly] = layout([unit("0501"), unit("0601"), unit("0701")], (u) =>
      u === "0501" ? at([0, 18], "N", 5) : u === "0601" ? at([0, -10], "N", 6) : at([0, 17], "N", 7),
    );
    expect(markPositionNote(onFace!)).toBeNull();
    // 30 m behind the north face: the floor steps back from the outline drawn.
    expect(markPositionNote(setBack!)).toBe("set back 30 m from this face");
    // 3 m is how far apart the outline drawn and the floor map may be.
    expect(markPositionNote(slightly!)).toBeNull();
  });

  it("qualifies every other kind of mark", () => {
    const [estimated, belt, riser, unplaced] = layout([
      unit("0501", 0),
      unit("0709"),
      unit(null, 0, "Large Studio - Unit 02"),
      unit("1501"),
    ]);
    expect(markPositionNote(estimated!)).toBe("side estimated");
    expect(markPositionNote(belt!)).toBe("floor 7, side unknown");
    expect(markPositionNote(riser!)).toBe("floor not published, side estimated");
    expect(markPositionNote(unplaced!)).toBe("not placed on the tower");
    // A floor the building names otherwise, by its name.
    const [mezzanine] = layoutListings({
      listings: [unit("04M02")],
      mapping,
      geometry,
      ring: makeBoxRing(0, 0, 40, 4),
      exactFor: () => at([0, 0], null, 5, "4M"),
    });
    expect(markPositionNote(mezzanine!)).toBe("floor 4M, side unknown");
  });
});

describe("placementOfMark", () => {
  it("puts the beacon just inside the mark, the view at its windows and the band on its floor", () => {
    const [m] = layout([unit("0609", 2)], () => at([17, 5], "E", 6));
    const p = placementOfMark(m!);
    expect(p).toMatchObject({ floor: 6, confidence: "exact", floorSlab: { zMin: 21, zMax: 24 } });
    expect(p.marker![0]).toBeCloseTo(18);
    expect(p.marker![1]).toBeCloseTo(5);
    expect(p.marker![2]).toBeCloseTo(22.5);
    expect(p.viewCamera!.position[0]).toBeCloseTo(20.5);
    expect(p.viewCamera!.position[1]).toBeCloseTo(5);
    expect(p.viewCamera!.position[2]).toBeCloseTo(22.5);
    expect(p.viewCamera!.dir).toEqual([1, 0, 0]);
    expect(p.onBase).toBeUndefined();
  });

  it("says when the apartment is in the base, so that the base's floor is banded", () => {
    const [m] = layout([unit("0201")], () => at([37, 0], "E", 2), wing);
    expect(placementOfMark(m!)).toMatchObject({ confidence: "exact", onBase: true, floorSlab: { zMin: 9, zMax: 12 } });
  });

  it("bands the floor of a floor-only mark without a beacon, and gives nothing for an unplaced one", () => {
    const [belt, none] = layout([unit("0709"), unit("1501")]);
    expect(placementOfMark(belt!)).toEqual({
      floor: 7,
      confidence: "floor-only",
      marker: null,
      floorSlab: { zMin: 24, zMax: 27 },
      viewCamera: null,
    });
    expect(placementOfMark(none!)).toEqual({
      floor: null,
      confidence: "none",
      marker: null,
      floorSlab: null,
      viewCamera: null,
    });
  });

  it("keeps an approximate mark approximate", () => {
    expect(placementOfMark(layout([unit("0501", 0)])[0]!).confidence).toBe("stack");
  });
});

describe("baseFloors", () => {
  it("names the floors on which the floor map puts apartments in the base, up to the base's top", () => {
    const positions = [
      at([37, 0], "E", 2), // in the base: floor 2
      at([18, 0], "E", 1), // in the tower: not the base's
      at([37, 10], null, 3), // beside the tower, above the 12 m base
      at([70, 0], "E", 1), // outside both
      at([37, -10], "S", 0), // outside the model's floors
    ];
    expect([...baseFloors(positions, geometry, ring, wing)]).toEqual([2]);
    expect(partAt([37, 0], ring, wing)).toBe("base");
    expect(partAt([18, 0], ring, wing)).toBe("tower");
    expect(partAt([70, 0], ring, wing)).toBeNull();
    // Without a base drawn, no floor goes round one.
    expect(baseFloors(positions, geometry, ring, null).size).toBe(0);
    expect(partAt([37, 0], ring, null)).toBeNull();
  });
});

describe("layoutListings: marks that would overlap", () => {
  const span = (m: UnitMark): [number, number] => [m.center![0] - m.widthM / 2, m.center![0] + m.widthM / 2];

  it("spreads approximate marks that share a floor and a spot, inside the facade", () => {
    // Stacks 01, 03 and 04 are all mapped to the middle of the north face.
    const marks = layout([unit("0501", 2), unit("0503", 2), unit("0504", 2)]);
    const spans = marks.map(span).sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < spans.length; i++) {
      expect(spans[i]![0]).toBeGreaterThanOrEqual(spans[i - 1]![1] + 1 - 1e-6); // 1 m gap
    }
    for (const [lo, hi] of spans) {
      expect(lo).toBeGreaterThanOrEqual(-20);
      expect(hi).toBeLessThanOrEqual(20);
    }
    // Still on the north face, on their own floor.
    expect(marks.every((m) => m.facing === "N" && Math.abs(m.center![1] - 20) < 1e-6 && m.floor === 5)).toBe(true);
  });

  it("does not disturb marks on different floors", () => {
    const marks = layout([unit("0501", 2), unit("0603", 2)]);
    expect(marks.every((m) => Math.abs(m.center![0]) < 1e-6)).toBe(true);
    expect(marks.every((m) => m.widthM === BED_WIDTH_M[2])).toBe(true);
  });

  it("never moves an exact mark; the approximate one gives way", () => {
    const marks = layout([unit("0501", 1), unit("0503", 1)], (u) => (u === "0501" ? at([0, 18], "N", 5) : undefined));
    const exact = marks.find((m) => m.confidence === "exact")!;
    const approx = marks.find((m) => m.confidence === "stack")!;
    expect(exact.center![0]).toBeCloseTo(0);
    expect(Math.abs(approx.center![0])).toBeGreaterThanOrEqual(BED_WIDTH_M[1] + 1 - 1e-6);
  });

  it("keeps an exact mark on its face when the unit sits at the very end of it", () => {
    // A corner unit: 1 m inside the north face, 2.5 m from its east end. Centred on
    // its floor-plan position the 7 m glyph would stick 1 m out past the corner.
    const [corner] = layout([unit("0501", 1)], () => at([17.5, 19], "N", 5));
    expect(corner).toMatchObject({ kind: "plate", confidence: "exact", facing: "N", widthM: BED_WIDTH_M[1] });
    expect(corner!.center![1]).toBeCloseTo(20);
    expect(span(corner!)[1]).toBeLessThanOrEqual(20);
    // ...flush with that end, not pushed further along the face than it has to be.
    expect(span(corner!)[1]).toBeGreaterThan(19);

    // The same at the west end of the face; a mark that fits where it is does not move.
    const [west, mid] = layout([unit("0601", 1), unit("0701", 1)], (u) =>
      u === "0601" ? at([-18, 19], "N", 6) : at([11, 18], "N", 7),
    );
    expect(west!.facing).toBe("N");
    expect(span(west!)[0]).toBeGreaterThanOrEqual(-20);
    expect(span(west!)[0]).toBeLessThan(-19);
    expect(mid!.center![0]).toBeCloseTo(11);
    expect(mid!.widthM).toBe(BED_WIDTH_M[1]);
  });

  it("shrinks marks rather than letting them leave a facade that is too short", () => {
    // A slim 12 m face cannot hold four 10 m marks.
    const slim = makeBoxRing(0, 0, 12, 40);
    const marks = layoutListings({
      listings: [unit("0501", 2), unit("0503", 2), unit("0504", 2)],
      mapping,
      geometry,
      ring: slim,
    });
    for (const m of marks) {
      expect(m.widthM).toBeGreaterThanOrEqual(3);
      expect(m.widthM).toBeLessThan(BED_WIDTH_M[2]);
      expect(m.center![0] - m.widthM / 2).toBeGreaterThanOrEqual(-6 - 1e-6);
      expect(m.center![0] + m.widthM / 2).toBeLessThanOrEqual(6 + 1e-6);
    }
  });
});

describe("facade helpers", () => {
  // A 40 × 40 box with a 3 m notch cut into its north-east corner.
  const notched: Vec2[] = [
    [-20, -20],
    [20, -20],
    [20, 17],
    [17, 17],
    [17, 20],
    [-20, 20],
  ];

  it("measures real facades and ignores notches", () => {
    const facades = Object.fromEntries(ringFacades(notched).map((f) => [f.facing, f.lengthM]));
    expect(facades).toEqual({ S: 40, E: 37, N: 37, W: 40 });
  });

  it("attributes a point to the nearest real facade, not to a notch edge", () => {
    // Right at the notch: the 3 m edges are closer, but they are not facades.
    const hit = nearestFacade(notched, [18, 18])!;
    expect(["N", "E"]).toContain(hit.facing);
    expect(hit.edgeLengthM).toBe(37);
    expect(nearestFacade([[0, 0], [2, 0], [2, 2], [0, 2]], [1, 1])).toBeNull();
  });

  it("finds the face that looks a given way nearest to a point, and how far behind that face the point is", () => {
    expect(facadeFacing(notched, [10, 10], "E")).toMatchObject({ facing: "E", edgeLengthM: 37, setbackM: 10 });
    // A diagonal look: the nearer of the two faces beside it.
    expect(facadeFacing(notched, [10, 15], "NE")).toMatchObject({ facing: "N", setbackM: 5 });
    // The notch's 3 m east edge is nearer, but it is no face.
    const hit = facadeFacing(notched, [18, 18], "E")!;
    expect(hit).toMatchObject({ facing: "E", edgeLengthM: 37, setbackM: 2 });
    expect(hit.point).toEqual([20, 17]);
    // A slab whose ends are too short to be faces looks neither east nor west.
    expect(facadeFacing(makeBoxRing(0, 0, 40, 4), [19, 0], "E")).toBeNull();
    expect(facadeFacing(makeBoxRing(0, 0, 40, 4), [19, 0], "SE")).toMatchObject({ facing: "S" });
  });

  it("measures how far a point is from the area a ring encloses", () => {
    expect(distanceToRing([0, 0], notched)).toBe(0);
    expect(distanceToRing([30, 0], notched)).toBeCloseTo(10);
    // In the notch cut out of the corner: outside, 1.5 m from its walls.
    expect(distanceToRing([18.5, 18.5], notched)).toBeCloseTo(1.5);
  });
});

describe("selectionFacing", () => {
  // The compass names the side the selected unit's mark is drawn on — and
  // none for a band round its floor, whatever the stack table says.
  it("names no side for an apartment the floor map gives no outer wall, though its stack is mapped", () => {
    expect(mapping.stacks["01"]?.facing).toBe("N");
    const [belt] = layout([unit("0501")], () => at([0, 10], null, 5));
    expect(belt).toMatchObject({ kind: "belt", confidence: "floor-only" });
    expect(selectionFacing(belt!, placementOfMark(belt!))).toBeNull();
  });

  it("names the side the floor map's wall looks out of, over the stack table's", () => {
    const [plate] = layout([unit("0501")], () => at([20, 0], "E", 5));
    expect(plate).toMatchObject({ kind: "plate", confidence: "exact", facing: "E" });
    expect(selectionFacing(plate!, placementOfMark(plate!))).toBe("E");
  });

  it("names the side a stack mark is drawn on, and none for a stack the table does not map", () => {
    const [stack, unmapped] = layout([unit("0602"), unit("0605")]);
    expect(selectionFacing(stack!, null)).toBe("E");
    expect(unmapped).toMatchObject({ kind: "belt" });
    expect(selectionFacing(unmapped!, null)).toBeNull();
  });

  it("goes by the beacon's side for a unit with no mark, and names none without a beacon", () => {
    expect(selectionFacing(null, placeUnit("0602", mapping, geometry, ring))).toBe("E");
    expect(selectionFacing(null, placeUnit("0699", mapping, geometry, ring))).toBeNull();
    expect(selectionFacing(null, null)).toBeNull();
  });
});

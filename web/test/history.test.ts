import { describe, expect, it } from "vitest";
import type { BuildingHistory } from "../../shared/src/types";
import { cheapestPerRun, firstSeenBound } from "../src/lib/history";

type Sparkline = Pick<BuildingHistory, "runs" | "perUnit" | "perFloorplan" | "readSince">;

const [t1, t2, t3, t4] = ["2026-12-11T15:00:00Z", "2026-12-12T15:00:00Z", "2026-12-13T15:00:00Z", "2026-12-14T15:00:00Z"];
const plan = (minPrice: number, t: string) => ({ t, minPrice, avgPrice: minPrice, count: 1 });

/**
 * Stead 220 read one row per floor plan to 12 Dec and apartment by apartment
 * from 13 Dec: apartment 701 was part of "Large Studio - Unit 01" before,
 * penthouse 2809 was listed by number all along.
 */
const stead: Sparkline = {
  runs: [t1, t2, t3, t4],
  perUnit: {
    "2809": [t1, t2, t3, t4].map((t) => ({ t, price: 3410 })),
    "701": [
      { t: t3, price: 2575 },
      { t: t4, price: 2550 },
    ],
  },
  perFloorplan: {
    "Large Studio - Unit 01": [plan(2600, t1), plan(2575, t2), plan(2575, t3), plan(2400, t4)],
    "PH Medium Studio - Unit 2809": [t1, t2, t3, t4].map((t) => plan(3410, t)),
  },
  readSince: t3,
};
const listedNow = [
  { unitNumber: "701", floorplanName: "Large Studio - Unit 01" },
  { unitNumber: "2809", floorplanName: "PH Medium Studio - Unit 2809" },
];

describe("the card's sparkline", () => {
  it("stands in a plan's line for its apartments before the site was read apartment by apartment", () => {
    expect(cheapestPerRun(stead, listedNow, [0, 2])).toEqual([2600, 2575, 2575, 2550]);
    // Without that, the past is drawn from the penthouse the two readings share, and the line drops at the change.
    const { readSince: _, ...unmarked } = stead;
    expect(cheapestPerRun(unmarked, listedNow, [0, 2])).toEqual([3410, 3410, 2575, 2550]);
  });

  it("follows each apartment's own rent after the change, not the lowest its plan ever had", () => {
    // On 14 Dec the plan's lowest (2400) is an apartment no longer listed; 701 is at 2550.
    expect(cheapestPerRun(stead, listedNow, [0, 2]).at(-1)).toBe(2550);
  });

  it("draws floor-plan rows from their plan's line throughout, alongside numbered apartments", () => {
    const plansOnly: Sparkline = {
      runs: [t1, t2],
      perUnit: { "2809": [t1, t2].map((t) => ({ t, price: 3410 })) },
      perFloorplan: { "Large Studio - Unit 01": [plan(2600, t1), plan(2575, t2)] },
    };
    const rows = [
      { unitNumber: null, floorplanName: "Large Studio - Unit 01" },
      { unitNumber: "2809", floorplanName: "PH Medium Studio - Unit 2809" },
    ];
    expect(cheapestPerRun(plansOnly, rows, [0, 2])).toEqual([2600, 2575]);
  });

  it("counts every apartment ever listed when no sizes are chosen, and leaves out runs with nothing to show", () => {
    const history: Sparkline = {
      runs: [t1, t2, t3],
      perUnit: {
        "101": [{ t: t1, price: 2000 }],
        "202": [{ t: t3, price: 2500 }],
      },
      perFloorplan: {},
    };
    const now = [{ unitNumber: "202", floorplanName: "B" }];
    expect(cheapestPerRun(history, now, null)).toEqual([2000, 2500]);
    expect(cheapestPerRun(history, now, [1])).toEqual([2500]);
  });
});

describe("how long a listing has been listed", () => {
  it("is only a lower bound for a listing seen in the tracker's first reading, or in the first done the way it is now", () => {
    // Stead 220: watched since 11 Dec, read apartment by apartment since 13 Dec.
    const watched = { runs: [t1, t2, t3, t4], readSince: t3 };
    expect(firstSeenBound(watched, t1)).toBe("first-reading"); // a penthouse listed by number all along
    expect(firstSeenBound(watched, t2)).toBeNull(); // a penthouse that appeared on 12 Dec
    expect(firstSeenBound(watched, t3)).toBe("read-another-way"); // 701, inside its plan's row before
    expect(firstSeenBound(watched, t4)).toBeNull(); // 1501, listed on 14 Dec
    // Read the same way throughout: only the first reading.
    expect(firstSeenBound({ runs: [t1, t2, t3] }, t1)).toBe("first-reading");
    expect(firstSeenBound({ runs: [t1, t2, t3] }, t3)).toBeNull();
  });
});

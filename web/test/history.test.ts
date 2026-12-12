import { describe, expect, it } from "vitest";
import type { BuildingHistory, UnitFirstSeen } from "../../shared/src/types";
import { longDate, shortDate } from "../src/lib/format";
import {
  backTitle,
  cheapestPerRun,
  firstRentTitle,
  firstSeenFacts,
  firstSeenReason,
  LISTED_HEADER,
  listedAtLeast,
  listedTitle,
} from "../src/lib/history";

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
  // Old Town Park I #2603: in the tracker's first reading on 3 Aug, missing from its readings from 21 Nov, listed
  // again on 6 Dec. Old Town Park II #3004: listed at "$-1" on 2 Dec, with a price from 3 Dec.
  const firstReading: UnitFirstSeen = { firstSeen: "2026-08-03T15:24:15Z", firstPrice: 3809, firstTerm: 12, bound: "first-reading" };
  const away = { from: "2026-11-21T20:34:13Z", back: "2026-12-06T21:54:50Z", times: 1 };
  const backAgain: UnitFirstSeen = { ...firstReading, away };
  const pricedLater: UnitFirstSeen = { firstSeen: "2026-12-02T12:30:21Z", firstPrice: 3400, firstTerm: 13, firstPricedAt: "2026-12-03T16:38:36Z" };
  const watched: UnitFirstSeen = { firstSeen: t3, firstPrice: 3000 };

  it("gives the reason the unit may have been listed before the tracker first saw it, counting Chicago days", () => {
    expect(firstSeenReason(firstReading, shortDate)).toBe("it was in the tracker’s first reading of this building");
    expect(firstSeenReason({ firstSeen: t3, bound: "read-another-way" }, shortDate)).toBe(
      "the reading before it was done another way (a dashed line on the price chart) and may have recorded it differently",
    );
    // The Leo's real gap: 26 Nov at 5 pm to 30 Nov at 10:44 pm in Chicago is 4 days (5 by the UTC dates).
    expect(firstSeenReason({ firstSeen: "2026-12-01T04:44:00Z", bound: "unread-gap", readBefore: "2026-11-26T23:01:00Z" }, shortDate)).toBe(
      "the building’s last successful reading before it was Nov 26, 4 days earlier",
    );
    expect(firstSeenReason({ firstSeen: t3, bound: "unread-gap" }, shortDate)).toBe(
      "the building had gone 4 days or more without a successful reading",
    );
    expect(firstSeenReason(watched, shortDate)).toBeNull();
  });

  it("says “at least” only of a unit that may have been listed before and has not been missing since", () => {
    expect(listedAtLeast(firstReading)).toBe(true);
    expect(listedAtLeast({ bound: "unread-gap" })).toBe(true);
    expect(listedAtLeast(backAgain)).toBe(false);
    expect(listedAtLeast({ away })).toBe(false);
    expect(listedAtLeast(watched)).toBe(false);
  });

  it("words the Listed cell's title, the row detail and the Σ and BACK titles from what was compiled", () => {
    expect(listedTitle(firstReading, shortDate)).toBe(
      "First seen Aug 3 — it was in the tracker’s first reading of this building, so it may have been listed before then",
    );
    expect(listedTitle(backAgain, shortDate)).toBe(
      "First seen Aug 3 — it was in the tracker’s first reading of this building, so it may have been listed before then. Missing from the tracker’s readings from Nov 21; listed again Dec 6",
    );
    expect(listedTitle({ ...watched, away: { ...away, times: 2 } }, shortDate)).toBe(
      "First seen Dec 13. Missing from the tracker’s readings 2 times, the last from Nov 21; listed again Dec 6",
    );
    expect(listedTitle(pricedLater, shortDate)).toBe("First seen Dec 2. Listed with no price or no bed count until Dec 3");
    expect(listedTitle(watched, shortDate)).toBe("First seen Dec 13");

    expect(firstSeenFacts(backAgain, longDate)).toEqual([
      "First seen Aug 3, 2026 at $3,809 (12-mo lease) — it was in the tracker’s first reading of this building, so it may have been listed before then",
      "Missing from the tracker’s readings from Nov 21, 2026; listed again Dec 6, 2026",
    ]);
    expect(firstSeenFacts(pricedLater, longDate)).toEqual([
      "First seen Dec 2, 2026",
      "Listed with no price or no bed count until Dec 3, 2026, when it was $3,400 (13-mo lease)",
    ]);
    expect(firstSeenFacts(watched, longDate)).toEqual(["First seen Dec 13, 2026 at $3,000"]);

    // Σ: against the first rent in the table, which may not be the first the unit was listed at.
    expect(firstRentTitle(firstReading, shortDate)).toBe(
      "vs $3,809 (12-month lease) on Aug 3, its first rent in this table — it was in the tracker’s first reading of this building, so it may have been listed before then, at another rent",
    );
    expect(firstRentTitle({ ...pricedLater, bound: "first-reading" }, shortDate)).toBe(
      "vs $3,400 (13-month lease) on Dec 3, its first rent in this table",
    );
    expect(firstRentTitle(watched, shortDate)).toBe("vs $3,000 on Dec 13, its first rent in this table");

    // BACK: since when it was missing, when it came back in the run shown (however that instant is written).
    expect(backTitle(backAgain, "2026-12-06T21:54:50.000Z", shortDate)).toBe(
      "Back on the leasing site — first seen Aug 3 (it was in the tracker’s first reading of this building, so it may have been listed before then); missing from the tracker’s readings from Nov 21",
    );
    expect(backTitle(backAgain, t4, shortDate)).toBe(
      "Back on the leasing site — first seen Aug 3 (it was in the tracker’s first reading of this building, so it may have been listed before then)",
    );
    expect(backTitle({ ...watched, away: { from: t3, back: t4, times: 1 } }, t4, shortDate)).toBe(
      "Back on the leasing site — first seen Dec 13; missing from the tracker’s readings from Dec 13",
    );
    expect(backTitle(undefined, t4, shortDate)).toBe("Back on the leasing site");
  });

  it("explains “at least” and its absence in the column header", () => {
    expect(LISTED_HEADER).toContain("≥: it may have been listed before then");
    expect(LISTED_HEADER).toContain("the building’s last successful reading before was 4 days or more earlier");
    expect(LISTED_HEADER).toContain("A unit that went missing from the tracker’s readings and came back has no ≥");
  });
});

import { describe, expect, it } from "vitest";
import { assembleWeekdayBrief, briefBuilding, focusDeltaFromRuns } from "../src/brief";
import type { BuildingHistory, UnitListing } from "../src/types";

function unit(unitNumber: string | null, beds: number, price: number, plan = "A"): UnitListing {
  return {
    unitNumber,
    floorplanName: plan,
    beds,
    baths: 1,
    sqft: 600,
    price,
    availableDate: null,
  };
}

function history(partial: Partial<BuildingHistory>): BuildingHistory {
  return {
    buildingId: "x",
    latest: null,
    delta: null,
    perUnit: {},
    perFloorplan: {},
    perUnitMeta: {},
    warnings: [],
    runs: [],
    lastAttempt: null,
    focusDelta: null,
    omitted: [],
    alsoListed: [],
    notices: [],
    ...partial,
  };
}

describe("focusDeltaFromRuns", () => {
  it("diffs the latest ok run against the last ok run on a prior Chicago day", () => {
    const okRuns = [
      { timestamp: "2026-09-07T18:00:00Z", units: [unit("101", 0, 2400)] },
      { timestamp: "2026-09-08T10:00:00Z", units: [unit("101", 0, 2400), unit("404", 2, 4400)] },
      { timestamp: "2026-09-08T18:00:00Z", units: [unit("101", 0, 2300), unit("404", 2, 4400)] },
    ];
    const fd = focusDeltaFromRuns(okRuns, [0, 2]);
    expect(fd?.from).toBe("2026-09-07T18:00:00Z");
    expect(fd?.to).toBe("2026-09-08T18:00:00Z");
    expect(fd?.priceChanges).toEqual([
      { unitNumber: "101", floorplanName: "A", from: 2400, to: 2300, beds: 0 },
    ]);
    expect(fd?.newUnits.map((u) => u.unitNumber)).toEqual(["404"]);
  });

  it("compares nothing with a prior day read another way, and compares again once both days are read the same way", () => {
    // Stead 220: one row per floor plan to 12 Dec, one per apartment from 13 Dec.
    const plans = {
      timestamp: "2026-12-12T15:00:00Z",
      adapter: "stead220",
      units: [unit(null, 0, 2575, "Large Studio - Unit 01"), unit("2809", 0, 3410, "PH Medium Studio - Unit 2809")],
    };
    const first = {
      timestamp: "2026-12-13T15:00:00Z",
      adapter: "stead220-apartments",
      units: [unit("701", 0, 2575, "Large Studio - Unit 01"), unit("2809", 0, 3300, "PH Medium Studio - Unit 2809")],
    };
    expect(focusDeltaFromRuns([plans, first], [0, 2])).toMatchObject({
      from: null,
      chicagoFrom: null,
      to: first.timestamp,
      newUnits: [],
      removedUnits: [],
      priceChanges: [],
    });
    const next = {
      timestamp: "2026-12-14T15:00:00Z",
      adapter: "stead220-apartments",
      units: [
        unit("701", 0, 2550, "Large Studio - Unit 01"),
        unit("2809", 0, 3300, "PH Medium Studio - Unit 2809"),
        unit("1501", 0, 2600, "Large Studio - Unit 01"),
      ],
    };
    const fd = focusDeltaFromRuns([plans, first, next], [0, 2]);
    expect(fd?.from).toBe(first.timestamp);
    expect(fd?.priceChanges).toEqual([
      { unitNumber: "701", floorplanName: "Large Studio - Unit 01", from: 2575, to: 2550, beds: 0 },
    ]);
    expect(fd?.newUnits.map((u) => u.unitNumber)).toEqual(["1501"]);
    expect(fd?.removedUnits).toEqual([]);
    expect(fd?.relistedKeys).toBeUndefined();
  });

  it("on the day of the change, holds each later run to the first run read the new way", () => {
    const plans = {
      timestamp: "2026-12-12T15:00:00Z",
      adapter: "stead220",
      units: [unit(null, 0, 2575, "Large Studio - Unit 01"), unit("2809", 0, 3410, "PH Medium Studio - Unit 2809")],
    };
    // 9am in Chicago: the first run read apartment by apartment.
    const first = {
      timestamp: "2026-12-13T15:00:00Z",
      adapter: "stead220-apartments",
      units: [unit("701", 0, 2575, "Large Studio - Unit 01"), unit("2809", 0, 3300, "PH Medium Studio - Unit 2809")],
    };
    // 2pm: #701 down $25, #1501 listed.
    const later = {
      timestamp: "2026-12-13T20:00:00Z",
      adapter: "stead220-apartments",
      units: [
        unit("701", 0, 2550, "Large Studio - Unit 01"),
        unit("2809", 0, 3300, "PH Medium Studio - Unit 2809"),
        unit("1501", 0, 2600, "Large Studio - Unit 01"),
      ],
    };
    const fd = focusDeltaFromRuns([plans, first, later], [0, 2]);
    expect(fd).toMatchObject({ from: first.timestamp, chicagoFrom: "2026-12-13", to: later.timestamp, chicagoTo: "2026-12-13" });
    expect(fd?.priceChanges).toEqual([
      { unitNumber: "701", floorplanName: "Large Studio - Unit 01", from: 2575, to: 2550, beds: 0 },
    ]);
    expect(fd?.newUnits.map((u) => u.unitNumber)).toEqual(["1501"]);
    expect(fd?.removedUnits).toEqual([]);

    // 5:30pm: nothing more has changed, and the day's news is still there.
    const evening = { ...later, timestamp: "2026-12-13T23:30:00Z" };
    const fd2 = focusDeltaFromRuns([plans, first, later, evening], [0, 2]);
    expect(fd2?.from).toBe(first.timestamp);
    expect(fd2?.priceChanges.map((c) => c.unitNumber)).toEqual(["701"]);
    expect(fd2?.newUnits.map((u) => u.unitNumber)).toEqual(["1501"]);

    // The next day is held to the last run of the day before, as on any other day.
    const nextDay = { ...later, timestamp: "2026-12-14T15:00:00Z" };
    expect(focusDeltaFromRuns([plans, first, later, evening, nextDay], [0, 2])?.from).toBe(evening.timestamp);
  });

  it("compares nothing without a prior day, or when neither it nor an earlier run that day was read the same way", () => {
    const byPlans = (timestamp: string, price: number) => ({
      timestamp,
      adapter: "stead220",
      units: [unit(null, 0, price, "Large Studio - Unit 01")],
    });
    const byApartments = (timestamp: string, price: number) => ({
      timestamp,
      adapter: "stead220-apartments",
      units: [unit("701", 0, price, "Large Studio - Unit 01")],
    });
    // A limit: the 9am run's news (its alert told it) is not carried past the 2pm change.
    const fd = focusDeltaFromRuns(
      [byPlans("2026-12-12T15:00:00Z", 2575), byPlans("2026-12-13T15:00:00Z", 2550), byApartments("2026-12-13T20:00:00Z", 2550)],
      [0],
    );
    expect(fd).toMatchObject({ from: null, chicagoFrom: null, newUnits: [], removedUnits: [], priceChanges: [] });
    // Read by apartments, by plans, then by apartments again: not compared across the day read by plans.
    const back = focusDeltaFromRuns(
      [byApartments("2026-12-11T15:00:00Z", 2600), byPlans("2026-12-12T15:00:00Z", 2575), byApartments("2026-12-13T15:00:00Z", 2550)],
      [0],
    );
    expect(back).toMatchObject({ from: null, priceChanges: [] });
    // No earlier day: nothing to compare, as before, even with a run that day read the same way.
    const firstDay = focusDeltaFromRuns([byApartments("2026-12-13T15:00:00Z", 2575), byApartments("2026-12-13T20:00:00Z", 2550)], [0]);
    expect(firstDay).toMatchObject({ from: null, priceChanges: [] });
  });
});

describe("weekday brief", () => {
  it("marks a drop to a price from a lease table: a site's claim on its advertised rent is not made of it", () => {
    // #0905: 12 months at $5,348 and no table, then $5,200 advertised for 18 months, its table giving 12 at $5,300.
    const okRuns = [
      { timestamp: "2026-12-10T18:00:00Z", units: [{ ...unit("0905", 2, 5348), leaseTermMonths: 12 }, { ...unit("0213", 0, 2412), leaseTermMonths: 12 }] },
      {
        timestamp: "2026-12-11T18:00:00Z",
        units: [
          { ...unit("0905", 2, 5200), leaseTermMonths: 18, leaseTerms: [{ months: 12, price: 5300 }, { months: 18, price: 5200 }] },
          { ...unit("0213", 0, 2400), leaseTermMonths: 12 },
        ],
      },
    ];
    const h = history({
      latest: okRuns[1]!,
      lastAttempt: { timestamp: "2026-12-11T18:00:00Z", status: "ok" },
      focusDelta: focusDeltaFromRuns(okRuns, [0, 2]),
    });
    const row = briefBuilding({ id: "s", name: "S", history: h, rentIsLowest: true }, [0, 2]);
    expect(row.rentIsLowest).toBe(true);
    expect(row.drops).toEqual([
      { label: "#0905", unitNumber: "0905", floorplanName: "A", beds: 2, from: 5348, to: 5300, leaseTermMonths: 12, advertised: false },
      { label: "#0213", unitNumber: "0213", floorplanName: "A", beds: 0, from: 2412, to: 2400, leaseTermMonths: 12 },
    ]);
    expect(row.listings?.find((l) => l.unitNumber === "0905")).toMatchObject({ price: 5200, leaseTermMonths: 18 });
  });

  it("emits focus-bed new/removed/drops a morning brief can consume", () => {
    const h = history({
      latest: {
        timestamp: "2026-09-08T18:00:00Z",
        units: [unit("101", 0, 2300), unit("404", 2, 4400)],
      },
      lastAttempt: { timestamp: "2026-09-08T18:00:00Z", status: "ok" },
      focusDelta: {
        from: "2026-09-07T18:00:00Z",
        to: "2026-09-08T18:00:00Z",
        chicagoFrom: "2026-09-07",
        chicagoTo: "2026-09-08",
        focusBeds: [0, 2],
        newUnits: [unit("404", 2, 4400)],
        removedUnits: [unit("303", 2, 4600)],
        priceChanges: [
          { unitNumber: "101", floorplanName: "A", from: 2400, to: 2300, beds: 0 },
        ],
      },
      omitted: [
        {
          unitNumber: "0523",
          floorplanName: "Studio",
          beds: 0,
          advertisedPrice: 2283,
          leaseTermMonths: 18,
          reason: "over-cap",
        },
      ],
    });
    const row = briefBuilding({ id: "1225-old-town", name: "1225 Old Town", history: h }, [0, 2]);
    expect(row.status).toBe("ok");
    expect(row.new.map((n) => n.label)).toEqual(["#404"]);
    expect(row.removed.map((n) => n.label)).toEqual(["#303"]);
    expect(row.drops).toEqual([
      {
        label: "#101",
        unitNumber: "101",
        floorplanName: "A",
        beds: 0,
        from: 2400,
        to: 2300,
      },
    ]);
    expect(row.omitted[0]).toMatchObject({ label: "#0523", leaseTermMonths: 18 });
  });

  it("does not replay last-good inventory as gone when the latest scrape failed", () => {
    const h = history({
      latest: { timestamp: "2026-09-07T18:00:00Z", units: [unit("101", 0, 2400)] },
      lastAttempt: { timestamp: "2026-09-08T18:00:00Z", status: "error", error: "WAF" },
      focusDelta: {
        from: "2026-09-06T18:00:00Z",
        to: "2026-09-07T18:00:00Z",
        chicagoFrom: "2026-09-06",
        chicagoTo: "2026-09-07",
        focusBeds: [0, 2],
        newUnits: [],
        removedUnits: [unit("101", 0, 2400)],
        priceChanges: [],
      },
    });
    const row = briefBuilding({ id: "the-leo", name: "The Leo", history: h }, [0, 2]);
    expect(row.status).toBe("error");
    expect(row.error).toBe("WAF");
    expect(row.new).toEqual([]);
    expect(row.removed).toEqual([]);
    expect(row.drops).toEqual([]);
  });

  it("rolls up a portfolio summary", () => {
    const brief = assembleWeekdayBrief(
      [
        {
          id: "a",
          name: "A",
          history: history({
            latest: { timestamp: "2026-09-08T18:00:00Z", units: [unit("1", 0, 2000)] },
            lastAttempt: { timestamp: "2026-09-08T18:00:00Z", status: "ok" },
            focusDelta: {
              from: "2026-09-07T18:00:00Z",
              to: "2026-09-08T18:00:00Z",
              chicagoFrom: "2026-09-07",
              chicagoTo: "2026-09-08",
              focusBeds: [0, 2],
              newUnits: [unit("1", 0, 2000)],
              removedUnits: [],
              priceChanges: [],
            },
          }),
        },
        {
          id: "b",
          name: "B",
          history: history({
            lastAttempt: { timestamp: "2026-09-08T18:00:00Z", status: "error", error: "boom" },
          }),
        },
      ],
      [0, 2],
      "2026-09-08T18:01:00Z",
    );
    expect(brief.schemaVersion).toBe(1);
    expect(brief.timezone).toBe("America/Chicago");
    expect(brief.summary).toMatchObject({
      drops: 0,
      newListings: 1,
      removed: 0,
      scrapeErrors: 1,
      omittedOverCap: 0,
    });
  });
});

describe("weekday brief: what the building page says, the digest says too", () => {
  it("marks a building whose site calls the rent it advertises for each apartment the lowest possible, failed or not run today too", () => {
    const ok = (timestamp: string) =>
      history({
        latest: { timestamp, units: [unit("0213", 0, 2412)] },
        lastAttempt: { timestamp, status: "ok" },
        focusDelta: {
          from: null,
          to: timestamp,
          chicagoFrom: null,
          chicagoTo: timestamp.slice(0, 10),
          focusBeds: [0, 2],
          newUnits: [],
          removedUnits: [],
          priceChanges: [],
        },
      });
    const failed = history({
      latest: { timestamp: "2026-12-10T18:00:00Z", units: [unit("0213", 0, 2412)] },
      lastAttempt: { timestamp: "2026-12-11T18:00:00Z", status: "error", error: "boom" },
    });
    expect(briefBuilding({ id: "s", name: "S", history: ok("2026-12-11T18:00:00Z"), rentIsLowest: true }, [0, 2]).rentIsLowest).toBe(true);
    expect(briefBuilding({ id: "s", name: "S", history: failed, rentIsLowest: true }, [0, 2]).rentIsLowest).toBe(true);
    // Read, with nothing yet to compare its rents against (no focus delta), or never read at all.
    const firstRead = history({
      latest: { timestamp: "2026-12-11T18:00:00Z", units: [unit("0213", 0, 2412)] },
      lastAttempt: { timestamp: "2026-12-11T18:00:00Z", status: "ok" },
    });
    expect(briefBuilding({ id: "s", name: "S", history: firstRead, rentIsLowest: true }, [0, 2])).toMatchObject({
      status: "ok",
      focusAvailable: 1,
      rentIsLowest: true,
    });
    expect(briefBuilding({ id: "s", name: "S", history: history({}), rentIsLowest: true }, [0, 2])).toMatchObject({
      status: "missing",
      rentIsLowest: true,
    });
    expect(briefBuilding({ id: "e", name: "E", history: firstRead }, [0, 2])).not.toHaveProperty("rentIsLowest");
    expect(briefBuilding({ id: "e", name: "E", history: ok("2026-12-11T18:00:00Z") }, [0, 2])).not.toHaveProperty("rentIsLowest");
    expect(briefBuilding({ id: "e", name: "E", history: ok("2026-12-11T18:00:00Z"), rentIsLowest: false }, [0, 2])).not.toHaveProperty(
      "rentIsLowest",
    );
    // A building the newest run did not read keeps the mark with its listings.
    const brief = assembleWeekdayBrief(
      [
        { id: "s", name: "S", history: ok("2026-12-10T18:00:00Z"), rentIsLowest: true },
        { id: "e", name: "E", history: ok("2026-12-11T18:00:00Z") },
      ],
      [0, 2],
      "2026-12-11T18:01:00Z",
    );
    expect(brief.buildings[0]).toMatchObject({ id: "s", stale: true, rentIsLowest: true });
    expect(brief.buildings[1]).not.toHaveProperty("rentIsLowest");
  });

  const gap = "The building’s own website refused the tracker this run (HTTP 403).";
  const studio = {
    ...unit("0812", 0, 2382),
    monthlyFeesUnpriced: ["Utility Billing Bundle: Varies"],
  };

  it("names required charges that have no amount, and what the latest run could not read", () => {
    const b = briefBuilding(
      {
        id: "x",
        name: "X",
        history: history({
        latest: { timestamp: "2026-11-17T14:09:20Z", units: [studio, unit("0704", 2, 4874)] },
        lastAttempt: { timestamp: "2026-11-17T14:09:20Z", status: "ok" },
        gaps: [gap],
        }),
      },
      [0, 2],
    );
    expect(b.gaps).toEqual([gap]);
    expect((b.listings ?? []).find((l) => l.unitNumber === "0812")?.monthlyFeesUnpriced).toEqual([
      "Utility Billing Bundle: Varies",
    ]);
    expect((b.listings ?? []).find((l) => l.unitNumber === "0704")).not.toHaveProperty("monthlyFeesUnpriced");
  });

  it("says neither when there is neither", () => {
    const b = briefBuilding(
      {
        id: "x",
        name: "X",
        history: history({
        latest: { timestamp: "2026-11-17T14:09:20Z", units: [unit("0704", 2, 4874)] },
        lastAttempt: { timestamp: "2026-11-17T14:09:20Z", status: "ok" },
        }),
      },
      [0, 2],
    );
    expect(b).not.toHaveProperty("gaps");
    expect((b.listings ?? [])[0]).not.toHaveProperty("monthlyFeesUnpriced");
  });

  it("still says what could not be read when the newest attempt failed outright", () => {
    const b = briefBuilding(
      {
        id: "x",
        name: "X",
        history: history({
        latest: { timestamp: "2026-11-16T17:01:38Z", units: [studio] },
        lastAttempt: { timestamp: "2026-11-17T14:09:20Z", status: "error", error: "refused", blocked: true },
        gaps: [gap],
        }),
      },
      [0, 2],
    );
    expect(b.status).toBe("error");
    expect(b.gaps).toEqual([gap]);
  });
});

import { describe, expect, it } from "vitest";
import {
  byClosenessToStart,
  isNearStart,
  leaseBegin,
  leaseEnd,
  listingLeads,
  MIN_LEAD_SAMPLES,
  NEAR_START_AFTER_DAYS,
  NEAR_START_BEFORE_DAYS,
  NEWLY_LISTED_AFTER_RUNS,
  quantile,
  startCandidates,
  startFit,
  startFitWords,
  startOutlook,
  type LeadRun,
} from "../src/leaseStart";
import { addDays } from "../src/time";
import { BuildingsConfigSchema, type UnitListing } from "../src/types";

/** The day the owner's lease is to start. */
const START = "2027-07-19";
/** A snapshot taken on 8 Dec 2026 in Chicago (00:47 UTC on the 9th). */
const ASOF = "2026-12-09T00:47:07Z";

const unit = (unitNumber: string, over: Partial<UnitListing> = {}): UnitListing => ({
  unitNumber,
  floorplanName: "A1",
  beds: 0,
  baths: 1,
  sqft: 500,
  price: 2500,
  availableDate: null,
  ...over,
});

describe("how a listing sits against the day the lease is to start", () => {
  it("counts the days from the listing's earliest move-in day to the start day", () => {
    // Free from 26 Feb: 143 days before a lease that starts on 19 Jul.
    expect(startFit({ availableDate: "2027-02-26", availableNow: false }, ASOF, START)).toEqual({ moveInDay: "2027-02-26", daysBefore: 143 });
    expect(startFit({ availableDate: "2027-07-19" }, ASOF, START)).toEqual({ moveInDay: "2027-07-19", daysBefore: 0 });
    // Not free until after the start: negative.
    expect(startFit({ availableDate: "2027-07-25" }, ASOF, START)).toEqual({ moveInDay: "2027-07-25", daysBefore: -6 });
  });

  it("takes an apartment that can be moved into now as free from the snapshot's day — Chicago's, not the machine's", () => {
    // The snapshot's time is 00:47 UTC on the 9th: still the 8th in Chicago.
    expect(startFit({ availableDate: "2026-12-08", availableNow: true }, ASOF, START)).toEqual({ moveInDay: "2026-12-08", daysBefore: 223 });
    // A date already past is "now" as well (older snapshots carry the day the apartment fell vacant).
    expect(startFit({ availableDate: "2026-11-01" }, ASOF, START).moveInDay).toBe("2026-12-08");
    // A week before the start, an apartment free now is a week before it.
    expect(startFit({ availableDate: null, availableNow: true }, "2027-07-12T15:00:00Z", START)).toEqual({ moveInDay: "2027-07-12", daysBefore: 7 });
  });

  it("says nothing where the site gives no day, or one that is no day", () => {
    expect(startFit({ availableDate: null }, ASOF, START)).toEqual({ moveInDay: null, daysBefore: null });
    expect(startFit({ availableDate: null, availableNow: false }, ASOF, START)).toEqual({ moveInDay: null, daysBefore: null });
    expect(startFit({ availableDate: "soon" }, ASOF, START)).toEqual({ moveInDay: null, daysBefore: null });
    expect(startFit({ availableDate: "2027-02-31" }, ASOF, START).daysBefore).toBeNull();
  });

  it("calls a listing near the start when it is free up to thirty days before it, or up to fourteen after", () => {
    expect([NEAR_START_BEFORE_DAYS, NEAR_START_AFTER_DAYS]).toEqual([30, 14]);
    const near = (availableDate: string | null) => isNearStart(startFit({ availableDate }, ASOF, START));
    expect(near("2027-06-19")).toBe(true); // 30 days before
    expect(near("2027-06-18")).toBe(false); // 31
    expect(near("2027-07-19")).toBe(true);
    expect(near("2027-08-02")).toBe(true); // 14 days after
    expect(near("2027-08-03")).toBe(false); // 15
    expect(near("2027-02-26")).toBe(false);
    expect(near(null)).toBe(false);
    // An apartment free now is near only when now is.
    expect(isNearStart(startFit({ availableDate: null, availableNow: true }, ASOF, START))).toBe(false);
    expect(isNearStart(startFit({ availableDate: null, availableNow: true }, "2027-07-01T15:00:00Z", START))).toBe(true);
  });

  it("orders listings closest to the start first, the cheaper first among equals, the undated last", () => {
    const units = [
      unit("now", { availableNow: true, availableDate: "2026-12-08", price: 2000 }),
      unit("feb", { availableDate: "2027-02-26", price: 2600 }),
      unit("undated", { price: 1000 }),
      unit("jan", { availableDate: "2027-01-10", price: 2400 }),
      unit("feb-cheaper", { availableDate: "2027-02-26", price: 2550 }),
      unit("after", { availableDate: "2027-08-10", price: 9000 }), // 22 days after: closer than any of them
    ];
    expect([...units].sort(byClosenessToStart(ASOF, START)).map((u) => u.unitNumber)).toEqual(["after", "feb-cheaper", "feb", "jan", "now", "undated"]);
  });
});

describe("the listings closest to the start day, across buildings", () => {
  it("says in words where a listing stands", () => {
    expect(startFitWords(143)).toBe("143 days before your start");
    expect(startFitWords(1)).toBe("1 day before your start");
    expect(startFitWords(0)).toBe("on your start date");
    expect(startFitWords(-1)).toBe("1 day after your start");
    expect(startFitWords(-6)).toBe("6 days after your start");
    expect(startFitWords(null)).toBe("");
  });

  it("takes the sizes shopped for from every building, each as of its own last reading, closest first", () => {
    const a = { building: "A", asOf: ASOF, units: [unit("a-now", { availableNow: true, availableDate: "2026-12-08", beds: 0 }), unit("a-feb", { availableDate: "2027-02-26", beds: 2, price: 4000 }), unit("a-1br", { availableDate: "2027-03-30", beds: 1 })] };
    // Last read two days earlier: its apartment that is free now is free from that day, two days further from the start.
    const b = { building: "B", asOf: "2026-12-07T01:00:00Z", units: [unit("b-now", { availableNow: true, availableDate: "2026-12-06", beds: 2, price: 1 }), unit("b-feb", { availableDate: "2027-02-26", beds: 0, price: 3000 }), unit("b-undated", { beds: 0, price: 5 })] };
    const found = startCandidates([a, b], [0, 2], START);
    expect(found.map((c) => `${c.building}:${c.unit.unitNumber}`)).toEqual(["B:b-feb", "A:a-feb", "A:a-now", "B:b-now", "B:b-undated"]);
    expect(found.map((c) => c.fit.daysBefore)).toEqual([143, 143, 223, 225, null]);
    expect(found[0]!.asOf).toBe("2026-12-07T01:00:00Z");
    // Every size when none is singled out.
    expect(startCandidates([a, b], null, START)[0]!.unit.unitNumber).toBe("a-1br");
    expect(startCandidates([], [0], START)).toEqual([]);
  });
});

describe("how long before its move-in day an apartment is listed", () => {
  /** A run on a Chicago day (taken at 18:00 UTC, midday there). */
  const run = (day: string, units: UnitListing[], over: Partial<LeadRun> = {}): LeadRun => ({ timestamp: `${day}T18:00:00Z`, units, ...over });
  const dated = (unitNumber: string, availableDate: string) => unit(unitNumber, { availableDate, availableNow: false });
  const free = (unitNumber: string, day: string) => unit(unitNumber, { availableDate: day, availableNow: true });

  it("counts, for each apartment it saw being listed, the days to its move-in day then", () => {
    const lead = listingLeads([
      run("2026-11-15", [dated("101", "2026-12-20")]),
      // 202 appears 60 days ahead of its move-in day; 303 appears free already.
      run("2026-11-16", [dated("101", "2026-12-20"), dated("202", "2027-01-15"), free("303", "2026-11-16")]),
      // 404 appears 10 days ahead. 202's date moving later is not a new listing.
      run("2026-11-17", [dated("202", "2027-02-01"), dated("404", "2026-11-27"), free("303", "2026-11-17")]),
    ]);
    expect(lead).toEqual({ days: [10, 60], listedWhenFree: 1, since: "2026-11-15" });
  });

  it("does not count what was already listed in the first run: nobody knows since when", () => {
    expect(listingLeads([run("2026-11-15", [dated("101", "2027-02-01"), free("102", "2026-11-15")])])).toEqual({ days: [], listedWhenFree: 0, since: "2026-11-15" });
    expect(listingLeads([])).toEqual({ days: [], listedWhenFree: 0, since: null });
  });

  it("does not count a listing with no move-in day on record, and dates its record from the first run that had any", () => {
    const lead = listingLeads([
      run("2026-10-01", [unit("101")]),
      run("2026-10-02", [unit("101"), unit("202")]), // 202 is listed, with no date: nothing to learn
      // From here the scraper records dates. 101 and 202 are not new; 303 is, 31 days ahead.
      run("2026-11-15", [dated("101", "2026-12-01"), dated("202", "2026-12-10"), dated("303", "2026-12-16")]),
    ]);
    expect(lead).toEqual({ days: [31], listedWhenFree: 0, since: "2026-11-15" });
  });

  it("does not take for newly listed an apartment that was on the site before in another form", () => {
    const omitted = { unitNumber: "505", floorplanName: "A1", beds: 0, advertisedPrice: 3000, leaseTermMonths: 18, reason: "over-cap" as const };
    const unpriced = { unitNumber: "606", floorplanName: "PH", beds: 3, note: "Contact for Pricing" };
    const lead = listingLeads([
      run("2026-11-10", [dated("101", "2026-12-01")], { omitted: [omitted], alsoListed: [unpriced] }),
      // 505 was left out by the old lease cap, 606 was listed without a price: both were on the site.
      run("2026-11-15", [dated("101", "2026-12-01"), dated("505", "2027-01-20"), dated("606", "2027-02-01")]),
    ]);
    expect(lead.days).toEqual([]);
  });

  it("takes an apartment gone for fourteen runs and back as listed again; one gone for a day as the same listing", () => {
    expect(NEWLY_LISTED_AFTER_RUNS).toBe(14);
    const day = (n: number) => addDays("2026-09-01", n);
    const runs: LeadRun[] = [run(day(0), [dated("101", "2026-10-01"), dated("999", "2026-12-31")])];
    // 101 drops out for one run and is back: not a new listing.
    runs.push(run(day(1), [dated("999", "2026-12-31")]));
    runs.push(run(day(2), [dated("101", "2026-10-01"), dated("999", "2026-12-31")]));
    // Then it is gone for fourteen runs…
    for (let n = 3; n < 3 + 14; n++) runs.push(run(day(n), [dated("999", "2026-12-31")]));
    // …and listed again, 40 days ahead of a new move-in day.
    runs.push(run(day(17), [dated("101", addDays(day(17), 40)), dated("999", "2026-12-31")]));
    expect(listingLeads(runs).days).toEqual([40]);
    // Gone for thirteen runs only: still the same listing.
    const shorter = [...runs.slice(0, 16), run(day(16), [dated("101", addDays(day(16), 40)), dated("999", "2026-12-31")])];
    expect(listingLeads(shorter).days).toEqual([]);
  });

  it("goes by the Chicago day of a run, and takes a move-in day that has come as free", () => {
    const lead = listingLeads([
      { timestamp: "2026-12-01T18:00:00Z", units: [dated("1", "2027-01-01")] },
      // 01:00 UTC on the 3rd is the evening of the 2nd in Chicago: 30 days to 1 Jan, not 29.
      { timestamp: "2026-12-03T01:00:00Z", units: [dated("1", "2027-01-01"), dated("2", "2027-01-01"), dated("3", "2026-12-02"), dated("4", "2026-11-20")] },
    ]);
    // 3 and 4 carry a day that is today or past: listed when free, whatever their flag says.
    expect(lead).toEqual({ days: [30], listedWhenFree: 2, since: "2026-12-01" });
  });
});

describe("when listings for the start day should appear", () => {
  it("reads a share off an ascending list, between neighbours where it falls between two", () => {
    expect(quantile([], 0.5)).toBeNull();
    expect(quantile([7], 0.9)).toBe(7);
    expect(quantile([10, 20, 30, 40], 0.5)).toBe(25);
    expect(quantile([10, 20, 30, 40], 0)).toBe(10);
    expect(quantile([10, 20, 30, 40], 1)).toBe(40);
    expect(quantile([10, 20, 30, 40], 2)).toBe(40);
  });

  it("puts the first listings at the longest lead on record, and half of them by the median", () => {
    // The tracker's own record on 9 Dec 2026, in short: 14 to 97 days ahead, half of them 56 or more.
    const leads = [11, 14, 36, 50, 56, 56, 62, 66, 90, 97];
    expect(startOutlook(START, leads)).toEqual({ samples: 10, longestDays: 97, firstFrom: "2027-04-13", medianDays: 56, halfBy: "2027-05-24" });
    // Not sorted is no matter.
    expect(startOutlook(START, [...leads].reverse())?.firstFrom).toBe("2027-04-13");
  });

  it("says nothing on a record too thin to date anything by, or for a start that is no day", () => {
    expect(MIN_LEAD_SAMPLES).toBe(5);
    expect(startOutlook(START, [50, 60, 70, 80])).toBeNull();
    expect(startOutlook(START, [50, 60, 70, 80, 90])).not.toBeNull();
    expect(startOutlook("July 19", [50, 60, 70, 80, 90])).toBeNull();
  });
});

describe("when a lease would end", () => {
  it("ends the day before the same day of the month, that many months on", () => {
    expect(leaseEnd(START, 12)).toBe("2028-07-18");
    expect(leaseEnd(START, 18)).toBe("2029-01-18");
    expect(leaseEnd(START, 6)).toBe("2028-01-18");
    expect(leaseEnd("2027-07-01", 12)).toBe("2028-06-30");
    expect(leaseEnd("2027-03-01", 12)).toBe("2028-02-29"); // a leap year
  });

  it("ends with the month when the month has no such day", () => {
    expect(leaseEnd("2027-08-31", 6)).toBe("2028-02-29");
    expect(leaseEnd("2027-01-31", 1)).toBe("2027-02-28");
    expect(leaseEnd("2027-01-30", 1)).toBe("2027-02-28");
    expect(leaseEnd("2027-01-29", 1)).toBe("2027-02-28");
    expect(leaseEnd("2027-01-28", 1)).toBe("2027-02-27");
  });

  it("answers nothing for a start that is no day or a length that is no length", () => {
    expect(leaseEnd("19 July", 12)).toBeNull();
    expect(leaseEnd(START, 0)).toBeNull();
    expect(leaseEnd(START, 1.5)).toBeNull();
  });

  it("begins a lease on the apartment's own move-in day — on the reader's day only when the apartment is free shortly before it", () => {
    // Free in February: nobody holds it until July. Its lease begins in February, which is the day its rents are quoted for.
    expect(leaseBegin({ availableDate: "2027-02-23" }, ASOF, START)).toEqual({ day: "2027-02-23", yours: false });
    // Free now: from the snapshot's day.
    expect(leaseBegin({ availableDate: "2026-12-08", availableNow: true }, ASOF, START)).toEqual({ day: "2026-12-08", yours: false });
    // Free up to thirty days before the start: the lease would begin on the start day.
    expect(leaseBegin({ availableDate: "2027-06-19" }, ASOF, START)).toEqual({ day: START, yours: true });
    expect(leaseBegin({ availableDate: "2027-07-19" }, ASOF, START)).toEqual({ day: START, yours: true });
    expect(leaseBegin({ availableDate: "2027-06-18" }, ASOF, START)).toEqual({ day: "2027-06-18", yours: false });
    // Not free until after it: its own day.
    expect(leaseBegin({ availableDate: "2027-07-25" }, ASOF, START)).toEqual({ day: "2027-07-25", yours: false });
    // No start day set: always its own day. No move-in day: nothing.
    expect(leaseBegin({ availableDate: "2027-06-30" }, ASOF, null)).toEqual({ day: "2027-06-30", yours: false });
    expect(leaseBegin({ availableDate: null }, ASOF, START)).toBeNull();
  });
});

describe("the setting", () => {
  const config = (focus: unknown) => ({
    schemaVersion: 1,
    focus,
    buildings: [
      { id: "a", name: "A", address: "1 A St", lat: 41.9, lon: -87.6, url: "https://example.com/", adapter: "x", geometry: { floors: 10 } },
    ],
  });
  it("takes a calendar day for the day the lease is to start, and nothing else", () => {
    expect(BuildingsConfigSchema.parse(config({ beds: [0, 2], leaseStart: START })).focus?.leaseStart).toBe(START);
    expect(BuildingsConfigSchema.parse(config({ beds: [0, 2] })).focus?.leaseStart).toBeUndefined();
    for (const wrong of ["July 19", "2027-7-19", "2027-02-31", "07/19/2027", ""]) {
      expect(() => BuildingsConfigSchema.parse(config({ beds: [0], leaseStart: wrong })), wrong).toThrow("focus.leaseStart must be a calendar day written YYYY-MM-DD");
    }
  });
});

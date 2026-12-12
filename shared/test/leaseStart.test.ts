import { describe, expect, it } from "vitest";
import {
  byClosenessToStart,
  isNearStart,
  leaseBegin,
  leaseEnd,
  listingLeads,
  recordCoversSeason,
  MIN_LEAD_SAMPLES,
  NEAR_START_AFTER_DAYS,
  NEAR_START_BEFORE_DAYS,
  METHOD_CHANGE_MIN_UNITS,
  NEWLY_LISTED_AFTER_DAYS,
  UNREAD_GAP_DAYS,
  quantile,
  startCandidates,
  startFit,
  startFitWords,
  startInForce,
  startOutlook,
  unvouched,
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

  it("counts an apartment that is free now from the reader's own day, when that is later than the last reading", () => {
    // Read on 8 Dec, looked at on the 9th: free now is free from the 9th, one day nearer the start.
    expect(startFit({ availableDate: "2026-12-08", availableNow: true }, ASOF, START, "2026-12-09")).toEqual({ moveInDay: "2026-12-09", daysBefore: 222 });
    // A move-in day that has come by then is free now as well.
    expect(startFit({ availableDate: "2026-12-09", availableNow: false }, ASOF, START, "2026-12-10")).toEqual({ moveInDay: "2026-12-10", daysBefore: 221 });
    // One still ahead is not touched; neither is anything when the reader's day is the snapshot's, earlier, or no day.
    expect(startFit({ availableDate: "2027-02-26" }, ASOF, START, "2026-12-09").moveInDay).toBe("2027-02-26");
    expect(startFit({ availableDate: null, availableNow: true }, ASOF, START, "2026-12-08").moveInDay).toBe("2026-12-08");
    expect(startFit({ availableDate: null, availableNow: true }, ASOF, START, "2026-12-01").moveInDay).toBe("2026-12-08");
    expect(startFit({ availableDate: null, availableNow: true }, ASOF, START, "today").moveInDay).toBe("2026-12-08");
    // Across buildings too.
    const read = [{ building: "A", asOf: ASOF, units: [unit("now", { availableNow: true, availableDate: "2026-12-08" })] }];
    expect(startCandidates(read, null, START, "2026-12-09")[0]!.fit.daysBefore).toBe(222);
    expect(startCandidates(read, null, START)[0]!.fit.daysBefore).toBe(223);
  });

  it("gives no figure against a start that is no day", () => {
    expect(startFit({ availableDate: "2027-02-26" }, ASOF, "2027-7-19")).toEqual({ moveInDay: "2027-02-26", daysBefore: null });
    expect(startFitWords(startFit({ availableDate: "2027-02-26" }, ASOF, "July 19").daysBefore)).toBe("");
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

describe("which start day is in force: the reader's own or the tracker's", () => {
  const TODAY = "2026-12-09";

  it("goes by the tracker's day when the reader has set none, and by none when neither is known", () => {
    expect(startInForce(null, START, TODAY)).toEqual({ day: START, own: false });
    expect(startInForce(null, null, TODAY)).toEqual({ day: null, own: false });
  });

  it("goes by the reader's own day while it is ahead, today included", () => {
    expect(startInForce("2027-06-01", START, TODAY)).toEqual({ day: "2027-06-01", own: true });
    expect(startInForce(TODAY, START, TODAY)).toEqual({ day: TODAY, own: true });
    expect(startInForce("2027-06-01", null, TODAY)).toEqual({ day: "2027-06-01", own: true });
  });

  it("goes back to the tracker's day once the reader's own has passed and the tracker's has not", () => {
    expect(startInForce("2026-12-08", START, TODAY)).toEqual({ day: START, own: false });
    // the tracker's day is today: it has not passed
    expect(startInForce("2026-12-08", TODAY, TODAY)).toEqual({ day: TODAY, own: false });
  });

  it("keeps the reader's own day when the tracker's has passed too, or there is none", () => {
    expect(startInForce("2026-12-08", "2026-12-01", TODAY)).toEqual({ day: "2026-12-08", own: true });
    expect(startInForce("2026-12-01", "2026-12-08", TODAY)).toEqual({ day: "2026-12-01", own: true });
    expect(startInForce("2026-12-08", null, TODAY)).toEqual({ day: "2026-12-08", own: true });
    expect(startInForce("2027-06-01", "2026-12-01", TODAY)).toEqual({ day: "2027-06-01", own: true });
  });

  it("takes a day that is no day for none", () => {
    expect(startInForce("soon", START, TODAY)).toEqual({ day: START, own: false });
    expect(startInForce("soon", null, TODAY)).toEqual({ day: null, own: false });
    expect(startInForce("2027-06-01", "2027-13-45", TODAY)).toEqual({ day: "2027-06-01", own: true });
    // a day of the reader's that has passed does not give way to a tracker's day that is no day
    expect(startInForce("2026-12-08", "2027-13-45", TODAY)).toEqual({ day: "2026-12-08", own: true });
    expect(startInForce(null, "2027-13-45", TODAY)).toEqual({ day: null, own: false });
  });
});

describe("how long before its move-in day an apartment is listed", () => {
  /** A run on a Chicago day (taken at 18:00 UTC, midday there). */
  const run = (day: string, units: UnitListing[], over: Partial<LeadRun> = {}): LeadRun => ({ timestamp: `${day}T18:00:00Z`, units, adapter: "sightmap", ...over });
  const dated = (unitNumber: string, availableDate: string) => unit(unitNumber, { availableDate, availableNow: false });
  const free = (unitNumber: string, day: string) => unit(unitNumber, { availableDate: day, availableNow: true });
  const nothing = { days: [], listedWhenFree: 0, first: null, last: null };

  it("counts, for each apartment it saw being listed, the days to its move-in day then", () => {
    const lead = listingLeads([
      run("2026-11-15", [dated("101", "2026-12-20")]),
      // 202 appears 60 days ahead of its move-in day; 303 appears free already.
      run("2026-11-16", [dated("101", "2026-12-20"), dated("202", "2027-01-15"), free("303", "2026-11-16")]),
      // 404 appears 10 days ahead. 202's date moving later is not a new listing.
      run("2026-11-17", [dated("202", "2027-02-01"), dated("404", "2026-11-27"), free("303", "2026-11-17")]),
    ]);
    expect(lead).toEqual({ days: [10, 60], listedWhenFree: 1, first: "2026-11-16", last: "2026-11-17" });
  });

  it("does not count what was already listed in the first run: nobody knows since when", () => {
    expect(listingLeads([run("2026-11-15", [dated("101", "2027-02-01"), free("102", "2026-11-15")])])).toEqual(nothing);
    expect(listingLeads([])).toEqual(nothing);
  });

  it("does not count a building's whole stock when it is read another way from one run to the next", () => {
    // The tracker's first day, 3 Aug 2026, at 1225 Old Town: in the morning one row per floor plan, two of them with a
    // unit number and none with a date; in the afternoon, by another reader, every apartment with its number and date.
    const plans = Array.from({ length: 19 }, (_, i) => unit(null as unknown as string, { unitNumber: null, floorplanName: `Plan ${i}`, beds: i % 3 }));
    const morning: LeadRun = { timestamp: "2026-08-03T15:24:15Z", adapter: "playwright-generic", units: [...plans, unit("0812"), unit("1503")] };
    const stock = Array.from({ length: 27 }, (_, i) => dated(`${1000 + i}`, addDays("2026-08-03", 9 + i * 3)));
    const afternoon: LeadRun = { timestamp: "2026-08-03T21:29:20Z", adapter: "sightmap", units: stock };
    // The next day one apartment really is new, 90 days ahead.
    const next = run("2026-08-04", [...stock, dated("0404", "2026-11-02")]);
    expect(listingLeads([morning, afternoon, next])).toEqual({ days: [90], listedWhenFree: 0, first: "2026-08-04", last: "2026-08-04" });
    // The same when the reader keeps its name: a run in which most listings look new is a change of method, not a wave of listings.
    expect(METHOD_CHANGE_MIN_UNITS).toBe(6);
    expect(listingLeads([{ ...morning, adapter: "sightmap" }, afternoon, next]).days).toEqual([90]);
    // A small building may well show one new listing among two: that is not most of six.
    expect(listingLeads([run("2026-11-15", [dated("1", "2026-12-20")]), run("2026-11-16", [dated("1", "2026-12-20"), dated("2", "2026-12-26")])]).days).toEqual([40]);
    // Exactly half new, of six: counted. More than half: not.
    const six = (fresh: number) => [...Array.from({ length: 6 - fresh }, (_, i) => dated(`old${i}`, "2026-12-20")), ...Array.from({ length: fresh }, (_, i) => dated(`new${i}`, "2026-12-26"))];
    const before = run("2026-11-15", Array.from({ length: 6 }, (_, i) => dated(`old${i}`, "2026-12-20")));
    expect(listingLeads([before, run("2026-11-16", six(3))]).days).toEqual([40, 40, 40]);
    expect(listingLeads([before, run("2026-11-16", six(4))]).days).toEqual([]);
  });

  it("does not count what turns up after days in which the building was not read", () => {
    expect(UNREAD_GAP_DAYS).toBe(4);
    const base = [dated("101", "2027-02-01")];
    // Read on the 15th and again on the 18th (three days on: a refresh that skipped a day or two): 202 counts.
    expect(listingLeads([run("2026-11-15", base), run("2026-11-18", [...base, dated("202", "2027-01-17")])]).days).toEqual([60]);
    // Not read for four days: 202 was listed some time in between, and nobody knows when.
    expect(listingLeads([run("2026-11-15", base), run("2026-11-19", [...base, dated("202", "2027-01-18")])]).days).toEqual([]);
    // …but what is listed after that is counted again.
    expect(listingLeads([run("2026-11-15", base), run("2026-11-19", [...base, dated("202", "2027-01-18")]), run("2026-11-20", [...base, dated("202", "2027-01-18"), dated("303", "2027-01-19")])]).days).toEqual([60]);
  });

  it("does not count a listing with no move-in day on record", () => {
    const lead = listingLeads([
      run("2026-10-01", [unit("101")]),
      run("2026-10-02", [unit("101"), unit("202")]), // 202 is listed, with no date: nothing to learn
      // From here the scraper records dates. 101 and 202 are not new; 303 is, 31 days ahead.
      run("2026-10-03", [dated("101", "2026-12-01"), dated("202", "2026-12-10"), dated("303", "2026-11-03")]),
    ]);
    expect(lead).toEqual({ days: [31], listedWhenFree: 0, first: "2026-10-03", last: "2026-10-03" });
  });

  it("does not take for newly listed an apartment that was on the site before in another form", () => {
    const omitted = { unitNumber: "505", floorplanName: "A1", beds: 0, advertisedPrice: 3000, leaseTermMonths: 18, reason: "over-cap" as const };
    const unpriced = { unitNumber: "606", floorplanName: "PH", beds: 3, note: "Contact for Pricing" };
    const lead = listingLeads([
      run("2026-11-14", [dated("101", "2026-12-01")], { omitted: [omitted], alsoListed: [unpriced] }),
      // 505 was left out by the old lease cap, 606 was listed without a price: both were on the site.
      run("2026-11-15", [dated("101", "2026-12-01"), dated("505", "2027-01-20"), dated("606", "2027-02-01")]),
    ]);
    expect(lead.days).toEqual([]);
  });

  it("takes an apartment gone for more than a fortnight and back as listed again; one gone for less as the same listing", () => {
    expect(NEWLY_LISTED_AFTER_DAYS).toBe(14);
    const day = (n: number) => addDays("2026-09-01", n);
    const other = dated("999", "2026-12-31");
    /** 101 is listed on day 0, then gone, and back on day `back` 40 days ahead of a new move-in day; the building is read every day. */
    const goneUntil = (back: number): LeadRun[] => [
      run(day(0), [dated("101", "2026-10-01"), other]),
      ...Array.from({ length: back - 1 }, (_, i) => run(day(i + 1), [other])),
      run(day(back), [dated("101", addDays(day(back), 40)), other]),
    ];
    expect(listingLeads(goneUntil(2)).days).toEqual([]); // a day's absence
    expect(listingLeads(goneUntil(14)).days).toEqual([]); // last seen 14 days before
    expect(listingLeads(goneUntil(15)).days).toEqual([40]); // 15 days before: listed again
    // The fortnight is days, not runs: read three times a day, an apartment gone for five days is still the same listing.
    const thrice: LeadRun[] = [run(day(0), [dated("101", "2026-10-01"), other])];
    for (let d = 1; d <= 5; d++) for (const hour of ["14", "18", "22"]) thrice.push({ timestamp: `${day(d)}T${hour}:00:00Z`, adapter: "sightmap", units: [other] });
    thrice.push(run(day(6), [dated("101", addDays(day(6), 40)), other]));
    expect(thrice).toHaveLength(17);
    expect(listingLeads(thrice).days).toEqual([]);
  });

  it("goes by the Chicago day of a run, and takes a move-in day that has come as free", () => {
    const lead = listingLeads([
      { timestamp: "2026-12-01T18:00:00Z", adapter: "leo", units: [dated("1", "2027-01-01")] },
      // 01:00 UTC on the 3rd is the evening of the 2nd in Chicago: 30 days to 1 Jan, not 29.
      { timestamp: "2026-12-03T01:00:00Z", adapter: "leo", units: [dated("1", "2027-01-01"), dated("2", "2027-01-01"), dated("3", "2026-12-02"), dated("4", "2026-11-20")] },
    ]);
    // 3 and 4 carry a day that is today or past: listed when free, whatever their flag says.
    expect(lead).toEqual({ days: [30], listedWhenFree: 2, first: "2026-12-02", last: "2026-12-02" });
  });
});

describe("whether the run before can vouch that a listing was not there yet", () => {
  const run = (timestamp: string, adapter = "sightmap") => ({ timestamp, adapter });

  it("cannot in the first run, after a run read another way, or after days not read", () => {
    expect(unvouched(null, run("2026-11-13T18:00:00Z"))).toBe("first-reading");
    expect(unvouched(run("2026-11-12T18:00:00Z", "playwright-generic"), run("2026-11-13T18:00:00Z"))).toBe("read-another-way");
    expect(unvouched(run("2026-11-12T18:00:00Z"), run("2026-11-13T18:00:00Z"))).toBeNull();
    expect(unvouched(run("2026-11-12T18:00:00Z"), run(`2026-11-${12 + UNREAD_GAP_DAYS - 1}T18:00:00Z`))).toBeNull();
    expect(unvouched(run("2026-11-12T18:00:00Z"), run(`2026-11-${12 + UNREAD_GAP_DAYS}T18:00:00Z`))).toBe("unread-gap");
  });

  it("counts the days in Chicago, as the runs' own days", () => {
    // 9pm on 12 Nov in Chicago, then 16 Nov: four days there, three in UTC.
    expect(unvouched(run("2026-11-13T03:00:00Z"), run("2026-11-16T18:00:00Z"))).toBe("unread-gap");
    // Noon on 15 Nov in Chicago, then 11pm on 18 Nov there: four days in UTC, three in Chicago.
    expect(unvouched(run("2026-11-15T18:00:00Z"), run("2026-11-19T05:00:00Z"))).toBeNull();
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
    // Ten leads, 11 to 97 days, the middle two both 56.
    const leads = [11, 14, 36, 50, 56, 56, 62, 66, 90, 97];
    expect(startOutlook(START, leads)).toEqual({ samples: 10, longestDays: 97, firstFrom: "2027-04-13", medianDays: 56, halfBy: "2027-05-24" });
    // Not sorted is no matter.
    expect(startOutlook(START, [...leads].reverse())?.firstFrom).toBe("2027-04-13");
    // A median between two days is rounded up, which keeps "half had that much notice or more" true of the day before it.
    expect(startOutlook(START, [10, 20, 51, 52, 80, 90])).toMatchObject({ medianDays: 52, halfBy: "2027-05-28" });
    // The tracker's own record on 9 Dec 2026: seventeen listings.
    expect(startOutlook(START, [12, 16, 17, 34, 35, 40, 48, 62, 63, 64, 78, 80, 90, 90, 90, 91, 97])).toEqual({
      samples: 17,
      longestDays: 97,
      firstFrom: "2027-04-13",
      medianDays: 63,
      halfBy: "2027-05-17",
    });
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
    // Free now: from the snapshot's day — or from the reader's today, when they look later than the last reading.
    expect(leaseBegin({ availableDate: "2026-12-08", availableNow: true }, ASOF, START)).toEqual({ day: "2026-12-08", yours: false });
    expect(leaseBegin({ availableDate: "2026-12-08", availableNow: true }, ASOF, START, "2026-12-10")).toEqual({ day: "2026-12-10", yours: false });
    expect(leaseBegin({ availableDate: "2026-12-08", availableNow: true }, ASOF, null, "2026-12-10")).toEqual({ day: "2026-12-10", yours: false });
    // Free now and looked at thirty days before the start: the lease would begin on the start day.
    expect(leaseBegin({ availableDate: "2026-12-08", availableNow: true }, ASOF, START, "2027-06-19")).toEqual({ day: START, yours: true });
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

describe("whether the record has seen the time of year that matters", () => {
  // Apartments for a 19 Jul 2027 start would be listed from mid March to the day itself.
  const FROM = "2027-03-14";
  const TO = "2027-07-19";

  it("says no for a record kept through an autumn only", () => {
    expect(recordCoversSeason("2026-08-04", "2026-12-08", FROM, TO)).toBe(false);
    // Up to the day before that time of year begins — in the year itself…
    expect(recordCoversSeason("2026-08-04", "2027-03-13", FROM, TO)).toBe(false);
    // …and from the day after it ended the year before.
    expect(recordCoversSeason("2026-07-20", "2026-12-08", FROM, TO)).toBe(false);
  });

  it("says yes once the record reaches into it, this year or an earlier one", () => {
    expect(recordCoversSeason("2026-08-04", "2027-03-14", FROM, TO)).toBe(true);
    expect(recordCoversSeason("2026-07-19", "2026-12-08", FROM, TO)).toBe(true); // the last day of the season a year before
    expect(recordCoversSeason("2025-05-01", "2025-05-02", FROM, TO)).toBe(true); // two years before
    expect(recordCoversSeason("2024-01-01", "2026-12-08", FROM, TO)).toBe(true); // years of record
    expect(recordCoversSeason("2027-07-19", "2027-08-01", FROM, TO)).toBe(true);
  });

  it("says no for a record that begins after it, and for days that are no days", () => {
    expect(recordCoversSeason("2027-07-20", "2027-08-01", FROM, TO)).toBe(false);
    expect(recordCoversSeason("", "2026-12-08", FROM, TO)).toBe(false);
    // A record that ends before it begins is no record, though both its days lie in the season.
    expect(recordCoversSeason("2027-06-01", "2027-04-01", FROM, TO)).toBe(false);
    expect(recordCoversSeason("2026-08-04", "2026-12-08", TO, FROM)).toBe(false);
  });

  it("carries the 29th of February back to the 28th", () => {
    // A season of one day, 29 Feb 2028: the year before it is 28 Feb 2027.
    expect(recordCoversSeason("2027-02-28", "2027-02-28", "2028-02-29", "2028-02-29")).toBe(true);
    expect(recordCoversSeason("2027-03-01", "2027-03-01", "2028-02-29", "2028-02-29")).toBe(false);
  });
});

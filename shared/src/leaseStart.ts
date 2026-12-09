import { alsoListedKeys, listingKey } from "./delta";
import { isAvailableNow } from "./listing";
import { addDays, chicagoDate, daysBetween, isIsoDay } from "./time";
import type { AlsoListed, ListingLead, OmittedListing, UnitListing } from "./types";

/**
 * The day a lease is to start, and how what is on the market sits against it.
 *
 * The owner shops for a lease that starts on one day (buildings.json,
 * `focus.leaseStart`). A leasing site lists an apartment with the earliest
 * day it can be moved into, and only some weeks ahead of that day; so for
 * most of the year nothing on the market can start on the day wanted. These
 * helpers say, without guessing, how far each listing is from that day — and,
 * from the tracker's own record of when apartments were first listed, how
 * long before a move-in day a building puts an apartment on the market, which
 * is what tells the owner when to start looking in earnest.
 *
 * View-time only. Nothing here filters, drops or re-prices a listing.
 */

type Availability = Pick<UnitListing, "availableDate" | "availableNow">;

export interface StartFit {
  /**
   * The listing's earliest move-in day: its date when that is still ahead,
   * the snapshot's own day when it can be moved into now. null when the site
   * gives neither.
   */
  moveInDay: string | null;
  /**
   * Whole days from that day to the day the lease is to start. Positive: the
   * apartment is free that many days BEFORE the start. Negative: it is not
   * free until that many days after it. null when the move-in day is unknown.
   */
  daysBefore: number | null;
}

/** How a listing's earliest move-in day sits against the day the lease is to start. */
export function startFit(u: Availability, asOf: string | Date, start: string): StartFit {
  const snapshotDay = chicagoDate(asOf);
  const moveInDay =
    isAvailableNow(u, asOf) === true ? snapshotDay : u.availableDate && isIsoDay(u.availableDate) ? u.availableDate : null;
  return { moveInDay, daysBefore: moveInDay === null ? null : daysBetween(moveInDay, start) };
}

/**
 * How far a listing may be from the start day and still count as near it: free
 * up to this many days before the lease is to start…
 */
export const NEAR_START_BEFORE_DAYS = 30;
/** …or not free until up to this many days after it. */
export const NEAR_START_AFTER_DAYS = 14;

/**
 * Is the listing's move-in day near the start day? A building will not hold
 * an apartment for months, so one free in February is no candidate for a
 * lease that starts in July; one free three weeks before, or a week after,
 * may be. The window is a rule of thumb, said as such wherever it is used.
 */
export function isNearStart(fit: StartFit): boolean {
  return fit.daysBefore !== null && fit.daysBefore <= NEAR_START_BEFORE_DAYS && fit.daysBefore >= -NEAR_START_AFTER_DAYS;
}

/**
 * Orders listings closest to the start day first; the cheaper first among
 * equally close ones; listings with no move-in day on record last.
 */
export function byClosenessToStart<T extends Availability & Pick<UnitListing, "price">>(asOf: string | Date, start: string): (a: T, b: T) => number {
  const distance = (u: T): number => {
    const days = startFit(u, asOf, start).daysBefore;
    return days === null ? Number.POSITIVE_INFINITY : Math.abs(days);
  };
  return (a, b) => {
    const da = distance(a);
    const db = distance(b);
    if (da !== db) return da < db ? -1 : 1;
    return a.price - b.price;
  };
}

/** "143 days before your start", "on your start date", "6 days after your start". Empty when the move-in day is unknown. */
export function startFitWords(daysBefore: number | null): string {
  if (daysBefore === null) return "";
  if (daysBefore === 0) return "on your start date";
  const n = Math.abs(daysBefore);
  return `${n} day${n === 1 ? "" : "s"} ${daysBefore > 0 ? "before" : "after"} your start`;
}

/** One listing on the market, with where it stands against the start day. */
export interface StartCandidate<B> {
  building: B;
  unit: UnitListing;
  /** When the building was last read: the day an apartment that is free now is free from. */
  asOf: string;
  fit: StartFit;
}

/**
 * Every listing of the sizes being shopped for (all sizes when `focusBeds` is
 * null), across buildings, closest to the start day first; the cheaper first
 * among equally close ones; those with no move-in day on record last. Each
 * building's listings are judged as of its own last reading.
 */
export function startCandidates<B>(
  buildings: readonly { building: B; asOf: string; units: readonly UnitListing[] }[],
  focusBeds: readonly number[] | null,
  start: string,
): StartCandidate<B>[] {
  const all: StartCandidate<B>[] = [];
  for (const { building, asOf, units } of buildings) {
    for (const unit of units) {
      if (focusBeds !== null && !focusBeds.includes(unit.beds)) continue;
      all.push({ building, unit, asOf, fit: startFit(unit, asOf, start) });
    }
  }
  const distance = (c: StartCandidate<B>): number => (c.fit.daysBefore === null ? Number.POSITIVE_INFINITY : Math.abs(c.fit.daysBefore));
  return all.sort((a, b) => {
    const da = distance(a);
    const db = distance(b);
    if (da !== db) return da < db ? -1 : 1;
    return a.unit.price - b.unit.price;
  });
}

/** One successful scrape of one building, as far as this module reads it. */
export interface LeadRun {
  timestamp: string;
  units: readonly UnitListing[];
  /** Historical: units the old lease-term cap left out of `units` (they were on the site all the same). */
  omitted?: readonly OmittedListing[];
  /** Rows listed without a price or a bed count. */
  alsoListed?: readonly AlsoListed[] | undefined;
}

/**
 * A listing that was on the site in none of this many earlier runs counts as
 * newly listed. (One that drops out for a day and comes back — a site hiccup,
 * a plan that alternates — does not.)
 */
export const NEWLY_LISTED_AFTER_RUNS = 14;

/**
 * How long before its move-in day a building puts an apartment on the market,
 * from the record of its runs (oldest first): for every apartment the tracker
 * saw being listed, how many days ahead its move-in day then was.
 *
 * Only a first sighting counts, and only one that says when: an apartment that
 * was already listed in the building's first run has been on the market for
 * nobody knows how long, and a listing with no move-in day on record says
 * nothing about lead time. An apartment that was on the site before in any
 * form (left out by the old lease cap, or listed without a price) is not
 * newly listed when it turns up among the units.
 */
export function listingLeads(runs: readonly LeadRun[]): ListingLead {
  const days: number[] = [];
  let listedWhenFree = 0;
  let since: string | null = null;
  const seenIn: Set<string>[] = [];
  runs.forEach((run, i) => {
    const day = chicagoDate(run.timestamp);
    const present = new Set<string>(run.units.map((u) => listingKey(u)));
    for (const o of run.omitted ?? []) if (o.unitNumber) present.add(listingKey({ unitNumber: o.unitNumber, floorplanName: o.floorplanName, beds: o.beds }));
    for (const key of alsoListedKeys(run.alsoListed ? [...run.alsoListed] : undefined)) present.add(key);
    seenIn.push(present);
    const dated = run.units.some((u) => u.availableNow !== undefined || u.availableDate !== null);
    if (since === null && dated) since = day;
    // The first run cannot tell a new listing from an old one.
    if (i === 0) return;
    const earlier = seenIn.slice(Math.max(0, i - NEWLY_LISTED_AFTER_RUNS), i);
    for (const u of run.units) {
      const key = listingKey(u);
      if (earlier.some((keys) => keys.has(key))) continue;
      const now = isAvailableNow(u, run.timestamp);
      if (now === true) listedWhenFree++;
      else if (u.availableDate && isIsoDay(u.availableDate) && u.availableDate > day) days.push(daysBetween(day, u.availableDate));
    }
  });
  days.sort((a, b) => a - b);
  return { days, listedWhenFree, since };
}

/** The value a share `p` (0..1) of an ascending list lies at or below, between neighbours where it falls between two. */
export function quantile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const at = (sorted.length - 1) * Math.min(1, Math.max(0, p));
  const lo = Math.floor(at);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

/** Fewer first listings than this say too little to date anything by. */
export const MIN_LEAD_SAMPLES = 5;

export interface StartOutlook {
  /** How many first listings the outlook rests on. */
  samples: number;
  /** The longest lead on record, in days, and the day that puts the first listings for the start day. */
  longestDays: number;
  firstFrom: string;
  /** The lead half of the listings had or exceeded, and the day by which half of them should be out. */
  medianDays: number;
  halfBy: string;
}

/**
 * When apartments for a lease starting on `start` should come onto the
 * market, going by how far ahead of their move-in day apartments have been
 * listed so far. null when the record is too thin to say.
 */
export function startOutlook(start: string, leadDays: readonly number[]): StartOutlook | null {
  if (!isIsoDay(start) || leadDays.length < MIN_LEAD_SAMPLES) return null;
  const sorted = [...leadDays].sort((a, b) => a - b);
  const longestDays = sorted[sorted.length - 1]!;
  const medianDays = Math.round(quantile(sorted, 0.5)!);
  return {
    samples: sorted.length,
    longestDays,
    firstFrom: addDays(start, -longestDays),
    medianDays,
    halfBy: addDays(start, -medianDays),
  };
}

/**
 * The day a lease on this apartment would begin, for working out when it
 * would end. The site quotes its rents for the apartment's own earliest
 * move-in day, and a building does not hold an apartment for months: so that
 * day — unless the apartment is free shortly before the day the reader's
 * lease is to start (within the "near" window), in which case the lease
 * would begin on the reader's day. null when the site gives no move-in day.
 */
export function leaseBegin(u: Availability, asOf: string | Date, start: string | null): { day: string; yours: boolean } | null {
  const snapshotDay = chicagoDate(asOf);
  const fit = startFit(u, asOf, start ?? snapshotDay);
  if (fit.moveInDay === null) return null;
  const yours = start !== null && fit.daysBefore !== null && fit.daysBefore >= 0 && fit.daysBefore <= NEAR_START_BEFORE_DAYS;
  return yours ? { day: start, yours: true } : { day: fit.moveInDay, yours: false };
}

/**
 * The last day of a lease of `months` months that starts on `start`: the day
 * before the same day of the month, that many months on (a lease from Jul 19
 * for 12 months runs to Jul 18). A start on a day the last month does not
 * have (the 31st) ends with that month.
 */
export function leaseEnd(start: string, months: number): string | null {
  if (!isIsoDay(start) || !Number.isInteger(months) || months <= 0) return null;
  const [y, m, d] = start.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  const sameDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(d, lastDay)));
  // The day before the same day of the month — unless the month was too short for it, in which case its last day.
  const end = d > lastDay ? sameDay : new Date(sameDay.getTime() - 86_400_000);
  return end.toISOString().slice(0, 10);
}

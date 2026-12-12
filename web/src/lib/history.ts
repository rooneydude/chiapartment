import { UNREAD_GAP_DAYS } from "../../../shared/src/leaseStart";
import { chicagoDate, daysBetween } from "../../../shared/src/time";
import type { BuildingHistory, UnitFirstSeen, UnitListing } from "../../../shared/src/types";
import { money } from "./format";

/**
 * The card's sparkline: for each run, the lowest rent among the listings
 * shown now in the sizes being shopped for, each followed back through its
 * own price history (an apartment's, or a floor-plan row's). With no sizes
 * chosen (`focus` null), every apartment ever listed counts. Runs with
 * nothing to show are left out.
 *
 * Before `readSince` the site was read another way (see methodChanges): an
 * apartment listed now may have been part of a floor plan's row then, so
 * that plan's line stands in for it. Without it, a building that went from
 * plan rows to apartments would have its past drawn from the few apartments
 * both readings list (Stead 220's penthouses), and the line would step at
 * the change for no reason in the market.
 */
export function cheapestPerRun(
  history: Pick<BuildingHistory, "runs" | "perUnit" | "perFloorplan" | "readSince">,
  units: readonly Pick<UnitListing, "unitNumber" | "floorplanName">[],
  focus: readonly number[] | null,
): number[] {
  const unitNumbers = new Set(units.map((u) => u.unitNumber).filter((n): n is string => n !== null));
  // Listings without a unit number (a site that lists floor-plan stacks)
  // keep their history per plan. They count alongside the numbered ones: a
  // building with one numbered penthouse must not have its whole sparkline
  // drawn from that penthouse.
  const planRows = new Set(units.filter((u) => u.unitNumber === null).map((u) => u.floorplanName));
  const plansOfAll = new Set(units.map((u) => u.floorplanName));
  const readSince = history.readSince !== undefined ? Date.parse(history.readSince) : null;
  const mins: number[] = [];
  for (const t of history.runs) {
    const readAnotherWay = readSince !== null && Date.parse(t) < readSince;
    let min = Infinity;
    for (const [unitNumber, series] of Object.entries(history.perUnit)) {
      if (focus !== null && !unitNumbers.has(unitNumber)) continue;
      for (const p of series) if (p.t === t && p.price < min) min = p.price;
    }
    for (const [plan, series] of Object.entries(history.perFloorplan)) {
      if (!planRows.has(plan) && !(readAnotherWay && plansOfAll.has(plan))) continue;
      for (const p of series) if (p.t === t && p.minPrice < min) min = p.minPrice;
    }
    if (Number.isFinite(min)) mins.push(min);
  }
  return mins;
}

/** Writes a day: the table's short form ("Nov 17") or the row detail's long one ("Nov 17, 2026"). */
type DayWords = (iso: string) => string;

const sentence = (clause: string): string => clause.charAt(0).toUpperCase() + clause.slice(1);

/**
 * Why the day a unit was first seen may not be the day it was first listed
 * (UnitFirstSeen.bound, worked out when the data is compiled), as a clause;
 * null when the tracker watched it appear.
 */
export function firstSeenReason(first: Pick<UnitFirstSeen, "firstSeen" | "bound" | "readBefore">, day: DayWords): string | null {
  switch (first.bound) {
    case "first-reading":
      return "it was in the tracker’s first reading of this building";
    case "read-another-way":
      return "the reading before it was done another way (a dashed line on the price chart) and may have recorded it differently";
    case "unread-gap":
      return first.readBefore
        ? `the building’s last successful reading before it was ${day(first.readBefore)}, ${daysBetween(chicagoDate(first.readBefore), chicagoDate(first.firstSeen))} days earlier`
        : `the building had gone ${UNREAD_GAP_DAYS} days or more without a successful reading`;
    default:
      return null;
  }
}

/**
 * Whether the days since a unit was first seen are only a lower bound of how
 * long it has been listed ("≥"): it may have been listed before it was first
 * seen, and it has not been missing from the tracker’s readings since. A
 * unit that went missing and came back was not listed all those days.
 */
export const listedAtLeast = (first: Pick<UnitFirstSeen, "bound" | "away">): boolean =>
  first.bound !== undefined && first.away === undefined;

/** The unit's last time missing from the tracker’s readings (UnitFirstSeen.away), as a clause; null when it never was. */
export function missingWords(first: Pick<UnitFirstSeen, "away">, day: DayWords): string | null {
  const away = first.away;
  if (!away) return null;
  return `missing from the tracker’s readings ${away.times > 1 ? `${away.times} times, the last from` : "from"} ${day(away.from)}; listed again ${day(away.back)}`;
}

const mayBeLonger = (reason: string | null, extra = ""): string =>
  reason ? ` — ${reason}, so it may have been listed before then${extra}` : "";

/** The Listed cell's title: when the tracker first saw the unit, why it may have been listed before, and its last time missing. */
export function listedTitle(first: UnitFirstSeen, day: DayWords): string {
  const missing = missingWords(first, day);
  return [
    `First seen ${day(first.firstSeen)}${mayBeLonger(firstSeenReason(first, day))}`,
    ...(first.firstPricedAt ? [`Listed with no price or no bed count until ${day(first.firstPricedAt)}`] : []),
    ...(missing ? [sentence(missing)] : []),
  ].join(". ");
}

/** The row detail's sentences on the same, with the unit's first rent in the table. */
export function firstSeenFacts(first: UnitFirstSeen, day: DayWords): string[] {
  const rent = `${money(first.firstPrice)}${first.firstTerm ? ` (${first.firstTerm}-mo lease)` : ""}`;
  const missing = missingWords(first, day);
  return [
    `First seen ${day(first.firstSeen)}${first.firstPricedAt ? "" : ` at ${rent}`}${mayBeLonger(firstSeenReason(first, day))}`,
    ...(first.firstPricedAt ? [`Listed with no price or no bed count until ${day(first.firstPricedAt)}, when it was ${rent}`] : []),
    ...(missing ? [sentence(missing)] : []),
  ];
}

/**
 * The Σ mark's title: the rent it is measured against, the unit's first in
 * the table. When that was its first sighting and the unit may have been
 * listed before, it may have been listed at another rent.
 */
export function firstRentTitle(first: UnitFirstSeen, day: DayWords): string {
  const reason = first.firstPricedAt ? null : firstSeenReason(first, day);
  return `vs ${money(first.firstPrice)}${first.firstTerm ? ` (${first.firstTerm}-month lease)` : ""} on ${day(first.firstPricedAt ?? first.firstSeen)}, its first rent in this table${mayBeLonger(reason, ", at another rent")}`;
}

/** The BACK badge's title; `asOf` is the run the table shows, so a unit that came back in it says since when it was missing. */
export function backTitle(first: UnitFirstSeen | undefined, asOf: string, day: DayWords): string {
  if (!first) return "Back on the leasing site";
  const reason = firstSeenReason(first, day);
  const missingFrom = first.away && Date.parse(first.away.back) === Date.parse(asOf) ? first.away.from : null;
  return `Back on the leasing site — first seen ${day(first.firstSeen)}${reason ? ` (${reason}, so it may have been listed before then)` : ""}${
    missingFrom ? `; missing from the tracker’s readings from ${day(missingFrom)}` : ""
  }`;
}

/** The Listed column's header title. */
export const LISTED_HEADER = `Days since the tracker first saw this unit listed, with a price or without. ≥: it may have been listed before then, as it was in the tracker’s first reading of this building, the reading before was done another way (a dashed line on the price chart), or the building’s last successful reading before was ${UNREAD_GAP_DAYS} days or more earlier. A unit that went missing from the tracker’s readings and came back has no ≥, as it was not listed all those days; its own title says when.`;

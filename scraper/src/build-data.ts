import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assembleWeekdayBrief, focusDeltaFromRuns } from "../../shared/src/brief";
import {
  alsoListedKey,
  alsoListedKeys,
  chicagoDate,
  comparablePrev,
  computeDelta,
  deltaContextFor,
  listingKey,
  priorChicagoDayRun,
  sameReader,
} from "../../shared/src/delta";
import { listingLeads, unvouched } from "../../shared/src/leaseStart";
import { comparePrices, uniformReprice } from "../../shared/src/listing";
import {
  SnapshotSchema,
  type AlsoListed,
  type AlsoListedCompiled,
  type BuildingConfig,
  type BuildingHistory,
  type BuildingSnapshot,
  type CompiledConfig,
  type DataWarning,
  type FloorplanPoint,
  type MethodChange,
  type OmittedListing,
  type Snapshot,
  type UnitFirstSeen,
  type UnitListing,
} from "../../shared/src/types";
import { siteDisagreements, type Observed } from "./observed";
import { loadConfig } from "./run";

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** One successful scrape of one building, as the compiler sees it. */
export interface OkRun {
  timestamp: string;
  units: UnitListing[];
  /** Historical: units the old lease-term cap dropped from `units` that run. */
  omitted?: OmittedListing[];
  /** Undefined when the run did not record such rows at all. */
  alsoListed?: AlsoListed[] | undefined;
  notices?: string[];
  /** What the run could not read although it succeeded. */
  gaps?: string[];
  /** What the site, as read that run, said of the facts buildings.json records under `publishes`. */
  observed?: Observed;
  /** How the run was read (`source.adapter`): see LeadRun in shared/src/leaseStart.ts. */
  adapter?: string;
}

/** How far back a "this detail used to be there" check looks. */
const PARTIAL_DATA_LOOKBACK_RUNS = 14;

/** The most recent run before the latest (the last of `okRuns`), within the look-back, read the way it was (sameReader). */
function lastReadSameWay(okRuns: OkRun[], latest: OkRun): OkRun | null {
  for (let i = okRuns.length - 2; i >= Math.max(0, okRuns.length - 1 - PARTIAL_DATA_LOOKBACK_RUNS); i--) {
    if (sameReader(okRuns[i]!, latest)) return okRuns[i]!;
  }
  return null;
}

const share = (units: UnitListing[], has: (u: UnitListing) => boolean): number =>
  units.length === 0 ? 0 : units.filter(has).length / units.length;

/**
 * For rows now listed without a price: the price the same plan / unit last
 * carried on the site, and when — "Contact for Pricing" after $2,250 says
 * more than "Contact for Pricing" alone. A plan's own row (no unit number)
 * takes it from the last run that priced the plan or any of its apartments
 * (same plan name and bed count), at the lowest of them, as the plan's
 * "starting from" price would be: a plan whose last apartment was let is
 * shown alone, and its apartments' rents are its latest prices.
 */
export function withLastPrices(rows: AlsoListed[], okRuns: OkRun[]): AlsoListedCompiled[] {
  return rows.map((row) => {
    if (row.price !== undefined) return row;
    const key = alsoListedKeys([row])[0];
    if (!key) return row;
    const same = row.unitNumber
      ? (u: UnitListing) => listingKey(u) === key
      : (u: UnitListing) => u.floorplanName === row.floorplanName && u.beds === row.beds;
    for (let i = okRuns.length - 1; i >= 0; i--) {
      const run = okRuns[i]!;
      const was = run.units.filter(same);
      if (was.length > 0) return { ...row, lastPrice: Math.min(...was.map((u) => u.price)), lastPricedAt: run.timestamp };
    }
    return row;
  });
}

/**
 * A run that lists fewer than half of what the run before it did (of at
 * least 4) is most likely a partial read, not a building half let in a day:
 * the count-drop warning, and what is missing from it is not taken as gone.
 */
const halved = (before: number, now: number): boolean => before >= 4 && now < before * 0.5;

/** The keys of BuildingHistory.perUnitMeta a run lists, in any form: with a price, left out by the old lease cap, or without a price. */
function listedKeys(run: OkRun): Set<string> {
  const keys = new Set<string>();
  for (const u of run.units) keys.add(u.unitNumber || listingKey(u));
  for (const o of run.omitted ?? []) if (o.unitNumber) keys.add(o.unitNumber);
  for (const a of run.alsoListed ?? []) {
    const key = a.unitNumber || alsoListedKey(a);
    if (key) keys.add(key);
  }
  return keys;
}

/**
 * For every listing the runs (oldest first) show, keyed as perUnitMeta is:
 * the first run that listed it in any form, why that may not be when it was
 * listed (`unvouched`), and its last time off the site (UnitFirstSeen).
 * Two kinds of run say nothing of whether it was still there: one read
 * another way than the last one that listed it (an apartment can sit inside
 * a floor plan's row), and one that lost half of what the run before it
 * listed (`halved`: on 8 Sep 2026 the old lease cap first dropped units
 * without recording them).
 */
export function sightingsOf(
  okRuns: readonly OkRun[],
): Map<string, Pick<UnitFirstSeen, "firstSeen" | "bound" | "readBefore" | "away">> {
  const out = new Map<string, Pick<UnitFirstSeen, "firstSeen" | "bound" | "readBefore" | "away">>();
  const lastListedIn = new Map<string, OkRun>();
  const gone = new Map<string, string>();
  let listedBefore = new Set<string>();
  okRuns.forEach((run, i) => {
    const previous = i > 0 ? okRuns[i - 1]! : null;
    const listed = listedKeys(run);
    const partial = halved(listedBefore.size, listed.size);
    listedBefore = listed;
    for (const key of listed) {
      const seen = out.get(key);
      if (!seen) {
        const bound = unvouched(previous, run);
        out.set(key, {
          firstSeen: run.timestamp,
          ...(bound ? { bound } : {}),
          ...(bound === "unread-gap" ? { readBefore: previous!.timestamp } : {}),
        });
      } else {
        const from = gone.get(key);
        if (from !== undefined) {
          seen.away = { from, back: run.timestamp, times: (seen.away?.times ?? 0) + 1 };
          gone.delete(key);
        }
      }
      lastListedIn.set(key, run);
    }
    if (partial) return;
    for (const [key, last] of lastListedIn) {
      if (!listed.has(key) && !gone.has(key) && sameReader(last, run)) gone.set(key, run.timestamp);
    }
  });
  return out;
}

/**
 * Data-sanity alarms so a broken scrape never masquerades as market truth.
 * `publishes` is what buildings.json records about the building now, which
 * the latest reading of the site is held to.
 */
export function computeWarnings(
  lastAny: BuildingSnapshot | null,
  okRuns: OkRun[],
  latestOmitted: OmittedListing[] = [],
  publishes: BuildingConfig["publishes"] = undefined,
): DataWarning[] {
  const warnings: DataWarning[] = [];
  if (lastAny?.status === "error") {
    const lastGood = okRuns[okRuns.length - 1];
    const lastGoodBit = lastGood
      ? ` Showing data from ${chicagoDate(lastGood.timestamp)}.`
      : "";
    warnings.push({
      code: "scrape-error",
      message: lastAny.blocked
        ? `The leasing site's bot protection refused the last scrape, so nothing new could be read.${lastGoodBit} The next scheduled run will ask again.`
        : `Last scrape failed: ${lastAny.error ?? "unknown error"}.${lastGoodBit}`,
    });
  }
  const latest = okRuns[okRuns.length - 1];
  // Where the site, as last read, disagrees with what buildings.json records
  // about it now: the page words those facts from buildings.json. Held to the
  // config this build compiles, so bringing either into line clears it.
  for (const text of siteDisagreements(latest?.observed, publishes)) {
    warnings.push({ code: "config-mismatch", message: text });
  }
  // Judged against the same baseline the daily brief uses — the last run of
  // an earlier Chicago day — so a second run on the same day does not erase
  // a warning the morning run raised. (No earlier day yet: the previous run.)
  // When that run was read another way (sameReader), the latest is held to
  // the most recent earlier run read the way it was, within the look-back: a
  // second run on the day a site comes to be read another way is then
  // checked against the first, not against rows of another kind, and a run
  // back on an old reader is held to that reader's last run. Only with no such
  // run is it held to the other reading: these checks are there to catch a
  // reading that lost what the one before had.
  const prior = latest ? (priorChicagoDayRun(okRuns, latest) ?? okRuns[okRuns.length - 2]) : undefined;
  const prev = latest && prior && !sameReader(prior, latest) ? (lastReadSameWay(okRuns, latest) ?? prior) : prior;
  if (!latest || !prev) return warnings;

  if (latest.units.length === 0 && prev.units.length > 0) {
    warnings.push({
      code: "empty-run",
      message: `Latest scrape returned 0 units (previous run had ${prev.units.length}) — check the leasing site: either the building is fully leased or its page changed.`,
    });
  }

  // Price jump: judged on units present in BOTH runs, compared like for like,
  // so new/removed inventory and lease-term switches cannot fake a move.
  const prevByKey = new Map(prev.units.map((u) => [listingKey(u), u]));
  const ratios: number[] = [];
  for (const u of latest.units) {
    const before = prevByKey.get(listingKey(u));
    if (!before) continue;
    const cmp = comparePrices(before, u);
    if (!cmp.notComparable && cmp.from > 0) ratios.push(cmp.to / cmp.from);
  }
  if (ratios.length >= 4) {
    const move = median(ratios) - 1;
    if (Math.abs(move) > 0.15) {
      warnings.push({
        code: "price-jump",
        message: `Prices of the ${ratios.length} units listed in both runs moved ${move > 0 ? "+" : "−"}${Math.round(Math.abs(move) * 100)}% (median) in one run — verify before trusting.`,
      });
    }
  }

  // Every unit moving by the same ratio at once: a concession, not a rent
  // change. That is said of the site, so only of two runs read the same way.
  const uniform = sameReader(prev, latest) ? uniformReprice(prev.units, latest.units) : null;
  if (uniform) {
    const down = uniform.ratio < 1;
    warnings.push({
      code: "uniform-reprice",
      message: `All ${uniform.units} units listed in both runs were repriced by the same ${down ? "−" : "+"}${(Math.abs(uniform.ratio - 1) * 100).toFixed(1)}% at once. That pattern usually means a concession (free rent) was ${down ? "netted into" : "taken out of"} the advertised prices, not that base rent changed — check the site's current special.`,
    });
  }

  if (latest.units.length > 0 && halved(prev.units.length, latest.units.length)) {
    const omitted = latestOmitted.length;
    const accounted = latest.units.length + omitted;
    if (omitted > 0 && accounted >= prev.units.length * 0.5) {
      // Historical lease-cap omission explains the drop — not a partial scrape.
    } else {
      const omitBit = omitted > 0 ? `; ${omitted} omitted over-cap` : "";
      warnings.push({
        code: "count-drop",
        message: `Listing count halved in one run (${prev.units.length} → ${latest.units.length}${omitBit}) — possible partial scrape.`,
      });
    }
  }

  // Detail that was there yesterday and is mostly gone today means a
  // secondary request failed (e.g. the lease-term API), not that the site
  // stopped publishing it.
  const checks: [string, (u: UnitListing) => boolean][] = [
    ["lease-term price tables", (u) => (u.leaseTerms?.length ?? 0) > 0],
    ["move-in dates", (u) => u.availableDate !== null],
  ];
  // Compared with any recent run that still had the detail, so the warning
  // stays up until the data is back instead of vanishing after one run.
  const recent = okRuns.slice(-(PARTIAL_DATA_LOOKBACK_RUNS + 1), -1);
  for (const [what, has] of checks) {
    if (latest.units.length < 2 || share(latest.units, has) >= 0.5) continue;
    const hadIt = [...recent].reverse().find((r) => r.units.length >= 2 && share(r.units, has) >= 0.5);
    if (!hadIt) continue;
    const n = latest.units.filter(has).length;
    warnings.push({
      code: "partial-data",
      message: `Only ${n} of ${latest.units.length} units have ${what} in the latest scrape; the run of ${chicagoDate(hadIt.timestamp)} had them. If the next refresh does not bring them back, a request the scraper makes is failing.`,
    });
  }
  return warnings;
}

const CAPPED_NOTE =
  "From here the tracker stored each unit's cheapest rent for a lease of 14 months or less, and left out units that had none.";
const ADVERTISED_NOTE =
  "From here on: the rent the leasing site itself advertises, at the lease length it advertises — and every listed unit.";
/** Switches closer together than this are one changeover, not separate events. */
const CHANGEOVER_GAP_DAYS = 10;

/**
 * Where the MEANING of a building's stored prices changed. From 8 Sep to 14
 * Nov 2026 the scraper stored each 1225 unit at its cheapest rent for a lease
 * of 14 months or less (and left out units without one); before and after,
 * the rent the site advertises. A chart line stepping at those points is the
 * method, not the market — the chart marks them.
 *
 * While the new scraper was being checked, the old one was still on the
 * schedule, so for a few days runs of both kinds alternate. Those switches are
 * reported as one stretch (`until`) rather than a row of separate markers.
 *
 * The other kind: the site began to be read another way (readerChanges).
 */
export function findMethodChanges(okRuns: OkRun[]): MethodChange[] {
  return [...leaseCapChanges(okRuns), ...readerChanges(okRuns)].sort((a, b) => a.t.localeCompare(b.t));
}

/**
 * What the tracker recorded before and after it began to read a site another
 * way, by "reader before → reader after" (`source.adapter`).
 */
const READINGS: Record<string, { after: string; before: string }> = {
  "playwright-generic→sightmap": {
    after: "each apartment, from the building’s floor-plan map",
    before: "mostly floor plans, read by a general page reader",
  },
  "playwright-generic→leo": {
    after: "each apartment, from the building’s own listings",
    // Its ten rows of 3 Aug carry no numbers, but nine are the Leo reader's
    // apartments of that evening, one for one by size and rent.
    before: "apartments, without their numbers, read by a general page reader",
  },
  "stead220→stead220-apartments": {
    after: "each apartment at its own floor’s rent, as the site’s table of apartments shows it",
    before: "one row per floor plan, at its “starting from” price",
  },
};

const readingsOf = (before: string | undefined, after: string | undefined): { after: string; before: string } =>
  READINGS[`${before}→${after}`] ?? { after: `the site read another way (by “${after}”)`, before: `by “${before}”` };

/**
 * Where the site began to be read another way (sameReader in
 * shared/src/delta.ts): 1225 Old Town and The Leo from the second run on 3
 * Aug 2026, each by a reader of its own instead of a general page reader;
 * Stead 220 in December 2026, apartment by apartment instead of plan by plan.
 * Changes that come back and forth within CHANGEOVER_GAP_DAYS (two readers
 * on the schedule at once) are one stretch.
 */
function readerChanges(okRuns: OkRun[]): MethodChange[] {
  const switches: { t: string; after: string; before: string }[] = [];
  for (let i = 1; i < okRuns.length; i++) {
    const before = okRuns[i - 1]!;
    const run = okRuns[i]!;
    if (!sameReader(before, run)) switches.push({ t: run.timestamp, ...readingsOf(before.adapter, run.adapter) });
  }
  const gapDays = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
  const out: MethodChange[] = [];
  for (let i = 0; i < switches.length; ) {
    let j = i;
    while (j + 1 < switches.length && gapDays(switches[j]!.t, switches[j + 1]!.t) <= CHANGEOVER_GAP_DAYS) j++;
    const first = switches[i]!;
    const last = switches[j]!;
    out.push(
      j > i
        ? {
            t: first.t,
            until: last.t,
            note: `In this stretch runs read the site one way or the other, so its points are not all like for like. After it: ${last.after}.`,
          }
        : { t: first.t, note: `From here on: ${first.after}. Before: ${first.before}.` },
    );
    i = j + 1;
  }
  return out;
}

/**
 * The first run of the unbroken stretch read the way the latest run was
 * (sameReader), or undefined when every run was read that way.
 */
export function readSinceOf(okRuns: readonly OkRun[]): string | undefined {
  const latest = okRuns[okRuns.length - 1];
  if (!latest) return undefined;
  let i = okRuns.length - 1;
  while (i > 0 && sameReader(okRuns[i - 1]!, latest)) i--;
  return i > 0 ? okRuns[i]!.timestamp : undefined;
}

/** The old lease cap's switches (see findMethodChanges). */
function leaseCapChanges(okRuns: OkRun[]): MethodChange[] {
  const switches: { t: string; capped: boolean }[] = [];
  let capped = false;
  for (const run of okRuns) {
    const isCapped = (run.omitted?.length ?? 0) > 0;
    if (isCapped !== capped) switches.push({ t: run.timestamp, capped: isCapped });
    capped = isCapped;
  }
  const gapDays = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
  const out: MethodChange[] = [];
  for (let i = 0; i < switches.length; ) {
    let j = i;
    while (j + 1 < switches.length && gapDays(switches[j]!.t, switches[j + 1]!.t) <= CHANGEOVER_GAP_DAYS) j++;
    const first = switches[i]!;
    const last = switches[j]!;
    if (j > i) {
      out.push({
        t: first.t,
        until: last.t,
        note: `In this stretch runs used one method or the other (the old scraper was still on the schedule while the new one was being checked), so its points are not all like for like. After it: ${
          last.capped
            ? "each unit's cheapest rent for a lease of 14 months or less."
            : "the rent the leasing site itself advertises, at the lease length it advertises — and every listed unit."
        }`,
      });
    } else {
      out.push({ t: first.t, note: first.capped ? CAPPED_NOTE : ADVERTISED_NOTE });
    }
    i = j + 1;
  }
  return out;
}

/**
 * Every committed snapshot that reads as one, oldest first, and the names of
 * the files that do not. The compiler goes by this, and so does the check
 * that follows a deployment: what the one leaves out, the other must not ask
 * the site for.
 */
export function loadSnapshots(root: string): { snapshots: Snapshot[]; skipped: string[] } {
  const snapDir = join(root, "data", "snapshots");
  const snapshots: Snapshot[] = [];
  const skipped: string[] = [];
  if (existsSync(snapDir)) {
    for (const f of readdirSync(snapDir).sort()) {
      if (!f.endsWith(".json")) continue;
      try {
        snapshots.push(SnapshotSchema.parse(JSON.parse(readFileSync(join(snapDir, f), "utf8"))));
      } catch (err) {
        skipped.push(f);
        console.warn(`Skipping invalid snapshot ${f}: ${err instanceof Error ? err.message : err}`);
      }
    }
  }
  snapshots.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  return { snapshots, skipped };
}

/**
 * Compile committed per-run snapshots into the compact per-building files the
 * static frontend fetches. Runs at build time; output is gitignored.
 */
export function buildData(root: string): void {
  const config = loadConfig(root);
  const outDir = join(root, "web", "public", "data");
  mkdirSync(join(outDir, "buildings"), { recursive: true });

  const { snapshots, skipped } = loadSnapshots(root);

  const focusBeds = config.focus?.beds ?? null;
  const warningCounts: Record<string, number> = {};
  const briefInputs: { id: string; name: string; history: BuildingHistory; rentIsLowest: boolean }[] = [];

  for (const building of config.buildings) {
    const history: BuildingHistory = {
      buildingId: building.id,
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
    };

    const okRuns: OkRun[] = [];
    let lastAny: BuildingSnapshot | null = null;
    let lastSnapTs: string | null = null;
    let failedRuns = 0;
    for (const snap of snapshots) {
      const bs = snap.buildings.find((b) => b.buildingId === building.id);
      if (!bs) continue;
      lastAny = bs;
      lastSnapTs = snap.timestamp;
      failedRuns = bs.status === "ok" ? 0 : failedRuns + 1;
      if (bs.status !== "ok") continue;
      okRuns.push({
        timestamp: snap.timestamp,
        units: bs.units,
        omitted: bs.omitted ?? [],
        // Left undefined on runs that did not record such rows (before 15 Nov
        // 2026): "none listed" and "not recorded" are different things.
        alsoListed: bs.alsoListed,
        notices: bs.notices ?? [],
        gaps: bs.gaps ?? [],
        ...(bs.observed ? { observed: bs.observed } : {}),
        adapter: bs.source.adapter,
      });
    }
    if (lastAny && lastSnapTs) {
      history.lastAttempt = {
        timestamp: lastSnapTs,
        status: lastAny.status,
        ...(lastAny.status === "error" && lastAny.error ? { error: lastAny.error } : {}),
        ...(lastAny.status === "error" && lastAny.blocked ? { blocked: true } : {}),
        ...(failedRuns > 0 ? { failedRuns } : {}),
      };
    }

    // When each listing was first seen in any form, and since (sightingsOf);
    // its first price is the first run that priced it.
    const sightings = sightingsOf(okRuns);
    const firstPriced = (key: string, at: string, price: number, term: number | null | undefined): UnitFirstSeen => {
      const seen = sightings.get(key);
      return {
        firstSeen: seen?.firstSeen ?? at,
        firstPrice: price,
        ...(term != null ? { firstTerm: term } : {}),
        ...(seen && seen.firstSeen !== at ? { firstPricedAt: at } : {}),
        ...(seen?.bound ? { bound: seen.bound } : {}),
        ...(seen?.readBefore ? { readBefore: seen.readBefore } : {}),
        ...(seen?.away ? { away: seen.away } : {}),
      };
    };
    for (const run of okRuns) {
      history.runs.push(run.timestamp);
      const byPlan = new Map<string, number[]>();
      // The lease term behind each plan's cheapest price that run, when known.
      const cheapestOfPlan = new Map<string, UnitListing>();
      for (const u of run.units) {
        if (u.unitNumber) {
          (history.perUnit[u.unitNumber] ??= []).push({
            t: run.timestamp,
            price: u.price,
            ...(u.leaseTermMonths != null ? { term: u.leaseTermMonths } : {}),
          });
          history.perUnitMeta[u.unitNumber] ??= firstPriced(u.unitNumber, run.timestamp, u.price, u.leaseTermMonths);
        } else {
          // Floorplan / stack listings (Stead 220) have no unit number; they
          // get first-seen metadata under the identity deltas use for them.
          const key = listingKey(u);
          history.perUnitMeta[key] ??= firstPriced(key, run.timestamp, u.price, u.leaseTermMonths);
        }
        const prices = byPlan.get(u.floorplanName) ?? [];
        prices.push(u.price);
        byPlan.set(u.floorplanName, prices);
        const cheapest = cheapestOfPlan.get(u.floorplanName);
        if (!cheapest || u.price < cheapest.price) cheapestOfPlan.set(u.floorplanName, u);
      }
      // Units the old lease cap left out of `units` (8 Sep – 14 Nov 2026) were
      // on the site all the same, and their snapshots recorded what the site
      // advertised. Give them their place in the per-unit history — so a unit
      // listed for two months is not shown as "first seen today" — without
      // touching the snapshot files. (Floorplan aggregates stay as they were:
      // mixing these headline prices into the capped ones would distort them.)
      for (const o of run.omitted ?? []) {
        if (!o.unitNumber) continue;
        (history.perUnit[o.unitNumber] ??= []).push({
          t: run.timestamp,
          price: o.advertisedPrice,
          term: o.leaseTermMonths,
        });
        history.perUnitMeta[o.unitNumber] ??= firstPriced(o.unitNumber, run.timestamp, o.advertisedPrice, o.leaseTermMonths);
      }
      for (const [plan, prices] of byPlan) {
        const point: FloorplanPoint = {
          t: run.timestamp,
          minPrice: Math.min(...prices),
          avgPrice: Math.round(prices.reduce((s, p) => s + p, 0) / prices.length),
          count: prices.length,
          ...(cheapestOfPlan.get(plan)?.leaseTermMonths != null
            ? { term: cheapestOfPlan.get(plan)!.leaseTermMonths! }
            : {}),
        };
        (history.perFloorplan[plan] ??= []).push(point);
      }
    }

    const methodChanges = findMethodChanges(okRuns);
    if (methodChanges.length > 0) history.methodChanges = methodChanges;
    const readSince = readSinceOf(okRuns);
    if (readSince) history.readSince = readSince;

    // How far ahead of its move-in day this building has listed an apartment,
    // as far as the runs show it: what tells the owner when listings for the
    // day their lease is to start should appear. Left out while the tracker
    // has not watched a single apartment being listed there.
    const lead = listingLeads(okRuns);
    if (lead.days.length > 0 || lead.listedWhenFree > 0) history.listingLead = lead;

    const latest = okRuns[okRuns.length - 1];
    if (latest) {
      // The run before, unless it was read another way (sameReader): then
      // this run is a first reading, with nothing in it "new" or "removed".
      const prev = comparablePrev(okRuns[okRuns.length - 2], latest);
      history.latest = { timestamp: latest.timestamp, units: latest.units };
      history.delta = computeDelta(
        prev ? prev.units : null,
        latest.units,
        prev ? prev.timestamp : null,
        latest.timestamp,
        // Rows that were / are on the site outside the unit list (the old
        // lease cap's omissions, plans listed without a price) are neither
        // "new" nor "removed"; a unit seen in an earlier run is a re-listing.
        deltaContextFor(okRuns, prev, latest),
      );
      history.omitted = latest.omitted ?? [];
      history.alsoListed = withLastPrices(latest.alsoListed ?? [], okRuns);
      history.notices = latest.notices ?? [];
      if (latest.gaps && latest.gaps.length > 0) history.gaps = latest.gaps;
      history.focusDelta = focusDeltaFromRuns(okRuns, focusBeds);
    }
    history.warnings = computeWarnings(lastAny, okRuns, latest?.omitted ?? [], building.publishes);
    warningCounts[building.id] = history.warnings.length;
    briefInputs.push({ id: building.id, name: building.name, history, rentIsLowest: building.publishes?.rentIsLowest === true });

    writeFileSync(join(outDir, "buildings", `${building.id}.json`), JSON.stringify(history));
  }

  const generated = new Date().toISOString();
  const compiledConfig: CompiledConfig = {
    ...config,
    health: {
      generated,
      buildings: warningCounts,
      snapshots: snapshots.length,
      // sorted by time above: the last one is the newest
      ...(snapshots.length > 0 ? { latestSnapshot: snapshots[snapshots.length - 1]!.timestamp } : {}),
      ...(skipped.length > 0 ? { skippedSnapshots: skipped } : {}),
    },
  };
  writeFileSync(join(outDir, "config.json"), JSON.stringify(compiledConfig));

  const brief = assembleWeekdayBrief(briefInputs, focusBeds, generated);
  writeFileSync(join(outDir, "brief.json"), JSON.stringify(brief));

  const skylineSrc = join(root, "data", "skyline.geojson");
  if (existsSync(skylineSrc)) {
    copyFileSync(skylineSrc, join(outDir, "skyline.geojson"));
  }

  const unitmapsDir = join(root, "data", "unitmaps");
  if (existsSync(unitmapsDir)) {
    mkdirSync(join(outDir, "unitmaps"), { recursive: true });
    for (const f of readdirSync(unitmapsDir)) {
      if (f.endsWith(".json")) copyFileSync(join(unitmapsDir, f), join(outDir, "unitmaps", f));
    }
  }

  console.log(
    `Compiled ${snapshots.length} snapshot(s) for ${config.buildings.length} building(s) → web/public/data/ (brief ${brief.summary.drops} drops / ${brief.summary.newListings} new)`,
  );
  if (skipped.length > 0) {
    // A snapshot that no longer parses silently removes a day of history from
    // the dashboard — make that impossible to miss in the build log.
    console.error(
      `WARNING: ${skipped.length} snapshot file(s) failed schema validation and were left out: ${skipped.join(", ")}`,
    );
  }
}

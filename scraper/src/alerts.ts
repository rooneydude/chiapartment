import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  computeFocusDelta,
  deltaContextFor,
  isRelisted,
  listingKey,
  pricedAgainInfo,
  sameReader,
  type DeltaRun,
} from "../../shared/src/delta";
import { isNearStart, NEAR_START_AFTER_DAYS, NEAR_START_BEFORE_DAYS, startFit, startFitWords } from "../../shared/src/leaseStart";
import { isAvailableNow, priceAtTerm, uniformReprice } from "../../shared/src/listing";
import { chicagoDate } from "../../shared/src/time";
import { SnapshotSchema, type Snapshot, type UnitListing } from "../../shared/src/types";
import { loadConfig } from "./run";

/** Where the dashboard is: the link at the foot of every alert. */
export const DASHBOARD_URL = "https://rooneydude.github.io/chiapartment/";

/**
 * Compare the last two *successful* scrapes per building and produce a
 * GitHub-issue-ready markdown alert covering only the bed counts the user
 * shops for (config.focus). Writes nothing when there is nothing worth a
 * notification. Floorplan-only listings (Stead stacks) participate via
 * floorplan+beds identity.
 *
 * Only buildings the LATEST snapshot actually scraped are considered, so a
 * manual single-building refresh never re-announces yesterday's changes for
 * every other building. Price moves are like-for-like: the site switching
 * which lease length it headlines is not a drop, and every unit moving by the
 * same ratio at once is reported as what it almost certainly is — a
 * concession, not a rent cut.
 *
 * When the config names the day the owner's lease is to start
 * (focus.leaseStart), a new listing, a price drop or a changed move-in date
 * on an apartment that is free near that day is marked 🎯 and put first in
 * its section, and the apartments so marked are counted in the title. And an
 * apartment whose move-in day comes within reach of the start day, or moves
 * within reach of it — a date that changed, or one the site gives for the
 * first time — raises the alert by itself, which no other date change does.
 * The passing of time raises nothing: not a date that merely arrives, nor
 * the day on which everything that is free now comes within thirty days.
 * Nor does a date that goes missing for a run and comes back as it was.
 * For most of the year no listing is near the day, and once it has passed
 * none is marked: the alert reads as it always did.
 */

export interface AlertResult {
  markdown: string | null;
  title: string | null;
  drops: number;
  newUnits: number;
  errors: number;
  /** How many of the apartments in the alert are free near the day the lease is to start. */
  nearStart: number;
}

/** Every successful scrape of one building, oldest first. */
function okRunsOf(snaps: Snapshot[], buildingId: string): DeltaRun[] {
  const ok: DeltaRun[] = [];
  for (const snap of snaps) {
    const bs = snap.buildings.find((b) => b.buildingId === buildingId);
    if (!bs || bs.status !== "ok") continue;
    ok.push({
      timestamp: snap.timestamp,
      units: bs.units,
      omitted: bs.omitted ?? [],
      // Left undefined on runs that did not record such rows (before 15 Nov 2026).
      alsoListed: bs.alsoListed,
      adapter: bs.source.adapter,
    });
  }
  return ok;
}

/** The building's most recent consecutive failures: how many, and how many were refusals. */
function failureStreak(snaps: Snapshot[], buildingId: string): { failed: number; refused: number } {
  let failed = 0;
  let refused = 0;
  for (let i = snaps.length - 1; i >= 0; i--) {
    const bs = snaps[i]!.buildings.find((b) => b.buildingId === buildingId);
    if (!bs) continue;
    if (bs.status === "ok") break;
    failed++;
    // Only an unbroken run of refusals counts as "refused N times".
    if (bs.blocked && refused === failed - 1) refused++;
  }
  return { failed, refused };
}

const shortDay = (iso: string): string =>
  new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: iso.length === 10 ? "UTC" : "America/Chicago",
  });

const bedsText = (beds: number): string => (beds === 0 ? "studio" : `${beds} BR`);
/** Marks a line about an apartment that is free near the day the lease is to start. */
const NEAR = "🎯";
/** Those lines first; the rest in the order they came. */
const nearFirst = (lines: string[]): string[] => [...lines.filter((l) => l.includes(NEAR)), ...lines.filter((l) => !l.includes(NEAR))];
const usd = (n: number): string => `$${n.toLocaleString("en-US")}`;

/**
 * Text that came from a leasing site (or an error message), made safe to
 * paste into a markdown list item: one line, no markup of its own.
 */
export function plain(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/<!--|-->/g, "")
    .replace(/[\\`*_[\]<>|#]/g, (c) => `\\${c}`)
    .trim();
}

/** "#0624" or the floor-plan name, with the site's text made safe. */
const labelOf = (u: Pick<UnitListing, "unitNumber" | "floorplanName">): string =>
  u.unitNumber ? `#${plain(u.unitNumber)}` : plain(u.floorplanName);

/** "move-in now" / "move-in Dec 26, 2026" / "" when the site gives no date. */
function moveInText(u: UnitListing, asOf: string): string {
  const now = isAvailableNow(u, asOf);
  if (now === true) return "move-in now";
  if (u.availableDate) return `move-in ${shortDay(u.availableDate)}`;
  return "";
}

/** "now" / "Dec 26, 2026" / "not given": the move-in day as one side of "move-in X → Y" (no listing: the tracker never had a day for it). */
function moveInSide(u: UnitListing | null, asOf: string): string {
  const text = u === null ? "" : moveInText(u, asOf);
  return text === "" ? "not given" : text.slice("move-in ".length);
}

/**
 * Said after the rent a site advertises for an apartment, where it calls
 * that rent the lowest possible for it (publishes.rentIsLowest): the rent
 * for a given move-in date and lease length, the one shown included, can be
 * higher.
 */
const LOWEST = "the site's lowest possible rent for it";

/**
 * Said instead after a drop to a price that is not the rent the site
 * advertises (one from the apartment's lease table, compared like for like
 * with an earlier quote at that length: PriceChange.toAdvertised): the claim
 * is not made of that price, so this names the rent it is made of.
 */
function lowestIsAdvertised(u: UnitListing): string {
  const range = u.priceMax !== undefined ? `–${usd(u.priceMax)}` : "";
  const term = u.leaseTermMonths != null ? ` (${u.leaseTermMonths}-mo lease)` : "";
  return `the site's lowest possible rent for it is the one it advertises, ${usd(u.price)}${range}${term}`;
}

/** "18-mo lease; 12-mo $4,955" — whatever the site publishes about terms. */
function leaseText(u: UnitListing, compareTerm: number): string {
  const bits: string[] = [];
  if (u.leaseTermMonths != null) bits.push(`${u.leaseTermMonths}-mo lease`);
  const atCompare = priceAtTerm(u, compareTerm);
  if (atCompare !== null && u.leaseTermMonths !== compareTerm) {
    bits.push(`${compareTerm}-mo ${usd(atCompare)}`);
  }
  return bits.join("; ");
}

export function loadSnapshots(root: string): Snapshot[] {
  const dir = join(root, "data", "snapshots");
  if (!existsSync(dir)) return [];
  const out: Snapshot[] = [];
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    // One unreadable file — bad JSON or bad shape — must not silence alerting
    // for everything else.
    try {
      const parsed = SnapshotSchema.safeParse(JSON.parse(readFileSync(join(dir, f), "utf8")));
      if (parsed.success) out.push(parsed.data);
      else console.warn(`alerts: skipping invalid snapshot ${f}`);
    } catch (err) {
      console.warn(`alerts: skipping unreadable snapshot ${f} (${err instanceof Error ? err.message : err})`);
    }
  }
  return out.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

export function buildAlerts(root: string, snapshots?: Snapshot[]): AlertResult {
  const config = loadConfig(root);
  const focusBeds = config.focus?.beds ?? null;
  const compareTerm = config.focus?.compareLeaseTermMonths ?? 12;
  const nameOf = new Map(config.buildings.map((b) => [b.id, b.name]));
  const none: AlertResult = { markdown: null, title: null, drops: 0, newUnits: 0, errors: 0, nearStart: 0 };
  let leaseStart = config.focus?.leaseStart ?? null;
  /** The apartments marked: one that has two lines (a price drop and a changed date) is one apartment. */
  const nearUnits = new Set<string>();
  /** " · 🎯 12 days before your start" for an apartment free near the day the lease is to start, and counts it; "" for any other. */
  const nearMark = (buildingId: string, u: UnitListing, asOf: string): string => {
    if (leaseStart === null) return "";
    const fit = startFit(u, asOf, leaseStart);
    if (!isNearStart(fit)) return "";
    nearUnits.add(`${buildingId}|${listingKey(u)}`);
    return ` · ${NEAR} ${startFitWords(fit.daysBefore)}`;
  };

  const snaps = snapshots ?? loadSnapshots(root);
  if (snaps.length < 2) return none;

  const latest = snaps[snaps.length - 1]!;
  // A start day that has passed is no longer shopped for: nothing is held against it.
  if (leaseStart !== null && chicagoDate(latest.timestamp) > leaseStart) leaseStart = null;

  const dropLines: string[] = [];
  // Drops that are part of an across-the-board repricing: a concession.
  const concessionLines: string[] = [];
  const newLines: string[] = [];
  const errorLines: string[] = [];
  // Move-in date changes ride along with an alert; alone they do not raise
  // one — unless the apartment has come within reach of the day the lease is
  // to start, or moved within reach of it.
  const dateLines: string[] = [];
  let nearMoves = 0;

  for (const building of config.buildings) {
    const name = plain(nameOf.get(building.id) ?? building.id);
    const lowest = building.publishes?.rentIsLowest ? ` · ${LOWEST}` : "";
    const latestBs = latest.buildings.find((b) => b.buildingId === building.id);
    // Not part of this run (single-building refresh): nothing new to say.
    if (!latestBs) continue;
    const okRuns = okRunsOf(snaps, building.id);
    if (latestBs.status === "error") {
      const streak = failureStreak(snaps, building.id);
      const lastGood = okRuns[okRuns.length - 1];
      const since = lastGood ? ` Showing data from ${shortDay(lastGood.timestamp)}.` : "";
      if (latestBs.blocked) {
        // One refusal by a site's bot protection is routine and fixes itself
        // on the next run; only a streak is worth a notification.
        if (streak.failed >= 2) {
          errorLines.push(
            streak.refused === streak.failed
              ? `- ⚠ **${name}**: the site's bot protection has refused the last ${streak.refused} scrapes.${since}`
              : `- ⚠ **${name}**: the last ${streak.failed} scrapes failed (the latest was refused by the site's bot protection).${since}`,
          );
        }
      } else {
        errorLines.push(
          `- ⚠ **${name}** scrape failed${streak.failed > 1 ? ` (${streak.failed} runs in a row)` : ""}: ${plain(latestBs.error ?? "unknown error")}${since}`,
        );
      }
      continue;
    }

    if (okRuns.length < 2) continue;
    const pair = { prev: okRuns[okRuns.length - 2]!, curr: okRuns[okRuns.length - 1]! };
    if (pair.curr.timestamp !== latest.timestamp) continue;
    // The run before was read another way (sameReader), so what changed is
    // the reading, not the site. This run is a first reading of the building,
    // as its first run was.
    if (!sameReader(pair.prev, pair.curr)) continue;

    const delta = computeFocusDelta(
      pair.prev.units,
      pair.curr.units,
      pair.prev.timestamp,
      pair.curr.timestamp,
      focusBeds,
      deltaContextFor(okRuns, pair.prev, pair.curr),
    );
    // Every unit moving by the same ratio at once: a concession netted into
    // (or taken out of) the advertised rents, not a change in base rent.
    const concession = uniformReprice(pair.prev.units, pair.curr.units);
    const reclassified = new Set(delta.reclassifiedKeys ?? []);
    const concessionLinesBefore = concessionLines.length;

    for (const c of delta.priceChanges) {
      if (c.to >= c.from || c.notComparable) continue;
      const unit = pair.curr.units.find(
        (u) => (u.unitNumber ?? u.floorplanName) === c.unitNumber,
      );
      const label = c.unitNumber === c.floorplanName ? plain(c.floorplanName) : `#${plain(c.unitNumber)}`;
      const termBit =
        c.fromTerm !== undefined && c.fromTerm === c.toTerm
          ? `${c.fromTerm}-mo lease`
          : c.fromTerm !== undefined && c.toTerm !== undefined
            ? `advertised lease ${c.fromTerm} → ${c.toTerm} mo`
            : "";
      const detail = [
        bedsText(c.beds),
        unit?.sqft ? `${unit.sqft} sqft` : "",
        termBit,
        unit ? moveInText(unit, pair.curr.timestamp) : "",
      ].filter(Boolean);
      // Only Stead 220's plan rows read before Dec 2026 carry the day the
      // building last edited the plan, which need not be when it set the price.
      const setOn = c.sourceUpdatedAt ? ` — the building last edited this floor plan on ${shortDay(c.sourceUpdatedAt)}` : "";
      // Measured from an earlier run when the unit was printed in another form in between.
      const since = c.since ? ` (since ${shortDay(c.since)})` : "";
      // The claim after the rent the site advertises; after another price, the rent it is made of.
      const claim = lowest === "" || c.toAdvertised !== false ? lowest : unit ? ` · ${lowestIsAdvertised(unit)}` : "";
      (concession ? concessionLines : dropLines).push(
        `- **${name}** ${label} (${detail.join(", ")}): ${usd(c.from)} → **${usd(c.to)}** (▼${usd(c.from - c.to)})${since}${setOn}${claim}${unit ? nearMark(building.id, unit, pair.curr.timestamp) : ""}`,
      );
    }
    if (concession && concessionLines.length > concessionLinesBefore) {
      const notices = (latestBs.notices ?? []).map((n) => `“${plain(n)}”`).join(" ");
      concessionLines.push(
        `  - _All ${concession.units} ${name} units listed in both runs moved by the same ${concession.ratio < 1 ? "−" : "+"}${(Math.abs(concession.ratio - 1) * 100).toFixed(1)}% at once._${notices ? ` The site says: ${notices}` : ""}`,
      );
    }

    for (const u of delta.newUnits) {
      const detail = [u.planType ? plain(u.planType) : bedsText(u.beds), u.sqft ? `${u.sqft} sqft` : ""].filter(Boolean);
      const tail = [leaseText(u, compareTerm), moveInText(u, pair.curr.timestamp)].filter(Boolean);
      const range = u.priceMax !== undefined ? `–${usd(u.priceMax)}` : "";
      const again = pricedAgainInfo(delta, u);
      // What kind of "new": a first appearance, back after an absence, a
      // price published for a listing that had none, or a unit that now
      // counts among the sizes being shopped for.
      let verb = "listed at";
      let was = "";
      if (again) {
        verb = again.lastPrice !== undefined ? "has a price again:" : "now has a price:";
        if (again.lastPrice !== undefined && again.lastPricedAt) {
          const diff = u.price - again.lastPrice;
          was = ` (was ${usd(again.lastPrice)} on ${shortDay(again.lastPricedAt)}${diff !== 0 ? `, ${diff < 0 ? "▼" : "▲"}${usd(Math.abs(diff))}` : ""})`;
        }
      } else if (reclassified.has(listingKey(u))) {
        verb = `now counted as a ${bedsText(u.beds)}:`;
      } else if (isRelisted(delta, u)) {
        verb = "back on the site at";
      }
      newLines.push(
        `- **${name}** ${labelOf(u)} (${detail.join(", ")}) ${verb} **${usd(u.price)}${range}**${was}${lowest}${tail.length ? ` · ${tail.join(" · ")}` : ""}${nearMark(building.id, u, pair.curr.timestamp)}`,
      );
    }
    for (const row of delta.newAlsoListed ?? []) {
      const label = row.unitNumber ? `#${plain(row.unitNumber)} ${plain(row.floorplanName)}` : plain(row.floorplanName);
      newLines.push(
        `- **${name}** ${label}${row.beds !== null ? ` (${bedsText(row.beds)})` : ""} appeared without a price — ${plain(row.note)}`,
      );
    }
    /** The apartments whose changed date has a line already. */
    const dateSaid = new Set<string>();
    for (const c of delta.dateChanges ?? []) {
      const label = c.unitNumber === c.floorplanName ? plain(c.floorplanName) : `#${plain(c.unitNumber)}`;
      const day = (d: string | null): string => (d ? shortDay(d) : "now");
      const unit = pair.curr.units.find((u) => (u.unitNumber ?? u.floorplanName) === c.unitNumber && u.beds === c.beds);
      if (unit) dateSaid.add(listingKey(unit));
      dateLines.push(
        `- **${name}** ${label} (${bedsText(c.beds)}): move-in ${day(c.from)} → **${day(c.to)}**${unit ? nearMark(building.id, unit, pair.curr.timestamp) : ""}`,
      );
    }

    // An apartment, listed in both runs, that is free near the start day and
    // whose distance to that day is not what it was — both judged on the day
    // of this run, so that time passing is not taken for a change: a date
    // that merely arrives leaves the distance as it was, and so does the day
    // on which whatever is free now comes within reach. What is left is news:
    // a date that moved, or one the site gives for the first time (which is
    // no "date change" above, there being no date to change from).
    //
    // "What it was" is the day the tracker last had for the apartment: the
    // run before's, or — where that run gives none — the last one before it
    // that does, for as long as the apartment has been listed without a
    // break. A reading that loses a building's dates for a run, and the next
    // that has them again, is no news. (On the record to 8 Dec 2026 every
    // run in which a building's listings went from no date to a date was
    // one of those: the tracker reading the site another way.)
    //
    // Rows that share one key in a run — a plan listed twice with no unit
    // numbers — cannot be told apart from one run to the next, so nothing is
    // made of them here: which of the two a day belonged to cannot be said.
    if (leaseStart !== null) {
      const listedOnce = new Set<string>();
      const listedTwice = new Set<string>();
      for (const u of pair.curr.units) {
        const key = listingKey(u);
        (listedOnce.has(key) ? listedTwice : listedOnce).add(key);
      }
      for (const u of pair.curr.units) {
        if (focusBeds !== null && !focusBeds.includes(u.beds)) continue;
        const fit = startFit(u, pair.curr.timestamp, leaseStart);
        if (!isNearStart(fit)) continue;
        const key = listingKey(u);
        if (listedTwice.has(key)) continue;
        let listedBefore = false;
        let listedTwiceThen = false;
        let was: { unit: UnitListing; asOf: string } | null = null;
        for (let i = okRuns.length - 2; i >= 0 && was === null; i--) {
          const then = okRuns[i]!.units.filter((x) => listingKey(x) === key);
          if (then.length > 1) listedTwiceThen = true; // which of those rows was this one cannot be said
          if (then.length !== 1) break; // not listed then: whatever came before is another listing
          listedBefore = true;
          if (startFit(then[0]!, pair.curr.timestamp, leaseStart).moveInDay !== null) was = { unit: then[0]!, asOf: okRuns[i]!.timestamp };
        }
        if (listedTwiceThen) continue; // the day it had cannot be known: not "given for the first time", and not moved
        if (!listedBefore) continue; // not listed in the run before: a new listing, said as one
        if (was !== null && startFit(was.unit, pair.curr.timestamp, leaseStart).daysBefore === fit.daysBefore) continue;
        nearMoves++;
        if (dateSaid.has(key)) {
          // Its line is written and marked above; counted here as well, so that what raises the alert is always in its title.
          nearUnits.add(`${building.id}|${key}`);
          continue;
        }
        dateLines.push(
          `- **${name}** ${labelOf(u)} (${bedsText(u.beds)}): move-in ${moveInSide(was?.unit ?? null, was?.asOf ?? pair.prev.timestamp)} → **${moveInSide(u, pair.curr.timestamp)}**${nearMark(building.id, u, pair.curr.timestamp)}`,
        );
      }
    }
  }

  const drops = dropLines.length + concessionLines.filter((l) => l.startsWith("- ")).length;
  if (drops + newLines.length + errorLines.length + nearMoves === 0) return none;
  const nearStart = nearUnits.size;

  const parts: string[] = [];
  if (nearStart > 0 && leaseStart !== null) {
    parts.push(
      `${NEAR} **${nearStart} of the listings below ${nearStart === 1 ? "is" : "are"} free near the day your lease is to start (${shortDay(leaseStart)})** — up to ${NEAR_START_BEFORE_DAYS} days before it, or up to ${NEAR_START_AFTER_DAYS} days after.`,
    );
  }
  if (dropLines.length) parts.push(`## 📉 Price drops\n${nearFirst(dropLines).join("\n")}`);
  if (concessionLines.length) {
    parts.push(
      `## 🏷 Repriced across the board — probably a concession, not a rent cut\n${concessionLines.join("\n")}`,
    );
  }
  if (newLines.length) parts.push(`## 🆕 New listings\n${nearFirst(newLines).join("\n")}`);
  if (dateLines.length) parts.push(`## 📅 Move-in dates changed\n${nearFirst(dateLines).join("\n")}`);
  if (errorLines.length) parts.push(`## Scrape problems\n${errorLines.join("\n")}`);
  parts.push(
    `\n[Open the dashboard](${DASHBOARD_URL}) · snapshot ${latest.timestamp} · weekday brief: [brief.json](${DASHBOARD_URL}data/brief.json)`,
  );

  const titleBits: string[] = [];
  if (drops) titleBits.push(`${drops} drop${drops > 1 ? "s" : ""}`);
  if (newLines.length) titleBits.push(`${newLines.length} new`);
  if (errorLines.length) titleBits.push(`${errorLines.length} error${errorLines.length > 1 ? "s" : ""}`);
  if (nearStart > 0) titleBits.push(`${nearStart} near your start date`);

  return {
    markdown: parts.join("\n\n"),
    // The day in Chicago, where the buildings and their shopper are.
    title: `Price alert ${chicagoDate(latest.timestamp)}: ${titleBits.join(", ")}`,
    drops,
    newUnits: newLines.length,
    errors: errorLines.length,
    nearStart,
  };
}

/** CLI entry: write body/title files for the workflow when alerts exist. */
export function runAlerts(root: string, outDir: string): boolean {
  const result = buildAlerts(root);
  if (!result.markdown) {
    console.log("No alerts — nothing changed worth a notification.");
    return false;
  }
  writeFileSync(join(outDir, "alert-body.md"), result.markdown);
  writeFileSync(join(outDir, "alert-title.txt"), result.title!);
  console.log(
    `Alert: ${result.title} (${result.drops} drops, ${result.newUnits} new, ${result.errors} errors)`,
  );
  return true;
}

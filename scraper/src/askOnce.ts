import { chicagoDate } from "../../shared/src/time";
import type { NotAskedWhy } from "../../shared/src/types";
import { adapters } from "./adapters/index";

/**
 * The rules of a reader that asks once (Adapter.asksOnce in
 * ./adapters/types.ts): whether it has stopped asking its source for a
 * building, whether a run may ask it now, and how a person asks again. One
 * set of rules, for the run that decides whether to ask, the dashboard's
 * warning and the alert. They read no file: a building's records are handed
 * to them, from the newest back.
 */

/**
 * One building's record in one snapshot, reduced to what these rules read:
 * the snapshot's `timestamp`, the record's `status`, `blocked`, `notAsked`,
 * `offline` and `askedAt` (BuildingSnapshot in shared/src/types.ts), and
 * `adapter`, its `source.adapter`: the reader that wrote it. A record that
 * names no reader is taken for the asking reader's own: only one that names
 * another ends the walk below, so a record read badly cannot end it short
 * of a refusal.
 *
 * `offline` marks a run on recorded pages (--fixtures), which asked no
 * source: only a record that says so is passed over, and one that does not
 * is taken for a real ask. `askedAt` is the instant a real ask's reading
 * was over, where the record gives it: the day's one reading is counted
 * from it, and from the run's `timestamp` where the record gives none.
 */
export interface AskRecord {
  timestamp: string;
  status: "ok" | "error";
  blocked?: boolean;
  notAsked?: { why: NotAskedWhy; since?: string };
  adapter?: string;
  offline?: boolean;
  askedAt?: string;
}

/** After this many readings in a row that failed, for whatever reason, a reader stops as it does after a refusal. */
export const FAILED_ASKS_BEFORE_STOP = 5;
/** A reader does not ask again sooner than this many hours after it last asked, though the day has changed in between. */
export const MIN_HOURS_BETWEEN_ASKS = 6;

const HOUR_MS = 3_600_000;

/** A run's time as snapshots write it: an instant with its zone said ("2026-12-25T18:00:00Z"), so that none is guessed. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
/** That time in milliseconds, or NaN for anything else. Also what the run's reader of snapshot files holds a time to (askHistory in ./run.ts). */
export const instantOf = (timestamp: unknown): number =>
  typeof timestamp === "string" && INSTANT.test(timestamp) ? Date.parse(timestamp) : Number.NaN;

/**
 * The one walk both rules below are read off: from the building's newest
 * record back, to the record that settles whether the reader has stopped.
 * `asked` is the newest real ask the walk met. Where no stop stands, that
 * is the reader's newest real ask, or null where it has none: a walk that
 * finds no stop ends at a good run, itself a real ask, or goes all the way
 * back to another reader's record or to the oldest there is.
 */
function walk(
  newestFirst: Iterable<AskRecord>,
  adapterId: string,
): { stop: { why: "refused" | "failing"; since: string } | null; asked: AskRecord | null } {
  let asked: AskRecord | null = null;
  // The run of failures the walk is in: how many, and the times of the last few met, which are its oldest so far.
  // When the run ends, the first of those kept is the fifth failure counted from the oldest.
  let failures = 0;
  const oldest: string[] = [];
  for (const record of newestFirst) {
    // Before the reader is looked at: a run on recorded pages asked no source and was told nothing, whichever reader
    // it ran, so it can neither end the walk short of a refusal nor stand for an ask.
    if (record.offline === true) continue;
    if (record.adapter !== undefined && record.adapter !== adapterId) break;
    if (record.notAsked) {
      const { why, since } = record.notAsked;
      if (why === "refused" || why === "failing") return { stop: { why, since: since ?? record.timestamp }, asked };
      continue;
    }
    asked ??= record;
    if (record.status === "ok") break;
    if (record.blocked === true) return { stop: { why: "refused", since: record.timestamp }, asked };
    failures += 1;
    oldest.push(record.timestamp);
    if (oldest.length > FAILED_ASKS_BEFORE_STOP) oldest.shift();
  }
  if (failures >= FAILED_ASKS_BEFORE_STOP) return { stop: { why: "failing", since: oldest[0]! }, asked };
  return { stop: null, asked };
}

/**
 * Has the reader `adapterId` stopped asking its source for a building, by
 * the building's records from the newest back? The walk:
 *   - a run on recorded pages (`offline`) is passed over, whichever reader
 *     it ran and whatever came of it: no source was asked, so it lifts no
 *     stop, is no refusal and no failed reading, and hides none behind it;
 *   - a record written by another reader ends it: what another reader was
 *     told does not bind this one;
 *   - a run that did not ask because the reader had stopped (notAsked, why
 *     "refused" or "failing"): it has stopped, for that reason, since the
 *     run that record names (its own, where it names none). Each such
 *     record carries the stop forward, so the walk is short and, once one
 *     is written, the loss of any one file does not lift the stop;
 *   - a run that did not ask for another reason (it had asked that day; the
 *     records could not be read) is passed over: it asked nothing and was
 *     told nothing;
 *   - a good run ends it: nothing older stands;
 *   - a refusal (status "error" with `blocked`): the reader has stopped,
 *     "refused", since that run;
 *   - any other failed run is one more in the run of failures the walk is
 *     in, and the walk goes on.
 * Where the walk ends without a stop and that run of failures holds
 * FAILED_ASKS_BEFORE_STOP or more, the reader has stopped, "failing", since
 * the fifth of them counted from the oldest: a refusal can take a form no
 * reader recognises.
 *
 * So only a reading of the source that succeeds lifts a stop. A person's
 * new ask that is refused, or fails, leaves it standing, and so does a run
 * on recorded pages, whatever it read.
 *
 * Reads no file. The records may come one at a time (a generator reading
 * snapshot files): each is asked for once, and none past the one that
 * settles the answer. Where the records fail to come (a file that cannot be
 * read) before the answer is reached, that failure is thrown to the caller:
 * it is the caller's to take for "the record cannot be trusted".
 */
export function stopState(newestFirst: Iterable<AskRecord>, adapterId: string): { why: "refused" | "failing"; since: string } | null {
  return walk(newestFirst, adapterId).stop;
}

/**
 * May a run ask the source now, for a building whose reader is `adapterId`?
 * One pass over the same records, from the newest back. A stop (stopState)
 * wins: not asked, for its reason, since its run. Otherwise the reader's
 * newest real ask decides: its newest record that is neither one of a run
 * that did not ask nor one of a run on recorded pages, whatever came of
 * that reading (none is looked for behind another reader's record, where
 * the walk ends). That ask is counted from the instant its reading was over
 * (`askedAt`), and from its run's `timestamp` where its record gives none.
 * Where that instant is of the same Chicago calendar day as `now`, or less
 * than MIN_HOURS_BETWEEN_ASKS before `now` (an ask just before midnight
 * and one just after are one day's asking), or after `now` (a clock that
 * ran backwards does not open the door): not asked, "asked-today", since
 * that run, with `at`, the instant counted from, where the record gave
 * one. Otherwise, and where the reader has never asked: ask.
 *
 * `now` is the clock at the moment of deciding, not the time the deciding
 * run started: a run takes minutes to reach a building, and a day can end
 * in them.
 *
 * A time that cannot be read, that ask's or `now`, is no proof that the
 * day's one reading has not been made: not asked, "history-unreadable".
 *
 * This is the rule for a run that was not told to ask. A person who names
 * the building in a refresh is not held to it (refresh in ./run.ts).
 */
export function askState(
  newestFirst: Iterable<AskRecord>,
  adapterId: string,
  now: Date,
): { ask: true } | { ask: false; why: NotAskedWhy; since?: string; at?: string } {
  const { stop, asked } = walk(newestFirst, adapterId);
  if (stop) return { ask: false, why: stop.why, since: stop.since };
  if (asked === null) return { ask: true };
  const askedAt = instantOf(asked.askedAt ?? asked.timestamp);
  const nowAt = now.getTime();
  if (Number.isNaN(askedAt) || Number.isNaN(nowAt)) return { ask: false, why: "history-unreadable" };
  const tooSoon = nowAt - askedAt < MIN_HOURS_BETWEEN_ASKS * HOUR_MS;
  if (tooSoon || chicagoDate(new Date(askedAt)) === chicagoDate(now)) {
    return { ask: false, why: "asked-today", since: asked.timestamp, ...(asked.askedAt !== undefined ? { at: asked.askedAt } : {}) };
  }
  return { ask: true };
}

/** Does the adapter registered under this key ask once (Adapter.asksOnce)? False, and no error, for a key that names no adapter. */
export function asksOnce(adapterKey: string): boolean {
  return adapters[adapterKey]?.asksOnce === true;
}

/**
 * How a person asks a source again once its reader has stopped asking: the
 * one wording, for the run's record, the dashboard's warning and the alert.
 * It goes after "To ask again, ".
 */
export function askAgainWords(buildingId: string): string {
  return `start the “Refresh prices” run by hand with this building named (buildings: ${buildingId})`;
}

import type { BuildingSnapshot } from "../../shared/src/types";
import { adapters } from "./adapters/index";

/**
 * A reader that stops when refused (Adapter.asksOnce in ./adapters/types.ts):
 * whether a refusal of its source still stands for a building, and how a
 * person asks again. One rule, for the run that decides whether to ask, the
 * dashboard's warning and the alert.
 */

/** What one run recorded of a building, as far as a refusal goes, with the run's time. */
export type AttemptRecord = Pick<BuildingSnapshot, "status" | "blocked" | "notAsked" | "source"> & { timestamp: string };

/**
 * Does a refusal stand against the reader `adapterId`, by a building's
 * records from the newest back? The newest record that is either a good run
 * or a refusal decides: a refusal stands, since the run that recorded it,
 * and a good run means none does. Runs that did not ask (notAsked) and runs
 * that failed for an ordinary reason are passed over: neither is an answer
 * from the source, so a person's new ask that timed out leaves the refusal
 * standing. A record made by another reader ends the walk with none: what
 * another reader was told does not bind this one. No record that decides:
 * none.
 *
 * Reads no file. The records may come one at a time (a generator reading
 * snapshot files): none is asked for past the one that decides.
 */
export function standingRefusal(newestFirst: Iterable<AttemptRecord>, adapterId: string): { since: string } | null {
  for (const record of newestFirst) {
    if (record.source.adapter !== adapterId) return null;
    if (record.notAsked === true) continue;
    if (record.status === "ok") return null;
    if (record.blocked === true) return { since: record.timestamp };
  }
  return null;
}

/** Does the adapter registered under this key stop when refused? False for a key that names no adapter. */
export function stopsWhenRefused(adapterKey: string): boolean {
  return adapters[adapterKey]?.asksOnce === true;
}

/**
 * How a person asks a source again after it has refused the tracker: the one
 * wording, for the run's record, the dashboard's warning and the alert. It
 * goes after "To ask again, ".
 */
export function askAgainWords(buildingId: string): string {
  return `start the “Refresh prices” run by hand with this building named (buildings: ${buildingId})`;
}

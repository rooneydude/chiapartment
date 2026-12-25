import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { BuildingSnapshotSchema } from "../../shared/src/types";
import { adapters } from "../src/adapters/index";
import type { Adapter } from "../src/adapters/types";
import { askAgainWords, standingRefusal, stopsWhenRefused, type AttemptRecord } from "../src/refusal";

const ROOT = join(import.meta.dirname, "..", "..");

/** The run of a day of December 2026. */
const at = (day: number): string => `2026-12-${String(day).padStart(2, "0")}T14:20:00Z`;
const source = (adapter: string): AttemptRecord["source"] => ({ adapter, fetchedUrl: "https://www.rentable.co/chicago-il/1250-lasalle" });

/** What a run can record of a building, as far as a refusal goes. */
const read = (day: number, adapter = "rentable"): AttemptRecord => ({ timestamp: at(day), status: "ok", source: source(adapter) });
const refused = (day: number, adapter = "rentable"): AttemptRecord => ({ timestamp: at(day), status: "error", blocked: true, source: source(adapter) });
/** Failed for an ordinary reason: a timeout, a 503, a page that changed. */
const failed = (day: number, adapter = "rentable"): AttemptRecord => ({ timestamp: at(day), status: "error", source: source(adapter) });
const notAsked = (day: number, adapter = "rentable"): AttemptRecord => ({
  timestamp: at(day),
  status: "error",
  notAsked: true,
  source: { ...source(adapter), requests: 0 },
});

describe("standingRefusal: does a refusal still stand, by a building's records from the newest back", () => {
  it("refused: it stands, since the run that was refused", () => {
    expect(standingRefusal([refused(27)], "rentable")).toEqual({ since: at(27) });
    // Whatever went before: good runs, failures.
    expect(standingRefusal([refused(27), read(26), failed(25), read(24)], "rentable")).toEqual({ since: at(27) });
  });

  it("refused, then not asked: it stands, and since the refusal, not since the last run that did not ask", () => {
    expect(standingRefusal([notAsked(28), refused(27), read(26)], "rentable")).toEqual({ since: at(27) });
    expect(standingRefusal([notAsked(31), notAsked(30), notAsked(29), notAsked(28), refused(27)], "rentable")).toEqual({ since: at(27) });
  });

  it("refused, asked again by a person and timed out: it still stands, since the refusal", () => {
    expect(standingRefusal([failed(29), notAsked(28), refused(27)], "rentable")).toEqual({ since: at(27) });
    // And goes on standing through the runs that then do not ask, and through a second failed ask.
    expect(standingRefusal([notAsked(31), failed(30), notAsked(29), failed(28), refused(27), read(26)], "rentable")).toEqual({ since: at(27) });
  });

  it("refused, asked again by a person and refused again: it stands since the later refusal", () => {
    expect(standingRefusal([notAsked(30), refused(29), notAsked(28), refused(27)], "rentable")).toEqual({ since: at(29) });
  });

  it("refused, then read: none stands", () => {
    expect(standingRefusal([read(29), notAsked(28), refused(27)], "rentable")).toBeNull();
    expect(standingRefusal([read(28), refused(27)], "rentable")).toBeNull();
    // Nor after the failures and good runs that follow: the refusal is behind a good run for good.
    expect(standingRefusal([failed(31), read(30), failed(29), read(28), refused(27)], "rentable")).toBeNull();
  });

  it("another adapter's refusal: none stands for this one, and the walk ends at the other reader's record", () => {
    expect(standingRefusal([refused(27, "generic")], "rentable")).toBeNull();
    expect(standingRefusal([notAsked(29), failed(28), refused(27, "generic")], "rentable")).toBeNull();
    // What this reader was told before another reader's time is not looked for either.
    expect(standingRefusal([read(29, "generic"), refused(27)], "rentable")).toBeNull();
    expect(standingRefusal([failed(29, "generic"), refused(27)], "rentable")).toBeNull();
    expect(standingRefusal([notAsked(29, "generic"), refused(27)], "rentable")).toBeNull();
    // The same records, asked for the reader that made them all.
    expect(standingRefusal([notAsked(29), failed(28), refused(27)], "rentable")).toEqual({ since: at(27) });
  });

  it("no records, or none that decides: none stands", () => {
    expect(standingRefusal([], "rentable")).toBeNull();
    expect(standingRefusal([failed(28), failed(27)], "rentable")).toBeNull();
    // Runs that did not ask, with the refusal they followed nowhere to be read.
    expect(standingRefusal([notAsked(29), notAsked(28)], "rentable")).toBeNull();
    expect(standingRefusal([read(28), read(27)], "rentable")).toBeNull();
  });

  it("takes a run for refused only when it says so, and never one that did not ask", () => {
    const unrefused: AttemptRecord = { ...failed(28), blocked: false };
    expect(standingRefusal([unrefused, read(27)], "rentable")).toBeNull();
    // A record that says both (none is written so) is a run that did not ask: it decides nothing.
    const both: AttemptRecord = { ...notAsked(28), blocked: true };
    expect(standingRefusal([both, read(27)], "rentable")).toBeNull();
    expect(standingRefusal([both, refused(27)], "rentable")).toEqual({ since: at(27) });
  });

  it("takes the records as snapshots have them, read through the schema", () => {
    const record = (timestamp: string, entry: Record<string, unknown>): AttemptRecord => ({
      ...BuildingSnapshotSchema.parse({ buildingId: "1250-lasalle", units: [], ...entry }),
      timestamp,
    });
    const records = [
      record(at(29), { status: "error", notAsked: true, error: "nothing was requested in this run", source: { ...source("rentable"), requests: 0 } }),
      record(at(28), { status: "error", error: "HTTP 503", source: { ...source("rentable"), requests: 1 } }),
      record(at(27), { status: "error", blocked: true, error: "Rentable refused the tracker's request", source: { ...source("rentable"), requests: 2 } }),
      record(at(26), { status: "ok", source: { ...source("rentable"), requests: 2 }, alsoListed: [] }),
    ];
    expect(standingRefusal(records, "rentable")).toEqual({ since: at(27) });
    expect(standingRefusal(records.slice(3), "rentable")).toBeNull();
  });

  it("asks for no record past the one that decides", () => {
    const asked: string[] = [];
    let closed = false;
    function* newestFirst(records: AttemptRecord[]): Generator<AttemptRecord> {
      try {
        for (const record of records) {
          asked.push(record.timestamp);
          yield record;
        }
        throw new Error("asked for a record past the last one there is");
      } finally {
        closed = true;
      }
    }
    expect(standingRefusal(newestFirst([notAsked(30), failed(29), refused(27), read(26), refused(25)]), "rentable")).toEqual({ since: at(27) });
    expect(asked).toEqual([at(30), at(29), at(27)]);
    expect(closed).toBe(true);
    // A good run decides as soon, and so does another reader's record.
    asked.length = 0;
    expect(standingRefusal(newestFirst([failed(30), read(29), refused(27)]), "rentable")).toBeNull();
    expect(asked).toEqual([at(30), at(29)]);
    asked.length = 0;
    expect(standingRefusal(newestFirst([refused(30, "generic"), refused(27)]), "rentable")).toBeNull();
    expect(asked).toEqual([at(30)]);
  });
});

describe("stopsWhenRefused: which adapters stop when refused", () => {
  const added: string[] = [];
  const register = (key: string, adapter: Adapter): void => {
    adapters[key] = adapter;
    added.push(key);
  };
  afterEach(() => {
    for (const key of added.splice(0)) delete adapters[key];
  });

  it("is an adapter registered as one that asks once, and no other", () => {
    register("test-asks-once", { id: "test-asks-once", asksOnce: true, scrape: async () => [] });
    register("test-asks-as-ever", { id: "test-asks-as-ever", scrape: async () => [] });
    expect(stopsWhenRefused("test-asks-once")).toBe(true);
    expect(stopsWhenRefused("test-asks-as-ever")).toBe(false);
  });

  it("is none of the readers of the buildings' own sites: a refusal there is asked about again the next day, as before", () => {
    for (const key of ["generic", "playwright-generic", "oldtownpark", "stead220", "sightmap", "leo"]) {
      expect(adapters[key], key).toBeDefined();
      expect(stopsWhenRefused(key), key).toBe(false);
    }
  });

  it("says no, and does not throw, for a name that is no adapter's", () => {
    for (const key of ["", "no-such-adapter", "Rentable ", "__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(stopsWhenRefused(key), JSON.stringify(key)).toBe(false);
    }
    // One taken out of the registry again is no adapter either.
    register("test-here-and-gone", { id: "test-here-and-gone", asksOnce: true, scrape: async () => [] });
    delete adapters["test-here-and-gone"];
    expect(stopsWhenRefused("test-here-and-gone")).toBe(false);
  });
});

describe("askAgainWords: how a person asks again", () => {
  it("is one wording, with the building named", () => {
    expect(askAgainWords("1250-lasalle")).toBe("start the “Refresh prices” run by hand with this building named (buildings: 1250-lasalle)");
    expect(askAgainWords("the-leo")).toBe("start the “Refresh prices” run by hand with this building named (buildings: the-leo)");
    // It goes after a few words of the sentence it is in.
    expect(`To ask again, ${askAgainWords("1250-lasalle")}.`).toBe(
      "To ask again, start the “Refresh prices” run by hand with this building named (buildings: 1250-lasalle).",
    );
  });

  it("names the run and its box as the workflow has them", () => {
    const workflow = parse(readFileSync(join(ROOT, ".github", "workflows", "refresh.yml"), "utf8")) as {
      name: string;
      on: { workflow_dispatch: { inputs: Record<string, unknown> } };
    };
    // The run a person starts by hand, by the name GitHub lists it under, and the box of its form the building's id goes in.
    expect(askAgainWords("1250-lasalle")).toContain(`“${workflow.name}”`);
    expect(Object.keys(workflow.on.workflow_dispatch.inputs)).toContain("buildings");
    expect(askAgainWords("1250-lasalle")).toContain("(buildings: 1250-lasalle)");
  });
});

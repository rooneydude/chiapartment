import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BuildingsConfigSchema, SnapshotSchema, type Snapshot, type UnitListing } from "../../shared/src/types";
import { adapters } from "../src/adapters/index";
import { SiteBlockedError, type AdapterContext } from "../src/adapters/types";
import { FAILED_ASKS_BEFORE_STOP } from "../src/askOnce";
import { PROGRAM_USER_AGENT } from "../src/http";
import { askHistory, describeRun, loadConfig, readerProblems, refresh, type RefreshOptions, type RunNotes } from "../src/run";

/**
 * The runner's policy for a reader that asks once (Adapter.asksOnce in
 * ../src/adapters/types.ts), held to in whole runs: refresh() in a
 * throwaway project, with a fake reader of that kind added to the registry
 * for the test and taken out after it, and earlier snapshots written by the
 * test. A listing site is read on three promises (its reader says it is a
 * program, asks at most once a day, and stops when refused), and the runner
 * is where the last two are kept.
 *
 * No request is made: the fake readers ask for nothing unless a test hands
 * them a page to ask for, and Node's fetch is stood in for throughout. The
 * run's own waits are noted and not kept, and the clock is the test's.
 */

const waited = vi.hoisted(() => [] as number[]);
vi.mock("../src/http", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/http")>();
  // The waits of a live run: after a building, before a second look, before the retry pass.
  const sleep = (ms: number): Promise<void> => {
    waited.push(ms);
    return Promise.resolve();
  };
  return { ...real, sleep };
});

const REPO = join(import.meta.dirname, "..", "..");
/** The fake reader that asks once: the key buildings.json names it by, and its id, which its records carry. */
const ONCE = "asks-once-fake";
const ONCE_ID = "asks-once-reader";
/** A fake reader of the ordinary kind. */
const PLAIN = "plain-fake";
/** The listing page the first is said to read. No such host: and nothing is sent anyway. */
const LISTING = "https://listing.example/chicago-il/somewhere";
const ROBOTS = "https://listing.example/robots.txt";

const POLITE = 1500;
const BEFORE_RETRY = 8000;
const BEFORE_SECOND_LOOK = 75_000;

const unit = (unitNumber: string, price: number, priceMax?: number): UnitListing => ({
  unitNumber,
  floorplanName: "A",
  beds: 1,
  baths: null,
  sqft: null,
  price,
  ...(priceMax !== undefined ? { priceMax } : {}),
  availableDate: null,
});

const building = (id: string, adapter: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  name: `The ${id} building`,
  address: "x",
  lat: 41.9,
  lon: -87.63,
  url: `https://${id}.example/`,
  adapter,
  geometry: { floors: 10 },
  ...extra,
});
/** The building read from a listing site, and one read from its own. */
const LISTED = building("listed", ONCE, { readFrom: { name: "Rentable", url: LISTING } });
const OTHER = building("other", PLAIN);

type Record_ = Snapshot["buildings"][number];
/** Records as earlier runs wrote them. */
const read = (id: string, adapter: string, units: UnitListing[] = [unit("0807", 2139)]): Record_ => ({
  buildingId: id,
  status: "ok",
  source: { adapter, fetchedUrl: id === "listed" ? LISTING : `https://${id}.example/`, requests: 2 },
  units,
  alsoListed: [],
});
const failed = (id: string, adapter: string, error = "HTTP 503 from the listing page"): Record_ => ({
  buildingId: id,
  status: "error",
  error,
  source: { adapter, fetchedUrl: id === "listed" ? LISTING : `https://${id}.example/`, requests: 2 },
  units: [],
});
const refused = (id: string, adapter: string): Record_ => ({ ...failed(id, adapter, "Rentable refused the tracker's request for the listing page (HTTP 403)."), blocked: true });

/** The four sentences of a run that did not ask, as the brief words them. */
const AGAIN = "To ask again, start the “Refresh prices” run by hand with this building named (buildings: listed).";
const SAYS = {
  refused: (day: string) =>
    `Rentable refused the tracker on ${day}; a listing site that has refused is not asked again until a person asks. Nothing was requested in this run. ${AGAIN}`,
  failing: (day: string) =>
    `Five readings of Rentable in a row had failed by ${day}; the reader stopped asking until a person asks. Nothing was requested in this run. ${AGAIN}`,
  askedToday: (dayAndTime: string) => `Rentable was already asked on ${dayAndTime}; this reader asks at most once a day. Nothing was requested in this run.`,
  unreadable: "The record of earlier readings could not be read, so Rentable was not asked.",
};

/** 8:20 in the morning in Chicago, on a day of December 2026. */
const morning = (day: number): string => `2026-12-${String(day).padStart(2, "0")}T14:20:00Z`;

let root: string;
/** How often the run called each fake reader. */
let calls: Record<string, number>;
/** What the run said: its log, its warnings and its errors, a line each. */
let said: string[];
/** What was handed to Node's fetch. */
let sent: { address: string; init: RequestInit | undefined }[];
const nodesFetch = globalThis.fetch;

/** Puts a fake reader in the registry for this test. `does` is one reading: what it returns or throws. */
function reader(key: string, does: (ctx: AdapterContext) => UnitListing[] | Promise<UnitListing[]>, id = key): void {
  adapters[key] = {
    id,
    ...(key === ONCE ? { asksOnce: true as const } : {}),
    scrape: async (_building, ctx) => {
      calls[key] = (calls[key] ?? 0) + 1;
      return does(ctx);
    },
  };
}
const once = (does: (ctx: AdapterContext) => UnitListing[] | Promise<UnitListing[]> = () => [unit("0807", 2139)]): void => reader(ONCE, does, ONCE_ID);
const plain = (does: (ctx: AdapterContext) => UnitListing[] | Promise<UnitListing[]> = () => [unit("101", 2000)]): void => reader(PLAIN, does);

const config = (...buildings: Record<string, unknown>[]): void => writeFileSync(join(root, "buildings.json"), JSON.stringify({ schemaVersion: 1, buildings }));
const snapshotFile = (timestamp: string): string => join(root, "data", "snapshots", `${timestamp.replaceAll(":", "-")}.json`);
/** An earlier run's snapshot, as it lies in data/snapshots. */
function earlier(timestamp: string, ...buildings: Record_[]): void {
  mkdirSync(join(root, "data", "snapshots"), { recursive: true });
  writeFileSync(snapshotFile(timestamp), `${JSON.stringify({ schemaVersion: 1, timestamp, buildings }, null, 2)}\n`);
}
/** A file in data/snapshots that is no snapshot. */
function junk(timestamp: string, text: string): void {
  mkdirSync(join(root, "data", "snapshots"), { recursive: true });
  writeFileSync(snapshotFile(timestamp), text);
}
/** A recorded-pages folder, for a --fixtures run. */
function fixtures(id: string, clock?: string): void {
  mkdirSync(join(root, "scraper", "fixtures", id), { recursive: true });
  writeFileSync(join(root, "scraper", "fixtures", id, "manifest.json"), "[]");
  if (clock !== undefined) writeFileSync(join(root, "scraper", "fixtures", id, "clock.json"), clock);
}

interface Ran {
  file: string;
  snap: Snapshot;
  notes: RunNotes;
  /** The run's record of one building, as the file holds it. */
  of: (id: string) => Record_ | undefined;
}
/** One run, started at `now`: live unless told otherwise, of every building unless some are named. */
async function run(now: string, named: string[] | null = null, more: Partial<RefreshOptions> = {}): Promise<Ran> {
  vi.setSystemTime(new Date(now));
  const notes: RunNotes = { askedAgain: [] };
  const file = await refresh(root, { fixtures: false, capture: false, commit: false, buildings: named, ...more }, notes);
  expect(file).toBe(snapshotFile(now));
  // Held to the format as cli.ts holds it before it reports the run.
  const snap = SnapshotSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  // And as the file holds it: nothing the schema would have added or dropped.
  const raw = JSON.parse(readFileSync(file, "utf8")) as Snapshot;
  return { file, snap, notes, of: (id) => raw.buildings.find((b) => b.buildingId === id) };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "chiapartment-asks-once-"));
  calls = {};
  said = [];
  sent = [];
  waited.length = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...words: unknown[]) => {
      said.push(words.join(" "));
    });
  }
  vi.stubGlobal("fetch", (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    sent.push({ address: input instanceof Request ? input.url : String(input), init });
    return Promise.resolve(new Response("a page", { status: 200, headers: { "content-type": "text/html" } }));
  });
});
afterEach(() => {
  for (const key of [ONCE, PLAIN, "asks-once-too"]) delete adapters[key];
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

describe("a reader that asks once is called once in a run at most", () => {
  it("is not tried again when its reading fails, and the log says why; another building's failed reading is", async () => {
    config(LISTED, OTHER);
    // One reading: the site's robots.txt, then the page, which this time cannot be made out.
    once(async (ctx) => {
      await ctx.fetch(ROBOTS);
      await ctx.fetch(LISTING);
      throw new Error("Rentable's page lists no floor plans");
    });
    plain(() => {
      throw new Error("fetch failed");
    });
    const ran = await run(morning(27));

    expect(calls).toEqual({ [ONCE]: 1, [PLAIN]: 2 });
    // Two requests in the whole run, retry pass included: the one reading's.
    expect(sent.map((s) => s.address)).toEqual([ROBOTS, LISTING]);
    expect(waited).toEqual([POLITE, BEFORE_RETRY]);
    expect(said).toContain("Not retrying listed: a reader that asks once is not asked again in the same run, whatever came of its reading.");
    expect(said).toContain("Retrying 1 failed building(s) after a pause...");
    // Its record is that of the one reading: a failure, asked for and not refused, with the instant it was over.
    expect(ran.of("listed")).toEqual({
      buildingId: "listed",
      status: "error",
      error: "Rentable's page lists no floor plans",
      askedAt: morning(27),
      source: { adapter: ONCE_ID, fetchedUrl: LISTING, requests: 2 },
      units: [],
    });
    // The other building's is as it always was: that instant is kept for a reader that asks once alone.
    expect(Object.keys(ran.of("other")!)).toEqual(["buildingId", "status", "error", "source", "units"]);
  });

  it("is not tried again when it is refused; nor is another building that its site refused, as before", async () => {
    config(LISTED, OTHER);
    once(() => {
      throw new SiteBlockedError("Rentable refused the tracker's request for the listing page (HTTP 403).");
    });
    plain(() => {
      throw new SiteBlockedError("the site's bot protection refused the request (HTTP 403)");
    });
    const ran = await run(morning(27));

    expect(calls).toEqual({ [ONCE]: 1, [PLAIN]: 1 });
    // No retry pass at all: nothing failed for an ordinary reason.
    expect(waited).toEqual([POLITE]);
    expect(said).toContain("Not retrying other: refused by the site's bot protection.");
    expect(said).toContain("Not retrying listed: a reader that asks once is not asked again in the same run, whatever came of its reading.");
    expect(ran.of("listed")).toMatchObject({ status: "error", blocked: true });
    expect(ran.of("other")).toEqual({
      buildingId: "other",
      status: "error",
      error: "the site's bot protection refused the request (HTTP 403)",
      blocked: true,
      source: { adapter: PLAIN, fetchedUrl: "https://other.example/" },
      units: [],
    });
  });

  it("gets no second look where its prices changed form since the last run; another building with the same prices does", async () => {
    config(LISTED, OTHER);
    // Yesterday a single price, today a range from another one: what sends a run to look again 75 seconds later.
    earlier(morning(26), read("listed", ONCE_ID, [unit("1207", 3096)]), read("other", PLAIN, [unit("1207", 3096)]));
    once(() => [unit("1207", 3225, 3342)]);
    plain(() => [unit("1207", 3225, 3342)]);
    const ran = await run(morning(27));

    expect(calls).toEqual({ [ONCE]: 1, [PLAIN]: 2 });
    expect(waited).toEqual([POLITE, BEFORE_SECOND_LOOK]);
    expect(said.filter((line) => line.includes("looking again"))).toHaveLength(1);
    expect(said.find((line) => line.includes("looking again"))).toContain("[other]");
    expect(ran.of("listed")).toMatchObject({ status: "ok", units: [{ unitNumber: "1207", price: 3225, priceMax: 3342 }] });
  });
});

describe("a reader that has stopped is not asked", () => {
  it("is not called after a refusal: the run requests nothing, does not wait, and records why, since when, and how a person asks again", async () => {
    config(LISTED, OTHER);
    earlier(morning(26), refused("listed", ONCE_ID), read("other", PLAIN));
    once();
    plain();
    const ran = await run(morning(27));

    expect(calls).toEqual({ [PLAIN]: 1 });
    expect(sent).toEqual([]);
    // No pause after a building that was not asked, and no retry pass for it: it did not fail, it was not to be asked.
    expect(waited).toEqual([]);
    const record = ran.of("listed")!;
    expect(record).toEqual({
      buildingId: "listed",
      status: "error",
      notAsked: { why: "refused", since: morning(26) },
      error: SAYS.refused("2026-12-26"),
      source: { adapter: ONCE_ID, fetchedUrl: LISTING, requests: 0 },
      units: [],
    });
    // Nothing else: not `blocked` (nothing answered no in this run), and nothing a reading would have brought.
    expect(Object.keys(record)).toEqual(["buildingId", "status", "notAsked", "error", "source", "units"]);
    expect(ran.snap.buildings.find((b) => b.buildingId === "listed")).toEqual(record);
    expect(ran.of("other")).toMatchObject({ status: "ok" });
    expect(said).toContain(`Not asking Rentable for The listed building (${ONCE_ID}): ${SAYS.refused("2026-12-26")}`);
    expect(said.filter((line) => line.startsWith("Not retrying") || line.startsWith("Retrying"))).toEqual([]);
    expect(said.some((line) => line.includes("(1/2 buildings ok, 1 not asked)"))).toBe(true);
  });

  it("stays stopped day after day, each record naming the run of the refusal, and no run asks", async () => {
    config(LISTED);
    earlier(morning(20), refused("listed", ONCE_ID));
    once();
    for (const day of [21, 22, 23, 24, 25, 26, 27, 28]) {
      const ran = await run(morning(day));
      expect(ran.of("listed"), String(day)).toMatchObject({ notAsked: { why: "refused", since: morning(20) }, error: SAYS.refused("2026-12-20") });
    }
    expect(calls).toEqual({});
    expect(sent).toEqual([]);
    expect(readdirSync(join(root, "data", "snapshots"))).toHaveLength(9);
  });

  it("finds the refusal although the thirteen newest snapshots do not hold the building", async () => {
    config(LISTED, OTHER);
    earlier(morning(10), refused("listed", ONCE_ID), read("other", PLAIN));
    // Thirteen runs of the other building alone, one a day: more than the twelve files a run looks back for prices.
    for (let day = 11; day <= 23; day++) earlier(morning(day), read("other", PLAIN));
    once();
    plain();
    const ran = await run(morning(27));

    expect(calls).toEqual({ [PLAIN]: 1 });
    expect(ran.of("listed")).toMatchObject({ notAsked: { why: "refused", since: morning(10) }, error: SAYS.refused("2026-12-10") });
  });

  it("stops after five readings in a row that failed, whatever the reason, and says since which", async () => {
    // The sentence a stopped reader's record carries says "Five".
    expect(FAILED_ASKS_BEFORE_STOP).toBe(5);
    config(LISTED);
    earlier(morning(21), read("listed", ONCE_ID));
    for (const day of [22, 23, 24, 25]) earlier(morning(day), failed("listed", ONCE_ID));
    once(() => {
      throw new Error("Rentable's page no longer reads as a maintained listing");
    });
    // Four failures in a row: still asked, and the fifth is this run's.
    const fifth = await run(morning(26));
    expect(calls).toEqual({ [ONCE]: 1 });
    expect(fifth.of("listed")).toMatchObject({ status: "error", error: "Rentable's page no longer reads as a maintained listing" });
    expect(fifth.of("listed")).not.toHaveProperty("notAsked");

    for (const day of [27, 28]) {
      const ran = await run(morning(day));
      expect(ran.of("listed"), String(day)).toEqual({
        buildingId: "listed",
        status: "error",
        notAsked: { why: "failing", since: morning(26) },
        error: SAYS.failing("2026-12-26"),
        source: { adapter: ONCE_ID, fetchedUrl: LISTING, requests: 0 },
        units: [],
      });
    }
    expect(calls).toEqual({ [ONCE]: 1 });
  });

  it("goes by the reader's id, which its records carry, not by the key buildings.json names it by", async () => {
    config(LISTED);
    // The same building's refusal by a reader of another name binds no one: it was told to another reader.
    earlier(morning(25), refused("listed", "another-reader"));
    once();
    await run(morning(26));
    expect(calls).toEqual({ [ONCE]: 1 });

    // Its own does, under the id it writes into its records (the key is not that id).
    earlier(morning(27), refused("listed", ONCE_ID));
    const ran = await run(morning(28));
    expect(calls).toEqual({ [ONCE]: 1 });
    expect(ran.of("listed")).toMatchObject({ notAsked: { why: "refused", since: morning(27) }, source: { adapter: ONCE_ID } });
  });

  it("holds each reader that asks once to the id written down for it: its stop and its day's reading are kept under that id", () => {
    // A record under another id is another reader's, which binds no one (the test above). Renamed, a reader would
    // forget that its source refused it, and could ask a second time on the day it had asked. So the ids are written
    // down here: the key buildings.json names each such reader by, and the id its records carry. An id is added
    // with its reader, and not changed once a record of it is written.
    const ids: Record<string, string> = { rentable: "rentable" };
    const notAsWritten = (): string[] =>
      Object.entries(adapters)
        .filter(([key, adapter]) => adapter.asksOnce === true && adapter.id !== ids[key])
        .map(([key, adapter]) => `${key}: ${adapter.id}`);
    expect(notAsWritten()).toEqual([]);
    // A reader of that kind that is not written down is found, and so is one whose id is no longer the one written.
    once();
    expect(notAsWritten()).toEqual([`${ONCE}: ${ONCE_ID}`]);
    ids[ONCE] = "asks-once-reader-as-first-written";
    expect(notAsWritten()).toEqual([`${ONCE}: ${ONCE_ID}`]);
    ids[ONCE] = ONCE_ID;
    expect(notAsWritten()).toEqual([]);
  });

  it("makes no folder of recorded pages for a building it does not ask, in a run that records pages", async () => {
    config(LISTED, OTHER);
    earlier(morning(26), refused("listed", ONCE_ID));
    once();
    plain();
    await run(morning(27), null, { capture: true });
    expect(calls).toEqual({ [PLAIN]: 1 });
    expect(existsSync(join(root, "scraper", "fixtures", "other"))).toBe(true);
    expect(existsSync(join(root, "scraper", "fixtures", "listed"))).toBe(false);
  });
});

describe("a reader that asks once asks at most once a day", () => {
  it("is not called again on the day it asked, whatever came of that reading", async () => {
    for (const [outcome, record] of [
      ["a reading", read("listed", ONCE_ID)],
      ["a failure", failed("listed", ONCE_ID)],
    ] as const) {
      rmSync(join(root, "data"), { recursive: true, force: true });
      calls = {};
      config(OTHER, LISTED);
      earlier(morning(27), record, read("other", PLAIN));
      once();
      plain();
      // Two in the afternoon, the same day in Chicago.
      const ran = await run("2026-12-27T20:00:00Z");
      expect(calls, outcome).toEqual({ [PLAIN]: 1 });
      expect(ran.of("listed"), outcome).toEqual({
        buildingId: "listed",
        status: "error",
        notAsked: { why: "asked-today", since: morning(27) },
        error: SAYS.askedToday("2026-12-27 at 8:20 AM, Chicago time"),
        source: { adapter: ONCE_ID, fetchedUrl: LISTING, requests: 0 },
        units: [],
      });
    }
    expect(sent).toEqual([]);
  });

  it("is not called a few minutes after midnight when it asked a few minutes before: less than six hours", async () => {
    config(LISTED);
    // 11:57 at night on the 27th in Chicago, and ten past midnight.
    earlier("2026-12-28T05:57:00Z", read("listed", ONCE_ID));
    once();
    const ran = await run("2026-12-28T06:10:00Z");
    expect(calls).toEqual({});
    expect(ran.of("listed")).toMatchObject({
      notAsked: { why: "asked-today", since: "2026-12-28T05:57:00Z" },
      error: SAYS.askedToday("2026-12-27 at 11:57 PM, Chicago time"),
    });
  });

  it("is called on the next day, and a day's second run records that it did not ask without that counting as a reading", async () => {
    config(LISTED);
    earlier(morning(26), read("listed", ONCE_ID));
    once();
    // The 27th: asked in the morning, not in the afternoon, not in the evening.
    await run(morning(27));
    expect(calls).toEqual({ [ONCE]: 1 });
    for (const later of ["2026-12-27T20:00:00Z", "2026-12-28T02:00:00Z"]) {
      const ran = await run(later);
      expect(ran.of("listed"), later).toMatchObject({ notAsked: { why: "asked-today", since: morning(27) } });
    }
    expect(calls).toEqual({ [ONCE]: 1 });
    // The 28th: the newest records are the two of not asking, and the reading before them is yesterday's.
    const next = await run(morning(28));
    expect(calls).toEqual({ [ONCE]: 2 });
    expect(next.of("listed")).toMatchObject({ status: "ok" });
  });

  it("decides by the clock as the run reaches the building, and counts a reading from the instant it was over: a run that starts before midnight and asks after it has made the new day's reading", async () => {
    config(OTHER, LISTED);
    earlier(morning(27), read("listed", ONCE_ID), read("other", PLAIN));
    once();
    // The run starts a minute before midnight in Chicago, and reading the building before this one takes it past
    // midnight: the 28th by the clock, and more than six hours after the morning's reading. The reader is asked, and
    // that is the reading of the 28th, though the run, and its snapshot, are dated the 27th.
    plain(() => {
      vi.setSystemTime(new Date("2026-12-28T06:02:00Z"));
      return [unit("101", 2000)];
    });
    const first = await run("2026-12-28T05:59:00Z");
    expect(calls).toEqual({ [PLAIN]: 1, [ONCE]: 1 });
    expect(first.snap.timestamp).toBe("2026-12-28T05:59:00Z");
    expect(first.of("listed")).toMatchObject({ status: "ok", askedAt: "2026-12-28T06:02:00Z" });

    // No later run of the 28th asks again: not one at six in the morning (by the runs' own times on another day, and
    // six hours and a minute on), not the usual one at 8:17, not one at half past eleven that night.
    plain();
    for (const later of ["2026-12-28T12:00:00Z", "2026-12-28T14:17:00Z", "2026-12-29T05:30:00Z"]) {
      const ran = await run(later);
      expect(ran.of("listed"), later).toEqual({
        buildingId: "listed",
        status: "error",
        // The run that asked, by its own time; the sentence names the instant its reading is counted from.
        notAsked: { why: "asked-today", since: "2026-12-28T05:59:00Z" },
        error: SAYS.askedToday("2026-12-28 at 12:02 AM, Chicago time"),
        source: { adapter: ONCE_ID, fetchedUrl: LISTING, requests: 0 },
        units: [],
      });
    }
    expect(calls[ONCE]).toBe(1);
    // The 29th has its own.
    expect((await run(morning(29))).of("listed")).toMatchObject({ status: "ok", askedAt: morning(29) });
    expect(calls[ONCE]).toBe(2);
  });

  it("after a day without a reading: a run that starts at the end of it and asks after midnight is followed by no second reading that morning", async () => {
    config(OTHER, LISTED);
    earlier(morning(25), read("listed", ONCE_ID), read("other", PLAIN));
    once();
    // Nothing ran on the 26th. The day's refresh starts at 11:58 at night in Chicago, and reaches this building at
    // 12:03 on the 27th.
    plain(() => {
      vi.setSystemTime(new Date("2026-12-27T06:03:00Z"));
      return [unit("101", 2000)];
    });
    await run("2026-12-27T05:58:00Z");
    expect(calls).toEqual({ [PLAIN]: 1, [ONCE]: 1 });

    // The run of 8:17 that morning: the 27th has had its reading, eight hours and fourteen minutes before.
    plain();
    const usual = await run("2026-12-27T14:17:00Z");
    expect(calls).toEqual({ [PLAIN]: 2, [ONCE]: 1 });
    expect(usual.of("listed")).toMatchObject({ notAsked: { why: "asked-today", since: "2026-12-27T05:58:00Z" }, error: SAYS.askedToday("2026-12-27 at 12:03 AM, Chicago time") });
    expect(sent).toEqual([]);
  });

  it("counts the six hours from the instant the reading was over, to the second above it, not from the time its run started", async () => {
    config(OTHER, LISTED);
    once();
    // The run starts at 9:59:30 in the evening in Chicago and reaches this building ten minutes on, a quarter of a
    // second past 10:09:30.
    plain(() => {
      vi.setSystemTime(new Date("2026-12-28T04:09:30.250Z"));
      return [unit("101", 2000)];
    });
    const first = await run("2026-12-28T03:59:30Z");
    // Never earlier than it was: written to the second, the instant is the second after.
    expect(first.of("listed")).toMatchObject({ status: "ok", askedAt: "2026-12-28T04:09:31Z" });

    // Four in the morning, the next day: six hours and half a minute after that run started, and ten minutes short of
    // six hours after the reading.
    plain();
    const early = await run("2026-12-28T10:00:00Z");
    expect(early.of("listed")).toMatchObject({ notAsked: { why: "asked-today", since: "2026-12-28T03:59:30Z" }, error: SAYS.askedToday("2026-12-27 at 10:09 PM, Chicago time") });
    // A second short of the six hours: not yet. On the second: asked.
    expect((await run("2026-12-28T10:09:30Z")).of("listed")).toMatchObject({ notAsked: { why: "asked-today", since: "2026-12-28T03:59:30Z" } });
    expect(calls[ONCE]).toBe(1);
    expect((await run("2026-12-28T10:09:31Z")).of("listed")).toMatchObject({ status: "ok", askedAt: "2026-12-28T10:09:31Z" });
    expect(calls[ONCE]).toBe(2);
  });

  it("counts a reading that was under way at midnight for the day it ended on", async () => {
    config(LISTED);
    earlier(morning(26), read("listed", ONCE_ID));
    // The reader is called ten seconds before midnight in Chicago, and its page comes twenty seconds after it.
    once(async (ctx) => {
      await ctx.fetch(ROBOTS);
      vi.setSystemTime(new Date("2026-12-28T06:00:20Z"));
      await ctx.fetch(LISTING);
      return [unit("0807", 2139)];
    });
    const first = await run("2026-12-28T05:59:50Z");
    expect(calls).toEqual({ [ONCE]: 1 });
    expect(first.of("listed")).toMatchObject({ status: "ok", askedAt: "2026-12-28T06:00:20Z" });

    // A request of that reading was made on the 28th: the morning's run does not make another.
    const usual = await run(morning(28));
    expect(calls).toEqual({ [ONCE]: 1 });
    expect(usual.of("listed")).toMatchObject({ notAsked: { why: "asked-today", since: "2026-12-28T05:59:50Z" }, error: SAYS.askedToday("2026-12-28 at 12:00 AM, Chicago time") });
  });

  it("has never asked: it is asked, in a project with no snapshots at all and in one whose snapshots hold other buildings only", async () => {
    config(LISTED, OTHER);
    once();
    plain();
    await run(morning(26));
    expect(calls).toEqual({ [ONCE]: 1, [PLAIN]: 1 });

    rmSync(join(root, "data"), { recursive: true, force: true });
    earlier(morning(25), read("other", PLAIN));
    earlier(morning(26), read("other", PLAIN));
    await run(morning(27));
    expect(calls).toEqual({ [ONCE]: 2, [PLAIN]: 2 });
  });
});

describe("a person who names the building in a run orders a reading", () => {
  it("is called although it had stopped, the log and the run's notes say so, and a run that names another building leaves it alone", async () => {
    config(LISTED, OTHER);
    earlier(morning(26), refused("listed", ONCE_ID), read("other", PLAIN));
    once();
    plain();

    const elsewhere = await run(morning(27), ["other"]);
    expect(calls).toEqual({ [PLAIN]: 1 });
    expect(elsewhere.snap.buildings.map((b) => b.buildingId)).toEqual(["other"]);
    expect(elsewhere.notes).toEqual({ askedAgain: [] });

    const ran = await run("2026-12-27T15:00:00Z", ["listed"]);
    expect(calls).toEqual({ [ONCE]: 1, [PLAIN]: 1 });
    expect(ran.of("listed")).toMatchObject({ status: "ok", source: { adapter: ONCE_ID, fetchedUrl: LISTING, requests: 0 } });
    expect(ran.notes).toEqual({ askedAgain: ["listed"] });
    expect(said).toContain(
      "Asking Rentable for The listed building again, because this run names the building, although its reader had stopped (Rentable refused the tracker on 2026-12-26).",
    );
    // The run's summary marks it.
    const summary = describeRun(ran.snap, loadConfig(root).buildings, ran.notes);
    expect(summary.markdown).toContain("| listed | ok, asked again by name although its reader had stopped | 1 listed | 0 |");
  });

  it("is called although it had stopped after five failed readings, and although it has already asked that day", async () => {
    config(LISTED);
    for (const day of [22, 23, 24, 25, 26]) earlier(morning(day), failed("listed", ONCE_ID));
    once();
    // Not named: stopped.
    expect((await run(morning(27))).of("listed")).toMatchObject({ notAsked: { why: "failing", since: morning(26) } });
    expect(calls).toEqual({});

    const ran = await run("2026-12-27T15:00:00Z", ["listed"]);
    expect(calls).toEqual({ [ONCE]: 1 });
    expect(ran.notes).toEqual({ askedAgain: ["listed"] });
    expect(said).toContain(
      "Asking Rentable for The listed building again, because this run names the building, although its reader had stopped (five readings in a row had failed by 2026-12-26).",
    );

    // Named once more, an hour after that reading: asked again. No stop stands now, so nothing is said of one.
    said.length = 0;
    const again = await run("2026-12-27T16:00:00Z", ["listed"]);
    expect(calls).toEqual({ [ONCE]: 2 });
    expect(again.notes).toEqual({ askedAgain: [] });
    expect(said.filter((line) => line.includes("again"))).toEqual([]);
    // Not named, the same afternoon: it has asked today.
    expect((await run("2026-12-27T20:00:00Z")).of("listed")).toMatchObject({ notAsked: { why: "asked-today", since: "2026-12-27T16:00:00Z" } });
    expect(calls).toEqual({ [ONCE]: 2 });
  });

  it("does not lift the stop where the new reading fails or is refused: the runs after it still do not ask", async () => {
    config(LISTED);
    earlier(morning(24), refused("listed", ONCE_ID));
    earlier(morning(25), { ...failed("listed", ONCE_ID, SAYS.refused("2026-12-24")), notAsked: { why: "refused", since: morning(24) }, source: { adapter: ONCE_ID, fetchedUrl: LISTING, requests: 0 } });
    once(() => {
      throw new Error("HTTP 502 from the listing page");
    });
    const failedAgain = await run(morning(26), ["listed"]);
    expect(calls).toEqual({ [ONCE]: 1 });
    expect(failedAgain.of("listed")).toMatchObject({ status: "error", error: "HTTP 502 from the listing page" });
    expect(failedAgain.of("listed")).not.toHaveProperty("notAsked");
    // The summary marks a new ask that failed, too.
    expect(describeRun(failedAgain.snap, loadConfig(root).buildings, failedAgain.notes).markdown).toContain(
      "| listed | FAILED, asked again by name although its reader had stopped | HTTP 502 from the listing page | 0 |",
    );

    // The next day's run, not named: the refusal of the 24th still stands.
    const after = await run(morning(27));
    expect(calls).toEqual({ [ONCE]: 1 });
    expect(after.of("listed")).toMatchObject({ notAsked: { why: "refused", since: morning(24) }, error: SAYS.refused("2026-12-24") });

    // Named again, and refused again: the stop is that newer refusal's.
    once(() => {
      throw new SiteBlockedError("Rentable refused the tracker's request for the listing page (HTTP 403).");
    });
    await run(morning(28), ["listed"]);
    expect(calls).toEqual({ [ONCE]: 2 });
    const later = await run(morning(29));
    expect(calls).toEqual({ [ONCE]: 2 });
    expect(later.of("listed")).toMatchObject({ notAsked: { why: "refused", since: morning(28) }, error: SAYS.refused("2026-12-28") });
  });

  it("lifts the stop where the new reading succeeds: the next day's run asks", async () => {
    config(LISTED);
    earlier(morning(24), refused("listed", ONCE_ID));
    once();
    expect((await run(morning(25))).of("listed")).toMatchObject({ notAsked: { why: "refused" } });
    await run(morning(26), ["listed"]);
    expect(calls).toEqual({ [ONCE]: 1 });
    const next = await run(morning(27));
    expect(calls).toEqual({ [ONCE]: 2 });
    expect(next.of("listed")).toMatchObject({ status: "ok" });
    expect(next.notes).toEqual({ askedAgain: [] });
  });
});

describe("a record of earlier readings that cannot be read", () => {
  const NOT_JSON = '{ "schemaVersion": 1, "timestamp": "2026-12-26T14:20:00Z", "buildings": [';

  it("is no leave to ask: the building is not asked, nothing is thrown, the log names the file, and the other buildings are read", async () => {
    config(LISTED, OTHER);
    earlier(morning(25), read("listed", ONCE_ID), read("other", PLAIN));
    junk(morning(26), NOT_JSON);
    once();
    plain();
    const ran = await run(morning(27));

    expect(calls).toEqual({ [PLAIN]: 1 });
    expect(sent).toEqual([]);
    const record = ran.of("listed")!;
    expect(record).toEqual({
      buildingId: "listed",
      status: "error",
      notAsked: { why: "history-unreadable" },
      error: SAYS.unreadable,
      source: { adapter: ONCE_ID, fetchedUrl: LISTING, requests: 0 },
      units: [],
    });
    expect(ran.of("other")).toMatchObject({ status: "ok", units: [{ unitNumber: "101" }] });
    const warning = said.find((line) => line.includes("the record of earlier readings could not be read"));
    expect(warning).toContain("[listed] WARNING");
    expect(warning).toContain("the snapshot 2026-12-26T14-20-00Z.json cannot be read");
    expect(warning).toContain("Rentable is not asked in this run");
  });

  it("is each of these, met before the record that would settle it", async () => {
    const entry = (over: Record<string, unknown>): string =>
      JSON.stringify({ schemaVersion: 1, timestamp: morning(26), buildings: [{ ...read("listed", ONCE_ID), ...over }, read("other", PLAIN)] });
    const damaged: [string, string][] = [
      ["an empty file", ""],
      ["a file cut short", NOT_JSON],
      ["a list, not a snapshot", "[]"],
      ["no buildings", JSON.stringify({ schemaVersion: 1, timestamp: morning(26) })],
      ["the word null", "null"],
      ["a timestamp that is not a time", JSON.stringify({ schemaVersion: 1, timestamp: "yesterday", buildings: [read("listed", ONCE_ID)] })],
      ["a timestamp with no zone", JSON.stringify({ schemaVersion: 1, timestamp: "2026-12-26T14:20:00", buildings: [read("listed", ONCE_ID)] })],
      ["the building twice", JSON.stringify({ schemaVersion: 1, timestamp: morning(26), buildings: [read("listed", ONCE_ID), refused("listed", ONCE_ID)] })],
      ["no status", entry({ status: undefined })],
      ["a status no run writes", entry({ status: "skipped" })],
      ["blocked that is not yes or no", entry({ status: "error", blocked: "yes" })],
      ["no source", entry({ source: undefined })],
      ["a source that names no reader", entry({ source: { fetchedUrl: LISTING } })],
      ["notAsked as the first edition wrote it", entry({ status: "error", notAsked: true })],
      ["notAsked for a reason no run gives", entry({ status: "error", notAsked: { why: "holiday" } })],
      ["notAsked since no time", entry({ status: "error", notAsked: { why: "refused", since: "the other day" } })],
      // What says that no source was asked, or when one was, written another way than a run writes it: read loosely,
      // the first would pass a refusal over, and the second would count a day from nothing.
      ["offline written as words", entry({ offline: "yes" })],
      ["offline written as no", entry({ offline: false })],
      ["askedAt that is no time", entry({ askedAt: "at noon" })],
      ["askedAt with no zone", entry({ askedAt: "2026-12-26T14:22:00" })],
      ["askedAt that is a number", entry({ askedAt: 1798381200000 })],
    ];
    for (const [what, text] of damaged) {
      rmSync(join(root, "data"), { recursive: true, force: true });
      calls = {};
      said.length = 0;
      config(LISTED, OTHER);
      earlier(morning(25), read("listed", ONCE_ID), read("other", PLAIN));
      junk(morning(26), text);
      once();
      plain();
      const ran = await run(morning(27));
      expect(calls, what).toEqual({ [PLAIN]: 1 });
      expect(ran.of("listed"), what).toMatchObject({ notAsked: { why: "history-unreadable" }, error: SAYS.unreadable });
      expect(ran.of("listed")!.notAsked, what).not.toHaveProperty("since");
      expect(said.some((line) => line.includes("WARNING") && line.includes("2026-12-26T14-20-00Z.json")), what).toBe(true);
    }
  });

  it("does not matter behind the record that settles it: a run reads back no further than that", async () => {
    config(LISTED);
    junk(morning(24), NOT_JSON);
    earlier(morning(25), read("listed", ONCE_ID));
    once();
    // Yesterday's reading is the newest record, and a good one: asked, and the file behind it is not opened for it.
    await run(morning(26));
    expect(calls).toEqual({ [ONCE]: 1 });
    expect(said.filter((line) => line.includes("WARNING"))).toEqual([]);

    // A refusal in front of it settles it as well: stopped, since that run.
    earlier(morning(27), refused("listed", ONCE_ID));
    expect((await run(morning(28))).of("listed")).toMatchObject({ notAsked: { why: "refused", since: morning(27) } });
    expect(calls).toEqual({ [ONCE]: 1 });
  });

  it("holds the reader back for as long as the file is in the way, and not after a person's new reading has gone in front of it", async () => {
    config(LISTED);
    junk(morning(24), NOT_JSON);
    once();
    for (const day of [25, 26]) expect((await run(morning(day))).of("listed"), String(day)).toMatchObject({ notAsked: { why: "history-unreadable" } });
    expect(calls).toEqual({});

    // Named: asked all the same, with a warning that the record could not be read.
    said.length = 0;
    const named = await run(morning(27), ["listed"]);
    expect(calls).toEqual({ [ONCE]: 1 });
    expect(named.of("listed")).toMatchObject({ status: "ok" });
    expect(named.notes).toEqual({ askedAgain: [] });
    const warning = said.find((line) => line.includes("WARNING"));
    expect(warning).toContain("the snapshot 2026-12-24T14-20-00Z.json cannot be read");
    expect(warning).toContain("Rentable is asked all the same, because this run names the building.");

    // That reading is the newest record now, and a good one: the next day's run asks.
    await run(morning(28));
    expect(calls).toEqual({ [ONCE]: 2 });
  });

  it("takes a newest reading whose time is ahead of the clock for one not to ask after", async () => {
    config(LISTED);
    earlier(morning(29), read("listed", ONCE_ID));
    once();
    const ran = await run(morning(27));
    expect(calls).toEqual({});
    expect(ran.of("listed")).toMatchObject({ notAsked: { why: "asked-today", since: morning(29) } });
  });
});

describe("a run on recorded pages asks no site, so the reader runs whatever its record says", () => {
  it("is called with --fixtures although it was refused, and although it has asked today, and is handed the recorded pages: nothing is asked of any site", async () => {
    config(LISTED, OTHER);
    fixtures("listed");
    fixtures("other");
    // The folder holds a page recorded for the listing, and none for the site's robots.txt.
    writeFileSync(join(root, "scraper", "fixtures", "listed", "manifest.json"), JSON.stringify([{ match: LISTING, file: "listing.html", contentType: "text/html" }]));
    writeFileSync(join(root, "scraper", "fixtures", "listed", "listing.html"), "<h1>the recorded page</h1>");
    earlier(morning(26), refused("listed", ONCE_ID), read("other", PLAIN));
    earlier(morning(27), { ...failed("listed", ONCE_ID, SAYS.refused("2026-12-26")), notAsked: { why: "refused", since: morning(26) } }, read("other", PLAIN));
    // One reading, as the reader makes it live: both addresses asked for.
    const handed: [string, number, string][] = [];
    once(async (ctx) => {
      for (const address of [ROBOTS, LISTING]) {
        const res = await ctx.fetch(address);
        handed.push([address, res.status, await res.text()]);
      }
      return [unit("0807", 2139)];
    });
    plain();
    const ran = await run("2026-12-27T15:00:00Z", null, { fixtures: true });

    expect(calls).toEqual({ [ONCE]: 1, [PLAIN]: 1 });
    expect(ran.of("listed")).toMatchObject({ status: "ok", units: [{ unitNumber: "0807" }], source: { adapter: ONCE_ID, fetchedUrl: LISTING, requests: 2 } });
    expect(ran.notes).toEqual({ askedAgain: [] });
    expect(waited).toEqual([]);
    // What it was handed is the folder's: the recorded page, and "not recorded" for the address the folder has no
    // page for. Neither client that asks a site was in it: nothing reached Node's fetch.
    expect(handed).toEqual([
      [ROBOTS, 404, "fixture miss"],
      [LISTING, 200, "<h1>the recorded page</h1>"],
    ]);
    expect(sent).toEqual([]);

    // And a junk file in the way is nothing to such a run.
    junk("2026-12-27T16:00:00Z", "{");
    await run("2026-12-27T17:00:00Z", null, { fixtures: true });
    expect(calls).toEqual({ [ONCE]: 2, [PLAIN]: 2 });
    expect(sent).toEqual([]);
  });

  it("leaves no reading behind it: its record says that no source was asked, and the refusal behind it stands for the runs that follow", async () => {
    config(LISTED, OTHER);
    fixtures("listed");
    fixtures("other");
    earlier(morning(24), refused("listed", ONCE_ID), read("other", PLAIN));
    once();
    plain();
    expect((await run(morning(25))).of("listed")).toMatchObject({ notAsked: { why: "refused", since: morning(24) } });
    expect(calls).toEqual({ [PLAIN]: 1 });

    // Later on the 25th: a run on recorded pages, the building not named. The reader runs, and reads.
    const offline = await run("2026-12-25T15:00:00Z", null, { fixtures: true });
    expect(calls).toEqual({ [ONCE]: 1, [PLAIN]: 2 });
    expect(offline.of("listed")).toEqual({
      buildingId: "listed",
      status: "ok",
      offline: true,
      source: { adapter: ONCE_ID, fetchedUrl: LISTING, requests: 0 },
      units: [unit("0807", 2139)],
      alsoListed: [],
    });
    // The other building's record carries no such mark: it is as a run on recorded pages always wrote it.
    expect(Object.keys(offline.of("other")!)).toEqual(["buildingId", "status", "source", "units", "alsoListed"]);

    // The 26th, live and not named: a good record lies in front of the refusal, and the refusal stands. No person
    // named the building, and nothing was read from the site.
    const after = await run(morning(26));
    expect(calls).toEqual({ [ONCE]: 1, [PLAIN]: 3 });
    expect(after.of("listed")).toMatchObject({ notAsked: { why: "refused", since: morning(24) }, error: SAYS.refused("2026-12-24") });
    expect(sent).toEqual([]);

    // The same for a reader stopped after five readings that failed.
    rmSync(join(root, "data"), { recursive: true, force: true });
    for (const day of [19, 20, 21, 22, 23]) earlier(morning(day), failed("listed", ONCE_ID));
    await run(morning(24), null, { fixtures: true });
    expect(calls[ONCE]).toBe(2);
    expect((await run(morning(25))).of("listed")).toMatchObject({ notAsked: { why: "failing", since: morning(23) } });
    expect(calls[ONCE]).toBe(2);
    // A person who names the building is told of the stop that still stands, with that run in front of it.
    const named = await run(morning(26), ["listed"]);
    expect(calls[ONCE]).toBe(3);
    expect(named.notes).toEqual({ askedAgain: ["listed"] });
  });

  it("is not the day's reading, and hides none: a live run later that day asks, and a run after that does not", async () => {
    config(LISTED);
    fixtures("listed");
    once();
    const offline = await run(morning(26), null, { fixtures: true });
    expect(offline.of("listed")).toMatchObject({ status: "ok", offline: true });
    expect(offline.of("listed")).not.toHaveProperty("askedAt");

    // Two in the afternoon, live: the site has not been asked today.
    const live = await run("2026-12-26T20:00:00Z");
    expect(calls).toEqual({ [ONCE]: 2 });
    expect(live.of("listed")).toMatchObject({ status: "ok", askedAt: "2026-12-26T20:00:00Z" });
    expect(live.of("listed")).not.toHaveProperty("offline");

    // Another run on recorded pages, and then a live one: the afternoon's reading is the day's, behind that run.
    await run("2026-12-26T21:00:00Z", null, { fixtures: true });
    expect(calls).toEqual({ [ONCE]: 3 });
    expect((await run("2026-12-26T22:00:00Z")).of("listed")).toMatchObject({ notAsked: { why: "asked-today", since: "2026-12-26T20:00:00Z" } });
    expect(calls).toEqual({ [ONCE]: 3 });
  });

  it("is no reading that failed, and no refusal: five such runs in a row, and one that reads a refusal off its pages, leave the reader asking", async () => {
    config(LISTED);
    fixtures("listed");
    earlier(morning(19), read("listed", ONCE_ID));
    once(() => {
      throw new Error("Rentable's page lists no floor plans");
    });
    for (const day of [20, 21, 22, 23, 24]) {
      const ran = await run(morning(day), null, { fixtures: true });
      expect(ran.of("listed"), String(day)).toMatchObject({ status: "error", offline: true, error: "Rentable's page lists no floor plans" });
    }
    once(() => {
      throw new SiteBlockedError("Rentable's robots.txt asks programs not to read /chicago-il/somewhere.");
    });
    expect((await run(morning(25), null, { fixtures: true })).of("listed")).toMatchObject({ status: "error", blocked: true, offline: true });
    expect(calls).toEqual({ [ONCE]: 6 });

    // The 26th, live and not named: asked.
    once();
    const live = await run(morning(26));
    expect(calls).toEqual({ [ONCE]: 7 });
    expect(live.of("listed")).toMatchObject({ status: "ok", askedAt: morning(26) });
  });

  it("reads a folder's pages by the folder's own clock where it has one, and every other building's by the wall clock", async () => {
    config(LISTED, OTHER);
    fixtures("listed", '{ "now": "2026-12-25T18:00:00Z" }');
    fixtures("other");
    const seen: Record<string, string[]> = { listed: [], other: [] };
    once((ctx) => {
      // A date a reader changes is its own: the next one asked for is the clock's again.
      ctx.now?.().setUTCFullYear(1999);
      seen["listed"]!.push(ctx.now === undefined ? "the wall clock" : ctx.now().toISOString());
      return [unit("0807", 2139)];
    });
    plain((ctx) => {
      seen["other"]!.push(ctx.now === undefined ? "the wall clock" : ctx.now().toISOString());
      return [unit("101", 2000)];
    });
    // Months after the pages were recorded.
    await run("2027-03-01T15:00:00Z", null, { fixtures: true });
    expect(seen).toEqual({ listed: ["2026-12-25T18:00:00.000Z"], other: ["the wall clock"] });

    // A live run is never handed a folder's clock, though the folder is there.
    await run("2027-03-02T15:00:00Z");
    expect(seen).toEqual({ listed: ["2026-12-25T18:00:00.000Z", "the wall clock"], other: ["the wall clock", "the wall clock"] });
  });

  it("makes a clock that cannot be read that building's error, not the run's: its reader is not called, the others are read", async () => {
    config(LISTED, OTHER);
    fixtures("listed", '{ "now": "soon" }');
    fixtures("other");
    once();
    plain();
    const ran = await run("2027-03-01T15:00:00Z", null, { fixtures: true });
    expect(calls).toEqual({ [PLAIN]: 1 });
    const record = ran.of("listed")!;
    expect(record.status).toBe("error");
    expect(record.error).toContain(`The fixture clock ${join(root, "scraper", "fixtures", "listed", "clock.json")} does not give an instant`);
    expect(record).not.toHaveProperty("notAsked");
    expect(record).not.toHaveProperty("blocked");
    // A reading that failed before it asked for anything: the page it was to read, and a count of none.
    expect(record.source).toEqual({ adapter: ONCE_ID, fetchedUrl: LISTING, requests: 0 });
    expect(ran.of("other")).toMatchObject({ status: "ok" });
  });
});

describe("what a run asks with, and what its record says it asked", () => {
  it("hands the reader that asks once the client that says it is a program, and every other reader the browser-like one", async () => {
    expect(globalThis.fetch, "Node's fetch is stood in for").not.toBe(nodesFetch);
    config(LISTED, OTHER);
    once(async (ctx) => {
      await ctx.fetch(ROBOTS);
      // A reader cannot put another name in place of the program's, nor ask for a redirect to be followed.
      await ctx.fetch(LISTING, { headers: { "User-Agent": "Mozilla/5.0 (a browser)", Cookie: "session=1" }, redirect: "follow" });
      return [unit("0807", 2139)];
    });
    plain(async (ctx) => {
      await ctx.fetch("https://other.example/floorplans");
      await ctx.fetch("https://other.example/api/units");
      await ctx.fetch("https://other.example/api/fees");
      return [unit("101", 2000)];
    });
    const ran = await run(morning(27));

    const headers = (init: RequestInit | undefined): Record<string, string> => Object.fromEntries([...new Headers(init?.headers)].map(([name, value]) => [name.toLowerCase(), value]));
    expect(sent.map((s) => s.address)).toEqual([ROBOTS, LISTING, "https://other.example/floorplans", "https://other.example/api/units", "https://other.example/api/fees"]);
    for (const s of sent.slice(0, 2)) {
      expect(headers(s.init)["user-agent"], s.address).toBe(PROGRAM_USER_AGENT);
      expect(JSON.stringify(headers(s.init)), s.address).not.toMatch(/Mozilla|Chrome|session/);
      expect(s.init?.redirect, s.address).toBe("manual");
    }
    for (const s of sent.slice(2)) {
      expect(headers(s.init)["user-agent"], s.address).toMatch(/^Mozilla\/5\.0 .*Chrome\//);
      expect(headers(s.init)["user-agent"], s.address).not.toContain("apartment-price-tracker");
    }

    // The listing page is named as the page read, though robots.txt was asked for first, and the count is the real one.
    expect(ran.of("listed")!.source).toEqual({ adapter: ONCE_ID, fetchedUrl: LISTING, requests: 2 });
    // Every other building as before: the first address asked for, and the count.
    expect(ran.of("other")!.source).toEqual({ adapter: PLAIN, fetchedUrl: "https://other.example/floorplans", requests: 3 });
  });

  it("writes the count of a reading that asked for nothing as 0 for the listing-site building, and leaves it out for any other, as before", async () => {
    config(LISTED, OTHER);
    once();
    plain();
    const ran = await run(morning(27));
    expect(ran.of("listed")!.source).toEqual({ adapter: ONCE_ID, fetchedUrl: LISTING, requests: 0 });
    expect(ran.of("other")!.source).toEqual({ adapter: PLAIN, fetchedUrl: "https://other.example/" });
  });

  it("counts a request that got no answer: a reading whose one request was dropped is recorded as one request, not as a run that asked nothing", async () => {
    config(LISTED);
    // No connection, whatever is asked for.
    const dropped: string[] = [];
    vi.stubGlobal("fetch", (input: Parameters<typeof fetch>[0]) => {
      dropped.push(input instanceof Request ? input.url : String(input));
      return Promise.reject(new TypeError("fetch failed"));
    });
    once(async (ctx) => {
      await ctx.fetch(ROBOTS);
      return [unit("0807", 2139)];
    });
    const ran = await run(morning(27));
    expect(calls).toEqual({ [ONCE]: 1 });
    // Asked once, and not again: the client of a reader that asks once tries nothing twice.
    expect(dropped).toEqual([ROBOTS]);
    expect(ran.of("listed")).toMatchObject({ status: "error", error: "fetch failed" });
    expect(ran.of("listed")!.source).toEqual({ adapter: ONCE_ID, fetchedUrl: LISTING, requests: 1 });
  });

  it("the browser-like client sends nothing to a host kept for the other: a reader of the ordinary kind that asks for one fails there", async () => {
    config(OTHER);
    plain(async (ctx) => {
      await ctx.fetch("https://www.rentable.co/chicago-il/1250-lasalle");
      return [];
    });
    const ran = await run(morning(27));
    expect(sent).toEqual([]);
    // Asked for twice (the retry pass), refused by the client twice, sent never.
    expect(calls).toEqual({ [PLAIN]: 2 });
    expect(ran.of("other")).toMatchObject({ status: "error", error: "www.rentable.co is read only by the client that says it is a program" });
  });
});

describe("the reader of snapshot files a run decides by (askHistory)", () => {
  it("gives one building's records from the newest file back, each reduced to what the rules read, passing over files it is not in", () => {
    earlier(morning(22), read("listed", ONCE_ID), read("other", PLAIN));
    earlier(morning(23), read("other", PLAIN));
    earlier(morning(24), failed("listed", ONCE_ID));
    earlier(morning(25), refused("listed", ONCE_ID), read("other", PLAIN));
    earlier(morning(26), { ...failed("listed", ONCE_ID), notAsked: { why: "refused", since: morning(25) } });
    earlier(morning(27), { ...failed("listed", ONCE_ID), notAsked: { why: "history-unreadable" } });
    // A run on recorded pages, and a live reading with the instant it was over: each as a run writes it.
    earlier(morning(28), { ...read("listed", ONCE_ID), offline: true });
    earlier(morning(29), { ...read("listed", ONCE_ID), askedAt: "2026-12-29T14:22:07Z" });
    writeFileSync(join(root, "data", "snapshots", "notes.txt"), "not a snapshot, and not looked at");

    expect([...askHistory(root, "listed")]).toEqual([
      { timestamp: morning(29), status: "ok", adapter: ONCE_ID, askedAt: "2026-12-29T14:22:07Z" },
      { timestamp: morning(28), status: "ok", adapter: ONCE_ID, offline: true },
      { timestamp: morning(27), status: "error", notAsked: { why: "history-unreadable" }, adapter: ONCE_ID },
      { timestamp: morning(26), status: "error", notAsked: { why: "refused", since: morning(25) }, adapter: ONCE_ID },
      { timestamp: morning(25), status: "error", blocked: true, adapter: ONCE_ID },
      { timestamp: morning(24), status: "error", adapter: ONCE_ID },
      { timestamp: morning(22), status: "ok", adapter: ONCE_ID },
    ]);
    expect([...askHistory(root, "other")].map((r) => r.timestamp)).toEqual([morning(25), morning(23), morning(22)]);
    expect([...askHistory(root, "nowhere")]).toEqual([]);
  });

  it("takes for the record only the files named as a run names its snapshot: another .json in the folder is not in the way of a reading, now or later", async () => {
    config(LISTED);
    earlier(morning(25), read("listed", ONCE_ID));
    // What a person or a tool may leave there. None is a snapshot, and each would sort in front of every run to come,
    // where no reading a person orders could go in front of it.
    const left: [string, string][] = [
      ["index.json", "[]"],
      ["notes.json", '{ "note": "the outage of 1 Oct" }'],
      ["latest.json", "{"],
      ["2026-12-30.json", "{"],
      ["2026-12-30T14-20-00Z copy.json", "{"],
      ["2026-12-30T14-20-00.json", "{"],
      ["x2026-12-30T14-20-00Z.json", "{"],
    ];
    for (const [name, text] of left) writeFileSync(join(root, "data", "snapshots", name), text);
    once();
    const ran = await run(morning(27));
    expect(calls).toEqual({ [ONCE]: 1 });
    expect(ran.of("listed")).toMatchObject({ status: "ok" });
    expect(said.filter((line) => line.includes("WARNING"))).toEqual([]);
    expect([...askHistory(root, "listed")].map((r) => r.timestamp)).toEqual([morning(27), morning(25)]);

    // A file that is named as a snapshot and cannot be read is another matter: it holds the reader back, as above.
    junk(morning(28), "{");
    expect((await run(morning(29))).of("listed")).toMatchObject({ notAsked: { why: "history-unreadable" } });
    expect(calls).toEqual({ [ONCE]: 1 });
  });

  it("has nothing to give where there is no folder of snapshots", () => {
    expect([...askHistory(root, "listed")]).toEqual([]);
  });

  it("opens a file when its record is asked for, and no sooner: one that cannot be read is an error then, naming the file", () => {
    junk(morning(24), "{");
    earlier(morning(25), read("listed", ONCE_ID));
    const records = askHistory(root, "listed");
    expect(records.next().value).toMatchObject({ timestamp: morning(25), status: "ok" });
    expect(() => records.next()).toThrow("the snapshot 2026-12-24T14-20-00Z.json cannot be read");
  });

  it("is not held up by another building's odd record, nor by a field of its own that the rules do not read", () => {
    mkdirSync(join(root, "data", "snapshots"), { recursive: true });
    writeFileSync(
      snapshotFile(morning(25)),
      JSON.stringify({
        timestamp: morning(25),
        buildings: [null, 7, { buildingId: "other", status: "who knows", units: "none" }, { buildingId: "listed", status: "error", blocked: true, source: { adapter: ONCE_ID }, units: [{ price: -5 }] }],
      }),
    );
    expect([...askHistory(root, "listed")]).toEqual([{ timestamp: morning(25), status: "error", blocked: true, adapter: ONCE_ID }]);
    // Held to the whole format, that file would not have been read at all.
    expect(SnapshotSchema.safeParse(JSON.parse(readFileSync(snapshotFile(morning(25)), "utf8"))).success).toBe(false);
  });

  it("reads the whole of this repository's own history, for every building tracked", () => {
    const tracked = loadConfig(REPO).buildings;
    const files = readdirSync(join(REPO, "data", "snapshots")).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThan(100);
    let records = 0;
    for (const b of tracked) {
      // To the oldest file, as for a reader that has never asked: no file in the way.
      for (const record of askHistory(REPO, b.id)) {
        expect(Number.isNaN(Date.parse(record.timestamp)), `${b.id} ${record.timestamp}`).toBe(false);
        records++;
      }
    }
    expect(records).toBeGreaterThan(files.length);
    // And for a building that is in none of the files, as one is in the first run after it is added: every file is
    // gone through, and none of them is in the way of its first reading.
    expect([...askHistory(REPO, "a-building-added-tomorrow")]).toEqual([]);
  });
});

describe("what buildings.json may name as a reader (loadConfig)", () => {
  const refusal = (...buildings: Record<string, unknown>[]): string => {
    config(...buildings);
    try {
      loadConfig(root);
    } catch (err) {
      return (err as Error).message;
    }
    return "loaded";
  };
  const NOT_ONE = (adapter: string): string => `which is read only by an adapter that says it is a program, asks once a day and stops when refused; "${adapter}" is not one`;

  it("loads a building read from a listing site by a reader that asks once, beside buildings read from their own", () => {
    once();
    plain();
    expect(refusal(OTHER, LISTED)).toBe("loaded");
    expect(readerProblems(loadConfig(root).buildings)).toEqual([]);
  });

  it("refuses an adapter that is not registered, naming the building", () => {
    plain();
    expect(refusal(OTHER, building("lost", "rentabel"))).toBe(
      `buildings.json: lost: the adapter "rentabel" is not registered (the adapters are ${Object.keys(adapters).join(", ")})`,
    );
    // A name every object answers to is no adapter either.
    for (const name of ["constructor", "toString", "__proto__"]) expect(refusal(building("lost", name)), name).toContain(`lost: the adapter "${name}" is not registered`);
  });

  it("refuses readFrom on a building whose adapter does not ask once", () => {
    plain();
    expect(refusal(building("b", PLAIN, { readFrom: { name: "Some Listings", url: LISTING } }))).toBe(`buildings.json: b: readFrom names a listing site (Some Listings), ${NOT_ONE(PLAIN)}`);
  });

  it("refuses an adapter that asks once on a building without readFrom", () => {
    once();
    expect(refusal(building("b", ONCE))).toBe(
      `buildings.json: b: the "${ONCE}" adapter reads a listing site in place of the building's own, and the building has no readFrom to say which`,
    );
  });

  it("refuses an address on a host kept for the client that says it is a program, on a building whose adapter does not ask once", () => {
    plain();
    expect(refusal(building("b", PLAIN, { url: "https://www.rentable.co/chicago-il/1250-lasalle" }))).toBe(`buildings.json: b: url is on www.rentable.co, ${NOT_ONE(PLAIN)}`);
    expect(refusal(building("b", PLAIN, { url: "https://Rentable.co./chicago-il/1250-lasalle" }))).toBe(`buildings.json: b: url is on rentable.co, ${NOT_ONE(PLAIN)}`);
    expect(refusal(building("b", PLAIN, { readFrom: { name: "Rentable", url: "https://www.rentable.co/chicago-il/1250-lasalle" } }))).toBe(
      `buildings.json: b: readFrom names a listing site (Rentable), ${NOT_ONE(PLAIN)}; b: readFrom.url is on www.rentable.co, ${NOT_ONE(PLAIN)}`,
    );
    // The readers there are today for a building's own site are among those refused: the one that asks as a browser
    // would, and the one that is a browser.
    for (const adapter of ["generic", "playwright-generic"]) {
      expect(refusal(building("b", adapter, { url: "https://www.rentable.co/chicago-il/1250-lasalle" })), adapter).toBe(`buildings.json: b: url is on www.rentable.co, ${NOT_ONE(adapter)}`);
    }
    // Nor through the adapter's options, where the other readers keep the addresses they ask for.
    expect(refusal(building("b", PLAIN, { adapterOptions: { endpoint: "https://rentable.co/properties/1/listing-details", pages: [{ feeTableUrl: "https://example.com/fees" }] } }))).toBe(
      `buildings.json: b: an address in adapterOptions is on rentable.co, ${NOT_ONE(PLAIN)}`,
    );
    // The reader that asks once is the one that may name such a host.
    once();
    expect(refusal(building("b", ONCE, { readFrom: { name: "Rentable", url: "https://www.rentable.co/chicago-il/1250-lasalle" } }))).toBe("loaded");
  });

  it("refuses a second building on the same adapter that asks once", () => {
    once();
    const second = building("second", ONCE, { readFrom: { name: "Rentable", url: "https://listing.example/chicago-il/elsewhere" } });
    expect(refusal(LISTED, second)).toBe(
      `buildings.json: second: a second building read by the "${ONCE}" adapter (the first is listed); a refusal is the listing site's and the stop is kept for each building, so two buildings on one listing site need that changed first`,
    );
    // Under another key, the same reader is the same reader: its records carry one id.
    adapters["asks-once-too"] = adapters[ONCE]!;
    expect(refusal(LISTED, { ...second, adapter: "asks-once-too" })).toContain('second: a second building read by the "asks-once-too" adapter (the first is listed)');
  });

  it("says all of it at once, and before anything is asked for: such a run calls no reader, sends nothing and writes no snapshot", async () => {
    once();
    plain();
    config(
      building("a", "nowhere"),
      building("b", PLAIN, { readFrom: { name: "Rentable", url: LISTING } }),
      building("c", ONCE),
      building("d", PLAIN, { url: "https://rentable.co/chicago-il/1250-lasalle" }),
      building("e", ONCE, { readFrom: { name: "Rentable", url: LISTING } }),
    );
    const problems = readerProblems(BuildingsConfigSchema.parse(JSON.parse(readFileSync(join(root, "buildings.json"), "utf8"))).buildings);
    // One each, in the order buildings.json lists them; e is the second building of the reader c names.
    expect(problems.map((problem) => problem.slice(0, problem.indexOf(":")))).toEqual(["a", "b", "c", "d", "e"]);
    expect(problems[4]).toContain("(the first is c)");
    let message = "";
    await refresh(root, { fixtures: false, capture: false, commit: false, buildings: null }).catch((err: Error) => {
      message = err.message;
    });
    expect(message).toBe(`buildings.json: ${problems.join("; ")}`);
    expect(() => loadConfig(root)).toThrow(message);
    expect(calls).toEqual({});
    expect(sent).toEqual([]);
    expect(waited).toEqual([]);
    expect(existsSync(join(root, "data"))).toBe(false);
  });

  it("finds nothing wrong with this repository's buildings.json: every building has a registered adapter and recorded pages to rehearse on", () => {
    const tracked = loadConfig(REPO).buildings;
    expect(readerProblems(tracked)).toEqual([]);
    for (const b of tracked) {
      expect(Object.hasOwn(adapters, b.adapter), `${b.id}: the adapter "${b.adapter}" is registered`).toBe(true);
      const manifest = join(REPO, "scraper", "fixtures", b.id, "manifest.json");
      expect(existsSync(manifest), `${b.id}: ${manifest}`).toBe(true);
      expect(Array.isArray(JSON.parse(readFileSync(manifest, "utf8"))), `${b.id}: the manifest is a list`).toBe(true);
      // A listing site goes with a reader that asks once, and with no other.
      expect(b.readFrom !== undefined, b.id).toBe(adapters[b.adapter]!.asksOnce === true);
    }
  });
});

describe("the run as the command line reports it (cli.ts)", () => {
  it("takes a record of not asking through its own reading of the snapshot: not among the failed, and named as not asked on the summary page", async () => {
    config(OTHER, LISTED);
    earlier(morning(26), refused("listed", ONCE_ID), read("other", PLAIN));
    once();
    plain();
    const output = join(root, "github-output.txt");
    const summary = join(root, "github-summary.md");
    vi.stubEnv("GITHUB_OUTPUT", output);
    vi.stubEnv("GITHUB_STEP_SUMMARY", summary);
    vi.spyOn(process, "cwd").mockReturnValue(root);
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`the command line stopped with ${code}: ${said.join(" | ")}`);
    });
    const argv = process.argv;
    process.argv = [argv[0]!, "scraper/src/cli.ts", "refresh"];
    vi.setSystemTime(new Date(morning(27)));
    try {
      // The program itself: it runs as it is loaded.
      await import("../src/cli");
    } finally {
      process.argv = argv;
    }

    expect(calls).toEqual({ [PLAIN]: 1 });
    expect(sent).toEqual([]);
    const written = JSON.parse(readFileSync(snapshotFile(morning(27)), "utf8")) as Snapshot;
    expect(written.buildings.find((b) => b.buildingId === "listed")).toEqual({
      buildingId: "listed",
      status: "error",
      notAsked: { why: "refused", since: morning(26) },
      error: SAYS.refused("2026-12-26"),
      source: { adapter: ONCE_ID, fetchedUrl: LISTING, requests: 0 },
      units: [],
    });
    expect(readFileSync(output, "utf8")).toBe("ok=1\ntotal=2\nfailed=\n");
    const page = readFileSync(summary, "utf8");
    expect(page).toContain(`### Scrape ${morning(27)}: 1/2 buildings ok, 1 not asked\n`);
    expect(page).toContain("| other | ok | 1 listed | ? |");
    expect(page).toContain(`| listed | not asked: refused earlier | ${SAYS.refused("2026-12-26")} | 0 |`);
    expect(page).not.toMatch(/\| listed \| (FAILED|refused by the site)/);
    expect(said.some((line) => line.startsWith("No building could be scraped"))).toBe(false);
  });

  it("hands what the run noted on to the summary page: a building asked again by name, although its reader had stopped, is marked so there", async () => {
    config(OTHER, LISTED);
    earlier(morning(26), refused("listed", ONCE_ID), read("other", PLAIN));
    once();
    plain();
    // The program runs as it is loaded, so it is loaded anew, with everything it loads: the fake readers are put in
    // the registry it will find.
    vi.resetModules();
    const registry = (await import("../src/adapters/index")).adapters;
    expect(registry).not.toBe(adapters);
    registry[ONCE] = adapters[ONCE]!;
    registry[PLAIN] = adapters[PLAIN]!;
    const output = join(root, "github-output.txt");
    const summary = join(root, "github-summary.md");
    vi.stubEnv("GITHUB_OUTPUT", output);
    vi.stubEnv("GITHUB_STEP_SUMMARY", summary);
    vi.spyOn(process, "cwd").mockReturnValue(root);
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`the command line stopped with ${code}: ${said.join(" | ")}`);
    });
    const argv = process.argv;
    process.argv = [argv[0]!, "scraper/src/cli.ts", "refresh", "--buildings=listed"];
    vi.setSystemTime(new Date(morning(27)));
    try {
      await import("../src/cli");
    } finally {
      process.argv = argv;
    }

    // Named, so asked, although it was refused the day before; the other building was not in the run.
    expect(calls).toEqual({ [ONCE]: 1 });
    expect(readFileSync(output, "utf8")).toBe("ok=1\ntotal=1\nfailed=\n");
    const page = readFileSync(summary, "utf8");
    expect(page).toContain(`### Scrape ${morning(27)}: 1/1 buildings ok\n`);
    expect(page).toContain("| listed | ok, asked again by name although its reader had stopped | 1 listed | 0 |");
    expect(said).toContain(
      "Asking Rentable for The listed building again, because this run names the building, although its reader had stopped (Rentable refused the tracker on 2026-12-26).",
    );
  });
});

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listingKey, listingLabel } from "../../shared/src/delta";
import { sourceOf } from "../../shared/src/source";
import { CHICAGO_TZ, chicagoDate } from "../../shared/src/time";
import {
  AlsoListedSchema,
  BuildingSnapshotSchema,
  BuildingsConfigSchema,
  SnapshotSchema,
  UnitListingSchema,
  type AlsoListed,
  type BuildingConfig,
  type BuildingsConfig,
  type BuildingSnapshot,
  type NotAskedWhy,
  type Snapshot,
  type UnitListing,
} from "../../shared/src/types";
import { adapters, resolveAdapter } from "./adapters/index";
import { SiteBlockedError, type Adapter, type AdapterContext } from "./adapters/types";
import { askAgainWords, asksOnce, askState, instantOf, stopState, type AskRecord } from "./askOnce";
import { fixtureClock, makeFixtureFetch, makeRecorder } from "./fixtures";
import { httpFetch, plainFetch, programOnlyHost, sleep } from "./http";
import { recordedSmallPrintProblems, siteDisagreements, type Observed } from "./observed";

export interface RefreshOptions {
  fixtures: boolean;
  capture: boolean;
  commit: boolean;
  buildings: string[] | null; // null = all
}

/**
 * What a run did that its snapshot has no place for, kept for the run's
 * summary (describeRun): refresh fills in the one it is handed.
 */
export interface RunNotes {
  /**
   * The buildings whose reader had stopped asking its source (stopState in
   * ./askOnce.ts) and was asked all the same in this run, because a person
   * named the building in it.
   */
  askedAgain: string[];
}

const POLITE_DELAY_MS = 1500;
/** How long to wait before looking again at a page that changed pricing form. */
const STABILITY_RECHECK_MS = 75_000;
/** How many of the newest snapshot files to search for a building's last ok run. */
const PREVIOUS_LOOKBACK_FILES = 12;

/** Every text among a building's adapter options, however deep it sits. */
function* textsIn(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (Array.isArray(value)) for (const item of value) yield* textsIn(item);
  else if (typeof value === "object" && value !== null) for (const item of Object.values(value)) yield* textsIn(item);
}

/**
 * What is wrong with the readers buildings.json names, one plain sentence
 * each, naming the building: nothing, as a rule. A listing site whose terms
 * do not welcome programs is read, by the owner's decision, on three
 * promises: its reader says it is a program, asks at most once a day, and
 * stops when refused. The runner keeps them for a building whose adapter
 * asks once (Adapter.asksOnce in ./adapters/types.ts) and for no other, so
 * the config may not hand such a site to another reader, nor such a reader
 * more than it can keep them for:
 *   - an adapter that is not registered: the run would stop at that
 *     building, and write no snapshot at all;
 *   - `readFrom` and an adapter that asks once go together, neither without
 *     the other: the one says which listing site is read, the other how;
 *   - an address on a host that only the client that says it is a program
 *     reads (PROGRAM_ONLY_HOSTS in ./http.ts) is for an adapter that asks
 *     once and no other: the building's `url`, its `readFrom.url`, and any
 *     address among its adapter's options;
 *   - one building for each adapter that asks once: a refusal is the listing
 *     site's, and the stop is kept for each building, so a second building
 *     would be asked for seconds after the site had refused the first.
 */
export function readerProblems(buildings: readonly BuildingConfig[]): string[] {
  const problems: string[] = [];
  /** The first building of each adapter that asks once, by the adapter's id (what its records carry). */
  const firstOf = new Map<string, string>();
  for (const b of buildings) {
    // The registry's own entries only: "constructor" names no adapter.
    const adapter = Object.hasOwn(adapters, b.adapter) ? adapters[b.adapter] : undefined;
    if (!adapter) {
      problems.push(`${b.id}: the adapter "${b.adapter}" is not registered (the adapters are ${Object.keys(adapters).join(", ")})`);
      continue;
    }
    const once = adapter.asksOnce === true;
    if (once) {
      if (!b.readFrom) {
        problems.push(`${b.id}: the "${b.adapter}" adapter reads a listing site in place of the building's own, and the building has no readFrom to say which`);
      }
      const first = firstOf.get(adapter.id);
      if (first === undefined) firstOf.set(adapter.id, b.id);
      else {
        problems.push(
          `${b.id}: a second building read by the "${b.adapter}" adapter (the first is ${first}); a refusal is the listing site's and the stop is kept for each building, so two buildings on one listing site need that changed first`,
        );
      }
      continue;
    }
    if (b.readFrom) {
      problems.push(
        `${b.id}: readFrom names a listing site (${b.readFrom.name}), which is read only by an adapter that says it is a program, asks once a day and stops when refused; "${b.adapter}" is not one`,
      );
    }
    const given: [string, string][] = [
      ["url", b.url],
      ...(b.readFrom ? [["readFrom.url", b.readFrom.url] as [string, string]] : []),
      ...[...textsIn(b.adapterOptions)].map((text): [string, string] => ["an address in adapterOptions", text]),
    ];
    for (const [field, address] of given) {
      const host = programOnlyHost(address);
      if (host) {
        problems.push(
          `${b.id}: ${field} is on ${host}, which is read only by an adapter that says it is a program, asks once a day and stops when refused; "${b.adapter}" is not one`,
        );
      }
    }
  }
  return problems;
}

/**
 * buildings.json, checked before any request is made: its schema
 * (BuildingsConfigSchema); the reader each building names (readerProblems,
 * above); and the small print it records for each building against what a
 * run can read of it (recordedSmallPrintProblems in ./observed.ts), so a
 * sentence no run could read is refused where it is written, not warned of
 * on every run.
 */
export function loadConfig(root: string): BuildingsConfig {
  const path = join(root, "buildings.json");
  if (!existsSync(path)) {
    throw new Error(`buildings.json not found at ${path} — run from the repo root`);
  }
  const config = BuildingsConfigSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  const problems = [
    ...readerProblems(config.buildings),
    ...config.buildings.flatMap((b) => recordedSmallPrintProblems(b, adapters[b.adapter]?.readsSmallPrint === true)),
  ];
  if (problems.length > 0) throw new Error(`buildings.json: ${problems.join("; ")}`);
  return config;
}

export type ScrapeResult = Omit<BuildingSnapshot, "buildingId">;

/**
 * Keep only what fits the snapshot format. A row an adapter got wrong (a
 * null bed count, a price of 0) must cost that one row — moved to the
 * also-listed list when it can be named — never the whole run: the snapshot
 * is validated before it is written, and a single bad row would otherwise
 * throw away every building's data for the day.
 */
export function sanitizeListings(
  units: readonly unknown[],
  alsoListed: readonly unknown[],
  log: (msg: string) => void,
): { units: UnitListing[]; alsoListed: AlsoListed[] } {
  const goodUnits: UnitListing[] = [];
  const goodAlso: AlsoListed[] = [];
  for (const row of alsoListed) {
    const parsed = AlsoListedSchema.safeParse(row);
    if (parsed.success) goodAlso.push(parsed.data);
    else log(`dropped a malformed also-listed row (${parsed.error.issues[0]?.path.join(".")}: ${parsed.error.issues[0]?.message})`);
  }
  for (const row of units) {
    const parsed = UnitListingSchema.safeParse(row);
    if (parsed.success) {
      goodUnits.push(parsed.data);
      continue;
    }
    const issue = parsed.error.issues[0];
    const why = `${issue?.path.join(".") || "row"}: ${issue?.message ?? "invalid"}`;
    const r = (row ?? {}) as Record<string, unknown>;
    const unitNumber = typeof r["unitNumber"] === "string" && r["unitNumber"] ? r["unitNumber"] : null;
    const floorplanName = typeof r["floorplanName"] === "string" && r["floorplanName"] ? r["floorplanName"] : "Unit";
    log(`unit ${unitNumber ?? floorplanName}: the scraper produced a row that does not fit the format (${why}) — kept in the also-listed list`);
    goodAlso.push({
      unitNumber,
      floorplanName,
      beds: null,
      note: "Listed, but its details could not be read",
    });
  }
  return { units: goodUnits, alsoListed: goodAlso };
}

/**
 * Last line of defence before writing: a building entry that still does not
 * fit the format becomes that building's scrape error, so the others land.
 * What the entry says of whether, and when, its source was asked (`offline`,
 * `askedAt`) is kept: the asks of a reader that asks once are counted from
 * it, and the reading was made, whatever became of what it read.
 */
export function quarantineInvalidBuildings(snapshot: Snapshot): string[] {
  const bad: string[] = [];
  snapshot.buildings = snapshot.buildings.map((b) => {
    const parsed = BuildingSnapshotSchema.safeParse(b);
    if (parsed.success) return b;
    const issue = parsed.error.issues[0];
    bad.push(b.buildingId);
    return {
      buildingId: b.buildingId,
      status: "error" as const,
      error: `the scraper produced data that does not fit the snapshot format (${issue?.path.join(".")}: ${issue?.message})`,
      ...(b.offline === true ? { offline: true as const } : {}),
      ...(typeof b.askedAt === "string" ? { askedAt: b.askedAt } : {}),
      source: { adapter: b.source?.adapter ?? "unknown", fetchedUrl: b.source?.fetchedUrl ?? "" },
      units: [],
    };
  });
  return bad;
}

export async function scrapeOne(
  root: string,
  building: BuildingConfig,
  opts: RefreshOptions,
  /** The adapter to run; tests pass their own. */
  adapter: Adapter = resolveAdapter(building.adapter),
): Promise<ScrapeResult> {
  const fixtureDir = join(root, "scraper", "fixtures", building.id);
  const recorder = opts.capture ? makeRecorder(fixtureDir) : null;
  const alsoListed: AlsoListed[] = [];
  const notices: string[] = [];
  const gaps: string[] = [];
  let observed: Observed | undefined;
  // What was actually requested, so a snapshot says where its numbers came from.
  const requested: string[] = [];
  // A reader that asks once (Adapter.asksOnce) is handed the client that says it is a program and makes one request
  // for each call; every other, the browser-like one, which sends nothing to the hosts kept for the first.
  const baseFetch = opts.fixtures ? makeFixtureFetch(fixtureDir) : adapter.asksOnce ? plainFetch : httpFetch;
  const trackedFetch: typeof fetch = (input, init) => {
    requested.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    return baseFetch(input, init);
  };
  const source = (): BuildingSnapshot["source"] => ({
    adapter: adapter.id,
    // A building read from a listing site names that page in every record: its reader asks for the site's robots.txt
    // first, and a reading can fail before anything is asked for. The count is the real one there, none included.
    fetchedUrl: building.readFrom?.url ?? requested[0] ?? building.url,
    ...(requested.length > 0 || building.readFrom ? { requests: requested.length } : {}),
  });
  // The asks of a reader that asks once are counted from its records (./askOnce.ts), so each says what it was. One
  // read from recorded pages asked no source and is marked so: the rules pass it over, and a run on recorded pages
  // neither lifts a stop nor counts as the day's reading. A live one carries the instant its reading was over (to the
  // second, rounded up: never earlier than it was), which the day's one reading is counted from; the snapshot's own
  // time is that of the run's start, minutes before. Every other building's record is as it always was.
  const asked = (): Pick<BuildingSnapshot, "offline" | "askedAt"> => {
    if (!adapter.asksOnce) return {};
    if (opts.fixtures) return { offline: true };
    return { askedAt: new Date(Math.ceil(Date.now() / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z") };
  };
  const ctx: AdapterContext = {
    fetch: trackedFetch,
    log: (msg) => console.log(`  [${building.id}] ${msg}`),
    ...(recorder ? { record: recorder.record } : {}),
    // Fixture runs are offline — no need to be polite to a directory.
    ...(opts.fixtures ? {} : { pause: sleep }),
    reportAlsoListed: (row) => alsoListed.push(row),
    reportNotice: (text) => {
      if (!notices.includes(text)) notices.push(text);
    },
    reportGap: (text) => {
      if (!gaps.includes(text)) gaps.push(text);
    },
    reportObserved: (facts) => {
      observed = { ...observed, ...facts };
    },
  };
  console.log(`Scraping ${building.name} (${adapter.id})...`);
  try {
    // Recorded pages that are judged by the day they are read on carry their own clock (clock.json in the fixture
    // folder), so that a replay reads them as of that instant however far the calendar has moved on. Read in here: a
    // clock that is there and cannot be read is this building's error, not the run's. A date of its own for each
    // call, so that one a reader changes is not the next one's.
    if (opts.fixtures) {
      const pinned = fixtureClock(fixtureDir);
      if (pinned) ctx.now = () => new Date(pinned.getTime());
    }
    const scraped = await adapter.scrape(building, ctx);
    const clean = sanitizeListings(scraped, alsoListed, ctx.log);
    console.log(
      `  → ${clean.units.length} listings${clean.alsoListed.length ? ` (+${clean.alsoListed.length} listed without a price / bed count)` : ""}`,
    );
    return {
      status: "ok",
      ...asked(),
      source: source(),
      units: clean.units,
      // Always written, even when empty: "this run looked and found none" is
      // what lets the next run say a row without a price is new.
      alsoListed: clean.alsoListed,
      ...(notices.length > 0 ? { notices } : {}),
      ...(gaps.length > 0 ? { gaps } : {}),
      ...(observed ? { observed } : {}),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const blocked = err instanceof SiteBlockedError;
    console.error(`  → ${blocked ? "BLOCKED" : "FAILED"}: ${message}`);
    return {
      status: "error",
      error: message,
      ...(blocked ? { blocked: true } : {}),
      ...asked(),
      source: source(),
      units: [],
    };
  } finally {
    for (const line of recorder?.flush() ?? []) console.warn(`  [${building.id}] WARNING: ${line}`);
  }
}

/**
 * The last successful scrape of each wanted building, looked up in the
 * newest snapshot files. Used only to sanity-check a fresh scrape — nothing
 * is ever copied forward from it.
 */
export function loadPreviousOk(root: string, buildingIds: string[]): Map<string, UnitListing[]> {
  const found = new Map<string, UnitListing[]>();
  const dir = join(root, "data", "snapshots");
  if (!existsSync(dir)) return found;
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .reverse()
    .slice(0, PREVIOUS_LOOKBACK_FILES);
  for (const f of files) {
    if (buildingIds.every((id) => found.has(id))) break;
    // A half-written or empty file must not stop today's scrape.
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(join(dir, f), "utf8"));
    } catch {
      console.warn(`Skipping unreadable snapshot ${f} while looking up the previous run.`);
      continue;
    }
    const parsed = SnapshotSchema.safeParse(raw);
    if (!parsed.success) continue;
    for (const b of parsed.data.buildings) {
      if (b.status === "ok" && buildingIds.includes(b.buildingId) && !found.has(b.buildingId)) {
        found.set(b.buildingId, b.units);
      }
    }
  }
  return found;
}

/** A snapshot's file name, as a run gives it (refresh, below): the time the run started, in UTC and to the second. */
const SNAPSHOT_FILE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.json$/;

/**
 * One building's records in data/snapshots, from the newest file back (by
 * file name), each reduced to what the rules of a reader that asks once
 * read (AskRecord in ./askOnce.ts). One at a time: a file is read when its
 * record is asked for, so the rules read no further back than the record
 * that settles their answer, as a rule the newest.
 *
 * Tolerant of what the snapshot format has held and will hold: each file is
 * parsed as JSON and only this building's entry is looked at, and of that
 * only those fields. The file is never held to the schema as a whole (one
 * building's odd row must not hide another's refusal), and the walk has no
 * end but the oldest file: a file the building is not in is passed over,
 * however many of them there are.
 *
 * Not tolerant of a file that cannot be read. One that is not JSON, is not
 * a snapshot, or holds this building's entry damaged is thrown as an error
 * naming the file: whether the reader was refused, or has asked today, may
 * be what that file says, so the caller takes it for "the record cannot be
 * trusted" and does not ask. A folder that is not there holds no record:
 * the reader has never asked.
 *
 * Only the files a run writes are the record: those named as a run names
 * its snapshot (SNAPSHOT_FILE). The name is a file's place in time, and a
 * person's new reading goes in front of a damaged file by it. A file of
 * any other name has no such place: it would sort in front of every run to
 * come, and hold the reader back for good, whatever was read after it.
 */
export function* askHistory(root: string, buildingId: string): Generator<AskRecord> {
  const dir = join(root, "data", "snapshots");
  if (!existsSync(dir)) return;
  const files = readdirSync(dir)
    .filter((f) => SNAPSHOT_FILE.test(f))
    .sort()
    .reverse();
  for (const f of files) {
    const unreadable = (why: string): Error => new Error(`the snapshot ${f} cannot be read: ${why}`);
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(join(dir, f), "utf8"));
    } catch (err) {
      throw unreadable(err instanceof Error ? err.message : String(err));
    }
    const snap = (typeof raw === "object" && raw !== null ? raw : {}) as { timestamp?: unknown; buildings?: unknown };
    if (!Array.isArray(snap.buildings)) throw unreadable("it is not a snapshot (it lists no buildings)");
    const mine = (snap.buildings as unknown[]).filter((b) => (b as { buildingId?: unknown } | null)?.buildingId === buildingId);
    if (mine.length === 0) continue;
    if (mine.length > 1) throw unreadable(`it holds ${buildingId} ${mine.length} times`);
    const { timestamp } = snap;
    if (typeof timestamp !== "string" || Number.isNaN(instantOf(timestamp))) throw unreadable("its timestamp is not a time");
    const entry = mine[0] as { status?: unknown; blocked?: unknown; notAsked?: unknown; offline?: unknown; askedAt?: unknown; source?: { adapter?: unknown } | null };
    const { status, blocked, offline, askedAt } = entry;
    if (status !== "ok" && status !== "error") throw unreadable(`${buildingId} has no status in it`);
    if (blocked !== undefined && typeof blocked !== "boolean") throw unreadable(`${buildingId}'s "blocked" in it is not yes or no`);
    const adapter = entry.source?.adapter;
    if (typeof adapter !== "string") throw unreadable(`${buildingId}'s record in it does not name its reader`);
    // The one field held to the schema: its own, so that the reasons for not asking are listed in one place.
    const notAsked = BuildingSnapshotSchema.shape.notAsked.safeParse(entry.notAsked);
    if (!notAsked.success || (notAsked.data?.since !== undefined && Number.isNaN(instantOf(notAsked.data.since)))) {
      throw unreadable(`${buildingId}'s "notAsked" in it is not as a run writes it`);
    }
    // What says that no source was asked, and when one was: written one way each, and anything else is not taken for
    // either. A mark read loosely would pass a refusal over, and a time read loosely would count a day from nothing.
    if (offline !== undefined && offline !== true) throw unreadable(`${buildingId}'s "offline" in it is not as a run writes it`);
    if (askedAt !== undefined && Number.isNaN(instantOf(askedAt))) throw unreadable(`${buildingId}'s "askedAt" in it is not a time`);
    yield {
      timestamp,
      status,
      ...(blocked !== undefined ? { blocked } : {}),
      ...(notAsked.data ? { notAsked: notAsked.data } : {}),
      adapter,
      ...(offline === true ? { offline } : {}),
      ...(typeof askedAt === "string" ? { askedAt } : {}),
    };
  }
}

/** "8:20 AM" on Chicago's clock. Put together from its parts, so that the space in it is a plain one on every machine. */
const chicagoClock = new Intl.DateTimeFormat("en-US", { timeZone: CHICAGO_TZ, hour: "numeric", minute: "2-digit", hour12: true });
function chicagoTime(when: string): string {
  const parts = chicagoClock.formatToParts(new Date(when));
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("hour")}:${part("minute")} ${part("dayPeriod")}`;
}

/**
 * The record of a run that did not ask the source of a building whose
 * reader asks once: why, since the run that settles it (none where the
 * record of earlier readings could not be read), and one plain sentence
 * that says so, with the listing site's name and, for a reader that has
 * stopped, how a person asks again. Days as the run's other texts write
 * them ("2026-12-19"), in Chicago. No request was made, so the record says
 * 0, and it lists nothing: not `blocked` (nothing answered no in this run),
 * and no also-listed rows, notices or gaps, which only a reading has.
 *
 * `at` is the instant the day's earlier ask is counted from, where its
 * record gives one (askState in ./askOnce.ts): the sentence names that
 * instant, which on a night when a run starts before midnight and asks
 * after it is of the day after the one the run is dated by.
 *
 * Throws where a reason that has a run to name is handed none, or one whose
 * time cannot be read: the caller takes that for a record it cannot trust.
 */
function notAskedRecord(building: BuildingConfig, adapter: Adapter, why: NotAskedWhy, since?: string, at?: string): ScrapeResult {
  const source = sourceOf(building);
  const day = (when: string | undefined = since): string => {
    if (when === undefined) throw new Error(`no run is named for "${why}"`);
    return chicagoDate(when);
  };
  const nothing = "Nothing was requested in this run.";
  const again = `To ask again, ${askAgainWords(building.id)}.`;
  const sentence: Record<NotAskedWhy, () => string> = {
    refused: () => `${source.Site} refused the tracker on ${day()}; a listing site that has refused is not asked again until a person asks. ${nothing} ${again}`,
    failing: () => `Five readings of ${source.site} in a row had failed by ${day()}; the reader stopped asking until a person asks. ${nothing} ${again}`,
    "asked-today": () => `${source.Site} was already asked on ${day(at ?? since)} at ${chicagoTime((at ?? since)!)}, Chicago time; this reader asks at most once a day. ${nothing}`,
    "history-unreadable": () => `The record of earlier readings could not be read, so ${source.site} was not asked.`,
  };
  return {
    status: "error",
    notAsked: { why, ...(why !== "history-unreadable" && since !== undefined ? { since } : {}) },
    error: sentence[why](),
    source: { adapter: adapter.id, fetchedUrl: source.url, requests: 0 },
    units: [],
  };
}

/**
 * Does this run ask the source of a building whose reader asks once
 * (Adapter.asksOnce in ./adapters/types.ts)? Null where it does; where it
 * does not, the record to write in place of a reading. For live runs only:
 * a --fixtures run asks no site, and its caller does not come here.
 *
 *   - A person who names the building in the run (--buildings) orders a
 *     reading: it is asked, whatever the record says. Where its reader had
 *     stopped, the log says that it is asked again by name, and the run's
 *     notes keep it for the summary.
 *   - Any other run goes by the building's record (askState in
 *     ./askOnce.ts, over askHistory above): not asked where the reader has
 *     stopped, after a refusal or after five readings in a row that failed,
 *     and not where it has already asked that day.
 *   - A record that cannot be read is no proof that the reader may ask: not
 *     asked, and the log warns, naming the file.
 *
 * `now` is the clock as the run reaches this building, not the time the
 * run started, which is the one its snapshot carries: the buildings before
 * this one take minutes, and a day can end in them. Each reading is counted
 * from the instant it was over, which its record carries beside the run's
 * time (`askedAt`, written by scrapeOne), so the day's one reading is one
 * by the clock on both sides: when it was made, and when the next is
 * decided.
 *
 * Nothing in here is thrown to the caller: the buildings after this one
 * are read as before, whatever became of this one's record.
 */
function heldBack(
  root: string,
  building: BuildingConfig,
  adapter: Adapter,
  opts: RefreshOptions,
  now: Date,
  notes: RunNotes | undefined,
): ScrapeResult | null {
  const source = sourceOf(building);
  const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));
  if (opts.buildings !== null && opts.buildings.includes(building.id)) {
    try {
      const stop = stopState(askHistory(root, building.id), adapter.id);
      if (stop) {
        notes?.askedAgain.push(building.id);
        const had = stop.why === "refused" ? `${source.site} refused the tracker on ${chicagoDate(stop.since)}` : `five readings in a row had failed by ${chicagoDate(stop.since)}`;
        console.log(`Asking ${source.site} for ${building.name} again, because this run names the building, although its reader had stopped (${had}).`);
      }
    } catch (err) {
      console.warn(`  [${building.id}] WARNING: the record of earlier readings could not be read (${said(err)}). ${source.Site} is asked all the same, because this run names the building.`);
    }
    return null;
  }
  try {
    const answer = askState(askHistory(root, building.id), adapter.id, now);
    if (answer.ask) return null;
    const record = notAskedRecord(building, adapter, answer.why, answer.since, answer.at);
    if (answer.why === "history-unreadable") console.warn(`  [${building.id}] WARNING: a time in the record of earlier readings could not be read; ${source.site} is not asked in this run.`);
    else console.log(`Not asking ${source.site} for ${building.name} (${adapter.id}): ${record.error}`);
    return record;
  } catch (err) {
    console.warn(`  [${building.id}] WARNING: the record of earlier readings could not be read (${said(err)}); ${source.site} is not asked in this run.`);
    return notAskedRecord(building, adapter, "history-unreadable");
  }
}

/**
 * Units whose quote changed FORM since the previous run — a rent range one
 * time, a different single price the other. Old Town Park's site alternates
 * between two such pricing states for some plans, minutes apart, with no
 * real change behind it.
 */
export function priceFormFlips(prev: UnitListing[] | null, curr: UnitListing[]): string[] {
  if (!prev) return [];
  const before = new Map(prev.map((u) => [listingKey(u), u]));
  const flips: string[] = [];
  for (const u of curr) {
    const was = before.get(listingKey(u));
    if (!was) continue;
    const formChanged = (was.priceMax !== undefined) !== (u.priceMax !== undefined);
    if (formChanged && was.price !== u.price) flips.push(listingLabel(u));
  }
  return flips;
}

/**
 * Two observations of the same page taken a minute apart, when the first
 * showed units flipping pricing form. If the second agrees with the previous
 * run more than the first does, the first caught the site mid-flip: keep the
 * second. If both agree with each other the change is real: keep the later
 * one. A failed second look never replaces a good first one.
 */
export function pickStableObservation(
  prev: UnitListing[] | null,
  first: ScrapeResult,
  second: ScrapeResult,
): { result: ScrapeResult; picked: "first" | "second"; flips: [number, number] } {
  const keepFirst = (): ReturnType<typeof pickStableObservation> => ({
    result: first,
    picked: "first",
    flips: [priceFormFlips(prev, first.units).length, -1],
  });
  if (second.status !== "ok" || second.units.length === 0) return keepFirst();
  // A second look that returned only part of the page has fewer units to
  // flip — it must not win for that. Short of ~the same page, keep the first.
  if (second.units.length < first.units.length * 0.8) return keepFirst();
  // Judge both looks on the units they have in common.
  const inFirst = new Set(first.units.map(listingKey));
  const inSecond = new Set(second.units.map(listingKey));
  const f1 = priceFormFlips(prev, first.units.filter((u) => inSecond.has(listingKey(u)))).length;
  const f2 = priceFormFlips(prev, second.units.filter((u) => inFirst.has(listingKey(u)))).length;
  return f2 <= f1
    ? { result: second, picked: "second", flips: [f1, f2] }
    : { result: first, picked: "first", flips: [f1, f2] };
}

/**
 * A tower whose page lists nothing is fully leased. EVERY tower of a complex
 * listing nothing in the same run is the complex's availability feed being
 * down (2026-10-01: all three Old Town Park pages were empty and back the
 * next day). Record that as a failed scrape — which keeps yesterday's data on
 * the dashboard, flagged — instead of as three sold-out buildings whose
 * units would all be announced as "new" tomorrow. Returns the ids it flagged.
 */
export function flagGroupOutages(
  buildings: BuildingConfig[],
  results: Snapshot["buildings"],
): string[] {
  const groups = new Map<string, BuildingConfig[]>();
  for (const b of buildings) {
    if (!b.group) continue;
    groups.set(b.group, [...(groups.get(b.group) ?? []), b]);
  }
  const flagged: string[] = [];
  for (const [group, members] of groups) {
    if (members.length < 2) continue;
    const entries = members.map((m) => results.find((r) => r.buildingId === m.id));
    // Not judged from a partial run: every tower must have been scraped.
    if (entries.some((e) => e === undefined)) continue;
    const emptyOk = (e: Snapshot["buildings"][number]): boolean =>
      e.status === "ok" && e.units.length === 0 && (e.alsoListed?.length ?? 0) === 0;
    // Down = no tower lists anything, and at least one answered with an empty
    // page (a tower whose request failed outright counts as "nothing" too —
    // a feed outage does not fail every request the same way).
    const down =
      entries.every((e) => e!.status === "error" || emptyOk(e!)) && entries.some((e) => emptyOk(e!));
    if (!down) continue;
    for (const e of entries) {
      if (!e || !emptyOk(e)) continue;
      e.status = "error";
      e.error = `all ${members.length} "${group}" pages listed nothing in the same run — the site's availability feed is probably down (one empty tower alone would be recorded as fully leased)`;
      delete e.notices;
      delete e.gaps;
      delete e.observed;
      flagged.push(e.buildingId);
    }
  }
  return flagged;
}

/**
 * Words as a Markdown code span, shown as they are written: no link,
 * address, picture, tag, emphasis, maths, emoji or mention in them works.
 * Its fence is one backtick more than the longest run of them in the words,
 * and a space pads the words where they start or end with a backtick or a
 * space (Markdown takes one off each end again). Each run of space in them,
 * a line break among them, is one space: after a line break, the words could
 * start a list, a heading or a quotation of their own, and break the span.
 */
function codeSpan(words: string): string {
  const flat = words.replace(/\s+/g, " ");
  let longest = 0;
  for (const run of flat.matchAll(/`+/g)) longest = Math.max(longest, run[0].length);
  const fence = "`".repeat(longest + 1);
  const pad = /^[ `]|[ `]$/.test(flat) ? " " : "";
  return `${fence}${pad}${flat}${pad}${fence}`;
}

/** What the run's summary calls a building the run did not ask (BuildingSnapshot.notAsked), by the reason. */
const NOT_ASKED: Record<NotAskedWhy, string> = {
  refused: "not asked: refused earlier",
  failing: "not asked: its readings kept failing",
  "asked-today": "not asked: already asked today",
  "history-unreadable": "not asked: the record of earlier readings could not be read",
};

/**
 * What one run achieved, for the CI summary page and the workflow's health
 * check. `buildings` is the config the run read (buildings.json): where a
 * site, as read this run, disagrees with it, the summary says so, quoting
 * the site's words and the config's each as code (codeSpan).
 *
 * A building the run did not ask (its reader asks once, and had stopped or
 * had asked that day) is no failure of the run's: it reads "not asked", with
 * the reason, and is counted apart, in the heading and in what is handed to
 * the health check. One that was asked again because a person named it,
 * although its reader had stopped (`notes`, as refresh fills them in), is
 * marked so beside what came of the reading.
 */
export function describeRun(
  snap: Snapshot,
  buildings: readonly Pick<BuildingConfig, "id" | "publishes">[],
  notes: RunNotes = { askedAgain: [] },
): {
  ok: number;
  total: number;
  /** Ids of the buildings that could not be read: asked, and failed or refused. */
  failed: string[];
  /** Ids of the buildings the run did not ask. */
  notAsked: string[];
  markdown: string;
} {
  const okCount = snap.buildings.filter((b) => b.status === "ok").length;
  const unread = snap.buildings.filter((b) => b.status !== "ok");
  const failed = unread.filter((b) => !b.notAsked).map((b) => b.buildingId);
  const notAsked = unread.filter((b) => b.notAsked).map((b) => b.buildingId);
  const cell = (text: string): string =>
    text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim().slice(0, 300);
  // The tracker's own words, as text: each mark that would work in Markdown escaped.
  const asText = (text: string): string => text.replace(/\s+/g, " ").replace(/[\\`*_{}[\]()#+!|<>~]/g, (c) => `\\${c}`);
  const again = (b: Snapshot["buildings"][number]): string =>
    notes.askedAgain.includes(b.buildingId) ? ", asked again by name although its reader had stopped" : "";
  const rows = snap.buildings.map((b) =>
    b.status === "ok"
      ? `| ${b.buildingId} | ok${again(b)} | ${b.units.length} listed${b.alsoListed?.length ? `, ${b.alsoListed.length} without a price` : ""} | ${b.source.requests ?? "?"} |`
      : `| ${b.buildingId} | ${b.notAsked ? NOT_ASKED[b.notAsked.why] : b.blocked ? "refused by the site" : "FAILED"}${again(b)} | ${cell(b.error ?? "unknown error")} | ${b.source.requests ?? "?"} |`,
  );
  // Where a site differs from buildings.json: the warning's words as text, and each sentence it quotes, the site's or
  // the config's, as code, so it shows as written and nothing in it works in the summary. Each quote is held out by
  // its place among them (between two NULs, which nothing escapes) while the words around it are escaped.
  const mismatched = snap.buildings.flatMap((b) => {
    if (b.status !== "ok") return [];
    const quotes: string[] = [];
    const held = (sentence: string): string => `\u0000${quotes.push(sentence) - 1}\u0000`;
    return siteDisagreements(b.observed, buildings.find((c) => c.id === b.buildingId)?.publishes, held).map((text) => {
      const quoted = asText(text).replace(/\u0000(\d+)\u0000/g, (_, i: string) => `“${codeSpan(quotes[Number(i)]!)}”`);
      return `- ${b.buildingId}: ${quoted}`;
    });
  });
  const markdown = [
    `### Scrape ${snap.timestamp}: ${okCount}/${snap.buildings.length} buildings ok${notAsked.length > 0 ? `, ${notAsked.length} not asked` : ""}`,
    "",
    "| Building | Result | Detail | Requests |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
    ...(mismatched.length > 0
      ? [
          "Where a site, as read this run, disagrees with buildings.json (the dashboard goes by buildings.json until it is updated):",
          "",
          ...mismatched,
          "",
        ]
      : []),
    "",
  ].join("\n");
  return { ok: okCount, total: snap.buildings.length, failed, notAsked, markdown };
}

/**
 * One run: every building asked for is read (or, where its reader asks once
 * and this run is not to ask, recorded as not asked), and the snapshot is
 * written. Returns the snapshot's path. `notes`, where one is handed in, is
 * filled with what the run's summary says besides (RunNotes).
 */
export async function refresh(root: string, opts: RefreshOptions, notes?: RunNotes): Promise<string> {
  if (opts.fixtures && opts.capture) {
    throw new Error("--fixtures and --capture are mutually exclusive");
  }
  const config = loadConfig(root);
  const targets = config.buildings.filter(
    (b) => opts.buildings === null || opts.buildings.includes(b.id),
  );
  if (targets.length === 0) throw new Error("No buildings matched --buildings filter");

  const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const snapshot: Snapshot = { schemaVersion: 1, timestamp, buildings: [] };
  // The buildings whose reader asks once (Adapter.asksOnce): each is asked once in this run at most, or not at all.
  const once = new Set(targets.filter((b) => asksOnce(b.adapter)).map((b) => b.id));
  // Looked up for the second look alone, which such a building never gets.
  const previous = opts.fixtures
    ? new Map<string, UnitListing[]>()
    : loadPreviousOk(root, targets.filter((b) => !once.has(b.id)).map((b) => b.id));

  // Towers sharing a group + url + adapter are scraped once and reused —
  // but only in live modes; fixture mode reads per-building fixtures.
  const groupCache = new Map<string, ScrapeResult>();

  for (const building of targets) {
    // Whether to ask at all, for a reader that asks once: decided here, before anything of a scrape is set up (a
    // --capture run would already have made its folder), and in live runs only: a --fixtures run asks no site, and
    // reads the recorded pages whatever the record says (its own record says that it asked none, so no later run
    // takes it for a reading). Not asked: no request, no wait after it, and a record that says so in place of a
    // reading. Decided by the clock as it stands now: the buildings before this one have taken their time.
    if (once.has(building.id) && !opts.fixtures) {
      const held = heldBack(root, building, resolveAdapter(building.adapter), opts, new Date(), notes);
      if (held) {
        snapshot.buildings.push({ buildingId: building.id, ...held });
        continue;
      }
    }
    const cacheKey =
      !opts.fixtures && building.group
        ? `${building.group}:${building.url}:${building.adapter}:${JSON.stringify(building.adapterOptions ?? null)}`
        : null;
    let result = cacheKey ? groupCache.get(cacheKey) : undefined;
    if (!result) {
      result = await scrapeOne(root, building, opts);

      // A page caught between two pricing states gets a second look. Not that of a reader that asks once: it has
      // asked, and whatever it read stands.
      const prevUnits = previous.get(building.id) ?? null;
      const flips = result.status === "ok" && !once.has(building.id) ? priceFormFlips(prevUnits, result.units) : [];
      if (!opts.fixtures && flips.length > 0) {
        console.log(
          `  [${building.id}] ${flips.length} unit(s) switched between a rent range and a single price since the last run (${flips.slice(0, 6).join(", ")}${flips.length > 6 ? ", …" : ""}); this site flips between two pricing states — looking again in ${STABILITY_RECHECK_MS / 1000}s`,
        );
        await sleep(STABILITY_RECHECK_MS);
        const second = await scrapeOne(root, building, opts);
        const pick = pickStableObservation(prevUnits, result, second);
        console.log(
          `  [${building.id}] kept the ${pick.picked} observation (${pick.flips[0]} vs ${pick.flips[1] < 0 ? "failed" : pick.flips[1]} form flips against the last run)`,
        );
        result = pick.result;
      }

      if (cacheKey) groupCache.set(cacheKey, result);
      if (!opts.fixtures && building !== targets[targets.length - 1]) {
        await sleep(POLITE_DELAY_MS);
      }
    } else {
      console.log(`Scraping ${building.name}: reusing group "${building.group}" result`);
    }
    snapshot.buildings.push({ buildingId: building.id, ...result });
  }

  const reportOutage = (ids: string[]): void => {
    if (ids.length > 0) {
      console.error(
        `Every page of a multi-building complex was empty (${ids.join(", ")}) — treating it as a site outage, not a sell-out.`,
      );
    }
  };
  reportOutage(flagGroupOutages(config.buildings, snapshot.buildings));

  // One retry pass for buildings that failed for an ordinary reason (a
  // timeout, a 5xx). A building whose site answered with its bot protection
  // is NOT asked again — it said no; the next scheduled run will ask afresh.
  // Nor is a building whose reader asks once, whatever its record is: one
  // that was asked has had the run's one reading, failed or refused (after
  // a refusal no run asks again until a person does), and one recorded as
  // not asked did not fail: it was not to be asked.
  // Skipped in fixture mode — fixtures are deterministic.
  if (!opts.fixtures) {
    const refused = snapshot.buildings.filter((b) => b.status === "error" && b.blocked && !once.has(b.buildingId));
    if (refused.length > 0) {
      console.log(
        `Not retrying ${refused.map((b) => b.buildingId).join(", ")}: refused by the site's bot protection.`,
      );
    }
    const askedOnce = snapshot.buildings.filter((b) => b.status === "error" && !b.notAsked && once.has(b.buildingId));
    if (askedOnce.length > 0) {
      console.log(
        `Not retrying ${askedOnce.map((b) => b.buildingId).join(", ")}: a reader that asks once is not asked again in the same run, whatever came of its reading.`,
      );
    }
    const failed = snapshot.buildings.filter((b) => b.status === "error" && !b.blocked && !b.notAsked && !once.has(b.buildingId));
    if (failed.length > 0) {
      console.log(`Retrying ${failed.length} failed building(s) after a pause...`);
      await sleep(8_000);
      for (const [i, fail] of failed.entries()) {
        const building = targets.find((b) => b.id === fail.buildingId);
        if (!building) continue;
        const result = await scrapeOne(root, building, opts);
        const idx = snapshot.buildings.findIndex((b) => b.buildingId === fail.buildingId);
        if (idx >= 0) snapshot.buildings[idx] = { buildingId: building.id, ...result };
        if (i < failed.length - 1) await sleep(POLITE_DELAY_MS);
      }
      reportOutage(flagGroupOutages(config.buildings, snapshot.buildings));
    }
  }

  const quarantined = quarantineInvalidBuildings(snapshot);
  if (quarantined.length > 0) {
    console.error(`Recorded as failed (their data did not fit the snapshot format): ${quarantined.join(", ")}`);
  }
  SnapshotSchema.parse(snapshot); // never write an invalid snapshot

  const dir = join(root, "data", "snapshots");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${timestamp.replaceAll(":", "-")}.json`);
  writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`);

  const okCount = snapshot.buildings.filter((b) => b.status === "ok").length;
  const notAskedCount = snapshot.buildings.filter((b) => b.notAsked).length;
  console.log(
    `\nSnapshot written: ${file} (${okCount}/${snapshot.buildings.length} buildings ok${notAskedCount > 0 ? `, ${notAskedCount} not asked` : ""})`,
  );

  if (opts.commit) {
    execFileSync("git", ["add", "data/snapshots"], { cwd: root });
    execFileSync("git", ["commit", "-m", `data: snapshot ${timestamp}`], {
      cwd: root,
      stdio: "inherit",
    });
  }
  return file;
}

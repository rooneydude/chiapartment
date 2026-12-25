import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SnapshotSchema, type Snapshot, type UnitListing } from "../../shared/src/types";
import { adapters } from "../src/adapters/index";
import { rentable } from "../src/adapters/rentable";
import { fixtureClock } from "../src/fixtures";
import { PROGRAM_USER_AGENT } from "../src/http";
import { loadConfig, refresh, type RefreshOptions, type RunNotes } from "../src/run";

/**
 * 1250 LaSalle as this repository's buildings.json has it, read in whole
 * runs by the real Rentable reader (../src/adapters/rentable.ts) through
 * the client a live run hands it: refresh() in a throwaway project.
 * run-asks-once.test.ts holds the runner's policy to, rule by rule, with a
 * stand-in reader. Here it is the promises this building is read on, from
 * the request to the record: one reading a day at most, of the site's
 * robots.txt and then the page, in the tracker's own name; and none after a
 * refusal, or after five readings in a row that failed, until a person
 * names the building.
 *
 * No request is made. Node's fetch is stood in for throughout: Rentable
 * answers with the saved robots.txt and the saved page
 * (scraper/fixtures/1250-lasalle) unless a test has it answer otherwise,
 * and an address no test knows fails the run that asks for it. The run's
 * waits are noted and not kept, and the clock is the test's.
 */

const waited = vi.hoisted(() => [] as number[]);
vi.mock("../src/http", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/http")>();
  // The waits of a live run: the reader's own between its two requests, and the run's after a building.
  const sleep = (ms: number): Promise<void> => {
    waited.push(ms);
    return Promise.resolve();
  };
  return { ...real, sleep };
});

const REPO = join(import.meta.dirname, "..", "..");
const ID = "1250-lasalle";
const SAVED = join(REPO, "scraper", "fixtures", ID);
const ROBOTS = "https://www.rentable.co/robots.txt";
const PAGE = "https://www.rentable.co/chicago-il/1250-lasalle";
const ROBOTS_TXT = readFileSync(join(SAVED, "robots.txt"), "utf8");
const LISTING_HTML = readFileSync(join(SAVED, "listing.html"), "utf8");
/** The building, word for word as buildings.json has it. */
const LASALLE = (JSON.parse(readFileSync(join(REPO, "buildings.json"), "utf8")) as { buildings: { id: string }[] }).buildings.find((b) => b.id === ID)!;
/** A building read from its own site by a reader of the ordinary kind: a stand-in, in the registry for the test. */
const PLAIN = "plain-fake";
const OTHER_PAGE = "https://other.example/floorplans";
const OTHER = { id: "other", name: "The other building", address: "x", lat: 41.9, lon: -87.63, url: "https://other.example/", adapter: PLAIN, geometry: { floors: 10 } };

/** The reader's own wait between robots.txt and the page, and the run's after a building. */
const BETWEEN_REQUESTS = 1000;
const POLITE = 1500;

/** The eleven apartments the saved page offers, with the rent it prints for each ("$2,139+"). */
const OFFERED: [string, number][] = [
  ["0807", 2139],
  ["1005", 1994],
  ["0412", 2393],
  ["1012", 2498],
  ["0604", 2593],
  ["0511", 2633],
  ["0612", 2673],
  ["1712", 2853],
  ["0408", 2568],
  ["1008", 2623],
  ["1713", 4134],
];

const AGAIN = "To ask again, start the “Refresh prices” run by hand with this building named (buildings: 1250-lasalle).";
const NOT_ASKED_AGAIN = "A listing site that has refused is not asked again until a person asks.";

/** 8:20 in the morning in Chicago, on a day of December 2026. The saved page was last updated on the 25th. */
const morning = (day: number): string => `2026-12-${String(day).padStart(2, "0")}T14:20:00Z`;

type Answer = () => Response | Promise<Response>;
const answers = (status: number, body: string, contentType: string): Answer => () => new Response(body, { status, headers: { "content-type": contentType } });
const savedRobots = answers(200, ROBOTS_TXT, "text/plain");
const savedPage = answers(200, LISTING_HTML, "text/html");

let root: string;
/** What Rentable answers for its robots.txt and for the page. */
let site: { robots: Answer; page: Answer };
/** What was handed to Node's fetch in the run under way. */
let sent: { address: string; init: RequestInit | undefined }[];
/** What the run under way said: its log, its warnings and its errors, a line each. */
let said: string[];

type Record_ = Snapshot["buildings"][number];
interface Ran {
  /** The addresses the run asked for, in order. */
  asked: string[];
  /** The run's record of 1250 LaSalle, as the file holds it. */
  record: Record_;
  notes: RunNotes;
  timestamp: string;
}

const config = (...buildings: object[]): void => writeFileSync(join(root, "buildings.json"), JSON.stringify({ schemaVersion: 1, buildings }));

/** One run, started at `now`: live unless told otherwise, of every building unless some are named. */
async function run(now: string, named: string[] | null = null, more: Partial<RefreshOptions> = {}): Promise<Ran> {
  vi.setSystemTime(new Date(now));
  sent = [];
  said = [];
  waited.length = 0;
  const notes: RunNotes = { askedAgain: [] };
  const file = await refresh(root, { fixtures: false, capture: false, commit: false, buildings: named, ...more }, notes);
  // Held to the format as cli.ts holds it before it reports the run, and read as the file holds it.
  SnapshotSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  const raw = JSON.parse(readFileSync(file, "utf8")) as Snapshot;
  return { asked: sent.map((s) => s.address), record: raw.buildings.find((b) => b.buildingId === ID)!, notes, timestamp: raw.timestamp };
}

/** A request's headers as they were handed to Node's fetch, by lower-case name. */
const headers = (init: RequestInit | undefined): Record<string, string> =>
  Object.fromEntries([...new Headers(init?.headers)].map(([name, value]) => [name.toLowerCase(), value]));

/** The record of a run that did not ask: nothing requested, nothing listed, and not a refusal of that run. */
const notAsked = (why: string, since: string, error: string): Record_ =>
  ({ buildingId: ID, status: "error", notAsked: { why, since }, error, source: { adapter: "rentable", fetchedUrl: PAGE, requests: 0 }, units: [] }) as Record_;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "chiapartment-run-rentable-"));
  // The saved pages, for the runs on recorded pages (--fixtures): a copy, so that nothing here can write into the repository's.
  cpSync(SAVED, join(root, "scraper", "fixtures", ID), { recursive: true });
  site = { robots: savedRobots, page: savedPage };
  sent = [];
  said = [];
  waited.length = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...words: unknown[]) => {
      said.push(words.join(" "));
    });
  }
  adapters[PLAIN] = {
    id: PLAIN,
    scrape: async (_building, ctx): Promise<UnitListing[]> => {
      await ctx.fetch(OTHER_PAGE);
      return [{ unitNumber: "101", floorplanName: "A", beds: 1, baths: null, sqft: null, price: 2000, availableDate: null }];
    },
  };
  vi.stubGlobal("fetch", (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const address = input instanceof Request ? input.url : String(input);
    sent.push({ address, init });
    if (address === ROBOTS) return Promise.resolve().then(() => site.robots());
    if (address === PAGE) return Promise.resolve().then(() => site.page());
    if (address === OTHER_PAGE) return Promise.resolve(new Response("<p>a page</p>", { status: 200, headers: { "content-type": "text/html" } }));
    return Promise.reject(new Error(`asked for an address no test knows: ${address}`));
  });
});
afterEach(() => {
  delete adapters[PLAIN];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

describe("1250 LaSalle is read from Rentable by the reader this repository names for it", () => {
  it("names the Rentable reader, which asks once, and has its saved page to rehearse on", () => {
    const building = loadConfig(REPO).buildings.find((b) => b.id === ID)!;
    expect(adapters[building.adapter]).toBe(rentable);
    expect(rentable.asksOnce).toBe(true);
    expect(building.readFrom).toEqual({ name: "Rentable", url: PAGE });
    // The saved pages: the two addresses the reader asks for and no other, and the instant they are read as of.
    expect(readdirSync(SAVED).sort()).toEqual(["clock.json", "listing.html", "manifest.json", "robots.txt"]);
    expect(JSON.parse(readFileSync(join(SAVED, "manifest.json"), "utf8"))).toEqual([
      { match: ROBOTS, file: "robots.txt", contentType: "text/plain" },
      { match: PAGE, file: "listing.html", contentType: "text/html" },
    ]);
    expect(fixtureClock(SAVED)?.toISOString()).toBe("2026-12-25T18:00:00.000Z");
  });

  it("is entered word for word as decided: its own site and the page read, what Rentable publishes for it, and what the dashboard says of the reading", () => {
    // What the dashboard tells its reader of the terms this building is read on.
    const notes = [
      "The building’s own leasing site answers programs with a check for humans, which the tracker never goes around. Its rents are read instead from the building’s listing on Rentable, a listing site.",
      "Rentable prints each apartment’s rent as a starting price (“$2,139+”): the rent for a given move-in date and lease length can be higher. It gives no lease lengths and no monthly charges, and the tracker records no apartment sizes from it; ask the leasing office for those. Apartments it shows as rented are left out.",
      "Rentable’s terms of use do not allow programs to read its pages. The tracker reads this one page by its owner’s decision. By itself it asks at most once a day; it says that it is a program; and it first reads the file in which Rentable tells programs what they may read (robots.txt). If Rentable refuses, or if five readings in a row fail, it stops asking until a person asks again.",
      "Rentable gives no position for an apartment, so each one is drawn as a band round its floor, the side unknown.",
    ];
    // The whole entry, and nothing besides: no group, no options for its reader, no word on whose lowest rent it is.
    expect(LASALLE).toEqual({
      id: ID,
      name: "1250 LaSalle",
      address: "1250 N LaSalle Dr, Chicago, IL 60610",
      lat: 41.90528,
      lon: -87.6335,
      // The building's own leasing site, which is linked and never read; the page read is readFrom's.
      url: "https://www.1250lasalle.com/",
      adapter: "rentable",
      readFrom: { name: "Rentable", url: PAGE },
      geometry: { floors: 18, floorHeightM: 2.6, groundFloorOffsetM: 2.2, osmWayId: 210679443 },
      unitMapping: { scheme: "floor-prefix", stackDigits: 2, stacks: {} },
      neighborhood: "Old Town",
      dataNotes: notes,
      // No lease lengths and no sizes: the sentences on each of its rows go by these.
      publishes: { leaseLength: false, leaseTable: false, moveInDate: true, sqft: false },
    });
    // And so the run loads it.
    const building = loadConfig(REPO).buildings.find((b) => b.id === ID)!;
    expect(building).toMatchObject({
      url: "https://www.1250lasalle.com/",
      neighborhood: "Old Town",
      dataNotes: notes,
      publishes: { leaseLength: false, leaseTable: false, moveInDate: true, sqft: false },
    });
    for (const key of ["group", "adapterOptions", "rentIsLowest", "lowestPossibleSentences"]) expect(LASALLE, key).not.toHaveProperty(key);
  });
});

describe("one reading: two requests, in the tracker's own name", () => {
  it("asks Rentable for its robots.txt and then for the page, and for nothing else, as a program; the building beside it is asked for as before", async () => {
    config(LASALLE, OTHER);
    const ran = await run(morning(26));

    expect(ran.asked).toEqual([ROBOTS, PAGE, OTHER_PAGE]);
    // One second between the reader's two requests, and the run's own wait after the building: nothing was tried twice.
    expect(waited).toEqual([BETWEEN_REQUESTS, POLITE]);
    for (const s of sent.slice(0, 2)) {
      const h = headers(s.init);
      expect(h["user-agent"], s.address).toBe(PROGRAM_USER_AGENT);
      // Nothing of a browser in any header and no Cookie: the tracker's name and what it will take, and no more.
      // A redirect is handed back, not followed.
      expect(JSON.stringify(h), s.address).not.toMatch(/Mozilla|Chrome|AppleWebKit|Safari/i);
      expect(h, s.address).not.toHaveProperty("cookie");
      expect(Object.keys(h).sort(), s.address).toEqual(["accept", "user-agent"]);
      expect(s.init?.redirect, s.address).toBe("manual");
    }
    expect(headers(sent[2]!.init)["user-agent"]).toMatch(/^Mozilla\/5\.0 .*Chrome\//);

    // The record: read, when, from which page, with how many requests; every rent a starting price, and no size.
    const { units, ...rest } = ran.record;
    expect(rest).toEqual({
      buildingId: ID,
      status: "ok",
      askedAt: morning(26),
      source: { adapter: "rentable", fetchedUrl: PAGE, requests: 2 },
      alsoListed: [],
    });
    expect(units.map((u) => [u.unitNumber, u.price])).toEqual(OFFERED);
    expect(units.every((u) => u.priceFrom === true && u.priceMax === undefined && u.sqft === null)).toBe(true);
  });

  it("asks once a day: a second run on the same day in Chicago requests nothing and records that; the next morning's asks again", async () => {
    config(LASALLE);
    const first = await run(morning(26));
    expect(first.asked).toEqual([ROBOTS, PAGE]);
    expect(first.record.status).toBe("ok");

    // 5:05 in the afternoon of the same day.
    const second = await run("2026-12-26T23:05:00Z");
    expect(second.asked).toEqual([]);
    expect(waited).toEqual([]);
    expect(second.record).toEqual(
      notAsked("asked-today", first.timestamp, "Rentable was already asked on 2026-12-26 at 8:20 AM, Chicago time; this reader asks at most once a day. Nothing was requested in this run."),
    );
    expect(said).toContain(`Not asking Rentable for 1250 LaSalle (rentable): ${second.record.error}`);

    // A reading that failed is the day's reading all the same.
    site.page = answers(503, "Service Unavailable", "text/html");
    const third = await run(morning(27));
    expect(third.asked).toEqual([ROBOTS, PAGE]);
    expect(third.record).toMatchObject({ status: "error", error: "Rentable's listing page could not be read (HTTP 503)", askedAt: morning(27) });
    expect(said).toContain("Not retrying 1250-lasalle: a reader that asks once is not asked again in the same run, whatever came of its reading.");
    site.page = savedPage;
    const fourth = await run("2026-12-27T20:00:00Z");
    expect(fourth.asked).toEqual([]);
    expect(fourth.record.notAsked).toEqual({ why: "asked-today", since: third.timestamp });

    const nextMorning = await run(morning(28));
    expect(nextMorning.asked).toEqual([ROBOTS, PAGE]);
    expect(nextMorning.record.status).toBe("ok");
  });
});

describe("a refusal stops the reader until a person names the building", () => {
  it("HTTP 403 for the page: recorded as a refusal, and no run asks after it, on recorded pages or live, until one names the building", async () => {
    config(LASALLE);
    site.page = answers(403, "Forbidden", "text/html");
    const refused = await run(morning(26));
    // The one reading, and no second try in the run.
    expect(refused.asked).toEqual([ROBOTS, PAGE]);
    expect(refused.record).toEqual({
      buildingId: ID,
      status: "error",
      error: `Rentable refused the tracker's request for the listing page (HTTP 403, text/html, 9 bytes). ${NOT_ASKED_AGAIN}`,
      blocked: true,
      askedAt: morning(26),
      source: { adapter: "rentable", fetchedUrl: PAGE, requests: 2 },
      units: [],
    });
    expect(said.join("\n")).not.toContain("next scheduled run will ask again");

    // From here Rentable would answer. It is not asked: not the next day, not the day after.
    site.page = savedPage;
    const sentence = `Rentable refused the tracker on 2026-12-26; a listing site that has refused is not asked again until a person asks. Nothing was requested in this run. ${AGAIN}`;
    for (const day of [27, 28]) {
      const later = await run(morning(day));
      expect(later.asked, String(day)).toEqual([]);
      expect(later.record, String(day)).toEqual(notAsked("refused", refused.timestamp, sentence));
    }

    // A rehearsal on the saved pages runs the reader and asks no site; it does not lift the stop.
    const rehearsal = await run("2026-12-28T18:00:00Z", null, { fixtures: true });
    expect(rehearsal.asked).toEqual([]);
    expect(rehearsal.record).toMatchObject({ status: "ok", offline: true, source: { adapter: "rentable", fetchedUrl: PAGE, requests: 2 } });
    expect(rehearsal.record.askedAt).toBeUndefined();
    expect(rehearsal.record.units.map((u) => [u.unitNumber, u.price])).toEqual(OFFERED);
    const after = await run(morning(29));
    expect(after.asked).toEqual([]);
    expect(after.record).toEqual(notAsked("refused", refused.timestamp, sentence));

    // A run that names another building leaves it alone; one that names it asks again, and says so.
    config(LASALLE, OTHER);
    const other = await run("2026-12-29T15:00:00Z", ["other"]);
    expect(other.asked).toEqual([OTHER_PAGE]);
    expect(other.record).toBeUndefined();
    const named = await run("2026-12-29T16:00:00Z", [ID]);
    expect(named.asked).toEqual([ROBOTS, PAGE]);
    expect(named.notes.askedAgain).toEqual([ID]);
    expect(said).toContain("Asking Rentable for 1250 LaSalle again, because this run names the building, although its reader had stopped (Rentable refused the tracker on 2026-12-26).");
    // Read this time (the page is four days old by now, which its record says): the reader asks again from the next day.
    expect(named.record).toMatchObject({
      status: "ok",
      askedAt: "2026-12-29T16:00:00Z",
      gaps: ["Rentable last updated this listing on 2026-12-25, 4 days before this reading: the rents shown may no longer be the ones it offers."],
    });
    const nextDay = await run(morning(30));
    expect(nextDay.asked).toEqual([ROBOTS, PAGE, OTHER_PAGE]);
    expect(nextDay.record.status).toBe("ok");
  });

  it("a named reading that fails, or is refused again, leaves the reader stopped", async () => {
    config(LASALLE);
    site.page = answers(403, "Forbidden", "text/html");
    const refused = await run(morning(26));

    // Named, and the page cannot be read: an ordinary failure, which lifts nothing.
    site.page = answers(503, "Service Unavailable", "text/html");
    const failedAgain = await run(morning(27), [ID]);
    expect(failedAgain.asked).toEqual([ROBOTS, PAGE]);
    expect(failedAgain.record).toMatchObject({ status: "error", error: "Rentable's listing page could not be read (HTTP 503)" });
    expect(failedAgain.record.blocked).toBeUndefined();
    site.page = savedPage;
    const later = await run(morning(28));
    expect(later.asked).toEqual([]);
    expect(later.record.notAsked).toEqual({ why: "refused", since: refused.timestamp });

    // Named again, and refused again: stopped since that refusal, the newest.
    site.page = answers(403, "Forbidden", "text/html");
    const refusedAgain = await run(morning(29), [ID]);
    expect(refusedAgain.asked).toEqual([ROBOTS, PAGE]);
    expect(refusedAgain.record).toMatchObject({ status: "error", blocked: true });
    site.page = savedPage;
    const after = await run(morning(30));
    expect(after.asked).toEqual([]);
    expect(after.record.notAsked).toEqual({ why: "refused", since: refusedAgain.timestamp });
  });

  it("a check for humans sent with HTTP 503, not 403: a refusal all the same, for the page and for robots.txt, and no run asks after it", async () => {
    const check = "<!doctype html><html><head><title>Just a moment...</title></head><body>Verifying you are human. This may take a few seconds.</body></html>";
    config(LASALLE);
    site.page = answers(503, check, "text/html; charset=UTF-8");
    const refused = await run(morning(26));
    expect(refused.asked).toEqual([ROBOTS, PAGE]);
    expect(refused.record).toEqual({
      buildingId: ID,
      status: "error",
      error: `Rentable refused the tracker's request for the listing page (HTTP 503, text/html; charset=UTF-8, ${check.length} bytes, title "Just a moment..."). ${NOT_ASKED_AGAIN}`,
      blocked: true,
      askedAt: morning(26),
      source: { adapter: "rentable", fetchedUrl: PAGE, requests: 2 },
      units: [],
    });
    // From here Rentable would answer. It is not asked again by the days' runs.
    site.page = savedPage;
    for (const day of [27, 28]) {
      const later = await run(morning(day));
      expect(later.asked, String(day)).toEqual([]);
      expect(later.record.notAsked, String(day)).toEqual({ why: "refused", since: refused.timestamp });
    }

    // Named by a person, it is asked; this time the check stands in for robots.txt, and the page is not asked for.
    site.robots = answers(503, check, "text/html; charset=UTF-8");
    const again = await run(morning(29), [ID]);
    expect(again.asked).toEqual([ROBOTS]);
    expect(again.record).toMatchObject({
      status: "error",
      error: `Rentable refused the tracker's request for its robots.txt (HTTP 503, text/html; charset=UTF-8, ${check.length} bytes, title "Just a moment..."). ${NOT_ASKED_AGAIN}`,
      blocked: true,
      source: { requests: 1 },
    });
    site.robots = savedRobots;
    const after = await run(morning(30));
    expect(after.asked).toEqual([]);
    expect(after.record.notAsked).toEqual({ why: "refused", since: again.timestamp });
  });

  it("a robots.txt that asks programs to keep out of the page: the page is never asked for, and the reader stops the same way", async () => {
    config(LASALLE);
    site.robots = answers(200, "User-agent: *\nDisallow: /chicago-il/\n", "text/plain");
    const kept = await run(morning(26));
    expect(kept.asked).toEqual([ROBOTS]);
    expect(waited).toEqual([]);
    expect(kept.record).toEqual({
      buildingId: ID,
      status: "error",
      error: `Rentable's robots.txt asks programs not to read /chicago-il/1250-lasalle. ${NOT_ASKED_AGAIN}`,
      blocked: true,
      askedAt: morning(26),
      source: { adapter: "rentable", fetchedUrl: PAGE, requests: 1 },
      units: [],
    });

    // The file allows the page again. No run asks for either until a person names the building.
    site.robots = savedRobots;
    const later = await run(morning(27));
    expect(later.asked).toEqual([]);
    expect(later.record).toEqual(
      notAsked(
        "refused",
        kept.timestamp,
        `Rentable refused the tracker on 2026-12-26; a listing site that has refused is not asked again until a person asks. Nothing was requested in this run. ${AGAIN}`,
      ),
    );
    const named = await run(morning(28), [ID]);
    expect(named.asked).toEqual([ROBOTS, PAGE]);
    expect(named.record.status).toBe("ok");

    // A rule for the tracker by its own name is kept as well, whatever the file allows programs in general.
    site.robots = answers(200, "User-agent: apartment-price-tracker\nDisallow: /\n\nUser-agent: *\nAllow: /\n", "text/plain");
    const byName = await run(morning(29));
    expect(byName.asked).toEqual([ROBOTS]);
    expect(byName.record).toMatchObject({ status: "error", blocked: true, source: { requests: 1 } });
  });
});

describe("five readings in a row that fail stop the reader", () => {
  it("whatever the reason each failed for: one reading a day for five days, then none until a person names the building", async () => {
    config(LASALLE);
    const stale = LISTING_HTML.replace('"dateModified": "2026-12-25"', '"dateModified": "2026-11-30"');
    expect(stale).not.toBe(LISTING_HTML);
    // What Rentable does on each of the five days, what the reader asks for, and what the record says of it.
    const days: { day: number; robots?: Answer; page?: Answer; asks: string[]; error: string }[] = [
      { day: 26, page: answers(503, "Service Unavailable", "text/html"), asks: [ROBOTS, PAGE], error: "Rentable's listing page could not be read (HTTP 503)" },
      { day: 27, robots: answers(500, "Internal Server Error", "text/html"), asks: [ROBOTS], error: "Rentable's robots.txt could not be read (HTTP 500); the listing page was not requested" },
      { day: 28, page: () => Promise.reject(new TypeError("fetch failed")), asks: [ROBOTS, PAGE], error: "Rentable's listing page could not be fetched (fetch failed)" },
      {
        day: 29,
        page: answers(200, "<html><head><title>Maintenance</title></head><body>Back soon.</body></html>", "text/html"),
        asks: [ROBOTS, PAGE],
        error: 'Rentable answered the request for the listing page with something that is not its listing page (HTTP 200, text/html, 75 bytes, title "Maintenance")',
      },
      { day: 30, page: answers(200, stale, "text/html"), asks: [ROBOTS, PAGE], error: "Rentable last updated this listing on 2026-11-30, 30 days before this reading: too old to be taken as today's prices" },
    ];
    let fifth = "";
    for (const { day, robots, page, asks, error } of days) {
      site = { robots: robots ?? savedRobots, page: page ?? savedPage };
      const ran = await run(morning(day));
      // Asked, once, and not again in the run; an ordinary failure, not a refusal.
      expect(ran.asked, String(day)).toEqual(asks);
      expect(ran.record, String(day)).toEqual({
        buildingId: ID,
        status: "error",
        error,
        askedAt: morning(day),
        source: { adapter: "rentable", fetchedUrl: PAGE, requests: asks.length },
        units: [],
      });
      fifth = ran.timestamp;
    }

    // Rentable is well again. The reader has stopped: nothing is asked on the sixth day, or the seventh.
    site = { robots: savedRobots, page: savedPage };
    const sentence = `Five readings of Rentable in a row had failed by 2026-12-30; the reader stopped asking until a person asks. Nothing was requested in this run. ${AGAIN}`;
    const sixth = await run(morning(31));
    expect(sixth.asked).toEqual([]);
    expect(sixth.record).toEqual(notAsked("failing", fifth, sentence));
    const seventh = await run("2027-01-01T14:20:00Z");
    expect(seventh.asked).toEqual([]);
    expect(seventh.record).toEqual(notAsked("failing", fifth, sentence));

    // A person names the building: it is asked, and reads.
    const named = await run("2027-01-01T16:00:00Z", [ID]);
    expect(named.asked).toEqual([ROBOTS, PAGE]);
    expect(named.notes.askedAgain).toEqual([ID]);
    expect(said).toContain("Asking Rentable for 1250 LaSalle again, because this run names the building, although its reader had stopped (five readings in a row had failed by 2026-12-30).");
    expect(named.record.status).toBe("ok");
  });

  it("four failed readings do not: the fifth day's run asks, and a reading that succeeds starts the count again", async () => {
    config(LASALLE);
    site.page = answers(503, "Service Unavailable", "text/html");
    for (const day of [26, 27, 28, 29]) expect((await run(morning(day))).asked, String(day)).toEqual([ROBOTS, PAGE]);
    site.page = savedPage;
    const fifth = await run(morning(30));
    expect(fifth.asked).toEqual([ROBOTS, PAGE]);
    expect(fifth.record.status).toBe("ok");
    site.page = answers(503, "Service Unavailable", "text/html");
    expect((await run(morning(31))).asked).toEqual([ROBOTS, PAGE]);
    for (const day of [1, 2, 3, 4]) expect((await run(`2027-01-0${day}T14:20:00Z`)).asked, `January ${day}`).toEqual([ROBOTS, PAGE]);
    const stopped = await run("2027-01-05T14:20:00Z");
    expect(stopped.asked).toEqual([]);
    expect(stopped.record.notAsked).toEqual({ why: "failing", since: "2027-01-04T14:20:00Z" });
  });
});

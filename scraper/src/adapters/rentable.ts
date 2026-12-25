import * as cheerio from "cheerio";
import { distanceM } from "../../../shared/src/geo";
import { parseAvailableDate } from "../../../shared/src/parse";
import { chicagoDate, daysBetween, isIsoDay } from "../../../shared/src/time";
import type { AlsoListed, BuildingConfig, UnitListing } from "../../../shared/src/types";
import { PROGRAM_TOKEN, PROGRAM_USER_AGENT } from "../http";
import { MAX_SANE_RENT, MIN_SANE_RENT } from "../normalize";
import { robotsAllows } from "../robots";
import { describeResponse, looksLikeChallenge } from "./guard";
import { SiteBlockedError, type Adapter, type AdapterContext } from "./types";

/**
 * 1250 LaSalle, read from the building's listing on Rentable, a listing
 * site: https://www.rentable.co/chicago-il/1250-lasalle (the building's
 * `readFrom.url` in buildings.json).
 *
 * Why a listing site, and on what terms. The building's own leasing site
 * answers programs with a check for humans, which the tracker never goes
 * around. By the owner's decision of 25 Dec 2026 its rents are read from
 * this one public page instead, although Rentable's terms of use for
 * renters do not allow programs to read its pages. Rentable's robots.txt
 * allows the page. The decision rests on five promises (one reading a day
 * at most; the reader says it is a program; it stops when refused; what it
 * reads is called Rentable's starting prices; no apartment sizes). What
 * the reader itself keeps of them:
 *   - Two requests a reading, in this order and no other: the site's
 *     robots.txt, then the page. Neither is asked for twice, no redirect
 *     is followed, and no other address on the site is ever asked for.
 *     Above all not /properties/<id>/listing-details, the data the page's
 *     own script loads: robots.txt disallows it.
 *   - The tracker's own name. Both requests carry it (PROGRAM_USER_AGENT in
 *     ../http.ts; the client a live run hands this reader sets it too, and
 *     nothing here sends a browser's), and the page is asked for only
 *     where robots.txt allows it to a program of that name and to programs
 *     in general.
 *   - A refusal is reported as a refusal (SiteBlockedError): HTTP 401, 403
 *     or 429 to either request, a check for humans in place of the file or
 *     of the page with whatever status it comes, or a robots.txt that asks
 *     programs not to read the page. After a refusal of robots.txt, or any
 *     other answer to it than the file or "there is none", the page is not
 *     asked for.
 *   - Starting prices are recorded as printed. Rentable prints each rent
 *     as "$2,139+": that row carries `priceFrom`. Never the top of a
 *     range, and a range in a row's price fails the reading.
 *   - No sizes. `sqft` is null in every row, also where the page prints a
 *     size (a floor-plan group's, on other buildings' pages), which is
 *     said as a gap and not recorded.
 *
 * What the reader does not decide is whether it is called at all. The
 * runner does (refresh in ../run.ts, by the rules of ../askOnce.ts, for an
 * adapter that says `asksOnce`): a run calls it once a day at most, and not
 * at all once Rentable has refused it or five of its readings in a row
 * have failed, until a person names the building in a refresh. Whenever
 * this reader is called it asks: nothing here looks at the day, at earlier
 * runs or at the run's mode.
 *
 * The page (server-rendered AMP, as served on 25 Dec 2026; the bullet in a
 * group's title is U+2022, written \u2022 here):
 *
 *   <meta name="robots" content="index">       a listing Rentable no longer
 *   <link rel="canonical" href="(the page)">   maintains says "noindex" and has no canonical link
 *   <meta property="og:site_name" content="Rentable" />
 *   <script type="application/ld+json">  {"@type":"ItemPage", "dateModified":"2026-12-25",
 *       "about": {"offers": {"lowPrice":1994, "offerCount":11}},
 *       "mainEntity": [{"geo": {"latitude":"41.9051919", "longitude":"-87.633348"}}]}
 *       (two more such blocks follow it, FAQPage and ImageGallery)
 *   <h1>1250 LaSalle</h1>
 *   <amp-selector role="tablist">
 *     <div role="tab">1 beds (8)</div>
 *     <div role="tabpanel">
 *       <section class="floor-plan-group-item">
 *         .floor-plan-title          "1 Bed \u2022 1 Bath"
 *         .floor-plan-info-row       "$2,393 - $3,137", "Size: N/A" (elsewhere "443 ft2")
 *         .floor-plan-availability   "8 Available"
 *         .floor-plan-table-unit-row, three .floor-plan-table-unit-col cells and a "View" button:
 *           "Unit 0412" | "$2,393+" | "Available Now", "Available Jan 21<sup>st</sup>, 2027" or "Rented"
 *   <div class="amenity-row"><span>Last Updated:</span> Updated 1 hour ago</div>
 *
 * The page is held to itself, and what does not hold fails the reading
 * (a plain error, "the page changed"), never a shorter list:
 *   - It is a maintained listing: its canonical link is the address asked
 *     for, and it is not marked "noindex".
 *   - It is this building's: the position in its "ItemPage" data lies
 *     within 250 m of the building's (the canonical link and the name only
 *     repeat what was asked for). That block is found by its type, not by
 *     its place; a block that is not JSON is passed over.
 *   - It is today's: Rentable dates its last update of the listing
 *     (dateModified; failing that, the "Last Updated" line gives the least
 *     age). Over 14 days old it is not read; over 2 days, read and said.
 *     Both limits rest on one day's page, and the log line of each reading
 *     gives the day, to set them better by.
 *   - Rows are read only inside the one floor-plan list, group by group.
 *     Nothing else on the page is a rent: not the nearby listings, not the
 *     ranges in the heading and the group titles.
 *   - A row is rented (left out, though it still prints a price) or
 *     offered, "Available Now" or from a date; an offered row names its
 *     unit as "Unit 0412". Each tab's count and each group's "N Available"
 *     must fit the rows under it, and a unit offered in two rows that
 *     differ fails the reading.
 *   - An offered row whose price is words ("$Ask"), or no believable rent,
 *     is listed without a price (ctx.reportAlsoListed).
 *
 * The saved page (scraper/fixtures/1250-lasalle) is a trimmed copy, and it
 * is renewed by hand. This reader never calls ctx.record: the page is not
 * kept whole in the repository, and a --capture run leaves that folder as
 * it is. To renew it, a person saves the page and robots.txt, trims the
 * page to the parts read here (the head's title, canonical link and
 * "ItemPage" block, the heading, the floor-plan list, the "Additional
 * Details" lines), and sets clock.json to the instant it was saved: a
 * --fixtures run reads the page as of that instant (fixtureClock in
 * ../fixtures.ts), so the copy does not turn too old as the calendar moves
 * on.
 */

/** The listing site, as this reader's words name it. */
const SITE = "Rentable";
const ROBOTS_URL = "https://www.rentable.co/robots.txt";
/** A listing's address there: a place and a name, and nothing after them (no third part, no query). */
const LISTING_URL = /^https:\/\/www\.rentable\.co\/[a-z0-9-]+\/[a-z0-9-]+$/;
/** How far the position the page gives may lie from the building's. */
const MAX_DISTANCE_M = 250;
/** A listing last updated more days ago than this is not taken as today's prices. */
const MAX_AGE_DAYS = 14;
/** One last updated more days ago than this is read, and the building's page says how old it is. */
const SAID_AGE_DAYS = 2;
/** What every refusal ends with. True of this reader: no run asks again by itself (../askOnce.ts). */
const NOT_ASKED_AGAIN = "A listing site that has refused is not asked again until a person asks.";

const refusal = (of: "its robots.txt" | "the listing page", came: string): SiteBlockedError =>
  new SiteBlockedError(`${SITE} refused the tracker's request for ${of} (${came}). ${NOT_ASKED_AGAIN}`);
const clip = (text: string, max = 60): string => (text.length <= max ? text : `${text.slice(0, max)}…`);
/** The page is not as this reader knows it. */
const changed = (what: string): Error => new Error(`${what} — ${SITE}'s page may have changed`);
/** An error in a few words, with what lay behind it where it says (Node's fetch says only "fetch failed" itself). */
const said = (err: unknown): string => {
  if (!(err instanceof Error)) return String(err);
  return clip(err.cause instanceof Error && err.cause.message !== "" ? `${err.message}: ${err.cause.message}` : err.message, 200);
};
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const days = (n: number): string => (n === 1 ? "1 day" : `${n} days`);
/** "0807", "0807 and 1005", "0807, 1005 and 0412"; of more than six the first six "and 5 more". */
const inWords = (names: readonly string[]): string => {
  const shown = names.length > 6 ? [...names.slice(0, 6), `${names.length - 6} more`] : names;
  return shown.length <= 1 ? (shown[0] ?? "") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)!}`;
};

/**
 * An element's words as .text() gives them, each run of space one space.
 * Not spacedText (../normalize.ts): that parts "21" from the "st" the page
 * raises after it, and the year printed after them would then be guessed.
 */
const words = (el: { text(): string }): string => el.text().replace(/\s+/g, " ").trim();

interface Answer {
  status: number;
  contentType: string | null;
  body: string;
  /** Where a redirect points, when the answer is one. */
  location: string | null;
  redirect: boolean;
}

/**
 * One request, and what came back. No redirect is followed, and the request
 * says whose it is, whatever client this reader is handed. A request that
 * fails outright (no answer at all) is an ordinary error, not a refusal.
 */
async function ask(ctx: AdapterContext, url: string, what: string, after = ""): Promise<Answer> {
  try {
    const res = await ctx.fetch(url, { redirect: "manual", headers: { "User-Agent": PROGRAM_USER_AGENT } });
    return {
      status: res.status,
      contentType: res.headers.get("content-type"),
      body: await res.text(),
      location: res.headers.get("location"),
      redirect: (res.status >= 300 && res.status < 400) || res.type === "opaqueredirect",
    };
  } catch (err) {
    if (err instanceof SiteBlockedError) throw err;
    throw new Error(`${what} could not be fetched (${said(err)})${after}`);
  }
}

const redirects = (url: string, to: string | null): string => `${url} redirects to ${to ? clip(to, 120) : "an address it does not give"} — not followed`;

/** A line of a robots.txt: a body that holds one is the file, whatever else it says. */
const ROBOTS_LINE = /^[ \t]*(?:user-agent|allow|disallow|sitemap|crawl-delay)[ \t]*:/im;

/**
 * The first request: the file in which Rentable tells programs what they
 * may read. Returns where the page may be asked for: the file allows it, to
 * the tracker by name and to programs in general, or there is no file (404,
 * 410: no rules). Everything else throws, and the page is not asked for: a
 * refusal (401, 403, 429; a check for humans in the file's place, with
 * whatever status it comes; the file asking programs to keep out of the
 * page) as a refusal, the rest as an ordinary error. An answer that is not
 * the file is never read for rules: a page holds none, and would pass for
 * "everything is allowed".
 */
async function readRobots(ctx: AdapterContext, path: string): Promise<void> {
  const notAsked = "; the listing page was not requested";
  const answer = await ask(ctx, ROBOTS_URL, `${SITE}'s robots.txt`, notAsked);
  const { status, body } = answer;
  const came = describeResponse(status, answer.contentType, body);
  if (status === 401 || status === 403 || status === 429) throw refusal("its robots.txt", came);
  // The file is plain text that does not begin as a page does: with the lines of a robots.txt, whatever words its
  // paths hold, or with none of them and nothing of a check for humans either (an empty file asks nothing). No
  // other answer is read for rules, whatever it is labelled and whatever lines it holds.
  const plain = /^text\/plain\s*(?:;|$)/i.test((answer.contentType ?? "").trim());
  const theFile = status === 200 && plain && !/^\s*</.test(body) && (ROBOTS_LINE.test(body) || !looksLikeChallenge(body));
  // A check for humans in the file's place is a refusal with whatever status it comes (sites send one with 503 or
  // 202 as well), "not found" and a redirect included: the reader does not go on past one.
  if (!theFile && looksLikeChallenge(body)) throw refusal("its robots.txt", came);
  if (status === 404 || status === 410) return;
  if (answer.redirect) throw new Error(`${redirects(ROBOTS_URL, answer.location)}${notAsked}`);
  if (status !== 200) throw new Error(`${SITE}'s robots.txt could not be read (HTTP ${status})${notAsked}`);
  if (!theFile) throw new Error(`${SITE} answered the request for its robots.txt with something that is not that file (${came})${notAsked}`);
  if (!(robotsAllows(body, PROGRAM_TOKEN, path) && robotsAllows(body, "*", path))) {
    throw new SiteBlockedError(`${SITE}'s robots.txt asks programs not to read ${path}. ${NOT_ASKED_AGAIN}`);
  }
}

/**
 * Is this Rentable's listing page, by its own marks: the site's name in its
 * head, or the floor-plan markup? Such a page is never taken for a refusal,
 * whatever words it contains (the real one loads a script named
 * "amp-recaptcha-input").
 */
function isListingPage($: cheerio.CheerioAPI): boolean {
  const named = $("meta").toArray().some((el) => {
    const key = ($(el).attr("property") ?? $(el).attr("name") ?? "").trim().toLowerCase();
    return key === "og:site_name" && ($(el).attr("content") ?? "").trim().toLowerCase() === SITE.toLowerCase();
  });
  return named || $("section.floor-plan-group-item, .floor-plan-table-unit-row, .floor-plans-accordion").length > 0;
}

/** The page's "ItemPage" blocks of data (JSON-LD), found by their type wherever they stand. A block that is not JSON is passed over, and said. */
function itemPages($: cheerio.CheerioAPI, remarks: string[]): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  let unread = 0;
  for (const el of $("script[type]").toArray()) {
    if (($(el).attr("type") ?? "").trim().toLowerCase() !== "application/ld+json") continue;
    let data: unknown;
    try {
      data = JSON.parse($(el).text());
    } catch {
      unread++;
      continue;
    }
    for (const block of Array.isArray(data) ? data : [data]) {
      if (!isRecord(block)) continue;
      const type = block["@type"];
      if (type === "ItemPage" || (Array.isArray(type) && type.includes("ItemPage"))) found.push(block);
    }
  }
  if (unread > 0) remarks.push(`${unread === 1 ? "1 block" : `${unread} blocks`} of the page's data (JSON-LD) could not be read as JSON and ${unread === 1 ? "was" : "were"} passed over`);
  return found;
}

/** A number of the page's data, printed as a number or as a string of one (a latitude is: "41.9051919"). */
function numberOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return typeof value === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(value) ? Number.parseFloat(value) : null;
}

/** Where the listing is, by its data: mainEntity[0].geo. */
function positionOf(item: Record<string, unknown>): { lat: number; lon: number } | null {
  const main = item["mainEntity"];
  const entity: unknown = Array.isArray(main) ? main[0] : main;
  const geo = isRecord(entity) ? entity["geo"] : undefined;
  if (!isRecord(geo)) return null;
  const lat = numberOf(geo["latitude"]);
  const lon = numberOf(geo["longitude"]);
  return lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180 ? null : { lat, lon };
}

/** When Rentable last updated the listing, as the page says it. */
interface Updated {
  /** The day it dates its last update (dateModified), or null where the page gives only the line below. */
  day: string | null;
  /** The page's "Last Updated" line ("Updated 3 days ago"), where the age was read from it. */
  line: string | null;
  /** Whole days from that update to the day of the reading; from the line, the least it can mean. */
  ageDays: number;
}

/** How many days each unit of the "Last Updated" line stands for at the least. */
const UNIT_DAYS: Record<string, number> = { second: 0, minute: 1 / 1440, hour: 1 / 24, day: 1, week: 7, month: 28, year: 365 };

/**
 * The day Rentable last updated the listing: the dateModified of the page's
 * own data. Where that is missing, the least age the "Last Updated" line
 * allows ("Updated 3 days ago": three; "over 1 month ago": 28; "almost 2
 * years ago": a year and nine months, from where such lines say "almost",
 * and never a whole unit less, which would read "almost 1 year" as today).
 * Null where the page gives neither. A date after the day of the reading is
 * said, and the listing is taken as updated on the day of the reading.
 */
function lastUpdated($: cheerio.CheerioAPI, item: Record<string, unknown>, today: string, remarks: string[]): Updated | null {
  const modified = typeof item["dateModified"] === "string" ? item["dateModified"].trim() : "";
  if (/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(modified) && isIsoDay(modified.slice(0, 10))) {
    const day = modified.slice(0, 10);
    const ageDays = daysBetween(day, today);
    if (ageDays >= 0) return { day, line: null, ageDays };
    remarks.push(`${SITE} dates its last update of the listing ${day}, after the day of this reading (${today}): taken as updated on the day of this reading`);
    return { day: today, line: null, ageDays: 0 };
  }
  for (const el of $(".amenity-row").toArray()) {
    const row = /^last updated\s*:\s*(.+)$/i.exec(words($(el)));
    if (!row) continue;
    const line = row[1]!;
    const ago = /^updated\s+(?:(less than|about|over|more than|almost)\s+)?(an?|\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago$/i.exec(line);
    if (!ago) continue;
    const count = /^an?$/i.test(ago[2]!) ? 1 : Number.parseInt(ago[2]!, 10);
    const least = /^almost$/i.test(ago[1] ?? "") ? Math.max(count - 0.25, 0) : count;
    return { day: null, line, ageDays: Math.floor(least * UNIT_DAYS[ago[3]!.toLowerCase()]!) };
  }
  return null;
}

/** A group's title: "Studio" or a number of beds, then a number of baths ("2 Beds \u2022 2 Bath"). */
const GROUP_TITLE = /^(studios?|\d{1,2}\s*beds?)[^A-Za-z0-9]+(\d{1,2}(?:\.\d)?\s*baths?)$/i;
/** A tab's label: a kind of apartment and how many are offered ("Studios (2)", "1 beds (8)"). */
const TAB_LABEL = /^(?:studios?|(\d{1,2})\s*beds?)\s*\((\d+)\)$/i;
/** A price cell that is one amount: "$2,139+", "$1,865". */
const AMOUNT = /^\$\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?\s?(\+)?$/;
/** A month's name, whole or shortened: "Jan", "January", "Sept". */
const MONTH_NAME = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
/** A move-in cell that is "Available" and one day by its month's name, with its year or without: "Available Jan 21st, 2027", "Available Jan 5th". */
const AVAILABLE_NAMED = new RegExp(`^available\\s+(${MONTH_NAME})\\.?\\s+(\\d{1,2})\\s?(?:st|nd|rd|th)?(?:(?:\\s?,)?\\s+(\\d{4}))?$`, "i");
/** A move-in cell that is "Available" and one day in figures, with its year: "Available 1/21/2027", "Available 2027-01-21". */
const AVAILABLE_FIGURES = /^available\s+(?:\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2})$/i;
/**
 * How far from the reading a day printed without its year may lie, in days, to be taken for a day of the reading's
 * year: up to three months past (an apartment that can be moved into now) or nine months ahead.
 */
const NO_YEAR_BEHIND_DAYS = 90;
const NO_YEAR_AHEAD_DAYS = 275;

/**
 * The day a move-in cell names, and whether the reader supplied its year; null where the cell is no such day, or
 * names one that cannot be told safely.
 *
 * Rentable prints the year of a day in another year (on 25 Dec 2026: "Available Jan 21st, 2027"), so a day printed
 * without one is a day of the reading's year. It is taken so only where that is a day a maintained listing would
 * print (the two limits above). Anything else is not guessed at, and the reading fails: a day of January read in
 * the last hours of December, a page that has stopped printing years altogether. The next time the day comes
 * round, which is how the other sites' dates are read, would take a day two weeks past for one fifty weeks ahead.
 */
function moveInDay(state: string, today: string, ref: Date): { day: string; yearSupplied: boolean } | null {
  if (AVAILABLE_FIGURES.test(state)) {
    const day = parseAvailableDate(state, ref);
    return day === null ? null : { day, yearSupplied: false };
  }
  const named = AVAILABLE_NAMED.exec(state);
  if (!named) return null;
  // Written out afresh, so that the year is read as the year whatever stood between it and the day.
  const day = parseAvailableDate(`${named[1]} ${named[2]}, ${named[3] ?? today.slice(0, 4)}`, ref);
  if (day === null) return null;
  if (named[3] !== undefined) return { day, yearSupplied: false };
  const ahead = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  return ahead >= -NO_YEAR_BEHIND_DAYS && ahead <= NO_YEAR_AHEAD_DAYS ? { day, yearSupplied: true } : null;
}
/** A size, wherever a group prints one, or a row in its price's place: "443 ft2", "Size: 650 sq ft". */
const SIZE = /^size\b|\d\s*(?:sq(?:uare)?\.?\s*(?:ft|feet|foot|m)|sqft|sf\b|ft\.?\s*(?:2|\u00b2)|ft\b|m\s*(?:2|\u00b2))/i;

/** A price cell that holds two amounts or more and nothing but amounts and what joins them: "$1,994 - $2,431". */
function isRange(cell: string): boolean {
  const bare = cell.replace(/\bto\b/gi, " ");
  return /^[\s$\d.,+\u2012\u2013\u2014-]+$/.test(bare) && (bare.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).length >= 2;
}

/** One offered row, as it will be recorded, with the cells it was read from. */
interface Offered {
  unitNumber: string;
  /** The row with a rent, or the row without one and why. */
  record: { unit: UnitListing } | { also: AlsoListed };
  /** The group's title and the row's price and move-in cells, as printed: for an error that quotes them. */
  printed: string;
}

export interface RentablePage {
  /** The apartments Rentable offers with a rent, in the page's order. */
  listings: UnitListing[];
  /** Offered rows without a rent the tracker can take. */
  alsoListed: AlsoListed[];
  /** What the building's page is to say of this reading, a plain sentence each (ctx.reportGap). */
  gaps: string[];
  /** Things worth a log line. */
  remarks: string[];
  /** Unit rows in the floor-plan list: every one is offered (listings, alsoListed, repeated) or rented. */
  rowCount: number;
  /** Rows marked "Rented": left out. */
  rented: number;
  /** Offered rows that repeat another word for word, taken as one with it. */
  repeated: number;
  updated: Updated;
}

/**
 * Rentable's listing page, read and held to itself (the rules in the note
 * at the top). `pageUrl` is the address it was asked for at, `building`
 * the building it is to be the listing of, and `ref` the instant of the
 * reading: "Available Now", and how old the listing is, go by its Chicago
 * day. Throws a plain error where the page does not hold.
 */
export function parseRentablePage(html: string, pageUrl: string, building: Pick<BuildingConfig, "name" | "lat" | "lon">, ref: Date): RentablePage {
  return readListing(cheerio.load(html), pageUrl, building, ref);
}

function readListing($: cheerio.CheerioAPI, pageUrl: string, building: Pick<BuildingConfig, "name" | "lat" | "lon">, ref: Date): RentablePage {
  const today = chicagoDate(ref);
  const remarks: string[] = [];

  // A maintained listing: one Rentable no longer maintains loses its canonical link and is marked "noindex".
  const unmaintained: string[] = [];
  const canonical = $("link[rel]").toArray().filter((el) => ($(el).attr("rel") ?? "").toLowerCase().split(/\s+/).includes("canonical")).map((el) => ($(el).attr("href") ?? "").trim()).filter((href) => href !== "");
  const elsewhere = canonical.find((href) => {
    try {
      const at = new URL(href, pageUrl);
      return at.search !== "" || at.hash !== "" || `${at.origin}${at.pathname.replace(/\/$/, "")}` !== pageUrl;
    } catch {
      return true;
    }
  });
  if (canonical.length === 0) unmaintained.push("it has no canonical link");
  else if (elsewhere !== undefined) unmaintained.push(`its canonical link is “${clip(elsewhere, 120)}”, not the address asked for`);
  const robotsMeta = $("meta[name]").toArray().filter((el) => ($(el).attr("name") ?? "").trim().toLowerCase() === "robots");
  if (robotsMeta.some((el) => /\b(?:noindex|none)\b/i.test($(el).attr("content") ?? ""))) unmaintained.push("it is marked “noindex”");
  if (unmaintained.length > 0) throw new Error(`${SITE}'s page no longer reads as a maintained listing (${unmaintained.join(", and ")})`);

  // This building's listing: by the position its own data gives. The canonical link and the name repeat the address
  // that was asked for, so they would hold for another building served there.
  const items = itemPages($, remarks);
  if (items.length > 1) throw changed(`the page has ${items.length} “ItemPage” blocks of data where one is expected`);
  const item = items[0];
  const position = item ? positionOf(item) : null;
  if (!item || !position) {
    throw new Error(`${pageUrl} is not this building's listing for all the page shows: ${item ? "its data gives no position" : "it has no “ItemPage” data that can be read"}`);
  }
  const metres = distanceM({ lon: building.lon, lat: building.lat }, position);
  if (!(metres <= MAX_DISTANCE_M)) {
    throw new Error(
      `${pageUrl} is not this building's listing: its data gives the position ${position.lat}, ${position.lon}, ${Math.round(metres).toLocaleString("en-US")} m from ${building.name}'s (more than ${MAX_DISTANCE_M} m)`,
    );
  }
  const heading = words($("h1").first());
  if (heading.toLowerCase() !== building.name.trim().toLowerCase()) {
    remarks.push(`${heading === "" ? "the page has no heading" : `the page's heading reads “${clip(heading)}”`}, not “${building.name}”; the position its data gives is the building's, so it is read`);
  }

  // Today's prices: by the day Rentable last updated the listing.
  const updated = lastUpdated($, item, today, remarks);
  if (!updated) throw new Error(`${SITE}'s page does not say when its listing was last updated, so its prices cannot be taken as today's`);
  const age = updated.day !== null ? `${SITE} last updated this listing on ${updated.day}, ${days(updated.ageDays)} before this reading` : `${SITE}'s page says of this listing “${updated.line}”, ${days(updated.ageDays)} or more before this reading`;
  if (updated.ageDays > MAX_AGE_DAYS) throw new Error(`${age}: too old to be taken as today's prices`);

  // The one list of floor plans: tabs by kind of apartment, each with its groups, each group with its unit rows.
  const tablists = $('amp-selector[role="tablist"]');
  if (tablists.length === 0) throw changed("the page lists no floor plans (it has no list of them to read), so nothing is recorded");
  if (tablists.length > 1) throw changed(`the page has ${tablists.length} lists of floor plans where one is expected`);
  const tabs = tablists.first().find('[role="tab"]').toArray();
  if (tabs.length === 0) throw changed("the list of floor plans has no tab");

  const offered: Offered[] = [];
  let groupsRead = 0;
  let rowCount = 0;
  let rented = 0;
  let sized = 0;
  /** Offered rows whose move-in day is printed without its year. */
  let yearless = 0;
  for (const tabEl of tabs) {
    const label = words($(tabEl));
    const kind = TAB_LABEL.exec(label);
    if (!kind) throw changed(`a tab of the floor-plan list reads “${clip(label)}”, not a kind of apartment and its count (“1 beds (8)”)`);
    const tabBeds = kind[1] !== undefined ? Number.parseInt(kind[1], 10) : 0;
    const tabSays = Number.parseInt(kind[2]!, 10);
    const panel = $(tabEl).next('[role="tabpanel"]');
    if (panel.length === 0) throw changed(`the tab “${label}” has no panel of floor plans after it`);
    let tabOffered = 0;
    const tabPriced = new Set<string>();

    for (const groupEl of panel.find("section.floor-plan-group-item").toArray()) {
      const group = $(groupEl);
      groupsRead++;
      const titles = group.find(".floor-plan-title");
      const title = words(titles.first());
      const named = titles.length === 1 ? GROUP_TITLE.exec(title) : null;
      if (!named) throw changed(`a floor-plan group under “${label}” is titled “${clip(title)}”, which does not read as “Studio” or a number of beds, with a number of baths`);
      const floorplanName = `${named[1]} · ${named[2]}`;
      const beds = /^studio/i.test(named[1]!) ? 0 : Number.parseInt(named[1]!, 10);
      const baths = Number.parseFloat(named[2]!);
      if (beds !== tabBeds) throw changed(`the group “${floorplanName}” stands under the tab “${label}”`);
      const availability = words(group.find(".floor-plan-availability").first());
      const available = /^(\d+)\s+available$/i.exec(availability);
      if (!available) throw changed(`the group “${floorplanName}” does not say how many of its apartments are available (it reads “${clip(availability)}”)`);
      const groupSays = Number.parseInt(available[1]!, 10);
      // A size is the floor plan's, not an apartment's, and none is recorded from Rentable: it is only said.
      const printsSize = group.find(".floor-plan-info-row").not(".floor-plan-title, .floor-plan-availability, .floor-plan-managed-by").toArray().some((el) => {
        const text = words($(el));
        return /\d/.test(text) && !text.startsWith("$") && SIZE.test(text);
      });
      if (printsSize) sized++;
      let groupOffered = 0;
      const groupPriced = new Set<string>();

      for (const rowEl of group.find(".floor-plan-table-unit-row").toArray()) {
        rowCount++;
        // The row's cells, without the one that holds its "View" button.
        const cells = $(rowEl).find(".floor-plan-table-unit-col").toArray().filter((el) => $(el).find(".floor-plan-action-btn").length === 0).map((el) => words($(el)));
        if (cells.length !== 3) throw changed(`a unit row under “${floorplanName}” has ${cells.length} cells where three are expected`);
        const [first, priceCell, state] = cells as [string, string, string];
        if (/^rented$/i.test(state)) {
          rented++;
          continue;
        }
        // Offered: now, or from the one date the cell prints.
        const from = /^available\s+now$/i.test(state) ? { day: today, yearSupplied: false } : moveInDay(state, today, ref);
        if (from === null) {
          throw changed(`a unit row under “${floorplanName}” reads “${clip(state)}” where “Rented”, “Available Now” or “Available” and a date is expected`);
        }
        const availableDate = from.day;
        if (from.yearSupplied) yearless++;
        const unit = /^unit\s+([A-Za-z0-9][A-Za-z0-9-]{0,11})$/i.exec(first);
        if (!unit) throw changed(`an offered row under “${floorplanName}” starts “${clip(first)}” where “Unit” and its number is expected`);
        const unitNumber = unit[1]!;
        groupOffered++;
        tabOffered++;

        const shared = { unitNumber, floorplanName, beds, baths, sqft: null };
        const moveIn = { availableDate, availableNow: availableDate <= today, url: pageUrl };
        const printed = `“${floorplanName}”, “${clip(priceCell)}”, “${clip(state)}”`;
        const amount = AMOUNT.exec(priceCell);
        const price = amount ? Math.round(Number.parseFloat(`${amount[1]!.replace(/,/g, "")}${amount[2] ?? ""}`)) : null;
        if (price !== null && price >= MIN_SANE_RENT && price <= MAX_SANE_RENT) {
          groupPriced.add(unitNumber);
          tabPriced.add(unitNumber);
          offered.push({ unitNumber, printed, record: { unit: { ...shared, price, ...(amount![3] === "+" ? { priceFrom: true as const } : {}), ...moveIn } } });
          continue;
        }
        // Never a guess at which end of a range is the rent.
        if (price === null && isRange(priceCell)) throw changed(`the row of unit ${unitNumber} prints a range of prices (“${clip(priceCell)}”) where one rent is expected`);
        // No size is recorded from Rentable, in a note's or an error's words either: a price cell that prints one
        // is not quoted, and is said as a group's size is.
        const sizeInCell = /\d/.test(priceCell) && SIZE.test(priceCell);
        // An amount in a form this reader does not take ("From $2,139", "$2,139/mo") is a changed page, not an
        // apartment without a price: taken for one, every apartment of the page would seem to have lost its rent.
        if (price === null && /\$\s?\d/.test(priceCell)) {
          throw changed(`the row of unit ${unitNumber} prints its price ${sizeInCell ? "with a size in the same cell" : `as “${clip(priceCell)}”`}, which does not read as one rent`);
        }
        if (sizeInCell) sized++;
        const note =
          price !== null
            ? `The rent ${SITE} shows for it (“${clip(priceCell)}”) is not a plausible monthly rent`
            : priceCell === "" || sizeInCell
              ? `${SITE} shows no price for it`
              : `${SITE} shows no price for it (“${clip(priceCell)}”)`;
        offered.push({ unitNumber, printed, record: { also: { ...shared, ...moveIn, note } } });
      }

      // The group's own count: every offered row, or only those with a price. Units, where a row repeats another.
      if (!(groupPriced.size <= groupSays && groupSays <= groupOffered)) {
        throw changed(`the group “${floorplanName}” says “${availability}” where its rows offer ${groupOffered}${groupPriced.size < groupOffered ? ` (${groupPriced.size} with a price)` : ""}`);
      }
    }
    if (!(tabPriced.size <= tabSays && tabSays <= tabOffered)) {
      throw changed(`the tab “${label}” counts ${tabSays} where the rows under it offer ${tabOffered}${tabPriced.size < tabOffered ? ` (${tabPriced.size} with a price)` : ""}`);
    }
  }
  // Every group and every unit row on the page was read above, or the list is not built as this reader knows it:
  // a row left unread would be a shorter list.
  const groupsThere = $("section.floor-plan-group-item").length;
  if (groupsThere !== groupsRead) throw changed(`the page has ${groupsThere} floor-plan groups where ${groupsRead} stand under the tabs of its floor-plan list`);
  const rowsThere = $(".floor-plan-table-unit-row").length;
  if (rowsThere !== rowCount) throw changed(`the page has ${rowsThere} unit rows where ${rowCount} stand in the groups of its floor-plan list`);

  // One unit, one row. A row that repeats another word for word is the same offer twice; two that differ are not
  // chosen between.
  const byUnit = new Map<string, Offered>();
  const repeats: string[] = [];
  for (const row of offered) {
    const before = byUnit.get(row.unitNumber);
    if (!before) byUnit.set(row.unitNumber, row);
    else if (JSON.stringify(before.record) === JSON.stringify(row.record)) repeats.push(row.unitNumber);
    else throw changed(`unit ${row.unitNumber} is offered in two rows that differ (${before.printed} and ${row.printed})`);
  }
  if (yearless > 0) {
    remarks.push(`${yearless === 1 ? "1 move-in day is" : `${yearless} move-in days are`} printed without a year and taken as ${yearless === 1 ? "a day" : "days"} of ${today.slice(0, 4)}, the year of this reading`);
  }
  if (repeats.length > 0) remarks.push(`${repeats.length === 1 ? `unit ${repeats[0]} is` : `units ${inWords(repeats)} are`} offered in a second row that repeats the first: taken as one`);
  const listings: UnitListing[] = [];
  const alsoListed: AlsoListed[] = [];
  for (const { record } of byUnit.values()) {
    if ("unit" in record) listings.push(record.unit);
    else alsoListed.push(record.also);
  }

  // The page's own summary of its offers, beside its rows: a difference is said, and the rows stand.
  const about = item["about"];
  const offers = isRecord(about) && isRecord(about["offers"]) ? about["offers"] : {};
  const offerCount = numberOf(offers["offerCount"]);
  if (offerCount !== null && offerCount !== byUnit.size) remarks.push(`the page's data counts ${offerCount} offers where its rows offer ${byUnit.size}`);
  const lowPrice = numberOf(offers["lowPrice"]);
  const lowest = listings.length > 0 ? Math.min(...listings.map((l) => l.price)) : null;
  if (lowPrice !== null && lowest !== null && lowPrice !== lowest) {
    remarks.push(`the page's data gives $${lowPrice} as its lowest price where the lowest in its rows is $${lowest}`);
  }

  const gaps: string[] = [];
  if (sized > 0) gaps.push(`${SITE} now prints a size for a floor-plan group; the tracker does not record sizes from ${SITE}.`);
  const bare = listings.filter((l) => l.priceFrom !== true).map((l) => l.unitNumber!);
  if (bare.length === 1) gaps.push(`${SITE} printed 1 rent without its usual “+” (unit ${bare[0]}); it is still shown as a starting price.`);
  else if (bare.length > 1) gaps.push(`${SITE} printed ${bare.length} rents without its usual “+” (units ${inWords(bare)}); they are still shown as starting prices.`);
  if (updated.ageDays > SAID_AGE_DAYS) gaps.push(`${age}: the rents shown may no longer be the ones it offers.`);

  return { listings, alsoListed, gaps, remarks, rowCount, rented, repeated: repeats.length, updated };
}

export const rentable: Adapter = {
  // Not to be renamed: this reader asks once, and its stop and its day's one reading are kept under this id (the
  // note on Adapter.id in ./types.ts).
  id: "rentable",
  asksOnce: true,
  async scrape(building, ctx) {
    const url = building.readFrom?.url;
    if (url === undefined || !LISTING_URL.test(url)) {
      // Before any request: nothing but a listing's own address is ever asked for on this site.
      throw new Error(
        `buildings.json: ${building.id} needs readFrom.url to be a listing's address on ${SITE}, like "https://www.rentable.co/chicago-il/1250-lasalle"${url === undefined ? "" : ` (it is ${JSON.stringify(url)})`}`,
      );
    }
    await readRobots(ctx, new URL(url).pathname);
    await ctx.pause?.(1000);

    const answer = await ask(ctx, url, `${SITE}'s listing page`);
    const came = describeResponse(answer.status, answer.contentType, answer.body);
    if (answer.status === 401 || answer.status === 403 || answer.status === 429) throw refusal("the listing page", came);
    const $ = cheerio.load(answer.body);
    // Something else in the page's place: a check for humans is a refusal, with whatever status it comes (sites send
    // one with 503 or 202 as well). A page that is Rentable's listing is never one, whatever words it contains, and
    // is read only where the answer is a plain 200.
    const itsPage = isListingPage($);
    if (!itsPage && looksLikeChallenge(answer.body)) throw refusal("the listing page", came);
    if (answer.redirect) throw new Error(redirects(url, answer.location));
    if (answer.status === 404 || answer.status === 410) throw new Error(`${SITE} no longer has this page (HTTP ${answer.status})`);
    if (answer.status !== 200) throw new Error(`${SITE}'s listing page could not be read (HTTP ${answer.status})`);
    if (!itsPage) throw new Error(`${SITE} answered the request for the listing page with something that is not its listing page (${came})`);

    const page = readListing($, url, building, ctx.now?.() ?? new Date());
    for (const row of page.alsoListed) ctx.reportAlsoListed?.(row);
    for (const gap of page.gaps) ctx.reportGap?.(gap);
    for (const remark of page.remarks) ctx.log(remark);
    const { updated } = page;
    ctx.log(
      `${page.rowCount} rows on the page → ${page.listings.length} units offered, ${page.alsoListed.length} also listed without a price, ${page.rented} rented and left out${
        page.repeated > 0 ? `, ${page.repeated} repeating another row` : ""
      }; ${
        updated.day !== null
          ? `${SITE} last updated the listing on ${updated.day} (${updated.ageDays === 0 ? "the day of this reading" : `${days(updated.ageDays)} before it`})`
          : `${SITE}'s page says of the listing “${updated.line}” and gives no date`
      }`,
    );
    return page.listings;
  },
};

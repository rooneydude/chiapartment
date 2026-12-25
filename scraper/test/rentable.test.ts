import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { distanceM } from "../../shared/src/geo";
import { AlsoListedSchema, BuildingConfigSchema, UnitListingSchema, type AlsoListed, type BuildingConfig, type UnitListing } from "../../shared/src/types";
import { adapters, resolveAdapter } from "../src/adapters/index";
import { parseRentablePage, rentable } from "../src/adapters/rentable";
import { SiteBlockedError, type AdapterContext } from "../src/adapters/types";
import { makeFixtureFetch } from "../src/fixtures";
import { PROGRAM_USER_AGENT } from "../src/http";
import { scrapeOne } from "../src/run";

/**
 * The Rentable reader (scraper/src/adapters/rentable.ts): what it asks for,
 * what it takes for a refusal, and how it holds the page to itself. On the
 * saved page of 25 Dec 2026, and on small pages written here.
 */

const ROOT = join(import.meta.dirname, "..", "..");
const FIXTURES = join(ROOT, "scraper", "fixtures", "1250-lasalle");
const PAGE = "https://www.rentable.co/chicago-il/1250-lasalle";
const ROBOTS = "https://www.rentable.co/robots.txt";
/** The instant the saved page is read as of (the fixture's clock.json). */
const NOW = new Date("2026-12-25T18:00:00Z");
const NOT_ASKED_AGAIN = "A listing site that has refused is not asked again until a person asks.";

/** The building, as buildings.json is to hold it. */
const BUILDING: BuildingConfig = BuildingConfigSchema.parse({
  id: "1250-lasalle",
  name: "1250 LaSalle",
  address: "1250 N LaSalle Dr, Chicago, IL 60610",
  lat: 41.90528,
  lon: -87.6335,
  url: "https://www.1250lasalle.com/",
  adapter: "rentable",
  readFrom: { name: "Rentable", url: PAGE },
  unitMapping: { scheme: "floor-prefix", stackDigits: 2, stacks: {} },
  neighborhood: "Old Town",
  publishes: { leaseLength: false, leaseTable: false, moveInDate: true, sqft: false },
  geometry: { floors: 18, floorHeightM: 2.6, groundFloorOffsetM: 2.2, osmWayId: 210679443 },
});

const SAVED_PAGE = readFileSync(join(FIXTURES, "listing.html"), "utf8");
const SAVED_ROBOTS = readFileSync(join(FIXTURES, "robots.txt"), "utf8");

// ---- what a reading is given, and what it did ----

/** What the stub answers one request with. */
interface Served {
  status?: number;
  body?: string;
  /** The content type; null for an answer without one. */
  type?: string | null;
  location?: string;
  /** The request fails outright with this. */
  throws?: Error;
}

interface Reading {
  units: UnitListing[] | null;
  error: Error | null;
  /** Every address asked for, in order. */
  requests: string[];
  inits: (RequestInit | undefined)[];
  /** Requests and pauses, in the order they happened. */
  steps: string[];
  recorded: number;
  observed: number;
  notices: number;
  gaps: string[];
  alsoListed: AlsoListed[];
  logs: string[];
}

interface Given {
  robots?: Served;
  page?: Served | string;
  now?: Date;
  building?: BuildingConfig;
  /** In place of the stub: the fixture's own fetch, say. */
  fetch?: typeof fetch;
}

const respond = (served: Served, defaultType: string): Response => {
  if (served.throws) throw served.throws;
  const headers: Record<string, string> = {};
  const type = served.type === undefined ? defaultType : served.type;
  if (type !== null) headers["content-type"] = type;
  if (served.location !== undefined) headers["location"] = served.location;
  // As bytes where no content type is to be named: a Response made of a string names text/plain by itself.
  const body = type === null ? new TextEncoder().encode(served.body ?? "") : (served.body ?? "");
  return new Response(body, { status: served.status ?? 200, headers });
};

/** One reading by the adapter, with everything it did written down. */
async function reading(given: Given = {}): Promise<Reading> {
  const out: Reading = { units: null, error: null, requests: [], inits: [], steps: [], recorded: 0, observed: 0, notices: 0, gaps: [], alsoListed: [], logs: [] };
  const robots = given.robots ?? { body: SAVED_ROBOTS, type: "text/plain" };
  const page = typeof given.page === "string" ? { body: given.page } : (given.page ?? { body: listing() });
  const ctx: AdapterContext = {
    fetch: (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      out.requests.push(url);
      out.inits.push(init);
      out.steps.push(`GET ${url}`);
      if (given.fetch) return given.fetch(input, init);
      if (url === ROBOTS) return respond(robots, "text/plain");
      if (url === PAGE) return respond(page, "text/html; charset=utf-8");
      return new Response("not served in this test", { status: 404 });
    }) as typeof fetch,
    log: (msg) => out.logs.push(msg),
    record: () => void out.recorded++,
    pause: async (ms) => void out.steps.push(`pause ${ms}`),
    now: () => given.now ?? NOW,
    reportAlsoListed: (row) => void out.alsoListed.push(row),
    reportNotice: () => void out.notices++,
    reportGap: (text) => void out.gaps.push(text),
    reportObserved: () => void out.observed++,
  };
  try {
    out.units = await rentable.scrape(given.building ?? BUILDING, ctx);
  } catch (err) {
    out.error = err as Error;
  }
  return out;
}

/** The reading failed: its error, which is a refusal or an ordinary failure as `refused` says. */
function failed(r: Reading, refused: boolean): Error {
  expect(r.units).toBeNull();
  expect(r.error).toBeInstanceOf(Error);
  expect(r.error instanceof SiteBlockedError).toBe(refused);
  return r.error!;
}

// ---- small pages, written as Rentable writes its own ----

interface Row {
  /** The row's cells as markup: the unit, the price, the move-in. */
  cells: string[];
}
const row = (unit: string, price: string, state = "Available Now"): Row => ({ cells: [`Unit ${unit}`, price, state] });
const rented = (unit: string, price: string): Row => row(unit, price, "Rented");

interface Group {
  title: string;
  rows: Row[];
  /** The group's "N Available" line; by default the count of its rows that are not rented. */
  says?: string;
  /** The group's size line. */
  size?: string;
}
interface Tab {
  label: string;
  groups: Group[];
}

const rowHtml = (r: Row): string => `
          <div class="flex-row floor-plan-table-unit-row${r.cells[2] === "Rented" ? " inactive" : ""}">
            <div class="unit-section-button" on="tap: AMP.setState({ selectedListingId: '21654330'});"></div>
            <div class="unit-section-button" on="tap: floor-plan-lightbox.open"></div>
            <div class="flex-7"><div class="flex-row">${r.cells
              .map((cell, i) => `
              <div class="floor-plan-table-unit-col ${i === 2 ? "flex-2 no-margin" : "flex-1"}">${cell}</div>`)
              .join("")}
            </div></div>
            <div class="floor-plan-table-unit-col flex-1"><div class="floor-plan-action-btn">View</div></div>
          </div>`;

const groupHtml = (g: Group): string => `
      <section class="floor-plan-group-item">
        <header class="floor-plan-accordion-header"><div class="floor-plan-info-container">
          <div class="floor-plan-info-row floor-plan-title">${g.title}</div>
          <div class="floor-plan-info-row">$1,994 - $2,431</div>
          <div class="floor-plan-info-row floor-plan-info-small-text">${g.size ?? "Size: N/A"}</div>
          <div class="floor-plan-availability floor-plan-info-row green-text">${g.says ?? `${g.rows.filter((r) => r.cells[2] !== "Rented").length} Available`}</div>
        </div></header>
        <div class="unit-section-container">${g.rows.map(rowHtml).join("")}
          <div class="show-inactive-units-btn">View Rented Units</div>
        </div>
      </section>`;

const tablistHtml = (tabs: Tab[]): string => `
<amp-selector role="tablist" layout="container" class="ampTabContainer">${tabs
  .map((tab) => `
  <div role="tab" class="tabButton" option="x">${tab.label}</div>
  <div role="tabpanel" class="tabContent">
    <amp-accordion class="floor-plans-accordion" disable-session-states>${tab.groups.map(groupHtml).join("")}
    </amp-accordion>
  </div>`)
  .join("")}
</amp-selector>`;

/** Three offered apartments and two rented ones. */
const TABS: Tab[] = [
  { label: "Studios (1)", groups: [{ title: "Studio \u2022 1 Bath", rows: [row("0807", "$2,139+"), rented("0907", "$2,050+")] }] },
  {
    label: "1 beds (2)",
    groups: [{ title: "1 Bed \u2022 1 Bath", rows: [row("0412", "$2,393+"), row("1005", "$1,994+", "Available Jan 21<sup>st</sup>, 2027"), rented("0412", "$2,300+")] }],
  },
];
const UNIT_0807: UnitListing = {
  unitNumber: "0807", floorplanName: "Studio · 1 Bath", beds: 0, baths: 1, sqft: null, price: 2139, priceFrom: true, availableDate: "2026-12-25", availableNow: true, url: PAGE,
};
const UNIT_0412: UnitListing = {
  unitNumber: "0412", floorplanName: "1 Bed · 1 Bath", beds: 1, baths: 1, sqft: null, price: 2393, priceFrom: true, availableDate: "2026-12-25", availableNow: true, url: PAGE,
};
const UNIT_1005: UnitListing = {
  unitNumber: "1005", floorplanName: "1 Bed · 1 Bath", beds: 1, baths: 1, sqft: null, price: 1994, priceFrom: true, availableDate: "2027-01-21", availableNow: false, url: PAGE,
};
const UNITS = [UNIT_0807, UNIT_0412, UNIT_1005];

/** The page's own data about the listing, as its "ItemPage" block gives it. */
const itemPage = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  "@context": "https://schema.org",
  "@type": "ItemPage",
  dateModified: "2026-12-25",
  about: { "@type": "Product", name: "1250 LaSalle", offers: { "@type": "AggregateOffer", lowPrice: 1994, highPrice: 2393, offerCount: 3 } },
  mainEntity: [{ "@type": "ApartmentComplex", url: PAGE, name: "1250 LaSalle", geo: { "@type": "GeoCoordinates", latitude: "41.9051919", longitude: "-87.633348" } }],
  ...over,
});

interface Listing {
  tabs?: Tab[];
  /** The whole floor-plan list as markup, in place of `tabs`; "" for a page without one. */
  list?: string;
  /** The canonical link's address; null for a page without the link. */
  canonical?: string | null;
  /** The robots meta line's content; null (as the saved page has it) for none. */
  robotsMeta?: string | null;
  /** The og:site_name; null for none. */
  siteName?: string | null;
  /** The "ItemPage" block; null for a page without one. */
  item?: Record<string, unknown> | null;
  /** More blocks of data, as their text, before and after the "ItemPage" block. */
  dataBefore?: string[];
  dataAfter?: string[];
  heading?: string;
  /** What follows "Last Updated:"; null for a page without the line. */
  updatedLine?: string | null;
  /** More markup in the head, and in the body after the list. */
  head?: string;
  body?: string;
}

function listing(spec: Listing = {}): string {
  const data = [...(spec.dataBefore ?? []), ...(spec.item === null ? [] : [JSON.stringify(spec.item ?? itemPage())]), ...(spec.dataAfter ?? [])];
  const canonical = spec.canonical === undefined ? PAGE : spec.canonical;
  const siteName = spec.siteName === undefined ? "Rentable" : spec.siteName;
  const updatedLine = spec.updatedLine === undefined ? "Updated 1 hour ago" : spec.updatedLine;
  return `<!doctype html>
<html amp lang="en">
<head>
<meta charset="utf-8">
<title>1250 LaSalle - Chicago, IL apartments for rent</title>${spec.robotsMeta ? `
<meta name="robots" content="${spec.robotsMeta}">` : ""}${siteName !== null ? `
<meta property="og:site_name" content="${siteName}" />` : ""}${canonical !== null ? `
<link rel="canonical" href="${canonical}">` : ""}${data.map((text) => `
<script type="application/ld+json">${text}</script>`).join("")}${spec.head ?? ""}
</head>
<body>
<h1 class="property-h1 truncate mt--0">${spec.heading ?? "1250 LaSalle"}</h1>
<div class="property-page-rent-range">$1,994 - $4,695</div>
<amp-state id="listingData" src="/properties/101425658/listing-details"></amp-state>${spec.list ?? tablistHtml(spec.tabs ?? TABS)}${spec.body ?? ""}${updatedLine !== null ? `
<div class="amenity-row"><span class="">Last Updated:</span> ${updatedLine}</div>` : ""}
</body>
</html>`;
}

/** The page read by the parser alone, as of NOW unless another instant is given. */
const parse = (spec: Listing = {}, ref = NOW) => parseRentablePage(listing(spec), PAGE, BUILDING, ref);

// ---- the saved page ----

describe("the Rentable reader on the page saved on 25 Dec 2026", () => {
  const unit = (unitNumber: string, floorplanName: string, beds: number, baths: number, price: number, availableDate = "2026-12-25"): UnitListing => ({
    unitNumber, floorplanName, beds, baths, sqft: null, price, priceFrom: true, availableDate, availableNow: availableDate === "2026-12-25", url: PAGE,
  });
  const ELEVEN: UnitListing[] = [
    unit("0807", "Studio · 1 Bath", 0, 1, 2139),
    unit("1005", "Studio · 1 Bath", 0, 1, 1994, "2027-01-21"),
    unit("0412", "1 Bed · 1 Bath", 1, 1, 2393),
    unit("1012", "1 Bed · 1 Bath", 1, 1, 2498),
    unit("0604", "1 Bed · 1 Bath", 1, 1, 2593),
    unit("0511", "1 Bed · 1 Bath", 1, 1, 2633),
    unit("0612", "1 Bed · 1 Bath", 1, 1, 2673),
    unit("1712", "1 Bed · 1 Bath", 1, 1, 2853),
    unit("0408", "1 Bed · 1 Bath", 1, 1, 2568, "2027-01-07"),
    unit("1008", "1 Bed · 1 Bath", 1, 1, 2623, "2027-03-05"),
    unit("1713", "2 Beds · 2 Bath", 2, 2, 4134),
  ];
  const saved = () => reading({ fetch: makeFixtureFetch(FIXTURES) });

  it("gives exactly the eleven apartments Rentable offered that day", async () => {
    const r = await saved();
    expect(r.error).toBeNull();
    expect(r.units).toEqual(ELEVEN);
  });

  it("records every rent as the starting price Rentable printed, and no size", async () => {
    const { units } = await saved();
    expect(units).toHaveLength(11);
    for (const u of units!) {
      UnitListingSchema.parse(u);
      expect(u.priceFrom).toBe(true);
      expect(u.sqft).toBeNull();
      expect(u.url).toBe(PAGE);
      // Nothing Rentable gives no ground for: no top of a range, no size, no lease, no charges, no date of its own.
      expect(Object.keys(u).sort()).toEqual(["availableDate", "availableNow", "baths", "beds", "floorplanName", "price", "priceFrom", "sqft", "unitNumber", "url"]);
    }
  });

  it("asks for robots.txt and then the page, and for nothing else", async () => {
    const r = await saved();
    expect(r.requests).toEqual([ROBOTS, PAGE]);
    expect(r.steps).toEqual([`GET ${ROBOTS}`, "pause 1000", `GET ${PAGE}`]);
    // The data the page's own script loads is there for the asking, and robots.txt disallows it.
    expect(SAVED_PAGE).toContain('src="/properties/101425658/listing-details"');
    expect(r.requests.some((url) => /\/properties\/|listing-details/.test(url))).toBe(false);
  });

  it("says in both requests that it is the tracker, and follows no redirect", async () => {
    const r = await saved();
    expect(r.inits).toHaveLength(2);
    for (const init of r.inits) {
      expect(init?.redirect).toBe("manual");
      const headers = new Headers(init?.headers);
      expect(headers.get("user-agent")).toBe(PROGRAM_USER_AGENT);
      expect(headers.get("user-agent")).not.toMatch(/mozilla|chrome|safari/i);
      expect(headers.has("cookie")).toBe(false);
    }
  });

  it("never calls ctx.record, ctx.reportObserved or ctx.reportNotice", async () => {
    const r = await saved();
    expect([r.recorded, r.observed, r.notices]).toEqual([0, 0, 0]);
    expect(r.gaps).toEqual([]);
    expect(r.alsoListed).toEqual([]);
  });

  it("leaves the thirteen rented rows out, also where a rented row carries an offered unit's number", async () => {
    const page = parseRentablePage(SAVED_PAGE, PAGE, BUILDING, NOW);
    expect([page.rowCount, page.listings.length, page.alsoListed.length, page.rented, page.repeated]).toEqual([24, 11, 0, 13, 0]);
    // 0412, 0612 and 1012 stand in an offered row and in a rented one, at another price: only the offer is read.
    expect(page.listings.filter((u) => ["0412", "0612", "1012"].includes(u.unitNumber!)).map((u) => u.price)).toEqual([2393, 2498, 2673]);
    expect(new Set(page.listings.map((u) => u.unitNumber)).size).toBe(11);
  });

  it("logs one line: the rows, what became of them, and the day Rentable last updated the listing", async () => {
    const r = await saved();
    expect(r.logs).toEqual([
      "24 rows on the page → 11 units offered, 0 also listed without a price, 13 rented and left out; Rentable last updated the listing on 2026-12-25 (the day of this reading)",
    ]);
  });

  it("reads each move-in date with the year the page prints, whatever the year of the reading", () => {
    // A year before the page was saved: a date without its year would be put in 2026.
    const page = parseRentablePage(SAVED_PAGE, PAGE, BUILDING, new Date("2025-12-28T18:00:00Z"));
    const dated = page.listings.filter((u) => u.availableNow === false);
    expect(dated.map((u) => [u.unitNumber, u.availableDate])).toEqual([["1005", "2027-01-21"], ["0408", "2027-01-07"], ["1008", "2027-03-05"]]);
    // "Available Now" is the day of the reading.
    expect(page.listings.filter((u) => u.availableNow === true).map((u) => u.availableDate)).toEqual(Array(8).fill("2025-12-28"));
  });

  it("is registered under the key “rentable”, as a reader that asks once", () => {
    expect(adapters["rentable"]).toBe(rentable);
    expect(resolveAdapter(BUILDING.adapter)).toBe(rentable);
    expect([rentable.id, rentable.asksOnce]).toEqual(["rentable", true]);
    expect(rentable).not.toHaveProperty("readsSmallPrint");
  });

  it("is read by the runner as of the saved page's own clock, however far the calendar has moved on", async () => {
    // Half a year after the page was saved: by the wall clock it would be far too old to be read.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-06-01T12:00:00Z") });
    try {
      expect(() => parseRentablePage(SAVED_PAGE, PAGE, BUILDING, new Date())).toThrow(/too old to be taken as today's prices$/);
      const record = await scrapeOne(ROOT, BUILDING, { fixtures: true, capture: false, commit: false, buildings: null });
      expect(record.error).toBeUndefined();
      expect(record.status).toBe("ok");
      expect(record.units).toEqual(ELEVEN);
      expect(record.alsoListed).toEqual([]);
      expect(record.source).toEqual({ adapter: "rentable", fetchedUrl: PAGE, requests: 2 });
      // Read from saved pages: no source was asked, and the record says so.
      expect(record.offline).toBe(true);
      expect(record).not.toHaveProperty("askedAt");
      expect(record).not.toHaveProperty("gaps");
      expect(record).not.toHaveProperty("notices");
      expect(record).not.toHaveProperty("observed");
      expect(record).not.toHaveProperty("blocked");
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads a date already past as printed, and as available now", () => {
    const later = new Date("2031-06-01T18:00:00Z");
    const page = parse({ item: itemPage({ dateModified: "2031-06-01" }) }, later);
    expect(page.listings.find((u) => u.unitNumber === "1005")).toEqual({ ...UNIT_1005, availableDate: "2027-01-21", availableNow: true });
  });
});

// ---- the two requests ----

const HUMAN_CHECK = "<!doctype html><html><head><title>Just a moment...</title></head><body>Verifying you are human. This may take a few seconds.</body></html>";
const SOME_PAGE = "<!doctype html><html><head><title>Apartments for rent</title></head><body><p>Find your next home.</p></body></html>";
const robotsTxt = (body: string): Served => ({ body, type: "text/plain" });

describe("the Rentable reader's first request: robots.txt", () => {
  it("reads the page where Rentable's own robots.txt allows it", async () => {
    const r = await reading();
    expect(r.error).toBeNull();
    expect(r.units).toEqual(UNITS);
    expect(r.requests).toEqual([ROBOTS, PAGE]);
  });

  it("takes a robots.txt served as text/plain with a charset for the file", async () => {
    const r = await reading({ robots: { body: SAVED_ROBOTS, type: "text/plain; charset=utf-8" } });
    expect(r.units).toEqual(UNITS);
  });

  it.each([
    ["programs in general", "User-agent: *\nDisallow: /chicago-il/\n"],
    ["every program, from everything", "User-agent: *\nDisallow: /\n"],
    ["the tracker by name, though other programs may read it", "User-agent: apartment-price-tracker\nDisallow: /chicago-il/1250-lasalle\n\nUser-agent: *\nAllow: /\n"],
    ["programs in general, though the tracker is allowed by name", "User-agent: apartment-price-tracker\nAllow: /\n\nUser-agent: *\nDisallow: /chicago-il/1250-lasalle\n"],
  ])("is refused, and does not ask for the page, where robots.txt keeps the page from %s", async (_who, body) => {
    const r = await reading({ robots: robotsTxt(body) });
    expect(failed(r, true).message).toBe(`Rentable's robots.txt asks programs not to read /chicago-il/1250-lasalle. ${NOT_ASKED_AGAIN}`);
    expect(r.requests).toEqual([ROBOTS]);
  });

  it.each([404, 410])("goes on to the page where there is no robots.txt (HTTP %i): no rules", async (status) => {
    const r = await reading({ robots: { status, body: "Not Found", type: "text/html" } });
    expect(r.units).toEqual(UNITS);
    expect(r.requests).toEqual([ROBOTS, PAGE]);
  });

  it.each([401, 403, 429])("is refused by HTTP %i to robots.txt, and does not ask for the page", async (status) => {
    const r = await reading({ robots: { status, body: "Forbidden", type: "text/html" } });
    expect(failed(r, true).message).toBe(`Rentable refused the tracker's request for its robots.txt (HTTP ${status}, text/html, 9 bytes). ${NOT_ASKED_AGAIN}`);
    expect(r.requests).toEqual([ROBOTS]);
  });

  it.each([500, 503])("fails, as no refusal, on HTTP %i to robots.txt, and does not ask for the page", async (status) => {
    const r = await reading({ robots: { status, body: "Service Unavailable", type: "text/html" } });
    expect(failed(r, false).message).toBe(`Rentable's robots.txt could not be read (HTTP ${status}); the listing page was not requested`);
    expect(r.requests).toEqual([ROBOTS]);
  });

  // A check for humans is a refusal whatever status it is sent with: 503 and 202 are in use for one, and neither
  // "not found" nor a redirect is a reason to go on past one.
  it.each([503, 500, 520, 202, 404, 410, 302])("is refused by a check for humans sent for robots.txt with HTTP %i, and does not ask for the page", async (status) => {
    const r = await reading({ robots: { status, body: HUMAN_CHECK, type: "text/html" } });
    expect(failed(r, true).message).toBe(
      `Rentable refused the tracker's request for its robots.txt (HTTP ${status}, text/html, ${HUMAN_CHECK.length} bytes, title "Just a moment..."). ${NOT_ASKED_AGAIN}`,
    );
    expect(r.requests).toEqual([ROBOTS]);
  });

  it("fails on a redirect of robots.txt, which it does not follow, and does not ask for the page", async () => {
    const r = await reading({ robots: { status: 302, location: "https://www.rentable.co/login", type: "text/html" } });
    expect(failed(r, false).message).toBe(`${ROBOTS} redirects to https://www.rentable.co/login — not followed; the listing page was not requested`);
    expect(r.requests).toEqual([ROBOTS]);
  });

  it("never takes a page served in the file's place for “everything is allowed”", async () => {
    const r = await reading({ robots: { body: SOME_PAGE, type: "text/html; charset=utf-8" } });
    expect(failed(r, false).message).toBe(
      `Rentable answered the request for its robots.txt with something that is not that file (HTTP 200, text/html; charset=utf-8, ${SOME_PAGE.length} bytes, title "Apartments for rent"); the listing page was not requested`,
    );
    expect(r.requests).toEqual([ROBOTS]);
  });

  it("does not read a page for rules although it is labelled text/plain", async () => {
    const r = await reading({ robots: robotsTxt(SOME_PAGE) });
    expect(failed(r, false).message).toMatch(/^Rentable answered the request for its robots\.txt with something that is not that file \(HTTP 200, text\/plain, /);
    expect(r.requests).toEqual([ROBOTS]);
  });

  it("does not read the file's own lines for rules where they come labelled as a page", async () => {
    const r = await reading({ robots: { body: SAVED_ROBOTS, type: "text/html; charset=utf-8" } });
    expect(failed(r, false).message).toBe(
      `Rentable answered the request for its robots.txt with something that is not that file (HTTP 200, text/html; charset=utf-8, ${SAVED_ROBOTS.length} bytes); the listing page was not requested`,
    );
    expect(r.requests).toEqual([ROBOTS]);
  });

  it.each([
    ["and is refused where the page is a check for humans", "<html><body><pre>\nUser-agent: *\nDisallow:\n</pre><p>Please verify you are a human</p></body></html>", true],
    ["and fails where it is another page", "<html><body><h1>Maintenance</h1>\nSitemap: we are moving it\n</body></html>", false],
    ["and fails where the page begins after a blank line", "\n <!doctype html><html><body>\nAllow: /\n</body></html>", false],
  ])("does not take a page labelled text/plain for the file because a line of it reads like a rule, %s", async (_what, body, refused) => {
    const r = await reading({ robots: robotsTxt(body) });
    expect(failed(r, refused).message).toBe(
      refused
        ? `Rentable refused the tracker's request for its robots.txt (HTTP 200, text/plain, ${body.length} bytes). ${NOT_ASKED_AGAIN}`
        : `Rentable answered the request for its robots.txt with something that is not that file (HTTP 200, text/plain, ${body.length} bytes); the listing page was not requested`,
    );
    expect(r.requests).toEqual([ROBOTS]);
  });

  it("takes a robots.txt that begins with a comment and blank lines for the file", async () => {
    const r = await reading({ robots: robotsTxt("\n# What programs may read.\n\nUser-agent: *\nDisallow: /users/\n") });
    expect(r.units).toEqual(UNITS);
    expect(r.requests).toEqual([ROBOTS, PAGE]);
  });

  it("fails on an answer to robots.txt that names no content type", async () => {
    const r = await reading({ robots: { body: SAVED_ROBOTS, type: null } });
    expect(failed(r, false).message).toMatch(/something that is not that file \(HTTP 200, no content type, /);
    expect(r.requests).toEqual([ROBOTS]);
  });

  it.each([
    ["as a page", "text/html"],
    ["as plain text", "text/plain"],
  ])("is refused by a check for humans in the file's place, served %s, and does not ask for the page", async (_how, type) => {
    const r = await reading({ robots: { body: HUMAN_CHECK, type } });
    expect(failed(r, true).message).toBe(
      `Rentable refused the tracker's request for its robots.txt (HTTP 200, ${type}, ${HUMAN_CHECK.length} bytes, title "Just a moment..."). ${NOT_ASKED_AGAIN}`,
    );
    expect(r.requests).toEqual([ROBOTS]);
  });

  it("takes a robots.txt for the file whatever words its rules hold", async () => {
    const r = await reading({ robots: robotsTxt("User-agent: *\nDisallow: /captcha/\nDisallow: /access-denied\n") });
    expect(r.units).toEqual(UNITS);
  });

  it("takes an empty robots.txt for no rules", async () => {
    const r = await reading({ robots: robotsTxt("") });
    expect(r.units).toEqual(UNITS);
  });

  it("fails, as no refusal, where the request for robots.txt gets no answer, and does not ask for the page", async () => {
    const r = await reading({ robots: { throws: new TypeError("fetch failed", { cause: new Error("read ECONNRESET") }) } });
    expect(failed(r, false).message).toBe("Rentable's robots.txt could not be fetched (fetch failed: read ECONNRESET); the listing page was not requested");
    expect(r.requests).toEqual([ROBOTS]);
  });
});

describe("the Rentable reader's second request: the page", () => {
  it.each([401, 403, 429])("is refused by HTTP %i to the page", async (status) => {
    const r = await reading({ page: { status, body: "Too many requests", type: "text/html" } });
    expect(failed(r, true).message).toBe(`Rentable refused the tracker's request for the listing page (HTTP ${status}, text/html, 17 bytes). ${NOT_ASKED_AGAIN}`);
    expect(r.requests).toEqual([ROBOTS, PAGE]);
  });

  it.each([401, 403, 429])("is refused by HTTP %i although the answer holds Rentable's listing: nothing is read from it", async (status) => {
    const r = await reading({ page: { status, body: listing() } });
    expect(failed(r, true).message).toBe(
      `Rentable refused the tracker's request for the listing page (HTTP ${status}, text/html; charset=utf-8, ${listing().length} bytes, title "1250 LaSalle - Chicago, IL apartments for rent"). ${NOT_ASKED_AGAIN}`,
    );
    expect([r.gaps, r.alsoListed, r.logs]).toEqual([[], [], []]);
    expect(r.requests).toEqual([ROBOTS, PAGE]);
  });

  it("fails on a redirect of the page, and does not go where it points", async () => {
    const r = await reading({ page: { status: 302, location: "https://www.rentable.co/chicago-il", type: "text/html" } });
    expect(failed(r, false).message).toBe(`${PAGE} redirects to https://www.rentable.co/chicago-il — not followed`);
    expect(r.requests).toEqual([ROBOTS, PAGE]);
  });

  it("says so where a redirect names no address", async () => {
    const r = await reading({ page: { status: 301, type: "text/html" } });
    expect(failed(r, false).message).toBe(`${PAGE} redirects to an address it does not give — not followed`);
  });

  it.each([404, 410])("fails, as no refusal, where Rentable no longer has the page (HTTP %i)", async (status) => {
    const r = await reading({ page: { status, body: "Not Found", type: "text/html" } });
    expect(failed(r, false).message).toBe(`Rentable no longer has this page (HTTP ${status})`);
  });

  it.each([500, 502, 503])("fails, as no refusal, on HTTP %i to the page", async (status) => {
    const r = await reading({ page: { status, body: "Bad Gateway", type: "text/html" } });
    expect(failed(r, false).message).toBe(`Rentable's listing page could not be read (HTTP ${status})`);
  });

  it.each([
    [500, "Rentable's listing page could not be read (HTTP 500)"],
    [503, "Rentable's listing page could not be read (HTTP 503)"],
    [404, "Rentable no longer has this page (HTTP 404)"],
  ])("reads nothing from an answer with HTTP %i although it holds Rentable's listing", async (status, message) => {
    const r = await reading({ page: { status, body: listing() } });
    expect(failed(r, false).message).toBe(message);
    expect([r.gaps, r.alsoListed, r.logs]).toEqual([[], [], []]);
    expect(r.requests).toEqual([ROBOTS, PAGE]);
  });

  it("is refused by a check for humans served in the page's place", async () => {
    const r = await reading({ page: { body: HUMAN_CHECK, type: "text/html; charset=UTF-8" } });
    expect(failed(r, true).message).toBe(
      `Rentable refused the tracker's request for the listing page (HTTP 200, text/html; charset=UTF-8, ${HUMAN_CHECK.length} bytes, title "Just a moment..."). ${NOT_ASKED_AGAIN}`,
    );
  });

  // The same check sent with another status is the same refusal: it is the answer's words that say so.
  it.each([503, 500, 520, 202, 404, 410, 302])("is refused by a check for humans sent for the page with HTTP %i", async (status) => {
    const r = await reading({ page: { status, body: HUMAN_CHECK, type: "text/html; charset=UTF-8" } });
    expect(failed(r, true).message).toBe(
      `Rentable refused the tracker's request for the listing page (HTTP ${status}, text/html; charset=UTF-8, ${HUMAN_CHECK.length} bytes, title "Just a moment..."). ${NOT_ASKED_AGAIN}`,
    );
    expect(r.requests).toEqual([ROBOTS, PAGE]);
  });

  const RECAPTCHA = '\n<script async custom-element="amp-recaptcha-input" src="https://cdn.ampproject.org/v0/amp-recaptcha-input-0.1.js"></script>';

  it("reads a small page that is Rentable's own although it holds the word “recaptcha”", async () => {
    const page = listing({ head: RECAPTCHA });
    expect(page.length).toBeLessThan(20_000);
    const r = await reading({ page });
    expect(r.error).toBeNull();
    expect(r.units).toEqual(UNITS);
  });

  it("knows Rentable's page by its floor plans too, where the head does not name the site", async () => {
    const r = await reading({ page: listing({ head: RECAPTCHA, siteName: null }) });
    expect(r.units).toEqual(UNITS);
  });

  it("knows Rentable's page by the site's name in its head too: without floor plans and with the word “recaptcha” it is no refusal", async () => {
    const page = listing({ head: RECAPTCHA, list: "" });
    expect(page.length).toBeLessThan(20_000);
    const r = await reading({ page });
    expect(failed(r, false).message).toBe("the page lists no floor plans (it has no list of them to read), so nothing is recorded — Rentable's page may have changed");
    // The same page sent with a status that is no answer: an ordinary failure as well.
    const unwell = await reading({ page: { status: 503, body: page } });
    expect(failed(unwell, false).message).toBe("Rentable's listing page could not be read (HTTP 503)");
  });

  it.each([
    ["robots.txt", "robots", [ROBOTS]],
    ["the page", "page", [ROBOTS, PAGE]],
  ] as const)("hands on, as it is, a refusal that the client itself reports for %s", async (_what, which, requests) => {
    const refusal = new SiteBlockedError("the client was refused");
    const r = await reading({ [which]: { throws: refusal } });
    expect(r.error).toBe(refusal);
    expect(r.requests).toEqual(requests);
  });

  it("fails, as no refusal, on a page that is neither Rentable's listing nor a check for humans", async () => {
    const r = await reading({ page: SOME_PAGE });
    expect(failed(r, false).message).toBe(
      `Rentable answered the request for the listing page with something that is not its listing page (HTTP 200, text/html; charset=utf-8, ${SOME_PAGE.length} bytes, title "Apartments for rent")`,
    );
  });

  it("fails, as no refusal, where the request for the page gets no answer, and asks no second time", async () => {
    const r = await reading({ page: { throws: new Error("The operation was aborted due to timeout") } });
    expect(failed(r, false).message).toBe("Rentable's listing page could not be fetched (The operation was aborted due to timeout)");
    expect(r.requests).toEqual([ROBOTS, PAGE]);
  });

  it("pauses a second between its two requests", async () => {
    const r = await reading();
    expect(r.steps).toEqual([`GET ${ROBOTS}`, "pause 1000", `GET ${PAGE}`]);
  });
});

describe("the Rentable reader's words for a failed reading", () => {
  const FAILURES: [string, Given][] = [
    ["robots.txt disallows the page", { robots: robotsTxt("User-agent: *\nDisallow: /\n") }],
    ["robots.txt 403", { robots: { status: 403, body: "Forbidden", type: "text/html" } }],
    ["robots.txt 429", { robots: { status: 429, body: "Slow down", type: "text/html" } }],
    ["robots.txt 503", { robots: { status: 503, type: "text/html" } }],
    ["robots.txt 302", { robots: { status: 302, location: "/login" } }],
    ["robots.txt is a page", { robots: { body: SOME_PAGE, type: "text/html" } }],
    ["robots.txt is a check for humans", { robots: { body: HUMAN_CHECK, type: "text/html" } }],
    ["robots.txt 503 with a check for humans", { robots: { status: 503, body: HUMAN_CHECK, type: "text/html" } }],
    ["robots.txt gets no answer", { robots: { throws: new Error("socket hang up") } }],
    ["the page 403", { page: { status: 403, body: "Forbidden", type: "text/html" } }],
    ["the page 429", { page: { status: 429, body: "Slow down", type: "text/html" } }],
    ["the page 302", { page: { status: 302, location: "/chicago-il" } }],
    ["the page 404", { page: { status: 404, type: "text/html" } }],
    ["the page 502", { page: { status: 502, type: "text/html" } }],
    ["the page is a check for humans", { page: HUMAN_CHECK }],
    ["the page 503 with a check for humans", { page: { status: 503, body: HUMAN_CHECK, type: "text/html" } }],
    ["the page is another page", { page: SOME_PAGE }],
    ["the page gets no answer", { page: { throws: new Error("socket hang up") } }],
    ["the page is too old", { page: listing({ item: itemPage({ dateModified: "2026-12-01" }) }) }],
    ["the page has no list", { page: listing({ list: "" }) }],
  ];

  it.each(FAILURES)("never says that the next scheduled run will ask again: %s", async (_what, given) => {
    const r = await reading(given);
    expect(r.units).toBeNull();
    expect(r.error!.message).not.toMatch(/next scheduled run|will ask again|left alone/i);
    // What a refusal does say holds for this reader: nothing asks again until a person does.
    if (r.error instanceof SiteBlockedError) expect(r.error.message.endsWith(NOT_ASKED_AGAIN)).toBe(true);
    else expect(r.error!.message).not.toContain("refused");
  });

  it.each(FAILURES)("asks for nothing a second time, whatever came back: %s", async (_what, given) => {
    const r = await reading(given);
    expect(r.units).toBeNull();
    // One request for robots.txt and, only where that let the reader pass, one for the page.
    expect(r.requests).toEqual(given.robots ? [ROBOTS] : [ROBOTS, PAGE]);
  });

  it("calls exactly these answers refusals", async () => {
    const refusals: string[] = [];
    for (const [what, given] of FAILURES) if ((await reading(given)).error instanceof SiteBlockedError) refusals.push(what);
    expect(refusals).toEqual([
      "robots.txt disallows the page",
      "robots.txt 403",
      "robots.txt 429",
      "robots.txt is a check for humans",
      "robots.txt 503 with a check for humans",
      "the page 403",
      "the page 429",
      "the page is a check for humans",
      "the page 503 with a check for humans",
    ]);
  });
});

describe("the Rentable reader's address", () => {
  const at = (url: string): BuildingConfig => ({ ...BUILDING, readFrom: { name: "Rentable", url } });

  it.each([
    ["on another host", "https://www.example.com/chicago-il/1250-lasalle"],
    ["on the site's bare name", "https://rentable.co/chicago-il/1250-lasalle"],
    ["on a host that only ends like the site's", "https://www.rentable.co.example.com/chicago-il/1250-lasalle"],
    ["with http:", "http://www.rentable.co/chicago-il/1250-lasalle"],
    ["with a query", "https://www.rentable.co/chicago-il/1250-lasalle?utm_source=tracker"],
    ["with a third segment", "https://www.rentable.co/chicago-il/1250-lasalle/floorplans"],
    ["that is the data the page's script loads", "https://www.rentable.co/properties/101425658/listing-details"],
    ["with one segment", "https://www.rentable.co/chicago-il"],
    ["with a slash at its end", "https://www.rentable.co/chicago-il/1250-lasalle/"],
    ["with a fragment", "https://www.rentable.co/chicago-il/1250-lasalle#floorplans"],
    ["with a port", "https://www.rentable.co:8443/chicago-il/1250-lasalle"],
    ["with a name and password", "https://user:pw@www.rentable.co/chicago-il/1250-lasalle"],
    ["with capitals", "https://www.rentable.co/Chicago-IL/1250-LaSalle"],
  ])("refuses a readFrom.url %s before any request", async (_what, url) => {
    const r = await reading({ building: at(url) });
    const error = failed(r, false);
    expect(error.message).toBe(
      `buildings.json: 1250-lasalle needs readFrom.url to be a listing's address on Rentable, like "https://www.rentable.co/chicago-il/1250-lasalle" (it is ${JSON.stringify(url)})`,
    );
    expect(r.requests).toEqual([]);
    expect(r.steps).toEqual([]);
  });

  it("refuses a building without readFrom before any request", async () => {
    const { readFrom: _none, ...bare } = BUILDING;
    const r = await reading({ building: bare });
    expect(failed(r, false).message).toBe(
      'buildings.json: 1250-lasalle needs readFrom.url to be a listing\'s address on Rentable, like "https://www.rentable.co/chicago-il/1250-lasalle"',
    );
    expect(r.requests).toEqual([]);
  });

  it("asks for the address it is given and for that site's robots.txt, whatever the listing", async () => {
    const other = "https://www.rentable.co/evanston-il/some-other-place";
    const r = await reading({ building: at(other) });
    // The stub has no such page: the reader asked for it once and for nothing else.
    expect(r.requests).toEqual([ROBOTS, other]);
    expect(failed(r, false).message).toBe("Rentable no longer has this page (HTTP 404)");
  });
});

// ---- the page, held to itself ----

/** The reading of a page fails with a plain error that matches. */
function unread(spec: Listing, message: RegExp | string, ref = NOW): void {
  let error: unknown = null;
  try {
    parse(spec, ref);
  } catch (err) {
    error = err;
  }
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(SiteBlockedError);
  if (typeof message === "string") expect((error as Error).message).toBe(message);
  else expect((error as Error).message).toMatch(message);
}
const CHANGED = " — Rentable's page may have changed";
/** One tab of one-bedroom apartments with these rows; the tab counts `count`. */
const oneBeds = (rows: Row[], count: number, says?: string): Tab[] => [{ label: `1 beds (${count})`, groups: [{ title: "1 Bed \u2022 1 Bath", rows, ...(says !== undefined ? { says } : {}) }] }];

describe("a small page written as Rentable writes its own", () => {
  it("reads as the saved one does", () => {
    const page = parse();
    expect(page.listings).toEqual(UNITS);
    expect(page.alsoListed).toEqual([]);
    expect(page.gaps).toEqual([]);
    expect(page.remarks).toEqual([]);
    expect([page.rowCount, page.rented, page.repeated]).toEqual([5, 2, 0]);
    expect(page.updated).toEqual({ day: "2026-12-25", line: null, ageDays: 0 });
  });

  it("reports nothing and logs one line through the adapter", async () => {
    const r = await reading();
    expect(r.units).toEqual(UNITS);
    expect([r.gaps, r.alsoListed, r.recorded, r.observed, r.notices]).toEqual([[], [], 0, 0, 0]);
    expect(r.logs).toEqual(["5 rows on the page → 3 units offered, 0 also listed without a price, 2 rented and left out; Rentable last updated the listing on 2026-12-25 (the day of this reading)"]);
  });
});

describe("the Rentable reader and prices", () => {
  it("records a rent printed without “+” without the flag, and says so", async () => {
    const r = await reading({ page: listing({ tabs: oneBeds([row("0412", "$2,393+"), row("0309", "$1,865")], 2) }) });
    expect(r.units).toEqual([UNIT_0412, { unitNumber: "0309", floorplanName: "1 Bed · 1 Bath", beds: 1, baths: 1, sqft: null, price: 1865, availableDate: "2026-12-25", availableNow: true, url: PAGE }]);
    expect(r.units![1]).not.toHaveProperty("priceFrom");
    expect(r.gaps).toEqual(["Rentable printed 1 rent without its usual “+” (unit 0309); it is still shown as a starting price."]);
  });

  it("names the units where several rents are printed without “+”", () => {
    const page = parse({ tabs: oneBeds([row("0309", "$1,865"), row("0412", "$2,393"), row("0511", "$2,633+")], 3) });
    expect(page.listings.map((u) => u.priceFrom)).toEqual([undefined, undefined, true]);
    expect(page.gaps).toEqual(["Rentable printed 2 rents without its usual “+” (units 0309 and 0412); they are still shown as starting prices."]);
  });

  it("names the first six units where many rents are printed without “+”", () => {
    const numbers = ["0301", "0302", "0303", "0304", "0305", "0306", "0307", "0308"];
    const page = parse({ tabs: oneBeds(numbers.map((n) => row(n, "$2,000")), 8) });
    expect(page.gaps).toEqual(["Rentable printed 8 rents without its usual “+” (units 0301, 0302, 0303, 0304, 0305, 0306 and 2 more); they are still shown as starting prices."]);
  });

  it.each([
    ["counts only the rows with a price", 1],
    ["counts every offered row", 2],
  ])("lists a row priced “$Ask” without a price, and the counts still hold where the page %s", async (_how, count) => {
    const r = await reading({ page: listing({ tabs: oneBeds([row("0412", "$2,393+"), row("0309", "$Ask", "Available Jan 21<sup>st</sup>, 2027")], count, `${count} Available`) }) });
    expect(r.error).toBeNull();
    expect(r.units).toEqual([UNIT_0412]);
    expect(r.alsoListed).toEqual([
      { unitNumber: "0309", floorplanName: "1 Bed · 1 Bath", beds: 1, baths: 1, sqft: null, availableDate: "2027-01-21", availableNow: false, url: PAGE, note: "Rentable shows no price for it (“$Ask”)" },
    ]);
    AlsoListedSchema.parse(r.alsoListed[0]);
    expect(r.alsoListed[0]).not.toHaveProperty("price");
    expect(r.logs.at(-1)).toMatch(/^2 rows on the page → 1 units offered, 1 also listed without a price, 0 rented and left out; /);
  });

  it.each(["Call for pricing", "Ask", "$Ask", "Contact us", "2,139+", "$ TBD", "N/A"])("takes no price from a cell that reads “%s”: the row is listed without one", (cell) => {
    const page = parse({ tabs: oneBeds([row("0309", cell)], 1) });
    expect(page.listings).toEqual([]);
    expect(page.alsoListed.map((a) => a.note)).toEqual([`Rentable shows no price for it (“${cell}”)`]);
  });

  it.each(["From $2,139", "$2,139/mo", "$2,139+/mo", "$2,139 + fees", "$2,139 USD", "$ 2,139 per month", "$1,994 or $2,431", "Now $2,139+ (was $2,300+)"])(
    "fails on an amount printed in a form it does not take (“%s”): the row is not passed off as one without a price",
    (cell) => {
      // Taken for "no price", a page that printed every rent so would read as eleven apartments that lost theirs.
      unread({ tabs: oneBeds([row("0412", "$2,393+"), row("0309", cell)], 2) }, `the row of unit 0309 prints its price as “${cell}”, which does not read as one rent${CHANGED}`);
    },
  );

  it("fails so through the adapter too, and records nothing of the page", async () => {
    const r = await reading({ page: listing({ tabs: oneBeds([row("0412", "$2,393+"), row("0309", "From $1,865")], 2) }) });
    expect(failed(r, false).message).toBe(`the row of unit 0309 prints its price as “From $1,865”, which does not read as one rent${CHANGED}`);
    expect([r.alsoListed, r.gaps, r.requests]).toEqual([[], [], [ROBOTS, PAGE]]);
  });

  it("says plainly where a row prints no price at all", () => {
    const page = parse({ tabs: oneBeds([row("0309", "")], 1) });
    expect(page.alsoListed.map((a) => a.note)).toEqual(["Rentable shows no price for it"]);
  });

  it.each(["$1+", "$399+", "$25,001+", "$213,900+", "$0"])("does not take “%s” for a monthly rent: the row is listed without a price", (cell) => {
    const page = parse({ tabs: oneBeds([row("0412", "$2,393+"), row("0309", cell)], 2) });
    expect(page.listings).toEqual([UNIT_0412]);
    expect(page.alsoListed).toEqual([
      { unitNumber: "0309", floorplanName: "1 Bed · 1 Bath", beds: 1, baths: 1, sqft: null, availableDate: "2026-12-25", availableNow: true, url: PAGE, note: `The rent Rentable shows for it (“${cell}”) is not a plausible monthly rent` },
    ]);
  });

  it.each(["$400+", "$25,000+", "$2139+", "$2,139 +"])("reads “%s” as a starting price", (cell) => {
    const page = parse({ tabs: oneBeds([row("0309", cell)], 1) });
    expect(page.listings).toHaveLength(1);
    expect(page.listings[0]!.priceFrom).toBe(true);
    expect(page.listings[0]!.price).toBe(Number(cell.replace(/[^\d]/g, "")));
  });

  it.each([
    ["fifty cents up", "$2,139.50+", 2140],
    ["forty-nine cents down", "$2,139.49", 2139],
  ])("rounds the cents of a rent to the dollar: %s", (_what, cell, price) => {
    expect(parse({ tabs: oneBeds([row("0309", cell)], 1) }).listings.map((u) => u.price)).toEqual([price]);
  });

  it("clips an amount far too long to be a rent in the note that quotes it", () => {
    const page = parse({ tabs: oneBeds([row("0309", `$${"9".repeat(300)}+`)], 1) });
    expect(page.listings).toEqual([]);
    expect(page.alsoListed.map((a) => a.note)).toEqual([`The rent Rentable shows for it (“$${"9".repeat(59)}…”) is not a plausible monthly rent`]);
  });

  it.each(["$1,994 - $2,431", "$1,994+ - $2,431+", "$1,994-$2,431", "$1,994 – $2,431", "$1,994 to $2,431"])("fails on a range in a row's price (“%s”): it does not choose an end", (cell) => {
    unread({ tabs: oneBeds([row("0412", "$2,393+"), row("0309", cell)], 2) }, `the row of unit 0309 prints a range of prices (“${cell}”) where one rent is expected${CHANGED}`);
  });

  it("does not read a rented row's price, whatever it prints, or holds it to print one", () => {
    const rows = [row("0412", "$2,393+"), rented("0309", "$1,994 - $2,431"), rented("0310", "$Ask"), rented("0311", ""), rented("0312", "Call for pricing"), rented("0313", "650 sq ft")];
    const page = parse({ tabs: oneBeds(rows, 1) });
    expect(page.listings).toEqual([UNIT_0412]);
    expect(page.alsoListed).toEqual([]);
    expect(page.gaps).toEqual([]);
    expect(page.rented).toBe(5);
  });
});

describe("the Rentable reader and sizes", () => {
  it.each(["443 ft<sup>2</sup>", "Size: 443 ft<sup>2</sup>", "650 sq ft", "Size: 650", "58 m<sup>2</sup>"])("records no size where a group prints one (“%s”), and says so", async (size) => {
    const tabs: Tab[] = [{ label: "1 beds (2)", groups: [{ title: "1 Bed \u2022 1 Bath", size, rows: [row("0412", "$2,393+"), row("1005", "$1,994+", "Available Jan 21<sup>st</sup>, 2027")] }] }];
    const r = await reading({ page: listing({ tabs }) });
    expect(r.units).toEqual([UNIT_0412, UNIT_1005]);
    for (const u of r.units!) expect(u.sqft).toBeNull();
    expect(r.gaps).toEqual(["Rentable now prints a size for a floor-plan group; the tracker does not record sizes from Rentable."]);
  });

  it("says nothing of sizes where the groups print “Size: N/A”, as the saved page does", () => {
    expect(parse().gaps).toEqual([]);
    expect(SAVED_PAGE).toContain("Size: N/A");
  });

  it("records no size for a row listed without a price either", () => {
    const tabs: Tab[] = [{ label: "1 beds (1)", groups: [{ title: "1 Bed \u2022 1 Bath", size: "443 ft<sup>2</sup>", rows: [row("0309", "$Ask")] }] }];
    expect(parse({ tabs }).alsoListed.map((a) => a.sqft)).toEqual([null]);
  });

  it.each([
    ["650 sq ft", "650 sq ft"],
    ["443 ft2", "443 ft<sup>2</sup>"],
    ["Size: 650", "Size: 650"],
    ["58 m2", "58 m<sup>2</sup>"],
  ])("does not quote a size printed in a row's price cell (%s): the row is listed without a price, and the size is said and not recorded", async (_what, cell) => {
    const r = await reading({ page: listing({ tabs: oneBeds([row("0412", "$2,393+"), row("0309", cell)], 2) }) });
    expect(r.units).toEqual([UNIT_0412]);
    // The whole of what is recorded of the row: no size, and no figure of one in the note's words.
    expect(r.alsoListed).toEqual([
      { unitNumber: "0309", floorplanName: "1 Bed · 1 Bath", beds: 1, baths: 1, sqft: null, availableDate: "2026-12-25", availableNow: true, url: PAGE, note: "Rentable shows no price for it" },
    ]);
    expect(r.gaps).toEqual(["Rentable now prints a size for a floor-plan group; the tracker does not record sizes from Rentable."]);
  });

  it.each(["$2,139+ \u2022 650 sq ft", "$2,139+ 443 ft<sup>2</sup>", "650 sq ft from $2,139"])("fails on a price and a size in one cell (“%s”), and its error quotes neither", async (cell) => {
    const r = await reading({ page: listing({ tabs: oneBeds([row("0412", "$2,393+"), row("0309", cell)], 2) }) });
    const error = failed(r, false);
    expect(error.message).toBe(`the row of unit 0309 prints its price with a size in the same cell, which does not read as one rent${CHANGED}`);
    expect(error.message).not.toMatch(/650|443|2,139/);
    expect([r.alsoListed, r.gaps]).toEqual([[], []]);
  });

  it("fails on a row with a fourth cell, a size's place: it does not guess which cell is the rent", () => {
    unread({ tabs: oneBeds([{ cells: ["Unit 0412", "443 ft<sup>2</sup>", "$2,393+", "Available Now"] }], 1) }, `a unit row under “1 Bed · 1 Bath” has 4 cells where three are expected${CHANGED}`);
  });
});

describe("the Rentable reader and the page's own counts", () => {
  it.each([
    ["more", 3],
    ["fewer", 1],
    ["none", 0],
  ])("fails where a tab counts %s than its rows offer", (_what, count) => {
    unread({ tabs: oneBeds([row("0412", "$2,393+"), row("0309", "$1,865+")], count, "2 Available") }, `the tab “1 beds (${count})” counts ${count} where the rows under it offer 2${CHANGED}`);
  });

  it.each([
    ["more", "3 Available"],
    ["fewer", "1 Available"],
    ["none", "0 Available"],
  ])("fails where a group says %s are available than its rows offer", (_what, says) => {
    unread({ tabs: oneBeds([row("0412", "$2,393+"), row("0309", "$1,865+")], 2, says) }, `the group “1 Bed · 1 Bath” says “${says}” where its rows offer 2${CHANGED}`);
  });

  it("fails where a count lies below the rows that have a price", () => {
    unread(
      { tabs: oneBeds([row("0412", "$2,393+"), row("0309", "$1,865+"), row("0310", "$Ask")], 3, "1 Available") },
      `the group “1 Bed · 1 Bath” says “1 Available” where its rows offer 3 (2 with a price)${CHANGED}`,
    );
  });

  it("fails where a group does not say how many are available", () => {
    unread({ tabs: oneBeds([row("0412", "$2,393+")], 1, "Available") }, `the group “1 Bed · 1 Bath” does not say how many of its apartments are available (it reads “Available”)${CHANGED}`);
  });

  it("fails where a group's bed count is not its tab's", () => {
    const tabs: Tab[] = [{ label: "Studios (1)", groups: [{ title: "1 Bed \u2022 1 Bath", rows: [row("0412", "$2,393+")] }] }];
    unread({ tabs }, `the group “1 Bed · 1 Bath” stands under the tab “Studios (1)”${CHANGED}`);
  });

  it("fails on a tab that is no kind of apartment with its count", () => {
    const tabs: Tab[] = [{ label: "All (1)", groups: [{ title: "1 Bed \u2022 1 Bath", rows: [row("0412", "$2,393+")] }] }];
    unread({ tabs }, `a tab of the floor-plan list reads “All (1)”, not a kind of apartment and its count (“1 beds (8)”)${CHANGED}`);
  });

  it.each(["Penthouse", "1 Bed", "1 Bed \u2022 Den", "Studio \u2022 1 Bath \u2022 Loft", ""])("fails on a group titled “%s”", (title) => {
    const tabs: Tab[] = [{ label: "1 beds (1)", groups: [{ title, rows: [row("0412", "$2,393+")] }] }];
    unread({ tabs }, /^a floor-plan group under “1 beds \(1\)” is titled “.*”, which does not read as “Studio” or a number of beds, with a number of baths — Rentable's page may have changed$/);
  });

  it("reads the beds and baths of each group's title, halves included", () => {
    const tabs: Tab[] = [
      { label: "2 beds (2)", groups: [{ title: "2 Beds \u2022 2 Bath", rows: [row("1713", "$4,134+")] }, { title: "2 Beds \u2022 1.5 Baths", rows: [row("1714", "$3,900+")] }] },
      { label: "3 beds (0)", groups: [] },
    ];
    expect(parse({ tabs }).listings.map((u) => [u.floorplanName, u.beds, u.baths])).toEqual([["2 Beds · 2 Bath", 2, 2], ["2 Beds · 1.5 Baths", 2, 1.5]]);
  });

  it("only logs where the page's data counts other offers, or another lowest price, than its rows", async () => {
    const r = await reading({ page: listing({ item: itemPage({ about: { offers: { offerCount: 11, lowPrice: 1500 } } }) }) });
    expect(r.units).toEqual(UNITS);
    expect(r.gaps).toEqual([]);
    expect(r.logs.slice(0, 2)).toEqual(["the page's data counts 11 offers where its rows offer 3", "the page's data gives $1500 as its lowest price where the lowest in its rows is $1994"]);
  });
});

describe("the Rentable reader and a row's unit and move-in", () => {
  it.each(["Leased", "Occupied", "Rented Out", "Not Available", "Unavailable", "Available Soon", "Available", "Available Jan 21<sup>st</sup>, 2027 or later", "Available Feb 30<sup>th</sup>, 2027", "Jan 21<sup>st</sup>, 2027", ""])(
    "fails on a row whose third cell reads “%s”: neither “Rented” nor offered",
    (state) => {
      unread({ tabs: oneBeds([row("0412", "$2,393+"), row("0309", "$1,865+", state)], 2, "2 Available") }, /^a unit row under “1 Bed · 1 Bath” reads “.*” where “Rented”, “Available Now” or “Available” and a date is expected — Rentable's page may have changed$/);
    },
  );

  // Rentable prints the year of a day in another year ("Jan 21st, 2027", on 25 Dec 2026). A day without one is a
  // day of the reading's year, and is taken so only up to 90 days past or 275 days ahead of the reading.
  const READ_ON = "2027-01-20";
  /** Noon in Chicago on that day. */
  const readOn = (day: string): Date => new Date(`${day}T18:00:00Z`);
  /** One row with this move-in cell, on a page updated and read on that day. */
  const yearless = (state: string, on: string): ReturnType<typeof parse> =>
    parse({ tabs: oneBeds([row("0309", "$1,865+", state)], 1), item: itemPage({ dateModified: on }) }, readOn(on));
  const saidOfYears = (page: ReturnType<typeof parse>): string[] => page.remarks.filter((r) => /without a year/.test(r));

  it.each([
    ["Available Jan 5<sup>th</sup>", "2027-01-05", true],
    ["Available Jan 5", "2027-01-05", true],
    ["Available January 21<sup>st</sup>", "2027-01-21", false],
    ["Available Jan. 20<sup>th</sup>", "2027-01-20", true],
    ["Available Sept 1<sup>st</sup>", "2027-09-01", false],
    ["Available Jan 5 th", "2027-01-05", true],
  ])("takes a move-in day printed without its year (“%s”) for a day of the reading's year, and logs that it did", (state, day, now) => {
    const page = yearless(state, READ_ON);
    // Read on 20 Jan 2027: "Jan 5th" is two weeks past, an apartment that can be moved into now, not one of January 2028.
    expect(page.listings.map((u) => [u.unitNumber, u.availableDate, u.availableNow])).toEqual([["0309", day, now]]);
    expect(saidOfYears(page)).toEqual(["1 move-in day is printed without a year and taken as a day of 2027, the year of this reading"]);
    expect(page.gaps).toEqual([]);
  });

  it("counts the days it took so, and says nothing where every day has its year", () => {
    const rows = [row("0309", "$1,865+", "Available Feb 1<sup>st</sup>"), row("0310", "$1,900+", "Available Mar 5<sup>th</sup>"), row("0311", "$1,950+", "Available Mar 5<sup>th</sup>, 2027"), row("0412", "$2,393+")];
    const page = parse({ tabs: oneBeds(rows, 4), item: itemPage({ dateModified: READ_ON }) }, readOn(READ_ON));
    expect(page.listings.map((u) => u.availableDate)).toEqual(["2027-02-01", "2027-03-05", "2027-03-05", "2027-01-20"]);
    expect(saidOfYears(page)).toEqual(["2 move-in days are printed without a year and taken as days of 2027, the year of this reading"]);
    expect(saidOfYears(parse())).toEqual([]);
  });

  it.each([
    // The edges, both ways: 90 days past and 275 days ahead are read, 91 and 276 are not.
    ["Available Oct 22<sup>nd</sup>", "2027-01-20", "2027-10-22"],
    ["Available Jan 1<sup>st</sup>", "2027-04-01", "2027-01-01"],
    ["Available Dec 31<sup>st</sup>", "2027-03-31", "2027-12-31"],
  ])("reads “%s” on %s as %s: within three months past or nine ahead", (state, on, day) => {
    expect(yearless(state, on).listings.map((u) => u.availableDate)).toEqual([day]);
  });

  it.each([
    ["Available Oct 23<sup>rd</sup>", "2027-01-20", "276 days ahead"],
    ["Available Dec 20<sup>th</sup>", "2027-01-20", "eleven months ahead: or last month, on a page that prints no years"],
    ["Available Jan 1<sup>st</sup>", "2027-04-02", "91 days past"],
    ["Available Jan 21<sup>st</sup>", "2026-12-31", "a day of next January, read in the last hours of December"],
    ["Available Jan 5<sup>th</sup>", "2027-11-28", "next January, on a page that prints no years"],
    ["Available Feb 29<sup>th</sup>", "2027-02-20", "no such day in the reading's year"],
    ["Available Feb 30<sup>th</sup>", "2027-02-20", "no such day"],
  ])("fails on “%s” read on %s (%s): the year is not guessed", (state, on, _why) => {
    unread(
      { tabs: oneBeds([row("0309", "$1,865+", state)], 1), item: itemPage({ dateModified: on }) },
      `a unit row under “1 Bed · 1 Bath” reads “${state.replace(/<\/?sup>/g, "")}” where “Rented”, “Available Now” or “Available” and a date is expected${CHANGED}`,
      readOn(on),
    );
  });

  it.each(["Available Now 5", "Available Now 5, 2027", "Available Soon 5<sup>th</sup>, 2027", "Available Mayday 5, 2027", "Available Janu 5, 2027"])("fails on “%s”: a day by a month's name, or it is no day", (state) => {
    unread({ tabs: oneBeds([row("0309", "$1,865+", state)], 1) }, /^a unit row under “1 Bed · 1 Bath” reads “.*” where “Rented”, “Available Now” or “Available” and a date is expected — Rentable's page may have changed$/);
  });

  it("reads the year a day prints, whatever stands between them, and not the year of the reading", () => {
    // Read in February 2027, a day of January 2027 with its year is that day: the next January would be 2028.
    const rows = [row("0309", "$1,865+", "Available Jan 21 st, 2027"), row("0310", "$1,900+", "Available Jan 21<sup>st</sup> , 2027"), row("0311", "$1,950+", "Available Dec 20<sup>th</sup>, 2026"), row("0312", "$1,990+", "Available Mar 5<sup>th</sup>, 2028")];
    const page = parse({ tabs: oneBeds(rows, 4), item: itemPage({ dateModified: "2027-02-01" }) }, readOn("2027-02-01"));
    expect(page.listings.map((u) => [u.availableDate, u.availableNow])).toEqual([["2027-01-21", true], ["2027-01-21", true], ["2026-12-20", true], ["2028-03-05", false]]);
    expect(saidOfYears(page)).toEqual([]);
  });

  it.each(["Available Jan 21<sup>st</sup>, 2027", "Available January 21, 2027", "Available 1/21/2027", "Available 2027-01-21"])("reads “%s” with the year it prints", (state) => {
    const page = parse({ tabs: oneBeds([row("1005", "$1,994+", state)], 1) });
    expect(page.listings).toEqual([UNIT_1005]);
  });

  it("takes “Rented” in any case for rented", () => {
    const page = parse({ tabs: oneBeds([row("0412", "$2,393+"), row("0309", "$1,865+", "RENTED")], 1, "1 Available") });
    expect(page.listings).toEqual([UNIT_0412]);
    expect(page.rented).toBe(1);
  });

  it.each(["-", "", "0412", "#1435-309", "1435-309", "#1435-309<br>1435 N. Wells St. Unit 309 Chicago IL 60610", "Unit", "Unit 04 12", "Apt 0412"])("fails on an offered row whose first cell reads “%s”: no unit number as Rentable writes one", (first) => {
    unread({ tabs: oneBeds([{ cells: [first, "$2,393+", "Available Now"] }], 1) }, /^an offered row under “1 Bed · 1 Bath” starts “.*” where “Unit” and its number is expected — Rentable's page may have changed$/);
  });

  it("does not hold a rented row to a unit number", () => {
    const page = parse({ tabs: oneBeds([row("0412", "$2,393+"), { cells: ["-", "$1,865+", "Rented"] }], 1) });
    expect(page.listings).toEqual([UNIT_0412]);
  });

  it("keeps a unit number as printed", () => {
    const page = parse({ tabs: oneBeds([row("0007", "$2,393+"), row("PH-2A", "$2,500+")], 2) });
    expect(page.listings.map((u) => u.unitNumber)).toEqual(["0007", "PH-2A"]);
  });

  it.each([
    ["two", ["Unit 0412", "$2,393+"]],
    ["one", ["Unit 0412 $2,393+ Available Now"]],
  ])("fails on a row of %s cells", (_n, cells) => {
    unread({ tabs: oneBeds([{ cells }], 1) }, new RegExp(`^a unit row under “1 Bed · 1 Bath” has ${cells.length} cells where three are expected`));
  });

  it("takes a unit offered in two rows that say the same for one, and logs it", async () => {
    const tabs = oneBeds([row("0412", "$2,393+"), row("1005", "$1,994+", "Available Jan 21<sup>st</sup>, 2027"), row("0412", "$2,393+")], 3);
    const r = await reading({ page: listing({ tabs, item: itemPage({ about: { offers: { offerCount: 2, lowPrice: 1994 } } }) }) });
    expect(r.units).toEqual([UNIT_0412, UNIT_1005]);
    expect(r.logs).toEqual([
      "unit 0412 is offered in a second row that repeats the first: taken as one",
      "3 rows on the page → 2 units offered, 0 also listed without a price, 0 rented and left out, 1 repeating another row; Rentable last updated the listing on 2026-12-25 (the day of this reading)",
    ]);
  });

  it("takes the repeated unit for one whether the page counts its rows or its units", () => {
    const rows = [row("0412", "$2,393+"), row("0412", "$2,393+")];
    expect(parse({ tabs: oneBeds(rows, 2) }).listings).toEqual([UNIT_0412]);
    expect(parse({ tabs: oneBeds(rows, 1, "1 Available") }).listings).toEqual([UNIT_0412]);
  });

  it.each([
    ["price", row("0412", "$2,450+")],
    ["move-in date", row("0412", "$2,393+", "Available Jan 21<sup>st</sup>, 2027")],
    ["“+”", row("0412", "$2,393")],
    ["price, one of them none", row("0412", "$Ask")],
  ])("fails where a unit is offered in two rows that differ in %s: it does not choose", (_what, second) => {
    unread({ tabs: oneBeds([row("0412", "$2,393+"), second], 2) }, /^unit 0412 is offered in two rows that differ \(“1 Bed · 1 Bath”, “\$2,393\+”, “Available Now” and “1 Bed · 1 Bath”, “.*”, “.*”\) — Rentable's page may have changed$/);
  });

  it("fails where a unit is offered under two floor plans", () => {
    const tabs: Tab[] = [
      { label: "Studios (1)", groups: [{ title: "Studio \u2022 1 Bath", rows: [row("0412", "$2,393+")] }] },
      { label: "1 beds (1)", groups: [{ title: "1 Bed \u2022 1 Bath", rows: [row("0412", "$2,393+")] }] },
    ];
    unread({ tabs }, /^unit 0412 is offered in two rows that differ/);
  });
});

describe("the Rentable reader and whose page it is", () => {
  it("fails on a page without a canonical link: Rentable no longer maintains the listing", () => {
    unread({ canonical: null }, "Rentable's page no longer reads as a maintained listing (it has no canonical link)");
  });

  it("fails on a page marked “noindex”", () => {
    unread({ robotsMeta: "noindex" }, "Rentable's page no longer reads as a maintained listing (it is marked “noindex”)");
    unread({ robotsMeta: "NOINDEX, follow" }, "Rentable's page no longer reads as a maintained listing (it is marked “noindex”)");
  });

  it("fails on a page marked “none”, which says “noindex” and more", () => {
    unread({ robotsMeta: "none" }, "Rentable's page no longer reads as a maintained listing (it is marked “noindex”)");
  });

  it("fails, giving both reasons, on a page as Rentable leaves one it no longer maintains", () => {
    unread({ canonical: null, robotsMeta: "noindex" }, "Rentable's page no longer reads as a maintained listing (it has no canonical link, and it is marked “noindex”)");
  });

  it("reads a page that says “index”, and one without the line, as the saved page is", () => {
    expect(parse({ robotsMeta: "index" }).listings).toEqual(UNITS);
    expect(parse({ robotsMeta: null }).listings).toEqual(UNITS);
    expect(SAVED_PAGE).not.toMatch(/<meta[^>]+name="robots"/i);
  });

  it.each([
    "https://www.rentable.co/chicago-il/1250-lasalle-apartments",
    "https://www.rentable.co/chicago-il",
    "https://www.rentable.co/chicago-il/1250-lasalle?page=2",
    "http://www.rentable.co/chicago-il/1250-lasalle",
    "https://www.example.com/chicago-il/1250-lasalle",
  ])("fails where the canonical link is another address (%s)", (canonical) => {
    unread({ canonical }, `Rentable's page no longer reads as a maintained listing (its canonical link is “${canonical}”, not the address asked for)`);
  });

  it.each([`${PAGE}/`, "/chicago-il/1250-lasalle", "HTTPS://WWW.RENTABLE.CO/chicago-il/1250-lasalle"])("takes the canonical link “%s” for the address asked for", (canonical) => {
    expect(parse({ canonical }).listings).toEqual(UNITS);
  });

  it("fails on another building's position: the page is not this building's listing", () => {
    // 1435 N Wells, 400 m to the north-west.
    const item = itemPage({ mainEntity: [{ "@type": "ApartmentComplex", name: "1250 LaSalle", geo: { latitude: "41.9084", longitude: "-87.6345" } }] });
    unread({ item }, /^https:\/\/www\.rentable\.co\/chicago-il\/1250-lasalle is not this building's listing: its data gives the position 41\.9084, -87\.6345, 3\d\d m from 1250 LaSalle's \(more than 250 m\)$/);
  });

  it("reads a position 16 m from the building's, printed as strings or as numbers", () => {
    expect(parse().listings).toEqual(UNITS);
    const item = itemPage({ mainEntity: [{ geo: { latitude: 41.9051919, longitude: -87.633348 } }] });
    expect(parse({ item }).listings).toEqual(UNITS);
  });

  it("holds the position to 250 m of the building's: 249 m away is read, 251 m is not", () => {
    // Due north of the building, as distanceM measures it.
    const north = (metres: number): { lat: number; lon: number } => ({ lat: BUILDING.lat + metres / 110_540, lon: BUILDING.lon });
    const at = (metres: number): Record<string, unknown> => itemPage({ mainEntity: [{ "@type": "ApartmentComplex", geo: { latitude: north(metres).lat, longitude: north(metres).lon } }] });
    expect([249, 251].map((metres) => Math.round(distanceM(BUILDING, north(metres))))).toEqual([249, 251]);
    expect(parse({ item: at(249) }).listings).toEqual(UNITS);
    unread({ item: at(251) }, /^https:\/\/www\.rentable\.co\/chicago-il\/1250-lasalle is not this building's listing: its data gives the position 41\.9075\d+, -87\.6335, 251 m from 1250 LaSalle's \(more than 250 m\)$/);
  });

  it("goes by the position of the first thing the page is about, not by any that would fit", () => {
    const near = { "@type": "ApartmentComplex", name: "1250 LaSalle", geo: { latitude: "41.9051919", longitude: "-87.633348" } };
    const far = { "@type": "ApartmentComplex", name: "1250 LaSalle", geo: { latitude: "41.9084", longitude: "-87.6345" } };
    unread({ item: itemPage({ mainEntity: [far, near] }) }, /is not this building's listing: its data gives the position 41\.9084, -87\.6345, 3\d\d m from 1250 LaSalle's \(more than 250 m\)$/);
    expect(parse({ item: itemPage({ mainEntity: [near, far] }) }).listings).toEqual(UNITS);
  });

  it.each([
    ["no position", itemPage({ mainEntity: [{ "@type": "ApartmentComplex", name: "1250 LaSalle" }] }), "its data gives no position"],
    ["a position that is no numbers", itemPage({ mainEntity: [{ geo: { latitude: "north", longitude: "west" } }] }), "its data gives no position"],
    ["a position off the globe", itemPage({ mainEntity: [{ geo: { latitude: "141.9", longitude: "-87.6" } }] }), "its data gives no position"],
    ["no main entity", itemPage({ mainEntity: [] }), "its data gives no position"],
    ["no “ItemPage” data", null, "it has no “ItemPage” data that can be read"],
  ])("fails on a page with %s: it cannot be told to be this building's", (_what, item, why) => {
    unread({ item }, `${PAGE} is not this building's listing for all the page shows: ${why}`);
  });

  it("fails on two “ItemPage” blocks: it does not choose", () => {
    unread({ dataAfter: [JSON.stringify(itemPage())] }, `the page has 2 “ItemPage” blocks of data where one is expected${CHANGED}`);
  });

  it("only logs another name in the heading", async () => {
    const r = await reading({ page: listing({ heading: "1250 N LaSalle Apartments" }) });
    expect(r.units).toEqual(UNITS);
    expect(r.gaps).toEqual([]);
    expect(r.logs[0]).toBe("the page's heading reads “1250 N LaSalle Apartments”, not “1250 LaSalle”; the position its data gives is the building's, so it is read");
  });

  const FAQ = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "FAQPage",
    dateModified: "2019-01-01",
    mainEntity: [{ "@type": "Question", name: "What is the rent at 1250 LaSalle?", geo: { latitude: "10.5", longitude: "10.5" }, acceptedAnswer: { "@type": "Answer", text: "Rent ranges from $1,994 to $4,695." } }],
  });
  const GALLERY = JSON.stringify({ "@context": "https://schema.org", "@type": "ImageGallery", mainEntity: [{ "@type": "ImageObject", contentUrl: "https://www.example.com/1.jpg", geo: { latitude: 0, longitude: 0 } }] });
  const NEARBY = `
<div class="related-listings"><h2>Nearby Apartments</h2>
  <div class="related-tile inline"><div class="property-tile"><a class="property-tile-large-contents" href="/chicago-il/another-building">
    <div class="property-tile-info-container"><div class="property-tile-name">Another Building</div><div class="rent-range">$1,625 - $2,400</div><div>Studio - 2 Beds \u2022 Available Now</div></div></a></div></div>
  <div class="related-tile inline"><div class="property-tile"><a class="property-tile-large-contents" href="/chicago-il/a-third-building">
    <div class="property-tile-info-container"><div class="property-tile-name">A Third Building</div><div class="rent-range">$1,350+</div><div>Unit 0101 \u2022 1 Bed \u2022 1 Bath</div></div></a></div></div>
</div>
<div class="amenity-row"><span class="">Pet Fee:</span> $500.00</div>
<div class="amenity-row"><span class="">Pet Rent:</span> $45.00</div>
<p>Rent at 1250 LaSalle ranges from $1,994 to $4,695 for 443 ft<sup>2</sup> and more.</p>`;

  it("finds the “ItemPage” data by its type, not by its place among the page's blocks", () => {
    const page = parse({ dataBefore: [FAQ, GALLERY] });
    expect(page.listings).toEqual(UNITS);
    expect(page.remarks).toEqual([]);
    expect(page.updated.day).toBe("2026-12-25");
  });

  it("reads the “ItemPage” data from a block that holds several", () => {
    const page = parse({ item: null, dataBefore: [JSON.stringify([JSON.parse(FAQ), itemPage(), JSON.parse(GALLERY)])] });
    expect(page.listings).toEqual(UNITS);
  });

  it("passes over a block of data that is not JSON, and logs it", () => {
    const page = parse({ dataBefore: ["{ not json"], dataAfter: [GALLERY] });
    expect(page.listings).toEqual(UNITS);
    expect(page.remarks).toEqual(["1 block of the page's data (JSON-LD) could not be read as JSON and was passed over"]);
  });

  it("fails where the “ItemPage” block itself is not JSON", () => {
    unread({ item: null, dataBefore: [`${JSON.stringify(itemPage()).slice(0, -1)}`, FAQ] }, `${PAGE} is not this building's listing for all the page shows: it has no “ItemPage” data that can be read`);
  });

  it("reads no rent, size or apartment from the nearby listings and the page's other amounts", async () => {
    const plain = await reading();
    const r = await reading({ page: listing({ dataBefore: [FAQ, GALLERY], body: NEARBY }) });
    expect(r.error).toBeNull();
    expect(r.units).toEqual(UNITS);
    expect([r.gaps, r.alsoListed, r.logs]).toEqual([plain.gaps, plain.alsoListed, plain.logs]);
  });
});

describe("the Rentable reader and the floor-plan list", () => {
  it("fails on a page without the list: nothing is recorded", () => {
    unread({ list: "" }, `the page lists no floor plans (it has no list of them to read), so nothing is recorded${CHANGED}`);
  });

  it("fails on a page with two lists", () => {
    unread({ list: tablistHtml(TABS) + tablistHtml(TABS) }, `the page has 2 lists of floor plans where one is expected${CHANGED}`);
  });

  it("fails on a list without a tab", () => {
    unread({ list: '<amp-selector role="tablist"></amp-selector>' }, `the list of floor plans has no tab${CHANGED}`);
  });

  it("fails on a tab without its panel", () => {
    unread({ list: '<amp-selector role="tablist"><div role="tab">Studios (0)</div></amp-selector>' }, `the tab “Studios (0)” has no panel of floor plans after it${CHANGED}`);
  });

  it("fails on a tab whose panel does not come right after it: it does not look further on for one", () => {
    const list = tablistHtml(TABS).replace('<div role="tabpanel"', '<div class="tabDivider"></div>\n  <div role="tabpanel"');
    expect(list).toContain("tabDivider");
    unread({ list }, `the tab “Studios (1)” has no panel of floor plans after it${CHANGED}`);
  });

  it("fails on a group with two titles: it does not read it by the first", () => {
    const title = '<div class="floor-plan-info-row floor-plan-title">Studio \u2022 1 Bath</div>';
    const list = tablistHtml(TABS).replace(title, `${title}\n          <div class="floor-plan-info-row floor-plan-title">1 Bed \u2022 1 Bath</div>`);
    expect(list.split("floor-plan-title").length - 1).toBe(3);
    unread({ list }, /^a floor-plan group under “Studios \(1\)” is titled “Studio \u2022 1 Bath”, which does not read as “Studio” or a number of beds, with a number of baths — Rentable's page may have changed$/);
  });

  it("fails where unit rows stand outside the list's groups: it would be a shorter list", () => {
    const stray = `<div class="featured-units">${rowHtml(row("0909", "$1,500+"))}</div>`;
    unread({ body: stray }, `the page has 6 unit rows where 5 stand in the groups of its floor-plan list${CHANGED}`);
  });

  it("fails where a floor-plan group stands outside the list", () => {
    const stray = groupHtml({ title: "3 Beds \u2022 2 Bath", rows: [] });
    unread({ body: stray }, `the page has 3 floor-plan groups where 2 stand under the tabs of its floor-plan list${CHANGED}`);
  });

  it("gives an empty list, and no error, where tabs and groups agree that nothing is offered", async () => {
    const tabs: Tab[] = [
      { label: "Studios (0)", groups: [{ title: "Studio \u2022 1 Bath", rows: [rented("0807", "$2,139+")] }] },
      { label: "1 beds (0)", groups: [{ title: "1 Bed \u2022 1 Bath", rows: [rented("0412", "$2,393+"), rented("1005", "$1,994+")] }] },
      { label: "2 beds (0)", groups: [] },
    ];
    const r = await reading({ page: listing({ tabs, item: itemPage({ about: { offers: { offerCount: 0 } } }) }) });
    expect(r.error).toBeNull();
    expect(r.units).toEqual([]);
    // Nothing offered is no reason to ask for anything more: not the page again, not the data its script loads.
    expect(r.requests).toEqual([ROBOTS, PAGE]);
    expect([r.gaps, r.alsoListed]).toEqual([[], []]);
    expect(r.logs).toEqual(["3 rows on the page → 0 units offered, 0 also listed without a price, 3 rented and left out; Rentable last updated the listing on 2026-12-25 (the day of this reading)"]);
  });
});

describe("the Rentable reader and how old the listing is", () => {
  const updatedOn = (day: string): Listing => ({ item: itemPage({ dateModified: day }) });

  it.each([
    ["the day of the reading", "2026-12-25"],
    ["the day before", "2026-12-24"],
    ["2 days before", "2026-12-23"],
  ])("reads a listing last updated %s and says nothing of its age", (_when, day) => {
    const page = parse(updatedOn(day));
    expect(page.listings).toEqual(UNITS);
    expect(page.gaps).toEqual([]);
  });

  it("reads a listing last updated 3 days before, and says how old it is", async () => {
    const r = await reading({ page: listing(updatedOn("2026-12-22")) });
    expect(r.units).toEqual(UNITS);
    expect(r.gaps).toEqual(["Rentable last updated this listing on 2026-12-22, 3 days before this reading: the rents shown may no longer be the ones it offers."]);
    expect(r.logs).toEqual(["5 rows on the page → 3 units offered, 0 also listed without a price, 2 rented and left out; Rentable last updated the listing on 2026-12-22 (3 days before it)"]);
  });

  it("still reads a listing last updated 14 days before", () => {
    const page = parse(updatedOn("2026-12-11"));
    expect(page.listings).toEqual(UNITS);
    expect(page.gaps).toEqual(["Rentable last updated this listing on 2026-12-11, 14 days before this reading: the rents shown may no longer be the ones it offers."]);
  });

  it("does not take a listing last updated 15 days before for today's prices", async () => {
    const r = await reading({ page: listing(updatedOn("2026-12-10")) });
    expect(failed(r, false).message).toBe("Rentable last updated this listing on 2026-12-10, 15 days before this reading: too old to be taken as today's prices");
    expect([r.gaps, r.alsoListed]).toEqual([[], []]);
  });

  it("does not take a listing last updated years before, as the one Rentable no longer maintains", () => {
    unread(updatedOn("2024-04-16"), "Rentable last updated this listing on 2024-04-16, 983 days before this reading: too old to be taken as today's prices");
  });

  it("goes by the Chicago day of the reading", () => {
    // 03:00 UTC on the 26th is still the evening of the 25th in Chicago.
    const page = parse(updatedOn("2026-12-23"), new Date("2026-12-26T03:00:00Z"));
    expect(page.updated.ageDays).toBe(2);
    expect(page.gaps).toEqual([]);
  });

  it("takes a date one day ahead for the day of the reading, and logs it", async () => {
    const r = await reading({ page: listing(updatedOn("2026-12-26")) });
    expect(r.units).toEqual(UNITS);
    expect(r.gaps).toEqual([]);
    expect(r.logs).toEqual([
      "Rentable dates its last update of the listing 2026-12-26, after the day of this reading (2026-12-25): taken as updated on the day of this reading",
      "5 rows on the page → 3 units offered, 0 also listed without a price, 2 rented and left out; Rentable last updated the listing on 2026-12-25 (the day of this reading)",
    ]);
  });

  it("reads the day of a date printed with its time", () => {
    expect(parse({ item: itemPage({ dateModified: "2026-12-22T09:30:00-06:00" }) }).updated).toEqual({ day: "2026-12-22", line: null, ageDays: 3 });
  });

  it("fails where the page gives no date and no “Last Updated” line", () => {
    unread({ item: itemPage({ dateModified: undefined }), updatedLine: null }, "Rentable's page does not say when its listing was last updated, so its prices cannot be taken as today's");
  });

  it.each(["Updated recently", "Updated", "1 hour ago", "Updated -3 days ago"])("fails where there is no date and the line reads “%s”", (line) => {
    unread({ item: itemPage({ dateModified: undefined }), updatedLine: line }, "Rentable's page does not say when its listing was last updated, so its prices cannot be taken as today's");
  });

  const byLine = (line: string, date?: unknown): Listing => ({ item: itemPage({ dateModified: date }), updatedLine: line });

  it.each([
    ["Updated 1 hour ago", 0],
    ["Updated 40 minutes ago", 0],
    ["Updated less than a minute ago", 0],
    ["Updated about 23 hours ago", 0],
    ["Updated 47 hours ago", 1],
    ["Updated 1 day ago", 1],
    ["Updated 2 days ago", 2],
    ["Updated almost 1 hour ago", 0],
    ["Updated almost 1 day ago", 0],
    ["Updated almost 3 days ago", 2],
  ])("without a date, reads “%s” as its least age and says nothing of it", (line, ageDays) => {
    const page = parse(byLine(line));
    expect(page.listings).toEqual(UNITS);
    expect(page.updated).toEqual({ day: null, line, ageDays });
    expect(page.gaps).toEqual([]);
  });

  it.each([
    ["Updated 3 days ago", 3],
    ["Updated 1 week ago", 7],
    ["Updated 2 weeks ago", 14],
    ["Updated almost 1 week ago", 5],
    ["Updated almost 2 weeks ago", 12],
  ])("without a date, reads “%s” and says how old the listing is", (line, ageDays) => {
    const page = parse(byLine(line));
    expect(page.listings).toEqual(UNITS);
    expect(page.gaps).toEqual([`Rentable's page says of this listing “${line}”, ${ageDays} days or more before this reading: the rents shown may no longer be the ones it offers.`]);
  });

  it.each([
    ["Updated 15 days ago", 15],
    ["Updated 3 weeks ago", 21],
    ["Updated 1 month ago", 28],
    ["Updated over 1 month ago", 28],
    ["Updated about 2 months ago", 56],
    ["Updated over 1 year ago", 365],
  ])("without a date, does not take “%s” for today's prices", (line, ageDays) => {
    unread(byLine(line), `Rentable's page says of this listing “${line}”, ${ageDays} days or more before this reading: too old to be taken as today's prices`);
  });

  // "Almost" is a quarter under at the most (a year and nine months reads "almost 2 years"), never a whole unit
  // less: that would take "almost 1 year ago" for today.
  it.each([
    ["Updated almost 1 year ago", 273],
    ["Updated almost 1 month ago", 21],
    ["Updated almost 3 weeks ago", 19],
    ["Updated almost 2 years ago", 638],
  ])("without a date, does not take “%s” for today's prices either", (line, ageDays) => {
    unread(byLine(line), `Rentable's page says of this listing “${line}”, ${ageDays} days or more before this reading: too old to be taken as today's prices`);
  });

  it("takes the “Last Updated” line from the listing's own details only, not from anywhere on the page", () => {
    const elsewhere = '\n<div class="related-tile inline"><p>Last Updated: Updated 1 hour ago</p></div>';
    unread({ item: itemPage({ dateModified: undefined }), updatedLine: null, body: elsewhere }, "Rentable's page does not say when its listing was last updated, so its prices cannot be taken as today's");
  });

  it("goes by the line where the date is no date", () => {
    expect(parse(byLine("Updated 3 days ago", "last Tuesday")).updated).toEqual({ day: null, line: "Updated 3 days ago", ageDays: 3 });
    expect(parse(byLine("Updated 3 days ago", "2026-13-45")).updated.day).toBeNull();
    expect(parse(byLine("Updated 3 days ago", 20261225)).updated.day).toBeNull();
  });

  it("goes by the date where the page gives both", () => {
    expect(parse({ item: itemPage({ dateModified: "2026-12-25" }), updatedLine: "Updated over 1 month ago" }).updated).toEqual({ day: "2026-12-25", line: null, ageDays: 0 });
  });

  it("logs the line where the age was read from it", async () => {
    const r = await reading({ page: listing(byLine("Updated 1 hour ago")) });
    expect(r.logs).toEqual(["5 rows on the page → 3 units offered, 0 also listed without a price, 2 rented and left out; Rentable's page says of the listing “Updated 1 hour ago” and gives no date"]);
  });

  it("judges the saved page by the instant it is given, not by the wall clock", () => {
    // The saved page, read as of three weeks after it was saved, is too old; as of its own day it is read.
    expect(() => parseRentablePage(SAVED_PAGE, PAGE, BUILDING, new Date("2027-01-15T18:00:00Z"))).toThrow("Rentable last updated this listing on 2026-12-25, 21 days before this reading: too old to be taken as today's prices");
    expect(parseRentablePage(SAVED_PAGE, PAGE, BUILDING, NOW).listings).toHaveLength(11);
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AlsoListedSchema,
  BuildingConfigSchema,
  BuildingsConfigSchema,
  UnitListingSchema,
  type AlsoListed,
  type BuildingConfig,
  type UnitListing,
} from "../../shared/src/types";
import { leaseTermsFrom, leo, isWafPage, parseLeoCards, parseLeoInventory, parseLeoPage } from "../src/adapters/leo";
import { FEE_GUIDE_GAP, oldtownpark, parseOldTownParkPage } from "../src/adapters/oldtownpark";
import {
  describeFeeLabel,
  feesForPlan,
  feeTableGap,
  feeTableUnmatchedGap,
  feeTableUrl,
  monthlyAmount,
  parseFeeTable,
  type FeeRow,
  type PlanFacts,
} from "../src/adapters/feeTable";
import {
  cleanPlanName,
  feedSmallPrint,
  flatLeaseTerm,
  leasingUrlForDate,
  marketingPageUrl,
  parseLeaseTable,
  parseMarketingPage,
  sightmap,
} from "../src/adapters/sightmap";
import {
  announcementBar,
  extractSsrData,
  parseSteadFloorplans,
  planPageUrl,
  readPlanRents,
  stead220,
  type PlanRents,
} from "../src/adapters/stead220";
import { SiteBlockedError, type AdapterContext } from "../src/adapters/types";
import { makeFixtureFetch } from "../src/fixtures";

const ROOT = join(import.meta.dirname, "..", "..");
const config = BuildingsConfigSchema.parse(
  JSON.parse(readFileSync(join(ROOT, "buildings.json"), "utf8")),
);
const buildingById = (id: string) => config.buildings.find((b) => b.id === id)!;

/** The moment the current fixtures were captured (2026-11-15, 7:55 am Chicago). */
const CAPTURED = new Date("2026-11-15T13:55:39Z");
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

interface Run {
  listings: UnitListing[];
  alsoListed: AlsoListed[];
  notices: string[];
  logs: string[];
}

function ctxFor(dir: string, into?: Partial<Run>, now: Date = CAPTURED): AdapterContext {
  return {
    fetch: makeFixtureFetch(join(ROOT, "scraper", "fixtures", dir)),
    log: (m) => into?.logs?.push(m),
    now: () => now,
    reportAlsoListed: (row) => into?.alsoListed?.push(row),
    reportNotice: (text) => into?.notices?.push(text),
  };
}

/** When the legacy fixtures were captured (early August 2026). */
const LEGACY_CAPTURED = new Date("2026-08-04T15:00:00Z");

async function run(
  adapter: { scrape: (typeof sightmap)["scrape"] },
  buildingId: string,
  dir = buildingId,
  now: Date = dir.startsWith("legacy-") ? LEGACY_CAPTURED : CAPTURED,
): Promise<Run> {
  const out: Run = { listings: [], alsoListed: [], notices: [], logs: [] };
  out.listings = await adapter.scrape(buildingById(buildingId), ctxFor(dir, out, now));
  for (const l of out.listings) UnitListingSchema.parse(l);
  for (const a of out.alsoListed) AlsoListedSchema.parse(a);
  return out;
}

/** Invariants every adapter's output must satisfy, whatever the site. */
function expectSaneListings(listings: UnitListing[], today = "2026-11-15"): void {
  const seen = new Set<string>();
  for (const l of listings) {
    expect(l.price).toBeGreaterThanOrEqual(400);
    expect(l.price).toBeLessThanOrEqual(25000);
    if (l.priceMax !== undefined) expect(l.priceMax).toBeGreaterThan(l.price);
    if (l.availableDate !== null) expect(l.availableDate).toMatch(ISO_DAY);
    // The flag and the date may never contradict each other.
    if (l.availableNow === false) expect(l.availableDate! > today).toBe(true);
    if (l.availableNow === true) expect(l.availableDate).toBe(today);
    if (l.leaseTerms) {
      const months = l.leaseTerms.map((t) => t.months);
      expect(months).toEqual([...months].sort((a, b) => a - b));
      expect(new Set(months).size).toBe(months.length);
    }
    expect(l.floorplanName).not.toMatch(/[{}\n]|\s{2,}/);
    const key = l.unitNumber ? `u:${l.unitNumber}` : `f:${l.floorplanName}:${l.beds}`;
    expect(seen.has(key)).toBe(false);
    seen.add(key);
  }
}

// ---------------------------------------------------------------------------
// 1225 Old Town — SightMap
// ---------------------------------------------------------------------------

describe("sightmap adapter (1225 Old Town, captured 2026-11-15)", () => {
  it("records EVERY unit the site lists, at the site's own price and lease term", async () => {
    const { listings, logs } = await run(sightmap, "1225-old-town");
    const payload = JSON.parse(
      readFileSync(
        join(ROOT, "scraper/fixtures/1225-old-town/00-app-api-v1-60p7xoklv7n-sightmaps-87594.json"),
        "utf8",
      ),
    ) as { data: { units: { unit_number: string; price: number }[] } };
    // The old lease cap dropped 8 of these 15. Nothing may be dropped now.
    expect(listings).toHaveLength(payload.data.units.length);
    expect(listings).toHaveLength(15);
    for (const raw of payload.data.units) {
      const l = listings.find((x) => x.unitNumber === raw.unit_number)!;
      expect(l.price).toBe(raw.price); // headline price, never re-priced
      expect(l.leaseTermMonths).toBe(18);
    }
    expectSaneListings(listings);
    expect(logs).toContain("15 units in the feed → 15 listed (15 with a lease-term price table), 0 also listed");
  });

  it("attaches the full lease-term price table to every unit", async () => {
    const { listings } = await run(sightmap, "1225-old-town");
    for (const l of listings) {
      expect(l.leaseTerms!.map((t) => t.months)).toEqual([
        2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18,
      ]);
      // The headline price is the table's price at the headline term.
      expect(l.leaseTerms!.find((t) => t.months === l.leaseTermMonths)!.price).toBe(l.price);
    }
    const u0509 = listings.find((l) => l.unitNumber === "0509")!;
    expect(u0509.leaseTerms!.find((t) => t.months === 12)!.price).toBe(4955);
    expect(u0509.leaseTerms!.find((t) => t.months === 13)!.price).toBe(3774);
  });

  it("keeps future move-in units, with their real dates", async () => {
    const { listings } = await run(sightmap, "1225-old-town");
    const future = listings.filter((l) => l.availableNow === false);
    const now = listings.filter((l) => l.availableNow === true);
    expect(future.map((l) => l.unitNumber).sort()).toEqual(
      ["0625", "0701", "0704", "0705", "0718", "0725", "1022", "1505"].sort(),
    );
    expect(now).toHaveLength(7);
    expect(listings.find((l) => l.unitNumber === "0625")).toMatchObject({
      availableDate: "2026-12-26",
      availableNow: false,
      price: 3529,
      beds: 1,
      sqft: 786,
    });
    expect(listings.find((l) => l.unitNumber === "0704")!.availableDate).toBe("2027-01-19");
    // A 12-month lease on 0625 costs exactly its headline price — the unit
    // the old cap threw away as having "no in-cap price".
    const u0625 = listings.find((l) => l.unitNumber === "0625")!;
    expect(u0625.leaseTerms!.find((t) => t.months === 12)!.price).toBe(3529);
  });

  it("links each unit to the site's own apply page for that unit and term", async () => {
    const { listings } = await run(sightmap, "1225-old-town");
    for (const l of listings) {
      expect(l.url).toMatch(/^https:\/\/www\.1225oldtown\.com\/OnlineLeasing\.aspx\?/);
      expect(l.url).toContain("LeaseTerm=18");
      expect(l.url).toContain(`MoveInDate=${l.availableDate}`);
    }
  });

  it("records the mandatory monthly fees the site adds on top of base rent", async () => {
    const { listings } = await run(sightmap, "1225-old-town");
    // The site headlines "$2,482 – $2,612" for 0812: $2,382 base + $100–$230.
    expect(listings.every((l) => l.monthlyFees?.min === 100 && l.monthlyFees?.max === 230)).toBe(true);
  });

  it("picks up the site-wide special and real vacancy dates from the marketing page", async () => {
    const { listings, notices } = await run(sightmap, "1225-old-town");
    expect(notices).toEqual([
      "Limited-Time Offer: Now Offering $1,500 Off Base Rent on Select Units! — Contact us today to schedule a tour.",
    ]);
    // SightMap only says "today" for a vacant unit; the marketing page knows
    // 1308 has been sitting empty since September 1st.
    expect(listings.find((l) => l.unitNumber === "1308")).toMatchObject({
      availableDate: "2026-11-15",
      availableNow: true,
      vacantSince: "2026-09-01",
    });
    // Units that are not vacant yet have no vacancy date.
    expect(listings.filter((l) => l.availableNow === false).every((l) => l.vacantSince === undefined)).toBe(true);
    expect(listings.filter((l) => l.availableNow === true).every((l) => typeof l.vacantSince === "string")).toBe(true);
  });
});

describe("sightmap adapter (marketing page is optional)", () => {
  it("lists every unit even when the marketing page is refused or missing", async () => {
    const base = makeFixtureFetch(join(ROOT, "scraper", "fixtures", "1225-old-town"));
    for (const [body, said] of [
      [new Response('{"message":"Access denied by Imunify360 bot-protection."}', { status: 200 }), /refused the tracker this run \(a bot-protection page\)/],
      [new Response("nope", { status: 403 }), /refused the tracker this run \(HTTP 403\)/],
      [new Response("oops", { status: 500 }), /could not be read this run \(HTTP 500\)/],
      // answers, but with something else: no offers and no dates on it is not "the building has none"
      [
        new Response(`<html><body><h1>We’ll be right back</h1>${"<p>Scheduled maintenance.</p>".repeat(900)}</body></html>`, { status: 200 }),
        /answered this run, but not with its floor-plan page\./,
      ],
    ] as const) {
      const logs: string[] = [];
      const notices: string[] = [];
      const gaps: string[] = [];
      const ctx: AdapterContext = {
        fetch: (async (input: string | URL | Request) =>
          String(input).includes("1225oldtown.com/floorplans") ? body.clone() : base(input)) as typeof fetch,
        log: (m) => logs.push(m),
        now: () => CAPTURED,
        reportNotice: (t) => notices.push(t),
        reportGap: (t) => gaps.push(t),
      };
      const listings = await sightmap.scrape(buildingById("1225-old-town"), ctx);
      expect(listings).toHaveLength(15);
      expect(listings.every((l) => (l.leaseTerms?.length ?? 0) === 17)).toBe(true);
      expect(listings.every((l) => l.vacantSince === undefined)).toBe(true);
      expect(notices).toEqual([]);
      expect(logs.some((m) => m.includes("specials and vacancy dates skipped"))).toBe(true);
      // The snapshot says what is missing and why — an offer that simply
      // vanishes would read as "the building withdrew it".
      expect(gaps).toHaveLength(1);
      expect(gaps[0]).toMatch(said);
      expect(gaps[0]).toMatch(/special offers and “vacant since” dates .* missing from this snapshot/);
    }
  });

  it("reports nothing as unread when the marketing page answers", async () => {
    const gaps: string[] = [];
    const ctx: AdapterContext = { ...ctxFor("1225-old-town"), reportGap: (t) => gaps.push(t) };
    await sightmap.scrape(buildingById("1225-old-town"), ctx);
    expect(gaps).toEqual([]);
  });

  it("parses announcements and vacancy dates out of a marketing page", async () => {
    const { parseMarketingPage } = await import("../src/adapters/sightmap");
    const html = `<html><head>
      <script type="application/ld+json">{"@graph":[{"@type":"ApartmentComplex","jonah:announcements":[
        {"jonah:name":"Two Months Free","jonah:description":"On 14-month leases."},
        {"jonah:name":"Two Months Free","jonah:description":"On 14-month leases."}]}]}</script>
      <script type="application/ld+json">{ not json</script></head><body>
      <script id="jd-fp-data-script-app" type="application/json">${JSON.stringify({
        units: [
          { id_value: "10028890", available_date: 1788238800 },
          { id_value: "10028757", available_date: "1798264800" },
          { id_value: "x", available_date: null },
        ],
      })}</script></body></html>`;
    const extras = parseMarketingPage(html);
    expect(extras.notices).toEqual(["Two Months Free — On 14-month leases."]);
    expect(extras.vacantSince.get("10028890")).toBe("2026-09-01");
    expect(extras.vacantSince.get("10028757")).toBe("2026-12-26");
    expect(extras.vacantSince.has("x")).toBe(false);
    expect(extras.recognised).toBe(true);
    expect(parseMarketingPage("<html></html>")).toEqual({ notices: [], vacantSince: new Map(), recognised: false });
  });
});

describe("sightmap adapter (required charges the site puts no number on)", () => {
  it("names them next to the fees it can add up (the feed as captured on 15 Nov)", async () => {
    const { listings } = await run(sightmap, "1225-old-town");
    for (const l of listings) {
      expect(l.monthlyFees).toEqual({ min: 100, max: 230 });
      expect(l.monthlyFeesUnpriced).toEqual([
        "Utility - Electric - Third Party: Usage-Based (Utilities)",
        "Renters Liability Insurance - Third Party: Varies",
      ]);
    }
  });

  it("does not let base rent pass for the monthly bill when the bundle's amount becomes “Varies” (17 Nov)", async () => {
    // What the building's feed did overnight: the required utility bundle
    // lost its $100–$230, and the total the site headlines fell to base rent.
    const base = makeFixtureFetch(join(ROOT, "scraper", "fixtures", "1225-old-town"));
    const fetchChanged = (async (input: string | URL | Request) => {
      const res = await base(input);
      if (!String(input).includes("/sightmaps/")) return res;
      const body = (await res.json()) as {
        data: { units: { total_additional_expenses: number[]; expense_amounts: Record<string, object> }[] };
      };
      for (const u of body.data.units) {
        u.total_additional_expenses = [0, 0];
        u.expense_amounts["833"] = {
          expense_id: "833",
          min_amount: null,
          max_amount: null,
          amount: null,
          text_amount: "Varies",
          display_amount: "Varies",
        };
      }
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const listings = await sightmap.scrape(buildingById("1225-old-town"), {
      fetch: fetchChanged,
      log: () => {},
      now: () => CAPTURED,
    });
    expect(listings).toHaveLength(15);
    for (const l of listings) {
      UnitListingSchema.parse(l);
      expect(l.monthlyFees).toBeUndefined(); // no amount is published: none is invented
      expect(l.monthlyFeesUnpriced).toEqual([
        "Utility - Electric - Third Party: Usage-Based (Utilities)",
        "Utility Billing Bundle: Varies",
        "Renters Liability Insurance - Third Party: Varies",
      ]);
    }
  });

  it("repeats only what the feed says: nothing optional, included, situational, switched off, one-off — or priced another way", async () => {
    const { unpricedMonthlyCharges } = await import("../src/adapters/sightmap");
    const unit = { id: "1", unit_number: "101", floor_id: "f", floor_plan_id: "p", area: 500, price: 2000, available_on: null };
    const charge = (extra: object) => ({ id: 833, label: "Utility Billing Bundle", is_required: true, frequency: "month", ...extra });
    const withAmount = (expense: object, amount: object | undefined) =>
      unpricedMonthlyCharges({
        ...unit,
        static_expenses: [{ key: "monthly", expenses: [expense] }],
        expense_amounts: amount === undefined ? {} : { "833": amount },
      });
    const varies = { amount: null, text_amount: "Varies", display_amount: "Varies" };
    expect(withAmount(charge({}), varies)).toEqual(["Utility Billing Bundle: Varies"]);
    // a zero beside the word is still "no amount"
    expect(withAmount(charge({}), { amount: "0.00", text_amount: "Varies" })).toEqual(["Utility Billing Bundle: Varies"]);
    for (const [expense, amount] of [
      [charge({ is_required: false }), varies],
      [charge({ is_required: undefined }), varies],
      [charge({ is_enabled: false }), varies],
      [charge({ is_included: true }), { text_amount: "Included" }],
      [charge({ is_situational: true }), varies],
      [charge({ frequency: "one time" }), varies],
      [charge({}), { amount: "100.00" }],
      [charge({}), { amount: 100 }],
      [charge({}), { min_amount: "$1,100.00", max_amount: "$1,300.00" }],
      [charge({}), { percentage_amount: "3.00", display_amount: "3% of Base Rent" }],
      [charge({}), { stepped_amounts: [{ amount: "25.00" }], display_amount: "$25.00 - $35.00" }],
      [charge({}), { amount: null }], // no amount and no words: nothing to repeat
      [charge({}), undefined], // the feed says nothing about what it costs
    ] as const) {
      expect(withAmount(expense, amount)).toEqual([]);
    }
  });

  it("cannot cost the building its prices, whatever shape the feed's charges take next", async () => {
    const { unpricedMonthlyCharges } = await import("../src/adapters/sightmap");
    const unit = { id: "1", unit_number: "101", floor_id: "f", floor_plan_id: "p", area: 500, price: 2000, available_on: null };
    for (const bent of [
      { static_expenses: { monthly: { expenses: [] } } },
      { static_expenses: true },
      { static_expenses: [null, 7, "monthly", { key: "monthly", expenses: { "833": {} } }] },
      { static_expenses: [{ key: "monthly", expenses: [null, 3, { id: {}, label: 833, is_required: true }] }] },
      { static_expenses: [{ key: "monthly", expenses: [{ id: 833, label: "Bundle", is_required: true }] }], expense_amounts: [{ display_amount: 0 }] },
      { static_expenses: [{ key: "monthly", expenses: [{ id: 833, label: "Bundle", is_required: true }] }], expense_amounts: { "833": { display_amount: 0, text_amount: false } } },
    ]) {
      expect(unpricedMonthlyCharges({ ...unit, ...bent })).toEqual([]);
    }
    // and through the whole scrape: one unit's charges bent out of shape, every unit still listed
    const base = makeFixtureFetch(join(ROOT, "scraper", "fixtures", "1225-old-town"));
    const listings = await sightmap.scrape(buildingById("1225-old-town"), {
      fetch: (async (input: string | URL | Request) => {
        const res = await base(input);
        if (!String(input).includes("/sightmaps/")) return res;
        const body = (await res.json()) as { data: { units: { static_expenses: unknown }[] } };
        body.data.units[0]!.static_expenses = { monthly: { expenses: { "833": {} } } };
        return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof fetch,
      log: () => {},
      now: () => CAPTURED,
    });
    expect(listings).toHaveLength(15);
    expect(listings.filter((l) => l.monthlyFeesUnpriced === undefined)).toHaveLength(1);
  });

  it("says nothing about charges for a feed that does not list any", async () => {
    const { unpricedMonthlyCharges } = await import("../src/adapters/sightmap");
    const bare = { id: "1", unit_number: "101", floor_id: "f", floor_plan_id: "p", area: 500, price: 2000, available_on: null };
    expect(unpricedMonthlyCharges(bare)).toEqual([]);
    expect(
      unpricedMonthlyCharges({
        ...bare,
        static_expenses: [
          { key: "monthly", expenses: [{ id: 1, label: "Trash", is_required: true }, { id: 2, label: "Pet Rent", is_required: false }] },
          { key: "other", expenses: [{ id: 3, label: "Application Fee", is_required: true }] },
        ],
        expense_amounts: { "1": { amount: "25.00" }, "2": { text_amount: "Varies" } },
      }),
    ).toEqual([]); // the required monthly one has a number; the others are optional or one-off
  });
});

describe("sightmap adapter (lease-term API behaviour)", () => {
  const payload = (units: object[]) => ({
    data: {
      floors: [],
      floor_plans: [{ id: "p1", name: "S1", bedroom_count: 0, bathroom_count: 1 }],
      units,
    },
  });
  const unit = (over: object) => ({
    id: "u1",
    unit_number: "0901",
    floor_id: "f",
    floor_plan_id: "p1",
    price: 2200,
    area: 500,
    available_on: "2026-12-26",
    display_available_on: "Available Dec 26th",
    display_lease_term: "18 Months",
    leasing_price_url: "https://sightmap.com/app/api/v1/leasing/x/unit/u1?sightmap_id=1&currency_code=USD",
    ...over,
  });

  it("asks for the lease table on the unit's own move-in day", async () => {
    // The real API answers {"options": []} for a not-yet-vacant unit unless
    // the request names a date on/after its move-in day.
    const asked: string[] = [];
    const ctx: AdapterContext = {
      fetch: (async (url: string | URL | Request) => {
        const u = String(url);
        if (!u.includes("/leasing/")) return new Response(JSON.stringify(payload([unit({})])));
        asked.push(u);
        const options = new URL(u).searchParams.get("date") === "2026-12-26"
          ? [
              { lease_term: 12, price: 2450, apply_url: "https://example.com/apply?t=12" },
              { lease_term: 18, price: 2200, apply_url: "https://example.com/apply?t=18" },
            ]
          : [];
        return new Response(JSON.stringify({ data: { default_option: 0, options } }));
      }) as typeof fetch,
      log: () => {},
      now: () => CAPTURED,
    };
    const [l] = await sightmap.scrape({ ...buildingById("1225-old-town") }, ctx);
    expect(asked).toHaveLength(1);
    expect(new URL(asked[0]!).searchParams.get("date")).toBe("2026-12-26");
    expect(l).toMatchObject({
      unitNumber: "0901",
      price: 2200,
      leaseTermMonths: 18,
      leaseTerms: [
        { months: 12, price: 2450 },
        { months: 18, price: 2200 },
      ],
      availableDate: "2026-12-26",
      availableNow: false,
      url: "https://example.com/apply?t=18",
    });
  });

  it("never drops a unit because of its lease term or a failed lease-table request", async () => {
    const logs: string[] = [];
    const ctx: AdapterContext = {
      fetch: (async (url: string | URL | Request) => {
        if (String(url).includes("/leasing/")) return new Response("nope", { status: 500 });
        return new Response(
          JSON.stringify(
            payload([
              unit({ display_lease_term: "24 Months", price: 2100 }),
              unit({ id: "u2", unit_number: "0902", leasing_price_url: null, display_lease_term: null }),
            ]),
          ),
        );
      }) as typeof fetch,
      log: (m) => logs.push(m),
      now: () => CAPTURED,
    };
    const listings = await sightmap.scrape({ ...buildingById("1225-old-town") }, ctx);
    expect(listings.map((l) => l.unitNumber)).toEqual(["0901", "0902"]);
    expect(listings[0]).toMatchObject({ price: 2100, leaseTermMonths: 24 });
    expect(listings[0]!.leaseTerms).toBeUndefined();
    expect(listings[1]!.leaseTermMonths).toBeNull();
    expect(logs.some((m) => m.includes("lease terms for unit 0901 unavailable"))).toBe(true);
  });

  it("flags a vacant unit as available now from either the label or the date", async () => {
    const ctx: AdapterContext = {
      fetch: (async () =>
        new Response(
          JSON.stringify(
            payload([
              unit({ available_on: "2026-11-15", display_available_on: "Available Now", leasing_price_url: null }),
              unit({ id: "u2", unit_number: "0902", available_on: "2026-11-10", display_available_on: null, leasing_price_url: null }),
              unit({ id: "u3", unit_number: "0903", available_on: null, display_available_on: null, leasing_price_url: null }),
            ]),
          ),
        )) as typeof fetch,
      log: () => {},
      now: () => CAPTURED,
    };
    const listings = await sightmap.scrape({ ...buildingById("1225-old-town") }, ctx);
    expect(listings.map((l) => [l.unitNumber, l.availableDate, l.availableNow])).toEqual([
      ["0901", "2026-11-15", true],
      // A date in the past means "now": listed with today's date, like every other building.
      ["0902", "2026-11-15", true],
      ["0903", null, undefined],
    ]);
  });

  it("dates a vacant unit with today even before the feed's daily rebuild", async () => {
    // The feed is rebuilt about 5 am Chicago and stamps vacant units with that day; at
    // 2 am on the 16th it still says the 15th. The unit can be moved into today, the 16th —
    // and its lease table is still asked for with the feed's own date.
    const asked: string[] = [];
    const ctx: AdapterContext = {
      fetch: (async (url: string | URL | Request) => {
        const href = String(url);
        if (!href.includes("/leasing/")) {
          return new Response(JSON.stringify(payload([unit({ available_on: "2026-11-15", display_available_on: "Available Now" })])));
        }
        asked.push(href);
        return new Response(JSON.stringify({ data: { options: [{ lease_term: 18, price: 2200 }] } }));
      }) as typeof fetch,
      log: () => {},
      now: () => new Date("2026-11-16T08:00:00Z"),
    };
    const [l] = await sightmap.scrape({ ...buildingById("1225-old-town") }, ctx);
    expect(l).toMatchObject({ availableDate: "2026-11-16", availableNow: true, leaseTerms: [{ months: 18, price: 2200 }] });
    expect(asked).toHaveLength(1);
    expect(new URL(asked[0]!).searchParams.get("date")).toBe("2026-11-15");
  });

  it("builds dated leasing URLs without disturbing the other parameters", () => {
    const base = "https://sightmap.com/app/api/v1/leasing/x/unit/1?sightmap_id=87594&currency_code=USD";
    expect(leasingUrlForDate(base, "2026-12-26")).toBe(`${base}&date=2026-12-26`);
    expect(leasingUrlForDate(base, null)).toBe(base);
    expect(leasingUrlForDate(base, "12/26/2026")).toBe(base);
  });

  it("parses the documented options shape and tolerates unknown shapes", async () => {
    const t = parseLeaseTable({
      data: {
        default_option: 1,
        options: [
          { lease_term: 18, price: 3774, apply_url: "https://x.example/a?LeaseTerm=18" },
          { lease_term: 12, price: 4955.4, apply_url: "javascript:alert(1)" },
          { lease_term: 99, price: 100 }, // junk row
        ],
      },
    });
    expect(t.terms).toEqual([
      { months: 12, price: 4955 },
      { months: 18, price: 3774 },
    ]);
    expect([...t.applyUrls.keys()]).toEqual([18]);

    const { extractTermPrices } = await import("../src/adapters/sightmap");
    const m1 = extractTermPrices({
      data: { prices: [
        { lease_term: 12, price: 2500 },
        { lease_term: 16, price: 2300 },
        { lease_term: 12, price: 2450 },
      ]},
    });
    expect(m1.get(12)).toBe(2450); // cheapest per term wins
    expect(m1.get(16)).toBe(2300);
    const m2 = extractTermPrices({
      terms: [{ months: "14 Months", rent: "$2,395" }, { months: "15 Months", rent: "$2,295" }],
    });
    expect(m2.get(14)).toBe(2395);
    expect(m2.get(15)).toBe(2295);
    expect(extractTermPrices({ nothing: true }).size).toBe(0);
    expect(parseLeaseTable({ terms: [{ months: 14, rent: 2395 }] }).terms).toEqual([
      { months: 14, price: 2395 },
    ]);
    expect(parseLeaseTable(null).terms).toEqual([]);
  });
});

describe("sightmap adapter (flat pricing: one price per apartment, for one lease length)", () => {
  // The shape The Sinclair's and Exhibit on Superior's feeds had on 11 Dec
  // 2026: pricing_strategy "flat_pricing" with a 12-month term, no choice of
  // lease length, no lease length on the units — and a per-unit leasing API
  // that answers every unit with one option whose lease_term is null.
  const API = "https://sightmap.com/app/api/v1/flat/sightmaps/1";
  const flatBuilding = (adapterOptions: Record<string, unknown> = { sightmapApiUrl: API }) => ({
    ...buildingById("1225-old-town"),
    id: "flat-test",
    url: "https://flat.example/",
    adapterOptions,
  });
  const feed = (over: object = {}, units?: object[]) => ({
    data: {
      floors: [],
      floor_plans: [{ id: "p2", name: "B1", bedroom_count: 2, bathroom_count: 2, bedroom_label: "2 Bed" }],
      pricing_strategy: "flat_pricing",
      flat_pricing_lease_term_months: 12,
      show_lease_term_with_flat_pricing: false,
      leasing: { provider_type: "template_url", show_date_selector: true, show_term_selector: false },
      units: units ?? [
        {
          id: "u1",
          unit_number: "0205",
          floor_id: "f2",
          floor_plan_id: "p2",
          price: 3450,
          area: 821,
          available_on: "2027-02-21",
          display_available_on: "Available Feb 21st",
          display_lease_term: null,
          total_additional_expenses: [0, 0],
          leasing_price_url: "https://sightmap.com/app/api/v1/leasing/z/unit/u1?sightmap_id=1&currency_code=USD",
          leasing_start_dates_url: "https://sightmap.com/app/api/v1/leasing/z/unit/u1/start-dates",
        },
        {
          id: "u2",
          unit_number: "1401",
          floor_id: "f14",
          floor_plan_id: "p2",
          price: 3750,
          area: 899,
          available_on: "2026-11-15",
          display_available_on: "Available Now",
          display_lease_term: null,
          total_additional_expenses: [0, 0],
          leasing_price_url: "https://sightmap.com/app/api/v1/leasing/z/unit/u2?sightmap_id=1&currency_code=USD",
          leasing_start_dates_url: "https://sightmap.com/app/api/v1/leasing/z/unit/u2/start-dates",
        },
      ],
      ...over,
    },
  });
  /** What the real leasing API said for #0205 on 11 Dec. */
  const oneNullOption = (price: number) => ({
    data: {
      default_option: 0,
      options: [{ lease_term: null, display_lease_term: null, price, apply_url: "https://apply.example/x" }],
    },
  });
  const scrapeWith = async (payload: object, building = flatBuilding()) => {
    const asked: string[] = [];
    const logs: string[] = [];
    const gaps: string[] = [];
    const ctx: AdapterContext = {
      fetch: (async (input: string | URL | Request) => {
        const url = String(input);
        asked.push(url);
        if (url === API) return new Response(JSON.stringify(payload));
        if (url.includes("/start-dates")) return new Response(JSON.stringify({ data: ["2027-02-21", "2027-02-22"] }));
        if (url.includes("/leasing/")) return new Response(JSON.stringify(oneNullOption(url.includes("/u1?") ? 3450 : 3750)));
        return new Response("not found", { status: 404 });
      }) as typeof fetch,
      log: (m) => logs.push(m),
      now: () => CAPTURED,
      reportGap: (t) => gaps.push(t),
    };
    const listings = await sightmap.scrape(building, ctx);
    for (const l of listings) UnitListingSchema.parse(l);
    return { listings, asked, logs, gaps };
  };

  it("records the feed's 12-month term on every price and asks for no lease tables it cannot have", async () => {
    const { listings, asked, logs, gaps } = await scrapeWith(feed());
    // One request: the feed. No per-unit lease tables (one empty-term row
    // each, plus the start-dates retry — 4 to 6 wasted requests here, 30+ a
    // day for a real building), and no guessed "/floorplans/" page.
    expect(asked).toEqual([API]);
    expect(gaps).toEqual([]);
    expect(listings).toHaveLength(2);
    for (const l of listings) {
      expect(l.leaseTermMonths).toBe(12);
      expect(l.leaseTerms).toBeUndefined();
      expect(l.url).toBe("https://flat.example/");
      expect(l.monthlyFees).toBeUndefined(); // [0, 0] is "no required fees", not a $0–$0 range
    }
    expect(listings.map((l) => [l.unitNumber, l.price, l.availableDate, l.availableNow])).toEqual([
      ["0205", 3450, "2027-02-21", false],
      ["1401", 3750, "2026-11-15", true],
    ]);
    expect(logs.filter((m) => m.includes("one 12-month lease (flat pricing)"))).toHaveLength(1);
    expect(logs.some((m) => m.includes("empty table"))).toBe(false);
  });

  it("still asks for lease tables when a flat-pricing feed lets the renter choose a lease length", async () => {
    const { listings, asked, logs } = await scrapeWith(feed({ leasing: { show_term_selector: true } }));
    // Asked, found the one empty-term row, asked for the start dates, asked again — and said so.
    expect(asked.filter((u) => u.includes("/leasing/") && !u.includes("/start-dates")).length).toBeGreaterThanOrEqual(2);
    expect(listings.every((l) => l.leaseTermMonths === 12 && l.leaseTerms === undefined)).toBe(true);
    expect(logs.some((m) => m.includes("the site returned an empty table"))).toBe(true);
    expect(logs.some((m) => m.includes("flat pricing"))).toBe(false);
  });

  it("asks as before when the feed does not say whether a lease length can be chosen", async () => {
    const { asked } = await scrapeWith(feed({ leasing: undefined }));
    expect(asked.some((u) => u.includes("/leasing/"))).toBe(true);
  });

  it("lets a unit's own lease length win over the feed-wide one", async () => {
    const base = feed().data.units as Array<Record<string, unknown>>;
    const { listings } = await scrapeWith(feed({}, [{ ...base[0]!, display_lease_term: "6 Months" }, base[1]!]));
    expect(listings.map((l) => l.leaseTermMonths)).toEqual([6, 12]);
  });

  it("records no lease length for a feed that prices any other way, or names no plausible length", () => {
    expect(flatLeaseTerm({ pricing_strategy: "flat_pricing", flat_pricing_lease_term_months: 12 })).toBe(12);
    expect(flatLeaseTerm({ pricing_strategy: "revenue_management", flat_pricing_lease_term_months: 12 })).toBeNull();
    expect(flatLeaseTerm({ pricing_strategy: null, flat_pricing_lease_term_months: 12 })).toBeNull();
    for (const months of [0, 37, 12.5, null, undefined, "12" as unknown as number]) {
      expect(flatLeaseTerm({ pricing_strategy: "flat_pricing", flat_pricing_lease_term_months: months })).toBeNull();
    }
  });

  it("reads a building's own website only where its config names the page", async () => {
    // 1225 Old Town names its floor-plan page and is read as before.
    expect(marketingPageUrl(buildingById("1225-old-town"))).toBe("https://1225oldtown.com/floorplans/");
    expect(marketingPageUrl(flatBuilding())).toBeNull();
    const named = await scrapeWith(feed(), flatBuilding({ sightmapApiUrl: API, marketingPageUrl: "https://flat.example/plans/" }));
    expect(named.asked).toEqual([API, "https://flat.example/plans/"]);
    // That page answered 404 here: said as a gap, like any page that is named and not read.
    expect(named.gaps).toHaveLength(1);
    for (const bad of ["http://flat.example/plans/", "plans/", 42]) {
      expect(() => marketingPageUrl(flatBuilding({ sightmapApiUrl: API, marketingPageUrl: bad }))).toThrow(
        /marketingPageUrl must be an https URL/,
      );
    }
  });
});

describe("sightmap adapter (The Sinclair and Exhibit on Superior, captured 2026-12-11)", () => {
  /** When both feeds were captured: 4:42 am Chicago, 11 Dec 2026. */
  const DEC11 = new Date("2026-12-11T10:42:38Z");
  const scrapeCounting = async (id: string) => {
    const asked: string[] = [];
    const out: Run = { listings: [], alsoListed: [], notices: [], logs: [] };
    const gaps: string[] = [];
    const base = makeFixtureFetch(join(ROOT, "scraper", "fixtures", id));
    const ctx: AdapterContext = {
      ...ctxFor(id, out, DEC11),
      fetch: (async (input: string | URL | Request) => {
        asked.push(String(input));
        return base(input);
      }) as typeof fetch,
      reportGap: (t) => gaps.push(t),
    };
    out.listings = await sightmap.scrape(buildingById(id), ctx);
    for (const l of out.listings) UnitListingSchema.parse(l);
    return { ...out, asked, gaps };
  };

  it("The Sinclair: every apartment, for a 12-month lease, with its move-in date and required fees", async () => {
    const { listings, alsoListed, asked, gaps, logs } = await scrapeCounting("the-sinclair");
    expect(asked).toEqual(["https://sightmap.com/app/api/v1/m1ywyg77wq0/sightmaps/12856"]);
    expect(gaps).toEqual([]);
    expect(alsoListed).toEqual([]);
    expect(listings).toHaveLength(14);
    expectSaneListings(listings, "2026-12-11");
    for (const l of listings) {
      expect(l.leaseTermMonths).toBe(12);
      expect(l.leaseTerms).toBeUndefined();
      // The bundled utility charge has amounts; insurance and electricity only words.
      expect(l.monthlyFees).toEqual({ min: 120, max: 220 });
      expect(l.monthlyFeesUnpriced).toEqual([
        "Renter Provided Liability Insurance: Varies",
        "Utility - Electric Service: 3rd Party",
      ]);
    }
    expect(listings.map((l) => l.beds).sort()).toEqual([0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 3]);
    // Plan names arrive as JSON text in this feed; the plan's own name is kept.
    expect(listings.find((l) => l.unitNumber === "0213")).toMatchObject({
      floorplanName: "Studio-S1",
      beds: 0,
      sqft: 505,
      price: 2412,
      availableDate: "2026-12-15",
      availableNow: false,
    });
    expect(listings.find((l) => l.unitNumber === "0905")).toMatchObject({
      floorplanName: "2 Bed/2 Bath-2D-2",
      beds: 2,
      baths: 2,
      sqft: 1205,
      price: 5348,
      availableDate: "2026-12-11",
      availableNow: true,
    });
    expect(logs.some((m) => m.includes("one 12-month lease (flat pricing)"))).toBe(true);
  });

  it("records the sentences of a feed's small print on the lowest possible rent, and logs where they are not what the config records", async () => {
    /** A building's captured SightMap feed: the one its fixture manifest serves for the feed's address. */
    const capturedFeed = (id: string) => {
      const dir = join(ROOT, "scraper", "fixtures", id);
      const entries = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { match: string; file: string }[];
      const feeds = entries.filter((e) => /\/app\/api\/v1\/[^/]+\/sightmaps\/\d+$/.test(e.match));
      expect(feeds, id).toHaveLength(1);
      return JSON.parse(readFileSync(join(dir, feeds[0]!.file), "utf8")) as { data: Parameters<typeof feedSmallPrint>[0] };
    };
    /** The sentence of The Sinclair's small print, as captured on 11 Dec: in its calculator's small print and its pricing's. */
    const sinclairWords = "Base Rent shown is the lowest possible rental price for the selected apartment home.";
    // Every building read from a SightMap feed: the config records exactly the sentences its captured feed has.
    const ids = config.buildings.filter((b) => b.adapter === "sightmap").map((b) => b.id);
    expect(ids.sort()).toEqual(["1225-old-town", "exhibit-on-superior", "the-sinclair"]);
    for (const id of ids) {
      expect(feedSmallPrint(capturedFeed(id).data), id).toEqual({ sentences: buildingById(id).publishes?.lowestPossibleSentences ?? [], cut: [] });
    }
    expect(feedSmallPrint(capturedFeed("the-sinclair").data).sentences).toEqual([sinclairWords]);
    expect(buildingById("the-sinclair").publishes?.rentIsLowest).toBe(true);
    // A sentence recorded empty, or of spaces alone, is refused: no run would read it, so it would warn for ever.
    const recordedAs = (lowestPossibleSentences: string[]) =>
      BuildingConfigSchema.safeParse({ ...buildingById("the-sinclair"), publishes: { ...buildingById("the-sinclair").publishes, lowestPossibleSentences } }).success;
    expect(recordedAs([sinclairWords])).toBe(true);
    expect(recordedAs([""])).toBe(false);
    expect(recordedAs(["  "])).toBe(false);
    // In every field of small print a feed has, its unit disclaimers however they are kept.
    const sentence = "Rent shown is the lowest possible.";
    for (const data of [
      { calculator_disclaimer: sentence },
      { pricing_disclaimer: { pricing_disclaimer: { long_description: sentence } } },
      { pricing_disclaimer: { pricing_disclaimer: { short_description: sentence } } },
      { disclaimer: sentence },
      { disclaimer_short: sentence },
      { unit_disclaimers: [sentence] },
      { unit_disclaimers: [{ id: 1, text: sentence }] },
      { unit_disclaimers: { "1205": { text: sentence } } },
    ]) {
      expect(feedSmallPrint(data), JSON.stringify(data)).toEqual({ sentences: [sentence], cut: [] });
    }
    expect(feedSmallPrint({ calculator_disclaimer: null, pricing_disclaimer: { pricing_disclaimer: null } })).toEqual({ sentences: [], cut: [] });
    expect(feedSmallPrint({})).toEqual({ sentences: [], cut: [] });
    // Each once, in the order read, and a denial as well as a claim: what they mean is for a person to read.
    expect(
      feedSmallPrint({
        calculator_disclaimer: `*${sinclairWords}\r\nPricing varies.`,
        pricing_disclaimer: { pricing_disclaimer: { long_description: `<p>${sinclairWords}</p><p>Rent shown is not the lowest possible.</p>` } },
      }),
    ).toEqual({ sentences: [sinclairWords, "Rent shown is not the lowest possible."], cut: [] });

    // Every run records what its feed has, whatever the config; its log says where the two differ, and nothing where they agree.
    const readingOf = async (id: string, publishes: BuildingConfig["publishes"], calculatorDisclaimer?: string) => {
      const out: Run = { listings: [], alsoListed: [], notices: [], logs: [] };
      const observed: unknown[] = [];
      const ctx = ctxFor(id, out, DEC11);
      // The captured feed, its calculator's small print replaced where a case gives its own.
      const served: typeof fetch = async (input, init) => {
        const res = await ctx.fetch(input, init);
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (calculatorDisclaimer === undefined || !/\/sightmaps\/\d+$/.test(url)) return res;
        const body = (await res.json()) as { data: Record<string, unknown> };
        body.data.calculator_disclaimer = calculatorDisclaimer;
        return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      };
      await sightmap.scrape(
        { ...buildingById(id), publishes },
        { ...ctx, fetch: served, reportGap: () => {}, reportObserved: (facts) => observed.push(facts) },
      );
      return { observed, logged: out.logs.filter((m) => m.includes("publishes.lowestPossibleSentences")) };
    };
    const start =
      "The site's small print on the lowest possible rent is not what the tracker's settings record (buildings.json, publishes.lowestPossibleSentences): ";
    const sinclair = buildingById("the-sinclair").publishes;
    expect(await readingOf("the-sinclair", sinclair)).toEqual({ observed: [{ lowestPossibleSentences: [sinclairWords] }], logged: [] });
    // Recorded as the site worded it before: the sentence gone and the one in its place quoted, with what the dashboard says.
    const before = "Base Rent shown is the lowest possible rental price.";
    expect(await readingOf("the-sinclair", { ...sinclair, lowestPossibleSentences: [before] })).toEqual({
      observed: [{ lowestPossibleSentences: [sinclairWords] }],
      logged: [
        `${start}it no longer says “${before}”, and it now says “${sinclairWords}” The dashboard says the site calls the rent it advertises for each apartment here the lowest possible for it (publishes.rentIsLowest): check the site, then bring the settings into line.`,
      ],
    });
    // A sentence past the 2,000 characters a run reads of one: recorded as far as it was read, its cut recorded with
    // it, and quoted so.
    const longWords = `${sinclairWords.slice(0, -1)}, ${"and the parking pass is extra ".repeat(70)}to the end.`;
    const longCut = feedSmallPrint({ calculator_disclaimer: longWords }).sentences[0]!;
    expect(longCut.length).toBeLessThan(longWords.length);
    expect(await readingOf("the-sinclair", sinclair, longWords)).toEqual({
      observed: [{ lowestPossibleSentences: [longCut, sinclairWords], cutSentences: [0] }],
      logged: [
        `${start}it says “${longCut}…” The dashboard says the site calls the rent it advertises for each apartment here the lowest possible for it (publishes.rentIsLowest): check the site, then bring the settings into line.`,
      ],
    });
    expect(await readingOf("the-sinclair", { ...sinclair, lowestPossibleSentences: [longWords, sinclairWords] }, longWords)).toEqual({
      observed: [{ lowestPossibleSentences: [longCut, sinclairWords], cutSentences: [0] }],
      logged: [],
    });
    // Exhibit's small print has no sentence with the words in it.
    const exhibit = buildingById("exhibit-on-superior").publishes;
    expect(await readingOf("exhibit-on-superior", exhibit)).toEqual({ observed: [{ lowestPossibleSentences: [] }], logged: [] });
    expect(await readingOf("exhibit-on-superior", { ...exhibit, lowestPossibleSentences: [sinclairWords] })).toEqual({
      observed: [{ lowestPossibleSentences: [] }],
      logged: [
        `${start}it no longer says “${sinclairWords}” The dashboard does not say the site calls the rent it advertises for each apartment here the lowest possible (publishes.rentIsLowest is not set): check the site, then bring the settings into line.`,
      ],
    });
  });

  it("Exhibit on Superior: every apartment, 2027 move-in dates included, for a 12-month lease", async () => {
    const { listings, alsoListed, asked, gaps, logs } = await scrapeCounting("exhibit-on-superior");
    // The feed, then the building's Fees page (the feed lists no monthly charges).
    expect(asked).toEqual(["https://sightmap.com/app/api/v1/40vl6g8lvle/sightmaps/92401", "https://www.rentatexhibit.com/fees"]);
    expect(gaps).toEqual([]);
    expect(alsoListed).toEqual([]);
    expect(listings).toHaveLength(18);
    expectSaneListings(listings, "2026-12-11");
    expect(listings.every((l) => l.leaseTermMonths === 12 && l.leaseTerms === undefined)).toBe(true);
    expect(listings.filter((l) => l.beds === 2)).toHaveLength(12);
    expect(listings.filter((l) => l.availableNow === false).map((l) => [l.unitNumber, l.availableDate])).toEqual([
      ["0205", "2027-02-21"],
      ["0403", "2027-02-12"],
      ["0809", "2027-03-09"],
      ["0910", "2027-03-12"],
      ["1304", "2027-01-28"],
      ["1307", "2027-01-06"],
      ["1404", "2027-01-10"],
      ["1509", "2027-01-22"],
      ["2703", "2027-03-01"],
      ["2904", "2027-01-13"],
      ["3203", "2027-01-27"],
    ]);
    expect(listings.find((l) => l.unitNumber === "0205")).toMatchObject({
      beds: 2,
      baths: 1,
      sqft: 821,
      price: 3450,
    });
    // Plan names: an internal code ("ex2bd05a") or a very long name gives way
    // to the feed's own label for the plan; a note on the photos is dropped.
    expect(Object.fromEntries(listings.map((l) => [l.unitNumber, l.floorplanName]))).toMatchObject({
      "0205": "2Bd/1Ba",
      "0208": "2Bd/2Ba",
      "0403": "1Bd/1Ba",
      "0804": "2 Bed 2 Bath plus Den SE",
      "0809": "2 bedroom 1 bathroom",
      "0910": "10 Convertible N",
      "1001": "2 bedroom 2 bathroom",
      "1007": "07 1 Bed Park View W",
      "2703": "03 Studio East City View",
      "3203": "Junior Convertible",
    });
    // "Junior Convertible" plans, filed as studios, keep their own label — the
    // Fees page prices a Jr. Convertible apart from a Convertible. 0910's name
    // says only "Convertible"; the feed files it as a Junior Convertible.
    expect(listings.filter((l) => /convertible/i.test(l.planType ?? "")).map((l) => [l.unitNumber, l.planType])).toEqual([
      ["0910", "Junior Convertible"],
      ["3203", "Junior Convertible"],
    ]);
    // The required monthly charges (utility bundle + Zentro internet) from the
    // Fees page, by floor plan. 0910 is "10 Convertible N" by name, but the
    // feed files it as a Junior Convertible, and at 478 sq ft it is one.
    expect(Object.fromEntries(listings.map((l) => [l.unitNumber, l.monthlyFees]))).toEqual({
      "0205": { min: 220, max: 220 },
      "0208": { min: 245, max: 245 },
      "0403": { min: 200, max: 200 },
      "0804": { min: 260, max: 260 },
      "0809": { min: 220, max: 220 },
      "0910": { min: 170, max: 170 },
      "1001": { min: 245, max: 245 },
      "1007": { min: 200, max: 200 },
      "1304": { min: 260, max: 260 },
      "1307": { min: 200, max: 200 },
      "1401": { min: 245, max: 245 },
      "1404": { min: 260, max: 260 },
      "1509": { min: 220, max: 220 },
      "1901": { min: 245, max: 245 },
      "2401": { min: 245, max: 245 },
      "2703": { min: 170, max: 170 },
      "2904": { min: 260, max: 260 },
      "3203": { min: 170, max: 170 },
    });
    expect(listings.every((l) => l.monthlyFeesUnpriced === undefined)).toBe(true);
    expect(logs.some((m) => m.startsWith("fee page: 8 floor-plan rows"))).toBe(true);
  });
});

describe("fee table (a building's own page of the charges it requires every month)", () => {
  const FEES_URL = "https://www.rentatexhibit.com/fees";
  const API = "https://sightmap.com/app/api/v1/40vl6g8lvle/sightmaps/92401";
  const DIR = join(ROOT, "scraper", "fixtures", "exhibit-on-superior");
  /** Exhibit's Fees page as it was on 11 Dec 2026. */
  const FEES_HTML = readFileSync(join(DIR, "01-fees.html"), "utf8");
  const DEC11 = new Date("2026-12-11T10:42:38Z");
  /** The den row of the utility + internet table (the first table to list one). */
  const DEN_ROW = /<tr\b[^>]*>(?:(?!<tr\b)[\s\S])*?2 Bedroom \+ Den(?:(?!<tr\b)[\s\S])*?<\/tr>/;
  type Page = string | { status: number; body?: string } | Error;
  type Feed = { data: { units: { unit_number: string; total_additional_expenses?: unknown }[] } };

  /** Exhibit's feed (optionally edited), with its fee page answered by `page`. */
  const scrapeExhibit = async (page: Page, editFeed?: (feed: Feed) => void) => {
    const out: Run = { listings: [], alsoListed: [], notices: [], logs: [] };
    const gaps: string[] = [];
    const base = makeFixtureFetch(DIR);
    const ctx: AdapterContext = {
      ...ctxFor("exhibit-on-superior", out, DEC11),
      fetch: (async (input: string | URL | Request) => {
        const url = String(input);
        if (url === API && editFeed) {
          const feed = (await (await base(input)).json()) as Feed;
          editFeed(feed);
          return new Response(JSON.stringify(feed));
        }
        if (url !== FEES_URL) return base(input);
        if (page instanceof Error) throw page;
        if (typeof page === "string") return new Response(page, { headers: { "content-type": "text/html" } });
        return new Response(page.body ?? "", { status: page.status });
      }) as typeof fetch,
      reportGap: (t) => gaps.push(t),
    };
    out.listings = await sightmap.scrape(buildingById("exhibit-on-superior"), ctx);
    for (const l of out.listings) UnitListingSchema.parse(l);
    const fees = Object.fromEntries(out.listings.map((l) => [l.unitNumber, l.monthlyFees]));
    return { ...out, gaps, fees };
  };
  const rowsOf = (html: string): FeeRow[] => {
    const reading = parseFeeTable(html);
    if (!("rows" in reading)) throw new Error(`not read: ${reading.problem}`);
    return reading.rows;
  };

  it("reads the real page: eight floor-plan rows, each the sum of its two charges", () => {
    expect(rowsOf(FEES_HTML).map((r) => [r.label, r.beds, r.baths, r.den, r.kind, r.total])).toEqual([
      ["Studio", 0, null, false, "studio", 170],
      ["Jr. Convertible", 0, null, false, "junior convertible", 170],
      ["Convertible", 0, null, false, "convertible", 180],
      ["1 Bedroom", 1, null, false, null, 200],
      ["2 Bedroom / 1 Bath", 2, 1, false, null, 220],
      ["2 Bedroom / 2 Bath", 2, 2, false, null, 245],
      ["2 Bedroom + Den", 2, null, true, null, 260],
      ["3 Bedroom / 3 Bath", 3, 3, false, null, 290],
    ]);
    // A table whose header is in its body (no <thead>) is read the same way.
    const noThead = FEES_HTML.replace(/<thead>([\s\S]*?)<\/thead><tbody>/g, "<tbody>$1");
    expect(rowsOf(noThead)).toEqual(rowsOf(FEES_HTML));
  });

  it("a page that changed is not read: a row that does not add up, a cell that is no amount, a renamed header", () => {
    const sumOff = FEES_HTML.replace("$<!-- -->260<!-- -->/month", "$<!-- -->275<!-- -->/month");
    expect(parseFeeTable(sumOff)).toEqual({
      problem: "the table of monthly charges by floor plan changed: its row “2 Bedroom + Den” does not add up ($165 + $95 is not $275)",
    });
    const words = FEES_HTML.replace("$<!-- -->165<!-- -->/month", "Included");
    expect(parseFeeTable(words)).toEqual({
      problem: "the table of monthly charges by floor plan changed: its row “2 Bedroom + Den” is not a label followed by 3 monthly amounts",
    });
    const renamed = FEES_HTML.replace(">Floor plan</th>", ">Apartment type</th>");
    expect(parseFeeTable(renamed)).toEqual({ problem: "no table of monthly charges by floor plan on the page" });
    expect(parseFeeTable("<html><body><p>Fees coming soon</p></body></html>")).toEqual({
      problem: "no table of monthly charges by floor plan on the page",
    });
  });

  it("a page that changed: every apartment still listed at base rent, and the building's page says the charges are missing", async () => {
    const run = await scrapeExhibit(FEES_HTML.replace("$<!-- -->260<!-- -->/month", "$<!-- -->275<!-- -->/month"));
    expect(run.listings).toHaveLength(18);
    expect(run.listings.every((l) => l.monthlyFees === undefined)).toBe(true);
    expect(run.gaps).toEqual([feeTableGap("changed", "")]);
    expect(run.gaps[0]).toBe(
      "The building’s fee page answered this run, but its table of monthly charges by floor plan has changed. The charges the building requires on top of rent every month come from that table, so they are missing from this snapshot: the rents shown are base rent only.",
    );
    expect(run.logs.some((m) => m.includes("does not add up") && m.endsWith("required monthly charges skipped"))).toBe(true);
  });

  it("a fee page that could not be read: said in plain words, refusals as refusals; prices unaffected", async () => {
    const cases: [Page, string][] = [
      [{ status: 404 }, "could not be read this run (HTTP 404)"],
      [{ status: 403 }, "refused the tracker this run (HTTP 403)"],
      [{ status: 429 }, "refused the tracker this run (HTTP 429)"],
      ["<html><title>Just a moment...</title><body>Checking your browser</body></html>", "refused the tracker this run (HTTP 200)"],
      [new Error("socket hang up"), "could not be read this run (the request failed)"],
    ];
    const reference = await scrapeExhibit(FEES_HTML);
    for (const [page, says] of cases) {
      const run = await scrapeExhibit(page);
      expect(run.gaps, says).toHaveLength(1);
      expect(run.gaps[0], says).toContain(`The building’s fee page ${says}.`);
      expect(run.gaps[0], says).toContain("the rents shown are base rent only");
      expect(run.listings.every((l) => l.monthlyFees === undefined), says).toBe(true);
      expect(run.listings.map((l) => [l.unitNumber, l.price, l.availableDate]), says).toEqual(
        reference.listings.map((l) => [l.unitNumber, l.price, l.availableDate]),
      );
    }
  });

  it("a floor plan the page has no row for: only those apartments go without, and they are named", async () => {
    const run = await scrapeExhibit(FEES_HTML.replace(DEN_ROW, ""));
    expect(run.gaps).toEqual([
      "The building’s fee page has no row for one floor plan listed this run: 2BdDen/2Ba (#0804, #1304, #1404, #2904). The charges the building requires on top of rent every month are missing for those apartments: their rents are shown as base rent only.",
    ]);
    for (const unit of ["0804", "1304", "1404", "2904"]) expect(run.fees[unit], unit).toBeUndefined();
    expect(run.listings.filter((l) => l.monthlyFees !== undefined)).toHaveLength(14);
    expect(run.fees["1001"]).toEqual({ min: 245, max: 245 });
    expect(feeTableUnmatchedGap([{ label: "Penthouse", units: ["3501"] }])).toBe(
      "The building’s fee page has no row for one floor plan listed this run: Penthouse (#3501). The charges the building requires on top of rent every month are missing for that apartment: its rent is shown as base rent only.",
    );
  });

  it("a feed that lists its own charges: the fee page's row is shown, never added to the feed's; without a row, the feed's figure stands", async () => {
    const run = await scrapeExhibit(FEES_HTML.replace(DEN_ROW, ""), (feed) => {
      for (const u of feed.data.units) {
        if (u.unit_number === "0205") u.total_additional_expenses = [100, 100];
        if (u.unit_number === "0804") u.total_additional_expenses = [50, 60];
      }
    });
    expect(run.fees["0205"]).toEqual({ min: 220, max: 220 });
    expect(run.fees["0804"]).toEqual({ min: 50, max: 60 });
    expect(run.logs).toContain(
      "the fee page and the feed disagree on the monthly charges for #0205 (feed $100–$100, fee page $220–$220) — the fee page's figure is shown",
    );
    // 0804 has the feed's figure; the other three den apartments have none.
    expect(run.gaps).toHaveLength(1);
    expect(run.gaps[0]).toContain("2BdDen/2Ba (#1304, #1404, #2904)");
  });

  it("matching a plan to a row: the feed's own label decides; the plan's name only when there is no label", () => {
    const rows = rowsOf(FEES_HTML);
    const plan = (over: Partial<PlanFacts>): PlanFacts => ({ bedroom_count: 0, bathroom_count: 1, ...over });
    // Exhibit's 0910: "10 Convertible N" by name, a Junior Convertible by label (and by size).
    expect(feesForPlan(rows, plan({ filter_label: "Junior Convertible", name: "10 Convertible N" }))).toEqual({ min: 170, max: 170 });
    expect(feesForPlan(rows, plan({ filter_label: null, name: "10 Convertible N" }))).toEqual({ min: 180, max: 180 });
    expect(feesForPlan(rows, plan({ filter_label: "Studio", name: "03 Studio East City View" }))).toEqual({ min: 170, max: 170 });
    // A studio of no stated kind, or one that names two: the range over the studio rows.
    expect(feesForPlan(rows, plan({ filter_label: "0 Bed", name: "S1" }))).toEqual({ min: 170, max: 180 });
    expect(feesForPlan(rows, plan({ filter_label: "", name: "Studio/Convertible" }))).toEqual({ min: 170, max: 180 });
    const two = { bedroom_count: 2, bathroom_count: 2 };
    expect(feesForPlan(rows, { ...two, filter_label: "2BdDen/2Ba", name: "2 Bed 2 Bath plus Den SE" })).toEqual({ min: 260, max: 260 });
    expect(feesForPlan(rows, { ...two, filter_label: null, name: "2 Bed 2 Bath plus Den SE" })).toEqual({ min: 260, max: 260 });
    expect(feesForPlan(rows, { ...two, filter_label: "2Bd/2Ba", name: "2 Bed plus Den" })).toEqual({ min: 245, max: 245 });
    expect(feesForPlan(rows, { ...two, filter_label: "Garden 2Bd/2Ba" })).toEqual({ min: 245, max: 245 });
    expect(feesForPlan(rows, { bedroom_count: 2, bathroom_count: 1, filter_label: "2Bd/1Ba" })).toEqual({ min: 220, max: 220 });
    expect(feesForPlan(rows, { bedroom_count: 1, bathroom_count: 1, filter_label: "1Bd/1Ba" })).toEqual({ min: 200, max: 200 });
    // Types the table does not list: no row, no figure.
    expect(feesForPlan(rows, { bedroom_count: 3, bathroom_count: 2, filter_label: "3Bd/2Ba" })).toBeNull();
    expect(feesForPlan(rows, { bedroom_count: 1, bathroom_count: 1, filter_label: "1BdDen/1Ba" })).toBeNull();
    expect(feesForPlan(rows, { bedroom_count: 4, bathroom_count: 3, filter_label: "4Bd/3Ba" })).toBeNull();
  });

  it("amounts and row labels", () => {
    expect(monthlyAmount("$95/month")).toBe(95);
    expect(monthlyAmount("$ 1,050 / mo.")).toBe(1050);
    expect(monthlyAmount("$170")).toBe(170);
    expect(monthlyAmount("$12.50/month")).toBe(12.5);
    for (const no of ["95", "$95–$195", "Included", "$1,05", "", "$95/year", "From $95/month"]) {
      expect(monthlyAmount(no), no).toBeNull();
    }
    expect(describeFeeLabel("2 Bed/2 Bath & Den")).toEqual({ beds: 2, baths: 2, den: true, kind: null });
    expect(describeFeeLabel("Junior Convertible")).toEqual({ beds: 0, baths: null, den: false, kind: "junior convertible" });
    expect(describeFeeLabel("Penthouse")).toEqual({ beds: null, baths: null, den: false, kind: null });
  });

  it("the page is named in the config, as an https URL; a building that names none is not asked", () => {
    const exhibit = buildingById("exhibit-on-superior");
    expect(feeTableUrl(exhibit)).toBe(FEES_URL);
    expect(feeTableUrl(buildingById("the-sinclair"))).toBeNull();
    expect(feeTableUrl(buildingById("1225-old-town"))).toBeNull();
    for (const bad of ["http://www.rentatexhibit.com/fees", "fees", 42]) {
      expect(() => feeTableUrl({ ...exhibit, adapterOptions: { sightmapApiUrl: API, feeTableUrl: bad } })).toThrow(
        /feeTableUrl must be an https URL/,
      );
    }
  });

  it("plan names: an internal code or a note on the photos is not shown", () => {
    expect(cleanPlanName({ name: "ex2bd05a", bedroom_count: 2, filter_label: "2Bd/1Ba" })).toBe("2Bd/1Ba");
    expect(cleanPlanName({ name: "excnv03c", bedroom_count: 0, filter_label: "Junior Convertible" })).toBe("Junior Convertible");
    expect(cleanPlanName({ name: "ex2bd05a", bedroom_count: 2 })).toBe("2 BR");
    expect(cleanPlanName({ name: "2 bedroom 2 bathroom (pics of 2801)", bedroom_count: 2 })).toBe("2 bedroom 2 bathroom");
    for (const kept of ["A1", "S1", "PH1", "Studio-S1", "Penthouse1", "bhra11.1 1 BR, 1 BTH"]) {
      expect(cleanPlanName({ name: kept, bedroom_count: 1, filter_label: "1Bd/1Ba" }), kept).toBe(kept);
    }
    expect(cleanPlanName({ name: '{"name":"bhre3.1 Studio ","provider_id":"30"}', bedroom_count: 0 })).toBe("bhre3.1 Studio");
  });
});

describe("sightmap adapter (rows that are not ordinary units)", () => {
  const plans = [
    { id: "p1", name: "S1", bedroom_count: 0, bathroom_count: 1, bedroom_label: "Studio" },
    // The real payload carries this placeholder: no label, no bathrooms.
    { id: "tmp", name: "TEMP", bedroom_count: 0, bathroom_count: 0, bedroom_label: null, filter_label: "Coming Soon" },
    { id: "cv", name: '{"name":"bhre1.1 Convertible ","provider_id":"28"}', bedroom_count: 0, bathroom_count: 1, bedroom_label: "Studio", filter_label: "bhre1.1 Convertible" },
    { id: "jcv", name: "Jr. Convertible C", bedroom_count: 0, bathroom_count: 1, bedroom_label: "Studio", filter_label: null },
  ];
  const u = (over: object) => ({
    id: "u1",
    unit_number: "0901",
    floor_id: "f",
    floor_plan_id: "p1",
    price: 2200,
    area: 500,
    available_on: "2026-11-15",
    display_available_on: "Available Now",
    display_lease_term: "12 Months",
    leasing_price_url: null,
    ...over,
  });
  const scrape = async (units: object[]) => {
    const alsoListed: AlsoListed[] = [];
    const logs: string[] = [];
    const ctx: AdapterContext = {
      fetch: (async (input: string | URL | Request) =>
        String(input).includes("sightmaps/")
          ? new Response(JSON.stringify({ data: { floors: [], floor_plans: plans, units } }))
          : new Response("", { status: 404 })) as typeof fetch,
      log: (m) => logs.push(m),
      now: () => CAPTURED,
      reportAlsoListed: (row) => alsoListed.push(row),
    };
    const listings = await sightmap.scrape({ ...buildingById("1225-old-town") }, ctx);
    return { listings, alsoListed, logs };
  };

  it("does not file a 'Coming Soon' placeholder plan as a studio", async () => {
    const { listings, alsoListed } = await scrape([
      u({}),
      u({ id: "u2", unit_number: "0902", floor_plan_id: "tmp" }),
    ]);
    expect(listings.map((l) => l.unitNumber)).toEqual(["0901"]);
    expect(alsoListed).toEqual([
      expect.objectContaining({
        unitNumber: "0902",
        beds: null,
        price: 2200,
        note: "Coming Soon — bed count not published",
      }),
    ]);
  });

  it("keeps unpriced and plan-less rows on the record instead of skipping them silently", async () => {
    const { listings, alsoListed, logs } = await scrape([
      u({ price: 0 }),
      u({ id: "u2", unit_number: "0902", floor_plan_id: "missing" }),
    ]);
    expect(listings).toEqual([]);
    expect(alsoListed.map((a) => [a.unitNumber, a.note, a.beds])).toEqual([
      ["0901", "No price published", 0],
      ["0902", "Floor plan not published", null],
    ]);
    expect(logs.filter((m) => m.includes("also-listed"))).toHaveLength(2);
  });

  it("labels convertible plans, which the site files under studios", async () => {
    const { listings } = await scrape([
      u({ floor_plan_id: "cv" }),
      u({ id: "u2", unit_number: "0902" }),
      u({ id: "u3", unit_number: "0903", floor_plan_id: "jcv" }),
    ]);
    expect(listings.map((l) => [l.unitNumber, l.beds, l.planType])).toEqual([
      ["0901", 0, "Convertible"],
      ["0902", 0, undefined],
      ["0903", 0, "Junior Convertible"],
    ]);
  });

  it("asks the start-dates endpoint when the payload's date gets an empty table", async () => {
    const asked: string[] = [];
    const ctx: AdapterContext = {
      fetch: (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("sightmaps/")) {
          return new Response(
            JSON.stringify({
              data: {
                floors: [],
                floor_plans: plans,
                units: [
                  u({
                    available_on: "2026-12-01",
                    display_available_on: "Available Dec 1st",
                    leasing_price_url: "https://sightmap.com/app/api/v1/leasing/x/unit/u1?sightmap_id=1",
                    leasing_start_dates_url: "https://sightmap.com/app/api/v1/leasing/x/unit/u1/start-dates",
                  }),
                ],
              },
            }),
          );
        }
        if (!url.includes("/leasing/")) return new Response("", { status: 404 }); // marketing page
        asked.push(url);
        if (url.includes("start-dates")) {
          return new Response(JSON.stringify({ data: ["2026-12-04", "2026-12-03", "garbage"] }));
        }
        const options =
          new URL(url).searchParams.get("date") === "2026-12-03" ? [{ lease_term: 12, price: 2200 }] : [];
        return new Response(JSON.stringify({ data: { default_option: 0, options } }));
      }) as typeof fetch,
      log: () => {},
      now: () => CAPTURED,
    };
    const [l] = await sightmap.scrape({ ...buildingById("1225-old-town") }, ctx);
    expect(asked.map((a) => new URL(a).searchParams.get("date") ?? "start-dates")).toEqual([
      "2026-12-01",
      "start-dates",
      "2026-12-03",
    ]);
    expect(l!.leaseTerms).toEqual([{ months: 12, price: 2200 }]);
    // The listing still says what the site says about move-in.
    expect(l!.availableDate).toBe("2026-12-01");
  });

  it("keeps lease-term rows above the ordinary rent ceiling (short leases are quoted that high)", () => {
    const t = parseLeaseTable({
      data: { options: [{ lease_term: 2, price: 28174 }, { lease_term: 12, price: 5095 }] },
    });
    expect(t.terms).toEqual([
      { months: 2, price: 28174 },
      { months: 12, price: 5095 },
    ]);
  });
});

describe("sightmap adapter (a feed that is not what it used to be)", () => {
  const plan = (over: object) => ({ id: "p1", name: "S1", bedroom_count: 0, bathroom_count: 1, bedroom_label: "Studio", ...over });
  const unit = (over: object) => ({
    id: "u1",
    unit_number: "0901",
    floor_id: "f",
    floor_plan_id: "p1",
    price: 2200,
    area: 500,
    available_on: "2026-11-15",
    display_available_on: "Available Now",
    display_lease_term: "18 Months",
    leasing_price_url: null,
    ...over,
  });
  const scrape = async (data: object, lease?: (url: string, n: number) => Response) => {
    const alsoListed: AlsoListed[] = [];
    const logs: string[] = [];
    let leaseRequests = 0;
    const ctx: AdapterContext = {
      fetch: (async (input: string | URL | Request) => {
        const href = String(input);
        if (href.includes("/leasing/")) return lease!(href, ++leaseRequests);
        return href.includes("sightmaps/")
          ? new Response(JSON.stringify({ data }))
          : new Response("", { status: 404 });
      }) as typeof fetch,
      log: (m) => logs.push(m),
      now: () => CAPTURED,
      reportAlsoListed: (row) => alsoListed.push(row),
    };
    const listings = await sightmap.scrape({ ...buildingById("1225-old-town") }, ctx);
    for (const l of listings) UnitListingSchema.parse(l);
    for (const a of alsoListed) AlsoListedSchema.parse(a);
    return { listings, alsoListed, logs, leaseRequests: () => leaseRequests };
  };

  it("never returns a listing without a whole bed count — it would sink the whole run", async () => {
    for (const bad of [null, undefined, "1", 1.5, -1]) {
      const { listings, alsoListed } = await scrape({
        floors: [],
        floor_plans: [plan({}), plan({ id: "odd", bedroom_count: bad, bedroom_label: "1 Bed", filter_label: "A1 1 Bed" })],
        units: [unit({}), unit({ id: "u2", unit_number: "0509", floor_plan_id: "odd" })],
      });
      expect(listings.map((l) => l.unitNumber)).toEqual(["0901"]);
      expect(alsoListed).toEqual([
        expect.objectContaining({ unitNumber: "0509", beds: null, price: 2200, note: "A1 1 Bed — bed count not published" }),
      ]);
    }
  });

  it("names a unit by whatever the feed calls it, and never skips one silently", async () => {
    const { listings, alsoListed, logs } = await scrape({
      floors: [],
      floor_plans: [plan({})],
      units: [
        unit({}),
        unit({ id: "u2", unit_number: null, label: "0902" }),
        unit({ id: "u3", unit_number: "", display_unit_number: "APT 0903" }),
        unit({ id: "u4", unit_number: 904 }),
        unit({ id: "u5", unit_number: null }),
      ],
    });
    expect(listings.map((l) => l.unitNumber)).toEqual(["0901", "0902", "0903", "904"]);
    expect(alsoListed).toEqual([
      expect.objectContaining({ unitNumber: null, note: "Unit number not published", price: 2200, beds: 0 }),
    ]);
    expect(logs.join("\n")).toContain("5 units in the feed → 4 listed (0 with a lease-term price table), 1 also listed");
  });

  it("treats a feed in which no unit can be named as a changed feed", async () => {
    await expect(
      scrape({ floors: [], floor_plans: [plan({})], units: [unit({ unit_number: undefined, number: "0901" }), unit({ id: "u2", unit_number: undefined, number: "0902" })] }),
    ).rejects.toThrow(/lists 2 units but none carries a unit number/);
    await expect(scrape({ floors: [] })).rejects.toThrow(/answered without a unit list/);
  });

  it("says so when two units share a number", async () => {
    const { listings, logs } = await scrape({
      floors: [],
      floor_plans: [plan({})],
      units: [unit({}), unit({ id: "u2", price: 2300 }), unit({ id: "u3", unit_number: "0902" })],
    });
    expect(listings.map((l) => l.unitNumber)).toEqual(["0901", "0902"]);
    expect(logs.join("\n")).toContain("1 unit number(s) appear more than once in the feed");
    expect(logs.join("\n")).toContain("3 units in the feed → 2 listed");
  });

  it("stops asking for lease tables once the lease-price API refuses — and keeps every unit", async () => {
    const leasing = "https://sightmap.com/app/api/v1/leasing/x/unit/";
    const units = ["0901", "0902", "0903", "0904", "0905"].map((n, i) =>
      unit({ id: `u${i}`, unit_number: n, leasing_price_url: `${leasing}${i}?sightmap_id=1` }),
    );
    const { listings, logs, leaseRequests } = await scrape({ floors: [], floor_plans: [plan({})], units }, (_url, n) =>
      n <= 2
        ? new Response(JSON.stringify({ data: { options: [{ lease_term: 18, price: 2200 }] } }))
        : new Response("Too many requests", { status: 429 }),
    );
    expect(listings).toHaveLength(5);
    expect(listings.map((l) => (l.leaseTerms ? 1 : 0))).toEqual([1, 1, 0, 0, 0]);
    // The third request was refused; the fourth and fifth were never sent.
    expect(leaseRequests()).toBe(3);
    expect(logs.join("\n")).toContain("the lease-price API refused the request for unit 0903");
    expect(logs.join("\n")).toContain("5 listed (2 with a lease-term price table)");
  });

  it("records a refusal by the API itself as a refusal, whatever shape it takes", async () => {
    const refuse = (body: string, status: number): AdapterContext => ({
      fetch: (async () => new Response(body, { status, headers: { "content-type": "text/html" } })) as typeof fetch,
      log: () => {},
      now: () => CAPTURED,
    });
    const b = { ...buildingById("1225-old-town") };
    await expect(sightmap.scrape(b, refuse("Forbidden", 403))).rejects.toBeInstanceOf(SiteBlockedError);
    await expect(sightmap.scrape(b, refuse("slow down", 429))).rejects.toBeInstanceOf(SiteBlockedError);
    await expect(
      sightmap.scrape(b, refuse("<html><head><title>Just a moment...</title></head><body></body></html>", 200)),
    ).rejects.toBeInstanceOf(SiteBlockedError);
    const down = await sightmap.scrape(b, refuse("Bad gateway", 502)).catch((e: unknown) => e);
    expect(down).not.toBeInstanceOf(SiteBlockedError);
    expect((down as Error).message).toContain("HTTP 502");
  });

  it("shortens a long announcement instead of dropping it", () => {
    const finePrint = " *Offer valid on select homes for a limited time. Restrictions apply; minimum lease term required. Pricing and availability are subject to change without notice. See a leasing associate for complete details and qualifying floor plans.";
    const html = `<script type="application/ld+json">${JSON.stringify({
      "jonah:announcements": [{ "jonah:name": "Now Offering $1,500 Off Base Rent on Select Units!", "jonah:description": `Contact us today.${finePrint}${finePrint}` }],
    })}</script>`;
    const [notice] = parseMarketingPage(html).notices;
    expect(notice!.startsWith("Now Offering $1,500 Off Base Rent on Select Units! — Contact us today.")).toBe(true);
    expect(notice!.length).toBeLessThanOrEqual(301);
    expect(notice!.endsWith("…")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Old Town Park
// ---------------------------------------------------------------------------

describe("oldtownpark adapter (captured 2026-11-15)", () => {
  it("gives every unit its move-in date — 'Available' and M/D/YYYY alike", async () => {
    for (const id of ["old-town-park-1", "old-town-park-2", "old-town-park-3"]) {
      const { listings } = await run(oldtownpark, id);
      expect(listings.length).toBeGreaterThanOrEqual(15);
      expectSaneListings(listings);
      // The regression: future-dated units used to come back with null.
      expect(listings.filter((l) => l.availableDate === null)).toEqual([]);
      expect(listings.some((l) => l.availableNow === false)).toBe(true);
      expect(listings.some((l) => l.availableNow === true)).toBe(true);
      expect(listings.every((l) => /^\d{3,4}$/.test(l.unitNumber ?? ""))).toBe(true);
    }
  });

  it("reads the printed dates exactly (tower 1)", async () => {
    const { listings } = await run(oldtownpark, "old-town-park-1");
    expect(listings).toHaveLength(19);
    const by = (n: string) => listings.find((l) => l.unitNumber === n)!;
    expect(by("2111")).toMatchObject({ availableDate: "2026-12-18", availableNow: false, price: 3359, priceMax: 3514, beds: 1 });
    expect(by("2906")).toMatchObject({ availableDate: "2027-01-22", availableNow: false });
    expect(by("2313")).toMatchObject({ availableDate: "2026-11-15", availableNow: true, price: 2457, priceMax: 2478, beds: 0 });
    expect(by("0619")).toMatchObject({ availableDate: "2026-12-10", beds: 0 });
  });

  it("separates interior from outdoor square footage", async () => {
    const { listings } = await run(oldtownpark, "old-town-park-1");
    const by = (n: string) => listings.find((l) => l.unitNumber === n)!;
    expect(by("1004")).toMatchObject({ sqft: 690, outdoorSqft: 69 }); // "Total SQFT: 759"
    expect(by("2313").sqft).toBe(565);
    expect(by("2313").outdoorSqft).toBeUndefined(); // "Outdoor: 0"
    expect(listings.every((l) => l.sqft !== null)).toBe(true);
  });

  it("deep-links each unit to its page in the leasing portal", async () => {
    const { listings } = await run(oldtownpark, "old-town-park-1");
    const u = listings.find((l) => l.unitNumber === "2313")!;
    expect(u.url).toContain("oldtownpark.securecafe.com");
    expect(u.url).toContain("UnitID=35648567");
    expect(u.url).not.toContain("&amp;");
  });

  it("reports penthouse / townhome rows instead of dropping them, and the site-wide special", async () => {
    const { listings, alsoListed, notices } = await run(oldtownpark, "old-town-park-3");
    expect(listings).toHaveLength(20);
    expect(alsoListed.map((a) => a.unitNumber)).toEqual(["4003", "0105"]);
    expect(alsoListed[0]).toMatchObject({
      beds: null,
      note: "Penthouse — Contact for Pricing",
      sqft: 2039,
      outdoorSqft: 1400,
    });
    expect(alsoListed[0]!.price).toBeUndefined(); // data-rent-min="23599" is not a quote
    expect(alsoListed[1]).toMatchObject({
      beds: null,
      price: 8230,
      priceMax: 8548,
      note: "Townhomes — bed count not published",
    });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("$1,000 Rent Credit");
    // "Inquire" on a button is not "no price": those units stay regular listings.
    expect(listings.find((l) => l.unitNumber === "1703")).toMatchObject({
      price: 2330,
      availableDate: "2026-11-26",
    });
  });

  it("treats a tower with the availability block but no rows as fully leased, not broken", async () => {
    const fullyLeased = `<section><div class="yard__availability"></div>
      <div class="yard__no-results"><h3>ONE Old Town Park is fully leased.</h3></div></section>`;
    const ctx = (html: string): AdapterContext => ({
      fetch: async () => new Response(html, { headers: { "content-type": "text/html" } }),
      log: () => {},
      now: () => CAPTURED,
    });
    await expect(oldtownpark.scrape(buildingById("old-town-park-1"), ctx(fullyLeased))).resolves.toEqual([]);
    // A page with neither rows nor the availability block is not "fully leased".
    await expect(
      oldtownpark.scrape(buildingById("old-town-park-1"), ctx(`<html><body>${"<p>Welcome to our new website</p>".repeat(900)}</body></html>`)),
    ).rejects.toThrow(/page structure may have changed/);
  });

  it("keeps $0 placeholder rows out of the price list but on the record", () => {
    const html = `
      <div class="js-plan-group" data-plan-slug="s1" data-cat="Convertible">
        <div class="yard__unit" data-unit="1501" data-rent-min="3200" data-rent-max="3400">
          Available Now Total SQFT: 565
        </div>
        <div class="yard__unit" data-unit="1502" data-rent-min="0" data-rent-max="0">
          Available Now Total SQFT: 565
        </div>
      </div>`;
    const page = parseOldTownParkPage(html, "https://oldtownpark.com/availability-tower-3", CAPTURED);
    expect(page.listings.map((l) => l.unitNumber)).toEqual(["1501"]);
    expect(page.listings[0]).toMatchObject({ availableDate: "2026-11-15", availableNow: true, priceMax: 3400 });
    expect(page.alsoListed).toEqual([
      expect.objectContaining({ unitNumber: "1502", beds: 0, note: "No price published" }),
    ]);
  });
});

describe("oldtownpark adapter (plan types and integrity checks)", () => {
  const page = (rows: string, bodyClass = "page-availability-tower-3") => `<html>
    <body class="en-US template-availability ${bodyClass}"><div class="yard__availability">${rows}</div></body></html>`;
  const group = (cat: string, feature: string, inner: string) =>
    `<div class="js-plan-group" data-cat="${cat}" data-plan-slug="x"><p class="feature">${feature}</p>${inner}</div>`;
  /** A unit row shaped like the real ones: unit, price element, date label, an empty tag cell. */
  const row = (unit: string, attrs: string, price: string, label = "Available", tag = "") =>
    `<div class="yard__unit bg-white js-plan-row" data-unit="${unit}" ${attrs}>
       <div class="yard__unit__col yard__unit__col--1"><div class="yard__unit__inner">
         <div class="dis-ib"><div class="content"><strong class="large">#${unit}</strong></div></div>
         <div class="dis-ib align-r col-6"><div class="content"><strong class="large">${price}</strong></div></div>
         <div class="col-6"><div class="content"><span class="label ">${label}</span></div></div>
         <div class="col-6"><div class="content align-r">${tag}</div></div>
       </div></div>
       <div class="yard__unit__col yard__unit__col--2">Total SQFT: 915 Indoor: 858 Outdoor: 57</div></div>`;
  const ctx = (html: string, logs: string[] = [], status = 200): AdapterContext => ({
    fetch: async () => new Response(html, { status, headers: { "content-type": "text/html" } }),
    log: (m) => logs.push(m),
    now: () => CAPTURED,
  });
  const T3 = "https://oldtownpark.com/availability-tower-3";
  const realTower3 = (): string =>
    readFileSync(join(ROOT, "scraper/fixtures/old-town-park-3/00-availability-tower-3.html"), "utf8");
  const parsed = (html: string) => parseOldTownParkPage(html, T3, CAPTURED);
  const unitOf = (html: string, unit: string) => parsed(html).listings.find((l) => l.unitNumber === unit);

  it("keeps the site's unit-type label where it says more than the bed count", async () => {
    const { listings } = await run(oldtownpark, "old-town-park-3");
    const by = (n: string) => listings.find((l) => l.unitNumber === n)!;
    // Plan B is a JUNIOR two-bed; it used to pass for a regular 2 BR.
    expect(by("2410")).toMatchObject({ beds: 2, planType: "Jr. 2 Bed", price: 3938 });
    expect(by("0801")).toMatchObject({ beds: 2 });
    expect(by("0801").planType).toBeUndefined(); // a plain "2 Bed"
    expect(by("2605")).toMatchObject({ beds: 0, planType: "Convertible" });
    const t1 = await run(oldtownpark, "old-town-park-1");
    expect(t1.listings.find((l) => l.unitNumber === "0203")).toMatchObject({
      beds: 1,
      planType: "1 Bed + Flex",
    });
  });

  it("trusts the printed price over the data attribute and says so", async () => {
    const logs: string[] = [];
    const html = page(
      group(
        "2-br",
        "2 Bed",
        row("0801", 'data-rent-min="4,096" data-rent-max="4462"', "$4,096 - $4,462") +
          row("0901", 'data-rent-min="4000" data-rent-max="4000"', "$4,512 - $4,904", "11/26/2026"),
      ),
    );
    const listings = await oldtownpark.scrape(buildingById("old-town-park-3"), ctx(html, logs));
    expect(listings.map((l) => [l.unitNumber, l.price, l.priceMax, l.availableDate])).toEqual([
      ["0801", 4096, 4462, "2026-11-15"], // "4,096" in the attribute is still 4096
      ["0901", 4512, 4904, "2026-11-26"],
    ]);
    expect(logs.some((m) => m.includes("unit 0901: page prints $4512 but its data attribute says $4000"))).toBe(true);
    expect(logs.some((m) => m.includes("2 rows on the page → 2 units"))).toBe(true);
  });

  it("reads the rent from the price element only — a promo tag is not a rent", () => {
    const html = realTower3();
    const real = unitOf(html, "1703")!;
    expect(real).toMatchObject({ price: 2330, priceMax: 2369, availableDate: "2026-11-26" });
    // The site prints a promo tag in the row's (today empty) right-hand cell.
    const emptyTagCell = /(data-unit="1703"[\s\S]*?<div class="content content--availability-new align-r">)\s*(<\/div>)/;
    expect(emptyTagCell.test(html)).toBe(true);
    for (const tag of ['<span class="label label--special">$1,000 Rent Credit</span>', "<strong>Save $500</strong>"]) {
      expect(unitOf(html.replace(emptyTagCell, `$1${tag}$2`), "1703")).toMatchObject({
        price: 2330,
        priceMax: 2369,
        availableDate: "2026-11-26",
      });
    }
    // A tag printed as a label BEFORE the date label does not blank the date.
    const withTagFirst = html.replace(
      /(data-unit="1703"[\s\S]*?)(<span class="label ">)/,
      '$1<span class="label label--special">1 Month Free</span> $2',
    );
    expect(unitOf(withTagFirst, "1703")).toMatchObject({ price: 2330, availableDate: "2026-11-26" });
  });

  it("does not mistake a struck-through old price for the top of a range", () => {
    const html = page(group("2-br", "2 Bed", row("1207", 'data-rent-min="3096" data-rent-max="3096"', "<s>$3,396</s> $3,096")));
    const u = unitOf(html, "1207")!;
    expect(u.price).toBe(3096);
    expect(u.priceMax).toBeUndefined();
  });

  it("reads the same prices from the page with every space between tags removed", () => {
    const html = realTower3();
    const minified = html.replace(/>\s+</g, "><").replace(/\s{2,}/g, " ");
    const key = (p: ReturnType<typeof parsed>) =>
      p.listings.map((l) => [l.unitNumber, l.price, l.priceMax, l.availableDate, l.sqft]);
    expect(key(parsed(minified))).toEqual(key(parsed(html)));
    expect(parsed(minified).alsoListed).toHaveLength(2);
  });

  it("lists a unit without a price when the price slot prints words, whatever its hidden data says", () => {
    const html = realTower3();
    // The penthouse really prints "Contact for Pricing" and hides data-rent-min="23599".
    expect(parsed(html).alsoListed.find((a) => a.unitNumber === "4003")).toMatchObject({
      note: "Penthouse — Contact for Pricing",
    });
    for (const wording of ["Inquire for Pricing", "Call for Details", "Price Upon Request", "Pricing Coming Soon"]) {
      const reworded = parsed(html.replace("Contact for Pricing", wording)).alsoListed.find((a) => a.unitNumber === "4003")!;
      expect(reworded.price).toBeUndefined();
      expect(reworded.note).toBe(`Penthouse — ${wording}`);
    }
    // An ordinary unit whose price is withdrawn while its attributes keep the old numbers.
    const withdrawn = page(
      group("2-br", "2 Bed", row("0801", 'data-rent-min="4096" data-rent-max="4462"', "Call for Details") + row("0802", 'data-rent-min="4096" data-rent-max="4462"', "$0")),
    );
    const p = parsed(withdrawn);
    expect(p.listings).toEqual([]);
    expect(p.alsoListed.map((a) => [a.unitNumber, a.beds, a.price, a.note])).toEqual([
      ["0801", 2, undefined, "2 Bed — Call for Details"],
      ["0802", 2, undefined, "2 Bed — No usable price on the site (it shows “$0”)"],
    ]);
  });

  it("says a unit the site has not priced yet has no price, instead of quoting its placeholder as a rent", () => {
    // 23 Nov 2026, tower 3, #2410, newly listed: the price slot printed "$-1" and the row's data said -1.
    const html = page(
      group("jr-2-bed", "Jr. 2 Bed", row("2410", 'data-rent-min="-1" data-rent-max="-1"', "$-1", "12/8/2026") + row("2412", 'data-rent-min="3555" data-rent-max="3671"', "$3,555 - $3,671")),
    );
    const p = parsed(html);
    expect(p.listings.map((l) => [l.unitNumber, l.price, l.priceMax])).toEqual([["2412", 3555, 3671]]);
    expect(p.alsoListed.map((a) => [a.unitNumber, a.beds, a.price, a.availableDate, a.note])).toEqual([
      ["2410", 2, undefined, "2026-12-08", "Jr. 2 Bed — No usable price on the site (it shows “$-1”)"],
    ]);
    const noteFor = (printed: string): string | undefined =>
      parsed(page(group("jr-2-bed", "Jr. 2 Bed", row("2410", 'data-rent-min="-1" data-rent-max="-1"', printed, "12/8/2026")))).alsoListed[0]?.note;
    // Numbers too small to be a rent, however they are printed — one or two of them, any kind of minus.
    for (const printed of ["-1", "$ 0.00", "-$1", "$-1 - $-1", "$-1 – $0", "$\u22121", "$399"]) {
      expect(noteFor(printed), printed).toBe(`Jr. 2 Bed — No usable price on the site (it shows “${printed}”)`);
    }
    // Words stay the site's own words; and so does a rent-sized number that
    // only lacks its dollar sign — it is not a placeholder, whatever else it is.
    for (const printed of ["Pricing Coming Soon", "TBD", "3,555", "3555 - 3671", "$-1 or call"]) {
      expect(noteFor(printed), printed).toBe(`Jr. 2 Bed — ${printed}`);
    }
  });

  describe("the fee guide: what every rent on the page is owed with", () => {
    /** One row of the site's fee guide. */
    const fee = (label: string, amount: string, applied: string, freq: string, status: string) =>
      `<tr><td class="label">${label}</td><td class="amount">${amount}</td><td class="applied">${applied}</td><td class="freq">${freq}</td><td class="status status-${status.toLowerCase()}">${status}</td></tr>`;
    /** A tower page with one priced unit, one row the site has not priced, and a fee guide. */
    const withFees = (fees: string) =>
      `<html><body class="en-US template-availability page-availability-tower-3"><div class="yard__availability">${group(
        "2-br",
        "2 Bed",
        row("0801", 'data-rent-min="4096" data-rent-max="4462"', "$4,096 - $4,462") + row("0802", 'data-rent-min="-1" data-rent-max="-1"', "$-1"),
      )}</div><section id="fees"><h3>Essentials</h3><table><thead><tr><th>Fee Label</th><th>Amount</th></tr></thead><tbody>${fees}</tbody></table></section></body></html>`;

    it("reads the real pages' three required monthly charges onto every unit: one with an amount, two in words", async () => {
      for (const id of ["old-town-park-1", "old-town-park-2", "old-town-park-3"]) {
        const { listings, alsoListed } = await run(oldtownpark, id);
        expect(listings.length, id).toBeGreaterThan(0);
        for (const l of listings) {
          expect(l.monthlyFees, `${id} #${l.unitNumber}`).toEqual({ min: 12, max: 12 });
          expect(l.monthlyFeesUnpriced, `${id} #${l.unitNumber}`).toEqual([
            "Utility – Water / Sewer / Trash / Gas (RUBS): Allocated (Utilities)",
            "Electricity – ComEd: Billed Directly by ComEd",
          ]);
        }
        // Rows listed apart from the units carry no fee fields: there is no place for them there.
        for (const a of alsoListed) {
          expect(a, `${id} #${a.unitNumber}`).not.toHaveProperty("monthlyFees");
          expect(a, `${id} #${a.unitNumber}`).not.toHaveProperty("monthlyFeesUnpriced");
        }
      }
    });

    it("adds up plain per-unit amounts, ranges included, and names everything else as the site does", () => {
      const p = parsed(
        withFees(
          fee("Trash Valet<sup>1</sup>", "$25.00", "Per Unit", "Monthly", "Required") +
            fee("Amenity Fee", "$40.00 – $55.50", "Per Unit", "Monthly", "Required") +
            fee("Utility – Water (RUBS)<sup>2</sup>", "Allocated (Utilities)", "Per Unit", "Monthly", "Required") +
            fee("Liability Waiver", "$12.00", "Per Leaseholder", "Monthly", "Required") +
            fee("Smart Home", "$30.00 + Usage", "Per Unit", "Monthly", "Required") +
            fee("Nothing Printed", "", "Per Unit", "Monthly", "Required"),
        ),
      );
      expect(p.requiredMonthly).toEqual({
        fees: { min: 65, max: 80.5 },
        unpriced: [
          "Utility – Water (RUBS): Allocated (Utilities)",
          "Liability Waiver: $12.00 (per leaseholder)",
          "Smart Home: $30.00 + Usage",
          "Nothing Printed: no amount given",
        ],
      });
      expect(p.listings.map((l) => [l.unitNumber, l.price, l.priceMax, l.monthlyFees, l.monthlyFeesUnpriced])).toEqual([
        ["0801", 4096, 4462, p.requiredMonthly.fees, p.requiredMonthly.unpriced],
      ]);
      // the base rent itself is untouched: charges are recorded beside it, never added into it
      expect(p.alsoListed.map((a) => a.unitNumber)).toEqual(["0802"]);
      expect(p.alsoListed[0]).not.toHaveProperty("monthlyFees");
    });

    it("leaves out what is not a required monthly charge: one-time fees, optional add-ons, situational fees", () => {
      const p = parsed(
        withFees(
          fee("Application Fee", "$75.00", "Per Applicant", "One-Time / Application", "Required") +
            fee("Administrative Fee", "$500.00", "Per Unit", "One-Time / Application", "Required") +
            fee("Parking – Single Space", "$375.00 – $450.00", "Per Rentable Item", "Monthly", "Optional") +
            fee("Internet – Managed WiFi", "$70.00", "Per Unit", "Monthly", "Optional") +
            fee("Late Fee for Rent Payment", "$10.00 + 5% of Rent Over $500.00", "Per Unit", "Per Occurrence", "Situational"),
        ),
      );
      expect(p.requiredMonthly).toEqual({ unpriced: [] });
      expect(p.listings).toHaveLength(1);
      expect(p.listings[0]).not.toHaveProperty("monthlyFees");
      expect(p.listings[0]).not.toHaveProperty("monthlyFeesUnpriced");
    });

    it("reads a row that names its towers on those towers' pages only", () => {
      // The guide is one table for the whole complex, printed on every tower's page (this is tower 3's).
      const rows =
        fee("Liability Waiver", "$12.00", "Per Unit", "Monthly", "Required") +
        fee("Internet – Managed WiFi (Tower 3)<sup>8</sup>", "$70.00", "Per Unit", "Monthly", "Required") +
        fee("Cable – Third Party Provider (Towers 1 &amp; 2)", "$55.00", "Per Unit", "Monthly", "Required") +
        fee("Valet Trash (Towers 1, 2 and 3)", "$10.00", "Per Unit", "Monthly", "Required") +
        fee("Storage (Tower 2)", "Varies", "Per Unit", "Monthly", "Required");
      expect(parsed(withFees(rows)).requiredMonthly).toEqual({ fees: { min: 92, max: 92 }, unpriced: [] });
      // The same guide on a page that does not say which tower it is: a row for
      // certain towers cannot be placed, so it is named with its amount and not summed.
      const nowhere = parsed(withFees(rows).replace("page-availability-tower-3", "page-availability"));
      expect(nowhere.requiredMonthly).toEqual({
        fees: { min: 12, max: 12 },
        unpriced: [
          "Internet – Managed WiFi (Tower 3): $70.00",
          "Cable – Third Party Provider (Towers 1 & 2): $55.00",
          "Valet Trash (Towers 1, 2 and 3): $10.00",
          "Storage (Tower 2): Varies",
        ],
      });
    });

    it("names a charge for one kind of suite instead of putting it on every apartment", () => {
      const p = parsed(
        withFees(
          fee("Liability Waiver", "$12.00", "Per Unit", "Monthly", "Required") +
            fee("Amenity Fee – Penthouse Suite", "$150.00", "Per Unit", "Monthly", "Required") +
            fee("Amenity Fee – Standard Suite", "$40.00", "Per Unit", "Monthly", "Required"),
        ),
      );
      expect(p.requiredMonthly).toEqual({
        fees: { min: 12, max: 12 },
        unpriced: ["Amenity Fee – Penthouse Suite: $150.00", "Amenity Fee – Standard Suite: $40.00"],
      });
    });

    it("counts a row printed twice once, takes the other ways of saying 'per apartment', and adds cents exactly", () => {
      const twice = fee("Liability Waiver<sup>3</sup>", "$12.00", "Per Unit", "Monthly", "Required");
      expect(parsed(withFees(twice + twice)).requiredMonthly).toEqual({ fees: { min: 12, max: 12 }, unpriced: [] });
      const words = fee("Electricity – ComEd", "Billed Directly by ComEd", "Per Unit", "Monthly", "Required");
      expect(parsed(withFees(words + twice + words)).requiredMonthly).toEqual({ fees: { min: 12, max: 12 }, unpriced: ["Electricity – ComEd: Billed Directly by ComEd"] });
      // the whole section a second time (a copy for small screens)
      const section = withFees(twice + words);
      const again = section.replace("</body>", `${section.slice(section.indexOf("<section id=\"fees\">"), section.indexOf("</body>"))}</body>`);
      expect(again.split('<section id="fees">')).toHaveLength(3);
      expect(parsed(again).requiredMonthly).toEqual({ fees: { min: 12, max: 12 }, unpriced: ["Electricity – ComEd: Billed Directly by ComEd"] });

      const perApartment = ["Per Unit", "Per Apartment", "per home", "Per Residence"].map((applied, i) => fee(`Charge ${i}`, "$0.10", applied, "Monthly", "Required")).join("");
      expect(parsed(withFees(perApartment + fee("Charge 4", "$0.20", "Per Unit", "Monthly", "Required"))).requiredMonthly).toEqual({ fees: { min: 0.6, max: 0.6 }, unpriced: [] });
    });

    it("reads a cell's elements as separate words", () => {
      const p = parsed(
        withFees(
          fee("<span>Liability</span><span>Waiver</span><sup>3</sup>", "<span>$12.00</span>", "<b>Per</b><b>Unit</b>", "Monthly", "Required") +
            fee("Amenity Fee", "<span>$40.00</span><span>per month</span>", "Per Unit", "Monthly", "Required"),
        ),
      );
      // "$40.00per month" would be neither an amount nor readable
      expect(p.requiredMonthly).toEqual({ fees: { min: 12, max: 12 }, unpriced: ["Amenity Fee: $40.00 per month"] });
    });

    it("is not taken in by near misses: not required, not monthly, a range the wrong way round, a table that is not the guide", () => {
      const p = parsed(
        withFees(
          fee("Pet Rent", "$35.00", "Per Unit", "Monthly", "Not Required") +
            fee("Smart Lock", "$5.00", "Per Unit", "Monthly", "Required *") +
            fee("Pest Control", "$8.00", "Per Unit", "Bi-Monthly", "Required") +
            fee("", "$9.00", "Per Unit", "Monthly", "Required") +
            fee("Parking", "$450.00 – $375.00", "Per Unit", "Monthly", "Required"),
        ).replace(
          "</body>",
          `<section id="other"><table><tbody>${fee("Not In The Guide", "$99.00", "Per Unit", "Monthly", "Required")}</tbody></table></section></body>`,
        ),
      );
      // Only the last row of the guide is a required monthly charge, and a range
      // that runs backwards is quoted, not added.
      expect(p.requiredMonthly).toEqual({ unpriced: ["Parking: $450.00 – $375.00"] });
    });

    it("says so on the building's page when units are listed and the guide cannot be read", async () => {
      const scrape = async (html: string) => {
        const logs: string[] = [];
        const gaps: string[] = [];
        const c = ctx(html, logs);
        c.reportGap = (g) => gaps.push(g);
        const listings = await oldtownpark.scrape(buildingById("old-town-park-3"), c);
        return { listings, logs, gaps };
      };
      // the real page: the guide is read, and the log says what it yielded
      const real = await scrape(realTower3());
      expect(real.gaps).toEqual([]);
      expect(real.logs).toContain("fee guide: $12 a month required of every apartment; 2 more required and outside that sum");
      // the same page with the guide moved: rent alone would look like the whole bill
      const moved = await scrape(realTower3().replace('id="fees"', 'id="pricing-and-fees"'));
      expect(moved.listings.length).toBe(real.listings.length);
      expect(moved.listings.every((l) => l.monthlyFees === undefined && l.monthlyFeesUnpriced === undefined)).toBe(true);
      expect(moved.gaps).toEqual([FEE_GUIDE_GAP]);
      expect(moved.logs).toContain("fee guide: no required monthly charge could be read from the page");
      expect(FEE_GUIDE_GAP).toContain("could not be read this run");
      // a tower with nothing listed has no rent to mislead about: nothing is said
      const leased = await scrape(
        '<html><body class="en-US template-availability page-availability-tower-3"><section class="yard__availability"><div class="yard__no-results"><h3>THREE Old Town Park is fully leased.</h3></div></section></body></html>',
      );
      expect([leased.listings, leased.gaps]).toEqual([[], []]);
      // a guide with a range, and one with words only
      const ranged = await scrape(withFees(fee("Amenity Fee", "$40.00 – $55.50", "Per Unit", "Monthly", "Required")));
      expect(ranged.logs).toContain("fee guide: $40–$55.5 a month required of every apartment");
      const wordsOnly = await scrape(withFees(fee("Electricity – ComEd", "Billed Directly by ComEd", "Per Unit", "Monthly", "Required")));
      expect(wordsOnly.gaps).toEqual([]);
      expect(wordsOnly.logs).toContain("fee guide: no required monthly charge with a plain amount; 1 more required and outside that sum");
    });

    it("a page with no fee guide adds nothing, and a guide with only charges in words adds no amount", () => {
      const none = parsed(page(group("2-br", "2 Bed", row("0801", 'data-rent-min="4096" data-rent-max="4462"', "$4,096 - $4,462"))));
      expect(none.requiredMonthly).toEqual({ unpriced: [] });
      expect(none.listings[0]).not.toHaveProperty("monthlyFees");
      const words = parsed(withFees(fee("Electricity – ComEd", "Billed Directly by ComEd", "Per Unit", "Monthly", "Required")));
      expect(words.requiredMonthly).toEqual({ unpriced: ["Electricity – ComEd: Billed Directly by ComEd"] });
      expect(words.listings[0]).not.toHaveProperty("monthlyFees");
      expect(words.listings[0]!.monthlyFeesUnpriced).toEqual(["Electricity – ComEd: Billed Directly by ComEd"]);
    });
  });

  it("publishes neither number when the printed price and the row's own data are far apart", () => {
    const logs: string[] = [];
    const html = page(group("convertible", "Convertible", row("1703", 'data-rent-min="2330" data-rent-max="2369"', "$1,000 Rent Credit")));
    const p = parsed(html);
    expect(p.listings).toEqual([]);
    expect(p.alsoListed[0]).toMatchObject({ unitNumber: "1703", beds: 0 });
    expect(p.alsoListed[0]!.price).toBeUndefined();
    expect(p.alsoListed[0]!.note).toBe("Convertible — Price unclear on the site ($1,000 printed, $2,330 in its data)");
    expect(p.remarks.join("\n")).toContain("too far apart to trust either");
    void logs;
  });

  it("publishes a printed price above the ordinary rent ceiling instead of dropping the row", async () => {
    const html = page(
      group("penthouse", "Penthouse", row("4001", 'data-rent-min="28000" data-rent-max="28000"', "$28,000")),
    );
    const alsoListed: AlsoListed[] = [];
    const c = ctx(html);
    c.reportAlsoListed = (r) => alsoListed.push(r);
    await expect(oldtownpark.scrape(buildingById("old-town-park-3"), c)).resolves.toEqual([]);
    expect(alsoListed).toEqual([
      expect.objectContaining({
        unitNumber: "4001",
        beds: null,
        price: 28000,
        sqft: 858,
        outdoorSqft: 57,
        note: "Penthouse — bed count not published",
      }),
    ]);
  });

  it("still finds every unit when the page's hooks are renamed — or fails, never a shorter list", async () => {
    const html = realTower3();
    const count = (p: ReturnType<typeof parsed>) => [p.listings.length, p.alsoListed.length, p.rowCount];
    expect(count(parsed(html))).toEqual([20, 2, 22]);
    // (a) the plan-group hook class is renamed: the rows are still unit rows.
    expect(count(parsed(html.replaceAll("js-plan-group", "js-plan-panel")))).toEqual([20, 2, 22]);
    // (b) data-unit is renamed: the unit number is printed in the row.
    const noAttr = parsed(html.replaceAll("data-unit=", "data-unit-number="));
    expect(count(noAttr)).toEqual([20, 2, 22]);
    expect(noAttr.listings.map((l) => l.unitNumber)).toContain("1703");
    // (c) data-cat is renamed: the printed type label still says what each plan is.
    const noCat = parsed(html.replaceAll("data-cat=", "data-category="));
    expect(count(noCat)).toEqual([20, 2, 22]);
    expect(noCat.listings.find((l) => l.unitNumber === "2410")).toMatchObject({ beds: 2, planType: "Jr. 2 Bed" });
    // (d) both the category and the type label are gone: nothing says what a row is — an error, not 22 mystery rows.
    const blind = html.replaceAll("data-cat=", "data-category=").replaceAll('class="feature"', 'class="kind"');
    await expect(oldtownpark.scrape(buildingById("old-town-park-3"), ctx(blind))).rejects.toThrow(
      /none of its 22 unit rows names a unit type/,
    );
    // (e) rows that carry no unit number anywhere cannot be read: an error.
    const anonymous = page(
      group("2-br", "2 Bed", row("0801", "", "$4,096").replace('data-unit="0801"', "").replace("#0801", "")),
    );
    await expect(oldtownpark.scrape(buildingById("old-town-park-3"), ctx(anonymous))).rejects.toThrow(
      /1 of 1 unit rows carry no unit number/,
    );
  });

  it("does not read 'Unavailable' as available today", () => {
    const bare = (head: string) =>
      page(group("2-br", "2 Bed", `<div class="yard__unit" data-unit="0801" data-rent-min="4096"><div class="yard__unit__col--1">${head}</div></div>`));
    expect(unitOf(bare("#801 Unavailable"), "0801")).toMatchObject({ availableDate: null });
    expect(unitOf(bare("#801 Not available"), "0801")).toMatchObject({ availableDate: null });
    expect(unitOf(bare("#801 Available"), "0801")).toMatchObject({ availableDate: "2026-11-15", availableNow: true });
    expect(unitOf(bare("#801 12/26/2026"), "0801")).toMatchObject({ availableDate: "2026-12-26", availableNow: false });
  });

  it("shortens a long special instead of dropping it", () => {
    const finePrint = " *Offer valid on select homes for a limited time. Restrictions apply; minimum lease term required. Pricing and availability are subject to change without notice. See a leasing associate for complete details and qualifying floor plans.";
    const html = `${page("")}<div class="popup--promo"><div class="content"><h3>Limited-Time Specials</h3>
      <p>Receive up to a $1,000 Rent Credit!${finePrint}${finePrint}</p></div></div>`;
    const notice = parsed(html).notices[0]!;
    expect(notice.startsWith("Limited-Time Specials — Receive up to a $1,000 Rent Credit!")).toBe(true);
    expect(notice.length).toBeLessThanOrEqual(301);
    expect(notice.endsWith("…")).toBe(true);
  });

  it("records a bot-protection page as a refusal, not as a changed page", async () => {
    const challenge = "<html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>";
    await expect(oldtownpark.scrape(buildingById("old-town-park-3"), ctx(challenge))).rejects.toBeInstanceOf(SiteBlockedError);
    await expect(oldtownpark.scrape(buildingById("old-town-park-3"), ctx("Forbidden", [], 403))).rejects.toBeInstanceOf(SiteBlockedError);
    // An ordinary server error stays an ordinary failure.
    const down = await oldtownpark.scrape(buildingById("old-town-park-3"), ctx("Bad gateway", [], 502)).catch((e: unknown) => e);
    expect(down).not.toBeInstanceOf(SiteBlockedError);
    expect((down as Error).message).toContain("HTTP 502");
  });

  it("refuses a page that belongs to another tower, and a building without a towerPath", async () => {
    const html = page(
      group("2-br", "2 Bed", row("0801", 'data-rent-min="4096" data-rent-max="4462"', "$4,096")),
      "page-availability-tower-1",
    );
    await expect(oldtownpark.scrape(buildingById("old-town-park-3"), ctx(html))).rejects.toThrow(
      /served the page for availability-tower-1, not availability-tower-3/,
    );
    const { adapterOptions: _dropped, ...noTower } = buildingById("old-town-park-3");
    await expect(oldtownpark.scrape(noTower, ctx(html))).rejects.toThrow(/needs adapterOptions\.towerPath/);
  });

  it("reports duplicate unit rows instead of silently merging them", async () => {
    const logs: string[] = [];
    const html = page(
      group(
        "2-br",
        "2 Bed",
        row("0801", 'data-rent-min="4096" data-rent-max="4462"', "$4,096") +
          row("0801", 'data-rent-min="4200" data-rent-max="4200"', "$4,200"),
      ),
    );
    const listings = await oldtownpark.scrape(buildingById("old-town-park-3"), ctx(html, logs));
    expect(listings).toHaveLength(1);
    expect(logs.join("\n")).toContain("1 duplicate unit row(s)");
    expect(logs.join("\n")).toContain("1 NOT accounted for");
  });
});

describe("oldtownpark adapter (legacy Aug 2026 markup)", () => {
  it("reads the August dates the old parser dropped, and the old special", async () => {
    const out = await run(oldtownpark, "old-town-park-1", "legacy-2026-09/old-town-park-1");
    const dated = out.listings.filter((l) => l.availableNow === false);
    // 19 of the 28 rows on that capture were future-dated ("8/22/2026" …).
    expect(out.listings).toHaveLength(28);
    expect(dated).toHaveLength(19);
    expect(out.listings.filter((l) => l.availableDate === null)).toEqual([]);
    expect(out.listings.find((l) => l.unitNumber === "2313")!.availableDate).toBe("2026-08-22");
    expect(out.notices[0]).toContain("Summer Savings");
  });

  it("still parses every unit card on the old tower-1 capture", async () => {
    const { listings } = await run(oldtownpark, "old-town-park-1", "legacy-2026-09/old-town-park-1");
    expect(listings.length).toBeGreaterThanOrEqual(25); // page had 29 unit cards
    expect(listings.every((l) => /^\d{3,4}$/.test(l.unitNumber ?? ""))).toBe(true);
    expect(listings.every((l) => l.price >= 1500 && l.price <= 15000)).toBe(true);
    expect(listings.some((l) => l.priceMax !== undefined && l.priceMax > l.price)).toBe(true);
    expect(listings.every((l) => l.sqft !== null)).toBe(true);
    expect(listings.every((l) => l.availableDate === null || ISO_DAY.test(l.availableDate))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The Leo
// ---------------------------------------------------------------------------

describe("leo adapter (captured 2026-11-15)", () => {
  it("parses the two listed units with the site's 'Available Now' flag", async () => {
    const { listings, alsoListed, notices, logs } = await run(leo, "the-leo");
    expectSaneListings(listings);
    expect(alsoListed).toEqual([]);
    expect(listings).toHaveLength(2);
    expect(listings.find((l) => l.unitNumber === "705")).toMatchObject({
      beds: 1,
      baths: 1,
      sqft: 712,
      price: 3093,
      floorplanName: "1 BR",
      // The site says "Available Now"; its date (Sep 22) is when the unit
      // became vacant, not when you could move in.
      availableDate: "2026-11-15",
      availableNow: true,
      vacantSince: "2026-09-22",
    });
    expect(listings.find((l) => l.unitNumber === "705")!.planType).toBeUndefined();
    // The junior one-bed is filed by the site under its own type, and the
    // site's structured data counts it as 0 bedrooms — so it is studio-class
    // here too, under its own name, not a "1 BR".
    expect(listings.find((l) => l.unitNumber === "602")).toMatchObject({
      beds: 0,
      sqft: 508,
      price: 2635,
      floorplanName: "Jr 1 Bedroom",
      planType: "Jr 1 Bedroom",
      availableNow: true,
      vacantSince: "2026-11-10",
    });
    // The JSON path, specifically: unit permalinks only exist there.
    expect(listings.every((l) => /^https:\/\/leochicago\.com\/floorplans\/unit-/.test(l.url ?? ""))).toBe(true);
    // What the site says about its prices is recorded with them.
    expect(notices).toEqual([
      "Receive a 1/2 month free on our final availability for 2026! — Ask about limited-time incentives! Schedule a tour with our leasing team to explore The Leo today.",
      "Prices listed may include concessions (free rent) and/or special offers.",
    ]);
    expect(logs.join("\n")).toContain("2 unit(s) in the site's list → 2 priced");
  });

  it("asks for the page's real address (no redirect) and makes one request", async () => {
    const urls: string[] = [];
    const base = makeFixtureFetch(join(ROOT, "scraper", "fixtures", "the-leo"));
    const ctx: AdapterContext = {
      fetch: (async (input: string | URL | Request) => {
        urls.push(String(input));
        return base(input);
      }) as typeof fetch,
      log: () => {},
      now: () => CAPTURED,
    };
    await leo.scrape(buildingById("the-leo"), ctx);
    expect(urls).toEqual(["https://leochicago.com/floorplans/"]);
  });

  const blobPage = (units: unknown[], extra = ""): string =>
    `<html><head><title>Floor plans</title></head><body>${extra}<script id="jd-fp-data-script-app" type="application/json">${JSON.stringify(
      { version: "1.12.0", units, floorplans: [] },
    )}</script></body></html>`;
  const catalogue = (plans: { name: string; beds: number; available: number }[]): string =>
    `<script type="application/ld+json">${JSON.stringify({
      "@graph": [
        {
          "@type": "ApartmentComplex",
          accommodationFloorPlan: plans.map((p) => ({
            "@type": "FloorPlan",
            name: p.name,
            numberOfBedrooms: p.beds,
            numberOfAvailableAccommodationUnits: p.available,
          })),
        },
      ],
    })}</script>`;
  const serve = (body: string, status = 200, logs: string[] = [], notices: string[] = []): AdapterContext => ({
    fetch: async () => new Response(body, { status, headers: { "content-type": "text/html" } }),
    log: (m) => logs.push(m),
    now: () => CAPTURED,
    reportNotice: (t) => notices.push(t),
  });

  it("treats a real page with an empty inventory as 'nothing listed', not a failure", async () => {
    const html = blobPage([], catalogue([{ name: "408", beds: 0, available: 0 }, { name: "705", beds: 1, available: 0 }]));
    const logs: string[] = [];
    const notices: string[] = [];
    await expect(leo.scrape(buildingById("the-leo"), serve(html, 200, logs, notices))).resolves.toEqual([]);
    expect(logs.join(" ")).toContain("lists nothing right now");
    expect(notices).toEqual([
      "The site lists no available apartments right now (2 floor plans in its catalogue, none marked available).",
    ]);
    expect(parseLeoInventory(html, "https://leochicago.com/", CAPTURED).sawInventory).toBe(true);
    expect(parseLeoInventory("<html></html>", "https://leochicago.com/", CAPTURED).sawInventory).toBe(false);
  });

  it("does not record an empty building when the page's own catalogue contradicts it", async () => {
    const html = blobPage([], catalogue([{ name: "705", beds: 1, available: 1 }]));
    await expect(leo.scrape(buildingById("the-leo"), serve(html))).rejects.toThrow(/contradictory evidence/);
  });

  it("records a bot-protection refusal as blocked — no browser, no second request", async () => {
    const waf = JSON.stringify({
      message: "Access denied by Imunify360 bot-protection. IPs used for automation should be whitelisted",
    });
    let requests = 0;
    const ctx: AdapterContext = {
      fetch: async () => {
        requests++;
        return new Response(waf, { status: 200, headers: { "content-type": "application/json" } });
      },
      log: () => {},
      now: () => CAPTURED,
    };
    const err = await leo.scrape(buildingById("the-leo"), ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SiteBlockedError);
    expect((err as Error).message).toMatch(/bot protection refused the request \(HTTP 200, application\/json, \d+ bytes\)/);
    expect(requests).toBe(1);

    // A flat 403 and an HTML challenge page are refusals too.
    await expect(leo.scrape(buildingById("the-leo"), serve("<html><body>403 Forbidden</body></html>", 403))).rejects.toBeInstanceOf(SiteBlockedError);
    await expect(
      leo.scrape(buildingById("the-leo"), serve("<html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>")),
    ).rejects.toBeInstanceOf(SiteBlockedError);
    // A server error or an unrecognised page is an ordinary failure, with what was seen.
    const plain = await leo.scrape(buildingById("the-leo"), serve("<html><head><title>Oops</title></head><body>maintenance</body></html>", 200)).catch((e: unknown) => e);
    expect(plain).not.toBeInstanceOf(SiteBlockedError);
    expect((plain as Error).message).toMatch(/no unit data found .*HTTP 200, text\/html, \d+ bytes, title "Oops"/);
    const down = await leo.scrape(buildingById("the-leo"), serve("Bad gateway", 502)).catch((e: unknown) => e);
    expect(down).not.toBeInstanceOf(SiteBlockedError);
    expect((down as Error).message).toContain("HTTP 502");
  });

  it("never mistakes the real page for a challenge page, whatever words it contains", () => {
    const real = blobPage([], "<!-- protected by imunify360 --><p>captcha</p>");
    expect(isWafPage(real)).toBe(false);
    expect(isWafPage(real, 403)).toBe(false);
    // A full-size real page mentioning a captcha (contact form) is not a challenge either.
    expect(isWafPage(`<html>${"x".repeat(30_000)} recaptcha</html>`)).toBe(false);
    expect(isWafPage("<html><title>One moment, please...</title></html>")).toBe(true);
    expect(isWafPage("")).toBe(false);
  });

  it("reports a unit without a price or bed count instead of silently dropping it", async () => {
    const html = blobPage([
      { apartment_number: "1201", bedrooms: "2", bathrooms: "2", square_feet: "1100", rent_min: "", price_display: "Contact Us", available_display: "Available Now" },
      { apartment_number: "408", bedrooms: "Studio", bathrooms: "1", square_feet: "467", rent_min: "2350", rent_max: "2500", available_date: "1797400800", available_display: "Available Dec 16" },
      { apartment_number: "PH1", bedrooms: "Penthouse", bathrooms: "2", square_feet: "1500", rent_min: "6100", available_display: "Available Now" },
      { apartment_number: "PH2", bedrooms: "", bedrooms_display: "1 bed", bathrooms: "1", square_feet: "700", rent_min: "3100", available_display: "Available Now" },
    ]);
    const page = parseLeoInventory(html, "https://leochicago.com/", CAPTURED);
    expect(page.unitCount).toBe(4);
    expect(page.listings.map((l) => [l.unitNumber, l.beds, l.price])).toEqual([
      ["408", 0, 2350],
      // An empty bedroom field falls back to the display label; odd unit
      // names are kept as the unit's identity.
      ["PH2", 1, 3100],
    ]);
    expect(page.listings[0]).toMatchObject({
      priceMax: 2500,
      availableDate: "2026-12-16",
      availableNow: false,
    });
    expect(page.alsoListed).toEqual([
      expect.objectContaining({ unitNumber: "1201", beds: 2, note: "Contact Us", availableNow: true }),
      expect.objectContaining({ unitNumber: "PH1", beds: null, price: 6100, note: "Bed count not published" }),
    ]);
    const logs: string[] = [];
    await leo.scrape(buildingById("the-leo"), serve(html, 200, logs));
    expect(logs.join("\n")).toContain("4 unit(s) in the site's list → 2 priced, 2 listed without a price or bed count");
  });

  it("classifies a non-numeric bedroom label the way the site's catalogue does", () => {
    const junior = { apartment_number: "602", floorplan_title: "602", bedrooms: "JR 1 Bedroom", bedrooms_display: "JR 1 Bedroom", bathrooms: "1", square_feet: "508", rent_min: "2635", available_display: "Available Now" };
    // With the catalogue: 0 bedrooms, as the site says.
    const withCatalogue = parseLeoInventory(
      blobPage([junior], catalogue([{ name: "602", beds: 0, available: 1 }])),
      "https://leochicago.com/",
      CAPTURED,
    );
    expect(withCatalogue.listings[0]).toMatchObject({ beds: 0, floorplanName: "JR 1 Bedroom", planType: "JR 1 Bedroom" });
    expect(withCatalogue.catalogueAvailable).toBe(1);
    // Without one, the digit in the label is the only clue left.
    const without = parseLeoInventory(blobPage([junior]), "https://leochicago.com/", CAPTURED);
    expect(without.listings[0]).toMatchObject({ beds: 1, planType: "JR 1 Bedroom" });
    expect(without.catalogueAvailable).toBeNull();
  });

  it("rejects timestamps that are not a plausible day", () => {
    const unit = (available_date: unknown) => ({ apartment_number: "705", bedrooms: "1", rent_min: "3093", available_date });
    const day = (v: unknown) =>
      parseLeoInventory(blobPage([unit(v)]), "https://leochicago.com/", CAPTURED).listings[0]!.availableDate;
    expect(day("1797400800")).toBe("2026-12-16");
    expect(day(1797400800)).toBe("2026-12-16");
    // Milliseconds, zero, garbage: no date rather than a wrong one.
    expect(day(1797400800000)).toBeNull();
    expect(day("0")).toBeNull();
    expect(day("soon")).toBeNull();
  });
});

describe("leo adapter (what the widget can do, and what it must not hide)", () => {
  const realLeo = (): string => readFileSync(join(ROOT, "scraper/fixtures/the-leo/00-floorplans.html"), "utf8");
  /** The real Leo page with its unit list replaced by an edited copy of itself. */
  const withUnits = (edit: (units: Record<string, unknown>[]) => unknown[]): string => {
    const html = realLeo();
    const m = /(<script[^>]*id="jd-fp-data-script-app"[^>]*>)([\s\S]*?)(<\/script>)/.exec(html)!;
    const data = JSON.parse(m[2]!) as { units: Record<string, unknown>[] };
    const edited = { ...data, units: edit(data.units) };
    return html.replace(m[0], `${m[1]}${JSON.stringify(edited)}${m[3]}`);
  };
  /** Unit records from 1225's marketing page: the same widget, with lease terms switched on. */
  const jonahUnitWithTerms = (): Record<string, unknown> => {
    const html = readFileSync(join(ROOT, "scraper/fixtures/1225-old-town/01-floorplans.html"), "utf8");
    const m = /<script[^>]*id="jd-fp-data-script-app"[^>]*>([\s\S]*?)<\/script>/.exec(html)!;
    return (JSON.parse(m[1]!) as { units: Record<string, unknown>[] }).units[0]!;
  };
  const serve = (html: string, sink: { also: AlsoListed[]; logs: string[] } = { also: [], logs: [] }): AdapterContext => ({
    fetch: async () => new Response(html, { headers: { "content-type": "text/html" } }),
    log: (m) => sink.logs.push(m),
    now: () => CAPTURED,
    reportAlsoListed: (row) => sink.also.push(row),
  });

  it("reads lease-length prices in the widget's own format, should The Leo ever publish them", () => {
    const sample = jonahUnitWithTerms();
    expect((sample["lease_terms"] as unknown[]).length).toBe(17);
    const table = leaseTermsFrom(sample);
    expect(table).toHaveLength(17);
    expect(table[0]).toEqual({ months: 2, price: 7302 });
    expect(table[table.length - 1]).toEqual({ months: 18, price: 5544 });
    // On a Leo unit: the table and the advertised term both come through.
    const html = withUnits((units) => [
      { ...units[0], lease_terms: sample["lease_terms"], price_entity: { ...(units[0]!["price_entity"] as object), term: "18", termDisplay: "18 months" } },
      units[1]!,
    ]);
    const page = parseLeoInventory(html, "https://leochicago.com/", CAPTURED);
    expect(page.listings[0]).toMatchObject({ unitNumber: "705", leaseTermMonths: 18 });
    expect(page.listings[0]!.leaseTerms).toHaveLength(17);
    expect(page.listings[1]!.leaseTerms).toBeUndefined();
  });

  it("stores base rent when the widget is set to show prices with required fees", () => {
    // 1225's marketing page does this today: $5,644–$5,774 shown, $5,544 base rent.
    const sample = jonahUnitWithTerms();
    const html = withUnits(() => [{ ...sample, bedrooms: "3", permalink: "/floorplans/unit-x/" }]);
    const [l] = parseLeoInventory(html, "https://leochicago.com/", CAPTURED).listings;
    expect(l).toMatchObject({ unitNumber: "1308", price: 5544, monthlyFees: { min: 100, max: 230 }, leaseTermMonths: 18 });
    expect(l!.priceMax).toBeUndefined();
    // Today's Leo prices carry no fees: the advertised rent is the base rent.
    const today = parseLeoInventory(realLeo(), "https://leochicago.com/", CAPTURED).listings;
    expect(today.map((u) => [u.unitNumber, u.price, u.monthlyFees])).toEqual([
      ["705", 3093, undefined],
      ["602", 2635, undefined],
    ]);
  });

  it("fails when the page lists unit records it cannot read — never 'the building is empty'", async () => {
    // A widget update nests each record one level deeper, or renames its fields.
    const nested = withUnits((units) => units.map((u) => ({ unit: u })));
    await expect(leo.scrape(buildingById("the-leo"), serve(nested))).rejects.toThrow(
      /lists 2 unit record\(s\) but none could be read/,
    );
    const renamed = withUnits((units) =>
      units.map(({ apartment_number, title, floorplan_title, ...rest }) => ({
        ...rest,
        unit_number: apartment_number,
        name: title,
        plan: floorplan_title,
      })),
    );
    await expect(leo.scrape(buildingById("the-leo"), serve(renamed))).rejects.toThrow(/none could be read/);
    // One record still named: it is listed, and the unreadable one is counted, not hidden.
    const sink = { also: [] as AlsoListed[], logs: [] as string[] };
    const half = withUnits((units) => [units[0]!, { rent_min: "2635", bedrooms: "Studio" }]);
    const listings = await leo.scrape(buildingById("the-leo"), serve(half, sink));
    expect(listings.map((l) => l.unitNumber)).toEqual(["705"]);
    expect(sink.logs.join("\n")).toContain("2 unit(s) in the site's list → 1 priced, 0 listed without a price or bed count, 1 unreadable");
    // …and the catalogue still knows the other apartment is available.
    expect(sink.also.map((a) => a.unitNumber)).toEqual(["602"]);
  });

  it("keeps an apartment its own catalogue marks available but its list has lost", async () => {
    const sink = { also: [] as AlsoListed[], logs: [] as string[] };
    const only705 = withUnits((units) => units.filter((u) => u["apartment_number"] === "705"));
    const listings = await leo.scrape(buildingById("the-leo"), serve(only705, sink));
    expect(listings.map((l) => l.unitNumber)).toEqual(["705"]);
    expect(sink.also).toEqual([
      expect.objectContaining({
        unitNumber: "602",
        beds: 0,
        note: "Marked available in the site's catalogue, but missing from its unit list",
      }),
    ]);
    expect(sink.logs.join("\n")).toContain("apartment 602 is marked available in the page's catalogue");
    // The real page: list and catalogue agree, nothing extra is reported.
    const real = { also: [] as AlsoListed[], logs: [] as string[] };
    await leo.scrape(buildingById("the-leo"), serve(realLeo(), real));
    expect(real.also).toEqual([]);
  });
});

describe("leo adapter (legacy Aug 2026 capture)", () => {
  const dir = join(ROOT, "scraper", "fixtures", "legacy-2026-09", "the-leo");

  it("parses unit-level data with sqft, baths and future move-in dates", async () => {
    const { listings } = await run(leo, "the-leo", "legacy-2026-09/the-leo");
    expectSaneListings(listings, "2026-08-04");
    expect(listings.map((l) => l.unitNumber).sort()).toEqual(
      ["1309", "1310", "1401", "1801", "408", "501", "603", "707", "910"].sort(),
    );
    expect(listings.every((l) => l.sqft !== null && l.baths !== null)).toBe(true);
    // Seen from early August, Aug 27 is a future move-in day.
    expect(listings.find((l) => l.unitNumber === "408")).toMatchObject({
      beds: 0,
      sqft: 467,
      baths: 1,
      price: 2350,
      floorplanName: "Studio",
      availableDate: "2026-08-27",
      availableNow: false,
    });
    // 1401 was already vacant then ("Available Now", since Jun 29).
    expect(listings.find((l) => l.unitNumber === "1401")).toMatchObject({
      availableDate: "2026-08-04",
      availableNow: true,
      vacantSince: "2026-06-29",
    });
    // One-beds with a den are their own product on the site, and here.
    for (const unit of ["910", "1310"]) {
      expect(listings.find((l) => l.unitNumber === unit)).toMatchObject({
        beds: 1,
        floorplanName: "1 Bedroom + Den",
        planType: "1 Bedroom + Den",
      });
    }
    expect(listings.find((l) => l.unitNumber === "603")).toMatchObject({ beds: 1, floorplanName: "1 BR" });
    expect(listings.find((l) => l.unitNumber === "603")!.planType).toBeUndefined();
    expect(listings.find((l) => l.unitNumber === "707")).toMatchObject({ beds: 2, floorplanName: "2 BR" });
  });

  it("prefers the embedded Jonah JSON over card markup", () => {
    const html = readFileSync(join(dir, "00-floorplans.html"), "utf8");
    const listings = parseLeoPage(html, "https://leochicago.com/");
    expect(listings).toHaveLength(9);
    // Dates and unit permalinks exist only in the JSON.
    expect(listings.every((l) => l.availableDate !== null && ISO_DAY.test(l.availableDate))).toBe(true);
    expect(listings.every((l) => /\/floorplans\/unit-/.test(l.url ?? ""))).toBe(true);
  });

  it("reads the cards of a page that lost its data script — a degraded reading, and says so", async () => {
    // The rendered capture: the site's own script has removed the data node.
    const html = readFileSync(join(dir, "05-floorplans.html"), "utf8");
    expect(html.includes("jd-fp-data-script-app")).toBe(false);
    const cards = parseLeoCards(html, "https://leochicago.com/");
    expect(cards).toHaveLength(9);
    expect(cards.every((l) => l.availableDate === null)).toBe(true);
    expect(cards.find((l) => l.unitNumber === "408")).toMatchObject({ beds: 0, sqft: 467, baths: 1, price: 2350 });
    for (const l of cards) UnitListingSchema.parse(l);

    const notices: string[] = [];
    const logs: string[] = [];
    const ctx: AdapterContext = {
      fetch: async () => new Response(html, { headers: { "content-type": "text/html" } }),
      log: (m) => logs.push(m),
      now: () => LEGACY_CAPTURED,
      reportNotice: (t) => notices.push(t),
    };
    await expect(leo.scrape(buildingById("the-leo"), ctx)).resolves.toHaveLength(9);
    expect(notices[0]).toMatch(/move-in dates are not available for this run/);
  });

  it("card prices: the first dollar amount only, within sane bounds", () => {
    const card = (price: string): string =>
      `<a data-jd-fp-selector="floorplan-item" href="/floorplans/602/"><p class="jd-fp-card-info__title">602</p>
       <p class="jd-fp-card-info__text"><span>JR 1 Bedroom</span><span>1 bath</span><span>508 sq. ft.</span></p>
       <span data-jd-fp-adp="display">${price}</span></a>`;
    expect(parseLeoCards(card("Starting at $2,635 - $2,900"), "https://leochicago.com/")).toEqual([
      expect.objectContaining({ unitNumber: "602", price: 2635, planType: "JR 1 Bedroom" }),
    ]);
    expect(parseLeoCards(card("Contact Us"), "https://leochicago.com/")).toEqual([]);
    expect(parseLeoCards(card("$26,352,900"), "https://leochicago.com/")).toEqual([]);
  });

  it("recognizes Imunify360 bodies, which never pass for an empty building", () => {
    const waf = readFileSync(join(dir, "00-root.html"), "utf8");
    expect(isWafPage(waf)).toBe(true);
    expect(isWafPage("<html><body>floorplans</body></html>")).toBe(false);
    expect(parseLeoPage(waf, "https://leochicago.com/")).toEqual([]);
    expect(parseLeoInventory(waf, "https://leochicago.com/", CAPTURED).sawInventory).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Stead 220
// ---------------------------------------------------------------------------

/** The moment the Stead 220 fixtures were captured (12 Dec 2026, 7:42 am Chicago). */
const STEAD_CAPTURED = new Date("2026-12-12T13:42:08Z");
const STEAD_DIR = join(ROOT, "scraper", "fixtures", "stead-220");
const steadList = (): string => readFileSync(join(STEAD_DIR, "00-floorplans.html"), "utf8");
const steadManifest = (): { match: string; file: string }[] =>
  JSON.parse(readFileSync(join(STEAD_DIR, "manifest.json"), "utf8")) as { match: string; file: string }[];
/** The captured page of plan `n` ("10", "2802"). */
const steadPlanPage = (n: string): string =>
  readFileSync(join(STEAD_DIR, steadManifest().find((e) => e.match === `https://stead220.com/floorplans/${n}`)!.file), "utf8");
const htmlResponse = (body: string, status = 200): Response =>
  new Response(body, { status, headers: { "content-type": "text/html" } });

/** A captured page with its data blob changed by `edit`. */
function withBlob(page: string, edit: (data: Record<string, unknown>) => void): string {
  const data = extractSsrData(page)!;
  edit(data);
  const out = page.replace(/window\.__SSR_DATA__=[\s\S]*?<\/script>/, () => `window.__SSR_DATA__=${JSON.stringify(data)};</script>`);
  expect(out).not.toBe(page);
  return out;
}

interface SteadRun extends Run {
  gaps: string[];
  requests: string[];
  /** How each request asked for redirects to be treated. */
  redirects: RequestInit["redirect"][];
  pauses: number[];
  recorded: string[];
}

/**
 * Scrape Stead 220 from the captured pages. `list` stands in for the list
 * page; `serve` answers any URL it wants to (a refusal, an error, another page).
 */
async function steadRun(
  opts: { list?: string; serve?: (url: string) => Response | undefined; now?: Date } = {},
): Promise<SteadRun> {
  const replay = makeFixtureFetch(STEAD_DIR);
  const out: SteadRun = { listings: [], alsoListed: [], notices: [], logs: [], gaps: [], requests: [], redirects: [], pauses: [], recorded: [] };
  const ctx: AdapterContext = {
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      out.requests.push(url);
      out.redirects.push(init?.redirect);
      const own = opts.serve?.(url);
      if (own) return own;
      if (opts.list !== undefined && url === "https://stead220.com/floorplans") return htmlResponse(opts.list);
      return replay(input);
    }) as typeof fetch,
    log: (m) => out.logs.push(m),
    now: () => opts.now ?? STEAD_CAPTURED,
    pause: async (ms) => {
      out.pauses.push(ms);
    },
    record: (url) => out.recorded.push(url),
    reportAlsoListed: (row) => out.alsoListed.push(row),
    reportNotice: (text) => out.notices.push(text),
    reportGap: (text) => out.gaps.push(text),
  };
  out.listings = await stead220.scrape(buildingById("stead-220"), ctx);
  for (const l of out.listings) UnitListingSchema.parse(l);
  for (const a of out.alsoListed) AlsoListedSchema.parse(a);
  return out;
}

/** A list page whose data blob holds these plans, and no cards. */
const steadBlob = (plans: object[]): string =>
  `<script>window.__SSR_DATA__=${JSON.stringify({ "availability.today": "2026-12-12", "units.list": plans })};</script>`;
const steadPlan = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 10,
  unitNumber: 10,
  unitName: "Medium 1BR - Unit 10",
  bedrooms: "1 Bed",
  bathrooms: 1,
  startingPrice: 3150,
  priceDisplay: "$3,150",
  isActive: true,
  availability: [],
  ...over,
});
const apt = (apartmentNumber: string, floorLevel: number, status = "now", availableOn: string | null = null) => ({
  apartmentNumber,
  floorLevel,
  status,
  availableOn,
});
/** What plan `key`'s page gives when its price list is `pricing`, read as the reader reads it. */
const rentsFor = (key: string, pricing: unknown): Map<string, PlanRents> =>
  new Map([[key, readPlanRents(`<script>window.__SSR_DATA__=${JSON.stringify({ [`units.pricing.${key}`]: pricing })};</script>`, key)]]);

describe("stead220 adapter (captured 2026-12-12)", () => {
  it("records each apartment the site lists, with its own floor's rent and move-in day", async () => {
    const { listings, alsoListed, notices, logs } = await steadRun();
    expectSaneListings(listings, "2026-12-12");
    // [apartment, plan, beds, baths, rent, move-in] — as the plan pages' own tables show them.
    expect(listings.map((l) => [l.unitNumber, l.floorplanName, l.beds, l.baths, l.price, l.availableDate])).toEqual([
      ["701", "Large Studio - Unit 01", 0, 1, 2575, "2026-12-12"],
      ["1302", "Large 1BR + Den - Unit 02", 1, 1, 3795, "2026-12-12"],
      ["1502", "Large 1BR + Den - Unit 02", 1, 1, 3825, "2026-12-12"],
      ["1902", "Large 1BR + Den - Unit 02", 1, 1, 3885, "2026-12-12"],
      ["2503", "Medium 1BR - Unit 03", 1, 1, 3165, "2026-12-12"],
      ["2204", "Medium 1BR - Unit 04", 1, 1, 3325, "2026-12-12"],
      ["2404", "Medium 1BR - Unit 04", 1, 1, 3355, "2026-12-12"],
      ["2704", "Medium 1BR - Unit 04", 1, 1, 3400, "2026-12-12"],
      ["2206", "Large 1BR - Unit 06", 1, 1, 3780, "2026-12-12"],
      ["2207", "Large 1BR - Unit 07", 1, 1, 3610, "2026-12-12"],
      ["2407", "Large 1BR - Unit 07", 1, 1, 3630, "2026-12-12"],
      ["2308", "Large Studio - Unit 08", 0, 1, 2640, "2026-12-12"],
      ["2508", "Large Studio - Unit 08", 0, 1, 2670, "2026-12-12"],
      ["2708", "Large Studio - Unit 08", 0, 1, 2700, "2026-12-12"],
      ["2209", "Medium 2BR - Unit 09", 2, 2, 4785, "2026-12-12"],
      ["2309", "Medium 2BR - Unit 09", 2, 2, 4800, "2026-12-12"],
      ["2409", "Medium 2BR - Unit 09", 2, 2, 4815, "2026-12-12"],
      ["1210", "Medium 1BR - Unit 10", 1, 1, 3150, "2026-12-30"],
      ["2410", "Medium 1BR - Unit 10", 1, 1, 3275, "2026-12-12"],
      ["2710", "Medium 1BR - Unit 10", 1, 1, 3495, "2026-12-12"],
      ["1612", "Large 2BR - Unit 12", 2, 2, 5135, "2026-12-12"],
      ["1812", "Large 2BR - Unit 12", 2, 2, 5165, "2026-12-12"],
      ["2012", "Large 2BR - Unit 12", 2, 2, 5195, "2026-12-12"],
      ["2802", "PH Medium 1BR - Unit 2802", 1, 1, 3785, "2026-12-12"],
      ["2803", "PH Medium 1BR - Unit 2803", 1, 1, 3805, "2026-12-12"],
      ["2809", "PH Medium Studio - Unit 2809", 0, 1, 3410, "2026-12-12"],
    ]);
    // The plan once read as one "$3,150, available now" row: $3,150 is apartment
    // 1210's rent, and 1210 is free from 30 Dec; the two free now cost more.
    expect(listings.filter((l) => l.floorplanName === "Medium 1BR - Unit 10").map((l) => [l.unitNumber, l.price, l.availableNow])).toEqual([
      ["1210", 3150, false],
      ["2410", 3275, true],
      ["2710", 3495, true],
    ]);
    expect(listings.find((l) => l.unitNumber === "2410")!.url).toBe("https://stead220.com/floorplans/10");
    // Within each plan the rent rises with the floor, as the site prices it.
    const byPlan = new Map<string, UnitListing[]>();
    for (const l of listings) byPlan.set(l.floorplanName, [...(byPlan.get(l.floorplanName) ?? []), l]);
    for (const [plan, rows] of byPlan) {
      const rents = [...rows].sort((a, b) => Number(a.unitNumber) - Number(b.unitNumber)).map((l) => l.price);
      expect(rents, plan).toEqual([...rents].sort((a, b) => a - b));
    }
    // Apartment 701's plan keys its price list "701", not by floor 7: the site's
    // own table then shows the plan's starting price, and so does the tracker.
    expect(logs).toContain(
      "apartment 701: the price list on “Large Studio - Unit 01”’s page has no rent for floor 7 — recorded at the plan’s starting price, as the site’s own table shows it",
    );
    // A one-bed with a den is labelled as the site labels it, on each of its apartments.
    expect(listings.filter((l) => l.planType !== undefined).map((l) => [l.unitNumber, l.planType])).toEqual([
      ["1302", "1 Bed + Den"],
      ["1502", "1 Bed + Den"],
      ["1902", "1 Bed + Den"],
    ]);
    // Neither of the site's dates dates a change of price.
    expect(listings.every((l) => l.sourceUpdatedAt === undefined)).toBe(true);
    // Plans that withhold their price and list no apartment are reported as plans, not dropped.
    expect(alsoListed.map((a) => [a.unitNumber, a.floorplanName, a.note, a.beds, a.price])).toEqual([
      [null, "Medium Studio - Unit 05", "Contact for pricing", 0, undefined],
      [null, "Medium Studio - Unit 11", "Contact for pricing", 0, undefined],
      [null, "Large Studio - Unit 13", "Contact for pricing", 0, undefined],
    ]);
    expect(notices).toEqual(["UP TO 8 WEEKS FREE on select apartments"]);
    expect(logs.at(-1)).toBe("26 apartments priced from 13 plan pages, 3 listed without a rent or not available");
  });

  it("reads the list, then each plan with apartments to price on its own page, a second apart", async () => {
    const r = await steadRun();
    // Plans 05, 11 and 13 withhold their price and list no apartment: their pages are not asked for.
    expect(r.requests).toEqual([
      "https://stead220.com/floorplans",
      ...["1", "2", "3", "4", "6", "7", "8", "9", "10", "12", "2802", "2803", "2809"].map((n) => `https://stead220.com/floorplans/${n}`),
    ]);
    expect(r.pauses).toEqual(Array.from({ length: 13 }, () => 1000));
    expect(r.recorded).toEqual(r.requests);
    // None follows a redirect: wherever one points, robots.txt may ask robots to keep out of.
    expect(r.redirects).toEqual(r.requests.map(() => "manual"));
    // Each page asked for is in the capture under its own address, so a replay never serves another plan's page.
    const page = parseSteadFloorplans(steadList(), "https://stead220.com/", STEAD_CAPTURED);
    const matches = steadManifest().map((e) => e.match);
    expect(page.rentPages.map((p) => p.url)).toEqual(r.requests.slice(1));
    for (const p of page.rentPages) expect(matches, p.url).toContain(p.url);
  });

  it("takes each apartment's move-in day as the site's own table shows it", () => {
    const floors = [12, 14, 15, 16, 17, 18, 19, 20, 21];
    const list = steadBlob([
      steadPlan({
        availability: [
          apt("1210", 12, "on_date", "2026-12-30"), // a day to come
          apt("1410", 14, "on_date", "2026-12-01"), // a day gone by: Now
          apt("1510", 15, "on_date", "2026-12-12"), // today: Now
          apt("1610", 16, "on_date", null), // no day: "Contact for availability"
          apt("1710", 17, "on_date", "2026-02-31"), // no such day: the same
          apt("1810", 18, "unknown"), // "Contact for availability"
          apt("1910", 19, "now"),
          apt("2010", 20, "not_marketed"), // "Not listed": left out
          apt("2110", 21, "leased"), // a status the site's own code does not have
        ],
      }),
    ]);
    const rents = rentsFor("10", Object.fromEntries(floors.map((f) => [String(f), { monthlyRent: 3000 + f }])));
    const page = parseSteadFloorplans(list, "https://stead220.com/", STEAD_CAPTURED, rents);
    expect(page.listings.map((l) => [l.unitNumber, l.price, l.availableDate, l.availableNow])).toEqual([
      ["1210", 3012, "2026-12-30", false],
      ["1410", 3014, "2026-12-12", true],
      ["1510", 3015, "2026-12-12", true],
      ["1610", 3016, null, undefined],
      ["1710", 3017, null, undefined],
      ["1810", 3018, null, undefined],
      ["1910", 3019, "2026-12-12", true],
    ]);
    expectSaneListings(page.listings, "2026-12-12");
    expect(page.notMarketed).toBe(1);
    expect(page.alsoListed).toEqual([
      expect.objectContaining({ unitNumber: "2110", price: 3021, availableDate: null, note: "The site marks it “leased”" }),
    ]);
    // The site's own form refuses "on_date" without a real day: a day that cannot be read is said, not only shown as none.
    expect(page.undated).toEqual(["1610", "1710"]);
    expect(page.remarks).toEqual([
      "apartment 1610 is marked free from a given day, but the day (none given) cannot be read — listed with no move-in day, as the site shows it",
      "apartment 1710 is marked free from a given day, but the day (“2026-02-31”) cannot be read — listed with no move-in day, as the site shows it",
      "apartment 2110 has a status this reader does not know (“leased”) — listed apart",
    ]);
    expect(page.rentPages).toEqual([{ key: "10", name: "Medium 1BR - Unit 10", url: "https://stead220.com/floorplans/10" }]);
  });

  it("prices an apartment as the site's table does: its floor's rent, else the plan's starting price", () => {
    const list = steadBlob([
      steadPlan({ startingPrice: 2500, priceDisplay: "$2,500", availability: [12, 13, 14, 15, 16, 17].map((f) => apt(`${f}10`, f)) }),
    ]);
    const rents = rentsFor("10", {
      "12": { monthlyRent: 2600, parkingFee: 450, petFee: 50 }, // optional fees are not rent
      // 13: no entry — the plan's starting price, as the site shows it
      "14": { monthlyRent: null }, // the same
      "15": { monthlyRent: 0 }, // "Contact for pricing" on the site
      "16": { monthlyRent: "2700" }, // digits are a rent to the site
      "17": { monthlyRent: 99999 }, // shown by the site, but no plausible monthly rent
    });
    const page = parseSteadFloorplans(list, "https://stead220.com/", STEAD_CAPTURED, rents);
    expect(page.listings.map((l) => [l.unitNumber, l.price])).toEqual([
      ["1210", 2600],
      ["1310", 2500],
      ["1410", 2500],
      ["1610", 2700],
    ]);
    expect(page.alsoListed.map((a) => [a.unitNumber, a.note, a.price])).toEqual([
      ["1510", "Contact for pricing", undefined],
      ["1710", "The rent shown for it ($99,999) is not a plausible monthly rent", undefined],
    ]);
    expect(page.remarks).toEqual([
      "apartment 1310: the price list on “Medium 1BR - Unit 10”’s page has no rent for floor 13 — recorded at the plan’s starting price, as the site’s own table shows it",
      "apartment 1410: the price list on “Medium 1BR - Unit 10”’s page has no rent for floor 14 — recorded at the plan’s starting price, as the site’s own table shows it",
    ]);
    expect([page.apartmentsToPrice, page.apartmentsPriced, page.fellBack]).toEqual([6, 4, 2]);
    // Not yet read, or read without a price list: listed without a rent — never at the starting price.
    const unread = parseSteadFloorplans(list, "https://stead220.com/", STEAD_CAPTURED);
    expect(unread.listings).toEqual([]);
    expect(new Set(unread.alsoListed.map((a) => a.note))).toEqual(new Set(["Its plan’s page was not read this run"]));
    const empty = parseSteadFloorplans(list, "https://stead220.com/", STEAD_CAPTURED, rentsFor("10", {}));
    expect(empty.listings).toEqual([]);
    expect(new Set(empty.alsoListed.map((a) => a.note))).toEqual(new Set(["Its plan’s page gave no rent the tracker could read this run"]));
  });

  it("reads a plan page's price list by floor, and says when the page has none or is another plan's", () => {
    const page = (data: object) => `<script>window.__SSR_DATA__=${JSON.stringify(data)};</script>`;
    const read = readPlanRents(page({ "units.pricing.10": { "12": { monthlyRent: 3150 }, "07": { monthlyRent: 2400 }, x: { monthlyRent: 1 } } }), "10");
    expect("floors" in read && [...read.floors.entries()].sort((a, b) => a[0] - b[0])).toEqual([
      [7, 2400],
      [12, 3150],
    ]);
    expect(readPlanRents(page({ "units.pricing.10": {} }), "10")).toEqual({ problem: "the page publishes an empty price list" });
    expect(readPlanRents(page({ "units.pricing.10": null }), "10")).toEqual({ problem: "the page publishes an empty price list" });
    expect(readPlanRents(page({ "units.list": [] }), "10")).toEqual({ problem: "the page carries no price list" });
    expect(readPlanRents(page({ "units.pricing.1": { "7": { monthlyRent: 2575 } } }), "10")).toEqual({
      problem: "the page served is plan 1’s, not plan 10’s",
      fatal: true,
    });
    expect(readPlanRents("<html><body>no data</body></html>", "10")).toEqual({ problem: "the page carries no data blob", fatal: true });
    // From the capture: plan 1's price list is keyed by its apartment ("701"), plan 10's by floor, a penthouse's by its floor.
    const keysOf = (n: string) => {
      const r = readPlanRents(steadPlanPage(n), n);
      return "floors" in r ? [...r.floors.keys()] : r;
    };
    expect(keysOf("1")).toEqual([701]);
    expect(keysOf("10")).toEqual([12, 24, 27]);
    expect(keysOf("2802")).toEqual([28]);
  });

  it("keeps an apartment listed under two plans once, under the same plan whatever the order, and leaves out one with no readable number", () => {
    const plan10 = steadPlan({ availability: [apt("2410", 24), apt("", 25)] });
    const plan4 = steadPlan({ id: 4, unitNumber: 4, unitName: "Medium 1BR - Unit 04", startingPrice: 3325, priceDisplay: "$3,325", availability: [apt("2410", 24), apt("2404", 24)] });
    const rents = new Map([...rentsFor("10", { "24": { monthlyRent: 3275 } }), ...rentsFor("4", { "24": { monthlyRent: 3355 } })]);
    // Kept under the plan with the lower number, so a reordering of the site's data is never read as a change of rent.
    for (const list of [steadBlob([plan10, plan4]), steadBlob([plan4, plan10])]) {
      const page = parseSteadFloorplans(list, "https://stead220.com/", STEAD_CAPTURED, rents);
      expect(page.listings.map((l) => [l.unitNumber, l.floorplanName, l.price])).toEqual([
        ["2410", "Medium 1BR - Unit 04", 3355],
        ["2404", "Medium 1BR - Unit 04", 3355],
      ]);
      expect(page.twice).toEqual([{ number: "2410", kept: "Medium 1BR - Unit 04", other: "Medium 1BR - Unit 10" }]);
      expect(page.remarks).toEqual([
        "apartment 2410 is listed under both “Medium 1BR - Unit 04” and “Medium 1BR - Unit 10” — kept under “Medium 1BR - Unit 04”",
        "an apartment under “Medium 1BR - Unit 10” has no readable number — left out",
      ]);
    }
  });

  it("withholds a price where the site does, and keeps plans it switched off on the record", () => {
    const list = steadBlob([
      // The data says "contact" (the site's own test), whatever number it still carries.
      steadPlan({ id: 5, unitNumber: 5, unitName: "Medium Studio - Unit 05", bedrooms: "Studio", startingPrice: 2250, priceDisplay: "Contact for pricing", availability: [apt("905", 9)] }),
      // No starting price, no apartment.
      steadPlan({ id: 11, unitNumber: 11, unitName: "Medium Studio - Unit 11", bedrooms: "Studio", startingPrice: null, priceDisplay: null }),
      // Switched off by the site: one row, as before, whatever it lists.
      steadPlan({ id: 18, unitNumber: 2805, unitName: "PH Large 1BR - Unit 2805", startingPrice: 4150, priceDisplay: "$4,150", isActive: false, availability: [apt("2805", 28)] }),
    ]);
    const page = parseSteadFloorplans(list, "https://stead220.com/", STEAD_CAPTURED);
    expect(page.planCount).toBe(3);
    expect(page.listings).toEqual([]);
    expect(page.rentPages).toEqual([]);
    expect(page.alsoListed.map((a) => [a.unitNumber, a.floorplanName, a.note, a.price, a.availableDate])).toEqual([
      ["905", "Medium Studio - Unit 05", "Contact for pricing", undefined, "2026-12-12"],
      [null, "Medium Studio - Unit 11", "No price published", undefined, null],
      ["2805", "PH Large 1BR - Unit 2805", "Unavailable", 4150, null],
    ]);
  });

  it("believes the card when it withholds a price or waitlists the plan", () => {
    const card = (n: number, label: string, price: string): string =>
      `<div class="floorplan-card"><a href="/floorplans/${n}" class="fp-card-cta-stretch"></a>
       <span class="fp-availability-label">${label}</span><h3 class="fp-card-name">STUDIO</h3>
       <p class="fp-card-meta">Medium · Unit 0${n} · 1 bath</p>${price}</div>`;
    const studio = (n: number, startingPrice: number, availability: object[]) =>
      steadPlan({ id: n, unitNumber: n, unitName: `Medium Studio - Unit 0${n}`, bedrooms: "Studio", startingPrice, priceDisplay: `$${startingPrice}`, availability });
    const list =
      steadBlob([studio(5, 2250, [apt("905", 9)]), studio(6, 2300, [apt("906", 9)]), studio(7, 2350, [])]) +
      card(5, "Available now", '<p class="fp-card-price-contact">Contact for pricing</p>') +
      card(6, "Join Waitlist", '<span class="fp-card-price-amount">$2,300</span>') +
      card(7, "Contact for availability", '<span class="fp-card-price-amount">$2,350</span>');
    const page = parseSteadFloorplans(list, "https://stead220.com/", STEAD_CAPTURED);
    expect(page.listings).toEqual([]);
    expect(page.rentPages).toEqual([]);
    expect(page.alsoListed.map((a) => [a.unitNumber, a.note, a.price])).toEqual([
      ["905", "Contact for pricing", undefined],
      ["906", "Join Waitlist", undefined],
      // A priced plan that lists no apartment: the card's own words, and its price.
      [null, "Contact for availability", 2350],
    ]);
    expect(page.remarks).toEqual([]);
  });

  it("says when the page judges availability as of another day", () => {
    expect(parseSteadFloorplans(steadList(), "https://stead220.com/", STEAD_CAPTURED).remarks).toEqual([]);
    expect(parseSteadFloorplans(steadList(), "https://stead220.com/", new Date("2026-12-13T15:00:00Z")).remarks).toEqual([
      "the page judges availability as of 2026-12-12, not today (2026-12-13) — it may be an old copy",
    ]);
  });

  it("lists a plan's apartments without a rent when its page publishes none, and says so on the building's page", async () => {
    const plan10 = "https://stead220.com/floorplans/10";
    const r = await steadRun({
      serve: (url) => (url === plan10 ? htmlResponse(withBlob(steadPlanPage("10"), (d) => void (d["units.pricing.10"] = {}))) : undefined),
    });
    expect(r.listings).toHaveLength(23);
    expect(r.alsoListed.filter((a) => a.floorplanName === "Medium 1BR - Unit 10").map((a) => [a.unitNumber, a.note, a.availableDate])).toEqual([
      ["1210", "Its plan’s page gave no rent the tracker could read this run", "2026-12-30"],
      ["2410", "Its plan’s page gave no rent the tracker could read this run", "2026-12-12"],
      ["2710", "Its plan’s page gave no rent the tracker could read this run", "2026-12-12"],
    ]);
    expect(r.gaps).toEqual([
      "The page for Medium 1BR - Unit 10 gave no rent the tracker could read this run (the page publishes an empty price list), so its apartments are listed without one — the building has not necessarily stopped pricing them.",
    ]);
    expect(r.logs).toContain("the page for “Medium 1BR - Unit 10” gave no rent the tracker could read: the page publishes an empty price list");
  });

  it("fails the run when a plan page cannot be read, and records a refusal as one", async () => {
    const plan1 = "https://stead220.com/floorplans/1";
    const failure = (serve: (url: string) => Response | undefined): Promise<Error> =>
      steadRun({ serve }).then(
        () => {
          throw new Error("expected the run to fail");
        },
        (e: unknown) => e as Error,
      );
    await expect(steadRun({ serve: (u) => (u === plan1 ? htmlResponse("Forbidden", 403) : undefined) })).rejects.toBeInstanceOf(SiteBlockedError);
    const broken = await failure((u) => (u === plan1 ? htmlResponse("Internal Server Error", 500) : undefined));
    expect(broken).not.toBeInstanceOf(SiteBlockedError);
    expect(broken.message).toBe("failed to fetch https://stead220.com/floorplans/1 (HTTP 500)");
    const offline = await failure((u) => {
      if (u === plan1) throw new TypeError("fetch failed");
      return undefined;
    });
    expect(offline.message).toBe("failed to fetch https://stead220.com/floorplans/1 (fetch failed)");
    // Another plan's page in its place (a redirect, or a replay that lacks the page): never read as this plan's.
    const swapped = await failure((u) => (u === "https://stead220.com/floorplans/10" ? htmlResponse(steadPlanPage("1")) : undefined));
    expect(swapped.message).toBe("could not read the rents on https://stead220.com/floorplans/10: the page served is plan 1’s, not plan 10’s");
    // No plan page with a price list at all: the pages have changed, not every rent.
    const bare = `<html><body><script>window.__SSR_DATA__={"units.list":[]};</script>${"<p>plan</p>".repeat(3000)}</body></html>`;
    const none = await failure((u) => (u.startsWith("https://stead220.com/floorplans/") ? htmlResponse(bare) : undefined));
    expect(none.message).toBe(
      "none of the 13 plan pages gave a rent for its apartments (the page carries no price list) — page structure may have changed",
    );
  });

  it("does not go on to read more than 40 plan pages", async () => {
    const plans = Array.from({ length: 41 }, (_, i) =>
      steadPlan({ id: i + 1, unitNumber: i + 1, unitName: `Plan ${i + 1}`, availability: [apt(`${i + 1}01`, i + 1)] }),
    );
    const r = await steadRun({ list: steadBlob(plans) }).catch((e: unknown) => e as Error);
    expect(r).toBeInstanceOf(Error);
    expect((r as Error).message).toMatch(/has 41 floor plans with apartments to price, more than the 40 this reader reads/);
  });

  it("refuses a page without lists of apartments instead of reading plan rows from it", async () => {
    // The site's form in August 2026 (and still on 15 Nov): plans with a starting price, no apartments.
    await expect(run(stead220, "stead-220", "legacy-2026-09/stead-220")).rejects.toThrow(
      "https://stead220.com/floorplans lists no apartments under its floor plans — page structure may have changed",
    );
    // Today's page with the lists taken out of its data blob.
    const noLists = withBlob(steadList(), (d) => {
      for (const p of d["units.list"] as Record<string, unknown>[]) delete p["availability"];
    });
    expect(parseSteadFloorplans(noLists, "https://stead220.com/", STEAD_CAPTURED)).toMatchObject({
      planCount: 16,
      listsApartments: false,
      listings: [],
      alsoListed: [],
      rentPages: [],
    });
    await expect(steadRun({ list: noLists })).rejects.toThrow(/lists no apartments under its floor plans/);
    // No data blob at all: the cards name no apartments.
    const cardsOnly = steadList().replace("window.__SSR_DATA__=", "window.__NOPE__=");
    expect(extractSsrData(cardsOnly)).toBeNull();
    expect(parseSteadFloorplans(cardsOnly, "https://stead220.com/", STEAD_CAPTURED)).toMatchObject({
      planCount: 16,
      listsApartments: false,
      listings: [],
    });
    expect(parseSteadFloorplans("<html></html>", "https://stead220.com/", STEAD_CAPTURED).planCount).toBe(0);
  });

  it("records an offer in the bar across the top of the page, and only logs a slogan there", async () => {
    // 12 Dec 2026, as captured: the bar offers up to eight weeks free.
    const captured = steadList();
    expect(announcementBar(captured)).toEqual({ offers: ["UP TO 8 WEEKS FREE on select apartments"], other: [] });
    expect((await steadRun()).notices).toEqual(["UP TO 8 WEEKS FREE on select apartments"]);

    // 15 Nov 2026: the same bar read "Now leasing in Fulton Market". Not an offer.
    const slogan = captured.replace(
      '<span class="announce-bar__msg"><strong>UP TO 8 WEEKS FREE</strong> on select apartments</span>',
      '<span class="announce-bar__msg">Now leasing in Fulton Market</span>',
    );
    expect(slogan).not.toBe(captured);
    expect(announcementBar(slogan)).toEqual({ offers: [], other: ["Now leasing in Fulton Market"] });
    const quiet = await steadRun({ list: slogan });
    expect(quiet.notices).toEqual([]);
    expect(quiet.listings).toHaveLength(26); // the apartments are read as before
    expect(quiet.logs.join("\n")).toContain("the bar across the top of the page says “Now leasing in Fulton Market” — not an offer, so not recorded as a notice");

    // What is recorded, and what is only logged. The rule leans towards
    // recording: whatever the bar says is a notice unless it is only an invitation.
    const bar = (text: string) => announcementBar(`<div class="announce-bar"><span class="announce-bar__msg">${text}</span></div>`);
    for (const text of [
      "Limited-time offer on select homes",
      "Ask about our current offers",
      "Big savings on select homes",
      "Complimentary parking for a year",
      "Reduced rents on select residences",
      "No security deposit",
      "Rent on us through the new year",
      "Gift card with every lease",
      "Promotions available — ask our team",
      "Something nobody has thought of yet",
    ]) {
      expect(bar(text), text).toEqual({ offers: [text], other: [] });
    }
    // An invitation that carries an offer is an offer. Each of these hangs on one cue alone.
    for (const cue of [
      "$500 back",
      "8% lower rents",
      "6 weeks on the house",
      "2 months on the house",
      "parking is free",
      "money off",
      "a new offer",
      "rent credit",
      "fall specials",
      "fees waived",
      "concessions available",
      "a discount",
      "leasing incentives",
      "savings inside",
      "save today",
      "complimentary parking",
      "reduced rents",
      "no deposit",
      "promo inside",
      "a gift card",
      "a month on us",
    ]) {
      const text = `Now leasing — ${cue}`;
      expect(bar(text), text).toEqual({ offers: [text], other: [] });
    }
    // Only an invitation: each of these hangs on one of its turns of phrase,
    // and none is made an offer by a street number, a telephone number, the
    // building's own name or a hyphenated "-free".
    for (const text of [
      "Now leasing in Fulton Market",
      "Stead 220 — NOW LEASING at 220 N Ada St",
      "Welcome to Stead 220",
      "Book a tour today",
      "Schedule your tour of our smoke-free, pet-friendly community",
      "Call us about Fulton Market living",
      "Call (312) 291-8777",
      "Open daily 10am–6pm",
    ]) {
      expect(bar(text), text).toEqual({ offers: [], other: [text] });
    }
    expect(bar("  ")).toEqual({ offers: [], other: [] });
    const twice = '<span class="announce-bar__msg">One month free</span>';
    expect(announcementBar(`<div class="announce-bar">${twice}${twice}</div>`)).toEqual({ offers: ["One month free"], other: [] });
    // Line breaks and runs of spaces are one space; a very long announcement is cut at a word, with a mark that it was.
    expect(bar("6 WEEKS\n   FREE").offers).toEqual(["6 WEEKS FREE"]);
    // …and two elements side by side are two words, not one run together.
    expect(bar("<strong>6 WEEKS FREE</strong><span>on select apartments</span>").offers).toEqual(["6 WEEKS FREE on select apartments"]);
    const long = bar(`Lease by Friday and ${"save ".repeat(80)}today`).offers[0]!;
    expect(long.length).toBeLessThanOrEqual(301);
    expect(long.endsWith("…")).toBe(true);
    expect(announcementBar("<html><body>no bar here</body></html>")).toEqual({ offers: [], other: [] });
  });

  it("records a bot-protection page as a refusal", async () => {
    const serve = (body: string, status: number): AdapterContext => ({
      fetch: async () => htmlResponse(body, status),
      log: () => {},
      now: () => STEAD_CAPTURED,
    });
    const b = buildingById("stead-220");
    await expect(stead220.scrape(b, serve("Forbidden", 403))).rejects.toBeInstanceOf(SiteBlockedError);
    await expect(
      stead220.scrape(b, serve("<html><head><title>Attention Required! | Cloudflare</title></head><body>Sorry, you have been blocked</body></html>", 200)),
    ).rejects.toBeInstanceOf(SiteBlockedError);
    const changed = await stead220.scrape(b, serve(`<html><body>${"<p>new site</p>".repeat(2500)}</body></html>`, 200)).catch((e: unknown) => e);
    expect(changed).not.toBeInstanceOf(SiteBlockedError);
    expect((changed as Error).message).toMatch(/page structure may have changed/);
  });
});

describe("stead220 adapter (apartments survive front-end tweaks)", () => {
  const keys = (r: Run): string[] => r.listings.map((l) => `${l.unitNumber}|${l.floorplanName}|${l.beds}|${l.price}|${l.availableDate}`);

  it("takes plan names from the page's data, whatever the cards' first labelled element is", async () => {
    const html = steadList();
    const want = keys(await steadRun());
    expect(want).toHaveLength(26);
    // (a) the card's stretch link gets the label its carousel link has.
    const a = html.replaceAll('class="fp-card-cta-stretch"', 'aria-label="View this plan" class="fp-card-cta-stretch"');
    expect(a).not.toBe(html);
    expect(keys(await steadRun({ list: a }))).toEqual(want);
    // (b) a favourites button becomes the first element of every card.
    const b = html.replaceAll('<div class="fp-card-media">', '<button aria-label="Save to favorites"></button><div class="fp-card-media">');
    expect(b).not.toBe(html);
    expect(keys(await steadRun({ list: b }))).toEqual(want);
    // (c) the meta line says "Residence 01" instead of "Unit 01": cards still join their records by link.
    const c = html.replace(/· Unit (\d+) ·/g, "· Residence $1 ·");
    expect(c).not.toBe(html);
    const rc = await steadRun({ list: c });
    expect(keys(rc)).toEqual(want);
    expect(rc.alsoListed).toHaveLength(3);
    expect(rc.logs.filter((l) => l.includes("match no record"))).toEqual([]);
  });

  it("reports a card that matches no data record instead of listing a plan twice", async () => {
    const list = steadList().replace('href="/floorplans/1" class="fp-card-cta-stretch"', 'href="/floorplans/99" class="fp-card-cta-stretch"');
    expect(list).not.toBe(steadList());
    const page = parseSteadFloorplans(list, "https://stead220.com/", STEAD_CAPTURED);
    expect(page.planCount).toBe(16);
    expect(page.remarks.join("\n")).toMatch(/1 floor-plan card\(s\) match no record in the page's data \(99\)/);
    const r = await steadRun({ list });
    expect(keys(r)).toEqual(keys(await steadRun()));
  });
});

describe("stead220 adapter (a change in the site's data fails the run or is said, never read as news)", () => {
  /** The run's error; the test fails if the run succeeds. */
  const runError = (opts: Parameters<typeof steadRun>[0]): Promise<Error> =>
    steadRun(opts).then(
      () => {
        throw new Error("expected the run to fail");
      },
      (e: unknown) => e as Error,
    );
  /** Today's list page with every apartment entry changed by `edit`, or replaced by what it returns. */
  const everyApartment = (edit: (a: Record<string, unknown>) => unknown): string =>
    withBlob(steadList(), (d) => {
      for (const p of d["units.list"] as Record<string, unknown>[]) {
        const list = p["availability"];
        if (Array.isArray(list)) p["availability"] = list.map((a: Record<string, unknown>) => edit(a) ?? a);
      }
    });
  /** Every plan page served with its data blob changed by `edit`. */
  const everyPlanPage =
    (edit: (data: Record<string, unknown>, key: string) => void) =>
    (url: string): Response | undefined => {
      const m = /^https:\/\/stead220\.com\/floorplans\/(\d+)$/.exec(url);
      return m ? htmlResponse(withBlob(steadPlanPage(m[1]!), (d) => edit(d, m[1]!))) : undefined;
    };
  const LIST = "https://stead220.com/floorplans";

  it("reads a floor written in plain digits as the site's own table does, and prices no apartment whose floor it cannot read", async () => {
    const want = (await steadRun()).listings.map((l) => [l.unitNumber, l.price]);
    // "12" finds floor 12 in the site's table just as 12 does: the same 26 rents.
    const digits = await steadRun({ list: everyApartment((a) => void (a["floorLevel"] = String(a["floorLevel"]))) });
    expect(digits.listings.map((l) => [l.unitNumber, l.price])).toEqual(want);
    expect(digits.gaps).toEqual([]);
    // One floor in a form the site's own lookup misses ("024"): that apartment gets no rent, and the page says why.
    const one = await steadRun({ list: everyApartment((a) => void (a["apartmentNumber"] === "2410" && (a["floorLevel"] = "024"))) });
    expect(one.listings).toHaveLength(25);
    const row = one.alsoListed.find((a) => a.unitNumber === "2410")!;
    expect([row.note, row.price, row.availableDate]).toEqual(["The tracker could not read its floor, which its rent depends on", undefined, "2026-12-12"]);
    expect(one.gaps).toEqual(["The tracker could not read the floor of apartment 2410, which its rent depends on, so it is listed without one."]);
    // No apartment's floor readable (the field renamed, say): the run fails before any plan page is asked for.
    const asked: string[] = [];
    const renamed = everyApartment((a) => {
      a["floor"] = a["floorLevel"];
      delete a["floorLevel"];
    });
    expect((await runError({ list: renamed, serve: (u) => void asked.push(u) })).message).toBe(
      `${LIST} lists 26 apartments to price, none on a floor the tracker can read — page structure may have changed`,
    );
    expect(asked).toEqual([LIST]);
  });

  it("fails rather than price every apartment at its plan's starting price when the price lists change form", async () => {
    // A list in which no floor gives a monthlyRent is no list this reader knows; one withholding a floor's rent (null) is.
    const page = (pricing: unknown) => `<script>window.__SSR_DATA__=${JSON.stringify({ "units.pricing.10": pricing })};</script>`;
    const unknownForm = { problem: "its price list gives no monthlyRent for any floor" };
    expect(readPlanRents(page({ "12": { rent: 3150 } }), "10")).toEqual(unknownForm);
    expect(readPlanRents(page({ "12": 3150 }), "10")).toEqual(unknownForm);
    expect(readPlanRents(page({ "12": [3150] }), "10")).toEqual(unknownForm);
    const known = readPlanRents(page({ "12": { monthlyRent: null }, "14": { rent: 3200 } }), "10");
    expect("floors" in known && [...known.floors.entries()]).toEqual([
      [12, null],
      [14, undefined],
    ]);
    // monthlyRent renamed on every plan page: no page gives a rent, and the run fails.
    const renamed = everyPlanPage((d, key) => {
      for (const entry of Object.values(d[`units.pricing.${key}`] as Record<string, Record<string, unknown>>)) {
        entry["rent"] = entry["monthlyRent"];
        delete entry["monthlyRent"];
      }
    });
    expect((await runError({ serve: renamed })).message).toBe(
      "none of the 13 plan pages gave a rent for its apartments (its price list gives no monthlyRent for any floor) — page structure may have changed",
    );
    // …on plan 10's page alone: its apartments are listed without a rent, and the building's page says why.
    const one = await steadRun({ serve: (u) => (u === "https://stead220.com/floorplans/10" ? renamed(u) : undefined) });
    expect(one.listings).toHaveLength(23);
    expect(one.alsoListed.filter((a) => a.floorplanName === "Medium 1BR - Unit 10").map((a) => [a.unitNumber, a.note])).toEqual([
      ["1210", "Its plan’s page gave no rent the tracker could read this run"],
      ["2410", "Its plan’s page gave no rent the tracker could read this run"],
      ["2710", "Its plan’s page gave no rent the tracker could read this run"],
    ]);
    expect(one.gaps).toEqual([
      "The page for Medium 1BR - Unit 10 gave no rent the tracker could read this run (its price list gives no monthlyRent for any floor), so its apartments are listed without one — the building has not necessarily stopped pricing them.",
    ]);
    // Every list keyed so that no apartment's floor is in it: each apartment would take its plan's starting price.
    const rekeyed = everyPlanPage((d, key) => {
      const list = d[`units.pricing.${key}`] as Record<string, unknown>;
      d[`units.pricing.${key}`] = Object.fromEntries(Object.entries(list).map(([floor, entry]) => [String(Number(floor) + 1000), entry]));
    });
    expect((await runError({ serve: rekeyed })).message).toBe(
      "the price lists on the plan pages give no rent for the floor of any of the 26 apartments, so each would take its plan’s starting price — page structure may have changed",
    );
  });

  it("fails rather than record the building emptied, or most of it set apart, by a change in its lists of apartments", async () => {
    // apartmentNumber renamed: the run fails on the list page, before any plan page is asked for.
    const asked: string[] = [];
    const unnamed = everyApartment((a) => {
      a["number"] = a["apartmentNumber"];
      delete a["apartmentNumber"];
    });
    const noNumbers = `${LIST} lists 26 apartments, none with a number the tracker can read — page structure may have changed`;
    expect((await runError({ list: unnamed, serve: (u) => void asked.push(u) })).message).toBe(noNumbers);
    expect(asked).toEqual([LIST]);
    // The lists hold bare apartment numbers instead of records.
    expect((await runError({ list: everyApartment((a) => a["apartmentNumber"]) })).message).toBe(noNumbers);
    // The status left out, or "now" written another way.
    expect((await runError({ list: everyApartment((a) => void delete a["status"]) })).message).toBe(
      `${LIST} gives 26 of its 26 apartments a status this reader does not know (no status) — page structure may have changed`,
    );
    expect((await runError({ list: everyApartment((a) => void (a["status"] === "now" && (a["status"] = "available_now"))) })).message).toBe(
      `${LIST} gives 25 of its 26 apartments a status this reader does not know (“available_now”) — page structure may have changed`,
    );
    // One apartment without a readable number: left out, and the building's page says so.
    const one = await steadRun({ list: everyApartment((a) => void (a["apartmentNumber"] === "2410" && (a["apartmentNumber"] = "24/10"))) });
    expect(one.listings.map((l) => l.unitNumber)).not.toContain("2410");
    expect(one.listings).toHaveLength(25);
    expect(one.gaps).toEqual([
      "1 apartment the site lists has no number the tracker can read, so it is left out — the site may have changed how it lists apartments.",
    ]);
    // An apartment with no status at all is set apart under words that say so.
    const quiet = await steadRun({ list: everyApartment((a) => void (a["apartmentNumber"] === "2410" && delete a["status"])) });
    expect(quiet.alsoListed.find((a) => a.unitNumber === "2410")).toMatchObject({ note: "The site gives it no status", price: 3275 });
    expect(quiet.logs).toContain("apartment 2410 has no status — listed apart");
    // A building that lists no apartment at all is empty, not a changed page.
    const empty = withBlob(steadList(), (d) => {
      for (const p of d["units.list"] as Record<string, unknown>[]) p["availability"] = [];
    });
    const none = await steadRun({ list: empty });
    expect([none.listings.length, none.alsoListed.length, none.gaps]).toEqual([0, 16, []]);
  });

  it("says on the building's page when it cannot read the day an apartment is free from", async () => {
    const gap = "Apartment 1210 is marked free from a given day, but the tracker cannot read the day the site gives, so it is listed with no move-in day.";
    // The day written as a timestamp: the site's own table shows "Contact for availability" for it, and so does the tracker.
    const stamped = await steadRun({
      list: everyApartment((a) => void (a["status"] === "on_date" && (a["availableOn"] = `${String(a["availableOn"])}T00:00:00.000Z`))),
    });
    expect(stamped.listings).toHaveLength(26);
    expect(stamped.listings.find((l) => l.unitNumber === "1210")).toMatchObject({ price: 3150, availableDate: null });
    expect(stamped.gaps).toEqual([gap]);
    // The field renamed: the same.
    const renamed = everyApartment((a) => {
      a["availableFrom"] = a["availableOn"];
      delete a["availableOn"];
    });
    expect((await steadRun({ list: renamed })).gaps).toEqual([gap]);
    // Several are named together.
    const list = steadBlob([
      steadPlan({ availability: [apt("1210", 12, "on_date", "soon"), apt("2410", 24, "on_date", null), apt("2710", 27, "on_date", "2026-13-01")] }),
    ]);
    expect((await steadRun({ list })).gaps).toEqual([
      // (This made-up page has no floor-plan cards, which is said too.)
      "The tracker could not read the floor-plan cards on the site’s list page this run, so which plans the site shows as “Contact for pricing” rests on the page’s data alone.",
      "Apartments 1210, 2410 and 2710 are marked free from given days, but the tracker cannot read the days the site gives, so they are listed with no move-in day.",
    ]);
    // As captured: nothing to say.
    expect((await steadRun()).gaps).toEqual([]);
  });
});

describe("stead220 adapter (never anywhere robots.txt keeps robots out of; what the site shows, by its own rules)", () => {
  const LIST = "https://stead220.com/floorplans";
  const redirect = (to: string): Response => new Response(null, { status: 302, headers: { location: to } });

  it("builds a plan page's address only from a plan number in plain digits", () => {
    expect(planPageUrl("10", "https://stead220.com/")).toBe("https://stead220.com/floorplans/10");
    expect(planPageUrl("2802", "https://stead220.com/some/where/")).toBe("https://stead220.com/floorplans/2802");
    for (const key of ["../api/trpc/units.list", "%2e%2e/api/x", "1/../../api/x", "..%2fapi/x", "10?x=1", "10#a", "1.5", "", "1234567", " 10"]) {
      expect(planPageUrl(key, "https://stead220.com/"), key).toBeNull();
    }
  });

  it("never asks for a plan page at an address its data makes up, and says so", async () => {
    // Plan 10's number written as a path out of /floorplans/: never put in an address.
    const list = withBlob(steadList(), (d) => {
      for (const p of d["units.list"] as Record<string, unknown>[]) if (p["unitNumber"] === 10) p["unitNumber"] = "../api/trpc/units.list";
    });
    const r = await steadRun({ list });
    expect(r.requests.filter((u) => !/^https:\/\/stead220\.com\/floorplans(\/\d+)?$/.test(u))).toEqual([]);
    expect(r.requests).toHaveLength(13); // the list, and the 12 other plans with apartments to price
    expect(r.listings).toHaveLength(23);
    expect(r.alsoListed.filter((a) => a.floorplanName === "Medium 1BR - Unit 10").map((a) => [a.unitNumber, a.note, a.url])).toEqual(
      ["1210", "2410", "2710"].map((n) => [n, "Its plan’s page was not read: the site gives the plan a number in a form the tracker does not ask for", LIST]),
    );
    expect(r.gaps).toEqual([
      "The site gives the plan Medium 1BR - Unit 10 a number in a form the tracker does not ask for, so its page was not read and its apartments are listed without a rent.",
    ]);
  });

  it("follows no redirect: a page that redirects fails the run, and wherever it points is never asked for", async () => {
    const plan10 = "https://stead220.com/floorplans/10";
    const asked: string[] = [];
    const failed = await steadRun({
      serve: (u) => {
        asked.push(u);
        return u === plan10 ? redirect("/api/trpc/units.list") : undefined;
      },
    }).catch((e: unknown) => e as Error);
    expect(failed).toBeInstanceOf(Error);
    expect((failed as Error).message).toBe(`${plan10} redirects to /api/trpc/units.list — not followed`);
    expect(asked.some((u) => u.includes("/api/"))).toBe(false);
    expect(asked.at(-1)).toBe(plan10);
    // The list page the same.
    await expect(steadRun({ serve: (u) => (u === LIST ? redirect("https://stead220.com/admin/") : undefined) })).rejects.toThrow(
      `${LIST} redirects to https://stead220.com/admin/ — not followed`,
    );
  });

  it("withholds the price of the penthouses the site withholds by number, with or without their cards", async () => {
    const penthouse = (unitNumber: number | string, apartment: string) =>
      steadPlan({ id: 20, unitNumber, unitName: `PH Large 1BR - Unit ${unitNumber}`, startingPrice: 6100, priceDisplay: "$6,100", availability: [apt(apartment, 28)] });
    for (const n of [2801, 2804, 2806, 2807]) {
      const page = parseSteadFloorplans(steadBlob([penthouse(n, String(n))]), "https://stead220.com/", STEAD_CAPTURED, rentsFor(String(n), { "28": { monthlyRent: 6100 } }));
      expect(page.listings, String(n)).toEqual([]);
      expect(page.rentPages, String(n)).toEqual([]); // its page is not even asked for
      expect(page.alsoListed.map((a) => [a.unitNumber, a.note, a.price]), String(n)).toEqual([[String(n), "Contact for pricing", undefined]]);
    }
    // The site's rule is a match of whole numbers: another penthouse, or the number written as text, is priced as the site prices it.
    for (const [n, apartment] of [[2805, "2805"], ["2801", "2801"]] as const) {
      const page = parseSteadFloorplans(steadBlob([penthouse(n, apartment)]), "https://stead220.com/", STEAD_CAPTURED, rentsFor(String(n), { "28": { monthlyRent: 6100 } }));
      expect(page.listings.map((l) => [l.unitNumber, l.price]), String(n)).toEqual([[apartment, 6100]]);
    }
  });

  it("says so on the building's page when no floor-plan card can be read, and still reads every apartment from the data", async () => {
    const want = (await steadRun()).listings.map((l) => [l.unitNumber, l.price, l.availableDate]);
    const noCards = steadList().replaceAll('class="floorplan-card', 'class="plan-tile');
    expect(noCards).not.toBe(steadList());
    const r = await steadRun({ list: noCards });
    expect(r.listings.map((l) => [l.unitNumber, l.price, l.availableDate])).toEqual(want);
    expect(r.gaps).toEqual([
      "The tracker could not read the floor-plan cards on the site’s list page this run, so which plans the site shows as “Contact for pricing” rests on the page’s data alone.",
    ]);
    expect((await steadRun()).gaps).toEqual([]);
  });

  it("says on the building's page when the site lists an apartment under two plans", async () => {
    const twice = (reverse: boolean) =>
      withBlob(steadList(), (d) => {
        const plans = d["units.list"] as Record<string, unknown>[];
        const plan4 = plans.find((p) => p["unitNumber"] === 4)!;
        (plan4["availability"] as object[]).push(apt("2410", 24));
        if (reverse) plans.reverse();
      });
    for (const reverse of [false, true]) {
      const r = await steadRun({ list: twice(reverse) });
      // Kept under the lower-numbered plan, at that plan's rent for floor 24, whatever the order of the data.
      expect(r.listings.filter((l) => l.unitNumber === "2410").map((l) => [l.floorplanName, l.price])).toEqual([["Medium 1BR - Unit 04", 3355]]);
      expect(r.listings).toHaveLength(26);
      expect(r.gaps).toEqual([
        "Apartment 2410 is listed under two floor plans on the site, Medium 1BR - Unit 04 and Medium 1BR - Unit 10: the tracker records it under Medium 1BR - Unit 04 only, and the site may show it at another rent under Medium 1BR - Unit 10.",
      ]);
    }
  });
});

describe("sightmap adapter (legacy Sep 2026 capture)", () => {
  it("still maps the old payload, now without dropping its 18-month units", async () => {
    const { listings } = await run(sightmap, "1225-old-town", "legacy-2026-09/1225-old-town");
    expect(listings.length).toBeGreaterThanOrEqual(4);
    expect(listings.every((l) => /^\d{3,4}$/.test(l.unitNumber ?? ""))).toBe(true);
    expect(listings.every((l) => !l.floorplanName.includes("{"))).toBe(true);
    expect(listings.every((l) => l.leaseTermMonths != null)).toBe(true);
    const known = listings.find((l) => l.unitNumber === "0624");
    expect(known).toMatchObject({ beds: 0, sqft: 546 });
    // Unit 1308 was one of the over-cap teasers the cap used to throw away.
    expect(listings.find((l) => l.unitNumber === "1308")).toBeDefined();
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isNearStart, startCandidates } from "../../shared/src/leaseStart";
import { isAvailableNow } from "../../shared/src/listing";
import { addDays, daysBetween } from "../../shared/src/time";
import {
  builtScripts,
  comparePictures,
  compiledConfig,
  compiledHistory,
  compileWorld,
  DAY1,
  DAY2,
  DAY3,
  launch,
  LEASE_START,
  nowUnit,
  openApp,
  overflowX,
  removeWorlds,
  REPO,
  say,
  scenePicture,
  scenePictureAtRest,
  serveDist,
  setSlider,
  TODAY,
  unit,
  type Run,
} from "./helpers";

/**
 * The dashboard, in a real browser, against data compiled for the purpose.
 *
 * What is checked is what the owner asked the tracker for and what a review
 * of the dashboard found it getting wrong: every listed apartment is there
 * with its rent, lease length and move-in date; nothing is hidden or
 * asserted from a gap; one broken part does not take the page down; it
 * works from the keyboard and on a phone.
 */

/** Every building the tracker follows, as its config lists them (the worlds below are compiled with that config). */
const IDS = (JSON.parse(readFileSync(join(REPO, "buildings.json"), "utf8")) as { buildings: { id: string }[] }).buildings.map(
  (b) => b.id,
);
const GAP =
  "The building’s own website refused the tracker this run (HTTP 403). Its special offers and “vacant since” dates come from that page, so they are missing from this snapshot — the building has not necessarily withdrawn them.";
const TABLE = [
  { months: 12, price: 3846 },
  { months: 14, price: 2409 },
  { months: 18, price: 2382 },
];
const UNPRICED = ["Utility Billing Bundle: Varies", "Renters Liability Insurance - Third Party: Varies"];
/** The title on the rent a site advertises for an apartment, where the site calls that rent the lowest possible for it. */
const LOWEST_TITLE =
  "The site calls this the lowest possible rent for the apartment: the rent for a given move-in date and lease length, the one shown included, can be higher.";
/** The title on a floor box holding text that is not a number. */
const UNREADABLE = "Not a number, so this box filters nothing";
/** The Sinclair's feed: one 12-month price per apartment, a range of required charges, and two it gives no number for. */
const SINCLAIR = {
  leaseTermMonths: 12,
  monthlyFees: { min: 120, max: 220 },
  monthlyFeesUnpriced: ["Renter Provided Liability Insurance: Varies", "Utility - Electric Service: 3rd Party"],
};

// ---- an ordinary three days -------------------------------------------------
const ordinary: [string, Run][] = [
  [
    DAY1,
    {
      "old-town-park-1": {
        units: [
          nowUnit("2026-11-17", "2313", 0, 2457, { priceMax: 2478, floorplanName: "S2" }),
          unit("2002", 2, 4381, { priceMax: 4500, availableDate: "2026-12-07" }),
        ],
      },
    },
  ],
  [
    DAY2,
    {
      "1225-old-town": {
        units: [
          nowUnit("2026-11-18", "0812", 0, 2400, { leaseTermMonths: 18, leaseTerms: [{ months: 12, price: 3900 }, { months: 18, price: 2400 }] }),
          unit("0704", 2, 4874, { leaseTermMonths: 18, leaseTerms: [{ months: 12, price: 5058 }, { months: 18, price: 4874 }], availableDate: "2027-01-19" }),
          nowUnit("2026-11-18", "1503", 2, 5007, { leaseTermMonths: 18, leaseTerms: [{ months: 12, price: 5095 }, { months: 18, price: 5007 }] }),
        ],
      },
      "old-town-park-1": {
        units: [
          nowUnit("2026-11-18", "2313", 0, 2457, { priceMax: 2478, floorplanName: "S2" }),
          unit("1004", 1, 3602, { priceMax: 3623, availableDate: "2026-11-26" }),
          unit("1906", 1, 3668, { priceMax: 3689, availableDate: "2026-12-10" }),
        ],
      },
    },
  ],
  [
    DAY3,
    {
      "1225-old-town": {
        gaps: [GAP],
        units: [
          nowUnit(TODAY, "0812", 0, 2382, {
            floorplanName: "bhre3.1 Studio",
            leaseTermMonths: 18,
            leaseTerms: TABLE,
            vacantSince: "2026-10-08",
            monthlyFeesUnpriced: UNPRICED,
            url: "https://www.1225oldtown.com/OnlineLeasing.aspx?UnitId=12",
          }),
          unit("0704", 2, 4874, { leaseTermMonths: 18, leaseTerms: [{ months: 12, price: 5058 }, { months: 18, price: 4874 }], availableDate: "2027-01-19", monthlyFeesUnpriced: UNPRICED }),
          nowUnit(TODAY, "1503", 2, 5007, { leaseTermMonths: 18, leaseTerms: [{ months: 12, price: 5095 }, { months: 18, price: 5007 }], monthlyFees: { min: 100, max: 230 } }),
          unit("0509", 1, 3774, { leaseTermMonths: 13, leaseTerms: [{ months: 13, price: 3774 }, { months: 18, price: 3800 }], availableDate: "2026-12-01" }),
        ],
      },
      "old-town-park-1": {
        units: [
          nowUnit(TODAY, "2313", 0, 2457, { priceMax: 2478, floorplanName: "S2" }),
          unit("1004", 1, 3602, { priceMax: 3623, availableDate: "2026-12-03" }), // its move-in date moved
          unit("2002", 2, 4381, { priceMax: 4500, availableDate: "2026-12-07" }), // gone on day 2, back today
          unit("1906", 1, 3700, { availableDate: "2026-12-10" }), // a range yesterday, a single price today
        ],
      },
      "old-town-park-2": { units: [nowUnit(TODAY, "0701", 2, 4501, { priceMax: 4891 }), unit("2604", 0, 2449)] },
      "old-town-park-3": {
        units: [unit("1703", 0, 2330, { priceMax: 2369, availableDate: "2026-11-26", planType: "Convertible" })],
        alsoListed: [{ unitNumber: "4003", floorplanName: "PH3-1", beds: null, note: "Penthouse — Contact for Pricing" }],
      },
      "the-leo": {
        notices: ["Receive a 1/2 month free on our final availability for 2026!"],
        units: [
          nowUnit(TODAY, "705", 1, 3093, { vacantSince: "2026-09-22" }),
          nowUnit(TODAY, "602", 0, 2635, { planType: "Jr 1 Bedroom", floorplanName: "Jr 1 Bedroom" }),
        ],
      },
      "stead-220": {
        units: [
          nowUnit(TODAY, null, 0, 2475, { floorplanName: "Large Studio - Unit 01", sqft: null, sourceUpdatedAt: "2026-09-17T20:57:40.000Z" }),
          nowUnit(TODAY, null, 2, 4525, { floorplanName: "Medium 2BR - Unit 09", sqft: null }),
          nowUnit(TODAY, "2809", 0, 3410, { floorplanName: "PH Medium Studio - Unit 2809", sqft: null }),
        ],
        alsoListed: [{ unitNumber: null, floorplanName: "Medium Studio - Unit 05", beds: 0, note: "Contact for Pricing" }],
      },
      // Read for the first time today, as their feeds give them: one 12-month price per apartment.
      "the-sinclair": {
        units: [
          nowUnit(TODAY, "0905", 2, 5348, { ...SINCLAIR, baths: 2, sqft: 1205, floorplanName: "2 Bed/2 Bath-2D-2" }),
          unit("0213", 0, 2412, { ...SINCLAIR, sqft: 505, floorplanName: "Studio-S1", availableDate: "2026-12-15" }),
        ],
      },
      // Its charges come from its Fees page: one figure for each floor plan.
      "exhibit-on-superior": {
        units: [
          nowUnit(TODAY, "1001", 2, 3876, { baths: 2, sqft: 899, floorplanName: "2 bedroom 2 bathroom", leaseTermMonths: 12, monthlyFees: { min: 245, max: 245 } }),
          unit("0910", 0, 2375, {
            sqft: 478,
            floorplanName: "10 Convertible N",
            planType: "Junior Convertible",
            leaseTermMonths: 12,
            availableDate: "2027-01-12",
            monthlyFees: { min: 170, max: 170 },
          }),
        ],
      },
    },
  ],
];

// ---- a rough day ------------------------------------------------------------
// 1225's newest snapshot comes from the previous scraper; one building has
// never been read; one lists nothing; one was refused by the site.
const rough: [string, Run][] = [
  [
    DAY2,
    {
      "1225-old-town": { units: [nowUnit("2026-11-18", "0812", 0, 2382, { leaseTermMonths: 18, leaseTerms: TABLE })] },
      "the-leo": { units: [nowUnit("2026-11-18", "705", 1, 3093), nowUnit("2026-11-18", "602", 0, 2635, { planType: "Jr 1 Bedroom" })] },
    },
  ],
  [
    DAY3,
    {
      "1225-old-town": {
        units: [
          { ...unit("0812", 0, 2409, { leaseTermMonths: 14 }), availableDate: TODAY },
          { ...unit("1503", 2, 5071, { leaseTermMonths: 14 }), availableDate: TODAY },
        ],
        omitted: [
          { unitNumber: "0704", floorplanName: "bhrb3.2", beds: 2, baths: 2, sqft: 1134, advertisedPrice: 4874, leaseTermMonths: 18, reason: "over-cap" },
          { unitNumber: "0701", floorplanName: "bhrb4.2", beds: 2, baths: 2, sqft: 1166, advertisedPrice: 4944, leaseTermMonths: 18, reason: "over-cap" },
        ],
      },
      "old-town-park-1": { units: [nowUnit(TODAY, "2313", 0, 2457, { priceMax: 2478 })] },
      "old-town-park-3": { units: [] },
      "the-leo": { error: "the site's bot protection refused the request (HTTP 403)", blocked: true },
      "stead-220": { units: [nowUnit(TODAY, null, 0, 2475, { floorplanName: "Large Studio - Unit 01", sqft: null })] },
    },
  ],
];

/** "Jul 19, 2027": a day as the page writes it. */
// ---- one building's table with every badge a row can carry ------------------
/** 1225 Old Town with a Convertible and four one-bedrooms: today one is listed for the first time (NEW), one is back
 *  after a day away (BACK) and one was listed yesterday without a price (PRICED). Each is priced for 18 months and
 *  for 12, as 1225 prices them. */
const badges: [string, Run][] = (() => {
  const terms = (price: number, twelve: number) => ({ leaseTermMonths: 18, leaseTerms: [{ months: 12, price: twelve }, { months: 18, price }] });
  const studio = () => unit("0417", 0, 2767, { planType: "Convertible", floorplanName: "bhre8.1 Convertible", ...terms(2767, 2814), availableDate: "2027-02-23" });
  const oneBed = (n: string, price: number) => unit(n, 1, price, { floorplanName: "bhra6.1 1 BR, 1 BTH", ...terms(price, price), availableDate: "2027-02-16" });
  return [
    [DAY1, { "1225-old-town": { units: [studio(), oneBed("0510", 3466), oneBed("0705", 3466)] } }],
    [
      DAY2,
      {
        "1225-old-town": {
          units: [studio(), oneBed("0510", 3466)],
          alsoListed: [{ unitNumber: "1608", floorplanName: "bhra6.1 1 BR, 1 BTH", beds: 1, note: "Contact for Pricing" }],
        },
      },
    ],
    [DAY3, { "1225-old-town": { units: [studio(), oneBed("0510", 3466), oneBed("0705", 3466), oneBed("1608", 3511), oneBed("0922", 3603)] } }],
  ];
})();

// ---- two buildings as their sites listed them --------------------------------
/** 1225 Old Town and Stead 220 modelled on what their sites listed on 10 December 2026 (days 1 and 2) and 11 December
 *  (day 3), moved to the test's days. 1225's thirteen apartments each have seventeen lease lengths, 2 to 18 months:
 *  advertised for 18, the same from 13 to 18, a price of its own for 12 and dearer the shorter. On day 3 1608 is new,
 *  1308 has gone, 0725 is $47 cheaper and 0704 can be moved into a week later than on day 2. Stead 220 names each
 *  apartment by its plan, but for three penthouses, and lists four more without a price. On day 1 its nine plans are
 *  at the rents they were first listed at, in August 2026: six have risen since and three fallen, and the table's
 *  change column says by how much, as it does for the real building. */
const listed: [string, Run][] = (() => {
  const terms = (price: number, twelve: number) => ({
    leaseTermMonths: 18,
    leaseTerms: Array.from({ length: 17 }, (_, i) => i + 2).map((months) => ({
      months,
      price: months > 12 ? price : months === 12 ? twelve : Math.round(twelve * (1 + (12 - months) * 0.03)),
    })),
  });
  const oldTown = (day: 1 | 2 | 3, today: string) => [
    unit("0406", 1, 3131, { sqft: 703, floorplanName: "bhra3.1 1 BR, 1 BTH", ...terms(3131, 3131), availableDate: "2027-02-16" }),
    unit("0417", 0, 2767, { sqft: 595, floorplanName: "bhre8.1 Convertible", planType: "Convertible", ...terms(2767, 2814), availableDate: "2027-02-23" }),
    nowUnit(today, "0509", 1, 3678, { sqft: 941, floorplanName: "bhra14.1 1 BR, 1 BTH", ...terms(3678, 3678), vacantSince: "2026-10-08" }),
    nowUnit(today, "0701", 2, 4829, { baths: 2, sqft: 1166, floorplanName: "bhrb4.2 2 BR, 2 BTH", ...terms(4829, 7512), vacantSince: "2026-11-02" }),
    unit("0704", 2, 4759, { baths: 2, sqft: 1134, floorplanName: "bhrb3.2 2 BR, 2 BTH", ...terms(4759, 4941), availableDate: day === 3 ? "2027-01-19" : "2027-01-12" }),
    nowUnit(today, "0705", 1, 3466, { sqft: 787, floorplanName: "bhra7.1 1 BR, 1 BTH", ...terms(3466, 3466), vacantSince: "2026-11-02" }),
    unit("0718", 1, 3603, { sqft: 864, floorplanName: "bhra12.1 1 BR, 1 BTH", ...terms(3603, 3603), availableDate: "2026-12-12" }),
    unit("0725", 1, day === 3 ? 3411 : 3458, { sqft: 786, floorplanName: "bhra6.1 1 BR, 1 BTH", ...(day === 3 ? terms(3411, 3458) : terms(3458, 3505)), availableDate: "2027-01-17" }),
    nowUnit(today, "0812", 0, 2286, { sqft: 543, floorplanName: "bhre3.1 Studio", ...terms(2286, 2334), vacantSince: "2026-10-08" }),
    nowUnit(today, "0918", 1, 3496, { sqft: 864, floorplanName: "bhra12.1 1 BR, 1 BTH", ...terms(3496, 3496), vacantSince: "2026-09-09" }),
    unit("1022", 1, 3653, { sqft: 858, floorplanName: "bhra11.1 1 BR, 1 BTH", ...terms(3653, 3653), availableDate: "2027-01-01" }),
    ...(day === 3 ? [] : [nowUnit(today, "1308", 2, 5544, { baths: 2, sqft: 1225, floorplanName: "bhrb5.2 2 BR, 2 BTH", ...terms(5544, 6664) })]),
    unit("1505", 1, 3531, { sqft: 787, floorplanName: "bhra7.1 1 BR, 1 BTH", ...terms(3531, 3531), availableDate: "2027-01-04" }),
    ...(day === 3 ? [unit("1608", 1, 3511, { sqft: 786, floorplanName: "bhra6.1 1 BR, 1 BTH", ...terms(3511, 3511), availableDate: "2027-02-16" })] : []),
  ];
  const stead = (day: 1 | 2 | 3, today: string) => {
    /** The rent a plan was first listed at, on day 1, and the rent since. */
    const rent = (first: number, since: number): number => (day === 1 ? first : since);
    return {
      units: [
        nowUnit(today, null, 0, rent(2150, 2575), { floorplanName: "Large Studio - Unit 01", sqft: null }),
        nowUnit(today, null, 1, rent(3885, 3780), { floorplanName: "Large 1BR + Den - Unit 02", planType: "1 Bed + Den", sqft: null }),
        nowUnit(today, null, 1, rent(3120, 3325), { floorplanName: "Medium 1BR - Unit 04", sqft: null }),
        nowUnit(today, null, 1, rent(3450, 3780), { floorplanName: "Large 1BR - Unit 06", sqft: null }),
        nowUnit(today, null, 1, rent(3440, 3610), { floorplanName: "Large 1BR - Unit 07", sqft: null }),
        nowUnit(today, null, 0, rent(2520, 2640), { floorplanName: "Large Studio - Unit 08", sqft: null }),
        nowUnit(today, null, 2, rent(4490, 4625), { baths: 2, floorplanName: "Medium 2BR - Unit 09", sqft: null }),
        nowUnit(today, null, 1, rent(3305, 3150), { floorplanName: "Medium 1BR - Unit 10", sqft: null }),
        nowUnit(today, null, 2, rent(5190, 5135), { baths: 2, floorplanName: "Large 2BR - Unit 12", sqft: null }),
        unit("2802", 1, 3785, { floorplanName: "PH Medium 1BR - Unit 2802", sqft: null }),
        unit("2803", 1, 3805, { floorplanName: "PH Medium 1BR - Unit 2803", sqft: null }),
        unit("2809", 0, 3410, { floorplanName: "PH Medium Studio - Unit 2809", sqft: null }),
      ],
      alsoListed: [
        { unitNumber: null, floorplanName: "Medium 1BR - Unit 03", beds: 1, note: "Contact for pricing" },
        { unitNumber: null, floorplanName: "Medium Studio - Unit 05", beds: 0, note: "Contact for pricing" },
        { unitNumber: null, floorplanName: "Medium Studio - Unit 11", beds: 0, note: "Contact for pricing" },
        { unitNumber: null, floorplanName: "Large Studio - Unit 13", beds: 0, note: "Contact for pricing" },
      ],
    };
  };
  return [
    [DAY1, { "1225-old-town": { units: oldTown(1, "2026-11-17") }, "stead-220": stead(1, "2026-11-17") }],
    [DAY2, { "1225-old-town": { units: oldTown(2, "2026-11-18") }, "stead-220": stead(2, "2026-11-18") }],
    [DAY3, { "1225-old-town": { units: oldTown(3, TODAY) }, "stead-220": stead(3, TODAY) }],
  ];
})();

const long = (day: string): string =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

let site: Awaited<ReturnType<typeof serveDist>>;
let noWebgl: Browser;
let ordinaryData: string;
let roughData: string;
let badgeData: string;
let listedData: string;

beforeAll(async () => {
  site = await serveDist();
  noWebgl = await launch(false);
  ordinaryData = compileWorld("ordinary", ordinary);
  roughData = compileWorld("rough", rough);
  badgeData = compileWorld("badges", badges);
  listedData = compileWorld("listed", listed);
});
afterAll(async () => {
  await noWebgl?.close();
  await site?.close();
  removeWorlds();
});

describe("the dashboard", () => {
  it("counts what is listed, in three move-in buckets that add up", async () => {
    const { page, context, errors } = await openApp(noWebgl, site.origin, ordinaryData);
    expect(await page.locator(".cards a.card").count()).toBe(IDS.length);

    // Recomputed here from the compiled data, not read back from the page.
    const focus = compiledConfig(ordinaryData).focus?.beds ?? [];
    let now = 0;
    let later = 0;
    let undated = 0;
    let allSizes = 0;
    for (const id of IDS) {
      const latest = compiledHistory(ordinaryData, id).latest!;
      allSizes += latest.units.length;
      for (const u of latest.units.filter((x) => focus.includes(x.beds))) {
        const state = isAvailableNow(u, latest.timestamp);
        if (state === true) now++;
        else if (u.availableDate) later++;
        else undated++;
      }
    }
    expect([now, later, undated].every((n) => n > 0)).toBe(true); // the world exercises all three
    const tile = await say(page, ".stat-tile");
    expect(tile).toContain(
      `${now} move-in now · ${later} later · ${undated} with no move-in date on record · ${allSizes} listings of all sizes`,
    );
    expect(tile).toMatch(new RegExp(`on market ${now + later + undated} `, "i"));
    expect(errors).toEqual([]);
    await context.close();
  });

  it("says how close the market is to the day the lease is to start, and goes by the reader's own day once they set one", async () => {
    const { page, context, errors } = await openApp(noWebgl, site.origin, ordinaryData);
    const config = compiledConfig(ordinaryData);
    const start = config.focus!.leaseStart!;
    expect(start).toBe(LEASE_START); // the day this world's config names, as the compiler passed it on
    // Recomputed here from the compiled data, not read back from the page.
    const market = IDS.map((id) => ({ id, latest: compiledHistory(ordinaryData, id).latest })).flatMap((b) =>
      b.latest ? [{ building: b.id, asOf: b.latest.timestamp, units: b.latest.units }] : [],
    );
    const against = (day: string) => startCandidates(market, config.focus!.beds, day, TODAY);
    const nameOf = (id: string) => config.buildings.find((b) => b.id === id)!.name;

    // The tracker's day is months away: nothing listed can start near it, and the panel says how close the closest is.
    const far = against(start);
    expect(far.filter((c) => isNearStart(c.fit))).toEqual([]);
    const closest = far[0]!;
    let panel = await say(page, ".start-panel");
    expect(panel).toContain(`For a lease starting ${long(start)}`);
    expect(panel).toContain(`${daysBetween(TODAY, start)} days from today`);
    // It names the sizes it speaks of: a 1 BR free later than these is not what is shopped for.
    expect(config.focus!.beds).toEqual([0, 2]);
    expect(panel).toContain("No studio or 2 BR on the market yet can start near that date.");
    expect(panel).toContain(
      `The latest move-in date listed today for a studio or 2 BR is ${long(closest.fit.moveInDay!)} (${nameOf(closest.building)} #${closest.unit.unitNumber}), ${closest.fit.daysBefore} days before your start.`,
    );
    // Three days of runs are too few to say when listings for that day will appear, and it says so rather than guess.
    const watched = IDS.reduce((n, id) => n + (compiledHistory(ordinaryData, id).listingLead?.days.length ?? 0), 0);
    expect(watched).toBeLessThan(5);
    expect(panel).toContain(`has not yet watched enough apartments being listed with a future move-in date to say (${watched} so far)`);
    // The closest listings, closest first.
    const rows = () => page.locator(".start-table tbody tr");
    expect(await rows().first().innerText()).toContain(`${nameOf(closest.building)} #${closest.unit.unitNumber}`);
    expect(await rows().count()).toBe(Math.min(6, far.filter((c) => c.fit.daysBefore !== null).length));
    // Its site headlines an 18-month lease: the row says so, and gives the 12-month price the owner compares at.
    expect(closest.unit.unitNumber).toBe("0704");
    expect((await rows().first().innerText()).replace(/\s+/g, " ")).toContain("$4,874 18-mo lease · 12-mo $5,058");
    // The Sinclair's site calls the rent it advertises for each apartment the lowest possible: said under the table where one
    // of its apartments is in it.
    const lowest =
      "At The Sinclair, the site calls the rent it advertises for each apartment the lowest possible for it: the rent for a given move-in date and lease length, the one shown included, can be higher.";
    const shownFar = far.filter((c) => c.fit.daysBefore !== null).slice(0, 6);
    expect(panel.includes(lowest)).toBe(shownFar.some((c) => c.building === "the-sinclair"));

    // The reader sets a day three weeks off: now listings are near it, and they are counted and listed closest first.
    const own = "2026-12-10";
    await page.getByRole("button", { name: "Change date" }).click();
    await page.locator('.start-edit input[type="date"]').fill(own);
    const near = against(own).filter((c) => isNearStart(c.fit));
    expect(near.length).toBeGreaterThan(1);
    panel = await say(page, ".start-panel");
    expect(panel).toContain(`For a lease starting ${long(own)}`);
    expect(panel).toContain("your own date, kept in this browser");
    expect(panel).toContain(`${near.length} listed apartments (studio or 2 BR) can start near that date`);
    expect(panel).toContain(`the phone alert goes by the tracker’s, ${long(start)}`);
    expect(await rows().count()).toBe(near.length);
    expect(await rows().first().innerText()).toContain(`${nameOf(near[0]!.building)} #${near[0]!.unit.unitNumber}`);
    // Both of The Sinclair's apartments are near this day, and their rents are the ones its site calls the lowest possible.
    expect(near.filter((c) => c.building === "the-sinclair")).toHaveLength(2);
    expect(panel).toContain(lowest);
    expect(await rows().filter({ hasText: "The Sinclair" }).first().locator("td.num > span").getAttribute("title")).toBe(
      LOWEST_TITLE,
    );
    expect(await rows().filter({ hasText: "Exhibit on Superior" }).first().locator("td.num > span").getAttribute("title")).toBeNull();
    expect(await page.evaluate(() => localStorage.getItem("chiapartment.leaseStart"))).toBe(own);

    // It is kept for the next visit, and a building's own table goes by it too.
    await page.reload({ waitUntil: "networkidle" });
    expect(await say(page, ".start-panel")).toContain(`For a lease starting ${long(own)}`);
    await page.goto(`${site.origin}/chiapartment/#/b/old-town-park-1`, { waitUntil: "networkidle" });
    await page.locator(".start-sort").waitFor();
    expect(await say(page, ".start-sort")).toContain(`${long(own)}, the day your lease is to start`);
    await page.getByRole("button", { name: "Closest first" }).click();
    // Unit 2002 is free on 7 Dec, three days before that day: first, and marked.
    expect(await page.locator("table.units tbody tr").first().innerText()).toMatch(/2002[\s\S]*3d early/);

    // Back on the dashboard, one click returns to the tracker's day.
    await page.goto(`${site.origin}/chiapartment/#/`, { waitUntil: "networkidle" });
    await page.locator(".start-panel").waitFor();
    await page.getByRole("button", { name: "Change date" }).click();
    await page.getByRole("button", { name: `Back to ${long(start)}` }).click();
    expect(await say(page, ".start-panel")).toContain(`For a lease starting ${long(start)}`);
    expect(await page.evaluate(() => localStorage.getItem("chiapartment.leaseStart"))).toBeNull();
    expect(errors).toEqual([]);
    await context.close();
  });

  it("says when to expect listings for that day, from the record of how far ahead apartments were listed, and what that record is worth", async () => {
    // Old Town Park I, three evenings. Eight apartments stand listed throughout; five more are listed with a
    // move-in day still ahead (30, 60 and 90 days on the second evening, 45 and 75 on the third), one when already free.
    const D2 = "2026-11-18";
    const D3 = TODAY;
    const base = (day: string) => Array.from({ length: 8 }, (_, i) => nowUnit(day, `10${i}`, i % 3, 2000 + i * 100));
    const ahead = (seen: string, n: string, days: number) => unit(n, 1, 3000, { availableDate: addDays(seen, days) });
    const second = [ahead(D2, "201", 30), ahead(D2, "202", 60), ahead(D2, "203", 90)];
    const runs: [string, Run][] = [
      [DAY1, { "old-town-park-1": { units: base("2026-11-17") } }],
      [DAY2, { "old-town-park-1": { units: [...base(D2), ...second] } }],
      [DAY3, { "old-town-park-1": { units: [...base(D3), ...second, ahead(D3, "301", 45), ahead(D3, "302", 75), nowUnit(D3, "303", 0, 2100)] } }],
    ];
    const data = compileWorld("watched", runs);
    expect(compiledHistory(data, "old-town-park-1").listingLead).toEqual({ days: [30, 45, 60, 75, 90], listedWhenFree: 1, first: D2, last: D3 });
    const { page, context, errors } = await openApp(noWebgl, site.origin, data);
    const panel = await say(page, ".start-panel");
    // 90 days before 19 Jul is 20 Apr; 60 days before is 20 May; a month before 20 Apr is 21 Mar.
    expect(panel).toContain(
      "When to expect them. The tracker has watched 5 apartments of all sizes being listed with a move-in date still ahead — 5 at Old Town Park I — " +
        "between Nov 18, 2026 and Nov 19, 2026: a small record, and none of it from March to July, the time of year when apartments for that day would be listed. " +
        "The longest notice was 90 days; half had 60 days or more. " +
        "On that record, an apartment free on Jul 19, 2027 itself would be listed from about Apr 20, 2027, and half of such apartments would have been listed by May 20, 2027. " +
        "One free up to 30 days earlier, which this page also counts as near, would be listed up to a month sooner: from about Mar 21, 2027. " +
        "(1 more apartment was listed only once it could be moved into.)",
    );
    expect(panel).not.toContain("That day has come");
    await page.locator(".start-details summary").click();
    const each = await page.locator(".start-details li").allInnerTexts();
    expect(each).toHaveLength(IDS.length);
    expect(each).toContain("Old Town Park I: 30 to 90 days ahead, half of them 60 or more (5 listings watched, Nov 18 – Nov 19, 2026) · 1 listed only when already free");
    // The other buildings, which this world never read, have nothing on record, and say so.
    expect(each.filter((line) => line.endsWith(": no listing with a future move-in date watched yet"))).toHaveLength(IDS.length - 1);
    expect(each).toContain("1225 Old Town: no listing with a future move-in date watched yet");
    expect(errors).toEqual([]);
    await context.close();

    // The same record read on 21 Mar 2027: the day from which such a listing could appear has come, and the panel says so.
    const later = await openApp(noWebgl, site.origin, data, { now: "2027-03-21T18:00:00Z" });
    expect(await say(later.page, ".start-panel")).toContain("from about Mar 21, 2027. That day has come: such a listing can appear any day now. (1 more apartment");
    // The day before, it had not.
    const before = await openApp(noWebgl, site.origin, data, { now: "2027-03-20T18:00:00Z" });
    expect(await say(before.page, ".start-panel")).not.toContain("That day has come");
    expect(later.errors).toEqual([]);
    expect(before.errors).toEqual([]);
    await later.context.close();
    await before.context.close();

    // The same record for a lease that starts on 15 Jan 2027: apartments for that day would be listed from
    // September to January, which is when this record was kept. It is still small, and that is all that is said of it.
    const inSeason = await openApp(noWebgl, site.origin, compileWorld("watched-in-season", runs, { leaseStart: "2027-01-15" }));
    const said = await say(inSeason.page, ".start-panel");
    expect(said).toContain("between Nov 18, 2026 and Nov 19, 2026: a small record. The longest notice was 90 days; half had 60 days or more.");
    expect(said).not.toContain("none of it from");
    expect(inSeason.errors).toEqual([]);
    await inSeason.context.close();
  });

  it("asks for the day when the tracker names none, and holds nothing against one until the reader sets it", async () => {
    const data = compileWorld("no-start", ordinary, { leaseStart: null });
    expect(compiledConfig(data).focus).toEqual({ beds: [0, 2], compareLeaseTermMonths: 12 });
    const { page, context, errors } = await openApp(noWebgl, site.origin, data);
    let panel = await say(page, ".start-panel");
    expect(panel).toContain("When does your lease start?");
    expect(panel).not.toContain("For a lease starting");
    expect(await page.locator(".start-table").count()).toBe(0);

    // A building's table says nothing of a start day.
    await page.goto(`${site.origin}/chiapartment/#/b/old-town-park-1`, { waitUntil: "networkidle" });
    await page.locator("table.units").waitFor();
    expect(await page.locator(".start-sort").count()).toBe(0);
    expect(await say(page, "table.units")).not.toMatch(/\d+d (early|late)|on your start date/);

    // The reader types a day, key by key. The year passes through 0002, 0020 and 0202 on the way to 2026:
    // none of those is taken, the field keeps the cursor throughout, and the whole day is taken when it is whole.
    await page.goto(`${site.origin}/chiapartment/#/`, { waitUntil: "networkidle" });
    await page.locator(".start-panel").waitFor();
    const field = page.locator('.start-edit input[type="date"]');
    await field.focus();
    await page.evaluate(() => document.querySelector('.start-edit input[type="date"]')!.setAttribute("data-same", "yes"));
    for (const [keys, value] of [["1210", ""], ["2", "0002-12-10"], ["0", "0020-12-10"], ["2", "0202-12-10"]] as const) {
      await page.keyboard.type(keys);
      expect(await field.inputValue()).toBe(value);
      expect(await say(page, ".start-panel")).toContain("When does your lease start?");
      // A year half typed is not a day that has passed: the field does not scold it.
      expect(await say(page, ".start-edit")).not.toContain("That day has passed");
      expect(await page.evaluate(() => localStorage.getItem("chiapartment.leaseStart"))).toBeNull();
    }
    await page.keyboard.type("6");
    expect(await field.inputValue()).toBe("2026-12-10");
    panel = await say(page, ".start-panel");
    expect(panel).toContain(`For a lease starting ${long("2026-12-10")}`);
    expect(await page.evaluate(() => localStorage.getItem("chiapartment.leaseStart"))).toBe("2026-12-10");
    // The same field, still under the cursor: the page did not swap it out mid-word.
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-same"))).toBe("yes");
    // A day that has passed is not taken, and the field says so; the day in force stays.
    await field.fill("2026-11-01");
    expect(await say(page, ".start-edit")).toContain("That day has passed: it is not taken.");
    expect(await say(page, ".start-panel")).toContain(`For a lease starting ${long("2026-12-10")}`);
    // Done with the field: what was not taken is gone from it when it is opened again.
    await page.getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: "Change date" }).click();
    expect(await field.inputValue()).toBe("2026-12-10");
    expect(await say(page, ".start-edit")).not.toContain("That day has passed");
    await page.getByRole("button", { name: "Done" }).click();
    panel = await say(page, ".start-panel");
    expect(panel).toContain(`For a lease starting ${long("2026-12-10")}`);
    expect(panel).toContain("kept in this browser (the phone alert has no start date to go by)");
    expect(await page.locator(".start-table tbody tr").count()).toBeGreaterThan(1);
    await page.goto(`${site.origin}/chiapartment/#/b/old-town-park-1`, { waitUntil: "networkidle" });
    await page.locator(".start-sort").waitFor();
    expect(await say(page, "table.units")).toMatch(/2002[\s\S]*3d early/);

    // And takes it back: the page asks again.
    await page.goto(`${site.origin}/chiapartment/#/`, { waitUntil: "networkidle" });
    await page.locator(".start-panel").waitFor();
    await page.getByRole("button", { name: "Change date" }).click();
    await page.getByRole("button", { name: "Clear date" }).click();
    expect(await say(page, ".start-panel")).toContain("When does your lease start?");
    expect(await page.evaluate(() => localStorage.getItem("chiapartment.leaseStart"))).toBeNull();
    expect(errors).toEqual([]);
    await context.close();
  });

  it("holds the market against the start day up to the day itself, and no longer once it has passed", async () => {
    // The day itself: what is free now is free on the day, and is listed as near it.
    const onTheDay = await openApp(noWebgl, site.origin, compileWorld("start-today", ordinary, { leaseStart: TODAY }));
    let panel = await say(onTheDay.page, ".start-panel");
    expect(panel).toContain(`For a lease starting ${long(TODAY)}`);
    expect(await say(onTheDay.page, ".start-when")).toBe("today");
    expect(panel).toMatch(/\d+ listed apartments \(studio or 2 BR\) can start near that date/);
    expect(await say(onTheDay.page, ".start-table tbody tr:first-child")).toContain("on your start date");
    await onTheDay.page.goto(`${site.origin}/chiapartment/#/b/old-town-park-1`, { waitUntil: "networkidle" });
    await onTheDay.page.locator(".start-sort").waitFor();
    expect(await say(onTheDay.page, "table.units")).toMatch(/2313[\s\S]*on your start date/);
    expect(onTheDay.errors).toEqual([]);
    await onTheDay.context.close();

    // The day after (the same world, a browser one day on): the panel says so and lists nothing; the table drops the line.
    const dayAfter = await openApp(noWebgl, site.origin, compileWorld("start-passed", ordinary, { leaseStart: TODAY }), {
      now: "2026-11-21T02:00:00Z",
    });
    panel = await say(dayAfter.page, ".start-panel");
    expect(panel).toContain(`For a lease starting ${long(TODAY)}`);
    expect(await say(dayAfter.page, ".start-when")).toBe("that day has passed");
    expect(panel).toContain("That day has passed. Change the date to see how the market sits against a new one.");
    expect(await dayAfter.page.locator(".start-table").count()).toBe(0);
    await dayAfter.page.goto(`${site.origin}/chiapartment/#/b/old-town-park-1`, { waitUntil: "networkidle" });
    await dayAfter.page.locator("table.units").waitFor();
    expect(await dayAfter.page.locator(".start-sort").count()).toBe(0);
    expect(await say(dayAfter.page, "table.units")).not.toMatch(/\d+d (early|late)|on your start date/);
    expect(dayAfter.errors).toEqual([]);
    await dayAfter.context.close();
  });

  it("says a rent is the site's lowest possible only where one of that building's apartments is in the table", async () => {
    // A start in late January: Exhibit's studio, free on 12 Jan, is near it; neither of The Sinclair's apartments is.
    const data = compileWorld("late-january", ordinary, { leaseStart: "2027-01-20" });
    const { page, context, errors } = await openApp(noWebgl, site.origin, data);
    const rows = page.locator(".start-table tbody tr");
    expect(await rows.filter({ hasText: "Exhibit on Superior #0910" }).count()).toBe(1);
    expect(await rows.filter({ hasText: "The Sinclair" }).count()).toBe(0);
    expect(await say(page, ".start-panel")).not.toContain("lowest possible");
    expect(errors).toEqual([]);
    await context.close();
  });

  it("says it under the closest listings, where none is near the day, only while one of that building's is among the six shown", async () => {
    // Nothing is near the tracker's day in July; Exhibit's studios, free in January, are closer to it than The Sinclair's two.
    // (They are #0610 to #1110, apartments its floor map holds.)
    const world = (name: string, closer: number) =>
      compileWorld(name, [
        [
          DAY3,
          {
            "the-sinclair": {
              units: [
                nowUnit(TODAY, "0905", 2, 5348, { ...SINCLAIR }),
                unit("0213", 0, 2412, { ...SINCLAIR, availableDate: "2026-12-15" }),
              ],
            },
            "exhibit-on-superior": {
              units: Array.from({ length: closer }, (_, i) =>
                unit(`${String(i + 6).padStart(2, "0")}10`, 0, 2375 + i * 10, { leaseTermMonths: 12, availableDate: `2027-01-${10 + i}` }),
              ),
            },
          },
        ],
      ]);
    const lowest =
      "At The Sinclair, the site calls the rent it advertises for each apartment the lowest possible for it: the rent for a given move-in date and lease length, the one shown included, can be higher.";
    // Five of Exhibit's are closer: The Sinclair's studio is the sixth closest, in the table, and the note names its site.
    const five = await openApp(noWebgl, site.origin, world("sinclair-sixth", 5));
    let rows = five.page.locator(".start-table tbody tr");
    expect(await say(five.page, ".start-panel")).toContain("No studio or 2 BR on the market yet can start near that date.");
    expect(await rows.count()).toBe(6);
    expect(await rows.nth(5).innerText()).toContain("The Sinclair #0213");
    expect(await say(five.page, ".start-panel")).toContain(lowest);
    expect(five.errors).toEqual([]);
    await five.context.close();
    // Six are: the table shows those six, neither of The Sinclair's is among them, and the note does not name its site.
    const six = await openApp(noWebgl, site.origin, world("sinclair-seventh", 6));
    rows = six.page.locator(".start-table tbody tr");
    expect(await say(six.page, ".start-panel")).toContain("No studio or 2 BR on the market yet can start near that date.");
    expect(await rows.count()).toBe(6);
    expect(await rows.filter({ hasText: "Exhibit on Superior" }).count()).toBe(6);
    expect(await say(six.page, ".start-panel")).not.toContain("lowest possible");
    expect(six.errors).toEqual([]);
    await six.context.close();
  });

  it("says it of each site where two buildings' sites call their rents the lowest possible", async () => {
    // Exhibit's site taken to say so too, in the sentence recorded for it: apartments of both are near this start day.
    const data = compileWorld("two-lowest", ordinary, {
      leaseStart: "2026-12-10",
      publishes: {
        "exhibit-on-superior": {
          rentIsLowest: true,
          lowestPossibleSentences: ["Base Rent shown is the lowest possible rental price for the selected apartment home."],
        },
      },
    });
    const { page, context, errors } = await openApp(noWebgl, site.origin, data);
    const rows = page.locator(".start-table tbody tr");
    expect(await rows.filter({ hasText: "The Sinclair" }).count()).toBeGreaterThan(0);
    expect(await rows.filter({ hasText: "Exhibit on Superior" }).count()).toBeGreaterThan(0);
    const order = (await rows.allInnerTexts())
      .map((row) => ["The Sinclair", "Exhibit on Superior"].find((name) => row.includes(name)))
      .filter((name, i, all): name is string => name !== undefined && all.indexOf(name) === i);
    expect(await say(page, ".start-panel")).toContain(
      `At ${order[0]} and ${order[1]}, the sites call the rent they advertise for each apartment the lowest possible for it: the rent for a given move-in date and lease length, the one shown included, can be higher.`,
    );
    for (const name of order) {
      expect(await rows.filter({ hasText: name }).first().locator("td.num > span").getAttribute("title"), name).toBe(
        LOWEST_TITLE,
      );
    }
    expect(errors).toEqual([]);
    await context.close();
  });

  it("counts an apartment that is free now from the reader's today, not from the day it was last read", async () => {
    // Read on the 19th; the reader looks two days later. Unit 2313 is free now: 19 days before a 10 Dec start, not 21.
    const data = compileWorld("two-days-on", ordinary, { leaseStart: "2026-12-10" });
    const { page, context, errors } = await openApp(noWebgl, site.origin, data, { now: "2026-11-22T02:00:00Z" });
    expect(await say(page, ".start-when")).toBe("19 days from today");
    const row = page.locator(".start-table tbody tr", { hasText: "#2313" });
    expect(await row.innerText()).toMatch(/Now\s+19 days before/);
    await page.goto(`${site.origin}/chiapartment/#/b/old-town-park-1`, { waitUntil: "networkidle" });
    await page.locator(".start-sort").waitFor();
    expect(await page.locator("table.units tbody tr", { hasText: "2313" }).first().innerText()).toMatch(/19d early/);
    expect(errors).toEqual([]);
    await context.close();
  });

  it("goes back to the tracker's day once the reader's own has passed, and says what the phone alert goes by once the tracker's has", async () => {
    // The reader sets 10 Dec as their own day…
    const { page, context, errors } = await openApp(noWebgl, site.origin, ordinaryData);
    const own = "2026-12-10";
    await page.getByRole("button", { name: "Change date" }).click();
    await page.locator('.start-edit input[type="date"]').fill(own);
    await page.getByRole("button", { name: "Done" }).click();
    expect(await say(page, ".start-panel")).toContain(`For a lease starting ${long(own)}`);
    // …and looks again on the 11th. Their day is behind them; the tracker's is not, and the page goes by it:
    // a day gone by does not hide the one still shopped for.
    await page.clock.setFixedTime(new Date("2026-12-12T02:00:00Z"));
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".start-panel").waitFor();
    expect(await page.evaluate(() => localStorage.getItem("chiapartment.leaseStart"))).toBe(own);
    expect(await say(page, ".start-panel")).toContain(`For a lease starting ${long(LEASE_START)}`);
    expect(await say(page, ".start-when")).toBe(`${daysBetween("2026-12-11", LEASE_START)} days from today`);
    // The date field holds the day in force, and offers no way "back" to the day the page already goes by.
    await page.getByRole("button", { name: "Change date" }).click();
    expect(await page.locator('.start-edit input[type="date"]').inputValue()).toBe(LEASE_START);
    expect(await page.getByRole("button", { name: /^Back to / }).count()).toBe(0);
    // A building's table goes by the tracker's day too.
    await page.goto(`${site.origin}/chiapartment/#/b/old-town-park-1`, { waitUntil: "networkidle" });
    await page.locator(".start-sort").waitFor();
    expect(await say(page, ".start-sort")).toContain(`${long(LEASE_START)}, the day your lease is to start`);
    expect(errors).toEqual([]);
    await context.close();

    // The other way round: the tracker's day has passed, and the reader sets a later one of their own.
    // The phone alert goes by the tracker's day alone, and by none once that has passed: the note says so.
    const passed = await openApp(noWebgl, site.origin, compileWorld("tracker-passed", ordinary, { leaseStart: TODAY }), {
      now: "2026-11-21T02:00:00Z",
    });
    expect(await say(passed.page, ".start-when")).toBe("that day has passed");
    await passed.page.getByRole("button", { name: "Change date" }).click();
    await passed.page.locator('.start-edit input[type="date"]').fill(own);
    const when = await say(passed.page, ".start-when");
    expect(when).toContain(`${daysBetween("2026-11-20", own)} days from today`);
    expect(when).toContain(
      `your own date, kept in this browser (the tracker’s, ${long(TODAY)}, has passed: the phone alert goes by no date now)`,
    );
    expect(when).not.toContain("the phone alert goes by the tracker’s");
    expect(passed.errors).toEqual([]);
    await passed.context.close();
  });

  it("starts without the 3D and chart libraries", async () => {
    const { page, context, requested } = await openApp(noWebgl, site.origin, ordinaryData);
    expect(await page.locator(".cards a.card").count()).toBe(IDS.length);
    const scripts = requested.filter((p) => p.endsWith(".js")).map((p) => p.split("/").pop()!);
    expect(scripts.length).toBeGreaterThan(0);
    // The heavy parts are files of their own in the built site…
    const built = builtScripts();
    for (const part of ["Scene3D", "PriceHistoryChart", "BuildingPage"]) {
      expect(built.filter((f) => f.name.startsWith(`${part}-`)), `${part} as a file of its own`).toHaveLength(1);
    }
    // …none of which the dashboard asked for…
    expect(scripts.filter((s) => /^(Scene3D|PriceHistoryChart|BuildingPage)-/.test(s))).toEqual([]);
    // …and what it did ask for is small. Without this a library folded into
    // the start-up file, or into a file shared with it, would pass the lines
    // above: the 3D library alone is about 900 kB, the chart library 400 kB.
    const startUp = scripts.reduce((sum, s) => sum + (built.find((f) => f.name === s)?.bytes ?? Number.POSITIVE_INFINITY), 0);
    expect(startUp).toBeLessThan(300_000);
    await context.close();
  });

  it("keeps the other buildings on screen when one cannot be loaded, and recovers on Try again", async () => {
    const { page, context, override } = await openApp(noWebgl, site.origin, ordinaryData, {
      overrides: { "buildings/the-leo.json": { status: 404, body: "not found" } },
    });
    expect(await page.locator(".cards a.card").count()).toBe(IDS.length - 1);
    expect(await say(page, ".cards .card-problem")).toMatch(/The Leo .*Could not load this building’s data\..*HTTP 404/);
    expect(await page.locator(".stat-tile").count()).toBeGreaterThanOrEqual(3);
    expect(await say(page, ".warning-banner")).toContain("The Leo could not be loaded");
    // the file is back: one click, no reload
    override("buildings/the-leo.json", null);
    await page.locator(".card-problem .retry-btn").click();
    await expect.poll(() => page.locator(".cards a.card").count()).toBe(IDS.length);
    expect(await page.locator(".card-problem").count()).toBe(0);
    await context.close();
  });

  it("says on a Cheapest tile when the rent that wins it is one its site calls the lowest possible", async () => {
    // The Sinclair's studio is the cheapest studio; Exhibit's two-bedroom is the cheapest two-bedroom.
    const twelve = { leaseTermMonths: 12, availableDate: "2026-12-15" };
    const data = compileWorld("sinclair-cheapest", [
      [
        DAY3,
        {
          "the-sinclair": { units: [unit("0213", 0, 2412, twelve), unit("0905", 2, 5348, twelve)] },
          "exhibit-on-superior": { units: [unit("0910", 0, 2475, twelve), unit("1001", 2, 3876, twelve)] },
        },
      ],
    ]);
    const { page, context, errors } = await openApp(noWebgl, site.origin, data);
    const tile = (beds: string) => page.locator(".stat-tile", { hasText: `Cheapest ${beds}` });
    const studio = (await tile("Studio").innerText()).replace(/\s+/g, " ");
    expect(studio).toContain("$2,412");
    expect(studio).toContain("The Sinclair #0213 · the site’s lowest possible rent for it · move-in");
    expect(await tile("Studio").locator("span[title]", { hasText: "lowest possible" }).getAttribute("title")).toBe(
      LOWEST_TITLE,
    );
    const twoBed = (await tile("2 BR").innerText()).replace(/\s+/g, " ");
    expect(twoBed).toContain("Exhibit on Superior #1001");
    expect(twoBed).not.toContain("lowest possible");
    expect(errors).toEqual([]);
    await context.close();

    // A junior plan wins the studio tile, which also names the cheapest regular studio: where that is The
    // Sinclair's, the caveat goes with it; where it is a building's whose site says nothing of the kind, none does.
    const junior = { planType: "Jr 1 Bedroom", availableDate: "2026-12-15" };
    const regularTile = async (world: string, sinclairStudio: number) => {
      const opened = await openApp(
        noWebgl,
        site.origin,
        compileWorld(world, [
          [
            DAY3,
            {
              "the-leo": { units: [unit("602", 0, 2300, junior)] },
              "the-sinclair": { units: [unit("0213", 0, sinclairStudio, twelve)] },
              "exhibit-on-superior": { units: [unit("0910", 0, 2475, twelve)] },
            },
          ],
        ]),
      );
      const studioTile = opened.page.locator(".stat-tile", { hasText: "Cheapest Studio" });
      const text = (await studioTile.innerText()).replace(/\s+/g, " ");
      const titles = await studioTile.locator("span[title]").evaluateAll((spans) => spans.map((s) => s.getAttribute("title")));
      expect(opened.errors).toEqual([]);
      await opened.context.close();
      return { text, titles };
    };
    const sinclairRegular = await regularTile("sinclair-regular", 2412);
    expect(sinclairRegular.text).toContain(
      "Jr 1 Bedroom · The Leo #602 · move-in Dec 15 · regular Studio from $2,412 (The Sinclair #0213, the site’s lowest possible rent for it)",
    );
    expect(sinclairRegular.titles).toEqual([LOWEST_TITLE]);
    const exhibitRegular = await regularTile("exhibit-regular", 2512);
    expect(exhibitRegular.text).toContain("Jr 1 Bedroom · The Leo #602 · move-in Dec 15 · regular Studio from $2,475 (Exhibit on Superior #0910)");
    expect(exhibitRegular.text).not.toContain("lowest possible");
    expect(exhibitRegular.titles).toEqual([]);
  });

  it("says on a building's card when its site calls the rent it advertises for each apartment the lowest possible", async () => {
    const { page, context, errors } = await openApp(noWebgl, site.origin, ordinaryData);
    const card = (name: string) => page.locator(`.cards a.card:has(h2:text-is("${name}")) .card-movein`);
    const sinclair = (await card("The Sinclair").innerText()).replace(/\s+/g, " ");
    expect(sinclair).toContain("rents quoted for 12-mo leases, each the site’s lowest possible");
    expect(await card("The Sinclair").locator("span[title]").getAttribute("title")).toBe(
      "The site calls the rent it advertises for each apartment the lowest possible for it: the move-in date and the lease length change the monthly cost.",
    );
    // Exhibit on Superior also prices one 12-month lease per apartment, and its site does not say that.
    const exhibit = await card("Exhibit on Superior").innerText();
    expect(exhibit).toContain("rents quoted for 12-mo leases");
    expect(exhibit).not.toContain("lowest possible");
    expect(errors).toEqual([]);
    await context.close();

    // A day its feed gives no lease length: the card says it of each advertised rent.
    const noTerm = await openApp(
      noWebgl,
      site.origin,
      compileWorld("sinclair-no-term", [
        [DAY3, { "the-sinclair": { units: [nowUnit(TODAY, "0905", 2, 5348), unit("0213", 0, 2412, { availableDate: "2026-12-15" })] } }],
      ]),
    );
    const line = noTerm.page.locator(`.cards a.card:has(h2:text-is("The Sinclair")) .card-movein`);
    expect((await line.innerText()).replace(/\s+/g, " ")).toBe("1 move-in now · next Dec 15 · each advertised rent the site’s lowest possible");
    expect(await line.locator("span[title]").getAttribute("title")).toBe(
      "The site calls the rent it advertises for each apartment the lowest possible for it: the move-in date and the lease length change the monthly cost.",
    );
    expect(noTerm.errors).toEqual([]);
    await noTerm.context.close();
  });

  it("says what kind of nothing each building has", async () => {
    const { page, context } = await openApp(noWebgl, site.origin, roughData);
    const card = (name: string) => say(page, `.cards a.card:has(h2:text-is("${name}"))`);
    // never read at all
    expect(await card("Old Town Park II")).toContain("Not read successfully yet — no data");
    // read, and the site lists nothing
    expect(await card("Old Town Park III")).toMatch(/The last scrape \(Nov 19, 2026\) found no listings/);
    // refused by the site: yesterday's listing, said to be yesterday's
    const leo = await card("The Leo");
    expect(leo).toContain("site refused");
    expect(leo).toContain("last good Nov 18, 2026");
    // a snapshot from the previous scraper: flagged, and its left-out units counted
    const old = await card("1225 Old Town");
    expect(old).toContain("old-method snapshot");
    expect(old).toContain("4 listed"); // a studio and three two-bedrooms — two of those from the left-out list
    expect(old).toContain("2 BR $4,874"); // the cheapest two-bedroom is one the old scraper left out
    await context.close();
  });

  it("fits a phone where the sites' own names on the dashboard and in the chart's legend hold a long unbroken run of letters", async () => {
    // The name a site gives a type or a plan is not the tracker's: it can hold a code or a web address too long for
    // the width of a phone. The Cheapest tiles, the biggest drop, the lease-start table, a card's prices and the
    // chart's legend all carry such names.
    const run = "X".repeat(120);
    // a web address as a site might print one: "?", "=", "&" and "_" give a line no place to break
    const url = "https://www.example-apartments.com/specials/winter-2026/terms-and-conditions?utm_source=sightmap&utm_medium=feed&utm_campaign=winter";
    /** How far each box runs past its own width. */
    const spill = (page: Page, selector: string): Promise<number[]> =>
      page.locator(selector).evaluateAll((els) => els.map((el) => el.scrollWidth - el.clientWidth));
    /** Each box that runs past the right edge of the tile, card or panel it sits in. */
    const pastTheirBox = (page: Page): Promise<string[]> =>
      page.evaluate(() =>
        [...document.querySelectorAll(".stat-tile *, .card *, .panel *")].flatMap((el) => {
          if (el.closest("svg")) return [];
          const box = el.parentElement!.closest(".stat-tile, .card, .panel")!.getBoundingClientRect();
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.right > box.right + 1 ? [`${el.tagName.toLowerCase()}.${el.className}`] : [];
        }),
      );
    for (const [label, s] of [["a run", run], ["a web address", url]] as const) {
      // The Leo's two apartments and Stead's studio are free near the start day; Stead's rent dropped the most.
      const leo = (twoBed: number): Run[string] => ({
        units: [
          unit("1203", 0, 2075, { planType: `Studio ${s}`, floorplanName: `S${s}`, availableDate: "2027-07-20" }),
          unit("1204", 2, twoBed, { planType: `Two ${s}`, floorplanName: `B${s}`, availableDate: "2027-07-25" }),
        ],
      });
      const stead = (price: number): Run[string] => ({
        units: [unit(null, 0, price, { floorplanName: `Large Studio ${s} - Unit 01`, sqft: null, availableDate: "2027-07-10" })],
      });
      const data = compileWorld("long-names", [
        [DAY2, { "the-leo": leo(3775), "stead-220": stead(2675) }],
        [DAY3, { "the-leo": leo(3675), "stead-220": stead(2475) }],
      ]);
      const dash = await openApp(noWebgl, site.origin, data, { route: "/", width: 375, height: 812 });
      const holding = (selector: string) => dash.page.locator(selector, { hasText: s }).count();
      // the Cheapest Studio and 2 BR tiles name the Leo's types, the biggest drop names Stead's plan
      expect(await holding(".stat-sub"), `${label}: the tiles`).toBe(3);
      expect(await spill(dash.page, ".stat-sub"), `${label}: the tiles`).toEqual(Array(await dash.page.locator(".stat-sub").count()).fill(0));
      // the lease-start table: Stead's plan where the unit number goes, and the Leo's two types
      expect(await holding("table.start-table td"), `${label}: the lease-start table`).toBe(3);
      expect(await spill(dash.page, ".start-tbl-wrap"), `${label}: the lease-start table`).toEqual([0]);
      // the Leo's card names the type of each of its prices
      expect(await holding(".card .prices > span"), `${label}: the Leo's card`).toBe(2);
      expect(await spill(dash.page, ".card .prices"), `${label}: the cards`).toEqual(Array(IDS.length).fill(0));
      expect(await pastTheirBox(dash.page), `${label}: the dashboard`).toEqual([]);
      expect(await overflowX(dash.page), `${label}: the dashboard`).toBe(0);
      expect(dash.errors).toEqual([]);
      await dash.context.close();

      // The chart's legend names each of the Leo's plans; a key squeezed by its name keeps its colour.
      const bldg = await openApp(noWebgl, site.origin, data, { route: "/b/the-leo", width: 375, height: 812 });
      await expect.poll(() => bldg.page.locator(".legend-row .key", { hasText: s }).count(), { timeout: 20_000 }).toBe(2);
      expect(await spill(bldg.page, ".legend-row"), `${label}: the legend`).toEqual([0]);
      expect(await bldg.page.locator(".legend-row .swatch").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width))).toEqual([10, 10]);
      expect(await pastTheirBox(bldg.page), `${label}: the Leo's page`).toEqual([]);
      expect(await overflowX(bldg.page), `${label}: the Leo's page`).toBe(0);
      expect(bldg.errors).toEqual([]);
      await bldg.context.close();
    }
  });
});

/** The unit table on a building's page as it is laid out: how far it runs past its box, the headings shown, each
 *  row's unit number with its caret, badge and plan name and the line each sits on, where the number (or a plan
 *  name in its place) starts and whether it stays inside its button, each lease or move-in cell that takes more
 *  lines than it has parts, and every place a line ends between two letters or digits of a word. */
const unitLayout = (page: Page) =>
  page.evaluate(() => {
    const wrap = document.querySelector(".tbl-wrap:not(.start-tbl-wrap)") as HTMLElement;
    const table = wrap.querySelector("table.units")!;
    const range = document.createRange();
    const shown = (el: Element): boolean => (el as HTMLElement).offsetParent !== null;
    /** One box's middle is level with another box: the two sit on one line. */
    const level = (box: DOMRect, other: DOMRect): boolean => (box.top + box.bottom) / 2 > other.top && (box.top + box.bottom) / 2 < other.bottom;
    /** A box's text, line by line, and where a line ends inside a word. */
    const read = (el: Element) => {
      const lines: string[] = [];
      const splits: string[] = [];
      let bottom = -Infinity;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const t = n.textContent ?? "";
        for (let i = 0; i < t.length; i++) {
          range.setStart(n, i);
          range.setEnd(n, i + 1);
          const r = range.getClientRects()[0];
          if (!r || r.width === 0) continue;
          if (lines.length > 0 && r.top < bottom - 2) {
            bottom = Math.max(bottom, r.bottom);
          } else {
            if (lines.length > 0 && i > 0 && /[\p{L}\p{N}]/u.test(t[i - 1]!) && /[\p{L}\p{N}]/u.test(t[i]!)) splits.push(`${t.slice(0, i)}|${t.slice(i)}`);
            lines.push("");
            bottom = r.bottom;
          }
          lines.push(lines.pop()! + t[i]!);
        }
      }
      return { lines, splits };
    };
    const rows = [...table.querySelectorAll("tbody tr:not(.detail-row):not(.empty-row)")].map((tr) => {
      const button = tr.querySelector(".row-toggle")!;
      const caret = button.querySelector(".caret")!;
      range.selectNodeContents(button);
      range.setStartAfter(caret);
      const number = range.getBoundingClientRect();
      const unit = range.toString();
      const badge = tr.querySelector("td:first-child .badge");
      const plan = tr.querySelector(".plan-name");
      const cell = tr.querySelector("td")!.getBoundingClientRect();
      return {
        unit,
        caret: level(caret.getBoundingClientRect(), number) ? "beside the number" : "on another line",
        badge: badge ? `${badge.textContent} ${level(badge.getBoundingClientRect(), button.getBoundingClientRect()) ? "beside" : "under"} the number` : "",
        plan:
          plan && shown(plan)
            ? `${read(plan).lines.length} line, ${level(plan.getBoundingClientRect(), tr.querySelector(".type-name")!.getBoundingClientRect()) ? "beside" : "under"} the type`
            : "",
        /** How far from the cell's edge the number, or the plan name in its place, starts (to the half pixel). */
        start: Math.round((number.left - cell.left) * 2) / 2,
        button: button.scrollWidth > button.clientWidth ? `${button.scrollWidth - button.clientWidth} px past its button` : "inside its button",
        /** A cell's parts each start a line (the length or date, then its second and third lines): more lines than
         *  parts is a part on two lines. */
        wraps: [...tr.querySelectorAll("td.lease-col, td.movein-col")]
          .filter(shown)
          .flatMap((td) => (read(td).lines.length > 1 + td.querySelectorAll(".lease-compare").length ? [read(td).lines.join(" / ")] : [])),
      };
    });
    return {
      past: wrap.scrollWidth - wrap.clientWidth,
      headings: [...table.querySelectorAll("thead th")].filter(shown).map((th) => (th.textContent ?? "").trim()),
      rows,
      splits: [...table.querySelectorAll("th, td")].filter(shown).flatMap((cell) => read(cell).splits),
    };
  });

describe("a building's page", () => {
  it("shows every listed unit with rent, lease length and move-in date, and the lease table in a row", async () => {
    const { page, context, errors } = await openApp(noWebgl, site.origin, ordinaryData, { route: "/b/1225-old-town" });
    const units = compiledHistory(ordinaryData, "1225-old-town").latest!.units;
    await page.locator(".chip", { hasText: "All beds" }).click();
    expect(await page.locator("table.units tbody tr:not(.detail-row)").count()).toBe(units.length);
    expect(await say(page, ".panel-title .hint")).toContain(`all ${units.length}`);

    const row = await say(page, 'table.units tbody tr:has-text("0812")');
    expect(row).toContain("$2,382");
    expect(row).toContain("18 mo");
    expect(row).toContain("12 mo $3,846"); // the owner's 12-month comparison, next to the advertised lease
    expect(row).toContain("Now");
    expect(await say(page, 'table.units tbody tr:has-text("0704")')).toContain("Jan 19, 2027");

    await page.locator('table.units tbody tr:has-text("0812")').first().click();
    expect(await page.locator(".lease-grid .lease-cell").count()).toBe(TABLE.length);
    const detail = await say(page, ".unit-detail");
    expect(detail).toContain("vacant since Oct 8, 2026");
    expect(detail).toContain(
      "$2,382 is base rent. Also required every month, on top of it: Utility Billing Bundle: Varies; Renters Liability Insurance - Third Party: Varies.",
    );
    expect(await page.locator(".unit-detail a.unit-link").getAttribute("href")).toBe(
      "https://www.1225oldtown.com/OnlineLeasing.aspx?UnitId=12",
    );
    // a unit whose fees do carry numbers gets the sum instead
    await page.locator('table.units tbody tr:has-text("1503")').first().click();
    const summed = await say(page, ".unit-detail");
    expect(summed).toContain("Base rent $5,007 + required monthly fees $100–$230 = $5,107–$5,237 a month.");
    // …and no more than the sum: which figure a site headlines differs from building to building
    expect(summed).not.toContain("headlines");

    // what the run could not read is said on the page; what changed is named for what it is
    expect(await say(page, ".info-banner")).toContain(GAP);
    const summary = await say(page, ".bldg-head .meta");
    expect(summary).toContain("1 new");
    expect(summary).toContain("1 price drop");
    expect(await say(page, 'table.units tbody tr:has-text("0509")')).toContain("NEW");
    expect(errors).toEqual([]);
    await context.close();
  });

  it("shows a building that prices one 12-month lease per apartment, with the charges it requires every month added", async () => {
    // The Sinclair: its feed gives the required charges as a range, and names two it gives no number for.
    const sinclair = await openApp(noWebgl, site.origin, ordinaryData, { route: "/b/the-sinclair" });
    await sinclair.page.locator(".chip", { hasText: "All beds" }).click();
    expect(await sinclair.page.locator("table.units tbody tr:not(.detail-row)").count()).toBe(2);
    const row = await say(sinclair.page, 'table.units tbody tr:has-text("0905")');
    expect(row).toContain("$5,348");
    expect(row).toContain("12 mo");
    expect(row).toContain("Now");
    expect(await say(sinclair.page, 'table.units tbody tr:has-text("0213")')).toContain("Dec 15"); // this year: no year written
    // Each of its rents says, in its title, that the site calls it the lowest possible.
    const rentTitle = (page: Page, n: string) =>
      page.locator(`table.units tbody tr:not(.detail-row):has-text("${n}") td.price-cell span`).first().getAttribute("title");
    expect(await rentTitle(sinclair.page, "0905")).toBe(LOWEST_TITLE);
    // …and so does its lease cell: the 12 months are not all the rent depends on.
    const leaseTitle = (page: Page, n: string) =>
      page.locator(`table.units tbody tr:not(.detail-row):has-text("${n}") td.lease-col .lease-term`).first().getAttribute("title");
    expect(await leaseTitle(sinclair.page, "0905")).toBe(
      "Rent shown is for a 12-month lease; the site calls it the lowest possible rent for the apartment, so a 12-month lease from a given move-in date can cost more.",
    );
    await sinclair.page.locator('table.units tbody tr:has-text("0905")').first().click();
    let detail = await say(sinclair.page, ".unit-detail");
    expect(detail).toContain("Base rent $5,348 + required monthly fees $120–$220 = $5,468–$5,568 a month.");
    expect(detail).toContain(
      "Also required every month, and not in that sum: Renter Provided Liability Insurance: Varies; Utility - Electric Service: 3rd Party.",
    );
    // The site prints no lease length: the 12 months are its feed's, and the site calls the rent its lowest possible.
    expect(detail).toContain(
      "$5,348 is the rent the site lists; its feed quotes it for a 12-month lease. The site calls it the lowest possible rent for the apartment: the move-in date and the lease length change the monthly cost, and it gives prices by lease length and move-in date only in its application portal.",
    );
    expect(await say(sinclair.page, ".data-notes")).toContain("The site calls the rent shown the lowest possible for the apartment");
    expect(sinclair.errors).toEqual([]);
    await sinclair.context.close();

    // Exhibit on Superior: one figure for each floor plan, read from its Fees page, which the page says.
    const exhibit = await openApp(noWebgl, site.origin, ordinaryData, { route: "/b/exhibit-on-superior" });
    await exhibit.page.locator(".chip", { hasText: "All beds" }).click();
    await exhibit.page.locator('table.units tbody tr:has-text("1001")').first().click();
    detail = await say(exhibit.page, ".unit-detail");
    // Its site says nothing of its rent being the lowest possible, and neither does the page.
    expect(detail).toContain(
      "$3,876 is the building's price for a 12-month lease, the lease length its pricing quotes; it publishes no prices for other lease lengths.",
    );
    expect(detail).not.toContain("lowest possible");
    expect(await rentTitle(exhibit.page, "1001")).toBeNull();
    expect(await leaseTitle(exhibit.page, "1001")).toBe("Rent shown is for a 12-month lease");
    expect(detail).toContain("Base rent $3,876 + required monthly fees $245 = $4,121 a month. Usage-based utilities and insurance are extra.");
    expect(await say(exhibit.page, 'table.units tbody tr:has-text("0910")')).toContain("Jan 12, 2027");
    expect(await say(exhibit.page, ".data-notes")).toContain("each run also reads its Fees page");
    expect(exhibit.errors).toEqual([]);
    await exhibit.context.close();
  });

  it("says where a listing has no price for the lease length chosen, and that a site calls its rent the lowest possible", async () => {
    const rent = (page: Page, n: string) => page.locator(`table.units tbody tr:not(.detail-row):has-text("${n}") td.price-cell span`).first();
    const leaseTitle = (page: Page, n: string) =>
      page.locator(`table.units tbody tr:not(.detail-row):has-text("${n}") td.lease-col .lease-term`).first().getAttribute("title");
    const chooseLease = (page: Page, months: string) => page.locator('select:has(option[value="site"])').selectOption(months);

    // 1225's 0509 is priced for 13 and 18 months, not 12: it keeps its advertised rent, and says why.
    const { page, context, errors } = await openApp(noWebgl, site.origin, ordinaryData, { route: "/b/1225-old-town" });
    await page.locator(".chip", { hasText: "All beds" }).click();
    await chooseLease(page, "12");
    expect(await rent(page, "0509").innerText()).toBe("$3,774");
    expect(await rent(page, "0509").getAttribute("class")).toBe("price-fallback");
    expect(await rent(page, "0509").getAttribute("title")).toBe("No 12-month price is published for this listing — showing the advertised price.");
    // 0812 has a 12-month price, and shows it, with nothing to explain.
    expect(await rent(page, "0812").innerText()).toBe("$3,846");
    expect(await rent(page, "0812").getAttribute("class")).toBeNull();
    expect(await rent(page, "0812").getAttribute("title")).toBeNull();
    // Its row's lease table: its site makes no claim of the lowest possible rent, and the page makes none.
    await page.locator('table.units tbody tr:not(.detail-row):has-text("0812")').first().click();
    expect(await page.locator(".unit-detail .lease-grid").count()).toBe(1);
    expect(await say(page, ".unit-detail")).not.toContain("lowest possible");
    expect(errors).toEqual([]);
    await context.close();

    // A building whose site calls the rent it advertises the lowest possible, where apartments have a lease table
    // (The Sinclair's feed gives none today). A rent shown in place of a missing price says both; the advertised
    // rent carries the claim at the length it is advertised for; a price from the lease table names the advertised
    // rent the claim is about, and does not take the claim over.
    const flaggedData = compileWorld(
      "sinclair-lease-table",
      [
        [
          DAY3,
          {
            "the-sinclair": {
              units: [
                unit("0905", 2, 5348, { leaseTermMonths: 12, leaseTerms: [{ months: 12, price: 5348 }, { months: 18, price: 5200 }], availableDate: "2026-12-15" }),
                unit("0213", 0, 2412, { leaseTermMonths: 12, availableDate: "2026-12-15" }),
                unit("1105", 2, 4100, { leaseTermMonths: 14, leaseTerms: [{ months: 12, price: 4300 }, { months: 14, price: 4100 }], availableDate: "2026-12-15" }),
                // The same price for another length, and another price for the length advertised.
                unit("0304", 0, 2500, { leaseTermMonths: 12, leaseTerms: [{ months: 12, price: 2500 }, { months: 18, price: 2500 }], availableDate: "2026-12-15" }),
                unit("0707", 2, 3000, { leaseTermMonths: 12, leaseTerms: [{ months: 12, price: 3050 }, { months: 18, price: 2950 }], availableDate: "2026-12-15" }),
                // A lease table, and no lease length advertised.
                unit("0303", 0, 2500, { leaseTerms: [{ months: 12, price: 2500 }, { months: 18, price: 2400 }], availableDate: "2026-12-15" }),
                // A range advertised for 12 months, and no lease table.
                unit("0102", 2, 3100, { priceMax: 3400, leaseTermMonths: 12, availableDate: "2026-12-15" }),
              ],
            },
          },
        ],
      ],
      { leaseStart: "2026-12-10" },
    );
    const flagged = await openApp(noWebgl, site.origin, flaggedData, { route: "/b/the-sinclair" });
    await flagged.page.locator(".chip", { hasText: "All beds" }).click();
    await chooseLease(flagged.page, "18");
    expect(await rent(flagged.page, "0213").innerText()).toBe("$2,412");
    expect(await rent(flagged.page, "0213").getAttribute("title")).toBe(
      `No 18-month price is published for this listing — showing the advertised price. ${LOWEST_TITLE}`,
    );
    expect(await leaseTitle(flagged.page, "0213")).toBe(
      "Rent shown is for a 12-month lease; the site calls it the lowest possible rent for the apartment, so a 12-month lease from a given move-in date can cost more.",
    );
    expect(await rent(flagged.page, "0905").innerText()).toBe("$5,200");
    expect(await rent(flagged.page, "0905").getAttribute("title")).toBe(
      "The site calls the rent it advertises for this apartment ($5,348, for a 12-month lease) the lowest possible; its prices by lease length give $5,200 for an 18-month lease.",
    );
    expect(await leaseTitle(flagged.page, "0905")).toBe("Rent shown is for an 18-month lease");
    expect(await rent(flagged.page, "0304").innerText()).toBe("$2,500");
    expect(await rent(flagged.page, "0304").getAttribute("title")).toBe(
      "The site calls the rent it advertises for this apartment ($2,500, for a 12-month lease) the lowest possible; its prices by lease length give $2,500 for an 18-month lease.",
    );
    // No lease length advertised: the title names none for the advertised rent.
    expect(await rent(flagged.page, "0303").innerText()).toBe("$2,400");
    expect(await rent(flagged.page, "0303").getAttribute("title")).toBe(
      "The site calls the rent it advertises for this apartment ($2,500) the lowest possible; its prices by lease length give $2,400 for an 18-month lease.",
    );
    // No 18-month price: the range advertised for 12 months, whole, with both sentences.
    expect(await rent(flagged.page, "0102").innerText()).toBe("$3,100–\u200B$3,400");
    expect(await rent(flagged.page, "0102").getAttribute("class")).toBe("price-fallback");
    expect(await rent(flagged.page, "0102").getAttribute("title")).toBe(
      `No 18-month price is published for this listing — showing the advertised price. ${LOWEST_TITLE}`,
    );
    await chooseLease(flagged.page, "12");
    expect(await rent(flagged.page, "0905").innerText()).toBe("$5,348");
    expect(await rent(flagged.page, "0905").getAttribute("title")).toBe(LOWEST_TITLE);
    expect(await leaseTitle(flagged.page, "0905")).toBe(
      "Rent shown is for a 12-month lease; the site calls it the lowest possible rent for the apartment, so a 12-month lease from a given move-in date can cost more.",
    );
    expect(await rent(flagged.page, "1105").innerText()).toBe("$4,300");
    expect(await rent(flagged.page, "1105").getAttribute("title")).toBe(
      "The site calls the rent it advertises for this apartment ($4,100, for a 14-month lease) the lowest possible; its prices by lease length give $4,300 for a 12-month lease.",
    );
    expect(await leaseTitle(flagged.page, "1105")).toBe("Rent shown is for a 12-month lease");
    expect(await rent(flagged.page, "0707").innerText()).toBe("$3,050");
    expect(await rent(flagged.page, "0707").getAttribute("title")).toBe(
      "The site calls the rent it advertises for this apartment ($3,000, for a 12-month lease) the lowest possible; its prices by lease length give $3,050 for a 12-month lease.",
    );
    // The same figure as the advertised rent, but from the lease table: the title says so.
    expect(await rent(flagged.page, "0303").innerText()).toBe("$2,500");
    expect(await rent(flagged.page, "0303").getAttribute("title")).toBe(
      "The site calls the rent it advertises for this apartment ($2,500) the lowest possible; its prices by lease length give $2,500 for a 12-month lease.",
    );
    expect(await leaseTitle(flagged.page, "0303")).toBe("Rent shown is for a 12-month lease");
    // Its own lease length picked, a range advertised for it is the advertised rent: shown whole, with the claim.
    expect(await rent(flagged.page, "0102").innerText()).toBe("$3,100–\u200B$3,400");
    expect(await rent(flagged.page, "0102").getAttribute("class")).toBeNull();
    expect(await rent(flagged.page, "0102").getAttribute("title")).toBe(LOWEST_TITLE);
    expect(await leaseTitle(flagged.page, "0102")).toBe(
      "Rent shown is for a 12-month lease; the site calls it the lowest possible rent for the apartment, so a 12-month lease from a given move-in date can cost more.",
    );

    // A row's detail: under its lease table, which rent the site's claim is made of; with none, the advertised rent
    // named whole.
    const detailOf = async (n: string): Promise<string> => {
      await flagged.page.locator(`table.units tbody tr:not(.detail-row):has-text("${n}")`).first().click();
      return say(flagged.page, ".unit-detail");
    };
    let detail = await detailOf("0905");
    expect(await flagged.page.locator(".unit-detail .lease-grid").count()).toBe(1);
    expect(detail).toContain(
      "The site calls the rent it advertises for this apartment ($5,348, for a 12-month lease) the lowest possible for it; the prices above are its prices by lease length.",
    );
    detail = await detailOf("0303");
    expect(await flagged.page.locator(".unit-detail .lease-grid").count()).toBe(1);
    expect(detail).toContain(
      "The site calls the rent it advertises for this apartment ($2,500) the lowest possible for it; the prices above are its prices by lease length.",
    );
    detail = await detailOf("0102");
    expect(await flagged.page.locator(".unit-detail .lease-grid").count()).toBe(0);
    expect(detail).toContain(
      "$3,100–$3,400 is the rent the site lists; its feed quotes it for a 12-month lease. The site calls it the lowest possible rent for the apartment: the move-in date and the lease length change the monthly cost, and it gives prices by lease length and move-in date only in its application portal.",
    );
    expect(detail).not.toContain("prices above");
    expect(flagged.errors).toEqual([]);
    await flagged.context.close();

    // In the lease-start table, the claim is on the advertised rent, not on the 12-month price under it.
    const start = await openApp(noWebgl, site.origin, flaggedData);
    const row = start.page.locator(".start-table tbody tr", { hasText: "#1105" });
    expect(await row.locator("td.num > span").innerText()).toBe("$4,100");
    expect(await row.locator("td.num > span").getAttribute("title")).toBe(LOWEST_TITLE);
    expect(await row.locator("td.num").getAttribute("title")).toBeNull();
    expect(await row.locator("td.num .start-minor").innerText()).toBe("14-mo lease · 12-mo $4,300");
    expect(start.errors).toEqual([]);
    await start.context.close();

    // Elsewhere too, a row's detail names a range advertised for a lease length whole, as its rent cell shows it.
    const rangedData = compileWorld("ranged-advertised", [
      [
        DAY3,
        {
          "exhibit-on-superior": { units: [unit("1001", 1, 3100, { priceMax: 3400, leaseTermMonths: 12, availableDate: "2026-12-15" })] },
          "1225-old-town": { units: [unit("0509", 1, 3100, { priceMax: 3400, leaseTermMonths: 13, availableDate: "2026-12-15" })] },
        },
      ],
    ]);
    for (const [id, n, words] of [
      [
        "exhibit-on-superior",
        "1001",
        "$3,100–$3,400 is the building's price for a 12-month lease, the lease length its pricing quotes; it publishes no prices for other lease lengths.",
      ],
      ["1225-old-town", "0509", "The site quotes $3,100–$3,400 for a 13-month lease. Its prices for other lease lengths were not recorded in this snapshot."],
    ] as const) {
      const ranged = await openApp(noWebgl, site.origin, rangedData, { route: `/b/${id}` });
      await ranged.page.locator(".chip", { hasText: "All beds" }).click();
      await ranged.page.locator(`table.units tbody tr:not(.detail-row):has-text("${n}")`).first().click();
      expect(await say(ranged.page, ".unit-detail")).toContain(words);
      expect(ranged.errors).toEqual([]);
      await ranged.context.close();
    }
  });

  it("names a floor as the building does (Exhibit's mezzanine, 4M) and counts it as the storey it is", async () => {
    // Exhibit on Superior numbers its floors 2, 3, 4, then "4M" where a fifth would be, then 6 up.
    const listed = (n: string, price: number) => unit(n, 1, price, { leaseTermMonths: 12, availableDate: "2027-01-05" });
    const data = compileWorld("named-floor", [
      [DAY3, { "exhibit-on-superior": { units: [listed("0601", 2950), listed("04M01", 2900), listed("0401", 2850)] } }],
    ]);
    const { page, context, errors } = await openApp(noWebgl, site.origin, data, { route: "/b/exhibit-on-superior" });
    await page.locator(".chip", { hasText: "All beds" }).click();
    const rows = page.locator("table.units tbody tr:not(.detail-row)");
    const order = async () => (await rows.allInnerTexts()).map((t) => /04M01|0401|0601/.exec(t)?.[0]);
    const floorCell = (n: string) => page.locator(`table.units tbody tr:has-text("${n}")`).first().locator("td").nth(1);
    expect(await floorCell("04M01").innerText()).toBe("4M");
    expect(await floorCell("04M01").getAttribute("title")).toBe(
      "The building calls this floor 4M. Counted up from the ground it is floor 5, as the floor filter counts it.",
    );
    expect(await floorCell("0401").innerText()).toBe("4");
    expect(await floorCell("0401").getAttribute("title")).toBeNull();

    // Sorted by floor, the mezzanine comes between the fourth floor and the sixth.
    await page.locator("table.units th .sort-btn", { hasText: /^Fl( [↑↓])?$/ }).click();
    expect(await order()).toEqual(["0401", "04M01", "0601"]);

    // Its row names the floor as the building does.
    await page.locator('table.units tbody tr:has-text("04M01")').first().click();
    expect(await say(page, ".unit-detail")).toContain("Floor 4M");

    // The floor filter counts storeys: the fifth is the mezzanine, and the inputs say so.
    await page.getByLabel("Lowest floor").fill("5");
    await page.getByLabel("Highest floor").fill("5");
    expect(await order()).toEqual(["04M01"]);
    expect(await page.locator("label", { has: page.getByLabel("Lowest floor") }).getAttribute("title")).toBe(
      "Floors are counted up from the ground: 4M is floor 5",
    );
    await page.getByLabel("Lowest floor").fill("4");
    await page.getByLabel("Highest floor").fill("4");
    expect(await order()).toEqual(["0401"]);
    expect(errors).toEqual([]);
    await context.close();
  });

  it("says when a lease of each length would end, and names the day it counts from for what it is", async () => {
    /** Open an apartment's row: the key under its lease table, and the day each lease length would end. */
    const lease = async (page: Page, unitNumber: string): Promise<{ key: string; ends: string[] }> => {
      await page.locator(`table.units tbody tr:has-text("${unitNumber}")`).first().click();
      return { key: await say(page, ".lease-key"), ends: await page.locator(".lease-grid .lease-end").allInnerTexts() };
    };

    // Read today, looked at today. Free now: a lease would begin the day of the snapshot.
    const sameDay = await openApp(noWebgl, site.origin, ordinaryData, { route: "/b/1225-old-town" });
    await sameDay.page.locator(".chip", { hasText: "All beds" }).click();
    let d = await lease(sameDay.page, "0812");
    expect(d.key).toContain(`starts on ${long(TODAY)} (the day of this snapshot: the apartment is free now)`);
    expect(d.ends).toEqual(["to Nov 18, 2027", "to Jan 18, 2028", "to May 18, 2028"]); // 12, 14 and 18 months
    // A move-in date still ahead: from that date.
    d = await lease(sameDay.page, "0704");
    expect(d.key).toContain("starts on Jan 19, 2027, this apartment’s move-in date");
    expect(d.ends).toEqual(["to Jan 18, 2028", "to Jul 18, 2028"]); // 12 and 18 months
    d = await lease(sameDay.page, "0509");
    expect(d.key).toContain("starts on Dec 1, 2026, this apartment’s move-in date");
    expect(d.ends).toEqual(["to Dec 31, 2027", "to May 31, 2028"]); // 13 and 18 months
    expect(sameDay.errors).toEqual([]);
    await sameDay.context.close();

    // The same reading, looked at two weeks on (3 Dec in Chicago). What is free now is free from the
    // reader's today, which is not the day of the snapshot; and 1 Dec, #0509's move-in date, has come.
    const later = await openApp(noWebgl, site.origin, ordinaryData, { route: "/b/1225-old-town", now: "2026-12-04T02:00:00Z" });
    await later.page.locator(".chip", { hasText: "All beds" }).click();
    d = await lease(later.page, "0812");
    expect(d.key).toContain("starts on Dec 3, 2026 (today: the apartment is free now)");
    expect(d.key).not.toContain("the day of this snapshot");
    expect(d.ends).toEqual(["to Dec 2, 2027", "to Feb 2, 2028", "to Jun 2, 2028"]);
    d = await lease(later.page, "0509");
    expect(d.key).toContain("starts on Dec 3, 2026 (today: its move-in date has come)");
    expect(d.key).not.toContain("this apartment’s move-in date");
    expect(d.ends).toEqual(["to Jan 2, 2028", "to Jun 2, 2028"]);
    // One still ahead is counted from its own date, as before.
    d = await lease(later.page, "0704");
    expect(d.key).toContain("starts on Jan 19, 2027, this apartment’s move-in date");
    expect(later.errors).toEqual([]);
    await later.context.close();

    // A start day three weeks off: what is free shortly before it is counted from that day, the rest from its own.
    const near = await openApp(noWebgl, site.origin, compileWorld("lease-ends", ordinary, { leaseStart: "2026-12-10" }), {
      route: "/b/1225-old-town",
    });
    await near.page.locator(".chip", { hasText: "All beds" }).click();
    d = await lease(near.page, "0812");
    expect(d.key).toContain("starts on Dec 10, 2026, the day yours is to start");
    expect(d.ends).toEqual(["to Dec 9, 2027", "to Feb 9, 2028", "to Jun 9, 2028"]);
    d = await lease(near.page, "0704");
    expect(d.key).toContain("starts on Jan 19, 2027, this apartment’s move-in date");
    expect(near.errors).toEqual([]);
    await near.context.close();
  });

  it("keeps working where WebGL cannot start: the 3D panel says so, the table and chart stay", async () => {
    const { page, context } = await openApp(noWebgl, site.origin, ordinaryData, { route: "/b/1225-old-town" });
    expect(await say(page, ".panel-fallback")).toContain("The 3D view could not be shown. Everything else on this page still works.");
    expect(await page.locator("table.units tbody tr").count()).toBeGreaterThan(0);
    await expect.poll(() => page.locator(".recharts-wrapper").count()).toBe(1);
    expect(await page.locator("header.topbar").count()).toBe(1);
    expect(await page.title()).toBe("1225 Old Town — Chicago Apartment Tracker");
    await context.close();
  });

  it("says “the site does not publish this” only where that is true, and names each kind of change", async () => {
    const { page, context } = await openApp(noWebgl, site.origin, ordinaryData, { route: "/b/old-town-park-1" });
    await page.locator(".chip", { hasText: "All beds" }).click();
    const delta = compiledHistory(ordinaryData, "old-town-park-1").delta!;
    // the world really contains each kind of change the page has a word for
    expect(delta.relistedKeys?.length).toBe(1);
    expect(delta.dateChanges?.length).toBe(1);
    expect(delta.priceChanges.filter((c) => c.notComparable === "price-form")).toHaveLength(1);

    expect(await say(page, ".table-footnote")).toContain("Lease “—”: this leasing site does not publish lease lengths.");
    const summary = await say(page, ".bldg-head .meta");
    expect(summary).toContain("1 back on the site");
    expect(summary).toContain("1 move-in date change");
    expect(summary).toContain("1 switch between a rent range and a single price (not a price change)");
    expect(summary).not.toContain("lease-term switch");
    expect(await say(page, 'table.units tbody tr:has-text("2002")')).toContain("BACK");
    const moved = await say(page, 'table.units tbody tr:has-text("1004")');
    expect(moved).toContain("Dec 3");
    expect(moved).toContain("was Nov 26");
    expect(await say(page, 'table.units tbody tr:has-text("2313")')).toContain("$2,457–");
    await context.close();
  });

  it("counts a Stead plan shown alone and the plan's own apartments as one listing", async () => {
    // Read apartment by apartment. Plan 06 lists #2206 and #2406, plan 05 none. On the third day
    // both are let, so plan 06 is shown alone, and plan 05 lists #1305: one new, two removed.
    const [plan06, plan05, reader] = ["Large 1BR - Unit 06", "Medium Studio - Unit 05", "stead220-apartments"];
    const apt = (n: string, beds: number, price: number, floorplanName: string) =>
      unit(n, beds, price, { floorplanName, sqft: null, availableDate: "2026-12-15" });
    const alone = (floorplanName: string, beds: number) => ({ unitNumber: null, floorplanName, beds, note: "Contact for pricing" });
    const data = compileWorld("plan-alone", [
      [DAY1, { "stead-220": { reader, units: [apt("2206", 1, 3780, plan06), apt("2406", 1, 3820, plan06)], alsoListed: [alone(plan05, 0)] } }],
      [DAY2, { "stead-220": { reader, units: [apt("2206", 1, 3700, plan06), apt("2406", 1, 3650, plan06)], alsoListed: [alone(plan05, 0)] } }],
      [DAY3, { "stead-220": { reader, units: [apt("1305", 0, 2400, plan05)], alsoListed: [alone(plan06, 1)] } }],
    ]);
    const { page, context, errors } = await openApp(noWebgl, site.origin, data, { route: "/b/stead-220" });
    await page.locator(".chip", { hasText: "All beds" }).click();
    expect(await say(page, ".bldg-head .meta")).toContain("all sizes: 1 new · 2 removed");
    const shownAlone = page.locator(".also-listed li", { hasText: plan06 });
    expect(await shownAlone.count()).toBe(1);
    expect(await shownAlone.locator(".badge.new").count(), "plan 06 was on the site at the previous scrape").toBe(0);
    // Its price is its apartments' latest: the lowest on the second day.
    expect(await say(page, ".also-listed")).toContain("last listed with a price on Nov 18: $3,650");
    const removed = await say(page, ".removed-block");
    expect(removed).toContain("#2206");
    expect(removed).toContain("#2406");
    expect(removed, "plan 05 is still on the site, with an apartment").not.toContain(plan05);
    expect(errors).toEqual([]);
    await context.close();
  });

  it("lists a site's floor plans, what it gives no number for, and what it lists without a price", async () => {
    const { page, context } = await openApp(noWebgl, site.origin, ordinaryData, { route: "/b/stead-220" });
    await page.locator(".chip", { hasText: "All beds" }).click();
    expect(await page.locator("table.units tbody tr:not(.detail-row)").count()).toBe(3);
    await page.locator('table.units tbody tr:has-text("Large Studio - Unit 01")').first().click();
    const detail = await say(page, ".unit-detail");
    expect(detail).toContain("The site publishes no square footage");
    expect(detail).toContain(
      "The building last edited this floor plan on Sep 17, 2026, which need not be when it set this price: the plan’s “starting from” figure, not an apartment’s own rent.",
    );
    expect(await say(page, ".also-listed")).toContain("Medium Studio - Unit 05");
    expect(await say(page, ".also-listed")).toContain("Contact for Pricing");

    // A floor filter cannot place a floor plan: it hides it, and says that is why.
    await page.getByLabel("Lowest floor").fill("20");
    await page.getByLabel("Highest floor").fill("30");
    expect(await page.locator("table.units tbody tr:not(.detail-row)").count()).toBe(1);
    expect(await say(page, ".panel-title .hint")).toContain(
      "1 of 3 — 2 hidden by the filters above (2 of them only because no floor is known for them)",
    );
    await page.getByLabel("Lowest floor").fill("29");
    expect(await say(page, ".panel-title .hint")).toContain(
      "0 of 3 — 3 hidden by the filters above (2 of them only because no floor is known for them)",
    );
    // A range that takes in no floor of the building hides everything whatever its floor: it says that instead.
    const noFloor = "0 of 3 — 3 hidden by the filters above (none of the building's floors, 1 to 29, is in that floor range)";
    await page.getByLabel("Lowest floor").fill("30"); // above the top floor
    expect(await say(page, ".panel-title .hint")).toContain(noFloor);
    await page.getByLabel("Lowest floor").fill("25");
    await page.getByLabel("Highest floor").fill("10"); // the lowest above the highest
    expect(await say(page, ".panel-title .hint")).toContain(noFloor);
    expect(await say(page, ".panel-title .hint")).not.toContain("only because");
    await page.getByLabel("Lowest floor").fill("0");
    await page.getByLabel("Highest floor").fill("0"); // below the first floor
    expect(await say(page, ".panel-title .hint")).toContain(noFloor);
    // Floors are whole numbers: from 1.5 up takes in floors 2 to 29, where a floor plan may be…
    await page.getByLabel("Lowest floor").fill("1.5");
    await page.getByLabel("Highest floor").fill("");
    expect(await page.locator("table.units tbody tr:not(.detail-row)").count()).toBe(1);
    expect(await say(page, ".panel-title .hint")).toContain(
      "1 of 3 — 2 hidden by the filters above (2 of them only because no floor is known for them)",
    );
    // …and 1.5 to 1.7 takes in none.
    await page.getByLabel("Highest floor").fill("1.7");
    expect(await say(page, ".panel-title .hint")).toContain(noFloor);
    await context.close();
  });

  it("starts afresh where the site came to be read another way: nothing new or removed that day, a note on the chart, and “at least” for how long each unit has been listed", async () => {
    // Stead 220 on the day its reader changed: plan rows (and one penthouse
    // plan named for its apartment) up to the second run, apartments from the third.
    const plans = [
      unit(null, 0, 2575, { floorplanName: "Large Studio - Unit 01" }),
      unit("2809", 0, 3410, { floorplanName: "PH Medium Studio - Unit 2809" }),
    ];
    const apartments = [
      nowUnit(TODAY, "701", 0, 2575, { floorplanName: "Large Studio - Unit 01" }),
      unit("1210", 1, 2900, { floorplanName: "Medium 1BR - Unit 10", availableDate: "2026-12-30" }),
      nowUnit(TODAY, "2809", 0, 3410, { floorplanName: "PH Medium Studio - Unit 2809" }),
    ];
    const world = (before?: string, after?: string): [string, Run][] => [
      [DAY1, { "stead-220": { ...(before ? { reader: before } : {}), units: plans } }],
      [DAY2, { "stead-220": { ...(before ? { reader: before } : {}), units: plans } }],
      [DAY3, { "stead-220": { ...(after ? { reader: after } : {}), units: apartments } }],
    ];

    const listedIn = (page: Page, unitNumber: string): Locator =>
      page.locator(`table.units tbody tr:not(.detail-row):has-text("${unitNumber}") td:last-child`);

    // Read one way throughout, the same runs are compared: what the checks below must not find.
    const oneWay = await openApp(noWebgl, site.origin, compileWorld("one-reader", world()), { route: "/b/stead-220" });
    await oneWay.page.locator(".chip", { hasText: "All beds" }).click();
    const compared = await say(oneWay.page, ".bldg-head .meta");
    expect(compared).toContain("Since the previous scrape");
    expect(compared).toContain("2 new");
    expect(compared).toContain("1 removed");
    expect(await oneWay.page.locator("table.units .badge.new").count()).toBe(2);
    expect(await listedIn(oneWay.page, "701").innerText()).toBe("0d");
    expect(await listedIn(oneWay.page, "2809").innerText()).toBe("≥2d");
    await oneWay.context.close();

    const data = compileWorld("reader-change", world("stead220", "stead220-apartments"));
    const history = compiledHistory(data, "stead-220");
    expect(history.readSince).toBe(DAY3);
    expect(history.delta?.from).toBeNull();

    const { page, context, errors } = await openApp(noWebgl, site.origin, data, { route: "/b/stead-220" });
    await page.locator(".chip", { hasText: "All beds" }).click();
    expect(await page.locator("table.units tbody tr:not(.detail-row)").count()).toBe(3);
    expect(await page.getByText("Since the previous scrape").count()).toBe(0);
    expect(await page.locator("table.units .badge.new, table.units .badge.back").count()).toBe(0);
    await expect
      .poll(() => say(page, ".chart-note"))
      .toContain(
        "From here on: each apartment at its own floor’s rent, as the site’s table of apartments shows it. Before: one row per floor plan, at its “starting from” price.",
      );

    // 701 and 1210 were first read as apartments on this run; 2809 was there at the tracker's first reading.
    const listed = (unitNumber: string): Locator => listedIn(page, unitNumber);
    expect(await listed("701").innerText()).toBe("≥0d");
    expect(await listed("701").getAttribute("title")).toBe(
      "First seen Nov 19 — the reading before it was done another way (a dashed line on the price chart) and may have recorded it differently, so it may have been listed before then",
    );
    expect(await listed("1210").innerText()).toBe("≥0d");
    expect(await listed("2809").innerText()).toBe("≥2d");
    expect(await listed("2809").getAttribute("title")).toBe(
      "First seen Nov 17 — it was in the tracker’s first reading of this building, so it may have been listed before then",
    );
    await page.locator('table.units tbody tr:not(.detail-row):has-text("701")').click();
    expect(await say(page, ".unit-detail")).toContain(
      "First seen Nov 19, 2026 at $2,575 — the reading before it was done another way (a dashed line on the price chart) and may have recorded it differently, so it may have been listed before then",
    );
    expect(errors).toEqual([]);
    await context.close();
  });

  it("says when each unit was first seen, why it may have been listed before, and when it was missing — “at least” only where it holds", async () => {
    // The Leo, read on 10 and 11 Nov, refused on 13 Nov, then read on each of the three days. 302 and 509 are in
    // every reading from the first (509 at $3,000, then $2,900); 405 is missing on day 2; 612 is listed without a
    // price on 11 Nov and priced from day 1; 718 is first listed on day 1, six days after the reading before.
    const [first, second, refused] = ["2026-11-10T22:00:00Z", "2026-11-11T22:00:00Z", "2026-11-13T22:00:00Z"];
    const apartment = (n: string, price: number) => unit(n, 1, price, { availableDate: "2027-01-15" });
    const data = compileWorld("first-seen", [
      [first, { "the-leo": { units: [apartment("302", 2000), apartment("405", 2500), apartment("509", 3000)] } }],
      [
        second,
        {
          "the-leo": {
            units: [apartment("302", 2000), apartment("405", 2500), apartment("509", 3000)],
            alsoListed: [{ unitNumber: "612", floorplanName: "P1", beds: 1, note: "Contact for pricing" }],
          },
        },
      ],
      [refused, { "the-leo": { error: "the site's bot protection refused the request (HTTP 403)", blocked: true } }],
      [DAY1, { "the-leo": { units: [apartment("302", 2000), apartment("405", 2500), apartment("509", 2900), apartment("612", 2700), apartment("718", 3100)] } }],
      [DAY2, { "the-leo": { units: [apartment("302", 2000), apartment("509", 2900), apartment("612", 2700), apartment("718", 3100)] } }],
      [DAY3, { "the-leo": { units: [apartment("302", 2000), apartment("405", 2500), apartment("509", 2900), apartment("612", 2700), apartment("718", 3100)] } }],
    ]);
    // The world is what the checks below assume.
    const meta = compiledHistory(data, "the-leo").perUnitMeta;
    expect(meta["302"]).toEqual({ firstSeen: first, firstPrice: 2000, bound: "first-reading" });
    expect(meta["405"]?.away).toEqual({ from: DAY2, back: DAY3, times: 1 });
    expect(meta["612"]).toEqual({ firstSeen: second, firstPrice: 2700, firstPricedAt: DAY1 });
    expect(meta["718"]).toEqual({ firstSeen: DAY1, firstPrice: 3100, bound: "unread-gap", readBefore: second });

    const { page, context, errors } = await openApp(noWebgl, site.origin, data, { route: "/b/the-leo" });
    await page.locator(".chip", { hasText: "All beds" }).click();
    // By the row's own button: a row's text runs its cells together ("Jan 15, 2027" and "185d early" hold "718").
    const row = (unitNumber: string): Locator =>
      page.locator(`table.units tbody tr:not(.detail-row):has(button.row-toggle[aria-label$="for unit ${unitNumber}"])`);
    const listed = (unitNumber: string): Locator => row(unitNumber).locator("td:last-child");
    const firstReading = "it was in the tracker’s first reading of this building, so it may have been listed before then";

    expect(await listed("302").innerText()).toBe("≥9d");
    expect(await listed("302").getAttribute("title")).toBe(`First seen Nov 10 — ${firstReading}`);
    // Missing on day 2: no “at least”, and its title says when.
    expect(await listed("405").innerText()).toBe("9d");
    expect(await listed("405").getAttribute("title")).toBe(
      `First seen Nov 10 — ${firstReading}. Missing from the tracker’s readings from Nov 18; listed again Nov 19`,
    );
    expect(await row("405").locator(".badge.back").getAttribute("title")).toBe(
      `Back on the leasing site — first seen Nov 10 (${firstReading}); missing from the tracker’s readings from Nov 18`,
    );
    expect(await row("509").locator("span", { hasText: "Σ" }).getAttribute("title")).toBe(
      `vs $3,000 on Nov 10, its first rent in this table — ${firstReading}, at another rent`,
    );
    // Seen without a price first: counted from then, not from its first price.
    expect(await listed("612").innerText()).toBe("8d");
    expect(await listed("612").getAttribute("title")).toBe("First seen Nov 11. Listed with no price or no bed count until Nov 17");
    expect(await listed("718").innerText()).toBe("≥2d");
    expect(await listed("718").getAttribute("title")).toBe(
      "First seen Nov 17 — the building’s last successful reading before it was Nov 11, 6 days earlier, so it may have been listed before then",
    );
    await row("612").click();
    const detail = await say(page, ".unit-detail");
    expect(detail).toContain("First seen Nov 11, 2026");
    expect(detail).toContain("Listed with no price or no bed count until Nov 17, 2026, when it was $2,700");
    await row("612").click();
    await row("405").click();
    expect(await say(page, ".unit-detail")).toContain("Missing from the tracker’s readings from Nov 18, 2026; listed again Nov 19, 2026");

    const headerTitle = (text: string) => page.locator("table.units thead th", { hasText: text }).getAttribute("title");
    const listedHeader = await headerTitle("Listed");
    expect(listedHeader).toContain("Days since the tracker first saw this unit listed, with a price or without.");
    expect(listedHeader).toContain("≥: it may have been listed before then");
    expect(listedHeader).toContain("A unit that went missing from the tracker’s readings and came back has no ≥");
    expect(await headerTitle("Δ")).toBe(
      "Change since the previous scrape (like-for-like lease length), and since the unit’s first rent in this table (Σ)",
    );
    expect(errors).toEqual([]);
    await context.close();
  });

  it("marks a floor box holding text that is not a number, which filters nothing, until it holds a number or nothing", async () => {
    const { page, context, errors } = await openApp(noWebgl, site.origin, ordinaryData, { route: "/b/the-leo" });
    const lowest = page.getByLabel("Lowest floor");
    const highest = page.getByLabel("Highest floor");
    const everything = page.locator(".chip", { hasText: "show everything" });
    const listed = () => say(page, "table.units tbody");
    const unreadable = (box: Locator) => box.evaluate((input: HTMLInputElement) => input.validity.badInput);
    const border = (box: Locator) => box.evaluate((input: HTMLInputElement) => getComputedStyle(input).borderTopColor);
    const RED = "rgb(208, 59, 59)";
    await page.locator(".chip", { hasText: "All beds" }).click();
    expect(await everything.count()).toBe(0);
    const all = await listed();
    expect(all).toContain("705");
    expect(all).toContain("602");
    // A number too large to hold is no number to the browser: the box reads as empty, so no floor is
    // filtered, and it is marked so. "Show everything" is offered, as the text stays in the box.
    await lowest.fill("1e999");
    expect(await unreadable(lowest)).toBe(true);
    await expect.poll(() => lowest.getAttribute("aria-invalid")).toBe("true");
    expect(await lowest.getAttribute("title")).toBe(UNREADABLE);
    expect(await highest.getAttribute("aria-invalid")).toBeNull();
    // Marked in red, where the other box is not.
    expect(await border(lowest)).toBe(RED);
    expect(await border(highest)).not.toBe(RED);
    expect(await listed()).toBe(all);
    expect(await everything.count()).toBe(1);
    // "Show everything" clears the text with the filters.
    await everything.click();
    await expect.poll(() => unreadable(lowest)).toBe(false);
    expect(await lowest.inputValue()).toBe("");
    expect(await lowest.getAttribute("aria-invalid")).toBeNull();
    expect(await lowest.getAttribute("title")).toBeNull();
    expect(await border(lowest)).not.toBe(RED);
    expect(await everything.count()).toBe(0);
    // A number in the box filters, unmarked: floor 7 up holds #705 alone…
    await lowest.fill("7");
    await expect.poll(listed).not.toContain("602");
    expect(await listed()).toContain("705");
    expect(await lowest.getAttribute("aria-invalid")).toBeNull();
    // …and text that is not a number put in its place turns the filter off, and is marked.
    await lowest.fill("1e999");
    await expect.poll(() => lowest.getAttribute("aria-invalid")).toBe("true");
    expect(await listed()).toBe(all);
    // Cleared by hand, the box is no longer marked, and there is nothing left to show.
    await lowest.fill("");
    await expect.poll(() => lowest.getAttribute("aria-invalid")).toBeNull();
    expect(await everything.count()).toBe(0);
    // The highest floor's box is marked the same way.
    await highest.fill("1e999");
    await expect.poll(() => highest.getAttribute("aria-invalid")).toBe("true");
    expect(await highest.getAttribute("title")).toBe(UNREADABLE);
    expect(await lowest.getAttribute("aria-invalid")).toBeNull();
    expect(await listed()).toBe(all);
    expect(await everything.count()).toBe(1);
    expect(errors).toEqual([]);
    await context.close();
  });

  it("opens rows and sorts from the keyboard", async () => {
    const { page, context } = await openApp(noWebgl, site.origin, ordinaryData, { route: "/b/1225-old-town" });
    const toggle = page.locator("table.units td .row-toggle").first();
    await toggle.focus();
    await page.keyboard.press("Enter");
    expect(await page.locator("tr.detail-row").count()).toBe(1);
    expect(await toggle.getAttribute("aria-expanded")).toBe("true");
    await page.keyboard.press("Space");
    expect(await page.locator("tr.detail-row").count()).toBe(0);

    await page.locator("table.units th .sort-btn", { hasText: "SqFt" }).focus();
    await page.keyboard.press("Enter");
    expect(await page.locator("table.units th", { hasText: "SqFt" }).getAttribute("aria-sort")).toBe("ascending");
    expect(await page.locator('.chip[aria-pressed="true"]').count()).toBeGreaterThan(0);
    await context.close();
  });

  it("fits a phone where a warning, a notice or a site's own words hold a long unbroken run of letters", async () => {
    // A scrape's error, a site's small print quoted in a warning, a site's notice, a special, the name of a fee, a
    // type or a plan, and an 'also listed' note are not the tracker's words: any of them can hold a web address or
    // a code too long for the width of a phone.
    const run = "X".repeat(120);
    // a web address as a site might print one: "?", "=", "&" and "_" give a line no place to break
    const url = "https://www.example-apartments.com/specials/winter-2026/terms-and-conditions?utm_source=sightmap&utm_medium=feed&utm_campaign=winter";
    const twelve = { leaseTermMonths: 12, availableDate: "2026-12-15" };
    const data = compileWorld("long-runs", [
      [
        DAY2,
        {
          "the-sinclair": { units: [unit("0905", 2, 5348, twelve)] },
          "exhibit-on-superior": { units: [unit("0910", 0, 2475, twelve)] },
        },
      ],
      [
        DAY3,
        {
          "the-sinclair": {
            units: [
              unit("0905", 2, 5348, {
                ...twelve,
                planType: `Penthouse ${run}`,
                specials: `Offer terms: ${url}`,
                monthlyFeesUnpriced: [`Amenity fee ${run}: Varies`],
              }),
            ],
            alsoListed: [{ unitNumber: "0999", floorplanName: `Plan ${run}`, beds: null, note: `Coming soon ${run}` }],
            observed: { lowestPossibleSentences: [`Base Rent shown is the lowest possible rental price for the selected apartment home (code ${run}).`] },
            notices: [`Ask about our offer: code ${run}`],
          },
          "exhibit-on-superior": { error: `the feed answered ${run}` },
          // a floor plan listed where the unit number goes
          "stead-220": {
            units: [unit(null, 0, 2475, { floorplanName: `Large Studio ${run} - Unit 01`, sqft: null, availableDate: "2026-12-15" })],
          },
        },
      ],
    ]);
    for (const [route, banners] of [
      ["/b/the-sinclair", [".warning-banner", ".info-banner"]],
      ["/b/exhibit-on-superior", [".warning-banner"]],
    ] as const) {
      const { page, context, errors } = await openApp(noWebgl, site.origin, data, { route, width: 375, height: 812 });
      for (const banner of banners) {
        const holding = page.locator(banner, { hasText: run });
        expect(await holding.count(), `${route}: ${banner}`).toBe(1);
        expect(await holding.evaluate((el) => el.scrollWidth - el.clientWidth), `${route}: ${banner}`).toBe(0);
      }
      expect(await overflowX(page), route).toBe(0);
      expect(errors).toEqual([]);
      await context.close();
    }

    // In the table they wrap inside their own boxes: the rent, lease and move-in columns stay on screen, and the
    // end of each can be read (a box that runs on past the panel is cut off by it).
    const spill = (page: Page, selector: string): Promise<number[]> =>
      page.locator(selector).evaluateAll((els) => els.map((el) => el.scrollWidth - el.clientWidth));
    for (const [route, holding] of [
      ["/b/the-sinclair", [".type-name", ".unit-detail-note", ".also-listed"]],
      ["/b/stead-220", [".plan-as-unit"]],
    ] as const) {
      const { page, context, errors } = await openApp(noWebgl, site.origin, data, { route, width: 375, height: 812 });
      await page.locator(".chip", { hasText: "All beds" }).click();
      await page.locator("table.units tbody tr:not(.detail-row)").first().click();
      expect(await page.locator("tr.detail-row").count(), `${route}: the row is open`).toBe(1);
      for (const selector of holding) {
        expect(await page.locator(selector, { hasText: run }).count(), `${route}: ${selector} holds the run`).toBeGreaterThan(0);
      }
      if (route === "/b/the-sinclair") {
        expect(await page.locator(".unit-detail-note", { hasText: url }).count(), "the special's web address").toBe(1);
        expect(await spill(page, ".unit-detail-note"), "the open row's notes").toEqual(
          Array(await page.locator(".unit-detail-note").count()).fill(0),
        );
        expect(await spill(page, ".also-listed"), "the 'also listed' block").toEqual([0]);
      } else {
        expect(await spill(page, ".plan-as-unit"), "the plan where the unit number goes").toEqual([0]);
      }
      expect(await spill(page, ".tbl-wrap"), `${route}: the unit table`).toEqual([0]);
      expect(await overflowX(page), route).toBe(0);
      expect(errors).toEqual([]);
      await context.close();
    }
  });

  it("fits a phone: nothing runs off the side, lease and move-in stay on screen", async () => {
    for (const route of ["/", "/b/1225-old-town", "/b/old-town-park-1", "/b/stead-220"]) {
      const { page, context } = await openApp(noWebgl, site.origin, ordinaryData, { route, width: 390, height: 844 });
      expect(await overflowX(page), route).toBe(0);
      if (route !== "/") {
        const table = await page.locator(".tbl-wrap").evaluate((el) => el.scrollWidth - el.clientWidth);
        expect(table, `${route}: the unit table`).toBe(0);
        expect(await say(page, "table.units thead")).toMatch(/move-in/i);
      }
      await context.close();
    }
    // The narrowest phones in use (320 px, the first iPhone SE; 360 px, many Androids): each building's card is as
    // wide as the page allows, with the same gutter on both sides.
    for (const width of [320, 360]) {
      const { page, context } = await openApp(noWebgl, site.origin, ordinaryData, { route: "/", width, height: 812 });
      expect(await overflowX(page), `/ at ${width} px`).toBe(0);
      const gutters = await page.locator("a.card").evaluateAll((cards) =>
        cards.map((c) => {
          const box = c.getBoundingClientRect();
          return [Math.round(box.left), Math.round(document.documentElement.clientWidth - box.right)];
        }),
      );
      expect(gutters.length, `/ at ${width} px: the cards`).toBe(IDS.length);
      for (const [left, right] of gutters) {
        expect(left, `/ at ${width} px: the left gutter`).toBeGreaterThan(0);
        expect(right, `/ at ${width} px: the right gutter`).toBe(left);
      }
      await context.close();
    }
    // A table with nothing in it says why in a sentence, which wraps on a phone.
    for (const route of ["/b/old-town-park-2", "/b/old-town-park-3"]) {
      const { page, context } = await openApp(noWebgl, site.origin, roughData, { route, width: 375, height: 812 });
      expect(await page.locator("table.units tr.empty-row").count(), `${route}: the sentence`).toBe(1);
      const table = await page.locator(".tbl-wrap").evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(table, `${route}: the unit table`).toBe(0);
      expect(await overflowX(page), route).toBe(0);
      await context.close();
    }
  });

  it("keeps a unit table on a phone's screen with every bed type and NEW, BACK and PRICED rows, as advertised or priced for 12 months", async () => {
    // A row's badge sat beside its unit number and no heading could wrap, so with all beds shown 1225 Old Town's
    // table ran past its box on every phone and cut off the move-in dates (17 px at 375 px, 72 at 320).
    const twelve = (page: Page) => page.locator('select:has(option[value="site"])').selectOption("12");
    for (const width of [375, 414]) {
      const { page, context, errors } = await openApp(noWebgl, site.origin, badgeData, { route: "/b/1225-old-town", width, height: 812 });
      await page.locator(".chip", { hasText: "All beds" }).click();
      for (const lease of ["as advertised", "for 12 months"]) {
        if (lease === "for 12 months") await twelve(page);
        const at = `${width} px, ${lease}`;
        const table = await unitLayout(page);
        expect(table.past, `${at}: the table past its box`).toBe(0);
        expect(table.headings, at).toEqual(expect.arrayContaining(["Unit", "Type", "Lease", "Move-in"]));
        expect(table.rows.map((r) => r.unit).sort(), at).toEqual(["0417", "0510", "0705", "0922", "1608"]);
        expect(table.rows.map((r) => r.badge.split(" ")[0]).filter(Boolean).sort(), `${at}: the badges`).toEqual(["BACK", "NEW", "PRICED"]);
        expect(table.rows.filter((r) => r.caret !== "beside the number"), `${at}: a caret apart from its number`).toEqual([]);
        expect(table.splits, `${at}: a word split across two lines`).toEqual([]);
        expect(await overflowX(page), at).toBe(0);
      }
      expect(errors).toEqual([]);
      await context.close();
    }
    // The narrowest phones (320 px, 360 px): every building's table with all beds shown, as advertised and, where
    // the building prices it, for 12 months.
    for (const width of [320, 360]) {
      const priced: string[] = [];
      for (const id of IDS) {
        const { page, context, errors } = await openApp(noWebgl, site.origin, ordinaryData, { route: `/b/${id}`, width, height: 812 });
        const all = page.locator(".chip", { hasText: "All beds" });
        if (await all.count()) await all.click();
        const select = page.locator('select:has(option[value="site"])');
        const lengths = (await select.count()) ? await select.locator("option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value)) : [];
        for (const lease of lengths.includes("12") ? ["as advertised", "for 12 months"] : ["as advertised"]) {
          if (lease === "for 12 months") {
            await twelve(page);
            priced.push(id);
          }
          const at = `${id} at ${width} px, ${lease}`;
          const table = await unitLayout(page);
          expect(table.past, `${at}: the table past its box`).toBe(0);
          expect(table.rows.filter((r) => r.caret !== "beside the number"), `${at}: a caret apart from its number`).toEqual([]);
          expect(table.splits, `${at}: a word split across two lines`).toEqual([]);
          expect(await overflowX(page), at).toBe(0);
        }
        expect(errors).toEqual([]);
        await context.close();
      }
      expect(priced, `${width} px: the tables priced for 12 months`).toEqual(["1225-old-town"]);
    }
    // 1225 Old Town and Stead 220 modelled on what their sites listed in December. A plan name in place of a unit
    // number (Stead 220's "Large Studio - Unit 01") took its button's whole width beside the caret and ran 7 px past
    // it at 320 px. (1225's table is held from 360 px: at 320 it fits with 17 px to spare in a phone's typeface, but
    // with only 3.5 in a wide one such as DejaVu Sans, too close to test.)
    for (const [id, widths] of [
      ["1225-old-town", [360, 375, 414]],
      ["stead-220", [320, 360, 375, 414]],
    ] as const) {
      for (const width of widths) {
        const { page, context, errors } = await openApp(noWebgl, site.origin, listedData, { route: `/b/${id}`, width, height: 812 });
        await page.locator(".chip", { hasText: "All beds" }).click();
        for (const lease of id === "1225-old-town" ? ["as advertised", "for 12 months"] : ["as advertised"]) {
          if (lease === "for 12 months") await twelve(page);
          const at = `${id} as listed, at ${width} px, ${lease}`;
          const table = await unitLayout(page);
          expect(table.past, `${at}: the table past its box`).toBe(0);
          expect(table.rows, at).toHaveLength(id === "1225-old-town" ? 13 : 12);
          expect(table.rows.filter((r) => r.button !== "inside its button"), `${at}: a name past its button`).toEqual([]);
          expect([...new Set(table.rows.map((r) => r.start))], `${at}: where names and numbers start`).toHaveLength(1);
          expect(table.rows.filter((r) => r.caret !== "beside the number"), `${at}: a caret apart from its number`).toEqual([]);
          expect(table.splits, `${at}: a word split across two lines`).toEqual([]);
          expect(await overflowX(page), at).toBe(0);
        }
        expect(errors).toEqual([]);
        await context.close();
      }
    }
  });

  it("keeps a unit table inside its box on a phone turned sideways or a small tablet, lease and move-in each on one line where there is room", async () => {
    // Between 641 and 767 px all nine columns are shown in little more than a phone's room. A move-in date in another
    // year, the lease cell's second line and each plan name beside its type held 1225 Old Town's table wide: it ran
    // 100 px past its box at 641 px and 41 at 700, and as its site listed it in December 67 and 8.
    const twelve = (page: Page) => page.locator('select:has(option[value="site"])').selectOption("12");
    const worlds: [string, string, string[]][] = [
      ["as listed", listedData, ["1225-old-town", "stead-220"]],
      ["with every badge", badgeData, ["1225-old-town"]],
      ["ordinary", ordinaryData, IDS],
    ];
    for (const [world, data, ids] of worlds) {
      for (const id of ids) {
        for (const width of [641, 667, 700, 740, 767]) {
          const { page, context, errors } = await openApp(noWebgl, site.origin, data, { route: `/b/${id}`, width, height: 900 });
          await page.locator(".tbl-wrap table.units").first().waitFor();
          const all = page.locator(".chip", { hasText: "All beds" });
          if (await all.count()) await all.click();
          const select = page.locator('select:has(option[value="site"])');
          const lengths = (await select.count()) ? await select.locator("option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value)) : [];
          for (const lease of lengths.includes("12") ? ["as advertised", "for 12 months"] : ["as advertised"]) {
            if (lease === "for 12 months") await twelve(page);
            const at = `${id} ${world}, at ${width} px, ${lease}`;
            const table = await unitLayout(page);
            expect(table.past, `${at}: the table past its box`).toBe(0);
            expect(table.headings, at).toEqual(expect.arrayContaining(["Unit", "Fl", "Type", "SqFt", "Move-in", "Listed"]));
            // As on a phone, each badge goes under its unit number and each plan name under its type: free to sit
            // beside, they would take room the lease and move-in cells need to keep to one line.
            expect(
              table.rows.filter((r) => r.badge.endsWith("beside the number") || (r.plan !== "" && !r.plan.endsWith("under the type"))),
              `${at}: a badge or plan name beside`,
            ).toEqual([]);
            // From 740 px nothing in them wraps; nor at any of these widths in Stead 220's table, whose plan names
            // wrap at 12 characters and leave its move-in cells the room.
            if (width >= 740 || id === "stead-220") {
              expect(table.rows.flatMap((r) => r.wraps), `${at}: a lease length, move-in date or second line on two lines`).toEqual([]);
            }
            expect(table.rows.filter((r) => r.button !== "inside its button"), `${at}: a name past its button`).toEqual([]);
            expect([...new Set(table.rows.map((r) => r.start))], `${at}: where names and numbers start`).toHaveLength(1);
            expect(table.rows.filter((r) => r.caret !== "beside the number"), `${at}: a caret apart from its number`).toEqual([]);
            expect(table.splits, `${at}: a word split across two lines`).toEqual([]);
            expect(await overflowX(page), at).toBe(0);
          }
          expect(errors).toEqual([]);
          await context.close();
        }
      }
    }
  });

  it("keeps a unit table inside its box on a tablet and a desktop priced for 12 months, and each badge and plan name beside its unit where there is room", async () => {
    // Priced for 12 months, the "Rent @12mo" heading and the plan name beside each type held 1225 Old Town's table
    // wide: it ran 80 px past its box at 768 px, and 13 px past at 1440 px.
    for (const width of [768, 1024, 1440]) {
      const { page, context, errors } = await openApp(noWebgl, site.origin, badgeData, { route: "/b/1225-old-town", width, height: 900 });
      await page.locator(".chip", { hasText: "All beds" }).click();
      for (const lease of ["as advertised", "for 12 months"]) {
        if (lease === "for 12 months") await page.locator('select:has(option[value="site"])').selectOption("12");
        const at = `${width} px, ${lease}`;
        const table = await unitLayout(page);
        expect(table.past, `${at}: the table past its box`).toBe(0);
        expect(table.headings, at).toEqual(expect.arrayContaining(["Unit", "Fl", "Type", "SqFt", "Lease", "Move-in", "Listed"]));
        expect(table.rows, at).toHaveLength(5);
        // A plan name keeps to one line, cut short where it is long.
        expect(table.rows.filter((r) => !r.plan.startsWith("1 line,")), `${at}: a plan name`).toEqual([]);
        if (width === 1024) {
          // With room to spare nothing goes to a second line: each badge stays beside its number, each plan name beside its type.
          expect(table.rows.filter((r) => r.badge.endsWith("under the number") || r.plan !== "1 line, beside the type"), at).toEqual([]);
        }
        expect(table.rows.filter((r) => r.caret !== "beside the number"), `${at}: a caret apart from its number`).toEqual([]);
        expect(table.splits, `${at}: a word split across two lines`).toEqual([]);
        expect(await overflowX(page), at).toBe(0);
      }
      expect(errors).toEqual([]);
      await context.close();
      // 1225 Old Town and Stead 220 modelled on what their sites listed in December: each lease length, move-in date
      // and second line on one line, and each plan name in place of a unit number inside its button.
      for (const id of ["1225-old-town", "stead-220"]) {
        const listedPage = await openApp(noWebgl, site.origin, listedData, { route: `/b/${id}`, width, height: 900 });
        await listedPage.page.locator(".chip", { hasText: "All beds" }).click();
        for (const lease of id === "1225-old-town" ? ["as advertised", "for 12 months"] : ["as advertised"]) {
          if (lease === "for 12 months") await listedPage.page.locator('select:has(option[value="site"])').selectOption("12");
          const at = `${id} as listed, at ${width} px, ${lease}`;
          const table = await unitLayout(listedPage.page);
          expect(table.past, `${at}: the table past its box`).toBe(0);
          expect(table.rows.flatMap((r) => r.wraps), `${at}: a lease length, move-in date or second line on two lines`).toEqual([]);
          expect(table.rows.filter((r) => r.button !== "inside its button"), `${at}: a name past its button`).toEqual([]);
          expect([...new Set(table.rows.map((r) => r.start))], `${at}: where names and numbers start`).toHaveLength(1);
          expect(table.rows.filter((r) => r.caret !== "beside the number"), `${at}: a caret apart from its number`).toEqual([]);
          expect(table.splits, `${at}: a word split across two lines`).toEqual([]);
          expect(await overflowX(listedPage.page), at).toBe(0);
        }
        expect(listedPage.errors).toEqual([]);
        await listedPage.context.close();
      }
    }
  });

  it("keeps the chart's Floorplans / Units switch whole on a phone, with a hint beside it or not", async () => {
    // The switch hides what runs past it: squeezed by a hint beside it, it cut off its own buttons, and on a building
    // with no history its Units button could not be reached at all.
    const title = (page: Page) =>
      page.locator(".panel-title:has(.seg)").evaluate((t) => {
        const panel = t.closest(".panel")!.getBoundingClientRect();
        const seg = t.querySelector(".seg") as HTMLElement;
        const box = seg.getBoundingClientRect();
        return {
          hidden: seg.scrollWidth - seg.clientWidth,
          buttons: [...seg.querySelectorAll("button")].map((b) => {
            const r = b.getBoundingClientRect();
            return `${b.textContent}: ${r.left >= box.left - 0.5 && r.right <= box.right + 0.5 && r.right <= panel.right ? "whole" : "cut off"}`;
          }),
          hints: [...t.querySelectorAll(".hint")].map((h) =>
            h.getBoundingClientRect().right <= panel.right + 0.5 && h.scrollWidth <= h.clientWidth ? "inside" : "past the panel",
          ),
        };
      });
    const whole = ["Floorplans: whole", "Units: whole"];
    for (const width of [320, 375]) {
      // A building with a history: a hint comes with the Units view.
      const otp = await openApp(noWebgl, site.origin, ordinaryData, { route: "/b/old-town-park-1", width, height: 812 });
      await otp.page.locator(".seg button", { hasText: "Units" }).click();
      expect(await title(otp.page), `${width} px, the Units view`).toEqual({ hidden: 0, buttons: whole, hints: ["inside"] });
      await otp.page.locator(".seg button", { hasText: "Floorplans" }).click();
      expect(await title(otp.page), `${width} px, the floor plans`).toEqual({ hidden: 0, buttons: whole, hints: [] });
      expect(await overflowX(otp.page)).toBe(0);
      await otp.context.close();
      // A building never read: a hint says so beside the switch from the start.
      const never = await openApp(noWebgl, site.origin, roughData, { route: "/b/old-town-park-2", width, height: 812 });
      expect(await title(never.page), `${width} px, never read`).toEqual({ hidden: 0, buttons: whole, hints: ["inside"] });
      const units = never.page.locator(".seg button", { hasText: "Units" });
      await units.click();
      expect(await units.getAttribute("aria-pressed")).toBe("true");
      expect(await title(never.page), `${width} px, never read, the Units view`).toEqual({ hidden: 0, buttons: whole, hints: ["inside", "inside"] });
      expect(await overflowX(never.page)).toBe(0);
      await never.context.close();
    }
  });

  it("says so when the address names no building, and recovers when it names one", async () => {
    const { page, context } = await openApp(noWebgl, site.origin, ordinaryData, { route: "/b/no-such-building" });
    expect(await say(page, ".error-box")).toContain("There is no building “no-such-building” in this tracker.");
    await page.evaluate(() => {
      location.hash = "#/b/the-leo";
    });
    await expect.poll(() => say(page, ".bldg-head h2")).toBe("The Leo");
    expect(await page.locator(".error-box").count()).toBe(0);
    expect(await say(page, ".info-banner")).toContain("1/2 month free");
    await context.close();
  });

  it("lists what a previous-scraper snapshot left out, and says how each row was recorded", async () => {
    const { page, context } = await openApp(noWebgl, site.origin, roughData, { route: "/b/1225-old-town" });
    expect(await say(page, ".warning-banner")).toContain("was taken by the tracker’s previous scraper");
    await page.locator(".chip", { hasText: "All beds" }).click();
    expect(await page.locator("table.units tbody tr:not(.detail-row)").count()).toBe(4); // 2 recorded + 2 left out
    expect(await say(page, ".panel-title .hint")).toContain("all 4");
    await page.locator('table.units tbody tr:has-text("0704")').first().click();
    expect(await say(page, ".unit-detail")).toContain(
      "left this apartment out of its list, because the site offered it for no lease of 14 months or less. $4,874 is the rent the site advertised, for an 18-month lease.",
    );
    await page.locator('table.units tbody tr:has-text("1503")').first().click();
    expect(await say(page, ".unit-detail")).toContain(
      "This snapshot was taken the old way: $5,071 is the cheapest rent the site offered for a lease of 14 months or less (here 14 months)",
    );
    await context.close();
  });

  it("tells “never read”, “lists nothing” and “refused” apart", async () => {
    const never = await openApp(noWebgl, site.origin, roughData, { route: "/b/old-town-park-2" });
    expect(await say(never.page, "table.units tbody")).toContain("This building has not been read successfully yet — there is nothing to show.");
    expect(await never.page.locator(".filters").count()).toBe(0); // nothing listed: nothing to filter
    await never.context.close();

    const empty = await openApp(noWebgl, site.origin, roughData, { route: "/b/old-town-park-3" });
    expect(await say(empty.page, "table.units tbody")).toContain("The last scrape found no listings on the leasing site.");
    await empty.context.close();

    const refused = await openApp(noWebgl, site.origin, roughData, { route: "/b/the-leo" });
    expect(await say(refused.page, ".bldg-head")).toMatch(/site refused the scrape Nov 19, 2026 · last good Nov 18, 2026/);
    await refused.page.locator(".chip", { hasText: "All beds" }).click();
    expect(await refused.page.locator("table.units tbody tr:not(.detail-row)").count()).toBe(2); // yesterday's two, still shown
    await refused.context.close();
  });
});

describe("the 3D view", () => {
  // Judged by the picture, not by what the page says about it: a legend that
  // counts four units proves nothing about what was drawn on the tower.
  it("draws a mark on the tower for every listed unit, and relights the scene for another hour", async () => {
    const webgl = await launch(true);
    try {
      // tall enough that the table is on screen with the scene: pointing at a row must not scroll the page
      const { page, context, errors, consoleErrors } = await openApp(webgl, site.origin, ordinaryData, {
        route: "/b/1225-old-town",
        height: 2400,
      });
      await expect.poll(() => page.locator(".scene-wrap canvas").count(), { timeout: 60_000 }).toBe(1);
      const units = compiledHistory(ordinaryData, "1225-old-town").latest!.units;
      await expect.poll(() => say(page, ".scene-legend-head .scene-legend-n"), { timeout: 60_000 }).toBe(String(units.length));
      expect(await page.locator(".panel-fallback").count()).toBe(0);

      // Every listed unit has a mark: pointing at its row in the table lights
      // that mark up, wherever on the tower it is — the picture changes.
      await page.locator(".chip", { hasText: "All beds" }).click();
      const rows = page.locator("table.units tbody tr:not(.detail-row)");
      expect(await rows.count()).toBe(units.length);
      await page.mouse.move(4, 4);
      const calm = await scenePictureAtRest(page);
      const changedFromCalm = async (): Promise<number> => (await comparePictures(page, calm, await scenePicture(page))).changed;
      const lit = new Map<string, string>();
      for (const u of units) {
        const unitNumber = u.unitNumber!;
        await rows.filter({ hasText: unitNumber }).hover();
        // about a hundred pixels at the least (a small mark seen through the tower); none if the unit has no mark
        await expect.poll(changedFromCalm, { timeout: 20_000, message: `the mark of unit ${unitNumber}` }).toBeGreaterThan(20);
        lit.set(unitNumber, await scenePictureAtRest(page));
        await page.mouse.move(4, 4);
        await expect.poll(changedFromCalm, { timeout: 20_000, message: `back to the calm picture after unit ${unitNumber}` }).toBe(0);
      }
      // …and each unit's mark is its own: no two rows light up the same place.
      const numbers = [...lit.keys()];
      for (let i = 0; i < numbers.length; i++) {
        for (let j = i + 1; j < numbers.length; j++) {
          const { changed } = await comparePictures(page, lit.get(numbers[i]!)!, lit.get(numbers[j]!)!);
          expect(changed, `the marks of units ${numbers[i]} and ${numbers[j]}`).toBeGreaterThan(20);
        }
      }

      // The slider relights the scene: much darker late in the evening, bright again at noon.
      // (Measured: about 128 of 255 at the default 1 PM, 46 at 11 PM, 122 at noon.)
      expect(await say(page, ".scene-time-value")).toBe("1 PM");
      const afternoon = (await comparePictures(page, calm, calm)).brightnessA;
      await setSlider(page, ".scene-time input", 23);
      await expect.poll(() => say(page, ".scene-time-value")).toBe("11 PM");
      const night = await scenePictureAtRest(page);
      await setSlider(page, ".scene-time input", 12);
      await expect.poll(() => say(page, ".scene-time-value")).toBe("12 PM");
      const noon = await scenePictureAtRest(page);
      const relit = await comparePictures(page, night, noon);
      expect(afternoon).toBeGreaterThan(relit.brightnessA * 1.5);
      expect(relit.brightnessB).toBeGreaterThan(relit.brightnessA * 1.5);
      expect(errors).toEqual([]);
      expect(consoleErrors).toEqual([]);
      await context.close();
    } finally {
      await webgl.close();
    }
  });

  it("rings the whole floors a floor filter takes in, and nothing where it takes in none", async () => {
    const webgl = await launch(true);
    try {
      // The Leo stands on no podium, so a band round its lowest floors is in view.
      const { page, context, errors, consoleErrors } = await openApp(webgl, site.origin, ordinaryData, { route: "/b/the-leo" });
      await expect.poll(() => page.locator(".scene-wrap canvas").count(), { timeout: 60_000 }).toBe(1);
      await expect.poll(() => page.locator(".scene-overlay .scene-time").count(), { timeout: 60_000 }).toBe(1);
      // No listing is a three-bedroom: with that filter the table is empty and The Leo's two listings are
      // drawn muted, the same in every picture taken here.
      await page.locator(".chip", { hasText: "All beds" }).click();
      await page.locator(".chip", { hasText: "3+ BR" }).click();
      expect(await say(page, "table.units tbody")).toBe("No listings match the current filters.");
      await page.mouse.move(4, 4);
      const bare = await scenePictureAtRest(page);
      const floors = async (lowest: string, highest: string): Promise<string> => {
        await page.getByLabel("Lowest floor").fill(lowest);
        await page.getByLabel("Highest floor").fill(highest);
        return scenePictureAtRest(page);
      };
      const changedFrom = async (picture: string): Promise<number> => (await comparePictures(page, picture, await scenePicture(page))).changed;
      // Each range that takes in none of its 21 floors is set from one that rings a floor, so the band has to go.
      for (const [lowest, highest] of [
        ["22", ""], // past the top
        ["22", "25"], // above the top
        ["0", "0"], // below the first floor
        ["1.5", "1.7"], // between two floors
        ["12", "10"], // the lowest above the highest
      ] as const) {
        await floors("5", "5");
        await expect.poll(() => changedFrom(bare), { timeout: 20_000, message: "the band round floor 5" }).toBeGreaterThan(200);
        await page.getByLabel("Lowest floor").fill(lowest);
        await page.getByLabel("Highest floor").fill(highest);
        await expect.poll(() => changedFrom(bare), { timeout: 20_000, message: `floors ${lowest} to ${highest || "the top"}` }).toBe(0);
      }
      // A range running past the top stops at the roof, as one left open does: 20 to 25 is 20 up. It is set
      // from floor 5 alone, so the picture has to change to come back.
      const fromTwenty = await floors("20", "");
      expect((await comparePictures(page, bare, fromTwenty)).changed).toBeGreaterThan(200);
      await floors("5", "5");
      await expect.poll(() => changedFrom(fromTwenty), { timeout: 20_000, message: "floor 5, against 20 up" }).toBeGreaterThan(200);
      await page.getByLabel("Lowest floor").fill("20");
      await page.getByLabel("Highest floor").fill("25");
      await expect.poll(() => changedFrom(fromTwenty), { timeout: 20_000, message: "floors 20 to 25, against 20 up" }).toBe(0);
      // From 1.5 up is from floor 2 up: the band starts where floor 2 does, not halfway up floor 1. The lowest
      // floor alone is changed, to 1 (which rings floor 1 too) and then to 1.5.
      const fromTwo = await floors("2", "");
      expect((await comparePictures(page, bare, fromTwo)).changed).toBeGreaterThan(200);
      await page.getByLabel("Lowest floor").fill("1");
      await expect.poll(() => changedFrom(fromTwo), { timeout: 20_000, message: "floors 1 up, against 2 up" }).toBeGreaterThan(200);
      await page.getByLabel("Lowest floor").fill("1.5");
      await expect.poll(() => changedFrom(fromTwo), { timeout: 20_000, message: "floors 1.5 up, against 2 up" }).toBe(0);
      expect(errors).toEqual([]);
      expect(consoleErrors).toEqual([]);
      await context.close();
    } finally {
      await webgl.close();
    }
  });

  it("rings the base too, on the floors a filter takes in where the base holds apartments", async () => {
    const webgl = await launch(true);
    try {
      // Exhibit's floor map puts apartments in its base on floor 2 alone. Floor 2 filtered rings the base as
      // well as the tower; without the floor map no apartment is known to be in the base, and the same filter
      // rings the tower alone. Floor 20, high above the base, rings the tower alone in either world. Each picture
      // is set against the one with no floor filter in the same world, so what the floor map changes elsewhere
      // (where the marks stand) is left out.
      const ringed = async (overrides?: Record<string, { status: number; body: string }>): Promise<{ two: number; twenty: number }> => {
        const opened = await openApp(webgl, site.origin, ordinaryData, { route: "/b/exhibit-on-superior", ...(overrides ? { overrides } : {}) });
        const { page } = opened;
        await expect.poll(() => page.locator(".scene-wrap canvas").count(), { timeout: 60_000 }).toBe(1);
        await expect.poll(() => page.locator(".scene-overlay .scene-time").count(), { timeout: 60_000 }).toBe(1);
        await expect.poll(() => opened.requested.some((path) => path.endsWith("/data/unitmaps/exhibit-on-superior.json")), { timeout: 60_000 }).toBe(true);
        await page.locator(".chip", { hasText: "All beds" }).click();
        await page.locator(".chip", { hasText: "3+ BR" }).click();
        await page.mouse.move(4, 4);
        const bare = await scenePictureAtRest(page);
        const floors = async (lowest: string, highest: string): Promise<string> => {
          await page.getByLabel("Lowest floor").fill(lowest);
          await page.getByLabel("Highest floor").fill(highest);
          return scenePictureAtRest(page);
        };
        const two = await floors("2", "2");
        // 1.5 to 2.5 is floor 2 alone, the base's band included: the picture is the same.
        await page.getByLabel("Lowest floor").fill("1.5");
        await page.getByLabel("Highest floor").fill("2.5");
        await expect
          .poll(async () => (await comparePictures(page, two, await scenePicture(page))).changed, { timeout: 20_000, message: "floors 1.5 to 2.5, against 2" })
          .toBe(0);
        const twenty = await floors("20", "20");
        const changed = { two: (await comparePictures(page, bare, two)).changed, twenty: (await comparePictures(page, bare, twenty)).changed };
        expect(opened.errors).toEqual([]);
        expect(opened.consoleErrors).toEqual([]);
        await opened.context.close();
        return changed;
      };
      // (Measured: at floor 2, 1,363 pixels change with the floor map, 862 without, the base's band the 501
      // between; at floor 20, 1,354 in both.)
      const withMap = await ringed();
      const withoutMap = await ringed({ "unitmaps/exhibit-on-superior.json": { status: 404, body: "not found" } });
      expect(withoutMap.two).toBeGreaterThan(200);
      expect(withMap.two - withoutMap.two).toBeGreaterThan(250);
      expect(withoutMap.twenty).toBeGreaterThan(200);
      expect(Math.abs(withMap.twenty - withoutMap.twenty)).toBeLessThan(100);
    } finally {
      await webgl.close();
    }
  });

  it("writes a floor clicked in the picture over text in a floor box that is not a number, and clears it clicked again", async () => {
    const webgl = await launch(true);
    try {
      const { page, context, errors, consoleErrors } = await openApp(webgl, site.origin, ordinaryData, { route: "/b/the-leo" });
      await expect.poll(() => page.locator(".scene-wrap canvas").count(), { timeout: 60_000 }).toBe(1);
      await expect.poll(() => page.locator(".scene-overlay .scene-time").count(), { timeout: 60_000 }).toBe(1);
      await page.locator(".chip", { hasText: "All beds" }).click();
      const lowest = page.getByLabel("Lowest floor");
      const highest = page.getByLabel("Highest floor");
      await lowest.fill("1e999");
      await expect.poll(() => lowest.getAttribute("aria-invalid")).toBe("true");
      // A click on the tower filters the floor clicked: its number is written in both boxes, unmarked…
      const canvas = (await page.locator(".scene-wrap canvas").boundingBox())!;
      const onTower = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 };
      await page.mouse.click(onTower.x, onTower.y);
      await expect.poll(() => lowest.inputValue(), { timeout: 20_000, message: "the floor clicked" }).toMatch(/^[0-9]+$/);
      const clicked = await lowest.inputValue();
      expect(await highest.inputValue()).toBe(clicked);
      expect(await lowest.getAttribute("aria-invalid")).toBeNull();
      // …and the same floor clicked again clears the filter: the box is left empty, and unmarked.
      await page.mouse.click(onTower.x, onTower.y);
      await expect.poll(() => lowest.inputValue(), { timeout: 20_000, message: "the floor clicked again" }).toBe("");
      expect(await highest.inputValue()).toBe("");
      expect(await lowest.evaluate((input: HTMLInputElement) => input.validity.badInput)).toBe(false);
      expect(await lowest.getAttribute("aria-invalid")).toBeNull();
      expect(await page.locator(".chip", { hasText: "show everything" }).count()).toBe(0);
      // Clicked twice at once, as in a double click, from a filter on another floor: the first click filters the
      // floor clicked, and the second clears it, as it goes by the filter as it is, not as it was when the picture
      // last drew (the other floor, which would have the second click filter the floor clicked once more).
      const other = clicked === "5" ? "6" : "5";
      await lowest.fill(other);
      await highest.fill(other);
      await page.mouse.dblclick(onTower.x, onTower.y);
      await expect.poll(() => lowest.inputValue(), { timeout: 20_000, message: "the floor double-clicked" }).toBe("");
      expect(await highest.inputValue()).toBe("");
      expect(errors).toEqual([]);
      expect(consoleErrors).toEqual([]);
      await context.close();
    } finally {
      await webgl.close();
    }
  });

  it("keeps the note naming a plan inside the 3D panel on a phone, however long the plan's name", async () => {
    const run = "X".repeat(120);
    const data = compileWorld("long-plan-3d", [
      [DAY3, { "stead-220": { units: [unit(null, 0, 2475, { floorplanName: `Large Studio ${run} - Unit 01`, sqft: null, availableDate: "2026-12-15" })] } }],
    ]);
    const webgl = await launch(true);
    try {
      const { page, context, errors } = await openApp(webgl, site.origin, data, { route: "/b/stead-220", width: 375, height: 812 });
      await expect.poll(() => page.locator(".scene-wrap canvas").count(), { timeout: 60_000 }).toBe(1);
      // A floor plan's row selects its stack band, and the note at the foot of the picture names the plan.
      await page.locator("table.units tbody tr:not(.detail-row)").first().click();
      const note = page.locator(".scene-note", { hasText: "stack band" });
      await expect.poll(() => note.count(), { timeout: 20_000 }).toBe(1);
      expect((await note.innerText()).replace(/\s+/g, " ")).toContain(run);
      const [box, scene] = [(await note.boundingBox())!, (await page.locator(".scene-wrap").boundingBox())!];
      expect(box.x, "the note's left edge").toBeGreaterThanOrEqual(scene.x);
      expect(box.x + box.width, "the note's right edge").toBeLessThanOrEqual(scene.x + scene.width);
      expect(box.y, "the note's top").toBeGreaterThanOrEqual(scene.y);
      expect(await note.evaluate((el) => el.scrollWidth - el.clientWidth), "the note's text").toBe(0);
      expect(await overflowX(page)).toBe(0);
      expect(errors).toEqual([]);
      await context.close();
    } finally {
      await webgl.close();
    }
  });

  it("says when a tower stands on a stand-in box, and when the city map did not load", async () => {
    const webgl = await launch(true);
    const standIn = async (route: string, overrides?: Record<string, { status: number; body: string }>): Promise<string> => {
      const { page, context, errors } = await openApp(webgl, site.origin, ordinaryData, { route, ...(overrides ? { overrides } : {}) });
      await expect.poll(() => page.locator(".scene-wrap canvas").count(), { timeout: 60_000 }).toBe(1);
      // the controls row is drawn once the city map has loaded, or failed to
      await expect.poll(() => page.locator(".scene-overlay .scene-time").count(), { timeout: 60_000 }).toBe(1);
      const said = await say(page, ".scene-standin");
      expect(errors).toEqual([]);
      await context.close();
      return said;
    };
    try {
      // Stead 220 is not on the city map: its OSM way (210269979) is missing from the map generated on 4 Aug 2026.
      expect(await standIn("/b/stead-220")).toBe("Stead 220 is not on the city map, so it is drawn as a 35 × 25 m box at its address");
      // A tower on its own footprint needs no note while the city is there…
      expect(await standIn("/b/the-sinclair")).toBe("");
      // …and says so when the city map fails to load, rather than passing it off as one that is not there.
      const failed = { "skyline.geojson": { status: 500, body: "{}" } };
      expect(await standIn("/b/the-sinclair", failed)).toBe("the city map did not load");
      expect(await standIn("/b/the-leo", failed)).toBe("the city map did not load, so The Leo is drawn as a 35 × 25 m box at its address");
      // A file that is not a city map is a failure too; no file at all is a city map not published.
      expect(await standIn("/b/the-leo", { "skyline.geojson": { status: 200, body: "{\"features\": []}" } })).toBe(
        "the city map did not load, so The Leo is drawn as a 35 × 25 m box at its address",
      );
      expect(await standIn("/b/the-sinclair", { "skyline.geojson": { status: 404, body: "not found" } })).toBe(
        "no city map is published: the tower stands alone",
      );
    } finally {
      await webgl.close();
    }
  });
});

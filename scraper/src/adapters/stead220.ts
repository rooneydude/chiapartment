import * as cheerio from "cheerio";
import { chicagoDate, isIsoDay } from "../../../shared/src/time";
import type { AlsoListed, UnitListing } from "../../../shared/src/types";
import { coerceBeds, MAX_SANE_RENT, MIN_SANE_RENT, spacedText } from "../normalize";
import { clipNotice, throwIfRefused } from "./guard";
import type { Adapter } from "./types";

/**
 * Stead 220 — a custom marketing site in front of RentCafe.
 *
 * What the site publishes (re-read 12 Dec 2026). Its floor plans are stacks,
 * "Unit 01".."Unit 13" (the same layout on many floors), and three
 * penthouses, "Unit 2802", "2803" and "2809", each a single apartment. Under
 * each plan it lists the apartments it is offering, and each has its own rent:
 *
 *   /floorplans       window.__SSR_DATA__["units.list"]: per plan its name,
 *                     beds, baths, a "starting from" price and `availability`,
 *                     the apartments on offer:
 *                     {apartmentNumber "1210", floorLevel 12, status, availableOn}.
 *                     The .floorplan-card markup adds what a visitor sees
 *                     ("Contact for Pricing") and the plan's link.
 *   /floorplans/<n>   the same blob plus ["units.pricing.<n>"], the rent on
 *                     each floor the plan's apartments are on:
 *                     {"12": {monthlyRent 3150, parkingFee 450, petFee 50, effectiveDate}}.
 *
 * Each apartment is recorded as the plan page's own table of apartments
 * shows it (the site's scripts FloorplanDetail-*.js, unitPricing-*.js and
 * apartmentAvailability-*.js, read 12 Dec 2026):
 *   - Rent: its floor's monthlyRent, or the plan's starting price when the
 *     price list has no entry for that floor (apartment 701 on 12 Dec: the
 *     list was keyed "701", not 7); "Contact for pricing" when the plan's
 *     price is withheld. Rent rises with the floor, so the starting price is
 *     only the lowest apartment's.
 *   - Move-in, by status: "now" is Now; "on_date" is that day, Now once the
 *     day has come; "unknown" is "Contact for availability" (listed, with no
 *     day); "not_marketed" is left out, as the site leaves it out.
 * A plan page whose price list is empty or missing is not read for rents:
 * the site then fills its table from built-in placeholder figures. Parking
 * and pet fees are optional, so they are not part of the rent. The site
 * publishes no square footage and no lease lengths.
 *
 * One request for the list, then one per plan with apartments to price, a
 * second apart. robots.txt asks robots to keep out of /api/, /admin/ and
 * /saved; this reader reads none of them.
 *
 * Known limits:
 *   - A plan page's markup is drawn with placeholder numbers (floor 14, a
 *     prototype price table) until the browser fills in the real ones: only
 *     the data blob is read, never the markup's prices or floors.
 *   - Neither date the site gives dates a change of price: a plan's
 *     `updatedAt` moves when any of its fields is edited, and a floor's
 *     `effectiveDate` moved on 11 Dec 2026 for penthouse 2802, whose rent
 *     ($3,785) had not changed since August. No row carries sourceUpdatedAt.
 *   - A page without the lists of apartments (the site's form on 15 Nov 2026)
 *     is refused, not read plan by plan: a plan row and an apartment are
 *     different things, and mixing them would make every apartment look new
 *     and every plan look gone.
 */

/** One apartment a plan lists, as the site gives it. */
interface Apartment {
  /** "1210", upper-cased as the site's own form stores it; null when unreadable. */
  number: string | null;
  floor: number | null;
  status: string;
  availableOn: string | null;
}

interface PlanRecord {
  tag: string; // "01", "13", "2802": matches a plan's card to its data record
  /** The plan's number as the site writes it in links and data keys: "1", "13", "2802". */
  key: string;
  name: string | null;
  beds: number | null;
  baths: number | null;
  price: number | null;
  priceText: string | null;
  availability: string | null;
  /** The site's own "is this plan on offer" switch; null when not stated. */
  active: boolean | null;
  /** The site's bedroom label when it says more than the count ("1 Bed + Den"). */
  typeLabel: string | null;
  /** The apartments the plan lists; null when its record has no such list. */
  apartments: Apartment[] | null;
}

/** A bedroom label that carries more than a bed count, tidied; else null. */
function typeLabelOf(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const label = raw.replace(/\s+/g, " ").trim();
  if (!label || label.length > 40) return null;
  return /^(studio|\d+\s*(bed(room)?s?|br))$/i.test(label) ? null : label;
}

const NO_PRICE_TEXT = /contact for pricing|call for pricing|pricing upon request|inquire/i;
const NOT_AVAILABLE = /waitlist|wait list|unavailable|leased|sold out|coming soon/i;

/** More plan pages than this to read means the page is not what this reader knows. */
const MAX_PLAN_PAGES = 40;

function normTag(raw: string | number): string {
  const s = String(raw).trim();
  return /^\d{1,2}$/.test(s) ? s.padStart(2, "0") : s;
}

function planKey(raw: string | number): string {
  const s = String(raw).trim();
  return /^\d+$/.test(s) ? String(Number.parseInt(s, 10)) : s;
}

function sanePrice(n: unknown): number | null {
  const v = typeof n === "number" ? n : Number.NaN;
  return Number.isFinite(v) && v >= MIN_SANE_RENT && v <= MAX_SANE_RENT ? Math.round(v) : null;
}

/** Pull `window.__SSR_DATA__ = {...}` out of the page, tolerating any miss. */
export function extractSsrData(html: string): Record<string, unknown> | null {
  const marker = "window.__SSR_DATA__=";
  const start = html.indexOf(marker);
  if (start === -1) return null;
  const end = html.indexOf("</script>", start);
  if (end === -1) return null;
  const body = html.slice(start + marker.length, end).trim().replace(/;$/, "");
  try {
    const data: unknown = JSON.parse(body);
    return data !== null && typeof data === "object" ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A day the site's own form accepts: a real YYYY-MM-DD from 2000 to 2199. */
function isSiteDay(day: string): boolean {
  return isIsoDay(day) && day >= "2000-01-01" && day <= "2199-12-31";
}

function apartmentsOf(raw: unknown): Apartment[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.flatMap((entry): Apartment[] => {
    if (entry === null || typeof entry !== "object") return [];
    const r = entry as Record<string, unknown>;
    const n = r["apartmentNumber"];
    const number = typeof n === "string" || typeof n === "number" ? String(n).trim().toUpperCase() : "";
    const floor = r["floorLevel"];
    return [
      {
        number: /^[A-Z0-9-]{1,12}$/.test(number) ? number : null,
        floor: typeof floor === "number" && Number.isInteger(floor) && floor >= 1 && floor <= 200 ? floor : null,
        status: typeof r["status"] === "string" ? r["status"].trim() : "",
        availableOn: typeof r["availableOn"] === "string" ? r["availableOn"].trim() : null,
      },
    ];
  });
}

function plansFromSsr(data: Record<string, unknown> | null): Map<string, PlanRecord> {
  const out = new Map<string, PlanRecord>();
  const list = data?.["units.list"];
  if (!Array.isArray(list)) return out;
  for (const raw of list) {
    if (raw === null || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const num = r["unitNumber"];
    if (typeof num !== "number" && typeof num !== "string") continue;
    const tag = normTag(num);
    out.set(tag, {
      tag,
      key: planKey(num),
      name: typeof r["unitName"] === "string" ? r["unitName"].replace(/\s+/g, " ").trim() : null,
      beds: coerceBeds(r["bedrooms"]),
      baths: typeof r["bathrooms"] === "number" ? r["bathrooms"] : null,
      price: sanePrice(r["startingPrice"]),
      priceText: typeof r["priceDisplay"] === "string" ? r["priceDisplay"].trim() : null,
      availability: null,
      active: typeof r["isActive"] === "boolean" ? r["isActive"] : null,
      typeLabel: typeLabelOf(r["bedrooms"]),
      apartments: apartmentsOf(r["availability"]),
    });
  }
  return out;
}

function plansFromCards(html: string): Map<string, PlanRecord> {
  const $ = cheerio.load(html);
  const out = new Map<string, PlanRecord>();
  $(".floorplan-card").each((i, el) => {
    const name = $(el).find(".fp-card-name").first().text().trim(); // "STUDIO"
    const meta = $(el).find(".fp-card-meta").first().text().trim(); // "LARGE · UNIT 01 · 1 BATH"
    if (!name) return;
    const amount = $(el).find(".fp-card-price-amount").first().text();
    const contact = $(el).find(".fp-card-price-contact").first().text().trim();
    // The first dollar amount only — "$2,475 - $2,700" must not read as 24752700.
    const amountM = /\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/.exec(amount);
    const priceNum = amountM ? Number.parseInt(amountM[1]!.replace(/,/g, ""), 10) : Number.NaN;
    const bathsM = /(\d+(?:\.\d+)?)\s*BATH/i.exec(meta);
    const unitTagM = /UNIT\s*(\d+)/i.exec(meta);
    const href = $(el).find('a[href^="/floorplans/"]').first().attr("href") ?? null;
    // Which plan this card is: its own link (/floorplans/<n>) says so; the
    // words "UNIT 01" in the meta line are the fallback.
    const linkTagM = /^\/floorplans\/(\d+)\b/.exec(href ?? "");
    const num = linkTagM?.[1] ?? unitTagM?.[1];
    const tag = num !== undefined ? normTag(num) : `card-${i}`;
    // The plan's name: the carousel's label ("Large Studio - Unit 01 preview
    // gallery, Unit 1") or its link's ("View Large Studio - Unit 01") — never
    // simply "the first labelled element in the card".
    const carousel = $(el).find(".fp-card-carousel[aria-label]").first().attr("aria-label") ?? "";
    const viewLink = $(el).find('a[aria-label^="View "]').first().attr("aria-label") ?? "";
    const ariaName =
      carousel.replace(/\s*preview.*$/i, "").trim() || viewLink.replace(/^View\s+/i, "").trim();
    out.set(tag, {
      tag,
      key: num !== undefined ? planKey(num) : tag,
      name: ariaName || (unitTagM ? `${name} - Unit ${unitTagM[1]}` : `${name} (${meta})`),
      beds: coerceBeds(name),
      baths: bathsM ? Number.parseFloat(bathsM[1]!) : null,
      price: sanePrice(priceNum),
      priceText: contact || (amount.trim() ? amount.trim() : null),
      availability: $(el).find(".fp-availability-label").first().text().replace(/\s+/g, " ").trim() || null,
      active: null,
      // Card headings are upper-case ("1 BED + DEN"); the data blob's label is preferred.
      typeLabel: null,
      // The cards name no apartments.
      apartments: null,
    });
  });
  return out;
}

/**
 * What a plan page gives for rents: its price list by floor (each value as
 * given: the site's monthlyRent, judged when used), or why it gives none. A
 * `fatal` problem means the page is not that plan's page at all.
 */
export type PlanRents = { floors: Map<number, unknown> } | { problem: string; fatal?: true };

/**
 * The rents on a plan's own page: its data blob's ["units.pricing.<n>"],
 * keyed by floor. `key` is the plan's number as its link writes it ("10",
 * "2802"); a page that carries another plan's rents is that plan's page,
 * never this one's.
 */
export function readPlanRents(html: string, key: string): PlanRents {
  const data = extractSsrData(html);
  if (data === null) return { problem: "the page carries no data blob", fatal: true };
  const pricing = data[`units.pricing.${key}`];
  if (pricing === undefined) {
    const other = Object.keys(data).find((k) => k.startsWith("units.pricing."));
    return other
      ? { problem: `the page served is plan ${other.slice("units.pricing.".length)}’s, not plan ${key}’s`, fatal: true }
      : { problem: "the page carries no price list" };
  }
  // The site's table reads the list as {floor: {monthlyRent}}, floors by parseInt; a later entry for a floor wins.
  const floors = new Map<number, unknown>();
  if (pricing !== null && typeof pricing === "object" && !Array.isArray(pricing)) {
    for (const [floor, entry] of Object.entries(pricing as Record<string, unknown>)) {
      const level = Number.parseInt(floor, 10);
      if (Number.isNaN(level)) continue;
      floors.set(level, entry !== null && typeof entry === "object" ? (entry as Record<string, unknown>)["monthlyRent"] : undefined);
    }
  }
  // An empty list: the site fills its table from built-in placeholder figures, which are no one's rent.
  return floors.size > 0 ? { floors } : { problem: "the page publishes an empty price list" };
}

/** A rent as the site's own `m()` takes it: a positive number, or digits; else none. */
function siteRent(raw: unknown): number | null {
  if (typeof raw === "string" && !/^\d+(?:\.\d+)?$/.test(raw.trim())) return null;
  if (typeof raw !== "number" && typeof raw !== "string") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** A plan whose apartments need the rents on its own page. */
export interface RentPage {
  key: string;
  name: string;
  url: string;
}

export interface SteadPage {
  listings: UnitListing[];
  alsoListed: AlsoListed[];
  /** How many floorplan records the page carried at all. */
  planCount: number;
  /**
   * The plans carry the site's lists of apartments. Without them nothing is
   * listed: the reader records apartments, never plan rows in their place.
   */
  listsApartments: boolean;
  /** The plan pages to read for rents: each plan with apartments to price. */
  rentPages: RentPage[];
  /** Apartments that need a rent from their plan's page, and how many got one. */
  apartmentsToPrice: number;
  apartmentsPriced: number;
  /** Apartments the site marks "not listed" (not_marketed): left out, as the site leaves them out. */
  notMarketed: number;
  /** The building's current leasing offer(s), from the bar across the top of the page. */
  notices: string[];
  /** What that bar says when it is not an offer ("Now leasing in Fulton Market"): logged, not recorded. */
  announcements: string[];
  /** Things worth a log line (a card that matches no data record, a status this reader does not know). */
  remarks: string[];
}

type MoveIn = { kind: "listed"; date: string | null; now: boolean } | { kind: "not-marketed" } | { kind: "status"; status: string };

/** What the site shows for an apartment's status (its own `p()`), as a move-in day. */
function moveInOf(a: Apartment, today: string): MoveIn {
  switch (a.status) {
    case "not_marketed":
      return { kind: "not-marketed" };
    case "now":
      return { kind: "listed", date: today, now: true };
    case "on_date":
      if (a.availableOn !== null && isSiteDay(a.availableOn)) {
        return a.availableOn <= today
          ? { kind: "listed", date: today, now: true }
          : { kind: "listed", date: a.availableOn, now: false };
      }
      return { kind: "listed", date: null, now: false }; // "Contact for availability"
    case "unknown":
      return { kind: "listed", date: null, now: false }; // "Contact for availability"
    default:
      return { kind: "status", status: a.status };
  }
}

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/**
 * Read /floorplans. `rents` holds what each plan page gave (readPlanRents),
 * by the plan's key; an apartment whose plan page was not read is listed
 * without a rent, never at its plan's "starting from" price.
 */
export function parseSteadFloorplans(
  html: string,
  baseUrl: string,
  ref: Date,
  rents: ReadonlyMap<string, PlanRents> = new Map(),
): SteadPage {
  const data = extractSsrData(html);
  const ssr = plansFromSsr(data);
  const cards = plansFromCards(html);
  const today = chicagoDate(ref);
  const remarks: string[] = [];
  // The data blob names and numbers every plan: when it is there, it decides
  // which plans exist and what they are called, and the cards only add what
  // the blob lacks (what a visitor sees of the price, the label). A card that
  // matches no record is reported, not listed as a second copy of some plan.
  const unmatchedCards = ssr.size > 0 ? [...cards.keys()].filter((tag) => !ssr.has(tag)) : [];
  if (unmatchedCards.length > 0) {
    remarks.push(
      `${unmatchedCards.length} floor-plan card(s) match no record in the page's data (${unmatchedCards.slice(0, 4).join(", ")}) — not listed twice; the page's markup may have changed`,
    );
  }
  const planCount = ssr.size > 0 ? ssr.size : cards.size;
  // The bar across the top of the page: an offer is a notice; whatever else it says is kept apart.
  const bar = announcementBar(html);
  const page: SteadPage = {
    listings: [],
    alsoListed: [],
    planCount,
    listsApartments: [...ssr.values()].some((p) => p.apartments !== null),
    rentPages: [],
    apartmentsToPrice: 0,
    apartmentsPriced: 0,
    notMarketed: 0,
    notices: bar.offers,
    announcements: bar.other,
    remarks,
  };
  if (!page.listsApartments) return page;

  const siteToday = data?.["availability.today"];
  if (typeof siteToday === "string" && siteToday !== today) {
    remarks.push(`the page judges availability as of ${siteToday}, not today (${today}) — it may be an old copy`);
  }

  const placed = new Map<string, string>(); // apartment number → the plan it is listed under
  for (const s of ssr.values()) {
    const c = cards.get(s.tag);
    const beds = s.beds ?? c?.beds ?? null;
    const baths = s.baths ?? c?.baths ?? null;
    const name = s.name ?? c?.name ?? `Unit ${s.tag}`;
    const priceText = c?.priceText ?? s.priceText ?? null;
    // What a visitor sees wins. The site withholds a plan's price ("Contact for
    // pricing", on its card and in its table of apartments) when the starting
    // price is no positive number or the price text says "contact"
    // (unitPricing's `i()`); the card's words also cover the penthouses it
    // withholds by number.
    const cardWithholdsPrice = c !== undefined && c.price === null && !!c.priceText && NO_PRICE_TEXT.test(c.priceText);
    const blobWithholdsPrice = s.priceText !== null && /contact/i.test(s.priceText);
    const price = cardWithholdsPrice || blobWithholdsPrice ? null : (s.price ?? c?.price ?? null);
    const label = c?.availability ?? null;
    const url = new URL(`/floorplans/${s.key}`, baseUrl).href;

    if (s.apartments === null) {
      remarks.push(`plan “${name}” carries no list of apartments, unlike the others — read as listing none`);
    }
    const shown = (s.apartments ?? []).filter((a) => {
      if (a.status !== "not_marketed") return true;
      page.notMarketed++;
      return false;
    });

    // Why none of the plan's apartments can be a regular listing, if so.
    const labelSaysNo = label !== null && NOT_AVAILABLE.test(label);
    const planWhy =
      s.active === false || labelSaysNo
        ? labelSaysNo
          ? label
          : "Unavailable"
        : price === null
          ? priceText && NO_PRICE_TEXT.test(priceText)
            ? priceText
            : "No price published"
          : beds === null
            ? "Bed count not published"
            : null;

    // A plan with no apartment to show — or switched off — is one row, as the site shows it.
    if (shown.length === 0 || s.active === false) {
      page.alsoListed.push({
        // "Unit 01".."Unit 13" are stacks; a 3–4 digit plan is one physical unit (2802 = floor 28, stack 02).
        unitNumber: /^\d{3,4}$/.test(s.tag) ? s.tag : null,
        floorplanName: name,
        beds,
        baths,
        ...(price !== null ? { price } : {}),
        availableDate: null,
        note: planWhy ?? label ?? "No apartment listed",
        url,
      });
      continue;
    }

    const needsRents = planWhy === null;
    const planRents = needsRents ? rents.get(s.key) : undefined;
    let toPrice = 0;
    for (const a of shown) {
      if (a.number === null) {
        remarks.push(`an apartment under “${name}” has no readable number — left out`);
        continue;
      }
      const earlier = placed.get(a.number);
      if (earlier !== undefined) {
        remarks.push(`apartment ${a.number} is listed under both “${earlier}” and “${name}” — kept under “${earlier}”`);
        continue;
      }
      placed.set(a.number, name);
      const move = moveInOf(a, today);
      if (move.kind === "not-marketed") continue; // filtered above

      // The rent the plan page's table shows for it: its floor's entry in the
      // price list, else the plan's starting price (the site's
      // `m(Y[floorLevel] ?? startingPrice)`), when that page was read.
      const floors = planRents && "floors" in planRents ? planRents.floors : null;
      const given = floors !== null && a.floor !== null ? floors.get(a.floor) : undefined;
      const fallsBack = floors !== null && (given === undefined || given === null);
      const shown = floors !== null ? siteRent(fallsBack ? price : given) : null;
      const rent = sanePrice(shown);
      const row = {
        unitNumber: a.number,
        floorplanName: name,
        beds,
        baths,
        availableDate: move.kind === "listed" ? move.date : null,
        ...(move.kind === "listed" && move.date !== null ? { availableNow: move.now } : {}),
        url,
      };
      if (move.kind === "status") {
        remarks.push(`apartment ${a.number} has a status this reader does not know (“${move.status}”) — listed apart`);
        page.alsoListed.push({ ...row, ...(rent !== null ? { price: rent } : {}), note: `The site marks it “${move.status}”` });
        continue;
      }
      if (!needsRents) {
        page.alsoListed.push({ ...row, note: planWhy! });
        continue;
      }
      toPrice++;
      if (rent === null || beds === null) {
        const note =
          planRents === undefined
            ? "Its plan’s page was not read this run"
            : floors === null
              ? "Its plan’s page published no rents this run"
              : shown === null
                ? "Contact for pricing" // what the site's table shows for a rent that is no positive number
                : `The rent shown for it (${usd(shown)}) is not a plausible monthly rent`;
        page.alsoListed.push({ ...row, note });
        continue;
      }
      if (fallsBack) {
        remarks.push(
          `apartment ${a.number}: the price list on “${name}”’s page has no rent for ${a.floor === null ? "its floor" : `floor ${a.floor}`} — recorded at the plan’s starting price, as the site’s own table shows it`,
        );
      }
      page.apartmentsPriced++;
      page.listings.push({
        unitNumber: a.number,
        floorplanName: name,
        beds,
        ...(s.typeLabel ? { planType: s.typeLabel } : {}),
        baths,
        sqft: null,
        price: rent,
        availableDate: row.availableDate,
        ...(row.availableNow !== undefined ? { availableNow: row.availableNow } : {}),
        url,
      });
    }
    if (toPrice > 0) {
      page.apartmentsToPrice += toPrice;
      page.rentPages.push({ key: s.key, name, url });
    }
  }
  return page;
}

/** What the bar says when it is only asking you in. */
const ONLY_AN_INVITATION = /\bnow leasing\b|\bwelcome\b|\bbook (?:a|your) tour\b|\bschedule (?:a|your) tour\b|\bcall (?:us\b|\(?\d)|\bopen daily\b/i;
/** …and what makes it an offer all the same: money, a share, weeks or months counted out, or a word for a concession. */
const OFFER_CUE =
  /\$\s?\d|\d\s?%|\d\s*(?:weeks?|months?)\b|(?<!-)\bfree\b|\boff\b|offer|credit|special|waiv|concession|discount|incentive|saving|\bsave\b|complimentary|reduced|deposit|promo|gift|\bon us\b/i;

/**
 * The bar across the top of the page, which the site itself labels "Leasing
 * offer". On 23 Nov 2026 it read "6 WEEKS FREE on select apartments": six
 * weeks' rent changes what every price here is worth, yet nothing recorded
 * it. On 15 Nov the same bar read "Now leasing in Fulton Market", which is no
 * offer.
 *
 * Whatever the bar says is recorded as a notice, unless it is only an
 * invitation (and carries no cue of an offer): that kind is logged and left
 * out. The rule leans this way on purpose. An offer worded in a way nobody
 * foresaw is recorded; the cost is that a new kind of slogan is too.
 */
export function announcementBar(html: string): { offers: string[]; other: string[] } {
  const $ = cheerio.load(html);
  const offers: string[] = [];
  const other: string[] = [];
  $(".announce-bar__msg").each((_, el) => {
    const said = clipNotice(spacedText($, el)); // "<strong>6 WEEKS FREE</strong><span>on…" must not run together
    if (said === "") return;
    const list = ONLY_AN_INVITATION.test(said) && !OFFER_CUE.test(said) ? other : offers;
    if (!list.includes(said)) list.push(said);
  });
  return { offers, other };
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export const stead220: Adapter = {
  // A new name for a new way of reading. Until 12 Dec 2026 this reader
  // recorded one "starting from" row per floor plan; it now records
  // apartments. The history compares two runs only when one reader read both
  // (sameReader in shared/src/delta.ts), so the change is not taken for
  // every apartment appearing and every plan going.
  id: "stead220-apartments",
  async scrape(building, ctx) {
    const ref = ctx.now?.() ?? new Date();
    const listUrl = new URL("/floorplans", building.url).href;
    let res: Response;
    try {
      res = await ctx.fetch(listUrl);
    } catch (err) {
      throw new Error(`failed to fetch ${listUrl} (${errorText(err)})`);
    }
    const html = await res.text();
    const first = parseSteadFloorplans(html, building.url, ref);
    if (first.planCount === 0) throwIfRefused(listUrl, res.status, res.headers.get("content-type"), html);
    if (!res.ok) throw new Error(`failed to fetch ${listUrl} (HTTP ${res.status})`);
    ctx.record?.(listUrl, html, "text/html");

    if (first.planCount === 0) {
      throw new Error(`no floorplan cards parsed from ${listUrl} — page structure may have changed`);
    }
    if (!first.listsApartments) {
      throw new Error(`${listUrl} lists no apartments under its floor plans — page structure may have changed`);
    }
    if (first.rentPages.length > MAX_PLAN_PAGES) {
      throw new Error(
        `${listUrl} has ${first.rentPages.length} floor plans with apartments to price, more than the ${MAX_PLAN_PAGES} this reader reads — page structure may have changed`,
      );
    }

    // Each plan's own page gives the rent on each floor: one page at a time, a second apart.
    // A page that fails fails the run (it is tried again as a whole); a refusal is left alone.
    const rents = new Map<string, PlanRents>();
    for (const plan of first.rentPages) {
      await ctx.pause?.(1000);
      let planRes: Response;
      try {
        planRes = await ctx.fetch(plan.url);
      } catch (err) {
        throw new Error(`failed to fetch ${plan.url} (${errorText(err)})`);
      }
      const planHtml = await planRes.text();
      const read = readPlanRents(planHtml, plan.key);
      if ("problem" in read) throwIfRefused(plan.url, planRes.status, planRes.headers.get("content-type"), planHtml);
      if (!planRes.ok) throw new Error(`failed to fetch ${plan.url} (HTTP ${planRes.status})`);
      ctx.record?.(plan.url, planHtml, "text/html");
      if ("problem" in read && read.fatal) throw new Error(`could not read the rents on ${plan.url}: ${read.problem}`);
      rents.set(plan.key, read);
    }

    const page = parseSteadFloorplans(html, building.url, ref, rents);
    if (page.apartmentsToPrice > 0 && page.apartmentsPriced === 0) {
      const problem = [...rents.values()].find((r): r is { problem: string } => "problem" in r)?.problem;
      throw new Error(
        `none of the ${first.rentPages.length} plan pages gave a rent for its apartments${problem ? ` (${problem})` : ""} — page structure may have changed`,
      );
    }
    for (const plan of first.rentPages) {
      const read = rents.get(plan.key);
      if (read === undefined || !("problem" in read)) continue;
      ctx.log(`the page for “${plan.name}” gave no rents: ${read.problem}`);
      ctx.reportGap?.(
        `The page for ${plan.name} published no rents this run, so its apartments are listed without one — the building has not necessarily stopped pricing them.`,
      );
    }
    for (const remark of page.remarks) ctx.log(remark);
    for (const row of page.alsoListed) ctx.reportAlsoListed?.(row);
    for (const notice of page.notices) ctx.reportNotice?.(notice);
    for (const said of page.announcements) {
      ctx.log(`the bar across the top of the page says “${said}” — not an offer, so not recorded as a notice`);
    }
    ctx.log(
      `${page.listings.length} apartments priced from ${first.rentPages.length} plan pages, ${page.alsoListed.length} listed without a rent or not available${
        page.notMarketed > 0 ? `, ${page.notMarketed} marked “not listed” by the site and left out` : ""
      }`,
    );
    return page.listings;
  },
};

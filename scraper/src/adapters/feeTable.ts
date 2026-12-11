import * as cheerio from "cheerio";
import type { BuildingConfig } from "../../../shared/src/types";
import { looksLikeChallenge } from "./guard";
import { SiteBlockedError, type AdapterContext } from "./types";

/**
 * A building's own table of the charges it requires every month on top of
 * rent, by floor plan — read for a building whose leasing feed leaves them
 * out. Exhibit on Superior's SightMap feed lists no charges at all, while its
 * Fees page requires a Utility & Service Amenity fee ($95–$195 by floor plan)
 * and Zentro internet ($75–$95, no opt-out), and prints both, with their sum,
 * in one table (11 Dec 2026):
 *
 *   Floor plan | Utility bundle | Zentro internet | Utility + internet only
 *   Studio     | $95/month      | $75/month       | $170/month
 *
 * The table is taken only when it adds up: every row's last amount must be
 * the sum of the others. One that does not (a column added, an amount changed
 * in one place only) is not read at all, and the building's page says the
 * charges are missing, rather than showing a total the page does not support.
 * Which charges the table holds is the audited fact behind the building's
 * `feeTableUrl` option; the reader cannot tell a required charge from an
 * optional one by itself.
 */

export interface FeeRow {
  /** The row's label as printed ("2 Bedroom + Den"). */
  label: string;
  /** What the label says about the apartments it covers; beds null when it says nothing readable. */
  beds: number | null;
  baths: number | null;
  den: boolean;
  /** Studios only: which kind of studio the row is for. */
  kind: StudioKind | null;
  /** The row's total of required monthly charges (its last column). */
  total: number;
}

export type StudioKind = "studio" | "junior convertible" | "convertible";

/** The plan facts a fee row is matched on (a SightMap floor plan has them all). */
export interface PlanFacts {
  bedroom_count: number;
  bathroom_count: number;
  /** The feed's own classification of the plan ("2BdDen/2Ba", "Junior Convertible"). */
  filter_label?: string | null;
  /** The plan's free-text marketing name ("10 Convertible N"). */
  name?: string | null;
}

/**
 * The building's fee page, where adapterOptions.feeTableUrl names one. A value
 * that is not an https URL is a configuration error, said as one.
 */
export function feeTableUrl(building: BuildingConfig): string | null {
  const value = building.adapterOptions?.["feeTableUrl"];
  if (value === undefined) return null;
  let url: URL | null = null;
  try {
    url = typeof value === "string" ? new URL(value) : null;
  } catch {
    url = null;
  }
  if (!url || url.protocol !== "https:") {
    throw new Error(`${building.id}: adapterOptions.feeTableUrl must be an https URL`);
  }
  return url.href;
}

const words = (s: string): string => s.replace(/\s+/g, " ").trim();

/** "$95/month", "$ 1,050 /mo", "$170" → the number; anything else → null. */
export function monthlyAmount(cell: string): number | null {
  const m = /^\$\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?\s*(?:\/\s*(?:month|mo)\.?)?$/i.exec(words(cell));
  if (!m) return null;
  return Number(`${m[1]!.replace(/,/g, "")}${m[2] ?? ""}`);
}

/**
 * The one kind of studio a text names, or null when it names none or more
 * than one ("Studio/Convertible" does not choose).
 */
function studioKindIn(text: string): StudioKind | null {
  const t = text.toLowerCase();
  const junior = /(?:junior|jr\.?) ?convertible/.test(t);
  const plain = /convertible/.test(t.replace(/(?:junior|jr\.?) ?convertible/g, ""));
  const studio = /studio/.test(t);
  const named: StudioKind[] = [
    ...(junior ? (["junior convertible"] as const) : []),
    ...(plain ? (["convertible"] as const) : []),
    ...(studio ? (["studio"] as const) : []),
  ];
  return named.length === 1 ? named[0]! : null;
}

/** "2BdDen/2Ba" (a feed's plan label), "2 Bed 2 Bath plus Den" (a plan name). Not "Garden". */
const denIn = (text: string): boolean => /(?:\b|bd)den\b/i.test(text);

/** What a row label ("2 Bedroom / 1 Bath", "Jr. Convertible") says about the apartments it covers. */
export function describeFeeLabel(label: string): Pick<FeeRow, "beds" | "baths" | "den" | "kind"> {
  const t = words(label).toLowerCase();
  if (/^(?:jr\.?|junior) ?convertible$/.test(t)) return { beds: 0, baths: null, den: false, kind: "junior convertible" };
  if (t === "convertible") return { beds: 0, baths: null, den: false, kind: "convertible" };
  if (t === "studio") return { beds: 0, baths: null, den: false, kind: "studio" };
  const m = /^(\d) ?(?:bedroom|bed|br|bd)s?(?: ?\/ ?(\d) ?(?:bathroom|bath|ba)s?)?( ?(?:\+|plus|&|and) ?den)?$/.exec(t);
  if (m) return { beds: Number(m[1]), baths: m[2] ? Number(m[2]) : null, den: Boolean(m[3]), kind: null };
  return { beds: null, baths: null, den: false, kind: null };
}

export type FeeTableReading = { rows: FeeRow[] } | { problem: string };

/**
 * The first table on the page whose header row starts with "Floor plan" and
 * whose every other row is a label followed by monthly amounts that add up to
 * the last one. `problem` says why nothing was taken.
 */
export function parseFeeTable(html: string): FeeTableReading {
  const $ = cheerio.load(html);
  let problem = "no table of monthly charges by floor plan on the page";
  for (const table of $("table").toArray()) {
    const trs = $(table).find("tr").toArray();
    const cellsOf = (tr: (typeof trs)[number]): string[] =>
      $(tr)
        .children("th, td")
        .toArray()
        .map((c) => words($(c).text()));
    const header = trs.length > 0 ? cellsOf(trs[0]!) : [];
    if (header.length < 3 || !/^floor ?plans?\b/i.test(header[0]!)) continue;
    const rows: FeeRow[] = [];
    let broken: string | null = null;
    for (const tr of trs.slice(1)) {
      const cells = cellsOf(tr);
      const label = cells[0] ?? "";
      const amounts = cells.slice(1).map(monthlyAmount);
      if (!label || amounts.length !== header.length - 1 || amounts.some((a) => a === null)) {
        broken = `its row “${label || "(no label)"}” is not a label followed by ${header.length - 1} monthly amounts`;
        break;
      }
      const parts = amounts.slice(0, -1) as number[];
      const total = amounts[amounts.length - 1] as number;
      if (Math.abs(parts.reduce((s, a) => s + a, 0) - total) > 0.005) {
        broken = `its row “${label}” does not add up ($${parts.join(" + $")} is not $${total})`;
        break;
      }
      rows.push({ label, ...describeFeeLabel(label), total });
    }
    if (broken) {
      problem = `the table of monthly charges by floor plan changed: ${broken}`;
      continue;
    }
    if (rows.length > 0) return { rows };
  }
  return { problem };
}

/**
 * The required monthly charges for apartments of one floor plan: the matching
 * row's total, or the range over the rows that could apply when the plan does
 * not say enough to choose one (a studio of no stated kind). Null when no row
 * applies — the plan is of a type the table does not list.
 *
 * The feed's own label for the plan decides the kind of studio and whether it
 * has a den; the plan's free-text name is read only when the feed gives no
 * label. Exhibit files its plan "10 Convertible N" (unit 0910, 478 sq ft)
 * under "Junior Convertible" — and the Fees page sizes Jr. Convertibles at
 * 450–478 sq ft and its one Convertible at 554, so the label is the one to
 * trust.
 */
export function feesForPlan(rows: FeeRow[], plan: PlanFacts): { min: number; max: number } | null {
  const filter = (plan.filter_label ?? "").trim();
  const source = filter || (plan.name ?? "");
  const den = denIn(source);
  const kind = studioKindIn(source);
  const fits = rows.filter(
    (r) =>
      r.beds === plan.bedroom_count &&
      r.den === den &&
      (r.baths === null || r.baths === plan.bathroom_count) &&
      (plan.bedroom_count !== 0 || kind === null || r.kind === kind),
  );
  if (fits.length === 0) return null;
  const totals = fits.map((r) => r.total);
  return { min: Math.min(...totals), max: Math.max(...totals) };
}

/**
 * The sentence shown on the building's page when its fee page was not read.
 * Without it, the charges simply vanishing would read as "the building
 * dropped them".
 */
export function feeTableGap(kind: "refused" | "unread" | "changed", how: string): string {
  return `The building’s fee page ${
    kind === "refused"
      ? `refused the tracker this run (${how})`
      : kind === "unread"
        ? `could not be read this run (${how})`
        : "answered this run, but its table of monthly charges by floor plan has changed"
  }. The charges the building requires on top of rent every month come from that table, so they are missing from this snapshot: the rents shown are base rent only.`;
}

/** The sentence shown when the fee page has no row for some apartments' floor plans. */
export function feeTableUnmatchedGap(plans: { label: string; units: string[] }[]): string {
  const count = plans.reduce((n, p) => n + p.units.length, 0);
  const list = plans.map((p) => `${p.label} (${p.units.map((u) => `#${u}`).join(", ")})`).join("; ");
  return `The building’s fee page has no row for ${
    plans.length === 1 ? "one floor plan" : `${plans.length} floor plans`
  } listed this run: ${list}. The charges the building requires on top of rent every month are missing for ${
    count === 1 ? "that apartment" : "those apartments"
  }: ${count === 1 ? "its rent is" : "their rents are"} shown as base rent only.`;
}

/**
 * Read the fee table where the building's config names a page for it. Null
 * when it names none, or when the page could not be read — then the building's
 * page says so (reportGap), and no apartment is given charges it may not owe.
 */
export async function fetchFeeTable(building: BuildingConfig, ctx: AdapterContext): Promise<FeeRow[] | null> {
  const pageUrl = feeTableUrl(building);
  if (pageUrl === null) return null;
  const fail = (kind: "refused" | "unread" | "changed", how: string, log: string): null => {
    ctx.log(`fee page: ${log} — required monthly charges skipped`);
    ctx.reportGap?.(feeTableGap(kind, how));
    return null;
  };
  await ctx.pause?.(250);
  try {
    const res = await ctx.fetch(pageUrl);
    const html = await res.text();
    // A flat 401 / 403 / 429, or a challenge page: a refusal, said as one and left alone.
    if (looksLikeChallenge(html, res.status)) {
      return fail("refused", `HTTP ${res.status}`, `refused the request (bot protection, HTTP ${res.status})`);
    }
    if (!res.ok) return fail("unread", `HTTP ${res.status}`, `HTTP ${res.status}`);
    ctx.record?.(pageUrl, html, "text/html");
    const reading = parseFeeTable(html);
    if ("problem" in reading) return fail("changed", "", reading.problem);
    ctx.log(
      `fee page: ${reading.rows.length} floor-plan rows of required monthly charges (${reading.rows
        .map((r) => `${r.label} $${r.total}`)
        .join(", ")})`,
    );
    return reading.rows;
  } catch (err) {
    if (err instanceof SiteBlockedError) return fail("refused", "bot protection", err.message);
    return fail("unread", "the request failed", err instanceof Error ? err.message : String(err));
  }
}

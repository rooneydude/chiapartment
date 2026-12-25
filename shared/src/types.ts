import { z } from "zod";
import { isSimpleRing, normalizeRing } from "./placement";
import { isIsoDay } from "./time";

// ---------------------------------------------------------------------------
// Config (buildings.json)
// ---------------------------------------------------------------------------

export const FacingSchema = z.enum(["N", "NE", "E", "SE", "S", "SW", "W", "NW"]);
export type Facing = z.infer<typeof FacingSchema>;

/**
 * How to derive a unit's floor + horizontal position from its unit number.
 * `stacks` maps a stack (e.g. the trailing "14" of unit 2314) to a facade
 * facing and a fraction 0..1 along that facade. It can be filled incrementally
 * per building — everything degrades gracefully when data is missing.
 */
export const UnitMappingSchema = z.object({
  scheme: z.enum(["floor-prefix", "regex", "none"]).default("floor-prefix"),
  /** floor-prefix scheme: how many trailing digits form the stack. */
  stackDigits: z.number().int().min(1).max(3).default(2),
  /** regex scheme: pattern with named groups (?<floor>...) and optional (?<stack>...). */
  regex: z.string().optional(),
  /**
   * When floorplans ARE stacks (e.g. Stead 220's "Large Studio - Unit 01"),
   * a regex whose first capture group extracts the stack from the plan name.
   */
  stackFromPlanRegex: z.string().optional(),
  /** Added to the parsed floor (e.g. numbering starts above a podium). */
  floorOffset: z.number().int().default(0),
  /**
   * floor-prefix scheme: floors the building names with letters, as its unit
   * numbers write them before the stack digits (without leading zeros) → the
   * floor of the model they are, counted up like the others (floorOffset is
   * not added). Exhibit on Superior's mezzanine: { "4M": 5 }, for 04M01–04M04.
   * The building's own name is kept, for display.
   */
  namedFloors: z
    .record(
      z.string().regex(/^(?:[1-9]\d*)?[A-Z][A-Z0-9]*$/, {
        message: "a named floor is written in capitals, as in the unit numbers, without leading zeros (e.g. 4M, PH)",
      }),
      z.number().int().positive(),
    )
    .optional(),
  stacks: z
    .record(z.object({ facing: FacingSchema, u: z.number().min(0).max(1) }))
    .default({}),
  defaultFacing: FacingSchema.optional(),
});
export type UnitMapping = z.infer<typeof UnitMappingSchema>;

/** Metres east and north of (lon0, lat0): near enough over the few hundred metres of a lot. */
const metresFrom = (lon0: number, lat0: number, lon: number, lat: number): [number, number] => [
  (lon - lon0) * 111_320 * Math.cos((lat0 * Math.PI) / 180),
  (lat - lat0) * 110_574,
];

/** The area an outline of [lon, lat] pairs encloses, in square metres. */
function outlineAreaM2(ring: readonly (readonly [number, number])[]): number {
  const [lon0, lat0] = ring[0]!;
  const pts = ring.map(([lon, lat]) => metresFrom(lon0, lat0, lon, lat));
  let twice = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i]!;
    const [x2, y2] = pts[(i + 1) % pts.length]!;
    twice += x1 * y2 - x2 * y1;
  }
  return Math.abs(twice) / 2;
}

/**
 * Two corners of an outline nearer than this are one corner written twice: copied with other rounding, say. At the
 * seven decimals buildings.json is written to, one unit of the last decimal is 8.3 mm of longitude and 11.1 mm of
 * latitude here, so a corner copied two units off on a diagonal lies 2.8 cm from itself.
 */
const REPEAT_M = 0.03;
/** A distance between two corners in millimetres, rounded down, so a corner refused never reads as at the limit. */
const millimetres = (m: number): string => {
  const tenths = Math.floor(m * 1e4) / 10;
  return tenths < 0.1 ? "under 0.1 mm" : `${tenths.toFixed(1)} mm`;
};
/** Less than this is not a building: points repeated, or in a line. */
const MIN_OUTLINE_AREA_M2 = 10;
/** A drawn outline's corners lie this close to the building's own lat/lon. */
export const OUTLINE_REACH_M = 300;

export const BuildingGeometrySchema = z
  .object({
    floors: z.number().int().positive(),
    floorHeightM: z.number().positive().default(3.2),
    /** Extra height of lobby/retail podium below floor 1 residences. */
    groundFloorOffsetM: z.number().min(0).default(0),
    /** OSM way id whose footprint (from skyline.geojson) is this building. */
    osmWayId: z.number().int().optional(),
    /**
     * The tower's own outline, as [lon, lat] pairs. It is drawn, and the
     * apartments placed, on this outline instead of the OSM one. With
     * osmWayId too, the OSM outline is the whole lot the tower stands on (a
     * podium, a garage, a low wing): it is drawn as the tower's base, up to
     * baseHeightM, unless baseOutline is set and drawn in its place. Without
     * osmWayId, it is the building's only outline.
     */
    footprint: z.array(z.tuple([z.number(), z.number()])).min(3).optional(),
    /**
     * With footprint and osmWayId: how tall the base (baseOutline, else the
     * OSM outline) is drawn. Required then — OSM's own height for a lot outline is often the
     * tower's (1225 Old Town's lot is tagged 49 m), and a base drawn that
     * tall would hide the tower.
     */
    baseHeightM: z.number().positive().optional(),
    /**
     * With footprint, osmWayId and baseHeightM: the base's own outline, as
     * [lon, lat] pairs, when only part of the OSM lot is the base (a garage
     * podium beside the tower, under a pool deck). It is drawn in the lot's
     * place, so the rest of the lot (a driveway, a strip along the tower's
     * other faces) is left open. Without it, the whole lot is the base.
     */
    baseOutline: z.array(z.tuple([z.number(), z.number()])).min(3).optional(),
    /** Fallback box dimensions when neither osmWayId nor footprint exist. */
    fallbackWidthM: z.number().positive().default(35),
    fallbackDepthM: z.number().positive().default(25),
  })
  .superRefine((g, ctx) => {
    if (g.footprint && g.osmWayId !== undefined && g.baseHeightM === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["baseHeightM"],
        message: "a building with both footprint and osmWayId must say how tall its base is (baseHeightM)",
      });
    }
    if (g.baseHeightM !== undefined && !(g.footprint && g.osmWayId !== undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["baseHeightM"],
        message: "baseHeightM is the height of the OSM outline under a tower drawn on its own footprint: it needs both footprint and osmWayId",
      });
    }
    if (g.baseOutline && g.baseHeightM === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["baseOutline"],
        message: "baseOutline is drawn in place of the OSM lot under a tower drawn on its own footprint: it needs footprint, osmWayId and baseHeightM",
      });
    }
    const roof = g.groundFloorOffsetM + g.floors * g.floorHeightM;
    if (g.baseHeightM !== undefined && g.baseHeightM >= roof) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["baseHeightM"],
        message: `a base ${g.baseHeightM} m tall would stand as high as the tower's roof (${Math.round(roof * 10) / 10} m) and hide it`,
      });
    }
    for (const key of ["footprint", "baseOutline"] as const) {
      const ring = g[key];
      if (ring && outlineAreaM2(ring) < MIN_OUTLINE_AREA_M2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} encloses almost no area (under ${MIN_OUTLINE_AREA_M2} m²): its points repeat, or lie in a line`,
        });
      }
    }
  });
export type BuildingGeometry = z.infer<typeof BuildingGeometrySchema>;

export const BuildingConfigSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string(),
  address: z.string(),
  lat: z.number(),
  lon: z.number(),
  /** Leasing / availability page. */
  url: z.string().url(),
  /**
   * The listing site the tracker reads in place of the building's own
   * leasing site: its name as the dashboard says it ("Rentable") and the
   * page read. `url` stays the building's own leasing site. Absent for a
   * building read from its own site.
   */
  readFrom: z.object({ name: z.string().trim().min(1), url: z.string().url() }).optional(),
  /** Adapter registry key (scraper/src/adapters). */
  adapter: z.string(),
  adapterOptions: z.record(z.unknown()).optional(),
  /** Towers of one complex share a group (and one leasing source). */
  group: z.string().optional(),
  /** Display-only neighborhood tag (e.g. "Old Town"). */
  neighborhood: z.string().optional(),
  /**
   * Plain-language notes on what this building's leasing site does and does
   * not publish (shown under its table), so a "—" reads as "the site does
   * not say" rather than as a tracker gap. Audited facts, not marketing.
   * For a building read from a listing site (readFrom), they describe what
   * the listing site's page publishes.
   */
  dataNotes: z.array(z.string()).optional(),
  /**
   * What this building's leasing site publishes per apartment — audited
   * facts, kept next to dataNotes. The dashboard uses it to word an empty
   * cell: "the site does not publish this" (false) versus "not recorded in
   * this snapshot" (true, or not stated), and to say when the site itself
   * qualifies the rent it advertises (rentIsLowest). Never used to hide
   * anything. For a building read from a listing site (readFrom), it says
   * what the listing site's page publishes.
   */
  publishes: z
    .object({
      /** The lease length the advertised rent is quoted for. */
      leaseLength: z.boolean().optional(),
      /** A price for every lease length, per apartment. */
      leaseTable: z.boolean().optional(),
      /** A move-in date, or "available now", per apartment. */
      moveInDate: z.boolean().optional(),
      sqft: z.boolean().optional(),
      /**
       * The site calls the rent it advertises for each apartment the lowest
       * possible for it: the move-in date and the lease length change the
       * monthly cost, and it gives prices by lease length and move-in date
       * only in its application portal. The dashboard says so on the
       * building's card, in an apartment's row detail, in the lease-start
       * table (in its note, and in the title of each such rent), in the
       * building's table (in the title of each such rent and of the lease
       * length it is quoted for; a price from a lease table names the
       * advertised rent instead), and on a "Cheapest" tile such a rent wins
       * (on its "regular" line too); the phone alert says so after each such
       * rent (after a drop to a price from a lease table, it names the
       * advertised rent instead), and brief.json marks the building (and such
       * a drop, advertised: false). Set only with the site's sentence saying
       * so recorded below, for each run to hold the site to: the config is
       * refused otherwise.
       */
      rentIsLowest: z.boolean().optional(),
      /**
       * The sentences of the site's small print that speak of the lowest
       * possible rent, as a person last read them there: none, where it has
       * none. Each SightMap run reads the ones the site has (observed,
       * below), and where any of these is gone or another is new, the
       * building's page and the run's summary quote them, for a person to
       * check the site and bring this and rentIsLowest into line. Copied as
       * the warning quotes them (one a run cut short, past 2,000 characters,
       * may be copied as quoted, "…" and all, or in full); case, spacing,
       * figures, quotation marks and closing stops do not matter
       * (sameSentence in scraper/src/adapters/smallPrint.ts). Recorded only
       * for a building read through SightMap, the one feed whose small print
       * the tracker reads, at most 20, and each one sentence a run reads as
       * it is written: loading buildings.json refuses any other
       * (recordedSmallPrintProblems in scraper/src/observed.ts), as no run
       * would ever read it.
       */
      lowestPossibleSentences: z.array(z.string().trim().min(1)).optional(),
    })
    .optional(),
  geometry: BuildingGeometrySchema,
  unitMapping: UnitMappingSchema.optional(),
}).superRefine((b, ctx) => {
  // The dashboard repeats the site's claim to the lowest possible rent only where the site's sentence making it is
  // recorded, for each run to hold the site to: without one, nothing would say when the site stops making it.
  if (b.publishes?.rentIsLowest === true && (b.publishes.lowestPossibleSentences ?? []).length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["publishes", "rentIsLowest"],
      message:
        "publishes.rentIsLowest is set, but publishes.lowestPossibleSentences records no sentence of the site's saying so: record the sentence as its small print has it, so each run can check the site still says it",
    });
  }
  // An outline pasted as [lat, lon] pairs — the order most map tools copy —
  // is still in range as [lon, lat], and would put the tower thousands of
  // kilometres away. Every corner must lie near the building's address.
  // An outline that lies near it and has area must not touch or cross
  // itself either: corners out of order would draw a twisted tower and lose
  // its ground.
  for (const key of ["footprint", "baseOutline"] as const) {
    const ring = b.geometry[key];
    if (!ring) continue;
    const far = ring.findIndex(([lon, lat]) => Math.hypot(...metresFrom(b.lon, b.lat, lon, lat)) > OUTLINE_REACH_M);
    if (far >= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["geometry", key, far],
        message: `point ${far} of ${key} lies more than ${OUTLINE_REACH_M} m from the building's lat/lon; outlines are [lon, lat] pairs — is it written [lat, lon]?`,
      });
    } else if (outlineAreaM2(ring) >= MIN_OUTLINE_AREA_M2) {
      const metres = ring.map(([lon, lat]) => metresFrom(b.lon, b.lat, lon, lat));
      const apart = (i: number, j: number) => Math.hypot(metres[i]![0] - metres[j]![0], metres[i]![1] - metres[j]![1]);
      // A corner written twice in a row (the closing point twice, say), or twice under 3 cm apart (copied with other
      // rounding), is an edge of next to no length in a direction of its own, which throws the floor band and the
      // parapet drawn round the outline off by up to a metre: the repeat is named. The closing point is the first
      // written again exactly.
      const repeat = metres.findIndex((_, i) => i > 0 && apart(i, i - 1) < REPEAT_M);
      const last = metres.length - 1;
      if (repeat > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["geometry", key, repeat],
          message: `point ${repeat} of ${key} repeats point ${repeat - 1}${apart(repeat, repeat - 1) > 0 ? ` (${millimetres(apart(repeat, repeat - 1))} from it)` : ""}: write each corner once (the first may be written again at the end)`,
        });
      } else if (last > 0 && apart(last, 0) > 0 && apart(last, 0) < REPEAT_M) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["geometry", key, last],
          message: `the last point of ${key} lies ${millimetres(apart(last, 0))} from the first: to close the outline, write the first point again exactly, or leave it out`,
        });
      } else if (!isSimpleRing(normalizeRing(metres))) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["geometry", key],
          message: `${key} touches or crosses itself: its corners must go round the outline once, in order, none on another edge`,
        });
      }
    }
  }
});
export type BuildingConfig = z.infer<typeof BuildingConfigSchema>;

export const BuildingsConfigSchema = z.object({
  schemaVersion: z.literal(1),
  /** Bed counts the user actually shops for — the UI leads with these. */
  focus: z
    .object({
      beds: z.array(z.number().int().min(0).max(6)).min(1),
      /**
       * The lease length the owner compares prices at (default 12). View-time
       * only: where a site publishes a lease-term price table the UI can show
       * this term's price next to the advertised one. It never filters,
       * drops or re-prices anything at scrape time.
       */
      compareLeaseTermMonths: z.number().int().positive().optional(),
      /**
       * The day the owner's lease is to start, YYYY-MM-DD. View-time only:
       * the dashboard says how far each listing's move-in day is from it and
       * when listings for that day should appear, and the price alert marks
       * a listing near it. It never filters, drops or re-prices anything.
       */
      leaseStart: z
        .string()
        .refine(isIsoDay, { message: "focus.leaseStart must be a calendar day written YYYY-MM-DD" })
        .optional(),
    })
    .optional(),
  skyline: z
    .object({
      /** Radius around each building cluster to include in the skyline. */
      clusterRadiusM: z.number().positive().default(800),
      /** Within this distance of a tracked building keep even short buildings. */
      nearRadiusM: z.number().positive().default(250),
      minHeightNearM: z.number().min(0).default(4),
      minHeightFarM: z.number().min(0).default(20),
    })
    .default({}),
  buildings: z.array(BuildingConfigSchema).min(1),
});
export type BuildingsConfig = z.infer<typeof BuildingsConfigSchema>;

// ---------------------------------------------------------------------------
// Scrape output (data/snapshots/*.json)
// ---------------------------------------------------------------------------

/** One row of a unit's lease-term price table: N-month lease → monthly rent. */
export const LeaseTermPriceSchema = z.object({
  months: z.number().int().positive(),
  price: z.number().positive(),
});
export type LeaseTermPrice = z.infer<typeof LeaseTermPriceSchema>;

export const UnitListingSchema = z.object({
  /** null when the site only lists floorplans with "starting at" prices. */
  unitNumber: z.string().nullable(),
  floorplanName: z.string(),
  /** 0 = studio */
  beds: z.number().int().min(0),
  /**
   * The site's own name for the unit type when it says more than the bed
   * count does: "Jr. 2 Bed", "1 Bed + Flex", "Convertible", "JR 1 Bedroom".
   * `beds` stays a plain number so filters and history keep working; this
   * keeps a junior 2-bed from passing for a full one.
   */
  planType: z.string().optional(),
  baths: z.number().nullable(),
  /** Interior living area. Outdoor (terrace) area goes in outdoorSqft. */
  sqft: z.number().nullable(),
  outdoorSqft: z.number().nonnegative().optional(),
  /**
   * Monthly USD BASE RENT — the rent the leasing site itself advertises for
   * this unit (so it can be checked against the website at a glance). When
   * the site ties that price to a lease length, leaseTermMonths says which.
   */
  price: z.number().positive(),
  /** Top of the site's advertised range, when it prints one. */
  priceMax: z.number().positive().optional(),
  /**
   * The source printed this rent as a starting price ("$2,139+"): the rent
   * for a given move-in date and lease length can be higher. Set only where
   * the source prints the rent so, never worked out. A record of what was
   * printed: the "+" a rent is shown with goes by the building (rentPlus in
   * ./source.ts), not by this.
   */
  priceFrom: z.literal(true).optional(),
  /**
   * Mandatory monthly charges on top of base rent, when the site publishes
   * them (1225 Old Town: a $100–$230 utility bundle — the site headlines
   * rent + this). Usage-based and third-party costs are not included.
   */
  monthlyFees: z.object({ min: z.number().nonnegative(), max: z.number().nonnegative() }).optional(),
  /**
   * Required monthly charges that are not in `monthlyFees`, in the site's
   * own words: given without an amount ("Utility Billing Bundle: Varies"),
   * or with one that cannot be added to one apartment's rent ("$12.00 (per
   * leaseholder)", a charge for one kind of suite). They are owed on top of
   * `price` and of `monthlyFees`, so a rent shown without them is not the
   * whole monthly bill.
   */
  monthlyFeesUnpriced: z.array(z.string()).optional(),
  /** Lease term (months) the advertised `price` applies to, when the site says. */
  leaseTermMonths: z.number().int().positive().nullable().optional(),
  /**
   * Every lease length the site offers for this unit and what each costs,
   * quoted for the unit's earliest move-in date (`availableDate`). Present
   * only where the site publishes it; sorted by months ascending.
   */
  leaseTerms: z.array(LeaseTermPriceSchema).optional(),
  /**
   * Earliest move-in day, YYYY-MM-DD (Chicago calendar). For a unit that can
   * be moved into today this is the scrape day and `availableNow` is true
   * (snapshots before 2026-11-15 have no flag, and The Leo's carried the
   * vacancy date here — `isAvailableNow` handles both). null = the site
   * gives no date.
   */
  availableDate: z.string().nullable(),
  /** The site says the unit can be moved into now (vs. on a future date). */
  availableNow: z.boolean().optional(),
  /** Day the unit became vacant, when the site says (a now-available unit). */
  vacantSince: z.string().optional(),
  /** Concession text, e.g. "1 month free on 13-month leases". */
  specials: z.string().optional(),
  /** Deep link to this unit on the leasing site, when there is one. */
  url: z.string().optional(),
  /**
   * When the SITE says it last edited this listing (ISO timestamp). Only
   * hand-maintained catalogues expose it (Stead 220); an old value means the
   * price is a stale "starting from" figure, however fresh our scrape is.
   */
  sourceUpdatedAt: z.string().optional(),
});
export type UnitListing = z.infer<typeof UnitListingSchema>;

/**
 * Something the site lists that cannot be compared as a regular unit: it has
 * no price ("Contact for Pricing", waitlist plans) or the site publishes no
 * bed count for it (townhome / penthouse plans). Recorded so the dashboard
 * can still show that it exists — the tracker must never look emptier than
 * the leasing site.
 */
export const AlsoListedSchema = z.object({
  unitNumber: z.string().nullable(),
  floorplanName: z.string(),
  /** null when the site does not say. */
  beds: z.number().int().min(0).nullable(),
  baths: z.number().nullable().optional(),
  sqft: z.number().nullable().optional(),
  outdoorSqft: z.number().nonnegative().optional(),
  /** Present when the site does print a price (the row is here for another reason). */
  price: z.number().positive().optional(),
  priceMax: z.number().positive().optional(),
  availableDate: z.string().nullable().optional(),
  availableNow: z.boolean().optional(),
  /** Why it is not a regular listing, in the site's words where possible. */
  note: z.string(),
  url: z.string().optional(),
});
export type AlsoListed = z.infer<typeof AlsoListedSchema>;

/**
 * HISTORICAL ONLY (8 Sep – 14 Nov 2026): a unit the scraper saw but dropped
 * because of the since-removed lease-term cap. Nothing writes this any more —
 * every unit a site lists is recorded — but old snapshots carry it, so the
 * schema must keep parsing it.
 */
export const OmittedListingSchema = z.object({
  unitNumber: z.string().nullable(),
  floorplanName: z.string(),
  beds: z.number().int().min(0),
  baths: z.number().nullable().optional(),
  sqft: z.number().nullable().optional(),
  advertisedPrice: z.number().positive(),
  leaseTermMonths: z.number().int().positive(),
  reason: z.literal("over-cap").default("over-cap"),
});
export type OmittedListing = z.infer<typeof OmittedListingSchema>;

export const BuildingSnapshotSchema = z.object({
  buildingId: z.string(),
  status: z.enum(["ok", "error"]),
  error: z.string().optional(),
  /**
   * With status "error": the site answered with its bot protection (a
   * challenge / "access denied" page) rather than failing or changing, or
   * its robots.txt asks programs not to read the page. Such a refusal is
   * recorded and left alone — never retried in the same run.
   */
  blocked: z.boolean().optional(),
  /**
   * With status "error": this run did not ask the source at all, and why.
   * Its reader had stopped, after a refusal ("refused") or after five
   * readings in a row that failed ("failing"), and waits for a person; or it
   * had already asked that day ("asked-today"); or the record of its earlier
   * readings could not be read ("history-unreadable"). `since` is the
   * timestamp of the run that settles it: the refusal, the fifth failure in
   * a row, or the earlier ask of the same day (none for
   * "history-unreadable"). The runner's policy for a reader that asks once:
   * Adapter.asksOnce in scraper/src/adapters/types.ts.
   *
   * Never with `blocked`. `blocked` keeps its one meaning, "the source
   * answered no in this run", and the scheduler relies on it
   * (.github/scripts/refresh-due.mjs): a refresh in which a site refused
   * counts as the day's, while one that read no building and was refused by
   * none is tried again. A record of not asking must not make a day on which
   * nothing could be read pass for the first kind.
   */
  notAsked: z
    .object({
      why: z.enum(["refused", "failing", "asked-today", "history-unreadable"]),
      since: z.string().optional(),
    })
    .optional(),
  /**
   * This record was read from recorded pages (a --fixtures run): no source
   * was asked, whatever `status` and `blocked` say. Written only for a
   * building whose reader asks once (Adapter.asksOnce in
   * scraper/src/adapters/types.ts), whose asks are counted from its records:
   * the rules that count them pass such a record over, so a run on recorded
   * pages neither lifts a stop, nor counts as the day's reading, nor as a
   * reading that failed. Every other building's record is as it always was.
   */
  offline: z.literal(true).optional(),
  /**
   * The instant this run's reading of the source was over, where the
   * building's reader asks once and the run asked: what the day's one
   * reading is counted from. The snapshot's `timestamp` is the time its run
   * started, and a run takes minutes to reach each building, so the two can
   * lie on either side of midnight. Never with `notAsked` or `offline`:
   * such a run asked nothing.
   */
  askedAt: z.string().optional(),
  source: z.object({
    adapter: z.string(),
    /**
     * The page the data was read from: the first URL the adapter requested
     * or, for a building read from a listing site (BuildingConfig.readFrom),
     * that listing page in every record, whatever came of the run (its
     * reader asks for the site's robots.txt first, and a run that did not
     * ask requested nothing: `requests: 0` is valid). Snapshots before
     * 2026-11-15 carry the building's home page here.
     */
    fetchedUrl: z.string(),
    /**
     * How many requests the scrape made to the site. For a building read
     * from a listing site the count is written where it is 0 as well: where
     * the run did not ask (notAsked), and where the reading failed before
     * its first request. For any other building it is left out where nothing
     * was requested.
     */
    requests: z.number().int().nonnegative().optional(),
  }),
  units: z.array(UnitListingSchema),
  /** Historical only — see OmittedListingSchema. */
  omitted: z.array(OmittedListingSchema).optional(),
  /** Listed on the site but not comparable (no price / no bed count). */
  alsoListed: z.array(AlsoListedSchema).optional(),
  /** Building-wide notices the site prints (specials, concessions). */
  notices: z.array(z.string()).optional(),
  /**
   * What this run could NOT read although the scrape as a whole succeeded —
   * an optional page that refused the request, say — in plain words. Shown
   * on the building's page, so a detail that is missing because it could not
   * be read is not mistaken for one the building withdrew.
   */
  gaps: z.array(z.string()).optional(),
  /**
   * What the site, as read this run, has of what buildings.json records
   * under `publishes`: today, a SightMap feed's small print on the lowest
   * possible rent (publishes.lowestPossibleSentences). Absent where the run
   * read none. Not a verdict: the dashboard words those facts from
   * buildings.json, and where the latest reading and the config differ, the
   * building's page warns and the run's summary lists it. That is worked
   * out against the config whenever it is shown (siteDisagreements in
   * scraper/src/observed.ts), so the warning goes once the two agree,
   * whichever is brought into line.
   */
  observed: z
    .object({
      /**
       * The sentences of the site's small print that speak of the lowest
       * possible rent, as plain words (readSmallPrint in
       * scraper/src/adapters/smallPrint.ts): none, where it has none. Each
       * whole, up to 2,000 characters.
       */
      lowestPossibleSentences: z.array(z.string()).optional(),
      /**
       * Which of those the run cut short, by their place in
       * lowestPossibleSentences: a sentence longer than 2,000 characters is
       * read to there, cut at a word. Absent where it cut none, as it
       * mostly does. One cut short matches one that starts with its words
       * (sameSentence), and a warning quotes it with "…" after it.
       */
      cutSentences: z.array(z.number().int().nonnegative()).optional(),
    })
    .optional(),
});
export type BuildingSnapshot = z.infer<typeof BuildingSnapshotSchema>;
/** Why a run did not ask a building's source (BuildingSnapshot.notAsked). */
export type NotAskedWhy = NonNullable<BuildingSnapshot["notAsked"]>["why"];

export const SnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  /** ISO 8601 UTC */
  timestamp: z.string(),
  buildings: z.array(BuildingSnapshotSchema),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;

// ---------------------------------------------------------------------------
// Compiled frontend data (generated by build-data, never committed)
// ---------------------------------------------------------------------------

export interface PricePoint {
  t: string;
  price: number;
  /** Lease term (months) that price was quoted for, when the site said. */
  term?: number;
}

export interface FloorplanPoint {
  t: string;
  minPrice: number;
  avgPrice: number;
  count: number;
  /** Lease term (months) the cheapest unit's price was quoted for, when known. */
  term?: number;
}

/**
 * A point in a building's history where what the stored prices MEAN changed
 * (not the prices themselves), so a step in a chart line at that point is
 * not a price move. Drawn as a marked line in the price-history chart.
 */
export interface MethodChange {
  t: string;
  note: string;
  /**
   * Set when the method switched back and forth for a while (runs of the old
   * and the new scraper alternating): the stretch runs from `t` to here, and
   * the note says which method applies after it.
   */
  until?: string;
}

export interface PriceChange {
  /**
   * Display identity: real unit number, or the floorplan name for stack /
   * starting-at listings that have no unit number (Stead 220).
   */
  unitNumber: string;
  floorplanName: string;
  from: number;
  to: number;
  beds: number;
  /**
   * Lease terms the two prices were quoted for, when known. A change is
   * like-for-like when they match (or the site gives no term at all).
   */
  fromTerm?: number;
  toTerm?: number;
  /**
   * Set when `to` is not the rent the site advertises for the apartment but
   * its lease table's price for `toTerm`, compared like for like with an
   * earlier quote at that length (comparePrices, case 3). What a site says
   * of its advertised rent (publishes.rentIsLowest) is not said of it.
   */
  toAdvertised?: false;
  /**
   * Set when `from` and `to` are not like for like, so this is NOT a real
   * price move and must never be alerted on:
   *   "lease-term" — the site headlines a different lease length now and no
   *                  same-length comparison was possible;
   *   "price-form" — one run printed a rent range, the other a single price
   *                  (Old Town Park alternates between two pricing states).
   */
  notComparable?: "lease-term" | "price-form";
  /**
   * Set when `from` is not the previous run's price but an earlier one: the
   * unit was printed in the other form (rent range vs single price) in
   * between, and this is the last run that printed it in today's form.
   */
  since?: string;
  /**
   * When the site itself says the new price was set (Stead 220's per-plan
   * edit timestamp). Its page trails its price edits by days, so this — not
   * the day the tracker first saw it — is when the price really changed.
   */
  sourceUpdatedAt?: string;
}

/** A unit whose earliest move-in day changed between two runs. */
export interface DateChange {
  unitNumber: string;
  floorplanName: string;
  beds: number;
  from: string | null;
  to: string | null;
}

export interface SnapshotDelta {
  from: string | null;
  to: string;
  newUnits: UnitListing[];
  removedUnits: UnitListing[];
  priceChanges: PriceChange[];
  /** Move-in date moves (future ↔ future, or future → now). Additive. */
  dateChanges?: DateChange[];
  /**
   * Listing keys of the `newUnits` that were listed in some earlier run and
   * came back — re-listings, not first appearances. Additive.
   */
  relistedKeys?: string[];
  /**
   * `newUnits` that were already on the site at the previous run, only
   * without a price ("Contact for Pricing", a waitlist): they have a price
   * now. `lastPrice` / `lastPricedAt` say what they last cost, when known.
   */
  pricedAgain?: { key: string; lastPrice?: number; lastPricedAt?: string }[];
  /**
   * Rows that appeared on the site without a price or bed count since the
   * previous run. Only reported between two runs that both record such rows.
   */
  newAlsoListed?: AlsoListed[];
  /** Rows listed without a price at the previous run that have left the site. */
  removedAlsoListed?: AlsoListed[];
  /**
   * Focus slice only: listings present in both runs that moved into or out
   * of the sizes being shopped for because their bed count was reclassified
   * (they are in `newUnits` / `removedUnits` of the slice).
   */
  reclassifiedKeys?: string[];
}

/** Calendar-day, focus-bed slice of a delta — weekday-brief input. */
export interface FocusDelta extends SnapshotDelta {
  chicagoFrom: string | null;
  chicagoTo: string;
  focusBeds: number[];
}

export interface BriefListing {
  label: string;
  unitNumber: string | null;
  floorplanName: string;
  beds: number;
  /** The site's unit-type label when it differs from the bed count ("Jr. 2 Bed"). */
  planType?: string;
  /** Advertised base rent. */
  price: number;
  priceMax?: number;
  /** Mandatory monthly charges on top of base rent, when published. */
  monthlyFees?: { min: number; max: number };
  /** Required monthly charges that are not in `monthlyFees` ("Utility Billing Bundle: Varies"). */
  monthlyFeesUnpriced?: string[];
  availableDate: string | null;
  availableNow?: boolean;
  vacantSince?: string;
  leaseTermMonths?: number | null;
  leaseTerms?: LeaseTermPrice[];
  sqft?: number | null;
  url?: string;
  /**
   * In `new`: the unit was listed before, left, and is back — a re-listing,
   * not a first appearance. `firstSeen` is when it was first ever listed.
   */
  relisted?: boolean;
  firstSeen?: string;
}

export interface BriefDrop {
  label: string;
  unitNumber: string | null;
  floorplanName: string;
  beds: number;
  from: number;
  to: number;
  /** Lease term both prices are quoted for, when known. */
  leaseTermMonths?: number;
  /**
   * Set where `to` is not the rent the site advertises for the apartment
   * (which `listings` has) but its lease table's price for
   * `leaseTermMonths`, compared like for like with an earlier quote at that
   * length. Where the building is marked `rentIsLowest`, the site's claim is
   * made of the advertised rent, not of this price.
   */
  advertised?: false;
  /** Set when `from` is an earlier run's price, not the prior day's (see PriceChange.since). */
  since?: string;
  /**
   * Every unit of the building moved by the same ratio at once: almost
   * certainly a concession netted into the advertised rents, not a cut in
   * base rent (the building's `warnings` say more).
   */
  concessionLikely?: boolean;
}

export interface BriefOmitted {
  label: string;
  unitNumber: string | null;
  floorplanName: string;
  beds: number;
  advertisedPrice: number;
  leaseTermMonths: number;
  reason: "over-cap";
}

export interface WeekdayBriefBuilding {
  id: string;
  name: string;
  status: "ok" | "error" | "missing";
  error?: string;
  from: string | null;
  to: string | null;
  chicagoFrom: string | null;
  chicagoTo: string | null;
  focusAvailable: number;
  new: BriefListing[];
  removed: BriefListing[];
  drops: BriefDrop[];
  omitted: BriefOmitted[];
  warnings: DataWarning[];
  /**
   * Every focus-bed listing currently on the market, with its move-in date,
   * advertised lease term and (where published) lease-term price table — so a
   * reader of brief.json needs nothing else. Additive.
   */
  listings?: BriefListing[];
  /** Timestamp of the scrape `listings` came from (last good one on error). */
  listingsAsOf?: string | null;
  /** Focus-bed units whose earliest move-in day moved since the prior day. */
  dateChanges?: DateChange[];
  /** Listed on the site but not comparable (no price / no bed count). */
  alsoListed?: AlsoListedCompiled[];
  /** Building-wide notices the site prints (specials). */
  notices?: string[];
  /**
   * What the latest ok scrape could not read (a page that refused the
   * tracker): a notice or a date missing for that reason was not withdrawn.
   */
  gaps?: string[];
  /** With status "error": the site refused the tracker (see BuildingSnapshot.blocked). */
  blocked?: boolean;
  /** Rows that appeared on the site without a price or bed count since the prior day. */
  newUnpriced?: AlsoListedCompiled[];
  /**
   * The newest run did not scrape this building (a single-building refresh):
   * its listings are from `listingsAsOf`, and nothing is reported as new,
   * removed or dropped today.
   */
  stale?: boolean;
  /**
   * The site calls the rent it advertises for each apartment (a listing's
   * `price`) the lowest possible for it (publishes.rentIsLowest): the rent
   * for a given move-in date and lease length, the one listed included, can
   * be higher. It says so of no price from a lease table, nor of a drop
   * marked `advertised: false`. Additive.
   */
  rentIsLowest?: true;
}

export interface WeekdayBrief {
  schemaVersion: 1;
  timezone: "America/Chicago";
  generated: string;
  focusBeds: number[];
  chicagoFrom: string | null;
  chicagoTo: string | null;
  summary: {
    drops: number;
    newListings: number;
    removed: number;
    scrapeErrors: number;
    /** Historical; always 0 since the lease-term cap was removed. */
    omittedOverCap: number;
    /** Focus-bed listings on the market across all buildings. */
    focusAvailable?: number;
    /** …of which can be moved into now. */
    availableNow?: number;
    moveInDateChanges?: number;
  };
  buildings: WeekdayBriefBuilding[];
}

export interface DataWarning {
  code:
    | "scrape-error"
    | "empty-run"
    | "price-jump"
    | "count-drop"
    | "partial-data"
    /** Every unit moved by the same ratio at once — a concession, not base rent. */
    | "uniform-reprice"
    /** The site, as last read (BuildingSnapshot.observed), disagrees with what buildings.json records about it now. */
    | "config-mismatch";
  message: string;
}

/**
 * How long before its move-in day a building puts an apartment on the
 * market, as far as the tracker has seen it happen (build-time, from every
 * run; see shared/src/leaseStart.ts).
 */
export interface ListingLead {
  /**
   * For each apartment the tracker saw being listed with its move-in day
   * still ahead: how many days ahead that day was. Ascending.
   */
  days: number[];
  /** Apartments the tracker saw being listed when they could already be moved into. */
  listedWhenFree: number;
  /** The Chicago days on which the first and the last of the apartments in `days` were seen being listed; null while there is none. */
  first: string | null;
  last: string | null;
}

/**
 * An also-listed row as the dashboard gets it: plus, when the tracker has
 * seen the same plan / unit with a price before, what that price was and
 * when it was last on the site (build-time, never stored in snapshots).
 */
export type AlsoListedCompiled = AlsoListed & {
  lastPrice?: number;
  lastPricedAt?: string;
};

/**
 * Why the day a listing was first seen is only the earliest day the tracker
 * could have seen it: the run that first listed it was the building's first
 * good run ("first-reading"), the first read another way than the good run
 * before it ("read-another-way": an apartment could be inside a floor plan's
 * row then), or the first after days in which the building was not read
 * ("unread-gap", UNREAD_GAP_DAYS in shared/src/leaseStart.ts).
 */
export type FirstSeenBound = "first-reading" | "read-another-way" | "unread-gap";

/** When the tracker first saw a unit listed, and what it has seen of it since (BuildingHistory.perUnitMeta). */
export interface UnitFirstSeen {
  /** The first run that listed it in any form: with a price, left out by the old lease cap, or without a price. */
  firstSeen: string;
  /** The first price it was listed at, and the lease length that price was for, when the site said — "since first listed" is compared like for like. */
  firstPrice: number;
  firstTerm?: number;
  /**
   * When it was first listed with that price, when it was listed before
   * without a price or a bed count (from `firstSeen`, in `alsoListed`). Additive.
   */
  firstPricedAt?: string;
  /** Why `firstSeen` is only the earliest day the tracker could have seen it. Absent when the tracker watched it appear. Additive. */
  bound?: FirstSeenBound;
  /** With `bound` "unread-gap": the building's good run before the days it was not read. Additive. */
  readBefore?: string;
  /**
   * Its last time off the site: the first run, read the way the last one
   * that listed it was, that did not list it, and the run it was listed
   * again. `times` counts every such time. Additive.
   */
  away?: { from: string; back: string; times: number };
}

export interface BuildingHistory {
  buildingId: string;
  latest: { timestamp: string; units: UnitListing[] } | null;
  delta: SnapshotDelta | null;
  /** unitNumber → price series */
  perUnit: Record<string, PricePoint[]>;
  /** floorplanName → aggregate series */
  perFloorplan: Record<string, FloorplanPoint[]>;
  /**
   * unitNumber → when the tracker first saw the unit listed, and at what
   * price — see UnitFirstSeen. Floorplan / stack listings without a unit
   * number are keyed by their listing key ("fp:<beds>:<floorplanName>").
   */
  perUnitMeta: Record<string, UnitFirstSeen>;
  /** Data-sanity alarms for the latest state of this building. */
  warnings: DataWarning[];
  /** Timestamps of every snapshot run that included this building (ok only). */
  runs: string[];
  /** Most recent scrape attempt, including failures. Null if never scraped. */
  lastAttempt: {
    timestamp: string;
    status: "ok" | "error";
    error?: string;
    /** The site refused the tracker (see BuildingSnapshot.blocked). */
    blocked?: boolean;
    /** How many scrape attempts in a row have failed, this one included. */
    failedRuns?: number;
    /**
     * The building's reader has stopped asking its source, since the run of
     * that timestamp: the run its source refused it in ("refused"), or the
     * fifth in a row of readings that failed ("failing"). It asks again only
     * when a person names the building in a refresh (see
     * BuildingSnapshot.notAsked).
     */
    stopped?: { since: string; why: "refused" | "failing" };
  } | null;
  /**
   * Calendar-day diff on focus.beds (Chicago timezone). Additive field for
   * the weekday Grok brief; `delta` remains last-two-ok-runs unfiltered.
   */
  focusDelta: FocusDelta | null;
  /** Historical: over-cap units skipped on the latest ok scrape. Empty since the cap was removed. */
  omitted: OmittedListing[];
  /** Listed but not comparable on the latest ok scrape (no price / no bed count). */
  alsoListed: AlsoListedCompiled[];
  /** Building-wide notices (specials) from the latest ok scrape. */
  notices: string[];
  /** What the latest ok scrape could not read (see BuildingSnapshot.gaps). Absent when nothing. */
  gaps?: string[];
  /** Where the meaning of the stored prices changed — see MethodChange. */
  methodChanges?: MethodChange[];
  /**
   * The first run of the unbroken stretch read the way the latest run was
   * (sameReader in shared/src/delta.ts). Absent when every run was read
   * that way. Before it the site was read another way: an apartment listed
   * now may have been part of a floor plan's row then. Additive.
   */
  readSince?: string;
  /** How far ahead of its move-in day this building lists an apartment — see ListingLead. Additive. */
  listingLead?: ListingLead;
}

/** Shape of the compiled config.json (buildings.json + build-time health). */
export type CompiledConfig = BuildingsConfig & {
  health?: {
    /**
     * When this copy of the site's data was built. After a deployment the
     * live copy has to carry this stamp, or a later one
     * (scraper/src/verify-live.ts).
     */
    generated: string;
    /** buildingId → warning count for dashboard badges. */
    buildings: Record<string, number>;
    /** How many snapshot files were compiled. */
    snapshots?: number;
    /** The time of the newest snapshot compiled: the data this copy was built from. */
    latestSnapshot?: string;
    /** Snapshot files that failed schema validation and were left out. */
    skippedSnapshots?: string[];
  };
};

// ---------------------------------------------------------------------------
// Skyline (data/skyline.geojson) — coordinates are LOCAL METERS around
// meta.origin, NOT lon/lat. Internal format; do not feed to GIS tools.
// ---------------------------------------------------------------------------

export interface SkylineFeatureProperties {
  osmId: number;
  height: number;
  minHeight: number;
  levels?: number;
  name?: string;
  /** Set when this footprint is one of the tracked buildings. */
  trackedId?: string;
}

export interface SkylineFeature {
  type: "Feature";
  properties: SkylineFeatureProperties;
  geometry: {
    type: "Polygon";
    /** [x east, y north] in meters relative to meta.origin. */
    coordinates: [number, number][][];
  };
}

/** v2: flat ground areas — water bodies and parks (local meters). */
export interface SkylineAreaFeature {
  type: "Feature";
  properties: { kind: "water" | "park"; name?: string };
  geometry: { type: "Polygon"; coordinates: [number, number][][] };
}

/** v2: streets and rail lines (local meters). */
export interface SkylineLineFeature {
  type: "Feature";
  properties: { kind: "road" | "rail"; class: string; name?: string };
  geometry: { type: "LineString"; coordinates: [number, number][] };
}

/** v2: transit stations (local meters). */
export interface SkylinePointFeature {
  type: "Feature";
  properties: { kind: "station"; name?: string; station?: string };
  geometry: { type: "Point"; coordinates: [number, number] };
}

export type AnySkylineFeature =
  | SkylineFeature
  | SkylineAreaFeature
  | SkylineLineFeature
  | SkylinePointFeature;

export function isBuildingFeature(f: AnySkylineFeature): f is SkylineFeature {
  // Water/park areas are Polygons too — buildings are the ones with a height.
  return f.geometry.type === "Polygon" && "height" in f.properties;
}

export function isAreaFeature(f: AnySkylineFeature): f is SkylineAreaFeature {
  return f.geometry.type === "Polygon" && !("height" in f.properties);
}

export function isLineFeature(f: AnySkylineFeature): f is SkylineLineFeature {
  return f.geometry.type === "LineString";
}

export function isStationFeature(f: AnySkylineFeature): f is SkylinePointFeature {
  return f.geometry.type === "Point";
}

export interface SkylineCollection {
  type: "FeatureCollection";
  meta: {
    origin: { lat: number; lon: number };
    generated: string;
    bboxes: [number, number, number, number][]; // [s, w, n, e] in lon/lat
    /** Absent = v1 (buildings only). 2 = adds roads/rail/stations. */
    schemaVersion?: 2;
  };
  features: AnySkylineFeature[];
}

// ---------------------------------------------------------------------------
// Unit map (data/unitmaps/<id>.json): where each apartment is, read from the
// building's own floor map on SightMap (scraper/src/unitmap.ts), which draws
// every apartment, listed or not. Coordinates are WGS84 lon/lat, so the file
// does not depend on the skyline's origin: the web projects them with
// makeProjector(skyline.meta.origin). Read back with readUnitMap (unitMap.ts).
// ---------------------------------------------------------------------------

export interface UnitPositionEntry {
  /**
   * The middle of the outer wall the apartment's windows are on, facing
   * `facing`. Its outer walls are the stretches of its outline that nothing
   * else on its floor lies beyond; the one taken is its longest, not
   * counting any stretch the floors above stand over (a garage, ramp or
   * core beyond it; such a wall is taken only when the apartment has no
   * other), and of two about as long, the one on the building's edge
   * (scraper/src/unitmap.ts). With no outer wall on the map, the middle of
   * the apartment.
   */
  lon: number;
  lat: number;
  /** Which way that wall faces. Absent when the map gives the apartment no outer wall. */
  facing?: Facing;
  /**
   * The floor it is on, counted as the tracker's tower model counts them
   * (floor N spans groundFloorOffsetM + (N − 1) · floorHeightM upward): the
   * map's lowest numbered floor plus the storeys above it.
   */
  floor: number;
  /** The building's own name for that floor, where it is not the number (Exhibit's "4M"). */
  floorLabel?: string;
}

export interface UnitMapSidecar {
  schemaVersion: 2;
  buildingId: string;
  source: { sightmapId: string; geojsonUrl: string; capturedAt: string };
  /** How the map's labels were matched to the apartment numbers the feed lists. */
  check: {
    /** "as on the map", or "zero-padded to N digits" (The Sinclair's map says "213" for the feed's "0213"). */
    labels: string;
    /**
     * Set when no listed apartment showed which of two spellings the feed
     * uses for some of the map's labels — The Sinclair, on a day it lists
     * nothing below floor 10 — saying how many, and where the spelling used
     * came from: the previous map, else the length of every listed number.
     */
    undecided?: string;
    /** Listed apartments found on the map, every one under the number the feed gives it. */
    listedOnMap: number;
    /** Listed apartments the map does not draw. */
    listedNotOnMap: string[];
  };
  /** Apartment number, as the building's feed writes it → where it is. Every apartment on the map. */
  units: Record<string, UnitPositionEntry>;
}

import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDays } from "../../shared/src/time";
import type { Snapshot, UnitListing } from "../../shared/src/types";
import { buildAlerts, loadSnapshots, plain } from "../src/alerts";

// Uses the REAL repo config (focus.beds = [0, 2]) with injected snapshots.
const ROOT = join(import.meta.dirname, "..", "..");

function unit(unitNumber: string | null, beds: number, price: number, plan = "X"): UnitListing {
  return {
    unitNumber,
    floorplanName: plan,
    beds,
    baths: 1,
    sqft: 600,
    price,
    availableDate: null,
  };
}

function snap(
  timestamp: string,
  units: UnitListing[],
  status: "ok" | "error" = "ok",
  buildingId = "stead-220",
  /** How the run was read (`source.adapter`). Two runs read by different readers are not compared. */
  adapter = "stead220",
): Snapshot {
  return {
    schemaVersion: 1,
    timestamp,
    buildings: [
      {
        buildingId,
        status,
        ...(status === "error" ? { error: "boom" } : {}),
        source: { adapter, fetchedUrl: "https://stead220.com/" },
        units,
      },
    ],
  };
}

describe("buildAlerts", () => {
  it("reports focus-bed drops and new listings, skips 1BRs", () => {
    const prev = snap("2026-08-01T12:00:00Z", [
      unit("101", 0, 2400),
      unit("202", 1, 3300), // 1BR — out of focus
      unit("303", 2, 4600),
    ]);
    const curr = snap("2026-08-08T12:00:00Z", [
      unit("101", 0, 2300), // studio drop ✓
      unit("202", 1, 3000), // 1BR drop — ignored
      unit("303", 2, 4600),
      unit("404", 2, 4400), // new 2BR ✓
    ]);
    const r = buildAlerts(ROOT, [prev, curr]);
    expect(r.drops).toBe(1);
    expect(r.newUnits).toBe(1);
    expect(r.markdown).toContain("#101");
    expect(r.markdown).toContain("$2,300");
    expect(r.markdown).toContain("#404");
    expect(r.markdown).not.toContain("#202");
    expect(r.title).toContain("1 drop");
  });

  it("alerts on Stead floorplan/stack price drops", () => {
    const prev = snap("2026-09-07T18:00:00Z", [
      unit(null, 0, 2400, "Large Studio - Unit 08"),
    ]);
    const curr = snap("2026-09-08T18:00:00Z", [
      unit(null, 0, 2200, "Large Studio - Unit 08"),
    ]);
    const r = buildAlerts(ROOT, [prev, curr]);
    expect(r.drops).toBe(1);
    expect(r.markdown).toContain("Large Studio - Unit 08");
    expect(r.markdown).toContain("$2,200");
  });

  it("diffs the last two successful scrapes, skipping an error in between", () => {
    const a = snap("2026-09-06T18:00:00Z", [unit("101", 0, 2400)]);
    const fail = snap("2026-09-07T18:00:00Z", [], "error");
    const b = snap("2026-09-08T18:00:00Z", [unit("101", 0, 2300)]);
    const r = buildAlerts(ROOT, [a, fail, b]);
    expect(r.drops).toBe(1);
    expect(r.errors).toBe(0);
    expect(r.markdown).toContain("#101");
  });

  it("reports a scrape failure without treating empty units as inventory gone", () => {
    const a = snap("2026-08-01T12:00:00Z", [unit("101", 0, 2400), unit("303", 2, 4600)]);
    const b = snap("2026-08-08T12:00:00Z", [], "error");
    const r = buildAlerts(ROOT, [a, b]);
    expect(r.errors).toBe(1);
    expect(r.drops).toBe(0);
    expect(r.newUnits).toBe(0);
    expect(r.markdown).toContain("scrape failed");
    expect(r.markdown).not.toContain("gone");
  });

  it("stays silent when nothing changed", () => {
    const a = snap("2026-08-01T12:00:00Z", [unit("101", 0, 2400)]);
    const b = snap("2026-08-08T12:00:00Z", [unit("101", 0, 2400)]);
    expect(buildAlerts(ROOT, [a, b]).markdown).toBeNull();
  });

  it("stays silent on price increases only", () => {
    const a = snap("2026-08-01T12:00:00Z", [unit("101", 0, 2400)]);
    const b = snap("2026-08-08T12:00:00Z", [unit("101", 0, 2500)]);
    expect(buildAlerts(ROOT, [a, b]).markdown).toBeNull();
  });

  it("does not re-announce a building the latest run did not scrape", () => {
    // Stead's drop was already alerted on Sep 8. A later single-building
    // refresh of 1225 must not announce it a second time.
    const a = snap("2026-09-07T18:00:00Z", [unit("101", 0, 2400)]);
    const b = snap("2026-09-08T18:00:00Z", [unit("101", 0, 2300)]);
    const onlyOther = snap("2026-09-08T20:00:00Z", [unit("0624", 0, 2390)], "ok", "1225-old-town");
    expect(buildAlerts(ROOT, [a, b]).drops).toBe(1);
    expect(buildAlerts(ROOT, [a, b, onlyOther]).markdown).toBeNull();
  });

  it("does not call a headline lease-term switch a price drop", () => {
    const terms = (...pairs: [number, number][]) => pairs.map(([months, price]) => ({ months, price }));
    const prev = snap(
      "2026-11-14T18:00:00Z",
      [{ ...unit("0812", 0, 2409), leaseTermMonths: 14 }],
      "ok",
      "1225-old-town",
    );
    // Headline fell from $2,409 to $2,382 only because it is now quoted for 18
    // months; the 14-month price in the lease table is unchanged.
    const sameAt14 = snap(
      "2026-11-15T18:00:00Z",
      [{ ...unit("0812", 0, 2382), leaseTermMonths: 18, leaseTerms: terms([14, 2409], [18, 2382]) }],
      "ok",
      "1225-old-town",
    );
    expect(buildAlerts(ROOT, [prev, sameAt14]).markdown).toBeNull();

    // No table to align on: still not an alert, the terms differ.
    const noTable = snap(
      "2026-11-15T18:00:00Z",
      [{ ...unit("0812", 0, 2382), leaseTermMonths: 18 }],
      "ok",
      "1225-old-town",
    );
    expect(buildAlerts(ROOT, [prev, noTable]).markdown).toBeNull();

    // A real like-for-like drop at 14 months does alert, and says the term.
    const realDrop = snap(
      "2026-11-15T18:00:00Z",
      [{ ...unit("0812", 0, 2382), leaseTermMonths: 18, leaseTerms: terms([14, 2350], [18, 2382]) }],
      "ok",
      "1225-old-town",
    );
    const r = buildAlerts(ROOT, [prev, realDrop]);
    expect(r.drops).toBe(1);
    expect(r.markdown).toContain("$2,409 → **$2,350**");
    expect(r.markdown).toContain("14-mo lease");
  });

  it("does not announce units as new when the old lease cap had merely hidden them", () => {
    const prev: Snapshot = {
      schemaVersion: 1,
      timestamp: "2026-11-14T18:00:00Z",
      buildings: [
        {
          buildingId: "1225-old-town",
          status: "ok",
          source: { adapter: "sightmap", fetchedUrl: "https://1225oldtown.com/" },
          units: [unit("0812", 0, 2409)],
          omitted: [
            { unitNumber: "0701", floorplanName: "B4", beds: 2, advertisedPrice: 4944, leaseTermMonths: 18, reason: "over-cap" },
          ],
        },
      ],
    };
    const curr = snap(
      "2026-11-15T18:00:00Z",
      [unit("0812", 0, 2409), unit("0701", 2, 4944), unit("0704", 2, 4874)],
      "ok",
      "1225-old-town",
      "sightmap",
    );
    const r = buildAlerts(ROOT, [prev, curr]);
    expect(r.newUnits).toBe(1);
    expect(r.markdown).toContain("#0704");
    expect(r.markdown).not.toContain("#0701");
  });

  it("says nothing of a building read another way than the run before, compares the others as usual, and compares it again from the next run", () => {
    // Stead 220 read as floor plans, then apartment by apartment (December 2026); 1225 Old Town read the same way throughout.
    const oldTown = (s: Snapshot, price: number): Snapshot => ({
      ...s,
      buildings: [
        ...s.buildings,
        { buildingId: "1225-old-town", status: "ok", source: { adapter: "sightmap", fetchedUrl: "https://1225oldtown.com/" }, units: [unit("0812", 0, price)] },
      ],
    });
    const plans = oldTown(
      snap("2026-12-12T15:00:00Z", [unit(null, 0, 2575, "Large Studio - Unit 01"), unit("2809", 0, 3410, "PH Medium Studio - Unit 2809")]),
      2409,
    );
    const first = oldTown(
      snap(
        "2026-12-13T15:00:00Z",
        [
          unit("701", 0, 2575, "Large Studio - Unit 01"),
          unit("1210", 2, 3150, "Medium 2BR - Unit 10"),
          unit("2809", 0, 3300, "PH Medium Studio - Unit 2809"),
        ],
        "ok",
        "stead-220",
        "stead220-apartments",
      ),
      2300,
    );
    const switched = buildAlerts(ROOT, [plans, first]);
    expect(switched.drops).toBe(1);
    expect(switched.newUnits).toBe(0);
    expect(switched.markdown).toContain("#0812");
    expect(switched.markdown).not.toContain("Stead 220");
    const next = snap(
      "2026-12-14T15:00:00Z",
      [
        unit("701", 0, 2550, "Large Studio - Unit 01"),
        unit("1210", 2, 3150, "Medium 2BR - Unit 10"),
        unit("2809", 0, 3300, "PH Medium Studio - Unit 2809"),
        unit("1501", 0, 2600, "Large Studio - Unit 01"),
      ],
      "ok",
      "stead-220",
      "stead220-apartments",
    );
    const r = buildAlerts(ROOT, [plans, first, next]);
    expect(r.drops).toBe(1);
    expect(r.newUnits).toBe(1);
    expect(r.markdown).toContain("**Stead 220** #701");
    expect(r.markdown).toContain("**Stead 220** #1501");
    expect(r.markdown).not.toContain("#2809");
    expect(r.markdown).not.toContain("#1210");
  });

  it("tells you the lease term and move-in date of a new listing", () => {
    const prev = snap("2026-11-14T18:00:00Z", [unit("0812", 0, 2409)], "ok", "1225-old-town");
    const curr = snap(
      "2026-11-15T18:00:00Z",
      [
        unit("0812", 0, 2409),
        {
          ...unit("0704", 2, 4874),
          sqft: 1134,
          leaseTermMonths: 18,
          leaseTerms: [{ months: 12, price: 5058 }, { months: 18, price: 4874 }],
          availableDate: "2027-01-19",
          availableNow: false,
        },
        { ...unit("1503", 2, 5007), priceMax: 5200, availableDate: "2026-11-15", availableNow: true },
      ],
      "ok",
      "1225-old-town",
    );
    const r = buildAlerts(ROOT, [prev, curr]);
    expect(r.newUnits).toBe(2);
    expect(r.markdown).toContain(
      "#0704 (2 BR, 1134 sqft) listed at **$4,874** · 18-mo lease; 12-mo $5,058 · move-in Jan 19, 2027",
    );
    expect(r.markdown).toContain("#1503 (2 BR, 600 sqft) listed at **$5,007–$5,200** · move-in now");
  });

  it("says after each of The Sinclair's rents that its site calls it the lowest possible, and after no other building's", () => {
    const run = (timestamp: string, sinclair: UnitListing[], exhibit: UnitListing[]): Snapshot => ({
      schemaVersion: 1,
      timestamp,
      buildings: [
        { buildingId: "the-sinclair", status: "ok", source: { adapter: "sightmap", fetchedUrl: "https://sightmap.com/" }, units: sinclair },
        { buildingId: "exhibit-on-superior", status: "ok", source: { adapter: "sightmap", fetchedUrl: "https://sightmap.com/" }, units: exhibit },
      ],
    });
    const twelve = (u: UnitListing): UnitListing => ({ ...u, leaseTermMonths: 12 });
    const prev = run("2026-12-10T18:00:00Z", [twelve(unit("0905", 2, 5348))], [twelve(unit("1001", 2, 3876))]);
    const curr = run(
      "2026-12-11T18:00:00Z",
      [twelve(unit("0905", 2, 5300)), { ...twelve(unit("0213", 0, 2412)), availableDate: "2026-12-15" }],
      [twelve(unit("1001", 2, 3800)), { ...twelve(unit("0910", 0, 2375)), availableDate: "2027-01-12" }],
    );
    const r = buildAlerts(ROOT, [prev, curr]);
    expect(r.newUnits).toBe(2);
    expect(r.drops).toBe(2);
    expect(r.markdown).toContain(
      "- **The Sinclair** #0213 (studio, 600 sqft) listed at **$2,412** · the site's lowest possible rent for it · 12-mo lease · move-in Dec 15, 2026",
    );
    expect(r.markdown).toMatch(/- \*\*The Sinclair\*\* #0905 \(.*\): \$5,348 → \*\*\$5,300\*\* \(▼\$48\) · the site's lowest possible rent for it$/m);
    const exhibit = r.markdown!.split("\n").filter((line) => line.includes("**Exhibit on Superior**"));
    expect(exhibit).toHaveLength(2);
    for (const line of exhibit) expect(line).not.toContain("lowest possible");
  });

  it("says it after the rent the site advertises only: after a drop to a price from its lease table, it names that rent", () => {
    const run = (timestamp: string, sinclair: UnitListing[], exhibit: UnitListing[]): Snapshot => ({
      schemaVersion: 1,
      timestamp,
      buildings: [
        { buildingId: "the-sinclair", status: "ok", source: { adapter: "sightmap", fetchedUrl: "https://sightmap.com/" }, units: sinclair },
        { buildingId: "exhibit-on-superior", status: "ok", source: { adapter: "sightmap", fetchedUrl: "https://sightmap.com/" }, units: exhibit },
      ],
    });
    // #0905: 12 months at $5,348 and no table, then $5,200 advertised for 18 months, its table giving 12 at $5,300.
    const before = (n: string): UnitListing => ({ ...unit(n, 2, 5348), leaseTermMonths: 12 });
    const after = (n: string): UnitListing => ({
      ...unit(n, 2, 5200),
      leaseTermMonths: 18,
      leaseTerms: [{ months: 12, price: 5300 }, { months: 18, price: 5200 }],
    });
    // #1010 the other way round: a table, then $5,300 advertised for 12 months with none.
    const tabled: UnitListing = { ...unit("1010", 2, 5200), leaseTermMonths: 18, leaseTerms: [{ months: 12, price: 5400 }, { months: 18, price: 5200 }] };
    const untabled: UnitListing = { ...unit("1010", 2, 5300), leaseTermMonths: 12 };
    // #0213 with no lease length, given as null.
    const bare = (price: number): UnitListing => ({ ...unit("0213", 0, price), leaseTermMonths: null });
    // #1111 as #0905, its advertised rent a range.
    const prev = run("2026-12-10T18:00:00Z", [before("0905"), before("1111"), tabled, bare(2412)], [before("1001")]);
    const curr = run("2026-12-11T18:00:00Z", [after("0905"), { ...after("1111"), priceMax: 5400 }, untabled, bare(2400)], [after("1001")]);
    const r = buildAlerts(ROOT, [prev, curr]);
    expect(r.drops).toBe(5);
    const lines = r.markdown!.split("\n");
    expect(lines).toContain(
      "- **The Sinclair** #0905 (2 BR, 600 sqft, 12-mo lease): $5,348 → **$5,300** (▼$48) · the site's lowest possible rent for it is the one it advertises, $5,200 (18-mo lease)",
    );
    expect(lines).toContain(
      "- **The Sinclair** #1111 (2 BR, 600 sqft, 12-mo lease): $5,348 → **$5,300** (▼$48) · the site's lowest possible rent for it is the one it advertises, $5,200–$5,400 (18-mo lease)",
    );
    expect(lines).toContain("- **The Sinclair** #1010 (2 BR, 600 sqft, 12-mo lease): $5,400 → **$5,300** (▼$100) · the site's lowest possible rent for it");
    expect(lines).toContain("- **The Sinclair** #0213 (studio, 600 sqft): $2,412 → **$2,400** (▼$12) · the site's lowest possible rent for it");
    expect(lines).toContain("- **Exhibit on Superior** #1001 (2 BR, 600 sqft, 12-mo lease): $5,348 → **$5,300** (▼$48)");
  });

  it("does not alert when Old Town Park flips between a range and a single price", () => {
    // Tower I #1715 (2 BR) 'dropped' $4,849 → $4,528 on 2026-08-31 and was
    // back at $4,903 the next day: the site alternating pricing states.
    const day1 = snap("2026-08-30T18:00:00Z", [{ ...unit("1715", 2, 4849), priceMax: 5270 }], "ok", "old-town-park-1");
    const day2 = snap("2026-08-31T18:00:00Z", [unit("1715", 2, 4528)], "ok", "old-town-park-1");
    const day3 = snap("2026-09-01T18:00:00Z", [{ ...unit("1715", 2, 4903), priceMax: 5330 }], "ok", "old-town-park-1");
    expect(buildAlerts(ROOT, [day1, day2]).markdown).toBeNull();
    expect(buildAlerts(ROOT, [day1, day2, day3]).markdown).toBeNull();
    // An ordinary drop on the same unit still alerts.
    const real = snap("2026-08-31T18:00:00Z", [{ ...unit("1715", 2, 4700), priceMax: 5100 }], "ok", "old-town-park-1");
    expect(buildAlerts(ROOT, [day1, real]).drops).toBe(1);
  });
});

describe("buildAlerts: what kind of change it is", () => {
  const building = (
    timestamp: string,
    entry: Partial<Snapshot["buildings"][number]>,
    buildingId = "the-leo",
  ): Snapshot => ({
    schemaVersion: 1,
    timestamp,
    buildings: [
      {
        buildingId,
        status: "ok",
        source: { adapter: "x", fetchedUrl: "https://example.com/" },
        units: [],
        ...entry,
      },
    ],
  });

  it("files a same-ratio repricing of every unit as a concession, with what the site says", () => {
    // The Leo, 10 → 12 Nov 2026: both units ×17/18 the day "1/2 month free" went up.
    const prev = building("2026-11-10T18:00:00Z", { units: [unit("705", 2, 3275), unit("602", 0, 2790)] });
    const curr = building("2026-11-12T18:00:00Z", {
      units: [unit("705", 2, 3093), unit("602", 0, 2635)],
      notices: ["Receive a 1/2 month free on our final availability for 2026!"],
    });
    const r = buildAlerts(ROOT, [prev, curr]);
    expect(r.drops).toBe(2);
    expect(r.markdown).not.toContain("## 📉 Price drops");
    expect(r.markdown).toContain("## 🏷 Repriced across the board — probably a concession, not a rent cut");
    expect(r.markdown).toContain("#602 (studio, 600 sqft): $2,790 → **$2,635**");
    expect(r.markdown).toContain("All 2 The Leo units listed in both runs moved by the same −5.6% at once.");
    expect(r.markdown).toContain("The site says: “Receive a 1/2 month free on our final availability for 2026!”");
    // An ordinary drop on one unit stays an ordinary drop.
    const plainDrop = buildAlerts(ROOT, [
      prev,
      building("2026-11-12T18:00:00Z", { units: [unit("705", 2, 3275), unit("602", 0, 2700)] }),
    ]);
    expect(plainDrop.markdown).toContain("## 📉 Price drops");
    expect(plainDrop.markdown).not.toContain("concession");
  });

  it("announces a listing whose price comes back, against what it last cost", () => {
    const unpriced = { unitNumber: null, floorplanName: "Medium Studio - Unit 05", beds: 0, note: "Contact for Pricing" };
    const snaps = [
      building("2026-10-27T18:00:00Z", { units: [unit(null, 0, 2250, "Medium Studio - Unit 05")], alsoListed: [] }, "stead-220"),
      building("2026-10-28T18:00:00Z", { units: [], alsoListed: [unpriced] }, "stead-220"),
      building("2026-10-29T18:00:00Z", { units: [unit(null, 0, 1950, "Medium Studio - Unit 05")], alsoListed: [] }, "stead-220"),
    ];
    // Withdrawing the price raises nothing…
    expect(buildAlerts(ROOT, snaps.slice(0, 2)).markdown).toBeNull();
    // …its return does.
    const r = buildAlerts(ROOT, snaps);
    expect(r.newUnits).toBe(1);
    expect(r.markdown).toContain(
      "**Stead 220** Medium Studio - Unit 05 (studio, 600 sqft) has a price again: **$1,950** (was $2,250 on Oct 27, 2026, ▼$300)",
    );
  });

  it("announces a listing that appears without a price, between runs that record such rows", () => {
    const unpriced = { unitNumber: null, floorplanName: "Large Studio - Unit 13", beds: 0, note: "Contact for Pricing" };
    const snaps = [
      building("2026-10-27T18:00:00Z", { units: [unit(null, 0, 2475, "Large Studio - Unit 01")], alsoListed: [] }, "stead-220"),
      building("2026-10-28T18:00:00Z", { units: [unit(null, 0, 2475, "Large Studio - Unit 01")], alsoListed: [unpriced] }, "stead-220"),
    ];
    const r = buildAlerts(ROOT, snaps);
    expect(r.markdown).toContain("**Stead 220** Large Studio - Unit 13 (studio) appeared without a price — Contact for Pricing");
    // The earlier run did not record such rows at all (a snapshot from before 15 Nov 2026): nothing can be said.
    const legacy = building("2026-10-27T18:00:00Z", { units: [unit(null, 0, 2475, "Large Studio - Unit 01")] }, "stead-220");
    expect(buildAlerts(ROOT, [legacy, snaps[1]!]).markdown).toBeNull();
  });

  it("says so when a unit only now counts among the sizes being shopped for", () => {
    const prev = building("2026-11-14T18:00:00Z", { units: [unit("602", 1, 2635)] });
    const curr = building("2026-11-15T18:00:00Z", {
      units: [{ ...unit("602", 0, 2635, "Jr 1 Bedroom"), planType: "Jr 1 Bedroom" }],
    });
    const r = buildAlerts(ROOT, [prev, curr]);
    expect(r.markdown).toContain("**The Leo** #602 (Jr 1 Bedroom, 600 sqft) now counted as a studio: **$2,635**");
  });

  it("dates the alert by the Chicago day and words failure streaks precisely", () => {
    // 8:30 pm in Chicago on 15 Nov is already the 16th in UTC.
    const evening = buildAlerts(ROOT, [
      building("2026-11-14T18:00:00Z", { units: [unit("602", 0, 2700)] }),
      building("2026-11-16T02:30:00Z", { units: [unit("602", 0, 2600)] }),
    ]);
    expect(evening.title).toBe("Price alert 2026-11-15: 1 drop");

    const good = building("2026-11-09T18:00:00Z", { units: [unit("602", 0, 2700)] });
    const failed = building("2026-11-10T18:00:00Z", { status: "error", error: "HTTP 503" });
    const refused = (ts: string) => building(ts, { status: "error", error: "refused", blocked: true });
    // One refusal alone is routine.
    expect(buildAlerts(ROOT, [good, refused("2026-11-10T18:00:00Z")]).markdown).toBeNull();
    // Two refusals in a row are worth a line…
    expect(buildAlerts(ROOT, [good, refused("2026-11-10T18:00:00Z"), refused("2026-11-11T18:00:00Z")]).markdown).toContain(
      "the site's bot protection has refused the last 2 scrapes. Showing data from Nov 9, 2026.",
    );
    // …but an ordinary failure followed by a refusal is not "refused twice".
    expect(buildAlerts(ROOT, [good, failed, refused("2026-11-11T18:00:00Z")]).markdown).toContain(
      "the last 2 scrapes failed (the latest was refused by the site's bot protection)",
    );
  });

  it("never lets scraped text or an error message add markup of its own", () => {
    const r = buildAlerts(ROOT, [
      building("2026-11-14T18:00:00Z", { units: [unit("602", 0, 2700)] }),
      building("2026-11-15T18:00:00Z", {
        units: [unit("602", 0, 2700), unit(null, 0, 2500, "Studio **A** [x](http://e.vil) <!--")],
      }),
    ]);
    expect(r.markdown).toContain("Studio \\*\\*A\\*\\* \\[x\\](http://e.vil)");
    expect(r.markdown).not.toContain("<!--");
    const err = buildAlerts(ROOT, [
      building("2026-11-14T18:00:00Z", { units: [unit("602", 0, 2700)] }),
      building("2026-11-15T18:00:00Z", { status: "error", error: "bad page\n- injected item\n## heading" }),
    ]);
    expect(err.markdown).toContain("scrape failed: bad page - injected item \\#\\# heading");
    expect(plain("a\n\n  b | c")).toBe("a b \\| c");
  });
});

describe("loadSnapshots", () => {
  it("skips a file that is not JSON instead of throwing", () => {
    const root = join(tmpdir(), `chiapartment-alerts-${process.pid}`);
    const dir = join(root, "data", "snapshots");
    mkdirSync(dir, { recursive: true });
    try {
      writeFileSync(join(dir, "2026-11-14T18-00-00Z.json"), JSON.stringify(snap("2026-11-14T18:00:00Z", [unit("101", 0, 2400)])));
      writeFileSync(join(dir, "2026-11-15T18-00-00Z.json"), '{"schemaVersion": 1, "timestamp": "2026-11-15T');
      writeFileSync(join(dir, "2026-11-16T18-00-00Z.json"), "");
      const loaded = loadSnapshots(root);
      expect(loaded.map((s) => s.timestamp)).toEqual(["2026-11-14T18:00:00Z"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("listings near the day the lease is to start", () => {
  // The tests' own start day, in a copy of the tracker's config: they do not
  // move when the owner changes theirs, or takes it out.
  const START = "2027-07-19";
  const made: string[] = [];
  const rootWithStart = (leaseStart: string | null): string => {
    const root = mkdtempSync(join(tmpdir(), "chiapartment-alerts-start-"));
    made.push(root);
    const config = JSON.parse(readFileSync(join(ROOT, "buildings.json"), "utf8")) as { focus: Record<string, unknown> };
    if (leaseStart === null) delete config.focus.leaseStart;
    else config.focus.leaseStart = leaseStart;
    writeFileSync(join(root, "buildings.json"), JSON.stringify(config));
    return root;
  };
  const WITH = rootWithStart(START);
  const WITHOUT = rootWithStart(null);
  afterAll(() => {
    for (const root of made) rmSync(root, { recursive: true, force: true });
  });

  const day = (offset: number): string => addDays(START, offset);
  const at = (offset: number): string => `${day(offset)}T18:00:00Z`;
  const dated = (unitNumber: string, beds: number, price: number, availableDate: string): UnitListing => ({
    ...unit(unitNumber, beds, price),
    availableDate,
    availableNow: false,
  });

  // Four weeks before the start. 202 is free in the autumn and drops; 101 is free 9 days before the start and drops too.
  const fourWeeksBefore = (): Snapshot[] => [
    snap(at(-29), [dated("202", 2, 4700, day(60)), dated("101", 0, 2500, day(-9))]),
    snap(at(-28), [
      dated("202", 2, 4600, day(60)),
      dated("101", 0, 2400, day(-9)),
      dated("303", 2, 4400, day(90)), // new, far from the start
      dated("404", 0, 2300, day(5)), // new, free 5 days after the start
      dated("505", 2, 4500, day(0)), // new, free on the day
    ]),
  ];

  it("marks a new listing and a price drop on an apartment free near that day, puts them first, and counts them in the title", () => {
    const r = buildAlerts(WITH, fourWeeksBefore());
    expect(r.nearStart).toBe(3);
    expect(r.title).toBe("Price alert 2027-06-21: 2 drops, 3 new, 3 near your start date");
    const lines = r.markdown!.split("\n");
    expect(lines[0]).toBe(
      "🎯 **3 of the listings below are free near the day your lease is to start (Jul 19, 2027)** — up to 30 days before it, or up to 14 days after.",
    );
    const drops = lines.slice(lines.indexOf("## 📉 Price drops") + 1, lines.indexOf("## 🆕 New listings") - 1);
    // The one near the start first, though the site lists it second.
    expect(drops.map((l) => /#(\d+)/.exec(l)![1])).toEqual(["101", "202"]);
    expect(drops[0]).toMatch(/ · 🎯 9 days before your start$/);
    expect(drops[1]).not.toContain("🎯");
    const added = lines.slice(lines.indexOf("## 🆕 New listings") + 1).filter((l) => l.startsWith("- "));
    // The two near the start first, in the order they came; the far one after them.
    expect(added.map((l) => /#(\d+)/.exec(l)![1])).toEqual(["404", "505", "303"]);
    expect(added[0]).toMatch(/ · 🎯 5 days after your start$/);
    expect(added[1]).toMatch(/ · 🎯 on your start date$/);
    expect(added[2]).not.toContain("🎯");
  });

  it("marks nothing when the tracker has no start day: the same runs read as they always did", () => {
    const r = buildAlerts(WITHOUT, fourWeeksBefore());
    expect(r.nearStart).toBe(0);
    expect(r.title).toBe("Price alert 2027-06-21: 2 drops, 3 new");
    expect(r.markdown).not.toContain("🎯");
    expect(r.markdown).not.toContain("your start");
    // What it says is, mark for mark, what the tracker with a start day says with its marks taken out.
    const marked = buildAlerts(WITH, fourWeeksBefore()).markdown!;
    const unmarked = marked
      .split("\n\n")
      .slice(1) // the first paragraph is the count of marked lines
      .join("\n\n")
      .replace(/ · 🎯 [^\n]*/g, "");
    const order = (text: string): string[] => text.split("\n").filter((l) => l.startsWith("- ")).sort();
    expect(order(r.markdown!)).toEqual(order(unmarked));
  });

  it("says nothing of it while no listing is near: the alert reads as it always did", () => {
    // Seven months before the start: everything on the market is free long before it.
    const prev = snap(at(-223), [dated("101", 0, 2500, day(-150))]);
    const curr = snap(at(-222), [dated("101", 0, 2400, day(-150)), dated("202", 2, 4400, day(-143)), { ...unit("303", 0, 2000), availableNow: true, availableDate: day(-222) }]);
    const r = buildAlerts(WITH, [prev, curr]);
    expect(r.nearStart).toBe(0);
    expect(r.title).toBe(`Price alert ${day(-222)}: 1 drop, 2 new`);
    expect(r.markdown).not.toContain("🎯");
    expect(r.markdown!.startsWith("## 📉 Price drops\n")).toBe(true);
    expect(r.markdown).toBe(buildAlerts(WITHOUT, [prev, curr]).markdown);
  });

  it("counts an apartment that is free now as near only when now is", () => {
    const free = (unitNumber: string, on: number): UnitListing => ({ ...unit(unitNumber, 0, 2500), availableNow: true, availableDate: day(on) });
    // 31 days before the start it is not; 30 days before, it is.
    const far = buildAlerts(WITH, [snap(at(-32), [free("1", -32)]), snap(at(-31), [free("1", -31), free("2", -31)])]);
    expect(far.nearStart).toBe(0);
    const near = buildAlerts(WITH, [snap(at(-31), [free("1", -31)]), snap(at(-30), [free("1", -30), free("2", -30)])]);
    expect(near.nearStart).toBe(1);
    expect(near.markdown).toContain("move-in now · 🎯 30 days before your start");
    expect(near.markdown!.split("\n")[0]).toContain("🎯 **1 of the listings below is free near the day your lease is to start");
  });

  it("raises the alert by itself when a move-in date changes on an apartment that is now free near the day", () => {
    // Nothing new, no price moved: 202's move-in date comes into reach of the start, 101's moves far from it.
    const prev = snap(at(-60), [dated("101", 0, 2500, day(40)), dated("202", 2, 4700, day(-45))]);
    const curr = snap(at(-59), [dated("101", 0, 2500, day(55)), dated("202", 2, 4700, day(-12))]);
    const r = buildAlerts(WITH, [prev, curr]);
    expect(r.drops).toBe(0);
    expect(r.newUnits).toBe(0);
    expect(r.nearStart).toBe(1);
    expect(r.title).toBe(`Price alert ${day(-59)}: 1 near your start date`);
    const lines = r.markdown!.split("\n");
    expect(lines[0]).toContain("🎯 **1 of the listings below is free near the day your lease is to start (Jul 19, 2027)**");
    const moved = lines.slice(lines.indexOf("## 📅 Move-in dates changed") + 1).filter((l) => l.startsWith("- "));
    // The one near the start first and marked; the other after it, unmarked.
    expect(moved).toEqual([
      "- **Stead 220** #202 (2 BR): move-in Jun 4, 2027 → **Jul 7, 2027** · 🎯 12 days before your start",
      "- **Stead 220** #101 (studio): move-in Aug 28, 2027 → **Sep 12, 2027**",
    ]);
    // The same two runs for a tracker with no start day: a date change alone raises nothing.
    expect(buildAlerts(WITHOUT, [prev, curr]).markdown).toBeNull();
  });

  it("raises nothing for a move-in date that changes far from the day", () => {
    const prev = snap(at(-60), [dated("101", 0, 2500, day(-45)), dated("202", 2, 4700, day(40))]);
    const curr = snap(at(-59), [dated("101", 0, 2500, day(-40)), dated("202", 2, 4700, day(55))]);
    const r = buildAlerts(WITH, [prev, curr]);
    expect(r.markdown).toBeNull();
    expect(r.nearStart).toBe(0);
  });

  it("counts an apartment once, however many of its lines are marked", () => {
    // 101's price drops and its move-in date comes within reach of the start, in one run.
    const r = buildAlerts(WITH, [snap(at(-60), [dated("101", 0, 2500, day(-45))]), snap(at(-59), [dated("101", 0, 2400, day(-9))])]);
    expect(r.markdown!.split("\n").filter((l) => l.startsWith("- ") && l.includes("🎯"))).toEqual([
      "- **Stead 220** #101 (studio, 600 sqft, move-in Jul 10, 2027): $2,500 → **$2,400** (▼$100) · 🎯 9 days before your start",
      "- **Stead 220** #101 (studio): move-in Jun 4, 2027 → **Jul 10, 2027** · 🎯 9 days before your start",
    ]);
    expect(r.nearStart).toBe(1);
    expect(r.title).toBe(`Price alert ${day(-59)}: 1 drop, 1 near your start date`);
    expect(r.markdown!.split("\n")[0]).toContain("🎯 **1 of the listings below is free near the day your lease is to start (Jul 19, 2027)**");
    // The same unit number in two buildings is two apartments.
    const inTwo = (t: string, units: UnitListing[]): Snapshot => ({
      ...snap(t, units),
      buildings: [snap(t, units).buildings[0]!, snap(t, units, "ok", "the-leo").buildings[0]!],
    });
    const two = buildAlerts(WITH, [inTwo(at(-60), [dated("101", 0, 2500, day(-45))]), inTwo(at(-59), [dated("101", 0, 2500, day(-9))])]);
    expect(two.nearStart).toBe(2);
    expect(two.title).toBe(`Price alert ${day(-59)}: 2 near your start date`);
  });

  it("raises the alert when a listed apartment is first given a move-in date near the day", () => {
    // Listed with no date (the site prints none), then dated a week before the start. No price moved, nothing is new.
    const undated = snap(at(-60), [unit("101", 0, 2500), dated("202", 2, 4700, day(40))]);
    const r = buildAlerts(WITH, [undated, snap(at(-59), [dated("101", 0, 2500, day(-7)), dated("202", 2, 4700, day(40))])]);
    expect(r.title).toBe(`Price alert ${day(-59)}: 1 near your start date`);
    expect(r.nearStart).toBe(1);
    expect(r.markdown!.split("\n").filter((l) => l.startsWith("- "))).toEqual([
      "- **Stead 220** #101 (studio): move-in not given → **Jul 12, 2027** · 🎯 7 days before your start",
    ]);
    expect(r.markdown).toContain("## 📅 Move-in dates changed\n- **Stead 220** #101");
    // Given a date far from the start, it is no news; nor is it for a tracker with no start day.
    expect(buildAlerts(WITH, [undated, snap(at(-59), [dated("101", 0, 2500, day(-90)), dated("202", 2, 4700, day(40))])]).markdown).toBeNull();
    expect(buildAlerts(WITHOUT, [undated, snap(at(-59), [dated("101", 0, 2500, day(-7)), dated("202", 2, 4700, day(40))])]).markdown).toBeNull();
    // Nor for a size that is not shopped for.
    expect(buildAlerts(WITH, [snap(at(-60), [unit("101", 1, 2500)]), snap(at(-59), [dated("101", 1, 2500, day(-7))])]).markdown).toBeNull();
    // Said to be free now, three weeks before the start: that is within reach too.
    const now = buildAlerts(WITH, [snap(at(-22), [unit("101", 0, 2500)]), snap(at(-21), [{ ...unit("101", 0, 2500), availableNow: true, availableDate: day(-21) }])]);
    expect(now.markdown!.split("\n").filter((l) => l.startsWith("- "))).toEqual([
      "- **Stead 220** #101 (studio): move-in not given → **now** · 🎯 21 days before your start",
    ]);
    // Given a date that has come by the day of this run: free now, and said as of this run, not of the one before.
    const come = buildAlerts(WITH, [snap(at(-22), [unit("101", 0, 2500)]), snap(at(-21), [dated("101", 0, 2500, day(-21))])]);
    expect(come.markdown!.split("\n").filter((l) => l.startsWith("- "))).toEqual([
      "- **Stead 220** #101 (studio): move-in not given → **now** · 🎯 21 days before your start",
    ]);
  });

  it("does not take for news a date that is lost for a run and comes back as it was", () => {
    // Read with its date, then for a run without (the site left it out, or the tracker read the site another way), then with it again.
    const first = snap(at(-61), [dated("101", 0, 2500, day(-7)), dated("202", 2, 4700, day(-3))]);
    const lost = snap(at(-60), [unit("101", 0, 2500), unit("202", 2, 4700)]);
    const back = snap(at(-59), [dated("101", 0, 2500, day(-7)), dated("202", 2, 4700, day(-3))]);
    expect(buildAlerts(WITH, [first, lost, back]).markdown).toBeNull();
    // For several runs, and a run in which the building could not be read at all between: still the day it had.
    const failed = snap(at(-59), [], "error");
    expect(buildAlerts(WITH, [first, lost, failed, { ...lost, timestamp: at(-58) }, { ...back, timestamp: at(-57) }]).markdown).toBeNull();
    // It is the last day the tracker had that counts, not an older one: Jul 12, then Jul 7, then none, then Jul 7 again.
    const older = [snap(at(-62), [dated("101", 0, 2500, day(-7))]), snap(at(-61), [dated("101", 0, 2500, day(-12))]), snap(at(-60), [unit("101", 0, 2500)])];
    expect(buildAlerts(WITH, [...older, snap(at(-59), [dated("101", 0, 2500, day(-12))])]).markdown).toBeNull();
    // Back with another day: news, and against the last day the tracker had, not against "not given".
    const moved = buildAlerts(WITH, [first, lost, snap(at(-59), [dated("101", 0, 2500, day(-12)), dated("202", 2, 4700, day(-3))])]);
    expect(moved.title).toBe(`Price alert ${day(-59)}: 1 near your start date`);
    expect(moved.markdown!.split("\n").filter((l) => l.startsWith("- "))).toEqual([
      "- **Stead 220** #101 (studio): move-in Jul 12, 2027 → **Jul 7, 2027** · 🎯 12 days before your start",
    ]);
    // The day the tracker last had is said as it stood then, though it has come since (free on the 10th; read again on the 11th).
    const since = buildAlerts(WITH, [
      snap(at(-11), [dated("101", 0, 2500, day(-9))]),
      snap(at(-10), [unit("101", 0, 2500)]),
      snap(at(-8), [dated("101", 0, 2500, day(-5))]),
    ]);
    expect(since.markdown!.split("\n").filter((l) => l.startsWith("- "))).toEqual([
      "- **Stead 220** #101 (studio): move-in Jul 10, 2027 → **Jul 14, 2027** · 🎯 5 days before your start",
    ]);
    // An apartment that left the site in between is another listing: the day it had before it left is not its day.
    const gone = snap(at(-61), [dated("202", 2, 4700, day(-3))]);
    const again = buildAlerts(WITH, [snap(at(-62), [dated("101", 0, 2500, day(-7)), dated("202", 2, 4700, day(-3))]), gone, lost, back]);
    expect(again.markdown!.split("\n").filter((l) => l.startsWith("- "))).toEqual([
      "- **Stead 220** #101 (studio): move-in not given → **Jul 12, 2027** · 🎯 7 days before your start",
    ]);
  });

  it("makes nothing, by nearness, of two listings that share one key", () => {
    // A plan listed twice with no unit numbers: two rows under one key, which cannot be told apart from run to run.
    const row = (availableDate: string): UnitListing => ({ ...unit(null, 0, 2500, "Studio"), availableDate, availableNow: false });
    // A second row of the plan appears, free on another day near the start. Which row a day belongs to cannot be
    // said, so no apartment's day has "moved".
    expect(buildAlerts(WITH, [snap(at(-60), [row(day(-9))]), snap(at(-59), [row(day(-9)), row(day(-3))])]).markdown).toBeNull();
    // One of two rows goes, and the one that is left has another day: the same.
    expect(buildAlerts(WITH, [snap(at(-60), [row(day(-9)), row(day(-3))]), snap(at(-59), [row(day(-5))])]).markdown).toBeNull();
    // Two rows with one day, then one row with no day, then one with that day again. The day it had cannot be known
    // (which of the two was it?), so it is not "given for the first time" — and not moved, either, when the day differs.
    const twinsThen = snap(at(-61), [row(day(-9)), row(day(-9))]);
    const oneUndated = snap(at(-60), [unit(null, 0, 2500, "Studio")]);
    expect(buildAlerts(WITH, [twinsThen, oneUndated, snap(at(-59), [row(day(-9))])]).markdown).toBeNull();
    expect(buildAlerts(WITH, [twinsThen, oneUndated, snap(at(-59), [row(day(-5))])]).markdown).toBeNull();
    // With no twin rows anywhere behind it, the same row given a day for the first time is news.
    const first = buildAlerts(WITH, [snap(at(-61), [unit(null, 0, 2500, "Studio")]), oneUndated, snap(at(-59), [row(day(-9))])]);
    expect(first.title).toBe(`Price alert ${day(-59)}: 1 near your start date`);
    expect(first.markdown).toContain("move-in not given → **Jul 10, 2027** · 🎯 9 days before your start");
    // Twin rows further back do not matter once the row has stood alone with a day: from that run on its day is known.
    const alone = buildAlerts(WITH, [twinsThen, snap(at(-60), [row(day(-45))]), snap(at(-59), [row(day(-9))])]);
    expect(alone.title).toBe(`Price alert ${day(-59)}: 1 near your start date`);
    expect(alone.markdown).toContain("move-in Jun 4, 2027 → **Jul 10, 2027** · 🎯 9 days before your start");
    // An apartment that can be told apart is not held back by such rows beside it.
    const twins = [row(day(-9)), row(day(-9))];
    const r = buildAlerts(WITH, [snap(at(-60), [...twins, dated("101", 0, 2500, day(-45))]), snap(at(-59), [...twins, dated("101", 0, 2500, day(-9))])]);
    expect(r.title).toBe(`Price alert ${day(-59)}: 1 near your start date`);
    expect(r.nearStart).toBe(1);
    expect(r.markdown!.split("\n").filter((l) => l.startsWith("- "))).toEqual([
      "- **Stead 220** #101 (studio): move-in Jun 4, 2027 → **Jul 10, 2027** · 🎯 9 days before your start",
    ]);
  });

  it("raises the alert for a date that moves within reach of the day, and not for one that leaves it", () => {
    const within = buildAlerts(WITH, [snap(at(-60), [dated("202", 2, 4700, day(-12))]), snap(at(-59), [dated("202", 2, 4700, day(-5))])]);
    expect(within.title).toBe(`Price alert ${day(-59)}: 1 near your start date`);
    expect(within.markdown).toContain("- **Stead 220** #202 (2 BR): move-in Jul 7, 2027 → **Jul 14, 2027** · 🎯 5 days before your start");
    // Out of reach: nothing is raised, and were the alert raised by something else the line would carry no mark.
    const left = [snap(at(-60), [dated("202", 2, 4700, day(-12))]), snap(at(-59), [dated("202", 2, 4700, day(60))])];
    expect(buildAlerts(WITH, left).markdown).toBeNull();
    const leftWithNews = buildAlerts(WITH, [left[0]!, snap(at(-59), [dated("202", 2, 4700, day(60)), dated("303", 2, 4400, day(90))])]);
    expect(leftWithNews.nearStart).toBe(0);
    expect(leftWithNews.markdown).toContain("- **Stead 220** #202 (2 BR): move-in Jul 7, 2027 → **Sep 17, 2027**");
    expect(leftWithNews.markdown).not.toContain("🎯");
  });

  it("raises nothing for the passing of time: a date that merely arrives, or the day what is free now comes within reach", () => {
    const free = (unitNumber: string, on: number): UnitListing => ({ ...unit(unitNumber, 0, 2500), availableNow: true, availableDate: day(on) });
    // 101 was to be free nine days before the start, and on that day the site says "now". Nothing changed but the day.
    const arrived = [snap(at(-10), [dated("101", 0, 2500, day(-9))]), snap(at(-9), [free("101", -9)])];
    expect(buildAlerts(WITH, arrived).markdown).toBeNull();
    // Raised by something else, the alert has the line, and the mark: the apartment is near the start.
    const withNews = buildAlerts(WITH, [arrived[0]!, snap(at(-9), [free("101", -9), dated("303", 2, 4400, day(90))])]);
    expect(withNews.title).toBe(`Price alert ${day(-9)}: 1 new, 1 near your start date`);
    expect(withNews.markdown).toContain("- **Stead 220** #101 (studio): move-in Jul 10, 2027 → **now** · 🎯 9 days before your start");
    // A site that goes on printing the date after it has come says nothing new either.
    expect(buildAlerts(WITH, [snap(at(-10), [dated("101", 0, 2500, day(-11))]), snap(at(-9), [dated("101", 0, 2500, day(-10))])]).markdown).toBeNull();
    // Thirty days before the start, what has been free all along comes within reach. That is the calendar, not the market.
    expect(buildAlerts(WITH, [snap(at(-31), [free("1", -31)]), snap(at(-30), [free("1", -30)])]).markdown).toBeNull();
  });

  it("marks nothing once the day has passed", () => {
    // On the start day itself an apartment free that day is still marked; the day after, nothing is.
    const free = (unitNumber: string, on: number): UnitListing => ({ ...unit(unitNumber, 0, 2500), availableNow: true, availableDate: day(on) });
    const onTheDay = buildAlerts(WITH, [snap(at(-1), [free("1", -1)]), snap(at(0), [free("1", 0), free("2", 0)])]);
    expect(onTheDay.nearStart).toBe(1);
    expect(onTheDay.markdown).toContain("🎯 on your start date");
    const dayAfter = buildAlerts(WITH, [snap(at(0), [free("1", 0)]), snap(at(1), [free("1", 1), free("2", 1)])]);
    expect(dayAfter.nearStart).toBe(0);
    expect(dayAfter.title).toBe(`Price alert ${day(1)}: 1 new`);
    expect(dayAfter.markdown).not.toContain("🎯");
    // A changed move-in date no longer raises anything by itself either.
    const moved = buildAlerts(WITH, [snap(at(1), [dated("9", 0, 2500, day(8))]), snap(at(2), [dated("9", 0, 2500, day(10))])]);
    expect(moved.markdown).toBeNull();
  });
});

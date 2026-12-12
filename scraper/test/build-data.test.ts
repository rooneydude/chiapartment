import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { AlsoListed, BuildingHistory, CompiledConfig, DataWarning, WeekdayBrief } from "../../shared/src/types";
import { bounded } from "../src/adapters/smallPrint";
import { buildData, computeWarnings, readSinceOf, sightingsOf, withLastPrices, type OkRun } from "../src/build-data";

const ROOT = join(tmpdir(), `chiapartment-builddata-${process.pid}`);

function writeSnapshot(
  ts: string,
  status: "ok" | "error",
  units: object[],
  error?: string,
  omitted?: object[],
) {
  const snap = {
    schemaVersion: 1,
    timestamp: ts,
    buildings: [
      {
        buildingId: "test-bldg",
        status,
        ...(error ? { error } : {}),
        source: { adapter: "generic", fetchedUrl: "https://example.com/" },
        units,
        ...(omitted && omitted.length > 0 ? { omitted } : {}),
      },
    ],
  };
  writeFileSync(
    join(ROOT, "data", "snapshots", `${ts.replaceAll(":", "-")}.json`),
    JSON.stringify(snap),
  );
}

// Old-shape unit (pre-`specials` schema) — must keep compiling.
const unit = (unitNumber: string, price: number) => ({
  unitNumber,
  floorplanName: "A1",
  beds: 1,
  baths: 1,
  sqft: 700,
  price,
  availableDate: null,
});

/** A fresh tracker with one building; `extra` adds to its config. */
function setup(extra: object = {}) {
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(join(ROOT, "data", "snapshots"), { recursive: true });
  writeConfig(extra);
}

/** buildings.json alone, rewritten with the snapshots left as they are: the owner editing the config. */
function writeConfig(extra: object = {}) {
  writeFileSync(
    join(ROOT, "buildings.json"),
    JSON.stringify({
      schemaVersion: 1,
      buildings: [
        {
          id: "test-bldg",
          name: "Test",
          address: "x",
          lat: 41.9,
          lon: -87.63,
          url: "https://example.com/",
          adapter: "generic",
          geometry: { floors: 10 },
          ...extra,
        },
      ],
    }),
  );
}

function readHistory(): BuildingHistory {
  return JSON.parse(
    readFileSync(join(ROOT, "web", "public", "data", "buildings", "test-bldg.json"), "utf8"),
  ) as BuildingHistory;
}

afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

describe("buildData metrics and warnings", () => {
  it("tracks first-seen metadata across runs", () => {
    setup();
    writeSnapshot("2026-07-01T12:00:00Z", "ok", [unit("101", 2000)]);
    writeSnapshot("2026-07-08T12:00:00Z", "ok", [unit("101", 1900), unit("202", 2500)]);
    buildData(ROOT);
    const h = readHistory();
    // 101 was there when the building was first read; 202 came a week after the run before.
    expect(h.perUnitMeta["101"]).toEqual({ firstSeen: "2026-07-01T12:00:00Z", firstPrice: 2000, bound: "first-reading" });
    expect(h.perUnitMeta["202"]).toEqual({
      firstSeen: "2026-07-08T12:00:00Z",
      firstPrice: 2500,
      bound: "unread-gap",
      readBefore: "2026-07-01T12:00:00Z",
    });
    expect(h.warnings).toEqual([]);
    expect(h.lastAttempt).toEqual({ timestamp: "2026-07-08T12:00:00Z", status: "ok" });
    expect(h.focusDelta).toMatchObject({ chicagoTo: "2026-07-08", focusBeds: [] });
    expect(h.omitted).toEqual([]);
  });

  it("flags a failed latest scrape", () => {
    setup();
    writeSnapshot("2026-07-01T12:00:00Z", "ok", [unit("101", 2000)]);
    writeSnapshot("2026-07-08T12:00:00Z", "error", [], "HTTP 503");
    buildData(ROOT);
    const h = readHistory();
    expect(h.warnings.map((w) => w.code)).toContain("scrape-error");
    expect(h.warnings[0]!.message).toContain("HTTP 503");
    expect(h.warnings[0]!.message).toContain("2026-07-01");
    expect(h.lastAttempt).toEqual({
      timestamp: "2026-07-08T12:00:00Z",
      status: "error",
      error: "HTTP 503",
      failedRuns: 1,
    });
    // Latest good data still served.
    expect(h.latest?.units).toHaveLength(1);
  });

  it("flags empty runs and count drops", () => {
    setup();
    writeSnapshot("2026-07-01T12:00:00Z", "ok", [
      unit("101", 2000),
      unit("102", 2000),
      unit("103", 2000),
      unit("104", 2000),
    ]);
    writeSnapshot("2026-07-08T12:00:00Z", "ok", [unit("101", 2600)]);
    buildData(ROOT);
    const codes = readHistory().warnings.map((w) => w.code);
    expect(codes).toContain("count-drop"); // 4 → 1
    // One surviving unit is not evidence of a building-wide price jump.
    expect(codes).not.toContain("price-jump");

    writeSnapshot("2026-07-15T12:00:00Z", "ok", []);
    buildData(ROOT);
    expect(readHistory().warnings.map((w) => w.code)).toContain("empty-run");
  });

  it("flags a price jump only when the SAME units moved, like for like", () => {
    setup();
    const four = (price: number, extra: object = {}) =>
      ["101", "102", "103", "104"].map((n) => ({ ...unit(n, price), ...extra }));
    writeSnapshot("2026-07-01T12:00:00Z", "ok", four(2000));
    writeSnapshot("2026-07-08T12:00:00Z", "ok", four(2600));
    buildData(ROOT);
    const jump = readHistory().warnings.find((w) => w.code === "price-jump");
    expect(jump?.message).toContain("+30%");

    // Cheap inventory leaving and expensive inventory arriving moves the
    // building median 60% — but no unit's price changed. Not a jump.
    setup();
    writeSnapshot("2026-07-01T12:00:00Z", "ok", four(2000));
    writeSnapshot("2026-07-08T12:00:00Z", "ok", [
      ...four(2000),
      ...["201", "202", "203", "204", "205", "206"].map((n) => unit(n, 5200)),
    ]);
    buildData(ROOT);
    expect(readHistory().warnings.map((w) => w.code)).not.toContain("price-jump");

    // The site switching its headline from a 14- to an 18-month lease is not
    // a jump either when the lease table shows the 14-month price unchanged.
    setup();
    writeSnapshot("2026-07-01T12:00:00Z", "ok", four(3000, { leaseTermMonths: 14 }));
    writeSnapshot(
      "2026-07-08T12:00:00Z",
      "ok",
      four(2400, {
        leaseTermMonths: 18,
        leaseTerms: [
          { months: 14, price: 3000 },
          { months: 18, price: 2400 },
        ],
      }),
    );
    buildData(ROOT);
    const h = readHistory();
    expect(h.warnings.map((w) => w.code)).not.toContain("price-jump");
    expect(h.delta?.priceChanges).toEqual([]);
  });

  it("warns when lease tables or move-in dates that were there yesterday go missing", () => {
    setup();
    const rich = (n: string) => ({
      ...unit(n, 3000),
      availableDate: "2026-12-01",
      leaseTermMonths: 18,
      leaseTerms: [{ months: 12, price: 3300 }, { months: 18, price: 3000 }],
    });
    writeSnapshot("2026-11-14T18:00:00Z", "ok", [rich("101"), rich("102"), rich("103")]);
    writeSnapshot("2026-11-15T18:00:00Z", "ok", [
      { ...rich("101"), leaseTerms: undefined },
      { ...rich("102"), leaseTerms: undefined },
      rich("103"),
    ]);
    buildData(ROOT);
    const partial = readHistory().warnings.filter((w) => w.code === "partial-data");
    expect(partial).toHaveLength(1);
    expect(partial[0]!.message).toContain("Only 1 of 3 units have lease-term price tables");
  });

  it("carries lease terms, also-listed rows and notices through to the compiled history", () => {
    setup();
    const snapDir = join(ROOT, "data", "snapshots");
    const write = (ts: string, building: object) =>
      writeFileSync(
        join(snapDir, `${ts.replaceAll(":", "-")}.json`),
        JSON.stringify({
          schemaVersion: 1,
          timestamp: ts,
          buildings: [
            {
              buildingId: "test-bldg",
              status: "ok",
              source: { adapter: "generic", fetchedUrl: "https://example.com/" },
              ...building,
            },
          ],
        }),
      );
    // Day 1: the old lease cap hid unit 102 (recorded as omitted).
    write("2026-11-14T18:00:00Z", {
      units: [{ ...unit("101", 2409), leaseTermMonths: 14 }],
      omitted: [
        { unitNumber: "102", floorplanName: "A1", beds: 1, advertisedPrice: 3529, leaseTermMonths: 18, reason: "over-cap" },
      ],
    });
    // Day 2: everything is listed.
    write("2026-11-15T18:00:00Z", {
      units: [
        {
          ...unit("101", 2382),
          leaseTermMonths: 18,
          leaseTerms: [{ months: 14, price: 2409 }, { months: 18, price: 2382 }],
          availableDate: "2026-11-15",
          availableNow: true,
        },
        { ...unit("102", 3529), leaseTermMonths: 18, availableDate: "2026-12-26", availableNow: false },
        { ...unit("103", 4100), leaseTermMonths: 18, availableDate: "2026-12-01", availableNow: false },
      ],
      alsoListed: [{ unitNumber: "PH1", floorplanName: "PH", beds: null, note: "Contact for Pricing" }],
      notices: ["Up to a $1,000 rent credit"],
    });
    buildData(ROOT);
    const h = readHistory();
    expect(h.latest?.units).toHaveLength(3);
    expect(h.latest?.units[0]?.leaseTerms).toHaveLength(2);
    expect(h.alsoListed).toEqual([
      { unitNumber: "PH1", floorplanName: "PH", beds: null, note: "Contact for Pricing" },
    ]);
    expect(h.notices).toEqual(["Up to a $1,000 rent credit"]);
    expect(h.omitted).toEqual([]);
    // Per-unit history remembers which lease term each price was quoted for.
    expect(h.perUnit["101"]).toEqual([
      { t: "2026-11-14T18:00:00Z", price: 2409, term: 14 },
      { t: "2026-11-15T18:00:00Z", price: 2382, term: 18 },
    ]);
    // Unit 102 was on the market yesterday too (hidden by the cap): not new —
    // and its history starts the day it was first SEEN, at the price the
    // site advertised then, not the day the cap stopped hiding it.
    expect(h.perUnit["102"]).toEqual([
      { t: "2026-11-14T18:00:00Z", price: 3529, term: 18 },
      { t: "2026-11-15T18:00:00Z", price: 3529, term: 18 },
    ]);
    expect(h.perUnitMeta["102"]).toEqual({
      firstSeen: "2026-11-14T18:00:00Z",
      firstPrice: 3529,
      firstTerm: 18,
      bound: "first-reading",
    });
    expect(h.perUnitMeta["103"]).toMatchObject({ firstSeen: "2026-11-15T18:00:00Z" });
    expect(h.delta?.newUnits.map((u) => u.unitNumber)).toEqual(["103"]);
    // 101's 14-month price did not move; only the headline term did.
    expect(h.delta?.priceChanges).toEqual([]);
    expect(h.focusDelta?.newUnits.map((u) => u.unitNumber)).toEqual(["103"]);

    const brief = JSON.parse(
      readFileSync(join(ROOT, "web", "public", "data", "brief.json"), "utf8"),
    ) as WeekdayBrief;
    const row = brief.buildings[0]!;
    expect(row.listings?.map((l) => [l.label, l.availableNow, l.leaseTermMonths])).toEqual([
      ["#101", true, 18],
      ["#102", false, 18],
      ["#103", false, 18],
    ]);
    expect(row.alsoListed).toHaveLength(1);
    expect(row.notices).toEqual(["Up to a $1,000 rent credit"]);
    expect(brief.summary).toMatchObject({ focusAvailable: 3, availableNow: 1, omittedOverCap: 0 });
  });

  it("reports snapshot files that fail validation instead of hiding them", () => {
    setup();
    writeSnapshot("2026-07-01T12:00:00Z", "ok", [unit("101", 2000)]);
    writeFileSync(join(ROOT, "data", "snapshots", "2026-07-02T12-00-00Z.json"), '{"schemaVersion":1,"oops":true}');
    buildData(ROOT);
    const cfg = JSON.parse(
      readFileSync(join(ROOT, "web", "public", "data", "config.json"), "utf8"),
    ) as CompiledConfig;
    expect(cfg.health?.snapshots).toBe(1);
    expect(cfg.health?.skippedSnapshots).toEqual(["2026-07-02T12-00-00Z.json"]);
    // what the site is built from is the newest snapshot that was compiled, not the newest file
    expect(cfg.health?.latestSnapshot).toBe("2026-07-01T12:00:00Z");
  });

  it("says which snapshot the site's data was built from: the newest, whatever order the files come in", () => {
    setup();
    writeSnapshot("2026-07-03T12:00:00Z", "ok", [unit("101", 2010)]);
    writeSnapshot("2026-07-01T12:00:00Z", "ok", [unit("101", 2000)]);
    writeSnapshot("2026-07-02T12:00:00Z", "error", []);
    buildData(ROOT);
    const cfg = JSON.parse(readFileSync(join(ROOT, "web", "public", "data", "config.json"), "utf8")) as CompiledConfig;
    expect(cfg.health?.latestSnapshot).toBe("2026-07-03T12:00:00Z");
    // a run in which the building could not be read is still the newest run
    rmSync(join(ROOT, "data", "snapshots", "2026-07-03T12-00-00Z.json"));
    buildData(ROOT);
    expect((JSON.parse(readFileSync(join(ROOT, "web", "public", "data", "config.json"), "utf8")) as CompiledConfig).health?.latestSnapshot).toBe(
      "2026-07-02T12:00:00Z",
    );
  });

  it("names no snapshot when there is none", () => {
    setup();
    buildData(ROOT);
    const cfg = JSON.parse(readFileSync(join(ROOT, "web", "public", "data", "config.json"), "utf8")) as CompiledConfig;
    expect(cfg.health?.snapshots).toBe(0);
    expect(cfg.health?.latestSnapshot).toBeUndefined();
  });

  it("publishes warning counts in config health", () => {
    setup();
    writeSnapshot("2026-07-01T12:00:00Z", "ok", [unit("101", 2000)]);
    writeSnapshot("2026-07-08T12:00:00Z", "error", [], "boom");
    buildData(ROOT);
    const cfg = JSON.parse(
      readFileSync(join(ROOT, "web", "public", "data", "config.json"), "utf8"),
    ) as CompiledConfig;
    expect(cfg.health?.buildings["test-bldg"]).toBe(1);
  });

  it("does not fire count-drop when omitted over-cap units explain the delta", () => {
    setup();
    writeSnapshot("2026-09-07T18:00:00Z", "ok", [
      unit("101", 2000),
      unit("102", 2000),
      unit("103", 2000),
      unit("104", 2000),
    ]);
    writeSnapshot(
      "2026-09-08T18:00:00Z",
      "ok",
      [unit("101", 2000), unit("102", 2000)],
      undefined,
      [
        {
          unitNumber: "103",
          floorplanName: "A1",
          beds: 1,
          advertisedPrice: 1800,
          leaseTermMonths: 18,
          reason: "over-cap",
        },
        {
          unitNumber: "104",
          floorplanName: "A1",
          beds: 1,
          advertisedPrice: 1800,
          leaseTermMonths: 18,
          reason: "over-cap",
        },
      ],
    );
    buildData(ROOT);
    const h = readHistory();
    expect(h.warnings.map((w) => w.code)).not.toContain("count-drop");
    expect(h.omitted).toHaveLength(2);
    expect(h.omitted[0]!.unitNumber).toBe("103");
  });

  it("writes a weekday brief.json a morning bot can consume", () => {
    setup();
    writeSnapshot("2026-09-07T18:00:00Z", "ok", [unit("101", 2000)]);
    writeSnapshot("2026-09-08T18:00:00Z", "ok", [unit("101", 1900), unit("202", 2500)]);
    buildData(ROOT);
    const brief = JSON.parse(
      readFileSync(join(ROOT, "web", "public", "data", "brief.json"), "utf8"),
    ) as WeekdayBrief;
    expect(brief.schemaVersion).toBe(1);
    expect(brief.timezone).toBe("America/Chicago");
    expect(brief.buildings).toHaveLength(1);
    expect(brief.buildings[0]!.id).toBe("test-bldg");
    expect(brief.buildings[0]!.status).toBe("ok");
    expect(brief.chicagoFrom).toBe("2026-09-07");
    expect(brief.chicagoTo).toBe("2026-09-08");
    expect(brief.buildings[0]).not.toHaveProperty("rentIsLowest");

    // A building whose site calls the rent it advertises for each apartment the lowest possible is marked so.
    setup({
      adapter: "sightmap",
      publishes: { rentIsLowest: true, lowestPossibleSentences: ["Base Rent shown is the lowest possible rental price for the selected apartment home."] },
    });
    writeSnapshot("2026-09-07T18:00:00Z", "ok", [unit("101", 2000)]);
    writeSnapshot("2026-09-08T18:00:00Z", "ok", [unit("101", 1900), unit("202", 2500)]);
    buildData(ROOT);
    const marked = JSON.parse(readFileSync(join(ROOT, "web", "public", "data", "brief.json"), "utf8")) as WeekdayBrief;
    expect(marked.buildings[0]!.rentIsLowest).toBe(true);
  });
});

describe("buildData: what the two latest unit lists alone cannot say", () => {
  const write = (ts: string, building: object): void =>
    writeFileSync(
      join(ROOT, "data", "snapshots", `${ts.replaceAll(":", "-")}.json`),
      JSON.stringify({
        schemaVersion: 1,
        timestamp: ts,
        buildings: [
          {
            buildingId: "test-bldg",
            status: "ok",
            source: { adapter: "generic", fetchedUrl: "https://example.com/" },
            units: [],
            ...building,
          },
        ],
      }),
    );
  const plan = (name: string, price: number) => ({
    unitNumber: null,
    floorplanName: name,
    beds: 0,
    baths: 1,
    sqft: null,
    price,
    availableDate: null,
  });
  const brief = (): WeekdayBrief =>
    JSON.parse(readFileSync(join(ROOT, "web", "public", "data", "brief.json"), "utf8")) as WeekdayBrief;

  it("a plan whose price is withdrawn is still listed — not removed — and is announced when the price returns", () => {
    setup();
    write("2026-10-27T18:00:00Z", { units: [plan("Studio - Unit 05", 2250), plan("Studio - Unit 01", 2475)] });
    // The site now says "Contact for Pricing" for Unit 05.
    write("2026-10-28T18:00:00Z", {
      units: [plan("Studio - Unit 01", 2475)],
      alsoListed: [{ unitNumber: null, floorplanName: "Studio - Unit 05", beds: 0, note: "Contact for Pricing" }],
    });
    buildData(ROOT);
    let h = readHistory();
    expect(h.delta!.removedUnits).toEqual([]);
    expect(h.focusDelta!.removedUnits).toEqual([]);
    // …and the dashboard can say what it last cost, and when.
    expect(h.alsoListed).toEqual([
      expect.objectContaining({
        floorplanName: "Studio - Unit 05",
        note: "Contact for Pricing",
        lastPrice: 2250,
        lastPricedAt: "2026-10-27T18:00:00Z",
      }),
    ]);

    // The price comes back: that is news, and it can be compared with the old one.
    write("2026-10-29T18:00:00Z", {
      units: [plan("Studio - Unit 01", 2475), plan("Studio - Unit 05", 2300)],
      alsoListed: [],
    });
    buildData(ROOT);
    h = readHistory();
    expect(h.delta!.newUnits.map((u) => u.floorplanName)).toEqual(["Studio - Unit 05"]);
    expect(h.delta!.pricedAgain).toEqual([
      { key: "fp:0:Studio - Unit 05", lastPrice: 2250, lastPricedAt: "2026-10-27T18:00:00Z" },
    ]);
    expect(h.delta!.relistedKeys).toBeUndefined();
    expect(h.alsoListed).toEqual([]);
    expect(brief().buildings[0]!.new).toEqual([
      expect.objectContaining({
        floorplanName: "Studio - Unit 05",
        price: 2300,
        pricedAgain: true,
        lastPrice: 2250,
        lastPricedAt: "2026-10-27T18:00:00Z",
      }),
    ]);
  });

  it("marks a unit that left and came back as a re-listing, not a first appearance", () => {
    setup();
    write("2026-08-25T18:00:00Z", { units: [unit("705", 3275), unit("602", 2790)] });
    write("2026-09-17T18:00:00Z", { units: [unit("602", 2790)] });
    write("2026-09-24T18:00:00Z", { units: [unit("602", 2790), unit("705", 3275), unit("910", 4185)] });
    buildData(ROOT);
    const h = readHistory();
    expect(h.delta!.newUnits.map((u) => u.unitNumber).sort()).toEqual(["705", "910"]);
    // 705 was listed in August; 910 is genuinely new.
    expect(h.delta!.relistedKeys).toEqual(["u:705"]);
    expect(h.focusDelta!.relistedKeys).toEqual(["u:705"]);
    expect(h.perUnitMeta["705"]!.firstSeen).toBe("2026-08-25T18:00:00Z");
    const fresh = brief().buildings[0]!.new;
    expect(fresh.find((l) => l.unitNumber === "705")).toMatchObject({
      relisted: true,
      firstSeen: "2026-08-25T18:00:00Z",
    });
    expect(fresh.find((l) => l.unitNumber === "910")!.relisted).toBeUndefined();
  });

  it("says so when the site's bot protection refused the scrape, and counts the streak", () => {
    setup();
    write("2026-11-09T18:00:00Z", { units: [unit("705", 3275)] });
    const refused = { status: "error", error: "the site's bot protection refused the request (HTTP 403)", blocked: true };
    write("2026-11-10T18:00:00Z", refused);
    write("2026-11-11T18:00:00Z", refused);
    buildData(ROOT);
    const h = readHistory();
    expect(h.lastAttempt).toEqual({
      timestamp: "2026-11-11T18:00:00Z",
      status: "error",
      error: refused.error,
      blocked: true,
      failedRuns: 2,
    });
    expect(h.warnings).toEqual([
      {
        code: "scrape-error",
        message:
          "The leasing site's bot protection refused the last scrape, so nothing new could be read. Showing data from 2026-11-09. The next scheduled run will ask again.",
      },
    ]);
    // The last good inventory is still served, dated.
    expect(h.latest!.timestamp).toBe("2026-11-09T18:00:00Z");
    expect(brief().buildings[0]).toMatchObject({ status: "error", blocked: true, listingsAsOf: "2026-11-09T18:00:00Z" });
  });

  it("explains a same-ratio repricing of every unit as a concession, not a rent cut", () => {
    setup();
    // The Leo, 10 → 12 Nov 2026: both units ×17/18 the day "half a month free" went up.
    write("2026-11-10T18:00:00Z", { units: [unit("705", 3275), unit("602", 2790)] });
    write("2026-11-12T18:00:00Z", { units: [unit("705", 3093), unit("602", 2635)] });
    buildData(ROOT);
    const w = readHistory().warnings;
    expect(w.map((x) => x.code)).toEqual(["uniform-reprice"]);
    expect(w[0]!.message).toContain("All 2 units listed in both runs were repriced by the same −5.6% at once");
    expect(w[0]!.message).toContain("netted into");

    // Ordinary, different moves are just price changes.
    setup();
    write("2026-11-10T18:00:00Z", { units: [unit("705", 3275), unit("602", 2790)] });
    write("2026-11-12T18:00:00Z", { units: [unit("705", 3200), unit("602", 2790)] });
    buildData(ROOT);
    expect(readHistory().warnings).toEqual([]);

    // Two units that shared a price and got the same cut are not "every unit by the same ratio".
    setup();
    write("2026-11-10T18:00:00Z", { units: [unit("705", 3000), unit("602", 3000)] });
    write("2026-11-12T18:00:00Z", { units: [unit("705", 2950), unit("602", 2950)] });
    buildData(ROOT);
    expect(readHistory().warnings).toEqual([]);
  });
});

describe("buildData: warnings and notes that must not vanish", () => {
  const write = (ts: string, building: object, buildingId = "test-bldg"): void =>
    writeFileSync(
      join(ROOT, "data", "snapshots", `${ts.replaceAll(":", "-")}.json`),
      JSON.stringify({
        schemaVersion: 1,
        timestamp: ts,
        buildings: [
          {
            buildingId,
            status: "ok",
            source: { adapter: "generic", fetchedUrl: "https://example.com/" },
            units: [],
            ...building,
          },
        ],
      }),
    );
  const brief = (): WeekdayBrief =>
    JSON.parse(readFileSync(join(ROOT, "web", "public", "data", "brief.json"), "utf8")) as WeekdayBrief;

  it("carries what the latest run could not read to the building's page — and only the latest run's", () => {
    setup();
    const gap = "The building’s own website refused the tracker this run (HTTP 403).";
    write("2026-11-16T18:00:00Z", { units: [unit("101", 2000)], gaps: [gap] });
    buildData(ROOT);
    expect(readHistory().gaps).toEqual([gap]);
    // the next run reads the page: nothing is reported as unread any more
    write("2026-11-17T18:00:00Z", { units: [unit("101", 2000)] });
    buildData(ROOT);
    expect(readHistory()).not.toHaveProperty("gaps");
  });

  it("warns on the building's page where its small print, as last read, is not what buildings.json records now — until they agree, whichever is brought into line", () => {
    const words = "Base Rent shown is the lowest possible rental price for the selected apartment home.";
    const start =
      "The site's small print on the lowest possible rent is not what the tracker's settings record (buildings.json, publishes.lowestPossibleSentences): ";
    const saysIt =
      "The dashboard says the site calls the rent it advertises for each apartment here the lowest possible for it (publishes.rentIsLowest): check the site, then bring the settings into line.";
    const saysItNot =
      "The dashboard does not say the site calls the rent it advertises for each apartment here the lowest possible (publishes.rentIsLowest is not set): check the site, then bring the settings into line.";
    // The sentences each run reads are kept in the snapshot and quoted, so a person can judge them.
    const unrecorded = `${start}it says “${words}” ${saysItNot}`;
    const recorded = { adapter: "sightmap", publishes: { rentIsLowest: true, lowestPossibleSentences: [words] } };
    const mismatch = (): DataWarning[] => readHistory().warnings.filter((w) => w.code === "config-mismatch");
    setup();
    write("2026-12-10T18:00:00Z", { units: [unit("101", 2000)], observed: { lowestPossibleSentences: [words] } });
    buildData(ROOT);
    expect(readHistory().warnings).toEqual([{ code: "config-mismatch", message: unrecorded }]);
    expect(brief().buildings[0]!.warnings).toEqual([{ code: "config-mismatch", message: unrecorded }]);
    // A failed run after it: the warning stands with the last reading of the site.
    write("2026-12-11T18:00:00Z", { status: "error", error: "timeout", units: [] });
    buildData(ROOT);
    expect(readHistory().warnings.map((w) => w.code)).toEqual(["scrape-error", "config-mismatch"]);
    // The owner records the sentence in buildings.json; the data is compiled again with
    // no new scrape (a push deploys at once): the warning is gone, page and brief.
    writeConfig(recorded);
    buildData(ROOT);
    expect(readHistory().warnings.map((w) => w.code)).toEqual(["scrape-error"]);
    expect(brief().buildings[0]!.warnings.map((w) => w.code)).toEqual(["scrape-error"]);
    // The next run reads them agreeing: nothing to say.
    write("2026-12-12T18:00:00Z", { units: [unit("101", 2000)], observed: { lowestPossibleSentences: [words] } });
    buildData(ROOT);
    expect(readHistory().warnings).toEqual([]);
    // The sentence taken out of buildings.json while the site, as last read, still has it: warned at once.
    writeConfig();
    buildData(ROOT);
    expect(mismatch()).toEqual([{ code: "config-mismatch", message: unrecorded }]);
    // The sentence taken out with the flag left on: refused, as no run could then say when the site stops saying it.
    writeConfig({ adapter: "sightmap", publishes: { rentIsLowest: true } });
    expect(() => buildData(ROOT)).toThrow("publishes.rentIsLowest is set, but publishes.lowestPossibleSentences records no sentence");
    // The other way round: recorded, and the latest run read a denial in its place.
    writeConfig(recorded);
    const denial = "Base Rent shown is not the lowest possible rental price.";
    write("2026-12-13T18:00:00Z", { units: [unit("101", 2000)], observed: { lowestPossibleSentences: [denial] } });
    buildData(ROOT);
    const reworded = `${start}it no longer says “${words}”, and it now says “${denial}” ${saysIt}`;
    expect(mismatch()).toEqual([{ code: "config-mismatch", message: reworded }]);
    expect(brief().buildings[0]!.warnings).toEqual([{ code: "config-mismatch", message: reworded }]);
    // A run that read nothing of it (an older snapshot, a site whose reader does not read its small print) says nothing either way.
    write("2026-12-14T18:00:00Z", { units: [unit("101", 2000)] });
    buildData(ROOT);
    expect(mismatch()).toEqual([]);
    writeConfig();
    buildData(ROOT);
    expect(mismatch()).toEqual([]);
    // A sentence the run cut short, past the 2,000 characters it reads of one: its cut is kept with the snapshot, so
    // it matches the sentence recorded in full, and is quoted as cut where it is not recorded.
    const long = `${words.slice(0, -1)}, ${"and the parking pass is extra ".repeat(70)}to the end.`;
    const { text: longCut, cut } = bounded(long);
    expect(cut).toBe(true);
    write("2026-12-15T18:00:00Z", { units: [unit("101", 2000)], observed: { lowestPossibleSentences: [longCut], cutSentences: [0] } });
    writeConfig({ adapter: "sightmap", publishes: { rentIsLowest: true, lowestPossibleSentences: [long] } });
    buildData(ROOT);
    expect(mismatch()).toEqual([]);
    writeConfig(recorded);
    buildData(ROOT);
    expect(mismatch()).toEqual([{ code: "config-mismatch", message: `${start}it no longer says “${words}”, and it now says “${longCut}…” ${saysIt}` }]);
  });

  it("keeps a warning through a second run on the same day (judged against yesterday, like the brief)", () => {
    setup();
    write("2026-11-10T18:00:00Z", { units: [unit("705", 3275), unit("602", 2790)] });
    write("2026-11-12T15:00:00Z", { units: [unit("705", 3093), unit("602", 2635)] });
    buildData(ROOT);
    expect(readHistory().warnings.map((w) => w.code)).toEqual(["uniform-reprice"]);
    // A second look the same afternoon: nothing new, but the day's story is the same.
    write("2026-11-12T21:00:00Z", { units: [unit("705", 3093), unit("602", 2635)] });
    buildData(ROOT);
    expect(readHistory().warnings.map((w) => w.code)).toEqual(["uniform-reprice"]);
    const row = brief().buildings[0]!;
    expect(row.drops.map((d) => [d.label, d.concessionLikely])).toEqual([
      ["#705", true],
      ["#602", true],
    ]);
    // The next day, with prices unchanged, it is over.
    write("2026-11-13T18:00:00Z", { units: [unit("705", 3093), unit("602", 2635)] });
    buildData(ROOT);
    expect(readHistory().warnings).toEqual([]);
  });

  it("keeps saying lease tables are missing until they are back", () => {
    setup();
    const withTable = (n: string) => ({
      ...unit(n, 2400),
      leaseTermMonths: 18,
      leaseTerms: [{ months: 12, price: 2600 }, { months: 18, price: 2400 }],
    });
    const bare = (n: string) => ({ ...unit(n, 2400), leaseTermMonths: 18 });
    write("2026-11-15T18:00:00Z", { units: [withTable("101"), withTable("102")] });
    write("2026-11-16T18:00:00Z", { units: [bare("101"), bare("102")] });
    buildData(ROOT);
    expect(readHistory().warnings.map((w) => w.code)).toEqual(["partial-data"]);
    expect(readHistory().warnings[0]!.message).toContain("the run of 2026-11-15 had them");
    // Still missing the next day: still flagged.
    write("2026-11-17T18:00:00Z", { units: [bare("101"), bare("102")] });
    buildData(ROOT);
    expect(readHistory().warnings.map((w) => w.code)).toEqual(["partial-data"]);
    // Back: clear.
    write("2026-11-18T18:00:00Z", { units: [withTable("101"), withTable("102")] });
    buildData(ROOT);
    expect(readHistory().warnings).toEqual([]);
  });

  it("reports runs of the old and the new scraper alternating as one stretch, not a row of markers", () => {
    setup();
    const capped = { unitNumber: "103", floorplanName: "A1", beds: 1, advertisedPrice: 3529, leaseTermMonths: 18, reason: "over-cap" };
    const oldRun = { units: [{ ...unit("101", 2409), leaseTermMonths: 14 }], omitted: [capped] };
    const newRun = { units: [{ ...unit("101", 2382), leaseTermMonths: 18 }, { ...unit("103", 3529), leaseTermMonths: 18 }], alsoListed: [] };
    write("2026-09-07T18:00:00Z", { units: [{ ...unit("101", 2283), leaseTermMonths: 18 }] });
    write("2026-09-08T18:00:00Z", oldRun);
    write("2026-11-14T18:00:00Z", oldRun);
    write("2026-11-15T13:55:00Z", newRun); // the new scraper, checked by hand
    write("2026-11-15T19:37:00Z", oldRun); // the schedule still runs the old one
    write("2026-11-16T12:00:00Z", newRun);
    write("2026-11-16T19:30:00Z", oldRun);
    write("2026-11-17T19:30:00Z", oldRun);
    write("2026-11-18T15:00:00Z", newRun); // merged: the new scraper from here on
    write("2026-11-19T15:00:00Z", newRun);
    buildData(ROOT);
    const changes = readHistory().methodChanges!;
    expect(changes.map((m) => [m.t, m.until])).toEqual([
      ["2026-09-08T18:00:00Z", undefined],
      ["2026-11-15T13:55:00Z", "2026-11-18T15:00:00Z"],
    ]);
    expect(changes[1]!.note).toMatch(/one method or the other/);
    expect(changes[1]!.note).toMatch(/After it: the rent the leasing site itself advertises/);
  });

  it("says which method applies after a stretch that ends on the old one", () => {
    setup();
    const capped = { unitNumber: "103", floorplanName: "A1", beds: 1, advertisedPrice: 3529, leaseTermMonths: 18, reason: "over-cap" };
    const oldRun = { units: [{ ...unit("101", 2409), leaseTermMonths: 14 }], omitted: [capped] };
    const newRun = { units: [{ ...unit("101", 2382), leaseTermMonths: 18 }], alsoListed: [] };
    write("2026-11-14T18:00:00Z", newRun);
    write("2026-11-15T13:55:00Z", oldRun);
    write("2026-11-15T19:37:00Z", newRun);
    write("2026-11-16T19:30:00Z", oldRun);
    buildData(ROOT);
    const changes = readHistory().methodChanges!;
    expect(changes).toHaveLength(1);
    expect(changes[0]!.until).toBe("2026-11-16T19:30:00Z");
    expect(changes[0]!.note).toMatch(/After it: each unit's cheapest rent for a lease of 14 months or less/);
  });

  it("marks where the stored prices changed meaning, and records the lease term behind each plan price", () => {
    setup();
    const capped = { unitNumber: "103", floorplanName: "A1", beds: 1, advertisedPrice: 3529, leaseTermMonths: 18, reason: "over-cap" };
    write("2026-09-07T18:00:00Z", { units: [{ ...unit("101", 2283), leaseTermMonths: 18 }] });
    write("2026-09-08T18:00:00Z", { units: [{ ...unit("101", 2409), leaseTermMonths: 14 }], omitted: [capped] });
    write("2026-11-14T18:00:00Z", { units: [{ ...unit("101", 2409), leaseTermMonths: 14 }], omitted: [capped] });
    write("2026-11-15T18:00:00Z", {
      units: [
        { ...unit("101", 2382), leaseTermMonths: 18, leaseTerms: [{ months: 14, price: 2409 }, { months: 18, price: 2382 }] },
        { ...unit("103", 3529), leaseTermMonths: 18 },
      ],
      alsoListed: [],
    });
    buildData(ROOT);
    const h = readHistory();
    expect(h.methodChanges?.map((m) => m.t)).toEqual(["2026-09-08T18:00:00Z", "2026-11-15T18:00:00Z"]);
    expect(h.methodChanges![0]!.note).toMatch(/14 months or less/);
    expect(h.methodChanges![1]!.note).toMatch(/the leasing site itself advertises/);
    // The plan line steps on those days; each point says which lease length it was.
    expect(h.perFloorplan["A1"]!.map((p) => [p.minPrice, p.term])).toEqual([
      [2283, 18],
      [2409, 14],
      [2409, 14],
      [2382, 18],
    ]);
    // …and the like-for-like delta knows nothing really changed.
    expect(h.delta!.priceChanges).toEqual([]);
    expect(h.delta!.newUnits).toEqual([]);
  });

  it("does not replay yesterday's news for a building the newest run did not scrape", () => {
    rmSync(ROOT, { recursive: true, force: true });
    mkdirSync(join(ROOT, "data", "snapshots"), { recursive: true });
    const b = (id: string) => ({ id, name: id, address: "x", lat: 41.9, lon: -87.63, url: "https://example.com/", adapter: "generic", geometry: { floors: 10 } });
    writeFileSync(join(ROOT, "buildings.json"), JSON.stringify({ schemaVersion: 1, buildings: [b("aaa"), b("bbb")] }));
    const both = (ts: string, a: object[], bUnits: object[]): void =>
      writeFileSync(
        join(ROOT, "data", "snapshots", `${ts.replaceAll(":", "-")}.json`),
        JSON.stringify({
          schemaVersion: 1,
          timestamp: ts,
          buildings: [
            { buildingId: "aaa", status: "ok", source: { adapter: "generic", fetchedUrl: "https://example.com/" }, units: a },
            { buildingId: "bbb", status: "ok", source: { adapter: "generic", fetchedUrl: "https://example.com/" }, units: bUnits },
          ],
        }),
      );
    both("2026-11-13T18:00:00Z", [unit("101", 2000)], [unit("201", 3000)]);
    both("2026-11-14T18:00:00Z", [unit("101", 1900)], [unit("201", 2900), unit("202", 3100)]);
    buildData(ROOT);
    expect(brief().summary).toMatchObject({ drops: 2, newListings: 1 });
    // 15 Nov: only building "aaa" is refreshed.
    write("2026-11-15T18:00:00Z", { units: [unit("101", 1900)] }, "aaa");
    buildData(ROOT);
    const day = brief();
    expect(day.summary).toMatchObject({ drops: 0, newListings: 0 });
    const stale = day.buildings.find((r) => r.id === "bbb")!;
    expect(stale).toMatchObject({ stale: true, drops: [], new: [], listingsAsOf: "2026-11-14T18:00:00Z" });
    expect(stale.listings).toHaveLength(2);
    expect(day.buildings.find((r) => r.id === "aaa")!.stale).toBeUndefined();
  });
});

describe("buildData: how far ahead of a move-in day the building lists", () => {
  const write = (ts: string, adapter: string, units: object[]) =>
    writeFileSync(
      join(ROOT, "data", "snapshots", `${ts.replaceAll(":", "-")}.json`),
      JSON.stringify({
        schemaVersion: 1,
        timestamp: ts,
        buildings: [{ buildingId: "test-bldg", status: "ok", source: { adapter, fetchedUrl: "https://example.com/" }, units }],
      }),
    );
  const dated = (unitNumber: string, availableDate: string) => ({ ...unit(unitNumber, 2000), availableDate, availableNow: false });

  it("records each apartment it watched being listed, and takes nothing from the first run by another reader", () => {
    setup();
    // Read as floor plans in the morning and as apartments from the afternoon on: the afternoon's stock is not new.
    write("2026-08-03T15:00:00Z", "playwright-generic", [{ ...unit("x", 2000), unitNumber: null, floorplanName: "Plan A" }]);
    write("2026-08-03T21:00:00Z", "sightmap", [dated("101", "2026-09-01"), dated("102", "2026-10-01")]);
    write("2026-08-04T21:00:00Z", "sightmap", [
      dated("101", "2026-09-01"),
      dated("102", "2026-10-01"),
      dated("103", "2026-11-02"), // listed today, 90 days ahead
      { ...unit("104", 2000), availableNow: true, availableDate: "2026-08-04" }, // listed today, already free
    ]);
    buildData(ROOT);
    expect(readHistory().listingLead).toEqual({ days: [90], listedWhenFree: 1, first: "2026-08-04", last: "2026-08-04" });
  });

  it("keeps the count of apartments listed only once they were free, where that is all it has watched", () => {
    setup();
    write("2026-08-03T21:00:00Z", "sightmap", [dated("101", "2026-09-01")]);
    write("2026-08-04T21:00:00Z", "sightmap", [dated("101", "2026-09-01"), { ...unit("104", 2000), availableNow: true, availableDate: "2026-08-04" }]);
    buildData(ROOT);
    expect(readHistory().listingLead).toEqual({ days: [], listedWhenFree: 1, first: null, last: null });
  });

  it("writes no record for a building it has watched nothing being listed at", () => {
    setup();
    write("2026-08-03T21:00:00Z", "sightmap", [dated("101", "2026-09-01")]);
    write("2026-08-04T21:00:00Z", "sightmap", [dated("101", "2026-09-01")]);
    buildData(ROOT);
    expect(readHistory().listingLead).toBeUndefined();
  });
});

describe("sightingsOf: when a listing was first seen, whether the tracker saw it appear, and its times off the site", () => {
  const at = (timestamp: string, units: object[], extra: Partial<OkRun> = {}) =>
    ({ timestamp, adapter: "apartments", units, alsoListed: [], ...extra }) as OkRun;
  const day = (d: number, hour = 15) => `2026-11-${String(d).padStart(2, "0")}T${hour}:00:00Z`;
  const unpriced = (unitNumber: string) => ({ unitNumber, floorplanName: "A1", beds: 1, note: "$-1" });
  const four = ["101", "102", "103", "104"];
  const stock = (...extra: string[]) => [...four, ...extra].map((n) => unit(n, 2000));

  it("knows a listing in the first run, after a run read another way, and after days not read; not one it saw appear", () => {
    const seen = sightingsOf([
      at(day(10), stock()),
      at(day(11), stock("201")),
      // read another way: a floor plan's row where its apartments were
      at(day(12), [{ ...unit("x", 2000), unitNumber: null, floorplanName: "Plan A" }], { adapter: "plans" }),
      at(day(13), stock("201", "301")),
      // read 3 days after the run before (still vouched for), then 4 days after (not)
      at(day(16), stock("201", "301", "401")),
      at(day(20), stock("201", "301", "401", "501")),
    ]);
    expect(seen.get("101")).toEqual({ firstSeen: day(10), bound: "first-reading" });
    expect(seen.get("201")).toEqual({ firstSeen: day(11) });
    expect(seen.get("fp:1:Plan A")).toEqual({ firstSeen: day(12), bound: "read-another-way" });
    expect(seen.get("301")).toEqual({ firstSeen: day(13), bound: "read-another-way" });
    expect(seen.get("401")).toEqual({ firstSeen: day(16) });
    expect(seen.get("501")).toEqual({ firstSeen: day(20), bound: "unread-gap", readBefore: day(16) });
  });

  it("keeps the bound of an apartment first read at a change of reader when the readers take turns", () => {
    // Apartments on 13 Nov, plans on 14 Nov (a reverted change), apartments again on 15 Nov.
    const plans = [{ ...unit("x", 2000), unitNumber: null, floorplanName: "Plan A" }];
    const seen = sightingsOf([
      at(day(12), plans, { adapter: "plans" }),
      at(day(13), stock()),
      at(day(14), plans, { adapter: "plans" }),
      at(day(15), stock("501")),
    ]);
    // Not listed in the run read by plans: that says nothing of whether they were there.
    expect(seen.get("101")).toEqual({ firstSeen: day(13), bound: "read-another-way" });
    expect(seen.get("501")).toEqual({ firstSeen: day(15), bound: "read-another-way" });
  });

  it("counts a listing without a price as a sighting, and records its last time off the site", () => {
    const seen = sightingsOf([
      at(day(10), stock()),
      at(day(11), stock(), { alsoListed: [unpriced("601")] }),
      at(day(12), stock("601")),
      at(day(13), stock()),
      at(day(14), stock()),
      // back without a price, then priced; then gone and back once more
      at(day(15), stock(), { alsoListed: [unpriced("601")] }),
      at(day(16), stock("601")),
      at(day(17), stock()),
      at(day(18), stock("601")),
    ]);
    expect(seen.get("601")).toEqual({ firstSeen: day(11), away: { from: day(17), back: day(18), times: 2 } });
    expect(seen.get("101")).toEqual({ firstSeen: day(10), bound: "first-reading" });
  });

  it("takes nothing as gone in a run read another way or in a run that lost half of what the one before listed", () => {
    const seen = sightingsOf([
      at(day(10), stock("601", "602", "603", "604")),
      // the old lease cap's first run, 8 Sep 2026: half the stock dropped and not recorded
      at(day(11), stock().slice(0, 3)),
      at(day(12), [{ ...unit("x", 2000), unitNumber: null, floorplanName: "Plan A" }], { adapter: "plans" }),
      at(day(13), stock("601", "602", "603", "604")),
    ]);
    for (const n of ["101", "104", "601"]) expect(seen.get(n), n).toEqual({ firstSeen: day(10), bound: "first-reading" });
  });
});

describe("buildData: what the table is told of when a unit was first seen", () => {
  const write = (ts: string, units: object[], alsoListed: object[] = []) =>
    writeFileSync(
      join(ROOT, "data", "snapshots", `${ts.replaceAll(":", "-")}.json`),
      JSON.stringify({
        schemaVersion: 1,
        timestamp: ts,
        buildings: [{ buildingId: "test-bldg", status: "ok", source: { adapter: "sightmap", fetchedUrl: "https://example.com/" }, units, alsoListed }],
      }),
    );

  it("dates a unit from its first sighting in any form, its price from the first run that priced it", () => {
    setup();
    // Old Town Park II #3004: listed at "$-1" on 2 Dec, priced from 3 Dec.
    write("2026-12-01T18:00:00Z", [unit("101", 2000), unit("102", 2100)]);
    write("2026-12-02T18:00:00Z", [unit("101", 2000), unit("102", 2100)], [{ unitNumber: "3004", floorplanName: "A1", beds: 1, note: "$-1" }]);
    write("2026-12-03T18:00:00Z", [unit("101", 2000), unit("102", 2100), { ...unit("3004", 3809), leaseTermMonths: 13 }]);
    write("2026-12-04T18:00:00Z", [unit("101", 2000), { ...unit("3004", 3809), leaseTermMonths: 13 }]);
    write("2026-12-05T18:00:00Z", [unit("101", 1950), unit("102", 2100), { ...unit("3004", 3809), leaseTermMonths: 13 }]);
    buildData(ROOT);
    const meta = readHistory().perUnitMeta;
    expect(meta["3004"]).toEqual({ firstSeen: "2026-12-02T18:00:00Z", firstPrice: 3809, firstTerm: 13, firstPricedAt: "2026-12-03T18:00:00Z" });
    expect(meta["101"]).toEqual({ firstSeen: "2026-12-01T18:00:00Z", firstPrice: 2000, bound: "first-reading" });
    expect(meta["102"]).toEqual({
      firstSeen: "2026-12-01T18:00:00Z",
      firstPrice: 2100,
      bound: "first-reading",
      away: { from: "2026-12-04T18:00:00Z", back: "2026-12-05T18:00:00Z", times: 1 },
    });
  });
});

describe("withLastPrices: what a row listed without a price last cost", () => {
  const PLAN = "Large 1BR - Unit 06";
  const alone = (beds: number | null = 1): AlsoListed => ({ unitNumber: null, floorplanName: PLAN, beds, note: "Contact for pricing" });
  const at = (timestamp: string, units: object[], adapter = "stead220-apartments") => ({ timestamp, adapter, units }) as OkRun;
  const apt = (n: string, price: number, beds = 1) => ({ ...unit(n, price), floorplanName: PLAN, beds });
  // Read by plans on 11 Dec, then apartment by apartment: on 15 Dec the plan's apartments are all let.
  const runs = [
    at("2026-12-11T15:00:00Z", [{ ...unit("x", 3450), unitNumber: null, floorplanName: PLAN }], "stead220"),
    at("2026-12-13T15:00:00Z", [apt("2206", 3780), apt("2406", 3820)]),
    at("2026-12-14T15:00:00Z", [apt("2206", 3700), apt("2406", 3650), apt("3106", 3200, 2)]),
    at("2026-12-15T15:00:00Z", []),
  ];

  it("takes a plan's last price from its apartments, the lowest in the last run that priced any", () => {
    expect(withLastPrices([alone()], runs)).toEqual([{ ...alone(), lastPrice: 3650, lastPricedAt: "2026-12-14T15:00:00Z" }]);
    // Before its apartments were listed: the plan's own row.
    expect(withLastPrices([alone()], [runs[0]!, runs[3]!])).toEqual([{ ...alone(), lastPrice: 3450, lastPricedAt: "2026-12-11T15:00:00Z" }]);
    // The same plan name with another bed count is another plan.
    expect(withLastPrices([alone(2)], runs)).toEqual([{ ...alone(2), lastPrice: 3200, lastPricedAt: "2026-12-14T15:00:00Z" }]);
    expect(withLastPrices([alone(0)], runs)).toEqual([alone(0)]);
  });

  it("takes an apartment's from that apartment alone, and leaves a row with a price or no key as it is", () => {
    const let2206: AlsoListed = { unitNumber: "2206", floorplanName: PLAN, beds: 1, note: "Contact for pricing" };
    expect(withLastPrices([let2206], runs)).toEqual([{ ...let2206, lastPrice: 3700, lastPricedAt: "2026-12-14T15:00:00Z" }]);
    const priced: AlsoListed = { ...alone(), price: 3600, note: "No apartment listed" };
    const unkeyed = alone(null);
    expect(withLastPrices([priced, unkeyed], runs)).toEqual([priced, unkeyed]);
  });
});

describe("buildData: a building read another way from one run to the next", () => {
  const write = (ts: string, adapter: string, units: object[]) =>
    writeFileSync(
      join(ROOT, "data", "snapshots", `${ts.replaceAll(":", "-")}.json`),
      JSON.stringify({
        schemaVersion: 1,
        timestamp: ts,
        buildings: [{ buildingId: "test-bldg", status: "ok", source: { adapter, fetchedUrl: "https://example.com/" }, units }],
      }),
    );
  const plan = (name: string, price: number) => ({ ...unit("x", price), unitNumber: null, floorplanName: name });
  const apt = (unitNumber: string, name: string, price: number) => ({ ...unit(unitNumber, price), floorplanName: name });

  it("compares nothing with the run before the change, and compares again from the next run", () => {
    setup();
    // One row per floor plan, then one per apartment (Stead 220, December 2026).
    write("2026-12-12T15:00:00Z", "plans", [plan("Plan A", 2000), apt("2809", "Penthouse", 3410)]);
    write("2026-12-13T15:00:00Z", "apartments", [apt("701", "Plan A", 2000), apt("1210", "Plan A", 2100), apt("2809", "Penthouse", 3300)]);
    buildData(ROOT);
    let h = readHistory();
    expect(h.delta).toEqual({
      from: null,
      to: "2026-12-13T15:00:00Z",
      newUnits: [],
      removedUnits: [],
      priceChanges: [],
      dateChanges: [],
    });
    expect(h.focusDelta).toMatchObject({ from: null, chicagoFrom: null, newUnits: [], removedUnits: [], priceChanges: [] });
    expect(h.warnings).toEqual([]);

    write("2026-12-14T15:00:00Z", "apartments", [apt("701", "Plan A", 1950), apt("2809", "Penthouse", 3300), apt("1501", "Plan A", 2050)]);
    buildData(ROOT);
    h = readHistory();
    expect(h.delta?.from).toBe("2026-12-13T15:00:00Z");
    expect(h.delta?.newUnits.map((u) => u.unitNumber)).toEqual(["1501"]);
    expect(h.delta?.removedUnits.map((u) => u.unitNumber)).toEqual(["1210"]);
    expect(h.delta?.priceChanges).toEqual([{ unitNumber: "701", floorplanName: "Plan A", from: 2000, to: 1950, beds: 1 }]);
    expect(h.delta?.relistedKeys).toBeUndefined();
    expect(h.focusDelta?.from).toBe("2026-12-13T15:00:00Z");
  });

  it("still holds the new reading to the old one, but does not call a move the change made a concession", () => {
    const run = (timestamp: string, adapter: string, share: number) => ({
      timestamp,
      adapter,
      units: ["101", "102", "103", "104"].map((n, i) => unit(n, Math.round((2000 + i * 100) * share))),
    });
    const codes = (adapter: string) =>
      computeWarnings(null, [run("2026-12-12T15:00:00Z", "plans", 1), run("2026-12-13T15:00:00Z", adapter, 0.8)]).map((w) => w.code);
    expect(codes("plans")).toEqual(["price-jump", "uniform-reprice"]);
    expect(codes("apartments")).toEqual(["price-jump"]);
  });

  it("holds a later run on the day of the change to the first run read the new way, and a run back on an old reader to that reader's last run", () => {
    const run = (timestamp: string, adapter: string, units: object[]) => ({ timestamp, adapter, units }) as OkRun;
    const apartments = (prices: number[]) => prices.map((p, i) => unit(String(101 + i), p));
    const plans = (prices: number[]) => prices.map((p, i) => plan(`Plan ${"ABCDEFGHIJ"[i]}`, p));
    const codes = (...runs: OkRun[]) => computeWarnings(null, runs).map((w) => w.code);
    const rents = [2000, 2100, 2200, 2300];
    // 9am and 2pm in Chicago on 13 Dec: the change of reader, then a later run that day.
    const before = run("2026-12-12T15:00:00Z", "plans", plans(rents));
    const change = run("2026-12-13T15:00:00Z", "apartments", apartments(rents));
    const later = (units: object[]) => run("2026-12-13T20:00:00Z", "apartments", units);
    expect(codes(before, change)).toEqual([]);
    // Every apartment 20% down at once: a concession, said of two readings made the same way.
    expect(codes(before, change, later(apartments(rents.map((r) => r * 0.8))))).toEqual(["price-jump", "uniform-reprice"]);
    // Down by about 20%, not all alike: a misreading to verify.
    expect(codes(before, change, later(apartments([1600, 1700, 1750, 1850])))).toEqual(["price-jump"]);
    // Four apartments where the first reading that day had ten: a partial read, whatever the old reading had.
    const ten = [...rents, ...rents, 2000, 2100];
    const changeOfTen = run("2026-12-13T15:00:00Z", "apartments", apartments(ten));
    expect(codes(before, changeOfTen, later(apartments(rents)))).toEqual(["count-drop"]);

    // Read by plans, by apartments, and by plans again: the plan rows are held to the plan rows.
    const byApartments = run("2026-12-13T15:00:00Z", "apartments", apartments(ten));
    const back = run("2026-12-14T15:00:00Z", "plans", plans(rents));
    expect(codes(before, byApartments)).toEqual([]);
    expect(codes(before, byApartments, back)).toEqual([]);
    expect(codes(before, byApartments, run(back.timestamp, "plans", plans([1600, 1700, 1750, 1850])))).toEqual(["price-jump"]);
    // The look-back is the 14 runs before: with no run read that way among
    // them, held to the reading before, four rows where it had ten.
    const fourteen = Array.from({ length: 14 }, (_, i) =>
      run(`2026-11-${String(10 + i).padStart(2, "0")}T15:00:00Z`, "apartments", apartments(ten)),
    );
    const plansLong = run("2026-11-09T15:00:00Z", "plans", plans(rents));
    expect(codes(plansLong, ...fourteen, back)).toEqual(["count-drop"]);
    expect(codes(plansLong, ...fourteen.slice(1), back)).toEqual([]);
  });

  it("marks the change of reader on the price chart, saying what changed", () => {
    setup();
    write("2026-12-12T15:00:00Z", "stead220", [plan("Plan A", 2000)]);
    write("2026-12-13T15:00:00Z", "stead220-apartments", [apt("701", "Plan A", 2000), apt("1210", "Plan A", 2100)]);
    write("2026-12-14T15:00:00Z", "stead220-apartments", [apt("701", "Plan A", 2000)]);
    buildData(ROOT);
    expect(readHistory().methodChanges).toEqual([
      {
        t: "2026-12-13T15:00:00Z",
        note: "From here on: each apartment at its own floor’s rent, as the site’s table of apartments shows it. Before: one row per floor plan, at its “starting from” price.",
      },
    ]);

    // The Leo on 3 Aug 2026: the general reader recorded its apartments, only without their numbers.
    setup();
    write("2026-08-03T15:24:15Z", "playwright-generic", [plan("Studio", 2350)]);
    write("2026-08-03T21:29:20Z", "leo", [apt("408", "Studio", 2350)]);
    buildData(ROOT);
    expect(readHistory().methodChanges).toEqual([
      {
        t: "2026-08-03T21:29:20Z",
        note: "From here on: each apartment, from the building’s own listings. Before: apartments, without their numbers, read by a general page reader.",
      },
    ]);

    // A change no note was written for is marked all the same.
    setup();
    write("2026-12-12T15:00:00Z", "plans", [plan("Plan A", 2000)]);
    write("2026-12-13T15:00:00Z", "apartments", [apt("701", "Plan A", 2000)]);
    buildData(ROOT);
    expect(readHistory().methodChanges).toEqual([
      {
        t: "2026-12-13T15:00:00Z",
        note: "From here on: the site read another way (by “apartments”). Before: by “plans”.",
      },
    ]);
  });

  it("marks two readers taking turns as one stretch, and a lease-cap switch as well, in order", () => {
    setup();
    const capped = { unitNumber: "103", floorplanName: "A1", beds: 1, advertisedPrice: 3529, leaseTermMonths: 18, reason: "over-cap" };
    write("2026-12-01T15:00:00Z", "plans", [plan("Plan A", 2000)]);
    write("2026-12-02T15:00:00Z", "apartments", [apt("701", "Plan A", 2000)]);
    write("2026-12-03T15:00:00Z", "plans", [plan("Plan A", 2000)]);
    write("2026-12-04T15:00:00Z", "apartments", [apt("701", "Plan A", 2000)]);
    writeFileSync(
      join(ROOT, "data", "snapshots", "2026-12-20T15-00-00Z.json"),
      JSON.stringify({
        schemaVersion: 1,
        timestamp: "2026-12-20T15:00:00Z",
        buildings: [
          {
            buildingId: "test-bldg",
            status: "ok",
            source: { adapter: "apartments", fetchedUrl: "https://example.com/" },
            units: [apt("701", "Plan A", 2000)],
            omitted: [capped],
          },
        ],
      }),
    );
    buildData(ROOT);
    const changes = readHistory().methodChanges!;
    expect(changes.map((m) => [m.t, m.until])).toEqual([
      ["2026-12-02T15:00:00Z", "2026-12-04T15:00:00Z"],
      ["2026-12-20T15:00:00Z", undefined],
    ]);
    expect(changes[0]!.note).toBe(
      "In this stretch runs read the site one way or the other, so its points are not all like for like. After it: the site read another way (by “apartments”).",
    );
    expect(changes[1]!.note).toMatch(/14 months or less/);
  });

  it("says from which run on the site has been read the way it is now", () => {
    const run = (timestamp: string, adapter?: string) => ({ timestamp, units: [], ...(adapter ? { adapter } : {}) });
    const [a, b, c, d] = ["2026-12-01T15:00:00Z", "2026-12-02T15:00:00Z", "2026-12-03T15:00:00Z", "2026-12-04T15:00:00Z"];
    expect(readSinceOf([])).toBeUndefined();
    expect(readSinceOf([run(a, "plans")])).toBeUndefined();
    expect(readSinceOf([run(a, "plans"), run(b, "plans")])).toBeUndefined();
    expect(readSinceOf([run(a, "plans"), run(b, "apartments"), run(c, "apartments")])).toBe(b);
    expect(readSinceOf([run(a, "plans"), run(b, "apartments"), run(c, "plans"), run(d, "apartments")])).toBe(d);
    expect(readSinceOf([run(a), run(b, "apartments")])).toBeUndefined();

    setup();
    write(a, "stead220", [plan("Plan A", 2000)]);
    write(b, "stead220-apartments", [apt("701", "Plan A", 2000)]);
    write(c, "stead220-apartments", [apt("701", "Plan A", 2000)]);
    buildData(ROOT);
    expect(readHistory().readSince).toBe(b);
    setup();
    write(a, "apartments", [apt("701", "Plan A", 2000)]);
    write(b, "apartments", [apt("701", "Plan A", 2000)]);
    buildData(ROOT);
    expect(readHistory().readSince).toBeUndefined();
  });
});

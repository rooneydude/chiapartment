import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  BuildingConfigSchema,
  type BuildingConfig,
  type Snapshot,
  type UnitListing,
} from "../../shared/src/types";
import { fixtureClock, makeRecorder } from "../src/fixtures";
import {
  describeRun,
  flagGroupOutages,
  loadPreviousOk,
  pickStableObservation,
  priceFormFlips,
  quarantineInvalidBuildings,
  sanitizeListings,
  scrapeOne,
  type ScrapeResult,
} from "../src/run";

const ROOT = join(tmpdir(), `chiapartment-run-${process.pid}`);
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const unit = (unitNumber: string, price: number, priceMax?: number): UnitListing => ({
  unitNumber,
  floorplanName: "A",
  beds: 1,
  baths: null,
  sqft: 700,
  price,
  ...(priceMax !== undefined ? { priceMax } : {}),
  availableDate: null,
});

const ok = (units: UnitListing[], extra: Partial<ScrapeResult> = {}): ScrapeResult => ({
  status: "ok",
  source: { adapter: "oldtownpark", fetchedUrl: "https://oldtownpark.com/" },
  units,
  ...extra,
});

describe("priceFormFlips (Old Town Park's two pricing states)", () => {
  // Observed live on 2026-11-15, six minutes apart, on the same URL.
  const yesterday = [unit("1207", 3096), unit("3907", 3546), unit("2410", 3938, 4081)];

  it("spots units that switched between a range and a different single price", () => {
    const today = [unit("1207", 3225, 3342), unit("3907", 3587, 3728), unit("2410", 3938, 4081)];
    expect(priceFormFlips(yesterday, today)).toEqual(["#1207", "#3907"]);
  });

  it("ignores ordinary price moves and new units", () => {
    const today = [unit("1207", 3050), unit("2410", 3900, 4050), unit("9999", 2000, 2100)];
    expect(priceFormFlips(yesterday, today)).toEqual([]);
    expect(priceFormFlips(null, today)).toEqual([]);
  });

  it("ignores a range appearing at an unchanged minimum", () => {
    expect(priceFormFlips([unit("1207", 3096)], [unit("1207", 3096, 3200)])).toEqual([]);
  });
});

describe("pickStableObservation", () => {
  const yesterday = [unit("1207", 3096), unit("3907", 3546)];
  const flipped = ok([unit("1207", 3225, 3342), unit("3907", 3587, 3728)]);
  const steady = ok([unit("1207", 3096), unit("3907", 3546)]);

  it("keeps the second look when it agrees with yesterday (the first caught a flip)", () => {
    const pick = pickStableObservation(yesterday, flipped, steady);
    expect(pick.picked).toBe("second");
    expect(pick.result).toBe(steady);
    expect(pick.flips).toEqual([2, 0]);
  });

  it("keeps the later look when both show the same new state (the change is real)", () => {
    const again = ok([unit("1207", 3225, 3342), unit("3907", 3587, 3728)]);
    expect(pickStableObservation(yesterday, flipped, again).result).toBe(again);
  });

  it("never trades a good first look for a failed or empty second one", () => {
    const failed: ScrapeResult = { ...ok([]), status: "error", error: "HTTP 503" };
    expect(pickStableObservation(yesterday, flipped, failed).result).toBe(flipped);
    expect(pickStableObservation(yesterday, flipped, ok([])).result).toBe(flipped);
  });

  it("keeps the first look when the second is worse", () => {
    const oneFlip = ok([unit("1207", 3225, 3342), unit("3907", 3546)]);
    expect(pickStableObservation(yesterday, oneFlip, flipped).result).toBe(oneFlip);
  });

  it("does not let a partial second look win for having fewer units to flip", () => {
    // 19 units the first time, 1 the second: fewer flips, and most of the page missing.
    const many = Array.from({ length: 19 }, (_, i) => unit(String(1000 + i), 3000 + i));
    const before = many.map((u) => ({ ...u }));
    const first = ok(many.map((u, i) => (i < 2 ? { ...u, price: u.price + 100, priceMax: u.price + 300 } : u)));
    const partial = ok([many[5]!]);
    const pick = pickStableObservation(before, first, partial);
    expect(pick.picked).toBe("first");
    expect(pick.result.units).toHaveLength(19);
    // A second look missing a unit or two is still a full look, judged on what both saw.
    const nearlyAll = ok(many.slice(0, 18));
    expect(pickStableObservation(before, first, nearlyAll).picked).toBe("second");
  });
});

describe("flagGroupOutages", () => {
  const building = (id: string, group?: string): BuildingConfig =>
    BuildingConfigSchema.parse({
      id,
      name: id,
      address: "x",
      lat: 41.9,
      lon: -87.63,
      url: "https://example.com/",
      adapter: "oldtownpark",
      ...(group ? { group } : {}),
      geometry: { floors: 10 },
    });
  const towers = [building("otp-1", "otp"), building("otp-2", "otp"), building("otp-3", "otp"), building("leo")];
  const entry = (buildingId: string, units: UnitListing[]): Snapshot["buildings"][number] => ({
    buildingId,
    ...ok(units),
  });

  it("turns 'every tower empty in one run' into scrape errors (the 2026-10-01 feed outage)", () => {
    const results = [
      { ...entry("otp-1", []), notices: ["One month free"], gaps: ["The fee guide refused the tracker."], observed: { lowestPossibleSentences: [] } },
      entry("otp-2", []),
      entry("otp-3", []),
      entry("leo", []),
    ];
    expect(flagGroupOutages(towers, results)).toEqual(["otp-1", "otp-2", "otp-3"]);
    expect(results.slice(0, 3).every((r) => r.status === "error" && /feed is probably down/.test(r.error!))).toBe(true);
    // A failed run's readings go with it: none of them is shown as the site's.
    for (const key of ["notices", "gaps", "observed"]) expect(results[0]).not.toHaveProperty(key);
    // A single small building with nothing listed is just an empty building.
    expect(results[3]).toMatchObject({ buildingId: "leo", status: "ok" });
  });

  it("accepts one fully-leased tower while its neighbours still list units", () => {
    const results = [entry("otp-1", []), entry("otp-2", [unit("0701", 4594)]), entry("otp-3", [unit("0801", 4096)])];
    expect(flagGroupOutages(towers, results)).toEqual([]);
    expect(results[0]!.status).toBe("ok");
  });

  it("still sees the outage when one tower's request fails outright and the others come back empty", () => {
    const failed: Snapshot["buildings"][number] = {
      buildingId: "otp-1",
      ...ok([]),
      status: "error",
      error: "HTTP 503",
    };
    const results = [failed, entry("otp-2", []), entry("otp-3", [])];
    expect(flagGroupOutages(towers, results)).toEqual(["otp-2", "otp-3"]);
    expect(results.map((r) => r.status)).toEqual(["error", "error", "error"]);
    // The tower that failed on its own keeps its own error.
    expect(results[0]!.error).toBe("HTTP 503");
    // Every tower failing outright is already three errors: nothing to flag.
    const allFailed = [failed, { ...failed, buildingId: "otp-2" }, { ...failed, buildingId: "otp-3" }];
    expect(flagGroupOutages(towers, allFailed)).toEqual([]);
    // One failure next to towers that list units is just one failure.
    const mixed = [failed, entry("otp-2", [unit("0701", 4594)]), entry("otp-3", [])];
    expect(flagGroupOutages(towers, mixed)).toEqual([]);
    expect(mixed[2]!.status).toBe("ok");
  });

  it("does not judge a complex from a partial run", () => {
    const results = [entry("otp-1", [])];
    expect(flagGroupOutages(towers, results)).toEqual([]);
  });

  it("does not call it an outage when a tower still lists unpriced rows", () => {
    const results = [
      entry("otp-1", []),
      entry("otp-2", []),
      {
        buildingId: "otp-3",
        ...ok([], { alsoListed: [{ unitNumber: "4003", floorplanName: "PH3-1", beds: null, note: "Contact for Pricing" }] }),
      },
    ];
    expect(flagGroupOutages(towers, results)).toEqual([]);
  });
});

describe("loadPreviousOk", () => {
  it("finds each building's most recent successful scrape, skipping failures and junk files", () => {
    const dir = join(ROOT, "prev", "data", "snapshots");
    mkdirSync(dir, { recursive: true });
    const write = (ts: string, buildings: object[]) =>
      writeFileSync(
        join(dir, `${ts.replaceAll(":", "-")}.json`),
        JSON.stringify({ schemaVersion: 1, timestamp: ts, buildings }),
      );
    const src = { adapter: "x", fetchedUrl: "https://example.com/" };
    write("2026-11-13T18:00:00Z", [
      { buildingId: "a", status: "ok", source: src, units: [unit("101", 2000)] },
      { buildingId: "b", status: "ok", source: src, units: [unit("201", 3000)] },
    ]);
    write("2026-11-14T18:00:00Z", [
      { buildingId: "a", status: "ok", source: src, units: [unit("101", 1950)] },
      { buildingId: "b", status: "error", error: "WAF", source: src, units: [] },
    ]);
    writeFileSync(join(dir, "2026-11-15T18-00-00Z.json"), '{"schemaVersion":1,"nope":true}');
    const prev = loadPreviousOk(join(ROOT, "prev"), ["a", "b", "c"]);
    expect(prev.get("a")![0]!.price).toBe(1950);
    expect(prev.get("b")![0]!.price).toBe(3000);
    expect(prev.has("c")).toBe(false);
    expect(loadPreviousOk(join(ROOT, "nowhere"), ["a"]).size).toBe(0);
  });
});

describe("loadPreviousOk with a damaged file", () => {
  it("skips a snapshot that is not valid JSON instead of aborting the scrape", () => {
    const root = join(ROOT, "damaged");
    const dir = join(root, "data", "snapshots");
    mkdirSync(dir, { recursive: true });
    const good: Snapshot = {
      schemaVersion: 1,
      timestamp: "2026-11-14T18:00:00Z",
      buildings: [{ buildingId: "a", ...ok([unit("101", 2000)]) }],
    };
    writeFileSync(join(dir, "2026-11-14T18-00-00Z.json"), JSON.stringify(good));
    writeFileSync(join(dir, "2026-11-15T18-00-00Z.json"), "");
    writeFileSync(join(dir, "2026-11-16T18-00-00Z.json"), '{"schemaVersion": 1, "timest');
    expect(loadPreviousOk(root, ["a"]).get("a")).toHaveLength(1);
  });
});

describe("fixture recorder", () => {
  it("drops payloads an earlier capture left behind, and nothing else", () => {
    const dir = join(ROOT, "fixtures");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "00-old.json"), "{}");
    writeFileSync(join(dir, "07-stale-leasing.json"), "{}");
    writeFileSync(join(dir, "README.md"), "hand-written notes stay");
    const rec = makeRecorder(dir);
    rec.record("https://example.com/api/units", '{"a":1}', "application/json");
    rec.record("https://example.com/floorplans/", "<html></html>", "text/html");
    expect(rec.flush()).toEqual([]);
    expect(readdirSync(dir).sort()).toEqual(["00-api-units.json", "01-floorplans.html", "README.md", "manifest.json"]);
  });

  it("keeps the entries added to the manifest by hand, for files a capture never writes", () => {
    const dir = join(ROOT, "fixtures-hand-added");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "00-old.json"), "{}");
    writeFileSync(join(dir, "17-unit-map.geojson"), '{"type":"FeatureCollection","features":[]}');
    const map = { match: "https://cdn.sightmap.com/assets/x.geojson", file: "17-unit-map.geojson", contentType: "application/json" };
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify([
        { match: "https://example.com/api/units", file: "00-old.json", contentType: "application/json" },
        map,
        // a hand-added entry whose file is gone, and one a capture made: neither is kept
        { match: "https://cdn.sightmap.com/assets/gone.geojson", file: "18-gone.geojson" },
        { match: "https://example.com/old-floorplans/", file: "05-old-floorplans.html" },
      ]),
    );
    const rec = makeRecorder(dir);
    // The feed names its map as SightMap's does, with "/" written "\/".
    const feed = '{"data":{"unit_map":{"geojson_url":"https:\\/\\/cdn.sightmap.com\\/assets\\/x.geojson"}}}';
    rec.record("https://example.com/api/units", feed, "application/json");
    expect(rec.flush()).toEqual([]);
    expect(JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"))).toEqual([
      { match: "https://example.com/api/units", file: "00-api-units.json", contentType: "application/json" },
      map,
    ]);
    expect(readdirSync(dir).sort()).toEqual(["00-api-units.json", "17-unit-map.geojson", "manifest.json"]);
  });

  it("leaves out an entry added by hand that the new capture no longer leads to, says so, and keeps its file", () => {
    const dir = join(ROOT, "fixtures-moved-map");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "17-unit-map.geojson"), '{"type":"FeatureCollection","features":[]}');
    writeFileSync(join(dir, "site-plan.geojson"), "{}");
    const oldMap = { match: "https://cdn.sightmap.com/assets/old.geojson", file: "17-unit-map.geojson" };
    const plan = { match: "https://example.com/site-plan?a=1&b=2", file: "site-plan.geojson" };
    writeFileSync(join(dir, "manifest.json"), JSON.stringify([oldMap, plan]));
    const rec = makeRecorder(dir);
    // The feed now names another map; a page links the plan, its "&" written "&amp;".
    rec.record("https://example.com/api/units", '{"geojson_url":"https:\\/\\/cdn.sightmap.com\\/assets\\/new.geojson"}', "application/json");
    rec.record("https://example.com/", '<a href="https://example.com/site-plan?a=1&amp;b=2">plan</a>', "text/html");
    expect(rec.flush()).toEqual([
      "the fixture 17-unit-map.geojson, added to the manifest by hand, is left out of it: nothing this capture recorded names its address (https://cdn.sightmap.com/assets/old.geojson) any more. The file is still there; fetch what the feed names now, and add it in its place.",
    ]);
    expect(JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"))).toEqual([
      { match: "https://example.com/api/units", file: "00-api-units.json", contentType: "application/json" },
      { match: "https://example.com/", file: "01-root.html", contentType: "text/html" },
      plan,
    ]);
    expect(readdirSync(dir).sort()).toEqual(["00-api-units.json", "01-root.html", "17-unit-map.geojson", "manifest.json", "site-plan.geojson"]);
  });

  it("leaves an existing capture alone when nothing was recorded", () => {
    const dir = join(ROOT, "fixtures-untouched");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "00-old.json"), "{}");
    expect(makeRecorder(dir).flush()).toEqual([]);
    expect(readdirSync(dir)).toEqual(["00-old.json"]);
  });
});

describe("fixture clock", () => {
  const folder = (name: string, clock?: string): string => {
    const dir = join(ROOT, name);
    mkdirSync(dir, { recursive: true });
    if (clock !== undefined) writeFileSync(join(dir, "clock.json"), clock);
    return dir;
  };

  it("is none for a folder without a clock.json: its pages are read by the wall clock, as ever", () => {
    const dir = folder("clock-none");
    writeFileSync(join(dir, "manifest.json"), "[]");
    expect(fixtureClock(dir)).toBeNull();
    // Nor for a folder that is not there.
    expect(fixtureClock(join(ROOT, "clock-no-such-folder"))).toBeNull();
  });

  it("is the instant its clock.json gives, whatever the wall clock says", () => {
    // The file as it is written next to the saved pages.
    const at = fixtureClock(folder("clock-good", '{ "now": "2026-12-25T18:00:00Z" }\n'));
    expect(at).toBeInstanceOf(Date);
    expect(at!.toISOString()).toBe("2026-12-25T18:00:00.000Z");
    // With its zone written another way, the same instant; with a fraction, to the fraction.
    expect(fixtureClock(folder("clock-zone", '{"now":"2026-12-25T12:00:00-06:00"}'))!.toISOString()).toBe("2026-12-25T18:00:00.000Z");
    expect(fixtureClock(folder("clock-fraction", '{"now":"2026-12-25T18:00:00.250Z"}'))!.toISOString()).toBe("2026-12-25T18:00:00.250Z");
    // Each call hands over a date of its own: one changed by its reader is not the next reader's.
    const dir = folder("clock-twice", '{ "now": "2026-12-25T18:00:00Z" }');
    const first = fixtureClock(dir)!;
    first.setUTCFullYear(2030);
    expect(fixtureClock(dir)!.toISOString()).toBe("2026-12-25T18:00:00.000Z");
  });

  it("refuses a clock.json that is there and gives no instant, naming the file", () => {
    const bad: [string, string][] = [
      ["not-json", '{ "now": "2026-12-25T18:00:00Z"'],
      ["empty", ""],
      ["no-now", '{ "then": "2026-12-25T18:00:00Z" }'],
      ["null", "null"],
      ["a-list", '["2026-12-25T18:00:00Z"]'],
      ["a-number", '{ "now": 1798221600000 }'],
      ["words", '{ "now": "Christmas Day" }'],
      // A day alone, or a time without its zone, is another moment on another machine.
      ["day-only", '{ "now": "2026-12-25" }'],
      ["no-zone", '{ "now": "2026-12-25T18:00:00" }'],
      ["american", '{ "now": "12/25/2026 18:00 UTC" }'],
      // Days and hours there are none of.
      ["february-31", '{ "now": "2026-02-31T18:00:00Z" }'],
      ["hour-25", '{ "now": "2026-12-25T25:00:00Z" }'],
    ];
    for (const [name, clock] of bad) {
      const dir = folder(`clock-bad-${name}`, clock);
      expect(() => fixtureClock(dir), name).toThrow(join(dir, "clock.json"));
      expect(() => fixtureClock(dir), name).toThrow(/^The fixture clock /);
    }
    // A clock.json that is a folder cannot be read either.
    const dir = folder("clock-bad-folder");
    mkdirSync(join(dir, "clock.json"), { recursive: true });
    expect(() => fixtureClock(dir)).toThrow(`The fixture clock ${join(dir, "clock.json")} cannot be read`);
  });
});

describe("describeRun (the CI summary and health check)", () => {
  const snap = (buildings: Snapshot["buildings"]): Snapshot => ({
    schemaVersion: 1,
    timestamp: "2026-11-16T14:20:00Z",
    buildings,
  });

  it("counts what worked and names what did not, refusals apart from failures", () => {
    const run = describeRun(
      snap([
        {
          buildingId: "a",
          ...ok([unit("101", 2000)], { source: { adapter: "x", fetchedUrl: "https://a/", requests: 17 } }),
          // Read as buildings.json records it: nothing to say.
          observed: { lowestPossibleSentences: ["Rent shown is the lowest possible."] },
        },
        {
          buildingId: "b",
          status: "error",
          error: "the site's bot protection refused the request (HTTP 403)",
          blocked: true,
          source: { adapter: "x", fetchedUrl: "https://b/", requests: 1 },
          units: [],
        },
        {
          buildingId: "c",
          status: "error",
          error: "no unit data | found\non the page",
          source: { adapter: "x", fetchedUrl: "https://c/" },
          units: [],
        },
      ]),
      [{ id: "a", publishes: { rentIsLowest: true, lowestPossibleSentences: ["Rent shown is the lowest possible."] } }, { id: "b" }, { id: "c" }],
    );
    expect(run).toMatchObject({ ok: 1, total: 3, failed: ["b", "c"] });
    expect(run.markdown).toContain("### Scrape 2026-11-16T14:20:00Z: 1/3 buildings ok");
    expect(run.markdown).toContain("| a | ok | 1 listed | 17 |");
    expect(run.markdown).toContain("| b | refused by the site |");
    // A pipe or line break in an error must not break the table.
    expect(run.markdown).toContain("| c | FAILED | no unit data \\| found on the page | ? |");
    expect(run.markdown).not.toContain("disagrees with buildings.json");
  });

  it("lists under the table where a site's small print, as read this run, is not what the buildings.json it ran with records", () => {
    const said = "Rent shown is the lowest possible.";
    const run = describeRun(
      snap([
        { buildingId: "a", ...ok([unit("101", 2000)]), observed: { lowestPossibleSentences: [said] } },
        { buildingId: "b", ...ok([unit("201", 3000)]), observed: { lowestPossibleSentences: [] } },
        { buildingId: "c", ...ok([unit("301", 3000)]), observed: { lowestPossibleSentences: [said] } },
        // A run that read nothing of it (a site whose reader does not read its small print).
        { buildingId: "d", ...ok([unit("401", 3000)]) },
      ]),
      [
        { id: "a" },
        { id: "b", publishes: { rentIsLowest: true, lowestPossibleSentences: [said] } },
        { id: "c", publishes: { rentIsLowest: true, lowestPossibleSentences: [said] } },
        { id: "d", publishes: { rentIsLowest: true, lowestPossibleSentences: [said] } },
      ],
    );
    expect(run.markdown).toContain("| a | ok | 1 listed |");
    // The tracker's words as text, each "(" and ")" escaped, so nothing in a line is taken for a link; the sentences it
    // quotes as code.
    expect(run.markdown).toContain(
      "Where a site, as read this run, disagrees with buildings.json (the dashboard goes by buildings.json until it is updated):\n\n" +
        "- a: The site's small print on the lowest possible rent is not what the tracker's settings record \\(buildings.json, publishes.lowestPossibleSentences\\): " +
        "it says “`Rent shown is the lowest possible.`” The dashboard does not say the site calls the rent it advertises for each apartment here the lowest possible \\(publishes.rentIsLowest is not set\\): " +
        "check the site, then bring the settings into line.\n" +
        "- b: The site's small print on the lowest possible rent is not what the tracker's settings record \\(buildings.json, publishes.lowestPossibleSentences\\): " +
        "it no longer says “`Rent shown is the lowest possible.`” The dashboard says the site calls the rent it advertises for each apartment here the lowest possible for it " +
        "\\(publishes.rentIsLowest\\): check the site, then bring the settings into line.\n",
    );
    expect(run.markdown).not.toContain("- c:");
    expect(run.markdown).not.toContain("- d:");
  });

  it("quotes the site's words and the config's in the summary as code: they show as written, and nothing in them works there", () => {
    // A link, a picture, a tag, a table, emphasis, maths, an emoji, a web and an e-mail address, a mention, an entity
    // and backticks: as text, each would work in the summary, or need escaping, and not all of them can be.
    const said =
      "See [the terms](https://example.com/t) ![x](y) <img src=x> | a | *lowest* possible_rent #1 ~~gone~~ {x} +1 \\ " +
      "$1,500-$2,000 and $x$ :tada: www.example.com/terms leasing@example.com @someone &amp; ``` a `b` and \n more.";
    const recorded = "Base Rent is the *lowest* possible: see www.example.com.";
    const run = describeRun(snap([{ buildingId: "a", ...ok([unit("101", 2000)]), observed: { lowestPossibleSentences: [said] } }]), [
      { id: "a", publishes: { rentIsLowest: true, lowestPossibleSentences: [recorded] } },
    ]);
    // Each in a code span whose fence is one backtick more than any run of them in it, each run of space in it, a line
    // break among them, one space; the tracker's own words around them as text.
    expect(run.markdown.split("\n").filter((line) => line.startsWith("- a: "))).toEqual([
      "- a: The site's small print on the lowest possible rent is not what the tracker's settings record " +
        "\\(buildings.json, publishes.lowestPossibleSentences\\): it no longer says “`" +
        recorded +
        "`”, and it now says “````" +
        said.replace(/\s+/g, " ") +
        "````” The dashboard says the site calls the rent it advertises for each apartment here the lowest possible for it " +
        "\\(publishes.rentIsLowest\\): check the site, then bring the settings into line.",
    ]);
    // Where one starts or ends with a backtick, a space keeps it apart from its fence (and Markdown takes it off).
    const ticked = describeRun(
      snap([
        {
          buildingId: "a",
          ...ok([unit("101", 2000)]),
          observed: { lowestPossibleSentences: ["`lowest possible` is shown", "Rent is the ``lowest`` possible `"] },
        },
      ]),
      [{ id: "a" }],
    );
    expect(ticked.markdown).toContain("it says “`` `lowest possible` is shown ``” and “``` Rent is the ``lowest`` possible ` ```”.");
  });

  it("reports a run in which nothing could be read", () => {
    const run = describeRun(
      snap([
        { buildingId: "a", status: "error", error: "fetch failed", source: { adapter: "x", fetchedUrl: "https://a/" }, units: [] },
      ]),
      [{ id: "a" }],
    );
    expect(run.ok).toBe(0);
    expect(run.failed).toEqual(["a"]);
  });

  it("names a building the run did not ask as not asked, with the reason, and counts it apart from those that failed", () => {
    const LISTING = "https://www.rentable.co/chicago-il/1250-lasalle";
    const again = "To ask again, start the “Refresh prices” run by hand with this building named (buildings: 1250-lasalle).";
    // The sentences a run writes into such a record (notAskedRecord in ../src/run.ts), with the id of the building they are for.
    const sentences = {
      refused: `Rentable refused the tracker on 2026-11-14; a listing site that has refused is not asked again until a person asks. Nothing was requested in this run. ${again}`,
      failing: `Five readings of Rentable in a row had failed by 2026-11-14; the reader stopped asking until a person asks. Nothing was requested in this run. ${again}`,
      "asked-today": "Rentable was already asked on 2026-11-16 at 8:20 AM, Chicago time; this reader asks at most once a day. Nothing was requested in this run.",
      "history-unreadable": "The record of earlier readings could not be read, so Rentable was not asked.",
    } as const;
    const notAsked = (buildingId: string, why: keyof typeof sentences, since?: string): Snapshot["buildings"][number] => ({
      buildingId,
      status: "error",
      notAsked: { why, ...(since !== undefined ? { since } : {}) },
      error: sentences[why],
      source: { adapter: "rentable", fetchedUrl: LISTING, requests: 0 },
      units: [],
    });
    const run = describeRun(
      snap([
        { buildingId: "a", ...ok([unit("101", 2000)]) },
        { buildingId: "b", status: "error", error: "fetch failed", source: { adapter: "x", fetchedUrl: "https://b/" }, units: [] },
        notAsked("1250-lasalle", "refused", "2026-11-14T14:20:00Z"),
        notAsked("stopped-failing", "failing", "2026-11-14T14:20:00Z"),
        notAsked("asked-today", "asked-today", "2026-11-16T14:20:00Z"),
        notAsked("no-record", "history-unreadable"),
      ]),
      [{ id: "a" }, { id: "b" }, { id: "1250-lasalle" }, { id: "stopped-failing" }, { id: "asked-today" }, { id: "no-record" }],
    );
    expect(run).toMatchObject({
      ok: 1,
      total: 6,
      // What the workflow's health check is handed: the building that was asked and could not be read, and no other.
      failed: ["b"],
      notAsked: ["1250-lasalle", "stopped-failing", "asked-today", "no-record"],
    });
    const lines = run.markdown.split("\n");
    expect(lines[0]).toBe("### Scrape 2026-11-16T14:20:00Z: 1/6 buildings ok, 4 not asked");
    // Each sentence whole: the way to ask again is at its end, and a cell holds 300 characters.
    expect(lines).toContain(`| 1250-lasalle | not asked: refused earlier | ${sentences.refused} | 0 |`);
    expect(lines).toContain(`| stopped-failing | not asked: its readings kept failing | ${sentences.failing} | 0 |`);
    expect(lines).toContain(`| asked-today | not asked: already asked today | ${sentences["asked-today"]} | 0 |`);
    expect(lines).toContain(`| no-record | not asked: the record of earlier readings could not be read | ${sentences["history-unreadable"]} | 0 |`);
    expect(lines).toContain("| b | FAILED | fetch failed | ? |");
    expect(lines.filter((line) => /FAILED|refused by the site/.test(line))).toEqual(["| b | FAILED | fetch failed | ? |"]);
  });

  it("marks a building that was asked again because a person named it, although its reader had stopped; and says nothing new of a run without one", () => {
    const buildings = snap([
      { buildingId: "a", ...ok([unit("101", 2000)]) },
      { buildingId: "b", status: "error", error: "fetch failed", source: { adapter: "x", fetchedUrl: "https://b/", requests: 2 }, units: [] },
      { buildingId: "c", status: "error", error: "HTTP 403", blocked: true, source: { adapter: "x", fetchedUrl: "https://c/", requests: 1 }, units: [] },
      { buildingId: "d", ...ok([unit("101", 2000)]) },
    ]);
    const config = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    const marked = describeRun(buildings, config, { askedAgain: ["a", "b", "c"] });
    expect(marked.markdown.split("\n").slice(0, 8)).toEqual([
      "### Scrape 2026-11-16T14:20:00Z: 2/4 buildings ok",
      "",
      "| Building | Result | Detail | Requests |",
      "| --- | --- | --- | --- |",
      "| a | ok, asked again by name although its reader had stopped | 1 listed | ? |",
      "| b | FAILED, asked again by name although its reader had stopped | fetch failed | 2 |",
      "| c | refused by the site, asked again by name although its reader had stopped | HTTP 403 | 1 |",
      "| d | ok | 1 listed | ? |",
    ]);
    expect(marked).toMatchObject({ ok: 2, total: 4, failed: ["b", "c"], notAsked: [] });

    // No notes, or empty ones: the summary of every run before these were there, to the letter.
    const plain = describeRun(buildings, config);
    expect(plain.markdown).toBe(describeRun(buildings, config, { askedAgain: [] }).markdown);
    expect(plain.markdown.split("\n").slice(4, 8)).toEqual([
      "| a | ok | 1 listed | ? |",
      "| b | FAILED | fetch failed | 2 |",
      "| c | refused by the site | HTTP 403 | 1 |",
      "| d | ok | 1 listed | ? |",
    ]);
    expect(plain.markdown.split("\n")[0]).toBe("### Scrape 2026-11-16T14:20:00Z: 2/4 buildings ok");
  });
});

describe("one bad row must not cost the whole run", () => {
  it("keeps the good listings and moves a malformed one to the also-listed list", () => {
    const logs: string[] = [];
    const out = sanitizeListings(
      [unit("0901", 2200), { ...unit("0509", 3774), beds: null }, { ...unit("0510", 0) }, { floorplanName: "A", beds: 1 }],
      [{ unitNumber: "4003", floorplanName: "PH", beds: null, note: "Contact for Pricing" }, { unitNumber: "x" }],
      (m) => logs.push(m),
    );
    expect(out.units.map((u) => u.unitNumber)).toEqual(["0901"]);
    expect(out.alsoListed.map((a) => [a.unitNumber, a.floorplanName, a.note])).toEqual([
      ["4003", "PH", "Contact for Pricing"],
      ["0509", "A", "Listed, but its details could not be read"],
      ["0510", "A", "Listed, but its details could not be read"],
      [null, "A", "Listed, but its details could not be read"],
    ]);
    expect(logs.join("\n")).toContain("unit 0509: the scraper produced a row that does not fit the format (beds:");
    expect(logs.join("\n")).toContain("dropped a malformed also-listed row");
  });

  it("keeps the mark of a starting price on its listing; one written any other way than true is a row that does not fit", () => {
    const logs: string[] = [];
    const out = sanitizeListings(
      [{ ...unit("0807", 2139), priceFrom: true }, unit("0808", 2200), { ...unit("0809", 2300), priceFrom: false }],
      [],
      (m) => logs.push(m),
    );
    expect(out.units.map((u) => [u.unitNumber, u.price, u.priceFrom])).toEqual([
      ["0807", 2139, true],
      ["0808", 2200, undefined],
    ]);
    // A reader marks a starting price or leaves the key out: there is no "not a starting price" to write.
    expect(out.alsoListed.map((a) => a.unitNumber)).toEqual(["0809"]);
    expect(logs.join("\n")).toContain("unit 0809: the scraper produced a row that does not fit the format (priceFrom:");
  });

  it("turns a building whose entry still does not fit into that building's error, and keeps the rest", () => {
    const snap = {
      schemaVersion: 1 as const,
      timestamp: "2026-11-16T14:20:00Z",
      buildings: [
        { buildingId: "a", ...ok([unit("101", 2000)]) },
        { buildingId: "b", ...ok([{ ...unit("201", 3000), price: -5 }]) },
      ],
    } as Snapshot;
    expect(quarantineInvalidBuildings(snap)).toEqual(["b"]);
    expect(snap.buildings.map((b) => [b.buildingId, b.status, b.units.length])).toEqual([
      ["a", "ok", 1],
      ["b", "error", 0],
    ]);
    expect(snap.buildings[1]!.error).toMatch(/does not fit the snapshot format \(units\.0\.price/);
  });

  it("keeps, in such an error, what the entry says of its reading: made on recorded pages, or over at which instant", () => {
    // Written for a building whose reader asks once, whose asks are counted from its records: the reading was made,
    // or was not, whatever became of what it read.
    const bad = ok([{ ...unit("201", 3000), price: -5 }]);
    const snap = {
      schemaVersion: 1 as const,
      timestamp: "2026-11-16T05:59:00Z",
      buildings: [
        { buildingId: "a", ...bad, askedAt: "2026-11-16T06:02:00Z" },
        { buildingId: "b", ...bad, offline: true },
        { buildingId: "c", ...bad },
      ],
    } as Snapshot;
    expect(quarantineInvalidBuildings(snap)).toEqual(["a", "b", "c"]);
    const error = expect.stringMatching(/does not fit the snapshot format \(units\.0\.price/);
    const source = { adapter: "oldtownpark", fetchedUrl: "https://oldtownpark.com/" };
    expect(snap.buildings).toEqual([
      { buildingId: "a", status: "error", error, askedAt: "2026-11-16T06:02:00Z", source, units: [] },
      { buildingId: "b", status: "error", error, offline: true, source, units: [] },
      // Every other building's is as it always was.
      { buildingId: "c", status: "error", error, source, units: [] },
    ]);
    expect(Object.keys(snap.buildings[2]!)).toEqual(["buildingId", "status", "error", "source", "units"]);
  });
});

describe("what a run records besides its units", () => {
  const building = BuildingConfigSchema.parse({
    id: "somewhere",
    name: "Somewhere",
    address: "x",
    lat: 41.9,
    lon: -87.63,
    url: "https://example.com/",
    adapter: "sightmap",
    geometry: { floors: 10 },
  });
  const opts = { fixtures: true, capture: false, commit: false, buildings: null };

  it("keeps each notice and each unread page once, and says nothing when there is nothing", async () => {
    // offline mode replays a building's recorded responses: an empty recording will do
    mkdirSync(join(ROOT, "scraper", "fixtures", building.id), { recursive: true });
    writeFileSync(join(ROOT, "scraper", "fixtures", building.id, "manifest.json"), "[]");
    const result = await scrapeOne(ROOT, building, opts, {
      id: "fake",
      scrape: async (_b, ctx) => {
        ctx.reportNotice?.("One month free");
        ctx.reportNotice?.("One month free");
        ctx.reportGap?.("The building’s own website refused the tracker this run (HTTP 403).");
        ctx.reportGap?.("The building’s own website refused the tracker this run (HTTP 403).");
        // What the site says is recorded as read — the last reading of a fact stands.
        ctx.reportObserved?.({ lowestPossibleSentences: ["Rent shown is the lowest possible."] });
        ctx.reportObserved?.({ lowestPossibleSentences: [] });
        return [unit("101", 2000)];
      },
    });
    expect(result.status).toBe("ok");
    expect(result.units).toHaveLength(1);
    expect(result.notices).toEqual(["One month free"]);
    expect(result.gaps).toEqual(["The building’s own website refused the tracker this run (HTTP 403)."]);
    expect(result.observed).toEqual({ lowestPossibleSentences: [] });

    const quiet = await scrapeOne(ROOT, building, opts, { id: "fake", scrape: async () => [unit("101", 2000)] });
    expect(quiet).not.toHaveProperty("gaps");
    expect(quiet).not.toHaveProperty("notices");
    expect(quiet).not.toHaveProperty("observed");
    expect(quiet.alsoListed).toEqual([]);
  });
});

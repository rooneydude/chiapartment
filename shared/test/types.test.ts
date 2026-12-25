import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BuildingConfigSchema,
  BuildingSnapshotSchema,
  BuildingsConfigSchema,
  SnapshotSchema,
  UnitListingSchema,
  type BuildingHistory,
} from "../src/types";

/**
 * What the schemas hold for a building read from a listing site: a rent
 * printed as a starting price, the listing site read, a run that did not
 * ask, a reader that has stopped. The schemas drop what they do not know, on
 * writing a snapshot and on every reading of one, so a field missing from
 * them would vanish without a word: each is held here to being kept, to
 * being refused in any other form, and to being absent from everything
 * written before it existed.
 */

const ROOT = join(import.meta.dirname, "..", "..");

/** A building as buildings.json has always had them. */
const building = { id: "a", name: "A", address: "1 A St", lat: 41.9, lon: -87.6, url: "https://example.com/", adapter: "x", geometry: { floors: 10 } };
/** A listing and a failed run as snapshots have always had them. */
const listing = { unitNumber: "0807", floorplanName: "Studio · 1 Bath", beds: 0, baths: 1, sqft: null, price: 2139, availableDate: "2026-12-25", availableNow: true };
const failed = { buildingId: "a", status: "error", error: "HTTP 503", source: { adapter: "x", fetchedUrl: "https://example.com/", requests: 4 }, units: [] };
const snapshotOf = (...buildings: unknown[]) => ({ schemaVersion: 1, timestamp: "2026-12-25T18:00:00Z", buildings });

const issuesOf = (result: { success: boolean; error?: { issues: { path: (string | number)[] }[] } }): string[] =>
  result.success ? [] : result.error!.issues.map((issue) => issue.path.join("."));

describe("a rent printed as a starting price (UnitListing.priceFrom)", () => {
  it("is kept by the schema, in a listing and in a whole snapshot", () => {
    expect(UnitListingSchema.parse({ ...listing, priceFrom: true })).toEqual({ ...listing, priceFrom: true });
    const snap = SnapshotSchema.parse(snapshotOf({ buildingId: "a", status: "ok", source: failed.source, units: [{ ...listing, priceFrom: true }, listing] }));
    expect(snap.buildings[0]!.units.map((u) => u.priceFrom)).toEqual([true, undefined]);
  });

  it("is true or absent, nothing else", () => {
    for (const wrong of [false, "true", "+", 1, null, {}]) {
      expect(issuesOf(UnitListingSchema.safeParse({ ...listing, priceFrom: wrong })), JSON.stringify(wrong)).toEqual(["priceFrom"]);
    }
  });

  it("is absent from a listing written without it, which reads as before", () => {
    const read = UnitListingSchema.parse(listing);
    expect(read).toEqual(listing);
    expect(read).not.toHaveProperty("priceFrom");
  });
});

describe("the listing site a building is read from (BuildingConfig.readFrom)", () => {
  const readFrom = { name: "Rentable", url: "https://www.rentable.co/chicago-il/1250-lasalle" };

  it("is kept by the schema, next to the building's own address, which stays what it was", () => {
    const read = BuildingConfigSchema.parse({ ...building, readFrom });
    expect(read.readFrom).toEqual(readFrom);
    expect(read.url).toBe("https://example.com/");
    // In buildings.json as a whole too, which is how it is loaded.
    const config = BuildingsConfigSchema.parse({ schemaVersion: 1, buildings: [{ ...building, readFrom }, { ...building, id: "b" }] });
    expect(config.buildings.map((b) => b.readFrom)).toEqual([readFrom, undefined]);
    // Spaces round the name are not part of it.
    expect(BuildingConfigSchema.parse({ ...building, readFrom: { ...readFrom, name: "  Rentable " } }).readFrom?.name).toBe("Rentable");
  });

  it("needs a name that is not empty", () => {
    for (const name of ["", "   ", "\t"]) {
      expect(issuesOf(BuildingConfigSchema.safeParse({ ...building, readFrom: { ...readFrom, name } })), JSON.stringify(name)).toEqual(["readFrom.name"]);
    }
    expect(issuesOf(BuildingConfigSchema.safeParse({ ...building, readFrom: { url: readFrom.url } }))).toEqual(["readFrom.name"]);
    expect(issuesOf(BuildingConfigSchema.safeParse({ ...building, readFrom: { ...readFrom, name: 7 } }))).toEqual(["readFrom.name"]);
  });

  it("needs a real address: one with its scheme and host, not a path or a bare host", () => {
    for (const url of ["", "Rentable", "www.rentable.co/chicago-il/1250-lasalle", "/chicago-il/1250-lasalle", "https://"]) {
      expect(issuesOf(BuildingConfigSchema.safeParse({ ...building, readFrom: { ...readFrom, url } })), JSON.stringify(url)).toEqual(["readFrom.url"]);
    }
    expect(issuesOf(BuildingConfigSchema.safeParse({ ...building, readFrom: { name: "Rentable" } }))).toEqual(["readFrom.url"]);
    // Neither a bare name nor an address alone, nor null, stands for the pair.
    for (const wrong of ["Rentable", readFrom.url, null, []]) {
      expect(issuesOf(BuildingConfigSchema.safeParse({ ...building, readFrom: wrong })), JSON.stringify(wrong)).toEqual(["readFrom"]);
    }
  });

  it("is absent from a building written without it, and buildings.json reads as it is written", () => {
    const read = BuildingConfigSchema.parse(building);
    expect(read).not.toHaveProperty("readFrom");
    expect(read.url).toBe(building.url);
    const written = JSON.parse(readFileSync(join(ROOT, "buildings.json"), "utf8")) as { buildings: { id: string; readFrom?: unknown }[] };
    const config = BuildingsConfigSchema.parse(written);
    expect(config.buildings.map((b) => [b.id, b.readFrom])).toEqual(written.buildings.map((b) => [b.id, b.readFrom]));
  });
});

describe("a run that did not ask (BuildingSnapshot.notAsked)", () => {
  /** What a run records of a building it did not ask: nothing requested, so 0 requests. */
  const notAsked = {
    buildingId: "1250-lasalle",
    status: "error",
    notAsked: true,
    error: "nothing was requested in this run",
    source: { adapter: "rentable", fetchedUrl: "https://www.rentable.co/chicago-il/1250-lasalle", requests: 0 },
    units: [],
  };

  it("is kept by the schema, with its count of no requests, in a record and in a whole snapshot", () => {
    expect(BuildingSnapshotSchema.parse(notAsked)).toEqual(notAsked);
    const snap = SnapshotSchema.parse(snapshotOf(notAsked, failed));
    expect(snap.buildings.map((b) => [b.notAsked, b.source.requests])).toEqual([
      [true, 0],
      [undefined, 4],
    ]);
  });

  it("is true or absent, nothing else", () => {
    for (const wrong of [false, "true", 1, null, {}]) {
      expect(issuesOf(BuildingSnapshotSchema.safeParse({ ...notAsked, notAsked: wrong })), JSON.stringify(wrong)).toEqual(["notAsked"]);
    }
  });

  it("is absent from a record written without it, and from every snapshot taken before it existed", () => {
    const read = BuildingSnapshotSchema.parse(failed);
    expect(read).toEqual(failed);
    expect(read).not.toHaveProperty("notAsked");
    // The oldest snapshot there is, which nothing may rewrite: read as before, with neither new field.
    const dir = join(ROOT, "data", "snapshots");
    const oldest = readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .sort()[0]!;
    const snap = SnapshotSchema.parse(JSON.parse(readFileSync(join(dir, oldest), "utf8")));
    expect(snap.buildings.length, oldest).toBeGreaterThan(0);
    expect(snap.buildings.flatMap((b) => b.units).length, oldest).toBeGreaterThan(0);
    for (const b of snap.buildings) {
      expect(b, `${oldest}: ${b.buildingId}`).not.toHaveProperty("notAsked");
      for (const u of b.units) expect(u, `${oldest}: ${b.buildingId}`).not.toHaveProperty("priceFrom");
    }
  });
});

describe("a reader that has stopped (BuildingHistory.lastAttempt.stopped)", () => {
  type LastAttempt = NonNullable<BuildingHistory["lastAttempt"]>;

  it("is said with the run its source refused it in, and is absent from a history compiled before it existed", () => {
    // Checked when the tests are type-checked: the field has this shape, and is optional.
    const stopped: LastAttempt = {
      timestamp: "2026-12-29T14:20:00Z",
      status: "error",
      error: "HTTP 503",
      failedRuns: 2,
      stopped: { since: "2026-12-27T14:20:00Z" },
    };
    const before: LastAttempt = { timestamp: "2026-12-05T21:55:33Z", status: "error", error: "HTTP 403", blocked: true, failedRuns: 1 };
    expect(stopped.stopped?.since).toBe("2026-12-27T14:20:00Z");
    expect(before.stopped).toBeUndefined();
    // A history file is read as it was written: the field comes back as it went in.
    expect((JSON.parse(JSON.stringify(stopped)) as LastAttempt).stopped).toEqual({ since: "2026-12-27T14:20:00Z" });
  });
});

import { describe, expect, it } from "vitest";
import { rentPlus, sourceOf, startingPriceNote, type Source } from "../src/source";
import { BuildingConfigSchema, UnitListingSchema } from "../src/types";

const OWN = "https://www.1250lasalle.com/";
const LISTING = "https://www.rentable.co/chicago-il/1250-lasalle";

describe("where a building's rents are read from, and what a sentence calls it", () => {
  it("is “the site”, at the building's own address, for a building read from its own leasing site", () => {
    expect(sourceOf({ url: OWN })).toEqual({ listing: false, site: "the site", Site: "The site", url: OWN });
    // Written out as absent, as a building spread into another object can have it.
    expect(sourceOf({ url: OWN, readFrom: undefined })).toEqual({ listing: false, site: "the site", Site: "The site", url: OWN });
  });

  it("is the listing site, by its name and at its page, for a building read from its listing there", () => {
    const source = sourceOf({ url: OWN, readFrom: { name: "Rentable", url: LISTING } });
    expect(source).toEqual({ listing: true, site: "Rentable", Site: "Rentable", url: LISTING });
    // The building's own site is not what was read: nothing of it is in the source.
    expect(JSON.stringify(source)).not.toContain("1250lasalle.com");
    expect(JSON.stringify(source)).not.toMatch(/the site/i);
  });

  it("takes a building as buildings.json has it, with or without a listing site", () => {
    const building = { id: "a", name: "A", address: "1 A St", lat: 41.9, lon: -87.6, url: OWN, adapter: "x", geometry: { floors: 10 } };
    expect(sourceOf(BuildingConfigSchema.parse(building))).toEqual({ listing: false, site: "the site", Site: "The site", url: OWN });
    expect(sourceOf(BuildingConfigSchema.parse({ ...building, readFrom: { name: "Rentable", url: LISTING } }))).toEqual({
      listing: true,
      site: "Rentable",
      Site: "Rentable",
      url: LISTING,
    });
  });
});

describe("a starting price", () => {
  const listing = { unitNumber: "0807", floorplanName: "Studio · 1 Bath", beds: 0, baths: 1, sqft: null, price: 2139, availableDate: null };

  it("is written with a plus after it, and no other rent is", () => {
    expect(rentPlus({ priceFrom: true })).toBe("+");
    expect(rentPlus({})).toBe("");
    expect(rentPlus({ priceFrom: undefined })).toBe("");
    // As a snapshot has them: the listing whole, read back through the schema.
    expect(rentPlus(UnitListingSchema.parse({ ...listing, priceFrom: true }))).toBe("+");
    expect(rentPlus(UnitListingSchema.parse(listing))).toBe("");
    expect(`$2,139${rentPlus({ priceFrom: true })}`).toBe("$2,139+");
  });

  it("is explained in the name of the source that printed it", () => {
    const rentable: Source = sourceOf({ url: OWN, readFrom: { name: "Rentable", url: LISTING } });
    expect(startingPriceNote(rentable)).toBe(
      "Rentable lists this as a starting price: the rent for a given move-in date and lease length can be higher.",
    );
    // Whatever the source: a sentence that starts with its name.
    expect(startingPriceNote(sourceOf({ url: OWN }))).toBe(
      "The site lists this as a starting price: the rent for a given move-in date and lease length can be higher.",
    );
  });
});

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
  const rentable = sourceOf({ url: OWN, readFrom: { name: "Rentable", url: LISTING } });
  const own = sourceOf({ url: OWN });

  it("is every rent of a building read from a listing site: each is written with a plus, and no rent of another building is", () => {
    expect(rentPlus(rentable)).toBe("+");
    expect(rentPlus(own)).toBe("");
    expect(`$2,139${rentPlus(rentable)}`).toBe("$2,139+");
    expect(`$2,139${rentPlus(own)}`).toBe("$2,139");
    // Whatever the listing site is called, and whichever page of it is read.
    expect(rentPlus(sourceOf({ url: OWN, readFrom: { name: "Another Listing Site", url: "https://listings.example.com/b/1" } }))).toBe("+");
    // As buildings.json has them, with or without a listing site.
    const building = { id: "a", name: "A", address: "1 A St", lat: 41.9, lon: -87.6, url: OWN, adapter: "x", geometry: { floors: 10 } };
    expect(rentPlus(sourceOf(BuildingConfigSchema.parse({ ...building, readFrom: { name: "Rentable", url: LISTING } })))).toBe("+");
    expect(rentPlus(sourceOf(BuildingConfigSchema.parse(building)))).toBe("");
  });

  it("goes by the building and not by the number: a rent the listing site printed without its plus is written with one too", () => {
    // What the page printed is on the listing (priceFrom), and the plus does not depend on it.
    const listing = { unitNumber: "0807", floorplanName: "Studio · 1 Bath", beds: 0, baths: 1, sqft: null, price: 2139, availableDate: null };
    const printedWithPlus = UnitListingSchema.parse({ ...listing, priceFrom: true });
    const printedBare = UnitListingSchema.parse({ ...listing, unitNumber: "0309", price: 1865 });
    expect([printedWithPlus.priceFrom, printedBare.priceFrom]).toEqual([true, undefined]);
    expect([printedWithPlus, printedBare].map((u) => `$${u.price}${rentPlus(rentable)}`)).toEqual(["$2139+", "$1865+"]);
    expect([printedWithPlus, printedBare].map((u) => `$${u.price}${rentPlus(own)}`)).toEqual(["$2139", "$1865"]);
    // Checked when the tests are type-checked: rentPlus takes the building's source and cannot be handed a listing,
    // so no call can make the plus depend on what one listing was printed with.
    const byListing = (): unknown =>
      // @ts-expect-error a listing is not a Source
      rentPlus(printedBare);
    expect(byListing).toBeTypeOf("function");
  });

  it("is explained in the name of the source that printed it", () => {
    const source: Source = rentable;
    expect(startingPriceNote(source)).toBe(
      "Rentable lists this as a starting price: the rent for a given move-in date and lease length can be higher.",
    );
    // Whatever the source: a sentence that starts with its name.
    expect(startingPriceNote(own)).toBe(
      "The site lists this as a starting price: the rent for a given move-in date and lease length can be higher.",
    );
  });
});

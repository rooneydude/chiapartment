/**
 * What a site says about itself, as read (BuildingSnapshot.observed), set
 * against what buildings.json records about it: the sentences the run's
 * summary and the building's page give where the two disagree.
 */
import { describe, expect, it } from "vitest";
import { siteDisagreements } from "../src/observed";

describe("siteDisagreements", () => {
  const words = "Base Rent shown is the lowest possible rental price for the selected apartment home.";
  const saysIt =
    "The site's small print calls each rent it lists the lowest possible for the apartment, but the tracker's settings do not record that (buildings.json, publishes.rentIsLowest), so the dashboard does not say it.";
  const saysItNot =
    "The tracker's settings record that the site calls each rent it lists the lowest possible for the apartment (buildings.json, publishes.rentIsLowest), but its small print did not say so when last read; the dashboard says it.";

  it("says nothing where the site and buildings.json agree, or where the site was not read for it", () => {
    expect(siteDisagreements({ rentIsLowest: true, rentIsLowestSentence: words }, { rentIsLowest: true })).toEqual([]);
    expect(siteDisagreements({ rentIsLowest: false }, undefined)).toEqual([]);
    expect(siteDisagreements({ rentIsLowest: false }, { rentIsLowest: false })).toEqual([]);
    expect(siteDisagreements({ rentIsLowest: false }, {})).toEqual([]);
    expect(siteDisagreements(undefined, { rentIsLowest: true })).toEqual([]);
    expect(siteDisagreements({}, { rentIsLowest: true })).toEqual([]);
  });

  it("quotes the small print's own words where it says it and buildings.json does not", () => {
    expect(siteDisagreements({ rentIsLowest: true, rentIsLowestSentence: words }, undefined)).toEqual([`${saysIt} Its words: “${words}”`]);
    expect(siteDisagreements({ rentIsLowest: true, rentIsLowestSentence: words }, { rentIsLowest: false })).toEqual([
      `${saysIt} Its words: “${words}”`,
    ]);
    expect(siteDisagreements({ rentIsLowest: true }, {})).toEqual([saysIt]);
  });

  it("quotes the nearest the small print came where buildings.json records it and the small print no longer says it", () => {
    const denial = "Base Rent shown is not the lowest possible rental price.";
    expect(siteDisagreements({ rentIsLowest: false, rentIsLowestSentence: denial }, { rentIsLowest: true })).toEqual([
      `${saysItNot} The nearest it came: “${denial}”`,
    ]);
    expect(siteDisagreements({ rentIsLowest: false }, { rentIsLowest: true })).toEqual([saysItNot]);
  });
});

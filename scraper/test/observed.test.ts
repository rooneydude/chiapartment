/**
 * What a site's small print says of the lowest possible rent, as read
 * (BuildingSnapshot.observed), set against the sentences buildings.json
 * records as last read by a person (publishes.lowestPossibleSentences): the
 * warning the run's summary and the building's page give where they differ.
 */
import { describe, expect, it } from "vitest";
import { kept } from "../src/adapters/smallPrint";
import { siteDisagreements } from "../src/observed";

describe("siteDisagreements", () => {
  const sinclair = "Base Rent shown is the lowest possible rental price for the selected apartment home.";
  const start =
    "The site's small print on the lowest possible rent is not what the tracker's settings record (buildings.json, publishes.lowestPossibleSentences): ";
  const saysIt =
    "The dashboard says each rent the site lists here is the lowest possible for the apartment (publishes.rentIsLowest): check the site, then bring the settings into line.";
  const saysItNot =
    "The dashboard does not say rents listed here are the lowest possible (publishes.rentIsLowest is not set): check the site, then bring the settings into line.";
  const recorded = { rentIsLowest: true, lowestPossibleSentences: [sinclair] };

  it("says nothing where the site says what buildings.json records, or was not read for it", () => {
    expect(siteDisagreements({ lowestPossibleSentences: [sinclair] }, recorded)).toEqual([]);
    expect(siteDisagreements({ lowestPossibleSentences: [] }, undefined)).toEqual([]);
    expect(siteDisagreements({ lowestPossibleSentences: [] }, {})).toEqual([]);
    expect(siteDisagreements({ lowestPossibleSentences: [] }, { rentIsLowest: true, lowestPossibleSentences: [] })).toEqual([]);
    // Not read: an older snapshot, or a site whose reader does not read its small print.
    expect(siteDisagreements(undefined, recorded)).toEqual([]);
    expect(siteDisagreements({}, recorded)).toEqual([]);
  });

  it("goes by the words, not their case, spacing, quotation marks, closing stop or figures", () => {
    for (const read of [
      "base rent  shown is the “lowest possible” rental price for the selected apartment home",
      "Base Rent shown is the lowest possible rental price for the selected apartment home!",
    ]) {
      expect(siteDisagreements({ lowestPossibleSentences: [read] }, recorded), read).toEqual([]);
    }
    expect(
      siteDisagreements(
        { lowestPossibleSentences: ["Rents as of 12/12/2026 are the lowest possible."] },
        { lowestPossibleSentences: ["Rents as of 12/11/2026 are the lowest possible."] },
      ),
    ).toEqual([]);
    // A sentence kept cut short matches the one recorded in full.
    const long = `${sinclair.slice(0, -1)}, ${"and the parking pass is extra ".repeat(8)}to the end.`;
    expect(siteDisagreements({ lowestPossibleSentences: [kept(long)] }, { rentIsLowest: true, lowestPossibleSentences: [long] })).toEqual([]);
  });

  it("quotes a sentence the site now has that buildings.json does not record", () => {
    expect(siteDisagreements({ lowestPossibleSentences: [sinclair] }, undefined)).toEqual([`${start}it says “${sinclair}”. ${saysItNot}`]);
    expect(siteDisagreements({ lowestPossibleSentences: [sinclair] }, { rentIsLowest: true })).toEqual([`${start}it says “${sinclair}”. ${saysIt}`]);
    const denial = "Rent shown is not the lowest possible.";
    expect(siteDisagreements({ lowestPossibleSentences: [sinclair, denial] }, recorded)).toEqual([`${start}it says “${denial}”. ${saysIt}`]);
  });

  it("quotes a sentence buildings.json records that the site no longer has, and what it has in its place", () => {
    expect(siteDisagreements({ lowestPossibleSentences: [] }, recorded)).toEqual([`${start}it no longer says “${sinclair}”. ${saysIt}`]);
    const reworded = "Base Rent shown is not the lowest possible rental price for the selected apartment home.";
    expect(siteDisagreements({ lowestPossibleSentences: [reworded] }, recorded)).toEqual([
      `${start}it no longer says “${sinclair}”, and it now says “${reworded}”. ${saysIt}`,
    ]);
    expect(siteDisagreements({ lowestPossibleSentences: [reworded] }, { lowestPossibleSentences: [sinclair] })).toEqual([
      `${start}it no longer says “${sinclair}”, and it now says “${reworded}”. ${saysItNot}`,
    ]);
  });

  it("quotes three sentences at most, and counts the rest", () => {
    const plan = (letter: string) => `Plan ${letter} has the lowest possible rent.`;
    expect(siteDisagreements({ lowestPossibleSentences: ["A", "B"].map(plan) }, undefined)).toEqual([
      `${start}it says “${plan("A")}” and “${plan("B")}”. ${saysItNot}`,
    ]);
    expect(siteDisagreements({ lowestPossibleSentences: ["A", "B", "C"].map(plan) }, undefined)).toEqual([
      `${start}it says “${plan("A")}”, “${plan("B")}” and “${plan("C")}”. ${saysItNot}`,
    ]);
    expect(siteDisagreements({ lowestPossibleSentences: ["A", "B", "C", "D", "E"].map(plan) }, undefined)).toEqual([
      `${start}it says “${plan("A")}”, “${plan("B")}”, “${plan("C")}” and 2 more. ${saysItNot}`,
    ]);
  });
});

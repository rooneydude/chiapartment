/**
 * What a site's small print says of the lowest possible rent, as read
 * (BuildingSnapshot.observed), set against the sentences buildings.json
 * records as last read by a person (publishes.lowestPossibleSentences): the
 * warning the run's summary and the building's page give where they differ.
 * And what buildings.json may record there at all, as loading it checks.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adapters } from "../src/adapters/index";
import { bounded, SENTENCES_KEPT } from "../src/adapters/smallPrint";
import { recordedSmallPrintProblems, siteDisagreements } from "../src/observed";
import { loadConfig } from "../src/run";

const REPO = join(import.meta.dirname, "..", "..");
const sinclair = "Base Rent shown is the lowest possible rental price for the selected apartment home.";
/** Plan A's sentence, Plan B's, and so on: as many as a run reads, and one more. */
const plans = Array.from({ length: SENTENCES_KEPT + 1 }, (_, i) => `Plan ${String.fromCharCode(65 + i)} has the lowest possible rent.`);
/** The Sinclair's sentence run on past the 2,000 characters a run reads of one, and as a run reads it: cut short. */
const long = `${sinclair.slice(0, -1)}, ${"and the parking pass is extra ".repeat(70)}to the end.`;
const longCut = bounded(long).text;

describe("siteDisagreements", () => {
  const start =
    "The site's small print on the lowest possible rent is not what the tracker's settings record (buildings.json, publishes.lowestPossibleSentences): ";
  const saysIt =
    "The dashboard says the site calls the rent it advertises for each apartment here the lowest possible for it (publishes.rentIsLowest): check the site, then bring the settings into line.";
  const saysItNot =
    "The dashboard does not say the site calls the rent it advertises for each apartment here the lowest possible (publishes.rentIsLowest is not set): check the site, then bring the settings into line.";
  const recorded = { rentIsLowest: true, lowestPossibleSentences: [sinclair] };

  it("says nothing where the site says what buildings.json records, or was not read for it", () => {
    expect(siteDisagreements({ lowestPossibleSentences: [sinclair] }, recorded)).toEqual([]);
    expect(siteDisagreements({ lowestPossibleSentences: [] }, undefined)).toEqual([]);
    expect(siteDisagreements({ lowestPossibleSentences: [] }, {})).toEqual([]);
    expect(siteDisagreements({ lowestPossibleSentences: [] }, { lowestPossibleSentences: [] })).toEqual([]);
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
    // A sentence the run cut short matches the one recorded in full, and the one recorded as a warning quotes it.
    expect(longCut).not.toBe(long);
    for (const recordedLong of [long, `${longCut}…`]) {
      expect(siteDisagreements({ lowestPossibleSentences: [longCut], cutSentences: [0] }, { lowestPossibleSentences: [recordedLong] })).toEqual([]);
    }
  });

  it("goes by every word of a long sentence, and by the cut a run records, not by a sentence's own “…”", () => {
    // The sixth check's cases. A change past 240 characters, where runs once cut a sentence short:
    const opening = `Base Rent shown, which includes the required monthly fees ${"and the charges listed in the lease ".repeat(5)}for the home you select,`;
    const claim = `${opening} is the lowest possible rental price.`;
    const denial = `${opening} is not the lowest possible rental price.`;
    expect(siteDisagreements({ lowestPossibleSentences: [denial] }, { lowestPossibleSentences: [claim] })).toEqual([
      `${start}it no longer says “${claim}”, and it now says “${denial}” ${saysItNot}`,
    ]);
    // Without its cut recorded, a sentence the run cut short is one that ends there, and quoted as such.
    expect(siteDisagreements({ lowestPossibleSentences: [longCut] }, { lowestPossibleSentences: [long] })).toEqual([
      `${start}it no longer says “${long}”, and it now says “${longCut}”. ${saysItNot}`,
    ]);
    // A cut recorded for another sentence is not this one's.
    expect(siteDisagreements({ lowestPossibleSentences: [plans[0]!, longCut], cutSentences: [0] }, { lowestPossibleSentences: [plans[0]!, long] })).toEqual([
      `${start}it no longer says “${long}”, and it now says “${longCut}”. ${saysItNot}`,
    ]);
    // Cut short, a sentence matches any that starts with its words: here The Sinclair's, said to be cut, the long one.
    expect(siteDisagreements({ lowestPossibleSentences: [sinclair], cutSentences: [0] }, { lowestPossibleSentences: [long] })).toEqual([]);
    // A site's sentence ending "...": its closing stop, so not the same as one that goes on.
    const trailing = `${sinclair.slice(0, -1)}\u2026`;
    const goesOn = `${sinclair.slice(0, -1)}, except where it is not.`;
    expect(siteDisagreements({ lowestPossibleSentences: [trailing] }, { lowestPossibleSentences: [goesOn] })).toEqual([
      `${start}it no longer says “${goesOn}”, and it now says “${trailing}” ${saysItNot}`,
    ]);
  });

  it("quotes a sentence the site now has that buildings.json does not record", () => {
    expect(siteDisagreements({ lowestPossibleSentences: [sinclair] }, undefined)).toEqual([`${start}it says “${sinclair}” ${saysItNot}`]);
    const denial = "Rent shown is not the lowest possible.";
    expect(siteDisagreements({ lowestPossibleSentences: [sinclair, denial] }, recorded)).toEqual([`${start}it says “${denial}” ${saysIt}`]);
  });

  it("quotes a sentence buildings.json records that the site no longer has, and what it has in its place", () => {
    expect(siteDisagreements({ lowestPossibleSentences: [] }, recorded)).toEqual([`${start}it no longer says “${sinclair}” ${saysIt}`]);
    const reworded = "Base Rent shown is not the lowest possible rental price for the selected apartment home.";
    expect(siteDisagreements({ lowestPossibleSentences: [reworded] }, recorded)).toEqual([
      `${start}it no longer says “${sinclair}”, and it now says “${reworded}” ${saysIt}`,
    ]);
    expect(siteDisagreements({ lowestPossibleSentences: [reworded] }, { lowestPossibleSentences: [sinclair] })).toEqual([
      `${start}it no longer says “${sinclair}”, and it now says “${reworded}” ${saysItNot}`,
    ]);
  });

  it("quotes a sentence the run cut short as far as it read, and marks it so", () => {
    expect(siteDisagreements({ lowestPossibleSentences: [longCut], cutSentences: [0] }, undefined)).toEqual([
      `${start}it says “${longCut}…” ${saysItNot}`,
    ]);
    expect(siteDisagreements({ lowestPossibleSentences: [sinclair, longCut], cutSentences: [1] }, { lowestPossibleSentences: [plans[0]!] })).toEqual([
      `${start}it no longer says “${plans[0]}”, and it now says “${sinclair}” and “${longCut}…” ${saysItNot}`,
    ]);
  });

  it("quotes every sentence, for a person to copy, as many as a run reads", () => {
    expect(siteDisagreements({ lowestPossibleSentences: plans.slice(0, 2) }, undefined)).toEqual([
      `${start}it says “${plans[0]}” and “${plans[1]}” ${saysItNot}`,
    ]);
    expect(siteDisagreements({ lowestPossibleSentences: plans.slice(0, 5) }, undefined)).toEqual([
      `${start}it says “${plans[0]}”, “${plans[1]}”, “${plans[2]}”, “${plans[3]}” and “${plans[4]}” ${saysItNot}`,
    ]);
    const all = plans.slice(0, SENTENCES_KEPT);
    expect(siteDisagreements({ lowestPossibleSentences: all }, undefined)).toEqual([
      `${start}it says ${all.slice(0, -1).map((s) => `“${s}”`).join(", ")} and “${all.at(-1)}” ${saysItNot}`,
    ]);
  });

  it("ends what it quotes with a stop only where the last sentence quoted has none of its own", () => {
    for (const [sentence, end] of [
      ["Rent shown is the lowest possible", "”."],
      ["Rent shown is the lowest possible;", "”."],
      ["Rent shown is the lowest possible.", "”"],
      ["Is rent shown the lowest possible?", "”"],
      ["Rent shown is the lowest possible!", "”"],
      ["Rent shown is the lowest possible…", "”"],
      ['Rent shown is the "lowest possible."', "”"],
      ["(Rent shown is the lowest possible.)", "”"],
    ] as const) {
      expect(siteDisagreements({ lowestPossibleSentences: [sentence] }, undefined), sentence).toEqual([
        `${start}it says “${sentence}${end} ${saysItNot}`,
      ]);
    }
    // The last sentence quoted, wherever it stands.
    const bare = "Rent shown is the lowest possible";
    expect(siteDisagreements({ lowestPossibleSentences: [bare] }, { lowestPossibleSentences: [sinclair] })).toEqual([
      `${start}it no longer says “${sinclair}”, and it now says “${bare}”. ${saysItNot}`,
    ]);
    expect(siteDisagreements({ lowestPossibleSentences: [sinclair] }, { lowestPossibleSentences: [bare] })).toEqual([
      `${start}it no longer says “${bare}”, and it now says “${sinclair}” ${saysItNot}`,
    ]);
  });

  it("sets out each sentence it quotes as asked, with a stop after the last only where it has none of its own", () => {
    // As the run's summary sets them out, each as code.
    const angled = (sentence: string) => `<${sentence}>`;
    const bare = "Rent shown is the lowest possible";
    expect(siteDisagreements({ lowestPossibleSentences: [bare] }, { lowestPossibleSentences: [sinclair] }, angled)).toEqual([
      `${start}it no longer says <${sinclair}>, and it now says <${bare}>. ${saysItNot}`,
    ]);
    expect(siteDisagreements({ lowestPossibleSentences: [sinclair, plans[0]!] }, undefined, angled)).toEqual([
      `${start}it says <${sinclair}> and <${plans[0]}> ${saysItNot}`,
    ]);
    // The last sentence quoted decides, not the first: among those it says, and among those it no longer says.
    expect(siteDisagreements({ lowestPossibleSentences: [sinclair, bare] }, undefined, angled)).toEqual([
      `${start}it says <${sinclair}> and <${bare}>. ${saysItNot}`,
    ]);
    expect(siteDisagreements({ lowestPossibleSentences: [] }, { lowestPossibleSentences: [bare, sinclair] }, angled)).toEqual([
      `${start}it no longer says <${bare}> and <${sinclair}> ${saysItNot}`,
    ]);
    // Its own stop may sit inside a quotation mark or a bracket, curly or straight.
    for (const own of ["“the lowest possible.”", "‘the lowest possible.’", '"the lowest possible."', "(the lowest possible.)"]) {
      const sentence = `Rent shown is ${own}`;
      expect(siteDisagreements({ lowestPossibleSentences: [sentence] }, undefined, angled), own).toEqual([
        `${start}it says <${sentence}> ${saysItNot}`,
      ]);
    }
  });
});

describe("recordedSmallPrintProblems", () => {
  const at = (adapter: string, lowestPossibleSentences?: string[]) => ({
    id: "x",
    adapter,
    publishes: lowestPossibleSentences && { lowestPossibleSentences },
  });
  const field = "x: publishes.lowestPossibleSentences";

  it("finds nothing wrong where none is recorded, or each is one sentence a run reads from SightMap", () => {
    expect(recordedSmallPrintProblems(at("sightmap"), true)).toEqual([]);
    expect(recordedSmallPrintProblems(at("sightmap", []), true)).toEqual([]);
    expect(recordedSmallPrintProblems(at("leo"), false)).toEqual([]);
    expect(recordedSmallPrintProblems(at("leo", []), false)).toEqual([]);
    expect(recordedSmallPrintProblems(at("sightmap", [sinclair]), true)).toEqual([]);
    expect(recordedSmallPrintProblems(at("sightmap", plans.slice(0, SENTENCES_KEPT)), true)).toEqual([]);
    // A sentence that points back is read with the one before it, so the two recorded together are one.
    expect(recordedSmallPrintProblems(at("sightmap", ["Prices change daily. It is the lowest possible."]), true)).toEqual([]);
    // Written with a page's marks, it is read as its words.
    expect(recordedSmallPrintProblems(at("sightmap", ["Base Rent shown is the **lowest&nbsp;possible** rental price."]), true)).toEqual([]);
    // Longer than a run reads whole: the run's, cut short, matches it; and so does it recorded as a warning quotes it.
    expect(recordedSmallPrintProblems(at("sightmap", [long, `${longCut}…`]), true)).toEqual([]);
    // Long, but not that long: read whole.
    const longish = `${sinclair.slice(0, -1)}, ${"and the parking pass is extra ".repeat(8)}to the end.`;
    expect(recordedSmallPrintProblems(at("sightmap", [longish]), true)).toEqual([]);
  });

  it("refuses any where the building's adapter does not read the small print", () => {
    expect(recordedSmallPrintProblems(at("leo", [sinclair]), false)).toEqual([
      `${field} records the site's small print, but the "leo" adapter does not read it (only SightMap's does), so nothing would check it`,
    ]);
  });

  it("refuses more sentences than a run reads", () => {
    expect(recordedSmallPrintProblems(at("sightmap", plans), true)).toEqual([
      `${field} records 21 sentences, but a run reads at most 20 from a site, so the rest would always read as gone`,
    ]);
  });

  it("refuses a sentence a run would never read as it is written", () => {
    const offer = "Rents are the lowest we can offer.";
    expect(recordedSmallPrintProblems(at("sightmap", ["x", sinclair, offer]), true)).toEqual([
      `${field}[0] has none of the claim's words a run looks for ("lowest possible" and the like), so a run would never read it: “x”`,
      `${field}[2] has none of the claim's words a run looks for ("lowest possible" and the like), so a run would never read it: “${offer}”`,
    ]);
    const withMore = `${sinclair} Fees are extra.`;
    const two = `${plans[0]} ${plans[1]}`;
    // The first cut short where a run reads it, which still matches the whole: the second would be new on every run.
    const longThenTwo = `${long} ${plans[1]}`;
    const not = "is not one sentence as a run reads it, so every run would quote it as gone or the site's as new: from";
    expect(recordedSmallPrintProblems(at("sightmap", [withMore, two, longThenTwo]), true)).toEqual([
      `${field}[0] ${not} “${withMore}” a run reads “${sinclair}”`,
      `${field}[1] ${not} “${two}” a run reads “${plans[0]}” and “${plans[1]}”`,
      `${field}[2] ${not} “${longThenTwo}” a run reads “${longCut}…” and “${plans[1]}”`,
    ]);
  });
});

describe("loading buildings.json", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("refuses small print recorded where no run would read it, naming each building", () => {
    const config = JSON.parse(readFileSync(join(REPO, "buildings.json"), "utf8"));
    const named = (adapter: string) => {
      const b = config.buildings.find((c: { adapter: string }) => c.adapter === adapter);
      b.publishes = { ...b.publishes, lowestPossibleSentences: [sinclair] };
      return `${b.id}: publishes.lowestPossibleSentences records the site's small print, but the "${adapter}" adapter does not read it (only SightMap's does), so nothing would check it`;
    };
    // In the order buildings.json lists them.
    const problems = [named("leo"), named("stead220")];
    dir = mkdtempSync(join(tmpdir(), "small-print-"));
    writeFileSync(join(dir, "buildings.json"), JSON.stringify(config));
    expect(() => loadConfig(dir!)).toThrow(`buildings.json: ${problems.join("; ")}`);
  });

  it("loads the committed buildings.json, every sentence it records one a run reads", () => {
    const config = loadConfig(REPO);
    expect(config.buildings.some((b) => (b.publishes?.lowestPossibleSentences ?? []).length > 0)).toBe(true);
    for (const b of config.buildings) {
      expect(recordedSmallPrintProblems(b, adapters[b.adapter]?.readsSmallPrint === true), b.id).toEqual([]);
    }
    // SightMap's is the one reader that reads the small print.
    expect(Object.keys(adapters).filter((id) => adapters[id]!.readsSmallPrint)).toEqual(["sightmap"]);
  });
});

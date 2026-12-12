import type { BuildingConfig, BuildingSnapshot } from "../../shared/src/types";
import { readSmallPrint, sameSentence, SENTENCES_KEPT, type SmallPrintReading } from "./adapters/smallPrint";

/** What a run read of the facts buildings.json records under `publishes` (BuildingSnapshot.observed). */
export type Observed = NonNullable<BuildingSnapshot["observed"]>;

/** How a warning sets out a sentence it quotes (siteDisagreements): by default in quotation marks, as written. */
export type Quote = (sentence: string) => string;
const inQuotationMarks: Quote = (sentence) => `“${sentence}”`;

/** Sentences quoted in a warning, every one, for a person to copy: “A”, “B” and “C”. */
function quoted(sentences: readonly string[], quote: Quote = inQuotationMarks): string {
  const shown = sentences.map((sentence) => quote(sentence));
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}` : shown.join("");
}

/** The sentences of a reading as a warning quotes them: each as read, one a run cut short with "…" after it. */
function shown(reading: SmallPrintReading): string[] {
  return reading.sentences.map((s, i) => (reading.cut.includes(i) ? `${s}…` : s));
}

/**
 * Where the site, as read (BuildingSnapshot.observed), differs from what
 * buildings.json records about it (`publishes`): one plain sentence per
 * fact, none where they agree or the run read nothing.
 *
 * The one fact read is the small print's sentences that speak of the lowest
 * possible rent (readSmallPrint in ./adapters/smallPrint.ts), set against
 * the ones buildings.json records as last read by a person
 * (publishes.lowestPossibleSentences). Where any is gone or new, the
 * warning quotes every one gone and every one new (one the run cut short,
 * as far as it read, with "…" after it: observed.cutSentences), and says
 * what the dashboard says (publishes.rentIsLowest), for a person to check
 * the site and bring the settings into line: what the sentences mean is not
 * worked out here. So a flag taken out while the site still makes the
 * claim, its sentence still recorded, is not seen: whether a sentence makes
 * the claim or denies it is for the person who records it.
 *
 * Worked out against the config of the moment wherever it is shown: the
 * building's page, its card and brief.json each time the data is compiled,
 * and the run's summary at the end of the run. So a warning goes as soon as
 * buildings.json is brought into line, without waiting for a scrape. Each
 * sentence is quoted as `quote` sets it out: in quotation marks, as
 * written, but for the run's summary, which sets each as code (describeRun
 * in ./run.ts).
 */
export function siteDisagreements(
  observed: Observed | undefined,
  publishes: BuildingConfig["publishes"],
  quote: Quote = inQuotationMarks,
): string[] {
  const read = observed?.lowestPossibleSentences;
  if (read === undefined) return [];
  const reading: SmallPrintReading = { sentences: read, cut: observed?.cutSentences ?? [] };
  const recorded = publishes?.lowestPossibleSentences ?? [];
  const gone = recorded.filter((r) => !read.some((s, i) => sameSentence(s, r, reading.cut.includes(i))));
  const added = shown(reading).filter((_, i) => !recorded.some((r) => sameSentence(read[i]!, r, reading.cut.includes(i))));
  if (gone.length === 0 && added.length === 0) return [];
  const changes = [
    ...(gone.length > 0 ? [`it no longer says ${quoted(gone, quote)}`] : []),
    ...(added.length > 0 ? [`it ${gone.length > 0 ? "now " : ""}says ${quoted(added, quote)}`] : []),
  ];
  const dashboard =
    publishes?.rentIsLowest === true
      ? "The dashboard says the site calls the rent it advertises for each apartment here the lowest possible for it (publishes.rentIsLowest)"
      : "The dashboard does not say the site calls the rent it advertises for each apartment here the lowest possible (publishes.rentIsLowest is not set)";
  const said = changes.join(", and ");
  // A quote that ends its sentence (the last one quoted) ends this one: no second stop after it, nor after a stop
  // inside the quotation marks or brackets that close it.
  const last = added.length > 0 ? added[added.length - 1]! : gone[gone.length - 1]!;
  const stop = /[.!?…]["'”’)\]]*$/.test(last) ? "" : ".";
  return [
    `The site's small print on the lowest possible rent is not what the tracker's settings record (buildings.json, publishes.lowestPossibleSentences): ${said}${stop} ${dashboard}: check the site, then bring the settings into line.`,
  ];
}

/**
 * What is wrong with the small print buildings.json records for a building
 * (publishes.lowestPossibleSentences), as each run will hold the site to it:
 * nothing, where it records none. Sentences may be recorded only where the
 * building's adapter reads the site's small print (Adapter.readsSmallPrint:
 * SightMap's), no more of them than a run reads (20), and each as a run
 * reads it from the site: one sentence with the claim's words, as the
 * warning quotes it (lowestPossibleSentences in ./adapters/smallPrint.ts).
 * Any other would be checked by nothing, or warn on every run that the site
 * no longer says it. Each problem is one plain sentence naming the field.
 */
export function recordedSmallPrintProblems(
  building: Pick<BuildingConfig, "id" | "adapter" | "publishes">,
  readsSmallPrint: boolean,
): string[] {
  const recorded = building.publishes?.lowestPossibleSentences ?? [];
  if (recorded.length === 0) return [];
  const field = `${building.id}: publishes.lowestPossibleSentences`;
  if (!readsSmallPrint) {
    return [
      `${field} records the site's small print, but the "${building.adapter}" adapter does not read it (only SightMap's does), so nothing would check it`,
    ];
  }
  const problems: string[] = [];
  if (recorded.length > SENTENCES_KEPT) {
    problems.push(
      `${field} records ${recorded.length} sentences, but a run reads at most ${SENTENCES_KEPT} from a site, so the rest would always read as gone`,
    );
  }
  recorded.forEach((sentence, i) => {
    const read = readSmallPrint([sentence]);
    if (read.sentences.length === 0) {
      problems.push(
        `${field}[${i}] has none of the claim's words a run looks for ("lowest possible" and the like), so a run would never read it: “${sentence}”`,
      );
    } else if (read.sentences.length > 1 || !sameSentence(read.sentences[0]!, sentence, read.cut.includes(0))) {
      problems.push(
        `${field}[${i}] is not one sentence as a run reads it, so every run would quote it as gone or the site's as new: from “${sentence}” a run reads ${quoted(shown(read))}`,
      );
    }
  });
  return problems;
}

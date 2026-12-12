import type { BuildingConfig, BuildingSnapshot } from "../../shared/src/types";
import { sameSentence } from "./adapters/smallPrint";

/** What a run read of the facts buildings.json records under `publishes` (BuildingSnapshot.observed). */
export type Observed = NonNullable<BuildingSnapshot["observed"]>;

/** Sentences quoted in a warning, at most three, the rest counted: “A”, “B” and “C”, or “A”, “B”, “C” and 2 more. */
function quoted(sentences: readonly string[]): string {
  const shown = sentences.slice(0, 3).map((s) => `“${s}”`);
  const more = sentences.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}` : shown.join("");
}

/**
 * Where the site, as read (BuildingSnapshot.observed), differs from what
 * buildings.json records about it (`publishes`): one plain sentence per
 * fact, none where they agree or the run read nothing.
 *
 * The one fact read is the small print's sentences that speak of the lowest
 * possible rent (lowestPossibleSentences in ./adapters/smallPrint.ts),
 * set against the ones buildings.json records as last read by a person
 * (publishes.lowestPossibleSentences). Where any is gone or new, the
 * warning quotes both and says what the dashboard says
 * (publishes.rentIsLowest), for a person to check the site and bring the
 * settings into line: what the sentences mean is not worked out here.
 *
 * Worked out against the config of the moment wherever it is shown: the
 * building's page, its card and brief.json each time the data is compiled,
 * and the run's summary at the end of the run. So a warning goes as soon as
 * buildings.json is brought into line, without waiting for a scrape.
 */
export function siteDisagreements(observed: Observed | undefined, publishes: BuildingConfig["publishes"]): string[] {
  const read = observed?.lowestPossibleSentences;
  if (read === undefined) return [];
  const recorded = publishes?.lowestPossibleSentences ?? [];
  const gone = recorded.filter((r) => !read.some((s) => sameSentence(s, r)));
  const added = read.filter((s) => !recorded.some((r) => sameSentence(s, r)));
  if (gone.length === 0 && added.length === 0) return [];
  const changes = [
    ...(gone.length > 0 ? [`it no longer says ${quoted(gone)}`] : []),
    ...(added.length > 0 ? [`it ${gone.length > 0 ? "now " : ""}says ${quoted(added)}`] : []),
  ];
  const dashboard =
    publishes?.rentIsLowest === true
      ? "The dashboard says each rent the site lists here is the lowest possible for the apartment (publishes.rentIsLowest)"
      : "The dashboard does not say rents listed here are the lowest possible (publishes.rentIsLowest is not set)";
  return [
    `The site's small print on the lowest possible rent is not what the tracker's settings record (buildings.json, publishes.lowestPossibleSentences): ${changes.join(", and ")}. ${dashboard}: check the site, then bring the settings into line.`,
  ];
}

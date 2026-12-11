import type { BuildingConfig, BuildingSnapshot } from "../../shared/src/types";

/** What a run read of the facts buildings.json records under `publishes` (BuildingSnapshot.observed). */
export type Observed = NonNullable<BuildingSnapshot["observed"]>;

/**
 * Where the site, as read (BuildingSnapshot.observed), disagrees with what
 * buildings.json records about it (`publishes`): one plain sentence per
 * fact, none where they agree or the run read nothing.
 *
 * Worked out against the config of the moment wherever it is shown: the
 * building's page, its card and brief.json each time the data is compiled,
 * and the run's summary at the end of the run. So a warning goes as soon as
 * buildings.json is brought into line, without waiting for a scrape, and a
 * fact taken out of buildings.json that the site still states is reported
 * at once.
 */
export function siteDisagreements(observed: Observed | undefined, publishes: BuildingConfig["publishes"]): string[] {
  const out: string[] = [];
  if (observed?.rentIsLowest !== undefined && observed.rentIsLowest !== (publishes?.rentIsLowest === true)) {
    // The small print is matched, not understood: its own words let a person judge the reading.
    const words = observed.rentIsLowestSentence;
    out.push(
      observed.rentIsLowest
        ? `The site's small print calls each rent it lists the lowest possible for the apartment, but the tracker's settings do not record that (buildings.json, publishes.rentIsLowest), so the dashboard does not say it.${words ? ` Its words: “${words}”` : ""}`
        : `The tracker's settings record that the site calls each rent it lists the lowest possible for the apartment (buildings.json, publishes.rentIsLowest), but its small print did not say so when last read; the dashboard says it.${words ? ` The nearest it came: “${words}”` : ""}`,
    );
  }
  return out;
}

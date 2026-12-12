import type { AlsoListed, BuildingConfig, UnitListing } from "../../../shared/src/types";
import type { Observed } from "../observed";

export interface AdapterContext {
  /** HTTP client — browser-like in live mode, fixture-backed in --fixtures. */
  fetch: typeof fetch;
  log: (msg: string) => void;
  /** Present in --capture mode: persist a raw payload as a fixture. */
  record?: (url: string, body: string, contentType: string) => void;
  /**
   * Live mode only: wait between consecutive requests to the same host.
   * Absent in fixture mode and tests, so they stay instant.
   */
  pause?: (ms: number) => Promise<void>;
  /**
   * The instant "now" is judged from ("Available Now" → today's Chicago day,
   * year-less dates, available-now flags). Defaults to the wall clock; tests
   * and fixture replays pin it so results do not drift with the calendar.
   */
  now?: () => Date;
  /**
   * Record something the site lists that is not a comparable unit — no price
   * ("Contact for Pricing", a waitlist plan) or no published bed count — so
   * the dashboard can still show that it exists.
   */
  reportAlsoListed?: (row: AlsoListed) => void;
  /** Record a building-wide notice the site prints (special / concession). */
  reportNotice?: (text: string) => void;
  /**
   * Record, in plain words, something this run could not read although the
   * scrape goes on — an optional page that refused the request, for example.
   * It is shown on the building's page next to the data it explains.
   */
  reportGap?: (text: string) => void;
  /**
   * Record what the site, as read this run, has of what buildings.json
   * records under `publishes` (BuildingSnapshot.observed): its words, not a
   * verdict. Where they differ from the config, the building's page and the
   * run's summary say so, worked out against the config whenever they are
   * made (siteDisagreements in ../observed.ts).
   */
  reportObserved?: (facts: Observed) => void;
}

/**
 * The site answered with its bot protection (a challenge / "access denied"
 * page, or a flat 401 / 403 / 429) instead of the page. Thrown so the run
 * records the refusal as such and does not ask again in the same run: a
 * site that has said no is left alone until the next scheduled scrape.
 */
export class SiteBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SiteBlockedError";
  }
}

export interface Adapter {
  id: string;
  /**
   * Each run reads the site's small print on the lowest possible rent and
   * records it (AdapterContext.reportObserved). Only at a building whose
   * adapter does may buildings.json record those sentences, and so say the
   * site makes the claim (publishes.lowestPossibleSentences, rentIsLowest):
   * elsewhere nothing would check them.
   */
  readsSmallPrint?: true;
  scrape(building: BuildingConfig, ctx: AdapterContext): Promise<UnitListing[]>;
}

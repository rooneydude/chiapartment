import type { AlsoListed, BuildingConfig, UnitListing } from "../../../shared/src/types";
import type { Observed } from "../observed";

export interface AdapterContext {
  /**
   * HTTP client — in live mode browser-like (httpFetch), or, for an adapter
   * that asks once (Adapter.asksOnce), one that says it is a program
   * (plainFetch); fixture-backed in --fixtures.
   */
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
 * The site refused the tracker: it answered with its bot protection (a
 * challenge / "access denied" page, or a flat 401 / 403 / 429) instead of
 * the page, or its robots.txt asks programs not to read the page. Thrown so
 * the run records the refusal as such and does not ask again in the same
 * run: a site that has said no is left alone until the next scheduled
 * scrape, and one read by an adapter that asks once (Adapter.asksOnce,
 * below) until a person asks again.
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
  /**
   * The runner's policy for a reader of a source whose terms do not welcome
   * programs, read by the owner's decision (refresh and scrapeOne in
   * ../run.ts). Such a reader asks once per refresh, says it is a program,
   * and stops when refused:
   *   - in a live run its requests go through plainFetch (../http.ts): the
   *     tracker's own User-Agent, one request each, nothing tried again;
   *   - a run calls it once: it is left out of the retry pass and of the
   *     second look, whatever it returned;
   *   - once its source has refused it (SiteBlockedError), no run calls it
   *     for that building, and each records the building as not asked
   *     (BuildingSnapshot.notAsked), until a person starts a refresh that
   *     names the building (--buildings). After one that is refused too, or
   *     fails for another reason, the refusal still stands (standingRefusal
   *     in ../refusal.ts); after one that reads the source, runs ask again
   *     by themselves.
   */
  asksOnce?: true;
  scrape(building: BuildingConfig, ctx: AdapterContext): Promise<UnitListing[]>;
}

import type { AlsoListed, BuildingConfig, UnitListing } from "../../../shared/src/types";
import type { Observed } from "../observed";

export interface AdapterContext {
  /**
   * HTTP client. In live mode browser-like, and tried again when a request
   * fails (httpFetch in ../http.ts); for an adapter that asks once
   * (Adapter.asksOnce, below) the one that says it is a program, which makes
   * one request for each call, tries nothing again and follows no redirect
   * (plainFetch). Fixture-backed in --fixtures.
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
   * year-less dates, available-now flags, how old a listing is). Defaults to
   * the wall clock. Tests pin it, and so does a --fixtures run for a
   * building whose fixture folder holds a clock.json (fixtureClock in
   * ../fixtures.ts), so that results do not drift with the calendar; every
   * other building's recorded pages are read by the wall clock.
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
 * the run records the refusal as such (BuildingSnapshot.blocked) and does
 * not ask again in the same run. A building's own site that has said no is
 * left alone until the next scheduled scrape. A source read by an adapter
 * that asks once (Adapter.asksOnce, below) is not asked again by any run,
 * until a person starts a refresh that names the building and that reading
 * succeeds.
 */
export class SiteBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SiteBlockedError";
  }
}

export interface Adapter {
  /**
   * The name this reader's records carry (BuildingSnapshot.source.adapter).
   * For a reader that asks once (asksOnce, below) it is also what its stop
   * and its day's one reading are kept under: the rules take a record under
   * any other name for another reader's, which binds no one. So the id of
   * such a reader is never changed: renamed, it would forget that its source
   * refused it, and could ask a second time on the day it had asked. A test
   * holds each to the id it has (scraper/test/run-asks-once.test.ts).
   */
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
   * ../run.ts, by the rules in ../askOnce.ts). Such a reader says it is a
   * program, asks at most once a day, and stops when refused:
   *   - in a live run its requests go through plainFetch (../http.ts): the
   *     tracker's own User-Agent, one request for each call, nothing tried
   *     again, no redirect followed;
   *   - a run calls it once at most: it is left out of the retry pass and
   *     of the second look, whatever it returned;
   *   - a run does not call it where it has already asked on the same
   *     Chicago calendar day, or less than six hours before, whatever came
   *     of that reading: the run makes no request and records the building
   *     as not asked (BuildingSnapshot.notAsked). Both are by the clock: a
   *     reading is counted from the instant it was over, which its record
   *     carries (BuildingSnapshot.askedAt), and the run decides by the time
   *     at which it reaches the building, not the time it started;
   *   - once its source has refused it (SiteBlockedError), or five of its
   *     readings in a row have failed for any reason (a refusal can take a
   *     form the reader does not recognise), it has stopped: no run calls
   *     it for that building, and each records the building as not asked;
   *   - a run does not call it either where the record of its earlier
   *     readings (data/snapshots) cannot be read: that record is all that
   *     says whether it may ask;
   *   - only a person asks again, by starting a refresh that names the
   *     building (--buildings): that run calls it, stopped or not, and
   *     whether or not it has asked that day. A reading that succeeds lifts
   *     a stop; one that is refused, or fails, leaves it standing.
   * A --fixtures run asks no site, and calls the reader whatever the record
   * says. Its own record says that no source was asked
   * (BuildingSnapshot.offline), and the rules pass it over: read from
   * recorded pages, the reader lifts no stop and uses up no day's reading.
   */
  asksOnce?: true;
  scrape(building: BuildingConfig, ctx: AdapterContext): Promise<UnitListing[]>;
}

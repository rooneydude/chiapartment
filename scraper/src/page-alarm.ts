import { execFile } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHICAGO_TZ, chicagoDate } from "../../shared/src/time";
import { DASHBOARD_URL, plain } from "./alerts";
import { loadSnapshots } from "./build-data";
import { DEFAULT_TIMEOUT_MS, describeCopy, instant, lookOnce, type BuiltCopy } from "./verify-live";

/**
 * The page alarm: an issue that tells the owner when a run could not publish
 * the page, or could not see the published copy on it.
 *
 * Such a run ends red — and until this existed, that was all. On 24 Nov 2026
 * two runs in a row ended red, the page stayed behind for a day (two
 * snapshots behind by the end of it), and nothing told the owner. The deploy
 * workflow's last job now runs this when the publishing job or the check
 * after it failed.
 *
 * It does not speak at once. Another deployment may be on its way (a merge
 * that also starts a refresh asks for two, one after the other), so it looks
 * at the page several times over some minutes, and says nothing if the page
 * catches up. It does not say the same thing twice in a day: when one
 * failure shows in two runs, the second finds the first one's issue, with
 * the same title and the same words, and stays silent. When there is
 * something else to say — other prices that could not be shown, another
 * kind of failure — it says it. Otherwise it opens a GitHub issue — which
 * reaches a phone where the owner has the GitHub app and watches the
 * repository, as the price alerts do — written for a person who does not
 * read run logs: what happened, what the page shows, that nothing is lost,
 * what happens next.
 */

/** How a job ended, as GitHub's `needs.<job>.result` says it. */
const RESULTS = ["success", "failure", "cancelled", "skipped"] as const;
export type JobResult = (typeof RESULTS)[number];

/** What one look at the page found: the copy it serves, or why that could not be learned. */
export type Seen = { copy: BuiltCopy } | { seen: string };

export interface PageAlarmInput {
  /** How the job that builds and publishes the site ended. */
  publish: JobResult;
  /** How the job that looks at the page afterwards ended (skipped when publishing failed). */
  verify: JobResult;
  /** When this run's copy of the site was built; "" when the run did not get that far. */
  builtAt: string;
  /** The newest snapshot on the branch, or null when there is none. */
  newestSnapshot: string | null;
  /** The last look at the page. */
  live: Seen;
  /** The run's own page, for the person who wants the details. */
  runUrl: string;
  /** Where the dashboard is. */
  siteUrl: string;
  now: Date;
}

export interface PageAlarm {
  title: string;
  body: string;
}

/** How long, and how often, the page is looked at before the alarm is raised. */
export const DEFAULT_LOOKS = 10;
export const DEFAULT_WAIT_MS = 30_000;
/** How many times opening the issue is tried, and how long is waited before the second and the third try. */
export const OPEN_TRIES = 3;
export const OPEN_PAUSES_MS = [15_000, 45_000];
/** How long one try at opening the issue may take: a `gh` that hangs has to count as a try that failed, not hold the job for hours. */
export const GH_TIMEOUT_MS = 60_000;
/** How long GitHub is given to say whether the same has been said already. */
export const ASK_TIMEOUT_MS = 10_000;

/** "30 s", "0.3 s": a length of time for a line in the run's log. */
const seconds = (ms: number): string => `${ms / 1000} s`;

/** What every page alarm's title begins with on a given day in Chicago: dated, and not to be taken for a price alert. */
export const titleStart = (now: Date): string => `Tracker problem ${chicagoDate(now)}:`;
/** The title of the issue the workflow opens itself when this program could not run. It carries no date and no words of this program's, so it is never taken for an alarm that has been raised. */
export const FALLBACK_TITLE = "Tracker problem: the page may be behind, and the alert about it could not be written";

/** "Nov 24, 5:29 PM" in Chicago, where the buildings and their shopper are. */
export function chicagoMoment(when: string | Date): string {
  return (typeof when === "string" ? new Date(when) : when).toLocaleString("en-US", {
    timeZone: CHICAGO_TZ,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** A web address as it may stand inside a markdown link, or null if it is not one. */
function linkTarget(address: string): string | null {
  try {
    const url = new URL(address);
    // A closing bracket would end the link early; the address means the same with it written as %29.
    return url.protocol === "https:" || url.protocol === "http:" ? url.href.replace(/\(/g, "%28").replace(/\)/g, "%29") : null;
  } catch {
    return null;
  }
}

/**
 * Why the page could not be read, in a few plain words for the issue. What
 * Node said about a failed request (in brackets, in its own vocabulary, of
 * any length) stays in the run's log.
 */
function inShort(seen: string): string {
  const words = seen.replace(/\s*\(.*$/s, "").trim();
  return plain(words.length > 120 ? `${words.slice(0, 117)}…` : words).replace(/@/g, "@\u200b");
}

/**
 * Has the page caught up since the run failed? Only said when it can be
 * shown: the page serves this run's copy or a later one, and that copy holds
 * the newest snapshot on the branch — the same two things the check after a
 * deployment asks for. A run that never said when its copy was built cannot
 * be shown to have caught up.
 */
export function caughtUp(input: Pick<PageAlarmInput, "builtAt" | "newestSnapshot" | "live">): boolean {
  if (!("copy" in input.live)) return false;
  const built = instant(input.builtAt);
  const served = instant(input.live.copy.builtAt);
  if (built === null || served === null || served < built) return false;
  if (input.newestSnapshot === null) return true;
  const newest = instant(input.newestSnapshot);
  const shown = input.live.copy.latestSnapshot === null ? null : instant(input.live.copy.latestSnapshot);
  return newest !== null && shown !== null && shown >= newest;
}

/** Refuses to go on when neither job failed: an alarm that goes off on a good run would teach its reader to ignore it. */
function somethingFailed(publish: JobResult, verify: JobResult): void {
  if (publish !== "failure" && verify !== "failure") {
    throw new Error(`Neither job failed (publishing: ${publish}; the check: ${verify}), so there is nothing to raise an alarm about.`);
  }
}

/**
 * The prices on the page, by this program's own look at it: "newest" when
 * the page holds the newest snapshot on the branch, "older" when it holds an
 * earlier one or none, "unknown" when the page, or a time on it, could not
 * be read.
 */
function pricesOnThePage(input: Pick<PageAlarmInput, "newestSnapshot" | "live">): { are: "newest" | "older"; shown: string | null } | { are: "unknown"; why: string } {
  if (!("copy" in input.live)) return { are: "unknown", why: inShort(input.live.seen) };
  const shown = input.live.copy.latestSnapshot;
  if (shown !== null && instant(shown) === null) return { are: "unknown", why: "serves data whose times cannot be read" };
  if (input.newestSnapshot === null) return { are: "newest", shown };
  const newest = instant(input.newestSnapshot);
  if (newest === null) return { are: "unknown", why: "could be read, but the newest snapshot on the branch has a time that cannot be" };
  return { are: shown !== null && instant(shown)! >= newest ? "newest" : "older", shown };
}

/**
 * The issue to open, or null when the page has caught up and there is nothing
 * to tell. Refuses to be asked when neither job failed.
 *
 * The words go by what this program itself read from the page, not by what
 * the check's last look found: a deployment that changes only the page
 * leaves the newest prices where they were, and an alarm that spoke of old
 * prices then would send its reader to a page that shows the newest. Nor
 * does it claim that a change to the page was lost: a run that changed
 * nothing a visitor sees (a merge of notes or tests, a run started by hand)
 * fails to publish like any other, so it says "at most".
 */
export function pageAlarm(input: PageAlarmInput): PageAlarm | null {
  somethingFailed(input.publish, input.verify);
  if (caughtUp(input)) return null;

  const prices = pricesOnThePage(input);
  const failedToPublish = input.publish === "failure";
  // What happened, in a short title and a sentence or two.
  const [what, happened] = failedToPublish
    ? prices.are === "newest"
      ? ["a newer copy of the page could not be published", "This run could not publish a newer copy of the page. The prices on the page are the newest there are; at most, a change to the page itself did not get out."]
      : ["the page could not be updated", "This run could not publish the page."]
    : prices.are === "newest"
      ? ["a newer copy of the page has not appeared", "The page was published, but it is still serving an older copy. The prices on it are the newest there are; at most, a change to the page itself has not appeared."]
      : prices.are === "older"
        ? ["the page is not showing the newest prices", "The page was published, but it does not show the newest prices that were collected."]
        : ["the page could not be read", "The page was published, but it could not be read afterwards, so what it shows is not known."];

  const lines: string[] = [];
  const collected = input.newestSnapshot !== null && instant(input.newestSnapshot) !== null ? chicagoMoment(input.newestSnapshot) : null;
  if (prices.are === "newest") {
    lines.push(prices.shown === null ? "- **On the page now:** a copy with no prices in it yet, and none have been collected." : `- **On the page now:** the newest prices collected (${chicagoMoment(prices.shown)}, Chicago time).`);
  } else {
    lines.push(
      prices.are === "unknown"
        ? `- **On the page now:** not known. Looked at just now, the page ${prices.why}.`
        : prices.shown === null
          ? "- **On the page now:** a copy with no prices in it yet."
          : `- **On the page now:** prices collected ${chicagoMoment(prices.shown)}, Chicago time.`,
    );
    if (collected !== null) lines.push(`- **Newest prices collected:** ${collected}, Chicago time. They are saved in the tracker's history: nothing is lost.`);
  }
  lines.push(
    "- **What happens next:** the next refresh should publish everything collected so far; there is one every day. There is nothing you need to do. If this alert comes again after it, the tracker needs a look.",
  );

  const links: string[] = [];
  const run = linkTarget(input.runUrl);
  if (run !== null) links.push(`[What went wrong, step by step](${run})`);
  const site = linkTarget(input.siteUrl) ?? DASHBOARD_URL;
  links.push(`[Open the dashboard](${site})`);

  return {
    title: `${titleStart(input.now)} ${what}`,
    body: [`**The apartment page may be behind.** ${happened}`, lines.join("\n"), links.join(" · ")].join("\n\n") + "\n",
  };
}

const asResult = (name: string, value: string | undefined): JobResult => {
  const v = (value ?? "").trim();
  if ((RESULTS as readonly string[]).includes(v)) return v as JobResult;
  throw new Error(`${name} should say how a job ended (${RESULTS.join(", ")}); it says ${JSON.stringify(value ?? "")}.`);
};

/**
 * What an alarm says, without the line of links under it: the run's own
 * address is in that line, and differs from run to run.
 */
export function whatItSays(body: string): string {
  const text = body.replace(/\r\n?/g, "\n").trimEnd();
  const links = text.lastIndexOf("\n\n");
  return (links === -1 ? text : text.slice(0, links)).trimEnd();
}

/**
 * Has this alarm been raised already — the same title, which carries the day
 * in Chicago, over the same words? The number of the issue, or null. One
 * failure often shows in two runs (a merge that also starts a refresh), and
 * the second has nothing to add. An alarm that says anything else is not
 * held back by it: other prices that could not be shown, or another kind of
 * failure, is news, on the same day too. (As first written, any alarm dated
 * today silenced every later one that day: a morning's "the prices on the
 * page are the newest there are" would have stood, alone, over an evening's
 * prices that could not be published. A review caught it before it was
 * merged.) Open or closed makes no difference: what has been said has been
 * said.
 *
 * Asked of GitHub; if GitHub cannot be asked, the answer is "no", said in
 * the log: an alarm too many is better than none.
 */
export async function alreadyTold(
  env: Record<string, string | undefined>,
  now: Date,
  alarm: PageAlarm,
  opts: { fetch?: typeof fetch; log?: (line: string) => void; timeoutMs?: number } = {},
): Promise<number | null> {
  const log = opts.log ?? (() => {});
  const token = (env["GH_TOKEN"] ?? "").trim();
  const repository = (env["GITHUB_REPOSITORY"] ?? "").trim();
  if (token === "" || repository === "") {
    log("GitHub was not asked whether this has been said already today (no token, or no repository named): it is taken not to have been.");
    return null;
  }
  const api = (env["GITHUB_API_URL"] ?? "").trim() || "https://api.github.com";
  // Every issue touched since a day and a half ago: more than today's, and never fewer.
  const since = new Date(now.getTime() - 36 * 3_600_000).toISOString();
  const url = `${api}/repos/${repository}/issues?state=all&per_page=100&since=${encodeURIComponent(since)}`;
  try {
    const response = await (opts.fetch ?? fetch)(url, {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "chiapartment-page-alarm" },
      signal: AbortSignal.timeout(opts.timeoutMs ?? ASK_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const issues: unknown = await response.json();
    if (!Array.isArray(issues)) throw new Error("the answer is not a list of issues");
    const words = whatItSays(alarm.body);
    for (const issue of issues as Array<Record<string, unknown>>) {
      // Pull requests come in the same list; they are not alarms.
      if (
        issue["pull_request"] === undefined &&
        issue["title"] === alarm.title &&
        typeof issue["body"] === "string" &&
        whatItSays(issue["body"]) === words &&
        typeof issue["number"] === "number"
      ) {
        return issue["number"];
      }
    }
    log("GitHub was asked whether this has been said already today: it has not.");
    return null;
  } catch (error) {
    log(`GitHub could not be asked whether this has been said already today (${error instanceof Error ? error.message : String(error)}): it is taken not to have been.`);
    return null;
  }
}

/** Runs `gh` with these arguments; resolves with how it ended. Never rejects. */
export type RunGh = (args: string[]) => Promise<{ code: number; said: string }>;
/**
 * `gh` itself, given so long and no longer: its own calls to GitHub have no
 * time limit. One that has not finished by then is stopped and counts as a
 * try that failed. (The clock is this program's own, and it does not wait
 * for the stopped program to let go: nothing `gh` does can hold the step.)
 */
export const ghWithin =
  (timeoutMs: number, command = "gh"): RunGh =>
  (args) =>
    new Promise((resolve) => {
      let over = false;
      const end = (how: { code: number; said: string }): void => {
        if (over) return;
        over = true;
        clearTimeout(limit);
        resolve(how);
      };
      const child = execFile(command, args, { encoding: "utf8" }, (error, stdout, stderr) => {
        const said = `${stdout}${stderr}`.trim();
        if (error === null) return end({ code: 0, said });
        // A status is `gh`'s own word. Without one the program could not be run at all, and Node says why.
        if (typeof error.code === "number") return end({ code: error.code, said });
        end({ code: 1, said: said === "" ? error.message : said });
      });
      const limit = setTimeout(() => {
        child.kill("SIGKILL");
        child.stdout?.destroy();
        child.stderr?.destroy();
        end({ code: 1, said: `gh had not finished after ${seconds(timeoutMs)} and was stopped` });
      }, timeoutMs);
    });

/**
 * Opens the issue, as the price alerts are opened: `gh issue create`. An
 * alarm that is not raised helps nobody, so a try that fails is followed by
 * another, twice, after a pause; if the third fails, this throws, and the
 * workflow's last step says what little it can without this program.
 *
 * A try can fail after GitHub has opened the issue (the answer lost on its
 * way back, or `gh` stopped for taking too long). So before the second and
 * the third try `already` is asked whether the issue is there, and if it is,
 * no other is opened; and after the third it is asked once more, before
 * this gives up — or the workflow's last step would say the alert could not
 * be written, beside the alert. Resolves with what `gh` said — the issue's
 * address — or with "" when the issue was found there.
 */
export async function openIssue(
  alarm: PageAlarm,
  bodyFile: string,
  repository: string,
  opts: { gh?: RunGh; sleep?: (ms: number) => Promise<void>; log?: (line: string) => void; already?: () => Promise<number | null>; pausesMs?: readonly number[] } = {},
): Promise<string> {
  const gh = opts.gh ?? ghWithin(GH_TIMEOUT_MS);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log = opts.log ?? (() => {});
  const pausesMs = opts.pausesMs ?? OPEN_PAUSES_MS;
  if (repository === "") throw new Error("The run did not say which repository it is in (GITHUB_REPOSITORY is empty), so the issue could not be opened.");
  let last = "";
  for (let attempt = 1; attempt <= OPEN_TRIES; attempt++) {
    if (attempt > 1) {
      await sleep(pausesMs[attempt - 2] ?? 0);
      const there = opts.already ? await opts.already() : null;
      if (there !== null) {
        log(`The issue is there after all (issue ${there}): the try that seemed to fail had opened it. No other is opened.`);
        return "";
      }
    }
    const ran = await gh(["issue", "create", "--title", alarm.title, "--body-file", bodyFile, "--repo", repository]);
    if (ran.code === 0) return ran.said;
    last = ran.said.replace(/\s+/g, " ").trim().slice(0, 300);
    log(`Opening the issue failed (try ${attempt} of ${OPEN_TRIES}): ${last === "" ? `gh ended with status ${ran.code}` : last}`);
  }
  if (opts.already) {
    await sleep(pausesMs[0] ?? 0);
    const there = await opts.already();
    if (there !== null) {
      log(`The issue is there after all (issue ${there}): the last try, which seemed to fail, had opened it.`);
      return "";
    }
  }
  throw new Error(`The issue could not be opened in ${OPEN_TRIES} tries${last === "" ? "" : ` (${last})`}.`);
}

export type Outcome = "raised" | "caught-up" | "already-told";

/**
 * The workflow's entry. Reads how the two jobs ended; looks at the page, and
 * again every `waitMs` up to `looks` times while a deployment could still
 * arrive; stops, saying why, if the page has caught up or the same has been
 * said already today; otherwise writes `page-alarm-title.txt` and
 * `page-alarm-body.md` into `outDir` and opens the issue.
 */
export async function runPageAlarm(
  root: string,
  outDir: string,
  env: Record<string, string | undefined>,
  opts: {
    fetch?: typeof fetch;
    timeoutMs?: number;
    looks?: number;
    waitMs?: number;
    /** The pauses before the second and the third try at opening the issue; the job leaves them as they are. */
    pausesMs?: readonly number[];
    /** How long one try at opening the issue may take; the job leaves it at a minute. */
    tryMs?: number;
    now?: () => Date;
    sleep?: (ms: number) => Promise<void>;
    gh?: RunGh;
    log?: (line: string) => void;
  } = {},
): Promise<Outcome> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const clock = opts.now ?? (() => new Date());
  const began = clock();
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const looks = Math.max(1, Math.floor(opts.looks ?? DEFAULT_LOOKS));
  const waitMs = Math.max(0, opts.waitMs ?? DEFAULT_WAIT_MS);
  const timeoutMs = Math.max(1, Math.floor(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const pausesMs = opts.pausesMs ?? OPEN_PAUSES_MS;
  const tryMs = Math.max(1, Math.floor(opts.tryMs ?? GH_TIMEOUT_MS));
  const gh = opts.gh ?? ghWithin(tryMs);
  const publish = asResult("PUBLISH", env["PUBLISH"]);
  const verify = asResult("VERIFY", env["VERIFY"]);
  // Before anything is looked at: asked after a run in which nothing failed, there is nothing to look for.
  somethingFailed(publish, verify);
  // Nothing an earlier alarm left in the folder may be taken for this one's.
  const titleFile = join(outDir, "page-alarm-title.txt");
  const bodyFile = join(outDir, "page-alarm-body.md");
  for (const file of [titleFile, bodyFile]) rmSync(file, { force: true });

  const given = (env["SITE_URL"] ?? "").trim();
  const siteUrl = linkTarget(given) === null ? DASHBOARD_URL : given;
  const committed = loadSnapshots(root).snapshots;
  const newestSnapshot = committed.length > 0 ? committed[committed.length - 1]!.timestamp : null;
  // The copy the page has to serve, or a later one. A run that failed before
  // its build never said when its copy was built; it is held to the moment
  // this program began instead. Only one deployment publishes at a time, and
  // this run's had failed before the alarm started: a copy built after that
  // moment was built by a later deployment, from the branch as it was by
  // then, with all that this run would have published. (A deployment that
  // was already waiting its turn may build in the seconds between this run's
  // failure and this program's start; its copy is as good, and is not taken
  // for it. The alarm is then raised for a page that is right — the cost of
  // never calling a page caught up that is not.)
  const stamp = (env["BUILT_AT"] ?? "").trim();
  const stamped = instant(stamp) !== null;
  const builtAt = stamped ? stamp : began.toISOString();
  const look = (): Promise<Seen> => lookOnce(siteUrl, { now: () => clock().getTime(), ...(opts.fetch ? { fetch: opts.fetch } : {}), timeoutMs });

  // Said first: what this run is held to. (It is also how a test holds the
  // command, run as the workflow writes it, to the watch the job is meant
  // to keep.)
  log(
    `Up to ${looks} look${looks === 1 ? "" : "s"} at the page, ${seconds(waitMs)} apart, ${seconds(timeoutMs)} for each; then up to ${OPEN_TRIES} tries at opening the issue, ${seconds(tryMs)} for each, after pauses of ${pausesMs
      .slice(0, OPEN_TRIES - 1)
      .map(seconds)
      .join(" and ")}.`,
  );
  log(
    `The page has caught up when it serves ${stamped ? `this run's copy (built at ${builtAt}) or a later one` : `a copy built after this alarm began to watch (${builtAt}): the run failed before it had built its own`}${
      newestSnapshot === null ? "" : `, with the newest snapshot on the branch (${newestSnapshot})`
    }.`,
  );
  let live = await look();
  for (let n = 1; ; n++) {
    // Every look goes into the run's log as it was found, the last one too:
    // the issue says the same in fewer words, and without what Node said.
    log(`Look ${n} of ${looks}: the page ${"copy" in live ? `serves ${describeCopy(live.copy)}` : live.seen}.`);
    if (caughtUp({ builtAt, newestSnapshot, live })) {
      log(`No alarm: the page has caught up (look ${n}).`);
      return "caught-up";
    }
    if (n >= looks) break;
    log(`It has not caught up; looking again in ${seconds(waitMs)}, in case a deployment is on its way.`);
    await sleep(waitMs);
    live = await look();
  }

  const alarm = pageAlarm({ publish, verify, builtAt, newestSnapshot, live, runUrl: (env["RUN_URL"] ?? "").trim(), siteUrl, now: clock() })!;
  const said = (): Promise<number | null> => alreadyTold(env, clock(), alarm, { ...(opts.fetch ? { fetch: opts.fetch } : {}), log });
  const told = await said();
  if (told !== null) {
    log(`No second alarm: the same has been said already today (issue ${told}).`);
    return "already-told";
  }
  writeFileSync(titleFile, alarm.title);
  writeFileSync(bodyFile, alarm.body);
  log(`Alarm: ${alarm.title}`);
  const opened = await openIssue(alarm, bodyFile, (env["GITHUB_REPOSITORY"] ?? "").trim(), { gh, sleep, log, already: said, pausesMs });
  if (opened !== "") log(opened);
  return "raised";
}

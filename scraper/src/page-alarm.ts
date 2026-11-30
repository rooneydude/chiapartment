import { execFile } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHICAGO_TZ, chicagoDate } from "../../shared/src/time";
import { DASHBOARD_URL, plain } from "./alerts";
import { loadSnapshots } from "./build-data";
import { DEFAULT_TIMEOUT_MS, instant, lookOnce, type BuiltCopy } from "./verify-live";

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
 * catches up. It says nothing a second time in one day: when a failure shows
 * in two runs, the first to get here opens the issue. Otherwise it opens a
 * GitHub issue — which reaches a phone where the owner has the GitHub app and
 * watches the repository, as the price alerts do — written for a person who
 * does not read run logs: what happened, what the page shows, that nothing
 * is lost, what happens next.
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
/** How long GitHub is given to say whether today's alarm has been raised already. */
const ASK_TIMEOUT_MS = 10_000;

/** What every page alarm's title begins with on a given day in Chicago: one a day, and not to be taken for a price alert. */
export const titleStart = (now: Date): string => `Tracker problem ${chicagoDate(now)}:`;
/** The title of the issue the workflow opens itself when this program could not run. It carries no date, so it is never taken for the day's alarm. */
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
 * prices then would send its reader to a page that shows the newest.
 */
export function pageAlarm(input: PageAlarmInput): PageAlarm | null {
  somethingFailed(input.publish, input.verify);
  if (caughtUp(input)) return null;

  const prices = pricesOnThePage(input);
  const failedToPublish = input.publish === "failure";
  // What happened, in a short title and a sentence or two.
  const [what, happened] = failedToPublish
    ? prices.are === "newest"
      ? ["a change to the page could not be published", "This run could not publish the page. The prices on it are the newest there are; what did not get out is a change to the page itself."]
      : ["the page could not be updated", "This run could not publish the page."]
    : prices.are === "newest"
      ? ["a change to the page has not appeared", "The page was published, but it is still serving an older copy. The prices on it are the newest there are."]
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
 * Has today's page alarm been raised already? The number of the issue, or
 * null. Asked of GitHub; if GitHub cannot be asked, the answer is "no", said
 * in the log: an alarm too many is better than none.
 */
export async function alreadyTold(
  env: Record<string, string | undefined>,
  now: Date,
  opts: { fetch?: typeof fetch; log?: (line: string) => void } = {},
): Promise<number | null> {
  const log = opts.log ?? (() => {});
  const token = (env["GH_TOKEN"] ?? "").trim();
  const repository = (env["GITHUB_REPOSITORY"] ?? "").trim();
  if (token === "" || repository === "") {
    log("GitHub was not asked whether today's alarm has been raised already (no token, or no repository named): it is taken not to have been.");
    return null;
  }
  const api = (env["GITHUB_API_URL"] ?? "").trim() || "https://api.github.com";
  // Every issue touched since a day and a half ago: more than today's, and never fewer.
  const since = new Date(now.getTime() - 36 * 3_600_000).toISOString();
  const url = `${api}/repos/${repository}/issues?state=all&per_page=100&since=${encodeURIComponent(since)}`;
  try {
    const response = await (opts.fetch ?? fetch)(url, {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "chiapartment-page-alarm" },
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const issues: unknown = await response.json();
    if (!Array.isArray(issues)) throw new Error("the answer is not a list of issues");
    const start = titleStart(now);
    for (const issue of issues as Array<Record<string, unknown>>) {
      // Pull requests come in the same list; they are not alarms.
      if (issue["pull_request"] === undefined && typeof issue["title"] === "string" && issue["title"].startsWith(start) && typeof issue["number"] === "number") {
        return issue["number"];
      }
    }
    return null;
  } catch (error) {
    log(`GitHub could not be asked whether today's alarm has been raised already (${error instanceof Error ? error.message : String(error)}): it is taken not to have been.`);
    return null;
  }
}

/** Runs `gh` with these arguments; resolves with how it ended. Never rejects. */
export type RunGh = (args: string[]) => Promise<{ code: number; said: string }>;
const realGh: RunGh = (args) =>
  new Promise((resolve) => {
    execFile("gh", args, { encoding: "utf8" }, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : typeof error.code === "number" ? error.code : 1, said: `${stdout}${stderr}`.trim() });
    });
  });

/**
 * Opens the issue, as the price alerts are opened: `gh issue create`. An
 * alarm that is not raised helps nobody, so a try that fails is followed by
 * another, twice, after a pause; if the third fails, this throws, and the
 * workflow's last step says what little it can without this program.
 */
export async function openIssue(
  alarm: PageAlarm,
  bodyFile: string,
  repository: string,
  opts: { gh?: RunGh; sleep?: (ms: number) => Promise<void>; log?: (line: string) => void } = {},
): Promise<string> {
  const gh = opts.gh ?? realGh;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log = opts.log ?? (() => {});
  if (repository === "") throw new Error("The run did not say which repository it is in (GITHUB_REPOSITORY is empty), so the issue could not be opened.");
  let last = "";
  for (let attempt = 1; attempt <= OPEN_TRIES; attempt++) {
    if (attempt > 1) await sleep(OPEN_PAUSES_MS[attempt - 2]!);
    const ran = await gh(["issue", "create", "--title", alarm.title, "--body-file", bodyFile, "--repo", repository]);
    if (ran.code === 0) return ran.said;
    last = ran.said.replace(/\s+/g, " ").trim().slice(0, 300);
    log(`Opening the issue failed (try ${attempt} of ${OPEN_TRIES}): ${last === "" ? `gh ended with status ${ran.code}` : last}`);
  }
  throw new Error(`The issue could not be opened in ${OPEN_TRIES} tries${last === "" ? "" : ` (${last})`}.`);
}

export type Outcome = "raised" | "caught-up" | "already-told";

/**
 * The workflow's entry. Reads how the two jobs ended; looks at the page, and
 * again every `waitMs` up to `looks` times while a deployment could still
 * arrive; stops, saying why, if the page has caught up or today's alarm has
 * been raised already; otherwise writes `page-alarm-title.txt` and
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
    now?: () => Date;
    sleep?: (ms: number) => Promise<void>;
    gh?: RunGh;
    log?: (line: string) => void;
  } = {},
): Promise<Outcome> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const clock = opts.now ?? (() => new Date());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const looks = Math.max(1, Math.floor(opts.looks ?? DEFAULT_LOOKS));
  const waitMs = Math.max(0, opts.waitMs ?? DEFAULT_WAIT_MS);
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
  const builtAt = (env["BUILT_AT"] ?? "").trim();
  const newestSnapshot = committed.length > 0 ? committed[committed.length - 1]!.timestamp : null;
  const look = (): Promise<Seen> =>
    lookOnce(siteUrl, { now: () => clock().getTime(), ...(opts.fetch ? { fetch: opts.fetch } : {}), timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS });

  // A run that never said when its copy was built cannot be shown to have
  // caught up, however long the page is watched: one look, for the words.
  const canCatchUp = instant(builtAt) !== null;
  let live = await look();
  for (let n = 1; ; n++) {
    if (caughtUp({ builtAt, newestSnapshot, live })) {
      log(`No alarm: the page has caught up (look ${n}). It serves this run's copy or a later one, with the newest snapshot on the branch.`);
      return "caught-up";
    }
    if (!canCatchUp || n >= looks) break;
    log(`Look ${n} of ${looks}: the page ${"copy" in live ? "has not caught up" : live.seen}; looking again in ${Math.round(waitMs / 1000)} s, in case a deployment is on its way.`);
    await sleep(waitMs);
    live = await look();
  }

  const now = clock();
  const told = await alreadyTold(env, now, { ...(opts.fetch ? { fetch: opts.fetch } : {}), log });
  if (told !== null) {
    log(`No second alarm: today's has been raised already (issue ${told}).`);
    return "already-told";
  }
  const alarm = pageAlarm({ publish, verify, builtAt, newestSnapshot, live, runUrl: (env["RUN_URL"] ?? "").trim(), siteUrl, now })!;
  writeFileSync(titleFile, alarm.title);
  writeFileSync(bodyFile, alarm.body);
  log(`Alarm: ${alarm.title}`);
  const opened = await openIssue(alarm, bodyFile, (env["GITHUB_REPOSITORY"] ?? "").trim(), { ...(opts.gh ? { gh: opts.gh } : {}), sleep, log });
  if (opened !== "") log(opened);
  return "raised";
}

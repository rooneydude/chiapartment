import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHICAGO_TZ, chicagoDate } from "../../shared/src/time";
import { DASHBOARD_URL, plain } from "./alerts";
import { loadSnapshots } from "./build-data";
import { instant, lookOnce, type BuiltCopy } from "./verify-live";

/**
 * The alarm for a page that is behind.
 *
 * A run that cannot publish the site, or cannot see the published copy on the
 * page, ends red — and until this existed, that was all: on 24 Nov 2026 two
 * runs in a row ended red and the page stayed two snapshots behind for a day
 * while nothing told the owner. The deploy workflow's last job now runs this
 * when either job before it failed. It looks at the page once, and unless the
 * page has caught up in the meantime it writes the title and the body of a
 * GitHub issue, which reaches a phone through the GitHub app the way the
 * price alerts do.
 *
 * Written for the person who owns the tracker and does not read run logs:
 * what happened, what the page shows, that nothing is lost, what happens
 * next.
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
  /** What that look found, when it failed and said: "older", "lacks-newest" or "unread". Anything else is "it did not say". */
  found: string;
  /** When this run's copy of the site was built; "" when the run did not get that far. */
  builtAt: string;
  /** The newest snapshot on the branch, or null when there is none. */
  newestSnapshot: string | null;
  /** One look at the page, taken now. */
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
 * The issue to open, or null when the page has caught up and there is nothing
 * to tell. Refuses to be asked when neither job failed.
 */
export function pageAlarm(input: PageAlarmInput): PageAlarm | null {
  somethingFailed(input.publish, input.verify);
  if (caughtUp(input)) return null;

  // What happened, in one short title and one sentence.
  const [what, happened] =
    input.publish === "failure"
      ? ["the page could not be updated", "This run could not build and publish the page."]
      : input.found === "older"
        ? ["the page is not showing the newest prices", "The page was published, but it was still serving an older copy when the run stopped looking."]
        : input.found === "lacks-newest"
          ? ["the page is not showing the newest prices", "The page was published, but it does not show the newest prices that were collected."]
          : input.found === "unread"
            ? ["the page could not be checked", "The page was published, but it could not be read afterwards, so what it shows is not known."]
            : ["the page could not be checked", "The page was published, but the check that looks at it afterwards failed."];

  const lines: string[] = [];
  if ("copy" in input.live) {
    const shown = input.live.copy.latestSnapshot;
    lines.push(
      shown === null
        ? "- **On the page now:** a copy with no prices in it yet."
        : `- **On the page now:** prices collected ${chicagoMoment(shown)}, Chicago time.`,
    );
  } else {
    lines.push(`- **On the page now:** not known. Looked at just now, the page ${plain(input.live.seen)}.`);
  }
  if (input.newestSnapshot !== null) {
    lines.push(`- **Newest prices collected:** ${chicagoMoment(input.newestSnapshot)}, Chicago time. They are saved in the tracker's history: nothing is lost.`);
  }
  lines.push(
    "- **What happens next:** the next refresh publishes everything collected so far. There is nothing you need to do. If this alert comes again after the next refresh, the tracker needs a look.",
  );

  const links: string[] = [];
  const run = linkTarget(input.runUrl);
  if (run !== null) links.push(`[What went wrong, step by step](${run})`);
  const site = linkTarget(input.siteUrl) ?? DASHBOARD_URL;
  links.push(`[Open the dashboard](${site})`);

  return {
    title: `Page alert ${chicagoDate(input.now)}: ${what}`,
    body: [`**The apartment page may be behind.** ${happened}`, lines.join("\n"), links.join(" · ")].join("\n\n") + "\n",
  };
}

const asResult = (name: string, value: string | undefined): JobResult => {
  const v = (value ?? "").trim();
  if ((RESULTS as readonly string[]).includes(v)) return v as JobResult;
  throw new Error(`${name} should say how a job ended (${RESULTS.join(", ")}); it says ${JSON.stringify(value ?? "")}.`);
};

/**
 * The workflow's entry: read how the two jobs ended, look at the page once,
 * and write `page-alarm-title.txt` and `page-alarm-body.md` into `outDir` —
 * or neither, saying why, when the page has caught up. The workflow opens the
 * issue when the body file is there.
 */
export async function runPageAlarm(
  root: string,
  outDir: string,
  env: Record<string, string | undefined>,
  opts: { fetch?: typeof fetch; timeoutMs?: number; now?: Date; log?: (line: string) => void } = {},
): Promise<boolean> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const publish = asResult("PUBLISH", env["PUBLISH"]);
  const verify = asResult("VERIFY", env["VERIFY"]);
  // Before anything is looked at: asked after a run in which nothing failed, there is nothing to look for.
  somethingFailed(publish, verify);
  const given = (env["SITE_URL"] ?? "").trim();
  const siteUrl = linkTarget(given) === null ? DASHBOARD_URL : given;
  const committed = loadSnapshots(root).snapshots;
  const input: PageAlarmInput = {
    publish,
    verify,
    found: (env["FOUND"] ?? "").trim(),
    builtAt: (env["BUILT_AT"] ?? "").trim(),
    newestSnapshot: committed.length > 0 ? committed[committed.length - 1]!.timestamp : null,
    live: await lookOnce(siteUrl, { ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}) }),
    runUrl: (env["RUN_URL"] ?? "").trim(),
    siteUrl,
    now: opts.now ?? new Date(),
  };
  const alarm = pageAlarm(input);
  if (alarm === null) {
    log("No alarm: the page has caught up since. It serves this run's copy or a later one, with the newest snapshot on the branch.");
    return false;
  }
  writeFileSync(join(outDir, "page-alarm-title.txt"), alarm.title);
  writeFileSync(join(outDir, "page-alarm-body.md"), alarm.body);
  log(`Alarm: ${alarm.title}`);
  return true;
}

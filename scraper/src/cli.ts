import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SnapshotSchema, type BuildingsConfig } from "../../shared/src/types";
import { buildData, loadSnapshots } from "./build-data";
import { describeFlags, flagOutputs, resolveRefreshFlags, triggerTextAt, type RefreshRequest } from "./ci-flags";
import { describeRun, loadConfig, refresh, type RunNotes } from "./run";

/**
 * Tell the CI run what happened, where a person will see it: a per-building
 * table on the run's summary page, and step outputs (`ok`, `total`,
 * `failed`) the workflow uses to fail loudly when nothing could be scraped.
 * A building the run did not ask is not among the failed. `notes` is what
 * the run did that its snapshot has no place for. A no-op outside GitHub
 * Actions.
 */
function reportRun(snapshotFile: string, config: BuildingsConfig, notes: RunNotes): void {
  const snap = SnapshotSchema.parse(JSON.parse(readFileSync(snapshotFile, "utf8")));
  const run = describeRun(snap, config.buildings, notes);
  if (process.env["GITHUB_OUTPUT"]) {
    appendFileSync(
      process.env["GITHUB_OUTPUT"],
      `ok=${run.ok}\ntotal=${run.total}\nfailed=${run.failed.join(",")}\n`,
    );
  }
  if (process.env["GITHUB_STEP_SUMMARY"]) {
    appendFileSync(process.env["GITHUB_STEP_SUMMARY"], run.markdown);
  }
  if (run.ok === 0) console.error(`No building could be scraped (${run.failed.join(", ")}).`);
}

function parseFlags(argv: string[]): Map<string, string | boolean> {
  const flags = new Map<string, string | boolean>();
  for (const arg of argv) {
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq === -1) flags.set(arg.slice(2), true);
    else flags.set(arg.slice(2, eq), arg.slice(eq + 1));
  }
  return flags;
}

const [command, ...rest] = process.argv.slice(2);
const flags = parseFlags(rest);
const root = process.cwd();

/**
 * A whole number given as `--name=12`, within the range that makes sense for
 * the flag; the fallback when the flag is not given at all. A flag that is
 * given but is not such a number (`--name 12`, `--name=soon`, a wait of a
 * month) is refused: a mistyped flag must not quietly mean something else.
 */
function numberFlag(name: string, fallback: number, least: number, most: number): number {
  const value = flags.get(name);
  if (value === undefined) return fallback;
  const n = typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : Number.NaN;
  if (n >= least && n <= most) return n;
  throw new Error(`--${name} takes a whole number from ${least} to ${most}, written like this: --${name}=${fallback}`);
}

try {
  switch (command) {
    case "refresh": {
      const buildingsFlag = flags.get("buildings");
      const notes: RunNotes = { askedAgain: [] };
      const file = await refresh(
        root,
        {
          fixtures: flags.get("fixtures") === true,
          capture: flags.get("capture") === true,
          commit: flags.get("commit") === true,
          buildings:
            typeof buildingsFlag === "string" && buildingsFlag.length > 0
              ? buildingsFlag.split(",").map((s) => s.trim())
              : null,
        },
        notes,
      );
      reportRun(file, loadConfig(root), notes);
      break;
    }
    case "build-data":
      buildData(root);
      break;
    // The "Refresh prices" job's first step: what was this run asked to do?
    // Prints it, and writes the step outputs the workflow reads.
    case "ci-flags": {
      const triggerFile = join(root, ".github", "refresh-trigger");
      const event = process.env["GITHUB_EVENT_NAME"] ?? "";
      // On GitHub a run started by a commit to the trigger file goes by that commit's file: the folder holds the
      // branch as it is by now, and a later commit's words are for the run that commit starts (triggerTextAt).
      // Anywhere else, and for a run started any other way (which takes no flags from the file), the folder's file.
      const startedBy = event === "push" ? (process.env["GITHUB_SHA"] ?? "") : "";
      if (startedBy !== "") console.log(`The trigger file is read as it is in ${startedBy}, the commit this run was started by.`);
      const request: RefreshRequest = {
        event,
        inputs: {
          buildings: process.env["INPUT_BUILDINGS"],
          capture: process.env["INPUT_CAPTURE"],
          skyline: process.env["INPUT_SKYLINE"],
        },
        triggerText: startedBy !== "" ? triggerTextAt(root, startedBy) : existsSync(triggerFile) ? readFileSync(triggerFile, "utf8") : null,
      };
      const resolved = resolveRefreshFlags(
        request,
        loadConfig(root).buildings.map((b) => b.id),
      );
      console.log(describeFlags(request, resolved));
      if (process.env["GITHUB_OUTPUT"]) appendFileSync(process.env["GITHUB_OUTPUT"], flagOutputs(resolved));
      else process.stdout.write(flagOutputs(resolved));
      break;
    }
    // The deploy workflow, after `npm run build`: when was this copy of the
    // site's data built? Handed on to the check that follows the deployment.
    case "built-at": {
      const { builtCopy } = await import("./verify-live");
      const copy = builtCopy(root);
      console.log(`The site's data was built at ${copy.builtAt}, ${copy.latestSnapshot === null ? "with no snapshot in it yet" : `from the snapshot of ${copy.latestSnapshot}`}.`);
      const line = `built_at=${copy.builtAt}\n`;
      if (process.env["GITHUB_OUTPUT"]) appendFileSync(process.env["GITHUB_OUTPUT"], line);
      else process.stdout.write(line);
      break;
    }
    // The deploy workflow's check: does the site serve what was just deployed?
    case "verify-live": {
      const { DEFAULT_ATTEMPTS, DEFAULT_TIMEOUT_MS, DEFAULT_WAIT_MS, describeCopy, instant, liveDataUrl, staleSiteMessage, verifyLive } = await import(
        "./verify-live"
      );
      const known = ["attempts", "wait-ms", "timeout-ms"];
      for (const name of flags.keys()) {
        if (!known.includes(name)) throw new Error(`verify-live does not know --${name}. It takes ${known.map((k) => `--${k}=…`).join(", ")}.`);
      }
      const siteUrl = (process.env["SITE_URL"] ?? "").trim();
      const builtAt = (process.env["BUILT_AT"] ?? "").trim();
      // Nothing handed over is not "nothing to check": a check that passes
      // because it was told nothing would pass for ever.
      if (builtAt === "") throw new Error("The build did not say when the site's copy was built (BUILT_AT is empty), so the site could not be checked.");
      if (siteUrl === "") throw new Error("The deployment did not say where the site is (SITE_URL is empty), so the site could not be checked.");
      // Handed over, but not what it should be: said in words that name which, and what came.
      try {
        liveDataUrl(siteUrl);
      } catch {
        throw new Error(`The deployment handed over something that is not a web address (SITE_URL is ${JSON.stringify(siteUrl)}), so the site could not be checked.`);
      }
      if (instant(builtAt) === null) {
        throw new Error(`The build handed over something that is not a build time (BUILT_AT is ${JSON.stringify(builtAt)}), so the site could not be checked.`);
      }
      const attempts = numberFlag("attempts", DEFAULT_ATTEMPTS, 1, 500);
      const waitMs = numberFlag("wait-ms", DEFAULT_WAIT_MS, 0, 600_000);
      const timeoutMs = numberFlag("timeout-ms", DEFAULT_TIMEOUT_MS, 1, 120_000);
      // The newest snapshot on the branch, as checked out here and as the compiler reads it: the page has to show it.
      const committed = loadSnapshots(root).snapshots;
      const newestSnapshot = committed.length > 0 ? committed[committed.length - 1]!.timestamp : undefined;
      console.log(newestSnapshot === undefined ? "The branch holds no snapshot yet: only the build is looked for." : `The newest snapshot on the branch is that of ${newestSnapshot}.`);
      const result = await verifyLive({
        siteUrl,
        builtAt,
        ...(newestSnapshot !== undefined ? { newestSnapshot } : {}),
        attempts,
        waitMs,
        timeoutMs,
        log: (line) => console.log(line),
      });
      if (!result.ok) throw new Error(staleSiteMessage({ siteUrl, builtAt }, result));
      console.log(`The site serves ${describeCopy(result.served)} (look ${result.attempts}).`);
      break;
    }
    case "skyline": {
      const { generateSkyline } = await import("./skyline");
      await generateSkyline(root);
      break;
    }
    case "alerts": {
      const { runAlerts } = await import("./alerts");
      const outFlag = flags.get("out");
      const hasAlerts = runAlerts(root, typeof outFlag === "string" ? outFlag : root);
      // Exit 0 either way; the workflow checks for the body file.
      if (!hasAlerts) process.exit(0);
      break;
    }
    // The deploy workflow's last job, the page alarm, which runs when
    // publishing or the check after it failed: it watches the page for a few
    // minutes and, unless the page catches up or the same has been said
    // already today, opens the issue that tells the owner. Exit 0 in each of
    // those cases; non-zero if the issue could not be opened, and when it is
    // called wrongly (a flag it does not know, a hand-over that does not say
    // how the two jobs ended, or in which neither failed).
    case "page-alarm": {
      const { DEFAULT_LOOKS, DEFAULT_WAIT_MS, GH_TIMEOUT_MS, runPageAlarm } = await import("./page-alarm");
      const { DEFAULT_TIMEOUT_MS } = await import("./verify-live");
      const known = ["out", "looks", "wait-ms", "timeout-ms", "retry-ms", "try-ms"];
      for (const name of flags.keys()) {
        if (!known.includes(name)) throw new Error(`page-alarm does not know --${name}. It takes ${known.map((k) => `--${k}=…`).join(", ")}.`);
      }
      // Where the issue's words are written. Not given, or given without a
      // folder, is refused: the words would land where nothing looks for them.
      const outFlag = flags.get("out");
      if (typeof outFlag !== "string" || outFlag.trim() === "") throw new Error("page-alarm needs a folder to write the issue's words into, written like this: --out=/some/folder");
      // For rehearsals: one pause, in place of the two the job keeps before
      // the second and the third try at opening the issue.
      const retryMs = flags.get("retry-ms") === undefined ? null : numberFlag("retry-ms", 15_000, 0, 600_000);
      await runPageAlarm(root, outFlag, process.env, {
        looks: numberFlag("looks", DEFAULT_LOOKS, 1, 60),
        waitMs: numberFlag("wait-ms", DEFAULT_WAIT_MS, 0, 600_000),
        timeoutMs: numberFlag("timeout-ms", DEFAULT_TIMEOUT_MS, 1, 120_000),
        // Also for rehearsals: how long one try at opening the issue may take.
        tryMs: numberFlag("try-ms", GH_TIMEOUT_MS, 1, 600_000),
        ...(retryMs === null ? {} : { pausesMs: [retryMs, retryMs] }),
      });
      break;
    }
    case "unitmap": {
      const { generateUnitmaps } = await import("./unitmap");
      const buildingsFlag = flags.get("buildings");
      await generateUnitmaps(root, {
        fixtures: flags.get("fixtures") === true,
        buildings:
          typeof buildingsFlag === "string" && buildingsFlag.length > 0
            ? buildingsFlag.split(",").map((s) => s.trim())
            : null,
      });
      break;
    }
    default:
      console.error(
        `Usage: tsx scraper/src/cli.ts <refresh|build-data|skyline|unitmap|alerts|ci-flags|built-at|verify-live|page-alarm> [--fixtures] [--capture] [--commit] [--buildings=a,b] [--out=dir] [--attempts=n] [--looks=n] [--wait-ms=n] [--timeout-ms=n] [--retry-ms=n] [--try-ms=n]`,
      );
      process.exit(2);
  }
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  // On GitHub the reason shows on the run's summary page, not only deep in a step's log.
  console.error(process.env["GITHUB_ACTIONS"] ? `::error::${message.replace(/\r?\n/g, " ")}` : message);
  process.exit(1);
}

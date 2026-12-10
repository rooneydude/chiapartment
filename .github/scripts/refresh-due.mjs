#!/usr/bin/env node
// Is the day's refresh still to do?
//
// The "Refresh prices" workflow asks GitHub for a run every hour, and its
// first job runs this program to decide whether that run should do anything:
//
//   node .github/scripts/refresh-due.mjs
//
// It writes `due=true` or `due=false` for the workflow, and says why in
// words on the run's page.
//
// Why every hour: GitHub starts scheduled runs late — in Nov 2026 by 4½ to
// 14½ hours, and the run asked for on 1 Dec by 22, so that day had none —
// and by how much has drifted from month to month (half an hour in
// August), so no one time of day can be aimed at. Instead, the first run
// that STARTS at or after 8 in the morning in Chicago, where the buildings
// and their shopper are, does the day's refresh, and every other run finds
// it done and ends in a few seconds.
//
// The rules, for a run GitHub started on the schedule:
//
//   - A "refresh day" begins at 8:00 in the morning, Chicago time, and lasts
//     until 8:00 the next morning.
//   - The refresh is done when the branch holds a snapshot taken in this
//     refresh day that covers every building in buildings.json — whether
//     each building could be read or not: a site that refused the tracker
//     this morning is asked again tomorrow, not every hour. A snapshot of
//     only some buildings (a manual run for two of them) is not the day's
//     refresh.
//   - Unless that snapshot read none of the buildings and no site's bot
//     protection refused the tracker: that is a dead network or a broken
//     scraper, not a morning's reading, and the refresh is tried again,
//     once the wait that failed runs call for is over (below: the run that
//     took it ended red, and is one of them). After a second such snapshot
//     nothing more is tried until the next morning. Where a site did
//     refuse, nothing is tried again: a refusal is recorded, not argued
//     with.
//   - No refresh is tried within 50 minutes of a snapshot that read none
//     of the buildings — whoever took it, and whichever refresh day it
//     belongs to — so that the next try comes once the trouble may have
//     passed. A refresh taken since that read some of them (or was
//     refused) shows that it has, and ends that wait.
//   - If it is not done, it is due — unless scheduled runs have already
//     tried and failed in this refresh day. Then each new try waits an hour
//     longer than the one before (about one hour after the first failure,
//     two after the second, …): a refresh that fails every time is tried
//     seven times in a day at most, not twenty-four, and the leasing sites
//     are not asked every hour by a tracker that cannot save what they say.
//     How many runs failed is asked of GitHub; if GitHub cannot be asked,
//     nothing is assumed to have failed.
//
// A run started by hand, or by a commit that changes .github/refresh-trigger,
// is always due: somebody asked for it. So is a scheduled run that somebody
// starts again from its page ("Re-run all jobs"): GitHub runs it under the
// same event, and only its attempt number, above 1, says that a person did.
//
// This program must never be the reason there is no refresh. Whatever goes
// wrong inside it, it says so in a warning and falls back on a rule that
// cannot go wrong in the same way (refresh, unless a snapshot was taken in
// the last 20 hours) — and if even that cannot be worked out, the refresh
// goes ahead. Its exit status is 0 in every case but two: a wrong call, and
// an answer that cannot be written where the workflow reads it. That job is
// red, and to the runs that follow it is a failed try.
//
// For rehearsals only (the workflow passes neither, and a test holds it to
// that): `--now=<time>` stands in for the clock, `--event=<name>` for the
// event that started the run.
//
// A program and nothing else: it has no exports. scraper/test/ci-refresh-due.test.ts
// runs it the way the workflow does.
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The hour, on Chicago's clock, at which a refresh day begins. */
const START_HOUR = 8;
const CHICAGO = "America/Chicago";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** How long GitHub is given to say how many runs failed. */
const ASK_TIMEOUT_MS = 10_000;
/**
 * A refresh that read none of the buildings is not tried again sooner than this after it was taken. Ten minutes
 * short of the hour, so that the run GitHub starts an hour after the one that took it is in time.
 */
const UNREAD_WAIT = 50 * MINUTE;

const parts = new Intl.DateTimeFormat("en-CA", { timeZone: CHICAGO, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });

/** The refresh day an instant belongs to: the Chicago date whose 8 am most recently passed, as YYYY-MM-DD. */
function refreshDay(when) {
  const p = Object.fromEntries(parts.formatToParts(when).map((x) => [x.type, x.value]));
  const ymd = `${p.year}-${p.month}-${p.day}`;
  if (Number(p.hour) >= START_HOUR) return ymd;
  const before = new Date(`${ymd}T12:00:00Z`);
  before.setUTCDate(before.getUTCDate() - 1);
  return before.toISOString().slice(0, 10);
}

/** "Dec 1, 8:12 AM", on Chicago's clock. */
const clock = (when) => when.toLocaleString("en-US", { timeZone: CHICAGO, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
/** "Tue, Dec 1": a refresh day, named by its date. */
const dayName = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });

/** What ends a wait that would outlast this refresh day: at 8 the count of failed tries starts afresh, and a new day's refresh is due. */
const NEXT_DAY = `nothing more is tried before ${START_HOUR} AM, Chicago time, when the next day's refresh is due`;

/** The time in a snapshot's file name ("2026-11-29T21-47-26Z.json"), or null for any other file. */
function snapshotTime(name) {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z\.json$/.exec(name);
  if (!m) return null;
  const when = new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`);
  return Number.isNaN(when.getTime()) ? null : when;
}

/** The snapshots on the branch, oldest first: [{ name, when }]. No folder yet is no snapshots. */
function snapshotsOn(root) {
  let names;
  try {
    names = readdirSync(join(root, "data", "snapshots"));
  } catch (error) {
    if (error && error.code === "ENOENT") return [];
    throw error;
  }
  return names
    .map((name) => ({ name, when: snapshotTime(name) }))
    .filter((s) => s.when !== null)
    .sort((a, b) => a.when - b.when);
}

/** The ids of the buildings the tracker follows, or null when the list cannot be read (then no snapshot can be found wanting). */
function buildingIds(root) {
  try {
    const config = JSON.parse(readFileSync(join(root, "buildings.json"), "utf8"));
    const ids = config.buildings.map((b) => b.id);
    return ids.every((id) => typeof id === "string") ? ids : null;
  } catch {
    return null;
  }
}

/**
 * What a snapshot is worth as the day's refresh:
 *   "done"    — it covers every building, and one of them was read or refused the tracker (its bot protection);
 *   "unread"  — it covers every building, none was read and none refused: a dead network, a broken scraper;
 *   "partial" — it covers only some of the buildings, or cannot be read.
 */
function worth(root, name, ids) {
  if (ids === null) return "done";
  try {
    const snapshot = JSON.parse(readFileSync(join(root, "data", "snapshots", name), "utf8"));
    const tracked = snapshot.buildings.filter((b) => ids.includes(b.buildingId));
    const covered = new Set(tracked.map((b) => b.buildingId));
    if (!ids.every((id) => covered.has(id))) return "partial";
    return tracked.some((b) => b.status === "ok" || b.blocked === true) ? "done" : "unread";
  } catch {
    return "partial";
  }
}

/**
 * The scheduled runs of this workflow that failed in this refresh day, as
 * GitHub tells it: how many, and when the last of them started. Null when
 * GitHub could not be asked, with the reason said on the run's page.
 */
async function failedTries(env, now, day, say) {
  const token = env.GH_TOKEN ?? "";
  const repository = env.GITHUB_REPOSITORY ?? "";
  if (token === "" || repository === "") {
    say("GitHub was not asked whether earlier tries failed (no token, or no repository named): none is assumed.");
    return null;
  }
  const api = (env.GITHUB_API_URL ?? "") === "" ? "https://api.github.com" : env.GITHUB_API_URL;
  // Anything that started in this refresh day started less than 25 hours ago (a day with the clocks set back has 25).
  const since = new Date(now.getTime() - 26 * HOUR).toISOString().replace(/\.\d{3}Z$/, "Z");
  const url = `${api}/repos/${repository}/actions/workflows/refresh.yml/runs?event=schedule&status=failure&per_page=50&created=${encodeURIComponent(`>=${since}`)}`;
  try {
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "chiapartment-refresh-due" },
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();
    const started = body.workflow_runs
      .filter((run) => run.conclusion === "failure" && run.event === "schedule")
      .map((run) => new Date(run.created_at))
      .filter((when) => !Number.isNaN(when.getTime()) && when <= now && refreshDay(when) === day)
      .sort((a, b) => a - b);
    return { count: started.length, last: started.length > 0 ? started[started.length - 1] : null };
  } catch (error) {
    say(`GitHub could not be asked whether earlier tries failed (${error instanceof Error ? error.message : String(error)}): none is assumed.`);
    return null;
  }
}

/** The careful rule. Returns { due, why }. `rehearsed`: the clock was handed in, so what was taken after it has not happened yet. */
async function decide(root, env, event, now, rehearsed, say) {
  if (event !== "schedule") {
    return { due: true, why: event === "push" ? "this run was started by a commit that changes .github/refresh-trigger." : `this run was started by hand (${event === "" ? "no event named" : event}).` };
  }
  // "Re-run all jobs" starts a scheduled run again under the same event: only the attempt number says that a person did.
  const attempt = /^[1-9]\d*$/.test(env.GITHUB_RUN_ATTEMPT ?? "") ? Number(env.GITHUB_RUN_ATTEMPT) : 1;
  if (attempt > 1) return { due: true, why: `this run was started again by hand (attempt ${attempt} of a scheduled run).` };
  const day = refreshDay(now);
  // By the run's own clock every snapshot on the branch is in the past, and is taken as that
  // (two runners' clocks may differ by a moment). Only a rehearsal can be set before one.
  const taken = snapshotsOn(root).filter((s) => !rehearsed || s.when <= now);
  const ids = buildingIds(root);
  if (ids === null) say("buildings.json could not be read, so any snapshot taken today counts as the day's refresh.");
  const today = taken.filter((s) => refreshDay(s.when) === day).map((s) => ({ ...s, worth: worth(root, s.name, ids) }));
  const done = today.find((s) => s.worth === "done");
  if (done) return { due: false, why: `the refresh for ${dayName(day)} was done at ${clock(done.when)}, Chicago time (${done.name}).` };
  // A refresh that read none of the buildings is tried once more, and after a second one not again today.
  const unread = today.filter((s) => s.worth === "unread");
  if (unread.length >= 2) {
    const last = unread[unread.length - 1];
    return { due: false, why: `${unread.length} refreshes for ${dayName(day)} read none of the buildings (the last at ${clock(last.when)}, Chicago time, ${last.name}); ${NEXT_DAY}.` };
  }
  // No refresh within 50 minutes of one that read none of the buildings. Counted from that snapshot itself, which
  // is on the branch, and not from GitHub's list of failed runs: the run that took it may have been started by
  // hand, or GitHub may not answer. And whichever refresh day the snapshot belongs to: one taken at 7:58 is no
  // reason to try again at 8:17. A snapshot of only some buildings taken since changes nothing; one of every
  // building that read something (or was refused) is the newer word, and there is nothing to wait for.
  for (let i = taken.length - 1; i >= 0 && now - taken[i].when < UNREAD_WAIT; i--) {
    // A file dated well after this run's clock is not something that has happened: it holds nothing up.
    if (taken[i].when - now >= UNREAD_WAIT) continue;
    const kind = worth(root, taken[i].name, ids);
    if (kind === "partial") continue;
    if (kind !== "unread") break;
    const notBefore = new Date(taken[i].when.getTime() + UNREAD_WAIT);
    return { due: false, why: `the refresh taken at ${clock(taken[i].when)} read none of the buildings; the next try is not before ${clock(notBefore)}, Chicago time.` };
  }

  const newest = taken.length > 0 ? taken[taken.length - 1] : null;
  const sofar =
    unread.length === 1
      ? `the refresh taken at ${clock(unread[0].when)} read none of the buildings (it is tried once more)`
      : today.length > 0
        ? `no snapshot of every building has been taken yet for ${dayName(day)} (what was taken covers only some of them, or cannot be read)`
        : `no snapshot has been taken yet for ${dayName(day)}${newest ? `; the newest is from ${clock(newest.when)}` : ""}`;
  const failed = await failedTries(env, now, day, say);
  if (failed !== null && failed.count > 0) {
    // One hour longer after each failure, less ten minutes so that the run GitHub starts an hour later is in time.
    const next = new Date(failed.last.getTime() + failed.count * HOUR - 10 * MINUTE);
    const tries = failed.count === 1 ? "1 scheduled refresh has" : `${failed.count} scheduled refreshes have`;
    if (now < next) {
      const wait = refreshDay(next) === day ? `the next try waits until ${clock(next)}, Chicago time` : NEXT_DAY;
      return { due: false, why: `${sofar}, but ${tries} failed since 8 AM (the last started at ${clock(failed.last)}); ${wait}.` };
    }
    return { due: true, why: `${sofar}; ${tries} failed since 8 AM (the last started at ${clock(failed.last)}), and the wait after it is over.` };
  }
  return { due: true, why: `${sofar}.` };
}

/** The rule for when the careful one could not be applied: refresh, unless a snapshot was taken in the last 20 hours. */
function crude(root, now) {
  const recent = readdirSync(join(root, "data", "snapshots"))
    .map(snapshotTime)
    .filter((when) => when !== null && when <= now && now - when < 20 * HOUR);
  return recent.length === 0;
}

function instantFrom(text) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(text)) return null;
  const when = new Date(text);
  return Number.isNaN(when.getTime()) ? null : when;
}

async function main() {
  const env = process.env;
  let now = new Date();
  let rehearsed = false;
  let event = env.GITHUB_EVENT_NAME ?? "";
  for (const arg of process.argv.slice(2)) {
    const given = /^--(now|event)=(.*)$/.exec(arg);
    const when = given && given[1] === "now" ? instantFrom(given[2]) : null;
    if (!given || (given[1] === "now" && when === null) || (given[1] === "event" && !/^[a-z_]+$/.test(given[2]))) {
      console.error("usage: refresh-due.mjs [--now=2026-12-01T14:05:00Z] [--event=schedule]   (both for rehearsals only)");
      process.exit(2);
    }
    if (given[1] === "now") {
      now = when;
      rehearsed = true;
    } else event = given[2];
  }
  const root = process.cwd();
  const onGitHub = (env.GITHUB_ACTIONS ?? "") !== "";
  // One line each, whatever an error's own words hold: a line break would cut a warning short.
  const flat = (line) => line.replace(/\s+/g, " ").trim();
  const warn = (line) => console.log(onGitHub ? `::warning::${flat(line)}` : `warning: ${flat(line)}`);
  // What had to be assumed on the way to the answer: a warning on the run, and a line on its summary page.
  const notes = [];
  const say = (line) => {
    notes.push(flat(line));
    warn(line);
  };

  let due;
  let why;
  try {
    ({ due, why } = await decide(root, env, event, now, rehearsed, say));
  } catch (error) {
    const what = error instanceof Error ? error.message : String(error);
    try {
      due = crude(root, now);
      why = due ? "no snapshot was taken in the last 20 hours." : "a snapshot was taken in the last 20 hours.";
      say(`Whether the day's refresh is still to do could not be worked out the usual way (${what}). Going by the plain rule instead: ${why}`);
    } catch (again) {
      due = true;
      why = "it could not be worked out whether one is due, and a refresh too many is better than none.";
      say(`Whether the day's refresh is still to do could not be worked out at all (${what}; then ${again instanceof Error ? again.message : String(again)}). The refresh goes ahead.`);
    }
  }

  const verdict = due ? `A refresh is due: ${why}` : `Nothing to do: ${why}`;
  console.log(verdict);
  const output = `due=${due ? "true" : "false"}\n`;
  if ((env.GITHUB_OUTPUT ?? "") !== "") appendFileSync(env.GITHUB_OUTPUT, output);
  else process.stdout.write(output);
  // The answer is with the workflow by now: a summary page that cannot be written must not undo it.
  if ((env.GITHUB_STEP_SUMMARY ?? "") !== "") {
    try {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `${[verdict, ...notes].join("\n\n")}\n`);
    } catch (error) {
      warn(`The run's summary page could not be written (${error instanceof Error ? error.message : String(error)}).`);
    }
  }
}

await main();

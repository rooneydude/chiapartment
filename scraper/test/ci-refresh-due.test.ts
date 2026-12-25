import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

/**
 * The program that decides, for each of the runs GitHub is asked for every
 * hour, whether the day's refresh is still to do
 * (.github/scripts/refresh-due.mjs) — run here the way the workflow runs it,
 * with `--now` standing in for the clock and a stand-in for GitHub's answer
 * to "how many of today's scheduled runs failed?".
 *
 * 1 Dec 2026 is a Tuesday in winter: 8:00 in the morning in Chicago is
 * 14:00 UTC.
 */
const REPO = join(__dirname, "..", "..");
const PROGRAM = join(REPO, ".github", "scripts", "refresh-due.mjs");
const ALL = ["1225-old-town", "old-town-park-1", "old-town-park-2", "old-town-park-3", "the-leo", "stead-220"];
const DIRS: string[] = [];
afterAll(() => {
  for (const dir of DIRS) rmSync(dir, { recursive: true, force: true });
});

/**
 * How a building fared in a snapshot: read, failed (a dead network, a page the scraper could not make out), refused
 * by the site's bot protection, or not asked at all (its reader asks its source once a day at most, and not once it
 * has stopped: BuildingSnapshot.notAsked).
 */
type Fared = "read" | "failed" | "refused" | "not asked";
/**
 * A snapshot on the branch: when it was taken, and (unless every building) which buildings it covers, how each
 * fared (unless said: all read but The Leo, which failed), or its text as it stands. `notAsked` is what the record
 * of a building that was not asked gives as the reason (unless said: its reader was refused a week before).
 */
type Taken = string | { at: string; buildings?: string[]; fared?: (id: string) => Fared; text?: string; notAsked?: { why: string; since?: string } };
const fileName = (at: string): string => `${at.replace(/:/g, "-")}.json`;

/** A project with these snapshots, and this list of buildings (null: no readable list). */
function tree(taken: Taken[], buildings: string[] | null = ALL): string {
  const root = mkdtempSync(join(tmpdir(), "chiapartment-due-"));
  DIRS.push(root);
  mkdirSync(join(root, "data", "snapshots"), { recursive: true });
  if (buildings !== null) writeFileSync(join(root, "buildings.json"), JSON.stringify({ schemaVersion: 1, buildings: buildings.map((id) => ({ id })) }));
  for (const t of taken) {
    const at = typeof t === "string" ? t : t.at;
    const covered = typeof t === "string" ? ALL : (t.buildings ?? ALL);
    const fared = (typeof t !== "string" ? t.fared : undefined) ?? ((id: string): Fared => (id === "the-leo" ? "failed" : "read"));
    const notAsked = (typeof t !== "string" ? t.notAsked : undefined) ?? { why: "refused", since: "2026-11-24T14:20:00Z" };
    const building = (buildingId: string) => {
      const how = fared(buildingId);
      return {
        buildingId,
        status: how === "read" ? "ok" : "error",
        ...(how === "refused" ? { blocked: true } : {}),
        // As a run writes it: an error that is not `blocked`, the reason, and a count of requests that is 0.
        ...(how === "not asked" ? { notAsked, source: { adapter: "rentable", fetchedUrl: "https://www.rentable.co/chicago-il/1250-lasalle", requests: 0 }, units: [] } : {}),
      };
    };
    const text = typeof t !== "string" && t.text !== undefined ? t.text : JSON.stringify({ schemaVersion: 1, timestamp: at, buildings: covered.map(building) });
    writeFileSync(join(root, "data", "snapshots", fileName(at)), text);
  }
  return root;
}

interface Asked {
  code: number;
  /** What it wrote for the workflow. */
  wrote: string;
  said: string;
  complained: string;
  /** What it wrote on the run's summary page. */
  summary: string;
}
let n = 0;
/** Run the program in `root` at `now`, as a run started by `event` (the schedule, unless said). */
function ask(root: string, now: string, opts: { event?: string; env?: Record<string, string>; args?: string[]; plainOutput?: boolean } = {}): Promise<Asked> {
  const output = join(root, `output-${++n}.txt`);
  const summary = join(root, `summary-${n}.md`);
  for (const file of [output, summary]) writeFileSync(file, "");
  const env: Record<string, string> = {
    PATH: process.env["PATH"] ?? "",
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: opts.event ?? "schedule",
    GITHUB_REPOSITORY: "example/tracker",
    GITHUB_STEP_SUMMARY: summary,
    ...(opts.plainOutput ? {} : { GITHUB_OUTPUT: output }),
    ...opts.env,
  };
  return new Promise((resolve) => {
    execFile("node", [PROGRAM, ...(opts.args ?? [`--now=${now}`])], { cwd: root, env, encoding: "utf8" }, (error, stdout, stderr) => {
      resolve({
        code: error === null ? 0 : typeof error.code === "number" ? error.code : 1,
        wrote: readFileSync(output, "utf8"),
        said: stdout,
        complained: stderr,
        summary: readFileSync(summary, "utf8"),
      });
    });
  });
}

type FailedRun = { created_at: string; conclusion?: string; event?: string };
/** A stand-in for GitHub: answers the one question with these runs, or in the way named, and writes down what it was asked. */
function github(answer: FailedRun[] | "down" | "not json" | "not json, on several lines" | "silent" | "no list"): Promise<{ env: Record<string, string>; asked: URL[]; tokens: string[]; close: () => Promise<void> }> {
  const asked: URL[] = [];
  const tokens: string[] = [];
  const server: Server = createServer((req, res) => {
    asked.push(new URL(req.url ?? "/", "http://localhost"));
    tokens.push(String(req.headers["authorization"] ?? ""));
    if (answer === "silent") return;
    if (answer === "down") return void res.writeHead(503, { "content-type": "text/plain" }).end("unavailable");
    if (answer === "not json") return void res.writeHead(200, { "content-type": "text/html" }).end("<html>sign in</html>");
    if (answer === "not json, on several lines") return void res.writeHead(200, { "content-type": "text/html" }).end("\n\n<html>\nsign in\n</html>");
    if (answer === "no list") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ message: "ok" }));
    const workflow_runs = answer.map((run) => ({ conclusion: "failure", event: "schedule", ...run }));
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ total_count: workflow_runs.length, workflow_runs }));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      const close = () =>
        new Promise<void>((done) => {
          server.close(() => done());
          server.closeAllConnections();
        });
      resolve({ env: { GITHUB_API_URL: `http://127.0.0.1:${port}`, GH_TOKEN: "stand-in-token" }, asked, tokens, close });
    });
  });
}

const YESTERDAY = "2026-11-30T21:47:26Z"; // Mon 30 Nov, 3:47 PM in Chicago
const THIS_MORNING = "2026-12-01T14:12:05Z"; // Tue 1 Dec, 8:12 AM in Chicago

describe("a run GitHub started on the schedule", () => {
  it("does the day's refresh when it starts at or after 8 in the morning in Chicago, and not a second before", async () => {
    const root = tree([YESTERDAY]);
    const early = await ask(root, "2026-12-01T13:59:59Z"); // 7:59:59 AM: still Monday's refresh day
    expect(early).toMatchObject({ code: 0, wrote: "due=false\n", complained: "" });
    expect(early.said).toContain("Nothing to do: the refresh for Mon, Nov 30 was done at Nov 30, 3:47 PM, Chicago time (2026-11-30T21-47-26Z.json).");

    const onTime = await ask(root, "2026-12-01T14:00:00Z"); // 8:00:00 AM
    expect(onTime).toMatchObject({ code: 0, wrote: "due=true\n", complained: "" });
    expect(onTime.said).toContain("A refresh is due: no snapshot has been taken yet for Tue, Dec 1; the newest is from Nov 30, 3:47 PM.");
    // The same sentence is on the run's summary page, for whoever opens one of the twenty-four — and under it
    // what had to be assumed on the way (here: this stand-in run has no token to ask GitHub with), which is a warning on the run as well.
    expect(onTime.summary).toBe(
      "A refresh is due: no snapshot has been taken yet for Tue, Dec 1; the newest is from Nov 30, 3:47 PM.\n\nGitHub was not asked whether earlier tries failed (no token, or no repository named): none is assumed.\n",
    );
    expect(onTime.said).toContain("::warning::GitHub was not asked whether earlier tries failed (no token, or no repository named): none is assumed.");
    // Nothing assumed: the sentence and no more.
    expect(early.summary).toBe("Nothing to do: the refresh for Mon, Nov 30 was done at Nov 30, 3:47 PM, Chicago time (2026-11-30T21-47-26Z.json).\n");
    expect(early.said).not.toContain("warning");
  });

  it("finds it done for the rest of the refresh day, which lasts until 8 the next morning", async () => {
    const root = tree([YESTERDAY, THIS_MORNING]);
    for (const later of ["2026-12-01T14:12:06Z", "2026-12-01T15:17:40Z", "2026-12-02T05:59:00Z", "2026-12-02T13:59:59Z"]) {
      const run = await ask(root, later);
      expect(run.wrote, later).toBe("due=false\n");
      expect(run.said, later).toContain("Nothing to do: the refresh for Tue, Dec 1 was done at Dec 1, 8:12 AM, Chicago time (2026-12-01T14-12-05Z.json).");
    }
    expect((await ask(root, "2026-12-02T14:00:00Z")).wrote).toBe("due=true\n");
  });

  it("counts the day by Chicago's clock in summer too, and across the days the clocks change", async () => {
    // Summer: 8:00 AM in Chicago is 13:00 UTC.
    const summer = tree(["2026-07-03T13:20:00Z"]);
    expect((await ask(summer, "2026-07-04T12:59:59Z")).wrote).toBe("due=false\n");
    expect((await ask(summer, "2026-07-04T13:00:00Z")).wrote).toBe("due=true\n");
    // 8 March 2026: the clocks go forward at 2 AM. 8 AM that day is 13:00 UTC; the day before it was 14:00.
    const spring = tree(["2026-03-07T14:30:00Z"]);
    expect((await ask(spring, "2026-03-08T12:59:59Z")).wrote).toBe("due=false\n");
    expect((await ask(spring, "2026-03-08T13:00:00Z")).wrote).toBe("due=true\n");
    // 1 November 2026: the clocks go back. 8 AM that day is 14:00 UTC; the day before it was 13:00.
    const autumn = tree(["2026-10-31T13:30:00Z"]);
    expect((await ask(autumn, "2026-11-01T13:59:59Z")).wrote).toBe("due=false\n");
    expect((await ask(autumn, "2026-11-01T14:00:00Z")).wrote).toBe("due=true\n");
  });

  it("does not take a snapshot from before 8 this morning for today's, whatever its date", async () => {
    // 02:02 UTC on the 1st is 8:02 PM on Monday in Chicago: Monday's refresh day.
    const root = tree([YESTERDAY, "2026-12-01T02:02:23Z", "2026-12-01T13:30:00Z"]);
    const run = await ask(root, "2026-12-01T14:17:30Z");
    expect(run.wrote).toBe("due=true\n");
    expect(run.said).toContain("no snapshot has been taken yet for Tue, Dec 1; the newest is from Dec 1, 7:30 AM.");
  });

  it("takes for the day's refresh only a snapshot of every building — read or not", async () => {
    // A manual run for two buildings this morning is not the day's refresh.
    const some = tree([YESTERDAY, { at: THIS_MORNING, buildings: ["the-leo", "stead-220"] }]);
    const partial = await ask(some, "2026-12-01T15:17:00Z");
    expect(partial.wrote).toBe("due=true\n");
    expect(partial.said).toContain("A refresh is due: no snapshot of every building has been taken yet for Tue, Dec 1 (what was taken covers only some of them, or cannot be read).");
    // Every building asked, one of them refusing (the stand-in snapshot records The Leo as an error): done. It is asked again tomorrow, not every hour.
    expect((await ask(tree([YESTERDAY, THIS_MORNING]), "2026-12-01T15:17:00Z")).wrote).toBe("due=false\n");
    // A snapshot that cannot be read cannot be shown to cover anything.
    for (const text of ["", "{", "null", '{"buildings":"all"}', '{"schemaVersion":1}']) {
      expect((await ask(tree([YESTERDAY, { at: THIS_MORNING, text }]), "2026-12-01T15:17:00Z")).wrote, JSON.stringify(text)).toBe("due=true\n");
    }
    // Nor is one a try at the day's refresh: any number of them, and it is still due.
    const unreadable = tree([YESTERDAY, { at: THIS_MORNING, text: "{" }, { at: "2026-12-01T14:30:00Z", text: "" }, { at: "2026-12-01T14:40:00Z", text: "null" }]);
    expect((await ask(unreadable, "2026-12-01T15:17:00Z")).wrote).toBe("due=true\n");
    // A partial one, then the full one: done.
    const both = tree([YESTERDAY, { at: THIS_MORNING, buildings: ["the-leo"] }, "2026-12-01T14:40:00Z"]);
    expect((await ask(both, "2026-12-01T15:17:00Z")).said).toContain("was done at Dec 1, 8:40 AM, Chicago time (2026-12-01T14-40-00Z.json).");
    // A building added to the list since: yesterday's kind of snapshot no longer covers every building.
    expect((await ask(tree([YESTERDAY, THIS_MORNING], [...ALL, "a-new-building"]), "2026-12-01T15:17:00Z")).wrote).toBe("due=true\n");
  });

  it("does not take for the day's refresh one that read none of the buildings: it is tried once more, and not a third time", async () => {
    const none = (at: string): Taken => ({ at, fared: () => "failed" });
    // 8:12 AM: every building asked, none read and none refusing — a dead network, a broken scraper.
    const once = tree([YESTERDAY, none(THIS_MORNING)]);
    const again = await ask(once, "2026-12-01T15:17:00Z");
    expect(again.wrote).toBe("due=true\n");
    expect(again.said).toContain("A refresh is due: the refresh taken at Dec 1, 8:12 AM read none of the buildings (it is tried once more).");
    // The second try reads them: done.
    const healed = tree([YESTERDAY, none(THIS_MORNING), "2026-12-01T15:20:00Z"]);
    expect((await ask(healed, "2026-12-01T16:17:00Z")).said).toContain(
      "Nothing to do: the refresh for Tue, Dec 1 was done at Dec 1, 9:20 AM, Chicago time (2026-12-01T15-20-00Z.json).",
    );
    // The second try reads nothing either: that is all for today…
    const twice = tree([YESTERDAY, none(THIS_MORNING), none("2026-12-01T15:20:00Z")]);
    const stopped = await ask(twice, "2026-12-01T16:17:00Z");
    expect(stopped.wrote).toBe("due=false\n");
    expect(stopped.said).toContain(
      "Nothing to do: 2 refreshes for Tue, Dec 1 read none of the buildings (the last at Dec 1, 9:20 AM, Chicago time, 2026-12-01T15-20-00Z.json); nothing more is tried before 8 AM, Chicago time, when the next day's refresh is due.",
    );
    // Asked after midnight it says the same: "8 AM" is the one that comes next, whatever the date.
    const small = await ask(twice, "2026-12-02T07:17:00Z"); // 1:17 AM on the 2nd
    expect(small.wrote).toBe("due=false\n");
    expect(small.said).toBe(stopped.said);
    expect((await ask(twice, "2026-12-02T13:59:59Z")).wrote).toBe("due=false\n");
    // …and the next morning is a new day.
    expect((await ask(twice, "2026-12-02T14:00:00Z")).wrote).toBe("due=true\n");

    // One building read is a morning's reading, however many failed.
    const one = tree([YESTERDAY, { at: THIS_MORNING, fared: (id) => (id === "stead-220" ? "read" : "failed") }]);
    expect((await ask(one, "2026-12-01T15:17:00Z")).wrote).toBe("due=false\n");
    // What was read of a building the tracker no longer follows is not a reading of the ones it does.
    const gone = tree([YESTERDAY, { at: THIS_MORNING, buildings: [...ALL, "an-old-building"], fared: (id) => (id === "an-old-building" ? "read" : "failed") }]);
    expect((await ask(gone, "2026-12-01T15:17:00Z")).said).toContain("read none of the buildings (it is tried once more).");
    // Runs by hand for some of the buildings, which read none of them, are neither the day's refresh nor tries at it.
    const byHand = tree([
      YESTERDAY,
      { at: THIS_MORNING, buildings: ["the-leo", "stead-220"], fared: () => "failed" },
      { at: "2026-12-01T14:30:00Z", buildings: ["the-leo"], fared: () => "failed" },
    ]);
    const still = await ask(byHand, "2026-12-01T15:17:00Z");
    expect(still.wrote).toBe("due=true\n");
    expect(still.said).toContain("A refresh is due: no snapshot of every building has been taken yet for Tue, Dec 1 (what was taken covers only some of them, or cannot be read).");
  });

  it("leaves a morning in which a site refused the tracker as it is: a refusal is recorded, not argued with", async () => {
    // Every site refusing: recorded, and asked again tomorrow.
    const all = tree([YESTERDAY, { at: THIS_MORNING, fared: () => "refused" }]);
    const run = await ask(all, "2026-12-01T15:17:00Z");
    expect(run.wrote).toBe("due=false\n");
    expect(run.said).toContain("Nothing to do: the refresh for Tue, Dec 1 was done at Dec 1, 8:12 AM, Chicago time (2026-12-01T14-12-05Z.json).");
    // One site refusing and the others failing: the same. Another try would ask the site that refused a second time.
    const one = tree([YESTERDAY, { at: THIS_MORNING, fared: (id) => (id === "the-leo" ? "refused" : "failed") }]);
    expect((await ask(one, "2026-12-01T15:17:00Z")).wrote).toBe("due=false\n");
  });

  it("does not take a building the run did not ask for one that was read, nor for one a site refused: its record is there so that the snapshot covers every building, and for no more", async () => {
    // Nine buildings, the ninth read from a listing site by a reader that asks at most once a day, and not at all once it has stopped.
    const NINE = [...ALL, "the-sinclair", "exhibit-on-superior", "1250-lasalle"];
    const before = { at: YESTERDAY, buildings: NINE };
    const withNinth = (others: Fared) => (id: string): Fared => (id === "1250-lasalle" ? "not asked" : others);
    const reasons = [
      { why: "refused", since: "2026-11-24T14:20:00Z" },
      { why: "failing", since: "2026-11-24T14:20:00Z" },
      { why: "asked-today", since: "2026-12-01T14:05:00Z" },
      { why: "history-unreadable" },
    ];
    for (const notAsked of reasons) {
      // 8:12 AM: eight buildings asked and none read (a dead network), the ninth not asked. No building was read and no
      // site said no, so the morning is tried once more, as it is without a ninth building.
      const unread = tree([before, { at: THIS_MORNING, buildings: NINE, fared: withNinth("failed"), notAsked }], NINE);
      const again = await ask(unread, "2026-12-01T15:17:00Z");
      expect(again.wrote, notAsked.why).toBe("due=true\n");
      expect(again.said, notAsked.why).toContain("A refresh is due: the refresh taken at Dec 1, 8:12 AM read none of the buildings (it is tried once more).");

      // The second try fares the same: that is all for today, as for any two tries that read nothing.
      const twice = tree([before, { at: THIS_MORNING, buildings: NINE, fared: withNinth("failed"), notAsked }, { at: "2026-12-01T15:20:00Z", buildings: NINE, fared: withNinth("failed"), notAsked }], NINE);
      const stopped = await ask(twice, "2026-12-01T16:17:00Z");
      expect(stopped.wrote, notAsked.why).toBe("due=false\n");
      expect(stopped.said, notAsked.why).toContain("Nothing to do: 2 refreshes for Tue, Dec 1 read none of the buildings");

      // The other buildings read (The Leo failing, as on any morning), the ninth not asked: the day's refresh is done.
      const done = tree([before, { at: THIS_MORNING, buildings: NINE, notAsked, fared: (id) => (id === "1250-lasalle" ? "not asked" : id === "the-leo" ? "failed" : "read") }], NINE);
      const nothing = await ask(done, "2026-12-01T15:17:00Z");
      expect(nothing.wrote, notAsked.why).toBe("due=false\n");
      expect(nothing.said, notAsked.why).toContain("Nothing to do: the refresh for Tue, Dec 1 was done at Dec 1, 8:12 AM, Chicago time (2026-12-01T14-12-05Z.json).");
    }

    // The same snapshots with the ninth building left out, as if a run that did not ask wrote nothing for it: neither
    // covers every building, so neither is the day's refresh, and one would be asked for every hour of the day.
    for (const others of ["failed", "read"] as const) {
      const partial = tree([before, { at: THIS_MORNING, buildings: NINE.slice(0, 8), fared: () => others }], NINE);
      const run = await ask(partial, "2026-12-01T15:17:00Z");
      expect(run.wrote, others).toBe("due=true\n");
      expect(run.said, others).toContain("A refresh is due: no snapshot of every building has been taken yet for Tue, Dec 1 (what was taken covers only some of them, or cannot be read).");
    }

    // And had the record of not asking been marked as a refusal is (`blocked`), the morning on which nothing was read
    // would have passed for the day's refresh, and the eight buildings would not have been tried again.
    const asRefused = tree([before, { at: THIS_MORNING, buildings: NINE, fared: (id) => (id === "1250-lasalle" ? "refused" : "failed") }], NINE);
    expect((await ask(asRefused, "2026-12-01T15:17:00Z")).wrote).toBe("due=false\n");
  });

  it("goes by any snapshot of the day when the list of buildings cannot be read, and says so", async () => {
    const root = tree([YESTERDAY, { at: THIS_MORNING, buildings: ["the-leo"] }], null);
    const run = await ask(root, "2026-12-01T15:17:00Z");
    expect(run.wrote).toBe("due=false\n");
    expect(run.said).toContain("::warning::buildings.json could not be read, so any snapshot taken today counts as the day's refresh.");
    expect(run.summary).toBe(
      "Nothing to do: the refresh for Tue, Dec 1 was done at Dec 1, 8:12 AM, Chicago time (2026-12-01T14-12-05Z.json).\n\nbuildings.json could not be read, so any snapshot taken today counts as the day's refresh.\n",
    );
    // None can be found wanting then, not even one that read nothing.
    expect((await ask(tree([YESTERDAY, { at: THIS_MORNING, fared: () => "failed" }], null), "2026-12-01T15:17:00Z")).wrote).toBe("due=false\n");
  });

  it("is due on a branch with no snapshot at all, and ignores files that are not snapshots", async () => {
    const empty = tree([]);
    const first = await ask(empty, "2026-12-01T03:00:00Z");
    expect(first.wrote).toBe("due=true\n");
    expect(first.said).toContain("A refresh is due: no snapshot has been taken yet for Mon, Nov 30.");
    rmSync(join(empty, "data"), { recursive: true });
    expect((await ask(empty, "2026-12-01T03:00:00Z")).wrote).toBe("due=true\n");
    // Each of these holds a snapshot of every building, under a name that is not a snapshot's name.
    const odd = tree([YESTERDAY]);
    const full = JSON.stringify({ schemaVersion: 1, timestamp: THIS_MORNING, buildings: ALL.map((buildingId) => ({ buildingId, status: "ok" })) });
    for (const name of [
      "notes.txt",
      "2026-12-01T14-12-05Z.json.bak",
      "copy-of-2026-12-01T14-12-05Z.json",
      "2026-12-01T14-12-05.json",
      "2026-12-01.json",
      "2026-13-45T99-99-99Z.json",
      ".gitkeep",
    ]) {
      writeFileSync(join(odd, "data", "snapshots", name), full);
    }
    const run = await ask(odd, "2026-12-01T15:17:00Z");
    expect(run.wrote).toBe("due=true\n");
    expect(run.said).toContain("A refresh is due: no snapshot has been taken yet for Tue, Dec 1; the newest is from Nov 30, 3:47 PM.");
    // And a folder that holds nothing but such files has no newest snapshot to name.
    const strays = tree([]);
    for (const name of ["notes.txt", "2026-12-01.json", "2026-12-01T14-12-05Z.json.bak", ".gitkeep"]) {
      writeFileSync(join(strays, "data", "snapshots", name), full);
    }
    const alone = await ask(strays, "2026-12-01T15:17:00Z");
    expect(alone.wrote).toBe("due=true\n");
    expect(alone.said).toContain("A refresh is due: no snapshot has been taken yet for Tue, Dec 1.");
  });

  it("in a rehearsal set before a snapshot was taken, that snapshot has not happened yet", async () => {
    const root = tree([YESTERDAY, THIS_MORNING]);
    const before = await ask(root, "2026-12-01T14:12:04Z");
    expect(before.wrote).toBe("due=true\n");
    expect(before.said).toContain("the newest is from Nov 30, 3:47 PM.");
    expect((await ask(root, "2026-12-01T14:12:05Z")).wrote).toBe("due=false\n");
  });
});

describe("after scheduled runs that tried and failed", () => {
  const root = (): string => tree([YESTERDAY]);
  const failedAt = (...times: string[]): FailedRun[] => times.map((created_at) => ({ created_at }));

  it("asks GitHub for the scheduled runs of this workflow that failed, with its token", async () => {
    const gh = await github([]);
    try {
      const run = await ask(root(), "2026-12-01T15:17:30Z", { env: gh.env });
      expect(run).toMatchObject({ code: 0, wrote: "due=true\n" });
      expect(gh.asked).toHaveLength(1);
      expect(gh.asked[0]!.pathname).toBe("/repos/example/tracker/actions/workflows/refresh.yml/runs");
      expect(Object.fromEntries(gh.asked[0]!.searchParams)).toEqual({ event: "schedule", status: "failure", per_page: "50", created: ">=2026-11-30T13:17:30Z" });
      expect(gh.tokens).toEqual(["Bearer stand-in-token"]);
    } finally {
      await gh.close();
    }
  });

  it("waits an hour longer after each failure: about one hour after the first, two after the second", async () => {
    // One failure, at 8:17 AM.
    const one = await github(failedAt("2026-12-01T14:17:10Z"));
    try {
      const soon = await ask(root(), "2026-12-01T14:40:00Z", { env: one.env });
      expect(soon.wrote).toBe("due=false\n");
      expect(soon.said).toContain(
        "Nothing to do: no snapshot has been taken yet for Tue, Dec 1; the newest is from Nov 30, 3:47 PM, but 1 scheduled refresh has failed since 8 AM (the last started at Dec 1, 8:17 AM); the next try waits until Dec 1, 9:07 AM, Chicago time.",
      );
      expect((await ask(root(), "2026-12-01T15:07:09Z", { env: one.env })).wrote).toBe("due=false\n");
      // The run GitHub starts an hour after the failed one is in time.
      const next = await ask(root(), "2026-12-01T15:07:10Z", { env: one.env });
      expect(next.wrote).toBe("due=true\n");
      expect(next.said).toContain("1 scheduled refresh has failed since 8 AM (the last started at Dec 1, 8:17 AM), and the wait after it is over.");
    } finally {
      await one.close();
    }
    // Two failures, the second at 9:17 AM: the third try waits until 11:07.
    const two = await github(failedAt("2026-12-01T15:17:20Z", "2026-12-01T14:17:10Z"));
    try {
      const waiting = await ask(root(), "2026-12-01T16:17:30Z", { env: two.env });
      expect(waiting.wrote).toBe("due=false\n");
      expect(waiting.said).toContain("2 scheduled refreshes have failed since 8 AM (the last started at Dec 1, 9:17 AM); the next try waits until Dec 1, 11:07 AM, Chicago time.");
      expect((await ask(root(), "2026-12-01T17:07:19Z", { env: two.env })).wrote).toBe("due=false\n");
      expect((await ask(root(), "2026-12-01T17:07:20Z", { env: two.env })).wrote).toBe("due=true\n");
    } finally {
      await two.close();
    }
    // Six failures: the seventh try is the last there is room for before the next morning.
    const six = await github(failedAt("2026-12-02T03:00:00Z", "2026-12-01T22:00:00Z", "2026-12-01T19:00:00Z", "2026-12-01T17:00:00Z", "2026-12-01T15:17:20Z", "2026-12-01T14:17:10Z"));
    try {
      expect((await ask(root(), "2026-12-02T08:49:59Z", { env: six.env })).wrote).toBe("due=false\n");
      expect((await ask(root(), "2026-12-02T08:50:00Z", { env: six.env })).wrote).toBe("due=true\n");
    } finally {
      await six.close();
    }
    // Seven, the last at 5:17 the next morning: counted in hours the wait would end past noon — but at 8 a new day's
    // refresh is due and none of these failures count, so that is what the run says it waits for.
    const seven = await github(
      failedAt("2026-12-01T14:17:00Z", "2026-12-01T15:17:00Z", "2026-12-01T17:17:00Z", "2026-12-01T20:17:00Z", "2026-12-02T00:17:00Z", "2026-12-02T05:17:00Z", "2026-12-02T11:17:00Z"),
    );
    try {
      const spent = await ask(root(), "2026-12-02T12:17:00Z", { env: seven.env });
      expect(spent.wrote).toBe("due=false\n");
      expect(spent.said).toContain(
        "Nothing to do: no snapshot has been taken yet for Tue, Dec 1; the newest is from Nov 30, 3:47 PM, but 7 scheduled refreshes have failed since 8 AM (the last started at Dec 2, 5:17 AM); nothing more is tried before 8 AM, Chicago time, when the next day's refresh is due.",
      );
      const morning = await ask(root(), "2026-12-02T14:17:00Z", { env: seven.env });
      expect(morning.wrote).toBe("due=true\n");
      expect(morning.said).toBe("A refresh is due: no snapshot has been taken yet for Wed, Dec 2; the newest is from Nov 30, 3:47 PM.\n");
    } finally {
      await seven.close();
    }
  });

  it("tries a refresh that read no building again about an hour later: the run that took it ended red, and counts as a failed try", async () => {
    const none = (at: string): Taken => ({ at, fared: () => "failed" });
    const unread = (): string => tree([YESTERDAY, none("2026-12-01T14:20:00Z")]);
    const gh = await github(failedAt("2026-12-01T14:17:10Z"));
    try {
      const soon = await ask(unread(), "2026-12-01T14:40:00Z", { env: gh.env });
      expect(soon.wrote).toBe("due=false\n");
      expect(soon.said).toContain("Nothing to do: the refresh taken at Dec 1, 8:20 AM read none of the buildings; the next try is not before Dec 1, 9:10 AM, Chicago time.");
      // That wait is counted from the snapshot: GitHub is not asked while it lasts.
      expect(gh.asked).toHaveLength(0);
      const next = await ask(unread(), "2026-12-01T15:17:30Z", { env: gh.env });
      expect(next.wrote).toBe("due=true\n");
      expect(next.said).toContain(
        "A refresh is due: the refresh taken at Dec 1, 8:20 AM read none of the buildings (it is tried once more); 1 scheduled refresh has failed since 8 AM (the last started at Dec 1, 8:17 AM), and the wait after it is over.",
      );
      // After a second one nothing more is tried today, whatever the count of failures: GitHub is not even asked.
      const asked = gh.asked.length;
      const twice = tree([YESTERDAY, none("2026-12-01T14:20:00Z"), none("2026-12-01T15:20:00Z")]);
      expect((await ask(twice, "2026-12-01T19:17:30Z", { env: gh.env })).wrote).toBe("due=false\n");
      expect(gh.asked).toHaveLength(asked);
    } finally {
      await gh.close();
    }
    // Where the second try failed before it saved anything, the wait that failed runs call for is the longer one, and holds.
    const two = await github(failedAt("2026-12-01T14:17:10Z", "2026-12-01T15:17:20Z"));
    try {
      const waiting = await ask(unread(), "2026-12-01T16:17:30Z", { env: two.env });
      expect(waiting.wrote).toBe("due=false\n");
      expect(waiting.said).toContain(
        "Nothing to do: the refresh taken at Dec 1, 8:20 AM read none of the buildings (it is tried once more), but 2 scheduled refreshes have failed since 8 AM (the last started at Dec 1, 9:17 AM); the next try waits until Dec 1, 11:07 AM, Chicago time.",
      );
      expect((await ask(unread(), "2026-12-01T17:07:20Z", { env: two.env })).wrote).toBe("due=true\n");
    } finally {
      await two.close();
    }
  });

  it("does not try again within 50 minutes of a refresh that read no building, whoever took it and whatever GitHub says", async () => {
    const none = (at: string): Taken => ({ at, fared: () => "failed" });
    const unread = (): string => tree([YESTERDAY, none("2026-12-01T14:20:00Z")]);
    // GitHub lists no failed run (the refresh was started by hand, or before 8), or cannot be asked: the wait is
    // counted from the snapshot itself, so the day's one other try is not spent minutes after the first.
    for (const answer of [[], "down"] as const) {
      const gh = await github(answer as FailedRun[] | "down");
      try {
        const soon = await ask(unread(), "2026-12-01T14:21:00Z", { env: gh.env });
        expect(soon.wrote, String(answer)).toBe("due=false\n");
        // "Not before": the sentence names the earliest moment, not one the program promises — failed runs may call for a longer wait.
        expect(soon.said, String(answer)).toBe("Nothing to do: the refresh taken at Dec 1, 8:20 AM read none of the buildings; the next try is not before Dec 1, 9:10 AM, Chicago time.\n");
        expect((await ask(unread(), "2026-12-01T15:09:59Z", { env: gh.env })).wrote, String(answer)).toBe("due=false\n");
        expect(gh.asked, String(answer)).toHaveLength(0);
        const then = await ask(unread(), "2026-12-01T15:10:00Z", { env: gh.env });
        expect(then.wrote, String(answer)).toBe("due=true\n");
        expect(then.said, String(answer)).toContain("A refresh is due: the refresh taken at Dec 1, 8:20 AM read none of the buildings (it is tried once more).");
      } finally {
        await gh.close();
      }
    }
    // With no token to ask GitHub with, the same.
    expect((await ask(unread(), "2026-12-01T14:21:00Z")).wrote).toBe("due=false\n");
    expect((await ask(unread(), "2026-12-01T15:10:00Z")).wrote).toBe("due=true\n");

  });

  it("keeps those 50 minutes across 8 in the morning: a new refresh day is no reason to ask sooner", async () => {
    const none = (at: string): Taken => ({ at, fared: () => "failed" });
    // 7:30 AM on the 2nd, still the refresh day of 1 Dec: read nothing. At 8 a new day's refresh falls due — and waits its 50 minutes out.
    const late = tree([YESTERDAY, none("2026-12-02T13:30:00Z")]);
    for (const at of ["2026-12-02T13:45:00Z", "2026-12-02T14:00:00Z", "2026-12-02T14:19:59Z"]) {
      const waiting = await ask(late, at);
      expect(waiting.wrote, at).toBe("due=false\n");
      expect(waiting.said, at).toBe("Nothing to do: the refresh taken at Dec 2, 7:30 AM read none of the buildings; the next try is not before Dec 2, 8:20 AM, Chicago time.\n");
    }
    const morning = await ask(late, "2026-12-02T14:20:00Z");
    expect(morning.wrote).toBe("due=true\n");
    expect(morning.said).toContain("A refresh is due: no snapshot has been taken yet for Wed, Dec 2; the newest is from Dec 2, 7:30 AM.");
    // Taken at 7:58, it holds the run GitHub starts at 8:17; the one at 9:17 does the day's refresh.
    const atTheEdge = tree([YESTERDAY, none("2026-12-02T13:58:00Z")]);
    const held = await ask(atTheEdge, "2026-12-02T14:17:00Z");
    expect(held.wrote).toBe("due=false\n");
    expect(held.said).toBe("Nothing to do: the refresh taken at Dec 2, 7:58 AM read none of the buildings; the next try is not before Dec 2, 8:48 AM, Chicago time.\n");
    expect((await ask(atTheEdge, "2026-12-02T15:17:00Z")).wrote).toBe("due=true\n");
    // The day before's second such snapshot holds the new day's first try in the same way.
    const twice = tree([YESTERDAY, none("2026-12-01T15:20:00Z"), none("2026-12-02T13:40:00Z")]);
    expect((await ask(twice, "2026-12-02T14:17:00Z")).said).toBe(
      "Nothing to do: the refresh taken at Dec 2, 7:40 AM read none of the buildings; the next try is not before Dec 2, 8:30 AM, Chicago time.\n",
    );
    expect((await ask(twice, "2026-12-02T14:30:00Z")).wrote).toBe("due=true\n");

    // A refresh taken since that read the buildings — or was refused by a site — shows the trouble has passed: nothing to wait for.
    for (const since of ["2026-12-02T13:45:00Z", { at: "2026-12-02T13:45:00Z", fared: (): Fared => "refused" }] as Taken[]) {
      const healed = tree([YESTERDAY, none("2026-12-02T13:30:00Z"), since]);
      const run = await ask(healed, "2026-12-02T14:05:00Z");
      expect(run.wrote).toBe("due=true\n");
      expect(run.said).toContain("A refresh is due: no snapshot has been taken yet for Wed, Dec 2; the newest is from Dec 2, 7:45 AM.");
    }
    // One of only some buildings, or a file that cannot be read, shows nothing of the kind: the wait stands.
    for (const since of [{ at: "2026-12-02T13:45:00Z", buildings: ["the-leo", "stead-220"] }, { at: "2026-12-02T13:45:00Z", text: "{ cut off" }] as Taken[]) {
      const still = tree([YESTERDAY, none("2026-12-02T13:30:00Z"), since]);
      const run = await ask(still, "2026-12-02T14:05:00Z");
      expect(run.wrote).toBe("due=false\n");
      expect(run.said).toBe("Nothing to do: the refresh taken at Dec 2, 7:30 AM read none of the buildings; the next try is not before Dec 2, 8:20 AM, Chicago time.\n");
      expect((await ask(still, "2026-12-02T14:20:00Z")).wrote).toBe("due=true\n");
    }
    // An older one that read nothing, with a whole reading between, is long answered.
    const answered = tree([YESTERDAY, none("2026-12-02T13:30:00Z"), "2026-12-02T13:40:00Z", { at: "2026-12-02T13:50:00Z", buildings: ["the-leo"] }]);
    expect((await ask(answered, "2026-12-02T14:05:00Z")).wrote).toBe("due=true\n");
  });

  it("is not held up by a snapshot dated after its own clock, unless by a moment", async () => {
    const none = (at: string): Taken => ({ at, fared: () => "failed" });
    const stamp = (when: Date): string => when.toISOString().replace(/\.\d{3}Z$/, "Z");
    // These runs go by the real clock (no --now): only then is a snapshot dated after the clock on the branch at all.
    // Two runners' clocks may differ by a moment: one that read nothing, stamped half a minute after this run's clock, was just taken.
    const skewed = tree([YESTERDAY, none(stamp(new Date(Date.now() + 30_000)))]);
    const held = await ask(skewed, "", { args: [] });
    expect(held).toMatchObject({ code: 0, wrote: "due=false\n" });
    expect(held.said).toContain("read none of the buildings; the next try is not before ");
    // A file dated years ahead — a broken clock, a commit made by hand — must not stop every refresh until then.
    const farAhead = tree([YESTERDAY, none("2099-01-01T00:00:00Z")]);
    const run = await ask(farAhead, "", { args: [] });
    expect(run).toMatchObject({ code: 0, wrote: "due=true\n" });
    expect(run.said).toContain("A refresh is due: no snapshot has been taken yet for ");
    expect(run.said).not.toContain("not before");
  });

  it("counts only this refresh day's failures, of scheduled runs, that have happened", async () => {
    // Yesterday's failures (before 8 this morning) are yesterday's; a run that was started by hand, or was cancelled, is not a failed try.
    const gh = await github([
      { created_at: "2026-12-01T13:40:00Z" },
      { created_at: "2026-11-30T23:10:00Z" },
      { created_at: "2026-12-01T14:30:00Z", event: "workflow_dispatch" },
      { created_at: "2026-12-01T14:31:00Z", conclusion: "cancelled" },
      { created_at: "2026-12-01T14:32:00Z", conclusion: "success" },
      { created_at: "2026-12-01T16:00:00Z" }, // later than now: not something that has happened
      { created_at: "not a time" },
    ]);
    try {
      const run = await ask(root(), "2026-12-01T14:45:00Z", { env: gh.env });
      expect(run.wrote).toBe("due=true\n");
      expect(run.said).toContain("A refresh is due: no snapshot has been taken yet for Tue, Dec 1; the newest is from Nov 30, 3:47 PM.\n");
    } finally {
      await gh.close();
    }
  });

  it("is not asked when the refresh is done, or when the run was not started by the schedule", async () => {
    const gh = await github(failedAt("2026-12-01T14:17:10Z"));
    try {
      expect((await ask(tree([YESTERDAY, THIS_MORNING]), "2026-12-01T14:40:00Z", { env: gh.env })).wrote).toBe("due=false\n");
      expect((await ask(root(), "2026-12-01T14:40:00Z", { env: gh.env, event: "push" })).wrote).toBe("due=true\n");
      expect(gh.asked).toHaveLength(0);
    } finally {
      await gh.close();
    }
  });

  it("assumes no failure when GitHub cannot be asked, and says why", async () => {
    for (const [answer, why] of [
      ["down", "HTTP 503"],
      ["not json", "Unexpected token"],
      ["no list", "Cannot read properties of undefined"],
    ] as const) {
      const gh = await github(answer);
      try {
        const run = await ask(root(), "2026-12-01T14:40:00Z", { env: gh.env });
        expect(run, answer).toMatchObject({ code: 0, wrote: "due=true\n" });
        expect(run.said, answer).toContain("::warning::GitHub could not be asked whether earlier tries failed (");
        expect(run.said, answer).toContain(why);
        expect(run.said, answer).toContain("): none is assumed.");
        // On the run's summary page too, under the answer.
        expect(run.summary, answer).toMatch(
          /^A refresh is due: no snapshot has been taken yet for Tue, Dec 1; the newest is from Nov 30, 3:47 PM\.\n\nGitHub could not be asked whether earlier tries failed \(.+\): none is assumed\.\n$/,
        );
      } finally {
        await gh.close();
      }
    }
    // An error whose own words run over several lines (a page that is not JSON, quoted in the complaint about it)
    // is still one warning, and one line on the summary page: a line break would cut the warning short.
    const lines = await github("not json, on several lines");
    try {
      const run = await ask(root(), "2026-12-01T14:40:00Z", { env: lines.env });
      expect(run).toMatchObject({ code: 0, wrote: "due=true\n" });
      const warnings = run.said.split("\n").filter((line) => line.includes("GitHub could not be asked"));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/^::warning::GitHub could not be asked whether earlier tries failed \(Unexpected token .*<html> sig.*\): none is assumed\.$/);
      expect(run.summary).toMatch(/^A refresh is due: [^\n]+\n\nGitHub could not be asked whether earlier tries failed \([^\n]+\): none is assumed\.\n$/);
    } finally {
      await lines.close();
    }
    // No token, or no repository named: not asked at all.
    const gh = await github(failedAt("2026-12-01T14:17:10Z"));
    try {
      for (const env of [{ ...gh.env, GH_TOKEN: "" }, { ...gh.env, GITHUB_REPOSITORY: "" }]) {
        const run = await ask(root(), "2026-12-01T14:40:00Z", { env });
        expect(run.wrote).toBe("due=true\n");
        expect(run.said).toContain("GitHub was not asked whether earlier tries failed (no token, or no repository named): none is assumed.");
      }
      expect(gh.asked).toHaveLength(0);
    } finally {
      await gh.close();
    }
  });

  it("does not wait long for a GitHub that takes the call and says nothing", { timeout: 30_000 }, async () => {
    const gh = await github("silent");
    try {
      const started = Date.now();
      const run = await ask(root(), "2026-12-01T14:40:00Z", { env: gh.env });
      expect(Date.now() - started).toBeLessThan(20_000);
      expect(run).toMatchObject({ code: 0, wrote: "due=true\n" });
      expect(run.said).toContain("GitHub could not be asked whether earlier tries failed (");
    } finally {
      await gh.close();
    }
  });
});

describe("a run somebody asked for", () => {
  it("is always due, whatever has been taken today, and says who asked", async () => {
    const root = tree([YESTERDAY, THIS_MORNING]);
    const pushed = await ask(root, "2026-12-01T15:00:00Z", { event: "push" });
    expect(pushed).toMatchObject({ code: 0, wrote: "due=true\n" });
    expect(pushed.said).toBe("A refresh is due: this run was started by a commit that changes .github/refresh-trigger.\n");
    const byHand = await ask(root, "2026-12-01T15:00:00Z", { event: "workflow_dispatch" });
    expect(byHand.wrote).toBe("due=true\n");
    expect(byHand.said).toBe("A refresh is due: this run was started by hand (workflow_dispatch).\n");
    expect((await ask(root, "2026-12-01T15:00:00Z", { event: "" })).said).toBe("A refresh is due: this run was started by hand (no event named).\n");
  });

  it("takes a scheduled run that somebody starts again from its page for one that was asked for", async () => {
    // "Re-run all jobs" keeps the event of the run ("schedule"): its attempt number, above 1, is what says a person pressed it.
    const root = tree([YESTERDAY, THIS_MORNING]);
    expect((await ask(root, "2026-12-01T15:00:00Z")).wrote).toBe("due=false\n");
    const again = await ask(root, "2026-12-01T15:00:00Z", { env: { GITHUB_RUN_ATTEMPT: "2" } });
    expect(again).toMatchObject({ code: 0, wrote: "due=true\n", complained: "" });
    expect(again.said).toBe("A refresh is due: this run was started again by hand (attempt 2 of a scheduled run).\n");
    expect((await ask(root, "2026-12-01T15:00:00Z", { env: { GITHUB_RUN_ATTEMPT: "11" } })).said).toBe("A refresh is due: this run was started again by hand (attempt 11 of a scheduled run).\n");
    // Also on a day on which the schedule itself tries nothing more: two refreshes that read no building, both runs
    // red — where pressing "Re-run all jobs" is the natural thing to do.
    const none = (at: string): Taken => ({ at, fared: () => "failed" });
    const spent = tree([YESTERDAY, none("2026-12-01T14:20:00Z"), none("2026-12-01T15:20:00Z")]);
    expect((await ask(spent, "2026-12-01T17:00:00Z")).wrote).toBe("due=false\n");
    expect((await ask(spent, "2026-12-01T17:00:00Z", { env: { GITHUB_RUN_ATTEMPT: "2" } })).wrote).toBe("due=true\n");
    // A first attempt, or a number that is none, is a run GitHub started on the schedule.
    for (const attempt of ["1", "", "0", "01", "two", "2.5", "-2", " 2"]) {
      expect((await ask(root, "2026-12-01T15:00:00Z", { env: { GITHUB_RUN_ATTEMPT: attempt } })).wrote, JSON.stringify(attempt)).toBe("due=false\n");
    }
    // A run that was not started by the schedule says who asked, as before, whatever its attempt.
    expect((await ask(root, "2026-12-01T15:00:00Z", { event: "workflow_dispatch", env: { GITHUB_RUN_ATTEMPT: "2" } })).said).toBe(
      "A refresh is due: this run was started by hand (workflow_dispatch).\n",
    );
  });
});

describe("the program itself", () => {
  it("must never be the reason there is no refresh: when it cannot work the answer out, it says so and goes by a plainer rule", async () => {
    // The snapshots folder is a file: nothing in it can be listed.
    const broken = tree([]);
    rmSync(join(broken, "data", "snapshots"), { recursive: true });
    writeFileSync(join(broken, "data", "snapshots"), "not a folder");
    const run = await ask(broken, "2026-12-01T15:00:00Z");
    expect(run).toMatchObject({ code: 0, wrote: "due=true\n", complained: "" });
    expect(run.said).toContain("::warning::Whether the day's refresh is still to do could not be worked out at all (");
    expect(run.said).toContain("The refresh goes ahead.");
    expect(run.said).toContain("A refresh is due: it could not be worked out whether one is due, and a refresh too many is better than none.\n");
    // The reason is on the run's summary page as well, under the answer.
    expect(run.summary).toMatch(
      /^A refresh is due: it could not be worked out whether one is due, and a refresh too many is better than none\.\n\nWhether the day's refresh is still to do could not be worked out at all \([^\n]+\)\. The refresh goes ahead\.\n$/,
    );
  });

  it("does not fail for a summary page that cannot be written: the answer is with the workflow by then", async () => {
    const root = tree([YESTERDAY, THIS_MORNING]);
    // A folder where the summary's file should be.
    const run = await ask(root, "2026-12-01T15:00:00Z", { env: { GITHUB_STEP_SUMMARY: root } });
    expect(run).toMatchObject({ code: 0, wrote: "due=false\n", complained: "" });
    expect(run.said).toContain("Nothing to do: the refresh for Tue, Dec 1 was done at Dec 1, 8:12 AM, Chicago time (2026-12-01T14-12-05Z.json).");
    expect(run.said).toContain("::warning::The run's summary page could not be written (");
  });

  it("writes its answer where the workflow reads it, or prints it when run by hand", async () => {
    const root = tree([YESTERDAY, THIS_MORNING]);
    const byHand = await ask(root, "2026-12-01T15:00:00Z", { plainOutput: true });
    expect(byHand.wrote).toBe("");
    expect(byHand.said.endsWith("due=false\n")).toBe(true);
  });

  it("takes the clock and the event from the run unless a rehearsal says otherwise, and refuses a call it does not understand", async () => {
    // Without --now it goes by the real clock: a snapshot taken this minute means the refresh is done.
    // (Not asked in the few seconds before 8 in the morning in Chicago: by the time the program looks, a snapshot
    // of "this minute" may be the day before's, and one stamped a moment ahead is another day's.)
    const chicago = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Chicago", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    const hms = (when: number): string => chicago.format(new Date(when));
    const justBeforeEight = (): boolean => hms(Date.now()) < "08:00:00" && hms(Date.now() + 20_000) >= "08:00:00";
    if (!justBeforeEight()) {
      const fresh = tree([new Date().toISOString().replace(/\.\d{3}Z$/, "Z")]);
      expect((await ask(fresh, "", { args: [] })).wrote).toBe("due=false\n");
    }
    expect((await ask(tree([]), "", { args: [] })).wrote).toBe("due=true\n");
    // By the run's own clock every snapshot on the branch is in the past: one stamped a few
    // seconds ahead (two runners' clocks differ by a moment) is the day's refresh all the same.
    if (!justBeforeEight()) {
      const ahead = tree([new Date(Date.now() + 8_000).toISOString().replace(/\.\d{3}Z$/, "Z")]);
      expect((await ask(ahead, "", { args: [] })).wrote).toBe("due=false\n");
    }
    // --event stands in for the event that started the run.
    const root = tree([YESTERDAY, THIS_MORNING]);
    expect((await ask(root, "", { args: ["--now=2026-12-01T15:00:00Z", "--event=schedule"], event: "push" })).wrote).toBe("due=false\n");
    expect((await ask(root, "", { args: ["--now=2026-12-01T15:00:00Z", "--event=push"] })).wrote).toBe("due=true\n");
    for (const args of [["--now=soon"], ["--now=2026-12-01"], ["--now=2026-12-01T15:00:00"], ["--now=2026-12-01T15:00:00+01:00"], ["--event=Push now"], ["--then=2026-12-01T15:00:00Z"], ["2026-12-01T15:00:00Z"]]) {
      const refused = await ask(root, "", { args });
      expect(refused.code, args.join(" ")).toBe(2);
      expect(refused.complained, args.join(" ")).toContain("usage: refresh-due.mjs [--now=2026-12-01T14:05:00Z] [--event=schedule]");
      expect(refused.wrote, args.join(" ")).toBe("");
    }
    expect(existsSync(PROGRAM)).toBe(true);
  });
});

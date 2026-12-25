import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, normalize } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { chicagoDate } from "../../shared/src/time";
import { SnapshotSchema, type BuildingHistory, type CompiledConfig, type Snapshot } from "../../shared/src/types";
import { stopState } from "../src/askOnce";
import { FALLBACK_TITLE } from "../src/page-alarm";
import { askHistory, refresh } from "../src/run";
import { jobNames, jobSteps, Project, readJob, REPO, stepNamed, type Ran, type Step } from "./helpers/workflow";

/**
 * The "Refresh prices" job, rehearsed offline — by running the workflow's
 * own commands. Each step's command and variables are read out of
 * `.github/workflows/refresh.yml` and run the way GitHub runs them
 * (`bash -e`, a clean environment, a fresh output file) in a throwaway copy
 * of the project, against the recorded responses instead of the live sites.
 *
 * On 17 Nov 2026 one line of shell in that workflow stopped the daily
 * refresh, and no test could have noticed: the tests called functions, the
 * job runs commands. Here the commands themselves run, so a workflow line,
 * an npm script, a variable name or the program's entry point that would
 * stop (or quietly redirect) the unattended run fails on the pull request.
 *
 * What is run: the browser check, "Resolve flags", "Scrape" (kept offline),
 * the whole alert step, the alarm for a day when nothing could be read, and
 * the data half of the site's build. What is not: installing dependencies
 * and the browser, and the two steps that ask outside services (skyline,
 * unit map) — for those only the command line is pinned. The first test
 * lists every step and job, so one that is added, removed or made
 * conditional has to be looked at here before the tests pass again.
 *
 * One run is not a command: the scrape that saves raw responses asks the
 * live sites. For the one building whose saved pages such a run must leave
 * alone, the program's own run is called, with Node's fetch stood in for.
 */

const SCRAPE_JOB = jobSteps("refresh.yml", "scrape");
/** The refresh workflow's first job has one step of our own. */
const DUE = "Is the day's refresh still to do?";
const BROWSER = "Does any building need a browser?";
const FLAGS = "Resolve flags (inputs or trigger file)";
const SCRAPE = "Scrape";
const COMMIT = "Commit results";
const ALERTS = "Price alerts (GitHub issue → phone push via the GitHub app)";
/** The deploy workflow's steps of our own: the note of what was built, the pause, the wait, and the look at the site. */
const BUILT = "Note what was built";
const PAUSE = "Give GitHub a moment to list the archive";
const WAIT = "Wait before publishing a second time";
const LIVE = "The site serves what was deployed";
const ALARM = "Tell the owner the page is behind";
const FALLBACK = "If the alert could not be written, say that much";

/** What a stand-in site was asked: the path, the rest of the address, a header the check sends, and when. */
interface Asked {
  url: string;
  close: () => Promise<void>;
  /** The paths asked for, in order. */
  asked: string[];
  /** The `checked` value of each request's address. */
  checked: (string | null)[];
  /** Each request's cache-control header. */
  cacheControl: (string | undefined)[];
  /** When each request arrived (ms). */
  at: number[];
}

/**
 * A stand-in for the live site: the data folder of a throwaway project,
 * served under /tracker/data/ the way GitHub Pages serves the real one.
 * `instead` answers one file differently (a copy of the site from before),
 * for the first `times` requests only when that is given: a deployment that
 * takes a moment to arrive. Anything under /moved/ is redirected to the same
 * path under /tracker/.
 */
function serveData(dataDir: string, instead: Record<string, string> = {}, times = Number.POSITIVE_INFINITY): Promise<Asked> {
  const asked: string[] = [];
  const checked: (string | null)[] = [];
  const cacheControl: (string | undefined)[] = [];
  const at: number[] = [];
  let answeredInstead = 0;
  const server: Server = createServer((req, res) => {
    const address = new URL(req.url ?? "/", "http://localhost");
    const path = address.pathname;
    if (path.startsWith("/moved/")) {
      res.writeHead(301, { location: `/tracker/${path.slice("/moved/".length)}${address.search}` }).end();
      return;
    }
    asked.push(path);
    checked.push(address.searchParams.get("checked"));
    cacheControl.push(req.headers["cache-control"]);
    at.push(performance.now());
    const rel = path.startsWith("/tracker/data/") ? path.slice("/tracker/data/".length) : null;
    const file = rel === null ? null : normalize(join(dataDir, rel));
    if (rel !== null && instead[rel] !== undefined && answeredInstead < times) {
      answeredInstead++;
      res.writeHead(200, { "content-type": "application/json" }).end(instead[rel]);
    } else if (file === null || !file.startsWith(dataDir) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
    } else {
      res.writeHead(200, { "content-type": "application/json" }).end(readFileSync(file));
    }
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      const close = () => new Promise<void>((done) => server.close(() => done()));
      resolve({ url: `http://127.0.0.1:${port}/tracker/`, close, asked, checked, cacheControl, at });
    });
  });
}

/** A stand-in for a site that takes the call and never says a word. */
function serveSilence(): Promise<{ url: string; close: () => Promise<void>; asked: string[] }> {
  const asked: string[] = [];
  const server: Server = createServer((req) => {
    asked.push(new URL(req.url ?? "/", "http://localhost").pathname);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      const close = () =>
        new Promise<void>((done) => {
          server.close(() => done());
          server.closeAllConnections();
        });
      resolve({ url: `http://127.0.0.1:${port}/tracker/`, close, asked });
    });
  });
}

const projects: Project[] = [];
const project = (name: string, opts: { trigger?: string } = {}): Project => {
  const p = new Project(name, opts);
  projects.push(p);
  return p;
};
afterAll(() => {
  for (const p of projects) p.remove();
});

/** What was typed into a manual run. GitHub hands a checkbox over as "true" or "false". */
interface Typed {
  buildings: string;
  capture: "true" | "false";
  skyline: "true" | "false";
}
/** `${{ inputs.… }}` on this run: empty unless it was started by hand. */
const inputs = (typed?: Typed): Record<string, string> => ({
  "inputs.buildings": typed?.buildings ?? "",
  "inputs.capture": typed?.capture ?? "",
  "inputs.skyline": typed?.skyline ?? "",
});
/** `${{ steps.flags.outputs.… }}` for the steps after "Resolve flags". */
const flagOutputs = (flags: Ran): Record<string, string> =>
  Object.fromEntries(Object.entries(flags.outputs).map(([name, value]) => [`steps.flags.outputs.${name}`, value]));

const EVERYTHING = "capture=false\nskyline=false\nbuildings=\nrefresh_args=\n";
const snapshots = (p: Project): string[] => readdirSync(join(p.root, "data", "snapshots")).sort();
const readSnapshot = (p: Project, file: string): Snapshot =>
  SnapshotSchema.parse(JSON.parse(readFileSync(join(p.root, "data", "snapshots", file), "utf8")));

/**
 * The scrape step, kept offline. Its command is pinned first: nothing else is ever run with `--fixtures` added.
 * `env` is for a stand-in the step is run with (the machine's clock, below).
 */
async function scrapeOffline(p: Project, event: string, flags: Ran, env: Record<string, string> = {}): Promise<Ran> {
  const step = stepNamed(SCRAPE_JOB, SCRAPE);
  expect(step.run).toBe("npm run refresh -- $REFRESH_ARGS");
  return p.run(step, event, flagOutputs(flags), { append: " --fixtures", env });
}

/**
 * A stand-in for the machine's clock, for a step: the program's own clock starts at `instant`
 * (helpers/moved-clock.cjs, loaded into the step's processes before anything else).
 */
const clockAt = (instant: string): Record<string, string> => ({
  NODE_OPTIONS: `--require ${JSON.stringify(join(REPO, "scraper", "test", "helpers", "moved-clock.cjs"))}`,
  REHEARSAL_CLOCK: instant,
});

/** 1250 LaSalle is read from a listing site: its page there, the file read before it, and its saved pages here. */
const LASALLE = "1250-lasalle";
const LASALLE_PAGE = "https://www.rentable.co/chicago-il/1250-lasalle";
const LASALLE_ROBOTS = "https://www.rentable.co/robots.txt";
const LASALLE_SAVED = join(REPO, "scraper", "fixtures", LASALLE);
/** Every file of a folder, by name: its size and a digest of its bytes. */
const bytesOf = (dir: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(dir)
      .sort()
      .map((name) => {
        const bytes = readFileSync(join(dir, name));
        return [name, `${bytes.length} bytes, sha256 ${createHash("sha256").update(bytes).digest("hex")}`];
      }),
  );

/** A stand-in for `sleep` that returns at once and only writes down how long it was asked to sleep. */
function standInForSleep(p: Project): { path: string; slept: string } {
  const bin = join(p.root, ".stand-in-sleep");
  mkdirSync(bin);
  writeFileSync(join(bin, "sleep"), '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$SLEPT"\n');
  chmodSync(join(bin, "sleep"), 0o755);
  return { path: bin, slept: join(p.temp, "slept.txt") };
}

/**
 * A stand-in for `gh` that writes down every call, one after another, and
 * answers as `gh issue create` does: with the new issue's address. With
 * GH_FAILS set it fails instead, as `gh` does: those words on its error
 * stream, and a status that is not 0. With GH_HANGS set it does not come
 * back (for ten seconds, which is longer than anything here waits).
 */
function standInForGhThatCounts(p: Project): { path: string; called: string; calls: () => string[][] } {
  const bin = join(p.root, ".stand-in-gh-counting");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    '#!/usr/bin/env bash\n{ printf -- "--- token=%s\\n" "$GH_TOKEN"; printf "%s\\n" "$@"; } >> "$GH_CALLED"\nif [ -n "$GH_HANGS" ]; then exec sleep 10; fi\nif [ -n "$GH_FAILS" ]; then echo "$GH_FAILS" >&2; exit 1; fi\necho "https://github.com/example/tracker/issues/121"\n',
  );
  chmodSync(join(bin, "gh"), 0o755);
  const called = join(p.temp, "gh-calls.txt");
  const calls = (): string[][] =>
    existsSync(called)
      ? readFileSync(called, "utf8")
          .split(/^--- /m)
          .filter((call) => call !== "")
          .map((call) => call.trimEnd().split("\n"))
      : [];
  return { path: bin, called, calls };
}

/** A stand-in for GitHub's list of issues: answers every request with this list, and writes down what was asked. */
function serveIssues(issues: unknown[]): Promise<{ url: string; asked: string[]; close: () => Promise<void> }> {
  const asked: string[] = [];
  const server: Server = createServer((req, res) => {
    asked.push(req.url ?? "");
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(issues));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${port}`, asked, close: () => new Promise<void>((done) => server.close(() => done())) });
    });
  });
}

/** A stand-in for the `gh` program that only writes down how it was called. */
function standInForGh(p: Project): { path: string; called: string } {
  const bin = join(p.root, ".stand-in");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), '#!/usr/bin/env bash\n{ printf "token=%s\\n" "$GH_TOKEN"; printf "%s\\n" "$@"; } > "$GH_CALLED"\n');
  chmodSync(join(bin, "gh"), 0o755);
  return { path: bin, called: join(p.temp, "gh-called.txt") };
}

describe("the refresh workflow keeps no logic of its own", () => {
  const scripts = (JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
  const SKYLINE = "Generate skyline (when missing or requested)";
  const UNITMAP = "Update unit-position maps";

  it("every step of the job is run by a test, or is named here with the reason it is not", () => {
    const how: Record<string, string> = {
      "actions/checkout@v4": "GitHub's own: the checkout",
      "actions/setup-node@v4": "GitHub's own: Node",
      "npm ci": "not run: installs the dependencies these tests are already running on",
      [BROWSER]: "run below",
      "Cache Playwright browser": "GitHub's own: a cache, and only when a building needs a browser",
      "Install Playwright Chromium": "not run: downloads a browser, and only when a building needs one",
      [FLAGS]: "run below, started every way the job can start",
      [SKYLINE]: "not run: asks OpenStreetMap; allowed to fail without failing the job",
      [SCRAPE]: "run below, against the recorded responses",
      [UNITMAP]: "not run: reads the leasing site's floor plate; allowed to fail without failing the job",
      [COMMIT]: "ci-commit.test.ts runs the script it calls against real repositories",
      [ALERTS]: "run below, with a stand-in for gh",
    };
    // A step added, removed or reordered has to be put right here — and so
    // be thought about — before this passes again.
    expect(SCRAPE_JOB.map((s) => s.name)).toEqual(Object.keys(how));

    // The steps that are one command each, word for word.
    expect(stepNamed(SCRAPE_JOB, FLAGS).run).toBe("npm run -s ci:flags");
    expect(stepNamed(SCRAPE_JOB, SCRAPE).run).toBe("npm run refresh -- $REFRESH_ARGS");
    expect(stepNamed(SCRAPE_JOB, COMMIT).run).toBe("bash .github/scripts/commit-snapshot.sh");
    expect(existsSync(join(REPO, ".github", "scripts", "commit-snapshot.sh"))).toBe(true);
    expect(existsSync(join(REPO, ".github", "scripts", "merge-unitmap.mjs"))).toBe(true);

    // The steps a test runs always run on GitHub too, and exactly as written:
    // none is conditional, and none has a setting beyond these. (The reader
    // refuses `shell`, `working-directory` and the like outright.)
    expect(stepNamed(SCRAPE_JOB, BROWSER).keys).toEqual({ name: BROWSER, id: "browser" });
    expect(stepNamed(SCRAPE_JOB, FLAGS).keys).toEqual({ name: FLAGS, id: "flags" });
    expect(stepNamed(SCRAPE_JOB, SCRAPE).keys).toEqual({ name: SCRAPE, id: "scrape" });
    expect(stepNamed(SCRAPE_JOB, COMMIT).keys).toEqual({ name: COMMIT });
    // Alerting may fail; the snapshot is committed before it runs.
    expect(stepNamed(SCRAPE_JOB, ALERTS).keys).toEqual({ name: ALERTS, "continue-on-error": "true" });

    // The steps no test runs: the command, its npm script and the program's
    // subcommand are pinned, each may fail without failing the job, and the
    // conditions name outputs that the steps run here do write.
    expect(stepNamed(SCRAPE_JOB, SKYLINE).run).toBe("npm run skyline");
    expect(stepNamed(SCRAPE_JOB, UNITMAP).run).toBe("npm run unitmap");
    const cli = readFileSync(join(REPO, "scraper", "src", "cli.ts"), "utf8");
    for (const name of ["skyline", "unitmap"]) {
      expect(scripts[name]).toBe(`tsx scraper/src/cli.ts ${name}`);
      expect(cli).toContain(`case "${name}": {`);
    }
    expect(stepNamed(SCRAPE_JOB, SKYLINE).keys).toEqual({
      name: SKYLINE,
      if: "steps.flags.outputs.skyline == 'true' || hashFiles('data/skyline.geojson') == ''",
      "continue-on-error": "true",
    });
    expect(stepNamed(SCRAPE_JOB, UNITMAP).keys).toEqual({ name: UNITMAP, "continue-on-error": "true" });
    for (const name of ["Cache Playwright browser", "Install Playwright Chromium"]) {
      expect(stepNamed(SCRAPE_JOB, name).keys["if"], name).toBe("steps.browser.outputs.needed == 'true'");
    }
  });

  it("has four jobs, and the first decides whether the others run", () => {
    expect(jobNames("refresh.yml")).toEqual(["due", "scrape", "deploy", "health"]);
    const refreshText = readFileSync(join(REPO, ".github", "workflows", "refresh.yml"), "utf8");
    // A run is asked for every hour; which of them does the day's refresh is
    // the first job's to say. And a push starts one only when it changes the
    // trigger file: every other push to the branch is not a refresh.
    expect(bare(refreshText)).toContain(
      '\n  push:\n    branches: [claude/repo-reset-4my0gv, main]\n    paths: [".github/refresh-trigger"]\n  schedule:\n    - cron: "17 * * * *"\n\npermissions:\n',
    );
    // What the run may do; then the queue; then the first job. Whole,
    // comments aside. One refresh RUN at a time, from its first job to its
    // last, and none cut short: the first job decides from what is on the
    // branch, so of two runs GitHub starts together the second has to wait
    // until the first has committed its snapshot, or both would scrape.
    // Every run that arrives meanwhile waits its turn (`queue: max`): left
    // to itself GitHub keeps one waiting and ends the others "cancelled".
    // No job has a queue of its own (the same name on a run and on one of
    // its jobs would have the job wait for its own run).
    expect(bare(refreshText)).toContain(
      "\npermissions:\n  contents: write\n  pages: write\n  id-token: write\n  issues: write # price alerts\n\nconcurrency:\n  group: refresh\n  queue: max\n\njobs:\n  due:\n",
    );
    expect(refreshText.match(/^ *concurrency:.*$/gm)).toEqual(["concurrency:"]);
    expect(refreshText).not.toContain("cancel-in-progress");
    // The scrape runs when the first job says a refresh is due, and only
    // then; its outputs feed the last job.
    expect(readJob("refresh.yml", "scrape").keys).toEqual({ needs: "due", if: "needs.due.outputs.due == 'true'", "runs-on": "ubuntu-latest", outputs: "", steps: "" });
    expect(bare(refreshText)).toContain(
      "\n  scrape:\n    needs: due\n    if: needs.due.outputs.due == 'true'\n    runs-on: ubuntu-latest\n    outputs:\n      ok: ${{ steps.scrape.outputs.ok }}\n      total: ${{ steps.scrape.outputs.total }}\n      failed: ${{ steps.scrape.outputs.failed }}\n    steps:\n",
    );
    // The site is rebuilt after every scrape, by the deploy workflow — and
    // not when there was none: a job is skipped when the job it needs was.
    expect(readJob("refresh.yml", "deploy").keys).toEqual({ needs: "scrape", uses: "./.github/workflows/deploy.yml", permissions: "" });
    // What of its rights the run hands the deployment, whole: without
    // `pages` or `id-token` no try at publishing can work, and a called
    // workflow may be handed no more than its caller has.
    // (The fourth is for the alarm at the end of the deployment: a called
    // workflow whose job asks for a right its caller did not hand on is
    // refused by GitHub before anything runs, the scrape included.)
    expect(refreshText).toContain(
      "\n  deploy:\n    needs: scrape\n    uses: ./.github/workflows/deploy.yml\n    permissions:\n      contents: read\n      pages: write\n      id-token: write\n      issues: write # the alarm when the page could not be updated\n\n",
    );
    expect(readJob("refresh.yml", "health").keys).toEqual({
      needs: "scrape",
      if: "needs.scrape.outputs.ok == '0'",
      "runs-on": "ubuntu-latest",
      steps: "",
    });
    // It ends the run red when no building could be read. To the runs that follow, a red scheduled run
    // is a failed try (refresh-due.mjs): that is what has such a refresh tried again an hour later, not at once.
    expect(refreshText.trimEnd().endsWith('buildings could be scraped (${{ needs.scrape.outputs.failed }}). See the scrape job\'s summary."\n          exit 1')).toBe(true);
  });

  /** The name the site's archive is uploaded under and asked for by, and where the published site's address comes from. */
  const ARCHIVE = "github-pages-${{ github.run_attempt }}";
  const PUBLISHED_AT = "${{ steps.again.outputs.page_url || steps.deployment.outputs.page_url }}";
  /** What the run says, in its summary, when the first try at publishing failed. */
  const SECOND_TRY_NOTICE =
    'echo "::notice::The first try at publishing failed (the error above is its own). Trying once more in a minute; the run turns red only if that fails too."';
  /** The steps of a job that are conditional or may fail without ending it, by id or else by name. */
  const quietOrConditional = (job: { steps: { name: string; keys: Record<string, string> }[] }): string[] =>
    job.steps.filter((s) => "if" in s.keys || "continue-on-error" in s.keys).map((s) => s.keys["id"] ?? s.name);

  /** The page alarm's two steps of our own: the program, which does all of it; and what is said when the program could not. */
  const TELL_THE_OWNER = 'npm run -s ci:page-alarm -- --out="$RUNNER_TEMP"';
  const SAY_THAT_MUCH = [
    "gh issue create \\",
    `  --title "${FALLBACK_TITLE}" \\`,
    '  --body "A run could not publish the page, or could not check it, and the step that writes the alert failed as well. What went wrong is on the run\'s page: $RUN_URL" \\',
    '  --repo "$GITHUB_REPOSITORY"',
  ].join("\n");

  /** One job of refresh.yml as text, from its name to the next job's, comments included. */
  const refreshJobText = (job: string): string => {
    const text = readFileSync(join(REPO, ".github", "workflows", "refresh.yml"), "utf8");
    const start = text.indexOf(`\n  ${job}:\n`);
    expect(start, `refresh.yml has a job "${job}"`).toBeGreaterThan(-1);
    const next = text.slice(start + 1).search(/\n  [a-z][\w-]*:\n/);
    return next === -1 ? text.slice(start) : text.slice(start, start + 1 + next);
  };

  /** A workflow's text without the lines that are only a comment. */
  const bare = (text: string): string =>
    text
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .join("\n");

  /** deploy.yml as text, and the part of it that is one job (from its name to the next job's, comments included). */
  const deployText = (): string => readFileSync(join(REPO, ".github", "workflows", "deploy.yml"), "utf8");
  const jobText = (job: string): string => {
    const text = deployText();
    const start = text.indexOf(`\n  ${job}:\n`);
    expect(start, `deploy.yml has a job "${job}"`).toBeGreaterThan(-1);
    const next = text.slice(start + 1).search(/\n  [a-z][\w-]*:\n/);
    return next === -1 ? text.slice(start) : text.slice(start, start + 1 + next);
  };

  it("every run starts by asking whether the day's refresh is still to do, with nothing installed", () => {
    // GitHub is asked for a run every hour because it starts them hours
    // late, and by how much drifts; the first to start at or after 8 in the
    // morning in Chicago does the refresh. What "done" means is the
    // program's to say (.github/scripts/refresh-due.mjs, run by its own
    // test and, with the real scraper, further down). Held here: that the
    // job runs it, on the branch as it is now, with what it needs to ask
    // GitHub how many of the day's runs failed — and nothing more.
    const due = readJob("refresh.yml", "due");
    expect(due.keys).toEqual({ "runs-on": "ubuntu-latest", permissions: "", outputs: "", steps: "" });
    expect(bare(refreshJobText("due"))).toContain(
      "\n  due:\n    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n      actions: read # to ask how many of today's scheduled runs have failed\n    outputs:\n      due: ${{ steps.due.outputs.due }}\n    steps:\n",
    );
    // No `npm ci`: twenty-three runs in twenty-four end here, and a package
    // registry that is down must not be why the question cannot be answered.
    expect(due.steps.map((s) => s.keys["uses"] ?? s.run ?? "")).toEqual(["actions/checkout@v4", "actions/setup-node@v4", "node .github/scripts/refresh-due.mjs"]);
    // The branch, not the commit the run started from: a run that waited its
    // turn has to see the snapshot the run before it committed. And the
    // job's token stays out of the checkout: only the last step is handed it.
    expect(due.steps.map((s) => s.with)).toEqual([{ ref: "${{ github.ref_name }}", "persist-credentials": "false" }, { "node-version": "22" }, {}]);
    expect(due.steps.map((s) => Object.keys(s.env))).toEqual([[], [], ["GH_TOKEN"]]);
    const ask = stepNamed(due.steps, DUE);
    expect(ask.keys).toEqual({ name: DUE, id: "due" });
    // No flags: the clock and the event are the run's own (the program takes others for rehearsals only).
    expect(ask.run).toBe("node .github/scripts/refresh-due.mjs");
    expect(ask.env).toEqual({ GH_TOKEN: "${{ github.token }}" });
    expect(quietOrConditional(due)).toEqual([]);
    expect(existsSync(join(REPO, ".github", "scripts", "refresh-due.mjs"))).toBe(true);
  });

  it("the scrape job reads the branch as it is when its turn comes too, not the commit the run was started from", () => {
    // A run that waited its turn, or that somebody started again from its
    // page, has to scrape from the branch as it is by then: a reader that
    // asks its source at most once a day, and not at all once it has been
    // refused, goes by the readings and the refusals in data/snapshots, and
    // those recorded since the run was started are only on the branch.
    const scrape = readJob("refresh.yml", "scrape");
    const checkout = scrape.steps[0]!;
    expect(checkout.keys).toEqual({ uses: "actions/checkout@v4" });
    // The branch, as the first job's checkout has it, and nothing more: the
    // job's token stays in this checkout, because the commit step pushes
    // from it (the first job's is the one that leaves it out).
    expect(checkout.with).toEqual({ ref: "${{ github.ref_name }}" });
    expect(readJob("refresh.yml", "due").steps[0]!.with["ref"]).toBe(checkout.with["ref"]);
    // The one checkout of the job, and its first step: a second one further
    // down would put the tree back, and take the run's own snapshot with it.
    expect(scrape.steps.map((s) => s.keys["uses"] ?? "").filter((uses) => uses.startsWith("actions/checkout"))).toEqual(["actions/checkout@v4"]);
    // The rest of what the job's `uses:` steps are handed, as it was.
    expect(scrape.steps.filter((s) => s.keys["uses"] !== undefined).map((s) => [s.keys["uses"], s.with])).toEqual([
      ["actions/checkout@v4", { ref: "${{ github.ref_name }}" }],
      ["actions/setup-node@v4", { "node-version": "22", cache: "npm" }],
      ["actions/cache@v4", { path: "~/.cache/ms-playwright", key: "playwright-${{ runner.os }}-${{ hashFiles('package-lock.json') }}" }],
    ]);
    // And the words beside it say why, so that the next reader of the file does not take it out.
    const comments = refreshJobText("scrape")
      .split("\n")
      .filter((line) => line.trim().startsWith("#"))
      .map((line) => line.trim().slice(1).trim())
      .join(" ");
    expect(comments).toContain("so that it sees the readings and the refusals recorded since it was started");
  });

  it("the site is built by one command, whose first half this file runs, and then looked at", () => {
    expect(jobNames("deploy.yml")).toEqual(["publish", "verify", "alarm"]);
    // Started three ways and no other — by a push to the published branch, by
    // hand, and by the refresh — and allowed three things and no others:
    // without `pages` or `id-token` no try at publishing can work. The top
    // of the file whole, comments aside.
    expect(
      bare(deployText()).startsWith(
        "name: Deploy dashboard\n\non:\n  push:\n    branches: [claude/repo-reset-4my0gv, main]\n  workflow_dispatch:\n  workflow_call: # chained from refresh.yml after it pushes new data\n\npermissions:\n  contents: read\n  pages: write\n  id-token: write\n\njobs:\n",
      ),
    ).toBe(true);

    const publish = readJob("deploy.yml", "publish");
    const verify = readJob("deploy.yml", "verify");
    expect(publish.keys).toEqual({ "runs-on": "ubuntu-latest", concurrency: "", environment: "", outputs: "", steps: "" });
    expect(verify.keys).toEqual({ needs: "publish", "runs-on": "ubuntu-latest", steps: "" });
    // Every step of both jobs, in order: one added, removed or moved has to be
    // put right here, and so be thought about, before this passes again. (A
    // second checkout after the first would put the tree back to the commit
    // the run started from, and the page would be built without the snapshot
    // the refresh had just pushed.) The note of what was built comes after
    // the build and before the publishing. (The pause, the two tries at
    // publishing and the wait between them have a test of their own, below.)
    const what = (job: typeof publish): string[] => job.steps.map((s) => s.keys["uses"] ?? s.run ?? "");
    expect(what(publish)).toEqual([
      "actions/checkout@v4",
      "actions/setup-node@v4",
      "npm ci",
      "npm run build",
      "npm run -s ci:built-at",
      "actions/configure-pages@v5",
      "actions/upload-pages-artifact@v3",
      "sleep 20",
      "actions/deploy-pages@v4",
      `${SECOND_TRY_NOTICE}\nsleep 60`,
      "actions/deploy-pages@v4",
    ]);
    expect(what(verify)).toEqual(["actions/checkout@v4", "actions/setup-node@v4", "npm ci", "npm run -s ci:verify-live"]);
    // What each of GitHub's own steps is handed, whole. A setting added to
    // one of them — a time limit in the wrong unit, another token, a
    // checkout of part of the tree (which would leave the check without the
    // snapshots it holds the page to) — changes what runs as surely as a
    // new step does.
    const branch = { ref: "${{ github.ref_name }}" };
    const node = { "node-version": "22", cache: "npm" };
    expect(publish.steps.map((s) => s.with)).toEqual([
      branch,
      node,
      {},
      {},
      {},
      { enablement: "true" },
      { name: ARCHIVE, path: "web/dist" },
      {},
      { artifact_name: ARCHIVE },
      {},
      { artifact_name: ARCHIVE },
    ]);
    expect(verify.steps.map((s) => s.with)).toEqual([branch, node, {}, {}]);
    // No step is given variables of its own but the look at the site.
    expect([...publish.steps, ...verify.steps].filter((s) => Object.keys(s.env).length > 0).map((s) => s.name)).toEqual([LIVE]);
    // Each job's own settings, whole (comments aside): nothing added, nothing written twice.
    expect(bare(jobText("publish"))).toContain(
      `\n  publish:\n    runs-on: ubuntu-latest\n    concurrency:\n      group: pages\n      cancel-in-progress: false\n    environment:\n      name: github-pages\n      url: ${PUBLISHED_AT}\n    outputs:\n      built_at: \${{ steps.built.outputs.built_at }}\n      page_url: ${PUBLISHED_AT}\n    steps:\n`,
    );
    expect(bare(jobText("verify"))).toContain("\n  verify:\n    needs: publish\n    runs-on: ubuntu-latest\n    steps:\n");
    // None of the steps conditional and none allowed to fail quietly — but
    // for the first try at publishing, the wait and the second try, which
    // are named here and held in the test below. A page that is behind turns
    // the run red.
    expect(quietOrConditional(publish)).toEqual(["deployment", WAIT, "again"]);
    expect(quietOrConditional(verify)).toEqual([]);
    expect(stepNamed(publish.steps, BUILT).keys).toEqual({ name: BUILT, id: "built" });
    expect(scripts["build"]).toBe("npm run build:data && npm run -w web build");

    // What is published is the built site, and the check is handed where it went and what was built.
    const text = jobText("publish");
    expect(text).toContain(`      - uses: actions/upload-pages-artifact@v3\n        with:\n          name: ${ARCHIVE}\n          path: web/dist\n`);
    expect(text).toContain("      built_at: ${{ steps.built.outputs.built_at }}\n");
    expect(text).toContain(`      page_url: ${PUBLISHED_AT}\n`);
    const look = stepNamed(verify.steps, LIVE);
    expect(look.keys).toEqual({ name: LIVE });
    expect(look.env).toEqual({ SITE_URL: "${{ needs.publish.outputs.page_url }}", BUILT_AT: "${{ needs.publish.outputs.built_at }}" });
  });

  it("publishing pauses after the upload, is tried a second time if the first try fails, and turns the run red if both do", () => {
    // Not something a test here can run: the publishing step is GitHub's own
    // action, and the conditions are in GitHub's own language. What is held
    // is the wiring — each step, what it is handed, its conditions — and
    // what each part is for. (The conditions, the ids and the hand-over of
    // the address were run on GitHub's runners once, with a stand-in for the
    // publishing step, before this was merged; the upload, the archive's
    // name and the pause were not. See AUDIT.md, 24 Nov 2026.)
    //
    // Why it is there: the action asks for the uploaded archive once, and
    // GitHub does not always list an archive in the moment after taking it.
    // On 24 Nov 2026 two scheduled refreshes in a row scraped, committed,
    // and failed at this step — the first of them that way — and the page
    // was left two snapshots behind.
    const publish = readJob("deploy.yml", "publish");
    const steps = publish.steps;
    const at = (id: string): number => {
      const found = steps.flatMap((s, i) => (s.keys["id"] === id ? [i] : []));
      expect(found, `one step with the id "${id}"`).toHaveLength(1);
      return found[0]!;
    };
    const upload = steps.findIndex((s) => s.keys["uses"] === "actions/upload-pages-artifact@v3");
    const pause = steps.indexOf(stepNamed(steps, PAUSE));
    const wait = steps.indexOf(stepNamed(steps, WAIT));
    // In this order, with nothing in between, and nothing after.
    expect([upload, pause, at("deployment"), wait, at("again")]).toEqual([upload, upload + 1, upload + 2, upload + 3, upload + 4]);
    expect(at("again")).toBe(steps.length - 1);

    // The pause is unconditional: every deployment gets it.
    expect(stepNamed(steps, PAUSE).keys).toEqual({ name: PAUSE });
    expect(stepNamed(steps, PAUSE).run).toBe("sleep 20");

    // The first try may fail without ending the job — the one step here that
    // may, and only because the second try follows when it does.
    expect(steps[at("deployment")]!.keys).toEqual({ id: "deployment", uses: "actions/deploy-pages@v4", "continue-on-error": "true" });

    // The wait and the second try run when the first try failed, and only
    // then. `outcome` is the step's result before "may fail" is applied;
    // `conclusion`, the result after it, reads "success" for a failed first
    // try, and a condition written with it would never be true: a failed
    // deployment would end the job green. Hence the exact words.
    const FIRST_FAILED = "steps.deployment.outcome == 'failure'";
    expect(stepNamed(steps, WAIT).keys).toEqual({ name: WAIT, if: FIRST_FAILED });
    expect(stepNamed(steps, WAIT).run).toBe(`${SECOND_TRY_NOTICE}\nsleep 60`);
    // The second try may NOT fail quietly: with both tries failed the job
    // fails, the check after it is skipped, and the run is red.
    expect(steps[at("again")]!.keys).toEqual({ id: "again", if: FIRST_FAILED, uses: "actions/deploy-pages@v4" });

    // One archive, under one name, for the upload and both tries, and
    // nothing else handed to any of the three. The name carries the attempt,
    // so that a job run again by hand asks for its own archive: under one
    // name for every attempt it would, by the report on the action's own
    // tracker, find two and refuse both.
    const text = jobText("publish");
    expect(ARCHIVE).toBe("github-pages-${{ github.run_attempt }}");
    expect(steps[upload]!.with).toEqual({ name: ARCHIVE, path: "web/dist" });
    expect(steps[at("deployment")]!.with).toEqual({ artifact_name: ARCHIVE });
    expect(steps[at("again")]!.with).toEqual({ artifact_name: ARCHIVE });
    expect(text).toContain(`      - id: deployment\n        uses: actions/deploy-pages@v4\n        continue-on-error: true\n        with:\n          artifact_name: ${ARCHIVE}\n`);
    expect(text).toContain(`      - id: again\n        if: ${FIRST_FAILED}\n        uses: actions/deploy-pages@v4\n        with:\n          artifact_name: ${ARCHIVE}\n`);

    // Where the site went is handed on from whichever try published it: the
    // second when there was one, else the first. (A first try that failed
    // after it had made a deployment has an address too; the second's comes
    // first.) The same for the address shown beside the run.
    expect(PUBLISHED_AT).toBe("${{ steps.again.outputs.page_url || steps.deployment.outputs.page_url }}");
    expect(text).toContain(`    environment:\n      name: github-pages\n      url: ${PUBLISHED_AT}\n`);
    expect(text.match(/^ +(?:url|page_url): .*$/gm)).toEqual([`      url: ${PUBLISHED_AT}`, `      page_url: ${PUBLISHED_AT}`]);
  });

  it("the pause and the wait run as written: twenty seconds, then a notice and sixty more", async () => {
    // These two commands are this repository's own, so they are run, as the
    // runner runs them — with a stand-in for `sleep` that returns at once
    // and writes down what it was asked for. (Whether the wait runs at all
    // is GitHub's to decide, from the condition held above.)
    const p = new Project("pause");
    try {
      const sleep = standInForSleep(p);
      const steps = jobSteps("deploy.yml", "publish");
      const pause = await p.run(stepNamed(steps, PAUSE), "schedule", {}, { path: sleep.path, env: { SLEPT: sleep.slept } });
      expect({ code: pause.code, stdout: pause.stdout, stderr: pause.stderr }).toEqual({ code: 0, stdout: "", stderr: "" });
      expect(readFileSync(sleep.slept, "utf8")).toBe("20\n");

      const wait = await p.run(stepNamed(steps, WAIT), "schedule", {}, { path: sleep.path, env: { SLEPT: sleep.slept } });
      expect({ code: wait.code, stderr: wait.stderr }).toEqual({ code: 0, stderr: "" });
      // One line for the run's summary, saying what is about to happen and what would turn the run red.
      expect(wait.stdout).toBe(
        "::notice::The first try at publishing failed (the error above is its own). Trying once more in a minute; the run turns red only if that fails too.\n",
      );
      expect(readFileSync(sleep.slept, "utf8")).toBe("20\n60\n");
    } finally {
      p.remove();
    }
  });

  it("the page alarm runs when publishing or the check failed, and only then; it alone may open issues", () => {
    // Whether the job runs is GitHub's to decide, from `needs` and `if`, so
    // that is not something a test here can run. What is held is the wiring.
    // (What was seen of it on GitHub's own runners before it was merged, and
    // what was not, is in AUDIT.md, 9 Dec 2026.)
    const alarm = readJob("deploy.yml", "alarm");
    expect(alarm.keys).toEqual({ needs: "[publish, verify]", if: "failure()", "runs-on": "ubuntu-latest", permissions: "", steps: "" });
    // The job's own settings whole, comments aside. `failure()`, not
    // `always()`: a run that someone cancelled is not an alarm. To read the
    // repository and to open issues, and nothing else — asked for by this
    // job alone, so that the two jobs before it stay without it.
    expect(bare(jobText("alarm"))).toContain(
      "\n  alarm:\n    needs: [publish, verify]\n    if: failure()\n    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n      issues: write\n    steps:\n",
    );
    expect(bare(jobText("publish"))).not.toContain("issues:");
    expect(bare(jobText("verify"))).not.toContain("issues:");
    expect(bare(deployText()).match(/^ *issues: .*$/gm)).toEqual(["      issues: write"]);

    // Its steps, in order, and what each is handed: the branch as it is now
    // (the newest snapshot on it is what the alarm reports), without the
    // job's token left in the checkout; Node; the dependencies; the program,
    // which does all of it; and the step that speaks when one of those
    // failed.
    expect(alarm.steps.map((s) => s.keys["uses"] ?? s.run ?? "")).toEqual(["actions/checkout@v4", "actions/setup-node@v4", "npm ci", TELL_THE_OWNER, SAY_THAT_MUCH]);
    expect(alarm.steps.map((s) => s.with)).toEqual([{ ref: "${{ github.ref_name }}", "persist-credentials": "false" }, { "node-version": "22", cache: "npm" }, {}, {}, {}]);
    const tell = stepNamed(alarm.steps, ALARM);
    // No time limit here: the program keeps its own for everything it waits
    // for (a look, a question to GitHub, a try at opening the issue), about
    // thirteen minutes if every one runs out.
    expect(tell.keys).toEqual({ name: ALARM });
    // One command, with no flag but where to write: how long it watches the
    // page and how often it tries to open the issue are the program's own.
    expect(tell.run).toBe(TELL_THE_OWNER);
    // How the two jobs ended, when this run's copy was built and where the
    // site is — each from the job that knows it — and the run's own address,
    // for the person who wants the details.
    expect(tell.env).toEqual({
      GH_TOKEN: "${{ github.token }}",
      PUBLISH: "${{ needs.publish.result }}",
      VERIFY: "${{ needs.verify.result }}",
      BUILT_AT: "${{ needs.publish.outputs.built_at }}",
      SITE_URL: "${{ needs.publish.outputs.page_url }}",
      RUN_URL: "${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}",
    });

    // An alarm must not be the thing that fails silently. The one
    // conditional step in the job runs when a step before it failed — the
    // install, the program, or its three tries at opening the issue — and
    // says, with `gh` alone, that the page may be behind. Nothing here may
    // fail quietly: an alarm that could not be raised at all is a red job.
    expect(quietOrConditional(alarm)).toEqual([FALLBACK]);
    const sayThatMuch = stepNamed(alarm.steps, FALLBACK);
    expect(sayThatMuch.keys).toEqual({ name: FALLBACK, if: "failure()" });
    expect(alarm.steps.indexOf(sayThatMuch)).toBe(alarm.steps.length - 1);
    expect(sayThatMuch.run).toBe(SAY_THAT_MUCH);
    expect(sayThatMuch.env).toEqual({
      GH_TOKEN: "${{ github.token }}",
      RUN_URL: "${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}",
    });
    expect(alarm.steps.filter((s) => Object.keys(s.env).length > 0).map((s) => s.name)).toEqual([ALARM, FALLBACK]);
    // Its title is the one the program knows not to take for the day's alarm.
    expect(SAY_THAT_MUCH).toContain('--title "Tracker problem: the page may be behind, and the alert about it could not be written"');

    expect(scripts["ci:page-alarm"]).toBe("tsx scraper/src/cli.ts page-alarm");
    expect(readFileSync(join(REPO, "scraper", "src", "cli.ts"), "utf8")).toContain('case "page-alarm": {');
  });

  it("deployments wait for one another; none is cancelled while it publishes, and none waits for another's check", () => {
    // Not something a test here can run: it is GitHub's own scheduling. What
    // can be held is the setting, and the reason for it (see deploy.yml): on
    // 23 Nov 2026 a deployment cancelled mid-publish left the site a
    // snapshot behind while the run that replaced it reported success.
    // (One deployment may wait. A third arriving takes the waiting one's
    // place, by GitHub's rule; the one that then runs builds from the branch
    // as it is by then, so nothing is left out of the page.)
    const publish = jobText("publish");
    expect(publish).toMatch(/\n    concurrency:\n      group: pages\n(?:      #.*\n)*      cancel-in-progress: false\n/);
    // The queue is the publishing job's alone. Held by the whole workflow, it
    // would also be held while a failing check looks for twelve minutes, and
    // the deployment that would put the page right would wait behind it.
    expect(deployText()).not.toMatch(/^concurrency:/m);
    expect(jobText("verify")).not.toContain("concurrency");

    // The build — inside the queue — checks out the branch, not the commit
    // that started the run: the refresh's own deployment has to carry the
    // snapshot it has just pushed. This is asked of the publishing job's own
    // text: another job's checkout must not be able to stand in for it.
    expect(publish).toMatch(/\n      - uses: actions\/checkout@v4\n        with:\n(?:          #.*\n)*          ref: \$\{\{ github\.ref_name \}\}\n/);
    // The check reads the branch too, for the newest snapshot on it: the
    // page has to show that one, whichever commit the run started from. Each
    // job's text is asked on its own, so neither checkout can stand in for
    // the other (as the check's once did for the build's).
    expect(jobText("verify")).toMatch(/\n      - uses: actions\/checkout@v4\n        with:\n          ref: \$\{\{ github\.ref_name \}\}\n/);
  });
});

describe("step “Resolve flags”, started every way the job can start", () => {
  const LEFT_IN_THE_FILE = "capture skyline buildings=the-leo\n";
  const starts: {
    title: string;
    event: string;
    typed?: Typed;
    /** The trigger file in the checkout; left out = the one committed in this repository. */
    trigger?: string;
    writes?: string;
    refuses?: RegExp;
  }[] = [
    {
      title: "the scheduled run scrapes everything — whatever somebody left in the trigger file",
      event: "schedule",
      trigger: LEFT_IN_THE_FILE,
      writes: EVERYTHING,
    },
    {
      title: "the push that lands the trigger file committed here scrapes everything",
      event: "push",
      writes: EVERYTHING,
    },
    {
      title: "a push whose trigger file names flags gets them",
      event: "push",
      trigger: "# the two that failed this morning\ncapture skyline buildings=the-leo,stead-220\n",
      writes: "capture=true\nskyline=true\nbuildings=the-leo,stead-220\nrefresh_args=--buildings=the-leo,stead-220 --capture\n",
    },
    {
      title: "a manual run with nothing typed scrapes everything",
      event: "workflow_dispatch",
      typed: { buildings: "", capture: "false", skyline: "false" },
      trigger: LEFT_IN_THE_FILE,
      writes: EVERYTHING,
    },
    {
      title: "a manual run gets what was typed",
      event: "workflow_dispatch",
      typed: { buildings: "the-leo, stead-220", capture: "true", skyline: "false" },
      writes: "capture=true\nskyline=false\nbuildings=the-leo,stead-220\nrefresh_args=--buildings=the-leo,stead-220 --capture\n",
    },
    {
      title: "a manual run's two boxes are two different things",
      event: "workflow_dispatch",
      typed: { buildings: "", capture: "false", skyline: "true" },
      writes: "capture=false\nskyline=true\nbuildings=\nrefresh_args=\n",
    },
    {
      title: "a push whose trigger file asks only for the skyline does not save raw responses",
      event: "push",
      trigger: "skyline\n",
      writes: "capture=false\nskyline=true\nbuildings=\nrefresh_args=\n",
    },
    {
      title: "a list that is not building ids stops the job before it scrapes, and says why",
      event: "workflow_dispatch",
      typed: { buildings: "the-leo; echo injected", capture: "false", skyline: "false" },
      refuses: /^::error::The list of buildings is not a list of building ids/m,
    },
    {
      title: "a building that does not exist stops the job, by name",
      event: "workflow_dispatch",
      typed: { buildings: "the-leo,the-loe", capture: "false", skyline: "false" },
      refuses: /^::error::There is no building "the-loe"\. Known buildings: 1225-old-town, /m,
    },
  ];

  for (const start of starts) {
    it.concurrent(start.title, { timeout: 120_000 }, async () => {
      const p = project("flags", start.trigger === undefined ? {} : { trigger: start.trigger });
      const ran = await p.run(stepNamed(SCRAPE_JOB, FLAGS), start.event, inputs(start.typed));
      if (start.refuses) {
        expect(ran.code).toBe(1);
        expect(ran.stderr).toMatch(start.refuses);
        expect(ran.written).toBe(""); // nothing for the later steps to act on
      } else {
        expect(ran.code, ran.stderr).toBe(0);
        expect(ran.written).toBe(start.writes);
        expect(ran.stdout).toMatch(/^Refresh requested by /m);
      }
    });
  }
});

describe("the job from start to compiled data, command by command", { timeout: 300_000 }, () => {
  it("a scheduled run reads every building, raises one alert for one real change, and compiles the site's data", async () => {
    const p = project("scheduled");

    // Step "Does any building need a browser?" — shell written in the workflow; today the answer is no.
    const browser = await p.run(stepNamed(SCRAPE_JOB, BROWSER), "schedule", {});
    expect(browser.code, browser.stderr).toBe(0);
    expect(browser.written).toBe("needed=false\n");

    // Step "Resolve flags".
    const flags = await p.run(stepNamed(SCRAPE_JOB, FLAGS), "schedule", inputs());
    expect(flags.code, flags.stderr).toBe(0);
    expect(flags.written).toBe(EVERYTHING);

    // Step "Scrape": every building, and the outputs and summary the rest of the workflow reads.
    const scrape = await scrapeOffline(p, "schedule", flags);
    expect(scrape.code, scrape.stderr).toBe(0);
    const tracked = (JSON.parse(readFileSync(join(p.root, "buildings.json"), "utf8")) as { buildings: { id: string }[] }).buildings.map((b) => b.id);
    expect(tracked).toHaveLength(9);
    expect(scrape.written).toBe(`ok=${tracked.length}\ntotal=${tracked.length}\nfailed=\n`);
    const workflow = readFileSync(join(REPO, ".github", "workflows", "refresh.yml"), "utf8");
    const read = [...workflow.matchAll(/steps\.scrape\.outputs\.([a-z_]+)/g)].map((m) => m[1]!);
    expect(read.sort()).toEqual(Object.keys(scrape.outputs).sort()); // the job's own outputs, and the "nothing could be read" alarm
    const summary = readFileSync(p.summary, "utf8");
    expect(summary).toContain(`${tracked.length}/${tracked.length} buildings ok`);
    expect(snapshots(p)).toHaveLength(1);
    const todayFile = snapshots(p)[0]!;
    expect(todayFile).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.json$/);
    const today = readSnapshot(p, todayFile);
    const ids = today.buildings.map((b) => b.buildingId);
    expect([...ids].sort()).toEqual([...tracked].sort());
    for (const b of today.buildings) {
      expect(b.status, b.buildingId).toBe("ok");
      expect(b.alsoListed, b.buildingId).toBeDefined();
      expect(summary).toContain(`| ${b.buildingId} | ok |`);
    }
    const b1225 = today.buildings.find((b) => b.buildingId === "1225-old-town")!;
    expect(b1225.units.length).toBeGreaterThanOrEqual(10);
    expect(b1225.units.every((u) => (u.leaseTerms?.length ?? 0) > 1 && u.availableDate !== null)).toBe(true);
    // What each SightMap feed's small print says of the lowest possible rent, as read: The Sinclair's sentence, which
    // buildings.json records, and nothing at the other two. So the summary lists no difference (and the compiled
    // pages below carry no warning).
    const sinclairWords = "Base Rent shown is the lowest possible rental price for the selected apartment home.";
    expect(Object.fromEntries(today.buildings.filter((b) => b.observed).map((b) => [b.buildingId, b.observed]))).toEqual({
      "1225-old-town": { lowestPossibleSentences: [] },
      "exhibit-on-superior": { lowestPossibleSentences: [] },
      "the-sinclair": { lowestPossibleSentences: [sinclairWords] },
    });
    expect(summary).not.toContain("disagrees with buildings.json");
    // 1250 LaSalle is read from Rentable's listing page, here from the saved copy of it. Its record says that no
    // site was asked (no later run takes a rehearsal for the day's one reading), names the page, and counts the
    // two things its reader asks for: the site's robots.txt, then the page. No other building's record is marked.
    const lasalle = today.buildings.find((b) => b.buildingId === LASALLE)!;
    expect(lasalle.offline).toBe(true);
    expect(lasalle.source).toEqual({ adapter: "rentable", fetchedUrl: LASALLE_PAGE, requests: 2 });
    expect(lasalle.units).toHaveLength(11);
    expect(lasalle.units.every((u) => u.priceFrom === true && u.sqft === null)).toBe(true);
    expect(today.buildings.filter((b) => b.offline !== undefined || b.askedAt !== undefined || b.notAsked !== undefined).map((b) => b.buildingId)).toEqual([LASALLE]);
    expect(summary).toContain(`| ${LASALLE} | ok | 11 listed | 2 |`);

    // Yesterday's run, so the next steps have something to compare with: the
    // same listings, except one studio or two-bedroom that cost $100 more.
    const yesterday: Snapshot = structuredClone(today);
    yesterday.timestamp = new Date(Date.parse(today.timestamp) - 24 * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const repriced = yesterday.buildings
      .find((b) => b.buildingId === "old-town-park-1")!
      .units.find((u) => u.unitNumber !== null && (u.beds === 0 || u.beds === 2))!;
    repriced.price += 100;
    if (repriced.priceMax !== undefined) repriced.priceMax += 100;
    SnapshotSchema.parse(yesterday);
    writeFileSync(join(p.root, "data", "snapshots", `${yesterday.timestamp.replaceAll(":", "-")}.json`), JSON.stringify(yesterday));

    // Step "Price alerts", all of it: the alert is worked out, and `gh` is
    // asked to open exactly one issue with that title and body.
    const gh = standInForGh(p);
    const alerts = await p.run(stepNamed(SCRAPE_JOB, ALERTS), "schedule", { "github.token": "stand-in-token" }, {
      path: gh.path,
      env: { GH_CALLED: gh.called },
    });
    expect(alerts.code, alerts.stderr).toBe(0);
    const title = readFileSync(join(p.temp, "alert-title.txt"), "utf8");
    const body = readFileSync(join(p.temp, "alert-body.md"), "utf8");
    expect(title).toMatch(/1 drop/);
    expect(body).toContain(`#${repriced.unitNumber}`);
    expect(body).toContain("▼$100");
    expect(body).not.toContain("New listings");
    expect(body).not.toContain("Scrape problems");
    // The foot of every price alert, whole, with the dashboard's address written out.
    expect(body.trimEnd().split("\n").pop()).toBe(
      `[Open the dashboard](https://rooneydude.github.io/chiapartment/) · snapshot ${today.timestamp} · weekday brief: [brief.json](https://rooneydude.github.io/chiapartment/data/brief.json)`,
    );
    expect(readFileSync(gh.called, "utf8").trimEnd().split("\n")).toEqual([
      "token=stand-in-token",
      "issue",
      "create",
      "--title",
      title.trimEnd(),
      "--body-file",
      join(p.temp, "alert-body.md"),
      "--repo",
      "example/tracker",
    ]);

    // The deploy job's "npm run build", first half: the site's data.
    const build = await p.run({ name: "build:data", run: "npm run -s build:data", env: {}, with: {}, keys: {} } satisfies Step, "schedule", {});
    expect(build.code, build.stderr).toBe(0);
    const compiled = <T>(path: string): T => JSON.parse(readFileSync(join(p.root, "web", "public", "data", path), "utf8")) as T;
    const config = compiled<CompiledConfig>("config.json");
    expect(config.health?.snapshots).toBe(2);
    expect(config.health?.skippedSnapshots).toBeUndefined();
    for (const id of ids) {
      const history = compiled<BuildingHistory>(`buildings/${id}.json`);
      expect(history.latest?.timestamp, id).toBe(today.timestamp);
      expect(history.lastAttempt?.status, id).toBe("ok");
      expect(history.warnings, id).toEqual([]);
    }
    const otp1 = compiled<BuildingHistory>("buildings/old-town-park-1.json");
    expect(otp1.delta?.priceChanges.map((c) => [c.unitNumber, c.from - c.to])).toEqual([[repriced.unitNumber, 100]]);
    expect(otp1.delta?.newUnits).toEqual([]);
    expect(otp1.delta?.removedUnits).toEqual([]);
    expect(existsSync(join(p.root, "web", "public", "data", "brief.json"))).toBe(true);
    expect(config.health?.latestSnapshot).toBe(today.timestamp);

    const builtAt = config.health!.generated;
    expect(Number.isNaN(Date.parse(builtAt))).toBe(false);

    // The deploy workflow's own two steps. "Note what was built" hands the last job the time this copy was built…
    const deployBuild = jobSteps("deploy.yml", "publish");
    const built = await p.run(stepNamed(deployBuild, BUILT), "schedule", {});
    expect(built.code, built.stderr).toBe(0);
    expect(built.written).toBe(`built_at=${builtAt}\n`);
    expect(built.stdout).toContain(`The site's data was built at ${builtAt}, from the snapshot of ${today.timestamp}.`);

    // …and "The site serves what was deployed" looks for that copy on the site.
    // Here the site is this project's compiled data, served the way Pages serves it.
    const look = stepNamed(jobSteps("deploy.yml", "verify"), LIVE);
    expect(look.run).toBe("npm run -s ci:verify-live");
    const site = await serveData(join(p.root, "web", "public", "data"));
    try {
      const handed = { "needs.publish.outputs.page_url": site.url, "needs.publish.outputs.built_at": built.outputs["built_at"]! };
      // First with two quick looks, so that a check which no longer knows its
      // own copy fails here in a second, not after twelve minutes of looking…
      const quick = await p.run(look, "schedule", handed, { append: " -- --attempts=2 --wait-ms=20" });
      expect(quick.code, quick.stderr).toBe(0);
      expect(quick.stdout).toContain(`The site serves a copy built at ${builtAt}, from the snapshot of ${today.timestamp} (look 1).`);
      // …then exactly as the workflow writes it.
      const fresh = await p.run(look, "schedule", handed);
      expect(fresh.code, fresh.stderr).toBe(0);
      expect(fresh.stdout).toContain(`The site serves a copy built at ${builtAt}, from the snapshot of ${today.timestamp} (look 1).`);
      expect(site.asked).toEqual(["/tracker/data/config.json", "/tracker/data/config.json"]);
      // Each look asks for an address of its own, and asks not to be given a kept copy.
      expect(site.checked[0]).toMatch(/^\d{13}-1$/);
      expect(site.checked[1]).toMatch(/^\d{13}-1$/);
      expect(site.checked[1]).not.toBe(site.checked[0]);
      expect(site.cacheControl).toEqual(["no-cache", "no-cache"]);
      // An address that has moved is followed to where the site is.
      const moved = await p.run(look, "schedule", { ...handed, "needs.publish.outputs.page_url": site.url.replace("/tracker/", "/moved/") }, { append: " -- --attempts=1" });
      expect(moved.code, moved.stderr).toBe(0);
      expect(moved.stdout).toContain(`The site serves a copy built at ${builtAt}, from the snapshot of ${today.timestamp} (look 1).`);
    } finally {
      await site.close();
    }

    // The case of 23 Nov: the deployment reports success and the site still
    // serves the copy from before, built from yesterday's snapshot. The run has to go red.
    const earlier = new Date(Date.parse(builtAt) - 4 * 60_000).toISOString();
    const before = JSON.stringify({ ...config, health: { ...config.health, generated: earlier, snapshots: 1, latestSnapshot: yesterday.timestamp } });
    const behind = await serveData(join(p.root, "web", "public", "data"), { "config.json": before });
    try {
      const handed = { "needs.publish.outputs.page_url": behind.url, "needs.publish.outputs.built_at": builtAt };
      const stale = await p.run(look, "schedule", handed, { append: " -- --attempts=3 --wait-ms=20" });
      expect(stale.code).toBe(1);
      expect(stale.stderr).toContain(
        `::error::The site does not serve what this run deployed. This run's copy was built at ${builtAt}; after 3 looks at ${behind.url} the site serves a copy built at ${earlier}, from the snapshot of ${yesterday.timestamp}.`,
      );
      expect(behind.asked).toHaveLength(3);

      // Told nothing, the check does not pass: an empty hand-over means the
      // workflow's wiring is broken, and a check that passed then would pass for ever.
      const untold = await p.run(look, "schedule", { "needs.publish.outputs.page_url": behind.url, "needs.publish.outputs.built_at": "" });
      expect(untold.code).toBe(1);
      expect(untold.stderr).toContain("::error::The build did not say when the site's copy was built (BUILT_AT is empty)");
      const nowhere = await p.run(look, "schedule", { "needs.publish.outputs.page_url": "", "needs.publish.outputs.built_at": builtAt });
      expect(nowhere.code).toBe(1);
      expect(nowhere.stderr).toContain("::error::The deployment did not say where the site is (SITE_URL is empty)");
      // Handed something, but not what it should be: refused by name, with what came.
      const noScheme = await p.run(look, "schedule", { "needs.publish.outputs.page_url": "example.github.io/tracker/", "needs.publish.outputs.built_at": builtAt });
      expect(noScheme.code).toBe(1);
      expect(noScheme.stderr).toContain('::error::The deployment handed over something that is not a web address (SITE_URL is "example.github.io/tracker/")');
      const notATime = await p.run(look, "schedule", { "needs.publish.outputs.page_url": behind.url, "needs.publish.outputs.built_at": "1" });
      expect(notATime.code).toBe(1);
      expect(notATime.stderr).toContain('::error::The build handed over something that is not a build time (BUILT_AT is "1")');
      expect(behind.asked).toHaveLength(3); // none of the four looked anywhere
      // …and the failure said the page is behind, because an older copy was read from it.
      expect(stale.stderr).toContain("the page is behind, and the next deployment should bring it up to date.");
    } finally {
      await behind.close();
    }

    // A deployment that takes a moment to arrive: the copy from before on the
    // first look, this run's on the second. The check waits between the two —
    // for real, by its own clock — and passes.
    const late = await serveData(join(p.root, "web", "public", "data"), { "config.json": before }, 1);
    try {
      const handed = { "needs.publish.outputs.page_url": late.url, "needs.publish.outputs.built_at": builtAt };
      const arrived = await p.run(look, "schedule", handed, { append: " -- --attempts=3 --wait-ms=700" });
      expect(arrived.code, arrived.stderr).toBe(0);
      expect(arrived.stdout).toContain(`Look 1 of 3: the site serves a copy built at ${earlier}, from the snapshot of ${yesterday.timestamp};`);
      expect(arrived.stdout).toContain(`The site serves a copy built at ${builtAt}, from the snapshot of ${today.timestamp} (look 2).`);
      expect(late.asked).toHaveLength(2);
      expect(late.at[1]! - late.at[0]!).toBeGreaterThanOrEqual(650);
      expect(late.checked[1]).toMatch(/^\d{13}-2$/);
    } finally {
      await late.close();
    }

    // Built from the wrong commit: the stamp is this run's, the data is
    // yesterday's. (What a checkout of the commit the run started from, in
    // place of the branch, would publish every day.) The stamp alone would
    // pass it; the newest snapshot on the branch does not.
    const withoutToday = JSON.stringify({ ...config, health: { ...config.health, snapshots: 1, latestSnapshot: yesterday.timestamp } });
    const wrongCommit = await serveData(join(p.root, "web", "public", "data"), { "config.json": withoutToday });
    try {
      const handed = { "needs.publish.outputs.page_url": wrongCommit.url, "needs.publish.outputs.built_at": builtAt };
      const lacking = await p.run(look, "schedule", handed, { append: " -- --attempts=2 --wait-ms=20" });
      expect(lacking.code).toBe(1);
      expect(lacking.stdout).toContain(`The newest snapshot on the branch is that of ${today.timestamp}.`);
      // The whole line: it does not say this run's deployment was lost (it was not), but what is missing.
      expect(lacking.stderr).toContain(
        `::error::As far as its data says, the site does not show the newest snapshot on the branch. This run's copy was built at ${builtAt}; ` +
          `after 2 looks at ${wrongCommit.url} the site serves a copy built at ${builtAt}, from the snapshot of ${yesterday.timestamp}, which does not hold the newest snapshot on the branch (${today.timestamp}). ` +
          "No data is lost, every snapshot is committed before anything is deployed: the deployment that carries that snapshot has not arrived, and the next one should bring the page up to date.",
      );
    } finally {
      await wrongCommit.close();
    }

    // A deployment that changes only the code — same snapshot, new build — is
    // held to the same test: the copy from before is still the copy from before.
    const sameData = JSON.stringify({ ...config, health: { ...config.health, generated: earlier } });
    const codeBehind = await serveData(join(p.root, "web", "public", "data"), { "config.json": sameData });
    try {
      const handed = { "needs.publish.outputs.page_url": codeBehind.url, "needs.publish.outputs.built_at": builtAt };
      const stale = await p.run(look, "schedule", handed, { append: " -- --attempts=1" });
      expect(stale.code).toBe(1);
      expect(stale.stderr).toContain(`after one look at ${codeBehind.url} the site serves a copy built at ${earlier}, from the snapshot of ${today.timestamp}.`);
    } finally {
      await codeBehind.close();
    }

    // The Sinclair's sentence taken out of buildings.json with its flag left on: refused, as nothing would then say
    // when the site stops calling its rents the lowest possible. Taken out with its flag: the data compiled again,
    // with no new scrape, warns on its page and in the brief, quoting the sentence the run read.
    const settingsPath = join(p.root, "buildings.json");
    const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as { buildings: { id: string; publishes?: Record<string, unknown> }[] };
    const sinclairSettings = settings.buildings.find((b) => b.id === "the-sinclair")!;
    expect(sinclairSettings.publishes?.["lowestPossibleSentences"]).toEqual([sinclairWords]);
    delete sinclairSettings.publishes!["lowestPossibleSentences"];
    writeFileSync(settingsPath, JSON.stringify(settings));
    const refused = await p.run({ name: "build:data", run: "npm run -s build:data", env: {}, with: {}, keys: {} } satisfies Step, "schedule", {});
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain("publishes.rentIsLowest is set, but publishes.lowestPossibleSentences records no sentence of the site's saying so");
    delete sinclairSettings.publishes!["rentIsLowest"];
    writeFileSync(settingsPath, JSON.stringify(settings));
    const rebuilt = await p.run({ name: "build:data", run: "npm run -s build:data", env: {}, with: {}, keys: {} } satisfies Step, "schedule", {});
    expect(rebuilt.code, rebuilt.stderr).toBe(0);
    const unrecorded = {
      code: "config-mismatch",
      message:
        "The site's small print on the lowest possible rent is not what the tracker's settings record (buildings.json, publishes.lowestPossibleSentences): " +
        `it says “${sinclairWords}” The dashboard does not say the site calls the rent it advertises for each apartment here the lowest possible (publishes.rentIsLowest is not set): ` +
        "check the site, then bring the settings into line.",
    };
    expect(compiled<BuildingHistory>("buildings/the-sinclair.json").warnings).toEqual([unrecorded]);
    for (const id of ids.filter((id) => id !== "the-sinclair")) expect(compiled<BuildingHistory>(`buildings/${id}.json`).warnings, id).toEqual([]);
    const briefed = compiled<{ buildings: { id: string; warnings: unknown[] }[] }>("brief.json").buildings.find((b) => b.id === "the-sinclair");
    expect(briefed?.warnings).toEqual([unrecorded]);
  });

  it("a project with no snapshot yet builds, says so, and its site is checked like any other", async () => {
    const p = project("empty");
    const build = await p.run({ name: "build:data", run: "npm run -s build:data", env: {}, with: {}, keys: {} } satisfies Step, "push", {});
    expect(build.code, build.stderr).toBe(0);
    const builtAt = (JSON.parse(readFileSync(join(p.root, "web", "public", "data", "config.json"), "utf8")) as CompiledConfig).health!.generated;
    const built = await p.run(stepNamed(jobSteps("deploy.yml", "publish"), BUILT), "push", {});
    expect(built.code, built.stderr).toBe(0);
    expect(built.written).toBe(`built_at=${builtAt}\n`);
    expect(built.stdout).toContain(`The site's data was built at ${builtAt}, with no snapshot in it yet.`);
    const look = stepNamed(jobSteps("deploy.yml", "verify"), LIVE);
    const site = await serveData(join(p.root, "web", "public", "data"));
    try {
      const handed = { "needs.publish.outputs.page_url": site.url, "needs.publish.outputs.built_at": built.outputs["built_at"]! };
      const ran = await p.run(look, "push", handed, { append: " -- --attempts=2 --wait-ms=20" });
      expect(ran.code, ran.stderr).toBe(0);
      expect(ran.stdout).toContain(`The site serves a copy built at ${builtAt} (look 1).`);
    } finally {
      await site.close();
    }
  });

  it("the first job says a refresh is due until the scraper has taken the day's snapshot, and then that there is nothing to do", async () => {
    const p = project("due");
    mkdirSync(join(p.root, ".github", "scripts"));
    copyFileSync(join(REPO, ".github", "scripts", "refresh-due.mjs"), join(p.root, ".github", "scripts", "refresh-due.mjs"));
    const ask = stepNamed(jobSteps("refresh.yml", "due"), DUE);
    // No token here, so GitHub is not asked how many runs failed: the program's own test stands in for GitHub.
    const noToken = { "github.token": "" };

    // A run GitHub started on the schedule, on a branch with no snapshot: due.
    const first = await p.run(ask, "schedule", noToken);
    expect(first.code, first.stderr).toBe(0);
    expect(first.written).toBe("due=true\n");
    expect(first.stdout).toContain("A refresh is due: no snapshot has been taken yet for ");

    // So the scrape job runs. The real scraper (kept offline) writes the day's snapshot…
    const flags = await p.run(stepNamed(SCRAPE_JOB, FLAGS), "schedule", inputs());
    expect(flags.code, flags.stderr).toBe(0);
    const scrape = await scrapeOffline(p, "schedule", flags);
    expect(scrape.code, scrape.stderr).toBe(0);
    expect(snapshots(p)).toHaveLength(1);
    const file = snapshots(p)[0]!;
    const taken = readSnapshot(p, file).timestamp;

    // …and the next run GitHub starts finds it. This is the join between the
    // two programs: the file name and the list of buildings the scraper
    // writes are what the first job reads.
    const next = await p.run(ask, "schedule", noToken, { append: ` --now=${taken}` });
    expect(next.code, next.stderr).toBe(0);
    expect(next.written).toBe("due=false\n");
    expect(next.stdout).toContain(`Chicago time (${file}).`);
    expect(readFileSync(p.summary, "utf8")).toContain("Nothing to do: the refresh for ");

    // A run somebody asked for is due all the same…
    expect((await p.run(ask, "push", noToken, { append: ` --now=${taken}` })).written).toBe("due=true\n");
    expect((await p.run(ask, "workflow_dispatch", noToken, { append: ` --now=${taken}` })).written).toBe("due=true\n");
    // …and so is the first scheduled run of the next morning.
    const aDayOn = new Date(Date.parse(taken) + 26 * 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    expect((await p.run(ask, "schedule", noToken, { append: ` --now=${aDayOn}` })).written).toBe("due=true\n");
  });

  /**
   * The alarm's step, run as the job runs it, with stand-ins for the site,
   * for GitHub's list of issues and for `gh`. `today` is the day in Chicago
   * that the alarm's titles carry.
   */
  async function rehearseTheAlarm(name: string, today: string): Promise<void> {
    const p = project(name);
    // Two snapshots on the branch, as on 24 Nov 2026, and the site's data compiled from them.
    const OLD = "2026-11-23T17:01:39Z"; // 11:01 AM in Chicago
    const NEW = "2026-11-24T23:29:46Z"; // 5:29 PM in Chicago
    for (const timestamp of [OLD, NEW]) {
      writeFileSync(join(p.root, "data", "snapshots", `${timestamp.replace(/:/g, "-")}.json`), JSON.stringify({ schemaVersion: 1, timestamp, buildings: [] }));
    }
    const build = await p.run({ name: "build:data", run: "npm run -s build:data", env: {}, with: {}, keys: {} } satisfies Step, "schedule", {});
    expect(build.code, build.stderr).toBe(0);
    const dataDir = join(p.root, "web", "public", "data");
    const config = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8")) as CompiledConfig;
    const builtAt = config.health!.generated;
    expect(config.health!.latestSnapshot).toBe(NEW);
    // The page as it stayed that day: the copy from before, built from the older snapshot.
    const earlier = new Date(Date.parse(builtAt) - 30 * 3_600_000).toISOString();
    const before = JSON.stringify({ ...config, health: { ...config.health, generated: earlier, snapshots: 1, latestSnapshot: OLD } });

    const alarm = jobSteps("deploy.yml", "alarm");
    const tell = stepNamed(alarm, ALARM);
    const gh = standInForGhThatCounts(p);
    const title = join(p.temp, "page-alarm-title.txt");
    const body = join(p.temp, "page-alarm-body.md");
    const failedCheck = { "needs.publish.result": "success", "needs.verify.result": "failure" };
    /**
     * The step, after a run whose publishing failed (so its check was
     * skipped); `over` changes how the run went. The command is the
     * workflow's own, with the watching shortened unless `flags` says
     * otherwise: two looks, a moment apart, where the job waits five
     * minutes.
     */
    const run = (site: string, github: string, over: Record<string, string> = {}, flags = " --looks=2 --wait-ms=20", env: Record<string, string> = {}): Promise<Ran> => {
      rmSync(gh.called, { force: true });
      const handed = {
        "github.token": "stand-in-token",
        "needs.publish.result": "failure",
        "needs.verify.result": "skipped",
        "needs.publish.outputs.built_at": builtAt,
        "needs.publish.outputs.page_url": site,
        "github.server_url": "https://github.com",
        "github.repository": "example/tracker",
        "github.run_id": "45510402909",
        ...over,
      };
      return p.run(tell, "schedule", handed, { env: { GH_CALLED: gh.called, GITHUB_API_URL: github, ...env }, path: gh.path, append: flags });
    };
    const OLD_COPY = `a copy built at ${earlier}, from the snapshot of ${OLD}`;

    const none = await serveIssues([{ number: 109, title: "Price alert 2026-11-29: 1 error", body: "…" }]);
    const behind = await serveData(dataDir, { "config.json": before });
    try {
      // Publishing failed and the page stays on the old copy: it is looked at twice, and one issue is opened, in the owner's words.
      const failed = await run(behind.url, none.url);
      expect(failed.code, failed.stderr).toBe(0);
      expect(behind.asked).toHaveLength(2);
      // The run's log, whole: what it is held to, each look as it was found, what GitHub answered, the alarm, and what `gh` said.
      expect(failed.stdout).toBe(
        [
          "Up to 2 looks at the page, 0.02 s apart, 20 s for each; then up to 3 tries at opening the issue, 60 s for each, after pauses of 15 s and 45 s.",
          `The page has caught up when it serves this run's copy (built at ${builtAt}) or a later one, with the newest snapshot on the branch (${NEW}).`,
          `Look 1 of 2: the page serves ${OLD_COPY}.`,
          "It has not caught up; looking again in 0.02 s, in case a deployment is on its way.",
          `Look 2 of 2: the page serves ${OLD_COPY}.`,
          "GitHub was asked whether this has been said already today: it has not.",
          `Alarm: Tracker problem ${today}: the page could not be updated`,
          "https://github.com/example/tracker/issues/121",
          "",
        ].join("\n"),
      );
      expect(gh.calls()).toEqual([["token=stand-in-token", "issue", "create", "--title", `Tracker problem ${today}: the page could not be updated`, "--body-file", body, "--repo", "example/tracker"]]);
      expect(readFileSync(title, "utf8")).toBe(`Tracker problem ${today}: the page could not be updated`);
      expect(readFileSync(body, "utf8")).toBe(
        [
          "**The apartment page may be behind.** This run could not publish the page.",
          "",
          "- **On the page now:** prices collected Nov 23, 11:01 AM, Chicago time.",
          "- **Newest prices collected:** Nov 24, 5:29 PM, Chicago time. They are saved in the tracker's history: nothing is lost.",
          "- **What happens next:** the next refresh should publish everything collected so far; there is one every day. There is nothing you need to do. If this alert comes again after it, the tracker needs a look.",
          "",
          `[What went wrong, step by step](https://github.com/example/tracker/actions/runs/45510402909) · [Open the dashboard](${behind.url})`,
          "",
        ].join("\n"),
      );
      // GitHub was asked once whether this had been said already, about this repository.
      expect(none.asked).toHaveLength(1);
      expect(none.asked[0]).toMatch(/^\/repos\/example\/tracker\/issues\?state=all&per_page=100&since=/);

      // The same failure shows in a second run (the other run of a merge, say), which would say the same: no second issue.
      // The issue is as the first run opened it: its title, and its words with that run's own address in the line of links.
      const said = { number: 121, title: readFileSync(title, "utf8"), body: readFileSync(body, "utf8").replace("/runs/45510402909", "/runs/45510402000") };
      const told = await serveIssues([said]);
      try {
        const second = await run(behind.url, told.url);
        expect(second.code, second.stderr).toBe(0);
        expect(second.stdout).toContain("No second alarm: the same has been said already today (issue 121).");
        expect(gh.calls()).toEqual([]);
        expect(existsSync(body)).toBe(false); // and nothing left of the alarm before it
        // Another kind of failure on the same day is not held back by it: the check failed, said by what the page shows.
        const stale = await run(behind.url, told.url, failedCheck);
        expect(stale.code, stale.stderr).toBe(0);
        expect(gh.calls()).toHaveLength(1);
        expect(gh.calls()[0]![4]).toBe(`Tracker problem ${today}: the page is not showing the newest prices`);
      } finally {
        await told.close();
      }

      // A `gh` that fails, every time: three tries, and then the step ends red — which is what makes the job's last step speak.
      const failing = await run(behind.url, none.url, {}, " --looks=1 --retry-ms=20", { GH_FAILS: "HTTP 502: Bad Gateway" });
      expect(failing.code).toBe(1);
      expect(gh.calls()).toHaveLength(3);
      expect(failing.stdout).toContain("then up to 3 tries at opening the issue, 60 s for each, after pauses of 0.02 s and 0.02 s.");
      expect(failing.stdout).toContain("Opening the issue failed (try 1 of 3): HTTP 502: Bad Gateway\n");
      expect(failing.stdout).toContain("Opening the issue failed (try 3 of 3): HTTP 502: Bad Gateway\n");
      expect(failing.stderr).toContain("::error::The issue could not be opened in 3 tries (HTTP 502: Bad Gateway).");

      // A `gh` that does not come back: each try is stopped when its time is up (here a third of a second, where the
      // job gives a minute), and the step ends red the same way. Nothing `gh` does can hold the step.
      const began = Date.now();
      const hanging = await run(behind.url, none.url, {}, " --looks=1 --retry-ms=20 --try-ms=300", { GH_HANGS: "1" });
      expect(hanging.code).toBe(1);
      expect(Date.now() - began).toBeLessThan(9_000); // three stand-ins that would each have taken ten seconds
      expect(gh.calls()).toHaveLength(3);
      expect(hanging.stdout).toContain("then up to 3 tries at opening the issue, 0.3 s for each, after pauses of 0.02 s and 0.02 s.");
      expect(hanging.stderr).toContain("::error::The issue could not be opened in 3 tries (gh had not finished after 0.3 s and was stopped).");

      // Asked after a run in which nothing failed, it refuses and opens nothing: the job's condition is broken, not the page.
      const looked = behind.asked.length;
      const fine = await run(behind.url, none.url, { "needs.publish.result": "success", "needs.verify.result": "success" });
      expect(fine.code).toBe(1);
      expect(fine.stderr).toContain("::error::Neither job failed (publishing: success; the check: success), so there is nothing to raise an alarm about.");
      // …and so it does when it is not told how a job ended.
      const untold = await run(behind.url, none.url, { "needs.publish.result": "" });
      expect(untold.code).toBe(1);
      expect(untold.stderr).toContain('::error::PUBLISH should say how a job ended (success, failure, cancelled, skipped); it says "".');
      expect(gh.calls()).toEqual([]);
      expect(behind.asked).toHaveLength(looked); // neither of those two looked at the page

      // The command's own flags: a mistyped one is refused rather than ignored, and so is a missing folder to write into.
      const mistyped = await run(behind.url, none.url, {}, " --loks=2");
      expect(mistyped.code).toBe(1);
      expect(mistyped.stderr).toContain("::error::page-alarm does not know --loks. It takes --out=…, --looks=…, --wait-ms=…, --timeout-ms=…, --retry-ms=…, --try-ms=….");
      const tooMany = await run(behind.url, none.url, {}, " --looks=61");
      expect(tooMany.code).toBe(1);
      expect(tooMany.stderr).toContain("::error::--looks takes a whole number from 1 to 60, written like this: --looks=10");
      for (const flags of ["", "--out", "--out=", '--out="$NO_SUCH_VARIABLE"']) {
        const nowhere = await p.run({ name: "page-alarm", run: `npm run -s ci:page-alarm -- ${flags}`, env: {}, with: {}, keys: {} }, "schedule", {}, { env: { PUBLISH: "failure", VERIFY: "skipped" } });
        expect(nowhere.code, flags).toBe(1);
        expect(nowhere.stderr, flags).toContain("::error::page-alarm needs a folder to write the issue's words into, written like this: --out=/some/folder");
      }
      expect(behind.asked).toHaveLength(looked);
    } finally {
      await behind.close();
    }

    // The page catches up while it is watched — another deployment got there: no issue.
    const late = await serveData(dataDir, { "config.json": before }, 1);
    try {
      const quiet = await run(late.url, none.url, failedCheck);
      expect(quiet.code, quiet.stderr).toBe(0);
      expect(late.asked).toHaveLength(2);
      expect(quiet.stdout).toContain(`Look 2 of 2: the page serves a copy built at ${builtAt}, from the snapshot of ${NEW}.\nNo alarm: the page has caught up (look 2).\n`);
      expect(gh.calls()).toEqual([]);
      expect(existsSync(body)).toBe(false);
    } finally {
      await late.close();
    }

    const current = await serveData(dataDir);
    try {
      // The command exactly as the workflow writes it — no flag but where to write — on a page that has caught up. It
      // stops at the first look, and has said first what it would have kept to: ten looks half a minute apart, twenty
      // seconds for each, and its three tries of a minute each. (Every other run here shortens the watch; this one
      // holds the job's own.)
      const asWritten = await run(current.url, none.url, {}, "");
      expect(asWritten.code, asWritten.stderr).toBe(0);
      expect(asWritten.stdout.split("\n")[0]).toBe("Up to 10 looks at the page, 30 s apart, 20 s for each; then up to 3 tries at opening the issue, 60 s for each, after pauses of 15 s and 45 s.");
      expect(asWritten.stdout).toContain("No alarm: the page has caught up (look 1).\n");
      expect(gh.calls()).toEqual([]);

      // A run that failed before it built its copy never said when that was built. It is watched all the same, held to
      // the moment the alarm began. This page's copy was built before that, so the alarm is raised — and it does not
      // speak of old prices, because the page shows the newest.
      const lookedSoFar = current.asked.length;
      const unknown = await run(current.url, none.url, { "needs.publish.outputs.built_at": "" });
      expect(unknown.code, unknown.stderr).toBe(0);
      expect(current.asked).toHaveLength(lookedSoFar + 2);
      expect(unknown.stdout).toMatch(
        /\nThe page has caught up when it serves a copy built after this alarm began to watch \(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\): the run failed before it had built its own, with the newest snapshot on the branch \(2026-11-24T23:29:46Z\)\.\n/,
      );
      expect(gh.calls()[0]![4]).toBe(`Tracker problem ${today}: a newer copy of the page could not be published`);
      expect(readFileSync(body, "utf8")).toContain("- **On the page now:** the newest prices collected (Nov 24, 5:29 PM, Chicago time).\n");
    } finally {
      await current.close();
    }

    // …and when a later deployment's copy is on the page — built after the alarm began to watch — such a run's page has caught up.
    const afterwards = JSON.stringify({ ...config, health: { ...config.health, generated: new Date(Date.now() + 3_600_000).toISOString() } });
    const landed = await serveData(dataDir, { "config.json": afterwards });
    try {
      const quiet = await run(landed.url, none.url, { "needs.publish.outputs.built_at": "" });
      expect(quiet.code, quiet.stderr).toBe(0);
      expect(quiet.stdout).toContain("No alarm: the page has caught up (look 1).\n");
      expect(gh.calls()).toEqual([]);
    } finally {
      await landed.close();
    }

    // A page that cannot be read: the issue says that it is not known what the page shows.
    const gone = await serveData(join(p.root, "no-such-folder"));
    try {
      const unread = await run(gone.url, none.url);
      expect(unread.code, unread.stderr).toBe(0);
      expect(gh.calls()[0]![4]).toBe(`Tracker problem ${today}: the page could not be updated`);
      expect(readFileSync(body, "utf8")).toContain("- **On the page now:** not known. Looked at just now, the page answered HTTP 404 for its data.\n");
    } finally {
      await gone.close();
    }
    // A page that takes the call and says nothing is given as long as it is told, and no longer.
    const silent = await serveSilence();
    try {
      const started = Date.now();
      const waited = await run(silent.url, none.url, {}, " --looks=1 --timeout-ms=300");
      expect(waited.code, waited.stderr).toBe(0);
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(readFileSync(body, "utf8")).toContain("- **On the page now:** not known. Looked at just now, the page did not answer within 0.3 s.\n");
    } finally {
      await silent.close();
      await none.close();
    }

    // The job's last step, which runs when a step before it failed: with `gh` alone it says that much.
    rmSync(gh.called, { force: true });
    const sayThatMuch = await p.run(stepNamed(alarm, FALLBACK), "schedule", { "github.token": "stand-in-token", "github.server_url": "https://github.com", "github.repository": "example/tracker", "github.run_id": "45510402909" }, {
      env: { GH_CALLED: gh.called },
      path: gh.path,
    });
    expect(sayThatMuch.code, sayThatMuch.stderr).toBe(0);
    expect(gh.calls()).toEqual([
      [
        "token=stand-in-token",
        "issue",
        "create",
        "--title",
        "Tracker problem: the page may be behind, and the alert about it could not be written",
        "--body",
        "A run could not publish the page, or could not check it, and the step that writes the alert failed as well. What went wrong is on the run's page: https://github.com/example/tracker/actions/runs/45510402909",
        "--repo",
        "example/tracker",
      ],
    ]);
  }

  it("after a failed deployment the page alarm opens one issue that says what the page shows; none once the page has caught up, and none that says the same again", async () => {
    // The alarm's titles carry the day in Chicago, taken from this machine's
    // clock, which no flag of the command replaces. A rehearsal that ran
    // across midnight there cannot know which day each title got: it is done
    // again, and any other failure is a failure.
    for (let go = 1; ; go++) {
      const day = chicagoDate(new Date());
      try {
        await rehearseTheAlarm(`alarm-${go}`, day);
        return;
      } catch (error) {
        if (chicagoDate(new Date()) === day) throw error;
      }
    }
  });

  it("a site that says nothing does not hold the run, and a mistyped flag is refused rather than ignored", async () => {
    const p = project("silent");
    const look = stepNamed(jobSteps("deploy.yml", "verify"), LIVE);
    const site = await serveSilence();
    try {
      const handed = { "needs.publish.outputs.page_url": site.url, "needs.publish.outputs.built_at": "2026-11-23T10:29:25.000Z" };
      const started = Date.now();
      const silent = await p.run(look, "schedule", handed, { append: " -- --attempts=2 --wait-ms=10 --timeout-ms=300" });
      expect(silent.code).toBe(1);
      expect(silent.stdout).toContain("Look 1 of 2: the site did not answer within 0.3 s;");
      expect(silent.stderr).toContain(`after 2 looks at ${site.url} the site did not answer within 0.3 s.`);
      // The line opens with what was found: nothing was read, so nothing is said about the page.
      expect(silent.stderr).toContain("::error::The site could not be read, so whether it serves what this run deployed is not known. This run's copy was built at 2026-11-23T10:29:25.000Z; after 2 looks at");
      expect(silent.stderr).toContain("0.3 s. No data is lost: every snapshot is committed before anything is deployed.");
      expect(silent.stderr).not.toContain("the page is behind");
      expect(site.asked).toEqual(["/tracker/data/config.json", "/tracker/data/config.json"]);
      expect(Date.now() - started).toBeLessThan(60_000); // not the minutes a look with no limit would take

      // `--wait-ms 10` is not `--wait-ms=10`. Taken as "no flag", it would
      // quietly mean the default: a quarter of a minute between looks.
      const spaced = await p.run(look, "schedule", handed, { append: " -- --attempts=1 --wait-ms 10 --timeout-ms=300" });
      expect(spaced.code).toBe(1);
      expect(spaced.stderr).toContain("::error::--wait-ms takes a whole number from 0 to 600000, written like this: --wait-ms=30000");
      const worded = await p.run(look, "schedule", handed, { append: " -- --attempts=two --wait-ms=10 --timeout-ms=300" });
      expect(worded.code).toBe(1);
      expect(worded.stderr).toContain("::error::--attempts takes a whole number from 1 to 500, written like this: --attempts=25");
      const bare = await p.run(look, "schedule", handed, { append: " -- --attempts=1 --timeout-ms" });
      expect(bare.code).toBe(1);
      expect(bare.stderr).toContain("::error::--timeout-ms takes a whole number from 1 to 120000, written like this: --timeout-ms=20000");
      // A number, but not one that makes sense: no looks at all, a wait of a month, a look with no end in sight.
      for (const [name, value, range] of [
        ["attempts", "0", "from 1 to 500"],
        ["attempts", "501", "from 1 to 500"],
        ["wait-ms", "3000000000", "from 0 to 600000"],
        ["timeout-ms", "0", "from 1 to 120000"],
        ["timeout-ms", "4294967296", "from 1 to 120000"],
      ] as const) {
        const given = { attempts: "1", "wait-ms": "10", "timeout-ms": "300", [name]: value };
        const typed = Object.entries(given)
          .map(([flag, n]) => `--${flag}=${n}`)
          .join(" ");
        const outOfRange = await p.run(look, "schedule", handed, { append: ` -- ${typed}` });
        expect(outOfRange.code, typed).toBe(1);
        expect(outOfRange.stderr, typed).toContain(`::error::--${name} takes a whole number ${range}`);
      }
      const misspelt = await p.run(look, "schedule", handed, { append: " -- --atempts=1 --attempts=1 --wait-ms=10 --timeout-ms=300" });
      expect(misspelt.code).toBe(1);
      expect(misspelt.stderr).toContain("::error::verify-live does not know --atempts. It takes --attempts=…, --wait-ms=…, --timeout-ms=….");
      expect(site.asked).toHaveLength(2); // none of these looked anywhere
    } finally {
      await site.close();
    }
  });

  it("a manual run for two buildings scrapes exactly those two, and with nothing to report opens no issue", async () => {
    const p = project("manual");
    const typed: Typed = { buildings: "the-leo,stead-220", capture: "false", skyline: "false" };
    const flags = await p.run(stepNamed(SCRAPE_JOB, FLAGS), "workflow_dispatch", inputs(typed));
    expect(flags.code, flags.stderr).toBe(0);
    expect(flags.outputs["refresh_args"]).toBe("--buildings=the-leo,stead-220");

    const scrape = await scrapeOffline(p, "workflow_dispatch", flags);
    expect(scrape.code, scrape.stderr).toBe(0);
    expect(scrape.written).toBe("ok=2\ntotal=2\nfailed=\n");
    expect(snapshots(p)).toHaveLength(1);
    expect(readSnapshot(p, snapshots(p)[0]!).buildings.map((b) => b.buildingId).sort()).toEqual(["stead-220", "the-leo"]);

    // A first snapshot has nothing to be compared with: no alert, and `gh` is never started.
    const gh = standInForGh(p);
    const alerts = await p.run(stepNamed(SCRAPE_JOB, ALERTS), "workflow_dispatch", { "github.token": "stand-in-token" }, {
      path: gh.path,
      env: { GH_CALLED: gh.called },
    });
    expect(alerts.code, alerts.stderr).toBe(0);
    expect(existsSync(join(p.temp, "alert-body.md"))).toBe(false);
    expect(existsSync(gh.called)).toBe(false);
  });

  it("reads the saved pages as of the day they were saved, however far the calendar has moved on", async () => {
    const p = project("years-on");
    const flags = await p.run(stepNamed(SCRAPE_JOB, FLAGS), "schedule", inputs());
    expect(flags.code, flags.stderr).toBe(0);
    const tracked = (JSON.parse(readFileSync(join(p.root, "buildings.json"), "utf8")) as { buildings: { id: string }[] }).buildings.map((b) => b.id);

    // The machine's clock four and a half years on. 1250 LaSalle's page is judged by the day it is read on (a
    // listing Rentable last updated more than 14 days before is not read): its saved copy carries its own clock
    // (clock.json, 25 Dec 2026), and is read as of that.
    const scrape = await scrapeOffline(p, "schedule", flags, clockAt("2031-07-04T15:00:00Z"));
    expect(scrape.code, scrape.stderr).toBe(0);
    expect(scrape.written).toBe(`ok=${tracked.length}\ntotal=${tracked.length}\nfailed=\n`);
    expect(snapshots(p)).toHaveLength(1);
    const run = readSnapshot(p, snapshots(p)[0]!);
    // The run is dated by the moved clock: the program did run on it.
    expect(run.timestamp).toMatch(/^2031-07-04T15:0\d:\d\dZ$/);
    expect(run.buildings.map((b) => `${b.buildingId}: ${b.status}${b.error ? ` (${b.error})` : ""}`)).toEqual(tracked.map((id) => `${id}: ok`));
    const lasalle = run.buildings.find((b) => b.buildingId === LASALLE)!;
    expect(lasalle).toMatchObject({ offline: true, source: { adapter: "rentable", fetchedUrl: LASALLE_PAGE, requests: 2 } });
    expect(lasalle.units).toHaveLength(11);
    // "Available Now" is the day of the saved page, and nothing is said of the page being old.
    expect(lasalle.units.filter((u) => u.availableDate === "2026-12-25")).toHaveLength(8);
    expect(lasalle.gaps).toBeUndefined();

    // The same pages without their clock file, a day later by the moved clock: read by the machine's clock, they
    // are years too old, and the record says so. (A copy in the throwaway project; the repository's are not touched.)
    unlinkSync(join(p.root, "scraper", "fixtures"));
    const copy = join(p.root, "scraper", "fixtures", LASALLE);
    cpSync(LASALLE_SAVED, copy, { recursive: true });
    unlinkSync(join(copy, "clock.json"));
    const only = await p.run(stepNamed(SCRAPE_JOB, FLAGS), "workflow_dispatch", inputs({ buildings: LASALLE, capture: "false", skyline: "false" }));
    expect(only.code, only.stderr).toBe(0);
    const unpinned = await scrapeOffline(p, "workflow_dispatch", only, clockAt("2031-07-05T15:00:00Z"));
    expect(unpinned.code, unpinned.stderr).toBe(0);
    expect(unpinned.written).toBe(`ok=0\ntotal=1\nfailed=${LASALLE}\n`);
    expect(snapshots(p)).toHaveLength(2);
    expect(readSnapshot(p, snapshots(p)[1]!).buildings).toEqual([
      {
        buildingId: LASALLE,
        status: "error",
        error: "Rentable last updated this listing on 2026-12-25, 1653 days before this reading: too old to be taken as today's prices",
        offline: true,
        source: { adapter: "rentable", fetchedUrl: LASALLE_PAGE, requests: 2 },
        units: [],
      },
    ]);
  });

  it("reads 1250 LaSalle's saved page although the snapshots on the branch hold a refusal of it: a rehearsal asks no site, and lifts no stop", async () => {
    const p = project("refused");
    // Three days ago Rentable refused the tracker. From then on no run asks it, until a person names the building.
    const refusedAt = new Date(Date.now() - 3 * 24 * 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const refusal: Snapshot = {
      schemaVersion: 1,
      timestamp: refusedAt,
      buildings: [
        {
          buildingId: LASALLE,
          status: "error",
          error: "Rentable refused the tracker's request for the listing page (HTTP 403, text/html, 9 bytes). A listing site that has refused is not asked again until a person asks.",
          blocked: true,
          askedAt: refusedAt,
          source: { adapter: "rentable", fetchedUrl: LASALLE_PAGE, requests: 2 },
          units: [],
        },
      ],
    };
    writeFileSync(join(p.root, "data", "snapshots", `${refusedAt.replaceAll(":", "-")}.json`), JSON.stringify(SnapshotSchema.parse(refusal)));
    expect(stopState(askHistory(p.root, LASALLE), "rentable")).toEqual({ why: "refused", since: refusedAt });

    // The scheduled run, kept offline, names no building. On recorded pages the reader runs all the same.
    const flags = await p.run(stepNamed(SCRAPE_JOB, FLAGS), "schedule", inputs());
    expect(flags.code, flags.stderr).toBe(0);
    const scrape = await scrapeOffline(p, "schedule", flags);
    expect(scrape.code, scrape.stderr).toBe(0);
    expect(scrape.outputs).toMatchObject({ failed: "" });
    expect(scrape.stdout).toContain("Scraping 1250 LaSalle (rentable)...");
    expect(scrape.stdout).not.toContain("Not asking");
    expect(snapshots(p)).toHaveLength(2);
    const lasalle = readSnapshot(p, snapshots(p)[1]!).buildings.find((b) => b.buildingId === LASALLE)!;
    expect(lasalle).toMatchObject({ status: "ok", offline: true, source: { adapter: "rentable", fetchedUrl: LASALLE_PAGE, requests: 2 } });
    expect(lasalle.units).toHaveLength(11);
    expect(readFileSync(p.summary, "utf8")).toContain(`| ${LASALLE} | ok | 11 listed | 2 |`);

    // And to the runs that do ask, the refusal stands as it stood: the rehearsal's record is passed over.
    expect(stopState(askHistory(p.root, LASALLE), "rentable")).toEqual({ why: "refused", since: refusedAt });
  });

  it("a run that saves raw responses leaves 1250 LaSalle's saved pages byte for byte as they are", async () => {
    // The page is not kept whole in the repository: its reader hands the recorder nothing, and a recorder that was
    // handed nothing writes nothing. A run that saves responses asks the live sites, so this one is not run as a
    // command: the program's own run (refresh in ../src/run.ts) is called with what the command line would hand it,
    // and Node's fetch is stood in for, answering with the saved robots.txt and the saved page. No request is made.
    const p = project("capture");
    const flags = await p.run(stepNamed(SCRAPE_JOB, FLAGS), "workflow_dispatch", inputs({ buildings: LASALLE, capture: "true", skyline: "false" }));
    expect(flags.code, flags.stderr).toBe(0);
    expect(flags.outputs["refresh_args"]).toBe(`--buildings=${LASALLE} --capture`);

    // The saved pages as a folder of the throwaway project's own, in place of its link to the repository's:
    // whatever such a run wrote would land in the copy.
    const before = bytesOf(LASALLE_SAVED);
    expect(Object.keys(before)).toEqual(["clock.json", "listing.html", "manifest.json", "robots.txt"]);
    unlinkSync(join(p.root, "scraper", "fixtures"));
    const folder = join(p.root, "scraper", "fixtures", LASALLE);
    cpSync(LASALLE_SAVED, folder, { recursive: true });
    expect(bytesOf(folder)).toEqual(before);

    const saved: Record<string, [file: string, contentType: string]> = {
      [LASALLE_ROBOTS]: ["robots.txt", "text/plain"],
      [LASALLE_PAGE]: ["listing.html", "text/html"],
    };
    const asked: string[] = [];
    // A live run reads the page by the machine's clock: here the morning after the page was saved.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-26T14:20:00Z"));
    vi.stubGlobal("fetch", (input: Parameters<typeof fetch>[0]): Promise<Response> => {
      const address = input instanceof Request ? input.url : String(input);
      asked.push(address);
      const answer = saved[address];
      if (!answer) return Promise.reject(new Error(`asked for an address this rehearsal does not know: ${address}`));
      return Promise.resolve(new Response(readFileSync(join(LASALLE_SAVED, answer[0])), { status: 200, headers: { "content-type": answer[1] } }));
    });
    for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
    try {
      const file = await refresh(p.root, { fixtures: false, capture: true, commit: false, buildings: [LASALLE] });
      expect(asked).toEqual([LASALLE_ROBOTS, LASALLE_PAGE]);
      const record = SnapshotSchema.parse(JSON.parse(readFileSync(file, "utf8"))).buildings[0]!;
      expect(record).toMatchObject({ buildingId: LASALLE, status: "ok", askedAt: "2026-12-26T14:20:00Z", source: { adapter: "rentable", fetchedUrl: LASALLE_PAGE, requests: 2 } });
      expect(record.units).toHaveLength(11);
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      vi.useRealTimers();
    }

    // No file added, none changed, none removed; and nothing was written beside the folder.
    expect(bytesOf(folder)).toEqual(before);
    expect(readdirSync(join(p.root, "scraper", "fixtures"))).toEqual([LASALLE]);
    expect(bytesOf(LASALLE_SAVED)).toEqual(before);
  });

  it("a refresh that read no building is not the day's to the first job, unless a site refused the tracker", async () => {
    const p = project("unread");
    mkdirSync(join(p.root, ".github", "scripts"));
    copyFileSync(join(REPO, ".github", "scripts", "refresh-due.mjs"), join(p.root, ".github", "scripts", "refresh-due.mjs"));
    // Nothing recorded to read from: to the real scraper, kept offline, every page of every site is missing.
    // (The link to the recorded responses is taken out of the throwaway project; the responses stay where they are.)
    unlinkSync(join(p.root, "scraper", "fixtures"));
    const tracked = (JSON.parse(readFileSync(join(p.root, "buildings.json"), "utf8")) as { buildings: { id: string }[] }).buildings.map((b) => b.id);
    for (const id of tracked) {
      mkdirSync(join(p.root, "scraper", "fixtures", id), { recursive: true });
      writeFileSync(join(p.root, "scraper", "fixtures", id, "manifest.json"), "[]");
    }
    const ask = stepNamed(jobSteps("refresh.yml", "due"), DUE);
    const noToken = { "github.token": "" };

    const flags = await p.run(stepNamed(SCRAPE_JOB, FLAGS), "schedule", inputs());
    expect(flags.code, flags.stderr).toBe(0);
    const scrape = await scrapeOffline(p, "schedule", flags);
    expect(scrape.code, scrape.stderr).toBe(0);
    // What turns the run red (job `health`), and so makes it a failed try to the runs that follow.
    expect(scrape.outputs).toMatchObject({ ok: "0", total: String(tracked.length) });
    expect(snapshots(p)).toHaveLength(1);
    const file = snapshots(p)[0]!;
    const snap = readSnapshot(p, file);
    expect(snap.buildings.map((b) => `${b.buildingId}: ${b.status}${b.blocked ? ", refused" : ""}`)).toEqual(tracked.map((id) => `${id}: error`));
    // 1250 LaSalle among them. Its reader stops asking once Rentable has refused it, until a person asks again: a
    // page missing from the recorded ones is no refusal, and the record of a run on recorded pages says that it
    // asked no site.
    const lasalle = snap.buildings.find((b) => b.buildingId === LASALLE)!;
    expect(lasalle).toMatchObject({ status: "error", offline: true, error: "Rentable no longer has this page (HTTP 404)" });
    expect(lasalle.blocked).toBeUndefined();

    // The next run GitHub starts does not take that for the day's refresh. This is the join between the two
    // programs again: how the scraper writes down a building it could not read is what the first job goes by.
    // Not at once, though: the second try is to come once the trouble may have passed, 50 minutes from that snapshot.
    const soon = await p.run(ask, "schedule", noToken, { append: ` --now=${snap.timestamp}` });
    expect(soon.code, soon.stderr).toBe(0);
    expect(soon.written).toBe("due=false\n");
    expect(soon.stdout).toContain("read none of the buildings; the next try is not before ");
    const later = new Date(new Date(snap.timestamp).getTime() + 50 * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const next = await p.run(ask, "schedule", noToken, { append: ` --now=${later}` });
    expect(next.code, next.stderr).toBe(0);
    expect(next.written).toBe("due=true\n");
    // (Run between 7:10 and 8 in the morning in Chicago, the 50 minutes end in a new refresh day, which is due for its own reason.)
    expect(next.stdout).toMatch(/read none of the buildings \(it is tried once more\)\.|no snapshot has been taken yet for /);

    // Had a site's bot protection refused the tracker, that is recorded and left until the next morning.
    snap.buildings[0]!.blocked = true;
    writeFileSync(join(p.root, "data", "snapshots", file), JSON.stringify(SnapshotSchema.parse(snap)));
    const refused = await p.run(ask, "schedule", noToken, { append: ` --now=${snap.timestamp}` });
    expect(refused.code, refused.stderr).toBe(0);
    expect(refused.written).toBe("due=false\n");
    expect(refused.stdout).toContain(`Chicago time (${file}).`);
  });

  it("turns the run red, with the reason, on a day when no building could be read", async () => {
    // The scrape job still commits the snapshot (with its errors) and the site
    // is rebuilt; this separate job exists so that such a day does not look quiet.
    const p = project("alarm");
    const [alarm] = jobSteps("refresh.yml", "health");
    const ran = await p.run(alarm!, "schedule", {
      "needs.scrape.outputs.total": "6",
      "needs.scrape.outputs.failed": "1225-old-town,the-leo",
    });
    expect(ran.code).toBe(1);
    expect(ran.stdout).toContain("::error::None of the 6 buildings could be scraped (1225-old-town,the-leo). See the scrape job's summary.");
  });

  it("says a browser is needed once a building is configured to be read with one", async () => {
    const p = project("browser");
    const config = JSON.parse(readFileSync(join(p.root, "buildings.json"), "utf8")) as { buildings: { adapter: string }[] };
    config.buildings[0]!.adapter = "playwright-generic";
    writeFileSync(join(p.root, "buildings.json"), JSON.stringify(config, null, 2));
    const browser = await p.run(stepNamed(SCRAPE_JOB, BROWSER), "schedule", {});
    expect(browser.code, browser.stderr).toBe(0);
    expect(browser.written).toBe("needed=true\n");
  });
});

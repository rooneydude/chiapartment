import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeFlags, flagOutputs, refreshArgs, resolveRefreshFlags, triggerTextAt } from "../src/ci-flags";

const KNOWN = ["1225-old-town", "old-town-park-1", "the-leo", "stead-220"];
const ROOT = join(__dirname, "..", "..");

describe("what the refresh job is asked to do", () => {
  it("scrapes everything on a scheduled run — the case the old shell check rejected", () => {
    // 17 Nov 2026: an empty list of buildings failed the job before it
    // scraped anything. Empty is the normal case and means "all".
    const flags = resolveRefreshFlags({ event: "schedule", inputs: { buildings: "", capture: "", skyline: "" }, triggerText: null }, KNOWN);
    expect(flags).toEqual({ capture: false, skyline: false, buildings: [] });
    expect(refreshArgs(flags)).toBe("");
    expect(flagOutputs(flags)).toBe("capture=false\nskyline=false\nbuildings=\nrefresh_args=\n");
  });

  it("scrapes everything when the trigger file carries only comments — as the committed one does", () => {
    const committed = readFileSync(join(ROOT, ".github", "refresh-trigger"), "utf8");
    const flags = resolveRefreshFlags({ event: "push", triggerText: committed }, KNOWN);
    expect(flags).toEqual({ capture: false, skyline: false, buildings: [] });
  });

  it("reads the trigger file's words as flags, on a push only", () => {
    const text = "# retry the two that failed\ncapture skyline buildings=the-leo,stead-220\n";
    expect(resolveRefreshFlags({ event: "push", triggerText: text }, KNOWN)).toEqual({
      capture: true,
      skyline: true,
      buildings: ["the-leo", "stead-220"],
    });
    // each word is its own flag
    expect(resolveRefreshFlags({ event: "push", triggerText: "capture\n" }, KNOWN)).toEqual({ capture: true, skyline: false, buildings: [] });
    expect(resolveRefreshFlags({ event: "push", triggerText: "skyline\n" }, KNOWN)).toEqual({ capture: false, skyline: true, buildings: [] });
    // a scheduled or manual run must not inherit what somebody left in the file
    for (const event of ["schedule", "workflow_dispatch", ""]) {
      expect(resolveRefreshFlags({ event, triggerText: text }, KNOWN)).toEqual({
        capture: false,
        skyline: false,
        buildings: [],
      });
    }
  });

  it("matches flags as whole words", () => {
    const text = "recapture the skylines later; nobuildings=the-leo is not a flag either… but buildings=stead-220 is";
    const flags = resolveRefreshFlags({ event: "push", triggerText: text }, KNOWN);
    expect(flags.capture).toBe(false);
    expect(flags.skyline).toBe(false);
    // the first "buildings=…" wins, wherever it stands — as the shell's grep did
    expect(flags.buildings).toEqual(["the-leo"]);
  });

  it("takes a manual run's typed-in inputs, and lets them override the trigger file", () => {
    expect(
      resolveRefreshFlags(
        { event: "workflow_dispatch", inputs: { buildings: " the-leo, stead-220 ,the-leo,", capture: "true", skyline: "false" }, triggerText: null },
        KNOWN,
      ),
    ).toEqual({ capture: true, skyline: false, buildings: ["the-leo", "stead-220"] });
    expect(
      resolveRefreshFlags({ event: "workflow_dispatch", inputs: { buildings: "", capture: "false", skyline: "true" }, triggerText: null }, KNOWN),
    ).toEqual({ capture: false, skyline: true, buildings: [] });
    expect(
      resolveRefreshFlags({ event: "push", inputs: { buildings: "the-leo" }, triggerText: "buildings=stead-220" }, KNOWN).buildings,
    ).toEqual(["the-leo"]);
  });

  it("refuses a list that is not a list of building ids — whatever it is", () => {
    for (const bad of ["the-leo; rm -rf /", "The-Leo", "the leo", "$(id)", "a\nthe-leo", "the-leo\nx; y", "--capture", "-", "a--b", "../x"]) {
      expect(() => resolveRefreshFlags({ event: "workflow_dispatch", inputs: { buildings: bad }, triggerText: null })).toThrow(
        /not a list of building ids/,
      );
    }
  });

  it("refuses a building that does not exist, by name", () => {
    expect(() =>
      resolveRefreshFlags({ event: "workflow_dispatch", inputs: { buildings: "the-leo,the-loe" }, triggerText: null }, KNOWN),
    ).toThrow(/There is no building "the-loe". Known buildings: 1225-old-town, /);
    // without the list of known ids (it could not be read) the shape check still applies
    expect(resolveRefreshFlags({ event: "workflow_dispatch", inputs: { buildings: "the-loe" }, triggerText: null }).buildings).toEqual(["the-loe"]);
  });

  it("hands the scraper arguments that cannot be anything but its own flags", () => {
    const flags = resolveRefreshFlags(
      { event: "workflow_dispatch", inputs: { buildings: "the-leo,stead-220", capture: "true" }, triggerText: null },
      KNOWN,
    );
    expect(refreshArgs(flags)).toBe("--buildings=the-leo,stead-220 --capture");
    expect(flagOutputs(flags)).toBe(
      "capture=true\nskyline=false\nbuildings=the-leo,stead-220\nrefresh_args=--buildings=the-leo,stead-220 --capture\n",
    );
    // every output is one line: nothing typed in can add an output of its own
    for (const line of flagOutputs(flags).trimEnd().split("\n")) expect(line).toMatch(/^[a-z_]+=[a-z0-9,=\- ]*$/);
  });

  it("says in the log what it decided and from what", () => {
    const scheduled = { event: "schedule", triggerText: null };
    expect(describeFlags(scheduled, resolveRefreshFlags(scheduled))).toBe(
      "Refresh requested by a schedule run (no inputs): all buildings.",
    );
    const manual = { event: "workflow_dispatch", inputs: { buildings: "the-leo", capture: "true", skyline: "true" }, triggerText: null };
    expect(describeFlags(manual, resolveRefreshFlags(manual))).toBe(
      "Refresh requested by the typed-in inputs: buildings the-leo, saving raw responses, regenerating the skyline.",
    );
  });
});

describe("a run started by a commit to the trigger file goes by that commit's words", () => {
  /**
   * Real repositories, as in ci-commit.test.ts: a bare one standing in for
   * GitHub, on whose `main` the trigger file is committed once for each text
   * given (oldest first; null takes the file away), and the scrape job's
   * checkout of it, which is one commit deep and of the branch as it is now,
   * not of the commit that started the run. The checkout holds what the job
   * has besides: the installed packages, and the program (this working
   * tree's, as in the rehearsals of the job's other steps).
   */
  const SANDBOX = mkdtempSync(join(tmpdir(), "chiapartment-flags-"));
  afterAll(() => rmSync(SANDBOX, { recursive: true, force: true }));
  // Nothing from the machine's own git set-up reaches these repositories, and git looks for a repository no further
  // up than these folders: one that is none here is none, wherever the machine keeps its temporary files.
  const ISOLATED = {
    PATH: process.env["PATH"] ?? "",
    HOME: SANDBOX,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CEILING_DIRECTORIES: SANDBOX,
  };
  const SOMEONE = {
    ...ISOLATED,
    GIT_AUTHOR_NAME: "Someone",
    GIT_AUTHOR_EMAIL: "someone@example.invalid",
    GIT_COMMITTER_NAME: "Someone",
    GIT_COMMITTER_EMAIL: "someone@example.invalid",
  };
  const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, env: SOMEONE, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const TRIGGER = join(".github", "refresh-trigger");

  /** What a job has in its folder besides the checkout. */
  function furnish(folder: string): void {
    symlinkSync(join(ROOT, "node_modules"), join(folder, "node_modules"), "dir");
    mkdirSync(join(folder, "scraper"), { recursive: true });
    symlinkSync(join(ROOT, "scraper", "src"), join(folder, "scraper", "src"), "dir");
  }

  function world(name: string, triggers: (string | null)[]): { origin: string; checkout: string; commits: string[] } {
    const dir = join(SANDBOX, name);
    const origin = join(dir, "origin.git");
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "--bare", "-b", "main", origin);
    // As GitHub has it: a commit of the branch can be asked for by its id.
    git(origin, "config", "uploadpack.allowReachableSHA1InWant", "true");
    const seed = join(dir, "seed");
    git(dir, "init", "-q", "-b", "main", seed);
    for (const file of ["package.json", "buildings.json"]) copyFileSync(join(ROOT, file), join(seed, file));
    mkdirSync(join(seed, ".github"));
    const commits: string[] = [];
    for (const text of triggers) {
      if (text === null) rmSync(join(seed, TRIGGER), { force: true });
      else writeFileSync(join(seed, TRIGGER), text);
      git(seed, "add", "-A");
      git(seed, "commit", "-q", "--allow-empty", "-m", `the trigger file, ${commits.length + 1}`);
      commits.push(git(seed, "rev-parse", "HEAD"));
    }
    git(seed, "push", "-q", origin, "HEAD:main");
    const checkout = join(dir, "checkout");
    git(dir, "clone", "-q", "--depth", "1", `file://${origin}`, checkout);
    furnish(checkout);
    return { origin, checkout, commits };
  }

  /** The step, as the job runs it: `npm run -s ci:flags` is this command, from the folder's root, with GitHub's variables. */
  let steps = 0;
  function resolveFlags(folder: string, env: Record<string, string>): { code: number | null; said: string; written: string } {
    const output = join(SANDBOX, `output-${++steps}.txt`);
    writeFileSync(output, "");
    const ran = spawnSync(join(ROOT, "node_modules", ".bin", "tsx"), ["scraper/src/cli.ts", "ci-flags"], {
      cwd: folder,
      env: { ...ISOLATED, GITHUB_ACTIONS: "true", GITHUB_OUTPUT: output, ...env },
      encoding: "utf8",
    });
    return { code: ran.status, said: `${ran.stdout}${ran.stderr}`, written: readFileSync(output, "utf8") };
  }
  const flagsFor = (buildings: string): string => `capture=false\nskyline=false\nbuildings=${buildings}\nrefresh_args=${buildings === "" ? "" : `--buildings=${buildings}`}\n`;

  it("takes the words of the commit that started the run, although the checkout is of the branch as it is by then", () => {
    // Two commits to the trigger file, one after the other, and so two runs. The first waited its turn: by the time
    // its scrape job checks the branch out, the second commit is the newest, and its file is the one in the folder.
    const { checkout, commits } = world("two-in-a-row", ["# one building again\nbuildings=the-leo\n", "# and now another\nbuildings=stead-220\n"]);
    const [first, second] = commits as [string, string];
    expect(git(checkout, "rev-parse", "HEAD")).toBe(second);
    expect(readFileSync(join(checkout, TRIGGER), "utf8")).toContain("buildings=stead-220");
    // What the step runs here is what the job's step runs.
    expect((JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts["ci:flags"]).toBe("tsx scraper/src/cli.ts ci-flags");

    // Each run does what its own commit asked for: a building named once is not named by two runs.
    const one = resolveFlags(checkout, { GITHUB_EVENT_NAME: "push", GITHUB_SHA: first });
    expect([one.code, one.written], one.said).toEqual([0, flagsFor("the-leo")]);
    expect(one.said).toContain(`The trigger file is read as it is in ${first}, the commit this run was started by.`);
    expect(one.said).toContain("Refresh requested by the trigger file: buildings the-leo.");
    const two = resolveFlags(checkout, { GITHUB_EVENT_NAME: "push", GITHUB_SHA: second });
    expect([two.code, two.written], two.said).toEqual([0, flagsFor("stead-220")]);
    // And the first run, run again from its page after both: its own words still.
    expect(resolveFlags(checkout, { GITHUB_EVENT_NAME: "push", GITHUB_SHA: first }).written).toBe(flagsFor("the-leo"));

    // The checkout is where it was: on the newest commit, with the newest file, and nothing changed in it.
    expect(git(checkout, "rev-parse", "HEAD")).toBe(second);
    expect(git(checkout, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(checkout, "status", "--porcelain", "--untracked-files=no")).toBe("");
    expect(readFileSync(join(checkout, TRIGGER), "utf8")).toContain("buildings=stead-220");
  });

  it("takes no flags from a commit that has no trigger file, whatever the branch's file says by then", () => {
    const { checkout, commits } = world("file-taken-away", ["buildings=the-leo\n", null, "capture skyline buildings=stead-220\n"]);
    const ran = resolveFlags(checkout, { GITHUB_EVENT_NAME: "push", GITHUB_SHA: commits[1]! });
    expect([ran.code, ran.written], ran.said).toEqual([0, flagsFor("")]);
    expect(ran.said).toContain("Refresh requested by the trigger file: all buildings.");
    // The newest commit's own run does take them.
    expect(resolveFlags(checkout, { GITHUB_EVENT_NAME: "push", GITHUB_SHA: commits[2]! }).written).toBe(
      "capture=true\nskyline=true\nbuildings=stead-220\nrefresh_args=--buildings=stead-220 --capture\n",
    );
  });

  it("stops the run, having decided nothing, where the commit that started it cannot be had: it does not go by another commit's words", () => {
    const { checkout } = world("commit-gone", ["buildings=the-leo\n"]);
    // A commit the branch no longer holds: nothing GitHub would hand out under that id.
    const gone = "0123456789abcdef0123456789abcdef01234567";
    const ran = resolveFlags(checkout, { GITHUB_EVENT_NAME: "push", GITHUB_SHA: gone });
    expect([ran.code, ran.written], ran.said).toEqual([1, ""]);
    expect(ran.said).toContain(`::error::The trigger file is read as it is in the commit this run was started by (${gone}), and that commit could not be fetched: `);
    expect(ran.said).not.toContain("Refresh requested by");
    // What stands in GITHUB_SHA is a commit's id written out in full, or the run stops there: nothing else is handed to git.
    for (const odd of ["main", "--upload-pack=touch /tmp/x"]) {
      const refused = resolveFlags(checkout, { GITHUB_EVENT_NAME: "push", GITHUB_SHA: odd });
      expect([refused.code, refused.written], odd).toEqual([1, ""]);
      expect(refused.said, odd).toContain(`::error::The commit this run was started by is not named by a commit's id: ${JSON.stringify(odd)}.`);
    }
  });

  it("asks git for nothing where the run was not started by a commit, and nowhere but on GitHub: such a run is decided as it always was", () => {
    // A folder that is no repository at all: any call to git would fail in it.
    const folder = join(SANDBOX, "no-repository");
    mkdirSync(join(folder, ".github"), { recursive: true });
    for (const file of ["package.json", "buildings.json"]) copyFileSync(join(ROOT, file), join(folder, file));
    writeFileSync(join(folder, TRIGGER), "capture buildings=the-leo\n");
    furnish(folder);
    const sha = "0123456789abcdef0123456789abcdef01234567";
    // The day's scheduled run, and one started by hand: GitHub names a commit for each, and the trigger file is not theirs to read.
    const scheduled = resolveFlags(folder, { GITHUB_EVENT_NAME: "schedule", GITHUB_SHA: sha, INPUT_BUILDINGS: "", INPUT_CAPTURE: "", INPUT_SKYLINE: "" });
    expect([scheduled.code, scheduled.written], scheduled.said).toEqual([0, flagsFor("")]);
    expect(scheduled.said).not.toContain("The trigger file is read");
    const byHand = resolveFlags(folder, { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_SHA: sha, INPUT_BUILDINGS: "stead-220", INPUT_CAPTURE: "false", INPUT_SKYLINE: "false" });
    expect([byHand.code, byHand.written], byHand.said).toEqual([0, flagsFor("stead-220")]);
    // Started as a commit starts one, where no commit is named (a rehearsal, a person's own machine): the folder's file.
    const rehearsed = resolveFlags(folder, { GITHUB_EVENT_NAME: "push" });
    expect([rehearsed.code, rehearsed.written], rehearsed.said).toEqual([0, "capture=true\nskyline=false\nbuildings=the-leo\nrefresh_args=--buildings=the-leo --capture\n"]);
    expect(rehearsed.said).not.toContain("The trigger file is read");
    // And with a commit named, the folder's file is not a stand-in for the commit's: the run stops.
    const named = resolveFlags(folder, { GITHUB_EVENT_NAME: "push", GITHUB_SHA: sha });
    expect([named.code, named.written], named.said).toEqual([1, ""]);
  });

  describe("triggerTextAt", () => {
    beforeEach(() => {
      for (const [name, value] of Object.entries(ISOLATED)) vi.stubEnv(name, value);
    });
    afterEach(() => vi.unstubAllEnvs());

    it("reads the commit's file, not the folder's: a commit the checkout holds is read where it is, and nothing is fetched", () => {
      const { origin, checkout, commits } = world("held", ["# before them\n", "# first\nbuildings=the-leo\n", "# second\n"]);
      const [, first, second] = commits as [string, string, string];
      // The newest commit is the one the checkout holds. What is written into the folder afterwards is not the commit's.
      writeFileSync(join(checkout, TRIGGER), "buildings=stead-220\n");
      expect(triggerTextAt(checkout, second)).toBe("# second\n");
      expect(existsSync(join(checkout, ".git", "FETCH_HEAD"))).toBe(false);
      // A checkout with the whole history holds the earlier commit too.
      const whole = join(SANDBOX, "held", "whole");
      git(join(SANDBOX, "held"), "clone", "-q", `file://${origin}`, whole);
      expect(triggerTextAt(whole, first)).toBe("# first\nbuildings=the-leo\n");
      expect([existsSync(join(whole, ".git", "FETCH_HEAD")), existsSync(join(whole, ".git", "shallow"))]).toEqual([false, false]);
      // The one-commit checkout does not: the commit is fetched, alone, and the branch stays where it is.
      expect(triggerTextAt(checkout, first)).toBe("# first\nbuildings=the-leo\n");
      expect(git(checkout, "rev-parse", "HEAD")).toBe(second);
      expect(git(checkout, "rev-list", "--count", first)).toBe("1");
    });

    it("gives null for a commit without the file, and fails for a folder that is no repository or an id that names no commit", () => {
      const { checkout, commits } = world("without", [null, "buildings=the-leo\n"]);
      expect(triggerTextAt(checkout, commits[0]!)).toBeNull();
      expect(triggerTextAt(checkout, commits[1]!)).toBe("buildings=the-leo\n");
      const nowhere = mkdtempSync(join(SANDBOX, "nowhere-"));
      expect(() => triggerTextAt(nowhere, commits[1]!)).toThrow(`(${commits[1]!}), and that commit could not be fetched: `);
      for (const odd of ["", "main", "HEAD", "-h", "--upload-pack=touch /tmp/x", commits[1]!.slice(0, 12), commits[1]!.toUpperCase(), `${commits[1]!}^`, ` ${commits[1]!}`, `${commits[1]!}\n`]) {
        expect(() => triggerTextAt(checkout, odd), JSON.stringify(odd)).toThrow(`The commit this run was started by is not named by a commit's id: ${JSON.stringify(odd)}.`);
      }
    });
  });
});

describe("the workflow and the code it calls agree", () => {
  const workflow = readFileSync(join(ROOT, ".github", "workflows", "refresh.yml"), "utf8");
  const scripts = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;

  it("the workflow calls scripts that exist", () => {
    const called = [...workflow.matchAll(/npm run (?:-s )?([a-z:.-]+)/g)].map((m) => m[1]!);
    expect(called.length).toBeGreaterThan(3);
    for (const name of called) expect(scripts, `npm run ${name}`).toHaveProperty(name);
  });

  it("the workflow reads only outputs the flags step writes", () => {
    const written = flagOutputs({ capture: false, skyline: false, buildings: [] })
      .trimEnd()
      .split("\n")
      .map((line) => line.split("=")[0]);
    const read = [...workflow.matchAll(/steps\.flags\.outputs\.([a-z_]+)/g)].map((m) => m[1]!);
    expect(read.length).toBeGreaterThan(0);
    for (const name of read) expect(written).toContain(name);
  });
});

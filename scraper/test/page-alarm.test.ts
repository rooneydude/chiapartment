import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  alreadyTold,
  caughtUp,
  chicagoMoment,
  DEFAULT_LOOKS,
  DEFAULT_WAIT_MS,
  FALLBACK_TITLE,
  OPEN_PAUSES_MS,
  OPEN_TRIES,
  openIssue,
  pageAlarm,
  runPageAlarm,
  titleStart,
  type PageAlarmInput,
  type RunGh,
  type Seen,
} from "../src/page-alarm";
import { lookOnce } from "../src/verify-live";

/**
 * The page alarm. (24 Nov 2026: two runs in a row could not publish, the page
 * stayed behind for a day, and nothing told the owner.)
 */
const BUILT_AT = "2026-11-24T23:31:50.000Z"; // this run's copy
const OLD_BUILD = "2026-11-23T17:48:34.027Z"; // the copy the page went on serving
const NEWEST = "2026-11-24T23:29:46Z"; // the newest snapshot on the branch: 5:29 PM in Chicago
const OLD_SNAPSHOT = "2026-11-23T17:01:39Z"; // what the page shows: 11:01 AM in Chicago
const RUN = "https://github.com/example/tracker/actions/runs/45510402909";
const SITE = "https://example.github.io/tracker/";
/** The dashboard's own address, written out: what the alarm falls back on, and what the price alerts link to. */
const DASHBOARD = "https://rooneydude.github.io/chiapartment/";
const NOW = new Date("2026-11-24T23:33:00Z"); // 24 Nov in Chicago
const NEXT = "- **What happens next:** the next refresh should publish everything collected so far; there is one every day. There is nothing you need to do. If this alert comes again after it, the tracker needs a look.";

const serving = (builtAt: string, latestSnapshot: string | null): Seen => ({ copy: { builtAt, latestSnapshot } });
const behind = serving(OLD_BUILD, OLD_SNAPSHOT);
const current = serving(BUILT_AT, NEWEST);

/** A run whose publishing failed, with the page still on the old copy; `over` changes what a test is about. */
const input = (over: Partial<PageAlarmInput> = {}): PageAlarmInput => ({
  publish: "failure",
  verify: "skipped",
  builtAt: BUILT_AT,
  newestSnapshot: NEWEST,
  live: behind,
  runUrl: RUN,
  siteUrl: SITE,
  now: NOW,
  ...over,
});
const failedCheck = { publish: "success", verify: "failure" } as const;
/** The alarm's title, its opening sentence, and its list. */
const said = (over: Partial<PageAlarmInput>): { title: string; opening: string; list: string[] } => {
  const alarm = pageAlarm(input(over))!;
  const lines = alarm.body.split("\n");
  return { title: alarm.title, opening: lines[0]!, list: lines.filter((line) => line.startsWith("- ")) };
};

describe("what the alarm says", () => {
  it("says, for a run that could not publish: what happened, what the page shows, that nothing is lost, and what happens next", () => {
    expect(pageAlarm(input())).toEqual({
      title: "Tracker problem 2026-11-24: the page could not be updated",
      body: [
        "**The apartment page may be behind.** This run could not publish the page.",
        "",
        "- **On the page now:** prices collected Nov 23, 11:01 AM, Chicago time.",
        "- **Newest prices collected:** Nov 24, 5:29 PM, Chicago time. They are saved in the tracker's history: nothing is lost.",
        NEXT,
        "",
        `[What went wrong, step by step](${RUN}) · [Open the dashboard](${SITE})`,
        "",
      ].join("\n"),
    });
  });

  it("does not speak of old prices when the page shows the newest: what is missing then is a change to the page itself", () => {
    // A deployment after a merge that changed only the code: an older copy, with the newest snapshot in it.
    const codeOnly = serving(OLD_BUILD, NEWEST);
    expect(said({ live: codeOnly })).toEqual({
      title: "Tracker problem 2026-11-24: a change to the page could not be published",
      opening: "**The apartment page may be behind.** This run could not publish the page. The prices on it are the newest there are; what did not get out is a change to the page itself.",
      list: ["- **On the page now:** the newest prices collected (Nov 24, 5:29 PM, Chicago time).", NEXT],
    });
    expect(said({ ...failedCheck, live: codeOnly })).toEqual({
      title: "Tracker problem 2026-11-24: a change to the page has not appeared",
      opening: "**The apartment page may be behind.** The page was published, but it is still serving an older copy. The prices on it are the newest there are.",
      list: ["- **On the page now:** the newest prices collected (Nov 24, 5:29 PM, Chicago time).", NEXT],
    });
    // A page ahead of the branch (it cannot be, but if it says so): still "the newest", never "older".
    expect(said({ ...failedCheck, live: serving(OLD_BUILD, "2026-11-25T02:02:23Z") }).title).toBe("Tracker problem 2026-11-24: a change to the page has not appeared");
  });

  it("says after a failed check what its own look at the page shows, and no more", () => {
    expect(said({ ...failedCheck })).toEqual({
      title: "Tracker problem 2026-11-24: the page is not showing the newest prices",
      opening: "**The apartment page may be behind.** The page was published, but it does not show the newest prices that were collected.",
      list: [
        "- **On the page now:** prices collected Nov 23, 11:01 AM, Chicago time.",
        "- **Newest prices collected:** Nov 24, 5:29 PM, Chicago time. They are saved in the tracker's history: nothing is lost.",
        NEXT,
      ],
    });
    // This run's copy, without the newest snapshot (another run's deployment has not arrived): the same words.
    expect(said({ ...failedCheck, live: serving(BUILT_AT, OLD_SNAPSHOT) }).title).toBe("Tracker problem 2026-11-24: the page is not showing the newest prices");
    expect(said({ ...failedCheck, live: { seen: "answered HTTP 503 for its data" } })).toEqual({
      title: "Tracker problem 2026-11-24: the page could not be read",
      opening: "**The apartment page may be behind.** The page was published, but it could not be read afterwards, so what it shows is not known.",
      list: [
        "- **On the page now:** not known. Looked at just now, the page answered HTTP 503 for its data.",
        "- **Newest prices collected:** Nov 24, 5:29 PM, Chicago time. They are saved in the tracker's history: nothing is lost.",
        NEXT,
      ],
    });
    // Publishing failed and the page cannot be read: publishing is what is said.
    expect(said({ live: { seen: "did not answer within 20 s" } }).title).toBe("Tracker problem 2026-11-24: the page could not be updated");
  });

  it("puts why the page could not be read in a few plain words: what Node said stays in the run's log", () => {
    const line = (seen: string): string => said({ live: { seen } }).list[0]!;
    expect(line("could not be reached (fetch failed: getaddrinfo ENOTFOUND example.github.io)")).toBe("- **On the page now:** not known. Looked at just now, the page could not be reached.");
    expect(line("stopped half way through its answer (terminated: other side closed)")).toBe("- **On the page now:** not known. Looked at just now, the page stopped half way through its answer.");
    // Whatever is left goes in as text: no markup, no mention that would notify a stranger, and not at any length.
    expect(line("answered <b>*x*</b> [a](b)\n# c @someone")).toBe("- **On the page now:** not known. Looked at just now, the page answered \\<b\\>\\*x\\*\\</b\\> \\[a\\].");
    expect(line("told @someone and @another")).toBe("- **On the page now:** not known. Looked at just now, the page told @\u200bsomeone and @\u200banother.");
    const long = line(`answered ${"very ".repeat(60)}long`);
    expect(long.length).toBeLessThan(190); // the words before it, and at most 120 characters of what the page did
    expect(long.endsWith("….")).toBe(true);
    expect(said({ live: { seen: "x" } }).list).toHaveLength(3);
  });

  it("never prints a time it cannot read", () => {
    for (const odd of ["soon", "1", "2026-11-24", "2027", ""]) {
      const alarm = pageAlarm(input({ live: serving(OLD_BUILD, odd) }))!;
      expect(alarm.body, JSON.stringify(odd)).not.toContain("Invalid Date");
      expect(alarm.body, JSON.stringify(odd)).toContain("- **On the page now:** not known. Looked at just now, the page serves data whose times cannot be read.\n");
      expect(alarm.title, JSON.stringify(odd)).toBe("Tracker problem 2026-11-24: the page could not be updated");
    }
    // A snapshot time on the branch that cannot be read: said as that, and no time printed for it.
    const branch = pageAlarm(input({ newestSnapshot: "the latest" }))!;
    expect(branch.body).not.toContain("Invalid Date");
    expect(branch.body).not.toContain("Newest prices collected");
  });

  it("leaves out what it does not know: no prices on the page yet, no snapshot on the branch", () => {
    expect(said({ live: serving(OLD_BUILD, null), newestSnapshot: null }).list).toEqual(["- **On the page now:** a copy with no prices in it yet, and none have been collected.", NEXT]);
    expect(said({ live: serving(OLD_BUILD, null) }).list).toEqual([
      "- **On the page now:** a copy with no prices in it yet.",
      "- **Newest prices collected:** Nov 24, 5:29 PM, Chicago time. They are saved in the tracker's history: nothing is lost.",
      NEXT,
    ]);
  });

  it("is titled so that it cannot be taken for a price alert, and dated by the day in Chicago", () => {
    expect(titleStart(NOW)).toBe("Tracker problem 2026-11-24:");
    // 02:00 UTC on the 25th is still the evening of the 24th in Chicago.
    expect(pageAlarm(input({ now: new Date("2026-11-25T02:00:00Z") }))!.title).toMatch(/^Tracker problem 2026-11-24: /);
    expect(pageAlarm(input({ now: new Date("2026-11-25T06:00:00Z") }))!.title).toMatch(/^Tracker problem 2026-11-25: /);
    expect(pageAlarm(input())!.title.startsWith("Price alert")).toBe(false);
    expect(chicagoMoment("2026-11-24T23:29:46Z")).toBe("Nov 24, 5:29 PM");
    // In summer Chicago is five hours behind, not six.
    expect(chicagoMoment("2026-07-04T13:05:00Z")).toBe("Jul 4, 8:05 AM");
    expect(chicagoMoment(new Date("2026-11-25T05:59:59Z"))).toBe("Nov 24, 11:59 PM");
    // The issue the workflow opens when this program could not run carries no date: it is never taken for the day's alarm.
    expect(FALLBACK_TITLE).toBe("Tracker problem: the page may be behind, and the alert about it could not be written");
    expect(FALLBACK_TITLE.startsWith(titleStart(NOW))).toBe(false);
  });

  it("links to the run and the dashboard, and to nothing that is not a web address", () => {
    const links = (over: Partial<PageAlarmInput>): string => pageAlarm(input(over))!.body.trimEnd().split("\n").pop()!;
    expect(links({})).toBe(`[What went wrong, step by step](${RUN}) · [Open the dashboard](${SITE})`);
    // No address for the run: no link to it. No address for the site: the dashboard's own.
    expect(links({ runUrl: "" })).toBe(`[Open the dashboard](${SITE})`);
    expect(links({ runUrl: "javascript:alert(1)", siteUrl: "" })).toBe(`[Open the dashboard](${DASHBOARD})`);
    expect(links({ siteUrl: "not an address" })).toBe(`[What went wrong, step by step](${RUN}) · [Open the dashboard](${DASHBOARD})`);
    // A bracket in an address cannot end the link early.
    expect(links({ runUrl: "https://github.com/example/tracker/actions/runs/1)[x](https://evil.example/" })).toBe(
      `[What went wrong, step by step](https://github.com/example/tracker/actions/runs/1%29[x]%28https://evil.example/) · [Open the dashboard](${SITE})`,
    );
  });

  it("refuses to be raised when neither job failed", () => {
    for (const [publish, verify] of [
      ["success", "success"],
      ["success", "skipped"],
      ["cancelled", "skipped"],
      ["success", "cancelled"],
      ["skipped", "skipped"],
    ] as const) {
      expect(() => pageAlarm(input({ publish, verify })), `${publish}/${verify}`).toThrow(
        `Neither job failed (publishing: ${publish}; the check: ${verify}), so there is nothing to raise an alarm about.`,
      );
    }
  });
});

describe("no alarm when the page has caught up", () => {
  it("stays silent once the page serves this run's copy, or a later one, with the newest snapshot", () => {
    expect(pageAlarm(input({ ...failedCheck, live: current }))).toBeNull();
    expect(pageAlarm(input({ ...failedCheck, live: serving("2026-11-25T02:03:20.927Z", "2026-11-25T02:02:23Z") }))).toBeNull();
    // Publishing reported failure and the page has this run's copy all the same: the page is not behind.
    expect(pageAlarm(input({ live: current }))).toBeNull();
    // A branch with no snapshot: the build alone is asked for.
    expect(caughtUp({ builtAt: BUILT_AT, newestSnapshot: null, live: serving(BUILT_AT, null) })).toBe(true);
  });

  it("does not say so on anything less", () => {
    const not = (over: Partial<Pick<PageAlarmInput, "builtAt" | "newestSnapshot" | "live">>, why: string) =>
      expect(caughtUp({ builtAt: BUILT_AT, newestSnapshot: NEWEST, live: current, ...over }), why).toBe(false);
    expect(caughtUp({ builtAt: BUILT_AT, newestSnapshot: NEWEST, live: current })).toBe(true);
    not({ live: serving("2026-11-24T23:31:49.999Z", NEWEST) }, "a copy built a moment before this run's");
    not({ live: serving(BUILT_AT, OLD_SNAPSHOT) }, "this run's copy, without the newest snapshot");
    not({ live: serving(BUILT_AT, null) }, "this run's copy, with no snapshot at all");
    not({ live: { seen: "answered HTTP 404 for its data" } }, "a page that could not be read");
    not({ builtAt: "" }, "a run that never said when its copy was built");
    // Times are read strictly, as the check reads them: what JavaScript would take for a date on its own does not count.
    for (const loose of ["soon", "1", "2027", "2026-11-24", "2026-11-24T23:31:50"]) {
      not({ builtAt: loose }, `a build time written ${JSON.stringify(loose)}`);
      not({ newestSnapshot: loose }, `a snapshot time written ${JSON.stringify(loose)}`);
    }
    not({ live: serving("2027", NEWEST) }, "a page that says it was built in '2027'");
    not({ live: serving(BUILT_AT, "2027") }, "a page whose snapshot is of '2027'");
    // Each of these is an alarm, not a silence.
    expect(pageAlarm(input({ builtAt: "", live: current }))).not.toBeNull();
    expect(pageAlarm(input({ ...failedCheck, live: serving(BUILT_AT, OLD_SNAPSHOT) }))).not.toBeNull();
  });
});

/** A stand-in for the web: the site's data file at SITE (or wherever asked), GitHub's list of issues at its API. Writes down what it was asked. */
function web(opts: { site?: Seen[] | Seen; issues?: unknown; issuesStatus?: number } = {}) {
  const asked: string[] = [];
  const tokens: string[] = [];
  const copies = opts.site === undefined ? [behind] : Array.isArray(opts.site) ? opts.site : [opts.site];
  let looks = 0;
  const doFetch = (async (url: URL | string, init?: RequestInit) => {
    const address = String(url);
    asked.push(address);
    if (address.includes("/issues?")) {
      tokens.push(String((init?.headers as Record<string, string> | undefined)?.["authorization"] ?? ""));
      return new Response(JSON.stringify(opts.issues ?? []), { status: opts.issuesStatus ?? 200, headers: { "content-type": "application/json" } });
    }
    const copy = copies[Math.min(looks++, copies.length - 1)]!;
    if (!("copy" in copy)) return new Response("no", { status: 503 });
    return new Response(JSON.stringify({ health: { generated: copy.copy.builtAt, latestSnapshot: copy.copy.latestSnapshot } }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: doFetch, asked, tokens, lookedAt: () => asked.filter((a) => a.includes("/data/config.json")) };
}
const GITHUB = { GH_TOKEN: "stand-in-token", GITHUB_REPOSITORY: "example/tracker", GITHUB_API_URL: "https://api.github.example" };

describe("one alarm a day", () => {
  const issue = (number: number, title: string, extra: Record<string, unknown> = {}) => ({ number, title, ...extra });

  it("asks GitHub for the issues of the last day and a half, with its token, and finds today's alarm among them", async () => {
    const net = web({
      issues: [
        issue(120, "Price alert 2026-11-24: 1 drop"),
        issue(119, "Tracker problem 2026-11-24: the page could not be updated"),
        issue(118, "Tracker problem 2026-11-23: the page could not be updated"),
      ],
    });
    expect(await alreadyTold(GITHUB, NOW, { fetch: net.fetch })).toBe(119);
    expect(net.asked).toEqual(["https://api.github.example/repos/example/tracker/issues?state=all&per_page=100&since=2026-11-23T11%3A33%3A00.000Z"]);
    expect(net.tokens).toEqual(["Bearer stand-in-token"]);
  });

  it("does not take for today's alarm: yesterday's, a price alert, a pull request, the fallback issue, or a title that only mentions one", async () => {
    const net = web({
      issues: [
        issue(1, "Tracker problem 2026-11-23: the page could not be updated"),
        issue(2, "Price alert 2026-11-24: 1 drop"),
        issue(3, "Tracker problem 2026-11-24: fix the alarm", { pull_request: { url: "x" } }),
        issue(4, "Tracker problem: the page may be behind, and the alert about it could not be written"),
        issue(5, "Re: Tracker problem 2026-11-24: the page could not be updated"),
        { title: "Tracker problem 2026-11-24: an issue with no number" },
        { number: 7, title: 42 },
      ],
    });
    expect(await alreadyTold(GITHUB, NOW, { fetch: net.fetch })).toBeNull();
    // The day is Chicago's: at 02:00 UTC on the 25th an alarm dated the 24th is still today's.
    const late = web({ issues: [issue(9, "Tracker problem 2026-11-24: the page could not be updated")] });
    expect(await alreadyTold(GITHUB, new Date("2026-11-25T02:00:00Z"), { fetch: late.fetch })).toBe(9);
    expect(await alreadyTold(GITHUB, new Date("2026-11-25T06:00:00Z"), { fetch: late.fetch })).toBeNull();
  });

  it("takes the alarm not to have been raised when GitHub cannot be asked, and says why: an alarm too many is better than none", async () => {
    const reasons: string[] = [];
    const log = (line: string) => reasons.push(line);
    expect(await alreadyTold(GITHUB, NOW, { fetch: web({ issuesStatus: 502 }).fetch, log })).toBeNull();
    expect(await alreadyTold(GITHUB, NOW, { fetch: web({ issues: { message: "not a list" } }).fetch, log })).toBeNull();
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await alreadyTold(GITHUB, NOW, { fetch: down, log })).toBeNull();
    expect(reasons).toEqual([
      "GitHub could not be asked whether today's alarm has been raised already (HTTP 502): it is taken not to have been.",
      "GitHub could not be asked whether today's alarm has been raised already (the answer is not a list of issues): it is taken not to have been.",
      "GitHub could not be asked whether today's alarm has been raised already (fetch failed): it is taken not to have been.",
    ]);
    // No token, or no repository named: not asked at all.
    const net = web({ issues: [issue(1, "Tracker problem 2026-11-24: x")] });
    reasons.length = 0;
    expect(await alreadyTold({ ...GITHUB, GH_TOKEN: "" }, NOW, { fetch: net.fetch, log })).toBeNull();
    expect(await alreadyTold({ ...GITHUB, GITHUB_REPOSITORY: undefined }, NOW, { fetch: net.fetch, log })).toBeNull();
    expect(net.asked).toEqual([]);
    expect(reasons[0]).toBe("GitHub was not asked whether today's alarm has been raised already (no token, or no repository named): it is taken not to have been.");
    // With no address given for GitHub, its own.
    const real = web({});
    await alreadyTold({ ...GITHUB, GITHUB_API_URL: "" }, NOW, { fetch: real.fetch });
    expect(real.asked[0]).toMatch(/^https:\/\/api\.github\.com\/repos\/example\/tracker\/issues\?/);
  });
});

describe("opening the issue", () => {
  const alarm = { title: "Tracker problem 2026-11-24: the page could not be updated", body: "…\n" };
  /** A stand-in for `gh` that fails the first `failures` times it is called. */
  const ghThatFails = (failures: number) => {
    const calls: string[][] = [];
    const gh: RunGh = async (args) => {
      calls.push(args);
      return calls.length <= failures ? { code: 1, said: `HTTP 502: Bad Gateway (try ${calls.length})\n` } : { code: 0, said: "https://github.com/example/tracker/issues/121" };
    };
    return { gh, calls };
  };
  const pauses = () => {
    const slept: number[] = [];
    return { slept, sleep: async (ms: number) => void slept.push(ms) };
  };

  it("opens it the way the price alerts are opened, once, when that works", async () => {
    const { gh, calls } = ghThatFails(0);
    const { slept, sleep } = pauses();
    expect(await openIssue(alarm, "/tmp/body.md", "example/tracker", { gh, sleep })).toBe("https://github.com/example/tracker/issues/121");
    expect(calls).toEqual([["issue", "create", "--title", alarm.title, "--body-file", "/tmp/body.md", "--repo", "example/tracker"]]);
    expect(slept).toEqual([]);
  });

  it("tries again after a pause when it fails, three times in all, and then says it could not", async () => {
    expect([OPEN_TRIES, OPEN_PAUSES_MS]).toEqual([3, [15_000, 45_000]]);
    const second = ghThatFails(1);
    const p2 = pauses();
    const log: string[] = [];
    expect(await openIssue(alarm, "b.md", "example/tracker", { gh: second.gh, sleep: p2.sleep, log: (line) => log.push(line) })).toBe("https://github.com/example/tracker/issues/121");
    expect(second.calls).toHaveLength(2);
    expect(p2.slept).toEqual([15_000]);
    expect(log).toEqual(["Opening the issue failed (try 1 of 3): HTTP 502: Bad Gateway (try 1)"]);

    const third = ghThatFails(2);
    const p3 = pauses();
    await openIssue(alarm, "b.md", "example/tracker", { gh: third.gh, sleep: p3.sleep });
    expect(third.calls).toHaveLength(3);
    expect(p3.slept).toEqual([15_000, 45_000]);

    const never = ghThatFails(99);
    const p4 = pauses();
    await expect(openIssue(alarm, "b.md", "example/tracker", { gh: never.gh, sleep: p4.sleep })).rejects.toThrow("The issue could not be opened in 3 tries (HTTP 502: Bad Gateway (try 3)).");
    expect(never.calls).toHaveLength(3);
    expect(p4.slept).toEqual([15_000, 45_000]);
    // Each try is the same call.
    expect(new Set(never.calls.map((call) => call.join(" "))).size).toBe(1);
  });

  it("refuses when the run does not say which repository it is in, without calling anything", async () => {
    const { gh, calls } = ghThatFails(0);
    await expect(openIssue(alarm, "b.md", "", { gh })).rejects.toThrow("The run did not say which repository it is in (GITHUB_REPOSITORY is empty), so the issue could not be opened.");
    expect(calls).toEqual([]);
  });
});

describe("the command the workflow runs", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  /** A project with these snapshots on its branch, and a folder for what the command writes. */
  const tree = (snapshots: string[]): { root: string; out: string; title: string; body: string } => {
    const root = mkdtempSync(join(tmpdir(), "chiapartment-alarm-"));
    dirs.push(root);
    mkdirSync(join(root, "data", "snapshots"), { recursive: true });
    mkdirSync(join(root, "out"));
    for (const timestamp of snapshots) {
      writeFileSync(join(root, "data", "snapshots", `${timestamp.replace(/:/g, "-")}.json`), JSON.stringify({ schemaVersion: 1, timestamp, buildings: [] }));
    }
    const out = join(root, "out");
    return { root, out, title: join(out, "page-alarm-title.txt"), body: join(out, "page-alarm-body.md") };
  };
  const ENV = { PUBLISH: "failure", VERIFY: "skipped", BUILT_AT, SITE_URL: SITE, RUN_URL: RUN, ...GITHUB };
  /** What a run of the command did, with stand-ins for the web, for `gh`, for waiting, and for the clock. */
  async function run(t: ReturnType<typeof tree>, env: Record<string, string | undefined>, net: ReturnType<typeof web>, opts: { looks?: number; ghFails?: number } = {}) {
    const log: string[] = [];
    const slept: number[] = [];
    const opened: string[][] = [];
    const gh: RunGh = async (args) => {
      opened.push(args);
      return opened.length <= (opts.ghFails ?? 0) ? { code: 1, said: "HTTP 502" } : { code: 0, said: "https://github.com/example/tracker/issues/121" };
    };
    let outcome: string;
    try {
      outcome = await runPageAlarm(t.root, t.out, env, {
        fetch: net.fetch,
        gh,
        sleep: async (ms) => void slept.push(ms),
        now: () => NOW,
        log: (line) => log.push(line),
        ...(opts.looks !== undefined ? { looks: opts.looks } : {}),
      });
    } catch (error) {
      outcome = `threw: ${error instanceof Error ? error.message : String(error)}`;
    }
    return { outcome, log, slept, opened };
  }

  it("watches the page for five minutes before it speaks, and then opens one issue with what the last look showed", async () => {
    expect([DEFAULT_LOOKS, DEFAULT_WAIT_MS]).toEqual([10, 30_000]);
    const t = tree([OLD_SNAPSHOT, NEWEST]);
    const net = web({ site: behind });
    const ran = await run(t, ENV, net);
    expect(ran.outcome).toBe("raised");
    expect(net.lookedAt()).toHaveLength(10);
    expect(ran.slept).toEqual(Array.from({ length: 9 }, () => 30_000)); // between the looks, not after the last
    // Each look asks for an address that carries the time of asking.
    expect(net.lookedAt()[0]).toBe(`https://example.github.io/tracker/data/config.json?checked=${NOW.getTime()}-once`);
    expect(readFileSync(t.title, "utf8")).toBe("Tracker problem 2026-11-24: the page could not be updated");
    const body = readFileSync(t.body, "utf8");
    expect(body).toContain("- **On the page now:** prices collected Nov 23, 11:01 AM, Chicago time.\n");
    expect(body).toContain("- **Newest prices collected:** Nov 24, 5:29 PM, Chicago time.");
    expect(ran.opened).toEqual([["issue", "create", "--title", "Tracker problem 2026-11-24: the page could not be updated", "--body-file", t.body, "--repo", "example/tracker"]]);
    expect(ran.log[0]).toBe("Look 1 of 10: the page has not caught up; looking again in 30 s, in case a deployment is on its way.");
    expect(ran.log.slice(-2)).toEqual(["Alarm: Tracker problem 2026-11-24: the page could not be updated", "https://github.com/example/tracker/issues/121"]);
  });

  it("says nothing when the page catches up while it is watched: a deployment was on its way", async () => {
    const t = tree([OLD_SNAPSHOT, NEWEST]);
    const net = web({ site: [behind, behind, current] });
    const ran = await run(t, { ...ENV, PUBLISH: "success", VERIFY: "failure" }, net);
    expect(ran.outcome).toBe("caught-up");
    expect(net.lookedAt()).toHaveLength(3);
    expect(ran.slept).toEqual([30_000, 30_000]);
    expect(ran.opened).toEqual([]);
    expect(existsSync(t.title) || existsSync(t.body)).toBe(false);
    expect(ran.log.at(-1)).toBe("No alarm: the page has caught up (look 3). It serves this run's copy or a later one, with the newest snapshot on the branch.");
    // GitHub is not asked about earlier alarms when there is none to raise.
    expect(net.asked.filter((a) => a.includes("/issues?"))).toEqual([]);
    // Caught up at the first look: no waiting at all.
    const atOnce = await run(tree([NEWEST]), ENV, web({ site: current }));
    expect([atOnce.outcome, atOnce.slept]).toEqual(["caught-up", []]);
  });

  it("does not wait when the run never said when its copy was built: such a run cannot be shown to have caught up", async () => {
    const t = tree([OLD_SNAPSHOT, NEWEST]);
    const net = web({ site: current });
    const ran = await run(t, { ...ENV, BUILT_AT: "" }, net);
    expect(ran.outcome).toBe("raised");
    expect(net.lookedAt()).toHaveLength(1);
    expect(ran.slept).toEqual([]);
    // The page shows the newest prices, so the alarm does not say otherwise.
    expect(readFileSync(t.title, "utf8")).toBe("Tracker problem 2026-11-24: a change to the page could not be published");
  });

  it("does not raise a second alarm in one day", async () => {
    const t = tree([OLD_SNAPSHOT, NEWEST]);
    const net = web({ site: behind, issues: [{ number: 119, title: "Tracker problem 2026-11-24: the page could not be updated" }] });
    const ran = await run(t, { ...ENV, PUBLISH: "success", VERIFY: "failure" }, net, { looks: 2 });
    expect(ran.outcome).toBe("already-told");
    expect(ran.opened).toEqual([]);
    expect(existsSync(t.title) || existsSync(t.body)).toBe(false);
    expect(ran.log.at(-1)).toBe("No second alarm: today's has been raised already (issue 119).");
    // It is asked after the page has been watched, not before: a page that catches up needs no question.
    expect(net.asked.map((a) => (a.includes("/issues?") ? "issues" : "page"))).toEqual(["page", "page", "issues"]);
  });

  it("tries three times to open the issue, and fails, saying so, if none works", async () => {
    const t = tree([NEWEST]);
    const second = await run(t, ENV, web({ site: behind }), { looks: 1, ghFails: 1 });
    expect(second.outcome).toBe("raised");
    expect(second.opened).toHaveLength(2);
    expect(second.slept).toEqual([15_000]);
    const none = await run(t, ENV, web({ site: behind }), { looks: 1, ghFails: 9 });
    expect(none.outcome).toBe("threw: The issue could not be opened in 3 tries (HTTP 502).");
    expect(none.opened).toHaveLength(3);
    // The words are in the folder all the same, for whoever reads the run.
    expect(readFileSync(t.title, "utf8")).toBe("Tracker problem 2026-11-24: the page could not be updated");
  });

  it("leaves nothing of an earlier alarm in the folder", async () => {
    const t = tree([OLD_SNAPSHOT, NEWEST]);
    writeFileSync(t.title, "an earlier alarm");
    writeFileSync(t.body, "its words");
    const ran = await run(t, ENV, web({ site: current }));
    expect(ran.outcome).toBe("caught-up");
    expect(existsSync(t.title) || existsSync(t.body)).toBe(false);
  });

  it("looks at the dashboard's own address when the run has none to give", async () => {
    const t = tree([NEWEST]);
    for (const given of [undefined, "", "   ", "not an address"]) {
      const net = web({ site: behind });
      await run(t, { ...ENV, SITE_URL: given }, net, { looks: 1 });
      expect(net.lookedAt()[0], JSON.stringify(given)).toBe(`https://rooneydude.github.io/chiapartment/data/config.json?checked=${NOW.getTime()}-once`);
      expect(readFileSync(t.body, "utf8")).toContain("[Open the dashboard](https://rooneydude.github.io/chiapartment/)");
    }
  });

  it("refuses a hand-over that does not say how a job ended, or in which nothing failed, before it looks at anything", async () => {
    const t = tree([NEWEST]);
    const results = "success, failure, cancelled, skipped";
    for (const [env, why] of [
      [{ ...ENV, PUBLISH: "" }, `PUBLISH should say how a job ended (${results}); it says "".`],
      [{ ...ENV, PUBLISH: undefined }, `PUBLISH should say how a job ended (${results}); it says "".`],
      [{ ...ENV, VERIFY: "failed" }, `VERIFY should say how a job ended (${results}); it says "failed".`],
      [{ ...ENV, PUBLISH: "success", VERIFY: "success" }, "Neither job failed (publishing: success; the check: success), so there is nothing to raise an alarm about."],
      [{ ...ENV, PUBLISH: "cancelled", VERIFY: "skipped" }, "Neither job failed (publishing: cancelled; the check: skipped), so there is nothing to raise an alarm about."],
    ] as const) {
      const net = web({ site: behind });
      const ran = await run(t, env, net);
      expect(ran.outcome).toBe(`threw: ${why}`);
      expect(net.asked, why).toEqual([]);
      expect(ran.opened, why).toEqual([]);
    }
    expect(existsSync(t.body)).toBe(false);
  });
});

describe("one look at the site", () => {
  it("asks for an address that carries the time of asking, so that no two looks ask for the same", async () => {
    const asked: string[] = [];
    const doFetch = (async (url: URL | string) => {
      asked.push(String(url));
      return new Response(JSON.stringify({ health: { generated: BUILT_AT, latestSnapshot: NEWEST } }), { status: 200 });
    }) as typeof fetch;
    expect(await lookOnce(SITE, { fetch: doFetch, now: () => 1234 })).toEqual({ copy: { builtAt: BUILT_AT, latestSnapshot: NEWEST } });
    await lookOnce("https://example.github.io/tracker", { fetch: doFetch, now: () => 5678 });
    expect(asked).toEqual(["https://example.github.io/tracker/data/config.json?checked=1234-once", "https://example.github.io/tracker/data/config.json?checked=5678-once"]);
    expect(() => lookOnce("not an address", { fetch: doFetch })).toThrow("Not a web address: not an address");
  });
});

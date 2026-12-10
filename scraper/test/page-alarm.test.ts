import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  alreadyTold,
  ASK_TIMEOUT_MS,
  caughtUp,
  chicagoMoment,
  DEFAULT_LOOKS,
  DEFAULT_WAIT_MS,
  FALLBACK_TITLE,
  GH_TIMEOUT_MS,
  ghWithin,
  OPEN_PAUSES_MS,
  OPEN_TRIES,
  openIssue,
  pageAlarm,
  runPageAlarm,
  titleStart,
  whatItSays,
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

  it("does not speak of old prices when the page shows the newest, nor claim that a change to the page was lost", () => {
    // A deployment after a merge that changed only the code — or only the notes, in which case no visitor would
    // see a difference: an older copy, with the newest snapshot in it. "A newer copy" is true of both; "at most".
    const codeOnly = serving(OLD_BUILD, NEWEST);
    expect(said({ live: codeOnly })).toEqual({
      title: "Tracker problem 2026-11-24: a newer copy of the page could not be published",
      opening:
        "**The apartment page may be behind.** This run could not publish a newer copy of the page. The prices on the page are the newest there are; at most, a change to the page itself did not get out.",
      list: ["- **On the page now:** the newest prices collected (Nov 24, 5:29 PM, Chicago time).", NEXT],
    });
    expect(said({ ...failedCheck, live: codeOnly })).toEqual({
      title: "Tracker problem 2026-11-24: a newer copy of the page has not appeared",
      opening:
        "**The apartment page may be behind.** The page was published, but it is still serving an older copy. The prices on it are the newest there are; at most, a change to the page itself has not appeared.",
      list: ["- **On the page now:** the newest prices collected (Nov 24, 5:29 PM, Chicago time).", NEXT],
    });
    // A page ahead of the branch (it cannot be, but if it says so): still "the newest", never "older".
    expect(said({ ...failedCheck, live: serving(OLD_BUILD, "2026-11-25T02:02:23Z") }).title).toBe("Tracker problem 2026-11-24: a newer copy of the page has not appeared");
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
    // The issue the workflow opens when this program could not run carries no date: it is never taken for an alarm of this program's.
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

/** A page that cannot be reached: Node's fetch throws, with its reason behind a bare "fetch failed". */
const UNREACHABLE: Seen = { seen: "could not be reached" };

/**
 * A stand-in for the web: the site's data file at SITE (or wherever asked),
 * GitHub's list of issues at its API. Writes down what it was asked. `site`
 * is what each look finds, the last entry for every look after it; `issues`
 * is GitHub's answer, or what makes it from the number of the question.
 */
function web(opts: { site?: Seen[] | Seen; issues?: unknown; issuesStatus?: number } = {}) {
  const asked: string[] = [];
  const tokens: string[] = [];
  const copies = opts.site === undefined ? [behind] : Array.isArray(opts.site) ? opts.site : [opts.site];
  let looks = 0;
  let questions = 0;
  const doFetch = (async (url: URL | string, init?: RequestInit) => {
    const address = String(url);
    asked.push(address);
    if (address.includes("/issues?")) {
      tokens.push(String((init?.headers as Record<string, string> | undefined)?.["authorization"] ?? ""));
      questions++;
      const issues = typeof opts.issues === "function" ? (opts.issues as (question: number) => unknown)(questions) : (opts.issues ?? []);
      return new Response(JSON.stringify(issues), { status: opts.issuesStatus ?? 200, headers: { "content-type": "application/json" } });
    }
    const copy = copies[Math.min(looks++, copies.length - 1)]!;
    if (copy === UNREACHABLE) throw Object.assign(new TypeError("fetch failed"), { cause: new Error("getaddrinfo ENOTFOUND example.github.io") });
    if (!("copy" in copy)) return new Response("no", { status: 503 });
    return new Response(JSON.stringify({ health: { generated: copy.copy.builtAt, latestSnapshot: copy.copy.latestSnapshot } }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return {
    fetch: doFetch,
    asked,
    tokens,
    lookedAt: () => asked.filter((a) => a.includes("/data/config.json")),
    questions: () => asked.filter((a) => a.includes("/issues?")),
  };
}
const GITHUB = { GH_TOKEN: "stand-in-token", GITHUB_REPOSITORY: "example/tracker", GITHUB_API_URL: "https://api.github.example" };
/** The same alarm as another run wrote it: only the run's own address, in the line of links, differs. */
const OTHER_RUN = "https://github.com/example/tracker/actions/runs/45510402000";

describe("the same thing is not said twice in a day", () => {
  /** The alarm of 24 Nov: "the page could not be updated", with what the page shows and what was collected. */
  const ALARM = pageAlarm(input())!;
  const SAME = ALARM.body.replace(RUN, OTHER_RUN);
  /** An issue as GitHub lists it. */
  const issue = (number: number, title: string, body: string | null, extra: Record<string, unknown> = {}) => ({ number, title, body, ...extra });
  const told = (issues: unknown, alarm = ALARM, now = NOW): Promise<number | null> => alreadyTold(GITHUB, now, alarm, { fetch: web({ issues }).fetch });

  it("goes by an alarm's words without the line of links under them", () => {
    expect(SAME).not.toBe(ALARM.body);
    expect(whatItSays(ALARM.body)).toBe(
      [
        "**The apartment page may be behind.** This run could not publish the page.",
        "",
        "- **On the page now:** prices collected Nov 23, 11:01 AM, Chicago time.",
        "- **Newest prices collected:** Nov 24, 5:29 PM, Chicago time. They are saved in the tracker's history: nothing is lost.",
        NEXT,
      ].join("\n"),
    );
    expect(whatItSays(SAME)).toBe(whatItSays(ALARM.body));
    // As GitHub may hand a body back: other line ends, nothing after the last line.
    expect(whatItSays(SAME.replace(/\n/g, "\r\n").trimEnd())).toBe(whatItSays(ALARM.body));
    // Words with no line of links under them are taken whole.
    expect(whatItSays("One paragraph.\n")).toBe("One paragraph.");
    expect(whatItSays("")).toBe("");
  });

  it("asks GitHub for the issues of the last day and a half, with its token, and finds the one that says the same under the same title", async () => {
    const net = web({ issues: [issue(120, "Price alert 2026-11-24: 1 drop", "…"), issue(119, ALARM.title, SAME), issue(118, "Tracker problem 2026-11-23: the page could not be updated", SAME)] });
    const said: string[] = [];
    expect(await alreadyTold(GITHUB, NOW, ALARM, { fetch: net.fetch, log: (line) => said.push(line) })).toBe(119);
    expect(net.asked).toEqual(["https://api.github.example/repos/example/tracker/issues?state=all&per_page=100&since=2026-11-23T11%3A33%3A00.000Z"]);
    expect(net.tokens).toEqual(["Bearer stand-in-token"]);
    expect(said).toEqual([]);
    // A closed issue has said it all the same.
    expect(await told([issue(119, ALARM.title, SAME, { state: "closed" })])).toBe(119);
    expect(await told([issue(119, ALARM.title, SAME.replace(/\n/g, "\r\n").trimEnd())])).toBe(119);
    // The day is in the title, and it is Chicago's: at 02:00 UTC on the 25th an alarm is still dated the 24th…
    const at = (when: string) => pageAlarm(input({ now: new Date(when) }))!;
    expect(await told([issue(9, ALARM.title, SAME)], at("2026-11-25T02:00:00Z"), new Date("2026-11-25T02:00:00Z"))).toBe(9);
    // …and at 06:00 UTC it is dated the 25th, and yesterday's does not stand in for it.
    expect(await told([issue(9, ALARM.title, SAME)], at("2026-11-25T06:00:00Z"), new Date("2026-11-25T06:00:00Z"))).toBeNull();
  });

  it("is not held back by an alarm that said something else: other prices, another kind of failure, another day", async () => {
    // Prices collected since, which the page does not show either: the same title over other words.
    const later = pageAlarm(input({ newestSnapshot: "2026-11-25T02:02:23Z" }))!;
    expect(later.title).toBe(ALARM.title);
    expect(await told([issue(119, ALARM.title, SAME)], later)).toBeNull();
    // A morning's "the prices on the page are the newest there are" does not stand over an evening's prices that could not be published.
    const morning = pageAlarm(input({ live: serving(OLD_BUILD, NEWEST) }))!;
    expect(await told([issue(119, morning.title, morning.body)])).toBeNull();
    // The check failed, where now publishing has: another kind of failure, under another title.
    const check = pageAlarm(input({ ...failedCheck }))!;
    expect(await told([issue(119, check.title, check.body)])).toBeNull();
    // Yesterday's alarm, word for word (the page still behind, nothing collected since): today it is said again.
    expect(await told([issue(118, "Tracker problem 2026-11-23: the page could not be updated", SAME)])).toBeNull();
    // Both are asked for, the title and the words: either alone is not it.
    expect(await told([issue(119, ALARM.title, SAME.replace("11:01 AM", "11:02 AM"))])).toBeNull();
    expect(await told([issue(119, check.title, SAME)])).toBeNull();
  });

  it("does not take for it: a pull request, the workflow's own last word, an issue with no words or no number, a title that only mentions it", async () => {
    const said: string[] = [];
    const net = web({
      issues: [
        issue(3, ALARM.title, SAME, { pull_request: { url: "x" } }),
        issue(4, FALLBACK_TITLE, SAME),
        issue(5, `Re: ${ALARM.title}`, SAME),
        issue(6, ALARM.title, null),
        issue(7, ALARM.title, ""),
        { title: ALARM.title, body: SAME },
        { number: 8, title: 42, body: SAME },
        { number: "9", title: ALARM.title, body: SAME },
      ],
    });
    expect(await alreadyTold(GITHUB, NOW, ALARM, { fetch: net.fetch, log: (line) => said.push(line) })).toBeNull();
    // That GitHub answered, and what, is in the run's log.
    expect(said).toEqual(["GitHub was asked whether this has been said already today: it has not."]);
  });

  it("takes it not to have been said when GitHub cannot be asked, and says why: an alarm too many is better than none", async () => {
    const reasons: string[] = [];
    const log = (line: string) => reasons.push(line);
    const there = [issue(119, ALARM.title, SAME)];
    expect(await alreadyTold(GITHUB, NOW, ALARM, { fetch: web({ issues: there, issuesStatus: 502 }).fetch, log })).toBeNull();
    expect(await alreadyTold(GITHUB, NOW, ALARM, { fetch: web({ issues: { message: "not a list" } }).fetch, log })).toBeNull();
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await alreadyTold(GITHUB, NOW, ALARM, { fetch: down, log })).toBeNull();
    expect(reasons).toEqual([
      "GitHub could not be asked whether this has been said already today (HTTP 502): it is taken not to have been.",
      "GitHub could not be asked whether this has been said already today (the answer is not a list of issues): it is taken not to have been.",
      "GitHub could not be asked whether this has been said already today (fetch failed): it is taken not to have been.",
    ]);
    // No token, or no repository named: not asked at all.
    const net = web({ issues: there });
    reasons.length = 0;
    expect(await alreadyTold({ ...GITHUB, GH_TOKEN: "" }, NOW, ALARM, { fetch: net.fetch, log })).toBeNull();
    expect(await alreadyTold({ ...GITHUB, GITHUB_REPOSITORY: undefined }, NOW, ALARM, { fetch: net.fetch, log })).toBeNull();
    expect(net.asked).toEqual([]);
    expect(reasons[0]).toBe("GitHub was not asked whether this has been said already today (no token, or no repository named): it is taken not to have been.");
    // With no address given for GitHub, its own.
    const real = web({});
    await alreadyTold({ ...GITHUB, GITHUB_API_URL: "" }, NOW, ALARM, { fetch: real.fetch });
    expect(real.asked[0]).toMatch(/^https:\/\/api\.github\.com\/repos\/example\/tracker\/issues\?/);
  });

  it("gives GitHub ten seconds to answer, and no longer", async () => {
    expect(ASK_TIMEOUT_MS).toBe(10_000);
    /** A GitHub that answers after a while, unless it is told to stop waiting first. */
    const slow = (ms: number) =>
      ((_url: URL | string, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => resolve(new Response(JSON.stringify([issue(119, ALARM.title, SAME)]), { status: 200 })), ms);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(init.signal!.reason);
          });
        })) as typeof fetch;
    const reasons: string[] = [];
    // Given 50 ms, an answer that takes three seconds is not waited for…
    const started = Date.now();
    expect(await alreadyTold(GITHUB, NOW, ALARM, { fetch: slow(3_000), timeoutMs: 50, log: (line) => reasons.push(line) })).toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(/^GitHub could not be asked whether this has been said already today \(.+\): it is taken not to have been\.$/);
    // …and left with its own ten seconds, it is.
    expect(await alreadyTold(GITHUB, NOW, ALARM, { fetch: slow(400) })).toBe(119);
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
    let asked = 0;
    expect(await openIssue(alarm, "/tmp/body.md", "example/tracker", { gh, sleep, already: async () => (asked++, null) })).toBe("https://github.com/example/tracker/issues/121");
    expect(calls).toEqual([["issue", "create", "--title", alarm.title, "--body-file", "/tmp/body.md", "--repo", "example/tracker"]]);
    expect(slept).toEqual([]);
    expect(asked).toBe(0); // nothing failed, so there is nothing to ask about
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
    const tries: string[] = [];
    await expect(openIssue(alarm, "b.md", "example/tracker", { gh: never.gh, sleep: p4.sleep, log: (line) => tries.push(line) })).rejects.toThrow(
      "The issue could not be opened in 3 tries (HTTP 502: Bad Gateway (try 3)).",
    );
    expect(never.calls).toHaveLength(3);
    expect(p4.slept).toEqual([15_000, 45_000]);
    expect(tries).toEqual([1, 2, 3].map((n) => `Opening the issue failed (try ${n} of 3): HTTP 502: Bad Gateway (try ${n})`));
    // Each try is the same call.
    expect(new Set(never.calls.map((call) => call.join(" "))).size).toBe(1);
    // Other pauses, handed in (a rehearsal's), are the ones kept.
    const quick = ghThatFails(99);
    const p5 = pauses();
    await expect(openIssue(alarm, "b.md", "example/tracker", { gh: quick.gh, sleep: p5.sleep, pausesMs: [20, 30] })).rejects.toThrow("The issue could not be opened in 3 tries");
    expect(p5.slept).toEqual([20, 30]);
  });

  it("asks, before it tries again, whether the try that failed had opened the issue after all, and opens no other", async () => {
    /** Whether the issue is there, by the number of the question. */
    const asking = (answers: Array<number | null>) => {
      let asked = 0;
      return { already: async () => answers[asked++] ?? null, asked: () => asked };
    };
    // `gh` fails every time (its answer is lost on the way back). The issue is there by the first question: one call, and no more.
    const lost = ghThatFails(99);
    const p1 = pauses();
    const first = asking([121]);
    const log: string[] = [];
    expect(await openIssue(alarm, "b.md", "example/tracker", { gh: lost.gh, sleep: p1.sleep, log: (line) => log.push(line), already: first.already })).toBe("");
    expect([lost.calls.length, first.asked(), p1.slept]).toEqual([1, 1, [15_000]]);
    expect(log).toEqual([
      "Opening the issue failed (try 1 of 3): HTTP 502: Bad Gateway (try 1)",
      "The issue is there after all (issue 121): the try that seemed to fail had opened it. No other is opened.",
    ]);
    // There only by the second question: two calls. It is asked after the pause, which gives GitHub time to list it.
    const twice = ghThatFails(99);
    const p2 = pauses();
    const second = asking([null, 121]);
    expect(await openIssue(alarm, "b.md", "example/tracker", { gh: twice.gh, sleep: p2.sleep, already: second.already })).toBe("");
    expect([twice.calls.length, second.asked(), p2.slept]).toEqual([2, 2, [15_000, 45_000]]);
    // There only after the third try: no fourth, and it does not give up — the workflow's last step would
    // otherwise say the alert could not be written, beside the alert.
    const thrice = ghThatFails(99);
    const p3 = pauses();
    const third = asking([null, null, 121]);
    const last: string[] = [];
    expect(await openIssue(alarm, "b.md", "example/tracker", { gh: thrice.gh, sleep: p3.sleep, log: (line) => last.push(line), already: third.already })).toBe("");
    expect([thrice.calls.length, third.asked(), p3.slept]).toEqual([3, 3, [15_000, 45_000, 15_000]]);
    expect(last.at(-1)).toBe("The issue is there after all (issue 121): the last try, which seemed to fail, had opened it.");
    // Never there: three calls, asked before the second, before the third and once after it, and then it says it could not.
    const never = ghThatFails(99);
    const none = asking([]);
    await expect(openIssue(alarm, "b.md", "example/tracker", { gh: never.gh, sleep: pauses().sleep, already: none.already })).rejects.toThrow("The issue could not be opened in 3 tries");
    expect([never.calls.length, none.asked()]).toEqual([3, 3]);
    // The question comes after the pause, not before it: GitHub is given that long to list an issue it has just opened.
    const order: string[] = [];
    await expect(
      openIssue(alarm, "b.md", "example/tracker", {
        gh: async () => (order.push("try"), { code: 1, said: "HTTP 502" }),
        sleep: async () => void order.push("pause"),
        already: async () => (order.push("ask"), null),
      }),
    ).rejects.toThrow();
    expect(order).toEqual(["try", "pause", "ask", "try", "pause", "ask", "try", "pause", "ask"]);
  });

  it("refuses when the run does not say which repository it is in, without calling anything", async () => {
    const { gh, calls } = ghThatFails(0);
    await expect(openIssue(alarm, "b.md", "", { gh })).rejects.toThrow("The run did not say which repository it is in (GITHUB_REPOSITORY is empty), so the issue could not be opened.");
    expect(calls).toEqual([]);
  });

  it("runs `gh` itself, takes how it ended for how the try went, and stops one that does not finish", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chiapartment-gh-"));
    try {
      const program = (name: string, script: string): string => {
        const file = join(dir, name);
        writeFileSync(file, `#!/usr/bin/env bash\n${script}\n`);
        chmodSync(file, 0o755);
        return file;
      };
      // What it is handed reaches the program as it was handed; what the program prints comes back.
      const works = program("works", 'printf "%s|" "$@"; echo; echo "https://github.com/example/tracker/issues/121"');
      expect(await ghWithin(10_000, works)(["issue", "create", "--title", "a title: with a colon"])).toEqual({
        code: 0,
        said: "issue|create|--title|a title: with a colon|\nhttps://github.com/example/tracker/issues/121",
      });
      // A `gh` that fails has failed, with its own status and its own words. (The three tries, and the workflow's last step, rest on this.)
      const fails = program("fails", 'echo "HTTP 502: Bad Gateway" >&2; exit 3');
      expect(await ghWithin(10_000, fails)(["issue", "create"])).toEqual({ code: 3, said: "HTTP 502: Bad Gateway" });
      // One that hangs is stopped, and counts as a try that failed…
      const hangs = program("hangs", 'echo $$ > "$0.pid"\nexec sleep 10');
      const started = Date.now();
      expect(await ghWithin(300, hangs)(["issue", "create"])).toEqual({ code: 1, said: "gh had not finished after 0.3 s and was stopped" });
      expect(Date.now() - started).toBeLessThan(5_000);
      // …stopped, not only left behind: a `gh` still running could open the issue after another try has, and would hold the step open.
      const pid = Number(readFileSync(`${hangs}.pid`, "utf8"));
      const running = (): boolean => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      for (let i = 0; i < 60 && running(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
      expect(pid).toBeGreaterThan(1);
      expect(running()).toBe(false);
      // …also when something it started holds on to its output.
      const lingers = program("lingers", "sleep 10 &\nwait");
      const again = Date.now();
      expect(await ghWithin(300, lingers)(["issue", "create"])).toEqual({ code: 1, said: "gh had not finished after 0.3 s and was stopped" });
      expect(Date.now() - again).toBeLessThan(5_000);
      // A program that is not there is a try that failed, not a crash, and the log gets Node's reason for it.
      const missing = await ghWithin(10_000, join(dir, "no-such-program"))(["issue", "create"]);
      expect(missing.code).toBe(1);
      expect(missing.said).toContain("ENOENT");
      // One that fails without a word has said nothing: its status is all there is (and its command line stays out of the log).
      const mute = program("mute", "exit 7");
      expect(await ghWithin(10_000, mute)(["issue", "create", "--title", "a title"])).toEqual({ code: 7, said: "" });
      // The real one is given a minute.
      expect(GH_TIMEOUT_MS).toBe(60_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
  async function run(t: ReturnType<typeof tree>, env: Record<string, string | undefined>, net: ReturnType<typeof web>, opts: { looks?: number; ghFails?: number; pausesMs?: number[] } = {}) {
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
        ...(opts.pausesMs !== undefined ? { pausesMs: opts.pausesMs } : {}),
      });
    } catch (error) {
      outcome = `threw: ${error instanceof Error ? error.message : String(error)}`;
    }
    return { outcome, log, slept, opened };
  }
  /** What the run is held to when nothing else is handed in: the watch the job keeps, and its tries. */
  const HELD = "Up to 10 looks at the page, 30 s apart, 20 s for each; then up to 3 tries at opening the issue, 60 s for each, after pauses of 15 s and 45 s.";
  const OLD_COPY = `a copy built at ${OLD_BUILD}, from the snapshot of ${OLD_SNAPSHOT}`;
  const NOT_REACHED = "the page could not be reached (fetch failed: getaddrinfo ENOTFOUND example.github.io).";

  it("watches the page for five minutes before it speaks, and then opens one issue; the run's log has every look", async () => {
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
    // The log: what the run is held to, every look as it was found (the last too), and what came of it.
    expect(ran.log.slice(0, 4)).toEqual([
      HELD,
      `The page has caught up when it serves this run's copy (built at ${BUILT_AT}) or a later one, with the newest snapshot on the branch (${NEWEST}).`,
      `Look 1 of 10: the page serves ${OLD_COPY}.`,
      "It has not caught up; looking again in 30 s, in case a deployment is on its way.",
    ]);
    expect(ran.log.slice(-4)).toEqual([
      `Look 10 of 10: the page serves ${OLD_COPY}.`,
      "GitHub was asked whether this has been said already today: it has not.",
      "Alarm: Tracker problem 2026-11-24: the page could not be updated",
      "https://github.com/example/tracker/issues/121",
    ]);
    expect(ran.log).toHaveLength(2 + 10 + 9 + 3);
  });

  it("says what the last look showed, not an earlier one; and what Node said about a look stays in the run's log", async () => {
    // The first look cannot reach the page; the two after it read an older copy. The issue goes by the last.
    const t = tree([OLD_SNAPSHOT, NEWEST]);
    const ran = await run(t, ENV, web({ site: [UNREACHABLE, behind, behind] }), { looks: 3 });
    expect(ran.outcome).toBe("raised");
    const body = readFileSync(t.body, "utf8");
    expect(body).toContain("- **On the page now:** prices collected Nov 23, 11:01 AM, Chicago time.\n");
    expect(body).not.toContain("not known");
    expect(ran.log[2]).toBe(`Look 1 of 3: ${NOT_REACHED}`);
    expect(ran.log).toContain(`Look 3 of 3: the page serves ${OLD_COPY}.`);
    // The other way round: it is the last look that cannot reach it. The issue says so in plain words; the reason is in the log, for the last look too.
    const t2 = tree([OLD_SNAPSHOT, NEWEST]);
    const lost = await run(t2, ENV, web({ site: [behind, behind, UNREACHABLE] }), { looks: 3 });
    expect(lost.outcome).toBe("raised");
    const words = readFileSync(t2.body, "utf8");
    expect(words).toContain("- **On the page now:** not known. Looked at just now, the page could not be reached.\n");
    expect(words).not.toContain("ENOTFOUND");
    expect(lost.log).toContain(`Look 3 of 3: ${NOT_REACHED}`);
    // A single look is in the log all the same.
    const once = await run(tree([NEWEST]), ENV, web({ site: UNREACHABLE }), { looks: 1 });
    expect(once.log[2]).toBe(`Look 1 of 1: ${NOT_REACHED}`);
    expect(once.log[0]).toBe("Up to 1 look at the page, 30 s apart, 20 s for each; then up to 3 tries at opening the issue, 60 s for each, after pauses of 15 s and 45 s.");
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
    expect(ran.log.slice(-2)).toEqual([`Look 3 of 10: the page serves a copy built at ${BUILT_AT}, from the snapshot of ${NEWEST}.`, "No alarm: the page has caught up (look 3)."]);
    // GitHub is not asked about earlier alarms when there is none to raise.
    expect(net.questions()).toEqual([]);
    // Caught up at the first look: no waiting at all.
    const atOnce = await run(tree([NEWEST]), ENV, web({ site: current }));
    expect([atOnce.outcome, atOnce.slept]).toEqual(["caught-up", []]);
  });

  it("watches as long after a run that failed before it built its copy, held to the moment the alarm began", async () => {
    // Such a run never said when its copy was built. A copy built before the alarm began is not a later deployment's…
    const t = tree([OLD_SNAPSHOT, NEWEST]);
    const net = web({ site: current }); // built at 23:31:50; the alarm begins at 23:33:00
    const ran = await run(t, { ...ENV, BUILT_AT: "" }, net);
    expect(ran.outcome).toBe("raised");
    expect(net.lookedAt()).toHaveLength(10);
    expect(ran.slept).toHaveLength(9);
    expect(ran.log[1]).toBe(
      `The page has caught up when it serves a copy built after this alarm began to watch (2026-11-24T23:33:00.000Z): the run failed before it had built its own, with the newest snapshot on the branch (${NEWEST}).`,
    );
    // …and since the page shows the newest prices, the alarm does not say otherwise.
    expect(readFileSync(t.title, "utf8")).toBe("Tracker problem 2026-11-24: a newer copy of the page could not be published");
    // A deployment that lands while it watches, built after it began and with the newest snapshot: no alarm.
    const after = "2026-11-24T23:34:10.000Z";
    const landed = await run(tree([OLD_SNAPSHOT, NEWEST]), { ...ENV, BUILT_AT: "" }, web({ site: [behind, serving(after, NEWEST)] }));
    expect([landed.outcome, landed.slept, landed.opened]).toEqual(["caught-up", [30_000], []]);
    // Built at the very moment it began is late enough; a moment before is not.
    expect((await run(tree([NEWEST]), { ...ENV, BUILT_AT: "" }, web({ site: serving("2026-11-24T23:33:00.000Z", NEWEST) }))).outcome).toBe("caught-up");
    expect((await run(tree([NEWEST]), { ...ENV, BUILT_AT: "" }, web({ site: serving("2026-11-24T23:32:59.999Z", NEWEST) }), { looks: 2 })).outcome).toBe("raised");
    // One built after it began that lacks the newest snapshot is not enough.
    expect((await run(tree([OLD_SNAPSHOT, NEWEST]), { ...ENV, BUILT_AT: "" }, web({ site: serving(after, OLD_SNAPSHOT) }), { looks: 2 })).outcome).toBe("raised");
    // A build time that is no time is no build time.
    expect((await run(tree([OLD_SNAPSHOT, NEWEST]), { ...ENV, BUILT_AT: "soon" }, web({ site: [behind, serving(after, NEWEST)] }))).outcome).toBe("caught-up");
    expect((await run(tree([OLD_SNAPSHOT, NEWEST]), { ...ENV, BUILT_AT: "soon" }, web({ site: current }), { looks: 2 })).outcome).toBe("raised");
  });

  it("does not say the same thing a second time, and does say another", async () => {
    const t = tree([OLD_SNAPSHOT, NEWEST]);
    const env = { ...ENV, PUBLISH: "success", VERIFY: "failure" };
    // What this run would say, as another run said it a moment ago.
    const same = pageAlarm(input({ ...failedCheck, runUrl: OTHER_RUN }))!;
    const net = web({ site: behind, issues: [{ number: 119, title: same.title, body: same.body }] });
    const ran = await run(t, env, net, { looks: 2 });
    expect(ran.outcome).toBe("already-told");
    expect(ran.opened).toEqual([]);
    expect(existsSync(t.title) || existsSync(t.body)).toBe(false);
    expect(ran.log.at(-1)).toBe("No second alarm: the same has been said already today (issue 119).");
    // It is asked after the page has been watched, not before: a page that catches up needs no question.
    expect(net.asked.map((a) => (a.includes("/issues?") ? "issues" : "page"))).toEqual(["page", "page", "issues"]);
    // Something else was said today (publishing failed, and the page showed the newest prices then): this is said too.
    const morning = pageAlarm(input({ live: serving(OLD_BUILD, NEWEST) }))!;
    const other = await run(t, env, web({ site: behind, issues: [{ number: 118, title: morning.title, body: morning.body }] }), { looks: 2 });
    expect(other.outcome).toBe("raised");
    expect(other.opened).toHaveLength(1);
    expect(readFileSync(t.title, "utf8")).toBe("Tracker problem 2026-11-24: the page is not showing the newest prices");
    // GitHub cannot be asked: the alarm is raised, and the run's log says why it did not know.
    const unasked = await run(t, env, web({ site: behind, issues: [{ number: 119, title: same.title, body: same.body }], issuesStatus: 502 }), { looks: 1 });
    expect(unasked.outcome).toBe("raised");
    expect(unasked.log).toContain("GitHub could not be asked whether this has been said already today (HTTP 502): it is taken not to have been.");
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
    // The pauses before the second and the third try, and one more before the last look for the issue.
    expect(none.slept).toEqual([15_000, 45_000, 15_000]);
    // The words are in the folder all the same, for whoever reads the run.
    expect(readFileSync(t.title, "utf8")).toBe("Tracker problem 2026-11-24: the page could not be updated");
    // Other pauses, handed in (a rehearsal's), are kept, and said at the start.
    const quick = await run(t, ENV, web({ site: behind }), { looks: 1, ghFails: 9, pausesMs: [20, 30] });
    expect(quick.slept).toEqual([20, 30, 20]);
    expect(quick.log[0]).toBe("Up to 1 look at the page, 30 s apart, 20 s for each; then up to 3 tries at opening the issue, 60 s for each, after pauses of 0.02 s and 0.03 s.");
  });

  it("asks again before a second try, and opens no second issue when the first try had opened it after all", async () => {
    const t = tree([OLD_SNAPSHOT, NEWEST]);
    const alarm = pageAlarm(input())!; // what this run says
    // The first question finds nothing; `gh` fails (its answer lost on the way back); by the second question the issue is there.
    const net = web({ site: behind, issues: (question: number) => (question === 1 ? [] : [{ number: 121, title: alarm.title, body: alarm.body }]) });
    const ran = await run(t, ENV, net, { looks: 1, ghFails: 9 });
    expect(ran.outcome).toBe("raised");
    expect(ran.opened).toHaveLength(1);
    expect(net.questions()).toHaveLength(2);
    expect(ran.slept).toEqual([15_000]);
    expect(ran.log.slice(-2)).toEqual(["Opening the issue failed (try 1 of 3): HTTP 502", "The issue is there after all (issue 121): the try that seemed to fail had opened it. No other is opened."]);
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
      expect(ran.log, why).toEqual([]);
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

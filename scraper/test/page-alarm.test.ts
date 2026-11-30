import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DASHBOARD_URL } from "../src/alerts";
import { caughtUp, chicagoMoment, pageAlarm, runPageAlarm, type PageAlarmInput, type Seen } from "../src/page-alarm";

/**
 * The alarm for a page that is behind. (24 Nov 2026: two runs in a row could
 * not publish, the page stayed two snapshots behind for a day, and nothing
 * told the owner.)
 */
const BUILT_AT = "2026-11-24T23:31:50.000Z"; // this run's copy
const OLD_BUILD = "2026-11-23T17:48:34.027Z"; // the copy the page went on serving
const NEWEST = "2026-11-24T23:29:46Z"; // the newest snapshot on the branch: 5:29 PM in Chicago
const OLD_SNAPSHOT = "2026-11-23T17:01:39Z"; // what the page shows: 11:01 AM in Chicago
const RUN = "https://github.com/example/tracker/actions/runs/45510402909";
const SITE = "https://example.github.io/tracker/";
const NOW = new Date("2026-11-24T23:33:00Z"); // 24 Nov in Chicago

const serving = (builtAt: string, latestSnapshot: string | null): Seen => ({ copy: { builtAt, latestSnapshot } });
const behind = serving(OLD_BUILD, OLD_SNAPSHOT);

/** A run whose publishing failed, with the page still on the old copy; `over` changes what a test is about. */
const input = (over: Partial<PageAlarmInput> = {}): PageAlarmInput => ({
  publish: "failure",
  verify: "skipped",
  found: "",
  builtAt: BUILT_AT,
  newestSnapshot: NEWEST,
  live: behind,
  runUrl: RUN,
  siteUrl: SITE,
  now: NOW,
  ...over,
});

describe("what the alarm says", () => {
  it("says, for a run that could not publish: what happened, what the page shows, that nothing is lost, and what happens next", () => {
    expect(pageAlarm(input())).toEqual({
      title: "Page alert 2026-11-24: the page could not be updated",
      body: [
        "**The apartment page may be behind.** This run could not build and publish the page.",
        "",
        "- **On the page now:** prices collected Nov 23, 11:01 AM, Chicago time.",
        "- **Newest prices collected:** Nov 24, 5:29 PM, Chicago time. They are saved in the tracker's history: nothing is lost.",
        "- **What happens next:** the next refresh publishes everything collected so far. There is nothing you need to do. If this alert comes again after the next refresh, the tracker needs a look.",
        "",
        `[What went wrong, step by step](${RUN}) · [Open the dashboard](${SITE})`,
        "",
      ].join("\n"),
    });
  });

  it("says which of the three things the check found, and no more than it found", () => {
    const failedCheck = (found: string) => pageAlarm(input({ publish: "success", verify: "failure", found }))!;
    const said = (found: string): [string, string] => {
      const alarm = failedCheck(found);
      return [alarm.title, alarm.body.split("\n")[0]!];
    };
    expect(said("older")).toEqual([
      "Page alert 2026-11-24: the page is not showing the newest prices",
      "**The apartment page may be behind.** The page was published, but it was still serving an older copy when the run stopped looking.",
    ]);
    expect(said("lacks-newest")).toEqual([
      "Page alert 2026-11-24: the page is not showing the newest prices",
      "**The apartment page may be behind.** The page was published, but it does not show the newest prices that were collected.",
    ]);
    expect(said("unread")).toEqual([
      "Page alert 2026-11-24: the page could not be checked",
      "**The apartment page may be behind.** The page was published, but it could not be read afterwards, so what it shows is not known.",
    ]);
    // A check that failed without saying what it found (it stopped before it looked): nothing is made up for it.
    for (const untold of ["", "newer", "OLDER", "older "]) {
      expect(said(untold), JSON.stringify(untold)).toEqual([
        "Page alert 2026-11-24: the page could not be checked",
        "**The apartment page may be behind.** The page was published, but the check that looks at it afterwards failed.",
      ]);
    }
    // Publishing failed: that is what is said, whatever the (skipped) check is reported to have found.
    expect(pageAlarm(input({ found: "older" }))!.title).toBe("Page alert 2026-11-24: the page could not be updated");
  });

  it("says so when the page cannot be read, in words safe to put in an issue", () => {
    const unread = pageAlarm(input({ live: { seen: "answered HTTP 503 for its data" } }))!;
    expect(unread.body).toContain("- **On the page now:** not known. Looked at just now, the page answered HTTP 503 for its data.\n");
    // Whatever a failed request said goes in as text, never as markup.
    const odd = pageAlarm(input({ live: { seen: "could not be reached (fetch failed: <b>*x*</b> [a](b)\n# c)" } }))!;
    expect(odd.body).toContain("the page could not be reached (fetch failed: \\<b\\>\\*x\\*\\</b\\> \\[a\\](b) \\# c).\n");
    expect(odd.body.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(3);
  });

  it("leaves out what it does not know: no prices on the page yet, no snapshot on the branch", () => {
    const empty = pageAlarm(input({ live: serving(OLD_BUILD, null), newestSnapshot: null }))!;
    expect(empty.body.split("\n").filter((line) => line.startsWith("- "))).toEqual([
      "- **On the page now:** a copy with no prices in it yet.",
      "- **What happens next:** the next refresh publishes everything collected so far. There is nothing you need to do. If this alert comes again after the next refresh, the tracker needs a look.",
    ]);
  });

  it("dates the alert by the day in Chicago, and writes its times as Chicago's clock shows them", () => {
    // 02:00 UTC on the 25th is still the evening of the 24th in Chicago.
    expect(pageAlarm(input({ now: new Date("2026-11-25T02:00:00Z") }))!.title).toMatch(/^Page alert 2026-11-24: /);
    expect(pageAlarm(input({ now: new Date("2026-11-25T06:00:00Z") }))!.title).toMatch(/^Page alert 2026-11-25: /);
    expect(chicagoMoment("2026-11-24T23:29:46Z")).toBe("Nov 24, 5:29 PM");
    // In summer Chicago is five hours behind, not six.
    expect(chicagoMoment("2026-07-04T13:05:00Z")).toBe("Jul 4, 8:05 AM");
    expect(chicagoMoment(new Date("2026-11-25T05:59:59Z"))).toBe("Nov 24, 11:59 PM");
  });

  it("links to the run and the dashboard, and to nothing that is not a web address", () => {
    const links = (over: Partial<PageAlarmInput>): string => pageAlarm(input(over))!.body.trimEnd().split("\n").pop()!;
    expect(links({})).toBe(`[What went wrong, step by step](${RUN}) · [Open the dashboard](${SITE})`);
    // No address for the run: no link to it. No address for the site: the dashboard's own.
    expect(links({ runUrl: "" })).toBe(`[Open the dashboard](${SITE})`);
    expect(links({ runUrl: "javascript:alert(1)", siteUrl: "" })).toBe(`[Open the dashboard](${DASHBOARD_URL})`);
    expect(links({ siteUrl: "not an address" })).toBe(`[What went wrong, step by step](${RUN}) · [Open the dashboard](${DASHBOARD_URL})`);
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
  const current = serving(BUILT_AT, NEWEST);

  it("stays silent once the page serves this run's copy, or a later one, with the newest snapshot", () => {
    expect(pageAlarm(input({ publish: "success", verify: "failure", found: "older", live: current }))).toBeNull();
    expect(pageAlarm(input({ publish: "success", verify: "failure", found: "unread", live: serving("2026-11-25T02:03:20.927Z", "2026-11-25T02:02:23Z") }))).toBeNull();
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
    not({ builtAt: "soon" }, "a build time that is not a time");
    not({ live: serving("yesterday", NEWEST) }, "a page whose build time is not a time");
    not({ newestSnapshot: "the latest" }, "a snapshot time that is not a time");
    // Each of these is an alarm, not a silence.
    expect(pageAlarm(input({ builtAt: "", live: current }))).not.toBeNull();
    expect(pageAlarm(input({ publish: "success", verify: "failure", found: "lacks-newest", live: serving(BUILT_AT, OLD_SNAPSHOT) }))).not.toBeNull();
  });
});

describe("the command the workflow runs", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  /** A project with these snapshots on its branch, and a folder for what the command writes. */
  const tree = (snapshots: string[]): { root: string; out: string } => {
    const root = mkdtempSync(join(tmpdir(), "chiapartment-alarm-"));
    dirs.push(root);
    mkdirSync(join(root, "data", "snapshots"), { recursive: true });
    mkdirSync(join(root, "out"));
    for (const timestamp of snapshots) {
      writeFileSync(join(root, "data", "snapshots", `${timestamp.replace(/:/g, "-")}.json`), JSON.stringify({ schemaVersion: 1, timestamp, buildings: [] }));
    }
    return { root, out: join(root, "out") };
  };
  /** A site that serves this copy, and writes down what it was asked for. */
  const site = (generated: string, latestSnapshot: string) => {
    const asked: string[] = [];
    const doFetch = (async (url: URL | string) => {
      asked.push(String(url));
      return new Response(JSON.stringify({ health: { generated, latestSnapshot } }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    return { asked, fetch: doFetch };
  };
  const ENV = { PUBLISH: "failure", VERIFY: "skipped", FOUND: "", BUILT_AT, SITE_URL: SITE, RUN_URL: RUN };

  it("looks at the page once, reads the newest snapshot from the branch, and writes the title and the body", async () => {
    const { root, out } = tree([OLD_SNAPSHOT, NEWEST]);
    const page = site(OLD_BUILD, OLD_SNAPSHOT);
    const log: string[] = [];
    expect(await runPageAlarm(root, out, ENV, { fetch: page.fetch, now: NOW, log: (line) => log.push(line) })).toBe(true);
    expect(page.asked).toHaveLength(1);
    expect(page.asked[0]).toMatch(/^https:\/\/example\.github\.io\/tracker\/data\/config\.json\?checked=\d+-once$/);
    expect(readFileSync(join(out, "page-alarm-title.txt"), "utf8")).toBe("Page alert 2026-11-24: the page could not be updated");
    const body = readFileSync(join(out, "page-alarm-body.md"), "utf8");
    expect(body).toContain("- **On the page now:** prices collected Nov 23, 11:01 AM, Chicago time.\n");
    expect(body).toContain("- **Newest prices collected:** Nov 24, 5:29 PM, Chicago time.");
    expect(log).toEqual(["Alarm: Page alert 2026-11-24: the page could not be updated"]);
  });

  it("writes nothing, and says why, when the page has caught up", async () => {
    const { root, out } = tree([OLD_SNAPSHOT, NEWEST]);
    const log: string[] = [];
    const env = { ...ENV, PUBLISH: "success", VERIFY: "failure", FOUND: "older" };
    expect(await runPageAlarm(root, out, env, { fetch: site(BUILT_AT, NEWEST).fetch, now: NOW, log: (line) => log.push(line) })).toBe(false);
    expect(existsSync(join(out, "page-alarm-title.txt"))).toBe(false);
    expect(existsSync(join(out, "page-alarm-body.md"))).toBe(false);
    expect(log).toEqual(["No alarm: the page has caught up since. It serves this run's copy or a later one, with the newest snapshot on the branch."]);
  });

  it("looks at the dashboard's own address when the run has none to give", async () => {
    const { root, out } = tree([NEWEST]);
    for (const given of [undefined, "", "   ", "not an address"]) {
      const page = site(OLD_BUILD, OLD_SNAPSHOT);
      await runPageAlarm(root, out, { ...ENV, SITE_URL: given }, { fetch: page.fetch, now: NOW, log: () => {} });
      expect(page.asked[0], JSON.stringify(given)).toMatch(/^https:\/\/rooneydude\.github\.io\/chiapartment\/data\/config\.json\?checked=/);
      expect(readFileSync(join(out, "page-alarm-body.md"), "utf8")).toContain(`[Open the dashboard](${DASHBOARD_URL})`);
    }
  });

  it("does not wait for a page that says nothing", async () => {
    const { root, out } = tree([NEWEST]);
    const silent = ((_url: URL | string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error));
      })) as typeof fetch;
    const started = Date.now();
    expect(await runPageAlarm(root, out, ENV, { fetch: silent, timeoutMs: 60, now: NOW, log: () => {} })).toBe(true);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(readFileSync(join(out, "page-alarm-body.md"), "utf8")).toContain("- **On the page now:** not known. Looked at just now, the page did not answer within 0.06 s.\n");
  });

  it("refuses a hand-over that does not say how a job ended, by name", async () => {
    const { root, out } = tree([NEWEST]);
    const never = (() => {
      throw new Error("the page must not be looked at");
    }) as unknown as typeof fetch;
    const results = "success, failure, cancelled, skipped";
    await expect(runPageAlarm(root, out, { ...ENV, PUBLISH: "" }, { fetch: never })).rejects.toThrow(`PUBLISH should say how a job ended (${results}); it says "".`);
    await expect(runPageAlarm(root, out, { ...ENV, PUBLISH: undefined }, { fetch: never })).rejects.toThrow(`PUBLISH should say how a job ended (${results}); it says "".`);
    await expect(runPageAlarm(root, out, { ...ENV, VERIFY: "failed" }, { fetch: never })).rejects.toThrow(`VERIFY should say how a job ended (${results}); it says "failed".`);
    // Asked after a run in which nothing failed, it refuses before it looks at anything.
    await expect(runPageAlarm(root, out, { ...ENV, PUBLISH: "success", VERIFY: "success" }, { fetch: never })).rejects.toThrow(
      "Neither job failed (publishing: success; the check: success), so there is nothing to raise an alarm about.",
    );
    await expect(runPageAlarm(root, out, { ...ENV, PUBLISH: "cancelled", VERIFY: "skipped" }, { fetch: never })).rejects.toThrow("Neither job failed (publishing: cancelled; the check: skipped)");
    expect(existsSync(join(out, "page-alarm-body.md"))).toBe(false);
  });
});

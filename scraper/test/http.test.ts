import { hasSubscribers } from "node:diagnostics_channel";
import { createServer, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { httpFetch, plainFetch, PROGRAM_TOKEN, PROGRAM_USER_AGENT } from "../src/http";

/**
 * A stand-in site: /moved redirects into /api/, /answers/<status> answers
 * with that status, /hangs-up drops the connection without a word, and
 * anything else answers with the path asked for.
 */
let server: Server;
let base = "";
const asked: string[] = [];
/** The header lines of each request, in step with `asked`: name (in small letters) and value, as they came over the wire. */
const sent: [string, string][][] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    asked.push(req.url ?? "");
    const lines: [string, string][] = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push([req.rawHeaders[i]!.toLowerCase(), req.rawHeaders[i + 1]!]);
    sent.push(lines);
    if (req.url === "/moved") return void res.writeHead(302, { location: "/api/trpc/units.list" }).end();
    const status = /^\/answers\/(\d{3})$/.exec(req.url ?? "");
    if (status) return void res.writeHead(Number(status[1]), { "content-type": "text/plain" }).end(`HTTP ${status[1]}`);
    if (req.url === "/hangs-up") return void req.socket.destroy();
    res.writeHead(200, { "content-type": "text/plain" }).end(`page ${req.url}`);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((done) => {
    server.close(() => done());
    server.closeAllConnections();
  });
});

/** Forget what was asked so far. */
const quiet = (): void => {
  asked.length = 0;
  sent.length = 0;
};
/** Every value the last request gave for a header: one line each, so a header sent twice shows as two. */
const heard = (name: string): string[] => (sent[sent.length - 1] ?? []).filter(([n]) => n === name).map(([, value]) => value);
/** Long enough for a request that should not be made to show up, had it been. */
const aMoment = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50));

describe("httpFetch and redirects", () => {
  it("follows a redirect unless asked not to", async () => {
    asked.length = 0;
    const res = await httpFetch(`${base}/moved`);
    expect([res.status, await res.text()]).toEqual([200, "page /api/trpc/units.list"]);
    expect(asked).toEqual(["/moved", "/api/trpc/units.list"]);
  });

  it("asked for 'manual', hands back the redirect and never asks where it points", async () => {
    asked.length = 0;
    const res = await httpFetch(`${base}/moved`, { redirect: "manual" });
    expect([res.status, res.headers.get("location")]).toEqual([302, "/api/trpc/units.list"]);
    expect(asked).toEqual(["/moved"]);
  });
});

describe("plainFetch: the client of a reader that says it is a program and asks once", () => {
  const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
  /** A name a browser gives itself, or its engine. */
  const NAMES_A_BROWSER = /mozilla|chrome|chromium|safari|firefox|gecko|webkit|opera|msie|trident|edge/i;

  it("says who is asking: the tracker's own User-Agent, which names no browser and nobody", async () => {
    quiet();
    const res = await plainFetch(`${base}/chicago-il/1250-lasalle`);
    expect([res.status, await res.text()]).toEqual([200, "page /chicago-il/1250-lasalle"]);
    expect(asked).toEqual(["/chicago-il/1250-lasalle"]);
    expect(heard("user-agent")).toEqual([PROGRAM_USER_AGENT]);
    expect(heard("accept")).toEqual(["text/html,text/plain;q=0.9,*/*;q=0.5"]);
    expect(PROGRAM_USER_AGENT).toBe("apartment-price-tracker/1.0 (a personal program, not a browser; reads one listing page a day)");
    expect(PROGRAM_USER_AGENT).not.toMatch(/Mozilla|Chrome/i);
    expect(PROGRAM_USER_AGENT).not.toMatch(NAMES_A_BROWSER);
    // It starts with the name robots.txt rules are matched against, and gives no address to write to: that is deliberate.
    expect(PROGRAM_USER_AGENT.startsWith(`${PROGRAM_TOKEN}/`)).toBe(true);
    expect(PROGRAM_USER_AGENT).not.toMatch(/@|https?:|www\./i);
  });

  it("sends nothing else that names a browser: what Node adds on its own is recorded here", async () => {
    quiet();
    await (await plainFetch(`${base}/robots.txt`)).text();
    const lines = sent[0]!;
    // Heard on Node 22.23 (25 Dec 2026), besides the two headers above: host, connection: keep-alive,
    // accept-language: *, sec-fetch-mode: cors, accept-encoding: gzip, deflate. They are Node's fetch's own,
    // sent with every request it makes, and another Node may send others: so they are not pinned, only held
    // to naming no browser.
    expect(lines.map(([name]) => name)).toEqual(expect.arrayContaining(["host", "user-agent", "accept"]));
    for (const [name, value] of lines) expect(`${name}: ${value}`).not.toMatch(NAMES_A_BROWSER);
    // One line for each header: nothing is said twice in two spellings.
    expect(new Set(lines.map(([name]) => name)).size).toBe(lines.length);
  });

  it("sends a caller's own headers too, but no caller's User-Agent in place of its own, however it is handed over", async () => {
    const ways: [string, () => Promise<Response>][] = [
      ["a plain object", () => plainFetch(`${base}/page`, { headers: { "User-Agent": BROWSER, "X-Asked-By": "a test" } })],
      ["small letters", () => plainFetch(`${base}/page`, { headers: { "user-agent": BROWSER, "x-asked-by": "a test" } })],
      ["capitals", () => plainFetch(`${base}/page`, { headers: { "USER-AGENT": BROWSER, "X-ASKED-BY": "a test" } })],
      ["Headers", () => plainFetch(`${base}/page`, { headers: new Headers({ "User-Agent": BROWSER, "X-Asked-By": "a test" }) })],
      [
        "pairs, twice over",
        () =>
          plainFetch(`${base}/page`, {
            headers: [
              ["User-Agent", BROWSER],
              ["user-agent", "Chrome/126.0.0.0"],
              ["X-Asked-By", "a test"],
            ],
          }),
      ],
      ["a Request's own headers", () => plainFetch(new Request(`${base}/page`, { headers: { "User-Agent": BROWSER, "X-Asked-By": "a test" } }))],
      ["a URL", () => plainFetch(new URL(`${base}/page`), { headers: { "User-Agent": BROWSER, "X-Asked-By": "a test" } })],
    ];
    for (const [way, ask] of ways) {
      quiet();
      const res = await ask();
      expect([res.status, await res.text(), asked], way).toEqual([200, "page /page", ["/page"]]);
      expect(heard("user-agent"), way).toEqual([PROGRAM_USER_AGENT]);
      expect(heard("x-asked-by"), way).toEqual(["a test"]);
      for (const [name, value] of sent[0]!) expect(`${name}: ${value}`, way).not.toMatch(NAMES_A_BROWSER);
    }
    // What kind of answer it wants is the caller's to say.
    quiet();
    await (await plainFetch(`${base}/page`, { headers: { accept: "text/plain" } })).text();
    expect(heard("accept")).toEqual(["text/plain"]);
    expect(heard("user-agent")).toEqual([PROGRAM_USER_AGENT]);
  });

  it("asks once, whatever the answer: a 503 and a 429 are handed back, not tried again", async () => {
    const statuses = [503, 429, 500, 502, 401, 403];
    quiet();
    for (const status of statuses) {
      const res = await plainFetch(`${base}/answers/${status}`);
      expect([res.status, await res.text()], String(status)).toEqual([status, `HTTP ${status}`]);
    }
    // A 407 is a failure to Node's fetch and not an answer: asked for once all the same.
    await plainFetch(`${base}/answers/407`).then(
      (res) => res.text(),
      () => "failed",
    );
    await aMoment();
    expect(asked).toEqual([...statuses, 407].map((status) => `/answers/${status}`));
  });

  it("asks once when the connection drops: the failure is the caller's to hear, and nothing is tried again", async () => {
    quiet();
    await expect(plainFetch(`${base}/hangs-up`)).rejects.toThrow("fetch failed");
    await aMoment();
    expect(asked).toEqual(["/hangs-up"]);
  });

  it("asks once when the connection that drops is one it had kept open, where many a client tries again over a new one", async () => {
    // A site of its own, so that the second request can only go over the connection the first left open:
    // the order a reader asks in, robots.txt and then the page.
    const calls: [string, Socket][] = [];
    const site = createServer((req, res) => {
      calls.push([req.url ?? "", req.socket]);
      if (req.url === "/robots.txt") return void res.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nDisallow:\n");
      req.socket.destroy();
    });
    await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", () => resolve()));
    try {
      const at = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
      expect(await (await plainFetch(`${at}/robots.txt`)).text()).toBe("User-agent: *\nDisallow:\n");
      // Node's fetch takes a connection up again a turn of the event loop after the answer over it has ended, not before.
      await aMoment();
      await expect(plainFetch(`${at}/chicago-il/1250-lasalle`)).rejects.toThrow("fetch failed");
      await aMoment();
      expect(calls.map(([path]) => path)).toEqual(["/robots.txt", "/chicago-il/1250-lasalle"]);
      expect(calls[1]![1] === calls[0]![1], "the page was asked for over the connection robots.txt came over").toBe(true);
    } finally {
      await new Promise<void>((done) => {
        site.close(() => done());
        site.closeAllConnections();
      });
    }
  });

  it("asks once on HTTP 421 too, where Node's own fetch would ask again over a new connection", async () => {
    quiet();
    await expect(plainFetch(`${base}/answers/421`)).rejects.toThrow(`HTTP 421 (Misdirected Request) while asking for ${base}/answers/421: not asked again`);
    await aMoment();
    expect(asked).toEqual(["/answers/421"]);
    // It listens for that answer only while it asks: nothing is left listening, after a call that failed or one that did not.
    expect(hasSubscribers("undici:request:headers")).toBe(false);
    quiet();
    expect(await (await plainFetch(`${base}/page`)).text()).toBe("page /page");
    expect(asked).toEqual(["/page"]);
    expect(hasSubscribers("undici:request:headers")).toBe(false);
  });

  it("hands back a redirect and does not ask where it points, unless the caller asks it to", async () => {
    quiet();
    const res = await plainFetch(`${base}/moved`);
    expect([res.status, res.headers.get("location")]).toEqual([302, "/api/trpc/units.list"]);
    await aMoment();
    expect(asked).toEqual(["/moved"]);
    quiet();
    const followed = await plainFetch(`${base}/moved`, { redirect: "follow" });
    expect([followed.status, await followed.text()]).toEqual([200, "page /api/trpc/units.list"]);
    expect(asked).toEqual(["/moved", "/api/trpc/units.list"]);
    // Where it is led, it says the same of itself.
    expect(sent.map((lines) => lines.filter(([name]) => name === "user-agent").map(([, value]) => value))).toEqual([[PROGRAM_USER_AGENT], [PROGRAM_USER_AGENT]]);
  });

  it("waits no longer for an answer than the 30 seconds httpFetch allows", async () => {
    // Not waited out: the timer it asks for is handed over as one that has already run out.
    const timer = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort(new Error("ran out")));
    try {
      quiet();
      await expect(plainFetch(`${base}/page`)).rejects.toThrow("ran out");
      expect(timer.mock.calls).toEqual([[30_000]]);
      await aMoment();
      expect(asked).toEqual([]);
    } finally {
      timer.mockRestore();
    }
  });

  it("does not ask at all for a caller that has already called it off", async () => {
    quiet();
    const off = AbortSignal.abort(new Error("called off"));
    await expect(plainFetch(`${base}/page`, { signal: off })).rejects.toThrow("called off");
    // Called off through a Request's own signal, the same.
    await expect(plainFetch(new Request(`${base}/page`, { signal: off }))).rejects.toThrow("called off");
    await aMoment();
    expect(asked).toEqual([]);
  });
});

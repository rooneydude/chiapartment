import { channel, hasSubscribers } from "node:diagnostics_channel";
import { createServer, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { httpFetch, plainFetch, PROGRAM_ONLY_HOSTS, PROGRAM_TOKEN, PROGRAM_USER_AGENT, programOnlyHost } from "../src/http";

/**
 * A stand-in site: /moved redirects into /api/, /answers/<status> answers
 * with that status, /hangs-up drops the connection without a word,
 * /sets-a-cookie hands one out with its answer, and anything else answers
 * with the path asked for.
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
    if (req.url === "/sets-a-cookie") return void res.writeHead(200, { "content-type": "text/plain", "set-cookie": "visitor=1; Path=/" }).end("page /sets-a-cookie");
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

describe("httpFetch and a redirect that leads to a host read only by the client that says it is a program", () => {
  /**
   * Two more stand-in sites. `elsewhere` is a site a reader of the ordinary
   * kind asks, and some of its pages have moved to the other one. `kept`
   * stands in for a host on PROGRAM_ONLY_HOSTS: it is asked for under the
   * name "localhost" (every other site here is asked for as 127.0.0.1), and
   * that name is put on the list for the length of a test, in this process's
   * memory. Nothing here names a real site.
   */
  let elsewhere: Server;
  let kept: Server;
  let from = "";
  let keptPage = "";
  /** What `elsewhere` was asked for; what `kept` was asked for, and as whom; how many connections were opened to `kept`. */
  const led: string[] = [];
  const reached: string[] = [];
  let connections = 0;
  const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
  const hosts = PROGRAM_ONLY_HOSTS as string[];
  const refusal = (path: string): string => `localhost is read only by the client that says it is a program: a redirect led there while asking for ${from}${path}`;

  beforeAll(async () => {
    kept = createServer((req, res) => {
      reached.push(`${req.url} as ${req.headers["user-agent"]}`);
      res.writeHead(200, { "content-type": "text/plain" }).end("the kept host's page");
    });
    kept.on("connection", () => connections++);
    await new Promise<void>((resolve) => kept.listen(0, "127.0.0.1", () => resolve()));
    const port = (kept.address() as AddressInfo).port;
    keptPage = `http://localhost:${port}/chicago-il/1250-lasalle`;
    const moved: Record<string, [number, string]> = {
      "/moved-there": [302, keptPage],
      "/moved-twice": [302, "/moved-there"],
      "/moved-for-good": [301, keptPage],
      "/see-there": [303, keptPage],
      // The same host, written as a redirect may write it: with no scheme, and in capitals with the dot that ends a full name.
      "/moved-no-scheme": [307, `//localhost:${port}/chicago-il/1250-lasalle`],
      "/moved-in-capitals": [308, `HTTP://LOCALHOST.:${port}/chicago-il/1250-lasalle`],
    };
    elsewhere = createServer((req, res) => {
      led.push(req.url ?? "");
      const to = moved[req.url ?? ""];
      if (to) return void res.writeHead(to[0], { location: to[1] }).end();
      res.writeHead(200, { "content-type": "text/plain" }).end(`page ${req.url}`);
    });
    await new Promise<void>((resolve) => elsewhere.listen(0, "127.0.0.1", () => resolve()));
    from = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    for (const site of [elsewhere, kept]) {
      await new Promise<void>((done) => {
        site.close(() => done());
        site.closeAllConnections();
      });
    }
  });

  beforeEach(async () => {
    // No connection to the kept host is left open from one test to the next: a request to it would have to open one.
    kept.closeAllConnections();
    await aMoment();
    led.length = 0;
    reached.length = 0;
    connections = 0;
    hosts.push("localhost");
  });

  afterEach(() => {
    while (hosts.includes("localhost")) hosts.splice(hosts.indexOf("localhost"), 1);
    expect(PROGRAM_ONLY_HOSTS).toEqual(["rentable.co", "www.rentable.co"]);
  });

  it("is a host these pages do lead to, which Node's fetch would ask as a browser: taken off the list, it is asked", async () => {
    hosts.pop();
    const res = await httpFetch(`${from}/moved-there`);
    expect([res.status, res.url, await res.text()]).toEqual([200, keptPage, "the kept host's page"]);
    expect(led).toEqual(["/moved-there"]);
    expect(reached).toEqual([`/chicago-il/1250-lasalle as ${BROWSER}`]);
    expect(connections).toBe(1);
  });

  it("stops there: the call fails at once, saying why, and no request is made to that host and no connection opened to it", async () => {
    const pages: [string, string[]][] = [
      ["/moved-there", ["/moved-there"]],
      ["/moved-twice", ["/moved-twice", "/moved-there"]],
      ["/moved-for-good", ["/moved-for-good"]],
      ["/see-there", ["/see-there"]],
      ["/moved-no-scheme", ["/moved-no-scheme"]],
      ["/moved-in-capitals", ["/moved-in-capitals"]],
    ];
    for (const [path, asks] of pages) {
      led.length = 0;
      const started = Date.now();
      const failure: unknown = await httpFetch(`${from}${path}`).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure, path).toBeInstanceOf(Error);
      expect((failure as Error).message, path).toBe(refusal(path));
      // The tracker's own no, as for an address on that host asked for outright: not a failure to try again a second later.
      expect(Date.now() - started, path).toBeLessThan(900);
      await aMoment();
      expect(led, path).toEqual(asks);
      expect([reached, connections], path).toEqual([[], 0]);
      // It listens to Node's fetch only while it asks.
      expect([hasSubscribers("undici:request:headers"), hasSubscribers("undici:request:create")], path).toEqual([false, false]);
    }
    // Asked with a Request, or with a body to send on, the same.
    for (const ask of [() => httpFetch(new Request(`${from}/moved-there`)), () => httpFetch(`${from}/moved-no-scheme`, { method: "POST", body: "{}" })]) {
      await expect(ask()).rejects.toThrow("localhost is read only by the client that says it is a program: a redirect led there");
    }
    await aMoment();
    expect([reached, connections]).toEqual([[], 0]);
  });

  it("asked for 'manual', hands back such a redirect as any other: where it points is not asked", async () => {
    const res = await httpFetch(`${from}/moved-there`, { redirect: "manual" });
    expect([res.status, res.headers.get("location")]).toEqual([302, keptPage]);
    await aMoment();
    expect(led).toEqual(["/moved-there"]);
    expect([reached, connections]).toEqual([[], 0]);
  });

  it("follows every other redirect as before, and answers as before where nothing redirects", async () => {
    quiet();
    const moved = await httpFetch(`${base}/moved`);
    expect([moved.status, moved.redirected, await moved.text()]).toEqual([200, true, "page /api/trpc/units.list"]);
    expect(asked).toEqual(["/moved", "/api/trpc/units.list"]);
    expect(heard("user-agent")).toEqual([BROWSER]);
    const page = await httpFetch(`${from}/floorplans`);
    expect([page.status, page.redirected, await page.text()]).toEqual([200, false, "page /floorplans"]);
    expect([hasSubscribers("undici:request:headers"), hasSubscribers("undici:request:create")]).toEqual([false, false]);
    expect([reached, connections]).toEqual([[], 0]);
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
    const statuses = [200, 503, 429, 500, 502, 401, 403];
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

  it("hands back a redirect and never asks where it points, whatever the caller asks for", async () => {
    const ways: [string, () => Promise<Response>][] = [
      ["asked for nothing", () => plainFetch(`${base}/moved`)],
      ["asked to follow", () => plainFetch(`${base}/moved`, { redirect: "follow" })],
      ["asked to fail on one", () => plainFetch(`${base}/moved`, { redirect: "error" })],
      ["asked not to follow", () => plainFetch(`${base}/moved`, { redirect: "manual" })],
      ["a Request that follows, as every Request does unless told otherwise", () => plainFetch(new Request(`${base}/moved`))],
      ["a Request told to follow", () => plainFetch(new Request(`${base}/moved`, { redirect: "follow" }))],
      ["a Request told to follow, and asked to follow", () => plainFetch(new Request(`${base}/moved`, { redirect: "follow" }), { redirect: "follow" })],
      ["a URL, asked to follow", () => plainFetch(new URL(`${base}/moved`), { redirect: "follow" })],
    ];
    for (const [way, ask] of ways) {
      quiet();
      const res = await ask();
      expect([res.status, res.headers.get("location")], way).toEqual([302, "/api/trpc/units.list"]);
      await aMoment();
      expect(asked, way).toEqual(["/moved"]);
      expect(heard("user-agent"), way).toEqual([PROGRAM_USER_AGENT]);
    }
  });

  it("brings no Cookie: not a caller's, however it is handed over, and not one the site handed out with an earlier answer", async () => {
    const ways: [string, () => Promise<Response>][] = [
      ["a plain object", () => plainFetch(`${base}/page`, { headers: { Cookie: "visitor=1", "X-Asked-By": "a test" } })],
      ["small letters", () => plainFetch(`${base}/page`, { headers: { cookie: "visitor=1", "x-asked-by": "a test" } })],
      ["capitals", () => plainFetch(`${base}/page`, { headers: { COOKIE: "visitor=1", "X-ASKED-BY": "a test" } })],
      ["Headers", () => plainFetch(`${base}/page`, { headers: new Headers({ Cookie: "visitor=1", "X-Asked-By": "a test" }) })],
      [
        "pairs, twice over",
        () =>
          plainFetch(`${base}/page`, {
            headers: [
              ["Cookie", "visitor=1"],
              ["cookie", "session=2"],
              ["X-Asked-By", "a test"],
            ],
          }),
      ],
      ["a Request's own headers", () => plainFetch(new Request(`${base}/page`, { headers: { Cookie: "visitor=1", "X-Asked-By": "a test" } }))],
    ];
    for (const [way, ask] of ways) {
      quiet();
      const res = await ask();
      expect([res.status, await res.text(), asked], way).toEqual([200, "page /page", ["/page"]]);
      expect(heard("cookie"), way).toEqual([]);
      // The caller's other headers went with it: the Cookie alone was left out.
      expect(heard("x-asked-by"), way).toEqual(["a test"]);
      for (const [name, value] of sent[0]!) expect(`${name}: ${value}`, way).not.toMatch(/visitor|session/);
    }
    // The order a reader asks in: an answer that hands out a cookie, and then the page. Nothing is kept between the two.
    quiet();
    const first = await plainFetch(`${base}/sets-a-cookie`);
    expect([first.headers.get("set-cookie"), await first.text()]).toEqual(["visitor=1; Path=/", "page /sets-a-cookie"]);
    await aMoment();
    expect(await (await plainFetch(`${base}/page`)).text()).toBe("page /page");
    expect(asked).toEqual(["/sets-a-cookie", "/page"]);
    expect(sent.map((lines) => lines.filter(([name]) => name === "cookie"))).toEqual([[], []]);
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

/** Node's fetch stood in for: nothing leaves the machine, and what each client hands it is kept. */
const nodesFetch = globalThis.fetch;
const stoodIn: { input: Parameters<typeof fetch>[0]; init: RequestInit | undefined }[] = [];
let answerWith: () => Promise<Response> = async () => new Response("page", { status: 200 });
const standInForFetch = (): void => {
  stoodIn.length = 0;
  answerWith = async () => new Response("page", { status: 200 });
  vi.stubGlobal("fetch", (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    stoodIn.push({ input, init });
    return answerWith();
  });
};
/** Held to before a test names a real site: whatever the client under test does, no request can be made. */
const nothingCanLeave = (): void => expect(globalThis.fetch, "Node's fetch is stood in for").not.toBe(nodesFetch);
/** The headers a client handed to fetch, as name and value pairs in small letters, whatever form they were in. */
const handedHeaders = (init: RequestInit | undefined): [string, string][] => [...new Headers(init?.headers)].map(([name, value]) => [name.toLowerCase(), value]);

describe("plainFetch: what it hands to Node's fetch", () => {
  const LISTING = "https://listing.example/chicago-il/1250-lasalle";
  beforeEach(standInForFetch);
  afterEach(() => vi.unstubAllGlobals());

  it("makes one call and no more, whatever comes of it: a page, a refusal, a server in trouble, no connection, no answer in time", async () => {
    for (const status of [200, 403, 429, 500, 503]) {
      stoodIn.length = 0;
      answerWith = async () => new Response(`HTTP ${status}`, { status });
      const res = await plainFetch(LISTING);
      expect([res.status, await res.text()], String(status)).toEqual([status, `HTTP ${status}`]);
      expect(stoodIn, String(status)).toHaveLength(1);
    }
    const failures: [string, unknown][] = [
      ["no connection", new TypeError("fetch failed")],
      ["no answer in time", new DOMException("The operation was aborted due to timeout", "TimeoutError")],
    ];
    for (const [what, failure] of failures) {
      stoodIn.length = 0;
      answerWith = () => Promise.reject(failure);
      // The failure is the caller's to hear, as it is: nothing is tried again and nothing is made of it.
      await expect(plainFetch(LISTING), what).rejects.toBe(failure);
      expect(stoodIn, what).toHaveLength(1);
    }
  });

  it("asks for redirects to be handed back, also where the caller asks for them to be followed", async () => {
    const asks: [string, Parameters<typeof fetch>[0], RequestInit | undefined][] = [
      ["nothing asked", LISTING, undefined],
      ["follow", LISTING, { redirect: "follow" }],
      ["error", LISTING, { redirect: "error" }],
      ["manual", LISTING, { redirect: "manual" }],
      ["a Request told to follow", new Request(LISTING, { redirect: "follow" }), undefined],
      ["a Request told to follow, and follow asked for", new Request(LISTING, { redirect: "follow" }), { redirect: "follow" }],
    ];
    for (const [what, input, init] of asks) {
      stoodIn.length = 0;
      await plainFetch(input, init);
      expect(stoodIn, what).toHaveLength(1);
      // What is said beside the address is what counts to fetch, over a Request's own wish.
      expect(stoodIn[0]!.init?.redirect, what).toBe("manual");
      expect(stoodIn[0]!.input, what).toBe(input);
    }
  });

  it("hands over its own User-Agent, once, and no Cookie, however the caller wrote its headers", async () => {
    const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
    const ways: [string, Parameters<typeof fetch>[0], RequestInit | undefined][] = [
      ["no headers", LISTING, undefined],
      ["user-agent", LISTING, { headers: { "user-agent": BROWSER, cookie: "visitor=1" } }],
      ["User-Agent", LISTING, { headers: { "User-Agent": BROWSER, Cookie: "visitor=1" } }],
      ["a Headers instance", LISTING, { headers: new Headers({ "User-Agent": BROWSER, Cookie: "visitor=1" }) }],
      [
        "pairs in two spellings",
        LISTING,
        {
          headers: [
            ["User-Agent", BROWSER],
            ["user-agent", "Chrome/126.0.0.0"],
            ["Cookie", "visitor=1"],
            ["cookie", "session=2"],
          ],
        },
      ],
      ["a Request's own headers", new Request(LISTING, { headers: { "User-Agent": BROWSER, Cookie: "visitor=1" } }), undefined],
    ];
    for (const [way, input, init] of ways) {
      stoodIn.length = 0;
      await plainFetch(input, init);
      expect(stoodIn, way).toHaveLength(1);
      const headers = handedHeaders(stoodIn[0]!.init);
      expect(headers.filter(([name]) => name === "user-agent"), way).toEqual([["user-agent", PROGRAM_USER_AGENT]]);
      expect(headers.filter(([name]) => name === "cookie"), way).toEqual([]);
      for (const [name, value] of headers) expect(`${name}: ${value}`, way).not.toMatch(/Mozilla|Chrome|visitor|session/);
      // And a limit on the wait for an answer, with every call.
      expect(stoodIn[0]!.init?.signal, way).toBeInstanceOf(AbortSignal);
    }
  });

  it("is the client that does ask the hosts httpFetch refuses, in the program's name", async () => {
    nothingCanLeave();
    for (const address of ["https://www.rentable.co/robots.txt", "https://www.rentable.co/chicago-il/1250-lasalle"]) {
      expect(programOnlyHost(address), address).toBe("www.rentable.co");
      stoodIn.length = 0;
      const res = await plainFetch(address);
      expect([res.status, stoodIn.length], address).toEqual([200, 1]);
      expect(stoodIn[0]!.input, address).toBe(address);
      expect(handedHeaders(stoodIn[0]!.init).filter(([name]) => name === "user-agent"), address).toEqual([["user-agent", PROGRAM_USER_AGENT]]);
    }
  });
});

describe("httpFetch and the hosts read only by the client that says it is a program", () => {
  const BROWSER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
  };
  beforeEach(standInForFetch);
  afterEach(() => vi.unstubAllGlobals());

  it("are Rentable's two names", () => {
    expect(PROGRAM_ONLY_HOSTS).toEqual(["rentable.co", "www.rentable.co"]);
  });

  it("sends nothing to www.rentable.co or to rentable.co, however the address is written, and says why at once", async () => {
    nothingCanLeave();
    const addresses: [Parameters<typeof fetch>[0], string][] = [
      ["https://www.rentable.co/chicago-il/1250-lasalle", "www.rentable.co"],
      ["https://rentable.co/chicago-il/1250-lasalle", "rentable.co"],
      ["https://www.rentable.co/robots.txt", "www.rentable.co"],
      ["https://www.rentable.co/properties/101425658/listing-details", "www.rentable.co"],
      ["https://www.rentable.co", "www.rentable.co"],
      ["http://www.rentable.co/chicago-il/1250-lasalle", "www.rentable.co"],
      ["http://rentable.co/", "rentable.co"],
      ["HTTPS://WWW.RENTABLE.CO/chicago-il/1250-lasalle", "www.rentable.co"],
      ["https://Rentable.Co/chicago-il/1250-lasalle", "rentable.co"],
      ["https://www.rentable.co:443/chicago-il/1250-lasalle", "www.rentable.co"],
      ["https://www.rentable.co:8443/chicago-il/1250-lasalle", "www.rentable.co"],
      ["https://www.rentable.co./chicago-il/1250-lasalle", "www.rentable.co"],
      ["https://rentable.co./", "rentable.co"],
      ["https://someone:secret@www.rentable.co/chicago-il/1250-lasalle", "www.rentable.co"],
      ["https://www.rentable.co/chicago-il/1250-lasalle?utm=x#floor-plans", "www.rentable.co"],
      ["  https://www.rentable.co/chicago-il/1250-lasalle\n", "www.rentable.co"],
      [new URL("https://www.rentable.co/chicago-il/1250-lasalle"), "www.rentable.co"],
      [new URL("https://rentable.co/chicago-il/1250-lasalle"), "rentable.co"],
      [new Request("https://www.rentable.co/chicago-il/1250-lasalle"), "www.rentable.co"],
      [new Request("https://rentable.co/chicago-il/1250-lasalle", { headers: { "User-Agent": PROGRAM_USER_AGENT } }), "rentable.co"],
      // Neither a string, a URL nor a Request: fetch writes such a thing out and asks for what that reads, so the same is read here.
      [{ toString: () => "https://www.rentable.co/chicago-il/1250-lasalle" } as unknown as string, "www.rentable.co"],
      [{ url: "https://www.1250lasalle.com/", toString: () => "https://rentable.co/chicago-il/1250-lasalle" } as unknown as string, "rentable.co"],
    ];
    for (const [address, host] of addresses) {
      const what = address instanceof Request ? `Request ${address.url}` : `${typeof address} ${JSON.stringify(String(address))}`;
      const started = Date.now();
      const failure: unknown = await httpFetch(address).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure, what).toBeInstanceOf(Error);
      expect((failure as Error).message, what).toBe(`${host} is read only by the client that says it is a program`);
      // Nothing was sent, and the answer came at once: the tracker's own no is not a failure to try again a second,
      // two and four seconds later.
      expect(stoodIn, what).toHaveLength(0);
      expect(Date.now() - started, what).toBeLessThan(500);
    }
    // Whatever the caller says of itself, or asks for: it is the client that is refused, not what it was told to send.
    await expect(httpFetch("https://www.rentable.co/chicago-il/1250-lasalle", { headers: { "User-Agent": PROGRAM_USER_AGENT }, redirect: "manual" })).rejects.toThrow(
      "www.rentable.co is read only by the client that says it is a program",
    );
    expect(stoodIn).toHaveLength(0);
  });

  it("is told apart from hosts that only look like them, which are asked as before", async () => {
    nothingCanLeave();
    const others = [
      "https://www.1250lasalle.com/",
      "https://rentable.co.example.com/chicago-il/1250-lasalle",
      "https://www.rentable.co.example.com/",
      "https://notrentable.co/chicago-il/1250-lasalle",
      "https://rentable.com/chicago-il/1250-lasalle",
      "https://www.rentable.com/",
      "https://example.com/?next=https://www.rentable.co/chicago-il/1250-lasalle",
      "https://example.com/www.rentable.co",
      "https://rentable.co@example.com/",
      "https://sightmap.com/app/api/v1/8epml7q1v6d/sightmaps/80524",
    ];
    for (const address of others) {
      expect(programOnlyHost(address), address).toBeNull();
      stoodIn.length = 0;
      const res = await httpFetch(address);
      expect([res.status, await res.text()], address).toEqual([200, "page"]);
      expect(stoodIn, address).toHaveLength(1);
      expect(stoodIn[0]!.input, address).toBe(address);
    }
    // Words that are no address name no host: fetch is handed them as before, and its failure is what comes back.
    expect(programOnlyHost("www.rentable.co")).toBeNull();
    expect(programOnlyHost("/chicago-il/1250-lasalle")).toBeNull();
    expect(programOnlyHost("")).toBeNull();
    // The two names, by the one they are listed under.
    expect(programOnlyHost("https://WWW.Rentable.co./chicago-il/1250-lasalle")).toBe("www.rentable.co");
    expect(programOnlyHost(new URL("http://rentable.co:8080/"))).toBe("rentable.co");
  });

  it("leaves at once when Node's fetch says, during a call, that a redirect leads to one of them or that a request is about to be made to one", async () => {
    nothingCanLeave();
    const ASKED = "https://www.1250lasalle.com/floorplans";
    /** Header lines as Node hands them over: a name and then its value, each as it came over the wire. */
    const lines = (...words: string[]): Buffer[] => words.map((word) => Buffer.from(word));
    const answer = (statusCode: number, ...headers: string[]): unknown => ({ request: { origin: "https://www.1250lasalle.com", path: "/floorplans?beds=1" }, response: { statusCode, headers: lines(...headers) } });
    /** What Node's fetch says while it is at work, said here by its stand-in; it then fails as Node's does once it is called off. */
    const says = (name: string, message: unknown) => (): Promise<Response> => {
      channel(name).publish(message);
      const signal = stoodIn[stoodIn.length - 1]!.init!.signal!;
      return signal.aborted ? Promise.reject(signal.reason) : Promise.resolve(new Response("page", { status: 200 }));
    };

    const stopped: [string, string, unknown, string][] = [
      ["a redirect to the page", "undici:request:headers", answer(302, "Content-Length", "0", "Location", "https://www.rentable.co/chicago-il/1250-lasalle"), "www.rentable.co"],
      ["a redirect to the other name, for good", "undici:request:headers", answer(301, "location", "https://rentable.co/"), "rentable.co"],
      ["a redirect with no scheme", "undici:request:headers", answer(307, "LOCATION", "//www.rentable.co/chicago-il/1250-lasalle"), "www.rentable.co"],
      ["a redirect in capitals, with a port and the dot that ends a full name", "undici:request:headers", answer(308, "Location", "HTTPS://WWW.RENTABLE.CO.:443/"), "www.rentable.co"],
      ["a redirect after a form was sent", "undici:request:headers", answer(303, "Location", "http://rentable.co/chicago-il/1250-lasalle"), "rentable.co"],
      ["two Location lines, the second of them there", "undici:request:headers", answer(302, "Location", "/floorplans/", "Location", "https://www.rentable.co/"), "www.rentable.co"],
      ["a request about to be made to it, whatever led there", "undici:request:create", { request: { origin: "https://www.rentable.co", path: "/chicago-il/1250-lasalle" } }, "www.rentable.co"],
      ["a request about to be made to the other name", "undici:request:create", { request: { origin: "http://rentable.co:80", path: "/" } }, "rentable.co"],
    ];
    for (const [what, name, message, host] of stopped) {
      stoodIn.length = 0;
      answerWith = says(name, message);
      const started = Date.now();
      const failure: unknown = await httpFetch(ASKED).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure, what).toBeInstanceOf(Error);
      // The no says which of the two it heard.
      const how = name === "undici:request:headers" ? "a redirect led there" : "a request was about to be made to it";
      expect((failure as Error).message, what).toBe(`${host} is read only by the client that says it is a program: ${how} while asking for ${ASKED}`);
      // One call to Node's fetch, and the no at once: not a failure to try again a second, two and four seconds later.
      expect(stoodIn, what).toHaveLength(1);
      expect(Date.now() - started, what).toBeLessThan(500);
      expect([hasSubscribers("undici:request:headers"), hasSubscribers("undici:request:create")], what).toEqual([false, false]);
    }
    // Nor is an answer handed back that came after such a word, should Node's fetch give one all the same.
    stoodIn.length = 0;
    answerWith = async () => {
      channel("undici:request:create").publish({ request: { origin: "https://www.rentable.co", path: "/" } });
      return new Response("page", { status: 200 });
    };
    await expect(httpFetch(ASKED)).rejects.toThrow(`www.rentable.co is read only by the client that says it is a program: a request was about to be made to it while asking for ${ASKED}`);
    expect(stoodIn).toHaveLength(1);

    // What does not stop it: any other answer, a redirect to any other host, one that names no address, and a redirect
    // to such a host that the caller asked to have handed back.
    const goesOn: [string, string, unknown, RequestInit | undefined][] = [
      ["a page", "undici:request:headers", answer(200, "Content-Type", "text/html"), undefined],
      ["a page that names such a host without redirecting there", "undici:request:headers", answer(201, "Location", "https://www.rentable.co/chicago-il/1250-lasalle"), undefined],
      ["a redirect within the site", "undici:request:headers", answer(302, "Location", "/floorplans/"), undefined],
      ["a redirect to another host", "undici:request:headers", answer(301, "Location", "https://rentable.co.example.com/?next=https://www.rentable.co/"), undefined],
      ["a redirect that names such a host in another line", "undici:request:headers", answer(302, "Location", "/floorplans/", "Link", "<https://www.rentable.co/>; rel=canonical"), undefined],
      ["a redirect to no address", "undici:request:headers", answer(302, "Location", "https://"), undefined],
      ["a redirect with no Location", "undici:request:headers", answer(302), undefined],
      ["an answer said in no form known here", "undici:request:headers", null, undefined],
      ["a redirect to such a host, to be handed back", "undici:request:headers", answer(302, "Location", "https://www.rentable.co/chicago-il/1250-lasalle"), { redirect: "manual" }],
      ["a request about to be made to another host", "undici:request:create", { request: { origin: "https://www.1250lasalle.com", path: "/floorplans" } }, undefined],
      ["a request said in no form known here", "undici:request:create", {}, undefined],
    ];
    for (const [what, name, message, init] of goesOn) {
      stoodIn.length = 0;
      answerWith = says(name, message);
      const res = await httpFetch(ASKED, init);
      expect([res.status, await res.text(), stoodIn.length], what).toEqual([200, "page", 1]);
    }
    expect([hasSubscribers("undici:request:headers"), hasSubscribers("undici:request:create")]).toEqual([false, false]);
  });

  it("asks every other host as before: as a browser would, following redirects unless told not to, with a limit on the wait", async () => {
    nothingCanLeave();
    await httpFetch("https://www.1250lasalle.com/floorplans");
    expect(stoodIn).toHaveLength(1);
    expect(stoodIn[0]!.input).toBe("https://www.1250lasalle.com/floorplans");
    expect(stoodIn[0]!.init?.headers).toEqual(BROWSER_HEADERS);
    expect(stoodIn[0]!.init?.redirect).toBe("follow");
    expect(stoodIn[0]!.init?.signal).toBeInstanceOf(AbortSignal);
    // A caller's own headers and wishes go with it, as before.
    stoodIn.length = 0;
    await httpFetch(new URL("https://www.1250lasalle.com/floorplans"), { headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" }, redirect: "manual", method: "POST", body: "{}" });
    expect(stoodIn[0]!.init?.headers).toEqual({ ...BROWSER_HEADERS, Accept: "application/json", "X-Requested-With": "XMLHttpRequest" });
    expect([stoodIn[0]!.init?.redirect, stoodIn[0]!.init?.method, stoodIn[0]!.init?.body]).toEqual(["manual", "POST", "{}"]);
  });

  it("waits no longer than 30 seconds for an answer, as before, and a wait that ran out is a failure to try again, not the tracker's own no", async () => {
    nothingCanLeave();
    vi.useFakeTimers();
    // Not waited out: the timer it asks for is handed over as one that has already run out.
    const ranOut = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    const timer = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => AbortSignal.abort(ranOut));
    try {
      // Node's fetch, handed a signal that has run out, fails with what the signal says.
      answerWith = () => {
        const signal = stoodIn[stoodIn.length - 1]!.init!.signal!;
        return signal.aborted ? Promise.reject(signal.reason) : Promise.resolve(new Response("page", { status: 200 }));
      };
      const failed = httpFetch("https://www.1250lasalle.com/floorplans").then(
        () => null,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(7_000);
      expect(await failed).toBe(ranOut);
      expect(stoodIn).toHaveLength(4);
      expect(timer.mock.calls).toEqual([[30_000], [30_000], [30_000], [30_000]]);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("tries a request to another host that fails four times in all, a second, two and four seconds apart, as before", async () => {
    nothingCanLeave();
    vi.useFakeTimers();
    try {
      // A server in trouble every time: the fourth answer is handed back.
      answerWith = async () => new Response("down", { status: 503 });
      const waits: number[] = [];
      const timer = vi.spyOn(globalThis, "setTimeout");
      const answered = httpFetch("https://www.1250lasalle.com/floorplans");
      await vi.advanceTimersByTimeAsync(7_000);
      const res = await answered;
      for (const [, ms] of timer.mock.calls) if (ms === 1000 || ms === 2000 || ms === 4000) waits.push(ms);
      expect([res.status, stoodIn.length, waits]).toEqual([503, 4, [1000, 2000, 4000]]);
      // No connection every time: the fourth failure is thrown.
      stoodIn.length = 0;
      answerWith = () => Promise.reject(new TypeError("fetch failed"));
      const failed = httpFetch("https://www.1250lasalle.com/floorplans").then(
        () => null,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(7_000);
      expect([(await failed) instanceof TypeError, stoodIn.length]).toEqual([true, 4]);
      // A refusal is handed back at once.
      stoodIn.length = 0;
      answerWith = async () => new Response("no", { status: 403 });
      expect((await httpFetch("https://www.1250lasalle.com/floorplans")).status).toBe(403);
      expect(stoodIn).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });
});

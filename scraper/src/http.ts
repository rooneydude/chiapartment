import { subscribe, unsubscribe } from "node:diagnostics_channel";

const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

const RETRIES = 3;
const TIMEOUT_MS = 30_000;

/**
 * fetch with browser-like headers, timeout, and retry with exponential
 * backoff on 429/5xx/network errors.
 */
export const httpFetch: typeof fetch = async (input, init) => {
  let lastError: unknown;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
    }
    try {
      const res = await fetch(input, {
        ...init,
        headers: { ...BROWSER_HEADERS, ...(init?.headers as Record<string, string>) },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        // Followed unless the caller says otherwise: a reader that must never
        // land on certain addresses (robots.txt) asks for "manual".
        redirect: init?.redirect ?? "follow",
      });
      if ((res.status === 429 || res.status >= 500) && attempt < RETRIES) {
        lastError = new Error(`HTTP ${res.status} from ${res.url}`);
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
};

/**
 * What the tracker calls itself where it says it is a program: the name a
 * site's robots.txt can give rules to (./robots.ts), and the start of the
 * User-Agent plainFetch sends. No contact details, and no name of the
 * project or of its owner: that is deliberate.
 */
export const PROGRAM_TOKEN = "apartment-price-tracker";
export const PROGRAM_USER_AGENT = `${PROGRAM_TOKEN}/1.0 (a personal program, not a browser; reads one listing page a day)`;

/** What plainFetch asks for where its caller names nothing: a page, or a text file such as robots.txt. */
const PROGRAM_ACCEPT = "text/html,text/plain;q=0.9,*/*;q=0.5";

/** Where Node's fetch tells whoever listens that an answer has started to arrive, before it acts on the answer. */
const ANSWER_STARTED = "undici:request:headers";
const statusOf = (message: unknown): unknown =>
  (message as { response?: { statusCode?: unknown } } | null | undefined)?.response?.statusCode;

/**
 * fetch for a reader that says it is a program and asks once
 * (Adapter.asksOnce in ./adapters/types.ts): the tracker's own User-Agent,
 * never a browser's; ONE request, with nothing tried again (not a 429, not
 * a 5xx, not a connection that dropped); a redirect handed back, and not
 * followed unless the caller asks for it; and the 30 seconds httpFetch
 * allows.
 *
 * A caller's own headers go with the request, its Accept in place of the
 * one here. None of them replaces the User-Agent, however its name is
 * written.
 *
 * HTTP 421 ("this connection cannot answer for that address") is the one
 * answer Node's own fetch asks again after, over a new connection, as the
 * Fetch standard has it. That would be a second request, so the call fails
 * there instead: Node says when an answer starts (ANSWER_STARTED), and a
 * 421 heard while a call is under way ends the call before Node acts on it.
 * (Node does not say which call an answer is for: a 421 to any request of
 * the process then ends this one too, which costs a failed read and makes
 * no request.)
 */
export const plainFetch: typeof fetch = async (input, init) => {
  // Asked with a Request and not an address, the caller's headers and signal
  // are the Request's own where init gives none, as fetch has it.
  const request = typeof input === "string" || input instanceof URL ? null : input;
  const address = request ? request.url : String(input);
  // Through Headers, which takes "user-agent" and "User-Agent" for one name:
  // written over the keys of a plain object, the caller's spelling of it
  // would be sent along with this one.
  const headers = new Headers(init?.headers ?? request?.headers);
  if (!headers.has("Accept")) headers.set("Accept", PROGRAM_ACCEPT);
  headers.set("User-Agent", PROGRAM_USER_AGENT);
  const callers = init?.signal ?? request?.signal;
  const misdirected = new AbortController();
  const onAnswer = (message: unknown): void => {
    if (statusOf(message) !== 421) return;
    misdirected.abort(
      new Error(
        `HTTP 421 (Misdirected Request) while asking for ${address}: not asked again over a new connection, as Node's fetch would by itself`,
      ),
    );
  };
  subscribe(ANSWER_STARTED, onAnswer);
  try {
    return await fetch(input, {
      ...init,
      headers,
      signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), misdirected.signal, ...(callers ? [callers] : [])]),
      redirect: init?.redirect ?? "manual",
    });
  } finally {
    unsubscribe(ANSWER_STARTED, onAnswer);
  }
};

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

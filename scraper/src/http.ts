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
 * Hosts read only by the client that says it is a program (plainFetch,
 * below): a listing site read by the owner's decision although its terms do
 * not welcome programs is asked in the tracker's own name or not at all.
 * httpFetch, which asks as a browser would, sends nothing to them.
 */
export const PROGRAM_ONLY_HOSTS: readonly string[] = ["rentable.co", "www.rentable.co"];

/**
 * The one of PROGRAM_ONLY_HOSTS an address is on, or null: for an address
 * on any other host, and for words that are no address. The same host
 * however it is written: in capitals, with a port, or with the dot that
 * ends a full name ("www.rentable.co.").
 */
export function programOnlyHost(address: string | URL): string | null {
  let host: string;
  try {
    host = new URL(address).hostname;
  } catch {
    return null;
  }
  const name = host.toLowerCase().replace(/\.+$/, "");
  return PROGRAM_ONLY_HOSTS.includes(name) ? name : null;
}

/**
 * Where Node's fetch tells whoever listens that an answer has started to
 * arrive, before it acts on the answer, and that a request is about to be
 * made, before a connection is opened for it.
 */
const ANSWER_STARTED = "undici:request:headers";
const REQUEST_MADE = "undici:request:create";

/** The answers Node's fetch follows to another address, where it is asked to follow. */
const REDIRECTS: readonly unknown[] = [301, 302, 303, 307, 308];

/** What Node's fetch says of a request (REQUEST_MADE), and of the answer to one (ANSWER_STARTED), as far as it is read here. */
type Heard = { request?: { origin?: unknown; path?: unknown }; response?: { statusCode?: unknown; headers?: unknown } } | null | undefined;

/**
 * The one of PROGRAM_ONLY_HOSTS an answer redirects to, or null: for an
 * answer that is no redirect, and for a redirect to any other host. Each
 * Location line is read against the address that was asked, as fetch reads
 * it; Node hands the lines over as it got them, a name and then its value.
 */
function redirectsToProgramOnlyHost(message: unknown): string | null {
  const { request, response } = (message as Heard) ?? {};
  if (!REDIRECTS.includes(response?.statusCode) || !Array.isArray(response?.headers)) return null;
  const lines: unknown[] = response.headers;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    if (String(lines[i]).toLowerCase() !== "location") continue;
    try {
      const host = programOnlyHost(new URL(String(lines[i + 1]), `${String(request?.origin)}${String(request?.path)}`));
      if (host) return host;
    } catch {
      // Words that are no address lead nowhere.
    }
  }
  return null;
}

/**
 * fetch with browser-like headers, timeout, and retry with exponential
 * backoff on 429/5xx/network errors. It refuses an address on one of
 * PROGRAM_ONLY_HOSTS before anything is sent, and a redirect it would
 * follow to one before anything is sent there: the call fails, at once.
 *
 * That second no is given while Node's fetch is at work, which follows
 * redirects by itself: Node says when an answer starts (ANSWER_STARTED),
 * and a redirect to such a host heard during a try ends the call before
 * Node acts on it, so that no connection is opened. A request about to be
 * made to such a host (REQUEST_MADE) ends it too, whatever led there: by
 * then a connection may be opened, and nothing is sent over it. (Node does
 * not say which call it speaks of: while a try is under way, a redirect to
 * such a host answered to any request of the process, or any request made
 * to one, ends this call too, which costs a failed read and sends nothing.
 * A run reads one building at a time, so the reader that does ask such a
 * host is not at work during a call of this client.)
 */
export const httpFetch: typeof fetch = async (input, init) => {
  // Before the tries below, not among them: this is the tracker's own no, not a failure to try again.
  // The address is read as fetch reads it: a Request's own, and anything else written out as text.
  const address = input instanceof Request ? input.url : String(input);
  const programOnly = programOnlyHost(address);
  if (programOnly) throw new Error(`${programOnly} is read only by the client that says it is a program`);
  // Followed unless the caller says otherwise: a reader that must never
  // land on certain addresses (robots.txt) asks for "manual".
  const redirect = init?.redirect ?? "follow";
  let lastError: unknown;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
    }
    const refused = new AbortController();
    const refuse = (host: string | null, how: string): void => {
      if (host) refused.abort(new Error(`${host} is read only by the client that says it is a program: ${how} while asking for ${address}`));
    };
    // A redirect that is handed back and not followed ("manual") leads nowhere: it is the caller's to read.
    const onAnswer = (message: unknown): void => refuse(redirect === "follow" ? redirectsToProgramOnlyHost(message) : null, "a redirect led there");
    const onRequest = (message: unknown): void => refuse(programOnlyHost(String((message as Heard)?.request?.origin)), "a request was about to be made to it");
    subscribe(ANSWER_STARTED, onAnswer);
    subscribe(REQUEST_MADE, onRequest);
    try {
      const res = await fetch(input, {
        ...init,
        headers: { ...BROWSER_HEADERS, ...(init?.headers as Record<string, string>) },
        signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), refused.signal]),
        redirect,
      });
      refused.signal.throwIfAborted();
      if ((res.status === 429 || res.status >= 500) && attempt < RETRIES) {
        lastError = new Error(`HTTP ${res.status} from ${res.url}`);
        continue;
      }
      return res;
    } catch (err) {
      // The tracker's own no again: thrown as it is, and nothing tried after it.
      if (refused.signal.aborted) throw refused.signal.reason;
      lastError = err;
    } finally {
      unsubscribe(ANSWER_STARTED, onAnswer);
      unsubscribe(REQUEST_MADE, onRequest);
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

const statusOf = (message: unknown): unknown =>
  (message as { response?: { statusCode?: unknown } } | null | undefined)?.response?.statusCode;

/**
 * fetch for a reader that says it is a program and asks once
 * (Adapter.asksOnce in ./adapters/types.ts): the tracker's own User-Agent,
 * never a browser's; ONE request, with nothing tried again (not a 429, not
 * a 5xx, not a connection that dropped); a redirect handed back and never
 * followed, whatever the caller asks for; and the 30 seconds httpFetch
 * allows.
 *
 * A caller's own headers go with the request, its Accept in place of the
 * one here. None of them replaces the User-Agent, however its name is
 * written, and a Cookie among them is left out: the reader brings nothing
 * with it from one request to the next.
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
  headers.delete("Cookie");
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
      // Always, the caller's wish and a Request's own included: where a redirect leads is another address, which
      // nobody has decided to ask.
      redirect: "manual",
    });
  } finally {
    unsubscribe(ANSWER_STARTED, onAnswer);
  }
};

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

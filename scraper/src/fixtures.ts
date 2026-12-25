import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isIsoDay } from "../../shared/src/time";

/**
 * Fixture-backed fetch: maps requested URLs to files under
 * scraper/fixtures/<buildingId>/ via that directory's manifest.json.
 * Lets adapters run (and be tested) with zero network access.
 */

interface ManifestEntry {
  /** Substring matched against the requested URL. */
  match: string;
  file: string;
  contentType?: string;
}

export function makeFixtureFetch(fixtureDir: string): typeof fetch {
  const manifestPath = join(fixtureDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    throw new Error(`No fixture manifest at ${manifestPath}`);
  }
  const entries = JSON.parse(readFileSync(manifestPath, "utf8")) as ManifestEntry[];

  return async (input) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    // Longest match wins — "https://x.com/" must not shadow "https://x.com/availability".
    const entry = entries
      .filter((e) => url.includes(e.match))
      .sort((a, b) => b.match.length - a.match.length)[0];
    if (!entry) {
      return new Response("fixture miss", { status: 404 });
    }
    const body = readFileSync(join(fixtureDir, entry.file), "utf8");
    const contentType =
      entry.contentType ?? (entry.file.endsWith(".json") ? "application/json" : "text/html");
    return new Response(body, { status: 200, headers: { "content-type": contentType } });
  };
}

/** An instant written in full, with its zone: "2026-12-25T18:00:00Z". One without a zone would mean another moment on another machine. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * The instant a fixture folder's pages are to be read as of: its clock.json,
 * `{ "now": "2026-12-25T18:00:00Z" }`, written by hand next to saved pages
 * that are judged by the day they are read on (how old a listing is, say),
 * so that they need not turn stale as the calendar moves on. Null for a
 * folder without one: its pages are read by the wall clock. A clock.json
 * that is there and cannot be read is an error, not a reason to fall back
 * on the wall clock: the pages would be judged by the wrong day, and
 * nothing would say so.
 */
export function fixtureClock(fixtureDir: string): Date | null {
  const path = join(fixtureDir, "clock.json");
  if (!existsSync(path)) return null;
  let now: unknown;
  try {
    now = (JSON.parse(readFileSync(path, "utf8")) as { now?: unknown } | null)?.now;
  } catch (err) {
    throw new Error(`The fixture clock ${path} cannot be read: ${err instanceof Error ? err.message : String(err)}`);
  }
  // The day is checked apart: Date takes 31 February for 3 March.
  const at = typeof now === "string" && INSTANT.test(now) && isIsoDay(now.slice(0, 10)) ? new Date(now) : null;
  if (at === null || Number.isNaN(at.getTime())) {
    throw new Error(
      `The fixture clock ${path} does not give an instant: it is to read { "now": "2026-12-25T18:00:00Z" }, a date and time with its zone`,
    );
  }
  return at;
}

/** A file the recorder writes: "NN-slug.json" or "NN-slug.html". */
const RECORDED_FILE = /^\d{2}-.+\.(json|html)$/;

/**
 * Capture recorder: persists raw payloads seen during a live scrape as
 * fixtures, so adapters can be developed offline against real data.
 */
export function makeRecorder(fixtureDir: string) {
  mkdirSync(fixtureDir, { recursive: true });
  const entries: ManifestEntry[] = [];
  // What this capture recorded: the addresses it names tell which entries
  // added by hand it still leads to.
  const bodies: string[] = [];
  let n = 0;

  return {
    record(url: string, body: string, contentType: string): void {
      const ext = contentType.includes("json") ? "json" : "html";
      const slug =
        new URL(url).pathname.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 60) ||
        "root";
      const file = `${String(n++).padStart(2, "0")}-${slug}.${ext}`;
      writeFileSync(join(fixtureDir, file), body);
      entries.push({ match: url, file, contentType });
      bodies.push(body);
    },
    /** Writes the manifest; returns what it had to leave out of it, in words, for the run's log. */
    flush(): string[] {
      if (entries.length === 0) return [];
      // An entry added to the manifest by hand — for a file this recorder
      // never writes, such as a building's GeoJSON unit map, which a scrape
      // does not fetch but the feed it records names — stays while something
      // this capture recorded still names its address: a capture replaces
      // only what a capture made. One that nothing names any more (the feed
      // now points to a new map) is left out, and said so: kept, it would
      // answer for an address the site no longer leads to, and the tests
      // would check a map the feed does not draw. Its file stays where it
      // is, as every file this recorder did not write.
      let plain: string[] | null = null;
      const named = (address: string): boolean => {
        // JSON may write "/" as "\/" (SightMap's feed does); HTML writes "&" as "&amp;".
        plain ??= bodies.map((b) => b.replaceAll("\\/", "/").replaceAll("&amp;", "&"));
        return plain.some((b) => b.includes(address));
      };
      const said: string[] = [];
      const manifestPath = join(fixtureDir, "manifest.json");
      const handAdded: ManifestEntry[] = [];
      if (existsSync(manifestPath)) {
        let old: unknown = null;
        try {
          old = JSON.parse(readFileSync(manifestPath, "utf8"));
        } catch {
          // an unreadable manifest is replaced whole
        }
        for (const e of Array.isArray(old) ? (old as unknown[]) : []) {
          const entry = e as Partial<ManifestEntry> | null;
          if (
            typeof entry?.match === "string" &&
            typeof entry.file === "string" &&
            !RECORDED_FILE.test(entry.file) &&
            existsSync(join(fixtureDir, entry.file)) &&
            !entries.some((n) => n.match === entry.match)
          ) {
            if (named(entry.match)) handAdded.push(entry as ManifestEntry);
            else {
              said.push(
                `the fixture ${entry.file}, added to the manifest by hand, is left out of it: nothing this capture recorded names its address (${entry.match}) any more. The file is still there; fetch what the feed names now, and add it in its place.`,
              );
            }
          }
        }
      }
      writeFileSync(manifestPath, JSON.stringify([...entries, ...handAdded], null, 2));
      // A re-capture numbers its files afresh; payloads from an earlier
      // capture that the new manifest no longer references would otherwise
      // pile up as confusing dead fixtures. Only files this recorder could
      // have written ("NN-slug.json|html") are ever removed.
      const keep = new Set(entries.map((e) => e.file));
      for (const f of readdirSync(fixtureDir)) {
        if (RECORDED_FILE.test(f) && !keep.has(f)) unlinkSync(join(fixtureDir, f));
      }
      return said;
    },
  };
}

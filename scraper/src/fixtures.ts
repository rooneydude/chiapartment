import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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

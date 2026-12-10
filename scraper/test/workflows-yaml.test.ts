import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { jobNames, readJob, REPO } from "./helpers/workflow";

/**
 * The workflow files, read as YAML.
 *
 * The other tests read `.github/workflows` with a reader of this repository's
 * own (helpers/workflow.ts), which goes line by line and is not a YAML
 * parser. On 30 Nov 2026 a step was written on one line with a colon and a
 * space inside it —
 *
 *     run: gh issue create --title "Tracker problem: the page may be behind" …
 *
 * — which that reader took as a command and YAML does not take at all. A
 * workflow file that is not YAML is refused by GitHub before any job runs:
 * deploy.yml refused is no deployment, and, because the refresh calls it, no
 * refresh either. So every workflow file is parsed here by a real parser,
 * and what the line reader reads of the two that matter is compared, job by
 * job and step by step, with what YAML reads.
 */
const DIR = join(REPO, ".github", "workflows");
const FILES = readdirSync(DIR)
  .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
  .sort();

type Yaml = Record<string, unknown>;
const asMap = (value: unknown): Yaml => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Yaml) : {});
/** Read as YAML 1.2, as GitHub reads it: a key written twice is an error, and so is anything YAML cannot place. */
const yamlOf = (file: string): Yaml => asMap(parse(readFileSync(join(DIR, file), "utf8"), { uniqueKeys: true, strict: true, prettyErrors: true }));

/** A value as the line reader hands it over: text as written, a list written on the line as `[a, b]`, a block (a map, or a list of steps) as "". */
const written = (value: unknown): string => {
  if (Array.isArray(value)) return value.every((item) => typeof item !== "object" || item === null) ? `[${value.map(String).join(", ")}]` : "";
  return typeof value === "object" && value !== null ? "" : String(value);
};
const eachWritten = (value: unknown): Record<string, string> => Object.fromEntries(Object.entries(asMap(value)).map(([key, v]) => [key, written(v)]));

describe("the workflow files are YAML, and say to YAML what they say to the tests", () => {
  it("there are the three, and each parses, with no key written twice", () => {
    // (A pull request may carry workflows named rehearse-…, which run its
    // wiring once on GitHub's runners and are removed before it is merged.
    // They are held to being YAML like the rest, and are not the tracker's.)
    expect(FILES.filter((name) => !name.startsWith("rehearse-"))).toEqual(["deploy.yml", "refresh.yml", "test.yml"]);
    for (const file of FILES) {
      const workflow = yamlOf(file);
      expect(Object.keys(asMap(workflow["jobs"])).length, file).toBeGreaterThan(0);
      // Each job runs on a runner or calls a workflow, and a job that has steps has a list of them.
      for (const [name, job] of Object.entries(asMap(workflow["jobs"]))) {
        const j = asMap(job);
        expect(typeof j["runs-on"] === "string" || typeof j["uses"] === "string", `${file}: ${name}`).toBe(true);
        if (j["uses"] === undefined) expect(Array.isArray(j["steps"]) && (j["steps"] as unknown[]).length > 0, `${file}: ${name}`).toBe(true);
      }
    }
  });

  it("refuses what GitHub would refuse: the line that started this, and a key written twice", () => {
    const opts = { uniqueKeys: true, strict: true } as const;
    expect(() => parse('steps:\n  - run: gh issue create --title "Tracker problem: the page may be behind" --repo x\n', opts)).toThrow();
    expect(() => parse("jobs:\n  a:\n    if: failure()\n    if: always()\n", opts)).toThrow(/unique/i);
    expect(() => parse("steps:\n  - run: echo ok\n\tname: a tab\n", opts)).toThrow();
    // …and takes the same command written as a block.
    expect(parse('steps:\n  - run: |\n      gh issue create --title "Tracker problem: the page may be behind" --repo x\n', opts)).toEqual({
      steps: [{ run: 'gh issue create --title "Tracker problem: the page may be behind" --repo x\n' }],
    });
  });

  // What each of the two has at its top, beside its jobs. The refresh alone
  // has a queue of its own for the whole run (one refresh at a time).
  const TOP: Record<string, string[]> = {
    "deploy.yml": ["jobs", "name", "on", "permissions"],
    "refresh.yml": ["concurrency", "jobs", "name", "on", "permissions"],
  };
  for (const [file, top] of Object.entries(TOP)) {
    it(`${file}: every job and step reads the same to YAML as to the tests' own reader`, () => {
      const workflow = yamlOf(file);
      const jobs = asMap(workflow["jobs"]);
      expect(jobNames(file)).toEqual(Object.keys(jobs));
      for (const name of jobNames(file)) {
        const read = readJob(file, name);
        const job = asMap(jobs[name]);
        // The job's own settings: the same keys, and the same values where a value is on the line.
        const settings = eachWritten(job);
        expect(read.keys, `${file}: ${name}`).toEqual(settings);
        // Its steps: as many, in the same order, each with the same command, variables and hand-over.
        const steps = (Array.isArray(job["steps"]) ? job["steps"] : []) as unknown[];
        expect(read.steps.length, `${file}: ${name}`).toBe(steps.length);
        read.steps.forEach((step, i) => {
          const y = asMap(steps[i]);
          const where = `${file}: ${name}, step ${i + 1}`;
          const { run, env, with: handed, ...keys } = y;
          expect(step.run === null ? null : step.run, where).toBe(run === undefined ? null : String(run).replace(/\n+$/, ""));
          expect(step.env, where).toEqual(eachWritten(env));
          expect(step.with, where).toEqual(eachWritten(handed));
          expect(step.keys, where).toEqual(eachWritten(keys));
        });
      }
      // What starts the workflow, what it may do and how its runs queue are blocks the reader does not open; YAML has to find them where they are expected.
      expect(Object.keys(workflow).sort(), file).toEqual(top);
      // The refresh's queue, as YAML reads it: one run at a time, every other waiting its turn, none cut short.
      if (file === "refresh.yml") expect(workflow["concurrency"]).toEqual({ group: "refresh", queue: "max" });
    });
  }
});

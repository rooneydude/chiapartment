import { isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { siteWords } from "../src/lib/siteWords";

type Box = ReactElement<{ className: string; children: string }>;

/** The text a reader sees, and the boxes that may break anywhere. */
function read(node: ReactNode): { text: string; boxes: string[] } {
  const parts = (Array.isArray(node) ? node : [node]) as (string | Box)[];
  return {
    text: parts.map((p) => (typeof p === "string" ? p : p.props.children)).join(""),
    boxes: parts.filter((p): p is Box => isValidElement(p)).map((b) => `${b.props.className}: ${b.props.children}`),
  };
}

describe("a site's own words in a table cell", () => {
  it("leaves words of ordinary length as they are", () => {
    for (const words of [
      "Convertible",
      "Limited-Time",
      "Junior Convertible",
      "2 Bed/2 Bath-2D-2",
      "Large Studio - Unit 01",
      "bhre3.1 Studio",
      "X".repeat(16),
      "",
    ]) {
      expect(siteWords(words)).toBe(words);
    }
  });

  it("puts each run of more than 16 characters without a space in a box that may break anywhere", () => {
    const run = "X".repeat(17);
    const url = "https://www.example-apartments.com/specials?utm_source=sightmap";
    expect(read(siteWords(`Large Studio ${run} - Unit 01`))).toEqual({
      text: `Large Studio ${run} - Unit 01`,
      boxes: [`long-run: ${run}`],
    });
    // at either end, two in one name, and a web address
    expect(read(siteWords(`${run} and ${url}`))).toEqual({ text: `${run} and ${url}`, boxes: [`long-run: ${run}`, `long-run: ${url}`] });
    expect(read(siteWords(`Plan ${run}`))).toEqual({ text: `Plan ${run}`, boxes: [`long-run: ${run}`] });
    expect(read(siteWords(run))).toEqual({ text: run, boxes: [`long-run: ${run}`] });
  });

  it("gives each box its own key", () => {
    const run = "Y".repeat(40);
    const parts = siteWords(`${run} ${run} ${run}`) as (string | Box)[];
    const keys = parts.filter((p): p is Box => isValidElement(p)).map((b) => b.key);
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(3);
  });
});

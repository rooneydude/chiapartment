import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { pointInRing, unionOutlines, type Vec2 } from "../src/placement";
import { resolveSite } from "../src/site";
import { BuildingsConfigSchema, type SkylineCollection } from "../src/types";

// The real join, unless a test has it lose part of the building, as a join that could not trace an outline would.
vi.mock("../src/placement", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/placement")>();
  return { ...actual, unionOutlines: vi.fn(actual.unionOutlines) };
});

const ROOT = join(import.meta.dirname, "..", "..");
const config = BuildingsConfigSchema.parse(JSON.parse(readFileSync(join(ROOT, "buildings.json"), "utf8")));
const skyline = JSON.parse(readFileSync(join(ROOT, "data", "skyline.geojson"), "utf8")) as SkylineCollection;
const sinclair = config.buildings.find((b) => b.id === "the-sinclair")!;

/** How far a point lies outside a ring: 0 inside it. */
const outsideBy = (p: Vec2, ring: Vec2[]): number => {
  if (pointInRing(p, ring)) return 0;
  return Math.min(
    ...ring.map((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
      return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
    }),
  );
};

describe("the ground a building's halo rings", () => {
  const site = resolveSite(sinclair, config.buildings, skyline);
  const [tower, garage] = [site.ring, site.outline.base!.ring];

  it("is never one part of the building alone: should the join leave a part out, it is their convex hull", () => {
    // The Sinclair's tower and garage, joined: one outline, round both.
    for (const p of [...tower, ...garage]) expect(outsideBy(p, site.groundRing)).toBeLessThan(0.25);
    // A join that loses the garage gives the tower's outline alone: the halo then rings both, on their hull.
    vi.mocked(unionOutlines).mockReturnValueOnce([tower]);
    const lost = resolveSite(sinclair, config.buildings, skyline);
    expect(lost.groundRing).not.toEqual(tower);
    for (const p of [...tower, ...garage]) expect(outsideBy(p, lost.groundRing)).toBeLessThan(1e-9);
  });

  it("takes the join as it is where it only moves a wall in, as far as its 25 cm snap may", () => {
    const [joined] = unionOutlines([tower, garage]);
    // Its longest wall, moved 25 cm in.
    const n = joined!.length;
    const at = joined!.reduce((best, a, i) => {
      const length = (k: number) => Math.hypot(joined![(k + 1) % n]![0] - joined![k]![0], joined![(k + 1) % n]![1] - joined![k]![1]);
      return length(i) > length(best) ? i : best;
    }, 0);
    const [a, b] = [joined![at]!, joined![(at + 1) % n]!];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const inward: Vec2 = [(-(b[1] - a[1]) / length) * 0.25, ((b[0] - a[0]) / length) * 0.25];
    const snapped = joined!.map((p, k): Vec2 => (k === at || k === (at + 1) % n ? [p[0] + inward[0], p[1] + inward[1]] : p));
    // Moved in along the walls either side of it, not out (but for the millimetre its corners are off square).
    for (const p of snapped) expect(outsideBy(p, joined!)).toBeLessThan(0.01);
    vi.mocked(unionOutlines).mockReturnValueOnce([snapped]);
    expect(resolveSite(sinclair, config.buildings, skyline).groundRing).toEqual(snapped);
  });
});

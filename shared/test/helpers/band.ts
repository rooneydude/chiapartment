import { normalizeRing, pointInRing, type Vec2 } from "../../src/placement";

/** Whether a point is on a band's ground: inside its outer edge, outside the outline it rings and every gap. */
export const inBand = (band: { outer: Vec2[]; inner: Vec2[]; gaps: Vec2[][] }, p: Vec2): boolean =>
  pointInRing(p, band.outer) && !pointInRing(p, band.inner) && !band.gaps.some((g) => pointInRing(p, g));

/** The unit normal pointing out of a counter-clockwise outline, to the right of its edge from `a` to `b`. */
const outward = (a: Vec2, b: Vec2): Vec2 => {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [(b[1] - a[1]) / length, -(b[0] - a[0]) / length];
};

/**
 * Points `d` out from an outline: along each wall every half metre, and round
 * each outside corner every 10°. Near an inside corner, some lie nearer the
 * outline than `d`, or inside it.
 */
export function pointsOut(ring: readonly Vec2[], d: number): Vec2[] {
  const r = normalizeRing([...ring]);
  return r.flatMap((a, i) => {
    const b = r[(i + 1) % r.length]!;
    const c = r[(i + 2) % r.length]!;
    const n = outward(a, b);
    const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5));
    const along = Array.from({ length: steps + 1 }, (_, k): Vec2 => [
      a[0] + ((b[0] - a[0]) * k) / steps + n[0] * d,
      a[1] + ((b[1] - a[1]) * k) / steps + n[1] * d,
    ]);
    // Round the corner at b, where the outline turns left: from this wall's outward direction to the next one's.
    const m = outward(b, c);
    const turn = Math.atan2(n[0] * m[1] - n[1] * m[0], n[0] * m[0] + n[1] * m[1]);
    const arcSteps = Math.max(0, Math.ceil(turn / (Math.PI / 18)));
    const from = Math.atan2(n[1], n[0]);
    const arc = Array.from({ length: arcSteps }, (_, k): Vec2 => {
      const angle = from + (turn * (k + 1)) / arcSteps;
      return [b[0] + Math.cos(angle) * d, b[1] + Math.sin(angle) * d];
    });
    return [...along, ...arc];
  });
}

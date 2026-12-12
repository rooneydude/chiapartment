import { floorsInRange, parseUnitNumber } from "./parse";
import type { BuildingGeometry, Facing, UnitMapping } from "./types";

/**
 * All coordinates here are scene-local meters: x east, y north, z up.
 * (The web layer converts to three.js's y-up when rendering.)
 */

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

export interface UnitPlacement {
  floor: number | null;
  confidence: "exact" | "stack" | "floor-only" | "none";
  /** Point just inside the facade, mid-floor height. */
  marker: Vec3 | null;
  /** Vertical extent of the unit's floor. */
  floorSlab: { zMin: number; zMax: number } | null;
  /** Camera on the facade at eye height, looking along the outward normal. */
  viewCamera: { position: Vec3; dir: Vec3 } | null;
  /** In the base the tower stands on, not in the tower: its floor is banded round the base. */
  onBase?: true;
}

// ---------------------------------------------------------------------------
// Polygon helpers
// ---------------------------------------------------------------------------

/** Signed area; positive = counter-clockwise. */
export function ringSignedArea(ring: Vec2[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

/** Drop a duplicated closing point and force counter-clockwise winding. */
export function normalizeRing(ring: Vec2[]): Vec2[] {
  let r = ring;
  const first = r[0]!;
  const last = r[r.length - 1]!;
  if (r.length > 1 && first[0] === last[0] && first[1] === last[1]) {
    r = r.slice(0, -1);
  }
  return ringSignedArea(r) < 0 ? [...r].reverse() : r;
}

export function ringCentroid(ring: Vec2[]): Vec2 {
  const r = normalizeRing(ring);
  const area = ringSignedArea(r);
  if (Math.abs(area) < 1e-9) {
    // Degenerate: fall back to vertex average.
    let sx = 0;
    let sy = 0;
    for (const p of r) {
      sx += p[0];
      sy += p[1];
    }
    return [sx / r.length, sy / r.length];
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < r.length; i++) {
    const a = r[i]!;
    const b = r[(i + 1) % r.length]!;
    const cross = a[0] * b[1] - b[0] * a[1];
    cx += (a[0] + b[0]) * cross;
    cy += (a[1] + b[1]) * cross;
  }
  return [cx / (6 * area), cy / (6 * area)];
}

/** Even-odd test: is `point` inside the ring? Works for either winding. */
export function pointInRing(point: Vec2, ring: Vec2[]): boolean {
  const [x, y] = point;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) {
      inside = !inside;
    }
  }
  return inside;
}

/** The convex outline round a set of points (counter-clockwise, not closed). */
export function convexHull(points: readonly Vec2[]): Vec2[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (pts: Vec2[]): Vec2[] => {
    const out: Vec2[] = [];
    for (const q of pts) {
      while (out.length >= 2 && cross(out[out.length - 2]!, out[out.length - 1]!, q) <= 0) out.pop();
      out.push(q);
    }
    return out.slice(0, -1);
  };
  return [...half(p), ...half([...p].reverse())];
}

/** The point of segment ab nearest `p`, how far along ab it lies (0-1), and how far it is from `p`. */
function nearestOnSegment(p: Vec2, a: Vec2, b: Vec2): { t: number; distance: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length2 = dx * dx + dy * dy;
  const t = length2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2)) : 0;
  return { t, distance: Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t)) };
}

/** Where segments ab and cd cross, strictly inside both (not at an end of either); null when they do not. */
function crossingOf(a: Vec2, b: Vec2, c: Vec2, d: Vec2): { point: Vec2; t: number; u: number } | null {
  const r: Vec2 = [b[0] - a[0], b[1] - a[1]];
  const s: Vec2 = [d[0] - c[0], d[1] - c[1]];
  const denom = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(denom) <= 1e-12 * Math.hypot(...r) * Math.hypot(...s)) return null;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / denom;
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / denom;
  const end = 1e-9;
  if (t <= end || t >= 1 - end || u <= end || u >= 1 - end) return null;
  return { point: [a[0] + t * r[0], a[1] + t * r[1]], t, u };
}

/**
 * The outlines of the ground a set of plan outlines covers together (each
 * counter-clockwise and not closed, the largest first): one outline for each
 * group of outlines that overlap or share a stretch of edge, as they are once
 * snapped together (below). Outlines that meet only at a point come back as
 * one outline each, as do the two sides of an outline pinched to a point.
 * Holes they close round (a courtyard) are left out. An outline that touches
 * itself, or runs back along itself, is taken as the ground it closes round.
 *
 * Outlines drawn to abut, such as a tower and the podium beside it, seldom
 * meet exactly. So a corner within `snapM` of an earlier outline's corner is
 * taken to be that corner, and a corner within `snapM` of another outline's
 * edge is taken to lie on that edge. A gap or an overlap of a few centimetres
 * between two outlines then leaves no slit or sliver in their joined outline.
 * But where only a corner reaches into the other outline, less than `snapM`
 * deep, the overlap is snapped to a touch at that corner: two outlines come
 * back. Two corners of one outline within `snapM` of one corner of another
 * can part them too: that corner is taken to be the first of the two, not the
 * nearer, and the second is laid on its edges either side of it. One
 * outline's own corners and edges are taken to meet only where they do (to
 * rounding), so a narrow neck or strip of one outline keeps its ground; a
 * part narrower than `snapM` can lose it only where another outline's
 * corners or edges lie that near it. With `mergeOwnCorners`, an outline's own
 * corners within `snapM` of each other are taken as one as well (its edges
 * still only where they meet): a step in one outline's wall then joins as its
 * corners do with another's, at the cost of pinching a neck that narrow, and
 * of dropping a fin or strip of an outline that narrow whole. With
 * "beside another", they are taken as one only where another outline has a
 * corner within `snapM` of the first of them, the corner they are taken to:
 * the step beside another outline's corner joins, and a neck, fin or strip
 * anywhere else keeps its ground.
 */
export function unionOutlines(
  rings: readonly (readonly Vec2[])[],
  snapM = 0.25,
  { mergeOwnCorners = false }: { mergeOwnCorners?: boolean | "beside another" } = {},
): Vec2[][] {
  return traceUnion(rings, snapM, mergeOwnCorners).outlines;
}

/** How near its own edge an outline's corner is taken to lie on it: rounding, not a gap. */
const ON_EDGE_M = 1e-6;

/** unionOutlines, and the holes its outlines close round (clockwise, the largest first). */
function traceUnion(
  rings: readonly (readonly Vec2[])[],
  snapM: number,
  mergeOwnCorners: boolean | "beside another" = false,
): { outlines: Vec2[][]; holes: Vec2[][] } {
  // Corners shared by every outline; each outline is a cycle of indices into them.
  const points: Vec2[] = [];
  const indexOf = (p: Vec2, tolerance: number): number => {
    const found = points.findIndex((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) <= tolerance);
    if (found >= 0) return found;
    points.push(p);
    return points.length - 1;
  };
  const tidy = (cycle: number[]): number[] => cycle.filter((k, i) => k !== cycle[(i + 1) % cycle.length]);
  const cyclesOf = (cycles: number[][]): number[][] => cycles.map(tidy).filter((c) => c.length >= 3);

  // 1. A corner near an earlier outline's corner is that corner. Near a corner of its own outline, it is that corner
  //    only where the two meet (rounding), as in step 2, so that a narrow neck in one outline is not pinched shut;
  //    with mergeOwnCorners, wherever it is near, or "beside another", where another outline has a corner near the one
  //    it is taken to (the corner it would move to: only there can the other outline's corner then join it).
  const given = rings.filter((r) => r.length >= 3).map((r) => normalizeRing(r.map((p): Vec2 => [p[0], p[1]])));
  const besideAnother = (q: Vec2, ri: number) =>
    given.some((r, oi) => oi !== ri && r.some((c) => Math.hypot(c[0] - q[0], c[1] - q[1]) <= snapM));
  const usedBy: Set<number>[] = [];
  const cornerOf = (p: Vec2, ri: number): number => {
    const found = points.findIndex((q, k) => {
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (!usedBy[k]!.has(ri) || mergeOwnCorners === true) return d <= snapM;
      return d <= ON_EDGE_M || (mergeOwnCorners === "beside another" && d <= snapM && besideAnother(q, ri));
    });
    const k = found >= 0 ? found : points.push(p) - 1;
    (usedBy[k] ??= new Set()).add(ri);
    return k;
  };
  let cycles = cyclesOf(given.map((r, ri) => r.map((p) => cornerOf(p, ri))));
  // Each edge of `cycles` split at the corners `extra` names inside it, in order along it.
  const split = (extra: (ci: number, a: number, b: number) => { k: number; t: number }[]): number[][] =>
    cycles.map((cycle, ci) =>
      cycle.flatMap((a, i) => {
        const b = cycle[(i + 1) % cycle.length]!;
        const inside = extra(ci, a, b)
          .filter((e) => e.k !== a && e.k !== b)
          .sort((x, y) => x.t - y.t)
          .map((e) => e.k);
        return [a, ...inside.filter((k, j) => k !== inside[j - 1])];
      }),
    );
  // 2. A corner near another outline's edge lies on that edge. A corner on its own outline's edge (an outline
  //    that touches itself, or runs back along itself) lies on it too: only there, not near it, so that a
  //    narrow waist in one outline is not pinched shut.
  cycles = cyclesOf(
    split((ci, a, b) =>
      cycles.flatMap((other, oi) => {
        const within = oi === ci ? ON_EDGE_M : snapM;
        return other.flatMap((k) => {
          const near = nearestOnSegment(points[k]!, points[a]!, points[b]!);
          return near.distance <= within && near.t > 0 && near.t < 1 ? [{ k, t: near.t }] : [];
        });
      }),
    ),
  );
  // 3. Where two edges cross (of two outlines, or of one that crosses itself), both pass through the crossing.
  const crossings = new Map<string, { k: number; t: number }[]>();
  const add = (ci: number, a: number, b: number, k: number, t: number) => {
    const key = `${ci}:${a}:${b}`;
    crossings.set(key, [...(crossings.get(key) ?? []), { k, t }]);
  };
  const edges = cycles.flatMap((cycle, ci) => cycle.map((a, i) => ({ ci, a, b: cycle[(i + 1) % cycle.length]! })));
  edges.forEach((e, x) => {
    for (const f of edges.slice(x + 1)) {
      const hit = crossingOf(points[e.a]!, points[e.b]!, points[f.a]!, points[f.b]!);
      if (!hit) continue;
      const k = indexOf(hit.point, 1e-6);
      add(e.ci, e.a, e.b, k, hit.t);
      add(f.ci, f.a, f.b, k, hit.u);
    }
  });
  cycles = cyclesOf(split((ci, a, b) => crossings.get(`${ci}:${a}:${b}`) ?? []));

  // 4. The edges with the covered ground on one side only, turned to keep it on their left. Each side is
  //    tried a millimetre out from the edge's middle, or half as far out as the nearest other edge passes,
  //    where one passes nearer than that (a needle or a waist under 2 mm across).
  const outlines = cycles.map((c) => c.map((k) => points[k]!));
  const covered = (p: Vec2) => outlines.some((ring) => pointInRing(p, ring));
  const unique = new Map<string, [number, number]>();
  for (const cycle of cycles) {
    cycle.forEach((a, i) => {
      const b = cycle[(i + 1) % cycle.length]!;
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (!unique.has(key)) unique.set(key, [a, b]);
    });
  }
  const edgeList = [...unique.values()];
  const outgoing = new Map<number, number[]>();
  edgeList.forEach(([a, b], x) => {
    const [pa, pb] = [points[a]!, points[b]!];
    const length = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
    const mid: Vec2 = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2];
    let step = Math.min(1e-3, length / 4);
    edgeList.forEach(([c, d], y) => {
      if (y === x) return;
      const [pc, pd] = [points[c]!, points[d]!];
      const reach = 2 * step;
      if (Math.min(pc[0], pd[0]) > mid[0] + reach || Math.max(pc[0], pd[0]) < mid[0] - reach) return;
      if (Math.min(pc[1], pd[1]) > mid[1] + reach || Math.max(pc[1], pd[1]) < mid[1] - reach) return;
      const gap = nearestOnSegment(mid, pc, pd).distance;
      if (gap > 1e-9) step = Math.min(step, gap / 2);
    });
    const n: Vec2 = [(-(pb[1] - pa[1]) / length) * step, ((pb[0] - pa[0]) / length) * step];
    const left = covered([mid[0] + n[0], mid[1] + n[1]]);
    const right = covered([mid[0] - n[0], mid[1] - n[1]]);
    if (left === right) return;
    const [from, to] = left ? [a, b] : [b, a];
    outgoing.set(from, [...(outgoing.get(from) ?? []), to]);
  });

  // 5. Walk them into closed loops, turning as far left as possible where two meet at a corner.
  const loops: Vec2[][] = [];
  for (const [start, targets] of outgoing) {
    while (targets.length > 0) {
      const loop = [start];
      let [prev, at] = [start, targets.shift()!];
      let closed = false;
      for (let guard = 0; guard <= points.length * 4; guard++) {
        if (at === start) {
          closed = true;
          break;
        }
        loop.push(at);
        const next = outgoing.get(at) ?? [];
        if (next.length === 0) break;
        const din: Vec2 = [points[at]![0] - points[prev]![0], points[at]![1] - points[prev]![1]];
        const turn = (k: number) => {
          const dout: Vec2 = [points[k]![0] - points[at]![0], points[k]![1] - points[at]![1]];
          return Math.atan2(din[0] * dout[1] - din[1] * dout[0], din[0] * dout[0] + din[1] * dout[1]);
        };
        const pick = next.reduce((best, k, i) => (turn(k) > turn(next[best]!) ? i : best), 0);
        [prev, at] = [at, next.splice(pick, 1)[0]!];
      }
      if (!closed) continue;
      // Drop corners that lie on the straight line between their neighbours.
      const ring = loop
        .map((k) => points[k]!)
        .filter((p, i, all) => {
          const a = all[(i + all.length - 1) % all.length]!;
          const b = all[(i + 1) % all.length]!;
          const span = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const off = Math.abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) / (span || 1);
          return span === 0 || off > 1e-6;
        });
      if (ring.length >= 3) loops.push(ring);
    }
  }
  const byArea = (a: Vec2[], b: Vec2[]) => Math.abs(ringSignedArea(b)) - Math.abs(ringSignedArea(a));
  return {
    outlines: loops.filter((r) => ringSignedArea(r) > 0).sort(byArea),
    holes: loops.filter((r) => ringSignedArea(r) < 0).sort(byArea),
  };
}

/**
 * The ring `d` metres outside `ring` (counter-clockwise, not closed): each
 * edge pushed out along its normal, corners mitred, a sharp corner's mitre
 * held to 3·d.
 */
export function offsetRing(ring: Vec2[], d: number): Vec2[] {
  const r = normalizeRing(ring);
  const n = r.length;
  const normals = r.map((a, i): Vec2 => {
    const b = r[(i + 1) % n]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return length > 1e-9 ? [(b[1] - a[1]) / length, -(b[0] - a[0]) / length] : [0, 0];
  });
  return r.map((p, i): Vec2 => {
    const before = normals[(i + n - 1) % n]!;
    const after = normals[i]!;
    const mx = before[0] + after[0];
    const my = before[1] + after[1];
    const ml = Math.hypot(mx, my);
    if (ml < 1e-6) return [p[0] + after[0] * d, p[1] + after[1] * d];
    const u: Vec2 = [mx / ml, my / ml];
    const k = Math.min(d / Math.max(u[0] * after[0] + u[1] * after[1], 1e-3), 3 * d);
    return [p[0] + u[0] * k, p[1] + u[1] * k];
  });
}

/** Whether a ring's edges meet only where neighbours share a corner: no edge crosses or touches another. */
export function isSimpleRing(ring: readonly Vec2[]): boolean {
  const n = ring.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % n]!;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-9) return false;
    for (let j = i + 1; j < n; j++) {
      const c = ring[j]!;
      const d = ring[(j + 1) % n]!;
      const neighbours = j === i + 1 || (i === 0 && j === n - 1);
      if (neighbours) {
        // Neighbours share one corner: they must not fold back along each other.
        const shared = j === i + 1 ? b : a;
        const [p, q] = j === i + 1 ? [a, d] : [b, c];
        const fold =
          (p[0] - shared[0]) * (q[1] - shared[1]) - (p[1] - shared[1]) * (q[0] - shared[0]) === 0 &&
          (p[0] - shared[0]) * (q[0] - shared[0]) + (p[1] - shared[1]) * (q[1] - shared[1]) > 0;
        if (fold) return false;
        continue;
      }
      if (crossingOf(a, b, c, d)) return false;
      // Touching: a corner of one lying on the other.
      for (const [p, s, e] of [
        [c, a, b],
        [d, a, b],
        [a, c, d],
        [b, c, d],
      ] as const) {
        if (nearestOnSegment(p, s, e).distance < 1e-9) return false;
      }
    }
  }
  return true;
}

/**
 * A band `widthM` wide round an outline: the ring it is cut from (`outer`),
 * the outline it rings (`inner`), and any ground the band closes round
 * without covering (`gaps`: a courtyard more than twice the width across).
 * The band keeps `widthM` from the outline all the way round, on an arc round
 * each outside corner, to within a few centimetres: each arc is drawn in
 * straight steps of 15° (at 5 m, their chords cut 4 cm inside it), and its
 * pieces are joined with a 5 mm snap. Should it not come out as one ring
 * round the outline, it rings the outline's convex hull instead.
 */
export function bandRound(ring: Vec2[], widthM: number): { outer: Vec2[]; inner: Vec2[]; gaps: Vec2[][] } {
  const inner = normalizeRing(ring);
  const n = inner.length;
  const normal = (a: Vec2, b: Vec2): Vec2 => {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / length, -(b[0] - a[0]) / length];
  };
  const out = (p: Vec2, v: Vec2): Vec2 => [p[0] + v[0] * widthM, p[1] + v[1] * widthM];
  // The outline, a strip along each edge, and a fan round each outside corner: the band is their union's edge.
  const pieces: Vec2[][] = [inner];
  inner.forEach((a, i) => {
    const b = inner[(i + 1) % n]!;
    const c = inner[(i + 2) % n]!;
    const nab = normal(a, b);
    pieces.push([a, b, out(b, nab), out(a, nab)]);
    const nbc = normal(b, c);
    const turn = Math.atan2(nab[0] * nbc[1] - nab[1] * nbc[0], nab[0] * nbc[0] + nab[1] * nbc[1]);
    if (turn <= 1e-6) return; // an inside corner: the strips on either side cover it
    const steps = Math.ceil(turn / (Math.PI / 12));
    const fan: Vec2[] = [b, out(b, nab)];
    for (let s = 1; s < steps; s++) {
      const [cos, sin] = [Math.cos((turn * s) / steps), Math.sin((turn * s) / steps)];
      fan.push(out(b, [nab[0] * cos - nab[1] * sin, nab[0] * sin + nab[1] * cos]));
    }
    fan.push(out(b, nbc));
    pieces.push(fan);
  });
  // The pieces share their corners exactly, but where the outline runs straight on through a corner, the strips
  // either side put their outer corners a hair apart, too nearly in line to cross: a 5 mm snap takes the two as one.
  // Snapped as far as 25 cm, a strip's outer corner could be moved onto one of the outline's own corners, bending
  // the band in or out by up to 30 cm. A piece's own corners under 5 mm apart are taken as one too: where the outline
  // has two corners that close (a chamfer of a few millimetres), a strip's copy of one could otherwise be taken for
  // the other, leaving the band in two, or a sliver of a hole the halo is then painted twice over.
  const { outlines, holes } = traceUnion(pieces, 0.005, true);
  const outer = outlines[0];
  if (outlines.length === 1 && outer && isSimpleRing(outer) && inner.every((p) => pointInRing(p, outer))) {
    return { outer, inner, gaps: holes };
  }
  const hull = convexHull(inner);
  return { outer: offsetRing(hull, widthM), inner: hull, gaps: [] };
}

/** Axis-aligned box ring (CCW) centered at [cx, cy]. */
export function makeBoxRing(cx: number, cy: number, width: number, depth: number): Vec2[] {
  const hw = width / 2;
  const hd = depth / 2;
  return [
    [cx - hw, cy - hd],
    [cx + hw, cy - hd],
    [cx + hw, cy + hd],
    [cx - hw, cy + hd],
  ];
}

const SQ = Math.SQRT1_2;
export const FACING_VECTORS: Record<Facing, Vec2> = {
  N: [0, 1],
  NE: [SQ, SQ],
  E: [1, 0],
  SE: [SQ, -SQ],
  S: [0, -1],
  SW: [-SQ, -SQ],
  W: [-1, 0],
  NW: [-SQ, SQ],
};

const FACING_ORDER: Facing[] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

/** Snap a direction vector to the nearest 8-way compass facing. */
export function facingFromNormal(n: Vec2): Facing {
  // atan2(east, north) = compass bearing; 45° sectors.
  const bearing = ((Math.atan2(n[0], n[1]) * 180) / Math.PI + 360) % 360;
  return FACING_ORDER[Math.round(bearing / 45) % 8]!;
}

/** Compass bearing (0=N, 90=E) of a facing. */
export function facingBearingDeg(facing: Facing): number {
  return FACING_ORDER.indexOf(facing) * 45;
}

/** Axis-aligned-in-local-frame box ring centered at `point`, rotated so its
 * width runs along the facade (perpendicular to `normal`). */
export function orientedBoxRing(point: Vec2, normal: Vec2, width: number, depth: number): Vec2[] {
  const len = Math.hypot(normal[0], normal[1]) || 1;
  const n: Vec2 = [normal[0] / len, normal[1] / len];
  const t: Vec2 = [-n[1], n[0]]; // tangent along the facade
  const hw = width / 2;
  const hd = depth / 2;
  const corner = (a: number, b: number): Vec2 => [
    point[0] + t[0] * a + n[0] * b,
    point[1] + t[1] * a + n[1] * b,
  ];
  return normalizeRing([corner(-hw, -hd), corner(hw, -hd), corner(hw, hd), corner(-hw, hd)]);
}

interface Edge {
  a: Vec2;
  b: Vec2;
  length: number;
  /** Unit outward normal (ring must be CCW). */
  normal: Vec2;
}

function ringEdges(ring: Vec2[]): Edge[] {
  const r = normalizeRing(ring);
  const edges: Edge[] = [];
  for (let i = 0; i < r.length; i++) {
    const a = r[i]!;
    const b = r[(i + 1) % r.length]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const length = Math.hypot(dx, dy);
    if (length < 1e-9) continue;
    // For CCW winding the interior lies left of travel, so outward is right.
    // `|| 0` normalizes -0 to 0.
    edges.push({ a, b, length, normal: [dy / length || 0, -dx / length || 0] });
  }
  return edges;
}

const COS_45 = Math.cos((45.5 * Math.PI) / 180);

export interface FacadePoint {
  point: Vec2;
  normal: Vec2;
}

/**
 * Point at fraction u (0..1) along the facade of the ring facing `facing`
 * (edges whose outward normal is within ~45° of that bearing), walking edges
 * in ring order. Null when no edge faces that way.
 */
export function facadePoint(ring: Vec2[], facing: Facing, u: number): FacadePoint | null {
  const target = FACING_VECTORS[facing];
  const edges = ringEdges(ring).filter(
    (e) => e.normal[0] * target[0] + e.normal[1] * target[1] >= COS_45,
  );
  if (edges.length === 0) return null;
  const total = edges.reduce((s, e) => s + e.length, 0);
  let walk = Math.min(Math.max(u, 0), 1) * total;
  for (const e of edges) {
    if (walk <= e.length || e === edges[edges.length - 1]) {
      const t = Math.min(walk / e.length, 1);
      return {
        point: [e.a[0] + (e.b[0] - e.a[0]) * t, e.a[1] + (e.b[1] - e.a[1]) * t],
        normal: e.normal,
      };
    }
    walk -= e.length;
  }
  return null;
}

/**
 * Inverse of facadePoint: for a point at/near the ring, find which facade it
 * sits on and the fraction u along that facade. Used by tune mode and exact
 * placement.
 */
export function facadeParam(
  ring: Vec2[],
  point: Vec2,
): { facing: Facing; u: number; normal: Vec2; point: Vec2 } | null {
  const edges = ringEdges(ring);
  if (edges.length === 0) return null;

  // Nearest edge by perpendicular distance to the segment.
  let best: { edge: Edge; t: number; dist: number } | null = null;
  for (const e of edges) {
    const dx = e.b[0] - e.a[0];
    const dy = e.b[1] - e.a[1];
    const len2 = dx * dx + dy * dy;
    const t = Math.max(
      0,
      Math.min(1, ((point[0] - e.a[0]) * dx + (point[1] - e.a[1]) * dy) / len2),
    );
    const px = e.a[0] + dx * t;
    const py = e.a[1] + dy * t;
    const dist = Math.hypot(point[0] - px, point[1] - py);
    if (!best || dist < best.dist) best = { edge: e, t, dist };
  }
  if (!best) return null;

  const facing = facingFromNormal(best.edge.normal);
  const target = FACING_VECTORS[facing];
  const facadeEdges = edges.filter(
    (e) => e.normal[0] * target[0] + e.normal[1] * target[1] >= COS_45,
  );
  let walked = 0;
  let total = 0;
  for (const e of facadeEdges) {
    if (e === best.edge) walked = total + best.t * e.length;
    total += e.length;
  }
  if (total === 0) return null;
  const onEdge: Vec2 = [
    best.edge.a[0] + (best.edge.b[0] - best.edge.a[0]) * best.t,
    best.edge.a[1] + (best.edge.b[1] - best.edge.a[1]) * best.t,
  ];
  return { facing, u: walked / total, normal: best.edge.normal, point: onEdge };
}

/**
 * Full-height band for a stack (used when floorplans are stacks and no floor
 * is known): position on the facade plus ground→roof vertical extent.
 */
export function placeStackBand(
  stack: string,
  mapping: UnitMapping,
  geometry: BuildingGeometry,
  ring: Vec2[],
): { facing: Facing; point: Vec2; normal: Vec2; zMin: number; zMax: number } | null {
  const info = mapping.stacks[stack];
  const facing = info?.facing ?? mapping.defaultFacing;
  if (!facing) return null;
  const fp = facadePoint(ring, facing, info?.u ?? 0.5);
  if (!fp) return null;
  return {
    facing,
    point: fp.point,
    normal: fp.normal,
    zMin: geometry.groundFloorOffsetM,
    zMax: geometry.groundFloorOffsetM + geometry.floors * geometry.floorHeightM,
  };
}

/**
 * The heights a floor filter rings, from the floors it takes in as the table counts them
 * (floorsInRange). Round the tower: from the bottom of the lowest of those floors to the bottom of
 * the floor above the highest, which for the top floor is the roof. Round the base the tower stands
 * on: one span for each run of those floors on which the base holds apartments (floorsInBase).
 * Null where no filter is set, or where it takes in no floor (past the top, below the first,
 * between two floors, or the lowest above the highest): there is nothing to ring.
 */
export function floorBand(
  lowest: number | null,
  highest: number | null,
  geometry: Pick<BuildingGeometry, "floors" | "groundFloorOffsetM" | "floorHeightM">,
  floorsInBase: ReadonlySet<number> = new Set(),
): { tower: { zMin: number; zMax: number }; base: { zMin: number; zMax: number }[] } | null {
  if (lowest === null && highest === null) return null;
  const floors = floorsInRange(lowest, highest, geometry.floors);
  if (floors === null) return null;
  const bottom = (floor: number) => geometry.groundFloorOffsetM + (floor - 1) * geometry.floorHeightM;
  const base: { zMin: number; zMax: number }[] = [];
  for (let floor = floors.from; floor <= floors.to; floor++) {
    if (!floorsInBase.has(floor)) continue;
    let top = floor;
    while (top < floors.to && floorsInBase.has(top + 1)) top++;
    base.push({ zMin: bottom(floor), zMax: bottom(top + 1) });
    floor = top;
  }
  return { tower: { zMin: bottom(floors.from), zMax: bottom(floors.to + 1) }, base };
}

// ---------------------------------------------------------------------------
// The placement heuristic
// ---------------------------------------------------------------------------

/** The selected unit's beacon sits this far inside its facade. */
export const MARKER_INSET_M = 2;
/** The view from a unit's windows is taken at this height above its floor. */
export const EYE_HEIGHT_M = 1.5;

/**
 * Where a unit is, from its unit number and the building's hand-made stack
 * table. A unit on the building's own floor map is placed from its mark
 * instead (placementOfMark, unitLayout.ts).
 */
export function placeUnit(
  unitNumber: string | null,
  mapping: UnitMapping | undefined,
  geometry: BuildingGeometry,
  /** Building footprint in scene-local meters; null if unknown. */
  ring: Vec2[] | null,
): UnitPlacement {
  const none: UnitPlacement = {
    floor: null,
    confidence: "none",
    marker: null,
    floorSlab: null,
    viewCamera: null,
  };
  if (!mapping) return none;

  const { floor, stack } = parseUnitNumber(unitNumber, mapping);
  if (floor === null || floor < 1 || floor > geometry.floors) return none;

  const zMin = geometry.groundFloorOffsetM + (floor - 1) * geometry.floorHeightM;
  const zMax = zMin + geometry.floorHeightM;
  const floorSlab = { zMin, zMax };

  const stackInfo = stack ? mapping.stacks[stack] : undefined;
  const facing = stackInfo?.facing ?? mapping.defaultFacing;
  const u = stackInfo?.u ?? 0.5;

  if (!ring || !facing) {
    return { floor, confidence: "floor-only", marker: null, floorSlab, viewCamera: null };
  }

  const fp = facadePoint(ring, facing, u);
  if (!fp) {
    return { floor, confidence: "floor-only", marker: null, floorSlab, viewCamera: null };
  }

  const midZ = (zMin + zMax) / 2;
  const marker: Vec3 = [
    fp.point[0] - fp.normal[0] * MARKER_INSET_M,
    fp.point[1] - fp.normal[1] * MARKER_INSET_M,
    midZ,
  ];
  const viewCamera = {
    position: [
      fp.point[0] + fp.normal[0] * 0.5,
      fp.point[1] + fp.normal[1] * 0.5,
      zMin + EYE_HEIGHT_M,
    ] as Vec3,
    dir: [fp.normal[0], fp.normal[1], 0] as Vec3,
  };

  // Only claim full confidence when the stack was explicitly mapped.
  const confidence = stackInfo ? "stack" : "floor-only";
  return {
    floor,
    confidence,
    marker: stackInfo ? marker : null,
    floorSlab,
    viewCamera: stackInfo ? viewCamera : null,
  };
}

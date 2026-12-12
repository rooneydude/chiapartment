import { makeProjector } from "./geo";
import { convexHull, makeBoxRing, normalizeRing, pointInRing, ringCentroid, unionOutlines, type Vec2 } from "./placement";
import {
  isBuildingFeature,
  type AnySkylineFeature,
  type BuildingConfig,
  type SkylineCollection,
  type SkylineFeature,
} from "./types";

/**
 * Where a tracked tower stands, in plan metres (x east, y north, relative to
 * the skyline's origin): its outline, the base it stands on, and the city
 * around it as the 3D scene draws it. Pure data, no three.js, so that it can
 * be tested without a browser: the scene draws these outlines and lays the
 * apartments' marks out on them (unitLayout.ts).
 */

/**
 * Height the floor math uses: derived from the configured floors, not taken
 * from OSM, whose data for new towers is often stale (podium-only levels).
 */
export function configuredHeight(building: BuildingConfig): number {
  const g = building.geometry;
  return g.groundFloorOffsetM + g.floors * g.floorHeightM;
}

/** The building's OSM outline in the skyline: by osmWayId, or a footprint tagged with its id. */
export function findSkylineFeature(
  building: BuildingConfig,
  features: readonly SkylineFeature[],
): SkylineFeature | undefined {
  return features.find(
    (f) =>
      (building.geometry.osmWayId !== undefined && f.properties.osmId === building.geometry.osmWayId) ||
      f.properties.trackedId === building.id,
  );
}

/** The base a tower stands on: its lot, or the part of it configured as the base. */
export interface TowerBase {
  /** The base's outline in plan metres: CCW, not closed. */
  ring: Vec2[];
  heightM: number;
  /** The lot's OSM outline, which the base is drawn in place of. */
  osmId: number;
  /**
   * lot: the whole OSM lot is the base. outline: only the part configured as
   * geometry.baseOutline (a podium beside the tower) is; the rest of the lot
   * is left open.
   */
  source: "lot" | "outline";
}

export interface TowerOutline {
  /** The tower's outline in plan metres: CCW, not closed. */
  ring: Vec2[];
  /**
   * footprint: the outline configured for the tower (geometry.footprint);
   * osm: its OSM outline; box: neither is known, so a box of the fallback
   * size stands at the building's address.
   */
  source: "footprint" | "osm" | "box";
  /**
   * The building's OSM outline in the skyline, null when none matched: the
   * way osmWayId names, else the one the skyline tagged as this building.
   * Without a footprint the tower stands on it. With a footprint and
   * osmWayId it is the lot (see base); with a footprint and no osmWayId, the
   * tower's own outline, left out of the city so the tower is drawn once.
   */
  feature: SkylineFeature | null;
  /**
   * With a footprint, osmWayId's lot in the skyline and baseHeightM: the
   * base the tower stands on (geometry.baseOutline, else the lot), drawn in
   * the lot's place. Otherwise null.
   */
  base: TowerBase | null;
}

/**
 * The outline a tower is drawn and its apartments placed on. `skyline` null:
 * no skyline file — plan metres are then taken around the building's own
 * coordinates, so it stands at the origin.
 */
export function towerOutline(building: BuildingConfig, skyline: SkylineCollection | null): TowerOutline {
  const g = building.geometry;
  const features = skyline ? skyline.features.filter(isBuildingFeature) : [];
  const feature = findSkylineFeature(building, features) ?? null;
  const projector = makeProjector(skyline?.meta.origin ?? { lat: building.lat, lon: building.lon });
  const osmPoints = feature?.geometry.coordinates[0];
  const osmRing = osmPoints && osmPoints.length >= 3 ? normalizeRing(osmPoints) : null;
  const toPlan = (points: readonly (readonly [number, number])[]): Vec2[] =>
    normalizeRing(points.map(([lon, lat]) => projector.toLocal(lon, lat)));

  if (g.footprint) {
    const baseRing = g.baseOutline ? toPlan(g.baseOutline) : osmRing;
    return {
      ring: toPlan(g.footprint),
      source: "footprint",
      feature,
      // The base is drawn in the lot's place: without the lot in the skyline there is none.
      base:
        feature && osmRing && baseRing && g.baseHeightM !== undefined
          ? {
              ring: baseRing,
              heightM: g.baseHeightM,
              osmId: feature.properties.osmId,
              source: g.baseOutline ? "outline" : "lot",
            }
          : null,
    };
  }
  if (feature && osmRing) return { ring: osmRing, source: "osm", feature, base: null };
  const [x, y] = projector.toLocal(building.lon, building.lat);
  return { ring: makeBoxRing(x, y, g.fallbackWidthM, g.fallbackDepthM), source: "box", feature: null, base: null };
}

export interface TrackedTower {
  building: BuildingConfig;
  outline: TowerOutline;
  /** Configured height (see configuredHeight). */
  height: number;
}

/** Where the tracked tower stands: everything the scene derives once per building and skyline. */
export interface Site {
  building: BuildingConfig;
  /** The tower's outline in plan metres (x east, y north): CCW, not closed. */
  ring: Vec2[];
  center: Vec2;
  /** Greatest distance from `center` to a corner of the outline. */
  radius: number;
  /** Configured height (see configuredHeight). */
  height: number;
  outline: TowerOutline;
  /** The building's OSM outline (see TowerOutline.feature); null when none matched. */
  feature: SkylineFeature | null;
  /**
   * Every tracked building with an OSM outline in the skyline, or a
   * configured footprint (this one included): drawn as towers.
   */
  tracked: readonly TrackedTower[];
  /** Every OSM outline that belongs to a tracked building, as its tower or its base: never labelled as a landmark. */
  trackedOsmIds: ReadonlySet<number>;
  /** The OSM outlines drawn as a tower's base (a podium, a deck): no rooftop plant is put on them. */
  baseOsmIds: ReadonlySet<number>;
  /**
   * The skyline's features as the city draws them around the towers: a
   * tower's own OSM outline is left out (the tower is drawn on its own), and
   * a lot outline that is a tower's base stands at the base's height, on the
   * base's own outline where one is configured. Empty without a skyline.
   */
  cityFeatures: AnySkylineFeature[];
  /**
   * The outline of the ground the building covers (CCW, not closed): its
   * tower and the base it stands on, joined into one outline, which its halo
   * is drawn round. Where no join gives one outline that takes in both (they
   * do not meet, or one could not be traced), it is their convex hull: never
   * one of them alone.
   */
  groundRing: Vec2[];
}

/**
 * `skyline` null = the skyline file is unavailable: the tower then stands
 * alone at the origin, on its footprint or its fallback box.
 */
export function resolveSite(
  building: BuildingConfig,
  allBuildings: readonly BuildingConfig[],
  skyline: SkylineCollection | null,
): Site {
  const outline = towerOutline(building, skyline);
  const tracked: TrackedTower[] = [];
  const trackedOsmIds = new Set<number>();
  /** OSM outlines a tower is drawn on: left out of the city. */
  const towerOsmIds = new Set<number>();
  /** OSM outlines that are a tower's base: drawn as the base. */
  const bases = new Map<number, TowerBase>();
  if (skyline) {
    for (const b of allBuildings) {
      const o = b.id === building.id ? outline : towerOutline(b, skyline);
      // A tracked building with no OSM outline in the skyline is drawn there
      // only on its own footprint, which places it exactly (a new tower OSM
      // does not have yet); without one, its box would be a guess.
      if (!o.feature && o.source !== "footprint") continue;
      tracked.push({ building: b, outline: o, height: configuredHeight(b) });
      if (!o.feature) continue;
      trackedOsmIds.add(o.feature.properties.osmId);
      // Its OSM outline is either the base it stands on, or the tower itself
      // (OSM's, or the one the skyline tagged under a footprint): drawn as
      // the tower, it is left out of the city, never drawn twice.
      if (o.base) bases.set(o.base.osmId, o.base);
      else towerOsmIds.add(o.feature.properties.osmId);
    }
  }
  const cityFeatures = (skyline?.features ?? []).flatMap((f): AnySkylineFeature[] => {
    if (!isBuildingFeature(f)) return [f];
    if (towerOsmIds.has(f.properties.osmId)) return [];
    const base = bases.get(f.properties.osmId);
    if (base === undefined) return [f];
    // A base stands on the ground, at its own height: OSM's levels for the lot are the tower's.
    const { levels: _levels, ...properties } = f.properties;
    // A base with its own outline is drawn on it, in the lot's place.
    const geometry =
      base.source === "outline"
        ? { type: "Polygon" as const, coordinates: [[...base.ring, base.ring[0]!]] }
        : f.geometry;
    return [{ ...f, geometry, properties: { ...properties, height: base.heightM, minHeight: 0 } }];
  });

  const center = ringCentroid(outline.ring);
  const radius = Math.max(...outline.ring.map((p) => Math.hypot(p[0] - center[0], p[1] - center[1])));
  return {
    building,
    ring: outline.ring,
    center,
    radius,
    height: configuredHeight(building),
    outline,
    feature: outline.feature,
    tracked,
    trackedOsmIds,
    baseOsmIds: new Set(bases.keys()),
    cityFeatures,
    groundRing: groundOutline(outline),
  };
}

/**
 * A tower's outline and its base's, joined. The join moves a corner by up to
 * 25 cm onto the other part's corners and edges: it can drop a sliver
 * narrower than about 50 cm between them, or snap an overlap that a corner
 * reaches less than 25 cm into to a touch at that corner, leaving two
 * outlines. So a join is taken only where it is one outline that takes in the
 * ground at least half a metre inside each part, on a 1 m grid (takesIn:
 * ground it left out is always found where it is 2 m wide and 2 m deep), and
 * leaves no corner of either part more than half a metre out (keepsCorners,
 * as takesIn lets ground under half a metre deep go). Where it fails, the
 * parts are joined exactly, as drawn; where that fails too (parts drawn a few
 * centimetres apart), they are joined at 25 cm with each part's own corners
 * that near taken as one where the other part has a corner beside the one
 * they are taken to, as where a wall steps a few centimetres beside the
 * other part's corner. There,
 * that join pinches shut a neck of either part narrower than 25 cm, and drops
 * a fin or strip that narrow whole: the checks refuse it then. Where it fails
 * as well, their convex hull is taken.
 */
function groundOutline(outline: TowerOutline): Vec2[] {
  const rings = [outline.ring, ...(outline.base ? [outline.base.ring] : [])];
  const joins: [snapM: number, mergeOwnCorners: boolean | "beside another"][] = [
    [0.25, false],
    [0, false],
    [0.25, "beside another"],
  ];
  for (const [snapM, mergeOwnCorners] of joins) {
    const joined = unionOutlines(rings, snapM, { mergeOwnCorners });
    if (joined.length === 1 && rings.every((r) => takesIn(joined[0]!, r) && keepsCorners(joined[0]!, r))) return joined[0]!;
  }
  return convexHull(rings.flat());
}

/** How far out of the joined ground a part's corner may lie: as far in as takesIn lets a part's walls be moved. */
const CORNER_SLACK_M = 0.5;

/**
 * Whether every corner of `part` lies in `ground` or within half a metre of
 * it. A fin or strip of a part narrower than a metre holds no point of
 * takesIn's grid half a metre in from its walls, so ground that leaves it out
 * passes that check: its far corners do not pass this one.
 */
export function keepsCorners(ground: Vec2[], part: Vec2[]): boolean {
  return part.every((p) => pointInRing(p, ground) || distanceToRing(p, ground) <= CORNER_SLACK_M);
}

/**
 * Whether `ground` takes in every point at least half a metre inside `part`,
 * sampled on a 1 m grid. So ground it leaves out is found wherever a wing 2 m
 * wide and 2 m deep is cut from a part's corner, or a strip 2 m deep from its
 * wall, at any angle; a sliver less than half a metre deep along a wall is
 * kept.
 */
export function takesIn(ground: Vec2[], part: Vec2[]): boolean {
  const [xs, ys] = [part.map((p) => p[0]), part.map((p) => p[1])];
  for (let x = Math.min(...xs) + 0.5; x < Math.max(...xs); x += 1) {
    for (let y = Math.min(...ys) + 0.5; y < Math.max(...ys); y += 1) {
      const p: Vec2 = [x, y];
      if (!pointInRing(p, ground) && pointInRing(p, part) && distanceToRing(p, part) >= 0.5) return false;
    }
  }
  return true;
}

/** How far a point lies from a ring's nearest edge. */
function distanceToRing(p: Vec2, ring: readonly Vec2[]): number {
  return Math.min(
    ...ring.map((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const length2 = dx * dx + dy * dy;
      const t = length2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2)) : 0;
      return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
    }),
  );
}

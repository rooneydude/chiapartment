import { makeProjector } from "./geo";
import { makeBoxRing, normalizeRing, ringCentroid, type Vec2 } from "./placement";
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
 * around it as the 3D scene draws it. Pure data, no three.js: the scene and
 * the unit-map generator read the same outline.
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

/** The lot a tower stands on, drawn as its base. */
export interface TowerBase {
  /** The lot's OSM outline in plan metres: CCW, not closed. */
  ring: Vec2[];
  heightM: number;
  osmId: number;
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
  /** The building's OSM outline (the tower's, or with a footprint the lot's); null when none matched. */
  feature: SkylineFeature | null;
  /** With a footprint and an OSM outline: the lot, drawn as the tower's base. */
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

  if (g.footprint) {
    return {
      ring: normalizeRing(g.footprint.map(([lon, lat]) => projector.toLocal(lon, lat))),
      source: "footprint",
      feature,
      base:
        feature && osmRing && g.baseHeightM !== undefined
          ? { ring: osmRing, heightM: g.baseHeightM, osmId: feature.properties.osmId }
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
  /** The building's OSM outline (its tower's or its lot's); null when it stands on the fallback box. */
  feature: SkylineFeature | null;
  /** Every tracked building with an OSM outline in the skyline (this one included): drawn as towers. */
  tracked: readonly TrackedTower[];
  /** Every OSM outline that belongs to a tracked building, as its tower or its base: never labelled as a landmark. */
  trackedOsmIds: ReadonlySet<number>;
  /**
   * The skyline's features as the city draws them around the towers: a
   * tower's own OSM outline is left out (the tower is drawn on its own), and
   * a lot outline that is a tower's base stands at the base's height. Empty
   * without a skyline.
   */
  cityFeatures: AnySkylineFeature[];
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
  /** OSM outlines that are a tower's base: their height in the city. */
  const baseHeights = new Map<number, number>();
  if (skyline) {
    for (const b of allBuildings) {
      const o = b.id === building.id ? outline : towerOutline(b, skyline);
      // A tracked building outside the skyline's area is not drawn there.
      if (!o.feature) continue;
      tracked.push({ building: b, outline: o, height: configuredHeight(b) });
      trackedOsmIds.add(o.feature.properties.osmId);
      if (o.base) baseHeights.set(o.base.osmId, o.base.heightM);
      else if (o.source === "osm") towerOsmIds.add(o.feature.properties.osmId);
    }
  }
  const cityFeatures = (skyline?.features ?? []).flatMap((f): AnySkylineFeature[] => {
    if (!isBuildingFeature(f)) return [f];
    if (towerOsmIds.has(f.properties.osmId)) return [];
    const heightM = baseHeights.get(f.properties.osmId);
    if (heightM === undefined) return [f];
    // A base stands on the ground, at its own height: OSM's levels for the lot are the tower's.
    const { levels: _levels, ...properties } = f.properties;
    return [{ ...f, properties: { ...properties, height: heightM, minHeight: 0 } }];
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
    cityFeatures,
  };
}

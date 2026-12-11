import type { Facing, UnitMapSidecar, UnitPositionEntry } from "./types";

const FACINGS: readonly string[] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

/**
 * A unit map as it may be used, or null: a file in another version of the
 * format (version 1 placed apartments by fitting a floor-plan picture to the
 * OpenStreetMap outline, and put some on the wrong side), one for another
 * building, or no unit map at all. An entry that is not a usable position is
 * left out; the rest stay. No zod: the dashboard's start-up code loads this.
 */
export function readUnitMap(raw: unknown, buildingId: string): UnitMapSidecar | null {
  if (!isRecord(raw) || raw["schemaVersion"] !== 2 || raw["buildingId"] !== buildingId) return null;
  const given = raw["units"];
  if (!isRecord(given)) return null;
  // No prototype: an apartment called "constructor" is looked up like any other.
  const units = Object.create(null) as Record<string, UnitPositionEntry>;
  for (const [unit, e] of Object.entries(given)) {
    if (!isRecord(e)) continue;
    const { lon, lat, facing, floor, floorLabel } = e;
    if (typeof lon !== "number" || !Number.isFinite(lon) || Math.abs(lon) > 180) continue;
    if (typeof lat !== "number" || !Number.isFinite(lat) || Math.abs(lat) > 90) continue;
    if (typeof floor !== "number" || !Number.isInteger(floor)) continue;
    if (facing !== undefined && (typeof facing !== "string" || !FACINGS.includes(facing))) continue;
    units[unit] = {
      lon,
      lat,
      floor,
      ...(facing === undefined ? {} : { facing: facing as Facing }),
      ...(typeof floorLabel === "string" && floorLabel !== "" ? { floorLabel } : {}),
    };
  }
  return { ...(raw as unknown as UnitMapSidecar), units };
}

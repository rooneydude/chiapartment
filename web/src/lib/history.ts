import type { BuildingHistory, UnitListing } from "../../../shared/src/types";

/**
 * The card's sparkline: for each run, the lowest rent among the listings
 * shown now in the sizes being shopped for, each followed back through its
 * own price history (an apartment's, or a floor-plan row's). With no sizes
 * chosen (`focus` null), every apartment ever listed counts. Runs with
 * nothing to show are left out.
 *
 * Before `readSince` the site was read another way (see methodChanges): an
 * apartment listed now may have been part of a floor plan's row then, so
 * that plan's line stands in for it. Without it, a building that went from
 * plan rows to apartments would have its past drawn from the few apartments
 * both readings list (Stead 220's penthouses), and the line would step at
 * the change for no reason in the market.
 */
export function cheapestPerRun(
  history: Pick<BuildingHistory, "runs" | "perUnit" | "perFloorplan" | "readSince">,
  units: readonly Pick<UnitListing, "unitNumber" | "floorplanName">[],
  focus: readonly number[] | null,
): number[] {
  const unitNumbers = new Set(units.map((u) => u.unitNumber).filter((n): n is string => n !== null));
  // Listings without a unit number (a site that lists floor-plan stacks)
  // keep their history per plan. They count alongside the numbered ones: a
  // building with one numbered penthouse must not have its whole sparkline
  // drawn from that penthouse.
  const planRows = new Set(units.filter((u) => u.unitNumber === null).map((u) => u.floorplanName));
  const plansOfAll = new Set(units.map((u) => u.floorplanName));
  const readSince = history.readSince !== undefined ? Date.parse(history.readSince) : null;
  const mins: number[] = [];
  for (const t of history.runs) {
    const readAnotherWay = readSince !== null && Date.parse(t) < readSince;
    let min = Infinity;
    for (const [unitNumber, series] of Object.entries(history.perUnit)) {
      if (focus !== null && !unitNumbers.has(unitNumber)) continue;
      for (const p of series) if (p.t === t && p.price < min) min = p.price;
    }
    for (const [plan, series] of Object.entries(history.perFloorplan)) {
      if (!planRows.has(plan) && !(readAnotherWay && plansOfAll.has(plan))) continue;
      for (const p of series) if (p.t === t && p.minPrice < min) min = p.minPrice;
    }
    if (Number.isFinite(min)) mins.push(min);
  }
  return mins;
}

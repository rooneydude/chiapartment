import { describe, expect, it } from "vitest";
import type { UnitListing } from "../../shared/src/types";
import type { UnitMark } from "../../shared/src/unitLayout";
import { moveIn } from "../src/lib/format";
import { markLabelParts, type MarkState } from "../src/three/unitMarks";

/** A listed apartment's mark, not placed on the tower: only its label is looked at. */
function marked(extra: Partial<UnitListing>): MarkState {
  const listing: UnitListing = {
    unitNumber: "0102",
    floorplanName: "P2",
    beds: 2,
    baths: 1,
    sqft: 900,
    price: 3100,
    availableDate: "2026-12-15",
    ...extra,
  };
  const mark: UnitMark = {
    key: "u:0102",
    unitNumber: "0102",
    kind: "unplaced",
    confidence: "none",
    floor: null,
    zMin: null,
    zMax: null,
    facing: null,
    normal: null,
    center: null,
    tangent: null,
    widthM: 4,
  };
  return {
    mark,
    size: 2,
    moveIn: moveIn(listing, "2026-12-12T15:00:00Z"),
    inFilter: true,
    look: "outline",
    color: "#ffffff",
    select: { kind: "unit", unit: "0102" },
    source: "unit",
    listing,
  };
}

/** The price in a mark's label: its third piece, after the apartment and its size. */
const priceIn = (s: MarkState, leaseTerm: number | null) => markLabelParts(s, leaseTerm)[2];

describe("a mark's label", () => {
  it("gives the price for the lease length chosen as the table does: a range advertised for it whole, a lease-table price as one figure", () => {
    // A range advertised for 12 months, with no lease table: the range, whether or not 12 months is chosen.
    const ranged = marked({ priceMax: 3400, leaseTermMonths: 12 });
    expect(markLabelParts(ranged, 12)).toEqual(["#0102", "2 BR", "$3,100–$3,400 @12mo", "Dec 15", "not placed on the tower"]);
    expect(priceIn(ranged, null)).toBe("$3,100–$3,400");
    // No price for 18 months: the advertised one, with no length on it.
    expect(priceIn(ranged, 18)).toBe("$3,100–$3,400");
    // The lease table's own price for a length, the advertised one too, is one figure.
    const tabled = marked({
      priceMax: 3400,
      leaseTermMonths: 12,
      leaseTerms: [
        { months: 12, price: 3150 },
        { months: 18, price: 3000 },
      ],
    });
    expect(priceIn(tabled, 12)).toBe("$3,150 @12mo");
    expect(priceIn(tabled, 18)).toBe("$3,000 @18mo");
    expect(priceIn(tabled, null)).toBe("$3,100–$3,400");
    // One price advertised: one figure.
    expect(priceIn(marked({ leaseTermMonths: 12 }), 12)).toBe("$3,100 @12mo");
  });
});

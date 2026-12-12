import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "../state/store";

const BED_OPTIONS = [0, 1, 2, 3];

/** Said of a floor box holding text that is not a number: the browser reads it as empty. */
const UNREADABLE_FLOOR = "Not a number, so this box filters nothing";

const MOVE_IN_OPTIONS: { value: number | null; label: string }[] = [
  { value: null, label: "Any move-in date" },
  { value: 0, label: "Available now" },
  { value: 30, label: "Within 30 days" },
  { value: 60, label: "Within 60 days" },
  { value: 90, label: "Within 90 days" },
];

export default function Filters({
  maxFloor,
  leaseTerms,
  focusBeds,
  namedFloors,
}: {
  maxFloor: number;
  /** Lease lengths any listed unit publishes a price for (empty = none do). */
  leaseTerms: number[];
  /** The bed counts the building opens pre-filtered to, if any. */
  focusBeds: number[] | null;
  /** Floors the building names rather than numbers → the storey they are (Exhibit's { "4M": 5 }). */
  namedFloors?: Record<string, number> | undefined;
}) {
  const bedsFilter = useStore((s) => s.bedsFilter);
  const toggleBeds = useStore((s) => s.toggleBeds);
  const setBedsFilter = useStore((s) => s.setBedsFilter);
  const moveInWithin = useStore((s) => s.moveInWithin);
  const setMoveInWithin = useStore((s) => s.setMoveInWithin);
  const leaseTerm = useStore((s) => s.leaseTerm);
  const setLeaseTerm = useStore((s) => s.setLeaseTerm);
  const floorMin = useStore((s) => s.floorMin);
  const floorMax = useStore((s) => s.floorMax);
  const setFloorRange = useStore((s) => s.setFloorRange);

  // A floor box holding text that is not a number (letters, or a number too large to hold, 1e999)
  // reads as empty: no floor is filtered by it, though the text stays in view. The box is marked so
  // while the text is there, as the box itself says: read after each change typed in it, and after
  // each render, which can write a floor over the text (one clicked in the 3D view). "Show
  // everything" clears the text with the filters, by putting in fresh boxes.
  const lowestBox = useRef<HTMLInputElement>(null);
  const highestBox = useRef<HTMLInputElement>(null);
  const [unreadable, setUnreadable] = useState({ lowest: false, highest: false });
  const [boxes, setBoxes] = useState(0);
  const readBoxes = useCallback(() => {
    const now = {
      lowest: lowestBox.current?.validity.badInput ?? false,
      highest: highestBox.current?.validity.badInput ?? false,
    };
    setUnreadable((was) => (was.lowest === now.lowest && was.highest === now.highest ? was : now));
  }, []);
  useLayoutEffect(readBoxes);

  // A floor the building names (Exhibit's mezzanine, "4M") is filtered as the
  // storey it is, counted up from the ground: say so where the floors are typed.
  const named = Object.entries(namedFloors ?? {}).sort((a, b) => a[1] - b[1]);
  const floorHint =
    named.length > 0
      ? `Floors are counted up from the ground: ${named.map(([name, storey]) => `${name} is floor ${storey}`).join(", ")}`
      : undefined;

  // The lease-length choice hides nothing, but it re-prices the table: "show
  // everything" puts that back to the advertised rent too.
  const anyFilter =
    bedsFilter !== null ||
    moveInWithin !== null ||
    floorMin !== null ||
    floorMax !== null ||
    unreadable.lowest ||
    unreadable.highest ||
    leaseTerm !== null;
  const focusBuckets = focusBeds ? [...new Set(focusBeds.map((b) => Math.min(b, 3)))] : null;

  return (
    <div className="filters">
      <button
        className={`chip${bedsFilter === null ? " on" : ""}`}
        aria-pressed={bedsFilter === null}
        onClick={() => setBedsFilter(null)}
        title="Show every bedroom count"
      >
        All beds
      </button>
      {BED_OPTIONS.map((b) => (
        <button
          key={b}
          className={`chip${bedsFilter?.includes(b) ? " on" : ""}`}
          aria-pressed={bedsFilter?.includes(b) ?? false}
          onClick={() => toggleBeds(b)}
        >
          {b === 0 ? "Studio" : b === 3 ? "3+ BR" : `${b} BR`}
        </button>
      ))}
      <span className="sep" />
      <label>
        Move-in{" "}
        <select
          value={moveInWithin === null ? "any" : String(moveInWithin)}
          onChange={(e) =>
            setMoveInWithin(e.target.value === "any" ? null : Number(e.target.value))
          }
        >
          {MOVE_IN_OPTIONS.map((o) => (
            <option key={o.label} value={o.value === null ? "any" : String(o.value)}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {leaseTerms.length > 0 && (
        <label title="Price the table for a specific lease length (where the site publishes per-term prices)">
          Lease{" "}
          <select
            value={leaseTerm === null ? "site" : String(leaseTerm)}
            onChange={(e) => setLeaseTerm(e.target.value === "site" ? null : Number(e.target.value))}
          >
            <option value="site">As advertised</option>
            {leaseTerms.map((t) => (
              <option key={t} value={t}>
                {t} months
              </option>
            ))}
          </select>
        </label>
      )}
      <span className="sep" />
      <label title={floorHint}>
        Floor{" "}
        <input
          key={`lowest-${boxes}`}
          ref={lowestBox}
          type="number"
          min={1}
          max={maxFloor}
          placeholder="1"
          aria-label="Lowest floor"
          aria-invalid={unreadable.lowest || undefined}
          title={unreadable.lowest ? UNREADABLE_FLOOR : undefined}
          value={floorMin ?? ""}
          onInput={readBoxes}
          onChange={(e) =>
            setFloorRange(e.target.value === "" ? null : Number(e.target.value), floorMax)
          }
        />
      </label>
      <label title={floorHint}>
        to{" "}
        <input
          key={`highest-${boxes}`}
          ref={highestBox}
          type="number"
          min={1}
          max={maxFloor}
          placeholder={String(maxFloor)}
          aria-label="Highest floor"
          aria-invalid={unreadable.highest || undefined}
          title={unreadable.highest ? UNREADABLE_FLOOR : undefined}
          value={floorMax ?? ""}
          onInput={readBoxes}
          onChange={(e) =>
            setFloorRange(floorMin, e.target.value === "" ? null : Number(e.target.value))
          }
        />
      </label>
      {anyFilter && (
        <button
          className="chip"
          onClick={() => {
            setFloorRange(null, null);
            setBedsFilter(null);
            setMoveInWithin(null);
            setLeaseTerm(null);
            // Text that is not a number reads as empty, so the range set empty leaves it in its
            // box: fresh boxes clear it.
            setBoxes((n) => n + 1);
          }}
        >
          ✕ show everything
        </button>
      )}
      {focusBuckets && bedsFilter === null && (
        <button className="chip" onClick={() => setBedsFilter(focusBuckets)}>
          ↺ my beds only
        </button>
      )}
    </div>
  );
}

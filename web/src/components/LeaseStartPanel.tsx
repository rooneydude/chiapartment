import { useState } from "react";
import { Link } from "react-router-dom";
import {
  isNearStart,
  NEAR_START_AFTER_DAYS,
  NEAR_START_BEFORE_DAYS,
  startCandidates,
  startFitWords,
  startOutlook,
  type StartCandidate,
} from "../../../shared/src/leaseStart";
import { chicagoDate, daysBetween, isIsoDay } from "../../../shared/src/time";
import type { BuildingConfig, BuildingHistory } from "../../../shared/src/types";
import { bedsLabel, longDate, moveIn, priceLabel } from "../lib/format";
import { useStore } from "../state/store";

interface Row {
  building: BuildingConfig;
  history: BuildingHistory;
}

/** How many of the closest listings are shown while none is near the start day. */
const CLOSEST_SHOWN = 6;

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/**
 * "For a lease starting Jul 19, 2027": which listings can start near that
 * day, or — for most of the year — that none can yet, how close the closest
 * are, and when listings for that day should appear, going by how far ahead
 * of a move-in day these buildings have listed apartments so far.
 *
 * The day is the tracker's own (buildings.json) unless the reader sets
 * another in this browser.
 */
export default function LeaseStartPanel({
  rows,
  focus,
  trackerStart,
}: {
  rows: Row[];
  focus: number[] | null;
  trackerStart: string | null;
}) {
  const own = useStore((s) => s.leaseStart);
  const setOwn = useStore((s) => s.setLeaseStart);
  const [editing, setEditing] = useState(false);
  const start = own ?? trackerStart;
  const today = chicagoDate(new Date());

  const picker = (
    <span className="start-edit">
      <label>
        <span className="start-edit-label">Lease starts</span>
        <input
          type="date"
          value={start ?? ""}
          min={today}
          onChange={(e) => {
            if (isIsoDay(e.target.value)) setOwn(e.target.value);
          }}
        />
      </label>
      {own !== null && trackerStart !== null && own !== trackerStart && (
        <button
          className="retry-btn"
          onClick={() => {
            setOwn(null);
            setEditing(false);
          }}
        >
          Back to {longDate(trackerStart)}
        </button>
      )}
      {start !== null && (
        <button className="retry-btn" onClick={() => setEditing(false)}>
          Done
        </button>
      )}
    </span>
  );

  if (start === null) {
    return (
      <section className="panel start-panel" aria-label="Your lease start date">
        <div className="start-head">
          <h2>When does your lease start?</h2>
        </div>
        <p className="start-text">
          Set the day, and the tracker shows how close each listing’s move-in date is to it and when listings for that day
          should appear.
        </p>
        {picker}
      </section>
    );
  }

  const untilStart = daysBetween(today, start);
  const sizes = focus === null ? "apartments" : focus.map(bedsLabel).join(" and ");
  const candidates = startCandidates(
    rows
      .filter((r) => r.history.latest !== null)
      .map((r) => ({ building: r.building, asOf: r.history.latest!.timestamp, units: r.history.latest!.units })),
    focus,
    start,
  );
  const dated = candidates.filter((c) => c.fit.daysBefore !== null);
  const near = dated.filter((c) => isNearStart(c.fit));
  const undated = candidates.length - dated.length;
  /** The listing with the latest move-in day on the market: how far ahead the market looks today. */
  const furthest = dated.reduce<StartCandidate<BuildingConfig> | null>(
    (best, c) => (best === null || c.fit.moveInDay! > best.fit.moveInDay! ? c : best),
    null,
  );

  // How far ahead of a move-in day these buildings have listed apartments, all of them together.
  const leads = rows.flatMap((r) => r.history.listingLead?.days ?? []);
  const outlook = startOutlook(start, leads);
  const leadSince = rows
    .map((r) => r.history.listingLead?.since ?? null)
    .filter((d): d is string => d !== null)
    .sort()[0];

  /** "146 days before", "on your start date", "6 days after": the header says against what. */
  const against = (daysBefore: number | null): string => startFitWords(daysBefore).replace(/ your start$/, "");
  const table = (items: StartCandidate<BuildingConfig>[]) => (
    <div className="tbl-wrap start-tbl-wrap">
      <table className="units start-table">
        <thead>
          <tr>
            <th>Apartment</th>
            <th className="num">Rent</th>
            <th title="The earliest move-in date the site gives, and how many days that is before or after the day your lease is to start">
              Move-in
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((c) => {
            const u = c.unit;
            const mi = moveIn(u, c.asOf);
            return (
              <tr key={`${c.building.id}:${u.unitNumber ?? u.floorplanName}:${u.beds}`}>
                <td>
                  <Link className="unit-link" to={`/b/${c.building.id}`}>
                    {c.building.name}
                    {u.unitNumber ? ` #${u.unitNumber}` : ` · ${u.floorplanName}`}
                  </Link>
                  <div className="start-minor">
                    {bedsLabel(u.beds)}
                    {u.planType ? ` · ${u.planType}` : ""}
                    {u.sqft ? ` · ${u.sqft} sqft` : ""}
                  </div>
                </td>
                <td className="num">
                  {priceLabel(u.price, u.priceMax)}
                  {u.leaseTermMonths != null ? <div className="start-minor">{u.leaseTermMonths}-mo lease</div> : null}
                </td>
                <td title={mi.title}>
                  {mi.kind === "now" ? "Now" : mi.label}
                  <div className="start-minor">{against(c.fit.daysBefore)}</div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  return (
    <section className="panel start-panel" aria-label="Your lease start date">
      <div className="start-head">
        <h2>
          For a lease starting <strong>{longDate(start)}</strong>
        </h2>
        <span className="start-when">
          {untilStart > 0 ? `${plural(untilStart, "day")} from today` : untilStart === 0 ? "today" : "that day has passed"}
          {own !== null && trackerStart !== null && own !== trackerStart ? " · your own date, kept in this browser" : ""}
        </span>
        {editing ? (
          picker
        ) : (
          <button className="retry-btn" onClick={() => setEditing(true)}>
            Change date
          </button>
        )}
      </div>

      {untilStart < 0 ? (
        <p className="start-text">That day has passed. Change the date to see how the market sits against a new one.</p>
      ) : (
        <>
          {near.length > 0 ? (
            <>
              <p className="start-text">
                <strong>
                  {plural(near.length, "listed apartment")} can start near that date
                </strong>{" "}
                — free up to {NEAR_START_BEFORE_DAYS} days before it, or up to {NEAR_START_AFTER_DAYS} days after. Closest
                first.
              </p>
              {table(near)}
            </>
          ) : (
            <p className="start-text">
              <strong>Nothing on the market yet can start near that date.</strong>{" "}
              {furthest !== null ? (
                <>
                  The latest move-in date listed today is {longDate(furthest.fit.moveInDay!)} ({furthest.building.name}
                  {furthest.unit.unitNumber ? ` #${furthest.unit.unitNumber}` : ""}), {startFitWords(furthest.fit.daysBefore)}.
                </>
              ) : (
                <>No listing of these sizes has a move-in date on record.</>
              )}
            </p>
          )}

          <p className="start-text">
            <strong>When to expect them.</strong>{" "}
            {outlook !== null ? (
              <>
                The tracker has watched {plural(outlook.samples, "apartment")} come onto the market in these buildings
                with a move-in date still ahead{leadSince ? ` (since ${longDate(leadSince)})` : ""}. None was listed more
                than {outlook.longestDays} days ahead, and half were listed {outlook.medianDays} days ahead or more. On that
                record, apartments for a {longDate(start)} start{" "}
                {outlook.firstFrom > today ? (
                  <>
                    begin to appear around <strong>{longDate(outlook.firstFrom)}</strong>
                  </>
                ) : (
                  <>
                    have been coming onto the market since about <strong>{longDate(outlook.firstFrom)}</strong>
                  </>
                )}
                , and about half of them {outlook.halfBy > today ? "are" : "were"} out by{" "}
                <strong>{longDate(outlook.halfBy)}</strong>.
              </>
            ) : (
              <>
                The tracker has not yet watched enough apartments being listed with a future move-in date to say (
                {leads.length} so far).
              </>
            )}
          </p>
          <details className="start-details">
            <summary>How far ahead each building lists</summary>
            <ul>
              {rows.map(({ building, history }) => {
                const lead = history.listingLead;
                const days = lead?.days ?? [];
                return (
                  <li key={building.id}>
                    <strong>{building.name}</strong>:{" "}
                    {days.length > 0
                      ? `${days[0] === days[days.length - 1] ? `${days[0]}` : `${days[0]} to ${days[days.length - 1]}`} days ahead (${plural(days.length, "listing")} watched)`
                      : building.publishes?.moveInDate === false
                        ? "its site publishes no move-in dates"
                        : "no listing with a future move-in date watched yet"}
                    {lead && lead.listedWhenFree > 0 ? ` · ${lead.listedWhenFree} first listed when already free` : ""}
                  </li>
                );
              })}
            </ul>
          </details>

          {near.length === 0 && dated.length > 0 && (
            <>
              <p className="start-text start-sub">
                Closest to your date today, among the {sizes} listed — what the latest move-in dates on offer cost now:
              </p>
              {table(dated.slice(0, CLOSEST_SHOWN))}
            </>
          )}
          <p className="start-note">
            Each rent is what the site advertises today for the move-in date shown; a site prices a later start only once
            it lists one. “Near” is a rule of thumb: how long a building will hold an apartment is its own decision.
            {undated > 0 ? ` ${plural(undated, "listing")} of these sizes ${undated === 1 ? "has" : "have"} no move-in date on record and ${undated === 1 ? "is" : "are"} left out here.` : ""}
          </p>
        </>
      )}
    </section>
  );
}

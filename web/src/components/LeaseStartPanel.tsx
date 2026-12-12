import { useState } from "react";
import { Link } from "react-router-dom";
import {
  isNearStart,
  NEAR_START_AFTER_DAYS,
  NEAR_START_BEFORE_DAYS,
  quantile,
  recordCoversSeason,
  type StartCandidate,
  startCandidates,
  startFitWords,
  startInForce,
  startOutlook,
} from "../../../shared/src/leaseStart";
import { priceAtTerm } from "../../../shared/src/listing";
import { addDays, chicagoDate, daysBetween, isIsoDay } from "../../../shared/src/time";
import type { BuildingConfig, BuildingHistory } from "../../../shared/src/types";
import { bedsLabel, longDate, LOWEST_POSSIBLE_RENT, money, moveIn, priceLabel, shortDate } from "../lib/format";
import { siteWords } from "../lib/siteWords";
import { useStore } from "../state/store";

interface Row {
  building: BuildingConfig;
  history: BuildingHistory;
}

/** How many of the closest listings are shown while none is near the start day. */
const CLOSEST_SHOWN = 6;
/** A record of fewer first listings than this is called small where it is quoted. */
const SMALL_RECORD = 30;
/** "March": the month a day falls in. */
const monthName = (day: string): string =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** "studio", "2 BR": a size inside a sentence. */
const sizeName = (beds: number): string => (beds === 0 ? "studio" : `${beds} BR`);
/** "a, b and c". */
const listed = (items: string[]): string =>
  items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/**
 * "For a lease starting Jul 19, 2027": which listings of the sizes shopped
 * for can start near that day, or — for most of the year — that none can
 * yet, how close the closest are and what they cost, and when listings for
 * that day should appear, going by how far ahead of a move-in day these
 * buildings have listed apartments so far.
 *
 * The day is the tracker's own (buildings.json) unless the reader sets
 * another in this browser — and the tracker's again once the reader's has
 * passed (startInForce). The phone alert goes by the tracker's alone, and by
 * none once that has passed.
 */
export default function LeaseStartPanel({
  rows,
  focus,
  trackerStart,
  compareTerm,
}: {
  rows: Row[];
  focus: number[] | null;
  trackerStart: string | null;
  /** The lease length the owner compares prices at (focus.compareLeaseTermMonths). */
  compareTerm: number;
}) {
  const own = useStore((s) => s.leaseStart);
  const setOwn = useStore((s) => s.setLeaseStart);
  const [editing, setEditing] = useState(false);
  /** What is in the date field while it is being typed in; null = the day in force. */
  const [draft, setDraft] = useState<string | null>(null);
  const today = chicagoDate(new Date());
  // The reader's own day, unless it has passed and the tracker's has not.
  const inForce = startInForce(own, trackerStart, today);
  const start = inForce.day;
  const closePicker = () => {
    setDraft(null);
    setEditing(false);
  };
  const ownDay = inForce.own && trackerStart !== null && start !== trackerStart;
  /** The reader's own day is known to this browser only; the phone alert goes by the tracker's while that is ahead, or by none. */
  const ownNote =
    !inForce.own || start === trackerStart
      ? ""
      : trackerStart === null
        ? " · kept in this browser (the phone alert has no start date to go by)"
        : trackerStart < today
          ? ` · your own date, kept in this browser (the tracker’s, ${longDate(trackerStart)}, has passed: the phone alert goes by no date now)`
          : ` · your own date, kept in this browser (the phone alert goes by the tracker’s, ${longDate(trackerStart)})`;

  const picker = (
    <span className="start-edit">
      <label>
        <span className="start-edit-label">Lease starts</span>
        <input
          type="date"
          value={draft ?? start ?? ""}
          min={today}
          onChange={(e) => {
            const day = e.target.value;
            setDraft(day);
            // The field stays where it is until the reader is done with it.
            setEditing(true);
            // A year typed digit by digit passes through the years 2, 20 and 202:
            // only a whole day, today or later, is taken as the start day.
            if (isIsoDay(day) && day >= today) setOwn(day);
          }}
        />
      </label>
      {draft !== null && isIsoDay(draft) && draft >= "1000" && draft < today && (
        <span className="start-edit-note">That day has passed: it is not taken.</span>
      )}
      {ownDay && (
        <button
          className="retry-btn"
          onClick={() => {
            setOwn(null);
            closePicker();
          }}
        >
          Back to {longDate(trackerStart)}
        </button>
      )}
      {own !== null && trackerStart === null && (
        <button
          className="retry-btn"
          onClick={() => {
            setOwn(null);
            closePicker();
          }}
        >
          Clear date
        </button>
      )}
      {start !== null && (
        <button className="retry-btn" onClick={closePicker}>
          Done
        </button>
      )}
    </span>
  );

  const untilStart = start === null ? null : daysBetween(today, start);
  // One head whether a day is set or not, so the date field stays in place (and keeps the cursor) while a day is typed.
  const head = (
    <div className="start-head">
      <h2>
        {start === null ? (
          "When does your lease start?"
        ) : (
          <>
            For a lease starting <strong>{longDate(start)}</strong>
          </>
        )}
      </h2>
      {/* An empty slot when no day is set: the date field keeps its place in the head either way. */}
      {untilStart !== null && (
        <span className="start-when">
          {untilStart > 0 ? `${plural(untilStart, "day")} from today` : untilStart === 0 ? "today" : "that day has passed"}
          {ownNote}
        </span>
      )}
      {editing || start === null ? (
        picker
      ) : (
        <button className="retry-btn" onClick={() => setEditing(true)}>
          Change date
        </button>
      )}
    </div>
  );

  if (start === null || untilStart === null) {
    return (
      <section className="panel start-panel" aria-label="Your lease start date">
        {head}
        <p className="start-text">
          Set the day, and the tracker shows how close each listing’s move-in date is to it and when listings for that day
          should appear.
        </p>
      </section>
    );
  }

  /** "studio or 2 BR", or "apartment" when every size is shopped for. */
  const aSize = focus === null ? "apartment" : focus.map(sizeName).join(" or ");
  const candidates = startCandidates(
    rows
      .filter((r) => r.history.latest !== null)
      .map((r) => ({ building: r.building, asOf: r.history.latest!.timestamp, units: r.history.latest!.units })),
    focus,
    start,
    // An apartment that is free now is free from the reader's today, not from the day it was last read.
    today,
  );
  const dated = candidates.filter((c) => c.fit.daysBefore !== null);
  const near = dated.filter((c) => isNearStart(c.fit));
  const undated = candidates.length - dated.length;
  /** The listings the panel's table shows. */
  const shown = near.length > 0 ? near : dated.slice(0, CLOSEST_SHOWN);
  /** Buildings in that table whose site calls the rent it advertises for each apartment the lowest possible for it. */
  const lowestAt = [...new Set(shown.filter((c) => c.building.publishes?.rentIsLowest).map((c) => c.building.name))];
  /** The listing with the latest move-in day among those sizes: how far ahead their market looks today. */
  const furthest = dated.reduce<StartCandidate<BuildingConfig> | null>(
    (best, c) => (best === null || c.fit.moveInDay! > best.fit.moveInDay! ? c : best),
    null,
  );

  // How far ahead of a move-in day these buildings have listed apartments (of any size), all of them together.
  const watched = rows
    .map((r) => ({ name: r.building.name, lead: r.history.listingLead }))
    .filter((b) => (b.lead?.days.length ?? 0) > 0);
  const leads = watched.flatMap((b) => b.lead!.days);
  const outlook = startOutlook(start, leads);
  const firstSeen = watched.map((b) => b.lead!.first!).sort()[0];
  const lastSeen = watched.map((b) => b.lead!.last!).sort().pop();
  const whenFree = rows.reduce((n, r) => n + (r.history.listingLead?.listedWhenFree ?? 0), 0);
  /** An apartment free at the early edge of "near" would be listed this much sooner. */
  const nearFrom = outlook !== null ? addDays(outlook.firstFrom, -NEAR_START_BEFORE_DAYS) : null;
  // What the record is worth: how many listings it rests on, and whether it has
  // yet seen the time of year in which apartments for the start day come out.
  const caveats: string[] = [];
  if (outlook !== null && outlook.samples < SMALL_RECORD) caveats.push("a small record");
  if (nearFrom && firstSeen && lastSeen && !recordCoversSeason(firstSeen, lastSeen, nearFrom, start)) {
    const months = monthName(nearFrom) === monthName(start) ? monthName(start) : `${monthName(nearFrom)} to ${monthName(start)}`;
    caveats.push(`none of it from ${months}, the time of year when apartments for that day would be listed`);
  }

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
            // The owner's comparison lease length, where the site prices it and advertises another.
            const atCompare = u.leaseTermMonths != null && u.leaseTermMonths !== compareTerm ? priceAtTerm(u, compareTerm) : null;
            return (
              <tr key={`${c.building.id}:${u.unitNumber ?? u.floorplanName}:${u.beds}`}>
                <td>
                  <Link className="unit-link" to={`/b/${c.building.id}`}>
                    {c.building.name}
                    {/* The site's own names for a plan and a type: a long run in one wraps rather than widen the table. */}
                    {u.unitNumber ? ` #${u.unitNumber}` : <> · {siteWords(u.floorplanName)}</>}
                  </Link>
                  <div className="start-minor">
                    {bedsLabel(u.beds)}
                    {u.planType ? <> · {siteWords(u.planType)}</> : null}
                    {u.sqft ? ` · ${u.sqft} sqft` : ""}
                  </div>
                </td>
                <td className="num">
                  {/* The site's claim is about the rent it advertises, not the comparison price below it. */}
                  <span title={c.building.publishes?.rentIsLowest ? LOWEST_POSSIBLE_RENT : undefined}>
                    {priceLabel(u.price, u.priceMax)}
                  </span>
                  {u.leaseTermMonths != null ? (
                    <div className="start-minor">
                      {u.leaseTermMonths}-mo lease
                      {atCompare !== null ? ` · ${compareTerm}-mo ${money(atCompare)}` : ""}
                    </div>
                  ) : null}
                </td>
                <td title={mi.title}>
                  {mi.kind === "now" ? "Now" : mi.label}
                  <div className="start-minor">{startFitWords(c.fit.daysBefore).replace(/ your start$/, "")}</div>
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
      {head}

      {untilStart < 0 ? (
        <p className="start-text">That day has passed. Change the date to see how the market sits against a new one.</p>
      ) : (
        <>
          {near.length > 0 ? (
            <>
              <p className="start-text">
                <strong>
                  {plural(near.length, "listed apartment")}
                  {focus === null ? "" : ` (${aSize})`} can start near that date
                </strong>{" "}
                — free up to {NEAR_START_BEFORE_DAYS} days before it, or up to {NEAR_START_AFTER_DAYS} days after. Closest
                first.
              </p>
              {table(near)}
            </>
          ) : (
            <p className="start-text">
              <strong>No {aSize} on the market yet can start near that date.</strong>{" "}
              {furthest !== null ? (
                <>
                  The latest move-in date listed today for {focus === null ? "any apartment" : `a ${aSize}`} is{" "}
                  {longDate(furthest.fit.moveInDay!)} ({furthest.building.name}
                  {furthest.unit.unitNumber ? ` #${furthest.unit.unitNumber}` : ""}), {startFitWords(furthest.fit.daysBefore)}.
                </>
              ) : (
                <>No listing of that kind has a move-in date on record.</>
              )}
            </p>
          )}

          <p className="start-text">
            <strong>When to expect them.</strong>{" "}
            {outlook !== null && firstSeen && lastSeen && nearFrom ? (
              <>
                The tracker has watched {plural(outlook.samples, "apartment")} of all sizes being listed with a move-in date
                still ahead — {listed(watched.map((b) => `${b.lead!.days.length} at ${b.name}`))} — between{" "}
                {longDate(firstSeen)} and {longDate(lastSeen)}
                {caveats.length > 0 ? `: ${caveats.join(", and ")}` : ""}. The longest notice was{" "}
                {outlook.longestDays} days; half had {outlook.medianDays} days or more. On that record, an apartment free on{" "}
                {longDate(start)} itself would be listed from about <strong>{longDate(outlook.firstFrom)}</strong>, and half of
                such apartments would have been listed by <strong>{longDate(outlook.halfBy)}</strong>. One free up to{" "}
                {NEAR_START_BEFORE_DAYS} days earlier, which this page also counts as near, would be listed up to a month
                sooner: from about <strong>{longDate(nearFrom)}</strong>.
                {nearFrom <= today ? " That day has come: such a listing can appear any day now." : ""}
                {whenFree > 0
                  ? ` (${plural(whenFree, "more apartment")} ${whenFree === 1 ? "was" : "were"} listed only once ${whenFree === 1 ? "it" : "they"} could be moved into.)`
                  : ""}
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
                const half = Math.round(quantile(days, 0.5) ?? 0);
                return (
                  <li key={building.id}>
                    <strong>{building.name}</strong>:{" "}
                    {days.length > 1
                      ? `${days[0]} to ${days[days.length - 1]} days ahead, half of them ${half} or more (${days.length} listings watched, ${shortDate(lead!.first!)} – ${longDate(lead!.last!)})`
                      : days.length === 1
                        ? `${days[0]} days ahead (1 listing watched, ${longDate(lead!.first!)})`
                        : building.publishes?.moveInDate === false
                          ? "its site publishes no move-in dates"
                          : "no listing with a future move-in date watched yet"}
                    {lead && lead.listedWhenFree > 0 ? ` · ${lead.listedWhenFree} listed only when already free` : ""}
                  </li>
                );
              })}
            </ul>
          </details>

          {near.length === 0 && dated.length > 0 && (
            <>
              <p className="start-text start-sub">
                Closest to your date today — what the latest move-in dates on offer for a {aSize} cost now:
              </p>
              {table(shown)}
            </>
          )}
          <p className="start-note">
            Each rent is what the site advertises today for the move-in date shown; a site prices a later start only once
            it lists one.
            {lowestAt.length > 0
              ? ` At ${listed(lowestAt)}, ${lowestAt.length === 1 ? "the site calls the rent it advertises" : "the sites call the rent they advertise"} for each apartment the lowest possible for it: the rent for a given move-in date and lease length, the one shown included, can be higher.`
              : ""}{" "}
            “Near” is a rule of thumb: how long a building will hold an apartment is its own decision. An
            apartment that is free now is counted from today.
            {undated > 0 ? ` ${plural(undated, "listing")} of these sizes ${undated === 1 ? "has" : "have"} no move-in date on record and ${undated === 1 ? "is" : "are"} left out here.` : ""}
          </p>
        </>
      )}
    </section>
  );
}

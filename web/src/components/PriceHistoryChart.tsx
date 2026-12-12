import { useMemo } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { BuildingHistory, MethodChange } from "../../../shared/src/types";
import { longDate, money, shortDate } from "../lib/format";
import { useStore } from "../state/store";

const SLOT_VARS = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `var(--series-${n})`);

/** "8 Sep 2026", or "15 – 18 Nov 2026"-style for a stretch of switches. */
function methodChangeDates(m: MethodChange): string {
  const from = longDate(m.t);
  const to = m.until ? longDate(m.until) : from;
  return from === to ? from : `${from} – ${to}`;
}
const MAX_PLAN_SERIES = 8;

interface TooltipRow {
  name: string;
  value: number;
  color: string;
}

function ChartTooltip({
  active,
  label,
  payload,
  termAt,
}: {
  active?: boolean;
  label?: number;
  payload?: { name?: string; value?: number | string; stroke?: string }[];
  /** series name → run time (ms) → lease term the price was quoted for. */
  termAt?: Map<string, Map<number, number>>;
}) {
  if (!active || !payload?.length || label === undefined) return null;
  const rows: TooltipRow[] = payload
    .filter((p) => typeof p.value === "number" && p.name)
    .map((p) => ({ name: p.name!, value: p.value as number, color: p.stroke ?? "inherit" }))
    .sort((a, b) => b.value - a.value);
  const shown = rows.slice(0, 8);
  return (
    <div className="viz-tooltip">
      <div className="t">{shortDate(new Date(label).toISOString())}</div>
      {shown.map((r) => {
        const term = termAt?.get(r.name)?.get(label);
        return (
          <div className="row" key={r.name}>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span className="swatch" style={{ background: r.color, width: 8, height: 8, borderRadius: 2, display: "inline-block" }} />
              {r.name}
            </span>
            <strong>
              {money(r.value)}
              {term !== undefined && <span className="tooltip-term"> {term}mo</span>}
            </strong>
          </div>
        );
      })}
      {rows.length > shown.length && (
        <div className="t" style={{ marginTop: 4 }}>
          +{rows.length - shown.length} more
        </div>
      )}
    </div>
  );
}

export default function PriceHistoryChart({
  history,
  visibleUnits,
  visiblePlans,
  visiblePlanListings,
}: {
  history: BuildingHistory;
  /** Unit numbers passing the current filters. */
  visibleUnits: Set<string>;
  /** Floor plans of the listings passing the current filters. */
  visiblePlans: Set<string>;
  /**
   * Listings passing the filters that have no unit number (a site that lists
   * floor-plan stacks): their history is kept per plan, under these names.
   */
  visiblePlanListings: Set<string>;
}) {
  const chartMode = useStore((s) => s.chartMode);
  const setChartMode = useStore((s) => s.setChartMode);
  const selectedUnit = useStore((s) => s.selectedUnit);
  const selectedPlan = useStore((s) => s.selectedPlan);
  const hoveredUnit = useStore((s) => s.hoveredUnit);
  const selectUnit = useStore((s) => s.selectUnit);
  const selectPlan = useStore((s) => s.selectPlan);

  const allPlans = useMemo(() => Object.keys(history.perFloorplan).sort(), [history]);
  // Which plans get a line: first the plans of the listings the filters are
  // showing (the cheapest studio must not lose its line to eight one-bedroom
  // plans), then the other plans listed right now, then the longest
  // histories. A plan name seen in a single run and gone again (a one-off
  // label) draws nothing useful and is left out.
  const { plans, plansLeftOut } = useMemo(() => {
    const latestT = history.latest?.timestamp;
    const ranked = allPlans
      .map((plan) => {
        const series = history.perFloorplan[plan] ?? [];
        return {
          plan,
          n: series.length,
          current: series[series.length - 1]?.t === latestT,
          visible: visiblePlans.has(plan),
        };
      })
      .filter((x) => x.current || x.n >= 2)
      .sort(
        (a, b) =>
          Number(b.visible) - Number(a.visible) ||
          Number(b.current) - Number(a.current) ||
          b.n - a.n ||
          a.plan.localeCompare(b.plan),
      );
    return {
      // Alphabetical among the ones drawn, so the legend reads in order.
      plans: ranked
        .slice(0, MAX_PLAN_SERIES)
        .map((x) => x.plan)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
      plansLeftOut: Math.max(0, ranked.length - MAX_PLAN_SERIES),
    };
  }, [allPlans, history, visiblePlans]);
  // One colour per line drawn: by position among the plotted plans, so no two share one.
  const planColor = useMemo(
    () => new Map(plans.map((p, i) => [p, SLOT_VARS[i % SLOT_VARS.length]!])),
    [plans],
  );

  // Units view: one line per listing the filters show — by unit number, or by
  // plan name for the listings that have none.
  const unitNumbers = useMemo(
    () => Object.keys(history.perUnit).filter((u) => visibleUnits.has(u)),
    [history, visibleUnits],
  );
  const planListings = useMemo(
    () =>
      Object.keys(history.perFloorplan)
        .filter((p) => visiblePlanListings.has(p) && !visibleUnits.has(p))
        .sort(),
    [history, visiblePlanListings, visibleUnits],
  );

  const rows = useMemo(() => {
    const byT = new Map<string, Record<string, number>>();
    for (const t of history.runs) byT.set(t, {});
    if (chartMode === "floorplans") {
      for (const [plan, series] of Object.entries(history.perFloorplan)) {
        for (const p of series) {
          const row = byT.get(p.t);
          if (row) row[plan] = p.minPrice;
        }
      }
    } else {
      for (const u of unitNumbers) {
        for (const p of history.perUnit[u] ?? []) {
          const row = byT.get(p.t);
          if (row) row[u] = p.price;
        }
      }
      for (const plan of planListings) {
        for (const p of history.perFloorplan[plan] ?? []) {
          const row = byT.get(p.t);
          if (row) row[plan] = p.minPrice;
        }
      }
    }
    return [...byT.entries()]
      .map(([t, values]) => ({ t: new Date(t).getTime(), ...values }))
      .sort((a, b) => a.t - b.t);
  }, [history, chartMode, unitNumbers, planListings]);

  // Lease term behind each price point, for the tooltip — and whether the
  // visible series mix lease lengths at all.
  const { termAt, mixedTerms } = useMemo(() => {
    const map = new Map<string, Map<number, number>>();
    const terms = new Set<number>();
    const series: [string, { t: string; term?: number }[]][] =
      chartMode === "floorplans"
        ? plans.map((p) => [p, history.perFloorplan[p] ?? []])
        : [
            ...unitNumbers.map((u): [string, { t: string; term?: number }[]] => [u, history.perUnit[u] ?? []]),
            ...planListings.map((p): [string, { t: string; term?: number }[]] => [p, history.perFloorplan[p] ?? []]),
          ];
    for (const [name, points] of series) {
      const byTime = new Map<number, number>();
      for (const p of points) {
        if (p.term === undefined) continue;
        byTime.set(new Date(p.t).getTime(), p.term);
        terms.add(p.term);
      }
      if (byTime.size > 0) map.set(name, byTime);
    }
    return { termAt: map, mixedTerms: terms.size > 1 };
  }, [history, chartMode, plans, unitNumbers, planListings]);

  // Points where what the stored prices MEAN changed (not the prices).
  const methodChanges = history.methodChanges ?? [];

  const single = history.runs.length < 2;

  return (
    <div className="panel">
      <div className="panel-title chart-title">
        Price history
        <span className="seg">
          <button
            className={chartMode === "floorplans" ? "on" : ""}
            aria-pressed={chartMode === "floorplans"}
            onClick={() => setChartMode("floorplans")}
          >
            Floorplans
          </button>
          <button
            className={chartMode === "units" ? "on" : ""}
            aria-pressed={chartMode === "units"}
            onClick={() => setChartMode("units")}
          >
            Units
          </button>
        </span>
        {chartMode === "units" && (
          <span className="hint">
            {selectedUnit
              ? `unit ${selectedUnit} highlighted`
              : selectedPlan && planListings.includes(selectedPlan)
                ? `${selectedPlan} highlighted`
                : "click a row, or a line, to highlight it"}
          </span>
        )}
        {single && (
          <span className="hint">
            {history.runs.length === 0
              ? "no successful scrape yet — history builds with each refresh"
              : "one snapshot so far — history builds with each refresh"}
          </span>
        )}
      </div>
      {mixedTerms && (
        <div className="chart-note">
          Each point is the rent recorded that day. The lease length it was quoted for changed
          over time (hover a point to see it), so a step in a line can be a different lease
          length rather than a price change.
        </div>
      )}
      {methodChanges.length > 0 && (
        <div className="chart-note">
          <strong>Dashed lines</strong> mark where the recorded number changed meaning, not
          price:
          {methodChanges.map((m, i) => (
            <span className="chart-note-item" key={`${m.t}-${i}`}>
              <strong>{methodChangeDates(m)}</strong> — {m.note}
            </span>
          ))}
        </div>
      )}
      {chartMode === "floorplans" && (
        <div className="legend-row">
          {plans.map((p) => (
            <span className="key" key={p}>
              <span
                className="swatch"
                style={{ background: planColor.get(p) }}
              />
              {p}
            </span>
          ))}
          {plansLeftOut > 0 && (
            <span className="key">
              +{plansLeftOut} more plan{plansLeftOut === 1 ? "" : "s"} — filter the list above to
              chart {plansLeftOut === 1 ? "it" : "them"}
            </span>
          )}
        </div>
      )}
      <div className="chart-box" style={{ height: 300 }}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 10, right: 24, bottom: 4, left: 8 }}>
            <CartesianGrid stroke="var(--grid-line)" vertical={false} />
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={["dataMin", "dataMax"]}
              tickFormatter={(t: number) => shortDate(new Date(t).toISOString())}
              stroke="var(--baseline)"
              tick={{ fill: "var(--text-muted)", fontSize: 11.5 }}
              tickLine={false}
            />
            <YAxis
              tickFormatter={(v: number) => `$${(v / 1000).toFixed(1)}k`}
              stroke="var(--baseline)"
              tick={{ fill: "var(--text-muted)", fontSize: 11.5, fontVariantNumeric: "tabular-nums" } as never}
              tickLine={false}
              width={48}
              domain={["auto", "auto"]}
            />
            <Tooltip
              content={<ChartTooltip termAt={termAt} />}
              cursor={{ stroke: "var(--baseline)", strokeDasharray: "3 3" }}
            />
            {methodChanges
              .filter((m) => m.until)
              .map((m) => (
                <ReferenceArea
                  key={`${m.t}-stretch`}
                  x1={new Date(m.t).getTime()}
                  x2={new Date(m.until!).getTime()}
                  fill="var(--text-muted)"
                  fillOpacity={0.14}
                  stroke="none"
                  ifOverflow="hidden"
                />
              ))}
            {methodChanges.map((m, i) => (
              <ReferenceLine
                key={`${m.t}-${i}`}
                x={new Date(m.until ?? m.t).getTime()}
                stroke="var(--text-muted)"
                strokeDasharray="5 4"
                ifOverflow="hidden"
              />
            ))}
            {chartMode === "floorplans"
              ? plans.map((p) => (
                  <Line
                    key={p}
                    dataKey={p}
                    name={p}
                    stroke={planColor.get(p)}
                    strokeWidth={2}
                    dot={single ? { r: 4 } : false}
                    activeDot={{ r: 4 }}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                ))
              : [...unitNumbers, ...planListings].map((u) => {
                  const isPlan = !visibleUnits.has(u);
                  const emphasized = isPlan ? u === selectedPlan : u === selectedUnit || u === hoveredUnit;
                  return (
                    <Line
                      key={u}
                      dataKey={u}
                      name={u}
                      stroke={emphasized ? "var(--series-1)" : "var(--context-line)"}
                      strokeWidth={emphasized ? 2.5 : 1.5}
                      dot={single ? { r: emphasized ? 4 : 2.5 } : false}
                      activeDot={{ r: 4 }}
                      connectNulls={false}
                      isAnimationActive={false}
                      style={{ cursor: "pointer" }}
                      onClick={() =>
                        isPlan
                          ? selectPlan(u === selectedPlan ? null : u)
                          : selectUnit(u === selectedUnit ? null : u)
                      }
                    />
                  );
                })}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

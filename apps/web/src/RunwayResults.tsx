import { useState } from "react";
import {
  ActionGroup,
  Button,
  DataItem,
  DataList,
  Panel,
  RecordGroup,
  RecordRow,
  Stat,
  StatGroup,
  TextLink,
} from "@keel/ui";
import { type Report, type Settings, dateAt } from "@keel/domain/runway";
import { formatDate, formatMoney as usd, formatCompactMoney } from "./format";
import { Choice, Fold } from "./RunwayInputs";

function percent(value: number) {
  return String(value / 10000) + "%";
}
type Line = Report["lines"][number];
const money = (v: number | null) => (v === null ? "Unavailable" : usd(v));
const total = (
  rows: Line[],
  field: "expenses" | "sales" | "distributions" | "shortfall",
) => rows.reduce((n, r) => n + r[field], 0);
function Timeline({ r, p }: { r: Report; p: Settings }) {
  const [year, setYear] = useState("all");
  const [index, select] = useState<number | null>(null);
  const monthly = year !== "all";
  const count = Math.ceil(r.lines.length / 12);
  const years = Array.from({ length: count }, (_, i): [string, string] => [
    "" + i,
    "Year " + (i + 1) + " · " + dateAt(p.start, 12 * i).slice(0, 7),
  ]);
  const blocks = Array.from(
    { length: monthly ? Math.min(12, p.months - Number(year) * 12) : count },
    (_, i) => {
      const offset = monthly ? Number(year) * 12 + i : i * 12;
      const slice = r.lines.slice(offset, offset + (monthly ? 1 : 12));
      const last = slice.at(-1)!;
      const markers = [
        offset <= p.bridge && p.bridge < offset + slice.length
          ? "Transition"
          : "",
        total(slice, "sales") ? "Sale" : "",
        total(slice, "distributions") ? "Exit" : "",
        total(slice, "shortfall") ? "Gap" : "",
      ].filter(Boolean);
      return {
        offset,
        label: monthly ? slice[0]!.start.slice(0, 7) : "Year " + (i + 1),
        accessible: last.accessible,
        locked: last.locked,
        retained: last.retained,
        expenses: total(slice, "expenses"),
        markers,
      };
    },
  );
  const max = Math.max(
    1,
    ...blocks.flatMap((b) => [b.accessible, b.locked, b.expenses]),
  );
  const y = (n: number) => 120 - Number((116n * BigInt(n)) / BigInt(max));
  const x = (i: number) => 12 + (i * 576) / Math.max(1, blocks.length - 1);
  const l = index === null ? null : r.lines[index];
  const keepColumn = blocks.some((b) => b.retained);
  const lockedColumn = blocks.some((b) => b.locked);
  const marks = new Set(
    blocks
      .map((b) =>
        b.markers.includes("Gap")
          ? "! missed bill"
          : b.markers.includes("Transition")
            ? "T transition"
            : b.markers.includes("Exit")
              ? "D distribution"
              : b.markers.includes("Sale")
                ? "S sale"
                : "",
      )
      .filter(Boolean),
  );
  return (
    <div className="runway-stack">
      <Choice
        label="Timeline"
        value={year}
        items={{ all: "All years", ...Object.fromEntries(years) }}
        set={(v) => {
          setYear(v);
          select(null);
        }}
      />
      <div>
        <p className="plan-inputs__copy">
          Solid · accessible &nbsp; Dashed · locked &nbsp; Bars · spending
        </p>
        <svg
          role="img"
          aria-label="Closing balances and spending. Exact values and events follow."
          viewBox="0 0 600 145"
          width="100%"
        >
          {blocks.map((b, i) => (
            <g key={i}>
              <rect
                x={x(i) - 4}
                y={y(b.expenses)}
                width={8}
                height={120 - y(b.expenses)}
                fill="currentColor"
                opacity=".24"
              />
              {b.markers.length > 0 && (
                <>
                  <path
                    stroke="currentColor"
                    opacity=".4"
                    d={`M${x(i)} 4V122`}
                  />
                  <text
                    x={x(i)}
                    y={138}
                    textAnchor="middle"
                    fill="currentColor"
                  >
                    {b.markers.includes("Gap")
                      ? "!"
                      : b.markers.includes("Transition")
                        ? "T"
                        : b.markers.includes("Exit")
                          ? "D"
                          : "S"}
                  </text>
                </>
              )}
            </g>
          ))}
          {(["locked", "accessible"] as const).map((k) => (
            <polyline
              key={k}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeDasharray={k === "locked" ? "4 4" : undefined}
              points={blocks.map((b, i) => x(i) + "," + y(b[k])).join(" ")}
            />
          ))}
        </svg>
        <p className="plan-inputs__copy">
          {blocks[0]?.label} to {blocks.at(-1)?.label} · $0–
          {formatCompactMoney(max)}
          {marks.size > 0 && " · " + Array.from(marks).join(" · ")}
        </p>
      </div>
      {l && (
        <Panel title={formatDate(l.start) + " · monthly reconciliation"}>
          <DataList layout="rows">
            <DataItem label="Available at start" value={usd(l.opening)} />
            {(
              [
                ["Growth", l.growth],
                ["Income", l.income],
                ["Net sales", l.sales],
                ["Cash & share payouts", l.distributions],
                ["Exit costs", l.costs],
              ] as const
            )
              .filter(([, v]) => v !== 0)
              .map(([label, v]) => (
                <DataItem key={label} label={label} value={usd(v)} />
              ))}
            <DataItem label="Spending due" value={usd(l.expenses)} />
            {l.shortfall > 0 && (
              <DataItem
                label="Unpaid"
                value={<strong>{usd(l.shortfall)}</strong>}
              />
            )}
            <DataItem label="Available at close" value={usd(l.accessible)} />
            {(
              [
                ["Locked", l.openingLocked, l.locked],
                ["Kept invested", l.openingRetained, l.retained],
              ] as const
            )
              .filter(([, a, b]) => a || b)
              .map(([label, a, b]) => (
                <DataItem
                  key={label}
                  label={label}
                  value={
                    a === b ? usd(b) + " unchanged" : usd(a) + " → " + usd(b)
                  }
                />
              ))}
          </DataList>
          <RecordGroup>
            {[...l.events]
              .sort((a, b) => a.date.localeCompare(b.date))
              .map((e, i) => (
                <RecordRow
                  key={i}
                  title={e.name}
                  value={usd(e.net)}
                  detail={
                    e.date +
                    " · " +
                    e.kind +
                    (e.account && e.account !== e.name ? " · " + e.account : "")
                  }
                  metadata={
                    e.gross && e.gross !== e.net
                      ? usd(e.gross) +
                        " gross · " +
                        (e.withheld
                          ? usd(e.withheld) + " all-in costs"
                          : [
                              e.carry && usd(e.carry) + " carry",
                              e.tax && usd(e.tax) + " tax",
                              e.fee && usd(e.fee) + " fees",
                            ]
                              .filter(Boolean)
                              .join(" · "))
                      : undefined
                  }
                />
              ))}
          </RecordGroup>
          <p className="plan-inputs__copy">
            {l.sales || l.distributions
              ? "Sales and payouts move existing value. "
              : ""}
            Constant returns after diversification.
          </p>
        </Panel>
      )}
      <div
        className="runway-table"
        role="region"
        aria-label="Timeline values"
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              <th>Period</th>
              <th>Accessible</th>
              {lockedColumn && <th>Locked</th>}
              {keepColumn && <th>Kept invested</th>}
              <th>Due</th>
              <th>Events</th>
            </tr>
          </thead>
          <tbody>
            {blocks.map((b) => (
              <tr key={b.offset}>
                <th>
                  <TextLink
                    onClick={() => {
                      if (monthly) select(b.offset);
                      else {
                        setYear(String(b.offset / 12));
                        select(null);
                      }
                    }}
                  >
                    {b.label}
                  </TextLink>
                </th>
                <td data-label="Accessible">{usd(b.accessible)}</td>
                {lockedColumn && <td data-label="Locked">{usd(b.locked)}</td>}
                {keepColumn && (
                  <td data-label="Kept invested">{usd(b.retained)}</td>
                )}
                <td data-label="Due">{usd(b.expenses)}</td>
                <td data-label="Events">{b.markers.join(" · ") || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function term(months: number) {
  if (months > 0 && months % 12 === 0)
    return months / 12 + (months === 12 ? " year" : " years");
  return months + (months === 1 ? " month" : " months");
}

function Funding({ r, p }: { r: Report; p: Settings }) {
  const delta = r.available - r.required;
  const larger = Math.max(r.available, r.required);
  const smaller = Math.min(r.available, r.required);
  // The Goals meter shows surplus as a hatched segment beyond the target.
  const solid = larger
    ? Number((BigInt(smaller) * 10000n) / BigInt(larger)) / 100
    : 0;
  const months = p.months - p.bridge;
  return (
    <div className="runway-capital">
      <p className="plan-inputs__copy">
        {months ? "Diversification" : "End balance"} ·{" "}
        {formatDate(r.transition)}
      </p>
      <StatGroup className="runway-facts">
        <Stat
          variant="financial"
          label="Available after costs"
          value={usd(r.available)}
          detail={months ? "Before spending" : undefined}
        />
        <Stat
          variant="financial"
          label={
            months ? percent(p.confidence) + " success target" : "End target"
          }
          value={usd(r.required)}
          detail={months ? term(months) + " remaining" : undefined}
        />
      </StatGroup>
      {r.required > 0 && (
        <div
          className="runway-meter"
          role="meter"
          aria-label={months ? "Capital at diversification" : "Capital at end"}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={delta >= 0 ? 100 : solid}
          aria-valuetext={
            usd(r.available) +
            " available against a " +
            usd(r.required) +
            " target"
          }
        >
          <span className="runway-meter__fill" style={{ width: solid + "%" }} />
          {delta > 0 && <span className="runway-meter__surplus" />}
        </div>
      )}
      <p>
        <strong>
          {delta === 0
            ? "Target met"
            : usd(Math.abs(delta)) + (delta < 0 ? " shortfall" : " surplus")}
        </strong>
        {r.bridgeFailed && " · Excludes earlier unpaid bills"}
      </p>
    </div>
  );
}

export function RunwayResults({ r, p }: { r: Report; p: Settings }) {
  const first = r.firstSale;
  const sales = first
    ? r.lines
        .flatMap((l) => l.events)
        .filter(
          (ev) =>
            ev.date === first.date &&
            (ev.kind === "Sale" || ev.kind === "Refill"),
        )
    : [];
  const sellers = [...new Set(sales.map((ev) => ev.name))].join(" + ");
  const concentrated =
    !p.publicPool &&
    p.rules.some((a) => a.shock || a.override !== null || a.annualRate != null);
  const distribution = r.lines
    .flatMap((l) => l.events)
    .find((e) => e.kind === "Distribution" || e.kind === "Shares");
  const conditional =
    p.additions.length > 0 ||
    p.rules.some((a) => a.distributions.length || a.access);
  const endGap = Math.max(0, p.terminal - r.terminal);
  const missed = r.gap;
  const duration = missed
    ? Math.max(
        0,
        r.lines.findIndex((l) => l.shortfall),
      )
    : p.months;
  const last = r.checkpoints.at(-1);
  const display = (n: number) => usd(n).replace(/\.00$/, "");
  return (
    <Panel
      className="runway-outcome"
      eyebrow={[
        r.incomplete
          ? "Incomplete estimate"
          : r.bridgeFailed
            ? p.holdToEnd
              ? "Funding gap"
              : "Bridge failed"
            : "Constant returns",
        conditional && "Hypothetical funding",
      ]
        .filter(Boolean)
        .join(" · ")}
      title={
        missed
          ? usd(missed.amount) + " unpaid on " + formatDate(missed.date)
          : r.incomplete
            ? "Funding needs review"
            : endGap
              ? usd(endGap) + " below end target"
              : term(duration) + " covered"
      }
    >
      <div className="runway-stack">
        <div className="runway-summary">
          {missed && <p>{term(duration)} covered</p>}
          <StatGroup className="runway-stats">
            <Stat
              variant="financial"
              label="First stock sale"
              value={
                first
                  ? display(sales.reduce((sum, e) => sum + e.net, 0))
                  : "None"
              }
              detail={
                first
                  ? sellers +
                    " · " +
                    formatDate(first.date) +
                    " · net" +
                    (first.date === r.transition
                      ? " at transition"
                      : sales.some((e) => e.kind === "Refill") &&
                          sales.some((e) => e.kind === "Sale")
                        ? " for bills and refill"
                        : first.kind === "Refill"
                          ? " for refill"
                          : " for bills")
                  : undefined
              }
            />
            <Stat
              variant="financial"
              label="Year 1 spending"
              value={display(r.yearOne)}
              detail={p.itemized || p.rent ? "Rent included" : undefined}
            />
            {last && last.positions.length > 0 && (
              <Stat
                variant="financial"
                label={"Year " + last.year + " holdings left"}
                value={display(
                  last.positions.reduce((sum, pos) => sum + pos.value, 0),
                )}
                detail={
                  "Includes locked assets. Excludes cash" +
                  (p.bridge < last.year * 12
                    ? ", Treasuries and diversified funds."
                    : " and Treasuries.")
                }
              />
            )}
          </StatGroup>
          {distribution && (
            <p>
              {distribution.kind === "Shares"
                ? "First share distribution"
                : "First cash payout"}{" "}
              · {formatDate(distribution.date)} · {display(distribution.net)}{" "}
              net{distribution.date > r.transition ? " (excluded)" : ""}
            </p>
          )}
          {r.breach && (
            <p>
              Reserve breach · {formatDate(r.breach)}
              {r.external?.date === r.breach &&
                " · " + usd(r.external.amount) + " outside cash needed"}
            </p>
          )}
          {r.external && r.external.date !== r.breach && (
            <p>
              Outside cash needed · {formatDate(r.external.date)} ·{" "}
              {usd(r.external.amount)}
            </p>
          )}
          {!!r.firstSales.length && (
            <Fold label="First sales by company">
              <RecordGroup>
                {r.firstSales.map((e) => (
                  <RecordRow
                    key={e.company}
                    title={e.name}
                    detail={
                      formatDate(e.date) +
                      (e.account === e.name ? "" : " · " + e.account)
                    }
                    value={display(e.net) + " net"}
                  />
                ))}
              </RecordGroup>
            </Fold>
          )}
        </div>
        {(p.bridge < p.months || p.terminal > 0) && <Funding r={r} p={p} />}
        {r.warnings.length > 0 && (
          <div>
            {r.warnings.slice(0, 3).map((w, i) => (
              <p key={i}>{w}</p>
            ))}
            {r.warnings.length > 3 && (
              <p>{r.warnings.length - 3} more · See Companies.</p>
            )}
          </div>
        )}
        {p.bridge < p.months && concentrated && r.retainable !== null && (
          <p>Can stay concentrated · {usd(r.retainable)} after costs</p>
        )}
      </div>
    </Panel>
  );
}

export function RunwayAnalysis({
  r,
  p,
  previous,
  pin,
}: {
  r: Report;
  p: Settings;
  previous: { name: string; r: Report; p: Settings } | null;
  pin: () => void;
}) {
  const delta = r.available - r.required;
  const first = r.firstSale;
  const hasGroup = (plan: Settings) =>
    !plan.publicPool &&
    plan.rules.some(
      (a) => a.shock || a.override !== null || a.annualRate != null,
    );
  const concentrated = hasGroup(p);
  const accounts = new Map<string, number>();
  for (const l of r.lines)
    for (const e of l.events)
      if (e.kind === "Sale" || e.kind === "Refill")
        accounts.set(e.account, (accounts.get(e.account) ?? 0) + e.net);
  const comparisons = previous
    ? [
        {
          name: previous.name,
          available: previous.r.available,
          required: previous.r.required,
          bridge: previous.p.bridge,
          gap: previous.r.bridgeFailed ? previous.r.gap : null,
          retained: previous.r.retainable,
        },
        ...r.alternatives,
      ]
    : r.alternatives;
  const showGroup = concentrated || (previous && hasGroup(previous.p));
  return (
    <div className="runway-stack">
      <Fold label="Spending & capital needed">
        <DataList layout="rows">
          <DataItem label="Diversify at start" value={usd(r.inception)} />
          <DataItem label="Extra cash at start" value={money(r.extra)} />
          <DataItem
            label="Sustainable first-year budget"
            value={money(r.sustainable)}
          />
          {!p.publicPool && (
            <DataItem
              label="Needed from selected holdings, net"
              value={
                r.bridgeFailed || r.incomplete
                  ? "Resolve funding first"
                  : usd(r.requiredFromGroup)
              }
            />
          )}
          <DataItem
            label="Extra needed at diversification"
            value={
              r.incomplete
                ? "Insufficient data"
                : r.bridgeFailed
                  ? "Resolve bridge first"
                  : usd(Math.max(0, -delta))
            }
          />
          {!p.publicPool && (
            <DataItem
              label="Required group gain"
              value={
                r.breakEven === null
                  ? p.refill
                    ? "Unavailable with refills"
                    : r.incomplete
                      ? "Insufficient data"
                      : !p.rules.some((a) => a.shock && a.override === null)
                        ? "Select a group"
                        : "No solution up to +2,000%"
                  : r.breakEven === 0
                    ? "Funded at flat returns"
                    : percent(r.breakEven)
              }
            />
          )}
          <DataItem label="90% transition target" value={usd(r.at90)} />
          <DataItem label="95% transition target" value={usd(r.at95)} />
          {Array.from(accounts, ([name, value]) => (
            <DataItem
              key={name}
              label={"Net sales · " + name}
              value={usd(value)}
            />
          ))}
        </DataList>
        <p>
          {p.refill
            ? "Refills prevent reliable break-even estimates."
            : p.itemized
              ? "Budget estimate unavailable for itemized expenses."
              : "Extra cash is spent first. Rent stays fixed."}
        </p>
      </Fold>
      <Fold label="Simulation details">
        {r.success !== null && (
          <Stat
            variant="financial"
            label="Diversified success"
            value={percent(r.success)}
            detail="Assumes bridge returns and on-time access. Excludes later exits and concentrated holdings."
          />
        )}
        <DataList layout="rows">
          <DataItem label="Start" value={formatDate(p.start)} />
          <DataItem label="Year one" value={usd(r.yearOne)} />
          {p.setup > 0 && <DataItem label="Setup" value={usd(p.setup)} />}
          <DataItem
            label="Ending balance at constant returns"
            value={usd(r.terminal)}
          />
          <DataItem
            label="First individual sale"
            value={
              first
                ? first.name +
                  " · " +
                  first.account +
                  " · " +
                  usd(first.gross) +
                  " gross on " +
                  formatDate(first.date)
                : "None"
            }
          />
          <DataItem
            label="Portfolio"
            value={
              percent(p.stocks) +
              " stocks · " +
              percent(p.bonds) +
              " bonds · " +
              percent(1000000 - p.stocks - p.bonds) +
              " cash"
            }
          />
          <DataItem
            label="Model"
            value={
              r.engine +
              (p.volatility
                ? " · " + p.paths + " paths · seed " + p.seed
                : " · Constant return")
            }
          />
        </DataList>
        <p className="plan-inputs__copy">
          {p.volatility ? "Monthly lognormal returns. " : ""}Annual fee applied
          once.{" "}
          {p.refill
            ? "Refills apply before diversification only."
            : "The reserve triggers a warning only."}
        </p>
      </Fold>
      <Fold label="Timeline & monthly ledger">
        <Timeline r={r} p={p} />
      </Fold>
      <Fold label="Compare paths">
        <ActionGroup wrap>
          <Button onClick={pin}>
            {previous ? "Replace pin" : "Pin this result"}
          </Button>
        </ActionGroup>
        {showGroup && (
          <p className="plan-inputs__copy">
            Keep concentrated · after spending and costs.
          </p>
        )}
        <div
          className="runway-table"
          role="region"
          aria-label="Path comparisons"
          tabIndex={0}
        >
          <table>
            <thead>
              <tr>
                <th>Path</th>
                <th>Bridge months</th>
                <th>Available</th>
                <th>Required</th>
                <th>Bridge gap</th>
                {showGroup && <th>Keep concentrated</th>}
              </tr>
            </thead>
            <tbody>
              {comparisons.map((q, i) => (
                <tr key={i}>
                  <th>{q.name}</th>
                  <td data-label="Bridge months">{q.bridge}</td>
                  <td data-label="Available">{usd(q.available)}</td>
                  <td data-label="Required">{usd(q.required)}</td>
                  <td data-label="Bridge gap">{q.gap?.date ?? "—"}</td>
                  {showGroup && (
                    <td data-label="Keep concentrated">
                      {(
                        previous && i === 0
                          ? hasGroup(previous.p)
                          : concentrated
                      )
                        ? money(q.retained)
                        : "No group selected"}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="plan-inputs__copy">
          Rate comparisons use annual returns instead of group changes.
          {!p.publicPool &&
            !showGroup &&
            " Select companies to compare concentration."}
        </p>
      </Fold>
    </div>
  );
}

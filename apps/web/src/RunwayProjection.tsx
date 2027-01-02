import { decimal } from "./runway-format";
import { useState } from "react";
import {
  ActionGroup,
  Button,
  ChartContainer,
  ChartTooltipContent,
  Checkbox,
  RecordGroup,
  RecordRow,
  Switch,
} from "@keel/ui";
import { formatHoldingsAmount } from "@keel/ui/money";
import {
  Bar,
  BarChart,
  type BarShapeProps,
  Rectangle,
  ReferenceLine,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  treasuryCashRule,
  defaultRule,
  proceeds,
  type Report,
  type Asset,
} from "@keel/domain/runway";
import { Amount, Choice, Fold, type Edit } from "./RunwayFields";
import { formatMoney, formatDate } from "./format";
const money = (n: number) => formatMoney(n).replace(/\.00$/, "");
const policies = {
  refill: "Sell even in downturns",
  pause: "Skip stocks below opening price",
  minimum: "Refill only to minimum below opening price",
  warn: "Warn only",
};
function CashChart({ report, minimum }: { report: Report; minimum: number }) {
  const lines = report.lines.filter((l) => l.closingCash !== null);
  const years = [...new Set(lines.map((l) => l.start.slice(0, 4)))];
  const [selected, choose] = useState("");
  const year = years.includes(selected) ? selected : years[0]!;
  const months = lines.filter((l) => l.start.startsWith(year));
  const labels = months.map((m) =>
    new Date(m.start).toLocaleDateString("en-US", {
      month: "short",
      timeZone: "UTC",
    }),
  );
  const rows = months.map((m, i) => ({
    month: labels[i] + " " + year,
    close: m.closingCash!,
    sales: m.events
      .filter(
        (e) =>
          e.date < report.transition &&
          (e.kind === "Sale" || e.kind === "Refill"),
      )
      .reduce((n, e) => n + e.net, 0),
    unpaid: m.shortfall,
  }));
  if (!years.length) return <p>Cash policy ends at diversification.</p>;
  const max = Math.max(minimum, 1, ...rows.map((m) => m.close));
  return (
    <div className="runway-stack">
      <div className="runway-chart-heading">
        <div>
          <strong>Month-end cash</strong>
          <p className="plan-inputs__copy">
            Underlined months show sales.{" "}
            {minimum > 0 && "Dashed line · " + money(minimum) + "."}
          </p>
        </div>
        <Choice
          label="Ledger year"
          value={year}
          set={choose}
          items={Object.fromEntries(years.map((y) => [y, y]))}
        />
      </div>
      <div>
        <ChartContainer
          key={year}
          config={{
            close: { label: "Closing cash", color: "var(--ink)" },
            sales: { label: "Stock sales" },
            unpaid: { label: "Unpaid bills" },
          }}
          height={132}
        >
          <BarChart
            title={year + " month-end cash"}
            desc="Use left and right arrows to inspect each month. The monthly ledger lists all payments and sales."
            data={rows}
            accessibilityLayer
            margin={{ top: 8, right: 0, bottom: 0, left: 0 }}
            barCategoryGap="22%"
          >
            <XAxis dataKey="month" hide />
            <YAxis domain={[0, max]} hide />
            <Tooltip
              cursor={{ fill: "var(--wash)", stroke: "none", strokeWidth: 0 }}
              isAnimationActive={false}
              content={({ active, activeIndex, payload }) => {
                const row = rows[Number(activeIndex)];
                const bar = payload[0];
                if (!active || !row || !bar) return null;
                const keys = (["close", "sales", "unpaid"] as const).filter(
                  (k) => k === "close" || row[k] > 0,
                );
                return (
                  <ChartTooltipContent
                    active
                    label={row.month}
                    valueFormatter={money}
                    payload={keys.map((dataKey) => ({
                      graphicalItemId: bar.graphicalItemId,
                      dataKey,
                      value: row[dataKey],
                    }))}
                  />
                );
              }}
            />
            <Bar
              dataKey="close"
              fill="var(--color-close)"
              isAnimationActive={false}
              shape={(props: BarShapeProps) => (
                <Rectangle
                  {...props}
                  fillOpacity={rows[props.index]?.sales ? 1 : 0.25}
                />
              )}
            />
            {minimum > 0 && (
              <>
                <ReferenceLine
                  y={minimum}
                  stroke="var(--canvas)"
                  strokeWidth={2}
                />
                <ReferenceLine
                  y={minimum}
                  stroke="var(--ink)"
                  strokeDasharray="3 3"
                />
              </>
            )}
          </BarChart>
        </ChartContainer>
        <div
          style={{
            gridTemplateColumns: "repeat(" + months.length + ", minmax(0,1fr))",
          }}
          className="runway-months"
          aria-hidden="true"
        >
          {labels.map((m, i) => (
            <span
              key={m}
              className={rows[i]?.sales ? "runway-sale" : undefined}
            >
              {m}
            </span>
          ))}
        </div>
      </div>
      <Fold label="Monthly ledger">
        <p className="plan-inputs__copy">
          Includes eligible Treasury proceeds.
        </p>
        <RecordGroup>
          {months.map((m, i) => (
            <RecordRow
              key={m.start}
              title={rows[i]!.month}
              value={money(m.closingCash!)}
              detail={[
                money(m.expenses) + " due",
                m.income ? money(m.income) + " income" : "",
                m.shortfall ? money(m.shortfall) + " unpaid" : "",
              ]
                .filter(Boolean)
                .join(" · ")}
              metadata={
                m.events
                  .filter(
                    (e) =>
                      e.date < report.transition &&
                      (e.kind === "Sale" || e.kind === "Refill"),
                  )
                  .map(
                    (e) =>
                      e.name +
                      " " +
                      (e.kind === "Refill" ? "refill" : "sale for bills") +
                      " " +
                      money(e.net),
                  )
                  .join(" · ") || undefined
              }
            />
          ))}
        </RecordGroup>
      </Fold>
    </div>
  );
}
export function Cash({
  p,
  source,
  result,
  change,
  busy,
}: Edit & { result: Report | null; busy: boolean }) {
  const checks = result?.lines.flatMap((m) => m.reserveChecks) ?? [];
  const low = checks[0];
  const names = low
    ? [
        ...new Set(
          result?.lines.flatMap((l) =>
            l.events
              .filter((e) => e.date === low.date && e.kind === "Refill")
              .map((e) => e.name),
          ),
        ),
      ].join(" + ")
    : "";
  const unmet = checks.find((c) => c.remaining > 0);
  const funds = source.assets.filter(
    (a) =>
      ((a.treasuryEligible && a.kind === "taxable") || a.retirementCash) &&
      !a.excluded &&
      a.value !== null,
  );
  return (
    <div className="runway-stack">
      <div className="plan-inputs__fields runway-policy">
        <Amount
          label="Minimum cash"
          value={p.reserve}
          error={
            p.refill && p.reserve <= 0
              ? "Set a positive minimum to enable refills."
              : undefined
          }
          set={(reserve) => change({ reserve })}
        />
        {p.refill && (
          <Amount
            label="Refill to"
            value={p.refill.target}
            error={
              p.refill.target < p.reserve
                ? "Use at least the minimum cash balance."
                : undefined
            }
            set={(target) => change({ refill: { ...p.refill!, target } })}
          />
        )}
        <Choice
          label="Sale policy"
          items={policies}
          value={p.refill?.policy ?? "warn"}
          set={(policy) =>
            change({
              refill:
                policy === "warn"
                  ? null
                  : {
                      ...p.refill,
                      policy,
                      target: p.refill?.target ?? p.reserve,
                    },
            })
          }
        />
        {p.refill && (
          <Choice
            label="Check reserve"
            value={p.refill.monthEnd ? "end" : "each"}
            items={{
              each: "After payments and at month-end",
              end: "Month-end only",
            }}
            set={(when) =>
              change({ refill: { ...p.refill!, monthEnd: when === "end" } })
            }
          />
        )}
      </div>
      <p className="plan-inputs__copy">
        Simulated sales before diversification.{" "}
        {p.refill
          ? p.refill.policy === "pause"
            ? "Bills can still trigger sales below opening price."
            : "Cash first, then sale priority."
          : "Bills only. No refills."}
      </p>
      {funds.map((a) => {
        const rule = p.rules.find((r) => r.id === a.id) ?? defaultRule(a);
        return (
          <Checkbox
            key={a.id}
            label={
              (a.retirementCash
                ? "Simulate retirement cash access · "
                : "Count SGOV as cash · ") +
              a.account +
              " · " +
              money(a.value!)
            }
            description={
              rule.cashEquivalent
                ? rule.access && rule.terms.method !== "unknown"
                  ? "Cash return from " +
                    formatDate(
                      rule.access === "1900-01-01" ? p.start : rule.access,
                    ) +
                    ". Edit costs in Companies."
                  : "Set settlement and proceeds in Companies."
                : "Defaults to full value at start."
            }
            checked={!!rule.cashEquivalent}
            disabled={busy}
            onCheckedChange={(on) => {
              const next = treasuryCashRule(rule, on);
              change({
                rules: [...p.rules.filter((r) => r.id !== a.id), next],
              });
            }}
          />
        );
      })}
      {result && (
        <>
          {(low || result.breach) && (
            <div className="runway-impact">
              {low ? (
                <>
                  <strong>
                    {formatDate(low.date)} · {money(low.afterBills)} after bills
                  </strong>
                  <p>
                    {low.raised
                      ? names +
                        " · " +
                        money(low.raised) +
                        " refill brings cash to " +
                        money(low.afterBills + low.raised) +
                        "."
                      : "No eligible proceeds for a refill."}
                  </p>
                </>
              ) : (
                <strong>
                  Below the minimum on {formatDate(result.breach!)}. No refill
                  planned.
                </strong>
              )}
              {unmet && (
                <p>
                  First missed refill · {formatDate(unmet.date)} ·{" "}
                  {money(unmet.remaining)} short of target.
                </p>
              )}
            </div>
          )}
          <CashChart report={result} minimum={p.reserve} />
        </>
      )}
    </div>
  );
}
function quantity(n: number | null, exact: boolean) {
  if (n === null) return "Unknown";
  if (exact) return decimal(n, 6);
  // Quantities are millionths of one share. Round only the compact display.
  if (n >= 1_000_000_000) {
    const micros = BigInt(n);
    const thousands = (micros + 50_000_000n) / 100_000_000n;
    if (thousands >= 10_000n)
      return (
        decimal(Number((micros + 50_000_000_000n) / 100_000_000_000n), 1) + "M"
      );
    return decimal(Number(thousands), 1) + "K";
  }
  if (n > 0 && n < 10_000) return "<0.01";
  return decimal(Number((BigInt(n) + 5000n) / 10000n), 2);
}

export function Remaining({
  report,
  busy,
  source,
  p,
}: Edit & { report: Report; busy: boolean }) {
  const [exact, setExact] = useState(false);
  const [page, setPage] = useState(0);
  const value = exact ? money : (n: number) => formatHoldingsAmount(n);
  if (!report.checkpoints.length) return <p>Requires at least three years.</p>;
  const dates = report.checkpoints.map((c) => ({
    year: c.year,
    date: c.date.slice(0, 4),
    positions: new Map(c.positions.map((a) => [a.id, a])),
    total: c.positions.reduce((n, pos) => n + pos.value, 0),
  }));
  const groups = new Map<string, Asset[]>();
  for (const a of [...p.additions, ...source.assets]) {
    if (!dates[0]!.positions.has(a.id)) continue;
    const id = a.company ? "company:" + a.company : "asset:" + a.id;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(a);
  }
  if (!groups.size) return <p>No investments to compare. Check Companies.</p>;
  const rules = new Map(p.rules.map((r) => [r.id, r]));
  const start = Math.min(page, Math.floor((groups.size - 1) / 12)) * 12;
  const rows = [...groups.entries()]
    .slice(start, start + 12)
    .map(([id, assets]) => {
      const first = assets[0]!;
      const compatible =
        assets.length === 1 ||
        (!!first.shareBasis &&
          assets.every((a) => a.shareBasis === first.shareBasis));
      const details = new Set<string>();
      for (const a of assets) {
        const rule = rules.get(a.id) ?? defaultRule(a);
        details.add(
          a.kind === "private"
            ? rule.distributions.length
              ? "Dated payouts"
              : "Locked"
            : !rule.access ||
                !proceeds(
                  a.mark,
                  a.value!,
                  rule.terms,
                  rule.terms.method === "itemized" ? rule.terms.basis : null,
                )?.net
              ? "Locked"
              : rule.access <= p.start
                ? "Available at start"
                : "From " + formatDate(rule.access),
        );
        if (a.kind === "private")
          details.add(
            a.mark === "net"
              ? "After carry"
              : a.mark === "gross"
                ? "Before carry"
                : "Carry unknown",
          );
        if (a.valuation) details.add(a.valuation);
        if (a.estimatedShares) details.add("Estimated shares");
        if (!compatible) details.add("Different or unknown share bases");
      }
      return {
        id,
        name: [...new Set(assets.map((a) => a.name))].join(" / "),
        access: [...details].join(" · "),
        cells: dates.map(({ year, date, positions }) => {
          const lots = assets.map((a) => positions.get(a.id)!);
          const shares = lots.reduce(
            (n, pos) => n + BigInt(pos.shares ?? 0),
            0n,
          );
          return {
            year,
            date,
            value: lots.reduce((n, pos) => n + pos.value, 0),
            shares: lots.every((l) => l.shares === 0)
              ? 0
              : !compatible ||
                  lots.some((a) => a.shares === null) ||
                  shares > BigInt(Number.MAX_SAFE_INTEGER)
                ? null
                : Number(shares),
          };
        }),
      };
    });
  return (
    <div className="runway-stack runway-remaining">
      <div className="runway-retention-heading">
        <p className="plan-inputs__copy">
          {new Date(report.checkpoints[0]!.date).toLocaleDateString("en-US", {
            month: "long",
            timeZone: "UTC",
          })}{" "}
          closing values include locked holdings. Excludes cash
          {p.bridge < dates.at(-1)!.year * 12
            ? ", Treasury funds and the diversified portfolio."
            : " and Treasury funds."}
        </p>
        <Switch
          label="Exact figures"
          checked={exact}
          onCheckedChange={setExact}
          disabled={busy}
        />
      </div>
      {groups.size > 12 && (
        <ActionGroup wrap>
          <Button disabled={!start} onClick={() => setPage(start / 12 - 1)}>
            Previous
          </Button>
          <span>
            {start + 1}–{start + rows.length} of {groups.size} · totals include
            all companies
          </span>
          <Button
            disabled={start + 12 >= groups.size}
            onClick={() => setPage(start / 12 + 1)}
          >
            Next
          </Button>
        </ActionGroup>
      )}
      <table className="runway-values runway-wide">
        <caption className="visually-hidden">
          Remaining stock value and shares by company
        </caption>
        <thead>
          <tr>
            <th scope="col">Company</th>
            {dates.map(({ year, date }) => (
              <th key={year} scope="col">
                Year {year}
                <span>{date}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">
                {row.name}
                <span>{row.access}</span>
              </th>
              {row.cells.map((cell) => (
                <td key={cell.year}>
                  {value(cell.value)}
                  <span>
                    {cell.shares === null
                      ? "Shares unknown"
                      : quantity(cell.shares, exact) +
                        (cell.shares === 1000000 ? " share" : " shares")}
                  </span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total value</th>
            {dates.map(({ year, total }) => (
              <td key={year}>{value(total)}</td>
            ))}
          </tr>
        </tfoot>
      </table>
      <div className="runway-narrow">
        {rows.map((row) => (
          <table key={row.id} className="runway-values">
            <caption>
              {row.name}
              <span>{row.access}</span>
            </caption>
            <thead>
              <tr>
                <th scope="col">Year</th>
                <th scope="col">Shares</th>
                <th scope="col">Value</th>
              </tr>
            </thead>
            <tbody>
              {row.cells.map((cell) => (
                <tr key={cell.year}>
                  <th scope="row">
                    {cell.year} · {cell.date}
                  </th>
                  <td>{quantity(cell.shares, exact)}</td>
                  <td>{value(cell.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
        <table className="runway-values">
          <caption>Total value</caption>
          <tbody>
            {dates.map(({ year, date, total }) => (
              <tr key={year}>
                <th scope="row">
                  Year {year} · {date}
                </th>
                <td>{value(total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

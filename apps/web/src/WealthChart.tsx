import { useEffect, useState } from "react";
import {
  wealthRange,
  type WealthHistory,
  type WealthRange,
} from "@keel/domain/wealth-history";
import {
  ActionGroup,
  Button,
  ChartContainer,
  ChartTooltipContent,
  FormMessage,
  Notice,
  Panel,
} from "@keel/ui";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { loadWealthHistory } from "./api";
import {
  formatCompactCurrency,
  formatDate,
  formatMoney,
  formatSavedAt,
} from "./format";

const explanations = {
  no_accepted_baseline: "No saved portfolio values.",
  ambiguous_baseline_date: "Multiple portfolios were saved at the same time.",
  incomplete_asset_values: "Some asset values are missing.",
  overlapping_positions: "Some positions may overlap.",
  no_reviewed_debt: "No reviewed debt balance.",
  unknown_debt_balance: "A debt balance is missing.",
  debt_history_limit: "Debt history exceeds the review limit.",
};

function Series({ history, net }: { history: WealthHistory; net: boolean }) {
  const title = net ? "Net worth" : "Known assets";
  const firstTime = Date.parse(history.start!);
  const end = Date.parse(history.through);
  // Asset-only history must not acquire new dates from changes to debt.
  const rows = history.points.flatMap((point, index) => {
    if (
      !net &&
      point.assetsRecordedAt === history.points[index - 1]?.assetsRecordedAt
    )
      return [];
    const recordedAt = net ? point.recordedAt : point.assetsRecordedAt;
    return [
      {
        time: Math.max(firstTime, Date.parse(recordedAt)),
        recordedAt,
        value: net ? point.netMinor : point.assetsMinor,
      },
    ];
  });
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  const gaps = rows.some((row) => row.value === null);
  const count = rows.filter((row) => row.value !== null).length;
  const change =
    count > 1 && first.value !== null && last.value !== null
      ? BigInt(last.value) - BigInt(first.value)
      : null;
  const dates = new Intl.DateTimeFormat(
    "en-US",
    end - firstTime <= 86_400_000
      ? { hour: "numeric", minute: "2-digit" }
      : {
          month: "short",
          ...(end - firstTime > 31_536_000_000
            ? { year: "numeric" }
            : { day: "numeric" }),
          timeZone: "UTC",
        },
  );
  // Space ticks by elapsed time, even when several changes share a day.
  const days = (end - firstTime) / 86_400_000;
  const intervals = days <= 1 ? 6 : Math.min(6, Math.floor(days));
  const ticks = Array.from(
    { length: intervals + 1 },
    (_, i) => firstTime + Math.floor(((end - firstTime) * i) / intervals),
  );
  const latest = history.points.at(-1)!;
  const axisMoney = (amount: number) =>
    formatCompactCurrency(amount, "USD").replace("USD ", "$");
  const labelWidth = Math.max(
    64,
    ...rows.map((row) =>
      row.value === null ? 0 : axisMoney(row.value).length * 7 + 12,
    ),
  );

  return (
    <>
      <div className="wealth-history__readout" role="status">
        {last.value !== null && <strong>{formatMoney(last.value)}</strong>}
        {change !== null && (
          <span>
            {change > 0n ? "+" : ""}
            {formatMoney(change)} since{" "}
            {history.range === "1D"
              ? formatSavedAt(history.start!)
              : formatDate(history.start!)}
          </span>
        )}
        <span>
          {last.value === null
            ? "Latest value unavailable"
            : `Last recorded ${formatSavedAt(last.recordedAt)}`}
        </span>
      </div>
      <p className="wealth-history__note">
        {net
          ? "Recorded assets including cash, less reviewed debt."
          : `Before debt. Net worth unavailable. ${latest.reasons.map((reason) => explanations[reason]).join(" ")}`}
        {gaps && " Gaps indicate incomplete records."}
        {count === 1 &&
          (Date.parse(last.recordedAt) < firstTime
            ? " No updates in this period."
            : " Only one recorded value in this period.")}
      </p>
      {count > 1 && (
        <ChartContainer
          aria-label={`${title} in USD from ${formatDate(history.start!)} to ${formatDate(history.through)}. Use arrow keys to inspect values.`}
          config={{ value: { label: title, color: "var(--ink)" } }}
        >
          <AreaChart
            accessibilityLayer
            data={rows}
            margin={{ top: 14, right: 24, bottom: 12, left: 0 }}
          >
            <CartesianGrid
              vertical={false}
              stroke="var(--line-soft)"
              strokeDasharray="2 5"
            />
            <XAxis
              type="number"
              scale="time"
              domain={[firstTime, end]}
              ticks={ticks}
              dataKey="time"
              tickFormatter={(tick: number) => dates.format(tick)}
              axisLine={false}
              tickLine={false}
              tickMargin={12}
              minTickGap={32}
            />
            <YAxis
              domain={["auto", "auto"]}
              allowDecimals={false}
              width={labelWidth}
              tickFormatter={axisMoney}
              axisLine={false}
              tickLine={false}
              tickMargin={8}
            />
            <Tooltip
              content={(props) => (
                <ChartTooltipContent
                  active={props.active}
                  payload={props.payload}
                  label={formatSavedAt(
                    rows.find((row) => row.time === Number(props.label))
                      ?.recordedAt ?? last.recordedAt,
                  )}
                  valueFormatter={(value) => formatMoney(value)}
                />
              )}
              isAnimationActive={false}
              cursor={{ stroke: "var(--line)" }}
            />
            <Area
              type="monotoneX"
              dataKey="value"
              stroke="var(--ink)"
              strokeWidth={2.5}
              baseValue="dataMin"
              dot={
                gaps
                  ? {
                      r: 3,
                      strokeWidth: 2,
                      fill: "var(--canvas)",
                      stroke: "var(--ink)",
                    }
                  : false
              }
              activeDot={{
                r: 6,
                fill: "var(--ink)",
                stroke: "var(--canvas)",
                strokeWidth: 2,
              }}
              fill="var(--wash)"
              isAnimationActive={false}
            />
          </AreaChart>
        </ChartContainer>
      )}
    </>
  );
}

export function WealthChart() {
  const [range, setRange] = useState<WealthRange>("All");
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<WealthHistory | "error" | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadWealthHistory(range, controller.signal)
        .then((history) => {
          if (!controller.signal.aborted) setResult(history);
        })
        .catch(() => {
          if (!controller.signal.aborted) setResult("error");
        });
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [range, retry]);
  const history = result === "error" ? null : result;
  const latest = history?.points.at(-1);
  const net = latest?.netMinor != null;
  return (
    <Panel
      className="wealth-history"
      aria-label="Portfolio history"
      eyebrow="Recorded history · USD"
      title={!latest ? "Portfolio history" : net ? "Net worth" : "Known assets"}
      action={
        <ActionGroup
          className="wealth-history__ranges"
          role="group"
          aria-label="History range"
          wrap
        >
          {wealthRange.options.map((option) => (
            <Button
              key={option}
              size="compact"
              tone="plain"
              aria-pressed={option === range}
              onClick={() => {
                if (option !== range) {
                  setResult(null);
                  setRange(option);
                }
              }}
            >
              {option}
            </Button>
          ))}
        </ActionGroup>
      }
    >
      {result === null ? (
        <FormMessage>Loading portfolio history…</FormMessage>
      ) : result === "error" ? (
        <Notice tone="error">
          Portfolio history unavailable.{" "}
          <Button
            onClick={() => {
              setResult(null);
              setRetry((n) => n + 1);
            }}
          >
            Retry history
          </Button>
        </Notice>
      ) : latest && history?.start ? (
        <Series key={range} history={history} net={net} />
      ) : (
        <p className="wealth-history__note">
          History starts with the first saved portfolio snapshot.
        </p>
      )}
    </Panel>
  );
}

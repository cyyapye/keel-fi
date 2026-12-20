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

const changeLabels: Record<WealthRange, string> = {
  "1D": "1-day change",
  "1W": "1-week change",
  "1M": "1-month change",
  "3M": "3-month change",
  YTD: "Year-to-date change",
  All: "All-time change",
};

function percentageChange(change: bigint, opening: bigint) {
  const magnitude = change < 0n ? -change : change;
  const hundredths = (magnitude * 10_000n + opening / 2n) / opening;
  const sign = change < 0n ? "−" : change > 0n ? "+" : "";
  if (hundredths === 0n && magnitude > 0n) return `${sign}<0.01%`;
  return `${sign}${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, "0")}%`;
}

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
  // Compare exactly the two endpoints plotted for this window, including
  // any opening balance carried forward from before the selected start.
  const comparison =
    count > 1 && first.value !== null && last.value !== null
      ? {
          opening: BigInt(first.value),
          closing: BigInt(last.value),
          change: BigInt(last.value) - BigInt(first.value),
        }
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
      <div role="status">
        {comparison ? (
          <>
            <div className="wealth-history__readout">
              <strong>
                {comparison.change > 0n ? "+" : ""}
                {formatMoney(comparison.change).replace(/^-/, "−")}
              </strong>
              {comparison.opening > 0n && (
                <span>
                  {percentageChange(comparison.change, comparison.opening)}
                </span>
              )}
              <span>{changeLabels[history.range]}</span>
            </div>
            <p className="wealth-history__note">
              <span>
                {formatMoney(comparison.opening)} to{" "}
                {formatMoney(comparison.closing)}
              </span>
              <span>
                {new Intl.DateTimeFormat(
                  "en-US",
                  days <= 1
                    ? {
                        month: "short",
                        day: "numeric",
                        hour: "numeric",
                        minute: "2-digit",
                      }
                    : { dateStyle: "medium", timeZone: "UTC" },
                ).formatRange(first.time, last.time)}
              </span>
            </p>
          </>
        ) : (
          <div className="wealth-history__readout">
            {last.value !== null && <strong>{formatMoney(last.value)}</strong>}
            <span>
              {last.value === null
                ? "Latest value unavailable"
                : `Last recorded ${formatSavedAt(last.recordedAt)}`}
            </span>
          </div>
        )}
        {(gaps || count === 1) && (
          <p className="wealth-history__note">
            {gaps && "Gaps indicate incomplete records."}
            {count === 1 &&
              (Date.parse(last.recordedAt) < firstTime
                ? " No updates in this period."
                : " Only one recorded value in this period.")}
          </p>
        )}
      </div>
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

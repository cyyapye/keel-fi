import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import {
  wealthRange,
  type WealthHistory,
  type WealthRange,
} from "@keel/domain/wealth-history";
import {
  ActionGroup,
  Button,
  ChartContainer,
  FormMessage,
  Notice,
  Panel,
} from "@keel/ui";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Tooltip,
  useActiveTooltipCoordinate,
  useActiveTooltipLabel,
  useChartWidth,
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

function percentageChange(change: bigint, opening: bigint) {
  const magnitude = change < 0n ? -change : change;
  const hundredths = (magnitude * 10_000n + opening / 2n) / opening;
  const sign = change < 0n ? "−" : change > 0n ? "+" : "";
  if (hundredths === 0n && magnitude > 0n) return `${sign}<0.01%`;
  return `${sign}${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, "0")}%`;
}

// Recharts chooses the same recorded time for mouse, touch and arrow keys.
function WealthTooltip({
  onChange,
  recordedAt,
}: {
  onChange: (time: number | null) => void;
  recordedAt: string | null;
}) {
  const [pinned, setPinned] = useState(false);
  const time = useActiveTooltipLabel();
  const coordinate = useActiveTooltipCoordinate();
  const width = useChartWidth() ?? 0;
  useLayoutEffect(() => {
    onChange(typeof time === "number" ? time : null);
  }, [time, onChange]);

  // Hybrid devices can emit a mouseleave immediately after a tap. Keep
  // touch inspection active until the next outside press or keyboard action.
  useEffect(() => {
    function handlePress(event: PointerEvent) {
      const inside =
        event.target instanceof Element &&
        event.target.closest(".wealth-history__plot");
      setPinned(Boolean(inside) && event.pointerType === "touch");
      if (!inside) onChange(null);
    }
    function releaseTouch(event: PointerEvent) {
      if (event.pointerType === "mouse" || event.type === "pointercancel") {
        setPinned(false);
      }
    }
    function handleKey(event: KeyboardEvent) {
      setPinned(false);
      if (event.key === "Escape") onChange(null);
    }
    if (pinned) {
      document.addEventListener("pointermove", releaseTouch);
      document.addEventListener("pointercancel", releaseTouch);
    }
    document.addEventListener("pointerdown", handlePress);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("pointermove", releaseTouch);
      document.removeEventListener("pointercancel", releaseTouch);
      document.removeEventListener("pointerdown", handlePress);
      document.removeEventListener("keydown", handleKey);
    };
  }, [onChange, pinned]);

  const inspecting = recordedAt !== null;
  // Center the timestamp above the guide and keep it inside either edge.
  const labelWidth = Math.min(width, 180);
  const left = (coordinate?.x ?? 0) - labelWidth / 2;
  return (
    <Tooltip
      {...(pinned && { active: true })}
      position={{ x: Math.max(0, Math.min(left, width - labelWidth)), y: -6 }}
      wrapperStyle={{ width: labelWidth }}
      content={({ active }) =>
        active && inspecting ? (
          <time className="wealth-history__timestamp" dateTime={recordedAt}>
            {formatSavedAt(recordedAt)}
          </time>
        ) : null
      }
      filterNull={false}
      isAnimationActive={false}
      cursor={inspecting && { stroke: "var(--line)" }}
    />
  );
}

function Series({ history, net }: { history: WealthHistory; net: boolean }) {
  const [selectedTime, setSelectedTime] = useState<number | null>(null);
  const title = net ? "Net worth" : "Known assets";
  const firstTime = Date.parse(history.start!);
  const end = Date.parse(history.through);
  // Asset-only history must not acquire new dates from changes to debt.
  const rows = useMemo(
    () =>
      history.points.flatMap((point, index) => {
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
      }),
    [history.points, firstTime, net],
  );
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  const displayed = rows.find((row) => row.time === selectedTime) ?? last;
  const gaps = rows.some((row) => row.value === null);
  const count = rows.filter((row) => row.value !== null).length;
  // Inspection moves only the endpoint. Keep the window's opening balance,
  // including any balance carried in from before the selected start.
  const comparison =
    count > 1 && first.value !== null && displayed.value !== null
      ? {
          opening: BigInt(first.value),
          change: BigInt(displayed.value) - BigInt(first.value),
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

  return (
    <>
      <div className="wealth-history__readout" role="status">
        <strong>
          {displayed.value !== null
            ? formatMoney(displayed.value)
            : displayed === last
              ? "Latest value unavailable"
              : "Value unavailable"}
        </strong>
        <p className="wealth-history__note">
          {comparison && (
            <span>
              {comparison.change > 0n ? "+" : ""}
              {formatMoney(comparison.change).replace(/^-/, "−")}
              {comparison.opening > 0n &&
                ` (${percentageChange(comparison.change, comparison.opening)})`}
            </span>
          )}
          {gaps && <span>Gaps indicate incomplete records.</span>}
          {count === 1 && (
            <span>
              {Date.parse(last.recordedAt) < firstTime
                ? "No updates in this period."
                : "Only one recorded value in this period."}
            </span>
          )}
        </p>
      </div>
      {count > 1 && (
        <ChartContainer
          className="wealth-history__plot"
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
              width="auto"
              tickFormatter={axisMoney}
              axisLine={false}
              tickLine={false}
              tickMargin={4}
            />
            <WealthTooltip
              onChange={setSelectedTime}
              recordedAt={selectedTime === null ? null : displayed.recordedAt}
            />
            {/* The chart surface owns axis inspection. A tap on the curve
                must not focus a replaceable SVG layer and lose the point. */}
            <Area
              pointerEvents="none"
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
                      fillOpacity: 0.6,
                      stroke: "var(--ink)",
                    }
                  : false
              }
              activeDot={
                selectedTime !== null && {
                  r: 6,
                  fill: "var(--ink)",
                  stroke: "var(--canvas)",
                  strokeWidth: 2,
                }
              }
              fill="var(--wash)"
              isAnimationActive={false}
            />
          </AreaChart>
        </ChartContainer>
      )}
    </>
  );
}

export function WealthChart({
  loadHistory = loadWealthHistory,
}: {
  loadHistory?: typeof loadWealthHistory;
}) {
  const [range, setRange] = useState<WealthRange>("All");
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<WealthHistory | "error" | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadHistory(range, controller.signal)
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
  }, [loadHistory, range, retry]);
  const history = result === "error" ? null : result;
  const latest = history?.points.at(-1);
  const net = latest?.netMinor != null;
  return (
    <Panel
      className="wealth-history"
      aria-label="Portfolio history"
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

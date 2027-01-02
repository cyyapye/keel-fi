import {
  createPortfolioDashboardSnapshot,
  type PortfolioDashboardMover,
  type PortfolioDashboardSnapshot,
  type PortfolioDashboardLiquiditySegment,
} from "@keel/domain/portfolio-dashboard";
import {
  Button,
  ChartContainer,
  ChartTooltipContent,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DataItem,
  DataList,
  DisclosureIndicator,
  EmptyState,
  FormMessage,
  Notice,
  Panel,
  SectionHeader,
  TextLink,
  type ChartConfig,
} from "@keel/ui";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useState,
} from "react";
import {
  Bar,
  BarChart,
  type BarShapeProps,
  LabelList,
  Rectangle,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { WealthChart } from "./WealthChart";
import { loadInvestmentHoldings, loadPortfolioBaseline } from "./api";
import {
  formatCompactCurrency,
  formatCompactMoney,
  formatProbability,
  formatPositionCurrency,
} from "./format";

const exposureChartConfig = {
  valueMinor: { label: "Value", color: "var(--ink)" },
} satisfies ChartConfig;

const moverChartConfig = {
  magnitudeMinor: { label: "Change", color: "var(--ink)" },
} satisfies ChartConfig;

const LIQUIDITY_OPACITY = [1, 0.68, 0.32, 0.16] as const;

export type ExposureDrilldown = {
  type: "exposure";
  exposureId: string;
  focusTarget?: "group" | "disclosure";
};

export type PortfolioSnapshotDrilldown =
  | ExposureDrilldown
  | {
      type: "access";
      accessKey: PortfolioDashboardLiquiditySegment["key"];
    };

function formatChartMoney(valueMinor: number, currency: string): string {
  return currency === "USD"
    ? formatCompactMoney(valueMinor)
    : formatCompactCurrency(valueMinor, currency);
}

function formatSignedMoney(valueMinor: number, currency: string): string {
  if (valueMinor === 0) {
    return formatChartMoney(0, currency);
  }
  const formatted = formatChartMoney(Math.abs(valueMinor), currency);
  return valueMinor > 0 ? `+${formatted}` : `−${formatted}`;
}

function formatReturn(valuePpm: number): string {
  const value = BigInt(valuePpm);
  const tenths = ((value < 0n ? -value : value) + 500n) / 1_000n;
  return `${value < 0n ? "−" : value > 0n ? "+" : ""}${tenths / 10n}.${tenths % 10n}%`;
}

function formatMultiple(valuePpm: number | null): string {
  if (valuePpm === null) return "—";
  const hundredths = (BigInt(valuePpm) + 5_000n) / 10_000n;
  return `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, "0")}×`;
}

const metrics = {
  basis: "Cost basis",
  holdingReturn: "Open holdings return",
  tvpi: "Private TVPI",
  dpi: "Private DPI",
};
type Metric = keyof typeof metrics;
const basisLabels = {
  broker: "Broker reported",
  statement: "Verified statement",
  activity: "Reconstructed from plan activity",
  lots: "Reported lots",
  transfer: "Estimated SPV transfer",
  review: "Reviewed cost",
  private: "Reviewed net capital",
  estimate: "Estimated net capital",
};
function nextStep(reason: string | null) {
  switch (reason) {
    case "paid_in":
      return "Check cash paid and funding records.";
    case "basis":
      return "Check the broker statement or link the SPV release.";
    case "remaining":
      return "Confirm the value excludes prior payouts.";
    case "valuation":
    case "missing_valuation_date":
    case "valuation_predates_distribution":
      return "Review the remaining value and its date.";
    case "history_coverage":
      return "Check distributions through the valuation date.";
    case "unknown_refund_inclusion":
      return "Confirm whether the provider included the refund.";
    case "stale_review":
    case "provider_binding_stale":
      return "Review the latest provider report.";
    default:
      return "Check payout amounts and provider inclusion.";
  }
}

export function PerformanceSummary({
  snapshot,
}: {
  snapshot: PortfolioDashboardSnapshot;
}) {
  const { costBasis, holdingReturn, strictReturn, privateTvpi, privateDpi } =
    snapshot.performance;
  const [metric, setMetric] = useState<Metric | null>(null);
  const [page, setPage] = useState(0);
  const detailsId = useId();
  const { coverage: items, comparableDpi } = snapshot.performance;
  const participating = (item: (typeof items)[number]) =>
    metric !== null && !!item[metric];
  const rows = items
    .filter(
      (item) =>
        item.private || metric === "basis" || metric === "holdingReturn",
    )
    .sort(
      (a, b) =>
        Number(participating(a)) - Number(participating(b)) ||
        Number(
          b.conflict ||
            b.duplicate ||
            b.transferNeedsReview ||
            !!b.pendingMinor,
        ) -
          Number(
            a.conflict ||
              a.duplicate ||
              a.transferNeedsReview ||
              !!a.pendingMinor,
          ) ||
        a.name.localeCompare(b.name),
    );
  const offset = page * 10 < rows.length ? page * 10 : 0;
  const hasPerformance =
    holdingReturn.eligibleCount > 0 ||
    strictReturn.eligibleCount > 0 ||
    privateDpi.eligibleCount > 0;
  const missingInputs = [holdingReturn, privateTvpi, privateDpi].some(
    ({ eligibleCount, totalCount }) => eligibleCount < totalCount,
  );
  const money = (value: number) => formatChartMoney(value, snapshot.currency);
  const exact = (value: number) =>
    formatPositionCurrency(value, snapshot.currency).replace(/\.00$/u, "");
  const coverage = (count: number, total: number, privateOnly = false) =>
    total === 0
      ? privateOnly
        ? "No private holdings"
        : "No investment holdings"
      : `${count} of ${total}`;
  const countLink = (key: Metric, text: string) =>
    (key === "dpi" || key === "tvpi"
      ? privateTvpi.totalCount
      : holdingReturn.totalCount) === 0 ? (
      text
    ) : (
      <TextLink
        className="portfolio-coverage-link"
        aria-label={metrics[key] + " coverage, " + text}
        aria-controls={detailsId}
        aria-expanded={metric === key}
        onClick={() => {
          setMetric(metric === key ? null : key);
          setPage(0);
        }}
      >
        {text}
      </TextLink>
    );
  return (
    <>
      <DataList className="portfolio-snapshot__metrics">
        <DataItem
          label="Portfolio value"
          value={
            <>
              <span>{money(snapshot.knownPortfolioValueMinor)}</span>
              <small>
                {costBasis.eligibleCount === 0 ? (
                  holdingReturn.totalCount ? (
                    countLink("basis", "Cost basis unavailable")
                  ) : (
                    "Cost basis unavailable"
                  )
                ) : (
                  <>
                    {costBasis.estimatedCount
                      ? "Est. cost basis"
                      : "Cost basis"}{" "}
                    {money(costBasis.basisMinor)}{" "}
                    <span className="portfolio-snapshot__basis-count">
                      {countLink(
                        "basis",
                        `for ${coverage(costBasis.eligibleCount, holdingReturn.totalCount)} holdings`,
                      )}
                    </span>
                  </>
                )}
              </small>
            </>
          }
        />
        <DataItem
          label="Open holdings return"
          value={
            <>
              <span>
                {holdingReturn.returnPpm === null
                  ? "—"
                  : formatReturn(holdingReturn.returnPpm)}
              </span>
              <small>
                {holdingReturn.returnPpm === null
                  ? "Needs values and capital"
                  : `${formatSignedMoney(holdingReturn.gainMinor, snapshot.currency)} ${holdingReturn.gainMinor < 0 ? "loss" : "gain"}`}
              </small>
              <small>
                {holdingReturn.estimatedCount > 0 ? "Estimated · " : ""}
                {countLink(
                  "holdingReturn",
                  coverage(
                    holdingReturn.eligibleCount,
                    holdingReturn.totalCount,
                  ),
                )}
              </small>
            </>
          }
        />
        <DataItem
          label="Private TVPI"
          value={
            <>
              <span>{formatMultiple(privateTvpi.multiplePpm)}</span>
              <small>Total value / paid in</small>
              <small>
                {privateTvpi.estimatedCount > 0 ? "Estimated · " : ""}
                {countLink(
                  "tvpi",
                  coverage(
                    privateTvpi.eligibleCount,
                    privateTvpi.totalCount,
                    true,
                  ),
                )}
              </small>
            </>
          }
        />
        <DataItem
          label="Private DPI"
          value={
            <>
              <span>{formatMultiple(privateDpi.multiplePpm)}</span>
              <small>Distributions / paid in</small>
              <small>
                {privateDpi.estimatedCount > 0 ? "Estimated · " : ""}
                {countLink(
                  "dpi",
                  coverage(
                    privateDpi.eligibleCount,
                    privateDpi.totalCount,
                    true,
                  ),
                )}
              </small>
            </>
          }
        />
      </DataList>
      <div id={detailsId} hidden={!metric}>
        {metric && (
          <section
            className="portfolio-coverage"
            aria-label={metrics[metric] + " holdings"}
          >
            <strong>
              {metrics[metric]} ·{" "}
              {metric === "dpi" || metric === "tvpi"
                ? "Private holdings only"
                : "Public and private holdings"}
            </strong>
            <p>
              {metric === "basis"
                ? "Private capital excludes fees and refunds. Transfers count once."
                : metric === "holdingReturn"
                  ? "Public holdings need cost and value. Private holdings use TVPI inputs."
                  : metric === "tvpi"
                    ? "Paid-in capital, distributions and remaining value are required."
                    : "Paid-in capital and distributions are required. Stock counts at release value."}
            </p>
            <ul>
              {rows.slice(offset, offset + 10).map((item) => (
                <li key={item.id}>
                  <strong>
                    <TextLink
                      href={"/holdings?position=" + encodeURIComponent(item.id)}
                    >
                      {item.name}
                    </TextLink>
                    {!item.private && " · " + item.account}
                  </strong>
                  <span>
                    {!participating(item) ? (
                      <>
                        Excluded ·{" "}
                        {nextStep(
                          metric === "basis"
                            ? item.private
                              ? "paid_in"
                              : "basis"
                            : item.reason,
                        )}
                      </>
                    ) : metric === "basis" &&
                      item.basis &&
                      item.basisMinor !== null ? (
                      <>
                        {exact(item.basisMinor)} · {basisLabels[item.basis]}
                        {item.asOf &&
                          item.basis !== "broker" &&
                          " · " + item.asOf}
                      </>
                    ) : (
                      "Included"
                    )}
                    {item.transferredOutMinor > 0 && (
                      <> · {exact(item.transferredOutMinor)} transferred out</>
                    )}
                    {item.duplicate && (
                      <> · Possible duplicate. Compare accounts in Sources.</>
                    )}
                    {item.conflict && (
                      <> · Basis differs. Check the broker report.</>
                    )}
                    {item.transferNeedsReview && (
                      <> · Check delivery and sales against broker shares.</>
                    )}
                    {item.pendingMinor > 0 && (
                      <> · {exact(item.pendingMinor)} in transit</>
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {rows.length > 10 && (
              <div className="portfolio-coverage__pages">
                <TextLink disabled={!offset} onClick={() => setPage(page - 1)}>
                  Previous
                </TextLink>
                <span aria-live="polite">
                  {offset + 1}–{Math.min(offset + 10, rows.length)} of{" "}
                  {rows.length}
                </span>
                <TextLink
                  disabled={offset + 10 >= rows.length}
                  onClick={() => setPage(page + 1)}
                >
                  Next
                </TextLink>
              </div>
            )}
          </section>
        )}
      </div>
      <p className="portfolio-snapshot__performance-scope">
        Cash counts toward portfolio value. Return since purchase uses public
        cost and private cash paid.
      </p>
      <Collapsible className="portfolio-snapshot__basis">
        <CollapsibleTrigger layout="inline">
          Performance basis <DisclosureIndicator />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="portfolio-snapshot__basis-content">
            {costBasis.eligibleCount > 0 && (
              <p>
                Cost basis covers{" "}
                {coverage(costBasis.eligibleCount, holdingReturn.totalCount)}{" "}
                holdings. Private basis is net of fees and refunds.
              </p>
            )}
            <DataList className="portfolio-snapshot__basis-calculations">
              {holdingReturn.eligibleCount > 0 && (
                <DataItem
                  label="Return"
                  value={
                    <>
                      ({exact(holdingReturn.valueMinor)} value +{" "}
                      {exact(holdingReturn.distributionsMinor)} received −{" "}
                      {exact(holdingReturn.basisMinor)} invested) ÷{" "}
                      {exact(holdingReturn.basisMinor)}
                      {privateTvpi.eligibleCount > 0 && (
                        <small>
                          Private holdings use the same inputs as TVPI.
                        </small>
                      )}
                    </>
                  }
                />
              )}
              {strictReturn.totalCount > 0 && (
                <DataItem
                  label="Strict return"
                  value={
                    <>
                      {strictReturn.returnPpm === null ? (
                        "Unavailable"
                      ) : (
                        <>
                          {formatReturn(strictReturn.returnPpm)} ·{" "}
                          {strictReturn.estimatedCount > 0 && "Estimated · "}
                          {coverage(
                            strictReturn.eligibleCount,
                            strictReturn.totalCount,
                          )}{" "}
                          holdings
                          <small>
                            ({exact(strictReturn.valueMinor)} value +{" "}
                            {exact(strictReturn.distributionsMinor)} received −{" "}
                            {exact(strictReturn.basisMinor)} basis) ÷{" "}
                            {exact(strictReturn.basisMinor)}
                          </small>
                        </>
                      )}
                      <small>
                        Requires cost basis and a valuation after applicable
                        carry. Payouts exclude refunds.
                      </small>
                    </>
                  }
                />
              )}
              {privateTvpi.eligibleCount > 0 && (
                <DataItem
                  label="TVPI"
                  value={
                    <>
                      ({exact(privateTvpi.valueMinor)} remaining +{" "}
                      {exact(privateTvpi.distributionsMinor)} returned) ÷{" "}
                      {exact(privateTvpi.paidInMinor)} paid in
                      {privateTvpi.fundedAmountCount > 0 && (
                        <small>
                          Using the reported funded amount for{" "}
                          {privateTvpi.fundedAmountCount}{" "}
                          {privateTvpi.fundedAmountCount === 1
                            ? "holding"
                            : "holdings"}
                          .
                        </small>
                      )}
                      {privateTvpi.unknownCarryCount > 0 && (
                        <small>
                          Carry unknown for {privateTvpi.unknownCarryCount}. No
                          further deduction.
                        </small>
                      )}
                      {privateTvpi.atCostCount > 0 && (
                        <small>
                          {privateTvpi.atCostCount} at cost for missing
                          valuations.
                        </small>
                      )}
                    </>
                  }
                />
              )}
              {privateDpi.eligibleCount > 0 && (
                <DataItem
                  label="DPI"
                  value={
                    <>
                      {exact(privateDpi.distributionsMinor)} returned ÷{" "}
                      {exact(privateDpi.paidInMinor)} paid in
                      {privateTvpi.eligibleCount !== privateDpi.eligibleCount &&
                        comparableDpi.eligibleCount > 0 && (
                          <small>
                            For the {comparableDpi.eligibleCount} TVPI holdings,
                            DPI is {formatMultiple(comparableDpi.multiplePpm)}.
                          </small>
                        )}
                    </>
                  }
                />
              )}
            </DataList>
            {(privateTvpi.eligibleCount > 0 ||
              privateDpi.eligibleCount > 0) && (
              <p>
                Reviewed paid-in cash includes fees. Returned cash includes
                refunds.
              </p>
            )}
            {!hasPerformance ? (
              <p>Performance needs more information in Holdings.</p>
            ) : (
              missingInputs && <p>Missing inputs limit coverage.</p>
            )}
            {(privateTvpi.eligibleCount !== privateDpi.eligibleCount ||
              privateTvpi.fundedAmountCount > 0) && (
              <p>
                {privateTvpi.fundedAmountCount > 0
                  ? "TVPI and DPI both use reported funding when reviewed cash paid is missing."
                  : "DPI needs no valuation, so coverage can differ."}
              </p>
            )}
          </div>
        </CollapsibleContent>
      </Collapsible>
      {snapshot.otherCurrencyCount > 0 && (
        <p className="portfolio-snapshot__trust">
          {snapshot.otherCurrencyCount} other{" "}
          {snapshot.otherCurrencyCount === 1 ? "currency is" : "currencies are"}{" "}
          shown separately in Holdings.
        </p>
      )}
    </>
  );
}

function ratioPpm(value: number, total: number): number {
  if (total <= 0) {
    return 0;
  }
  return Number((BigInt(value) * 1_000_000n) / BigInt(total));
}

function shortenLabel(value: unknown): string {
  const label = String(value);
  return label.length <= 18 ? label : `${label.slice(0, 17)}…`;
}

function DrilldownBarShape({
  accessibleName,
  onActivate,
  ...props
}: BarShapeProps & {
  accessibleName: string;
  onActivate: () => void;
}) {
  const hitHeight = Math.max(props.height, 44);
  const hitWidth = Math.max(props.width, 44);
  const hitY = props.y - (hitHeight - props.height) / 2;
  const activateFromKeyboard = (event: KeyboardEvent<SVGGElement>) => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }
    event.preventDefault();
    onActivate();
  };

  return (
    <g
      aria-label={accessibleName}
      className="portfolio-chart__drilldown"
      onClick={onActivate}
      onKeyDown={activateFromKeyboard}
      role="link"
      tabIndex={0}
    >
      <Rectangle
        className="portfolio-chart__hit-area"
        fill="transparent"
        height={hitHeight}
        width={hitWidth}
        x={props.x}
        y={hitY}
      />
      <Rectangle
        className="portfolio-chart__bar"
        {...(props.fill === undefined ? {} : { fill: props.fill })}
        height={props.height}
        width={props.width}
        x={props.x}
        y={props.y}
      />
    </g>
  );
}

export function TopHoldingsPanel({
  snapshot,
  onViewExposure,
  onViewHoldings,
}: {
  snapshot: PortfolioDashboardSnapshot;
  onViewExposure: (id: string) => void;
  onViewHoldings: () => void;
}) {
  return (
    <Panel
      action={<TextLink onClick={onViewHoldings}>View holdings</TextLink>}
      className="portfolio-snapshot__top"
      eyebrow={`Economic exposure · ${snapshot.currency}`}
      title="Top 10 holdings"
    >
      {snapshot.knownExposureValueMinor > 0 && (
        <p className="portfolio-snapshot__exposure-context">
          Top five: {formatProbability(snapshot.topFiveConcentrationPpm)} of
          mapped value
          {" · "}
          {formatChartMoney(
            snapshot.knownExposureValueMinor,
            snapshot.currency,
          )}{" "}
          mapped
        </p>
      )}
      <TopExposureChart onViewExposure={onViewExposure} snapshot={snapshot} />
    </Panel>
  );
}

function TopExposureChart({
  onViewExposure,
  snapshot,
}: {
  onViewExposure: (exposureId: string) => void;
  snapshot: PortfolioDashboardSnapshot;
}) {
  const rows = snapshot.topExposures.map((exposure) => ({
    ...exposure,
    label: exposure.name,
  }));

  if (rows.length === 0) {
    return (
      <EmptyState title="No valued exposures">
        Reviewed values will appear here after holdings are available.
      </EmptyState>
    );
  }

  return (
    <>
      <ChartContainer
        aria-label={`Top ${rows.length} holdings grouped by economic exposure in ${snapshot.currency}`}
        config={exposureChartConfig}
        height={Math.max(250, rows.length * 44)}
      >
        <BarChart
          accessibilityLayer
          data={rows}
          layout="vertical"
          margin={{ bottom: 4, left: 0, right: 72, top: 4 }}
        >
          <XAxis dataKey="valueMinor" hide type="number" />
          <YAxis
            axisLine={false}
            dataKey="label"
            tickFormatter={shortenLabel}
            tickLine={false}
            type="category"
            width={122}
          />
          <Tooltip
            content={
              <ChartTooltipContent
                valueFormatter={(value) =>
                  formatChartMoney(value, snapshot.currency)
                }
              />
            }
            cursor={{ fill: "var(--wash)" }}
            isAnimationActive={false}
          />
          <Bar
            dataKey="valueMinor"
            fill="var(--color-valueMinor)"
            isAnimationActive={false}
            maxBarSize={18}
            shape={(props: BarShapeProps) => {
              const row = props.payload as (typeof rows)[number] | undefined;
              return row === undefined ? (
                <Rectangle {...props} />
              ) : (
                <DrilldownBarShape
                  {...props}
                  accessibleName={`View ${row.name} holdings detail, ${formatChartMoney(row.valueMinor, snapshot.currency)}`}
                  onActivate={() => onViewExposure(row.id)}
                />
              );
            }}
          >
            <LabelList
              className="portfolio-chart__value-label"
              dataKey="valueMinor"
              formatter={(value: unknown) =>
                formatChartMoney(Number(value), snapshot.currency)
              }
              position="right"
            />
          </Bar>
        </BarChart>
      </ChartContainer>
      <ol className="visually-hidden">
        {rows.map((row) => (
          <li key={row.id}>
            {row.name}: {formatChartMoney(row.valueMinor, snapshot.currency)}
          </li>
        ))}
      </ol>
    </>
  );
}

function LiquidityChart({
  onViewAccess,
  snapshot,
}: {
  onViewAccess: (accessKey: PortfolioDashboardLiquiditySegment["key"]) => void;
  snapshot: PortfolioDashboardSnapshot;
}) {
  const total = snapshot.liquidity.reduce(
    (sum, segment) => sum + segment.valueMinor,
    0,
  );
  if (total === 0) {
    return (
      <EmptyState title="No reviewed values">
        Cash and holding values will appear here after review.
      </EmptyState>
    );
  }
  const chartData = [
    Object.fromEntries([
      ["name", "Portfolio"],
      ...snapshot.liquidity.map((segment) => [segment.key, segment.valueMinor]),
    ]),
  ];
  const config = Object.fromEntries(
    snapshot.liquidity.map((segment, index) => [
      segment.key,
      {
        label: segment.label,
        color: `rgb(38 34 56 / ${LIQUIDITY_OPACITY[index] ?? 0.16})`,
      },
    ]),
  ) satisfies ChartConfig;

  return (
    <>
      <ChartContainer
        aria-label={`Portfolio value by access in ${snapshot.currency}`}
        className="portfolio-liquidity-chart"
        config={config}
        height={72}
      >
        <BarChart
          accessibilityLayer
          data={chartData}
          layout="vertical"
          margin={{ bottom: 6, left: 0, right: 0, top: 6 }}
        >
          <XAxis hide type="number" />
          <YAxis dataKey="name" hide type="category" />
          <Tooltip
            content={
              <ChartTooltipContent
                hideLabel
                valueFormatter={(value) =>
                  formatChartMoney(value, snapshot.currency)
                }
              />
            }
            cursor={false}
            isAnimationActive={false}
          />
          {snapshot.liquidity.map((segment) => (
            <Bar
              className="portfolio-chart__access-segment"
              dataKey={segment.key}
              fill={`var(--color-${segment.key})`}
              isAnimationActive={false}
              key={segment.key}
              onClick={() => onViewAccess(segment.key)}
              stackId="access"
            />
          ))}
        </BarChart>
      </ChartContainer>
      <ul
        aria-label="Portfolio access details"
        className="portfolio-liquidity-legend"
      >
        {snapshot.liquidity.map((segment, index) => (
          <li key={segment.key}>
            <Button
              aria-label={`View ${segment.label} holdings detail, ${formatChartMoney(segment.valueMinor, snapshot.currency)}, ${formatProbability(ratioPpm(segment.valueMinor, total))}`}
              className="portfolio-liquidity-legend__action"
              onClick={() => onViewAccess(segment.key)}
              tone="plain"
            >
              <span className="portfolio-liquidity-legend__label">
                <i
                  aria-hidden="true"
                  style={{
                    background: `rgb(38 34 56 / ${LIQUIDITY_OPACITY[index] ?? 0.16})`,
                  }}
                />
                {segment.label}
              </span>
              <span className="portfolio-liquidity-legend__value">
                <strong>
                  {formatChartMoney(segment.valueMinor, snapshot.currency)}
                </strong>
                <small>
                  {formatProbability(ratioPpm(segment.valueMinor, total))}
                </small>
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </>
  );
}

function MoverBarChart({
  currency,
  direction,
  movers,
  onViewExposure,
}: {
  currency: string;
  direction: "up" | "down";
  movers: readonly PortfolioDashboardMover[];
  onViewExposure: (exposureId: string) => void;
}) {
  if (movers.length === 0) {
    return (
      <EmptyState
        className="portfolio-movers__empty"
        compact
        headingAs="h4"
        icon={null}
        title="No comparable changes."
      />
    );
  }
  const rows = movers.map((mover) => ({
    ...mover,
    label: mover.name,
    magnitudeMinor: Math.abs(mover.changeMinor),
  }));
  const sign = direction === "up" ? 1 : -1;

  return (
    <>
      <ChartContainer
        aria-label={`${direction === "up" ? "Largest increases" : "Largest decreases"} in ${currency}`}
        className={direction === "down" ? "portfolio-mover-chart--down" : ""}
        config={moverChartConfig}
        height={Math.max(190, rows.length * 44)}
      >
        <BarChart
          accessibilityLayer
          data={rows}
          layout="vertical"
          margin={{ bottom: 4, left: 0, right: 72, top: 4 }}
        >
          <XAxis dataKey="magnitudeMinor" hide type="number" />
          <YAxis
            axisLine={false}
            dataKey="label"
            tickFormatter={shortenLabel}
            tickLine={false}
            type="category"
            width={112}
          />
          <Tooltip
            content={
              <ChartTooltipContent
                valueFormatter={(value) =>
                  formatSignedMoney(value * sign, currency)
                }
              />
            }
            cursor={{ fill: "var(--wash)" }}
            isAnimationActive={false}
          />
          <Bar
            dataKey="magnitudeMinor"
            fill="var(--color-magnitudeMinor)"
            isAnimationActive={false}
            maxBarSize={16}
            shape={(props: BarShapeProps) => {
              const row = props.payload as (typeof rows)[number] | undefined;
              return row === undefined ? (
                <Rectangle {...props} />
              ) : (
                <DrilldownBarShape
                  {...props}
                  accessibleName={`View ${row.name} holdings detail, ${formatSignedMoney(row.magnitudeMinor * sign, currency)}`}
                  onActivate={() => onViewExposure(row.id)}
                />
              );
            }}
          >
            <LabelList
              className="portfolio-chart__value-label"
              dataKey="magnitudeMinor"
              formatter={(value: unknown) =>
                formatSignedMoney(Number(value) * sign, currency)
              }
              position="right"
            />
          </Bar>
        </BarChart>
      </ChartContainer>
      <ol className="visually-hidden">
        {rows.map((row) => (
          <li key={row.id}>
            {row.name}: {formatSignedMoney(row.magnitudeMinor * sign, currency)}
          </li>
        ))}
      </ol>
    </>
  );
}

export function PortfolioSnapshot({
  onDrilldown,
  onViewHoldings,
}: {
  onDrilldown: (drilldown: PortfolioSnapshotDrilldown) => void;
  onViewHoldings: () => void;
}) {
  const [snapshot, setSnapshot] = useState<PortfolioDashboardSnapshot | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);

  const reload = useCallback(() => {
    setLoading(true);
    setError(null);
    setReloadVersion((current) => current + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const initial = window.setTimeout(() => {
      void Promise.all([
        loadInvestmentHoldings(controller.signal),
        loadPortfolioBaseline(controller.signal),
      ])
        .then(([holdings, baseline]) => {
          if (!controller.signal.aborted) {
            setSnapshot(createPortfolioDashboardSnapshot(holdings, baseline));
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setSnapshot(null);
            setError("Portfolio snapshot unavailable.");
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setLoading(false);
          }
        });
    }, 0);
    return () => {
      window.clearTimeout(initial);
      controller.abort();
    };
  }, [reloadVersion]);

  return (
    <section aria-label="Portfolio snapshot" className="portfolio-snapshot">
      <SectionHeader eyebrow="Current portfolio" title="Portfolio snapshot" />

      {loading && (
        <FormMessage className="portfolio-snapshot__status">
          Loading portfolio snapshot…
        </FormMessage>
      )}
      {!loading && error !== null && (
        <Notice className="portfolio-snapshot__error" tone="error">
          <p>{error}</p>
          <Button onClick={reload} tone="secondary">
            Try again
          </Button>
        </Notice>
      )}
      {!loading && error === null && snapshot !== null && (
        <>
          <PerformanceSummary snapshot={snapshot} />
          <WealthChart />
          <div className="portfolio-snapshot__grid">
            <TopHoldingsPanel
              snapshot={snapshot}
              onViewExposure={(exposureId) =>
                onDrilldown({ type: "exposure", exposureId })
              }
              onViewHoldings={onViewHoldings}
            />

            <Panel
              className="portfolio-snapshot__liquidity"
              eyebrow="Current liquidity"
              title="Portfolio by access"
            >
              <LiquidityChart
                onViewAccess={(accessKey) =>
                  onDrilldown({ type: "access", accessKey })
                }
                snapshot={snapshot}
              />
            </Panel>

            <Panel
              className="portfolio-snapshot__movers"
              eyebrow="Since prior accepted values"
              title="Largest value changes"
            >
              <div className="portfolio-movers">
                <section aria-labelledby="portfolio-movers-up-title">
                  <h3 id="portfolio-movers-up-title">Up</h3>
                  <MoverBarChart
                    currency={snapshot.currency}
                    direction="up"
                    movers={snapshot.moversUp}
                    onViewExposure={(exposureId) =>
                      onDrilldown({ type: "exposure", exposureId })
                    }
                  />
                </section>
                <section aria-labelledby="portfolio-movers-down-title">
                  <h3 id="portfolio-movers-down-title">Down</h3>
                  <MoverBarChart
                    currency={snapshot.currency}
                    direction="down"
                    movers={snapshot.moversDown}
                    onViewExposure={(exposureId) =>
                      onDrilldown({ type: "exposure", exposureId })
                    }
                  />
                </section>
              </div>
            </Panel>
          </div>
        </>
      )}
    </section>
  );
}

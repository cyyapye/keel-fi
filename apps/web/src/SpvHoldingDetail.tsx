import { useHoldingServices } from "./holding-services";
import { HoldingReturnStory, HoldingValueSplit } from "./HoldingReturnStory";
import {
  HoldingPriceSource,
  HoldingPositionFrame,
  HoldingPositionSummary,
  HoldingValueMetric,
} from "./HoldingPositionFrame";
import {
  dailyCloseProvider,
  type MarketReview,
} from "@keel/domain/market-close";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Holding } from "@keel/domain";
import type { calculatePositionPerformance } from "@keel/domain/position-economics";
import {
  Button,
  ActionGroup,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DataItem,
  DataList,
  Stat,
  StatGroup,
  DisclosureIndicator,
  LoadingStatus,
  Text,
  TextLink,
} from "@keel/ui";
import { needsRemainingValue } from "@keel/domain/valuation-record";
import { investmentFeeAmount } from "@keel/domain/investment-fees";
import {
  carryUnavailableReason,
  holdingValueSummary,
  latestHoldingGpMark,
  signedReturn,
} from "./holding-value";
import { holdingInvestmentHasReadbackFacts } from "./holding-investment-readback";
import { HoldingHistory } from "./HoldingHistory";
import {
  HoldingReturn,
  RelatedHoldingEntities,
  type RelatedPosition,
} from "./HoldingSummaryDetails";
import { positionShareSummary } from "./position-share-summary";
import { HoldingLinkButton } from "./HoldingLinkButton";
import {
  HoldingInvestment,
  type HoldingInvestmentHandle,
} from "./HoldingInvestment";
import { followedCloseReviewPath } from "./holding-position-route";
import { HoldingValuationEditor } from "./HoldingValuation";
import { PositionLinksEditor } from "./PositionLinksEditor";
import {
  capitalSummaryLabel,
  positionCapitalSummary,
} from "./position-capital-summary";
import { formatDate, formatMoney, formatSharePrice } from "./format";
import { decimal } from "./decimal-input";

const ManualHoldingEditor = lazy(async () => {
  const module = await import("./ManualHoldingEditor");
  return { default: module.ManualHoldingEditor };
});

export function SpvHoldingDetail({
  holding,
  valuationRequested,
  onValuationRouteClose,
  marketReview,
  onManualNavigationLockChange,
  companyGroupingAction,
  onAccepted,
  onPositionSaved = onAccepted,
  related = [],
}: {
  holding: Holding;
  valuationRequested: boolean;
  onValuationRouteClose: () => void;
  marketReview?: MarketReview | undefined;
  onManualNavigationLockChange?: ((locked: boolean) => void) | undefined;
  companyGroupingAction?: ReactNode;
  onAccepted: () => Promise<void>;
  onPositionSaved?: () => Promise<void>;
  related?: RelatedPosition[];
}) {
  const { request, positionHref } = useHoldingServices();
  const [editingHere, setEditingHere] = useState(false);
  const closeReviewPath = followedCloseReviewPath(holding);
  const editing =
    closeReviewPath === null && (valuationRequested || editingHere);
  useEffect(() => {
    if (valuationRequested && closeReviewPath)
      window.location.replace(closeReviewPath);
  }, [valuationRequested, closeReviewPath]);
  const [payment, setPayment] = useState<string | null>(null);
  const [identityEditing, setIdentityEditing] = useState(false);
  const [investmentEditing, setInvestmentEditing] = useState(false);
  const [readbackPending, setReadbackPending] = useState<
    "investment" | "distributions" | null
  >(null);
  const [historyRevision, setHistoryRevision] = useState(0);
  const acceptedChange = async () => {
    await onAccepted();
    setHistoryRevision((n) => n + 1);
  };
  const acceptedEdit = async () => {
    await onPositionSaved();
    setHistoryRevision((n) => n + 1);
  };
  const heading = useRef<HTMLHeadingElement>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const identityEdit = useRef<HTMLButtonElement>(null);
  const investmentEditor = useRef<HoldingInvestmentHandle>(null);
  const investmentAction = useRef<HTMLButtonElement>(null);
  const {
    record,
    reviewed,
    distributions,
    distributionScope,
    providerReconciled,
    capital: carryCapital,
    after,
    beforeReturn,
    afterReturn,
    carry,
    historical,
  } = holdingValueSummary(holding);
  const distributionReview =
    holding.purchaseContext?.receipt?.details.distributionReview;
  const carryRate = reviewed?.terms.carryPpm;
  const hurdleBasis =
    reviewed?.terms.carryBasis === "gross_cash"
      ? "Cash after refunds"
      : reviewed?.terms.carryBasis === "net_capital"
        ? "Net capital"
        : null;
  const hasProviderDistributions = !holding.manualContext && distributions;
  const scopePending = needsRemainingValue(distributionScope);
  const showCarry =
    hasProviderDistributions ||
    carryRate != null ||
    !!distributionReview ||
    hurdleBasis !== null;
  const rateLabel =
    carryRate == null ? "Rate unknown" : `${decimal(carryRate, 4)}%`;
  const hurdle = carryCapital.capitalBasisMinor;
  const carryTerms = !hurdleBasis
    ? `${rateLabel} · Carry basis unknown`
    : hurdle === null
      ? `${rateLabel} · ${hurdleBasis} amount unknown`
      : `${rateLabel} above ${formatMoney(hurdle)} (${hurdleBasis.toLowerCase()})`;
  const carryHistory = !editing && showCarry && (
    <StatGroup
      className="holding-carry-history"
      role="group"
      aria-label="Carry history"
    >
      <Stat
        variant="financial"
        label="Carry already charged"
        value={
          distributionReview?.priorCarry.status === "known" ? (
            formatMoney(distributionReview.priorCarry.amountMinor)
          ) : (
            <Text as="span" variant="supporting">
              Unknown
            </Text>
          )
        }
      />
      <Stat
        variant="financial"
        label="Capital still to return"
        value={
          carryCapital.capitalRemainingMinor === null ? (
            <Text as="span" variant="supporting">
              Unknown
            </Text>
          ) : (
            formatMoney(carryCapital.capitalRemainingMinor)
          )
        }
      />
    </StatGroup>
  );
  const returnBasis = afterReturn ?? beforeReturn;
  const basis = returnBasis?.costBasisMinor;
  const basisLabel =
    returnBasis?.costBasisSource === "reviewed_spv_estimate"
      ? "estimated net capital"
      : returnBasis?.costBasisSource === "funded_amount_estimate"
        ? "estimated funded amount"
        : returnBasis?.costBasisSource === "provider"
          ? "provider cost basis"
          : "net invested";
  const paidOut =
    historical.status === "available" ? historical.netDistributionsMinor : null;
  const received = carryCapital.investorDistributionsMinor;
  const hasShareCalculation =
    record?.method === "shares" || record?.method === "price_change";
  const unpaid =
    holding.purchaseContext?.receipt?.details.lots.flatMap((lot) =>
      (lot.fees ?? [])
        .filter((f) => f.paymentStatus === "unpaid")
        .map((fee) => ({
          ...fee,
          amount: investmentFeeAmount(fee, {
            grossCashMinor: lot.grossCashMinor,
            refundMinor:
              lot.capitalReturn?.status === "received"
                ? lot.capitalReturn.amountMinor
                : 0,
            netCapitalMinor: lot.netCapitalMinor,
          }),
        })),
    ) ?? [];
  const paymentDetail = unpaid.find((f) => f.id === payment);
  const capital = positionCapitalSummary(
    holding.purchaseContext?.receipt,
    holding.purchaseContext?.snapshotId,
  );
  const shares = positionShareSummary(
    holding.purchaseContext,
    Boolean(record?.followSource),
  );
  const shareMetadata = shares && (
    <span className="holding-metadata">
      {shares.estimated && (
        <abbr title="Estimated shares" aria-label="Estimated">
          ≈
        </abbr>
      )}
      {decimal(shares.quantityMicros, 6)}{" "}
      {shares.quantityMicros === 1_000_000 ? "share" : "shares"}
      {shares.asOf && <> · {formatDate(shares.asOf)}</>}
    </span>
  );
  const lots = holding.purchaseContext?.receipt?.details.lots;
  const recordedManualCash =
    holding.manualContext &&
    lots?.length &&
    lots.every((lot) => lot.grossCashMinor !== null)
      ? lots.reduce((total, lot) => total + BigInt(lot.grossCashMinor!), 0n)
      : null;
  const cashPaidMinor = holding.manualContext
    ? recordedManualCash !== null &&
      recordedManualCash <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(recordedManualCash)
      : null
    : (holding.investedMinor ?? null);
  const cashPaidInSummary =
    capital?.amountMinor == null &&
    (holding.manualContext || !record) &&
    cashPaidMinor !== null;
  const omitCashPaid = Boolean(
    holding.manualContext && cashPaidInSummary && lots?.length === 1,
  );
  const hasInvestmentFacts = holdingInvestmentHasReadbackFacts(
    holding,
    omitCashPaid,
  );
  const needsAddInvestment = Boolean(
    holding.manualContext &&
    !hasInvestmentFacts &&
    capital?.amountMinor == null &&
    cashPaidMinor === null,
  );
  const showSummary =
    showCarry ||
    !holding.manualContext ||
    record !== null ||
    capital?.amountMinor != null ||
    cashPaidMinor !== null ||
    Boolean(shares);
  const investmentEditAction =
    holding.manualContext && !hasInvestmentFacts && !investmentEditing ? (
      <Button
        ref={investmentAction}
        tone="quiet"
        aria-label="Edit investment"
        disabled={editing}
        onClick={() => investmentEditor.current?.edit()}
      >
        Edit
      </Button>
    ) : null;
  const addValuationAction = (
    <Button
      ref={edit}
      tone="quiet"
      disabled={investmentEditing}
      onClick={() => setEditingHere(true)}
    >
      Add valuation
    </Button>
  );
  useEffect(() => {
    if (!editing) heading.current?.focus();
  }, [holding.id, editing]);
  const close = () => {
    setEditingHere(false);
    if (valuationRequested) onValuationRouteClose();
    requestAnimationFrame(() => edit.current?.focus());
  };
  const label =
    record?.origin === "at_cost"
      ? "At cost"
      : record?.origin === "judgment"
        ? holding.manualContext
          ? "Your estimate"
          : "My estimate"
        : record?.origin === "proxy"
          ? `${record.sourceLabel} price proxy`
          : record?.method === "shares" || record?.method === "price_change"
            ? "Estimated value"
            : "Reported value";
  const acceptedClose = holding.purchaseContext?.receipt?.publicClose;
  const closeQuote = acceptedClose ?? marketReview?.quote;
  const followsClose = Boolean(
    acceptedClose && record?.origin === "public_close",
  );
  const closeProvider = closeQuote && dailyCloseProvider(closeQuote);
  const gp = closeQuote
    ? latestHoldingGpMark(
        holding,
        marketReview?.positions.find((p) => p.id === holding.id)?.latestGpPrice,
      )
    : null;
  const sourceDate = record?.effectiveDate;
  const sourceName =
    record &&
    record.origin !== "proxy" &&
    (record.origin !== "judgment" || record.sourceUrl)
      ? record.sourceLabel
      : null;
  const source =
    sourceName && record?.sourceUrl ? (
      <TextLink
        className="holding-source-link"
        href={record.sourceUrl}
        target="_blank"
        rel="noreferrer"
      >
        {sourceName}
      </TextLink>
    ) : !sourceDate ? (
      sourceName
    ) : null;
  const calculationContext = [
    !source && record?.origin === "gp" && sourceName,
    distributionScope &&
      {
        remaining_only: "Remaining investment only",
        includes_distributions: "Includes earlier distributions",
        unknown: "Distribution coverage unknown",
      }[distributionScope],
    hasProviderDistributions &&
      (!distributionReview
        ? "Provider distributions not reviewed"
        : providerReconciled && "Provider distributions reconciled"),
    after?.method === "legacy_remaining_only" &&
      "Carry based on remaining value only",
  ]
    .filter(Boolean)
    .join(" · ");
  const showCarryReason =
    !!record &&
    !showCarry &&
    carry.status === "unavailable" &&
    carry.reason !== "unknown_source_carry";
  const showReturnBasis = returnBasis?.totalReturnPpm != null && basis != null;
  const hasCalculation =
    hasShareCalculation ||
    calculationContext ||
    showReturnBasis ||
    (received != null && received !== paidOut) ||
    !!reviewed?.includedReturnedCapitalMinor ||
    !!paidOut ||
    showCarryReason ||
    (record && historical.status === "unavailable");
  const remainingLabel = scopePending
    ? distributionScope === "includes_distributions"
      ? `${label} including distributions`
      : label
    : record?.origin === "at_cost"
      ? "Remaining value at cost"
      : record?.origin === "judgment"
        ? holding.manualContext
          ? "Your estimate of remaining value"
          : "My estimate of remaining value"
        : record?.origin === "proxy"
          ? "Estimated value"
          : record?.method === "shares" || record?.method === "price_change"
            ? "Estimated remaining value"
            : "Reported remaining value";
  const editButton = closeReviewPath ? (
    <TextLink
      href={closeReviewPath}
      aria-label="Change exposure valuation source"
    >
      Change
    </TextLink>
  ) : (
    !editing && (
      <Button
        ref={edit}
        tone="quiet"
        aria-label="Edit valuation"
        disabled={investmentEditing}
        onClick={() => setEditingHere(true)}
      >
        Edit
      </Button>
    )
  );
  const valuationEditor = editing && (
    <HoldingValuationEditor
      fetch={request}
      key={holding.id}
      holding={holding}
      onAccepted={acceptedEdit}
      onSaved={() => {
        if (valuationRequested) {
          // Keep the refresh/retry notice mounted. Reloads should now open the saved position.
          setEditingHere(true);
          onValuationRouteClose();
        }
      }}
      onClose={close}
    />
  );
  const terms = !editing && showCarry && (
    <div className="holding-terms-line">
      <h4>Carry</h4>
      <Text as="span">{carryTerms}</Text>
    </div>
  );
  const calculation =
    !editing && hasCalculation ? (
      <Collapsible className="holding-calculation">
        <div className="holding-calculation-heading">
          {terms}
          <CollapsibleTrigger layout="inline">
            Calculation
            <DisclosureIndicator />
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent>
          {hasShareCalculation && (
            <DataList layout="rows">
              {record?.method === "shares" && (
                <DataItem
                  label="Shares × price"
                  value={`${decimal(record.quantityMicros, 6)} × ${formatSharePrice(record.priceMicros!)}`}
                />
              )}
              {record?.method === "price_change" &&
                acceptedClose?.proxyBasis?.method === "price_change" && (
                  <>
                    <DataItem
                      label="Starting SPV value"
                      value={[
                        formatMoney(acceptedClose.proxyBasis.startMinor),
                        acceptedClose.proxyBasis.valueDate &&
                          formatDate(acceptedClose.proxyBasis.valueDate),
                        acceptedClose.proxyBasis.sourceLabel,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    />
                    <DataItem
                      label="Starting close"
                      value={`${formatSharePrice(acceptedClose.proxyBasis.startPriceMicros)}/share · ${formatDate(acceptedClose.proxyBasis.startDate)}`}
                    />
                  </>
                )}
              {record?.origin === "proxy" && (
                <DataItem
                  label="Price source"
                  value={
                    <>
                      {record.sourceUrl ? (
                        <TextLink
                          href={record.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {record.sourceLabel}
                        </TextLink>
                      ) : (
                        record.sourceLabel
                      )}
                      {record.crossClassProxy
                        ? " · Cross-class proxy"
                        : " · Price proxy"}
                    </>
                  }
                />
              )}
              {record?.origin === "proxy" && record.sourceContinuation && (
                <>
                  {!record.shareClass && (
                    <DataItem
                      label="Assumed share class"
                      value={record.sourceContinuation.shareClass}
                    />
                  )}
                  {!record.shareBasis && (
                    <DataItem
                      label="Assumed shares per original share"
                      value={
                        record.sourceContinuation.shareBasis.unitsPerOriginal
                      }
                    />
                  )}
                </>
              )}
            </DataList>
          )}
          {showReturnBasis ? (
            <Text>
              Returns use <strong>{formatMoney(basis)}</strong> {basisLabel}
              {paidOut != null && paidOut > 0 && (
                <>
                  {" "}
                  and include <strong>{formatMoney(paidOut)}</strong> in
                  distributions
                </>
              )}
              .
            </Text>
          ) : paidOut != null && paidOut > 0 ? (
            <Text>{formatMoney(paidOut)} in distributions</Text>
          ) : null}
          {received != null && received !== paidOut && (
            <Text>{formatMoney(received)} in recorded distributions</Text>
          )}
          {(reviewed?.includedReturnedCapitalMinor ?? 0) > 0 && (
            <Text>
              {formatMoney(reviewed!.includedReturnedCapitalMinor!)} in refunds
              excluded from distributions
            </Text>
          )}
          {calculationContext && (
            <Text variant="supporting">{calculationContext}</Text>
          )}
          {showCarryReason && (
            <Text>{carryUnavailableReason(carry.reason)}</Text>
          )}
          {historical.status === "unavailable" && (
            <p>
              Total return unavailable.{" "}
              {carryUnavailableReason(historical.reason)}
            </p>
          )}
        </CollapsibleContent>
      </Collapsible>
    ) : (
      terms
    );
  const value = (
    amount: number,
    title: string,
    performance: ReturnType<typeof calculatePositionPerformance> | null,
    kind: "reported" | "calculated" | "comparison",
    info?: string,
  ) => (
    <HoldingValueMetric
      label={title}
      info={info}
      action={kind !== "calculated" && editButton}
      approximate={kind !== "calculated" && record?.origin === "proxy"}
      amount={formatMoney(amount)}
    >
      {performance?.totalReturnPpm != null && (
        <div
          className={
            kind !== "comparison"
              ? "holding-primary-return"
              : "holding-before-return"
          }
        >
          {kind !== "comparison" && (
            <span>
              {record?.carryStatus === "before_carry" && !after
                ? "Return before carry"
                : "Total return"}
            </span>
          )}
          <HoldingReturn
            percent={signedReturn(performance.totalReturnPpm)}
            accessiblePercent={`Return ${title.toLowerCase().includes("before") ? "before remaining" : "after"} carry ${signedReturn(performance.totalReturnPpm)}`}
            performance={performance}
            estimated={
              record?.origin === "proxy" ||
              record?.origin === "judgment" ||
              record?.method === "shares" ||
              (title.includes("After carry") &&
                record?.carryStatus !== "after_carry") ||
              performance.costBasisSource === "funded_amount_estimate" ||
              performance.costBasisSource === "reviewed_spv_estimate"
            }
            date={kind !== "calculated" ? sourceDate : null}
            formatAmount={formatMoney}
          />
        </div>
      )}
      {kind !== "calculated" &&
        record?.origin !== "public_close" &&
        (source || (sourceDate && performance?.totalReturnPpm == null)) && (
          <p className="holding-metadata">
            {sourceDate && performance?.totalReturnPpm == null && (
              <>
                <time dateTime={sourceDate}>{formatDate(sourceDate)}</time>
                {source && " · "}
              </>
            )}
            {source}
          </p>
        )}
      {kind !== "calculated" && scopePending && !editing && (
        <p className="distribution-result-limit">
          {distributionScope === "includes_distributions"
            ? "Edit the valuation to enter only what remains."
            : holding.inTransit?.length
              ? "For total return, edit the SPV valuation to confirm whether it excludes all past distributions."
              : "Edit the valuation to confirm whether the total excludes earlier distributions."}
        </p>
      )}
      {kind !== "calculated" && followsClose && closeQuote && (
        <p className="holding-metadata">
          {record?.method === "price_change"
            ? `Tracks the percentage change in ${closeQuote.ticker}’s close`
            : acceptedClose?.proxyBasis?.method === "indicative_shares"
              ? `Uses ${closeQuote.ticker}’s close as a 1:1 price proxy`
              : `Based on ${closeQuote.ticker}’s ${closeProvider ? "daily close" : "closing price"}`}
        </p>
      )}
      {kind !== "calculated" &&
        record?.origin === "proxy" &&
        holding.purchaseContext?.priceProxyStatus?.stale && (
          <p className="holding-metadata">Using last valid price</p>
        )}
      {title.includes("After carry") &&
        unpaid.map((f) => (
          <p className="holding-metadata" key={f.id}>
            Excludes {f.amount !== null ? `${formatMoney(f.amount)} ` : ""}
            unpaid {f.label.toLowerCase()}
          </p>
        ))}
    </HoldingValueMetric>
  );
  const beforeValue =
    record?.carryStatus === "before_carry" &&
    value(
      record.valueMinor,
      record.origin === "proxy"
        ? "Before carry"
        : `${remainingLabel} · Before carry`,
      beforeReturn,
      after ? "comparison" : "reported",
      record.origin === "proxy" ? "Estimated value" : undefined,
    );
  const primaryValue = after
    ? value(
        after.proceedsMinor,
        `${after.alreadyAfterCarry ? remainingLabel : "Estimated remaining value"} · After carry`,
        afterReturn,
        after.alreadyAfterCarry ? "reported" : "calculated",
      )
    : record?.carryStatus === "unknown"
      ? value(
          record.valueMinor,
          `${remainingLabel} · Valuation before/after carry unknown`,
          null,
          "reported",
        )
      : beforeValue;
  const capitalAmount =
    capital?.amountMinor ?? (cashPaidInSummary ? cashPaidMinor : null);
  const capitalLabel =
    capital?.amountMinor != null ? capitalSummaryLabel(capital) : "Cash paid";
  const invested =
    capitalAmount !== null ? (
      <Stat
        as="div"
        role="group"
        aria-label={
          capital?.amountMinor != null ? "Invested capital" : "Cash paid"
        }
        className="holding-invested"
        variant="financial"
        label={
          <>
            {capitalLabel}
            {investmentEditAction}
          </>
        }
        value={formatMoney(capitalAmount)}
        detail={shareMetadata ?? undefined}
        detailAs="span"
      />
    ) : shareMetadata ? (
      <div className="holding-share-only">{shareMetadata}</div>
    ) : null;
  if (identityEditing)
    return (
      <Suspense
        fallback={<LoadingStatus>Loading holding editor…</LoadingStatus>}
      >
        <ManualHoldingEditor
          holding={holding}
          onClose={() => {
            setIdentityEditing(false);
            requestAnimationFrame(() => identityEdit.current?.focus());
          }}
          onNavigationLockChange={onManualNavigationLockChange}
          onSaved={async () => {
            await acceptedChange();
            setIdentityEditing(false);
            requestAnimationFrame(() => identityEdit.current?.focus());
          }}
        />
      </Suspense>
    );
  if (paymentDetail)
    return (
      <section
        className="holding-detail-workspace spv-holding"
        aria-label="Payment details"
      >
        <Button tone="quiet" onClick={() => setPayment(null)}>
          Back to holding
        </Button>
        <h2>Payment details</h2>
        <p>{holding.positionName}</p>
        <DataList layout="rows">
          <DataItem
            label={paymentDetail.label}
            value={
              paymentDetail.amount === null
                ? "Amount unknown"
                : formatMoney(paymentDetail.amount)
            }
          />
          <DataItem
            label="Due"
            value={
              paymentDetail.dueDate
                ? formatDate(paymentDetail.dueDate)
                : "Date unknown"
            }
          />
          <DataItem label="Status" value="Unpaid" />
        </DataList>
      </section>
    );
  return (
    <HoldingPositionFrame
      title={
        holding.manualContext
          ? holding.positionName
          : (holding.exposureName ??
            holding.acceptedLegalName ??
            holding.positionName)
      }
      headingRef={heading}
      link={
        <HoldingLinkButton
          kind="position"
          id={holding.id}
          icon
          {...(positionHref && { href: positionHref })}
        />
      }
      metadata={
        <>
          {holding.manualContext
            ? holding.positionKind === "direct"
              ? "Direct"
              : holding.positionKind === "fund_interest"
                ? "Fund"
                : "SPV"
            : (holding.acceptedLegalName ?? holding.positionName)}{" "}
          · {holding.ownerLabel}
        </>
      }
      headerDetails={
        <>
          {" "}
          {holding.manualContext && (
            <>
              <p className="holding-metadata">Entered by you</p>
              <Button
                ref={identityEdit}
                tone="quiet"
                disabled={editing || investmentEditing}
                onClick={() => setIdentityEditing(true)}
              >
                Edit holding details
              </Button>
            </>
          )}
          <RelatedHoldingEntities positions={related} />
        </>
      }
    >
      {companyGroupingAction}
      {readbackPending ? (
        <p role="status" className="distribution-result-limit">
          {readbackPending === "investment"
            ? "Investment was saved."
            : "Distributions were saved."}{" "}
          Reload to see the latest available figures.
        </p>
      ) : (
        <>
          {investmentEditing && <p className="eyebrow">Saved values</p>}
          {showSummary && (
            <div className="hero holding-summary-hero">
              <HoldingPositionSummary>
                {primaryValue && (
                  <div className="holding-primary">{primaryValue}</div>
                )}
                {after && beforeValue && (
                  <div className="holding-reported">{beforeValue}</div>
                )}
                {!editing && showCarry ? (
                  <section aria-label="Carry" className="holding-carry">
                    {after && after.carryMinor !== null ? (
                      <HoldingValueSplit
                        remaining={after.proceedsMinor}
                        carry={after.carryMinor}
                      />
                    ) : (
                      <p className="holding-carry-status">
                        {carry.status === "available"
                          ? "Valuation already reflects carry"
                          : carry.reason === "unknown_source_carry"
                            ? "Awaiting valuation classification"
                            : carryUnavailableReason(carry.reason)}
                      </p>
                    )}
                    {calculation}
                    {hasProviderDistributions &&
                      distributionReview &&
                      !providerReconciled && (
                        <p className="distribution-result-limit">
                          Provider distributions need review.
                        </p>
                      )}
                  </section>
                ) : (
                  calculation
                )}
                <HoldingReturnStory
                  capital={invested}
                  paidOut={paidOut}
                  review={distributionReview}
                  performance={returnBasis}
                  basisLabel={basisLabel}
                  afterCarry={after != null}
                />
                {carryHistory}
              </HoldingPositionSummary>
            </div>
          )}
          {closeQuote && (
            <StatGroup
              as="section"
              aria-label="Valuation sources"
              className="holding-price-sources"
            >
              <HoldingPriceSource
                label={`${closeQuote.ticker} ${closeProvider ? "daily close" : "closing price"}${followsClose ? "" : " (reference)"}`}
                value={formatSharePrice(closeQuote.priceMicros)}
                perShare
                date={closeQuote.date}
                source={
                  closeProvider
                    ? `${closeQuote.venue} via ${closeProvider}`
                    : closeQuote.venue
                }
              />
              {gp ? (
                <HoldingPriceSource
                  label="Latest GP mark"
                  value={
                    gp.unit === "share"
                      ? formatSharePrice(gp.value)
                      : formatMoney(gp.value)
                  }
                  perShare={gp.unit === "share"}
                  date={gp.date}
                  source={gp.source}
                />
              ) : (
                <Stat
                  variant="financial"
                  label="Latest GP mark"
                  value="Unavailable"
                />
              )}
            </StatGroup>
          )}
          {needsAddInvestment && !editing && !investmentEditing && (
            <ActionGroup className="holding-detail-actions">
              <Button
                ref={investmentAction}
                tone="quiet"
                onClick={() => investmentEditor.current?.edit()}
              >
                Add investment details
              </Button>
              {!record && addValuationAction}
            </ActionGroup>
          )}
          {!record && !needsAddInvestment ? (
            <section
              className="holding-valuation-section"
              aria-labelledby="holding-valuation-heading"
            >
              <div className="holding-section-heading">
                <h3 id="holding-valuation-heading">Valuation</h3>
                {!editing && addValuationAction}
              </div>
              {valuationEditor}
            </section>
          ) : editing ? (
            valuationEditor
          ) : null}
        </>
      )}
      {!readbackPending &&
        unpaid.map((f) => (
          <div
            className="holding-section-heading holding-payment-summary"
            key={f.id}
          >
            <div>
              <h3>
                {f.label}
                {f.amount !== null ? ` · ${formatMoney(f.amount)}` : ""}
              </h3>
              <p className="holding-metadata">
                {f.dueDate ? `Due ${formatDate(f.dueDate)} · ` : ""}Unpaid
              </p>
            </div>
            <Button
              tone="quiet"
              disabled={editing || investmentEditing}
              onClick={() => setPayment(f.id)}
            >
              Review payment
            </Button>
          </div>
        ))}
      <HoldingInvestment
        key={holding.id}
        holding={holding}
        editorRef={investmentEditor}
        omitCashPaid={omitCashPaid}
        disabled={editing}
        onAccepted={acceptedEdit}
        onReadbackPendingChange={setReadbackPending}
        onEditingChange={(open) => {
          setInvestmentEditing(open);
          if (!open && holding.manualContext)
            requestAnimationFrame(() => investmentAction.current?.focus());
        }}
      />
      <fieldset
        className="holding-form-fieldset holding-linked-records"
        disabled={editing || investmentEditing}
      >
        <PositionLinksEditor
          positionId={holding.id}
          hasLinkedRecords={holding.hasLinkedRecords ?? false}
          onAccepted={acceptedChange}
          presentation="section"
        />
      </fieldset>
      <Collapsible className="holding-history">
        <CollapsibleTrigger layout="inline">
          <h3>Sources &amp; history</h3>
          <DisclosureIndicator />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <p className="holding-metadata">
            {holding.sourceLabel} · {holding.manualContext ? "Recorded " : ""}
            {formatDate(
              holding.manualContext
                ? holding.retrievedAt.slice(0, 10)
                : holding.effectiveDate,
            )}
          </p>
          <HoldingHistory
            key={`${holding.id}:${historyRevision}`}
            positionId={holding.id}
          />
        </CollapsibleContent>
      </Collapsible>
    </HoldingPositionFrame>
  );
}

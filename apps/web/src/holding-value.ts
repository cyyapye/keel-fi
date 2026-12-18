import type { MarketReview } from "@keel/domain/market-close";
import type { Holding } from "@keel/domain";
import type { PositionValuationEvidenceSchema } from "@keel/domain/position-purchases";
import {
  currentReportedValueReview,
  hasDistributions,
  distributionHistoryChanged,
  currentDistributionScope,
  reviewedInvestmentFromReceipt,
  effectivePositionValuation,
} from "@keel/domain/position-purchases";
import {
  assessInvestmentCarry,
  reconcileHistoricalProceeds,
  summarizeInvestmentCarryCapital,
  type DistributionReview,
  type ReviewedInvestment,
  type CarryAssessment,
  type HistoricalProceedsAssessment,
} from "@keel/domain/investment-details";
import { calculatePositionPerformance } from "@keel/domain/position-economics";
import type { ValuationRecord } from "@keel/domain/valuation-record";
import { formatMoney } from "./format";
export function netInvestmentBreakdown(
  capital: ReviewedInvestment | undefined,
  format: (minor: number) => string = formatMoney,
) {
  const contributed =
    capital?.cashPaidMinor != null && capital.additionalPaidFeesMinor !== null
      ? capital.cashPaidMinor - (capital.additionalPaidFeesMinor ?? 0)
      : null;
  const amounts = [
    [contributed, "paid in"],
    [capital?.upfrontDeductionsMinor, "upfront deductions"],
    [capital?.returnedCapitalMinor, "received refund"],
  ] as const;
  return amounts
    .flatMap(([minor, label]) =>
      minor == null ? [] : [`${format(minor)} ${label}`],
    )
    .join(" · ");
}
type Evidence = ReturnType<typeof PositionValuationEvidenceSchema.parse>;
function retainedGpRecord(holding: Holding) {
  const context = holding.purchaseContext!;
  return context.receipt?.details.valuation?.snapshotId === context.snapshotId
    ? context.receipt.details.valuation.records.find(
        (r) => r.id === "gp" && r.origin === "gp",
      )
    : undefined;
}

export function gpRecord(
  holding: Holding,
  evidence?: Evidence | null,
): ValuationRecord {
  return (
    retainedGpRecord(holding) ??
    reportedRecord(
      holding,
      holding.positionValueContext?.acceptedAdjustment,
      evidence,
    )
  );
}

function reportedValueReview(
  context: NonNullable<Holding["purchaseContext"]>,
  total: number | null,
) {
  return currentReportedValueReview(
    context.receipt,
    context.snapshotId,
    total,
    context.reportedValueSnapshotId ?? context.snapshotId,
  );
}

function reportedRecord(
  holding: Holding,
  adjustment?: NonNullable<
    Holding["positionValueContext"]
  >["acceptedAdjustment"],
  evidence?: Evidence | null,
): ValuationRecord {
  const context = holding.purchaseContext!;
  const total = adjustment?.valueMinor ?? context.reportedValueMinor ?? null;
  const review = reportedValueReview(context, total);
  const price = evidence?.prices.find(
    (p) =>
      p.positionId ===
        (holding.linkedReportedValue?.sourcePositionId ?? holding.id) &&
      p.markMicros !== null,
  );
  return {
    id: "gp",
    shareBasis: price?.shareBasis ?? null,
    priceSourcePositionId:
      price?.priceSourcePositionId ?? price?.positionId ?? null,
    origin: "gp",
    totalMinor: total,
    priceMicros: price?.markMicros ?? null,
    priceDate: price?.markDate ?? null,
    effectiveDate:
      adjustment?.effectiveDate ??
      (review
        ? (review.effectiveDate ?? "")
        : (context.sourceObservedOn ?? "")),
    shareClass:
      price?.shareClass ?? context.receipt?.details.lots[0]?.shareClass ?? null,
    carryStatus: review?.carryStatus ?? "unknown",
    sourceLabel:
      adjustment?.sourceLabel ??
      review?.sourceLabel ??
      context.reportedSourceLabel ??
      holding.sourceLabel,
    sourceUrl: adjustment?.sourceUrl ?? null,
    sourceEvidenceId: price?.id ?? null,
    sourcePositionId: price?.positionId ?? null,
    sourceCapturedAt: price?.capturedAt ?? null,
    watchEvidenceId: null,
  };
}
type GpPrice = NonNullable<MarketReview["positions"][number]["latestGpPrice"]>;
type GpReference = {
  unit: "share" | "position";
  value: number;
  date: string | null;
  source: string;
};

export function latestHoldingGpMark(
  holding: Holding,
  exposurePrice?: GpPrice,
): GpReference | null {
  const candidates: GpReference[] = [];
  const retained = retainedGpRecord(holding);
  for (const p of [
    holding.purchaseContext?.receipt?.latestGpPrice,
    exposurePrice,
  ]) {
    if (p)
      candidates.push({
        unit: "share",
        value: p.priceMicros,
        date: p.priceDate,
        source: p.sourceLabel,
      });
  }
  if (retained?.priceMicros != null)
    candidates.push({
      unit: "share",
      value: retained.priceMicros,
      date: retained.priceDate ?? null,
      source: retained.sourceLabel,
    });
  const adjustment = holding.positionValueContext?.acceptedAdjustment;
  if (adjustment?.sourceKind === "gp_update") {
    candidates.push({
      unit: "position",
      value: adjustment.valueMinor,
      date: adjustment.effectiveDate,
      source: adjustment.sourceLabel,
    });
  }
  if (retained?.totalMinor != null) {
    candidates.push({
      unit: "position",
      value: retained.totalMinor,
      date: retained.effectiveDate || null,
      source: retained.sourceLabel,
    });
  }
  const context = holding.purchaseContext!;
  if (context.reportedValueMinor != null) {
    const review = reportedValueReview(context, context.reportedValueMinor);
    candidates.push({
      unit: "position",
      value: context.reportedValueMinor,
      date: review?.effectiveDate ?? null,
      source:
        review?.sourceLabel ??
        context.reportedSourceLabel ??
        holding.sourceLabel,
    });
  }
  return (
    candidates.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""))[0] ??
    null
  );
}

export function signedReturn(ppm: number) {
  const n = BigInt(ppm);
  const absolute = n < 0n ? -n : n;
  return `${n < 0n ? "−" : "+"}${absolute / 10000n}.${((absolute % 10000n) / 100n).toString().padStart(2, "0")}%`;
}
export function holdingValueSummary(
  holding: Holding,
  distributionReview?: DistributionReview,
) {
  const context = holding.purchaseContext!;
  const receipt = context.receipt;
  const selected = effectivePositionValuation(receipt, context.snapshotId);
  const fallback = gpRecord(holding);
  const record =
    selected ??
    (fallback.totalMinor !== null
      ? {
          ...fallback,
          valueMinor: fallback.totalMinor,
          method: "total" as const,
          quantityMicros: null,
        }
      : null);
  const originalInvestment = reviewedInvestmentFromReceipt(receipt);
  const investment =
    originalInvestment && distributionReview
      ? { ...originalInvestment, distributionReview }
      : originalInvestment;
  const receiptReview =
    distributionReview ?? receipt?.details.distributionReview;
  const reviewed =
    investment &&
    (investment.appliesUntilSuperseded ||
      investment.snapshotId === context.snapshotId)
      ? { ...investment, ...(distributionReview ? { distributionReview } : {}) }
      : undefined;
  const valuationDate = record?.effectiveDate || null;
  const distributions = hasDistributions(
    receiptReview,
    holding.realizedValueMinor,
    investment?.includedReturnedCapitalMinor,
  );
  const scope =
    record && distributions
      ? currentDistributionScope(
          receipt,
          context.snapshotId,
          context.reportedValueSnapshotId ?? context.snapshotId,
          record,
        )
      : undefined;
  const distributionScope =
    scope &&
    distributionReview &&
    distributionHistoryChanged(
      receipt?.details.distributionReview,
      distributionReview,
    )
      ? ("unknown" as const)
      : scope;
  const carry = assessInvestmentCarry({
    distributionScope,
    valueMinor: record?.valueMinor ?? null,
    carryStatus: record?.carryStatus ?? "unknown",
    valuationDate,
    investment: reviewed,
  });
  const after = carry.status === "available" ? carry : null;
  const capital = summarizeInvestmentCarryCapital({
    investment: reviewed,
    asOfDate:
      reviewed?.distributionReview?.coverage.throughDate ?? valuationDate,
  });
  const historicalInputs = {
    review: receiptReview,
    providerSnapshotId: context.snapshotId,
    realizedValueMinor: holding.realizedValueMinor ?? null,
    includedRefundMinor: investment?.includedReturnedCapitalMinor ?? 0,
    excludedRefundMinor: investment?.additionalReturnedCapitalMinor ?? 0,
    refundReconciliationPending:
      investment?.returnedCapitalReconciliationPending ?? false,
  };
  const historical = reconcileHistoricalProceeds({
    ...historicalInputs,
    asOfDate: valuationDate,
  });
  const providerReconciled =
    receiptReview &&
    reconcileHistoricalProceeds({
      ...historicalInputs,
      asOfDate: receiptReview.coverage.throughDate,
    }).status === "available";
  const performance = (valueMinor: number) =>
    receiptReview && !reviewed
      ? null
      : calculatePositionPerformance({
          distributionScope,
          currentValueMinor: valueMinor,
          currentValueReported: true,
          realizedValueMinor: holding.realizedValueMinor ?? null,
          providerCostBasisMinor: holding.costBasisMinor ?? null,
          fundedMinor: holding.investedMinor ?? null,
          economicsContext: {
            ...(holding.positionEconomicsContext ?? {
              currency: context.currency,
              committedMinor: holding.investedMinor ?? 0,
              fundedMinor: holding.investedMinor ?? 0,
              acceptedTerms: null,
              reportedTerms: null,
            }),
            snapshotId: context.snapshotId,
            reviewedInvestment: investment,
          },
          allowFundedAmountEstimate: !holding.manualContext,
          valuationDate,
        });
  return {
    record,
    distributions,
    distributionScope,
    providerReconciled,
    reviewed,
    after,
    carry,
    capital,
    historical,
    beforeReturn:
      record?.carryStatus === "before_carry"
        ? performance(record.valueMinor)
        : null,
    afterReturn: after ? performance(after.proceedsMinor) : null,
  };
}

type UnavailableReason =
  | Extract<CarryAssessment, { status: "unavailable" }>["reason"]
  | Extract<HistoricalProceedsAssessment, { status: "unavailable" }>["reason"];
export function carryUnavailableReason(reason: UnavailableReason): string {
  return (
    {
      missing_value: "The remaining value is unknown.",
      unverified_remaining_value:
        "Awaiting a value that excludes distributions.",
      unknown_source_carry:
        "The source value does not specify carry treatment.",
      unknown_carry_rate: "The carry rate is unknown.",
      unknown_capital: "The contributed-capital hurdle is unknown.",
      incomplete_history: "Distribution history is incomplete.",
      unknown_distribution_value: "A historical distribution value is unknown.",
      unknown_prior_carry: "Carry already charged is unknown.",
      missing_valuation_date: "The valuation date is unknown.",
      history_coverage:
        "Distribution history does not cover this valuation date.",
      valuation_predates_distribution:
        "A distribution falls after this valuation date.",
      carry_exceeds_remaining_value:
        "Estimated carry exceeds the remaining value.",
      precision: "The amount exceeds supported precision.",
      unknown_refund_inclusion: "Refund inclusion is unknown.",
      unknown_provider_distributions:
        "The provider-reported distribution total is unknown.",
      provider_amount_mismatch:
        "Provider-reported distributions and complete distribution history do not reconcile. Review which distributions are already included before calculating total return.",
      provider_binding_stale:
        "Distribution inclusion needs review against the current provider statement.",
      unknown_provider_inclusion:
        "Distribution inclusion in provider-reported distributions is unknown.",
      unsupported_mixed_inclusion:
        "Provider-reported distributions include only some recorded distributions.",
    } satisfies Record<UnavailableReason, string>
  )[reason];
}

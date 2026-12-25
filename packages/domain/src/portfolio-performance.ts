import {
  investedAmountFallback,
  type InvestmentExposurePosition,
} from "./exposure-read-model";
import type { InvestmentHoldingsView } from "./investment-holdings-view";
import {
  assessInvestmentCarry,
  reconcileHistoricalProceeds,
} from "./investment-details";
import { calculatePositionPerformance } from "./position-economics";
import { needsRemainingValue } from "./valuation-record";
import { effectivePositionValuation } from "./position-purchases";

export type PortfolioReturn = {
  eligibleCount: number;
  totalCount: number;
  estimatedCount: number;
  basisMinor: number;
  valueMinor: number;
  distributionsMinor: number;
  gainMinor: number;
  returnPpm: number | null;
};

export type PortfolioMultiple = {
  eligibleCount: number;
  totalCount: number;
  estimatedCount: number;
  paidInMinor: number;
  valueMinor: number;
  distributionsMinor: number;
  multiplePpm: number | null;
};

export type PortfolioPerformance = {
  costBasis: {
    eligibleCount: number;
    estimatedCount: number;
    basisMinor: number;
  };
  holdingReturn: PortfolioReturn;
  strictReturn: PortfolioReturn;
  privateAfterCarryReturn: PortfolioReturn;
  privateTvpi: PortfolioMultiple & {
    atCostCount: number;
    fundedAmountCount: number;
    unknownCarryCount: number;
  };
  privateDpi: PortfolioMultiple;
};

function integer(value: bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result))
    throw new Error("Portfolio performance exceeds safe integer limits.");
  return result;
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator > 0
    ? integer((BigInt(numerator) * 1_000_000n) / BigInt(denominator))
    : null;
}

function add(left: number, right: number): number {
  return integer(BigInt(left) + BigInt(right));
}

function isPrivate(position: InvestmentExposurePosition): boolean {
  return (
    position.manualContext?.classification === "private_paper" ||
    position.isPrivateCompanyPosition ||
    position.positionKind === "spv_interest" ||
    (position.positionKind === "fund_interest" && position.ticker === null)
  );
}

function emptyMultiple(): PortfolioMultiple {
  return {
    eligibleCount: 0,
    totalCount: 0,
    estimatedCount: 0,
    paidInMinor: 0,
    valueMinor: 0,
    distributionsMinor: 0,
    multiplePpm: null,
  };
}

function emptyReturnTotals() {
  return {
    eligibleCount: 0,
    estimatedCount: 0,
    basisMinor: 0,
    valueMinor: 0,
    distributionsMinor: 0,
  };
}

function investmentReturn(
  totals: ReturnType<typeof emptyReturnTotals>,
  totalCount: number,
): PortfolioReturn {
  const gainMinor = integer(
    BigInt(totals.valueMinor) +
      BigInt(totals.distributionsMinor) -
      BigInt(totals.basisMinor),
  );
  return {
    ...totals,
    totalCount,
    gainMinor,
    returnPpm: ratio(gainMinor, totals.basisMinor),
  };
}

/**
 * Current accepted holdings only, in one currency. These are ratios of summed
 * amounts, never averages of holding returns or a time-weighted account return.
 * Iterate legal positions once; exposure mappings must not multiply capital.
 * No extra reads: both inputs come from the existing holdings projection.
 */
export function calculatePortfolioPerformance<
  T extends Pick<InvestmentHoldingsView, "positionView" | "exposureView">,
>(holdings: T, currency: string): PortfolioPerformance {
  const records = new Map(
    holdings.positionView.connections.flatMap((connection) =>
      connection.containers.flatMap((container) =>
        container.positions.map((position) => [position.id, position] as const),
      ),
    ),
  );
  const costBasis = { eligibleCount: 0, estimatedCount: 0, basisMinor: 0 };
  let totalCount = 0;
  const strict = emptyReturnTotals();
  const afterCarryTotals = emptyReturnTotals();
  const combined = emptyReturnTotals();
  const privateTvpi = {
    ...emptyMultiple(),
    atCostCount: 0,
    fundedAmountCount: 0,
    unknownCarryCount: 0,
  };
  const privateDpi = emptyMultiple();

  for (const position of holdings.exposureView.positions) {
    if (
      position.currency !== currency ||
      position.instrumentType.trim().toLowerCase() === "cash"
    )
      continue;
    totalCount += 1;
    const privatePosition = isPrivate(position);
    if (privatePosition) {
      privateTvpi.totalCount += 1;
      privateDpi.totalCount += 1;
    }
    const record = records.get(position.id);
    const investment = position.reviewedInvestment;
    const reviewed =
      investment &&
      (investment.appliesUntilSuperseded ||
        investment.snapshotId === position.snapshotId)
        ? investment
        : undefined;
    const supportedValue =
      position.valueState === "reported" &&
      position.valueMinor !== null &&
      position.valueSource !== "invested_amount";
    let valueMinor = supportedValue ? position.valueMinor : null;
    let estimated =
      position.valueSource === "share_price_estimate" ||
      position.valueSource === "portfolio_watch_estimate";

    let valuationDate = position.valueEffectiveDate ?? null;
    if (privatePosition) {
      const selected = effectivePositionValuation(
        record?.purchaseReceipt,
        position.snapshotId,
      );
      const review = reviewed?.terms.reportedValueReview;
      const carryStatus =
        selected?.valueMinor === valueMinor
          ? selected.carryStatus
          : position.valueSource === "provider" &&
              review?.valueMinor === valueMinor &&
              review?.sourceSnapshotId ===
                (record?.linkedReportedValue?.snapshotId ?? position.snapshotId)
            ? review.carryStatus
            : "unknown";
      valuationDate =
        selected?.valueMinor === valueMinor
          ? selected.effectiveDate
          : position.valueSource === "provider" &&
              review?.valueMinor === valueMinor &&
              review.sourceSnapshotId ===
                (record?.linkedReportedValue?.snapshotId ?? position.snapshotId)
            ? review.effectiveDate
            : valuationDate;
      const afterCarry = assessInvestmentCarry({
        distributionScope: position.distributionScope,
        valueMinor,
        carryStatus,
        investment: reviewed,
        valuationDate,
      });
      valueMinor =
        afterCarry.status === "available" ? afterCarry.proceedsMinor : null;
      estimated ||=
        afterCarry.status === "available" && !afterCarry.alreadyAfterCarry;
      const historical = reconcileHistoricalProceeds({
        review: reviewed?.distributionReview,
        providerSnapshotId: position.snapshotId,
        realizedValueMinor: position.realizedValueMinor,
        includedRefundMinor: reviewed?.includedReturnedCapitalMinor ?? 0,
        excludedRefundMinor: reviewed?.additionalReturnedCapitalMinor ?? 0,
        refundReconciliationPending:
          reviewed?.returnedCapitalReconciliationPending ?? false,
        asOfDate: reviewed?.distributionReview?.coverage.throughDate ?? null,
      });
      // A provider can withhold its mark while still reporting the amount invested.
      const cost =
        position.valueMinor === null && record
          ? investedAmountFallback(record, { allowLocked: true })
          : null;
      const valueHistorical = reconcileHistoricalProceeds({
        review: reviewed?.distributionReview,
        providerSnapshotId: position.snapshotId,
        realizedValueMinor: position.realizedValueMinor,
        includedRefundMinor: reviewed?.includedReturnedCapitalMinor ?? 0,
        excludedRefundMinor: reviewed?.additionalReturnedCapitalMinor ?? 0,
        refundReconciliationPending:
          reviewed?.returnedCapitalReconciliationPending ?? false,
        asOfDate: cost !== null ? cost.date : valuationDate,
      });
      const reviewedPaid = reviewed?.cashPaidMinor;
      if (
        historical.status === "available" &&
        reviewedPaid != null &&
        reviewedPaid > 0
      ) {
        privateDpi.eligibleCount += 1;
        privateDpi.paidInMinor = add(privateDpi.paidInMinor, reviewedPaid);
        privateDpi.distributionsMinor = add(
          privateDpi.distributionsMinor,
          historical.paidInDistributionsMinor,
        );
      }

      const paidIn = reviewedPaid ?? position.investedMinor;
      const atCost =
        cost !== null ||
        (position.valueSource === "invested_amount" &&
          position.valueState === "reported");
      const unknownCarry =
        supportedValue &&
        position.valueMinor !== 0 &&
        afterCarry.status === "unavailable" &&
        [
          "unknown_source_carry",
          "unknown_carry_rate",
          "unknown_capital",
          "unknown_prior_carry",
        ].includes(afterCarry.reason);
      const remaining =
        atCost || unknownCarry || (supportedValue && position.valueMinor === 0)
          ? (cost?.amount ?? position.valueMinor)
          : valueMinor;
      // A stale review can contain refunds or distributions missing from the current source.
      const staleProceeds =
        investment &&
        !reviewed &&
        (investment.distributionReview ||
          investment.returnedCapitalReconciliationPending ||
          investment.returnedCapitalMinor ||
          investment.includedReturnedCapitalMinor ||
          investment.additionalReturnedCapitalMinor);
      if (
        !needsRemainingValue(position.distributionScope) &&
        !staleProceeds &&
        historical.status === "available" &&
        valueHistorical.status === "available" &&
        remaining !== null &&
        paidIn != null &&
        paidIn > 0
      ) {
        privateTvpi.eligibleCount += 1;
        privateTvpi.estimatedCount +=
          estimated || atCost || unknownCarry || reviewedPaid == null ? 1 : 0;
        privateTvpi.atCostCount += atCost ? 1 : 0;
        privateTvpi.unknownCarryCount += unknownCarry ? 1 : 0;
        privateTvpi.fundedAmountCount += reviewedPaid == null ? 1 : 0;
        privateTvpi.paidInMinor = add(privateTvpi.paidInMinor, paidIn);
        privateTvpi.valueMinor = add(privateTvpi.valueMinor, remaining);
        privateTvpi.distributionsMinor = add(
          privateTvpi.distributionsMinor,
          valueHistorical.paidInDistributionsMinor,
        );
      }
    }

    const performance = calculatePositionPerformance({
      distributionScope: position.distributionScope,
      currentValueMinor: valueMinor,
      currentValueReported: valueMinor !== null,
      realizedValueMinor: position.realizedValueMinor,
      providerCostBasisMinor: position.providerCostBasisMinor,
      fundedMinor: position.investedMinor,
      economicsContext:
        privatePosition &&
        position.committedMinor !== null &&
        position.investedMinor !== null
          ? {
              reviewedInvestment: investment,
              snapshotId: position.snapshotId,
              currency,
              committedMinor: position.committedMinor,
              fundedMinor: position.investedMinor,
              acceptedTerms: position.acceptedEconomicsTerms ?? null,
              reportedTerms: position.reportedEconomicsTerms ?? null,
            }
          : null,
      allowFundedAmountEstimate: false,
      valuationDate,
    });
    // A missing mark or unsupported proceeds can prevent a return even
    // when the position has a reliable capital basis.
    if (performance.costBasisMinor !== null) {
      costBasis.eligibleCount++;
      costBasis.estimatedCount +=
        performance.costBasisSource === "reviewed_spv_estimate" ? 1 : 0;
      costBasis.basisMinor = add(
        costBasis.basisMinor,
        performance.costBasisMinor,
      );
    }
    if (
      performance.totalReturnPpm !== null &&
      performance.costBasisMinor !== null &&
      performance.totalValueMinor !== null &&
      performance.totalGainMinor !== null &&
      valueMinor !== null
    ) {
      const received = integer(
        BigInt(performance.totalValueMinor) - BigInt(valueMinor),
      );
      for (const totals of privatePosition
        ? [strict, afterCarryTotals]
        : [strict, combined]) {
        totals.eligibleCount++;
        totals.estimatedCount +=
          estimated || performance.costBasisSource === "reviewed_spv_estimate"
            ? 1
            : 0;
        totals.basisMinor = add(totals.basisMinor, performance.costBasisMinor);
        totals.valueMinor = add(totals.valueMinor, valueMinor);
        totals.distributionsMinor = add(totals.distributionsMinor, received);
      }
    }
  }

  // Add the exact TVPI cohort once. Use its unrounded amounts, including
  // refunded cash, rather than averaging returns or re-estimating positions.
  combined.eligibleCount += privateTvpi.eligibleCount;
  combined.estimatedCount += privateTvpi.estimatedCount;
  combined.basisMinor = add(combined.basisMinor, privateTvpi.paidInMinor);
  combined.valueMinor = add(combined.valueMinor, privateTvpi.valueMinor);
  combined.distributionsMinor = add(
    combined.distributionsMinor,
    privateTvpi.distributionsMinor,
  );
  privateTvpi.multiplePpm = ratio(
    add(privateTvpi.valueMinor, privateTvpi.distributionsMinor),
    privateTvpi.paidInMinor,
  );
  privateDpi.multiplePpm = ratio(
    privateDpi.distributionsMinor,
    privateDpi.paidInMinor,
  );
  return {
    costBasis,
    holdingReturn: investmentReturn(combined, totalCount),
    strictReturn: investmentReturn(strict, totalCount),
    privateAfterCarryReturn: investmentReturn(
      afterCarryTotals,
      privateTvpi.totalCount,
    ),
    privateTvpi,
    privateDpi,
  };
}

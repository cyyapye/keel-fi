import {
  HoldingSchema,
  PortfolioBaselineStateSchema,
} from "../../packages/domain/src/index";
import { unknownInvestmentTerms } from "../../packages/domain/src/investment-details";
import { createPortfolioDashboardSnapshot } from "../../packages/domain/src/portfolio-dashboard";
import {
  historyStart,
  wealthHistory,
  type WealthRange,
} from "../../packages/domain/src/wealth-history";
import { investmentHoldingsViewFor } from "../investment-holdings-fixtures";
import { readyState } from "../portfolio-baseline-fixtures";

// The third position has reported funding but no mark. Use its invested
// amount in both the recorded asset total and the private return estimate.
function portfolioExample() {
  const [publicHolding, privateHolding, unmarked] = readyState.positions;
  const atCost = { ...unmarked, valueMinor: 2_500_000, valueState: "reported" };
  const baseline = PortfolioBaselineStateSchema.parse({
    ...readyState,
    positions: [publicHolding, privateHolding, atCost],
    summary: {
      ...readyState.summary,
      privatePaperValueMinor: 15_000_000,
      unknownValueCount: 0,
    },
    changes: { positions: [], cashAccounts: [] },
  });
  const view = investmentHoldingsViewFor(
    baseline.positions.map((p) =>
      HoldingSchema.parse({
        id: p.id,
        companyId: p.ticker ? null : p.id,
        positionName: p.positionName,
        exposureName: p.positionName,
        ownerLabel: p.ownerLabel,
        positionKind: p.ticker ? "direct" : "spv_interest",
        administratorNavMinor: p.valueMinor,
        administratorNavState: p.valueState,
        externalMarkMinor: null,
        underwritingValueMinor: null,
        scenarioValueMinor: null,
        usableLiquidityMinor: null,
        sourceStatus: "verified",
        sourceLabel: p.ticker ? "Plaid Investments" : "AngelList export",
        effectiveDate: p.observedAt.slice(0, 10),
        retrievedAt: p.observedAt,
        confidencePpm: null,
        ticker: p.ticker,
        costBasisMinor: p.ticker ? 17_000_000 : null,
        investedMinor: p.id === privateHolding.id ? 8_000_000 : p.valueMinor,
        realizedValueMinor: p.id === privateHolding.id ? 800_000 : 0,
      }),
    ),
  );
  for (const position of view.exposureView.positions) {
    if (position.id === atCost.id) position.valueSource = "invested_amount";
    if (position.id === privateHolding.id) {
      position.distributionScope = "remaining_only";
      position.reviewedInvestment = {
        snapshotId: position.snapshotId,
        receiptId: "demo-spv-receipt",
        cashPaidMinor: 8_000_000,
        upfrontDeductionsMinor: 200_000,
        netCapitalMinor: 7_800_000,
        terms: {
          ...unknownInvestmentTerms(),
          reportedValueReview: {
            sourceSnapshotId: position.snapshotId,
            valueMinor: privateHolding.valueMinor,
            effectiveDate: privateHolding.observedAt.slice(0, 10),
            sourceLabel: "Demo statement",
            carryStatus: "after_carry",
          },
        },
      };
    }
  }
  return createPortfolioDashboardSnapshot(view, baseline);
}

export const performanceSnapshot = portfolioExample();

const through = new Date(performanceSnapshot.asOf);
const debtMinor = 4_000_000n;
// All windows slice the same observations, including intraday changes.
const observations: [hoursAgo: number, assetsMinor: number][] = [
  [9600, 38_250_000],
  [8900, 39_950_000],
  [8180, 39_100_000],
  [7400, 41_800_000],
  [6600, 41_150_000],
  [5800, 42_000_000],
  [5100, 44_200_000],
  [4300, 45_050_000],
  [3800, 44_180_000],
  [3200, 46_000_000],
  [2700, 47_400_000],
  [2208, 46_500_000],
  [1950, 48_250_000],
  [1550, 50_800_000],
  [1320, 48_900_000],
  [1010, 49_700_000],
  [744, 51_200_000],
  [612, 50_300_000],
  [480, 51_000_000],
  [310, 52_450_000],
  [225, 53_200_000],
  [168, 54_400_000],
  [134, 54_580_000],
  [103, 53_250_000],
  [76, 53_860_000],
  [48, 52_600_000],
  [24, 53_100_000],
  [20, 53_270_000],
  [15, 53_150_000],
  [12, 53_410_000],
  [7, 53_540_000],
  [4, 53_380_000],
  [0, performanceSnapshot.knownPortfolioValueMinor],
];
const points = observations.map(([hours, assetsMinor]) => {
  const recordedAt = new Date(
    through.getTime() - hours * 3_600_000,
  ).toISOString();
  return {
    recordedAt,
    assetsRecordedAt: recordedAt,
    assetsMinor,
    netMinor: Number(BigInt(assetsMinor) - debtMinor),
    reasons: [],
  };
});

export function exampleHistory(range: WealthRange) {
  const start = historyStart(
    range,
    through,
    new Date(points[0]!.recordedAt),
  ).toISOString();
  // Carry the last known balance into the window with its original timestamp.
  const opening = points.findLastIndex((point) => point.recordedAt <= start);
  return Promise.resolve(
    wealthHistory.parse({
      range,
      start,
      through: through.toISOString(),
      points: points.slice(opening),
    }),
  );
}

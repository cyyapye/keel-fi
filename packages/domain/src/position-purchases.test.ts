import { describe, expect, it } from "vitest";
import { prove } from "../../../scripts/test-support/prove";
import {
  PurchaseLotSchema,
  PurchaseReceiptSchema,
  estimatePurchaseValue,
  purchaseCapital,
  purchaseShares,
  prefillPurchaseCapital,
  prefillInvestmentCapital,
  assessValuationFromShares,
  reviewedInvestmentFromReceipt,
} from "./position-purchases";
import { assessInvestmentCarry } from "./investment-details";
import { calculatePositionPerformance } from "./position-economics";
const lot = () =>
  PurchaseLotSchema.parse({
    id: "lot",
    purchasedOn: "2026-01-01",
    shareClass: "Series B",
    priceMicros: 12_500_000,
    referencePriceMicros: 10_000_000,
    grossCashMinor: 11_000,
    netCapitalMinor: 10_000,
    feePpm: 100_000,
    feeBasis: "net_capital",
    feeLabel: "Underlying fund fee",
    remainingSharesMicros: null,
    sharesAsOf: null,
    sourceLabel: "Synthetic subscription",
    sourceUrl: null,
    originalSharesUnchanged: true,
    mark: {
      priceMicros: 20_000_000,
      effectiveDate: "2026-09-01",
      shareClass: "Series B",
      sourceLabel: "Synthetic GP price",
      sourceUrl: null,
    },
  });
const receipt = () =>
  PurchaseReceiptSchema.parse({
    id: "r",
    positionId: "p",
    snapshotId: "s",
    currency: "USD",
    acceptedAt: "2026-09-01T00:00:00.000Z",
    details: { coversPosition: true, lots: [lot()] },
  });
describe("purchase economics", () => {
  it("keeps price premium in capital, charges added fees once and derives fractional shares", () => {
    expect(purchaseCapital({ ...lot(), netCapitalMinor: null })).toEqual({
      netCapitalMinor: 10000,
      grossCashMinor: 11000,
      upfrontDeductionsMinor: 1000,
      conflict: false,
    });
    expect(purchaseShares(lot())).toEqual({
      quantityMicros: 8_000_000,
      derived: true,
    });
    expect(estimatePurchaseValue(receipt(), "s")).toMatchObject({
      valueMinor: 16000,
      grossCashMinor: 11000,
      derivedShares: true,
    });
    expect(
      purchaseCapital({
        ...lot(),
        netCapitalMinor: null,
        feeBasis: "gross_cash",
      }),
    ).toMatchObject({ netCapitalMinor: 9900 });
  });
  it("saves partial optional data but does not invent fees or share exposure", () => {
    const partial = {
      ...lot(),
      grossCashMinor: null,
      netCapitalMinor: null,
      priceMicros: null,
      feeBasis: null,
      feePpm: null,
      mark: null,
    };
    expect(PurchaseLotSchema.safeParse(partial).success).toBe(true);
    expect(purchaseShares(partial)).toBeNull();
    expect(
      purchaseShares({ ...lot(), originalSharesUnchanged: false }),
    ).toBeNull();
    expect(
      PurchaseLotSchema.safeParse({ ...lot(), grossCashMinor: 12000 }).success,
    ).toBe(false);
  });
  it("requires matching class and current reviewed source revision for every lot", () => {
    expect(estimatePurchaseValue(receipt(), "new-snapshot")).toBeNull();
    const incomplete = receipt();
    incomplete.details.coversPosition = false;
    expect(estimatePurchaseValue(incomplete, "s")).toBeNull();
    const r = receipt();
    r.details.lots[0]!.mark!.shareClass =
      r.details.lots[0]!.shareClass!.toUpperCase();
    expect(estimatePurchaseValue(r, "s")).not.toBeNull();
    r.details.lots[0]!.mark!.shareClass = "Common";
    expect(estimatePurchaseValue(r, "s")).toBeNull();
    r.details.lots.push({ ...lot(), id: "second", mark: null });
    expect(estimatePurchaseValue(r, "s")).toBeNull();
  });
  it("uses remaining shares after sales or splits and preserves sub-cent prices", () => {
    const r = receipt();
    r.details.lots[0] = {
      ...lot(),
      remainingSharesMicros: 2_500_000,
      sharesAsOf: "2026-08-31",
      mark: { ...lot().mark!, priceMicros: 1_234_567 },
    };
    expect(estimatePurchaseValue(r, "s")).toMatchObject({
      valueMinor: 309,
      derivedShares: false,
    });
    r.details.lots.push({ ...lot(), id: "second" });
    expect(estimatePurchaseValue(r, "s")).toMatchObject({ valueMinor: 16309 });
  });
  it("rejects malformed numbers, impossible dates and duplicate lots", () => {
    expect(
      PurchaseLotSchema.safeParse({ ...lot(), priceMicros: 12.5 }).success,
    ).toBe(false);
    expect(
      PurchaseLotSchema.safeParse({
        ...lot(),
        remainingSharesMicros: 1,
        sharesAsOf: null,
      }).success,
    ).toBe(true);
    expect(
      PurchaseReceiptSchema.safeParse({
        ...receipt(),
        details: { coversPosition: true, lots: [lot(), lot()] },
      }).success,
    ).toBe(false);
  });
});

it("prefills a single current fully funded purchase without changing accepted details", () => {
  const r = receipt();
  r.details.lots[0] = { ...lot(), grossCashMinor: null, netCapitalMinor: null };
  const context = {
    snapshotId: "s",
    currency: "USD",
    committedMinor: 11000,
    fundedMinor: 11000,
    reportedTerms: null,
    acceptedTerms: {
      id: "terms",
      positionId: "p",
      acceptedAgainstSnapshotId: "s",
      capitalBasis: "gross_commitment" as const,
      grossCommitmentMinor: null,
      annualAdminFeePpm: 0,
      adminFeeYears: 1,
      setupFeePpm: 0,
      carryPpm: 0,
      purchaseFee: {
        receiptId: "r",
        ratePpm: 100000,
        basis: "net_capital" as const,
        label: "Fee",
      },
      commitmentMinorAtAcceptance: 11000,
      fundedMinorAtAcceptance: 11000,
      acceptedAt: "2026-09-01T00:00:00.000Z",
      note: "Synthetic reviewed terms",
    },
  };
  expect(prefillPurchaseCapital(r, context)[0]?.netCapitalMinor).toBe(10000);
  expect(prefillInvestmentCapital(r, context)[0]).toMatchObject({
    grossCashMinor: 11000,
    netCapitalMinor: 10000,
    upfrontDeductionsMinor: 1000,
  });
  expect(r.details.lots[0]?.netCapitalMinor).toBeNull();
  expect(
    prefillPurchaseCapital(r, {
      ...context,
      committedMinor: 10000,
      fundedMinor: 10000,
      acceptedTerms: {
        ...context.acceptedTerms,
        capitalBasis: "net_invested",
        grossCommitmentMinor: 11000,
        commitmentMinorAtAcceptance: 10000,
        fundedMinorAtAcceptance: 10000,
      },
    })[0]?.netCapitalMinor,
  ).toBe(10000);
  expect(prefillPurchaseCapital(r, { ...context, fundedMinor: 1000 })).toEqual(
    r.details.lots,
  );
  expect(prefillPurchaseCapital(r, { ...context, snapshotId: "new" })).toEqual(
    r.details.lots,
  );
  expect(
    prefillPurchaseCapital(
      {
        ...r,
        details: {
          ...r.details,
          lots: [r.details.lots[0], { ...r.details.lots[0], id: "second" }],
        },
      },
      context,
    )[0]?.netCapitalMinor,
  ).toBeNull();
});

it("records an explicit proxy without inventing class or mark date", () => {
  const r = receipt();
  const mark = {
    ...lot().mark!,
    sourceEvidenceId: "source",
    shareClass: "Common",
    effectiveDate: null,
    proxy: {
      confirmed: true as const,
      reason: "Closest available price; preferred rights differ.",
      capturedAt: "2026-09-20T12:00:00.000Z",
    },
  };
  r.details.lots[0] = PurchaseLotSchema.parse({ ...lot(), mark });
  expect(estimatePurchaseValue(r, "s")).toMatchObject({
    valueMinor: 16000,
    proxy: true,
    effectiveDate: null,
  });
  expect(
    PurchaseLotSchema.safeParse({
      ...lot(),
      mark: { ...mark, proxy: undefined },
    }).success,
  ).toBe(false);
  expect(
    PurchaseLotSchema.safeParse({
      ...lot(),
      mark: { ...mark, comparableConfirmed: true },
    }).success,
  ).toBe(false);
  expect(
    PurchaseLotSchema.safeParse({
      ...lot(),
      mark: { ...mark, sourceEvidenceId: undefined },
    }).success,
  ).toBe(false);
  expect(
    PurchaseLotSchema.safeParse({
      ...lot(),
      mark: { ...mark, proxy: { ...mark.proxy, reason: " " } },
    }).success,
  ).toBe(false);
  r.details.coversPosition = false;
  expect(estimatePurchaseValue(r, "s")).toBeNull();
});

it("does not revive legacy prices when only the outer receipt snapshot advances", () => {
  const value = receipt();
  value.details.investmentSnapshotId = value.snapshotId;
  value.snapshotId = "synthetic-new-snapshot";
  expect(estimatePurchaseValue(value, "synthetic-new-snapshot")).toBeNull();
});
it("requires remaining share coverage through an accepted in-kind distribution", () => {
  const value = receipt();
  value.details.lots[0]!.sharesAsOf = "2026-01-01";
  value.details.distributionReview = {
    method: "capital_return_first_v1",
    events: [
      {
        id: "synthetic-stock",
        kind: "in_kind",
        receivedOn: "2026-03-01",
        investorValueMinor: null,
        securityLabel: null,
        quantityMicros: null,
        sourceLabel: "Synthetic notice",
        sourceUrl: null,
        note: "",
      },
    ],
    coverage: { status: "incomplete", throughDate: "2026-09-01" },
    priorCarry: { status: "unknown" },
    provider: {
      inclusion: "unknown",
      sourceSnapshotId: "s",
      realizedValueMinor: 0,
    },
    sourceLabel: "Synthetic history",
    sourceUrl: null,
    note: "",
  };
  const record = {
    id: "gp",
    origin: "gp" as const,
    totalMinor: null,
    priceMicros: 20000000,
    priceDate: "2026-09-01",
    effectiveDate: "2026-09-01",
    shareClass: "Series B",
    carryStatus: "before_carry" as const,
    sourceLabel: "Synthetic source",
    sourceUrl: null,
    sourceEvidenceId: null,
    sourcePositionId: null,
    sourceCapturedAt: null,
    watchEvidenceId: null,
  };
  expect(assessValuationFromShares(value.details, record)).toMatchObject({
    ok: false,
    code: "distribution_quantity_date",
  });
  expect(estimatePurchaseValue(value, "s")).toBeNull();
  value.details.lots[0]!.sharesAsOf = "2026-03-01";
  expect(assessValuationFromShares(value.details, record)).toMatchObject({
    ok: true,
    calculation: { valueMinor: 16000 },
  });
  expect(estimatePurchaseValue(value, "s")?.valueMinor).toBe(16000);
});

describe("independently reviewed distributions", () => {
  const distributionReceipt = () => {
    const value = receipt();
    value.details.cashCoversPosition = true;
    value.details.distributionReview = {
      method: "capital_return_first_v1",
      events: [
        {
          id: "synthetic-cash",
          kind: "cash",
          receivedOn: "2026-03-01",
          investorValueMinor: 2500,
          sourceLabel: "Synthetic distribution notice",
          sourceUrl: null,
          note: "",
        },
      ],
      coverage: { status: "complete", throughDate: "2026-09-01" },
      priorCarry: { status: "unknown" },
      provider: {
        inclusion: "all",
        sourceSnapshotId: "s",
        realizedValueMinor: 2500,
      },
      sourceLabel: "Synthetic history",
      sourceUrl: null,
      note: "",
    };
    return PurchaseReceiptSchema.parse(value);
  };
  const performance = (
    value: ReturnType<typeof receipt>,
    realizedValueMinor: number,
    snapshotId = "s",
    valuationDate: string | null = "2026-09-01",
  ) =>
    calculatePositionPerformance({
      currentValueMinor: 16000,
      currentValueReported: true,
      realizedValueMinor,
      providerCostBasisMinor: null,
      fundedMinor: 11000,
      allowFundedAmountEstimate: true,
      valuationDate,
      economicsContext: {
        snapshotId,
        currency: "USD",
        committedMinor: 11000,
        fundedMinor: 11000,
        acceptedTerms: null,
        reportedTerms: null,
        reviewedInvestment: reviewedInvestmentFromReceipt(value),
      },
    });

  it("projects accepted history and actual capital without accepting investment terms", () => {
    const value = distributionReceipt();
    const accepted = structuredClone(value);
    const investment = reviewedInvestmentFromReceipt(value);
    expect(investment).toEqual({
      snapshotId: "s",
      receiptId: "r",
      cashPaidMinor: 11000,
      additionalPaidFeesMinor: 0,
      netCapitalMinor: 10000,
      estimatedNetCapitalMinor: 10000,
      upfrontDeductionsMinor: 1000,
      distributionReview: value.details.distributionReview,
      terms: {
        importedAmountBasis: "unknown",
        annualManagementFeePpm: null,
        annualManagementBasis: "unknown",
        carryPpm: null,
        carryBasis: "unknown",
        reportedValueReview: null,
        note: "",
      },
    });
    expect(
      assessInvestmentCarry({
        valueMinor: 16000,
        carryStatus: "before_carry",
        valuationDate: "2026-09-01",
        investment,
      }),
    ).toEqual({ status: "unavailable", reason: "unknown_carry_rate" });
    expect(value).toEqual(accepted);
    expect(Object.hasOwn(value.details, "investmentTerms")).toBe(false);
  });

  it.for([
    { inclusion: "all" as const, realizedValueMinor: 2500 },
    { inclusion: "none" as const, realizedValueMinor: 0 },
  ])(
    "counts reviewed distributions once when provider inclusion is '$inclusion'",
    ({ inclusion, realizedValueMinor }, { task }) => {
      const value = distributionReceipt();
      value.details.distributionReview!.provider = {
        inclusion,
        sourceSnapshotId: "s",
        realizedValueMinor,
      };
      const result = performance(value, realizedValueMinor);
      prove(
        { task },
        "A reviewed distribution is added twice to total value",
        "The performance calculation reconciles provider and reviewed proceeds",
        result?.totalValueMinor,
        21_000,
        (total) => {
          expect(total).toBe(18_500);
        },
      );
      expect(result).toEqual({
        costBasisMinor: 10000,
        costBasisSource: "reviewed_spv_terms",
        totalValueMinor: 18500,
        totalGainMinor: 8500,
        totalReturnPpm: 850000,
      });
    },
  );

  it.each(["missing", "uncovered", "empty"] as const)(
    "retains history but withholds capital-dependent returns with %s capital",
    (capital) => {
      const value = distributionReceipt();
      if (capital === "missing")
        value.details.lots = [
          {
            ...lot(),
            grossCashMinor: null,
            netCapitalMinor: null,
            upfrontDeductionsMinor: null,
            feePpm: null,
            feeBasis: null,
          },
        ];
      if (capital === "uncovered") value.details.cashCoversPosition = false;
      if (capital === "empty") value.details.lots = [];
      expect(reviewedInvestmentFromReceipt(value)).toMatchObject({
        cashPaidMinor: null,
        netCapitalMinor: null,
        estimatedNetCapitalMinor: null,
        upfrontDeductionsMinor: null,
        distributionReview: value.details.distributionReview,
        terms: { carryPpm: null, carryBasis: "unknown" },
      });
      expect(performance(value, 2500)).toEqual({
        costBasisMinor: null,
        costBasisSource: null,
        totalValueMinor: 18500,
        totalGainMinor: null,
        totalReturnPpm: null,
      });
      expect(Object.hasOwn(value.details, "investmentTerms")).toBe(false);
    },
  );

  it("keeps the original investment source binding when the outer snapshot advances", () => {
    const value = distributionReceipt();
    value.details.investmentSnapshotId = "s";
    value.snapshotId = "synthetic-new-snapshot";
    expect(reviewedInvestmentFromReceipt(value)).toMatchObject({
      snapshotId: "s",
      distributionReview: { provider: { sourceSnapshotId: "s" } },
    });
    expect(performance(value, 2500)).toMatchObject({
      costBasisMinor: 10000,
      totalGainMinor: 8500,
    });
    expect(performance(value, 2500, "synthetic-new-snapshot")).toMatchObject({
      costBasisMinor: null,
      totalGainMinor: null,
    });
  });

  it.each([
    "provider_snapshot",
    "provider_amount",
    "incomplete_history",
    "missing_valuation_date",
    "history_coverage",
    "valuation_predates_distribution",
  ] as const)("preserves the %s holdout without accepted terms", (holdout) => {
    const value = distributionReceipt();
    const review = value.details.distributionReview!;
    let valuationDate: string | null = "2026-09-01";
    if (holdout === "provider_snapshot")
      review.provider.sourceSnapshotId = "synthetic-other-snapshot";
    if (holdout === "provider_amount") review.provider.realizedValueMinor = 0;
    if (holdout === "incomplete_history") review.coverage.status = "incomplete";
    if (holdout === "missing_valuation_date") valuationDate = null;
    if (holdout === "history_coverage") valuationDate = "2026-09-02";
    if (holdout === "valuation_predates_distribution")
      valuationDate = "2026-02-28";
    expect(reviewedInvestmentFromReceipt(value)).toMatchObject({
      distributionReview: review,
      terms: { carryPpm: null },
    });
    expect(performance(value, 2500, "s", valuationDate)).toEqual({
      costBasisMinor: 10000,
      costBasisSource: "reviewed_spv_terms",
      totalValueMinor: null,
      totalGainMinor: null,
      totalReturnPpm: null,
    });
  });

  it("preserves missing and legacy receipts without a distribution review", () => {
    expect(reviewedInvestmentFromReceipt(null)).toBeUndefined();
    expect(reviewedInvestmentFromReceipt(undefined)).toBeUndefined();
    expect(reviewedInvestmentFromReceipt(receipt())).toBeUndefined();
    const empty = receipt();
    empty.details.lots = [];
    expect(reviewedInvestmentFromReceipt(empty)).toBeUndefined();
  });
});

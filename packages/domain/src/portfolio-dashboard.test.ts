import { prove } from "../../../scripts/test-support/prove";
import type { PortfolioBaselineState } from "./index";
import { describe, expect, it } from "vitest";
import {
  createInvestmentExposureView,
  type InvestmentExposureView,
} from "./exposure-read-model";
import { InvestmentHoldingsViewSchema } from "./investment-holdings-view";
import {
  createPortfolioDashboardSnapshot,
  type PortfolioDashboardSnapshot,
} from "./portfolio-dashboard";
import type {
  InvestmentPositionRecord,
  InvestmentPositionView,
} from "./position-read-model";
import type { CanonicalExposure, PositionExposureMapping } from "./index";
import { calculatePortfolioPerformance } from "./portfolio-performance";
import {
  DistributionReviewSchema,
  unknownInvestmentTerms,
} from "./investment-details";

const asOf = "2026-08-23T12:00:00.000Z";

function fingerprint(character: string): string {
  return character.repeat(64);
}

function position(input: {
  id: string;
  name: string;
  currentMinor: number | null;
  priorMinor: number | null;
  instrumentType?: string;
  valueState?: "reported" | "locked" | "not_reported";
}): InvestmentPositionRecord {
  const valueState = input.valueState ?? "reported";
  return {
    id: input.id,
    legalVehicleName: input.name,
    legalEntityNameEvidence: {
      state: "unavailable",
      legalName: null,
      sourceField: null,
    },
    reportedExposureName: input.name,
    kind: "direct",
    openedOn: null,
    reviewStatus: "accepted",
    acceptedAt: "2026-08-23T10:00:00.000Z",
    ownershipVersion: 1,
    ownershipBasis: "provider_provenance",
    source: {
      label: "Synthetic source",
      effectiveDate: "2026-08-23",
      retrievedAt: asOf,
      freshness: "current",
    },
    snapshot: {
      id: `snapshot_${input.id}`,
      fingerprint: fingerprint("a"),
      observedAt: asOf,
      providerStatus: "live",
      investedMinor: input.currentMinor ?? 0,
      allocationMinor: input.currentMinor ?? 0,
      unrealizedValue: { state: valueState, minor: input.currentMinor },
      realizedValueMinor: 0,
      netValue: { state: valueState, minor: input.currentMinor },
      instrumentType: input.instrumentType ?? "equity",
      currency: "USD",
      quantityMicros: 1_000_000,
      ticker: input.instrumentType === "cash" ? null : input.id.toUpperCase(),
      costBasisMinor: null,
    },
    acceptedValueAdjustment: null,
    priorValue:
      input.priorMinor === null
        ? null
        : {
            state: "reported",
            minor: input.priorMinor,
            observedAt: "2026-07-23T12:00:00.000Z",
          },
  };
}

function exposure(
  id: string,
  name: string,
  kind: "public_instrument" | "private_company" = "public_instrument",
): CanonicalExposure {
  return {
    id,
    householdId: "household_synthetic",
    exposureKind: kind,
    canonicalName: name,
    protectedIdentityKey:
      kind === "public_instrument" ? fingerprint("b") : null,
    companyId: kind === "private_company" ? `company_${id}` : null,
    resolutionMethod:
      kind === "public_instrument" ? "strong_identifier" : "reviewed_company",
    evidenceSha256: fingerprint("e"),
    createdAt: "2026-08-23T10:00:00.000Z",
  };
}

function mapping(
  index: number,
  positionId: string,
  exposureId: string,
  cash = false,
): PositionExposureMapping {
  return {
    id: `mapping_${index}`,
    householdId: "household_synthetic",
    positionId,
    exposureId,
    relationshipKind: "direct",
    allocationPpm: 1_000_000,
    status: "active",
    decisionSource: "deterministic_policy",
    decisionReference: cash
      ? "cash-currency-v1:USD"
      : `synthetic mapping ${index}`,
    evidenceSha256: fingerprint("d"),
    effectiveAt: "2026-08-23T10:00:00.000Z",
    version: 1,
    supersedesMappingId: null,
  };
}

function holdingsFixture() {
  const positions = [
    position({
      id: "alpha",
      name: "Synthetic Alpha",
      currentMinor: 100_000,
      priorMinor: 80_000,
    }),
    position({
      id: "beta",
      name: "Synthetic Beta",
      currentMinor: 60_000,
      priorMinor: 70_000,
    }),
    position({
      id: "cash",
      name: "US Dollar",
      currentMinor: 20_000,
      priorMinor: 20_000,
      instrumentType: "cash",
    }),
    position({
      id: "locked",
      name: "Synthetic Locked SPV",
      currentMinor: null,
      priorMinor: null,
      valueState: "locked",
    }),
  ];
  const positionView: InvestmentPositionView = {
    asOf,
    connections: [
      {
        id: "connection_synthetic",
        purpose: "source",
        adapterType: "plaid-investments",
        institutionKey: "synthetic",
        institutionLabel: "Synthetic institution",
        lifecycleState: "active",
        containers: [
          {
            id: "container_synthetic",
            label: "Synthetic account",
            kind: "brokerage",
            taxTreatment: "taxable",
            coverage: {
              completeness: "complete",
              observedAt: asOf,
              freshness: "current",
            },
            positions,
          },
        ],
      },
    ],
  };
  const exposures = [
    exposure("exposure_alpha", "Synthetic Alpha"),
    exposure("exposure_beta", "Synthetic Beta"),
    exposure("exposure_cash", "US Dollar"),
    exposure("exposure_locked", "Synthetic Locked", "private_company"),
  ];
  const exposureView: InvestmentExposureView = createInvestmentExposureView(
    positionView,
    exposures,
    [
      mapping(1, "alpha", "exposure_alpha"),
      mapping(2, "beta", "exposure_beta"),
      mapping(3, "cash", "exposure_cash", true),
      mapping(4, "locked", "exposure_locked"),
    ],
  );
  return InvestmentHoldingsViewSchema.parse({
    version: 1,
    authorizationStatus: "available",
    positionView,
    exposureView,
  });
}

function baselineFixture(): PortfolioBaselineState {
  return {
    status: "ready",
    sourceRevision: fingerprint("a"),
    observedAt: asOf,
    baseForecastSnapshotId: "forecast_synthetic",
    baseForecastSnapshotVersion: 1,
    summary: null,
    positions: [
      {
        id: "cash",
        positionName: "US Dollar",
        ownerLabel: "Synthetic account",
        sourceLabel: "Plaid Investments",
        provider: "plaid_investments",
        classification: "public_market",
        valueMinor: 20_000,
        valueState: "reported",
        observedAt: asOf,
        ticker: null,
        isCashPosition: true,
        potentialDuplicate: false,
        duplicateWith: [],
      },
      {
        id: "public",
        positionName: "Synthetic public holdings",
        ownerLabel: "Synthetic account",
        sourceLabel: "Plaid Investments",
        provider: "plaid_investments",
        classification: "public_market",
        valueMinor: 150_000,
        valueState: "reported",
        observedAt: asOf,
        ticker: "SYN",
        isCashPosition: false,
        potentialDuplicate: false,
        duplicateWith: [],
      },
      {
        id: "private",
        positionName: "Synthetic private holdings",
        ownerLabel: "Synthetic entity",
        sourceLabel: "AngelList",
        provider: "angellist",
        classification: "private_paper",
        valueMinor: 70_000,
        valueState: "reported",
        observedAt: asOf,
        ticker: null,
        isCashPosition: false,
        potentialDuplicate: false,
        duplicateWith: [],
      },
    ],
    cashAccounts: [
      {
        id: "bank_cash",
        institutionLabel: "Synthetic bank",
        accountLabel: "Demo checking",
        subtype: "checking",
        valueMinor: 30_000,
        valueState: "reported",
        refreshKind: "live",
        observedAt: asOf,
      },
    ],
    changes: { positions: [], cashAccounts: [] },
    planning: {
      currentFiEligibleLiquidMinor: 200_000,
      protectedCashFloorMinor: 10_000,
      householdBurnMonthlyMinor: 5_000,
      businessBurnMonthlyMinor: 0,
      fiTargetMinor: 500_000,
      p25FiveYearLiquidityMinor: 0,
      p50FiveYearLiquidityMinor: 0,
      p75FiveYearLiquidityMinor: 0,
      forecastHorizonDate: "2031-12-31",
    },
    suggestedOtherFiEligibleLiquidMinor: 0,
    currentImpact: {
      fiEligibleLiquidMinor: 200_000,
      fiEligibleChangeMinor: 0,
      protectedRunwayMonths: 38,
      fiGapMinor: 300_000,
      lowerTotalAvailableMinor: 200_000,
      middleTotalAvailableMinor: 200_000,
      higherTotalAvailableMinor: 200_000,
      probabilityCrossingFiPpm: 0,
    },
    latestBaseline: null,
    hasSourceChanges: true,
    hasCashAccountChanges: true,
    requiresDuplicateReview: false,
    requiresCashOverlapReview: false,
    canConfirm: true,
  };
}

describe("createPortfolioDashboardSnapshot", () => {
  it("keeps exposure, access, mover, and unknown-value math explicit", () => {
    const holdings = holdingsFixture();
    const snapshot: PortfolioDashboardSnapshot =
      createPortfolioDashboardSnapshot(holdings, baselineFixture());

    expect(snapshot.currency).toBe("USD");
    expect(snapshot.topExposures.map((item) => item.name)).toEqual([
      "Synthetic Alpha",
      "Synthetic Beta",
    ]);
    expect(snapshot.knownExposureValueMinor).toBe(160_000);
    expect(snapshot.topFiveConcentrationPpm).toBe(1_000_000);
    expect(snapshot.liquidity).toEqual([
      { key: "cash", label: "Cash", valueMinor: 50_000 },
      {
        key: "public_market",
        label: "Public market",
        valueMinor: 150_000,
      },
      {
        key: "private_paper",
        label: "Private paper",
        valueMinor: 70_000,
      },
    ]);
    expect(snapshot.knownPortfolioValueMinor).toBe(270_000);
    expect(snapshot.unknownValueCount).toBe(1);
    expect(snapshot.moversUp).toEqual([
      expect.objectContaining({
        name: "Synthetic Alpha",
        changeMinor: 20_000,
        changePpm: 250_000,
      }),
    ]);
    expect(snapshot.moversDown).toEqual([
      expect.objectContaining({
        name: "Synthetic Beta",
        changeMinor: -10_000,
        changePpm: -142_857,
      }),
    ]);
    const beta = holdings.exposureView.positions.find((p) => p.id === "beta")!;
    beta.valueSource = "invested_amount";
    expect(
      createPortfolioDashboardSnapshot(holdings, baselineFixture()).moversDown,
    ).toEqual([]);
    for (const position of holdings.exposureView.positions) {
      position.priorValueMinor = null;
      position.priorValueState = "not_reported";
      position.priorValueObservedAt = null;
    }
    const baseline = baselineFixture();
    baseline.suggestedOtherFiEligibleLiquidMinor = 10_000;
    const firstObservation = createPortfolioDashboardSnapshot(
      holdings,
      baseline,
    );
    expect(firstObservation.liquidity).toContainEqual({
      key: "other_liquid",
      label: "Other liquid",
      valueMinor: 10_000,
    });
    expect(firstObservation.knownPortfolioValueMinor).toBe(280_000);
    expect(firstObservation.knownExposureValueMinor).toBe(160_000);
    expect(firstObservation.moversUp).toEqual([]);
    expect(firstObservation.moversDown).toEqual([]);
  });
});

function performanceFixture() {
  const view = holdingsFixture();
  const publicPosition = view.exposureView.positions.find(
    (p) => p.id === "alpha",
  )!;
  Object.assign(publicPosition, {
    valueMinor: 20_000,
    allocatedValueMinor: 20_000,
    unallocatedValueMinor: 0,
    providerCostBasisMinor: 10_000,
    realizedValueMinor: 1_000,
  });
  const privatePosition = view.exposureView.positions.find(
    (p) => p.id === "beta",
  )!;
  Object.assign(privatePosition, {
    positionKind: "spv_interest",
    isPrivateCompanyPosition: true,
    valueMinor: 18_000,
    allocatedValueMinor: 18_000,
    unallocatedValueMinor: 0,
    realizedValueMinor: 3_000,
    reviewedInvestment: {
      snapshotId: privatePosition.snapshotId,
      receiptId: "reviewed_synthetic",
      cashPaidMinor: 12_000,
      additionalPaidFeesMinor: 0,
      upfrontDeductionsMinor: 2_000,
      returnedCapitalMinor: 1_000,
      includedReturnedCapitalMinor: 1_000,
      additionalReturnedCapitalMinor: 0,
      netCapitalMinor: 9_000,
      terms: {
        ...unknownInvestmentTerms(),
        carryPpm: 200_000,
        carryBasis: "net_capital",
        reportedValueReview: {
          sourceSnapshotId: privatePosition.snapshotId,
          valueMinor: 18_000,
          sourceLabel: "Synthetic after-carry report",
          effectiveDate: "2026-08-23",
          carryStatus: "after_carry",
        },
      },
    },
  });
  return {
    view: InvestmentHoldingsViewSchema.parse(view),
    publicPosition,
    privatePosition,
  };
}

describe("current-holdings portfolio performance", () => {
  it("deducts an exact setup charge only on a matching unreviewed investment", ({
    task,
  }) => {
    const { view } = performanceFixture();
    const p = view.exposureView.positions.find((r) => r.id === "beta")!;
    view.exposureView.positions = [p];
    p.adapterType = "angellist-import";
    p.investedMinor = 12000;
    p.committedMinor = 12000;
    const record = view.positionView.connections
      .flatMap((c) => c.containers.flatMap((a) => a.positions))
      .find((r) => r.id === p.id)!;
    const automatic = (record.automaticReview = {
      id: "3767aa43-b32a-43ae-80b7-57e3ff160c26",
      snapshotId: p.snapshotId,
      evaluatedAt: asOf,
      policyVersion: "investment-review-auto-v1",
      resolved: [],
      issues: [],
      setupCost: {
        rowNumber: 3,
        investDate: "2025-01-01",
        naturalKeySha256: fingerprint("d"),
        investedMinor: 12000,
        setupMinor: 325,
      },
    });
    const basis = () => calculatePortfolioPerformance(view, "USD").costBasis;
    expect(basis().basisMinor).toBe(9000);
    delete p.reviewedInvestment;
    prove(
      { task },
      "Funding passes through without the exact setup charge",
      "The snapshot must reflect the recorded cents once without overriding reviewed net capital",
      basis().basisMinor,
      12000,
      (n) => {
        expect(n).toBe(11675);
      },
    );
    expect(basis().estimatedCount).toBe(1);
    automatic.snapshotId = "previous";
    expect(basis().eligibleCount).toBe(0);
    automatic.snapshotId = p.snapshotId;
    p.investedMinor = 13000;
    expect(basis().eligibleCount).toBe(0);
  });
  it("uses only a current reconstruction and keeps conflicting broker evidence and duplicate accounts visible", ({
    task,
  }) => {
    const { view } = performanceFixture();
    const p = view.exposureView.positions.find((row) => row.id === "alpha")!;
    view.exposureView.positions = [p];
    p.basisEvidence = {
      source: "activity",
      amountMinor: 8_000,
      snapshotId: p.snapshotId,
      quantityMicros: p.quantityMicros!,
      asOf: "2026-08-22",
      evidenceId: "synthetic-activity",
    };
    let r = calculatePortfolioPerformance(view, "USD");
    expect(r.coverage[0]).toMatchObject({ basis: "broker", conflict: true });
    expect(r.costBasis.basisMinor).toBe(10_000);
    view.exposureView.positions.push({
      ...p,
      id: "copy",
      connectionId: "other",
    });
    r = calculatePortfolioPerformance(view, "USD");
    expect(r.coverage.map((c) => c.duplicate)).toEqual([true, true]);
    expect(r.costBasis.basisMinor).toBe(20_000);
    view.exposureView.positions = [p];
    p.providerCostBasisMinor = null;
    r = calculatePortfolioPerformance(view, "USD");
    prove(
      { task },
      "A reconciled estimate is dropped from open return",
      "Portfolio totals must use the activity amount without changing the broker value",
      r.holdingReturn.basisMinor,
      0,
      (n) => {
        expect(n).toBe(8_000);
      },
    );
    expect(r.costBasis.estimatedCount).toBe(1);
    p.quantityMicros!++;
    expect(
      calculatePortfolioPerformance(view, "USD").costBasis.eligibleCount,
    ).toBe(0);
    p.quantityMicros!--;
    p.snapshotId = "replacement";
    expect(
      calculatePortfolioPerformance(view, "USD").costBasis.eligibleCount,
    ).toBe(0);
  });
  it("prices an outstanding release once and holds possible broker overlap for review", async ({
    task,
  }) => {
    const { projectTransfers } = await import("./investment-transfers");
    const { holdingsExposureGroups } = await import("./exposure-read-model");
    const { view } = performanceFixture();
    const positions = view.exposureView.positions;
    const source = positions.find((p) => p.id === "beta")!,
      target = positions.find((p) => p.id === "alpha")!;
    target.quantityMicros = 2_000_000;
    const evidence = {
      sourceLabel: "Synthetic release",
      sourceUrl: null,
      note: "",
    };
    const review = DistributionReviewSchema.parse({
      ...evidence,
      method: "capital_return_first_v1",
      coverage: { status: "incomplete", throughDate: "2026-08-23" },
      priorCarry: { status: "unknown" },
      provider: {
        inclusion: "unknown",
        sourceSnapshotId: source.snapshotId,
        realizedValueMinor: 3000,
      },
      events: [
        {
          ...evidence,
          id: "delivery",
          kind: "in_kind",
          securityLabel: "ALPHA",
          quantityMicros: 7_000_000,
          investorValueMinor: null,
          receivedOn: "2026-08-10",
          transfer: {
            delivery: "pending",
            basisMinor: null,
            soldMicros: 0,
            ticker: "ALPHA",
            positionId: target.id,
            tracking: {
              policy: "stock-delivery-v1",
              remainingOnly: true,
              remainingSnapshotId: source.snapshotId,
              remainingSelection: null,
              receivedMicros: 0,
              anchor: {
                containerId: target.containerId,
                snapshotId: target.snapshotId,
                quantityMicros: target.quantityMicros,
              },
              mark: { priceMicros: 30_125_000, date: "2026-08-23" },
            },
          },
        },
      ],
    });
    source.reviewedInvestment!.distributionReview = review;
    const snapshot = () =>
      createPortfolioDashboardSnapshot(view, baselineFixture());
    const prior = snapshot().knownPortfolioValueMinor;
    projectTransfers(positions);
    prove(
      { task },
      "Pending stock vanishes when basis is unknown",
      "The wealth summary must include the priced shares outside spendable balances",
      snapshot().knownPortfolioValueMinor - prior,
      0,
      (v) => {
        expect(v).toBe(21088);
      },
    );
    expect(snapshot().liquidity.at(-1)).toEqual({
      key: "in_transit",
      label: "In transit",
      valueMinor: 21088,
    });
    const account = view.positionView.connections[0]!.containers[0]!;
    const unpriced = position({
      id: source.id,
      name: "Synthetic unpriced vehicle",
      currentMinor: null,
      priorMinor: null,
      valueState: "locked",
    });
    unpriced.kind = "spv_interest";
    unpriced.snapshot.realizedValueMinor = 3000;
    unpriced.purchaseReceipt = {
      id: "reviewed_delivery",
      positionId: source.id,
      snapshotId: source.snapshotId,
      currency: "USD",
      acceptedAt: asOf,
      details: { coversPosition: false, lots: [], distributionReview: review },
    };
    const broker = account.positions.find((p) => p.id === target.id)!;
    broker.snapshot.quantityMicros = target.quantityMicros;
    account.positions = [unpriced, broker];
    const mapped = createInvestmentExposureView(
      view.positionView,
      [exposure("issuer", "Synthetic issuer", "private_company")],
      [mapping(1, source.id, "issuer")],
    );
    for (const groups of [mapped.exposures, holdingsExposureGroups(mapped)]) {
      expect(
        groups.find((g) => g.exposure.id === "issuer")?.totals[0],
      ).toMatchObject({
        allocatedValueMinor: 21088,
        knownValuePositionCount: 1,
        unknownValuePositionCount: 1,
      });
    }
    target.quantityMicros = 5_000_000;
    projectTransfers(positions);
    expect(source.inTransit?.[0]).toMatchObject({
      valueMinor: 12050,
      quantityMicros: 4_000_000,
      heldForReviewMicros: 3_000_000,
      confirmedMicros: 0,
    });
    target.quantityMicros = 9_000_000;
    projectTransfers(positions);
    expect(snapshot().knownPortfolioValueMinor).toBe(prior);
    expect(target.transferNeedsReview).toBe(true);
    const e = review.events[0]!;
    if (e.kind !== "in_kind") throw Error("Expected a stock release");
    e.transfer!.tracking!.anchor!.quantityMicros = 9_000_000;
    target.valueEffectiveDate = "2026-08-24";
    target.valueSource = "provider";
    target.valueMinor = 36_000;
    projectTransfers(positions);
    expect(source.inTransit?.[0]).toMatchObject({
      priceDate: "2026-08-24",
      valueMinor: 28000,
    });
    e.transfer!.tracking!.receivedMicros = 7_000_000;
    e.transfer!.delivery = "received";
    projectTransfers(positions);
    expect(source.inTransit).toBeUndefined();
    expect(target.basisEvidence).toBeUndefined();
  });
  it("counts a linked release once while keeping the pending leg and private multiples separate", async ({
    task,
  }) => {
    const { projectTransfers } = await import("./investment-transfers");
    const { view } = performanceFixture();
    const target = view.exposureView.positions.find(
      (row) => row.id === "alpha",
    )!;
    const source = view.exposureView.positions.find(
      (row) => row.id === "beta",
    )!;
    view.exposureView.positions = [source, target];
    target.providerCostBasisMinor = null;
    target.realizedValueMinor = 0;
    target.quantityMicros = 2_000_000;
    const evidence = {
      sourceLabel: "Synthetic release",
      sourceUrl: null,
      note: "",
    };
    source.reviewedInvestment!.distributionReview =
      DistributionReviewSchema.parse({
        ...evidence,
        method: "capital_return_first_v1",
        coverage: { status: "complete", throughDate: "2026-08-23" },
        priorCarry: { status: "known", amountMinor: 0 },
        provider: {
          inclusion: "all",
          sourceSnapshotId: source.snapshotId,
          realizedValueMinor: 3000,
        },
        events: ["received", "pending"].map((delivery, i) => ({
          ...evidence,
          kind: "in_kind",
          id: delivery,
          receivedOn: "2026-08-01",
          investorValueMinor: 1000,
          securityLabel: "Synthetic share",
          quantityMicros: i ? 3_000_000 : 2_000_000,
          transfer: {
            positionId: "alpha",
            ticker: "ALPHA",
            basisMinor: 500,
            soldMicros: 0,
            delivery,
          },
        })),
      });
    projectTransfers(view.exposureView.positions);
    const r = calculatePortfolioPerformance(view, "USD");
    prove(
      { task },
      "An internal delivery creates a second contribution",
      "The combined portfolio must count only the private check",
      r.holdingReturn.basisMinor,
      12_500,
      (n) => {
        expect(n).toBe(12_000);
      },
    );
    expect(r.holdingReturn).toMatchObject({
      valueMinor: 38_000,
      distributionsMinor: 2_000,
      gainMinor: 28_000,
    });
    expect(r.costBasis).toMatchObject({ basisMinor: 9_000, eligibleCount: 2 });
    expect(source.pendingReleaseMinor).toBe(1000);
    expect(r.privateDpi.multiplePpm).toBe(250_000);
    expect(r.privateTvpi.multiplePpm).toBe(1_750_000);
    const pending = source.reviewedInvestment!.distributionReview.events[1]!;
    if (pending.kind !== "in_kind") throw Error("Expected stock");
    pending.securityLabel = "ALPHA";
    pending.transfer!.tracking = {
      policy: "stock-delivery-v1",
      remainingOnly: true,
      remainingSnapshotId: source.snapshotId,
      remainingSelection: null,
      anchor: {
        snapshotId: target.snapshotId,
        containerId: target.containerId,
        quantityMicros: 2000000,
      },
      receivedMicros: 0,
      mark: { priceMicros: 5500000, date: "2026-08-23" },
    };
    projectTransfers(view.exposureView.positions);
    const repriced = calculatePortfolioPerformance(view, "USD");
    expect(repriced.holdingReturn).toMatchObject({
      valueMinor: 39650,
      distributionsMinor: 1000,
      gainMinor: 28650,
    });
    expect(repriced.privateTvpi).toEqual(r.privateTvpi);
    expect(repriced.privateDpi).toEqual(r.privateDpi);
    delete pending.transfer!.tracking;
    const sale = source.reviewedInvestment!.distributionReview.events[0]!;
    if (sale.kind !== "in_kind") throw Error("Expected stock");
    sale.transfer!.soldMicros = 1_000_000;
    const next = {
      ...target,
      quantityMicros: 1_000_000,
      basisEvidence: undefined,
      transfer: undefined,
    };
    projectTransfers([source, next]);
    expect(
      calculatePortfolioPerformance(
        {
          ...view,
          exposureView: { ...view.exposureView, positions: [source, next] },
        },
        "USD",
      ).costBasis.basisMinor,
    ).toBe(8_750);
    const mismatch = {
      ...target,
      quantityMicros: 3_000_000,
      basisEvidence: undefined,
      transfer: undefined,
    };
    mismatch.providerCostBasisMinor = 750;
    projectTransfers([source, mismatch]);
    expect(mismatch).toMatchObject({
      transferNeedsReview: true,
      basisEvidence: undefined,
    });
    const incomplete = calculatePortfolioPerformance(
      {
        ...view,
        exposureView: { ...view.exposureView, positions: [source, mismatch] },
      },
      "USD",
    );
    expect(incomplete.holdingReturn.eligibleCount).toBe(1);
    expect(incomplete.costBasis.basisMinor).toBe(9250);
    sale.transfer!.soldMicros = 2_000_000;
    projectTransfers([source, mismatch]);
    expect(mismatch.transferNeedsReview).toBe(true);
    projectTransfers([source]);
    expect(source.transferNeedsReview).toBeUndefined();
    expect(
      calculatePortfolioPerformance(
        {
          ...view,
          exposureView: { ...view.exposureView, positions: [source] },
        },
        "USD",
      ).costBasis.basisMinor,
    ).toBe(8500);
    expect(
      DistributionReviewSchema.safeParse({
        ...source.reviewedInvestment!.distributionReview,
        events: [
          {
            ...sale,
            securityLabel: "OTHER",
            spvDebit: {
              ticker: "OTHER",
              quantityMicros: 2_000_000,
              shareBasis: { key: "current", unitsPerOriginal: 1 },
            },
          },
        ],
      }).success,
    ).toBe(false);
  });
  it.each(["all", "none"] as const)(
    "uses the canonical distribution-aware carry sheet with provider treatment %s",
    (inclusion) => {
      const { view } = performanceFixture();
      const position = view.exposureView.positions.find(
        (p) => p.id === "beta",
      )!;
      view.exposureView.positions = [position];
      position.valueMinor = 4000000;
      position.valueEffectiveDate = "2026-08-23";
      position.realizedValueMinor = inclusion === "all" ? 900000 : 0;
      Object.assign(position.reviewedInvestment!, {
        cashPaidMinor: 3000000,
        upfrontDeductionsMinor: 300000,
        netCapitalMinor: 2700000,
        returnedCapitalMinor: 0,
        includedReturnedCapitalMinor: 0,
        additionalReturnedCapitalMinor: 0,
        distributionReview: DistributionReviewSchema.parse({
          method: "capital_return_first_v1",
          events: [
            {
              id: "synthetic-cash",
              kind: "cash",
              receivedOn: "2026-01-15",
              investorValueMinor: 900000,
              sourceLabel: "Synthetic notice",
              sourceUrl: null,
              note: "",
            },
          ],
          coverage: { status: "complete", throughDate: "2026-08-23" },
          priorCarry: { status: "known", amountMinor: 0 },
          provider: {
            inclusion,
            sourceSnapshotId: position.snapshotId,
            realizedValueMinor: position.realizedValueMinor,
          },
          sourceLabel: "Synthetic reviewed history",
          sourceUrl: null,
          note: "",
        }),
      });
      Object.assign(position.reviewedInvestment!.terms, {
        carryBasis: "gross_cash",
        reportedValueReview: {
          ...position.reviewedInvestment!.terms.reportedValueReview!,
          valueMinor: 4000000,
          carryStatus: "before_carry",
        },
      });
      const result = calculatePortfolioPerformance(view, "USD");
      expect(result.holdingReturn).toMatchObject({
        gainMinor: 1520000,
        basisMinor: 3000000,
        returnPpm: 506666,
      });
      expect(result.strictReturn).toMatchObject({
        valueMinor: 3620000,
        distributionsMinor: 900000,
        basisMinor: 2700000,
        gainMinor: 1820000,
        returnPpm: 674074,
      });
      expect(result.privateDpi).toMatchObject({
        paidInMinor: 3000000,
        distributionsMinor: 900000,
        multiplePpm: 300000,
      });
      expect(result.privateTvpi).toMatchObject({
        paidInMinor: 3000000,
        valueMinor: 3620000,
        distributionsMinor: 900000,
        multiplePpm: 1506666,
      });
      expect(position.valueMinor).toBe(4000000);
      const records = view.positionView.connections.flatMap((connection) =>
        connection.containers.flatMap((container) => container.positions),
      );
      const canonical = records.find((record) => record.id === position.id)!;
      const navSource = records.find((record) => record.id === "alpha")!;
      navSource.snapshot.realizedValueMinor = 1234567;
      canonical.linkedReportedValue = {
        state: "reported",
        minor: 4000000,
        reviewId: "synthetic-nav-link",
        sourcePositionId: navSource.id,
        snapshotId: navSource.snapshot.id,
        sourceLabel: "Synthetic linked NAV",
        observedAt: asOf,
      };
      position.reviewedInvestment!.terms.reportedValueReview!.sourceSnapshotId =
        navSource.snapshot.id;
      expect(calculatePortfolioPerformance(view, "USD")).toEqual(result);
      const savedBinding =
        position.reviewedInvestment!.distributionReview!.provider
          .sourceSnapshotId;
      position.reviewedInvestment!.distributionReview!.provider.sourceSnapshotId =
        navSource.snapshot.id;
      expect(
        calculatePortfolioPerformance(view, "USD").privateDpi.multiplePpm,
      ).toBeNull();
      position.reviewedInvestment!.distributionReview!.provider.sourceSnapshotId =
        savedBinding;
      position.reviewedInvestment!.distributionReview!.provider.inclusion =
        "unknown";
      const unknown = calculatePortfolioPerformance(view, "USD");
      expect(unknown.strictReturn.returnPpm).toBeNull();
      expect(unknown.holdingReturn.returnPpm).toBeNull();
      expect(unknown.privateDpi.multiplePpm).toBeNull();
      expect(unknown.privateTvpi.multiplePpm).toBeNull();
    },
  );

  it.each(["missing_value", "undated_value", "value_before_stock"] as const)(
    "preserves reviewed DPI with %s while withholding value-dependent performance",
    (missing) => {
      const { view } = performanceFixture();
      const position = view.exposureView.positions.find(
        (p) => p.id === "beta",
      )!;
      view.exposureView.positions = [position];
      position.reviewedInvestment!.distributionReview =
        DistributionReviewSchema.parse({
          method: "capital_return_first_v1",
          events: [
            {
              id: "synthetic-stock",
              kind: "in_kind",
              receivedOn: "2026-08-01",
              investorValueMinor: 2000,
              securityLabel: null,
              quantityMicros: null,
              sourceLabel: "Synthetic notice",
              sourceUrl: null,
              note: "",
            },
          ],
          coverage: { status: "complete", throughDate: "2026-08-23" },
          priorCarry: { status: "unknown" },
          provider: {
            inclusion: "all",
            sourceSnapshotId: position.snapshotId,
            realizedValueMinor: 3000,
          },
          sourceLabel: "Synthetic reviewed history",
          sourceUrl: null,
          note: "",
        });
      position.valueEffectiveDate =
        missing === "value_before_stock" ? "2026-07-01" : null;
      position.reviewedInvestment!.terms.reportedValueReview!.effectiveDate =
        position.valueEffectiveDate;
      if (missing === "missing_value") {
        position.valueMinor = null;
        position.valueState = "not_reported";
      }
      const result = calculatePortfolioPerformance(view, "USD");
      expect(result.privateDpi).toMatchObject({
        eligibleCount: 1,
        paidInMinor: 12000,
        distributionsMinor: 3000,
        multiplePpm: 250000,
      });
      expect(result.privateTvpi.multiplePpm).toBeNull();
      expect(result.holdingReturn.returnPpm).toBeNull();
      expect(result.strictReturn.returnPpm).toBeNull();
    },
  );

  it("counts an unassigned manual Direct as private paper with incomplete performance coverage", () => {
    const { view } = performanceFixture();
    const eligible = view.exposureView.positions.find(
      (row) => row.id === "beta",
    )!;
    view.exposureView.positions = [
      eligible,
      {
        ...eligible,
        id: "locked",
        snapshotId: "snapshot_locked",
        positionKind: "direct",
        isPrivateCompanyPosition: false,
        manualContext: {
          version: 1,
          containerId: "synthetic_manual_owner",
          containerVersion: 1,
          classification: "private_paper",
          companyMappingIds: [],
        },
        ticker: null,
        instrumentType: "Direct private investment",
        investedMinor: null,
        committedMinor: null,
        realizedValueMinor: null,
        providerCostBasisMinor: null,
        reviewedInvestment: undefined,
        valueState: "not_reported",
        valueMinor: null,
        mappings: [],
        mappedExposureIds: [],
        knownAllocationPpm: 0,
        allocatedValueMinor: null,
        unallocatedValueMinor: null,
      },
    ];
    for (const connection of view.positionView.connections) {
      for (const container of connection.containers) {
        container.positions = container.positions.filter(
          (record) => record.id === "beta" || record.id === "locked",
        );
        const manual = container.positions.find(
          (record) => record.id === "locked",
        );
        if (manual) {
          manual.kind = "direct";
          manual.manualContext = view.exposureView.positions[1]!.manualContext;
          manual.ownershipBasis = "manual";
          manual.snapshot.investedMinor = null;
          manual.snapshot.allocationMinor = null;
          manual.snapshot.realizedValueMinor = null;
          manual.snapshot.unrealizedValue = {
            state: "not_reported",
            minor: null,
          };
          manual.snapshot.netValue = { state: "not_reported", minor: null };
        }
      }
    }
    const result = calculatePortfolioPerformance(
      InvestmentHoldingsViewSchema.parse(view),
      "USD",
    );
    expect(result.privateTvpi).toMatchObject({
      totalCount: 2,
      eligibleCount: 1,
      paidInMinor: 12000,
      valueMinor: 18000,
      multiplePpm: 1750000,
    });
    expect(result.privateDpi).toMatchObject({
      totalCount: 2,
      eligibleCount: 1,
      paidInMinor: 12000,
      distributionsMinor: 3000,
      multiplePpm: 250000,
    });
  });
  it("weights public cost and private paid-in together while retaining the net-capital return", () => {
    const { view } = performanceFixture();
    const result = calculatePortfolioPerformance(view, "USD");
    expect(result.holdingReturn).toMatchObject({
      totalCount: 3,
      eligibleCount: 2,
      estimatedCount: 0,
      valueMinor: 38_000,
      distributionsMinor: 4_000,
      basisMinor: 22_000,
      gainMinor: 20_000,
      returnPpm: 909_090,
    });
    expect(result.strictReturn).toMatchObject({
      totalCount: 3,
      eligibleCount: 2,
      estimatedCount: 0,
      valueMinor: 38_000,
      distributionsMinor: 3_000,
      basisMinor: 19_000,
      gainMinor: 22_000,
      returnPpm: 1_157_894,
    });
    expect(result.privateTvpi).toMatchObject({
      totalCount: 2,
      eligibleCount: 1,
      paidInMinor: 12_000,
      valueMinor: 18_000,
      distributionsMinor: 3_000,
      multiplePpm: 1_750_000,
    });
    expect(result.privateDpi).toMatchObject({
      totalCount: 2,
      eligibleCount: 1,
      paidInMinor: 12_000,
      distributionsMinor: 3_000,
      multiplePpm: 250_000,
    });
  });

  it("counts a refund once whether included or excluded by the distribution source", () => {
    const { view } = performanceFixture();
    const expected = calculatePortfolioPerformance(view, "USD");
    const position = view.exposureView.positions.find((p) => p.id === "beta")!;
    position.realizedValueMinor = 2_000;
    position.reviewedInvestment!.includedReturnedCapitalMinor = 0;
    position.reviewedInvestment!.additionalReturnedCapitalMinor = 1_000;
    expect(calculatePortfolioPerformance(view, "USD")).toEqual(expected);
  });

  it("estimates after-carry value from a reviewed before-carry mark without deducting upfront fees again", () => {
    const { view } = performanceFixture();
    const position = view.exposureView.positions.find((p) => p.id === "beta")!;
    position.valueMinor = 20_000;
    position.reviewedInvestment!.terms.reportedValueReview!.valueMinor = 20_000;
    position.reviewedInvestment!.terms.reportedValueReview!.carryStatus =
      "before_carry";
    const result = calculatePortfolioPerformance(view, "USD");
    expect(result.privateAfterCarryReturn).toMatchObject({
      eligibleCount: 1,
      totalCount: 2,
      valueMinor: 17800,
      estimatedCount: 1,
    });
    expect(result.privateTvpi).toMatchObject({
      valueMinor: 17_800,
      multiplePpm: 1_733_333,
      estimatedCount: 1,
    });
    expect(result.holdingReturn).toMatchObject({
      gainMinor: 19_800,
      returnPpm: 900_000,
      estimatedCount: 1,
    });
    expect(result.strictReturn).toMatchObject({
      gainMinor: 21_800,
      returnPpm: 1_147_368,
      estimatedCount: 1,
    });
  });

  it.each(["value", "carry", "stale"])(
    "distinguishes a missing mark from unknown %s treatment in TVPI",
    (missing) => {
      const { view } = performanceFixture();
      const position = view.exposureView.positions.find(
        (p) => p.id === "beta",
      )!;
      if (missing === "value") {
        position.valueMinor = null;
        position.valueState = "not_reported";
      } else if (missing === "carry") {
        position.reviewedInvestment!.terms.reportedValueReview!.carryStatus =
          "unknown";
      } else {
        position.reviewedInvestment!.terms.reportedValueReview!.sourceSnapshotId =
          "stale_snapshot";
      }
      const result = calculatePortfolioPerformance(view, "USD");
      expect(result.privateTvpi.multiplePpm).toBe(
        missing === "value" ? null : 1_750_000,
      );
      expect(result.privateTvpi.unknownCarryCount).toBe(
        missing === "value" ? 0 : 1,
      );
      expect(result.privateDpi.multiplePpm).toBe(250_000);
      expect(result.holdingReturn).toMatchObject({
        eligibleCount: missing === "value" ? 1 : 2,
        estimatedCount: missing === "value" ? 0 : 1,
        returnPpm: missing === "value" ? 1_100_000 : 909_090,
      });
      expect(result.privateAfterCarryReturn.returnPpm).toBeNull();
      expect(result.strictReturn.eligibleCount).toBe(1);
    },
  );

  it.each(["stale", "refund", "paid-in"])(
    "does not invent private performance when %s inputs are unsupported",
    (missing) => {
      const { view } = performanceFixture();
      const position = view.exposureView.positions.find(
        (p) => p.id === "beta",
      )!;
      if (missing === "stale")
        position.reviewedInvestment!.snapshotId = "older_snapshot";
      if (missing === "refund")
        position.reviewedInvestment!.returnedCapitalReconciliationPending = true;
      if (missing === "paid-in") {
        position.reviewedInvestment!.cashPaidMinor = null;
        position.investedMinor = null;
      }
      const result = calculatePortfolioPerformance(view, "USD");
      expect(result.privateDpi.multiplePpm).toBeNull();
      expect(result.privateTvpi.multiplePpm).toBeNull();
      expect(result.holdingReturn.eligibleCount).toBe(1);
    },
  );

  it("shows supported zero distributions and losses, but never replaces missing basis with zero", () => {
    const { view } = performanceFixture();
    const position = view.exposureView.positions.find((p) => p.id === "alpha")!;
    view.exposureView.positions = [position];
    position.valueMinor = 5_000;
    position.realizedValueMinor = 0;
    expect(
      calculatePortfolioPerformance(view, "USD").holdingReturn,
    ).toMatchObject({
      gainMinor: -5_000,
      returnPpm: -500_000,
    });
    position.providerCostBasisMinor = null;
    expect(
      calculatePortfolioPerformance(view, "USD").holdingReturn.returnPpm,
    ).toBeNull();
    const empty = calculatePortfolioPerformance(view, "EUR");
    expect(empty.holdingReturn.totalCount).toBe(0);
    expect(empty.privateDpi.multiplePpm).toBeNull();
  });

  it("shares TVPI estimates with the headline, preserves losses and withholds an unsupported strict return", ({
    task,
  }) => {
    const { view } = performanceFixture();
    const position = view.exposureView.positions.find((p) => p.id === "beta")!;
    position.valueSource = "invested_amount";
    position.valueMinor = position.reviewedInvestment!.netCapitalMinor;
    view.exposureView.positions = [position];
    const result = calculatePortfolioPerformance(view, "USD");
    expect(result.strictReturn.returnPpm).toBeNull();
    expect(result.holdingReturn).toMatchObject({
      eligibleCount: 1,
      estimatedCount: 1,
      basisMinor: 12_000,
      gainMinor: 0,
      returnPpm: 0,
    });
    expect(result.costBasis).toEqual({
      eligibleCount: 1,
      estimatedCount: 0,
      basisMinor: 9_000,
    });
    expect(result.privateTvpi).toMatchObject({
      atCostCount: 1,
      estimatedCount: 1,
      eligibleCount: 1,
      valueMinor: 9_000,
      distributionsMinor: 3_000,
      paidInMinor: 12_000,
      multiplePpm: 1_000_000,
    });
    position.reviewedInvestment!.cashPaidMinor = null;
    position.investedMinor = 15_000;
    const funded = calculatePortfolioPerformance(view, "USD");
    expect(funded.holdingReturn).toMatchObject({
      basisMinor: 15_000,
      estimatedCount: 1,
      returnPpm: -200_000,
    });
    expect(funded.privateTvpi).toMatchObject({
      atCostCount: 1,
      fundedAmountCount: 1,
      estimatedCount: 1,
      paidInMinor: 15_000,
      multiplePpm: 800_000,
    });
    prove(
      { task },
      "DPI drops a positive funded amount used by TVPI",
      "The shared portfolio calculation owns both paid-in denominators",
      funded.privateDpi.multiplePpm,
      null,
      (v) => {
        expect(v).toBe(200_000);
      },
    );
    expect(funded.privateDpi).toEqual(funded.comparableDpi);
    expect(funded.privateDpi.estimatedCount).toBe(1);
    position.reviewedInvestment!.cashPaidMinor = 0;
    const zeroPaid = calculatePortfolioPerformance(view, "USD");
    expect(zeroPaid.holdingReturn.returnPpm).toBeNull();
    expect(zeroPaid.privateTvpi.multiplePpm).toBeNull();
    position.reviewedInvestment!.cashPaidMinor = 12_000;
    const record =
      view.positionView.connections[0]!.containers[0]!.positions.find(
        (p) => p.id === position.id,
      )!;
    record.snapshot.unrealizedValue = { state: "locked", minor: null };
    record.snapshot.netValue = { state: "locked", minor: null };
    record.snapshot.investedMinor = 15_000;
    position.valueState = "locked";
    position.valueMinor = null;
    position.valueSource = "provider";
    const locked = calculatePortfolioPerformance(view, "USD");
    expect(locked.holdingReturn.returnPpm).toBe(500_000);
    expect(locked.strictReturn.returnPpm).toBeNull();
    expect(locked.privateTvpi).toMatchObject({
      atCostCount: 1,
      valueMinor: 15_000,
      multiplePpm: 1_500_000,
    });
    position.valueState = "reported";
    position.valueSource = "provider";
    position.valueMinor = 0;
    const loss = calculatePortfolioPerformance(view, "USD");
    expect(loss.holdingReturn.returnPpm).toBe(-750_000);
    expect(loss.privateTvpi).toMatchObject({
      atCostCount: 0,
      valueMinor: 0,
      paidInMinor: 12_000,
      multiplePpm: 250_000,
    });
  });

  it("distinguishes known zero cash returned from unavailable paid-in capital", () => {
    const { view } = performanceFixture();
    const position = view.exposureView.positions.find((p) => p.id === "beta")!;
    position.realizedValueMinor = 0;
    position.reviewedInvestment!.includedReturnedCapitalMinor = 0;
    position.reviewedInvestment!.returnedCapitalMinor = 0;
    const result = calculatePortfolioPerformance(view, "USD");
    expect(result.privateDpi.multiplePpm).toBe(0);
    expect(result.privateDpi.eligibleCount).toBe(1);
    position.reviewedInvestment!.cashPaidMinor = 0;
    expect(
      calculatePortfolioPerformance(view, "USD").privateDpi.multiplePpm,
    ).toBeNull();
  });

  it("scales across 120 legal holdings without multiplying amounts by exposure mappings or historical records", () => {
    const { view } = performanceFixture();
    const original = view.exposureView.positions.find((p) => p.id === "alpha")!;
    view.exposureView.positions = Array.from({ length: 120 }, (_, i) => ({
      ...original,
      id: `scale_${i}`,
      mappedExposureIds: ["a", "b", "c"],
    }));
    const container = view.positionView.connections[0]!.containers[0]!;
    const historical = structuredClone(container.positions[0]!);
    historical.id = "closed_synthetic";
    historical.snapshot.providerStatus = "realized";
    historical.snapshot.realizedValueMinor = 900_000_000;
    container.positions.push(historical);
    const result = calculatePortfolioPerformance(view, "USD");
    expect(result.costBasis).toEqual({
      eligibleCount: 120,
      estimatedCount: 0,
      basisMinor: 1_200_000,
    });
    expect(result.holdingReturn).toMatchObject({
      totalCount: 120,
      eligibleCount: 120,
      basisMinor: 1_200_000,
      gainMinor: 1_320_000,
      returnPpm: 1_100_000,
    });
    expect(result.strictReturn).toEqual(result.holdingReturn);
  });

  it("rejects totals beyond safe integer money rather than rounding them", () => {
    const { view } = performanceFixture();
    const position = view.exposureView.positions.find((p) => p.id === "alpha")!;
    position.valueMinor = Number.MAX_SAFE_INTEGER;
    position.providerCostBasisMinor = Number.MAX_SAFE_INTEGER;
    position.realizedValueMinor = 0;
    view.exposureView.positions = [position, { ...position, id: "second" }];
    expect(() => calculatePortfolioPerformance(view, "USD")).toThrow(
      /safe integer/,
    );
  });
});

import { TransitValueSchema } from "./investment-details";
import { projectTransfers } from "./investment-transfers";
import { DistributionScopeSchema } from "./valuation-record";
import { ReviewedInvestmentSchema } from "./investment-details";
import {
  currentDistributionScope,
  deliverySelection,
  hasDistributions,
  netInvestmentDate,
  reviewedInvestmentFromReceipt,
} from "./position-purchases";
import { reportedPositionValue } from "./position-read-model";
import {
  estimatePurchaseValue,
  effectivePositionValuation,
  ShareValueEstimateSchema,
} from "./position-purchases";
import { investmentAmount } from "./investment-review";
import { z } from "zod";
import { manualHoldingInstrumentType } from "./manual-holdings";

import {
  CanonicalExposureSchema,
  IsoTimestampSchema,
  NonNegativeMoneyMinorSchema,
  PARTS_PER_MILLION,
  PositionExposureMappingSchema,
  multiplyMinorByScalePpm,
  type CanonicalExposure,
  type PositionExposureMapping,
} from "./index";
import {
  InvestmentPositionConnectionSchema,
  InvestmentPositionContainerSchema,
  InvestmentPositionRecordSchema,
  InvestmentPositionViewSchema,
  type InvestmentPositionRecord,
  type InvestmentPositionView,
} from "./position-read-model";
import { includesCurrentInvestment } from "./investment-review";
import {
  calculatePositionEconomics,
  positionContributionBasis,
} from "./position-economics";
import {
  estimatePrivatePositionValues,
  PrivateCompanyRoundValuationSchema,
  PrivatePositionValueEstimateSchema,
  type PrivateCompanyRoundValuation,
} from "./private-position-value-estimate";

const NullablePositionValueSchema = z
  .object({
    valueState: z.enum(["reported", "locked", "not_reported"]),
    valueMinor: NonNegativeMoneyMinorSchema.nullable(),
    allocatedValueMinor: NonNegativeMoneyMinorSchema.nullable(),
    unallocatedValueMinor: NonNegativeMoneyMinorSchema.nullable(),
  })
  .superRefine((value, context) => {
    if (value.valueState === "reported") {
      if (
        value.valueMinor === null ||
        value.allocatedValueMinor === null ||
        value.unallocatedValueMinor === null ||
        value.allocatedValueMinor + value.unallocatedValueMinor !==
          value.valueMinor
      ) {
        context.addIssue({
          code: "custom",
          message: "Exposure allocations must preserve the position value.",
          path: ["allocatedValueMinor"],
        });
      }
      return;
    }
    if (
      value.valueMinor !== null ||
      value.allocatedValueMinor !== null ||
      value.unallocatedValueMinor !== null
    ) {
      context.addIssue({
        code: "custom",
        message: "Unknown position values cannot be allocated.",
        path: ["valueMinor"],
      });
    }
  });

export const InvestmentExposureMappingViewSchema = z.object({
  id: z.string().min(1),
  exposureId: z.string().min(1),
  relationshipKind: z.enum(["direct", "look_through"]),
  allocationPpm: z
    .number()
    .int()
    .safe()
    .min(0)
    .max(PARTS_PER_MILLION)
    .nullable(),
  decisionSource: z.enum(["deterministic_policy", "review"]),
  decisionReference: z.string().trim().min(1).max(200),
  evidenceSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  effectiveAt: IsoTimestampSchema,
  version: z.number().int().positive(),
});

export const InvestmentExposurePositionSchema = z
  .object({
    manualContext: InvestmentPositionRecordSchema.shape.manualContext,
    id: z.string().min(1),
    connectionId: z.string().min(1),
    adapterType: InvestmentPositionConnectionSchema.shape.adapterType,
    institutionKey: InvestmentPositionConnectionSchema.shape.institutionKey,
    institutionLabel: InvestmentPositionConnectionSchema.shape.institutionLabel,
    connectionState: InvestmentPositionConnectionSchema.shape.lifecycleState,
    containerId: z.string().min(1),
    containerLabel: InvestmentPositionContainerSchema.shape.label,
    containerKind: InvestmentPositionContainerSchema.shape.kind,
    taxTreatment: InvestmentPositionContainerSchema.shape.taxTreatment,
    coverage: InvestmentPositionContainerSchema.shape.coverage,
    legalVehicleName: InvestmentPositionRecordSchema.shape.legalVehicleName,
    openedOn: InvestmentPositionRecordSchema.shape.openedOn,
    reportedExposureName:
      InvestmentPositionRecordSchema.shape.reportedExposureName,
    positionKind: InvestmentPositionRecordSchema.shape.kind,
    ownershipBasis: InvestmentPositionRecordSchema.shape.ownershipBasis,
    sourceLabel: InvestmentPositionRecordSchema.shape.source.shape.label,
    sourceFreshness:
      InvestmentPositionRecordSchema.shape.source.shape.freshness,
    snapshotId: InvestmentPositionRecordSchema.shape.snapshot.shape.id,
    snapshotFingerprint:
      InvestmentPositionRecordSchema.shape.snapshot.shape.fingerprint,
    observedAt: InvestmentPositionRecordSchema.shape.snapshot.shape.observedAt,
    instrumentType:
      InvestmentPositionRecordSchema.shape.snapshot.shape.instrumentType,
    currency: InvestmentPositionRecordSchema.shape.snapshot.shape.currency,
    ticker: InvestmentPositionRecordSchema.shape.snapshot.shape.ticker,
    quantityMicros:
      InvestmentPositionRecordSchema.shape.snapshot.shape.quantityMicros,
    investedMinor:
      InvestmentPositionRecordSchema.shape.snapshot.shape.investedMinor,
    committedMinor:
      InvestmentPositionRecordSchema.shape.snapshot.shape.allocationMinor,
    realizedValueMinor:
      InvestmentPositionRecordSchema.shape.snapshot.shape.realizedValueMinor,
    basisEvidence: InvestmentPositionRecordSchema.shape.basisEvidence,
    transfer: z
      .strictObject({
        sourceId: z.string().min(1),
        basisMinor: z.int().nonnegative(),
        originalMinor: z.int().positive(),
        releasedMinor: z.int().nonnegative(),
      })
      .optional(),
    transferredOutMinor: z.int().nonnegative().optional(),
    inTransit: z.array(TransitValueSchema).optional(),
    remainingSnapshotId: z.string().optional(),
    remainingSelection: z.string().nullable().optional(),
    pendingReleaseMinor: z.int().nonnegative().optional(),
    transferNeedsReview: z.boolean().optional(),
    providerCostBasisMinor:
      InvestmentPositionRecordSchema.shape.snapshot.shape.costBasisMinor,
    distributionScope: DistributionScopeSchema.optional(),
    reviewedInvestment: ReviewedInvestmentSchema.optional(),
    acceptedEconomicsTerms:
      InvestmentPositionRecordSchema.shape.acceptedEconomicsTerms,
    reportedEconomicsTerms:
      InvestmentPositionRecordSchema.shape.reportedEconomicsTerms,
    valueSource: z
      .enum([
        "provider",
        "invested_amount",
        "portfolio_watch_estimate",
        "share_price_estimate",
        "reviewed_adjustment",
      ])
      .optional(),
    valueEffectiveDate: z.iso.date().nullable().optional(),
    valueSourceLabel: z.string().trim().min(1).max(240).optional(),
    priorValueState: z
      .enum(["reported", "locked", "not_reported"])
      .nullable()
      .optional(),
    priorValueMinor: NonNegativeMoneyMinorSchema.nullable().optional(),
    priorValueObservedAt: IsoTimestampSchema.nullable().optional(),
    isPrivateCompanyPosition: z.boolean(),
    shareValueEstimate: ShareValueEstimateSchema.nullable().optional(),
    privateValueEstimate: PrivatePositionValueEstimateSchema.nullable(),
    mappings: z.array(InvestmentExposureMappingViewSchema),
    mappedExposureIds: z.array(z.string().min(1)),
    knownAllocationPpm: z.number().int().safe().min(0).max(PARTS_PER_MILLION),
    hasUnknownAllocation: z.boolean(),
  })
  .and(NullablePositionValueSchema);

export const InvestmentExposureContributionSchema = z.object({
  mappingId: z.string().min(1),
  positionId: z.string().min(1),
  exposureId: z.string().min(1),
  relationshipKind: z.enum(["direct", "look_through"]),
  currency: z.string().regex(/^[A-Z]{3}$/u),
  valueState: z.enum(["reported", "locked", "not_reported"]),
  positionValueMinor: NonNegativeMoneyMinorSchema.nullable(),
  allocationPpm: z
    .number()
    .int()
    .safe()
    .min(0)
    .max(PARTS_PER_MILLION)
    .nullable(),
  allocatedValueMinor: NonNegativeMoneyMinorSchema.nullable(),
  decisionSource: z.enum(["deterministic_policy", "review"]),
  decisionReference: z.string().trim().min(1).max(200),
  evidenceSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  effectiveAt: IsoTimestampSchema,
  version: z.number().int().positive(),
});

export const InvestmentExposureGroupSchema = z.object({
  exposure: CanonicalExposureSchema,
  contributions: z.array(InvestmentExposureContributionSchema),
  totals: z.array(
    z.object({
      currency: z.string().regex(/^[A-Z]{3}$/u),
      allocatedValueMinor: NonNegativeMoneyMinorSchema,
      knownValuePositionCount: z.number().int().nonnegative(),
      unknownValuePositionCount: z.number().int().nonnegative(),
    }),
  ),
});

export function transitTotal(position: InvestmentExposurePosition) {
  return safeMinorSum(position.inTransit?.map((v) => v.valueMinor ?? 0) ?? []);
}

export const InvestmentExposureViewSchema = z.object({
  asOf: IsoTimestampSchema,
  positions: z.array(InvestmentExposurePositionSchema),
  exposures: z.array(InvestmentExposureGroupSchema),
  publicCompanyLinks: z
    .array(
      z.object({
        publicExposureId: z.string().min(1),
        companyExposureId: z.string().min(1),
      }),
    )
    .optional(),
});

export type InvestmentExposureContribution = z.infer<
  typeof InvestmentExposureContributionSchema
>;
export type InvestmentExposureGroup = z.infer<
  typeof InvestmentExposureGroupSchema
>;
export type InvestmentExposurePosition = z.infer<
  typeof InvestmentExposurePositionSchema
>;
export type InvestmentExposureView = z.infer<
  typeof InvestmentExposureViewSchema
>;

// Instrument and position identities stay in `exposures`. Reviewed issuer
// links combine their contributions only in this concentration projection.
export function companyExposureGroups(
  view: InvestmentExposureView,
): InvestmentExposureGroup[] {
  const groups = new Map(
    view.exposures.map((group) => [group.exposure.id, group]),
  );
  const targetByPublic = new Map(
    (view.publicCompanyLinks ?? []).map((link) => [
      link.publicExposureId,
      link.companyExposureId,
    ]),
  );
  const combined = new Map<string, InvestmentExposureGroup>();
  for (const group of view.exposures) {
    const targetId = targetByPublic.get(group.exposure.id);
    const target = targetId === undefined ? undefined : groups.get(targetId);
    if (
      targetId !== undefined &&
      (group.exposure.exposureKind !== "public_instrument" ||
        target?.exposure.exposureKind !== "private_company" ||
        group.exposure.householdId !== target.exposure.householdId)
    ) {
      throw new Error("Reviewed issuer link has invalid exposure identities.");
    }
    const displayGroup = target ?? group;
    const key = displayGroup.exposure.id;
    const current = combined.get(key);
    combined.set(key, {
      exposure: displayGroup.exposure,
      contributions: [
        ...(current?.contributions ?? []),
        ...group.contributions,
      ],
      totals: [],
    });
  }
  return [...combined.values()].map((group) => {
    const totals = new Map<
      string,
      { values: bigint; known: Set<string>; unknown: Set<string> }
    >();
    for (const contribution of group.contributions) {
      const total = totals.get(contribution.currency) ?? {
        values: 0n,
        known: new Set<string>(),
        unknown: new Set<string>(),
      };
      // A priced delivery can contribute even if its SPV mark is missing.
      if (
        contribution.allocatedValueMinor === null ||
        contribution.positionValueMinor === null
      ) {
        total.unknown.add(contribution.positionId);
      }
      if (contribution.allocatedValueMinor !== null) {
        total.values += BigInt(contribution.allocatedValueMinor);
        total.known.add(contribution.positionId);
      }
      totals.set(contribution.currency, total);
    }
    return {
      ...group,
      totals: [...totals.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([currency, total]) => ({
          currency,
          allocatedValueMinor: NonNegativeMoneyMinorSchema.parse(
            Number(total.values),
          ),
          knownValuePositionCount: total.known.size,
          unknownValuePositionCount: total.unknown.size,
        })),
    };
  });
}

/** Holdings shows the legal vehicle for any share without a disclosed underlying. */
export type HoldingExposureGroup = {
  exposure: Pick<CanonicalExposure, "id" | "canonicalName"> & {
    exposureKind: CanonicalExposure["exposureKind"] | "position";
  };
  contributions: Pick<
    InvestmentExposureContribution,
    | "positionId"
    | "relationshipKind"
    | "currency"
    | "allocationPpm"
    | "allocatedValueMinor"
  >[];
  totals: InvestmentExposureGroup["totals"];
};

export function holdingsExposureGroups(
  view: InvestmentExposureView,
): HoldingExposureGroup[] {
  const positions = view.positions.filter(
    (p) => p.instrumentType.trim().toLowerCase() !== "cash",
  );
  const ids = new Set(positions.map((p) => p.id));
  const groups: HoldingExposureGroup[] = companyExposureGroups({
    ...view,
    exposures: view.exposures.map((group) => ({
      ...group,
      contributions: group.contributions.filter(
        (c) =>
          ids.has(c.positionId) &&
          c.allocationPpm !== null &&
          c.allocationPpm > 0,
      ),
    })),
  }).filter((group) => group.contributions.length > 0);
  const assigned = new Set(
    groups.flatMap((g) =>
      g.contributions
        .filter((c) => c.allocationPpm === PARTS_PER_MILLION)
        .map((c) => c.positionId),
    ),
  );
  for (const p of positions) {
    const remainderPpm = PARTS_PER_MILLION - p.knownAllocationPpm;
    const showsDelivery = !!p.inTransit?.length && !assigned.has(p.id);
    if (remainderPpm === 0 && !showsDelivery) continue;
    const remainderValue =
      showsDelivery && transitTotal(p) > 0
        ? safeMinorSum([p.unallocatedValueMinor ?? 0, transitTotal(p)])
        : p.unallocatedValueMinor;
    groups.push({
      exposure: {
        id: `position:${p.id}`,
        exposureKind: "position",
        canonicalName: p.ticker ?? p.legalVehicleName,
      },
      contributions: [
        {
          positionId: p.id,
          relationshipKind: "direct",
          currency: p.currency,
          allocationPpm: remainderPpm,
          allocatedValueMinor: remainderValue,
        },
      ],
      totals: [
        {
          currency: p.currency,
          allocatedValueMinor: remainderValue ?? 0,
          knownValuePositionCount: remainderValue === null ? 0 : 1,
          unknownValuePositionCount: p.valueMinor === null ? 1 : 0,
        },
      ],
    });
  }
  return groups;
}

function safeMinorSum(values: readonly number[]): number {
  const total = values.reduce((sum, value) => sum + BigInt(value), 0n);
  return NonNegativeMoneyMinorSchema.parse(Number(total));
}

export function investedAmountFallback(
  position: InvestmentPositionRecord,
  { allowLocked = false }: { allowLocked?: boolean } = {},
): { amount: number; label: string; date: string | null } | null {
  const state = reportedPositionValue(position).state;
  if (
    position.snapshot.providerStatus !== "live" ||
    position.linkedReportedValue != null ||
    (state !== "not_reported" && !(allowLocked && state === "locked")) ||
    position.snapshot.instrumentType.toLowerCase() === "cash"
  )
    return null;
  const funded = position.snapshot.investedMinor;
  const observed = position.snapshot.observedAt.slice(0, 10);
  const receipt = position.purchaseReceipt;
  const reviewed = reviewedInvestmentFromReceipt(receipt);
  const currentReview =
    reviewed?.appliesUntilSuperseded ||
    reviewed?.snapshotId === position.snapshot.id;
  // Even a partial receipt can identify a refund already counted in proceeds.
  const refund = currentReview ? (reviewed.returnedCapitalMinor ?? 0) : 0;
  const fundedEstimate =
    funded !== null && funded > 0 && refund <= funded
      ? {
          amount: Number(BigInt(funded) - BigInt(refund)),
          label: "At cost · Invested amount",
          date: observed,
        }
      : null;
  const vehicle =
    position.kind === "spv_interest" || position.kind === "fund_interest";
  if ((vehicle || position.manualContext) && receipt && reviewed) {
    if (!currentReview) return position.manualContext ? null : fundedEstimate;
    const net = reviewed.netCapitalMinor ?? reviewed.estimatedNetCapitalMinor;
    if (net != null)
      return {
        amount: net,
        label:
          reviewed.netCapitalMinor != null
            ? "At cost · Net invested"
            : "At cost · Estimated net invested",
        date: netInvestmentDate(receipt),
      };
    // A partial purchase record cannot establish the capital of the whole holding.
    if (
      reviewed.cashPaidMinor == null ||
      reviewed.additionalPaidFeesMinor == null
    )
      return position.manualContext ? null : fundedEstimate;
    return {
      amount: Number(
        BigInt(reviewed.cashPaidMinor) -
          BigInt(reviewed.additionalPaidFeesMinor) -
          BigInt(reviewed.returnedCapitalMinor ?? 0),
      ),
      label: "At cost · Invested amount",
      date: netInvestmentDate(receipt),
    };
  }
  if (vehicle && position.acceptedEconomicsTerms) {
    const committed = investmentAmount(position);
    if (committed === null || funded === null) return fundedEstimate;
    const economics = calculatePositionEconomics({
      snapshotId: position.snapshot.id,
      currency: position.snapshot.currency,
      committedMinor: committed,
      fundedMinor: funded,
      acceptedTerms: position.acceptedEconomicsTerms,
      reportedTerms: position.reportedEconomicsTerms ?? null,
    });
    return economics &&
      (funded === committed || funded === economics.committedMinor) &&
      economics.positionCostBasisMinor !== null
      ? {
          amount: economics.positionCostBasisMinor,
          label: "At cost · Net invested",
          date: observed,
        }
      : fundedEstimate;
  }
  return fundedEstimate;
}

function privatePositionCostBasis(
  position: InvestmentPositionRecord,
): number | null {
  const amount = investmentAmount(position);
  return positionContributionBasis({
    providerCostBasisMinor: position.snapshot.costBasisMinor,
    fundedMinor: position.snapshot.investedMinor,
    economicsContext:
      position.manualContext == null &&
      position.snapshot.investedMinor !== null &&
      amount !== null &&
      position.kind === "spv_interest" &&
      (amount > 0 || position.purchaseReceipt?.details.investmentTerms)
        ? {
            reviewedInvestment: reviewedInvestmentFromReceipt(
              position.purchaseReceipt,
            ),
            snapshotId: position.snapshot.id,
            currency: position.snapshot.currency,
            committedMinor: amount,
            amountCorrectionNote:
              position.investmentReview?.amountCorrection?.note ?? null,
            fundedMinor: position.snapshot.investedMinor,
            acceptedTerms: position.acceptedEconomicsTerms ?? null,
            reportedTerms: position.reportedEconomicsTerms ?? null,
          }
        : null,
  });
}

function privateEstimateCandidate(
  position: InvestmentPositionRecord,
  companyId: string | undefined,
) {
  if (
    position.manualContext != null ||
    companyId === undefined ||
    position.openedOn === null
  )
    return null;
  const costBasisMinor = privatePositionCostBasis(position);
  if (costBasisMinor === null || costBasisMinor <= 0) return null;

  const adjustment = position.acceptedValueAdjustment ?? null;
  const acceptedGpMark =
    adjustment?.sourceKind === "gp_update" ? adjustment : null;
  const providerMark =
    adjustment === null && reportedPositionValue(position).state === "reported"
      ? reportedPositionValue(position).minor
      : null;
  const currentValueMinor = acceptedGpMark?.valueMinor ?? providerMark ?? null;
  return {
    positionId: position.id,
    companyId,
    openedOn: position.openedOn,
    currency: position.snapshot.currency,
    costBasisMinor,
    currentValueMinor,
    markEffectiveDate:
      acceptedGpMark?.effectiveDate ??
      (providerMark === null
        ? null
        : (
            position.linkedReportedValue?.observedAt ??
            position.snapshot.observedAt
          ).slice(0, "YYYY-MM-DD".length)),
    markSourceLabel:
      acceptedGpMark?.sourceLabel ??
      (providerMark === null
        ? null
        : (position.linkedReportedValue?.sourceLabel ?? position.source.label)),
    estimateEligible:
      position.linkedReportedValue == null &&
      adjustment === null &&
      position.snapshot.providerStatus === "live" &&
      reportedPositionValue(position).state === "not_reported" &&
      position.snapshot.instrumentType.trim().toLowerCase() !== "cash",
  };
}

export function createInvestmentExposureView(
  rawPositionView: InvestmentPositionView,
  rawExposures: readonly CanonicalExposure[],
  rawMappings: readonly PositionExposureMapping[],
  rawPrivateCompanyValuations: readonly PrivateCompanyRoundValuation[] = [],
): InvestmentExposureView {
  return projectInvestmentExposures(
    prepareInvestmentExposures(rawPositionView, rawExposures, rawMappings),
    rawPrivateCompanyValuations,
  );
}

// Resolve ownership, current mappings and estimation eligibility once, before
// storage requests any financing history.
export function prepareInvestmentExposures(
  rawPositionView: InvestmentPositionView,
  rawExposures: readonly CanonicalExposure[],
  rawMappings: readonly PositionExposureMapping[],
) {
  const positionView = InvestmentPositionViewSchema.parse(rawPositionView);
  const exposures = CanonicalExposureSchema.array().parse(rawExposures);
  const mappings = PositionExposureMappingSchema.array()
    .parse(rawMappings)
    .filter((mapping) => mapping.status === "active");
  const exposureById = new Map<string, CanonicalExposure>();
  for (const exposure of exposures) {
    if (exposureById.has(exposure.id)) {
      throw new Error("Exposure read model received a duplicate exposure.");
    }
    exposureById.set(exposure.id, exposure);
  }

  const positionIds = new Set(
    positionView.connections.flatMap((connection) =>
      connection.containers.flatMap((container) =>
        container.positions.map((position) => position.id),
      ),
    ),
  );
  const mappingsByPosition = new Map<string, PositionExposureMapping[]>();
  const activePairs = new Set<string>();
  for (const mapping of mappings) {
    if (!positionIds.has(mapping.positionId)) {
      throw new Error(
        "Exposure mapping is missing its authoritative accepted position.",
      );
    }
    if (!exposureById.has(mapping.exposureId)) {
      throw new Error("Exposure mapping references an unknown exposure.");
    }
    const pair = `${mapping.positionId}:${mapping.exposureId}`;
    if (activePairs.has(pair)) {
      throw new Error(
        "Exposure read model received duplicate active mappings.",
      );
    }
    activePairs.add(pair);
    const current = mappingsByPosition.get(mapping.positionId) ?? [];
    current.push(mapping);
    mappingsByPosition.set(mapping.positionId, current);
  }

  const positionRecords = positionView.connections.flatMap((connection) =>
    connection.containers.flatMap((container) =>
      container.positions.filter(includesCurrentInvestment),
    ),
  );
  const privateCompanyByPositionId = new Map<string, string>();
  for (const position of positionRecords) {
    const positionMappings = mappingsByPosition.get(position.id) ?? [];
    if (positionMappings.length !== 1) {
      continue;
    }
    const mapping = positionMappings[0]!;
    const exposure = exposureById.get(mapping.exposureId);
    if (
      mapping.allocationPpm === PARTS_PER_MILLION &&
      exposure?.exposureKind === "private_company" &&
      exposure.companyId !== null
    ) {
      privateCompanyByPositionId.set(position.id, exposure.companyId);
    }
  }
  const candidates = positionRecords.flatMap((position) => {
    const candidate = privateEstimateCandidate(
      position,
      privateCompanyByPositionId.get(position.id),
    );
    return candidate ? [candidate] : [];
  });
  return {
    positionView,
    exposures,
    mappingsByPosition,
    privateCompanyByPositionId,
    candidates,
  };
}

export function projectInvestmentExposures(
  {
    positionView,
    exposures,
    mappingsByPosition,
    privateCompanyByPositionId,
    candidates,
  }: ReturnType<typeof prepareInvestmentExposures>,
  rawPrivateCompanyValuations: readonly PrivateCompanyRoundValuation[],
): InvestmentExposureView {
  const privateValueEstimates = new Map(
    estimatePrivatePositionValues(
      candidates,
      PrivateCompanyRoundValuationSchema.array().parse(
        rawPrivateCompanyValuations,
      ),
    ).map((estimate) => [estimate.positionId, estimate] as const),
  );

  const contributionsByExposure = new Map<
    string,
    InvestmentExposureContribution[]
  >();
  const closes = new Map<
    string,
    NonNullable<
      NonNullable<InvestmentPositionRecord["purchaseReceipt"]>["publicClose"]
    >
  >();
  const positions = positionView.connections.flatMap((connection) =>
    connection.containers.flatMap((container) =>
      container.positions.filter(includesCurrentInvestment).map((position) => {
        if (position.purchaseReceipt?.publicClose)
          closes.set(position.id, position.purchaseReceipt.publicClose);
        const positionMappings = mappingsByPosition.get(position.id) ?? [];
        const knownAllocationPpm = positionMappings.reduce(
          (sum, mapping) => sum + (mapping.allocationPpm ?? 0),
          0,
        );
        if (knownAllocationPpm > PARTS_PER_MILLION) {
          throw new Error(
            "Exposure read model allocations exceed one million ppm.",
          );
        }
        const selected = effectivePositionValuation(
          position.purchaseReceipt,
          position.snapshot.id,
        );
        const adjustment = position.acceptedValueAdjustment ?? null;
        const privateValueEstimate =
          privateValueEstimates.get(position.id) ?? null;
        const shareValueEstimate =
          position.snapshot.providerStatus === "live"
            ? estimatePurchaseValue(
                position.purchaseReceipt,
                position.snapshot.id,
              )
            : null;
        const useShareEstimate =
          adjustment === null && shareValueEstimate !== null;
        const costFallback =
          adjustment === null &&
          privateValueEstimate === null &&
          !useShareEstimate
            ? investedAmountFallback(position)
            : null;
        const valueState =
          selected !== null ||
          adjustment !== null ||
          useShareEstimate ||
          privateValueEstimate !== null ||
          costFallback !== null
            ? "reported"
            : reportedPositionValue(position).state;
        const valueMinor = selected
          ? selected.valueMinor
          : adjustment !== null
            ? adjustment.valueMinor
            : useShareEstimate
              ? shareValueEstimate.valueMinor
              : privateValueEstimate !== null
                ? privateValueEstimate.valueMinor
                : costFallback !== null
                  ? costFallback.amount
                  : reportedPositionValue(position).minor;
        const receipt = position.purchaseReceipt;
        const reviewedInvestment = reviewedInvestmentFromReceipt(receipt);
        const distributionScope =
          (position.kind === "spv_interest" || position.manualContext) &&
          hasDistributions(
            receipt?.details.distributionReview,
            position.snapshot.realizedValueMinor,
            reviewedInvestment?.includedReturnedCapitalMinor,
          )
            ? selected
              ? currentDistributionScope(
                  receipt,
                  position.snapshot.id,
                  position.linkedReportedValue?.snapshotId ??
                    position.snapshot.id,
                  selected,
                )
              : !useShareEstimate &&
                  !privateValueEstimate &&
                  !costFallback &&
                  valueMinor !== null
                ? ("unknown" as const)
                : undefined
            : undefined;
        const providerReview =
          receipt?.details.investmentTerms?.reportedValueReview;
        const currentProviderReview =
          (receipt?.details.investmentSnapshotId ?? receipt?.snapshotId) ===
            position.snapshot.id &&
          providerReview?.valueMinor ===
            reportedPositionValue(position).minor &&
          providerReview.sourceSnapshotId ===
            (position.linkedReportedValue?.snapshotId ?? position.snapshot.id)
            ? providerReview
            : null;
        const allocatedValues: number[] = [];
        // Cumulative integer rounding conserves every minor unit even for tiny positions.
        let previousPpm = 0;
        const mappingViews = [...positionMappings]
          .sort((a, b) => a.exposureId.localeCompare(b.exposureId))
          .map((mapping) => {
            const allocatedValueMinor =
              valueMinor === null || mapping.allocationPpm === null
                ? null
                : multiplyMinorByScalePpm(
                    valueMinor,
                    previousPpm + mapping.allocationPpm,
                  ) - multiplyMinorByScalePpm(valueMinor, previousPpm);
            previousPpm += mapping.allocationPpm ?? 0;
            if (allocatedValueMinor !== null) {
              allocatedValues.push(allocatedValueMinor);
            }
            const contribution: InvestmentExposureContribution = {
              mappingId: mapping.id,
              positionId: position.id,
              exposureId: mapping.exposureId,
              relationshipKind: mapping.relationshipKind,
              currency: position.snapshot.currency,
              valueState,
              positionValueMinor: valueMinor,
              allocationPpm: mapping.allocationPpm,
              allocatedValueMinor,
              decisionSource: mapping.decisionSource,
              decisionReference: mapping.decisionReference,
              evidenceSha256: mapping.evidenceSha256,
              effectiveAt: mapping.effectiveAt,
              version: mapping.version,
            };
            const contributions =
              contributionsByExposure.get(mapping.exposureId) ?? [];
            contributions.push(contribution);
            contributionsByExposure.set(mapping.exposureId, contributions);
            return {
              id: mapping.id,
              exposureId: mapping.exposureId,
              relationshipKind: mapping.relationshipKind,
              allocationPpm: mapping.allocationPpm,
              decisionSource: mapping.decisionSource,
              decisionReference: mapping.decisionReference,
              evidenceSha256: mapping.evidenceSha256,
              effectiveAt: mapping.effectiveAt,
              version: mapping.version,
            };
          });
        const allocatedValueMinor =
          valueMinor === null ? null : safeMinorSum(allocatedValues);
        const unallocatedValueMinor =
          valueMinor === null || allocatedValueMinor === null
            ? null
            : NonNegativeMoneyMinorSchema.parse(
                valueMinor - allocatedValueMinor,
              );
        return {
          manualContext: position.manualContext ?? null,
          id: position.id,
          connectionId: connection.id,
          adapterType: connection.adapterType,
          institutionKey: connection.institutionKey,
          institutionLabel: connection.institutionLabel,
          connectionState: connection.lifecycleState,
          containerId: container.id,
          containerLabel: container.label,
          containerKind: container.kind,
          taxTreatment: container.taxTreatment,
          coverage: container.coverage,
          legalVehicleName: position.legalVehicleName,
          openedOn: position.openedOn,
          reportedExposureName: position.reportedExposureName,
          positionKind: position.kind,
          ownershipBasis: position.ownershipBasis,
          sourceLabel: position.source.label,
          sourceFreshness: position.source.freshness,
          snapshotId: position.snapshot.id,
          snapshotFingerprint: position.snapshot.fingerprint,
          observedAt: position.snapshot.observedAt,
          instrumentType: position.manualContext
            ? manualHoldingInstrumentType(position.kind)
            : position.snapshot.instrumentType,
          currency: position.snapshot.currency,
          ticker: position.snapshot.ticker,
          quantityMicros: position.snapshot.quantityMicros,
          investedMinor: position.snapshot.investedMinor,
          committedMinor:
            position.manualContext != null
              ? position.snapshot.allocationMinor
              : investmentAmount(position),
          realizedValueMinor: position.snapshot.realizedValueMinor,
          basisEvidence: position.basisEvidence,
          providerCostBasisMinor: position.snapshot.costBasisMinor,
          reviewedInvestment,
          ...(distributionScope && { distributionScope }),
          ...(receipt?.details.distributionReview?.events.some(
            (e) => e.kind === "in_kind" && e.transfer?.tracking,
          ) && {
            remainingSnapshotId:
              position.linkedReportedValue?.snapshotId ?? position.snapshot.id,
            remainingSelection: deliverySelection(receipt),
          }),
          acceptedEconomicsTerms: position.acceptedEconomicsTerms ?? null,
          reportedEconomicsTerms: position.reportedEconomicsTerms ?? null,
          valueSource: selected
            ? selected.origin === "at_cost"
              ? "invested_amount"
              : selected.method === "shares" ||
                  selected.method === "price_change"
                ? "share_price_estimate"
                : "reviewed_adjustment"
            : adjustment !== null
              ? "reviewed_adjustment"
              : useShareEstimate
                ? "share_price_estimate"
                : privateValueEstimate !== null
                  ? "portfolio_watch_estimate"
                  : costFallback !== null
                    ? "invested_amount"
                    : "provider",
          valueEffectiveDate: selected
            ? selected.effectiveDate
            : costFallback
              ? costFallback.date
              : (adjustment?.effectiveDate ??
                (useShareEstimate
                  ? shareValueEstimate.effectiveDate
                  : (privateValueEstimate?.effectiveDate ??
                    (currentProviderReview && costFallback === null
                      ? currentProviderReview.effectiveDate
                      : (
                          position.linkedReportedValue?.observedAt ??
                          position.snapshot.observedAt
                        ).slice(0, "YYYY-MM-DD".length))))),
          valueSourceLabel:
            costFallback !== null && !selected
              ? costFallback.label
              : selected
                ? selected.origin === "proxy"
                  ? `Proxy estimate · ${selected.sourceLabel}`
                  : selected.origin === "judgment"
                    ? "My estimate"
                    : selected.sourceLabel
                : (adjustment?.sourceLabel ??
                  (useShareEstimate
                    ? shareValueEstimate.proxy
                      ? "Proxy share price estimate"
                      : "Reviewed underlying share prices"
                    : null) ??
                  (privateValueEstimate === null
                    ? (position.linkedReportedValue?.sourceLabel ??
                      position.source.label)
                    : `Portfolio Watch + ${privateValueEstimate.referenceSourceLabel}`)),
          priorValueState: position.linkedReportedValue
            ? null
            : (position.priorValue?.state ?? null),
          priorValueMinor: position.linkedReportedValue
            ? null
            : (position.priorValue?.minor ?? null),
          priorValueObservedAt: position.linkedReportedValue
            ? null
            : (position.priorValue?.observedAt ?? null),
          isPrivateCompanyPosition: privateCompanyByPositionId.has(position.id),
          privateValueEstimate,
          shareValueEstimate,
          valueState,
          valueMinor,
          mappings: mappingViews,
          mappedExposureIds: mappingViews.map((mapping) => mapping.exposureId),
          knownAllocationPpm,
          hasUnknownAllocation: positionMappings.some(
            (mapping) => mapping.allocationPpm === null,
          ),
          allocatedValueMinor,
          unallocatedValueMinor,
        };
      }),
    ),
  );

  const projected = InvestmentExposurePositionSchema.array().parse(positions);
  projectTransfers(projected, closes);
  const byMapping = new Map(projected.map((p) => [p.id, p]));
  for (const group of contributionsByExposure.values()) {
    for (const c of group) {
      const p = byMapping.get(c.positionId)!;
      if (!p.inTransit?.length || c.allocationPpm !== PARTS_PER_MILLION)
        continue;
      const extra = transitTotal(p);
      if (extra > 0)
        c.allocatedValueMinor = safeMinorSum([
          c.allocatedValueMinor ?? 0,
          extra,
        ]);
    }
  }
  const result = InvestmentExposureViewSchema.parse({
    asOf: positionView.asOf,
    positions: projected,
    exposures: exposures
      .filter((exposure) => contributionsByExposure.has(exposure.id))
      .map((exposure) => {
        const contributions = contributionsByExposure.get(exposure.id) ?? [];
        const totalsByCurrency = new Map<
          string,
          {
            allocatedValues: number[];
            knownValuePositionCount: number;
            unknownValuePositionCount: number;
          }
        >();
        for (const contribution of contributions) {
          const total = totalsByCurrency.get(contribution.currency) ?? {
            allocatedValues: [],
            knownValuePositionCount: 0,
            unknownValuePositionCount: 0,
          };
          if (
            contribution.allocatedValueMinor === null ||
            contribution.positionValueMinor === null
          ) {
            total.unknownValuePositionCount += 1;
          }
          if (contribution.allocatedValueMinor !== null) {
            total.allocatedValues.push(contribution.allocatedValueMinor);
            total.knownValuePositionCount += 1;
          }
          totalsByCurrency.set(contribution.currency, total);
        }
        return {
          exposure,
          contributions,
          totals: [...totalsByCurrency.entries()]
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([currency, total]) => ({
              currency,
              allocatedValueMinor: safeMinorSum(total.allocatedValues),
              knownValuePositionCount: total.knownValuePositionCount,
              unknownValuePositionCount: total.unknownValuePositionCount,
            })),
        };
      }),
  });
  return result;
}

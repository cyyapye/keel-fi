import {
  PortfolioBaselineStateSchema,
  type CanonicalExposure,
  type PositionExposureMapping,
} from "../../packages/domain/src/index";
import { createInvestmentExposureView } from "../../packages/domain/src/exposure-read-model";
import type { InvestmentHoldingsView } from "../../packages/domain/src/investment-holdings-view";
import { createPortfolioDashboardSnapshot } from "../../packages/domain/src/portfolio-dashboard";
import type { InvestmentPositionView } from "../../packages/domain/src/position-read-model";
import { syntheticPublicPosition } from "../investment-holdings-fixtures";
import { readyState } from "../portfolio-baseline-fixtures";

const asOf = "2026-11-14T12:00:00.000Z";
const householdId = "ownership-demo";
export const primaryExposure = "northstar";
export const primaryPosition = "northstar-brokerage-a";
const northstar = {
  id: primaryExposure,
  name: "Northstar Robotics",
  ticker: "NSTR",
};
const otherCompanies = [
  { id: "cedar", name: "Cedar Systems", ticker: "CEDR", valueMinor: 900_000 },
  { id: "harbor", name: "Harbor Health", ticker: "HBRH", valueMinor: 800_000 },
  { id: "linden", name: "Linden Energy", ticker: "LNDN", valueMinor: 700_000 },
  { id: "alder", name: "Alder Logistics", ticker: "ALDR", valueMinor: 600_000 },
  { id: "birch", name: "Birch Materials", ticker: "BRCH", valueMinor: 500_000 },
  { id: "vale", name: "Vale Software", ticker: "VALE", valueMinor: 400_000 },
  { id: "grove", name: "Grove Networks", ticker: "GRVE", valueMinor: 300_000 },
  { id: "ridge", name: "Ridge Optics", ticker: "RDGE", valueMinor: 200_000 },
  { id: "summit", name: "Summit Marine", ticker: "SUMT", valueMinor: 100_000 },
];
const companies = [northstar, ...otherCompanies];
const records = [
  {
    id: primaryPosition,
    company: northstar,
    account: "Brokerage A",
    valueMinor: 2_000_000,
    quantityMicros: 100_000_000,
  },
  {
    id: "northstar-brokerage-b",
    company: northstar,
    account: "Brokerage B",
    valueMinor: 1_000_000,
    quantityMicros: 50_000_000,
  },
  ...otherCompanies.map((company, index) => ({
    id: company.id + "-brokerage-" + index,
    company,
    account: "Brokerage B",
    valueMinor: company.valueMinor,
    quantityMicros: 100_000_000,
  })),
];
const exposures: CanonicalExposure[] = companies.map(({ id, name }, index) => ({
  id,
  householdId,
  canonicalName: name,
  exposureKind: "public_instrument",
  companyId: null,
  protectedIdentityKey: String(index).repeat(64),
  resolutionMethod: "strong_identifier",
  evidenceSha256: "e".repeat(64),
  createdAt: asOf,
}));
const mappings: PositionExposureMapping[] = records.map((record) => ({
  id: "mapping-" + record.id,
  householdId,
  positionId: record.id,
  exposureId: record.company.id,
  relationshipKind: "direct",
  allocationPpm: 1_000_000,
  status: "active",
  decisionSource: "deterministic_policy",
  decisionReference: record.id,
  evidenceSha256: "d".repeat(64),
  effectiveAt: asOf,
  version: 1,
  supersedesMappingId: null,
}));
const positionView: InvestmentPositionView = {
  asOf,
  connections: ["Brokerage A", "Brokerage B"].map((account) => ({
    id: "connection-" + account,
    purpose: "source",
    adapterType: "plaid-investments",
    institutionKey: account,
    institutionLabel: account,
    lifecycleState: "active",
    containers: [
      {
        id: "container-" + account,
        label: account,
        kind: "brokerage",
        taxTreatment: "taxable",
        coverage: {
          completeness: "complete",
          freshness: "current",
          observedAt: asOf,
        },
        positions: records
          .filter((record) => record.account === account)
          .map((record) =>
            syntheticPublicPosition({
              id: record.id,
              name: record.company.name,
              ticker: record.company.ticker,
              quantityMicros: record.quantityMicros,
              valueMinor: record.valueMinor,
              observedAt: asOf,
            }),
          ),
      },
    ],
  })),
};
export const ownershipView: InvestmentHoldingsView = {
  version: 1,
  authorizationStatus: "available",
  positionView,
  exposureView: createInvestmentExposureView(positionView, exposures, mappings),
};
// The chart reads the exposure projection. Planning and cash totals are outside this excerpt.
export const ownershipSnapshot = createPortfolioDashboardSnapshot(
  ownershipView,
  PortfolioBaselineStateSchema.parse(readyState),
);

export const brokeragePositions = records
  .filter((record) => record.company === northstar)
  .map((record) => ({
    id: record.id,
    companyId: null,
    positionName: "NSTR · Northstar Robotics",
    exposureName: northstar.name,
    ownerLabel: record.account,
    positionKind: "direct" as const,
    administratorNavMinor: record.valueMinor,
    administratorNavState: "reported" as const,
    externalMarkMinor: null,
    underwritingValueMinor: null,
    scenarioValueMinor: null,
    usableLiquidityMinor: null,
    sourceStatus: "verified" as const,
    sourceLabel: "Synthetic brokerage observation",
    effectiveDate: asOf.slice(0, 10),
    retrievedAt: asOf,
    reportedValueObservedOn: asOf.slice(0, 10),
    confidencePpm: null,
    ticker: northstar.ticker,
    quantityMicros: record.quantityMicros,
    costBasisMinor: record.id === primaryPosition ? 1_500_000 : null,
  }));

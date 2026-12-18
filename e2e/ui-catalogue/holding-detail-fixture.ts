import { HoldingSchema } from "../../packages/domain/src/index";
import { unknownInvestmentTerms } from "../../packages/domain/src/investment-details";
import {
  AcceptDistributionsSchema,
  AcceptPurchasesSchema,
  distributionHistoryChanged,
  PurchaseReceiptSchema,
  valuationSharesKey,
  type PurchaseReceipt,
} from "../../packages/domain/src/position-purchases";
import { PositionLinkWorkspaceSchema } from "../../packages/domain/src/position-links";
import { AcceptValuationSchema } from "../../packages/domain/src/valuation-record";
import { carryLot, carryMark } from "../carry-example";
import { syntheticPublicPosition } from "../investment-holdings-fixtures";

const positionId = "cedar-spv-a";
const snapshotId = "cedar-statement";
const statementDate = "2026-10-01";
const receivedAt = "2026-10-01T12:00:00Z";
const mark = carryMark("before_carry");
const lot = carryLot();

const initial = PurchaseReceiptSchema.parse({
  positionId,
  snapshotId,
  id: "reviewed-investment",
  currency: "USD",
  acceptedAt: receivedAt,
  details: {
    investmentSnapshotId: snapshotId,
    investmentTerms: {
      ...unknownInvestmentTerms(),
      importedAmountBasis: "gross_cash",
      carryPpm: 200_000,
      carryBasis: "gross_cash",
    },
    cashCoversPosition: true,
    coversPosition: true,
    lots: [lot],
    valuation: {
      snapshotId,
      distributionScope: {
        treatment: "remaining_only",
        sourceSnapshotId: snapshotId,
      },
      records: [mark],
      selected: { recordId: mark.id, method: "total", sharesKey: null },
    },
    distributionReview: {
      method: "capital_return_first_v1",
      coverage: { status: "complete", throughDate: statementDate },
      events: [
        {
          id: "cedar-payout",
          kind: "cash",
          receivedOn: "2026-06-01",
          investorValueMinor: 3_050_200,
          sourceLabel: "Synthetic distribution notice",
          sourceUrl: null,
          note: "",
        },
      ],
      priorCarry: { status: "known", amountMinor: 12_550 },
      provider: {
        inclusion: "none",
        sourceSnapshotId: snapshotId,
        realizedValueMinor: 0,
      },
      sourceLabel: "Synthetic distribution history",
      sourceUrl: null,
      note: "",
    },
  },
});

function holding(receipt: PurchaseReceipt) {
  return HoldingSchema.parse({
    id: positionId,
    positionName: "Cedar Growth SPV",
    exposureName: "Cedar Analytics",
    ownerLabel: "Demo Family LLC",
    companyId: "cedar-analytics",
    positionKind: "spv_interest",
    investedMinor: lot.grossCashMinor,
    realizedValueMinor: 0,
    administratorNavState: "reported",
    administratorNavMinor: mark.totalMinor,
    externalMarkMinor: null,
    underwritingValueMinor: null,
    scenarioValueMinor: null,
    usableLiquidityMinor: null,
    confidencePpm: null,
    sourceStatus: "verified",
    sourceLabel: "Synthetic GP statement",
    effectiveDate: statementDate,
    retrievedAt: receivedAt,
    purchaseContext: {
      snapshotId,
      currency: receipt.currency,
      openedOn: lot.purchasedOn,
      sourceObservedOn: statementDate,
      reportedValueMinor: mark.totalMinor,
      receipt,
    },
  });
}

// A fresh, closed set of services for each visit. Never fall through to a live request.
export function holdingExample() {
  const receipts = [initial];
  const current = () => receipts[0]!;
  const base = "/api/investment-positions/" + positionId + "/";
  async function request(url: string, init: RequestInit) {
    if (url === base + "share-price-evidence" && !init.method)
      return Response.json({ prices: [], watch: [] });
    if (url === base + "history" && !init.method)
      return Response.json({
        entries: receipts.slice(0, 30).map((receipt, i) => ({
          kind: "investment",
          receipt,
          previous: receipts[i + 1] ?? null,
        })),
        next: null,
      });
    if (init.method !== "POST" || typeof init.body !== "string")
      throw new Error("Unsupported holding request");
    const body: unknown = JSON.parse(init.body);
    const previous = current();
    let details = { ...previous.details };
    const input =
      url === base + "distributions"
        ? AcceptDistributionsSchema.parse(body)
        : url === base + "purchases"
          ? AcceptPurchasesSchema.parse(body)
          : url === base + "valuation"
            ? AcceptValuationSchema.parse(body)
            : null;
    if (!input) throw new Error("Unsupported holding edit");
    if (
      input.expectedReceiptId !== previous.id ||
      input.expectedSnapshotId !== snapshotId
    )
      return Response.json({}, { status: 409 });
    if ("record" in input) {
      const { record, method, distributionScope } = input;
      details.valuation = {
        snapshotId,
        distributionScope,
        records: [
          ...(details.valuation?.records ?? []).filter(
            (r) => r.id !== record.id,
          ),
          record,
        ],
        selected: {
          recordId: record.id,
          method,
          sharesKey: method === "shares" ? valuationSharesKey(details) : null,
        },
      };
    } else if ("distributionReview" in input) {
      if (
        details.valuation &&
        distributionHistoryChanged(
          details.distributionReview,
          input.distributionReview,
        )
      ) {
        const valuation = { ...details.valuation };
        delete valuation.distributionScope;
        details.valuation = valuation;
      }
      details.distributionReview = input.distributionReview;
    } else {
      details = input.details;
    }
    const receipt = await PurchaseReceiptSchema.parseAsync({
      ...previous,
      details,
      id: crypto.randomUUID(),
      acceptedAt: new Date(
        Date.parse(previous.acceptedAt) + 60_000,
      ).toISOString(),
    });
    receipts.unshift(receipt);
    return Response.json(receipt);
  }

  function loadPositionLinks() {
    const saved = holding(current());
    const position = syntheticPublicPosition({
      id: positionId,
      observedAt: receivedAt,
      valueMinor: mark.totalMinor,
    });
    return PositionLinkWorkspaceSchema.parseAsync({
      positions: [
        {
          ...position,
          kind: saved.positionKind,
          legalVehicleName: saved.positionName,
          reportedExposureName: saved.exposureName,
          ownerLabel: saved.ownerLabel,
          openedOn: lot.purchasedOn,
          acceptedAt: receivedAt,
          source: { ...position.source, label: saved.sourceLabel },
          snapshot: {
            ...position.snapshot,
            id: snapshotId,
            instrumentType: "spv interest",
            ticker: null,
            quantityMicros: null,
            investedMinor: lot.grossCashMinor,
            allocationMinor: lot.grossCashMinor,
          },
          purchaseReceipt: current(),
        },
      ],
      links: [],
    });
  }
  function unavailable(): Promise<never> {
    return Promise.reject(
      new Error("This walkthrough has no other investment records."),
    );
  }
  return {
    read: () => holding(current()),
    services: {
      positionHref: "#journeys/holding-detail",
      request,
      loadPositionLinks,
      acceptPositionLink: unavailable,
      downloadLegalEntityDocument: unavailable,
      refreshPortfolioBaseline: unavailable,
    },
  };
}

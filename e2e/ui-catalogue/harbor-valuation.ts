import type { Holding } from "../../packages/domain/src/index";
import { unknownInvestmentTerms } from "../../packages/domain/src/investment-details";
import {
  PurchaseReceiptSchema,
  type PurchaseReceipt,
} from "../../packages/domain/src/position-purchases";
import { AcceptValuationSchema } from "../../packages/domain/src/valuation-record";

// Match the local holdings-total scenario. The reviewed investment can support
// a cost decision even though the GP has supplied no position value.
export const paidIn = 2_000_000n;
export const upfrontFees = 50_000n;
export const receivedRefund = 150_000n;
export const initialReceipt = PurchaseReceiptSchema.parse({
  id: "harbor-investment",
  positionId: "harbor",
  snapshotId: "harbor-statement",
  acceptedAt: "2026-09-20T12:00:00Z",
  currency: "USD",
  details: {
    cashCoversPosition: true,
    investmentTerms: unknownInvestmentTerms(),
    lots: [
      {
        id: "harbor-subscription",
        purchasedOn: "2025-08-01",
        sourceLabel: "Reconciled capital statement",
        sourceUrl: null,
        shareClass: null,
        priceMicros: null,
        referencePriceMicros: null,
        grossCashMinor: Number(paidIn),
        upfrontDeductionsMinor: Number(upfrontFees),
        netCapitalMinor: Number(paidIn - upfrontFees - receivedRefund),
        capitalReturn: {
          status: "received",
          amountMinor: Number(receivedRefund),
          effectiveDate: "2026-08-01",
          reportedDistributions: "excluded",
        },
        feePpm: null,
        feeBasis: null,
        feeLabel: null,
        remainingSharesMicros: null,
        sharesAsOf: null,
        mark: null,
      },
    ],
  },
});

export function harborHolding(receipt: PurchaseReceipt): Holding {
  return {
    id: receipt.positionId,
    positionName: "Horizon SPV",
    exposureName: "Harbor Health Systems",
    ownerLabel: "Demo Family LLC",
    companyId: "harbor-health",
    positionKind: "spv_interest",
    administratorNavMinor: null,
    administratorNavState: "locked",
    externalMarkMinor: null,
    underwritingValueMinor: null,
    scenarioValueMinor: null,
    usableLiquidityMinor: null,
    sourceStatus: "verified",
    sourceLabel: "AngelList export",
    effectiveDate: "2026-09-20",
    retrievedAt: "2026-09-20T12:00:00Z",
    confidencePpm: null,
    ticker: null,
    quantityMicros: null,
    costBasisMinor: null,
    investedMinor: Number(paidIn),
    purchaseContext: {
      snapshotId: receipt.snapshotId,
      currency: receipt.currency,
      openedOn: "2025-08-01",
      sourceObservedOn: "2026-09-20",
      reportedValueMinor: null,
      receipt,
    },
  };
}

// Local only. Exercise the editor's normal request and receipt validation
// without ever falling through to a portfolio endpoint.
export function harborValuationRequest(
  receipt: PurchaseReceipt,
  startSave: () => { fail: boolean; signal: AbortSignal },
) {
  const path = `/api/investment-positions/${receipt.positionId}/`;
  return async (url: string, init: RequestInit) => {
    if (url === path + "share-price-evidence" && !init.method)
      return Response.json({ prices: [], watch: [] });
    if (
      url !== path + "valuation" ||
      init.method !== "POST" ||
      typeof init.body !== "string"
    )
      throw new Error("Unknown synthetic valuation request");
    const { record, method, expectedSnapshotId, expectedReceiptId } =
      AcceptValuationSchema.parse(JSON.parse(init.body));
    if (
      method !== "total" ||
      record.totalMinor === null ||
      expectedSnapshotId !== receipt.snapshotId ||
      expectedReceiptId !== receipt.id
    )
      throw new Error("This example needs a current position total.");
    const { fail, signal } = startSave();
    await new Promise((resolve) => window.setTimeout(resolve, 600));
    signal.throwIfAborted();
    if (fail)
      return Response.json(
        { error: "Valuation could not be saved. Try again." },
        { status: 503 },
      );
    const records = receipt.details.valuation?.records ?? [];
    return Response.json({
      ...receipt,
      id: crypto.randomUUID(),
      details: {
        ...receipt.details,
        valuation: {
          snapshotId: receipt.snapshotId,
          records: [...records.filter((r) => r.id !== record.id), record],
          selected: { recordId: record.id, method, sharesKey: null },
        },
      },
    });
  };
}

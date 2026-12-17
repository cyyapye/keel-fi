import type { ValuationRecord } from "../packages/domain/src/valuation-record";

// One synthetic subscription and statement for both the catalogue and D1 journey.
export function carryLot() {
  return {
    id: "synthetic-carry-acquisition",
    purchasedOn: "2025-06-10",
    shareClass: "Preferred",
    priceMicros: null,
    referencePriceMicros: null,
    grossCashMinor: 3_000_000,
    netCapitalMinor: 2_700_000,
    upfrontDeductionsMinor: 300_000,
    feePpm: null,
    feeBasis: null,
    feeLabel: null,
    originalSharesUnchanged: false,
    remainingSharesMicros: 200_000_000,
    sharesAsOf: "2026-10-01",
    sourceLabel: "Synthetic carry subscription",
    sourceUrl: null,
    mark: null,
    fees: [
      {
        id: "synthetic-carry-upfront-fee",
        coveredLotIds: ["synthetic-carry-acquisition"],
        treatment: "upfront",
        paymentStatus: "paid",
        dueDate: null,
        kind: "one_time",
        label: "Synthetic upfront deductions",
        method: "paid",
        paidMinor: 300_000,
        ratePpm: null,
        basis: "cash",
        basisMinor: null,
        prepaidMonths: null,
      },
    ],
    feesComplete: true,
    quantityDetails: {
      status: "confirmed",
      derivation: "Synthetic remaining-share statement",
      evidence: "Synthetic remaining-share statement dated 2026-10-01",
      shareBasis: { key: "issuer-original", unitsPerOriginal: 1 },
    },
  };
}
export function carryMark(carryStatus: ValuationRecord["carryStatus"]) {
  return {
    id: "gp",
    origin: "gp",
    totalMinor: 4_000_000,
    priceMicros: null,
    effectiveDate: "2026-10-01",
    priceDate: null,
    shareClass: null,
    shareBasis: null,
    carryStatus,
    sourceLabel: "Synthetic carry GP statement",
    sourceUrl: null,
    sourceEvidenceId: null,
    sourcePositionId: null,
    sourceCapturedAt: null,
    watchEvidenceId: null,
  };
}

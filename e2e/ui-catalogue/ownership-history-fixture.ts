import {
  historyActivity,
  historyContext,
  historyLots,
  historyReconciliation,
} from "../investment-history-fixtures";
import { brokeragePositions, primaryPosition } from "./ownership-entry-fixture";

// Both views pass through the app's normal history schemas and rendering.
export function ownershipHistoryRequest(
  positionId: string,
  missingLots: boolean,
) {
  const holding = brokeragePositions.find((item) => item.id === positionId)!;
  const available = positionId === primaryPosition;
  const context = {
    ...historyContext,
    positionId,
    accountId: "container-" + holding.ownerLabel,
    readContextId: "synthetic-history-" + positionId,
    capturedAt: holding.retrievedAt,
    priceAsOf: holding.effectiveDate,
  };
  const resolvedContext = available
    ? context
    : {
        ...context,
        readContextId: null,
        capturedAt: null,
        providerUpdatedAt: null,
        lastAttemptStatus: "not_synced",
        coverage: {
          ...context.coverage,
          status: "not_synced",
          requestedFrom: null,
          requestedThrough: null,
          lastSuccessfulSyncAt: null,
        },
      };
  const common = {
    accountId: context.accountId,
    positionId,
    evidenceId: context.readContextId,
  };
  const [buy, sell] = historyActivity.items;
  const purchase = {
    ...buy!,
    ...common,
    securityName: holding.exposureName,
    ticker: holding.ticker,
    unitPriceMicros: 165_000_000,
    cashDeltaMinor: -660_000,
    previous: { ...buy!.previous!, cashDeltaMinor: -627_000 },
  };
  const sale = {
    ...sell!,
    ...common,
    securityName: holding.exposureName,
    ticker: holding.ticker,
  };
  const fee = {
    ...purchase,
    id: "account-fee",
    providerTransactionId: "account-fee",
    positionId: null,
    securityId: null,
    securityName: null,
    ticker: null,
    type: "fee",
    subtype: "account fee",
    postedOn: "2026-11-11",
    initiatedAt: null,
    unitPriceMicros: null,
    quantityMicros: null,
    feesMinor: null,
    cashDeltaMinor: -500,
    revision: 1,
    previous: null,
  };
  const hasLots = available && !missingLots;
  const lots = historyLots.items.map((item, index) => ({
    ...item,
    ...common,
    quantityMicros: index === 0 ? 40_000_000 : 60_000_000,
    basisPerUnitMicros: index === 0 ? 165_000_000 : 140_000_000,
    purchasePriceMicros: index === 0 ? 165_000_000 : 140_000_000,
    costBasisMinor: index === 0 ? 660_000 : 840_000,
  }));
  function responseFor(path: string): Response {
    const { pathname, searchParams: q } = new URL(
      path,
      "https://catalog.invalid",
    );
    switch (pathname) {
      case "/api/v1/investment-reconciliation":
        return Response.json({
          ...historyReconciliation,
          context: resolvedContext,
          ...(!available && {
            reason: "No investment activity has been synced for this account.",
          }),
          reportedQuantityMicros: holding.quantityMicros,
          status: available ? "insufficient_timing" : "not_synced",
        });
      case "/api/v1/investment-transactions": {
        const rows = q.has("accountId")
          ? [fee, sale, purchase]
          : [sale, purchase];
        const items = (available ? rows : []).filter(
          (item) =>
            (!q.has("type") || item.type === q.get("type")) &&
            item.postedOn >= (q.get("from") ?? "") &&
            item.postedOn <= (q.get("through") ?? "9999-12-31"),
        );
        return Response.json({
          context: q.has("accountId")
            ? { ...resolvedContext, positionId: null }
            : resolvedContext,
          nextAfter: null,
          items,
        });
      }
      case "/api/v1/tax-lots":
        return Response.json({
          context: resolvedContext,
          nextAfter: null,
          coverage: {
            status: hasLots ? "complete" : "unavailable",
            reportedQuantityMicros: holding.quantityMicros,
            coveredQuantityMicros: hasLots ? holding.quantityMicros : null,
            knownBasisMinor: hasLots ? holding.costBasisMinor : null,
            allBasisKnown: hasLots,
          },
          items: !hasLots
            ? []
            : q.get("sort") === "oldest"
              ? [...lots].reverse()
              : lots,
        });
      default:
        throw new Error("Unknown synthetic history request");
    }
  }
  return (path: string) => Promise.resolve(responseFor(path));
}

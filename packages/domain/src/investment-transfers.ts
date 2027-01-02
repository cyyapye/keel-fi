import type { InvestmentExposurePosition as Position } from "./exposure-read-model";
import { reconcileHistoricalProceeds } from "./investment-details";

type Destination = {
  source: Position;
  ticker: string;
  date: string;
  shares: bigint;
  basis: bigint;
  original: bigint;
  releases: bigint;
  ambiguous: boolean;
};

function retained(amount: number, shares: bigint, total: bigint) {
  return (BigInt(amount) * shares + total / 2n) / total;
}

// Project only explicitly linked releases. A ticker, a quantity change, or a
// zero-value broker lot alone is never evidence of delivery or a sale.
export function projectTransfers(positions: Position[]) {
  const byId = new Map(positions.map((p) => [p.id, p]));
  const destinations = new Map<string, Destination>();
  for (const p of positions) {
    delete p.transfer;
    delete p.pendingReleaseMinor;
    delete p.transferredOutMinor;
    delete p.transferNeedsReview;
    if (p.basisEvidence?.source === "transfer") delete p.basisEvidence;
  }
  for (const source of positions) {
    const capital = source.reviewedInvestment;
    const review = capital?.distributionReview;
    if (
      !capital ||
      !review ||
      !review.events.some((e) => e.kind === "in_kind" && e.transfer)
    )
      continue;
    const net = capital.netCapitalMinor ?? capital.estimatedNetCapitalMinor;
    const proceeds = reconcileHistoricalProceeds({
      review,
      providerSnapshotId: source.snapshotId,
      realizedValueMinor: source.realizedValueMinor,
      includedRefundMinor: capital.includedReturnedCapitalMinor ?? 0,
      excludedRefundMinor: capital.additionalReturnedCapitalMinor ?? 0,
      refundReconciliationPending:
        capital.returnedCapitalReconciliationPending ?? false,
      asOfDate: review.coverage.throughDate,
    });
    let allocated = 0n,
      pending = 0n,
      delivered = 0n;
    for (const e of review.events) {
      if (e.kind !== "in_kind" || !e.transfer) continue;
      const t = e.transfer;
      allocated += BigInt(t.basisMinor);
      if (t.delivery === "pending") {
        pending += BigInt(e.investorValueMinor!);
        continue;
      }
      delivered += BigInt(t.basisMinor);
      const dest: Destination = destinations.get(t.positionId) ?? {
        source,
        ticker: t.ticker,
        date: e.receivedOn,
        shares: 0n,
        basis: 0n,
        original: 0n,
        releases: 0n,
        ambiguous: false,
      };
      if (dest.source !== source || dest.ticker !== t.ticker) {
        dest.ambiguous = true;
        source.transferNeedsReview = true;
      }
      const total = BigInt(e.quantityMicros!);
      const shares = total - BigInt(t.soldMicros);
      dest.shares += shares;
      dest.original += BigInt(t.basisMinor);
      dest.basis += retained(t.basisMinor, shares, total);
      dest.releases += retained(e.investorValueMinor!, shares, total);
      if (e.receivedOn > dest.date) dest.date = e.receivedOn;
      destinations.set(t.positionId, dest);
    }
    if (
      source.currency !== "USD" ||
      (!capital.appliesUntilSuperseded &&
        capital.snapshotId !== source.snapshotId) ||
      proceeds.status !== "available" ||
      !net ||
      allocated > BigInt(net)
    ) {
      source.transferNeedsReview = true;
    } else {
      if (pending > 0n) source.pendingReleaseMinor = Number(pending);
      if (delivered > 0n) source.transferredOutMinor = Number(delivered);
    }
  }
  for (const [id, d] of destinations) {
    const target = byId.get(id);
    if (!d.shares && (!target || target.quantityMicros === 0)) continue;
    if (
      d.ambiguous ||
      d.source.transferNeedsReview ||
      !target ||
      target.adapterType !== "plaid-investments" ||
      target.positionKind !== "direct" ||
      target.currency !== d.source.currency ||
      target.ticker !== d.ticker ||
      !target.quantityMicros ||
      BigInt(target.quantityMicros) !== d.shares ||
      target.observedAt.slice(0, 10) < d.date
    ) {
      d.source.transferNeedsReview = true;
      if (target) target.transferNeedsReview = true;
      continue;
    }
  }
  for (const [id, d] of destinations) {
    if (!d.shares) continue;
    const target = byId.get(id);
    if (!target || d.source.transferNeedsReview) {
      if (target) target.transferNeedsReview = true;
      continue;
    }
    target.transfer = {
      sourceId: d.source.id,
      basisMinor: Number(d.basis),
      originalMinor: Number(d.original),
      releasedMinor: Number(d.releases),
    };
    target.basisEvidence ??= {
      source: "transfer",
      amountMinor: Number(d.basis),
      snapshotId: target.snapshotId,
      quantityMicros: Number(d.shares),
      asOf: d.date,
      evidenceId: d.source.reviewedInvestment!.receiptId,
    };
  }
}

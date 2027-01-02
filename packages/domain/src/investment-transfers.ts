import type { InvestmentExposurePosition as Position } from "./exposure-read-model";
import { reconcileHistoricalProceeds } from "./investment-details";

import type { MarketQuote } from "./market-close";
import type { DistributionReview, TransitValue } from "./investment-details";
type Stock = Extract<DistributionReview["events"][number], { kind: "in_kind" }>;

function priceOutstanding(
  e: Stock,
  target: Position | undefined,
  close: MarketQuote | undefined,
  quantity: number,
) {
  const t = e.transfer!;
  const mark = t.tracking!.mark;
  const brokerDate = target?.valueEffectiveDate;
  // Use the dated value of this exact security only. Never use a release
  // price, an aggregate GP mark or a matching company name as today's price.
  let priceDate = mark?.date ?? null;
  let value = mark
    ? (BigInt(mark.priceMicros) * BigInt(quantity) + 5_000_000_000n) /
      10_000_000_000n
    : null;
  if (
    target?.quantityMicros &&
    target.valueMinor != null &&
    target.valueMinor > 0 &&
    target.valueSource === "provider" &&
    brokerDate &&
    brokerDate >= e.receivedOn &&
    (!priceDate || brokerDate > priceDate)
  ) {
    priceDate = brokerDate;
    value = retained(
      target.valueMinor,
      BigInt(quantity),
      BigInt(target.quantityMicros),
    );
  }
  if (
    close &&
    close.ticker === t.ticker &&
    close.date >= e.receivedOn &&
    (!priceDate || close.date > priceDate) &&
    e.spvDebit &&
    e.spvDebit.shareBasis.key === close.shareBasis.key
  ) {
    const divisor =
      10_000_000_000n * BigInt(e.spvDebit.shareBasis.unitsPerOriginal);
    value =
      (BigInt(close.priceMicros) *
        BigInt(quantity) *
        BigInt(close.shareBasis.unitsPerOriginal) +
        divisor / 2n) /
      divisor;
    priceDate = close.date;
  }
  return {
    priceDate,
    valueMinor:
      value !== null && value <= BigInt(Number.MAX_SAFE_INTEGER)
        ? Number(value)
        : null,
  };
}

function outstanding(
  e: Stock,
  target: Position | undefined,
  close: MarketQuote | undefined,
  duplicate: boolean,
): TransitValue {
  const transfer = e.transfer!;
  const { anchor, receivedMicros } = transfer.tracking!;
  const pending = e.quantityMicros! - receivedMicros;
  const verified =
    !!anchor &&
    target?.adapterType === "plaid-investments" &&
    target.positionKind === "direct" &&
    target.ticker === transfer.ticker &&
    target.currency === "USD" &&
    target.containerId === anchor.containerId &&
    target.quantityMicros != null;
  // A higher balance can also be a purchase. Hold the possible overlap
  // aside without recording receipt, proceeds, cost, or a disposal.
  const delta = verified ? target.quantityMicros! - anchor.quantityMicros : 0;
  const heldForReviewMicros =
    duplicate || (anchor && (!verified || delta < 0))
      ? pending
      : Math.min(pending, delta);
  const quantityMicros = pending - heldForReviewMicros;
  return {
    eventId: e.id,
    ticker: transfer.ticker,
    confirmedMicros: receivedMicros,
    quantityMicros,
    heldForReviewMicros,
    releasedMinor:
      e.investorValueMinor === null
        ? null
        : Number(
            retained(
              e.investorValueMinor,
              BigInt(quantityMicros),
              BigInt(e.quantityMicros!),
            ),
          ),
    ...priceOutstanding(
      e,
      verified ? target : undefined,
      close,
      quantityMicros,
    ),
  };
}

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
export function projectTransfers(
  positions: Position[],
  closes: ReadonlyMap<string, MarketQuote> = new Map(),
) {
  const open = new Map<string, number>();
  const publicTickers = new Set<string>();
  for (const p of positions) {
    if (p.adapterType === "plaid-investments" && p.ticker)
      publicTickers.add(p.ticker);
    for (const e of p.reviewedInvestment?.distributionReview?.events ?? []) {
      if (
        e.kind === "in_kind" &&
        e.transfer?.tracking &&
        e.transfer.positionId &&
        e.transfer.delivery === "pending"
      )
        open.set(
          e.transfer.positionId,
          (open.get(e.transfer.positionId) ?? 0) + 1,
        );
    }
  }
  const byId = new Map(positions.map((p) => [p.id, p]));
  const destinations = new Map<string, Destination>();
  for (const p of positions) {
    delete p.inTransit;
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
      const total = BigInt(e.quantityMicros!);
      const received = t.tracking
        ? BigInt(t.tracking.receivedMicros)
        : t.delivery === "received"
          ? total
          : 0n;
      allocated += BigInt(t.basisMinor ?? 0);
      if (t.tracking && received < total) {
        const target = t.positionId ? byId.get(t.positionId) : undefined;
        const ambiguous = t.positionId
          ? (open.get(t.positionId) ?? 0) > 1
          : publicTickers.has(t.ticker);
        const reviewRemaining =
          source.distributionScope === "includes_distributions" ||
          (source.distributionScope !== "remaining_only" &&
            (review.provider.sourceSnapshotId !== source.snapshotId ||
              t.tracking.remainingSnapshotId !==
                (source.remainingSnapshotId ?? source.snapshotId) ||
              t.tracking.remainingSelection !==
                (source.remainingSelection ?? null)));
        const claim = outstanding(
          e,
          target,
          closes.get(source.id),
          ambiguous || source.currency !== "USD" || reviewRemaining,
        );
        if (reviewRemaining) claim.reviewRemaining = true;
        (source.inTransit ??= []).push(claim);
        if (claim.heldForReviewMicros || claim.valueMinor === null) {
          source.transferNeedsReview = true;
          if (target) target.transferNeedsReview = true;
        }
      } else if (t.delivery === "pending")
        pending += BigInt(e.investorValueMinor!);
      if (!received || !t.positionId) continue;
      if (t.basisMinor === null || e.investorValueMinor === null) {
        const target = byId.get(t.positionId);
        if (target) target.transferNeedsReview = true;
        source.transferNeedsReview = true;
        continue;
      }
      const deliveredBasis = retained(t.basisMinor, received, total);
      delivered += deliveredBasis;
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
      const shares = received - BigInt(t.soldMicros);
      dest.shares += shares;
      dest.original += deliveredBasis;
      dest.basis +=
        deliveredBasis - retained(t.basisMinor, BigInt(t.soldMicros), total);
      dest.releases +=
        BigInt(e.investorValueMinor) -
        retained(e.investorValueMinor, total - shares, total);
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
      target?.transferNeedsReview ||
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

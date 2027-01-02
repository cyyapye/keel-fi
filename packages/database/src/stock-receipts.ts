import { PurchaseReceiptSchema } from "@keel/domain/position-purchases";
import type { InvestmentHistoryCapture } from "./investment-history";

// A newly reported, explicitly inbound security transfer and a matching
// accepted inventory are both required. A price date never dates a delivery.
// Ambiguous activity stays in the distribution editor for the owner.
export async function prepareStockReceipt(
  db: D1Database,
  household: string,
  input: InvestmentHistoryCapture,
) {
  if (
    input.maintenance ||
    !input.admissionRunId ||
    (input.remainingWriteBudget ?? 0) < 20 ||
    (input.confirmations?.length && !input.deliveryActivity)
  )
    return;
  const transfers = input.transactions.filter(
    (t) =>
      t.type === "transfer" &&
      /^(?:transfer in|free receive|frec)$/iu.test(t.subtype.trim()),
  );
  // History pages include old releases from the same account. Only a
  // single new inbound movement in the review window can be accepted.
  const tx = transfers.sort((a, b) => b.postedOn.localeCompare(a.postedOn))[0];
  if (
    tx?.currency !== "USD" ||
    !tx?.positionId ||
    !tx.securityId ||
    !tx.quantityMicros ||
    tx.quantityMicros < 0 ||
    tx.quantityPrecision !== "exact_millionths" ||
    tx.cashDeltaMinor !== 0 ||
    tx.feesMinor ||
    tx.evidenceId !== input.id
  )
    return;
  const position = input.positions.find((p) => p.id === tx.positionId);
  const context = input.contexts.find((c) => c.accountId === tx.accountId);
  if (
    !position?.quantityMicros ||
    tx.accountId !== "container:" + position.containerId ||
    context?.lastAttemptStatus !== "succeeded" ||
    context.coverage.status !== "complete" ||
    context.coverage.missingPeriods.length ||
    !context.coverage.requestedFrom ||
    !context.coverage.requestedThrough ||
    tx.postedOn > context.coverage.requestedThrough
  )
    return;
  // Head lookups, not a scan of purchase or transaction history. Two matches
  // are enough to disqualify a destination. Recheck uniqueness in the batch.
  const candidates = `SELECT r.id,r.receipt_json,r.accepted_at, e.key event_index
    FROM holding_purchase_heads h INDEXED BY holding_purchase_heads_household
    CROSS JOIN holding_purchase_reviews r ON r.id=h.review_id
    CROSS JOIN json_each(r.receipt_json,'$.details.distributionReview.events') e
    WHERE h.household_id=? AND json_extract(e.value,'$.transfer.positionId')=?
    AND json_extract(e.value,'$.transfer.delivery')='pending' LIMIT 2`;
  const rows = await db.prepare(candidates).bind(household, position.id).all<{
    id: string;
    receipt_json: string;
    accepted_at: string;
    event_index: number;
  }>();
  const row = rows.results[0];
  if (!row || rows.results.length !== 1) return;
  const prior = PurchaseReceiptSchema.parse(JSON.parse(row.receipt_json));
  const event = prior.details.distributionReview?.events[row.event_index];
  if (
    prior.details.distributionReview?.provider.sourceSnapshotId !==
      prior.snapshotId ||
    event?.kind !== "in_kind" ||
    !event.transfer?.tracking?.anchor ||
    !event.quantityMicros
  )
    return;
  const transfer = event.transfer;
  const tracking = transfer.tracking!;
  const anchor = tracking.anchor!;
  const day = prior.acceptedAt.slice(0, 10);
  if (
    anchor.containerId !== position.containerId ||
    transfer.ticker !== tx.ticker ||
    anchor.snapshotId === position.snapshotId ||
    context.coverage.requestedFrom > day ||
    input.capturedAt <= prior.acceptedAt ||
    tx.postedOn > input.capturedAt.slice(0, 10) ||
    tx.postedOn <= day ||
    tx.postedOn < event.receivedOn ||
    tx.postedOn > input.providerUpdatedAt.slice(0, 10) ||
    position.quantityMicros - anchor.quantityMicros !== tx.quantityMicros ||
    tx.quantityMicros > event.quantityMicros - tracking.receivedMicros ||
    (input.deliveryActivity ?? input.transactions).some(
      (t) =>
        t.id !== tx.id &&
        !(
          prior.deliveryDecision?.transactionId === t.id &&
          prior.deliveryDecision.fingerprint === t.fingerprint &&
          prior.deliveryDecision.eventId === event.id
        ) &&
        t.accountId === tx.accountId &&
        t.postedOn >= day &&
        (t.positionId === position.id || !t.positionId || t.type === "cancel"),
    )
  )
    return;
  tracking.receivedMicros += tx.quantityMicros;
  transfer.delivery =
    tracking.receivedMicros === event.quantityMicros ? "received" : "pending";
  tracking.anchor = {
    snapshotId: position.snapshotId,
    containerId: position.containerId,
    quantityMicros: position.quantityMicros,
  };
  const result = PurchaseReceiptSchema.safeParse({
    ...prior,
    id: crypto.randomUUID(),
    acceptedAt: input.capturedAt,
    deliveryDecision: {
      policy: "broker-stock-receipt-v1",
      captureId: input.id,
      transactionId: tx.id,
      fingerprint: tx.fingerprint,
      eventId: event.id,
      postedOn: tx.postedOn,
      quantityMicros: tx.quantityMicros,
    },
  });
  if (!result.success) return;
  const next = result.data;
  return db
    .prepare(
      `INSERT INTO holding_purchase_reviews(id,household_id,position_id,snapshot_id,prior_id,receipt_json,reviewer_user_id,accepted_at)
    WITH matches AS MATERIALIZED (${candidates})
    SELECT ?,r.household_id,r.position_id,r.snapshot_id,r.id,?,r.reviewer_user_id,?
    FROM holding_purchase_reviews r
    CROSS JOIN holding_import_application_heads source ON source.position_id=r.position_id AND source.snapshot_id=r.snapshot_id
    CROSS JOIN public_holding_active_positions a ON a.position_id=? AND a.household_id=r.household_id AND a.container_id=?
    CROSS JOIN holding_import_application_heads dest ON dest.position_id=a.position_id AND dest.snapshot_id=?
    CROSS JOIN investment_history_account_heads current ON current.container_id=a.container_id AND current.capture_id=?
    CROSS JOIN investment_transaction_heads t ON t.container_id=a.container_id AND t.transaction_key=? AND t.position_id=a.position_id
    CROSS JOIN investment_transaction_observations o ON o.id=t.observation_id AND json_extract(o.record_json,'$.revision')=1
    WHERE r.id=? AND r.id=(SELECT MIN(id) FROM matches HAVING COUNT(*)=1)
      AND t.last_seen_capture_id=current.capture_id AND json_extract(o.record_json,'$.evidenceId')=current.capture_id
      AND NOT EXISTS(SELECT 1 FROM public_holding_source_heads choice WHERE choice.position_id=a.position_id AND choice.decision='ignore')
      AND NOT EXISTS(SELECT 1 FROM holding_position_link_heads link WHERE link.source_position_id=r.position_id AND link.state='linked')
      AND NOT EXISTS(SELECT 1 FROM holding_position_continuities c WHERE c.predecessor_position_id=r.position_id)`,
    )
    .bind(
      household,
      position.id,
      next.id,
      JSON.stringify(next),
      input.capturedAt,
      position.id,
      position.containerId,
      position.snapshotId,
      input.id,
      tx.id,
      prior.id,
    );
}

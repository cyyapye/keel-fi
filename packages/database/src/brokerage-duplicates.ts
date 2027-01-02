import {
  BrokerageDuplicateSchema,
  type BrokerageDuplicate,
  type InvestmentPositionView,
} from "@keel/domain/position-read-model";
import type {
  PublicSourcePosition,
  PublicSourceState,
} from "./public-source-state";

type Report = BrokerageDuplicate["older"];

// An inventory can report an older market price for a current position.
const reportTime = (p: PublicSourcePosition) =>
  p.inventory_source_at ?? p.observed_at;

// Only the unresolved, older copy is actionable. A ticker match alone is
// insufficient and a position in a source identity chain is never a candidate.
export function brokerageDuplicates(
  view: InvestmentPositionView,
  state: PublicSourceState,
  eligible: ReadonlySet<string>,
): BrokerageDuplicate[] {
  const accounts = new Map(
    view.connections.flatMap((connection) =>
      connection.adapterType !== "plaid-investments"
        ? []
        : connection.containers.map(
            (account) => [account.id, { account, connection }] as const,
          ),
    ),
  );
  const linked = new Set(
    state.positions.flatMap((p) =>
      p.review_decision === "same" && p.prior_position_id
        ? [p.id, p.prior_position_id]
        : [],
    ),
  );
  const reports = new Map<string, Report>();
  const matches = new Map<string, PublicSourcePosition[]>();
  for (const p of state.positions) {
    if (
      !p.is_active ||
      p.currency !== "USD" ||
      !p.ticker ||
      p.instrument_type.toLowerCase() === "cash" ||
      !p.quantity_micros ||
      p.quantity_micros < 0 ||
      p.cost_basis_minor == null ||
      p.cost_basis_minor < 0 ||
      p.value_minor == null ||
      p.value_minor < 0
    )
      continue;
    const scope = accounts.get(p.container_id);
    if (!scope) continue;
    if (eligible.has(p.id) && !linked.has(p.id))
      reports.set(p.id, {
        applicationId: p.application_id,
        positionId: p.id,
        snapshotId: p.snapshot_id,
        account: scope.account.label,
        reportedAt: reportTime(p),
        ticker: p.ticker,
        quantityMicros: p.quantity_micros,
        costBasisMinor: p.cost_basis_minor,
        valueMinor: p.value_minor,
      });
    if (state.hiddenIds.has(p.id)) continue;
    const key = JSON.stringify([
      p.instrument_type.toLowerCase(),
      p.ticker,
      p.quantity_micros,
      p.cost_basis_minor,
    ]);
    const group = matches.get(key) ?? [];
    group.push(p);
    matches.set(key, group);
  }
  const result: BrokerageDuplicate[] = [];
  for (const group of matches.values()) {
    if (group.length !== 2) continue;
    const [old, keep] = group.sort((a, b) =>
      reportTime(a).localeCompare(reportTime(b)),
    );
    if (
      !old ||
      !keep ||
      reportTime(old).slice(0, 10) === reportTime(keep).slice(0, 10)
    )
      continue;
    const older = reports.get(old.id);
    const retained = reports.get(keep.id);
    const original = accounts.get(old.container_id);
    const current = accounts.get(keep.container_id);
    if (
      !older ||
      !retained ||
      !original ||
      !current ||
      original.account.kind !== "unresolved" ||
      current.account.kind === "unresolved" ||
      original.connection.id === current.connection.id ||
      current.connection.lifecycleState !== "active" ||
      (old.identity_key &&
        keep.identity_key &&
        (old.identity_kind !== keep.identity_kind ||
          old.identity_key !== keep.identity_key)) ||
      keep.review_id ||
      (old.review_id &&
        !(
          old.review_decision === "separate" &&
          old.review_source === "manual" &&
          old.prior_position_id === keep.id
        ))
    )
      continue;
    result.push({ older, retained, reviewId: old.review_id, excluded: false });
  }
  // A later change to the surviving account must not strand a saved exclusion.
  for (const id of state.ignoredIds) {
    const p = state.byId.get(id);
    const older = reports.get(id);
    if (!older || !p?.prior_position_id || p.review_source !== "manual")
      continue;
    const retained = state.hiddenIds.has(p.prior_position_id)
      ? null
      : (reports.get(p.prior_position_id) ?? null);
    result.push({ older, retained, reviewId: p.review_id, excluded: true });
  }
  return BrokerageDuplicateSchema.array().parse(result);
}

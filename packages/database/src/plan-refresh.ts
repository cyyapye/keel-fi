import { z } from "zod";
import {
  NetBenefitsEstimate,
  PlanContinuity,
  refreshPlan,
  type InvestmentHistoryContext,
} from "@keel/domain/investment-history";
import type { InvestmentHistoryCapture } from "./investment-history";

const anchor = z.object({
  id: z.string(),
  parent: z.string(),
  sourceVersion: z.int(),
  container: z.string(),
  ticker: z.string().nullable(),
  single: z.union([z.literal(0), z.literal(1)]),
  statement: z.string(),
  original: z.string(),
  prior: z.string().nullable(),
});
type Decision = {
  parent: string;
  sourceVersion: number;
  plan: PlanContinuity;
  estimate?: NetBenefitsEstimate;
  estimateStatus?: "incomplete_activity" | "needs_review";
};

// Resolve the verified import directly by its immutable evidence key. A
// withheld estimate retains only private continuity, so a later complete
// report can recover without searching capture history or re-reading R2.
export async function planDecisions(
  db: D1Database,
  household: string,
  input: InvestmentHistoryCapture,
  contexts: Map<string, InvestmentHistoryContext>,
) {
  const results = new Map<string, Decision>();
  const activity = input.planActivity;
  if (!activity || input.maintenance || !input.admissionRunId) return results;
  const candidates = input.positions.filter(
    (p) =>
      !p.lotsAvailable &&
      !p.lots.length &&
      p.lotsUnavailableReason === "not_provided",
  );
  if (!candidates.length) return results;
  const positions = new Map(candidates.map((p) => [p.id, p]));
  const data = await db
    .prepare(
      `SELECT prev.position_id id,h.capture_id parent,prev.container_id container,
    s.ticker, original.snapshot_id original,
    COALESCE((SELECT version FROM public_holding_source_versions WHERE household_id=c.household_id),0) sourceVersion,
    NOT EXISTS(SELECT 1 FROM public_holding_active_positions a
      CROSS JOIN public_holding_security_heads k ON k.position_id=a.position_id
      WHERE a.household_id=c.household_id AND a.container_id=h.container_id
        AND a.position_id<>prev.position_id AND lower(trim(k.instrument_type))<>'cash') single,
    json_extract(original.lot_coverage_json,'$.estimate') statement,
    json_extract(prev.lot_coverage_json,'$.plan') prior
    FROM json_each(?) request
    CROSS JOIN investment_history_account_heads h ON h.container_id=json_extract(request.value,'$.containerId')
    CROSS JOIN investment_history_positions prev ON prev.capture_id=h.capture_id
      AND prev.position_id=json_extract(request.value,'$.id') AND prev.container_id=h.container_id
    CROSS JOIN investment_history_positions original ON original.capture_id=COALESCE(
      json_extract(prev.lot_coverage_json,'$.plan.statementId'),
      json_extract(prev.lot_coverage_json,'$.estimate.summary.evidenceId'))
      AND original.position_id=prev.position_id AND original.container_id=h.container_id
    CROSS JOIN investment_history_captures c ON c.id=original.capture_id AND c.household_id=? AND c.connection_id=?
    CROSS JOIN public_holding_active_positions current ON current.position_id=prev.position_id
      AND current.container_id=h.container_id AND current.household_id=c.household_id
    CROSS JOIN holding_position_snapshots s ON s.id=json_extract(request.value,'$.snapshotId')
      AND s.position_id=prev.position_id AND s.household_id=c.household_id
    WHERE json_extract(c.evidence_json,'$[0].source')='netbenefits_csv'
      AND json_extract(original.lot_coverage_json,'$.estimate.summary.evidenceId')=c.id
      AND s.cost_basis_minor IS NULL AND s.quantity_micros>0
      AND (SELECT container_kind FROM ownership_container_versions WHERE container_id=h.container_id
        ORDER BY version DESC LIMIT 1)='retirement'`,
    )
    .bind(
      JSON.stringify(
        candidates.map(({ id, containerId, snapshotId }) => ({
          id,
          containerId,
          snapshotId,
        })),
      ),
      household,
      input.connectionId,
    )
    .all();
  const byAccount = new Map<string, typeof activity.records>();
  for (const t of activity.records) {
    const rows = byAccount.get(t.accountId) ?? [];
    rows.push(t);
    byAccount.set(t.accountId, rows);
  }
  for (const item of z.array(anchor).parse(data.results)) {
    const position = positions.get(item.id)!;
    const context = contexts.get(item.container)!;
    const statement = NetBenefitsEstimate.parse(JSON.parse(item.statement));
    const prior = PlanContinuity.parse(
      item.prior
        ? JSON.parse(item.prior)
        : { statementId: statement.summary.evidenceId },
    );
    const sameSnapshot = position.snapshotId === item.original;
    // A directly verified statement remains valid on its own exact snapshot
    // in multi-fund plans. No unassigned activity can extend it.
    if (!item.single && sameSnapshot && !prior.checked) continue;
    const incomplete =
      context.coverage.status !== "complete" ||
      context.lastAttemptStatus !== "succeeded" ||
      context.coverage.evidenceId !== input.id ||
      !context.coverage.requestedFrom ||
      context.coverage.missingPeriods.length > 0;
    const guard = { parent: item.parent, sourceVersion: item.sourceVersion };
    const pending: Decision = {
      ...guard,
      plan: prior,
      ...(sameSnapshot ? { estimate: statement } : {}),
      estimateStatus: incomplete ? "incomplete_activity" : "needs_review",
    };
    results.set(item.id, pending);
    if (
      incomplete ||
      !item.single ||
      !activity.singleFund.has(item.id) ||
      !position.quantityMicros ||
      item.ticker !== statement.summary.ticker
    )
      continue;
    try {
      const refreshed = refreshPlan({
        statement,
        prior,
        sameSnapshot,
        transactions: byAccount.get(context.accountId) ?? [],
        from: context.coverage.requestedFrom!,
        asOf: input.providerUpdatedAt.slice(0, 10),
        evidenceId: input.id,
        quantityMicros: position.quantityMicros,
      });
      results.set(item.id, { ...guard, ...refreshed });
    } catch {
      // Ambiguous activity must not abort the rest of a certified sync.
    }
  }
  return results;
}

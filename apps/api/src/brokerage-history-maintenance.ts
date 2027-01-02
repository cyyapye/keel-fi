import { z } from "zod";
import {
  BrokerageHistoryJob,
  brokerageCsvKey,
  parseBrokerageActivity,
  parseBrokerageLots,
  parseNetBenefits,
  parseReviewedBasis,
  PlaidInvestmentsHoldingsResponseSchema,
  PlaidInvestmentTransactionsResponseSchema,
  plaidInvestmentSecurityIdentity,
} from "@keel/connectors";
import {
  D1InvestmentHistoryRepository,
  MAX_CAPTURE_LOTS,
  investmentHistoryHash,
  type InvestmentHistoryCapture,
  type InvestmentHistoryScope,
} from "@keel/database";
import { InvestmentHistoryContextSchema } from "@keel/domain/investment-history";
import {
  plaidInvestmentsAccountKey,
  plaidInvestmentsSourceKey,
} from "./investment-identity";
import { scopedActivity, accountMapHash } from "./plaid-investment-history";
import type { Env } from "./types";

const key = z.string().min(1).max(256),
  time = z.iso.datetime(),
  digest = z.string().regex(/^[a-f0-9]{64}$/u);
const size = z
  .int()
  .positive()
  .max(5 * 1024 * 1024);
const reference = z.object({
  id: digest,
  sha256: digest,
  objectKey: z.string().regex(/^investment-history\/[a-f0-9]{64}\.json$/u),
  byteSize: size,
  lotReportSha256: digest,
});
const receipt = z.object({
  household: key,
  sourceKey: digest,
  owner: z.string().min(1),
  institution: key,
  label: z.string(),
  importId: key,
  captured: time,
  updated: time,
  evidence: z.string(),
  holdingsKey: z.string().regex(/^holding-imports\/[0-9a-f-]{36}\.json$/u),
  holdingsHash: digest,
  holdingsBytes: size,
  positions: z.int().min(0).max(500),
  lots: z.int().min(0).max(MAX_CAPTURE_LOTS),
  lotPages: z.int().min(0).max(700),
});
const contextRow = z.object({ id: key, key: digest, context: z.string() });

async function verified(
  env: Env,
  path: string,
  expected: string,
  expectedBytes?: number,
) {
  const object = await env.DOCUMENTS.get(path);
  if (
    !object ||
    object.size > (expectedBytes ?? 1024 * 1024) ||
    (expectedBytes !== undefined && object.size !== expectedBytes)
  )
    throw new Error("Missing history evidence.");
  const bytes = await object.arrayBuffer();
  const actual = [
    ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
  ]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
  if (bytes.byteLength !== object.size || expected !== actual)
    throw new Error("Damaged history evidence.");
  return new Uint8Array(bytes);
}
function decode(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
const envelope = z.object({
  version: z.literal(1),
  from: z.iso.date(),
  through: z.iso.date(),
  status: z.enum(["complete", "partial"]),
  accountMapHash: digest.optional(),
  pages: z.array(z.string()).min(1).max(2),
});

// Older evidence did not retain the live account map. The indexed prefix must
// prove the exact protected transaction key and container for every account
// represented in the retained pages before we can continue that report.
export async function verifyLegacyPrefix(
  db: D1Database,
  capture: string,
  records: { id: string; accountId: string }[],
) {
  const rows = z
    .array(z.object({ id: digest, accountId: key }))
    .max(500)
    .parse(
      (
        await db
          .prepare(
            "SELECT transaction_key id, 'container:'||container_id accountId FROM investment_transaction_heads WHERE last_seen_capture_id=? LIMIT 501",
          )
          .bind(capture)
          .all()
      ).results,
    );
  const prior = new Map(rows.map((t) => [t.id, t.accountId]));
  const proven = new Set(rows.map((t) => t.accountId));
  if (
    !rows.length ||
    rows.length > records.length ||
    prior.size !== rows.length ||
    records.some(
      (t, index) =>
        !proven.has(t.accountId) ||
        (index < rows.length && prior.get(t.id) !== t.accountId),
    )
  )
    throw new Error("Unproven historical account mapping.");
}

async function replay(
  env: Env,
  job: BrokerageHistoryJob,
  row: z.infer<typeof receipt>,
  ref: z.infer<typeof reference>,
  repo: D1InvestmentHistoryRepository,
  scope: InvestmentHistoryScope,
  units: number,
) {
  if (ref.objectKey !== "investment-history/" + ref.id + ".json")
    throw new Error("Unbound page reference.");
  const original = PlaidInvestmentsHoldingsResponseSchema.parse(
    decode(
      await verified(env, row.holdingsKey, row.holdingsHash, row.holdingsBytes),
    ),
  );
  const report = envelope.parse(
    decode(await verified(env, ref.objectKey, ref.sha256, ref.byteSize)),
  );
  if (
    (await plaidInvestmentsSourceKey(env, original.item.item_id)) !==
      row.sourceKey ||
    original.item.institution_id !== row.institution
  )
    throw new Error("Wrong retained item.");
  const accounts = new Map(
    await Promise.all(
      original.accounts.map(
        async (a) =>
          [
            a.account_id,
            await plaidInvestmentsAccountKey(
              env,
              row.sourceKey,
              a.persistent_account_id ?? a.account_id,
            ),
          ] as const,
      ),
    ),
  );
  if (
    accounts.size !== original.accounts.length ||
    new Set(accounts.values()).size !== scope.accounts.length ||
    scope.accounts.some((a) => ![...accounts.values()].includes(a.key))
  )
    throw new Error("Account membership changed.");
  if (
    report.accountMapHash &&
    report.accountMapHash !== (await accountMapHash(accounts))
  )
    throw new Error("Changed raw account binding.");
  const securities = new Map(
    original.securities.map((s) => [s.security_id, s]),
  );
  const pages = report.pages.map((p) =>
    PlaidInvestmentTransactionsResponseSchema.parse(JSON.parse(p)),
  );
  const total = pages[0]!.total_investment_transactions;
  for (const [i, page] of pages.entries()) {
    if (
      page.item.item_id !== original.item.item_id ||
      page.item.institution_id !== row.institution ||
      page.total_investment_transactions !== total ||
      page.accounts.some((a) => !accounts.has(a.account_id)) ||
      page.investment_transactions.length !== Math.min(250, total - i * 250)
    )
      throw new Error("Unstable report.");
    for (const security of page.securities) {
      const prior = securities.get(security.security_id);
      if (
        prior &&
        plaidInvestmentSecurityIdentity(prior) !==
          plaidInvestmentSecurityIdentity(security)
      )
        throw new Error("Changed security identity.");
      securities.set(security.security_id, security);
    }
  }
  const tx = pages.flatMap((p) => p.investment_transactions);
  if (
    tx.length !== Math.min(total, 500) ||
    new Set(tx.map((t) => t.investment_transaction_id)).size !== tx.length ||
    tx.some(
      (t) =>
        t.date < report.from ||
        t.date > report.through ||
        !accounts.has(t.account_id),
    )
  )
    throw new Error("Incomplete retained report.");
  const { records, scope: resolved } = await scopedActivity(
    repo,
    {
      env,
      accessSubject: row.owner,
      connectionId: job.connectionId,
      importId: row.importId,
      holdings: original,
    },
    accounts,
    securities,
    tx,
  );
  if (
    resolved.householdId !== row.household ||
    resolved.accounts.length !== scope.accounts.length ||
    resolved.accounts.some(
      (a) => !scope.accounts.some((b) => a.id === b.id && a.key === b.key),
    )
  )
    throw new Error("Inactive evidence owner.");
  if (!report.accountMapHash) {
    const ids = new Set(
      scope.accounts.map(
        (a) =>
          InvestmentHistoryContextSchema.parse(JSON.parse(a.context!)).coverage
            .evidenceId,
      ),
    );
    const [capture] = ids;
    if (!capture || ids.size !== 1)
      throw new Error("Conflicting evidence contexts.");
    await verifyLegacyPrefix(env.DB, capture, records);
  }
  scope.positions = resolved.positions;
  const result = await repo.fitActivity(records, units);
  return {
    ...result,
    complete: result.processed === total,
    from: report.from,
    through: report.through,
  };
}

// Only the private operator queue can request an exact-revision continuation.
// Never refresh the provider clock, change a holding, or infer trades from lots.
export async function maintainBrokerageHistory(env: Env, raw: unknown) {
  const job = BrokerageHistoryJob.parse(raw);
  const at = new Date().toISOString(),
    day = at.slice(0, 10);
  const expires = new Date(Date.parse(job.requestedAt) + 300000).toISOString();
  if (
    env.ENVIRONMENT !== "preview" ||
    env.DEPLOYED_GIT_SHA !== job.gitSha ||
    Date.parse(job.requestedAt) > Date.parse(at) ||
    expires <= at
  )
    throw new Error("Stale maintenance command.");
  const repo = new D1InvestmentHistoryRepository(env.DB);
  const parent = job.parent;
  const row = receipt.parse(
    await env.DB.prepare(
      `SELECT p.household_id household,c.protected_source_key sourceKey,u.access_subject owner,v.institution_key institution,v.institution_label label,
 p.import_id importId,p.captured_at captured,p.provider_updated_at updated,p.evidence_json evidence,
 e.holdings_object_key holdingsKey,e.holdings_sha256 holdingsHash,e.holdings_byte_size holdingsBytes,
 (SELECT COUNT(*) FROM investment_history_positions WHERE capture_id=p.id) positions,
 (SELECT COALESCE(SUM(json_extract(lot_coverage_json,'$.lotCount')),0) FROM investment_history_positions WHERE capture_id=p.id) lots,
 (SELECT COUNT(*) FROM investment_tax_lots WHERE capture_id=p.id) lotPages
 FROM investment_history_captures p
 JOIN investment_connections c ON c.id=p.connection_id AND c.household_id=p.household_id AND c.adapter_type='plaid-investments'
 JOIN investment_connection_versions v ON v.id=(SELECT id FROM investment_connection_versions WHERE connection_id=c.id ORDER BY version DESC LIMIT 1) AND v.lifecycle_state='active' AND v.household_id=p.household_id
 JOIN households h ON h.id=c.household_id JOIN users u ON u.id=h.owner_user_id
 JOIN public_holding_inventory_evidence e ON e.import_id=p.import_id AND e.source_updated_at=p.provider_updated_at
 WHERE p.id=? AND p.connection_id=? AND p.id=(SELECT id FROM investment_history_captures WHERE connection_id=c.id ORDER BY captured_at DESC,id DESC LIMIT 1)
 AND NOT EXISTS(SELECT 1 FROM investment_history_positions x WHERE x.capture_id=p.id AND json_extract(x.lot_coverage_json,'$.lotPages') IS NULL)`,
    )
      .bind(parent, job.connectionId)
      .first(),
  );
  const accounts = z
    .array(contextRow)
    .min(1)
    .max(100)
    .parse(
      (
        await env.DB.prepare(
          `SELECT a.id,a.protected_account_key key,h.context_json context FROM investment_history_accounts h
 JOIN ownership_containers a ON a.id=h.container_id AND a.connection_id=? AND a.household_id=?
 WHERE h.capture_id=? LIMIT 101`,
        )
          .bind(job.connectionId, row.household, parent)
          .all()
      ).results,
    );
  const scope: InvestmentHistoryScope = {
    householdId: row.household,
    accounts,
    positions: [],
  };
  const contexts = accounts.map((a) => {
    const c = InvestmentHistoryContextSchema.parse(JSON.parse(a.context));
    if (
      c.accountId !== "container:" + a.id ||
      c.readContextId !== parent ||
      c.lastAttemptStatus !== "succeeded" ||
      !c.coverage.evidenceId ||
      !c.coverage.requestedFrom
    )
      throw new Error("Invalid parent context.");
    return c;
  });
  const id = "ops-" + at + "-" + job.messageId;
  if (id <= parent && parent.startsWith("ops-"))
    throw new Error("Stale history parent.");
  const source = job.source;
  const refs = z.array(z.unknown()).max(2).parse(JSON.parse(row.evidence));
  const ref = reference.parse(refs.at(-1));
  const clonedWrites = row.positions * 4 + row.lotPages * 3;
  const units = Math.min(
    250,
    Math.floor((6000 - 14 - accounts.length * 6 - clonedWrites) / 20),
  );
  const input: InvestmentHistoryCapture = {
    id,
    importId: row.importId,
    connectionId: job.connectionId,
    capturedAt: row.captured,
    providerUpdatedAt: row.updated,
    maintenance: {
      parent,
      day,
      clonedWrites,
      clonedLots: row.lots,
      owner: row.owner,
      expires,
    },
    evidence: [ref],
    positions: [],
    transactions: [],
    contexts: contexts.map((c) => ({ ...c, readContextId: id })),
  };
  if (source.kind === "retained_activity") {
    if (contexts.every((c) => c.coverage.status === "complete"))
      return "current";
    const result = await replay(env, job, row, ref, repo, scope, units);
    if (!result.changes.length && !result.complete) return "current";
    input.confirmations = result.confirmations;
    input.transactions = result.changes.map((t) => ({
      ...t,
      evidenceId: id,
      receivedAt: row.captured,
    }));
    for (const c of input.contexts) {
      if (
        c.coverage.requestedFrom !== result.from ||
        c.coverage.requestedThrough !== result.through
      )
        throw new Error("Wrong evidence window.");
      c.coverage = {
        ...c.coverage,
        evidenceId: id,
        status: result.complete ? "complete" : "partial",
        missingPeriods: result.complete
          ? []
          : [{ from: result.from, through: result.through }],
      };
    }
    input.evidence = [{ ...ref, source: source.kind, parent, appliedAt: at }];
  } else {
    const account = accounts.find(
      (a) => "container:" + a.id === source.accountId,
    );
    if (!account) throw new Error("Unknown CSV account.");
    const path = brokerageCsvKey(
      job.messageId,
      source.kind === "netbenefits_csv" || source.kind === "reviewed_basis",
    );
    const bytes = await verified(env, path, source.sha256);
    input.evidence.unshift({
      id,
      objectKey: path,
      byteSize: bytes.length,
      sha256: source.sha256,
      source: source.kind,
      parent,
      appliedAt: at,
    });
    if (source.kind !== "activity_csv") {
      const pos = await env.DB.prepare(
        `SELECT x.position_id id,x.snapshot_id snapshotId,x.container_id containerId,s.quantity_micros quantityMicros,o.protected_position_key key, s.ticker, s.cost_basis_minor basis, p.currency, COALESCE(json_extract(x.lot_coverage_json,'$.estimate.summary.asOf'),
    json_extract(original.lot_coverage_json,'$.estimate.summary.asOf')) previousEstimate,
 json_extract(x.lot_coverage_json,'$.plan.statementId') priorStatement,
 (SELECT container_kind FROM ownership_container_versions WHERE container_id=x.container_id ORDER BY version DESC LIMIT 1) accountKind
 FROM investment_history_positions x JOIN holding_position_snapshots s ON s.id=x.snapshot_id
 LEFT JOIN investment_history_positions original ON original.capture_id=json_extract(x.lot_coverage_json,'$.plan.statementId')
   AND original.position_id=x.position_id AND original.container_id=x.container_id
 JOIN holding_positions p ON p.id=x.position_id AND p.household_id=s.household_id
 JOIN holding_position_ownerships o ON o.position_id=x.position_id AND o.container_id=x.container_id
 WHERE x.capture_id=? AND x.position_id=? AND x.container_id=? AND x.snapshot_id=?
 AND json_extract(x.lot_coverage_json,'$.reason')='not_provided' AND json_extract(x.lot_coverage_json,'$.lotCount')=0
 AND s.quantity_micros>0 AND lower(trim(s.instrument_type))<>'cash'
 AND o.version=(SELECT MAX(version) FROM holding_position_ownerships WHERE position_id=x.position_id)`,
      )
        .bind(parent, source.positionId, account.id, source.snapshotId)
        .first();
      const {
        ticker,
        basis,
        currency,
        previousEstimate,
        priorStatement,
        accountKind,
        ...position
      } = z
        .object({
          id: key,
          snapshotId: key,
          containerId: key,
          quantityMicros: z.int().positive(),
          key,
          ticker: z.string().nullable(),
          basis: z.int().nullable(),
          currency: z.string(),
          previousEstimate: key.nullable(),
          priorStatement: key.nullable(),
          accountKind: key.nullable(),
        })
        .parse(pos);
      const reviewed =
        source.kind === "reviewed_basis" ? parseReviewedBasis(bytes) : null;
      if (
        reviewed &&
        (currency !== "USD" ||
          ticker !== reviewed.ticker ||
          basis !== null ||
          previousEstimate !== null ||
          priorStatement !== null ||
          reviewed.asOf > row.updated.slice(0, 10) ||
          reviewed.quantityMicros !== position.quantityMicros)
      )
        throw new Error("Conflicting reviewed basis.");
      const estimate =
        source.kind === "netbenefits_csv"
          ? parseNetBenefits(bytes, id, at)
          : null;
      if (
        estimate &&
        (!/\bfidelity\b/iu.test(row.label) ||
          accountKind !== "retirement" ||
          currency !== "USD" ||
          ticker !== estimate.summary.ticker ||
          basis !== null ||
          (previousEstimate !== null &&
            (!priorStatement || estimate.summary.asOf <= previousEstimate)) ||
          estimate.summary.asOf > row.updated.slice(0, 10) ||
          estimate.summary.quantityMicros !== position.quantityMicros)
      )
        throw new Error("Conflicting plan evidence.");
      const lots =
        estimate || reviewed
          ? []
          : parseBrokerageLots(bytes).map((lot, i) => ({
              ...lot,
              id: id + ":" + position.id + ":" + i,
              evidenceId: id,
              positionId: position.id,
              accountId: source.accountId,
            }));
      if (
        !estimate &&
        !reviewed &&
        lots.reduce((sum, l) => sum + BigInt(l.quantityMicros!), 0n) !==
          BigInt(position.quantityMicros)
      )
        throw new Error("Lot quantity mismatch.");
      scope.positions.push({
        ...position,
        priceAsOf: null,
        acceptedImportId: row.importId,
      });
      input.positions.push({
        ...position,
        lots,
        lotsAvailable: !estimate && !reviewed,
        ...(reviewed
          ? { reviewedBasis: { ...reviewed, evidenceId: id } }
          : estimate
            ? { estimate }
            : { retainedReportAt: at }),
      });
    } else {
      const { entries, robinhood } = parseBrokerageActivity(bytes);
      if (robinhood && !/robinhood/iu.test(row.label))
        throw new Error("Wrong CSV broker.");
      const start = contexts.find((c) => c.accountId === source.accountId)!
        .coverage.requestedFrom!;
      const before = entries.filter((e) => e.financial.postedOn < start);
      if (!before.length) return "covered";
      const candidates = await Promise.all(
        before.map(async ({ identity, financial }) => {
          const providerTransactionId =
            "csv:" + (await investmentHistoryHash(identity));
          const fields = {
            ...financial,
            providerTransactionId,
            accountId: source.accountId,
          };
          return {
            ...fields,
            id: await investmentHistoryHash([
              "brokerage-csv-v1",
              account.key,
              providerTransactionId,
            ]),
            evidenceId: id,
            receivedAt: at,
            fingerprint: await investmentHistoryHash(fields),
          };
        }),
      );
      const fitted = await repo.fitActivity(candidates, units, true);
      if (fitted.processed !== candidates.length)
        throw new Error("Split activity into smaller reports.");
      if (!fitted.changes.length) return "current";
      // Require complete, disjoint posting days. Exact replays returned above.
      // This also blocks mixed formats and provider data outside the window.
      const dates = new Set(fitted.changes.map((c) => c.postedOn));
      const existing = await env.DB.prepare(
        `SELECT DISTINCT r.value day FROM json_each(?) r
 WHERE EXISTS(SELECT 1 FROM investment_transaction_heads t INDEXED BY investment_transaction_page
 WHERE t.container_id=? AND t.posted_on=r.value) LIMIT 1`,
      )
        .bind(JSON.stringify([...dates]), account.id)
        .first();
      if (existing) throw new Error("Overlapping historical activity.");
      input.transactions = fitted.changes;
    }
  }
  await repo.record(scope, input);
  return "applied";
}

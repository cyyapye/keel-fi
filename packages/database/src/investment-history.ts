import { prepareStockReceipt } from "./stock-receipts";
import { z } from "zod";
import { planDecisions } from "./plan-refresh";
import {
  InvestmentHistoryContextSchema,
  NetBenefitsEstimate,
  InvestmentReconciliationSchema,
  InvestmentTaxLotSchema,
  InvestmentTaxLotsPageSchema,
  InvestmentTransactionSchema,
  InvestmentTransactionsPageSchema,
  reconcileInvestmentQuantity,
  type InvestmentHistoryContext,
  type InvestmentHistoryQuery,
  type InvestmentTaxLot,
  type InvestmentTransaction,
} from "@keel/domain/investment-history";

// One indexed row serves a page in either order. Earlier captures have one
// lot per row and no page marker. Their original ranks and cursors stay valid.
export const LOT_PAGE_SIZE = 50;
export const MAX_CAPTURE_LOTS = 10_000;
// Keep scope and fixed fields out of each packed record. A provider lot
// identifier may be null. The internal ID is stable across both index orders.
const packedLot = z.tuple([
  z.union([z.string(), z.int().nonnegative()]),
  InvestmentTaxLotSchema.shape.providerLotId,
  InvestmentTaxLotSchema.shape.acquiredAt,
  InvestmentTaxLotSchema.shape.quantityMicros,
  InvestmentTaxLotSchema.shape.sourceQuantityDecimal.nullable(),
  InvestmentTaxLotSchema.shape.quantityPrecision.nullable(),
  InvestmentTaxLotSchema.shape.purchasePriceMicros,
  InvestmentTaxLotSchema.shape.costBasisMinor,
  InvestmentTaxLotSchema.shape.basisPerUnitMicros,
  InvestmentTaxLotSchema.shape.positionType,
]);
const packedPage = z.array(packedLot).max(LOT_PAGE_SIZE);
function packLot(l: InvestmentTaxLot) {
  const prefix = l.evidenceId + ":" + l.positionId + ":";
  const suffix = l.id.slice(prefix.length);
  return [
    l.id.startsWith(prefix) && /^(0|[1-9][0-9]{0,4})$/.test(suffix)
      ? Number(suffix)
      : l.id,
    l.providerLotId,
    l.acquiredAt,
    l.quantityMicros,
    l.sourceQuantityDecimal ?? null,
    l.quantityPrecision ?? null,
    l.purchasePriceMicros,
    l.costBasisMinor,
    l.basisPerUnitMicros,
    l.positionType,
  ];
}
function unpackLot(
  value: z.infer<typeof packedLot>,
  context: InvestmentHistoryContext,
) {
  const [
    key,
    providerLotId,
    acquiredAt,
    quantityMicros,
    decimal,
    precision,
    purchasePriceMicros,
    costBasisMinor,
    basisPerUnitMicros,
    positionType,
  ] = value;
  const { positionId, accountId, readContextId: evidenceId } = context;
  if (!positionId || !evidenceId) throw new Error("Missing lot scope.");
  return InvestmentTaxLotSchema.parse({
    id:
      typeof key === "string" ? key : evidenceId + ":" + positionId + ":" + key,
    positionId,
    accountId,
    evidenceId,
    providerLotId,
    acquiredAt,
    quantityMicros,
    ...(decimal === null ? {} : { sourceQuantityDecimal: decimal }),
    ...(precision === null ? {} : { quantityPrecision: precision }),
    purchasePriceMicros,
    costBasisMinor,
    basisPerUnitMicros,
    positionType,
    acquisitionPrecision: "provider_supplied_unknown",
    currency: "USD",
    origin: "broker_reported",
  });
}
const pageStorage = z.object({
  lotPages: z
    .int()
    .nonnegative()
    .max(MAX_CAPTURE_LOTS / LOT_PAGE_SIZE)
    .optional(),
});
function pageCount(count: number) {
  return Math.ceil(count / LOT_PAGE_SIZE);
}
export function historyReservation(
  accounts: number,
  counts: number[],
  budget = 6000,
) {
  const fixed = 14 + accounts * 6 + counts.length * 4;
  let rows = Math.floor((budget - fixed) / 3);
  let available = MAX_CAPTURE_LOTS;
  const limits = counts.map((count) => {
    const n = Math.min(count, available, rows * LOT_PAGE_SIZE);
    rows -= pageCount(n);
    available -= n;
    return n;
  });
  return {
    limits,
    baseWriteCost: fixed + limits.reduce((n, k) => n + pageCount(k) * 3, 0),
  };
}
export class InvestmentHistoryReadError extends Error {
  constructor(
    public readonly status: 400 | 409,
    message: string,
  ) {
    super(message);
  }
}
export const investmentHistoryHash = async (value: unknown) =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(value)),
      ),
    ),
  ]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");

type AccountScope = { id: string; key: string; context: string | null };
type PositionScope = {
  id: string;
  containerId: string;
  key: string;
  snapshotId: string;
  quantityMicros: number | null;
  priceAsOf: string | null;
  acceptedImportId: string | null;
};
export type InvestmentHistoryScope = {
  householdId: string;
  accounts: AccountScope[];
  positions: PositionScope[];
};
type Confirmation = { container: string; key: string; observation: string };
export type InvestmentHistoryCapture = {
  remainingWriteBudget?: number;
  deliveryActivity?: (Pick<
    InvestmentTransaction,
    "id" | "positionId" | "accountId" | "postedOn" | "type"
  > & { fingerprint: string })[];
  confirmations?: Confirmation[];
  planActivity?: { singleFund: Set<string>; records: { accountId: string }[] };
  maintenance?: {
    parent: string;
    day: string;
    clonedWrites: number;
    clonedLots: number;
    owner: string;
    expires: string;
  };
  id: string;
  connectionId: string;
  importId: string;
  admissionRunId?: string;
  capturedAt: string;
  providerUpdatedAt: string;
  evidence: {
    id: string;
    sha256: string;
    byteSize: number;
    objectKey: string;
    lotReportSha256?: string;
    source?:
      | "retained_activity"
      | "activity_csv"
      | "lots_csv"
      | "netbenefits_csv"
      | "reviewed_basis";
    parent?: string;
    appliedAt?: string;
  }[];
  contexts: InvestmentHistoryContext[];
  positions: {
    id: string;
    containerId: string;
    snapshotId: string;
    quantityMicros: number | null;
    lots: InvestmentTaxLot[];
    lotsAvailable: boolean;
    estimate?: NetBenefitsEstimate;
    reviewedBasis?: {
      decision: "accept_investment_basis";
      ticker: string;
      asOf: string;
      quantityMicros: number;
      amountMinor: number;
      sourceLabel: string;
      evidenceId: string;
    };
    retainedReportAt?: string;
    lotsComplete?: boolean;
    lotsUnavailableReason?: "not_provided" | "invalid_evidence";
  }[];
  transactions: (Omit<InvestmentTransaction, "revision" | "previous"> & {
    fingerprint: string;
  })[];
};

const emptyCoverage = {
  status: "not_synced" as const,
  requestedFrom: null,
  requestedThrough: null,
  lastSuccessfulSyncAt: null,
  missingPeriods: [],
  scope: "provider_reported_window" as const,
};
function blankContext(
  accountId: string,
  positionId: string | null,
  snapshotId: string | null,
): InvestmentHistoryContext {
  return {
    readContextId: null,
    accountId: "container:" + accountId,
    positionId,
    capturedAt: null,
    providerUpdatedAt: null,
    quantityEffectiveOn: null,
    priceAsOf: null,
    holdingsSnapshotId: snapshotId,
    coverage: emptyCoverage,
    lastAttemptStatus: "not_synced",
  };
}
function safeSum(values: (number | null)[]) {
  if (values.some((v) => v === null)) return null;
  const value = Number(values.reduce<bigint>((sum, v) => sum + BigInt(v!), 0n));
  return z.number().int().safe().nonnegative().parse(value);
}
function lotCoverage(
  lots: InvestmentTaxLot[],
  quantity: number | null,
  available: boolean,
  complete: boolean,
  unavailableReason: "not_provided" | "invalid_evidence",
) {
  const covered = safeSum(lots.map((l) => l.quantityMicros));
  const allBasisKnown =
    available &&
    lots.length > 0 &&
    lots.every((l) => l.costBasisMinor !== null);
  return {
    status: !available
      ? ("unavailable" as const)
      : complete &&
          lots.every(
            (l) =>
              l.quantityPrecision !== "rounded_to_millionths" &&
              l.positionType === "LONG",
          ) &&
          covered !== null &&
          quantity !== null &&
          covered === quantity
        ? ("complete" as const)
        : ("partial" as const),
    reportedQuantityMicros: quantity,
    coveredQuantityMicros: available ? covered : null,
    knownBasisMinor:
      available && lots.some((l) => l.costBasisMinor !== null)
        ? safeSum(
            lots
              .filter((l) => l.costBasisMinor !== null)
              .map((l) => l.costBasisMinor),
          )
        : null,
    allBasisKnown,
    reason: !available
      ? unavailableReason
      : !complete
        ? "capture_limit"
        : lots.some((l) => l.positionType !== "LONG")
          ? "unsupported_lot_type"
          : covered !== quantity
            ? "quantity_mismatch"
            : !allBasisKnown
              ? "unknown_basis"
              : "none",
  };
}
const batches = <T>(items: T[], size = 100) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );

export class D1InvestmentHistoryRepository {
  constructor(private readonly db: D1Database) {}

  async admit(
    subject: string,
    connectionId: string,
    runId: string,
    at: string,
    bounds = { baseWriteCost: 14, maxTransactions: 250 },
  ) {
    z.object({
      baseWriteCost: z.number().int().min(14).max(6000),
      maxTransactions: z.number().int().min(0).max(250),
    }).parse(bounds);
    // Read the day and claim this run in one statement. Only two other
    // connections can still take a turn under the three-attempt ceiling.
    const result = await this.db
      .prepare(
        `INSERT INTO investment_history_admissions
          (run_id, household_id, connection_id, utc_day, admitted_at, reserved_writes, transaction_limit, extra_reserved_writes)
        WITH request AS (
          SELECT ? run_id, ? connection_id, ? utc_day, ? admitted_at,
            CAST(? AS INTEGER) base, CAST(? AS INTEGER) max_tx, ? subject
        ), today AS MATERIALIZED (
          SELECT a.connection_id, COALESCE(c.write_cost_bound, a.reserved_writes+COALESCE(a.extra_reserved_writes,0)) cost
          FROM investment_history_admissions a
          LEFT JOIN investment_history_captures c ON c.admission_run_id=a.run_id
          WHERE a.utc_day=(SELECT utc_day FROM request)
        ), active AS NOT MATERIALIZED (
          SELECT account.id account_id, account.household_id, link.connection_id
          FROM connector_accounts account INDEXED BY connector_accounts_investment_schedule_idx
          CROSS JOIN connector_investment_connection_versions link ON link.id=(
            SELECT id FROM connector_investment_connection_versions
            WHERE connector_account_id=account.id ORDER BY version DESC LIMIT 1
          )
          CROSS JOIN investment_connection_versions state ON state.id=(
            SELECT id FROM investment_connection_versions
            WHERE connection_id=link.connection_id ORDER BY version DESC LIMIT 1
          )
          WHERE account.connector_type='plaid-investments' AND account.status='active'
            AND account.provider_account_key IS NOT NULL
            AND link.household_id=account.household_id AND state.household_id=account.household_id
            AND state.lifecycle_state='active'
        ), waiting AS (
          SELECT DISTINCT connection_id FROM active
          WHERE connection_id<>(SELECT connection_id FROM request)
            AND connection_id NOT IN (SELECT connection_id FROM today)
          LIMIT 2
        ), pool AS (
          SELECT 12000-COALESCE(SUM(cost),0) remaining, 3-COUNT(*) slots,
            (SELECT COUNT(*) FROM waiting) peers FROM today
        ), share AS (
          SELECT request.*, MIN(6000, CAST(remaining/MIN(slots,1+peers) AS INTEGER)) allowance
          FROM request CROSS JOIN pool
          WHERE slots>0 AND (peers=0 OR connection_id NOT IN (SELECT connection_id FROM today))
        ), priced AS (
          SELECT share.*, MIN(max_tx, CAST((allowance-base)/20 AS INTEGER)) tx
          FROM share WHERE base<=allowance
        )
        SELECT p.run_id, r.household_id, p.connection_id, p.utc_day, p.admitted_at,
          MIN(4000,p.base+20*p.tx), p.tx, CASE WHEN p.base+20*p.tx>4000 THEN p.base+20*p.tx-4000 END
        FROM priced p
        JOIN connector_sync_runs r ON r.id=p.run_id
        JOIN connector_sync_investment_connections scope ON scope.sync_run_id=r.id
          AND scope.connection_id=p.connection_id AND scope.household_id=r.household_id
        JOIN active ON active.account_id=r.connector_account_id
          AND active.connection_id=p.connection_id AND active.household_id=r.household_id
        JOIN households h ON h.id=r.household_id JOIN users u ON u.id=h.owner_user_id
        WHERE u.access_subject=p.subject
          AND NOT EXISTS(SELECT 1 FROM investment_history_admissions WHERE run_id=p.run_id)
        RETURNING transaction_limit`,
      )
      .bind(
        runId,
        connectionId,
        at.slice(0, 10),
        at,
        bounds.baseWriteCost,
        bounds.maxTransactions,
        subject,
      )
      .first<{ transaction_limit: number }>();
    return result ? { transactionLimit: result.transaction_limit } : null;
  }

  async scope(
    subject: string,
    connectionId: string,
    importId: string,
    keys: { accountKey: string; positionKey: string }[],
    reportedAccountKeys: string[],
  ): Promise<InvestmentHistoryScope> {
    const identity = await this.db
      .prepare(
        `SELECT c.household_id id FROM investment_connections c
      JOIN households h ON h.id=c.household_id JOIN users u ON u.id=h.owner_user_id
      WHERE c.id=? AND u.access_subject=?`,
      )
      .bind(connectionId, subject)
      .first<{ id: string }>();
    if (!identity) throw new Error("Investment history household unavailable.");
    const householdId = identity.id;
    const results = await this.db.batch([
      this.db
        .prepare(
          `SELECT a.id,a.protected_account_key key,prior.context_json context FROM json_each(?) requested
        CROSS JOIN ownership_containers a
        LEFT JOIN investment_history_account_heads h ON h.container_id=a.id
        LEFT JOIN investment_history_accounts prior ON prior.capture_id=h.capture_id AND prior.container_id=a.id
        WHERE a.connection_id=? AND a.protected_account_key=requested.value AND a.household_id=?`,
        )
        .bind(JSON.stringify(reportedAccountKeys), connectionId, householdId),
      this.db
        .prepare(
          `SELECT p.id,o.container_id containerId,o.protected_position_key key,s.id snapshotId,
        s.quantity_micros quantityMicros,NULL priceAsOf,
        CASE WHEN r.id IS NOT NULL THEN ? ELSE NULL END acceptedImportId
        FROM json_each(?) requested
        CROSS JOIN ownership_containers a ON a.connection_id=? AND a.protected_account_key=json_extract(requested.value,'$.accountKey') AND a.household_id=?
        CROSS JOIN holding_position_ownerships o ON o.container_id=a.id AND o.protected_position_key=json_extract(requested.value,'$.positionKey') AND o.household_id=?
        CROSS JOIN holding_positions p ON p.id=o.position_id AND p.household_id=?
        CROSS JOIN holding_import_application_heads head ON head.position_id=p.id
        CROSS JOIN holding_position_snapshots s ON s.id=head.snapshot_id AND s.household_id=?
        CROSS JOIN holding_import_applications accepted ON accepted.id=head.application_id AND accepted.position_id=p.id
        LEFT JOIN holding_import_rows r ON r.id=accepted.import_row_id AND r.import_id=? AND r.position_fingerprint=o.protected_position_key
        WHERE NOT EXISTS(SELECT 1 FROM holding_position_ownerships newer WHERE newer.position_id=p.id AND newer.version>o.version)`,
        )
        .bind(
          importId,
          JSON.stringify(keys),
          connectionId,
          householdId,
          householdId,
          householdId,
          householdId,
          importId,
        ),
    ]);
    const accounts = z
      .array(
        z.object({
          id: z.string(),
          key: z.string(),
          context: z.string().nullable(),
        }),
      )
      .parse(results[0]!.results);
    const positions = z
      .array(
        z.object({
          id: z.string(),
          containerId: z.string(),
          key: z.string(),
          snapshotId: z.string(),
          quantityMicros: z.number().int().nullable(),
          priceAsOf: z.string().nullable(),
          acceptedImportId: z.string().nullable(),
        }),
      )
      .parse(results[1]!.results);
    return { householdId, accounts, positions };
  }

  // An unchanged row only needs a new last-seen pointer. Compare the exact
  // observation again inside the write batch, before using the smaller price.
  async fitActivity<
    T extends { id: string; accountId: string; fingerprint: string },
  >(rows: T[], units: number, csv = false) {
    if (
      rows.length > 500 ||
      !Number.isInteger(units) ||
      units < 0 ||
      units > 250
    )
      throw new Error("Invalid activity budget.");
    const confirmations: Confirmation[] = [];
    const changes: T[] = [];
    const wanted = rows.map((t) => ({
      container: t.accountId.replace(/^container:/u, ""),
      key: t.id,
    }));
    if (new Set(wanted.map((t) => t.key)).size !== rows.length)
      throw new Error("Repeated transaction key.");
    const prior = new Map<
      string,
      { observation: string; fingerprint: string }
    >();
    if (rows.length > units || csv) {
      for (const chunk of batches(wanted, 250)) {
        const result = await this.db
          .prepare(
            `SELECT h.transaction_key k,h.observation_id observation,o.fingerprint
          FROM json_each(?) j CROSS JOIN investment_transaction_heads h
          ON h.container_id=json_extract(j.value,'$.container') AND h.transaction_key=json_extract(j.value,'$.key')
          CROSS JOIN investment_transaction_observations o ON o.id=h.observation_id`,
          )
          .bind(JSON.stringify(chunk))
          .all<{ k: string; observation: string; fingerprint: string }>();
        for (const t of result.results) prior.set(t.k, t);
      }
    }
    let left = units * 20,
      processed = 0;
    for (const [i, row] of rows.entries()) {
      const old = prior.get(row.id);
      const same = old?.fingerprint === row.fingerprint;
      if (csv && old && !same) throw new Error("Conflicting CSV activity.");
      const cost = same ? (csv ? 0 : 4) : 20;
      if (cost > left) break;
      left -= cost;
      processed++;
      if (!same) changes.push(row);
      else if (!csv)
        confirmations.push({ ...wanted[i]!, observation: old.observation });
    }
    return { changes, confirmations, processed };
  }

  async record(scope: InvestmentHistoryScope, input: InvestmentHistoryCapture) {
    const confirmations = input.confirmations ?? [];
    const maintenance = input.maintenance;
    if (
      input.transactions.length + confirmations.length > 500 ||
      input.positions.length > 500 ||
      input.positions.reduce(
        (n, p) => n + p.lots.length,
        maintenance?.clonedLots ?? 0,
      ) > MAX_CAPTURE_LOTS ||
      input.contexts.length > 100
    )
      throw new Error(
        "Investment history capture exceeds its admitted workload.",
      );
    const allowed = new Set(scope.accounts.map((a) => a.id));
    const contexts = input.contexts.map((context) =>
      InvestmentHistoryContextSchema.parse(context),
    );
    // Close the interval between the final deadline check and D1 commit.
    // A reclaimed run cannot create the parent for the account head batch.

    // Stock receipts share the admitted envelope. Never shorten transaction
    // coverage, charge maintenance or request a second capture to settle one.
    const delivery = await prepareStockReceipt(
      this.db,
      scope.householdId,
      input,
    );
    const cost =
      (delivery ? 20 : 0) +
      14 +
      input.contexts.length * 6 +
      input.positions.length * 4 +
      input.positions.reduce((n, p) => n + pageCount(p.lots.length) * 3, 0) +
      input.transactions.length * 20 +
      confirmations.length * 4 +
      (maintenance?.clonedWrites ?? 0);
    if (
      confirmations.some((t) => !allowed.has(t.container)) ||
      (maintenance &&
        (!contexts.length ||
          input.admissionRunId ||
          cost > 6000 ||
          !input.id.startsWith("ops-" + maintenance.day + "T")))
    )
      throw new Error("Invalid history claim.");
    // A failed guard violates the non-null capture key and aborts this batch.
    // Check the exact heads before charging the smaller confirmation rate.
    const contextsByAccount = new Map(
      contexts.map((c) => [c.accountId.replace(/^container:/u, ""), c]),
    );
    const decisions = await planDecisions(
      this.db,
      scope.householdId,
      input,
      contextsByAccount,
    );
    const statement = this.db
      .prepare(
        `INSERT INTO investment_history_captures
      SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM json_each(?) d
        LEFT JOIN investment_history_account_heads h ON h.container_id=json_extract(d.value,'$.container')
        LEFT JOIN holding_import_application_heads current ON current.position_id=json_extract(d.value,'$.id')
        WHERE h.capture_id IS NOT json_extract(d.value,'$.parent') OR current.snapshot_id IS NOT json_extract(d.value,'$.snapshot')
        OR COALESCE((SELECT version FROM public_holding_source_versions WHERE household_id=?),0)
          IS NOT json_extract(d.value,'$.sourceVersion'))
      AND NOT EXISTS(SELECT 1 FROM json_each(?) j LEFT JOIN investment_transaction_heads h
        ON h.container_id=json_extract(j.value,'$.container') AND h.transaction_key=json_extract(j.value,'$.key')
        WHERE h.observation_id IS NOT json_extract(j.value,'$.observation'))
      AND (? IS NULL OR (date('now')=? AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<?
        AND (SELECT COUNT(*)<3 AND COALESCE(SUM(write_cost_bound),0)+?<=6000
          FROM investment_history_captures WHERE id>=? AND id<?)
        AND EXISTS(SELECT 1 FROM investment_history_captures p
          JOIN households hh ON hh.id=p.household_id JOIN users u ON u.id=hh.owner_user_id
          JOIN investment_connection_versions v ON v.id=(SELECT id FROM investment_connection_versions
            WHERE connection_id=p.connection_id ORDER BY version DESC LIMIT 1)
          WHERE p.id=? AND p.household_id=? AND p.connection_id=? AND p.import_id=?
          AND v.lifecycle_state='active' AND v.household_id=hh.id AND u.access_subject=?
          AND p.provider_updated_at=? AND p.captured_at=?
          AND p.id=(SELECT id FROM investment_history_captures WHERE connection_id=p.connection_id
            ORDER BY captured_at DESC,id DESC LIMIT 1)
          AND NOT EXISTS(SELECT 1 FROM investment_history_accounts a
            LEFT JOIN investment_history_account_heads h ON h.container_id=a.container_id
            WHERE a.capture_id=p.id AND h.capture_id IS NOT p.id)
          AND NOT EXISTS(SELECT 1 FROM investment_history_positions a
            LEFT JOIN holding_import_application_heads h ON h.position_id=a.position_id
            WHERE a.capture_id=p.id AND (h.snapshot_id IS NOT a.snapshot_id OR a.container_id IS NOT
              (SELECT o.container_id FROM holding_position_ownerships o WHERE o.position_id=a.position_id ORDER BY o.version DESC LIMIT 1)))))) THEN ? END,
        ?,?,?,?,?,?,'investment-history-v1',COALESCE((SELECT MAX(sequence) FROM investment_history_captures),0)+1,?,?
      WHERE ? IS NULL OR EXISTS (
        SELECT 1 FROM connector_sync_runs
        WHERE id = ? AND household_id = ? AND status = 'running'
      ) ON CONFLICT(id) DO NOTHING`,
      )
      .bind(
        JSON.stringify(
          input.positions
            .filter((p) => decisions.has(p.id))
            .map((p) => ({
              id: p.id,
              container: p.containerId,
              snapshot: p.snapshotId,
              parent: decisions.get(p.id)!.parent,
              sourceVersion: decisions.get(p.id)!.sourceVersion,
            })),
        ),
        scope.householdId,
        JSON.stringify(confirmations),
        maintenance?.parent ?? null,
        maintenance?.day ?? null,
        maintenance?.expires ?? null,
        cost,
        "ops-" + maintenance?.day + "T",
        "ops-" + maintenance?.day + "U",
        maintenance?.parent ?? null,
        scope.householdId,
        input.connectionId,
        input.importId,
        maintenance?.owner ?? null,
        input.providerUpdatedAt,
        input.capturedAt,
        input.id,
        scope.householdId,
        input.connectionId,
        input.importId,
        input.capturedAt,
        input.providerUpdatedAt,
        JSON.stringify(input.evidence),
        input.admissionRunId ?? null,
        cost,
        input.admissionRunId ?? null,
        input.admissionRunId ?? null,
        scope.householdId,
      );
    const statements = [statement];
    for (const context of contexts) {
      const account = context.accountId.replace(/^container:/u, "");
      if (!allowed.has(account) || context.readContextId !== input.id)
        throw new Error("History account scope mismatch.");
    }
    statements.push(
      this.db
        .prepare(
          `INSERT OR IGNORE INTO investment_history_accounts
      SELECT ?,json_extract(value,'$.accountId'),json_extract(value,'$.context') FROM json_each(?)`,
        )
        .bind(
          input.id,
          JSON.stringify(
            contexts.map((c) => ({
              accountId: c.accountId.replace(/^container:/u, ""),
              context: JSON.stringify(c),
            })),
          ),
        ),
    );
    const accepted = new Map(scope.positions.map((p) => [p.id, p]));

    const positions = input.positions.map((p) => {
      const owned = accepted.get(p.id);
      if (
        !allowed.has(p.containerId) ||
        !owned ||
        owned.containerId !== p.containerId ||
        owned.snapshotId !== p.snapshotId ||
        owned.acceptedImportId !== input.importId
      )
        throw new Error("History position is not accepted in this report.");
      const context = InvestmentHistoryContextSchema.parse({
        ...contextsByAccount.get(p.containerId),
        positionId: p.id,
        holdingsSnapshotId: p.snapshotId,
      });
      const previous = scope.accounts.find(
        (a) => a.id === p.containerId,
      )?.context;
      const opening = previous
        ? InvestmentHistoryContextSchema.parse(JSON.parse(previous))
        : null;
      const reconciliation = reconcileInvestmentQuantity({
        context,
        openingSnapshotId: opening?.holdingsSnapshotId ?? null,
        openingOn: null,
        openingQuantityMicros: null,
        closingOn: null,
        closingQuantityMicros: p.quantityMicros,
        quantityDateBasis: "unknown",
        transactions: [],
      });
      if (context.coverage.status === "complete") {
        reconciliation.status = "insufficient_timing";
        reconciliation.reason =
          "Transactions and holdings are recorded separately. The broker does not supply a comparable quantity-effective date, so inclusion is not established.";
      }
      const lots = p.lots.map((l) => InvestmentTaxLotSchema.parse(l));
      if (
        lots.some(
          (l) =>
            l.positionId !== p.id ||
            l.accountId !== "container:" + p.containerId ||
            l.evidenceId !== input.id,
        )
      )
        throw new Error("Lot scope mismatch.");
      if (
        p.reviewedBasis &&
        (!maintenance ||
          p.estimate ||
          lots.length ||
          p.lotsAvailable ||
          input.evidence[0]?.source !== "reviewed_basis" ||
          p.reviewedBasis.evidenceId !== input.id ||
          p.reviewedBasis.quantityMicros !== p.quantityMicros)
      )
        throw new Error("Invalid reviewed basis scope.");
      const estimate = p.estimate && NetBenefitsEstimate.parse(p.estimate);
      if (
        estimate &&
        (!maintenance ||
          estimate.refresh ||
          lots.length ||
          p.lotsAvailable ||
          estimate.summary.evidenceId !== input.id ||
          estimate.summary.quantityMicros !== p.quantityMicros ||
          input.evidence[0]?.source !== "netbenefits_csv")
      )
        throw new Error("Invalid estimate scope.");
      return {
        ...p,
        estimate,
        decision: decisions.get(p.id),
        retainFromAccount:
          !maintenance &&
          !p.lotsAvailable &&
          !lots.length &&
          (p.lotsUnavailableReason ?? "not_provided") === "not_provided"
            ? p.containerId
            : null,
        lots,
        reconciliation,
        coverage: lotCoverage(
          lots,
          p.quantityMicros,
          p.lotsAvailable,
          p.lotsComplete ?? true,
          p.lotsUnavailableReason ?? "not_provided",
        ),
      };
    });
    // Resolve the actual predecessor before advancing the account heads in
    // this batch. A maintenance report can land after scope() and before PUT.
    statements.push(
      this.db
        .prepare(
          `INSERT OR IGNORE INTO investment_history_positions
      SELECT ?,json_extract(value,'$.id'),json_extract(value,'$.containerId'),json_extract(value,'$.snapshotId'),
        json_extract(value,'$.reconciliation'),
        CASE WHEN json_extract(value,'$.decided') THEN json_extract(value,'$.coverage')
          WHEN json_type(old.lot_coverage_json,'$.reviewedBasis')='object' AND json_type(value,'$.coverage') IS NOT NULL
          THEN json_set(json_extract(value,'$.coverage'),'$.reviewedBasis',json_extract(old.lot_coverage_json,'$.reviewedBasis'))
          WHEN json_type(old.lot_coverage_json,'$.estimate')='object'
            AND json_type(old.lot_coverage_json,'$.estimate.refresh') IS NULL
          THEN json_set(json_extract(value,'$.coverage'),'$.estimate',json_extract(old.lot_coverage_json,'$.estimate'))
          ELSE json_extract(value,'$.coverage') END
        FROM json_each(?) LEFT JOIN investment_history_account_heads prior
          ON prior.container_id=json_extract(value,'$.retainFromAccount')
        LEFT JOIN investment_history_positions old
          ON old.capture_id=prior.capture_id AND old.position_id=json_extract(value,'$.id')
          AND old.container_id=json_extract(value,'$.containerId') AND old.snapshot_id=json_extract(value,'$.snapshotId')`,
        )
        .bind(
          input.id,
          JSON.stringify(
            positions.map((p) => ({
              id: p.id,
              containerId: p.containerId,
              snapshotId: p.snapshotId,
              retainFromAccount: p.retainFromAccount,
              decided: Boolean(p.decision),
              reconciliation: JSON.stringify({
                ...p.reconciliation,
                context: undefined,
              }),
              coverage: JSON.stringify({
                ...p.coverage,
                lotsCapture: p.lots.length ? input.id : undefined,
                lotsAsOf: p.lots.length ? input.providerUpdatedAt : undefined,
                estimate: p.decision?.estimate ?? p.estimate,
                estimateStatus: p.decision?.estimateStatus,
                reviewedBasis: p.reviewedBasis,
                plan: p.decision?.plan,
                retainedReportAt: p.retainedReportAt,
                lotPages: pageCount(p.lots.length),
                lotCount: p.lots.length,
                allDatesKnown:
                  p.lots.length > 0 &&
                  p.lots.every((l) => l.acquiredAt !== null),
              }),
            })),
          ),
        ),
    );
    statements.push(
      this.db
        .prepare(
          `INSERT INTO investment_history_account_heads
      SELECT json_extract(value,'$.accountId'),? FROM json_each(?) WHERE 1
      ON CONFLICT(container_id) DO UPDATE SET capture_id=excluded.capture_id
      WHERE (SELECT provider_updated_at FROM investment_history_captures WHERE id=excluded.capture_id)>=
        (SELECT provider_updated_at FROM investment_history_captures WHERE id=investment_history_account_heads.capture_id)
      AND (SELECT sequence FROM investment_history_captures WHERE id=excluded.capture_id)>
        (SELECT sequence FROM investment_history_captures WHERE id=investment_history_account_heads.capture_id)`,
        )
        .bind(
          input.id,
          JSON.stringify(
            contexts.map((c) => ({
              accountId: c.accountId.replace(/^container:/u, ""),
            })),
          ),
        ),
    );

    const lots = positions.flatMap((p) => {
      const oldest = [...p.lots].sort(
        (a, b) =>
          (a.acquiredAt ? Date.parse(a.acquiredAt) : Number.MAX_SAFE_INTEGER) -
            (b.acquiredAt
              ? Date.parse(b.acquiredAt)
              : Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id),
      );
      const byBasis = [...p.lots].sort((a, b) => {
        if (a.costBasisMinor === null || !a.quantityMicros)
          return b.costBasisMinor === null || !b.quantityMicros
            ? a.id.localeCompare(b.id)
            : 1;
        if (b.costBasisMinor === null || !b.quantityMicros) return -1;
        const diff =
          BigInt(b.costBasisMinor) * BigInt(a.quantityMicros) -
          BigInt(a.costBasisMinor) * BigInt(b.quantityMicros);
        return diff < 0n ? -1 : diff > 0n ? 1 : a.id.localeCompare(b.id);
      });
      return batches(byBasis, LOT_PAGE_SIZE).map((basis, rank) => ({
        positionId: p.id,
        rank,
        oldest: rank,
        record: JSON.stringify({
          basis: basis.map(packLot),
          oldest: oldest
            .slice(rank * LOT_PAGE_SIZE, (rank + 1) * LOT_PAGE_SIZE)
            .map(packLot),
        }),
      }));
    });
    for (const chunk of batches(lots, 8))
      statements.push(
        this.db
          .prepare(
            `INSERT OR IGNORE INTO investment_tax_lots
      SELECT ?,json_extract(value,'$.positionId'),json_extract(value,'$.rank'),json_extract(value,'$.oldest'),json_extract(value,'$.record') FROM json_each(?)`,
          )
          .bind(input.id, JSON.stringify(chunk)),
      );

    if (maintenance) {
      const omit = input.positions[0]?.id ?? "";
      if (input.positions.length > 1)
        throw new Error("One lot report per maintenance operation.");
      const complete = contexts.every((c) => c.coverage.status === "complete");
      statements.push(
        this.db
          .prepare(
            `INSERT INTO investment_history_positions
          SELECT ?,position_id,container_id,snapshot_id,
          CASE WHEN ? THEN json_set(reconciliation_json,'$.status','insufficient_timing','$.reason',
          'The broker does not supply a comparable quantity-effective date, so inclusion is not established.')
          ELSE reconciliation_json END, lot_coverage_json
          FROM investment_history_positions WHERE capture_id=? AND position_id<>?`,
          )
          .bind(input.id, complete ? 1 : 0, maintenance.parent, omit),
        this.db
          .prepare(
            `INSERT INTO investment_tax_lots
          SELECT ?,position_id,basis_rank,acquisition_rank,record_json
          FROM investment_tax_lots WHERE capture_id=? AND position_id<>?`,
          )
          .bind(input.id, maintenance.parent, omit),
      );
    }
    for (const group of batches(confirmations, 200)) {
      statements.push(
        this.db
          .prepare(
            `UPDATE investment_transaction_heads AS t
        SET last_seen_capture_id=? FROM json_each(?) j
        WHERE t.container_id=json_extract(j.value,'$.container') AND t.transaction_key=json_extract(j.value,'$.key')
        AND t.observation_id=json_extract(j.value,'$.observation')
        AND EXISTS(SELECT 1 FROM investment_history_account_heads a WHERE a.container_id=t.container_id AND a.capture_id=?)`,
          )
          .bind(input.id, JSON.stringify(group), input.id),
      );
    }
    for (const chunk of batches(input.transactions)) {
      const records = chunk.map((t) => {
        const account = t.accountId.replace(/^container:/u, "");
        if (
          !allowed.has(account) ||
          t.evidenceId !== input.id ||
          (t.positionId &&
            !scope.positions.some(
              (p) => p.id === t.positionId && p.containerId === account,
            ))
        )
          throw new Error("Transaction scope mismatch.");
        const base = InvestmentTransactionSchema.omit({
          revision: true,
          previous: true,
        }).parse(t);
        return {
          key: t.id,
          container: account,
          id: input.id + ":" + t.id,
          fingerprint: t.fingerprint,
          positionId: t.positionId,
          date: t.postedOn,
          type: t.type,
          record: JSON.stringify(base),
        };
      });
      const json = JSON.stringify(records);
      statements.push(
        this.db
          .prepare(
            `INSERT OR IGNORE INTO investment_transaction_observations
        SELECT json_extract(j.value,'$.id'),?,json_extract(j.value,'$.container'),json_extract(j.value,'$.key'),json_extract(j.value,'$.fingerprint'),
          json_set(json_extract(j.value,'$.record'),'$.revision',COALESCE(json_extract(old.record_json,'$.revision'),0)+1,
            '$.previous',CASE WHEN old.id IS NULL THEN json('null') ELSE json_object('evidenceId',json_extract(old.record_json,'$.evidenceId'),
              'quantityMicros',json_extract(old.record_json,'$.quantityMicros'),'cashDeltaMinor',json_extract(old.record_json,'$.cashDeltaMinor'),'postedOn',json_extract(old.record_json,'$.postedOn')) END)
        FROM json_each(?) j
        JOIN investment_history_account_heads current ON current.container_id=json_extract(j.value,'$.container') AND current.capture_id=?
        LEFT JOIN investment_transaction_heads head ON head.container_id=json_extract(j.value,'$.container') AND head.transaction_key=json_extract(j.value,'$.key')
        LEFT JOIN investment_transaction_observations old ON old.id=head.observation_id
        WHERE old.fingerprint IS NULL OR old.fingerprint<>json_extract(j.value,'$.fingerprint')`,
          )
          .bind(input.id, json, input.id),
      );
      statements.push(
        this.db
          .prepare(
            `INSERT INTO investment_transaction_heads
        SELECT json_extract(j.value,'$.container'),json_extract(j.value,'$.key'),COALESCE(o.id,prior.observation_id),json_extract(j.value,'$.positionId'),json_extract(j.value,'$.date'),json_extract(j.value,'$.type'),current.capture_id
        FROM json_each(?) j
        JOIN investment_history_account_heads current ON current.container_id=json_extract(j.value,'$.container') AND current.capture_id=?
        LEFT JOIN investment_transaction_observations o ON o.id=json_extract(j.value,'$.id')
        LEFT JOIN investment_transaction_heads prior ON prior.container_id=current.container_id AND prior.transaction_key=json_extract(j.value,'$.key')
        WHERE COALESCE(o.id,prior.observation_id) IS NOT NULL
        ON CONFLICT(container_id,transaction_key) DO UPDATE SET observation_id=excluded.observation_id,
          position_id=excluded.position_id,posted_on=excluded.posted_on,transaction_type=excluded.transaction_type,last_seen_capture_id=excluded.last_seen_capture_id
        WHERE investment_transaction_heads.observation_id<>excluded.observation_id OR investment_transaction_heads.last_seen_capture_id<>excluded.last_seen_capture_id`,
          )
          .bind(json, input.id),
      );
    }
    if (delivery) statements.push(delivery);
    await this.db.batch(statements);
  }

  private scopeQuery(position: boolean) {
    return this.db.prepare(
      position
        ? `SELECT a.id containerId,p.id positionId,head.snapshot_id snapshotId,
      current.capture_id captureId,history.context_json context,detail.reconciliation_json reconciliation,detail.lot_coverage_json lots,detail.snapshot_id historySnapshotId
      FROM holding_positions p JOIN public_holding_security_heads security ON security.position_id=p.id AND security.household_id=p.household_id
      JOIN ownership_containers a ON a.id=security.container_id AND a.household_id=p.household_id
      LEFT JOIN holding_import_application_heads head ON head.position_id=p.id
      LEFT JOIN investment_history_account_heads current ON current.container_id=a.id
      LEFT JOIN investment_history_accounts history ON history.capture_id=current.capture_id AND history.container_id=a.id
      LEFT JOIN investment_history_positions detail ON detail.capture_id=current.capture_id AND detail.position_id=p.id
      WHERE p.household_id=? AND p.id=?`
        : `SELECT a.id containerId,NULL positionId,NULL snapshotId,current.capture_id captureId,
      history.context_json context,NULL reconciliation,NULL lots,NULL historySnapshotId FROM ownership_containers a
      LEFT JOIN investment_history_account_heads current ON current.container_id=a.id
      LEFT JOIN investment_history_accounts history ON history.capture_id=current.capture_id AND history.container_id=a.id
      WHERE a.household_id=? AND a.id=?`,
    );
  }
  private async readScope(household: string, q: InvestmentHistoryQuery) {
    const row = await this.scopeQuery(Boolean(q.positionId))
      .bind(household, q.positionId ?? q.accountId!.replace(/^container:/u, ""))
      .first<{
        containerId: string;
        positionId: string | null;
        snapshotId: string | null;
        captureId: string | null;
        context: string | null;
        reconciliation: string | null;
        lots: string | null;
        historySnapshotId: string | null;
      }>();
    if (!row) return null;
    if (q.readContextId && q.readContextId !== row.captureId)
      throw new InvestmentHistoryReadError(
        409,
        "History changed. Restart the read with a new readContextId.",
      );
    const context = InvestmentHistoryContextSchema.parse(
      row.context
        ? {
            ...JSON.parse(row.context),
            positionId: row.positionId,
            holdingsSnapshotId: row.snapshotId,
          }
        : blankContext(row.containerId, row.positionId, row.snapshotId),
    );
    return { ...row, context };
  }
  private cursor(
    q: InvestmentHistoryQuery,
    context: InvestmentHistoryContext,
    kind: string,
  ) {
    const binding = [
      kind,
      context.accountId,
      context.positionId,
      context.readContextId,
      q.from ?? null,
      q.through ?? null,
      q.type ?? null,
      q.sort ?? null,
    ];
    let key: unknown = null;
    if (q.after) {
      try {
        const value = z
          .tuple([z.array(z.unknown()), z.unknown()])
          .parse(JSON.parse(decodeURIComponent(q.after)));
        if (JSON.stringify(value[0]) !== JSON.stringify(binding))
          throw new Error();
        key = value[1];
      } catch {
        throw new InvestmentHistoryReadError(
          400,
          "The cursor does not match this history request.",
        );
      }
    }
    return {
      key,
      encode: (next: unknown) =>
        encodeURIComponent(JSON.stringify([binding, next])),
    };
  }
  async reconciliation(household: string, q: InvestmentHistoryQuery) {
    const scope = await this.readScope(household, q);
    if (!scope) return null;
    if (scope.reconciliation && scope.historySnapshotId === scope.snapshotId)
      return InvestmentReconciliationSchema.parse({
        ...JSON.parse(scope.reconciliation),
        context: scope.context,
      });
    return InvestmentReconciliationSchema.parse({
      context: scope.context,
      status: scope.captureId ? "insufficient_coverage" : "not_synced",
      reason: scope.captureId
        ? "This accepted holding has no matching history projection. Its value remains unchanged."
        : "Investment history has not been captured for this account.",
      openingSnapshotId: null,
      closingSnapshotId: scope.snapshotId,
      openingQuantityMicros: null,
      activityQuantityMicros: null,
      expectedQuantityMicros: null,
      reportedQuantityMicros: null,
      unexplainedQuantityMicros: null,
      cashStatus: "not_established",
      basisStatus: "broker_reported_not_reconstructed",
    });
  }
  private transactionPageQuery(
    position: boolean,
    type: boolean,
    from: boolean,
    through: boolean,
    after: boolean,
  ) {
    return this.db
      .prepare(`SELECT o.record_json,t.last_seen_capture_id FROM investment_transaction_heads t
      JOIN investment_transaction_observations o ON o.id=t.observation_id
      WHERE t.container_id=?${position ? " AND t.position_id=?" : ""}${type ? " AND t.transaction_type=?" : ""}${from ? " AND t.posted_on>=?" : ""}${through ? " AND t.posted_on<=?" : ""}${after ? " AND (t.posted_on,t.transaction_key)<(?,?)" : ""}
      ORDER BY t.posted_on DESC,t.transaction_key DESC LIMIT 51`);
  }
  private lotPageQuery(oldest: boolean, packed: boolean) {
    if (packed)
      return this.db.prepare(
        `SELECT json_extract(record_json,'$.${oldest ? "oldest" : "basis"}') record_json,basis_rank rank FROM investment_tax_lots WHERE capture_id=? AND position_id=? AND basis_rank>? ORDER BY basis_rank LIMIT ?`,
      );
    return this.db.prepare(
      `SELECT record_json,${oldest ? "acquisition_rank" : "basis_rank"} rank FROM investment_tax_lots WHERE capture_id=? AND position_id=? AND ${oldest ? "acquisition_rank" : "basis_rank"}>? ORDER BY ${oldest ? "acquisition_rank" : "basis_rank"} LIMIT ?`,
    );
  }
  async transactions(household: string, q: InvestmentHistoryQuery) {
    const scope = await this.readScope(household, q);
    if (!scope) return null;
    const cursor = this.cursor(q, scope.context, "transactions");
    const key =
      cursor.key === null
        ? null
        : z.tuple([z.iso.date(), z.string()]).safeParse(cursor.key);
    if (key && !key.success)
      throw new InvestmentHistoryReadError(400, "Invalid transaction cursor.");
    const bindings: (string | number | null)[] = [scope.containerId];
    if (q.positionId) {
      bindings.push(q.positionId);
    }
    if (q.type) {
      bindings.push(q.type);
    }
    if (q.from) {
      bindings.push(q.from);
    }
    if (q.through) {
      bindings.push(q.through);
    }
    if (key && key.success) {
      bindings.push(...key.data);
    }
    const [head, rows] = await this.db.batch<Record<string, unknown>>([
      this.db
        .prepare(
          "SELECT capture_id FROM investment_history_account_heads WHERE container_id=?",
        )
        .bind(scope.containerId),
      this.transactionPageQuery(
        Boolean(q.positionId),
        Boolean(q.type),
        Boolean(q.from),
        Boolean(q.through),
        Boolean(key),
      ).bind(...bindings),
    ]);
    if ((head!.results[0]?.capture_id ?? null) !== scope.captureId)
      throw new InvestmentHistoryReadError(
        409,
        "History changed. Restart the read.",
      );
    const items = rows!.results.map((r) => {
      const record = InvestmentTransactionSchema.parse(
        JSON.parse(z.string().parse(r.record_json)),
      );
      const coverage = scope.context.coverage;
      return InvestmentTransactionSchema.parse({
        ...record,
        lastSeenEvidenceId: r.last_seen_capture_id,
        presence:
          r.last_seen_capture_id === (coverage.evidenceId ?? scope.captureId)
            ? "reported"
            : coverage.status === "complete" &&
                coverage.requestedFrom &&
                coverage.requestedThrough &&
                record.postedOn >= coverage.requestedFrom &&
                record.postedOn <= coverage.requestedThrough
              ? "not_in_latest_complete_report"
              : "not_checked",
      });
    });
    return InvestmentTransactionsPageSchema.parse({
      context: scope.context,
      items: items.slice(0, 50),
      nextAfter:
        items.length > 50
          ? cursor.encode([items[49]!.postedOn, items[49]!.id])
          : null,
    });
  }
  async taxLots(household: string, q: InvestmentHistoryQuery) {
    return this.readLots(household, q, false);
  }
  async lotsForPreview(
    household: string,
    q: Pick<InvestmentHistoryQuery, "positionId" | "readContextId" | "sort">,
  ) {
    return this.readLots(household, q, true);
  }
  private async readLots(
    household: string,
    q: InvestmentHistoryQuery,
    all: boolean,
  ) {
    const scope = await this.readScope(household, q);
    if (!scope) return null;
    if (!scope.positionId)
      throw new InvestmentHistoryReadError(
        400,
        "Tax lots require a positionId.",
      );
    const metadata: unknown = scope.lots ? JSON.parse(scope.lots) : {};
    const pages = pageStorage.parse(metadata).lotPages;
    const cursor = this.cursor(q, scope.context, "lots");
    const parsed = z.number().int().nonnegative().safe().safeParse(cursor.key);
    if (cursor.key !== null && !parsed.success)
      throw new InvestmentHistoryReadError(400, "Invalid tax-lot cursor.");
    const [head, rows] = await this.db.batch<Record<string, unknown>>([
      this.db
        .prepare(
          "SELECT capture_id FROM investment_history_account_heads WHERE container_id=?",
        )
        .bind(scope.containerId),
      this.lotPageQuery(q.sort === "oldest", pages !== undefined).bind(
        scope.captureId,
        scope.positionId,
        cursor.key === null ? -1 : parsed.data!,
        pages === undefined
          ? all
            ? 501
            : 51
          : all
            ? MAX_CAPTURE_LOTS / LOT_PAGE_SIZE
            : 1,
      ),
    ]);
    if ((head!.results[0]?.capture_id ?? null) !== scope.captureId)
      throw new InvestmentHistoryReadError(
        409,
        "History changed. Restart the read.",
      );
    const matching = scope.historySnapshotId === scope.snapshotId;
    const records = matching ? rows!.results : [];
    const items = records.slice(0, all ? undefined : 50).flatMap((row) => {
      const value: unknown = JSON.parse(z.string().parse(row.record_json));
      return pages === undefined
        ? [InvestmentTaxLotSchema.parse(value)]
        : packedPage.parse(value).map((l) => unpackLot(l, scope.context));
    });
    const rank = records.at(-1)?.rank;
    const more =
      pages === undefined
        ? records.length > 50
        : typeof rank === "number" && rank + 1 < pages;
    const estimate =
      !all && matching && scope.lots
        ? InvestmentTaxLotsPageSchema.pick({ estimate: true }).parse(metadata)
            .estimate
        : undefined;
    const page = {
      context: scope.context,
      ...(estimate ? { estimate } : {}),
      coverage:
        scope.lots && matching
          ? InvestmentTaxLotsPageSchema.shape.coverage.parse(metadata)
          : {
              status: "not_synced" as const,
              reportedQuantityMicros: null,
              coveredQuantityMicros: null,
              knownBasisMinor: null,
              allBasisKnown: false,
            },
      items,
      nextAfter:
        !all && more
          ? cursor.encode(pages === undefined ? records[49]!.rank : rank)
          : null,
    };
    return all ? page : InvestmentTaxLotsPageSchema.parse(page);
  }
}

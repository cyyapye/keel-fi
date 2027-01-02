import { z } from "zod";
import {
  normalizePlaidInvestmentTransaction,
  normalizePlaidTaxLot,
  plaidInvestmentAccountPresentation,
  quantityPrecision,
  PlaidInvestmentsHoldingsResponseSchema,
  plaidInvestmentSecurityIdentity,
  type PlaidInvestmentsHoldingsResponse,
  type PlaidInvestmentTransactionsResponse,
} from "@keel/connectors";
import {
  D1InvestmentHistoryRepository,
  historyReservation,
  investmentHistoryHash,
  type InvestmentHistoryCapture,
} from "@keel/database";
import {
  InvestmentHistoryContextSchema,
  type InvestmentHistoryContext,
  type InvestmentTaxLot,
} from "@keel/domain/investment-history";
import {
  type PlaidInvestmentsClient,
  certifyInventoryStatus,
} from "./plaid-investments-sync";
import {
  plaidInvestmentsAccountKey,
  plaidInvestmentsPositionKey,
} from "./investment-identity";
import type { Env } from "./types";

/** Completes one already-admitted holdings sync. No new timer, queue or retry owner. */
export async function capturePlaidInvestmentHistory(input: {
  leaseExpired?: () => boolean;
  env: Env;
  client: PlaidInvestmentsClient;
  accessSubject: string;
  connectionId: string;
  runId: string;
  sourceKey: string;
  institutionKey: string;
  itemId: string;
  accessToken: string;
  importId: string;
  holdings: PlaidInvestmentsHoldingsResponse;
  institutionLabel: string;
  reusedImport: boolean;
  capturedAt: string;
  providerUpdatedAt: string;
}) {
  if (!input.client.getInvestmentTransactions) return;
  const repository = new D1InvestmentHistoryRepository(input.env.DB);
  const initial = historyReservation(
    input.holdings.accounts.length,
    input.holdings.holdings.map((h) =>
      Array.isArray(h.tax_lots) ? h.tax_lots.length : 0,
    ),
  );
  const admission = await repository.admit(
    input.accessSubject,
    input.connectionId,
    input.runId,
    input.capturedAt,
    { baseWriteCost: initial.baseWriteCost, maxTransactions: 250 },
  );
  if (!admission) return;
  // Reuse the transaction allowance for a verified original only after
  // admission. A newer observation or a supplied lot report always wins.
  const { holdings } = input.holdings;
  const replay =
    input.reusedImport &&
    holdings.length &&
    holdings.every(
      (h) =>
        h.tax_lots == null || (Array.isArray(h.tax_lots) && !h.tax_lots.length),
    )
      ? await retainedLots(input).catch(() => null)
      : null;
  const budget = initial.baseWriteCost + admission.transactionLimit * 20;
  const plan = replay
    ? historyReservation(
        input.holdings.accounts.length,
        replay.lots.map((l) => l.length),
        budget,
      )
    : initial;
  const transactionLimit = Math.floor((budget - plan.baseWriteCost) / 20);
  const through = input.capturedAt.slice(0, 10);
  const start = new Date(input.capturedAt);
  start.setUTCFullYear(start.getUTCFullYear() - 2);
  const from = start.toISOString().slice(0, 10);
  const accounts = new Map(
    await Promise.all(
      input.holdings.accounts.map(
        async (a) =>
          [
            a.account_id,
            await plaidInvestmentsAccountKey(
              input.env,
              input.sourceKey,
              a.persistent_account_id ?? a.account_id,
            ),
          ] as const,
      ),
    ),
  );
  let securities = new Map(
    input.holdings.securities.map((s) => [s.security_id, s]),
  );
  let transactions: PlaidInvestmentTransactionsResponse["investment_transactions"] =
    [];
  const pages: string[] = [];
  let status: "complete" | "partial" | "failed" = "failed";
  try {
    let total: number | null = null;
    const seen = new Set<string>();
    for (let page = 0; page < 2; page++) {
      if (input.leaseExpired?.()) return;
      const response = await input.client.getInvestmentTransactions(
        input.accessToken,
        { from, through, offset: page * 250, count: 250 },
      );
      const value = response.parsed;
      if (
        value.item.item_id !== input.itemId ||
        value.item.institution_id !== input.institutionKey ||
        value.accounts.some((a) => !accounts.has(a.account_id)) ||
        (total !== null && total !== value.total_investment_transactions)
      )
        throw new Error("Unstable investment transaction scope.");
      total = value.total_investment_transactions;
      for (const row of value.investment_transactions) {
        if (
          !accounts.has(row.account_id) ||
          seen.has(row.investment_transaction_id) ||
          row.date < from ||
          row.date > through
        )
          throw new Error("Invalid or duplicate investment activity.");
        normalizePlaidInvestmentTransaction(row);
        seen.add(row.investment_transaction_id);
      }
      const pageSecurityIds = new Set<string>();
      for (const security of value.securities) {
        const previous = securities.get(security.security_id);
        if (
          pageSecurityIds.has(security.security_id) ||
          (previous &&
            plaidInvestmentSecurityIdentity(previous) !==
              plaidInvestmentSecurityIdentity(security))
        )
          throw new Error("Unstable investment security identity.");
        pageSecurityIds.add(security.security_id);
        securities.set(security.security_id, security);
      }
      if (
        value.investment_transactions.some(
          (row) => row.security_id !== null && !securities.has(row.security_id),
        )
      )
        throw new Error("Investment activity security unavailable.");
      // Keep the original UTF-8 page text, including decimal literals and
      // whitespace. Parsing and reserializing would lose source precision.
      pages.push(
        new TextDecoder("utf-8", { fatal: true }).decode(response.bytes),
      );
      transactions.push(...value.investment_transactions);
      if (transactions.length === total) {
        status = "complete";
        break;
      }
      if (value.investment_transactions.length !== 250)
        throw new Error("Incomplete investment transaction page.");
      status = "partial";
    }
    if (input.leaseExpired?.()) return;
    const after = await input.client.getInvestmentStatus(input.accessToken);
    if (
      after.parsed.status?.investments?.last_successful_update !==
        input.providerUpdatedAt &&
      new Date(
        after.parsed.status?.investments?.last_successful_update ?? 0,
      ).toISOString() !== input.providerUpdatedAt
    )
      throw new Error("Investment source changed while paging.");
    certifyInventoryStatus(
      after.parsed,
      after.parsed,
      { itemId: input.itemId, institutionKey: input.institutionKey },
      input.capturedAt,
    );
  } catch {
    transactions = [];
    pages.length = 0;
    status = "failed";
    securities = new Map(
      input.holdings.securities.map((security) => [
        security.security_id,
        security,
      ]),
    );
  }
  if (input.leaseExpired?.()) return;
  const { scope, accountByKey, keyByProvider, positionByKey, records } =
    await scopedActivity(repository, input, accounts, securities, transactions);
  const fitted = await repository.fitActivity(records, transactionLimit);
  if (fitted.processed !== records.length) status = "partial";
  const captureId = await investmentHistoryHash([
    "investment-history-v1",
    input.runId,
    input.importId,
    status,
  ]);
  const historyCapturedAt = new Date().toISOString();
  const contexts: InvestmentHistoryContext[] = scope.accounts.map((account) => {
    const prior = account.context
      ? InvestmentHistoryContextSchema.parse(JSON.parse(account.context))
      : null;
    return InvestmentHistoryContextSchema.parse({
      readContextId: captureId,
      accountId: "container:" + account.id,
      positionId: null,
      capturedAt: historyCapturedAt,
      providerUpdatedAt: input.providerUpdatedAt,
      quantityEffectiveOn: null,
      priceAsOf: null,
      holdingsSnapshotId: null,
      coverage:
        status === "failed" && prior
          ? prior.coverage
          : {
              status,
              evidenceId: captureId,
              requestedFrom: from,
              requestedThrough: through,
              lastSuccessfulSyncAt:
                status === "failed" ? null : historyCapturedAt,
              missingPeriods: status === "complete" ? [] : [{ from, through }],
              scope: "provider_reported_window",
            },
      lastAttemptStatus: status === "failed" ? "failed" : "succeeded",
    });
  });

  // Count the raw inventory, including positions that failed acceptance.
  // Account-level activity cannot disambiguate simultaneous investments.
  const planAccounts = new Set(
    input.holdings.accounts
      .filter(
        (a) =>
          /\bfidelity\b/iu.test(input.institutionLabel) &&
          plaidInvestmentAccountPresentation({
            institutionLabel: input.institutionLabel,
            subtype: a.subtype,
          }).containerKind === "retirement",
      )
      .map((a) => a.account_id),
  );
  const cash = new Set(
    input.holdings.securities
      .filter((s) => s.type?.trim().toLowerCase() === "cash")
      .map((s) => s.security_id),
  );
  const holdingCounts = new Map<string, number>();
  for (const h of holdings)
    if (!cash.has(h.security_id))
      holdingCounts.set(
        h.account_id,
        1 + (holdingCounts.get(h.account_id) ?? 0),
      );
  const singleFund = new Set<string>();
  const positions: InvestmentHistoryCapture["positions"] = [];
  for (const [index, holding] of input.holdings.holdings.entries()) {
    const key = keyByProvider.get(
      holding.account_id + ":" + holding.security_id,
    );
    const account = key ? accountByKey.get(key.accountKey) : undefined;
    const position =
      key && account
        ? positionByKey.get(account.id + ":" + key.positionKey)
        : undefined;
    if (!position || position.acceptedImportId !== input.importId) continue;
    let lots: InvestmentTaxLot[];
    let available: boolean;
    let complete: boolean;
    let unavailableReason: "not_provided" | "invalid_evidence";
    try {
      const raw = z
        .array(z.unknown())
        .parse(replay?.lots[index] ?? holding.tax_lots ?? []);
      const retained = raw.slice(0, plan.limits[index] ?? 0);
      const normalized = retained.map(normalizePlaidTaxLot);
      const ids = normalized
        .map((l) => l.providerLotId)
        .filter((id) => id !== null);
      if (new Set(ids).size !== ids.length)
        throw new Error("Duplicate broker lot identity.");
      available = raw.length > 0;
      complete = retained.length === raw.length;
      unavailableReason = "not_provided";
      lots = normalized.map((lot, index) => ({
        ...lot,
        id: captureId + ":" + position.id + ":" + index,
        positionId: position.id,
        accountId: "container:" + account!.id,
        evidenceId: captureId,
      }));
    } catch {
      lots = [];
      available = false;
      complete = false;
      unavailableReason = "invalid_evidence";
    }
    if (
      planAccounts.has(holding.account_id) &&
      !cash.has(holding.security_id) &&
      holdingCounts.get(holding.account_id) === 1 &&
      holding.cost_basis === null &&
      quantityPrecision(holding.quantity) === "exact_millionths"
    )
      singleFund.add(position.id);
    positions.push({
      id: position.id,
      containerId: account!.id,
      snapshotId: position.snapshotId,
      quantityMicros: position.quantityMicros,
      lots,
      lotsAvailable: available,
      ...(available && replay ? { retainedReportAt: replay.retrievedAt } : {}),
      lotsComplete: complete,
      lotsUnavailableReason: unavailableReason,
    });
  }
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      version: 1,
      from,
      through,
      status,
      pages,
      accountMapHash: await accountMapHash(accounts),
    }),
  );
  if (bytes.byteLength > 5 * 1024 * 1024)
    throw new Error("Investment activity evidence exceeds its bound.");
  const key = "investment-history/" + captureId + ".json";
  const sha256 = [
    ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
  ]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
  const evidence = [
    {
      id: captureId,
      sha256,
      byteSize: bytes.byteLength,
      objectKey: key,
      lotReportSha256:
        replay?.lotReportSha256 ?? (await lotDigest(input.holdings)),
    },
  ];
  // The key includes the run id. Only a successful conditional creation
  // belongs to this attempt, and only until recording has been attempted.
  if (input.leaseExpired?.()) return;
  const created = await input.env.DOCUMENTS.put(key, bytes, {
    onlyIf: { etagDoesNotMatch: "*" },
    httpMetadata: { contentType: "application/json" },
  });
  if (input.leaseExpired?.()) {
    if (created) await input.env.DOCUMENTS.delete(key);
    return;
  }
  await repository.record(scope, {
    id: captureId,
    connectionId: input.connectionId,
    importId: input.importId,
    admissionRunId: input.runId,
    capturedAt: historyCapturedAt,
    providerUpdatedAt: input.providerUpdatedAt,
    evidence,
    contexts,
    positions,
    ...(planAccounts.size ? { planActivity: { singleFund, records } } : {}),
    deliveryActivity: records,
    remainingWriteBudget:
      budget -
      plan.baseWriteCost -
      fitted.changes.length * 20 -
      fitted.confirmations.length * 4,
    confirmations: fitted.confirmations,
    transactions: fitted.changes.map((t) => ({
      ...t,
      evidenceId: captureId,
      receivedAt: historyCapturedAt,
    })),
  });
}

// The holdings fingerprint deliberately ignores lots. A broker can correct
// their dates or allocation while the inventory and provider clock stand still.
function lotDigest(report: PlaidInvestmentsHoldingsResponse) {
  return investmentHistoryHash(
    report.holdings.map((h) => [h.account_id, h.security_id, h.tax_lots ?? []]),
  );
}

// Only replay an exact accepted inventory for this owner, connection, import
// and provider watermark. Never merge two different lot reports.
async function retainedLots(input: {
  env: Env;
  runId: string;
  accessSubject: string;
  connectionId: string;
  importId: string;
  providerUpdatedAt: string;
  holdings: PlaidInvestmentsHoldingsResponse;
}) {
  const row = await input.env.DB.prepare(
    `SELECT e.holdings_object_key objectKey,e.holdings_byte_size size,e.holdings_sha256 digest,d.retrieved_at retrievedAt,
 json_extract(prior.evidence_json,'$[0].lotReportSha256') lotDigest, admission.admitted_at priorRetrievedAt
 FROM public_holding_inventory_evidence e JOIN source_documents d ON d.id=e.status_document_id
 JOIN holding_import_connections link ON link.import_id=e.import_id AND link.household_id=d.household_id
 JOIN households h ON h.id=d.household_id JOIN users u ON u.id=h.owner_user_id
 JOIN investment_history_captures prior ON prior.admission_run_id=(
   SELECT sync_run_id FROM connector_sync_investment_connections WHERE connection_id=link.connection_id
   AND sync_run_id<>? AND created_at=(SELECT MAX(created_at) FROM connector_sync_investment_connections
     WHERE connection_id=link.connection_id AND sync_run_id<>?) ORDER BY sync_run_id DESC LIMIT 1)
   AND prior.import_id=e.import_id AND prior.household_id=d.household_id AND prior.connection_id=link.connection_id
 JOIN investment_history_admissions admission ON admission.run_id=prior.admission_run_id
 WHERE e.import_id=? AND e.source_updated_at=? AND link.connection_id=? AND u.access_subject=?`,
  )
    .bind(
      input.runId,
      input.runId,
      input.importId,
      input.providerUpdatedAt,
      input.connectionId,
      input.accessSubject,
    )
    .first();
  if (!row) return null;
  const ref = z
    .object({
      objectKey: z.string().min(1),
      size: z
        .int()
        .positive()
        .max(5 * 1024 * 1024),
      digest: z.string().regex(/^[a-f0-9]{64}$/),
      retrievedAt: z.iso.datetime(),
      priorRetrievedAt: z.iso.datetime(),
      lotDigest: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .nullable(),
    })
    .parse(row);
  // Older captures have no lot digest. Only the original run can vouch for them.
  if (!ref.lotDigest && ref.priorRetrievedAt !== ref.retrievedAt) return null;
  const object = await input.env.DOCUMENTS.get(ref.objectKey);
  if (!object || object.size !== ref.size) return null;
  const bytes = await object.arrayBuffer();
  if (
    bytes.byteLength !== ref.size ||
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
      .map((n) => n.toString(16).padStart(2, "0"))
      .join("") !== ref.digest
  )
    return null;
  const original = PlaidInvestmentsHoldingsResponseSchema.parse(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
  );
  if (
    original.item.item_id !== input.holdings.item.item_id ||
    original.item.institution_id !== input.holdings.item.institution_id ||
    original.holdings.length !== input.holdings.holdings.length
  )
    return null;
  const lotReportSha256 = await lotDigest(original);
  if (ref.lotDigest && lotReportSha256 !== ref.lotDigest) return null;
  function identities(report: PlaidInvestmentsHoldingsResponse) {
    const accounts = new Map(
      report.accounts.map((a) => [
        a.account_id,
        a.persistent_account_id ?? a.account_id,
      ]),
    );
    const securities = new Map(
      report.securities.map((s) => [
        s.security_id,
        plaidInvestmentSecurityIdentity(s),
      ]),
    );
    if (
      accounts.size !== report.accounts.length ||
      securities.size !== report.securities.length
    )
      throw new Error("Ambiguous inventory.");
    return report.holdings.map((h) => {
      const account = accounts.get(h.account_id);
      const security = securities.get(h.security_id);
      if (!account || !security) throw new Error("Incomplete inventory.");
      return JSON.stringify([
        h.account_id,
        account,
        h.security_id,
        security,
        h.quantity,
        h.cost_basis,
        h.iso_currency_code,
        h.unofficial_currency_code,
      ]);
    });
  }
  const reports = new Map(
    identities(original).map((key, index) => [
      key,
      z.array(z.unknown()).parse(original.holdings[index]!.tax_lots ?? []),
    ]),
  );
  const current = identities(input.holdings);
  if (
    reports.size !== original.holdings.length ||
    new Set(current).size !== reports.size
  )
    return null;
  const lots = current.map((key) => reports.get(key));
  if (lots.some((l) => l === undefined)) return null;
  return {
    lots: lots.map((l) => l ?? []),
    retrievedAt: ref.retrievedAt,
    lotReportSha256,
  };
}

export function accountMapHash(accounts: Map<string, string>) {
  return investmentHistoryHash(
    [...accounts.keys()].sort().map((id) => [id, accounts.get(id)]),
  );
}

/** Retained pages use the live adapter's protected identities and normalization. */
export async function scopedActivity(
  repository: D1InvestmentHistoryRepository,
  input: {
    env: Env;
    accessSubject: string;
    connectionId: string;
    importId: string;
    holdings: PlaidInvestmentsHoldingsResponse;
  },
  accounts: Map<string, string>,
  securities: Map<
    string,
    PlaidInvestmentsHoldingsResponse["securities"][number]
  >,
  transactions: PlaidInvestmentTransactionsResponse["investment_transactions"],
) {
  const keys = await Promise.all(
    [
      ...input.holdings.holdings.map((h) => ({
        account: h.account_id,
        security: h.security_id,
      })),
      ...transactions
        .filter((t) => t.security_id !== null)
        .map((t) => ({ account: t.account_id, security: t.security_id! })),
    ].map(async (key) => {
      const security = securities.get(key.security);
      const accountKey = accounts.get(key.account);
      if (!security || !accountKey)
        throw new Error("Investment security scope unavailable.");
      return {
        accountKey,
        positionKey: await plaidInvestmentsPositionKey(
          input.env,
          accountKey,
          plaidInvestmentSecurityIdentity(security),
        ),
        providerAccount: key.account,
        providerSecurity: key.security,
      };
    }),
  );
  const uniqueKeys = [
    ...new Map(
      keys.map((k) => [k.accountKey + ":" + k.positionKey, k]),
    ).values(),
  ];
  const scope = await repository.scope(
    input.accessSubject,
    input.connectionId,
    input.importId,
    uniqueKeys,
    [...accounts.values()],
  );
  const accountByKey = new Map(scope.accounts.map((a) => [a.key, a]));
  const keyByProvider = new Map(
    keys.map((k) => [k.providerAccount + ":" + k.providerSecurity, k]),
  );
  const positionByKey = new Map(
    scope.positions.map((p) => [p.containerId + ":" + p.key, p]),
  );
  const records = await Promise.all(
    transactions.map(async (raw) => {
      const accountKey = accounts.get(raw.account_id)!;
      const account = accountByKey.get(accountKey);
      if (!account) throw new Error("Investment account is not accepted.");
      const key = raw.security_id
        ? keyByProvider.get(raw.account_id + ":" + raw.security_id)
        : undefined;
      const position = key
        ? positionByKey.get(account.id + ":" + key.positionKey)
        : null;
      const security = raw.security_id ? securities.get(raw.security_id) : null;
      const normalized = normalizePlaidInvestmentTransaction(raw);
      const financial = {
        ...normalized,
        accountId: "container:" + account.id,
        positionId: position?.id ?? null,
        securityId: key?.positionKey ?? null,
        securityName: security?.name ?? null,
        ticker: security?.ticker_symbol ?? null,
      };
      return {
        ...financial,
        id: await investmentHistoryHash([
          accountKey,
          raw.investment_transaction_id,
        ]),
        fingerprint: await investmentHistoryHash(financial),
      };
    }),
  );

  return { scope, accountByKey, keyByProvider, positionByKey, records };
}

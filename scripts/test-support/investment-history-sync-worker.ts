import {
  maintainBrokerageHistory,
  verifyLegacyPrefix,
} from "../../apps/api/src/brokerage-history-maintenance";
import { brokerageCsvKey } from "../../packages/connectors/src/brokerage-history";
import { z } from "zod";
import { D1HoldingImportRepository } from "../../packages/database/src/holding-imports";
import { D1InvestmentConnectionsRepository } from "../../packages/database/src/investment-connections";
import { D1InvestmentHistoryRepository } from "../../packages/database/src/investment-history";
import { measureD1 } from "./d1-meter";
import {
  connectInvestmentConnection,
  syncInvestmentConnection,
  type PlaidInvestmentsClient,
} from "../../apps/api/src/plaid-investments-sync";
import type { Env } from "../../apps/api/src/types";
import { COST_SUBJECT } from "./cost-fixtures";
const bytes = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value));
const primary = {
  item: {
    item_id: "synthetic-history-item",
    institution_id: "synthetic-history-institution",
    error: null,
  },
  status: {
    investments: {
      last_successful_update: "2026-09-01T00:00:00.000Z",
      last_failed_update: null,
    },
  },
  request_id: "synthetic-status",
};
const peer = {
  ...primary,
  item: {
    ...primary.item,
    item_id: "synthetic-peer-item",
    institution_id: "synthetic-peer-institution",
  },
};
const credential = ({ item }: typeof primary) => ({
  version: 1 as const,
  accessToken: "synthetic-access-token",
  itemId: item.item_id,
  institutionKey: item.institution_id,
  institutionLabel: "Synthetic Brokerage",
});
const security = (index: number) => ({
  security_id: "synthetic-history-security-" + index,
  name: "Synthetic history security " + index,
  ticker_symbol: "SYN" + index,
  type: "equity",
  cusip: null,
  isin: null,
  sedol: null,
  iso_currency_code: "USD",
  unofficial_currency_code: null,
});
const baseHoldings = {
  accounts: [
    {
      account_id: "synthetic-history-account",
      persistent_account_id: null,
      name: "Synthetic brokerage",
      official_name: null,
      type: "investment",
      subtype: "brokerage",
    },
  ],
  holdings: Array.from({ length: 120 }, (_, index) => ({
    account_id: "synthetic-history-account",
    security_id: security(index).security_id,
    institution_value: 1200,
    cost_basis: 1000,
    quantity: 10,
    institution_price_as_of: "2026-09-01",
    iso_currency_code: "USD",
    unofficial_currency_code: null,
    tax_lots: [
      {
        institution_lot_id: null,
        original_purchase_datetime: "2025-01-01T00:00:00Z",
        quantity: 10,
        purchase_price: 100,
        cost_basis: 1000,
        current_value: 1200,
        position_type: "LONG",
      },
    ],
  })),
  securities: Array.from({ length: 120 }, (_, index) => security(index)),
  request_id: "synthetic-holdings",
};

baseHoldings.securities.push({
  ...security(120),
  security_id: "synthetic-history-cash",
  name: "US Dollar",
  type: "cash",
  ticker_symbol: "USD",
});
baseHoldings.holdings.push({
  ...baseHoldings.holdings[0]!,
  security_id: "synthetic-history-cash",
  institution_value: 10000,
  cost_basis: 10000,
  quantity: 10000,
  tax_lots: [],
});
export default {
  async fetch(request: Request, bindings: { DB: D1Database }) {
    const { mode, retiredAccounts, source } = z
      .object({
        source: z.enum(["primary", "peer"]).optional(),
        mode: z.enum([
          "success",
          "outage",
          "correction",
          "lot-correction",
          "reassigned",
          "bounded",
          "capacity",
          "backfill",
          "netbenefits",
          "reviewed-basis",
          "plan-start",
          "plan-price",
          "plan-same",
          "plan-same-outage",
          "plan-rounded",
          "plan-race",
          "plan-grow",
          "plan-outage",
          "plan-second-fund",
          "plan-mismatch",
          "supersede-plan",
          "resume",
        ]),
        retiredAccounts: z.union([z.literal(12), z.literal(120)]).default(12),
      })
      .parse(await request.json());
    const [status, other] =
      source === "peer" ? [peer, primary] : [structuredClone(primary), peer];
    const { item_id, institution_id } = status.item;
    const holdings = { ...baseHoldings, item: { item_id, institution_id } };
    const currentHoldings =
      mode === "bounded" || mode === "capacity"
        ? {
            ...holdings,
            holdings: holdings.holdings.map((holding, i) =>
              i === 0
                ? {
                    ...holding,
                    tax_lots: Array.from(
                      { length: mode === "capacity" ? 10000 : 200 },
                      (_, n) => ({
                        ...holding.tax_lots[0]!,
                        quantity: mode === "capacity" ? "0.001" : "0.05",
                        cost_basis: mode === "capacity" ? "0.10" : 5,
                        original_purchase_datetime:
                          n < 100
                            ? "2025-01-01T00:00:00Z"
                            : "2026-01-01T00:00:00Z",
                      }),
                    ),
                  }
                : holding,
            ),
            accounts: [
              ...holdings.accounts,
              {
                ...holdings.accounts[0]!,
                account_id: "synthetic-history-empty-account",
                name: "Synthetic empty brokerage",
                balances: {
                  current: 0,
                  iso_currency_code: "USD",
                  unofficial_currency_code: null,
                },
              },
            ],
          }
        : mode === "outage" || mode === "reassigned"
          ? {
              ...holdings,
              securities:
                mode === "reassigned"
                  ? holdings.securities.map((s, i) =>
                      i < 2
                        ? { ...s, security_id: security(1 - i).security_id }
                        : s,
                    )
                  : holdings.securities,
              holdings: holdings.holdings.map((h) => ({ ...h, tax_lots: [] })),
            }
          : mode === "lot-correction"
            ? {
                ...holdings,
                holdings: holdings.holdings.map((h) => ({
                  ...h,
                  tax_lots: h.tax_lots.map((lot) => ({
                    ...lot,
                    original_purchase_datetime: "2026-02-01T00:00:00Z",
                  })),
                })),
              }
            : holdings;
    if (mode === "backfill" || mode === "resume" || mode === "capacity") {
      currentHoldings.holdings = [...currentHoldings.holdings];
      currentHoldings.holdings[1] = { ...holdings.holdings[1]!, tax_lots: [] };
    }
    const auto = mode.startsWith("plan-");
    const year = new Date().getUTCFullYear() - 1;
    const plan =
      auto ||
      mode === "reviewed-basis" ||
      mode === "netbenefits" ||
      mode === "supersede-plan";
    if (plan) {
      currentHoldings.holdings = [...currentHoldings.holdings];
      currentHoldings.holdings[1] = { ...holdings.holdings[1]!, tax_lots: [] };
      Object.assign(currentHoldings.holdings[1], { cost_basis: null });
      currentHoldings.accounts = [
        { ...holdings.accounts[0]!, subtype: "401k" },
      ];
    }
    if (auto) {
      const unchanged = mode === "plan-start" || mode.startsWith("plan-same");
      const holding = currentHoldings.holdings[1]!;
      currentHoldings.holdings = unchanged
        ? [holding, baseHoldings.holdings.at(-1)!]
        : mode === "plan-second-fund"
          ? [holding, baseHoldings.holdings[0]!, baseHoldings.holdings.at(-1)!]
          : [holding];
      holding.quantity =
        mode === "plan-grow" ? 130 : mode === "plan-mismatch" ? 11 : 10;
      if (mode === "plan-rounded") {
        const cash = { ...baseHoldings.holdings.at(-1)! };
        Object.assign(cash, { cost_basis: null });
        currentHoldings.holdings.push(cash);
        holding.quantity = 10.0000004;
      }
      holding.institution_value = unchanged
        ? 100
        : mode === "plan-price"
          ? 110
          : 1400;
      const date =
        year + "-09-" + (unchanged ? "01" : mode === "plan-grow" ? "03" : "02");
      holding.institution_price_as_of = date;
      status.status.investments.last_successful_update =
        date + "T00:00:00.000Z";
    }
    const meter = measureD1(bindings.DB),
      repository = new D1InvestmentConnectionsRepository(meter.database);
    const objects = new Map<string, Uint8Array>();
    let duringUpload: (() => Promise<void>) | undefined;
    const bucket = {
      put(key: string, value: Uint8Array) {
        objects.set(key, new Uint8Array(value));
        return duringUpload && key.startsWith("investment-history/")
          ? duringUpload().then(() => null)
          : Promise.resolve(null);
      },
      get(key: string) {
        const value = objects.get(key);
        return Promise.resolve(
          value
            ? {
                size: value.byteLength,
                body: new Response(new Uint8Array(value).buffer).body,
                arrayBuffer: () => Promise.resolve(value.buffer),
                text: () => Promise.resolve(new TextDecoder().decode(value)),
              }
            : null,
        );
      },
      delete(key: string) {
        objects.delete(key);
        return Promise.resolve();
      },
    };
    // Existing connector secrets from a prior request are carried in the worker,
    // exactly as R2 survives separate sync invocations.
    const secret = await bindings.DB.prepare(
      "SELECT value FROM investment_sync_fixture_secrets WHERE key='credential'",
    )
      .first<{ value: string }>()
      .catch(() => null);
    if (secret) {
      const entries = z
        .array(z.tuple([z.string(), z.array(z.number())]))
        .parse(JSON.parse(secret.value));
      for (const [key, value] of entries)
        objects.set(key, new Uint8Array(value));
    }
    const rawPages: string[] = [];
    let transactionRequests = 0,
      statusRequests = 0;
    const client: PlaidInvestmentsClient = {
      createLinkToken() {
        throw new Error("Unused synthetic link request");
      },
      exchangeInvestmentToken() {
        return Promise.resolve(
          plan
            ? { ...credential(status), institutionLabel: "Synthetic Fidelity" }
            : credential(status),
        );
      },
      async removeItem() {},
      async updateItemWebhook() {},
      getWebhookVerificationKey() {
        throw new Error("Unused synthetic webhook request");
      },
      getInvestmentStatus() {
        statusRequests++;
        return Promise.resolve({ bytes: bytes(status), parsed: status });
      },
      getHoldings() {
        return Promise.resolve({
          bytes: bytes(currentHoldings),
          parsed: currentHoldings,
        });
      },
      getInvestmentTransactions(_token, query) {
        transactionRequests++;
        if (auto && !mode.endsWith("outage")) {
          const entry = (
            on: string,
            type: "cash" | "buy" | "fee",
            subtype: string,
            quantity: number,
            amount: number,
            id = subtype,
          ) => ({
            investment_transaction_id: "plan-" + id,
            account_id: holdings.accounts[0]!.account_id,
            security_id: null,
            date: year + "-" + on,
            transaction_datetime: null,
            name: "Synthetic plan activity",
            type,
            subtype,
            quantity,
            amount,
            price: 10,
            fees: 0,
            iso_currency_code: "USD",
            unofficial_currency_code: null,
          });
          const rows = [
            entry("03-01", "buy", "buy", 6, 60),
            entry("03-02", "buy", "contribution", 4, 40),
            entry("03-03", "fee", "miscellaneous fee", -1, 9.5),
            entry("03-03", "cash", "withdrawal", 0, 0.5),
            entry("03-04", "cash", "dividend", 1, -8.76),
            ...(mode === "plan-grow"
              ? Array.from({ length: 120 }, (_, i) =>
                  entry(
                    "09-03",
                    "cash",
                    "contribution",
                    1,
                    -(i + 1),
                    "additional-" + i,
                  ),
                )
              : []),
          ].reverse();
          const value = {
            accounts: currentHoldings.accounts,
            securities: [],
            item: holdings.item,
            request_id: "synthetic-plan-page",
            total_investment_transactions: rows.length,
            investment_transactions: rows,
          };
          rawPages.push(JSON.stringify(value));
          return Promise.resolve({ bytes: bytes(value), parsed: value });
        }
        if (mode.endsWith("outage"))
          return Promise.reject(new Error("Synthetic activity outage"));
        const value = {
          accounts: currentHoldings.accounts,
          securities: [security(0)],
          item: holdings.item,
          request_id: "synthetic-history-page",
          total_investment_transactions:
            mode === "backfill" || mode === "resume"
              ? 321
              : mode === "bounded"
                ? 500
                : mode === "correction"
                  ? 29
                  : 30,
          investment_transactions: Array.from(
            {
              length: Math.min(
                250,
                (mode === "backfill" || mode === "resume"
                  ? 321
                  : mode === "bounded"
                    ? 500
                    : mode === "correction"
                      ? 29
                      : 30) - query.offset,
              ),
            },
            (_, offset) => {
              const ordinal = query.offset + offset;
              const index =
                mode === "correction" && ordinal >= 1 ? ordinal + 1 : ordinal;
              return {
                investment_transaction_id:
                  "synthetic-history-transaction-" + index,
                account_id: holdings.accounts[0]!.account_id,
                security_id: security(0).security_id,
                date: query.through,
                transaction_datetime: null,
                name: "Synthetic purchase",
                type: "buy" as const,
                subtype: "buy",
                quantity:
                  (mode === "correction" || mode === "resume") && index === 0
                    ? 4
                    : 1,
                amount:
                  (mode === "correction" || mode === "resume") && index === 0
                    ? 400
                    : 100,
                price: 100,
                fees: 0,
                iso_currency_code: "USD",
                unofficial_currency_code: null,
              };
            },
          ),
        };
        const originalPage = JSON.stringify(value, null, 2) + "\n";
        rawPages.push(originalPage);
        return Promise.resolve({
          bytes: new TextEncoder().encode(originalPage),
          parsed: value,
        });
      },
    };
    const env = {
      ENVIRONMENT: "local",
      DB: meter.database,
      DOCUMENTS: bucket,
      CONNECTOR_CREDENTIAL_KEY: btoa("k".repeat(32)).replace(/=+$/u, ""),
      PLAID_CLIENT_ID: "synthetic-client",
      PLAID_SECRET: "synthetic-secret",
      PLAID_ENVIRONMENT: "sandbox",
      PLAID_REDIRECT_URI: "https://keel.synthetic.invalid/holdings/sources",
      PLAID_WEBHOOK_URL:
        "https://keel-webhooks.synthetic.invalid/webhooks/plaid",
    } as unknown as Env;
    const prior = await repository.getState(COST_SUBJECT, true);
    const connection =
      prior.connections.find(
        (c) => c.institutionKey === status.item.institution_id,
      ) ??
      (await connectInvestmentConnection({
        env,
        repository,
        client,
        accessSubject: COST_SUBJECT,
        publicToken: "synthetic-public-token",
      }));
    if (
      source &&
      !prior.connections.some(
        (c) => c.institutionKey === other.item.institution_id,
      )
    ) {
      await connectInvestmentConnection({
        env,
        repository,
        accessSubject: COST_SUBJECT,
        publicToken: "synthetic-peer-token",
        client: {
          ...client,
          exchangeInvestmentToken: () => Promise.resolve(credential(other)),
        },
      });
    }
    if (mode === "bounded") {
      await bindings.DB.prepare(
        `INSERT INTO ownership_containers
        (id,household_id,connection_id,protected_account_key,created_by_user_id,created_at,immutable)
        SELECT 'synthetic-history-retired-account-'||j.key,c.household_id,c.id,j.value,h.owner_user_id,'2025-01-01T00:00:00Z',1
        FROM investment_connections c JOIN households h ON h.id=c.household_id
        CROSS JOIN json_each(?) j WHERE c.id=?`,
      )
        .bind(
          JSON.stringify(
            Array.from(
              { length: retiredAccounts },
              (_, index) =>
                "e".repeat(60) + index.toString(16).padStart(4, "0"),
            ),
          ),
          connection.connectionId,
        )
        .run();
    }
    meter.reset();
    if (mode === "plan-race") {
      // Simulate the version advance of a concurrent identity review after
      // reading the statement but before attempting the real D1 batch.
      const batch = meter.database.batch.bind(meter.database);
      meter.database.batch = async (statements) => {
        if (
          [...meter.byQuery.keys()].some((sql) =>
            sql.includes("original.snapshot_id original"),
          )
        ) {
          meter.database.batch = batch;
          await bindings.DB.prepare(
            "INSERT INTO public_holding_source_versions VALUES('hh_demo',1) ON CONFLICT(household_id) DO UPDATE SET version=version+1",
          ).run();
        }
        return batch(statements);
      };
    }
    const runSync = () =>
      syncInvestmentConnection({
        env,
        repository,
        client,
        accessSubject: COST_SUBJECT,
        connectionId: connection.connectionId,
        holdingImports: new D1HoldingImportRepository(meter.database),
      });
    const history = new D1InvestmentHistoryRepository(bindings.DB);
    const gitSha = "a".repeat(40),
      preview = {
        ...env,
        ENVIRONMENT: "preview" as const,
        DEPLOYED_GIT_SHA: gitSha,
      };
    const report =
      "lot_id,acquired_at,quantity,purchase_price_usd,adjusted_basis_usd\nsynthetic,,10,1,10";
    const submitCsv = async (
      accountId: string,
      source: Record<string, string>,
      text: string,
    ) => {
      const messageId = crypto.randomUUID(),
        content = new TextEncoder().encode(text);
      const current = await history.transactions("hh_demo", { accountId });
      const sha256 = [
        ...new Uint8Array(await crypto.subtle.digest("SHA-256", content)),
      ]
        .map((n) => n.toString(16).padStart(2, "0"))
        .join("");
      objects.set(
        brokerageCsvKey(
          messageId,
          source.kind === "netbenefits_csv" || source.kind === "reviewed_basis",
        ),
        content,
      );
      return maintainBrokerageHistory(preview, {
        type: "brokerage_history_maintenance",
        gitSha,
        requestedAt: new Date().toISOString(),
        connectionId: connection.connectionId,
        parent: current!.context.readContextId,
        messageId,
        source: { ...source, accountId, sha256 },
      });
    };
    if (mode === "supersede-plan") {
      const position = await bindings.DB.prepare(
        "SELECT x.position_id positionId,x.snapshot_id snapshotId,'container:'||x.container_id accountId FROM investment_history_positions x JOIN investment_history_account_heads h ON h.capture_id=x.capture_id AND h.container_id=x.container_id WHERE json_type(x.lot_coverage_json,'$.estimate')='object' LIMIT 1",
      ).first<{ positionId: string; snapshotId: string; accountId: string }>();
      if (!position) throw new Error("Expected a plan supplement.");
      const { accountId, positionId, snapshotId } = position;
      let replaced: unknown;
      duringUpload = async () => {
        await submitCsv(
          accountId,
          { kind: "lots_csv", positionId, snapshotId },
          report,
        );
        replaced = await history.taxLots("hh_demo", { positionId });
      };
      await runSync();
      return Response.json(replaced);
    }
    await runSync();
    const syncCost = { ...meter.cost };
    const accountLookup = [...meter.byQuery].find(([sql]) =>
      sql.includes("a.protected_account_key key,prior.context_json"),
    );
    if (!accountLookup)
      return Response.json({
        admitted: false,
        transactionRequests,
        statusRequests,
      });
    const historyCost = [...meter.byQuery]
      .filter(([sql]) =>
        /investment_history_|investment_transaction_|investment_tax_lots|e.holdings_object_key objectKey/u.test(
          sql,
        ),
      )
      .reduce(
        (sum, [, cost]) => ({
          rowsRead: sum.rowsRead + cost.rowsRead,
          rowsWritten: sum.rowsWritten + cost.rowsWritten,
        }),
        { rowsRead: 0, rowsWritten: 0 },
      );
    const reservation = await bindings.DB.prepare(
      "SELECT reserved_writes+COALESCE(extra_reserved_writes,0) reserved,transaction_limit allowed,write_cost_bound bound FROM investment_history_admissions a JOIN investment_history_captures c ON c.admission_run_id=a.run_id ORDER BY c.sequence DESC LIMIT 1",
    ).first();
    if (!reservation)
      return Response.json(
        { error: "admitted_history_missing" },
        { status: 500 },
      );
    await bindings.DB.prepare(
      "CREATE TABLE IF NOT EXISTS investment_sync_fixture_secrets(key TEXT PRIMARY KEY,value TEXT)",
    ).run();
    if (mode !== "capacity")
      await bindings.DB.prepare(
        "INSERT OR REPLACE INTO investment_sync_fixture_secrets VALUES('credential',?)",
      )
        .bind(
          JSON.stringify(
            [...objects.entries()].map(([key, value]) => [key, [...value]]),
          ),
        )
        .run();
    const row = await bindings.DB.prepare(
      `SELECT a.id containerId,p.position_id positionId,s.quantity_micros quantity FROM ownership_containers a
    JOIN public_holding_security_heads p ON p.container_id=a.id JOIN holding_import_application_heads h ON h.position_id=p.position_id
    JOIN holding_position_snapshots s ON s.id=h.snapshot_id WHERE a.connection_id=? AND lower(trim(s.instrument_type))<>'cash' ORDER BY s.cost_basis_minor IS NULL DESC,p.position_id LIMIT 1`,
    )
      .bind(connection.connectionId)
      .first<{ containerId: string; positionId: string; quantity: number }>();
    if (!row) {
      const positions = await bindings.DB.prepare(
        "SELECT provider,COUNT(*) count FROM holding_positions WHERE household_id='hh_demo' GROUP BY provider",
      ).all();
      const runs = await bindings.DB.prepare(
        "SELECT auto_applied_count,quarantined_count,discovered_count FROM connector_sync_runs WHERE household_id='hh_demo' ORDER BY started_at DESC LIMIT 1",
      ).all();
      const scopes = await bindings.DB.prepare(
        "SELECT COUNT(*) count FROM ownership_containers WHERE connection_id=?",
      )
        .bind(connection.connectionId)
        .all();
      throw new Error(
        "Synthetic sync has no accepted public position: " +
          JSON.stringify({
            positions: positions.results,
            runs: runs.results,
            scopes: scopes.results,
          }),
      );
    }
    const activity = await history.transactions("hh_demo", {
      accountId: "container:" + row.containerId,
    });
    const recordedAccounts = await bindings.DB.prepare(
      `SELECT COUNT(*) count,
      SUM(CASE WHEN a.id LIKE 'synthetic-history-retired-account-%' THEN 1 ELSE 0 END) retired,
      SUM(CASE WHEN NOT EXISTS(SELECT 1 FROM holding_position_ownerships o WHERE o.container_id=a.id) THEN 1 ELSE 0 END) empty
      FROM investment_history_accounts history JOIN ownership_containers a ON a.id=history.container_id WHERE history.capture_id=?`,
    )
      .bind(activity!.context.readContextId)
      .first<{ count: number; retired: number; empty: number }>();
    const accountKeys = await bindings.DB.prepare(
      `SELECT protected_account_key key FROM ownership_containers
      WHERE connection_id=? AND id NOT LIKE 'synthetic-history-retired-account-%'`,
    )
      .bind(connection.connectionId)
      .all<{ key: string }>();
    const accountLookupPlan = await bindings.DB.prepare(
      "EXPLAIN QUERY PLAN " + accountLookup[0],
    )
      .bind(
        JSON.stringify(accountKeys.results.map((row) => row.key)),
        connection.connectionId,
        "hh_demo",
      )
      .all<{ detail: string }>();
    const targetTransactions = [...activity!.items];
    let next = activity!.nextAfter;
    while (next) {
      const page = await history.transactions("hh_demo", {
        accountId: "container:" + row.containerId,
        after: next,
      });
      targetTransactions.push(...page!.items);
      next = page!.nextAfter;
    }
    let fullReportRejected = false;
    if (auto && mode !== "plan-start") {
      const lookup = [...meter.byQuery].find(([sql]) =>
        sql.includes("original.snapshot_id original"),
      );
      if (!lookup) throw new Error("Expected a plan lookup.");
      const explain = await bindings.DB.prepare(
        "EXPLAIN QUERY PLAN " + lookup[0],
      )
        .bind("[]", "hh_demo", connection.connectionId)
        .all<{ detail: string }>();
      return Response.json({
        historyCost,
        reservation,
        transactionRequests,
        lookup: lookup[1],
        explain: explain.results.map((r) => r.detail),
        lots: await history.taxLots("hh_demo", { positionId: row.positionId }),
      });
    }
    if (mode === "backfill" || mode === "capacity" || plan) {
      const parent = activity!.context.readContextId,
        accountId = activity!.context.accountId;
      const command = {
        type: "brokerage_history_maintenance",
        gitSha,
        requestedAt: new Date().toISOString(),
        parent,
        connectionId: connection.connectionId,
        messageId: crypto.randomUUID(),
        source: { kind: "retained_activity" },
      };
      const csv = (source: Record<string, string>, text: string) =>
        submitCsv(accountId, source, text);
      const missing = await bindings.DB.prepare(
        "SELECT position_id positionId,snapshot_id snapshotId FROM investment_history_positions WHERE capture_id=? AND json_extract(lot_coverage_json,'$.reason')='not_provided' AND position_id IN (SELECT position_id FROM holding_position_snapshots WHERE quantity_micros=10000000) LIMIT 1",
      )
        .bind(parent)
        .first<{ positionId: string; snapshotId: string }>();
      const selector = { kind: "lots_csv", ...missing };
      if (mode === "reviewed-basis" && missing) {
        const decision = {
          decision: "accept_investment_basis",
          ticker: "SYN1",
          quantityMicros: 10000000,
          sourceLabel: "Synthetic statement",
          amountMinor: 6850,
          asOf: "2024-03-05",
        };
        const submit = (quantityMicros: number) =>
          csv(
            { ...selector, kind: "reviewed_basis" },
            JSON.stringify({ ...decision, quantityMicros }),
          );
        const rejected = await submit(1).then(
          () => false,
          () => true,
        );
        return Response.json({
          rejected,
          applied: await submit(decision.quantityMicros),
          positionId: missing.positionId,
        });
      }
      if (plan) {
        if (!missing) throw new Error("Missing test plan position.");
        const statement = {
          planNumber: "synthetic",
          fund: "Test Fund",
          ticker: "SYN1",
          firstPurchaseOn: "2024-03-01",
          lastActivityOn: "2024-03-04",
          asOf: "2024-03-05",
          quantityMicros: 10000000,
          costBasisMinor: 9876,
          dateOffsetDays: 1,
          activityCount: 5,
        };
        const text =
          "Date,Plan name,Plan number,Transaction type,Transaction description,Investment,Source,Contributed by,Shares/units,Amount\n" +
          "03/03/2024,Demo,synthetic,Dividend,,Test Fund,,,1,8.76\n" +
          "03/02/2024,Demo,synthetic,Realized Gain/Loss,,Test Fund,,,0,-0.50\n" +
          "03/02/2024,Demo,synthetic,Fees,,Test Fund,,,-1,-9.50\n" +
          "03/01/2024,Demo,synthetic,Contribution,,Test Fund,,,4,40\n" +
          "02/29/2024,Demo,synthetic,Exchange In,,Test Fund,,,6,60\n" +
          "02/29/2024,Demo,synthetic,Exchange Out,,Other Fund,,,-7,-60";
        if (auto) {
          const result = await csv(
            { ...selector, kind: "netbenefits_csv" },
            JSON.stringify({
              statement: {
                ...statement,
                firstPurchaseOn: year + "-03-01",
                lastActivityOn: year + "-03-04",
                asOf: year + "-03-05",
                dateOffsetDays: 0,
              },
              csv: text
                .replaceAll("03/03/2024", "03/04/" + year)
                .replaceAll("03/02/2024", "03/03/" + year)
                .replaceAll("03/01/2024", "03/02/" + year)
                .replaceAll("02/29/2024", "03/01/" + year),
            }),
          );
          return Response.json({
            result,
            lots: await history.taxLots("hh_demo", {
              positionId: missing.positionId,
            }),
          });
        }
        const apply = (changes: Partial<typeof statement>) =>
          csv(
            { ...selector, kind: "netbenefits_csv" },
            JSON.stringify({
              statement: { ...statement, ...changes },
              csv: text,
            }),
          );
        const rejects = (changes: Partial<typeof statement>) =>
          apply(changes).then(
            () => false,
            () => true,
          );
        const wrong = [
          await rejects({ ticker: "OTHER" }),
          await rejects({ dateOffsetDays: 0 }),
          await rejects({ costBasisMinor: 9877 }),
          await rejects({ planNumber: "other" }),
        ];
        // Import after the in-flight sync resolved its scope, but before it
        // commits. The new head must see this statement on the same snapshot.
        let imported: unknown;
        duringUpload = async () => {
          meter.reset();
          const result = await apply({});
          const cost = { ...meter.cost };
          const lots = await history.taxLots("hh_demo", {
            positionId: missing.positionId,
          });
          const bound = await bindings.DB.prepare(
            "SELECT write_cost_bound FROM investment_history_captures WHERE id=?",
          )
            .bind(lots!.context.readContextId)
            .first<number>("write_cost_bound");
          imported = {
            result,
            cost,
            wrong,
            lots,
            bound,
            repeated: await rejects({}),
          };
        };
        await runSync();
        return Response.json(imported);
      }
      if (mode === "capacity") {
        fullReportRejected = await csv(selector, report).then(
          () => false,
          (error: unknown) =>
            error instanceof Error &&
            error.message.includes("exceeds its admitted workload"),
        );
      } else {
        const evidence = objects.get("investment-history/" + parent + ".json")!;
        await verifyLegacyPrefix(bindings.DB, parent!, targetTransactions);
        const swapped = await verifyLegacyPrefix(
          bindings.DB,
          parent!,
          targetTransactions.map((t, i) =>
            i ? t : { ...t, accountId: "container:synthetic-swapped" },
          ),
        ).then(
          () => false,
          () => true,
        );
        const firstByte = evidence[0]!;
        evidence[0] = firstByte ^ 1;
        const rejected = () =>
          maintainBrokerageHistory(preview, command).then(
            () => false,
            () => true,
          );
        const corrupt = await rejected();
        evidence[0] = firstByte;
        meter.reset();
        await maintainBrokerageHistory(preview, command);
        const cost = { ...meter.cost };
        const stale = await rejected();
        const updated = (await history.transactions("hh_demo", { accountId }))!
          .context;
        const bound = await bindings.DB.prepare(
          "SELECT write_cost_bound FROM investment_history_captures WHERE id=?",
        )
          .bind(updated.readContextId)
          .first<number>("write_cost_bound");
        const activityFile =
          "id,posted_on,type,symbol,description,quantity,price_usd,fees_usd,cash_delta_usd\nold,2011-03-01,buy,SYN,Older,1,10,0,-10\nrecent," +
          updated.coverage.requestedFrom +
          ",sell,SYN,Overlap,1,10,0,10";
        const imported = await csv({ kind: "activity_csv" }, activityFile);
        const duplicate = await csv({ kind: "activity_csv" }, activityFile);
        const overlap = await csv(
          { kind: "activity_csv" },
          activityFile.replace("old,", "unrelated-id,"),
        ).then(
          () => false,
          () => true,
        );
        const conflict = await csv(
          { kind: "activity_csv" },
          activityFile.replace(",-10", ",-12"),
        ).then(
          () => false,
          () => true,
        );
        const mismatch = await csv(
          selector,
          report.replace(",,10,", ",,9,"),
        ).then(
          () => false,
          () => true,
        );
        await csv(selector, report);
        const added = await history.taxLots("hh_demo", {
          positionId: missing!.positionId,
        });
        const final = await history.transactions("hh_demo", { accountId });
        const all = [...final!.items];
        let cursor = final!.nextAfter;
        while (cursor) {
          const page = await history.transactions("hh_demo", {
            accountId,
            after: cursor,
          });
          all.push(...page!.items);
          cursor = page!.nextAfter;
        }
        return Response.json({
          initial: targetTransactions.length,
          reported: new Set(
            all
              .filter((t) => t.presence === "reported")
              .map((t) => t.providerTransactionId),
          ).size,
          total: all.length,
          coverage: final!.context.coverage.status,
          corrupt,
          swapped,
          overlap,
          stale,
          imported,
          duplicate,
          conflict,
          mismatch,
          cost,
          bound,
          basis: added!.items[0]?.costBasisMinor,
        });
      }
    }
    const lots = await history.taxLots("hh_demo", {
      positionId: row.positionId,
    });
    const lotTotals = await bindings.DB.prepare(
      `SELECT COUNT(*) AS reports,SUM(json_extract(lot_coverage_json,'$.lotCount')) AS total,
    SUM(CASE WHEN json_extract(lot_coverage_json,'$.status')='complete' THEN 1 ELSE 0 END) AS complete FROM investment_history_positions WHERE capture_id=?`,
    )
      .bind(activity!.context.readContextId)
      .first();
    const evidenceEnvelope = z
      .object({ pages: z.array(z.string()) })
      .parse(
        JSON.parse(
          new TextDecoder().decode(
            objects.get(
              "investment-history/" + activity!.context.readContextId + ".json",
            ),
          ),
        ),
      );
    return Response.json({
      transactionRequests,
      statusRequests,
      syncCost,
      historyCost,
      lotTotals,
      fullReportRejected,
      rawPagesPreserved:
        JSON.stringify(evidenceEnvelope.pages) === JSON.stringify(rawPages),
      reservation,
      recordedAccountCount: recordedAccounts!.count,
      retiredAccountHistoryCount: recordedAccounts!.retired,
      emptyAccountHistoryCaptured: recordedAccounts!.empty > 0,
      accountLookupCost: accountLookup[1],
      accountLookupPlan: accountLookupPlan.results.map((row) => row.detail),
      quantity: row.quantity,
      activity,
      targets: targetTransactions.filter((transaction) =>
        [
          "synthetic-history-transaction-0",
          "synthetic-history-transaction-1",
        ].includes(transaction.providerTransactionId),
      ),
      lots,
      connectionId: connection.connectionId,
    });
  },
};

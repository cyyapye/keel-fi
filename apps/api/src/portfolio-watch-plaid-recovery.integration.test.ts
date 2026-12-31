import { readdirSync } from "node:fs";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import {
  __investmentConnectionsTest,
  D1InvestmentConnectionsRepository,
} from "@keel/database";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { prove } from "../../../scripts/test-support/prove";
import { createSqliteFixture } from "../../../scripts/test-support/sqlite-fixture";
import { plaidInvestmentsSourceKey } from "./investment-identity";
import {
  connectInvestmentConnection,
  type PlaidInvestmentsClient,
} from "./plaid-investments-sync";
import {
  handlePortfolioWatchQueue,
  PLAID_HOLDINGS_QUEUE_RETRY_DELAY_SECONDS,
} from "./portfolio-watch";
import type { Env } from "./types";

const accessSubject = "synthetic-access-subject";
const credentialKey = btoa("k".repeat(32))
  .replaceAll("+", "-")
  .replaceAll("/", "_")
  .replace(/=+$/u, "");

const migrationFiles = [
  ...readdirSync("packages/database/migrations")
    .filter((file) => /^\d{4}_.+\.sql$/u.test(file))
    .sort()
    .map((file) => `packages/database/migrations/${file}`),
  "packages/database/seed/synthetic.sql",
];

class TestD1Statement {
  public constructor(
    private readonly database: DatabaseSync,
    private readonly sql: string,
    private readonly values: readonly SQLInputValue[] = [],
  ) {}

  public bind(...values: SQLInputValue[]): TestD1Statement {
    return new TestD1Statement(this.database, this.sql, values);
  }

  public first<T>(): Promise<T | null> {
    return Promise.resolve(
      (this.database.prepare(this.sql).get(...this.values) as T) ?? null,
    );
  }

  public all<T>(): Promise<{ results: T[] }> {
    return Promise.resolve({
      results: this.database.prepare(this.sql).all(...this.values) as T[],
    });
  }

  public run(): Promise<{ meta: { changes: number } }> {
    const result = this.database.prepare(this.sql).run(...this.values);
    return Promise.resolve({ meta: { changes: Number(result.changes) } });
  }

  public execute() {
    return { results: this.database.prepare(this.sql).all(...this.values) };
  }
}

class TestD1Database {
  private beforeBatchOnce: (() => Promise<void>) | null = null;
  private afterBatchOnce: (() => void | Promise<void>) | null = null;

  public constructor(private readonly database: DatabaseSync) {}

  public prepare(sql: string): TestD1Statement {
    return new TestD1Statement(this.database, sql);
  }

  public afterNextBatch(callback: () => void | Promise<void>): void {
    this.afterBatchOnce = callback;
  }

  public beforeNextBatch(callback: () => Promise<void>): void {
    this.beforeBatchOnce = callback;
  }

  public async batch(statements: readonly TestD1Statement[]) {
    const beforeBatch = this.beforeBatchOnce;
    this.beforeBatchOnce = null;
    await beforeBatch?.();
    const afterBatch = this.afterBatchOnce;
    this.afterBatchOnce = null;
    this.database.exec("BEGIN");
    let results;
    try {
      results = statements.map((statement) => statement.execute());
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
    await afterBatch?.();
    return results;
  }
}

function memoryBucket(onHistoryPut?: (key: string) => Promise<void>): R2Bucket {
  const values = new Map<string, Uint8Array>();
  return {
    put: vi.fn(async (key: string, value: Uint8Array) => {
      if (key.startsWith("investment-history/") && values.has(key)) return null;
      values.set(key, new Uint8Array(value));
      if (key.startsWith("investment-history/")) await onHistoryPut?.(key);
      return { key };
    }),
    get: vi.fn((key: string) => {
      const value = values.get(key);
      return Promise.resolve(
        value === undefined
          ? null
          : {
              arrayBuffer: () =>
                Promise.resolve(
                  value.buffer.slice(
                    value.byteOffset,
                    value.byteOffset + value.byteLength,
                  ),
                ),
            },
      );
    }),
    delete: vi.fn((key: string) => {
      values.delete(key);
      return Promise.resolve();
    }),
  } as unknown as R2Bucket;
}

function syntheticHoldingsResponse() {
  return {
    accounts: [
      {
        account_id: "synthetic-account",
        persistent_account_id: "synthetic-persistent-account",
        name: "Synthetic Brokerage",
        official_name: "Synthetic Brokerage Account",
        subtype: "brokerage",
        type: "investment",
      },
    ],
    holdings: [
      {
        account_id: "synthetic-account",
        security_id: "synthetic-security",
        institution_value: 125,
        cost_basis: 100,
        quantity: 1.25,
        institution_price_as_of: "2026-08-14",
        iso_currency_code: "USD",
        unofficial_currency_code: null,
      },
    ],
    securities: [
      {
        security_id: "synthetic-security",
        name: "Synthetic Public Company",
        ticker_symbol: "SYN",
        type: "equity",
        cusip: "000000000",
        isin: null,
        sedol: null,
        iso_currency_code: "USD",
        unofficial_currency_code: null,
      },
    ],
    item: {
      institution_id: "synthetic-institution",
      item_id: "synthetic-item",
    },
    request_id: "synthetic-request",
  };
}

function queueAttempt(body: unknown) {
  const ack = vi.fn();
  const retry = vi.fn();
  return {
    ack,
    retry,
    batch: {
      messages: [{ body, ack, retry }],
    } as unknown as MessageBatch<unknown>,
  };
}

describe("Plaid webhook queue recovery", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function setupDelivery(onHistoryPut?: (key: string) => Promise<void>) {
    vi.useFakeTimers();
    const startedAt = Date.parse("2026-08-14T12:00:00.000Z");
    vi.setSystemTime(startedAt);

    const sqlite = createSqliteFixture(migrationFiles);
    onTestFinished(() => sqlite.close());
    const database = new TestD1Database(sqlite);
    const repository = new D1InvestmentConnectionsRepository(
      database as unknown as D1Database,
    );
    const bucket = memoryBucket(onHistoryPut);
    const env = {
      CONNECTOR_CREDENTIAL_KEY: credentialKey,
      DB: database as unknown as D1Database,
      DOCUMENTS: bucket,
      ENVIRONMENT: "local",
      PLAID_WEBHOOK_ENABLED: "true",
      INGESTION_QUEUE: {} as Queue,
      PLAID_CLIENT_ID: "synthetic-client-id",
      PLAID_ENVIRONMENT: "sandbox",
      PLAID_REDIRECT_URI: "https://keel.example/holdings",
      PLAID_SECRET: "synthetic-secret",
      PLAID_WEBHOOK_URL: "https://keel-webhooks.example/webhooks/plaid",
    } satisfies Env;
    const response = syntheticHoldingsResponse();
    const responseBytes = new TextEncoder().encode(JSON.stringify(response));
    const client: PlaidInvestmentsClient = {
      createLinkToken: vi.fn(),
      exchangeInvestmentToken: vi.fn().mockResolvedValue({
        version: 1,
        accessToken: "synthetic-private-access-token",
        itemId: "synthetic-item",
        institutionKey: "synthetic-institution",
        institutionLabel: "Synthetic Institution",
      }),
      removeItem: vi.fn(),
      updateItemWebhook: vi.fn(),
      getWebhookVerificationKey: vi.fn(),
      getInvestmentStatus: vi.fn(),
      getHoldings: vi.fn(),
    };
    const connection = await connectInvestmentConnection({
      env,
      repository,
      client,
      accessSubject,
      publicToken: "synthetic-public-token",
    });
    const claim = await repository.claimPlaidWebhookDelivery({
      providerAccountKey: await plaidInvestmentsSourceKey(
        env,
        "synthetic-item",
      ),
      signatureSha256: "a".repeat(64),
      bodySha256: "b".repeat(64),
      issuedAt: new Date(startedAt).toISOString(),
      receivedAt: new Date(startedAt).toISOString(),
    });
    if (claim.status !== "claimed") {
      throw new Error("Synthetic webhook delivery was not claimed.");
    }
    await repository.markPlaidWebhookDelivery(claim.deliveryId, "queued");
    const plaidFetch = vi.fn((url: string | URL | Request) => {
      const requestUrl = url instanceof Request ? url.url : url.toString();
      const bytes = requestUrl.endsWith("/item/get")
        ? new TextEncoder().encode(
            JSON.stringify({
              item: { ...response.item, error: null },
              status: {
                investments: {
                  last_successful_update: new Date(startedAt).toISOString(),
                  last_failed_update: null,
                },
              },
              request_id: "synthetic-status",
            }),
          )
        : requestUrl.endsWith("/investments/transactions/get")
          ? new TextEncoder().encode(
              JSON.stringify({
                accounts: response.accounts,
                securities: [],
                investment_transactions: [],
                total_investment_transactions: 0,
                item: response.item,
                request_id: "synthetic-history",
              }),
            )
          : responseBytes;
      return Promise.resolve(
        new Response(bytes, {
          status: 200,
          headers: {
            "Content-Length": String(bytes.byteLength),
            "Content-Type": "application/json",
          },
        }),
      );
    });
    vi.stubGlobal("fetch", plaidFetch);
    const job = {
      type: "plaid_holdings_webhook",
      messageId: "11111111-1111-4111-8111-111111111111",
      deliveryId: claim.deliveryId,
      requestedAt: new Date(startedAt).toISOString(),
    };

    return {
      sqlite,
      database,
      repository,
      env,
      startedAt,
      connection,
      claim,
      job,
      plaidFetch,
    };
  }

  it("reclaims an abandoned real D1 lease within the configured retry budget", async ({
    task,
  }) => {
    const {
      sqlite,
      database,
      repository,
      env,
      startedAt,
      connection,
      claim,
      job,
      plaidFetch,
    } = await setupDelivery();
    expect(
      3 * PLAID_HOLDINGS_QUEUE_RETRY_DELAY_SECONDS * 1_000,
    ).toBeGreaterThan(__investmentConnectionsTest.syncStaleAfterMs);

    database.afterNextBatch(() => {
      throw new Error("synthetic termination after durable lease");
    });
    const initial = queueAttempt(job);
    await handlePortfolioWatchQueue(initial.batch, env);
    expect(initial.ack).not.toHaveBeenCalled();
    expect(initial.retry).toHaveBeenCalledWith({
      delaySeconds: PLAID_HOLDINGS_QUEUE_RETRY_DELAY_SECONDS,
    });

    for (const elapsedSeconds of [120, 240]) {
      vi.setSystemTime(startedAt + elapsedSeconds * 1_000);
      const retry = queueAttempt(job);
      await handlePortfolioWatchQueue(retry.batch, env);
      expect(retry.ack).not.toHaveBeenCalled();
      expect(retry.retry).toHaveBeenCalledWith({
        delaySeconds: PLAID_HOLDINGS_QUEUE_RETRY_DELAY_SECONDS,
      });
    }

    vi.setSystemTime(startedAt + 360 * 1_000);
    const recovery = queueAttempt(job);
    await handlePortfolioWatchQueue(recovery.batch, env);
    expect(recovery.ack).toHaveBeenCalledOnce();
    expect(recovery.retry).not.toHaveBeenCalled();
    expect(
      plaidFetch.mock.calls.map(
        ([url]) =>
          new URL(url instanceof Request ? url.url : url.toString()).pathname,
      ),
    ).toEqual([
      "/item/get",
      "/investments/holdings/get",
      "/item/get",
      "/investments/transactions/get",
      "/item/get",
    ]);
    await expect(
      repository.getPlaidWebhookDelivery(claim.deliveryId),
    ).resolves.toMatchObject({ status: "processed" });

    expect(
      sqlite
        .prepare(
          `SELECT run.status, run.error_code
             FROM connector_sync_runs run
             JOIN connector_sync_investment_connections scope
               ON scope.sync_run_id = run.id
             WHERE scope.connection_id = ?
             ORDER BY run.started_at, run.id`,
        )
        .all(connection.connectionId),
    ).toEqual([
      { status: "failed", error_code: "unexpected_failure" },
      { status: "succeeded", error_code: null },
    ]);

    vi.setSystemTime(startedAt + 361 * 1_000);
    const replay = queueAttempt(job);
    await handlePortfolioWatchQueue(replay.batch, env);
    expect(replay.ack).toHaveBeenCalledOnce();
    expect(replay.retry).not.toHaveBeenCalled();
    prove(
      { task },
      "A replay reopens a recovered webhook",
      "Queue callbacks and the real lease must stop a second provider sync",
      plaidFetch.mock.calls.length,
      10,
      (count) => {
        expect(count).toBe(5);
      },
    );
  });

  it.for([
    "overlapping claims",
    "lost completion response",
    "a reclaimed lease",
    "a credential read past lease expiry",
    "a status check past lease expiry",
  ] as const)(
    "runs one sync for the same delivery despite %s",
    async (mode, { task }) => {
      const {
        sqlite,
        database,
        repository,
        env,
        startedAt,
        connection,
        job,
        plaidFetch,
      } = await setupDelivery();
      const first = queueAttempt(job);
      const second = queueAttempt({ ...job, messageId: crypto.randomUUID() });
      const prototype = D1InvestmentConnectionsRepository.prototype;
      const staleStatus = mode === "a status check past lease expiry";
      const reclaimed =
        staleStatus ||
        mode === "a reclaimed lease" ||
        mode === "a credential read past lease expiry";
      if (reclaimed) {
        const reclaim = async () => {
          vi.setSystemTime(startedAt + (staleStatus ? 303_000 : 360_000));
          await handlePortfolioWatchQueue(second.batch, env);
        };
        // Suspend the worker after its lease commits, or during its credential read.
        if (mode === "a reclaimed lease") {
          database.afterNextBatch(reclaim);
        } else if (staleStatus) {
          // The first status request starts with five seconds left on the
          // lease. Its response arrives eight seconds later, after takeover.
          database.afterNextBatch(() => {
            vi.setSystemTime(startedAt + 295_000);
          });
          const respond = plaidFetch.getMockImplementation()!;
          plaidFetch.mockImplementationOnce(async (url) => {
            const result = await respond(url);
            await reclaim();
            return result;
          });
        } else {
          const get = env.DOCUMENTS.get.bind(env.DOCUMENTS);
          vi.spyOn(env.DOCUMENTS, "get").mockImplementationOnce(async (key) => {
            const object = await get(key);
            await reclaim();
            return object;
          });
        }
      } else if (mode === "overlapping claims") {
        const mark = repository.markPlaidWebhookDelivery.bind(repository);
        // Let the duplicate finish after the first claim, before its lease insert.
        vi.spyOn(prototype, "markPlaidWebhookDelivery").mockImplementationOnce(
          async (id, status) => {
            const claimed = await mark(id, status);
            await handlePortfolioWatchQueue(second.batch, env);
            return claimed;
          },
        );
      }
      if (mode !== "lost completion response") {
        await handlePortfolioWatchQueue(first.batch, env);
      } else {
        const complete = repository.completeSync.bind(repository);
        vi.spyOn(prototype, "completeSync").mockImplementationOnce(
          async (...args) => {
            await complete(...args);
            throw new Error("Synthetic lost commit response");
          },
        );
        await handlePortfolioWatchQueue(first.batch, env);
        expect(first.ack).not.toHaveBeenCalled();
        expect(first.retry).toHaveBeenCalledWith({ delaySeconds: 120 });
        vi.setSystemTime(startedAt + 120_000);
        await handlePortfolioWatchQueue(second.batch, env);
      }
      expect(second.ack).toHaveBeenCalledOnce();
      expect(second.retry).not.toHaveBeenCalled();
      const requests = plaidFetch.mock.calls.filter(([url]) =>
        (url instanceof Request ? url.url : url.toString()).endsWith(
          "/investments/holdings/get",
        ),
      );
      prove(
        { task },
        `Duplicate sync after ${mode}`,
        "Count holdings requests across queue workers sharing the same delivery",
        requests.length,
        2,
        (count) => {
          expect(count).toBe(1);
        },
      );
      if (mode !== "lost completion response") {
        expect(first.ack).toHaveBeenCalledOnce();
        expect(first.retry).not.toHaveBeenCalled();
      }
      expect(plaidFetch).toHaveBeenCalledTimes(staleStatus ? 6 : 5);
      await expect(
        repository.getPlaidWebhookDelivery(job.deliveryId),
      ).resolves.toMatchObject({ status: "processed" });
      expect(
        sqlite
          .prepare(
            `SELECT run.status FROM connector_sync_runs run
             JOIN connector_sync_investment_connections scope ON scope.sync_run_id = run.id
             WHERE scope.connection_id = ?
             ORDER BY run.started_at, run.id`,
          )
          .all(connection.connectionId),
      ).toEqual(
        reclaimed
          ? [{ status: "failed" }, { status: "succeeded" }]
          : [{ status: "succeeded" }],
      );
    },
  );

  it("discards a capture that expires before staging and retries the delivery", async ({
    task,
  }) => {
    const { env, startedAt, repository, job, plaidFetch, database, sqlite } =
      await setupDelivery();
    database.afterNextBatch(() => {
      vi.setSystemTime(startedAt + 295_000);
    });
    const respond = plaidFetch.getMockImplementation()!;
    plaidFetch
      .mockImplementationOnce(respond)
      .mockImplementationOnce(respond)
      .mockImplementationOnce(async (url) => {
        const result = await respond(url);
        vi.setSystemTime(startedAt + 303_000);
        return result;
      });
    const first = queueAttempt(job);
    await handlePortfolioWatchQueue(first.batch, env);
    const imports = sqlite.prepare("SELECT id FROM holding_imports").all();
    prove(
      { task },
      "A stale capture created an import",
      "Observe stored evidence when the final status response outlasts the lease",
      imports.length,
      1,
      (count) => {
        expect(count).toBe(0);
      },
    );
    expect(first.ack).not.toHaveBeenCalled();
    expect(first.retry).toHaveBeenCalledWith({ delaySeconds: 120 });
    vi.setSystemTime(startedAt + 423_000);
    const retry = queueAttempt(job);
    await handlePortfolioWatchQueue(retry.batch, env);
    expect(retry.ack).toHaveBeenCalledOnce();
    expect(retry.retry).not.toHaveBeenCalled();
    await expect(
      repository.getPlaidWebhookDelivery(job.deliveryId),
    ).resolves.toMatchObject({ status: "processed" });
  });

  it.for(["evidence upload", "capture commit"] as const)(
    "keeps the replacement history head when a prior %s outlives its lease",
    async (phase, { task }) => {
      let staleKey: string | undefined;
      let replacement: ReturnType<typeof queueAttempt> | undefined;
      const { env, job, database, startedAt, sqlite, connection } =
        await setupDelivery(async (key) => {
          if (staleKey) return;
          staleKey = key;
          const reclaim = async () => {
            vi.setSystemTime(startedAt + 303_000);
            replacement = queueAttempt(job);
            await handlePortfolioWatchQueue(replacement.batch, env);
          };
          if (phase === "evidence upload") await reclaim();
          else database.beforeNextBatch(reclaim);
        });
      database.afterNextBatch(() => {
        vi.setSystemTime(startedAt + 295_000);
      });
      const first = queueAttempt(job);
      await handlePortfolioWatchQueue(first.batch, env);
      expect(staleKey).toBeDefined();
      expect(replacement?.ack).toHaveBeenCalledOnce();
      const heads = sqlite
        .prepare(
          `SELECT run.status FROM investment_history_account_heads head
        JOIN investment_history_captures capture ON capture.id = head.capture_id
        JOIN connector_sync_runs run ON run.id = capture.admission_run_id
        WHERE capture.connection_id = ?`,
        )
        .all(connection.connectionId);
      expect(heads).toHaveLength(1);
      prove(
        { task },
        `A failed owner displaced the successful history capture after ${phase}`,
        "Identify the run behind the stored account head after the late upload",
        heads[0]?.status,
        "failed",
        (status) => {
          expect(status).toBe("succeeded");
        },
      );
      expect(first.ack).toHaveBeenCalledOnce();
      const object = await env.DOCUMENTS.get(staleKey!);
      if (phase === "evidence upload") expect(object).toBeNull();
      else expect(object).not.toBeNull(); // An uncertain D1 outcome must preserve evidence.
    },
  );

  it("does not admit a webhook when a pause wins the delivery race", async ({
    task,
  }) => {
    const { repository, database, env, connection, sqlite } =
      await setupDelivery();
    database.beforeNextBatch(async () => {
      await repository.setConnectionPaused(
        accessSubject,
        connection.connectionId,
        true,
      );
    });
    const result = await repository.claimPlaidWebhookDelivery({
      providerAccountKey: await plaidInvestmentsSourceKey(
        env,
        "synthetic-item",
      ),
      signatureSha256: "f".repeat(64),
      bodySha256: "d".repeat(64),
      issuedAt: new Date().toISOString(),
      receivedAt: new Date().toISOString(),
    });
    prove(
      { task },
      "A stale owner lookup reserves a webhook after a pause",
      "Interleave the committed lifecycle change directly before the actual delivery batch",
      result.status === "claimed",
      true,
      (value) => {
        expect(value).toBe(false);
      },
    );
    expect(
      sqlite
        .prepare("SELECT count(*) AS n FROM plaid_webhook_deliveries")
        .get(),
    ).toEqual({ n: 1 });
  });

  it("honors a distinct delivery on the same connection during the automatic cooldown", async ({
    task,
  }) => {
    const { repository, env, startedAt, job, plaidFetch } =
      await setupDelivery();
    const first = queueAttempt(job);
    await handlePortfolioWatchQueue(first.batch, env);
    expect(first.ack).toHaveBeenCalledOnce();
    plaidFetch.mockClear();
    vi.setSystemTime(startedAt + 120_000);
    const requestedAt = new Date().toISOString();
    const next = await repository.claimPlaidWebhookDelivery({
      providerAccountKey: await plaidInvestmentsSourceKey(
        env,
        "synthetic-item",
      ),
      signatureSha256: "c".repeat(64),
      bodySha256: "b".repeat(64),
      issuedAt: requestedAt,
      receivedAt: requestedAt,
    });
    if (next.status !== "claimed") throw new Error("Expected a new delivery");
    await repository.markPlaidWebhookDelivery(next.deliveryId, "queued");
    const second = queueAttempt({
      ...job,
      deliveryId: next.deliveryId,
      messageId: crypto.randomUUID(),
      requestedAt,
    });
    await handlePortfolioWatchQueue(second.batch, env);
    const current = await repository.getPlaidWebhookDelivery(next.deliveryId);
    prove(
      { task },
      "A distinct delivery was suppressed after an earlier sync",
      "The second delivery must reach the provider and complete independently",
      current?.status,
      "processing",
      (status) => {
        expect(status).toBe("processed");
      },
    );
    expect(second.ack).toHaveBeenCalledOnce();
    expect(second.retry).not.toHaveBeenCalled();
    expect(
      plaidFetch.mock.calls.some(([url]) =>
        (url instanceof Request ? url.url : url.toString()).endsWith(
          "/investments/holdings/get",
        ),
      ),
    ).toBe(true);
  });
});

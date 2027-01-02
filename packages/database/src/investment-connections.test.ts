import { prove } from "../../../scripts/test-support/prove";
import { readdirSync } from "node:fs";
import { createSqliteFixture } from "../../../scripts/test-support/sqlite-fixture";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { D1InvestmentExposureViewRepository } from "./exposure-read-model";
import {
  D1HoldingImportRepository,
  type PlaidInvestmentsHoldingImportStageInput,
} from "./holding-imports";
import {
  __investmentConnectionsTest,
  D1InvestmentConnectionsRepository,
} from "./investment-connections";
import { D1PortfolioBaselineRepository } from "./portfolio-baseline";
import { D1InvestmentPositionViewRepository } from "./position-read-model";

const accessSubject = "synthetic-access-subject";
const robinhoodItemKey = "a".repeat(64);
const fidelityItemKey = "b".repeat(64);
const secondFidelityItemKey = "e".repeat(64);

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
  private beforeBatchOnce: (() => void) | null = null;

  public constructor(private readonly database: DatabaseSync) {}

  public prepare(sql: string): TestD1Statement {
    return new TestD1Statement(this.database, sql);
  }

  public beforeNextBatch(callback: () => void): void {
    this.beforeBatchOnce = callback;
  }

  public batch(statements: readonly TestD1Statement[]) {
    const beforeBatch = this.beforeBatchOnce;
    this.beforeBatchOnce = null;
    beforeBatch?.();
    this.database.exec("BEGIN");
    try {
      const results = statements.map((statement) => statement.execute());
      this.database.exec("COMMIT");
      return Promise.resolve(results);
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
}

function sameSecurityInput(input: {
  connectionId: string;
  fingerprintCharacter: string;
  institutionLabel: string;
  accounts: readonly {
    accountKey: string;
    positionKey: string;
    label: string;
    kind: "brokerage" | "ira";
    taxTreatment: "taxable" | "tax_exempt";
    quantityMicros: number;
    marketValueMinor: number;
  }[];
}): PlaidInvestmentsHoldingImportStageInput {
  const fingerprint = input.fingerprintCharacter.repeat(64);
  const institutionSlug = input.institutionLabel
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-");
  return {
    objectKey: `holding-imports/synthetic-${institutionSlug}-${input.fingerprintCharacter}.json`,
    sha256: fingerprint,
    byteSize: 2_048,
    normalizedFingerprint: fingerprint,
    effectiveDate: "2026-08-15",
    retrievedAt: "2026-08-15T12:00:00.000Z",
    rows: input.accounts.map((account, index) => ({
      rowNumber: index + 1,
      naturalKeySha256: account.positionKey,
      securityName: "Synthetic NVIDIA common stock",
      ticker: "NVDA",
      securityType: "equity",
      accountLabel: account.label,
      quantityMicros: account.quantityMicros,
      costBasisMinor: account.marketValueMinor - 10_000,
      marketValueMinor: account.marketValueMinor,
      observedOn: "2026-08-15",
      currency: "USD",
      issues: [],
    })),
    canonicalScope: {
      connection: { mode: "existing", connectionId: input.connectionId },
      containers: input.accounts.map((account) => ({
        protectedAccountKey: account.accountKey,
        displayLabel: account.label,
        containerKind: account.kind,
        taxTreatment: account.taxTreatment,
        completeness: "complete" as const,
      })),
      rows: input.accounts.map((account, index) => ({
        sourceRowNumber: index + 1,
        protectedAccountKey: account.accountKey,
        protectedPositionKey: account.positionKey,
        publicExposureIdentityKind: "cusip" as const,
        protectedExposureKey: "f".repeat(64),
      })),
    },
  };
}

describe("Plaid Investments connection state", () => {
  let sqlite: DatabaseSync;
  let database: TestD1Database;
  let repository: D1InvestmentConnectionsRepository;

  beforeEach(() => {
    sqlite = createSqliteFixture(migrationFiles);
    database = new TestD1Database(sqlite);
    repository = new D1InvestmentConnectionsRepository(
      database as unknown as D1Database,
    );
  });

  afterEach(() => sqlite.close());

  it("reports deployment configuration separately from connection state", async ({
    task,
  }) => {
    const unconfigured = await repository.getState(accessSubject, false);
    prove(
      { task },
      "An unconfigured deployment appears ready",
      "Read configuration alongside the persisted empty connection list",
      unconfigured.configured,
      true,
      (v) => {
        expect(v).toEqual(false);
      },
    );
    expect(unconfigured).toEqual({
      version: 1,
      configured: false,
      connections: [],
      errorCode: "configuration_required",
    });
    await expect(repository.getState(accessSubject, true)).resolves.toEqual({
      version: 1,
      configured: true,
      connections: [],
      errorCode: null,
    });
  });

  it("keeps multiple Plaid Items as independent institution connections", async ({
    task,
  }) => {
    const robinhood = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-robinhood.enc",
      robinhoodItemKey,
      "ins_robinhood",
      "Robinhood",
    );
    const fidelity = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-fidelity.enc",
      fidelityItemKey,
      "ins_fidelity",
      "Fidelity",
    );
    const secondFidelity = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-fidelity-second.enc",
      secondFidelityItemKey,
      "ins_fidelity",
      "Fidelity",
    );

    prove(
      { task },
      "Distinct items share a connection",
      "Compare persisted canonical identities across two institutions",
      fidelity.id === robinhood.id,
      true,
      (v) => {
        expect(v).toEqual(false);
      },
    );
    expect(fidelity.connectorAccountId).not.toBe(robinhood.connectorAccountId);
    expect(secondFidelity.id).not.toBe(fidelity.id);
    expect(secondFidelity.connectorAccountId).not.toBe(
      fidelity.connectorAccountId,
    );
    await expect(
      repository.getState(accessSubject, true),
    ).resolves.toMatchObject({
      configured: true,
      connections: expect.arrayContaining([
        expect.objectContaining({
          connectionId: robinhood.id,
          institutionKey: "ins_robinhood",
          institutionLabel: "Robinhood",
          status: "ready",
        }),
        expect.objectContaining({
          connectionId: fidelity.id,
          institutionKey: "ins_fidelity",
          institutionLabel: "Fidelity",
          status: "ready",
        }),
        expect.objectContaining({
          connectionId: secondFidelity.id,
          institutionKey: "ins_fidelity",
          institutionLabel: "Fidelity",
          status: "ready",
        }),
      ]),
    });

    const reconnected = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-robinhood-new.enc",
      robinhoodItemKey,
      "ins_robinhood",
      "Robinhood",
    );
    expect(reconnected).toMatchObject({
      id: robinhood.id,
      connectorAccountId: robinhood.connectorAccountId,
      previousSecretReference: "connector-secrets/synthetic-robinhood.enc",
    });
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count
           FROM investment_connection_versions
           WHERE connection_id = ?`,
        )
        .get(robinhood.id),
    ).toEqual({ count: 2 });
    await expect(
      repository.upsertConnection(
        accessSubject,
        "connector-secrets/synthetic-wrong-institution.enc",
        robinhoodItemKey,
        "ins_other",
        "Other institution",
      ),
    ).rejects.toThrow("institution identity changed");
  });

  it("scopes concurrent sync runs and completion to the selected connection", async ({
    task,
  }) => {
    const robinhood = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-robinhood.enc",
      robinhoodItemKey,
      "ins_robinhood",
      "Robinhood",
    );
    const fidelity = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-fidelity.enc",
      fidelityItemKey,
      "ins_fidelity",
      "Fidelity",
    );

    const robinhoodRun = await repository.beginSync(
      accessSubject,
      robinhood.id,
    );
    const duplicate = await repository.beginSync(accessSubject, robinhood.id);
    const fidelityRun = await repository.beginSync(accessSubject, fidelity.id);
    expect(duplicate).toMatchObject({ id: robinhoodRun.id, created: false });
    expect(fidelityRun).toMatchObject({ created: true });
    prove(
      { task },
      "A lease is shared across institutions",
      "Compare leases acquired concurrently through the same repository",
      fidelityRun.id === robinhoodRun.id,
      true,
      (v) => {
        expect(v).toEqual(false);
      },
    );

    await repository.failSync(
      accessSubject,
      robinhoodRun.id,
      "provider_unavailable",
    );
    await repository.completeSync(accessSubject, fidelityRun.id, {
      discoveredCount: 0,
      proposedCount: 0,
      importId: null,
    });

    await expect(
      repository.getConnectionStatus(accessSubject, robinhood.id),
    ).resolves.toMatchObject({
      status: "needs_attention",
      latestRunStatus: "failed",
      errorCode: "provider_unavailable",
      lastSyncedAt: null,
    });
    await expect(
      repository.getConnectionStatus(accessSubject, fidelity.id),
    ).resolves.toMatchObject({
      status: "ready",
      latestRunStatus: "succeeded",
      errorCode: null,
      lastSyncedAt: expect.any(String),
    });
  });

  it("turns an abandoned investment check into a retryable failure", async ({
    task,
  }) => {
    const robinhood = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-robinhood.enc",
      robinhoodItemKey,
      "ins_robinhood",
      "Robinhood",
    );
    const abandoned = await repository.beginSync(accessSubject, robinhood.id);
    sqlite
      .prepare(
        `UPDATE connector_sync_runs
         SET started_at = ?
         WHERE id = ?`,
      )
      .run("2020-01-01T00:00:00.000Z", abandoned.id);

    await expect(
      repository.getConnectionStatus(accessSubject, robinhood.id),
    ).resolves.toMatchObject({
      status: "needs_attention",
      latestRunStatus: "failed",
      errorCode: "unexpected_failure",
    });

    const retry = await repository.beginSync(accessSubject, robinhood.id);
    expect(retry).toMatchObject({ created: true });
    prove(
      { task },
      "Abandoned runs prevent a new lease",
      "Recovery must allocate a fresh stored run",
      retry.id === abandoned.id,
      true,
      (v) => {
        expect(v).toEqual(false);
      },
    );
    expect(
      sqlite
        .prepare(
          `SELECT status, error_code
           FROM connector_sync_runs
           WHERE id = ?`,
        )
        .get(abandoned.id),
    ).toEqual({ status: "failed", error_code: "unexpected_failure" });
  });

  it("claims at most one automatic sync attempt per connection every 24 hours", async ({
    task,
  }) => {
    const robinhood = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-robinhood.enc",
      robinhoodItemKey,
      "ins_robinhood",
      "Robinhood",
    );
    const syncedAfter = new Date(
      Date.now() - 24 * 60 * 60 * 1_000,
    ).toISOString();

    const first = await repository.beginAutomaticSync(
      accessSubject,
      robinhood.id,
      syncedAfter,
    );
    expect(first).toMatchObject({ created: true });
    await expect(
      repository.beginAutomaticSync(accessSubject, robinhood.id, syncedAfter),
    ).resolves.toBeNull();

    await repository.failSync(accessSubject, first!.id, "provider_unavailable");
    await expect(
      repository.beginAutomaticSync(accessSubject, robinhood.id, syncedAfter),
    ).resolves.toBeNull();

    const afterCooldown = await repository.beginAutomaticSync(
      accessSubject,
      robinhood.id,
      new Date(Date.now() + 1_000).toISOString(),
    );
    prove(
      { task },
      "Expired cooldowns permanently suppress updates",
      "Only a fresh scheduled claim can prove recovery at the deadline",
      afterCooldown?.created,
      false,
      (v) => {
        expect(v).toEqual(true);
      },
    );
    expect(
      sqlite
        .prepare(`SELECT cursor FROM connector_sync_runs WHERE id = ?`)
        .get(afterCooldown!.id),
    ).toEqual({ cursor: "investment-holdings-auto-v1" });
  });

  it("keeps due checks available around unresolved evidence while admitting one attempt per rolling day", async ({
    task,
  }) => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-01T12:00:00.000Z"));
      const connection = await repository.upsertConnection(
        accessSubject,
        "synthetic-credential",
        robinhoodItemKey,
        "ins_robinhood",
        "Synthetic brokerage",
      );
      const dueOnOverview = () => repository.hasDueSync("hh_demo", Date.now());
      expect(await dueOnOverview()).toBe(true);
      expect(await repository.hasDueSync("unrelated", Date.now())).toBe(false);
      const initial = await repository.beginSync(accessSubject, connection.id);
      expect(await dueOnOverview()).toBe(false);
      const holdings = new D1HoldingImportRepository(
        new TestD1Database(sqlite) as unknown as D1Database,
      );
      const input = sameSecurityInput({
        connectionId: connection.id,
        fingerprintCharacter: "d",
        institutionLabel: "Synthetic brokerage",
        accounts: [
          {
            accountKey: "5".repeat(64),
            positionKey: "6".repeat(64),
            label: "Synthetic account",
            kind: "brokerage",
            taxTreatment: "taxable",
            quantityMicros: 1_000_000,
            marketValueMinor: 100_000,
          },
        ],
      });
      input.inventoryEvidence = {
        sourceUpdatedAt: input.retrievedAt,
        objectKey: "synthetic/inventory/status.json",
        sha256: "e".repeat(64),
        byteSize: 512,
      };
      input.rows[0]!.issues = ["Synthetic invalid source observation."];
      const report = await holdings.stagePlaidInvestmentsHoldingImport(
        accessSubject,
        input,
      );
      const adjudication =
        await holdings.autoAdjudicatePlaidInvestmentsHoldingImport(
          accessSubject,
          report.preview.id,
        );
      await repository.completeSync(accessSubject, initial.id, {
        discoveredCount: 1,
        proposedCount: 1,
        importId: report.preview.id,
        adjudication: {
          policyVersion: adjudication.policyVersion,
          autoAppliedCount: 0,
          quarantinedCount: 1,
          preservedPositionCount: 0,
          baselineRefreshStatus: "not_needed",
          portfolioBaselineId: null,
        },
      });
      for (let hour = 1; hour <= 24; hour++) {
        vi.setSystemTime(
          new Date(Date.parse("2026-11-01T12:00:00.000Z") + hour * 3600000),
        );
        const cutoff = new Date(Date.now() - 24 * 3600000).toISOString();
        const due = await repository.listDueAutomaticSyncConnectionIds(
          cutoff,
          100,
        );
        expect(due).toEqual([]);
        expect(await dueOnOverview()).toBe(false);
        expect(
          await repository.beginAutomaticSync(
            accessSubject,
            connection.id,
            cutoff,
          ),
        ).toBeNull();
      }
      vi.setSystemTime(new Date("2026-11-02T12:00:00.001Z"));
      expect(await dueOnOverview()).toBe(true);
      const cutoff = new Date(Date.now() - 24 * 3600000).toISOString();
      expect(
        await repository.listDueAutomaticSyncConnectionIds(cutoff, 100),
      ).toEqual([connection.id]);
      const next = await repository.beginAutomaticSync(
        accessSubject,
        connection.id,
        cutoff,
      );
      prove(
        { task },
        "Unresolved evidence suppresses next-day checks",
        "The virtual clock advances past the stored failed attempt",
        next?.created,
        false,
        (v) => {
          expect(v).toEqual(true);
        },
      );
      await repository.failSync(accessSubject, next!.id, "unexpected_failure");
      expect(await dueOnOverview()).toBe(false);
      await expect(
        repository.getConnectionStatus(accessSubject, connection.id),
      ).resolves.toMatchObject({
        latestRunStatus: "failed",
        latestAdjudication: null,
        cashMissingContainerIds: [report.preview.coverage[0]!.containerId],
      });
      expect(
        await repository.beginAutomaticSync(
          accessSubject,
          connection.id,
          cutoff,
        ),
      ).toBeNull();
      expect(
        sqlite
          .prepare(
            "SELECT COUNT(*) count FROM connector_sync_runs WHERE connector_account_id=?",
          )
          .get(connection.connectorAccountId),
      ).toEqual({ count: 2 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("lists a bounded daily batch from more than 120 due investment connections", async ({
    task,
  }) => {
    const connections = await Promise.all(
      Array.from({ length: 130 }, (_, index) => {
        const sequence = index + 1;
        return repository.upsertConnection(
          accessSubject,
          `connector-secrets/synthetic-scale-${sequence}.enc`,
          sequence.toString(16).padStart(64, "0"),
          `ins_synthetic_${sequence}`,
          `Synthetic brokerage ${sequence}`,
        );
      }),
    );
    const syncedAfter = "2026-08-27T13:00:00.000Z";

    const firstBatch = await repository.listDueAutomaticSyncConnectionIds(
      syncedAfter,
      100,
    );
    prove(
      { task },
      "Daily discovery admits all due accounts",
      "Measure the public batch returned from a populated database",
      firstBatch.length,
      130,
      (v) => {
        expect(v).toEqual(100);
      },
    );
    expect(new Set(firstBatch).size).toBe(100);
    expect(connections.map((connection) => connection.id)).toEqual(
      expect.arrayContaining([...firstBatch]),
    );

    await Promise.all(
      firstBatch.map((connectionId) =>
        repository.beginAutomaticSync(accessSubject, connectionId, syncedAfter),
      ),
    );
    const secondBatch = await repository.listDueAutomaticSyncConnectionIds(
      syncedAfter,
      100,
    );
    expect(secondBatch).toHaveLength(30);
    expect(secondBatch).toEqual(
      expect.arrayContaining(
        connections
          .map((connection) => connection.id)
          .filter((connectionId) => !firstBatch.includes(connectionId)),
      ),
    );

    const queryPlan = sqlite
      .prepare(
        `EXPLAIN QUERY PLAN ${__investmentConnectionsTest.dueAutomaticInvestmentConnectionsSql}`,
      )
      .all(syncedAfter, 100) as { detail: string }[];
    const details = queryPlan.map((row) => row.detail).join("\n");
    expect(details).toContain(
      "connector_sync_investment_connections_household_idx",
    );
    expect(details).not.toMatch(
      /SCAN (later_link|later_state|scope|document)/u,
    );
  });

  it("resolves only an active scheduled investment connection owner", async ({
    task,
  }) => {
    const fidelity = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-fidelity.enc",
      fidelityItemKey,
      "ins_fidelity",
      "Fidelity",
    );

    await expect(
      repository.findAutomaticSyncAccessSubject(fidelity.id),
    ).resolves.toBe(accessSubject);
    await repository.setConnectionPaused(accessSubject, fidelity.id, true);
    prove(
      { task },
      "Scheduled sync keeps a paused owner",
      "Read the real owner after the pause is committed",
      await repository.findAutomaticSyncAccessSubject(fidelity.id),
      accessSubject,
      (v) => {
        expect(v).toEqual(null);
      },
    );
  });

  it("does not claim an automatic sync when a connection pauses before the atomic write", async ({
    task,
  }) => {
    const robinhood = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-robinhood.enc",
      robinhoodItemKey,
      "ins_robinhood",
      "Robinhood",
    );
    database.beforeNextBatch(() => {
      sqlite
        .prepare(
          `UPDATE connector_accounts
           SET status = 'paused'
           WHERE id = ?`,
        )
        .run(robinhood.connectorAccountId);
    });

    prove(
      { task },
      "A pause races past lease acquisition",
      "Interleave a committed pause directly before the atomic batch",
      (await repository.beginAutomaticSync(
        accessSubject,
        robinhood.id,
        new Date(Date.now() - 86400000).toISOString(),
      )) === null,
      false,
      (v) => {
        expect(v).toEqual(true);
      },
    );
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count
           FROM connector_sync_runs
           WHERE connector_account_id = ?`,
        )
        .get(robinhood.connectorAccountId),
    ).toEqual({ count: 0 });
  });

  it("pauses and resumes one connection through append-only lifecycle state", async ({
    task,
  }) => {
    const fidelity = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-fidelity.enc",
      fidelityItemKey,
      "ins_fidelity",
      "Fidelity",
    );
    const run = await repository.beginSync(accessSubject, fidelity.id);
    await expect(
      repository.setConnectionPaused(accessSubject, fidelity.id, true),
    ).rejects.toThrow("in progress");
    await repository.completeSync(accessSubject, run.id, {
      discoveredCount: 0,
      proposedCount: 0,
      importId: null,
    });

    await repository.setConnectionPaused(accessSubject, fidelity.id, true);
    await expect(
      repository.getConnectionStatus(accessSubject, fidelity.id),
    ).resolves.toMatchObject({
      connectionId: fidelity.id,
      status: "paused",
      automaticUpdatesEnabled: false,
      lastSyncedAt: expect.any(String),
    });
    prove(
      { task },
      "Paused credentials remain available for a sync",
      "Read the default credential scope after changing lifecycle state",
      (await repository.getConnection(accessSubject, fidelity.id)) === null,
      false,
      (v) => {
        expect(v).toEqual(true);
      },
    );
    await expect(
      repository.getConnection(accessSubject, fidelity.id, true),
    ).resolves.toMatchObject({ id: fidelity.id });
    await expect(
      repository.beginSync(accessSubject, fidelity.id),
    ).rejects.toThrow("not active");
    await expect(
      repository.claimPlaidWebhookDelivery({
        providerAccountKey: fidelityItemKey,
        signatureSha256: "c".repeat(64),
        bodySha256: "d".repeat(64),
        issuedAt: "2026-08-14T12:00:00.000Z",
        receivedAt: "2026-08-14T12:00:01.000Z",
      }),
    ).resolves.toEqual({ status: "unknown" });

    await repository.setConnectionPaused(accessSubject, fidelity.id, true);
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count
           FROM investment_connection_versions
           WHERE connection_id = ?`,
        )
        .get(fidelity.id),
    ).toEqual({ count: 2 });

    await repository.setConnectionPaused(accessSubject, fidelity.id, false);
    await expect(
      repository.getConnectionStatus(accessSubject, fidelity.id),
    ).resolves.toMatchObject({
      connectionId: fidelity.id,
      status: "ready",
      automaticUpdatesEnabled: true,
    });
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count
           FROM investment_connection_versions
           WHERE connection_id = ?`,
        )
        .get(fidelity.id),
    ).toEqual({ count: 3 });
  });

  it("stages a non-Robinhood Item and links its review evidence to one run", async ({
    task,
  }) => {
    const robinhood = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-robinhood.enc",
      robinhoodItemKey,
      "ins_robinhood",
      "Robinhood",
    );
    const fidelity = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-fidelity.enc",
      fidelityItemKey,
      "ins_fidelity",
      "Fidelity",
    );
    const run = await repository.beginSync(accessSubject, fidelity.id);
    const holdingRepository = new D1HoldingImportRepository(
      database as unknown as D1Database,
    );
    const staged = await holdingRepository.stagePlaidInvestmentsHoldingImport(
      accessSubject,
      {
        objectKey: "holding-imports/synthetic-fidelity.json",
        sha256: "8".repeat(64),
        byteSize: 1_024,
        normalizedFingerprint: "9".repeat(64),
        effectiveDate: "2026-08-08",
        retrievedAt: "2026-08-10T12:00:00.000Z",
        rows: [
          {
            rowNumber: 1,
            naturalKeySha256: "7".repeat(64),
            securityName: "Synthetic Public Company",
            ticker: "SYN",
            securityType: "equity",
            accountLabel: "Fidelity brokerage",
            quantityMicros: 1_500_000,
            costBasisMinor: 10_000,
            marketValueMinor: 12_000,
            observedOn: "2026-08-08",
            currency: "USD",
            issues: [],
          },
        ],
        canonicalScope: {
          connection: { mode: "existing", connectionId: fidelity.id },
          containers: [
            {
              protectedAccountKey: "6".repeat(64),
              displayLabel: "Fidelity brokerage",
              containerKind: "brokerage",
              taxTreatment: "taxable",
              completeness: "complete",
            },
          ],
          rows: [
            {
              sourceRowNumber: 1,
              protectedAccountKey: "6".repeat(64),
              protectedPositionKey: "7".repeat(64),
            },
          ],
        },
      },
    );
    const adjudication =
      await holdingRepository.autoAdjudicatePlaidInvestmentsHoldingImport(
        accessSubject,
        staged.preview.id,
      );
    const wrongRun = await repository.beginSync(accessSubject, robinhood.id);
    await expect(
      repository.completeSync(accessSubject, wrongRun.id, {
        discoveredCount: 1,
        proposedCount: 1,
        importId: staged.preview.id,
      }),
    ).rejects.toThrow("connector sync import household mismatch");
    await repository.failSync(accessSubject, wrongRun.id, "unexpected_failure");
    await repository.completeSync(accessSubject, run.id, {
      discoveredCount: 1,
      proposedCount: 1,
      importId: staged.preview.id,
      adjudication: {
        policyVersion: adjudication.policyVersion,
        autoAppliedCount: adjudication.autoAppliedCount,
        quarantinedCount: adjudication.quarantinedCount,
        preservedPositionCount: adjudication.preservedPositionCount,
        baselineRefreshStatus: "not_needed",
        portfolioBaselineId: null,
      },
    });

    prove(
      { task },
      "The staged import loses provider provenance",
      "The staged preview is the first persisted review boundary",
      String(staged.preview.provider),
      "manual",
      (v) => {
        expect(v).toEqual("plaid_investments");
      },
    );
    await expect(
      repository.getConnectionStatus(accessSubject, fidelity.id),
    ).resolves.toMatchObject({
      status: "ready",
      latestRunStatus: "succeeded",
      latestImportId: null,
      latestAdjudication: {
        importId: staged.preview.id,
        policyVersion: "plaid-investments-holdings-auto-v5",
        autoAppliedCount: 1,
        quarantinedCount: 0,
      },
    });
    expect(
      sqlite
        .prepare(
          `SELECT scope.connection_id, import.provider
           FROM connector_sync_imports link
           JOIN connector_sync_investment_connections scope
             ON scope.sync_run_id = link.sync_run_id
           JOIN holding_imports import ON import.id = link.holding_import_id
           WHERE link.sync_run_id = ?`,
        )
        .get(run.id),
    ).toEqual({
      connection_id: fidelity.id,
      provider: "plaid_investments",
    });
    const snapshotsBefore = sqlite
      .prepare("SELECT COUNT(*) count FROM holding_position_snapshots")
      .get();
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + 1_000);
      const repeated = await repository.beginSync(accessSubject, fidelity.id);
      await repository.completeSync(accessSubject, repeated.id, {
        discoveredCount: 1,
        proposedCount: 0,
        importId: staged.preview.id,
        adjudication: {
          policyVersion: adjudication.policyVersion,
          autoAppliedCount: adjudication.autoAppliedCount,
          quarantinedCount: 0,
          preservedPositionCount: 0,
          baselineRefreshStatus: "not_needed",
          portfolioBaselineId: null,
        },
      });
      expect(
        (await repository.getConnectionStatus(accessSubject, fidelity.id))
          ?.latestAdjudication,
      ).toMatchObject({ reportReused: true, importId: staged.preview.id });
      expect(
        sqlite
          .prepare("SELECT COUNT(*) count FROM holding_position_snapshots")
          .get(),
      ).toEqual(snapshotsBefore);
    } finally {
      vi.useRealTimers();
    }
  });

  it("proves Fidelity account lineage, shared exposure, and baseline behavior end to end", async ({
    task,
  }) => {
    const robinhood = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-robinhood.enc",
      robinhoodItemKey,
      "ins_robinhood",
      "Robinhood",
    );
    const fidelity = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-fidelity.enc",
      fidelityItemKey,
      "ins_fidelity",
      "Fidelity",
    );
    const secondFidelity = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-fidelity-second.enc",
      secondFidelityItemKey,
      "ins_fidelity",
      "Fidelity",
    );
    const holdingImports = new D1HoldingImportRepository(
      database as unknown as D1Database,
    );
    const positionView = new D1InvestmentPositionViewRepository(
      database as unknown as D1Database,
    );
    const exposureView = new D1InvestmentExposureViewRepository(
      database as unknown as D1Database,
    );
    const baselines = new D1PortfolioBaselineRepository(
      database as unknown as D1Database,
    );
    const robinhoodAccount = {
      accountKey: "1".repeat(64),
      positionKey: "2".repeat(64),
      label: "Robinhood brokerage",
      kind: "brokerage" as const,
      taxTreatment: "taxable" as const,
      quantityMicros: 1_000_000,
      marketValueMinor: 100_000,
    };
    const fidelityBrokerage = {
      accountKey: "3".repeat(64),
      positionKey: "4".repeat(64),
      label: "Fidelity brokerage",
      kind: "brokerage" as const,
      taxTreatment: "taxable" as const,
      quantityMicros: 2_000_000,
      marketValueMinor: 200_000,
    };
    const fidelityIra = {
      accountKey: "5".repeat(64),
      positionKey: "6".repeat(64),
      label: "Fidelity Roth IRA",
      kind: "ira" as const,
      taxTreatment: "tax_exempt" as const,
      quantityMicros: 3_000_000,
      marketValueMinor: 300_000,
    };
    const robinhoodInput = sameSecurityInput({
      connectionId: robinhood.id,
      fingerprintCharacter: "7",
      institutionLabel: "Robinhood",
      accounts: [robinhoodAccount],
    });
    const fidelityInput = sameSecurityInput({
      connectionId: fidelity.id,
      fingerprintCharacter: "8",
      institutionLabel: "Fidelity",
      accounts: [fidelityBrokerage, fidelityIra],
    });

    for (const importInput of [robinhoodInput, fidelityInput]) {
      const staged = await holdingImports.stagePlaidInvestmentsHoldingImport(
        accessSubject,
        importInput,
      );
      await expect(
        holdingImports.autoAdjudicatePlaidInvestmentsHoldingImport(
          accessSubject,
          staged.preview.id,
        ),
      ).resolves.toMatchObject({
        autoAppliedCount: importInput.rows.length,
        quarantinedCount: 0,
        preservedPositionCount: 0,
      });
    }

    const initialPositions = await positionView.list(
      accessSubject,
      "2026-08-16T12:00:00.000Z",
    );
    expect(
      initialPositions.connections.map((connection) => connection.id),
    ).toEqual(expect.arrayContaining([fidelity.id, secondFidelity.id]));
    const provingPositions = initialPositions.connections
      .filter((connection) =>
        [robinhood.id, fidelity.id].includes(connection.id),
      )
      .flatMap((connection) =>
        connection.containers.flatMap((container) => container.positions),
      );
    expect(provingPositions).toHaveLength(3);
    expect(
      initialPositions.connections
        .find((connection) => connection.id === fidelity.id)
        ?.containers.map((container) => ({
          kind: container.kind,
          count: container.positions.length,
        })),
    ).toEqual([
      { kind: "brokerage", count: 1 },
      { kind: "ira", count: 1 },
    ]);
    const positionIds = provingPositions.map((position) => position.id).sort();
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count
           FROM holding_position_snapshots snapshot
           JOIN holding_positions position ON position.id = snapshot.position_id
           WHERE position.id IN (?, ?, ?)`,
        )
        .get(...positionIds),
    ).toEqual({ count: 3 });

    const initialExposures = await exposureView.list(
      accessSubject,
      "2026-08-16T12:00:00.000Z",
    );
    const sharedExposure = initialExposures.exposures.find(
      (group) =>
        group.contributions.filter((contribution) =>
          positionIds.includes(contribution.positionId),
        ).length === 3,
    );
    expect(sharedExposure).toMatchObject({
      exposure: {
        exposureKind: "public_instrument",
        resolutionMethod: "strong_identifier",
      },
      totals: [
        {
          currency: "USD",
          allocatedValueMinor: 600_000,
          knownValuePositionCount: 3,
          unknownValuePositionCount: 0,
        },
      ],
    });

    const initialBaseline = await baselines.getState(accessSubject);
    expect(initialBaseline).toMatchObject({
      status: "ready",
      summary: {
        positionCount: 3,
        publicMarketValueMinor: 600_000,
      },
      hasSourceChanges: true,
      canConfirm: true,
    });
    if (
      initialBaseline.sourceRevision === null ||
      initialBaseline.baseForecastSnapshotId === null ||
      initialBaseline.baseForecastSnapshotVersion === null
    ) {
      throw new Error("Expected a confirmable Fidelity proving baseline.");
    }
    await baselines.confirm(accessSubject, {
      sourceRevision: initialBaseline.sourceRevision,
      baseForecastSnapshotId: initialBaseline.baseForecastSnapshotId,
      baseForecastSnapshotVersion: initialBaseline.baseForecastSnapshotVersion,
      otherFiEligibleLiquidMinor: 0,
      duplicateReviewConfirmed: false,
      cashOverlapReviewConfirmed: false,
      changeNote: "Accepted the synthetic multi-institution proof.",
    });

    const repeated = await holdingImports.stagePlaidInvestmentsHoldingImport(
      accessSubject,
      fidelityInput,
    );
    prove(
      { task },
      "An identical observation creates a second review",
      "Replay through the actual connection with existing accepted state",
      repeated.created,
      true,
      (v) => {
        expect(v).toEqual(false);
      },
    );
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count
           FROM holding_position_snapshots snapshot
           JOIN holding_positions position ON position.id = snapshot.position_id
           WHERE position.id IN (?, ?, ?)`,
        )
        .get(...positionIds),
    ).toEqual({ count: 3 });

    const changedInput = sameSecurityInput({
      connectionId: fidelity.id,
      fingerprintCharacter: "9",
      institutionLabel: "Fidelity",
      accounts: [
        {
          ...fidelityBrokerage,
          quantityMicros: 2_500_000,
          marketValueMinor: 250_000,
        },
        fidelityIra,
      ],
    });
    changedInput.effectiveDate = "2026-08-16";
    changedInput.retrievedAt = "2026-08-16T12:00:00.000Z";
    changedInput.rows.forEach((row) => {
      row.observedOn = "2026-08-16";
    });
    const changed = await holdingImports.stagePlaidInvestmentsHoldingImport(
      accessSubject,
      changedInput,
    );
    await expect(
      holdingImports.autoAdjudicatePlaidInvestmentsHoldingImport(
        accessSubject,
        changed.preview.id,
      ),
    ).resolves.toMatchObject({
      autoAppliedCount: 2,
      quarantinedCount: 0,
      preservedPositionCount: 0,
    });
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count
           FROM holding_position_snapshots snapshot
           JOIN holding_positions position ON position.id = snapshot.position_id
           WHERE position.id IN (?, ?, ?)`,
        )
        .get(...positionIds),
    ).toEqual({ count: 5 });
    const changedBaseline = await baselines.getState(accessSubject);
    expect(changedBaseline).toMatchObject({
      status: "ready",
      summary: {
        positionCount: 3,
        publicMarketValueMinor: 650_000,
      },
      hasSourceChanges: true,
    });
    if (
      changedBaseline.sourceRevision === null ||
      changedBaseline.baseForecastSnapshotId === null ||
      changedBaseline.baseForecastSnapshotVersion === null
    ) {
      throw new Error("Expected a revised Fidelity proving baseline.");
    }
    await baselines.confirm(accessSubject, {
      sourceRevision: changedBaseline.sourceRevision,
      baseForecastSnapshotId: changedBaseline.baseForecastSnapshotId,
      baseForecastSnapshotVersion: changedBaseline.baseForecastSnapshotVersion,
      otherFiEligibleLiquidMinor: 0,
      duplicateReviewConfirmed: false,
      cashOverlapReviewConfirmed: false,
      changeNote: "Accepted the revised synthetic Fidelity observation.",
    });

    const partialInput = sameSecurityInput({
      connectionId: fidelity.id,
      fingerprintCharacter: "a",
      institutionLabel: "Fidelity",
      accounts: [fidelityIra],
    });
    partialInput.sha256 = "ab".repeat(32);
    partialInput.normalizedFingerprint = "ac".repeat(32);
    partialInput.effectiveDate = "2026-08-16";
    partialInput.retrievedAt = "2026-08-16T12:30:00.000Z";
    partialInput.rows[0]!.observedOn = "2026-08-16";
    partialInput.canonicalScope.containers = [
      {
        protectedAccountKey: fidelityBrokerage.accountKey,
        displayLabel: fidelityBrokerage.label,
        containerKind: fidelityBrokerage.kind,
        taxTreatment: fidelityBrokerage.taxTreatment,
        completeness: "partial",
      },
      {
        ...partialInput.canonicalScope.containers[0]!,
        completeness: "partial",
      },
    ];
    const partial = await holdingImports.stagePlaidInvestmentsHoldingImport(
      accessSubject,
      partialInput,
    );
    await expect(
      holdingImports.autoAdjudicatePlaidInvestmentsHoldingImport(
        accessSubject,
        partial.preview.id,
      ),
    ).resolves.toMatchObject({
      autoAppliedCount: 0,
      quarantinedCount: 0,
      preservedPositionCount: 0,
    });
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count
           FROM holding_import_quarantines
           WHERE import_id = ? AND reason_code = 'position_not_reported'`,
        )
        .get(partial.preview.id),
    ).toEqual({ count: 0 });
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count
           FROM holding_position_snapshots snapshot
           JOIN holding_positions position ON position.id = snapshot.position_id
           WHERE position.id IN (?, ?, ?)`,
        )
        .get(...positionIds),
    ).toEqual({ count: 5 });
    await expect(baselines.getState(accessSubject)).resolves.toMatchObject({
      status: "current",
      summary: {
        positionCount: 3,
        publicMarketValueMinor: 650_000,
      },
    });

    const reconnected = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-fidelity-reconnected.enc",
      fidelityItemKey,
      "ins_fidelity",
      "Fidelity Investments",
    );
    expect(reconnected).toMatchObject({
      id: fidelity.id,
      previousSecretReference: "connector-secrets/synthetic-fidelity.enc",
    });
    const reconnectedPositions = await positionView.list(
      accessSubject,
      "2026-08-18T12:00:00.000Z",
    );
    expect(
      reconnectedPositions.connections
        .find((connection) => connection.id === fidelity.id)
        ?.containers.flatMap((container) => container.positions)
        .map((position) => position.id)
        .sort(),
    ).toEqual(
      initialPositions.connections
        .find((connection) => connection.id === fidelity.id)
        ?.containers.flatMap((container) => container.positions)
        .map((position) => position.id)
        .sort(),
    );

    const webhook = await repository.claimPlaidWebhookDelivery({
      providerAccountKey: fidelityItemKey,
      signatureSha256: "b".repeat(64),
      bodySha256: "c".repeat(64),
      issuedAt: "2026-08-18T12:00:00.000Z",
      receivedAt: "2026-08-18T12:00:01.000Z",
    });
    expect(webhook.status).toBe("claimed");

    await repository.setConnectionPaused(accessSubject, fidelity.id, true);
    await expect(
      repository.beginSync(accessSubject, fidelity.id),
    ).rejects.toThrow("not active");
    await expect(baselines.getState(accessSubject)).resolves.toMatchObject({
      status: "current",
      summary: {
        positionCount: 3,
        publicMarketValueMinor: 650_000,
      },
    });
    expect(
      (
        await positionView.list(accessSubject, "2026-08-18T12:00:00.000Z")
      ).connections.find((connection) => connection.id === fidelity.id),
    ).toMatchObject({ lifecycleState: "paused" });

    await repository.disconnectConnection(accessSubject, fidelity.id);
    await expect(baselines.getState(accessSubject)).resolves.toMatchObject({
      status: "current",
      summary: {
        positionCount: 3,
        publicMarketValueMinor: 650_000,
      },
    });
    expect(
      (
        await positionView.list(accessSubject, "2026-08-18T12:00:00.000Z")
      ).connections.find((connection) => connection.id === fidelity.id),
    ).toMatchObject({
      lifecycleState: "disconnected",
      containers: [
        expect.objectContaining({ positions: [expect.any(Object)] }),
        expect.objectContaining({ positions: [expect.any(Object)] }),
      ],
    });
    expect(
      sqlite
        .prepare(
          `SELECT credential_reference
           FROM investment_connection_versions
           WHERE connection_id = ?
             AND NOT EXISTS (
               SELECT 1 FROM investment_connection_versions later
               WHERE later.supersedes_version_id =
                     investment_connection_versions.id
             )`,
        )
        .get(fidelity.id),
    ).toEqual({ credential_reference: null });
  });

  it("disconnects and routes webhooks by exact connection", async ({
    task,
  }) => {
    const robinhood = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-robinhood.enc",
      robinhoodItemKey,
      "ins_robinhood",
      "Robinhood",
    );
    const fidelity = await repository.upsertConnection(
      accessSubject,
      "connector-secrets/synthetic-fidelity.enc",
      fidelityItemKey,
      "ins_fidelity",
      "Fidelity",
    );

    const claim = await repository.claimPlaidWebhookDelivery({
      providerAccountKey: fidelityItemKey,
      signatureSha256: "c".repeat(64),
      bodySha256: "d".repeat(64),
      issuedAt: "2026-08-14T12:00:00.000Z",
      receivedAt: "2026-08-14T12:00:01.000Z",
    });
    prove(
      { task },
      "An active connection drops its first delivery",
      "The claim must survive the atomic delivery and scope inserts",
      claim.status,
      "limited",
      (v) => {
        expect(v).toEqual("claimed");
      },
    );
    if (claim.status !== "claimed") {
      throw new Error("Expected a claimed webhook delivery.");
    }
    await expect(
      repository.getPlaidWebhookDelivery(claim.deliveryId),
    ).resolves.toEqual({
      id: claim.deliveryId,
      accessSubject,
      connectionId: fidelity.id,
      status: "received",
    });

    await repository.disconnectConnection(accessSubject, robinhood.id);
    await expect(
      repository.getConnection(accessSubject, robinhood.id),
    ).resolves.toBeNull();
    await expect(
      repository.getConnection(accessSubject, fidelity.id),
    ).resolves.toMatchObject({ id: fidelity.id });
    await expect(
      repository.beginSync(accessSubject, robinhood.id),
    ).rejects.toThrow("not active");
    await expect(
      repository.getConnectionStatus(accessSubject, robinhood.id),
    ).resolves.toMatchObject({ status: "disconnected" });
    await expect(
      repository.getConnectionStatus(accessSubject, fidelity.id),
    ).resolves.toMatchObject({ status: "ready" });
  });
});

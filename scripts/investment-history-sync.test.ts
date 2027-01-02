import { prove } from "./test-support/prove";
import { D1InvestmentPositionViewRepository } from "../packages/database/src/position-read-model";
import { readSources } from "../apps/api/src/agent-api/portfolio";
import { expect, it } from "vitest";
import { build } from "esbuild";
import { D1InvestmentConnectionsRepository } from "../packages/database/src/investment-connections";
import { COST_SUBJECT } from "./test-support/cost-fixtures";
import { createCostDatabase, measureD1 } from "./test-support/d1-cost";
import { z } from "zod";
import {
  InvestmentTransactionsPageSchema,
  InvestmentTransactionSchema,
  InvestmentTaxLotsPageSchema,
} from "../packages/domain/src/investment-history";
import { D1InvestmentHistoryRepository } from "../packages/database/src/investment-history";
const bundle = build({
  entryPoints: ["scripts/test-support/investment-history-sync-worker.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  conditions: ["workerd", "worker", "browser"],
  mainFields: ["browser", "module", "main"],
  external: ["node:*", "cloudflare:*"],
  logLevel: "silent",
}).then((result) => result.outputFiles[0]!.text);
const result = z.object({
  transactionRequests: z.number(),
  statusRequests: z.number(),
  quantity: z.number(),
  connectionId: z.string(),
  syncCost: z.object({
    rowsRead: z.number(),
    rowsWritten: z.number(),
    roundTrips: z.number(),
  }),
  lotTotals: z.object({ reports: z.int(), total: z.int(), complete: z.int() }),
  rawPagesPreserved: z.boolean(),
  historyCost: z.object({ rowsRead: z.number(), rowsWritten: z.number() }),
  reservation: z.object({
    reserved: z.int(),
    bound: z.int(),
    allowed: z.int(),
  }),
  recordedAccountCount: z.number().int().nonnegative(),
  retiredAccountHistoryCount: z.number().int().nonnegative(),
  emptyAccountHistoryCaptured: z.boolean(),
  accountLookupCost: z.object({
    calls: z.number().int().nonnegative(),
    rowsRead: z.number().int().nonnegative(),
    rowsWritten: z.number().int().nonnegative(),
  }),
  accountLookupPlan: z.array(z.string()),
  activity: InvestmentTransactionsPageSchema,
  targets: z.array(InvestmentTransactionSchema),
  lots: InvestmentTaxLotsPageSchema,
});
it("bounds history discovery in the real sync path, retains lots and last successful activity through an outage, and admits a fixed virtual-day capacity atomically", async ({
  task,
}) => {
  const fixture = await createCostDatabase(await bundle);
  try {
    const sync = async (mode: string, database = fixture) => {
      const response = await database.dispatchFetch(
        "https://synthetic-history-sync.invalid",
        { method: "POST", body: JSON.stringify({ mode }) },
      );
      const text = await response.text();
      expect(response.status, text).toBe(200);
      return result.parse(JSON.parse(text));
    };
    const initial = await sync("success");
    expect(initial.transactionRequests).toBe(1);
    expect(initial.statusRequests).toBe(3);
    expect(initial.activity.items).toHaveLength(30);
    expect(initial.activity.context.coverage.status).toBe("complete");
    expect(initial.lots.coverage.status).toBe("complete");
    expect(initial.quantity).toBe(10_000_000);
    expect(initial.syncCost.rowsWritten).toBeLessThan(20000);
    const failed = await sync("outage");
    expect(failed.transactionRequests).toBe(1);
    expect(failed.activity.items).toHaveLength(30);
    expect(failed.activity.context.lastAttemptStatus).toBe("failed");
    expect(failed.activity.context.coverage.lastSuccessfulSyncAt).toBe(
      initial.activity.context.coverage.lastSuccessfulSyncAt,
    );
    expect(failed.quantity).toBe(initial.quantity);
    expect(failed.lots.coverage).toMatchObject({
      status: "complete",
      retainedReportAt: expect.any(String),
    });
    const diagnostics = await readSources(fixture.database, "hh_demo");
    expect(diagnostics.items).toContainEqual(
      expect.objectContaining({
        adapter: "plaid-investments",
        activityAttemptStatus: "failed",
        historyCapturedAt: expect.any(String),
      }),
    );
    const corrected = await sync("correction");
    expect(
      corrected.targets.find((t) => t.providerTransactionId.endsWith("-0")),
    ).toMatchObject({
      revision: 2,
      quantityMicros: 4_000_000,
      presence: "reported",
    });
    expect(
      corrected.targets.find((t) => t.providerTransactionId.endsWith("-1")),
    ).toMatchObject({ revision: 1, presence: "not_in_latest_complete_report" });
    expect(failed.targets.every((t) => t.presence === "reported")).toBe(true);
    expect(corrected.quantity).toBe(initial.quantity);
    console.info(
      JSON.stringify({
        historyBudgetDiagnostics: [initial, failed, corrected].map((run) => ({
          cost: run.historyCost,
          reservation: run.reservation,
        })),
      }),
    );
    for (const run of [initial, failed, corrected]) {
      expect(run.rawPagesPreserved).toBe(true);
      expect(run.historyCost.rowsWritten).toBeLessThanOrEqual(
        run.reservation.bound,
      );
      expect(run.reservation.bound).toBeLessThanOrEqual(
        run.reservation.reserved,
      );
    }
    expect(
      initial.historyCost.rowsWritten +
        failed.historyCost.rowsWritten +
        corrected.historyCost.rowsWritten,
    ).toBeLessThanOrEqual(4000);
    const amended = await createCostDatabase(await bundle);
    try {
      const original = await sync("success", amended);
      const updated = await sync("lot-correction", amended);
      expect(updated.lots.context.holdingsSnapshotId).toBe(
        original.lots.context.holdingsSnapshotId,
      );
      expect(updated.lots.items[0]!.acquiredAt).toBe("2026-02-01T00:00:00Z");
      const missing = await sync("outage", amended);
      expect(missing.lots.coverage.status).toBe("unavailable");
      expect(missing.lots.items).toEqual([]);
    } finally {
      await amended.close();
    }
    const swapped = await createCostDatabase(await bundle);
    try {
      await sync("success", swapped);
      const reassigned = await sync("reassigned", swapped);
      expect(reassigned.lots.coverage.status).toBe("unavailable");
      expect(reassigned.lots.items).toEqual([]);
    } finally {
      await swapped.close();
    }
    const accountLookupReads: number[] = [];
    for (const retiredAccounts of [12, 120]) {
      const bounded = await createCostDatabase(await bundle);
      try {
        const response = await bounded.dispatchFetch(
          "https://synthetic-history-sync.invalid",
          {
            method: "POST",
            body: JSON.stringify({ mode: "bounded", retiredAccounts }),
          },
        );
        expect(response.status, await response.clone().text()).toBe(200);
        const maximum = result.parse(await response.json());
        expect(maximum.transactionRequests).toBe(2);
        expect(maximum.rawPagesPreserved).toBe(true);
        expect(maximum.recordedAccountCount).toBe(2);
        expect(maximum.lotTotals).toEqual({
          reports: 121,
          total: 319,
          complete: 120,
        });
        const measured = measureD1(bounded.database);
        const projected = await new D1InvestmentPositionViewRepository(
          measured.database,
        ).listForHousehold(
          "hh_demo",
          new Date().toISOString(),
          false,
          "current",
        );
        const lots = projected.connections
          .flatMap((c) => c.containers.flatMap((a) => a.positions))
          .filter((p) => p.basisEvidence?.source === "lots");
        expect(lots).toHaveLength(120);
        expect(measured.cost.rowsWritten).toBe(0);
        expect(measured.cost.roundTrips).toBeLessThanOrEqual(9);
        expect(measured.cost.rowsRead).toBeLessThan(24000);
        const sql = [...measured.queries].find((q) =>
          q.includes("investment_history_positions"),
        )!;
        const plan = await bounded.database
          .prepare("EXPLAIN QUERY PLAN " + sql)
          .bind("hh_demo")
          .all<{ detail: string }>();
        expect(
          plan.results.filter((r) =>
            /SCAN (?:basis|investment_history)/u.test(r.detail),
          ),
        ).toEqual([]);
        console.info(
          JSON.stringify({ portfolioBasis: measured.cost, retiredAccounts }),
        );
        expect(maximum.retiredAccountHistoryCount).toBe(0);
        expect(maximum.emptyAccountHistoryCaptured).toBe(true);
        expect(maximum.accountLookupCost.calls).toBe(1);
        expect(maximum.accountLookupCost.rowsRead).toBeLessThanOrEqual(24);
        expect(maximum.accountLookupCost.rowsWritten).toBe(0);
        expect(maximum.accountLookupPlan.join("\n")).not.toMatch(/\bSCAN a\b/u);
        accountLookupReads.push(maximum.accountLookupCost.rowsRead);
        expect(maximum.activity.context.coverage.status).toBe("partial");
        expect(maximum.historyCost.rowsWritten).toBeLessThanOrEqual(
          maximum.reservation.bound,
        );
        expect(maximum.reservation.reserved).toBeLessThanOrEqual(6000);
        expect(maximum.reservation.allowed).toBe(250);
        console.info(
          JSON.stringify({
            investmentHistoryMaximumBudget: maximum.historyCost,
            reservation: maximum.reservation,
            retiredAccounts,
            accountLookupCost: maximum.accountLookupCost,
            accountLookupPlan: maximum.accountLookupPlan,
          }),
        );
      } finally {
        await bounded.close();
      }
    }
    expect(accountLookupReads[1]!).toBeLessThanOrEqual(
      accountLookupReads[0]! + 2,
    );
    const capacity = await createCostDatabase(await bundle);
    try {
      const response = await capacity.dispatchFetch(
        "https://synthetic-history-sync.invalid",
        { method: "POST", body: JSON.stringify({ mode: "capacity" }) },
      );
      expect(response.status, await response.clone().text()).toBe(200);
      const payload: unknown = await response.json();
      const largest = result.parse(payload);
      prove(
        { task },
        "Adding a missing report can overflow a full cloned lot capture",
        "The actual D1 parent and the parsed CSV must share one capacity check",
        z.object({ fullReportRejected: z.boolean() }).parse(payload)
          .fullReportRejected,
        false,
        (value) => {
          expect(value).toBe(true);
        },
      );
      expect(largest.lotTotals).toEqual({
        reports: 121,
        total: 10000,
        complete: 1,
      });
      expect(largest.historyCost.rowsWritten).toBeLessThanOrEqual(
        largest.reservation.bound,
      );
      const large = await capacity.database
        .prepare(
          "SELECT position_id id FROM investment_history_positions WHERE json_extract(lot_coverage_json,'$.lotCount')=10000",
        )
        .first<{ id: string }>();
      const report = await new D1InvestmentHistoryRepository(
        capacity.database,
      ).lotsForPreview("hh_demo", {
        positionId: large!.id,
        sort: "highest_basis",
      });
      expect(report!.items).toHaveLength(10000);
      expect(report!.coverage.knownBasisMinor).toBe(100000);
      console.info(
        JSON.stringify({
          largeLotSync: largest.historyCost,
          reservation: largest.reservation,
        }),
      );
    } finally {
      await capacity.close();
    }
    // Equal start times use the same descending run ID as the sync scheduler.
    await fixture.database.batch([
      fixture.database
        .prepare(
          `INSERT INTO connector_sync_runs(id,household_id,connector_account_id,status,started_at,finished_at,discovered_count,proposed_count,error_code)
      SELECT 'zz-last-synthetic-run',r.household_id,r.connector_account_id,'failed',r.started_at,r.started_at,0,0,'unexpected_failure'
      FROM connector_sync_investment_connections s JOIN connector_sync_runs r ON r.id=s.sync_run_id
      WHERE s.connection_id=? ORDER BY r.started_at DESC,r.id DESC LIMIT 1`,
        )
        .bind(initial.connectionId),
      fixture.database
        .prepare(
          `INSERT INTO connector_sync_investment_connections(id,household_id,sync_run_id,connection_id,created_at,immutable)
      SELECT 'synthetic-linked-run',household_id,id,?,started_at,1 FROM connector_sync_runs WHERE id='zz-last-synthetic-run'`,
        )
        .bind(initial.connectionId),
    ]);
    const tiedSources = await readSources(fixture.database, "hh_demo");
    expect(
      tiedSources.items.find((s) => s.connectionId === initial.connectionId),
    ).toMatchObject({
      syncStatus: "failed",
      failureCode: "unexpected_failure",
      historyForLatestAttempt: "not_admitted",
    });
    const repo = new D1InvestmentHistoryRepository(fixture.database);
    const account = await fixture.database
      .prepare(
        "SELECT r.connector_account_id id FROM connector_sync_investment_connections l JOIN connector_sync_runs r ON r.id=l.sync_run_id WHERE l.connection_id=? LIMIT 1",
      )
      .bind(initial.connectionId)
      .first<{ id: string }>();
    await fixture.database.batch(
      Array.from({ length: 12 }, (_, index) =>
        fixture.database
          .prepare(
            `INSERT INTO connector_sync_runs(id,household_id,connector_account_id,status,started_at,finished_at,discovered_count,proposed_count)
      VALUES(?,'hh_demo',?,'succeeded','2026-10-01T00:00:00Z','2026-10-01T00:00:00Z',0,0)`,
          )
          .bind("synthetic-history-admission-" + index, account!.id),
      ),
    );
    await fixture.database
      .prepare(
        `INSERT INTO connector_sync_investment_connections(id,household_id,sync_run_id,connection_id,created_at,immutable)
       SELECT 'test-link-'||id,household_id,id,?,started_at,1 FROM connector_sync_runs WHERE id LIKE 'synthetic-history-admission-%'`,
      )
      .bind(initial.connectionId)
      .run();
    const claims = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        repo.admit(
          "synthetic-access-subject",
          initial.connectionId,
          "synthetic-history-admission-" + index,
          "2026-10-01T12:00:00Z",
          { baseWriteCost: 14, maxTransactions: 0 },
        ),
      ),
    );
    expect(claims.filter(Boolean)).toHaveLength(3);
    expect(
      await repo.admit(
        "synthetic-access-subject",
        initial.connectionId,
        "synthetic-history-admission-0",
        "2026-10-01T12:01:00Z",
      ),
    ).toBeNull();
    expect(
      await repo.admit(
        "synthetic-access-subject",
        initial.connectionId,
        "synthetic-history-admission-" + claims.findIndex((claim) => !claim),
        "2026-10-02T12:00:00Z",
      ),
    ).not.toBeNull();
    console.info(
      JSON.stringify({
        investmentHistorySyncBudget: {
          initial: initial.syncCost,
          failure: failed.syncCost,
          correction: corrected.syncCost,
          historyOnly: [
            initial.historyCost,
            failed.historyCost,
            corrected.historyCost,
          ],
          maximumAdditionalDailyWrites: 12000,
          additionalProviderCallsPerCapture: 3,
          maxCapturesPerUtcDay: 3,
        },
      }),
    );
  } finally {
    await fixture.close();
  }
}, 45_000);

it("protects the daily history budget for both active brokerages in either sync order", async ({
  task,
}) => {
  for (const largeFirst of [true, false]) {
    const fixture = await createCostDatabase(await bundle);
    try {
      const sync = async (large: boolean, repeat = false) => {
        const response = await fixture.dispatchFetch(
          "https://synthetic-history-sync.invalid",
          {
            method: "POST",
            body: JSON.stringify({
              source: large ? "primary" : "peer",
              mode: large && !repeat ? "bounded" : "success",
            }),
          },
        );
        expect(response.status, await response.clone().text()).toBe(200);
        return response.json();
      };
      const first = result.parse(await sync(largeFirst));
      expect(first.reservation.reserved).toBeLessThanOrEqual(6000);
      const sources = async () =>
        (await readSources(fixture.database, "hh_demo")).items;
      expect(
        (await sources()).find((s) => s.connectionId === first.connectionId)
          ?.historyForLatestAttempt,
      ).toBe("captured");
      expect(await sync(largeFirst, true)).toEqual({
        admitted: false,
        transactionRequests: 0,
        statusRequests: 2,
      });
      const second = result.parse(await sync(!largeFirst));
      expect(first.connectionId).not.toBe(second.connectionId);
      const [large, small] = largeFirst ? [first, second] : [second, first];
      expect(large.lotTotals.total).toBe(319);
      expect(small.lotTotals.total).toBe(120);
      expect(large.activity.context.coverage.status).toBe("partial");
      expect(small.activity.context.coverage.status).toBe("complete");
      expect(large.reservation.reserved).toBe(large.reservation.bound);
      for (const run of [first, second]) {
        expect(run.historyCost.rowsWritten).toBeLessThanOrEqual(
          run.reservation.bound,
        );
        expect(run.reservation.bound).toBeLessThanOrEqual(
          run.reservation.reserved,
        );
      }
      prove(
        { task },
        "Two admitted brokerages exceed the shared daily allowance",
        "Sum the actual reservations in both sync orders before accepting another capture",
        first.reservation.reserved + second.reservation.reserved,
        12001,
        (total) => {
          expect(total).toBeLessThanOrEqual(12000);
        },
      );
      expect(second.reservation.reserved).toBeLessThanOrEqual(6000);
      expect([large.reservation.allowed, small.reservation.allowed]).toEqual([
        250, 250,
      ]);
      const diagnostics = await sources();
      expect(
        diagnostics.find((s) => s.connectionId === first.connectionId),
      ).toMatchObject({
        historyForLatestAttempt: "not_admitted",
        historyCapturedAt: expect.any(String),
      });
      expect(
        diagnostics.find((s) => s.connectionId === second.connectionId)
          ?.historyForLatestAttempt,
      ).toBe("captured");
      console.info(
        JSON.stringify({
          sharedHistoryBudget: [first, second].map((run) => ({
            reservation: run.reservation,
            cost: run.historyCost,
          })),
        }),
      );
    } finally {
      await fixture.close();
    }
  }
}, 45_000);

it("counts only active connections and retains unsettled reservations under competing history claims", async ({
  task,
}) => {
  const fixture = await createCostDatabase();
  try {
    const other = "synthetic-other-subject";
    await fixture.execute(`INSERT INTO users VALUES ('history-other-user','synthetic-other-subject','other@example.invalid','Synthetic Other','2026-09-01');
    INSERT INTO households VALUES ('history-other','history-other-user','Synthetic Other','USD','2026-09-01');`);
    const connections = new D1InvestmentConnectionsRepository(fixture.database);
    const start = async (key: string, subject = COST_SUBJECT) => {
      const connection = await connections.upsertConnection(
        subject,
        "synthetic-reference-" + key,
        key.repeat(64),
        "synthetic-" + key,
        "Synthetic brokerage",
      );
      const run = await connections.beginSync(subject, connection.id);
      return { subject, connectionId: connection.id, runId: run.id };
    };
    const first = await start("a");
    const second = await start("b");
    const third = await start("c", other);
    const revoked = await start("d");
    await connections.disconnectConnection(
      revoked.subject,
      revoked.connectionId,
    );
    const meter = measureD1(fixture.database);
    const repo = new D1InvestmentHistoryRepository(meter.database);
    const claim = (request: typeof first, baseWriteCost = 14) =>
      repo.admit(
        request.subject,
        request.connectionId,
        request.runId,
        "2026-10-03T00:00:00Z",
        { baseWriteCost, maxTransactions: 250 },
      );
    expect(await claim(revoked)).toBeNull();
    expect(await claim({ ...first, subject: other })).toBeNull();
    expect(await claim({ ...first, runId: second.runId })).toBeNull();
    expect(meter.cost.rowsWritten).toBe(0);
    const denialReads: number[] = [];
    for (const versions of [12, 120]) {
      await fixture.database
        .prepare(
          `INSERT INTO investment_connection_versions
        SELECT 'synthetic-version-'||j.value, v.household_id, v.connection_id, j.value,
          v.institution_key, v.institution_label, v.lifecycle_state, v.credential_reference,
          CASE WHEN j.value=v.version+1 THEN v.id ELSE 'synthetic-version-'||(j.value-1) END,
          v.recorded_by_user_id, v.recorded_at, 1
        FROM (SELECT * FROM investment_connection_versions WHERE connection_id=? ORDER BY version DESC LIMIT 1) v
        CROSS JOIN json_each(?) j WHERE j.value>v.version ORDER BY j.value`,
        )
        .bind(
          third.connectionId,
          JSON.stringify(Array.from({ length: versions }, (_, i) => i + 1)),
        )
        .run();
      meter.reset();
      expect(await claim(first, 4001)).toBeNull();
      expect(meter.cost).toMatchObject({ roundTrips: 1, rowsWritten: 0 });
      denialReads.push(meter.cost.rowsRead);
    }
    expect(denialReads[1]!).toBeLessThanOrEqual(denialReads[0]! + 2);
    expect(Math.max(...denialReads)).toBeLessThan(40);
    meter.reset();
    const results = await Promise.all(
      [first, second, third].map((request) => claim(request)),
    );
    expect(results.map((r) => r?.transactionLimit).sort()).toEqual([
      199, 199, 199,
    ]);
    expect(meter.cost.roundTrips).toBe(3);
    expect(meter.cost.rowsRead).toBeLessThan(200);
    console.info(
      JSON.stringify({ historyAdmissionRace: meter.cost, denialReads }),
    );
    for (const source of [first, second, third])
      await connections.disconnectConnection(
        source.subject,
        source.connectionId,
      );
    const solo = await start("e");
    expect(await claim(solo)).toBeNull();
    // Two unsettled reservations consume all writes, even with a third slot.
    const nextDay = async (source: typeof solo) =>
      repo.admit(
        source.subject,
        source.connectionId,
        source.runId,
        "2026-10-04T00:00:00Z",
        { baseWriteCost: 1000, maxTransactions: 250 },
      );
    expect(await nextDay(solo)).toEqual({ transactionLimit: 250 });
    const peer = await start("f");
    expect(await nextDay(peer)).toEqual({ transactionLimit: 250 });
    const spare = await start("0");
    prove(
      { task },
      "A third admission spends an unsettled reservation",
      "Require D1 to refuse another claim while two unfinalized runs hold all writes",
      await nextDay(spare),
      { transactionLimit: 1 },
      (claim) => {
        expect(claim).toBeNull();
      },
    );
    const overbook = (day: string, extra: number) =>
      fixture.database
        .prepare(
          `INSERT INTO investment_history_admissions
        (run_id, household_id, connection_id, utc_day, admitted_at, reserved_writes, transaction_limit, extra_reserved_writes)
        VALUES(?, 'hh_demo', ?, ?, ?, 4000, 250, ?)`,
        )
        .bind(spare.runId, spare.connectionId, day, day + "T00:01:00Z", extra)
        .run();
    await expect(overbook("2026-10-04", 1000)).rejects.toThrow(
      "write capacity exhausted",
    );
    await expect(overbook("2026-10-05", 2001)).rejects.toThrow(
      "invalid investment history reservation",
    );
    await connections.disconnectConnection(peer.subject, peer.connectionId);
    expect(
      await repo.admit(
        spare.subject,
        spare.connectionId,
        spare.runId,
        "2026-10-05T00:02:00Z",
        { baseWriteCost: 1020, maxTransactions: 250 },
      ),
    ).toEqual({ transactionLimit: 249 });
  } finally {
    await fixture.close();
  }
});
it("continues a capped report with protected evidence and binds older CSV activity and missing lots to their account", async ({
  task,
}) => {
  const { parseBrokerageActivity } =
    await import("../packages/connectors/src/brokerage-history");
  const native =
    "Activity Date,Process Date,Settle Date,Instrument,Description,Trans Code,Quantity,Price,Amount\r\n";
  const fill =
    '03/01/2011,,,SYN,"Synthetic, USD",Buy,0.12345678,$10.00,($1.23)\r\n';
  const parse = (text: string) =>
    parseBrokerageActivity(new TextEncoder().encode(native + text));
  const { entries } = parse(fill + fill);
  expect(entries[0]!.identity).not.toEqual(entries[1]!.identity);
  const reformatted = fill
    .replace("Buy", "BUY")
    .replace("0.12345678", "0.1234567800");
  expect(parse(reformatted + reformatted).entries).toEqual(entries);
  expect(parse(fill.replace("78,", "79,")).entries[0]!.identity).not.toEqual(
    entries[0]!.identity,
  );
  expect(entries[0]!.financial).toMatchObject({
    cashDeltaMinor: -123,
    quantityMicros: 123457,
    sourceQuantityDecimal: "0.12345678",
    quantityPrecision: "rounded_to_millionths",
  });
  expect(() => parse(fill.replace("Buy", "Unknown"))).toThrow();
  expect(() => parse(fill.replace("$1.23", "$1.231"))).toThrow();
  const fixture = await createCostDatabase(await bundle);
  try {
    const sync = async (mode: string) => {
      const response = await fixture.dispatchFetch(
        "https://synthetic-history-sync.invalid",
        { method: "POST", body: JSON.stringify({ mode }) },
      );
      expect(response.status, await response.clone().text()).toBe(200);
      return response.json();
    };
    const value = z
      .object({
        initial: z.int(),
        reported: z.int(),
        cost: z.object({
          rowsRead: z.int(),
          rowsWritten: z.int(),
          roundTrips: z.int(),
        }),
        bound: z.int(),
      })
      .passthrough()
      .parse(await sync("backfill"));
    prove(
      { task },
      "The second page is silently dropped",
      "Real D1 heads and signed-in history pagination determine visibility",
      value.reported,
      value.initial,
      (n) => {
        expect(n).toBe(321);
      },
    );
    expect(value).toMatchObject({
      initial: 250,
      total: 322,
      coverage: "complete",
      corrupt: true,
      swapped: true,
      overlap: true,
      stale: true,
      imported: "applied",
      duplicate: "current",
      conflict: true,
      mismatch: true,
      basis: 1000,
    });
    expect(value.cost.rowsWritten).toBeLessThanOrEqual(value.bound);
    expect(value.cost.rowsRead).toBeLessThan(16000);
    expect(value.cost.roundTrips).toBeLessThanOrEqual(7);
    console.info(
      JSON.stringify({ replayCost: value.cost, bound: value.bound }),
    );
    const next = result.parse(await sync("resume"));
    expect(next.activity.context.coverage.status).toBe("complete");
    expect(next.historyCost.rowsWritten).toBeLessThanOrEqual(
      next.reservation.bound,
    );
    expect(
      next.targets.find(
        (t) => t.providerTransactionId === "synthetic-history-transaction-0",
      ),
    ).toMatchObject({ revision: 2, quantityMicros: 4000000 });
  } finally {
    await fixture.close();
  }
}, 45000);
it("checks the deployed Preview revision and private document binding before uploading brokerage files", async ({
  task,
}) => {
  const { previewHistoryTarget } = await import("./brokerage-history");
  const sha = "a".repeat(40);
  const target = async (
    script = "keel-preview-api",
    managed = false,
    custom = false,
    revision = sha,
  ) => {
    const read = (path: string) => {
      switch (path) {
        case "/workers/scripts/keel-preview-api/settings":
          return {
            bindings: [
              { name: "DEPLOYED_GIT_SHA", type: "plain_text", text: revision },
              { name: "ENVIRONMENT", type: "plain_text", text: "preview" },
              {
                name: "DOCUMENTS",
                type: "r2_bucket",
                bucket_name: "synthetic-private",
              },
              {
                name: "INGESTION_QUEUE",
                type: "queue",
                queue_name: "keel-preview-ingestion",
              },
            ],
          };
        case "/queues":
          return [
            {
              queue_name: "keel-preview-ingestion",
              queue_id: "a".repeat(32),
              consumers: [{ type: "worker", script }],
            },
          ];
        case "/r2/buckets/synthetic-private/domains/managed":
          return { enabled: managed };
        case "/r2/buckets/synthetic-private/domains/custom":
          return { domains: custom ? [{}] : [] };
        case "/r2/buckets":
          return { buckets: [{ name: "keel-preview-stale-documents" }] };
        default:
          throw new Error("Unexpected destination.");
      }
    };
    return previewHistoryTarget(
      (path) => Promise.resolve(read(path)),
      sha,
      true,
    );
  };
  prove(
    { task },
    "A guessed bucket receives a private CSV",
    "Synthetic Cloudflare settings test the CLI without uploading any bytes",
    (await target()).bucket,
    "keel-preview-stale-documents",
    (b) => {
      expect(b).toBe("synthetic-private");
    },
  );
  await expect(target("another-service")).rejects.toThrow();
  await expect(target(undefined, true)).rejects.toThrow();
  await expect(target(undefined, false, true)).rejects.toThrow();
  await expect(
    target(undefined, false, false, "b".repeat(40)),
  ).rejects.toThrow();
});

it("preserves calendar dates and exact remainders in unshifted plan exports", async ({
  task,
}) => {
  const { refreshPlan } =
    await import("../packages/domain/src/investment-history");
  const { parseNetBenefits } =
    await import("../packages/connectors/src/brokerage-history");
  const statement = {
    planNumber: "sample",
    fund: "Example",
    ticker: "DEMO",
    firstPurchaseOn: "2024-12-31",
    lastActivityOn: "2025-01-02",
    asOf: "2025-01-02",
    quantityMicros: 2999999,
    costBasisMinor: 299,
    dateOffsetDays: 0,
    activityCount: 4,
  };
  const input = [
    "12/31/2024,Example,sample,Exchange In,,Example,,,1,1",
    "1/1/2025,Example,sample,Contribution,,Example,,,2,2",
    "1/2/2025,Example,sample,Fees,,Example,,,-0.000001,-0.02",
    "1/2/2025,Example,sample,Realized Gain/Loss,,Example,,,0,0.01",
  ];
  const parse = (rows: string[]) =>
    parseNetBenefits(
      new TextEncoder().encode(
        JSON.stringify({
          statement,
          csv: [
            "Date,Plan name,Plan number,Transaction type,Transaction description,Investment,Source,Contributed by,Shares/units,Amount",
            ...rows,
          ].join("\n"),
        }),
      ),
      "test",
      "2025-01-03T00:00:00Z",
    );
  const report = parse(input);
  prove(
    { task },
    "A correct CSV receives a second calendar shift",
    "Date parsing must preserve an explicitly verified unshifted export",
    report.lots[0]!.acquiredOn,
    "2025-01-01",
    (day) => {
      expect(day).toBe("2024-12-31");
    },
  );
  expect(report.lots).toMatchObject([
    { quantityMicros: 1000000, costBasisMinor: 100 },
    { quantityMicros: 1999999, costBasisMinor: 199 },
  ]);
  // Same-day fee gains and zero-quantity account cash must stay paired.
  const event = (
    index: number,
    postedOn: string,
    type: string,
    subtype: string,
    quantityMicros: number,
    cashDeltaMinor: number,
  ) => ({
    postedOn,
    type,
    subtype,
    quantityMicros,
    cashDeltaMinor,
    fingerprint: index.toString(16).padStart(64, "0"),
    feesMinor: 0,
    quantityPrecision: "exact_millionths",
    currency: "USD",
    securityId: null,
    positionId: null,
  });
  const opening = [
    event(1, "2024-12-31", "buy", "buy", 1000000, -100),
    event(2, "2025-01-01", "cash", "contribution", 2000000, 200),
    event(3, "2025-01-02", "fee", "miscellaneous fee", -1, -2),
    event(4, "2025-01-02", "cash", "deposit", 0, 1),
  ];
  const received = {
    statement: report,
    transactions: opening,
    from: "2024-01-01",
    asOf: "2025-01-03",
    evidenceId: "sync",
    prior: { statementId: "test" },
    sameSnapshot: true,
    quantityMicros: 2999999,
  };
  const verified = refreshPlan(received);
  expect(verified.estimate.refresh?.matchesStatementSnapshot).toBe(true);
  expect(verified.estimate.lots).toEqual(report.lots);
  const later = [
    event(5, "2025-01-04", "cash", "dividend", 1000000, 180),
    event(6, "2025-01-04", "fee", "miscellaneous fee", -10, -8),
    event(7, "2025-01-04", "cash", "withdrawal", 0, -2),
  ];
  const rolled = {
    ...received,
    prior: verified.plan,
    from: "2025-01-01",
    asOf: "2025-01-04",
    transactions: [...opening.slice(1), ...later].reverse(),
    quantityMicros: 3999989,
    sameSnapshot: false,
  };
  const extended = refreshPlan(rolled);
  expect(() =>
    refreshPlan({
      ...rolled,
      statement: { ...report, summary: { ...report.summary, feeSales: 0 } },
    }),
  ).toThrow("No statement precedent");
  expect(extended.estimate.refresh).toMatchObject({
    costBasisMinor: 469,
    feeSales: 2,
    additionalActivityCount: 3,
  });
  expect(refreshPlan({ ...rolled, prior: extended.plan })).toEqual(extended);
  expect(() => refreshPlan({ ...rolled, prior: received.prior })).toThrow(
    /window/,
  );
  expect(() => refreshPlan({ ...rolled, from: "2025-01-03" })).toThrow(
    /window/,
  );
  expect(() =>
    refreshPlan({ ...rolled, transactions: rolled.transactions.slice(0, -1) }),
  ).toThrow(/changed/);
  expect(() =>
    refreshPlan({ ...rolled, transactions: rolled.transactions.slice(1) }),
  ).toThrow(/pairing/);
  expect(() =>
    refreshPlan({
      ...rolled,
      transactions: [
        ...rolled.transactions,
        event(8, "2025-01-02", "cash", "deposit", 0, 1),
      ],
    }),
  ).toThrow(/Unverified/);
  expect(() =>
    refreshPlan({
      ...rolled,
      transactions: [
        ...rolled.transactions,
        { ...later[0], securityId: "second" },
      ],
    }),
  ).toThrow(/Ambiguous/);
  expect(() =>
    refreshPlan({
      ...received,
      transactions: [
        { ...opening[0], cashDeltaMinor: -110 },
        ...opening.slice(1),
      ],
    }),
  ).toThrow(/totals/);
  expect(() =>
    refreshPlan({ ...received, transactions: [...opening, ...opening] }),
  ).toThrow(/Ambiguous/);
  expect(() =>
    refreshPlan({
      ...received,
      transactions: [
        ...opening,
        event(9, "2025-01-03", "sell", "sell", -10, 20),
      ],
    }),
  ).toThrow(/Unrecognized/);
  expect(() =>
    refreshPlan({
      ...received,
      transactions: [
        ...opening,
        event(9, "2025-01-04", "cash", "dividend", 10, 20),
      ],
    }),
  ).toThrow(/Unsettled/);
  expect(parse([...input].reverse())).toEqual(report);
  expect(() =>
    parse(
      input.map((r) =>
        r.replace(
          "1/2/2025,Example,sample,Fees",
          "1/1/2025,Example,sample,Fees",
        ),
      ),
    ),
  ).toThrow(/pairing/);
  expect(() =>
    parse(input.map((r) => r.replace("0.000001", "0.0000011"))),
  ).toThrow(/precision/);
  expect(() =>
    parse(input.map((r) => r.replace("Contribution", "Exchange Out"))),
  ).toThrow();
  expect(() => parse([...input, input[0]!])).toThrow();
});

it("reconciles plan statements separately from broker coverage and retains estimates only for the matching snapshot", async ({
  task,
}) => {
  const fixture = await createCostDatabase(await bundle);
  try {
    const sync = async (mode: string) => {
      const response = await fixture.dispatchFetch(
        "https://synthetic-history-sync.invalid",
        { method: "POST", body: JSON.stringify({ mode }) },
      );
      expect(response.status, await response.clone().text()).toBe(200);
      return response.json();
    };
    const value = z
      .object({
        result: z.literal("applied"),
        cost: z.object({
          roundTrips: z.int(),
          rowsRead: z.int(),
          rowsWritten: z.int(),
        }),
        wrong: z.array(z.boolean()),
        lots: InvestmentTaxLotsPageSchema,
        bound: z.int(),
        repeated: z.boolean(),
      })
      .parse(await sync("netbenefits"));
    const { lots, cost, bound } = value;
    console.info(JSON.stringify({ planImport: cost, bound }));
    expect(value.wrong).toEqual([true, true, true, true]);
    expect(value.repeated).toBe(true);
    expect(cost.rowsWritten).toBeLessThanOrEqual(bound);
    expect(cost.rowsRead).toBeLessThan(12000);
    expect(cost.roundTrips).toBeLessThanOrEqual(4);
    prove(
      { task },
      "Estimates passed as reported tax lots",
      "Real capture and readback exercise the broker coverage projection",
      lots.coverage.status,
      "complete",
      (s) => {
        expect(s).toBe("unavailable");
      },
    );
    expect(lots.items).toEqual([]);
    expect(lots.estimate?.lots).toHaveLength(3);
    expect(lots.estimate?.lots).toMatchObject([
      {
        origin: "estimated",
        acquiredOn: "2024-03-01",
        quantityMicros: 5400000,
        costBasisMinor: 5400,
      },
      {
        origin: "estimated",
        acquiredOn: "2024-03-02",
        quantityMicros: 3600000,
        costBasisMinor: 3600,
      },
      {
        origin: "estimated",
        acquiredOn: "2024-03-04",
        quantityMicros: 1000000,
        costBasisMinor: 876,
      },
    ]);
    const positionId = lots.context.positionId!;
    const { currentPosition } =
      await import("../apps/api/src/agent-api/resources");
    const position = await currentPosition(
      fixture.database,
      "hh_demo",
      positionId,
    );
    expect(position?.costBasisMinor).toBe(9876);
    expect(position?.basisSupplement).toEqual(lots.estimate?.summary);
    const preview = await new D1InvestmentHistoryRepository(
      fixture.database,
    ).lotsForPreview("hh_demo", { positionId });
    expect(preview?.items).toEqual([]);
    expect(preview).not.toHaveProperty("estimate");
    const refreshed = InvestmentTaxLotsPageSchema.parse(
      await new D1InvestmentHistoryRepository(fixture.database).taxLots(
        "hh_demo",
        { positionId },
      ),
    );
    expect(refreshed.context.readContextId).not.toBe(
      lots.context.readContextId,
    );
    expect(refreshed.estimate).toEqual(lots.estimate);
    const replacement = InvestmentTaxLotsPageSchema.parse(
      await sync("supersede-plan"),
    );
    expect(replacement.coverage.status).toBe("complete");
    expect(replacement.estimate).toBeUndefined();
    const after = InvestmentTaxLotsPageSchema.parse(
      await new D1InvestmentHistoryRepository(fixture.database).taxLots(
        "hh_demo",
        { positionId },
      ),
    );
    expect(after.context.readContextId).not.toBe(
      replacement.context.readContextId,
    );
    expect(after.estimate).toBeUndefined();
  } finally {
    await fixture.close();
  }
}, 45000);

async function projectedBasis(db: D1Database, positionId: string) {
  const view = await new D1InvestmentPositionViewRepository(
    db,
  ).listForHousehold("hh_demo", new Date().toISOString(), false, "current");
  return view.connections
    .flatMap((c) => c.containers.flatMap((a) => a.positions))
    .find((p) => p.id === positionId)?.basisEvidence;
}
it("retains manual investment evidence separately from an empty broker report", async ({
  task,
}) => {
  const fixture = await createCostDatabase(await bundle);
  try {
    const response = await fixture.dispatchFetch(
      "https://synthetic-history-sync.invalid",
      { method: "POST", body: JSON.stringify({ mode: "reviewed-basis" }) },
    );
    const result = z
      .object({
        applied: z.literal("applied"),
        rejected: z.literal(true),
        positionId: z.string(),
      })
      .parse(await response.json());
    const evidence = await projectedBasis(fixture.database, result.positionId);
    prove(
      { task },
      "Manual investment cost lost in the account head",
      "Actual D1 capture and the current position read must agree without inventing tax lots",
      evidence?.amountMinor,
      undefined,
      (n) => {
        expect(n).toBe(6850);
      },
    );
    const preview = await new D1InvestmentHistoryRepository(
      fixture.database,
    ).lotsForPreview("hh_demo", { positionId: result.positionId });
    expect(preview?.items).toEqual([]);
  } finally {
    await fixture.close();
  }
}, 45000);
it("replays a verified retirement statement on price changes and withholds ambiguous or incomplete refreshes", async ({
  task,
}) => {
  const { currentPosition } =
    await import("../apps/api/src/agent-api/resources");
  const cost = z.object({ rowsRead: z.int(), rowsWritten: z.int() });
  for (const mode of [
    "plan-price",
    "plan-same",
    "plan-rounded",
    "plan-race",
    "plan-outage",
    "plan-mismatch",
    "plan-second-fund",
  ]) {
    const db = await createCostDatabase(await bundle);
    try {
      const sync = async (mode: string) => {
        const r = await db.dispatchFetch(
          "https://synthetic-history-sync.invalid",
          { method: "POST", body: JSON.stringify({ mode }) },
        );
        expect(r.status, await r.clone().text()).toBe(200);
        return r.json();
      };
      const initial = z
        .object({
          result: z.literal("applied"),
          lots: InvestmentTaxLotsPageSchema,
        })
        .parse(await sync("plan-start")).lots;
      const subsequent = async (mode: string) => {
        const r = z
          .object({
            lots: InvestmentTaxLotsPageSchema,
            transactionRequests: z.literal(1),
            historyCost: cost,
            reservation: z.object({ bound: z.int(), reserved: z.int() }),
            lookup: cost.extend({ calls: z.literal(1) }),
            explain: z.array(z.string()),
          })
          .parse(await sync(mode));
        console.info(
          JSON.stringify({
            mode,
            cost: r.historyCost,
            lookup: r.lookup,
            bound: r.reservation.bound,
          }),
        );
        expect(r.lookup.rowsWritten).toBe(0);
        expect(r.lookup.rowsRead).toBeLessThan(30);
        expect(
          r.explain.filter(
            (l) => l.includes("SCAN ") && !l.includes("VIRTUAL TABLE"),
          ),
        ).toEqual([]);
        expect(r.historyCost.rowsWritten).toBeLessThanOrEqual(
          r.reservation.bound,
        );
        expect(r.reservation.bound).toBeLessThanOrEqual(r.reservation.reserved);
        expect(
          r.lots.context.holdingsSnapshotId ===
            initial.context.holdingsSnapshotId,
        ).toBe(mode.startsWith("plan-same"));
        expect(r.lots.items).toEqual([]);
        return r.lots;
      };
      const next = await subsequent(mode);
      if (mode === "plan-race") {
        expect(next.context.readContextId).toBe(initial.context.readContextId);
        expect(next.estimate).toBeUndefined();
        continue;
      }
      if (mode === "plan-same") {
        expect(next.estimate?.refresh?.matchesStatementSnapshot).toBe(true);
        const retained = await subsequent("plan-same-outage");
        expect(retained.context.lastAttemptStatus).toBe("failed");
        expect(retained.estimate).toEqual(initial.estimate);
        expect(retained.coverage.estimateStatus).toBe("incomplete_activity");
        expect(
          await projectedBasis(db.database, initial.context.positionId!),
        ).toMatchObject({ source: "statement", amountMinor: 9876 });
        const owner = await currentPosition(
          db.database,
          "hh_demo",
          initial.context.positionId!,
        );
        expect(owner?.basisSupplement).toEqual(initial.estimate?.summary);
        expect(owner?.costBasisMinor).toBe(9876);
        expect(owner?.estimatedBasis).toBeUndefined();
        continue;
      }
      if (mode === "plan-price") {
        prove(
          { task },
          "Price changes discard validated statement lots",
          "Real sync replays all acquisitions and the fee against the immutable statement",
          next.estimate?.lots,
          undefined,
          (value) => {
            expect(value).toEqual(initial.estimate!.lots);
          },
        );
        expect(next.estimate?.refresh).toMatchObject({
          costBasisMinor: 9876,
          evidenceId: next.context.readContextId,
          additionalActivityCount: 0,
        });
      } else {
        expect(next.estimate).toBeUndefined();
        expect(next.coverage.estimateStatus).toBe(
          mode === "plan-outage" ? "incomplete_activity" : "needs_review",
        );
      }
      if (mode === "plan-second-fund") {
        // A missing-cash inventory can retain the second holding even when
        // the provider omits it. Account-level activity stays ambiguous.
        const ambiguous = await subsequent("plan-grow");
        expect(ambiguous.estimate).toBeUndefined();
        expect(ambiguous.coverage.estimateStatus).toBe("needs_review");
        continue;
      }
      const grown = await subsequent("plan-grow");
      expect(grown.estimate?.lots).toHaveLength(123);
      expect(grown.estimate?.summary).toEqual(initial.estimate?.summary);
      expect(grown.estimate?.refresh).toMatchObject({
        costBasisMinor: 735876,
        quantityMicros: 130000000,
        additionalActivityCount: 120,
      });
      const owner = await currentPosition(
        db.database,
        "hh_demo",
        initial.context.positionId!,
      );
      expect(owner?.estimatedBasis).toEqual(grown.estimate?.refresh);
      if (mode === "plan-price") {
        const basis = await projectedBasis(
          db.database,
          initial.context.positionId!,
        );
        expect(basis).toMatchObject({
          source: "activity",
          amountMinor: 735876,
          quantityMicros: 130000000,
        });
      }
      expect(owner?.basisSupplement).toBeUndefined();
      expect(owner?.costBasisMinor).toBeNull();
      const preview = await new D1InvestmentHistoryRepository(
        db.database,
      ).lotsForPreview("hh_demo", { positionId: initial.context.positionId! });
      expect(preview?.items).toEqual([]);
      expect(preview).not.toHaveProperty("estimate");
    } finally {
      await db.close();
    }
  }
}, 45000);

it("atomically replaces a same-company manual estimate with a reviewed pending distribution", async ({
  task,
}) => {
  const fixture = await createCostDatabase();
  const db = fixture.database,
    subject = COST_SUBJECT;
  try {
    const { seedPositionLinks, LINK_DEMO_CASES } =
      await import("./seed-position-links");
    const { D1ManualHoldingRepository } =
      await import("../packages/database/src/manual-holdings");
    const { D1HoldingsPageRepository } =
      await import("../packages/database/src/holdings-page");
    const { D1PortfolioBaselineRepository } =
      await import("../packages/database/src/portfolio-baseline");
    const { D1PositionPurchaseRepository } =
      await import("../packages/database/src/position-purchases");
    const repository = new D1ManualHoldingRepository(db, {
      put: () => Promise.resolve(null),
    });
    async function holding(id: string) {
      const page = await new D1HoldingsPageRepository(db).getPage(
        subject,
        "configuration_required",
      );
      return { page, holding: page.holdings.find((h) => h.id === id)! };
    }
    type InvestmentHistoryCapture = Parameters<
      InstanceType<typeof D1InvestmentHistoryRepository>["record"]
    >[1];
    const { prepareStockReceipt } =
      await import("../packages/database/src/stock-receipts");
    const { publicInventoryCostInput } =
      await import("./test-support/public-inventory-cost-worker");
    const { D1HoldingImportRepository } =
      await import("../packages/database/src/holding-imports");
    const { AcceptDistributionsSchema } =
      await import("../packages/domain/src/position-purchases");
    await seedPositionLinks(
      db,
      1,
      false,
      LINK_DEMO_CASES.filter((c) => c.name === "Demo Atlas AI source"),
    );
    const company = (await repository.options(subject)).companies.find(
      (c) => c.name === "Demo Atlas AI",
    )!;
    const manual = await repository.create(subject, {
      submissionId: crypto.randomUUID(),
      classification: "private_paper",
      name: "Synthetic pending shares",
      owner: { mode: "new", label: "Synthetic owner" },
      cashPaidMinor: null,
      investmentDate: null,
      kind: "direct",
      company: {
        mode: "existing",
        companyId: company.id,
        revision: company.revision,
      },
      valuation: {
        state: "estimated",
        amountMinor: 40000,
        effectiveDate: "2026-09-01",
        carryStatus: "unknown",
      },
    });
    const connection = "synthetic_public_migration_hh_demo";
    await db
      .prepare(
        "INSERT INTO investment_connections(id,household_id,adapter_type,protected_source_key,created_by_user_id,created_at,immutable) VALUES (?,'hh_demo','plaid-investments',?,'usr_demo','2026-08-01T12:00:00.000Z',1)",
      )
      .bind(connection, "a".repeat(64))
      .run();
    await db
      .prepare(
        "INSERT INTO investment_connection_versions(id,household_id,connection_id,version,institution_key,institution_label,lifecycle_state,credential_reference,supersedes_version_id,recorded_by_user_id,recorded_at,immutable) VALUES (?,'hh_demo',?,1,'synthetic_public','Synthetic Brokerage','active','synthetic-secret-reference',NULL,'usr_demo','2026-08-01T12:00:00.000Z',1)",
      )
      .bind(connection + "_v1", connection)
      .run();
    const imports = new D1HoldingImportRepository(db);
    const report = await imports.stagePlaidInvestmentsHoldingImport(
      subject,
      publicInventoryCostInput(1, false),
    );
    await imports.autoAdjudicatePlaidInvestmentsHoldingImport(
      subject,
      report.preview.id,
    );
    const { page } = await holding(manual.positionId);
    const source = page.holdings.find(
      (h) => h.positionName === "Demo Atlas AI source",
    )!;
    const p = page.investmentHoldings.exposureView.positions.find(
      (p) => p.ticker === "S0",
    )!;
    const evidence = {
      sourceLabel: "Synthetic stock notice",
      sourceUrl: null,
      note: "",
    };
    const tracking = {
      policy: "stock-delivery-v1",
      remainingOnly: true,
      remainingSnapshotId:
        source.linkedReportedValue?.snapshotId ??
        source.purchaseContext!.snapshotId,
      remainingSelection: null,
      receivedMicros: 0,
      anchor: {
        containerId: p.containerId,
        snapshotId: p.snapshotId,
        quantityMicros: p.quantityMicros,
      },
      mark: { priceMicros: 100000000, date: "2026-09-01" },
    };
    const draft = AcceptDistributionsSchema.parse({
      expectedSnapshotId: source.purchaseContext!.snapshotId,
      expectedReceiptId: source.purchaseContext!.receipt?.id ?? null,
      replaceEstimate: {
        positionId: manual.positionId,
        snapshotId: manual.snapshotId,
        receiptId: manual.purchaseReceiptId,
        identityVersion: manual.identityVersion,
      },
      distributionReview: {
        ...evidence,
        method: "capital_return_first_v1",
        coverage: { status: "incomplete", throughDate: "2026-09-01" },
        priorCarry: { status: "unknown" },
        provider: {
          inclusion: "unknown",
          sourceSnapshotId: source.purchaseContext!.snapshotId,
          realizedValueMinor: 0,
        },
        events: [
          {
            ...evidence,
            id: "release",
            kind: "in_kind",
            securityLabel: "S0",
            quantityMicros: 4000000,
            investorValueMinor: null,
            receivedOn: "2026-08-30",
            transfer: {
              delivery: "pending",
              basisMinor: null,
              soldMicros: 0,
              ticker: "S0",
              positionId: p.id,
              tracking,
            },
          },
        ],
      },
    });
    const { D1InvestmentReviewRepository } =
      await import("../packages/database/src/investment-review");
    const purchases = new D1PositionPurchaseRepository(
      db,
      new D1InvestmentReviewRepository(db),
    );
    const save = () => purchases.acceptDistributions(subject, source.id, draft);
    const event = draft.distributionReview.events[0]!;
    if (event.kind !== "in_kind") throw Error("Expected a stock distribution");
    const anchor = event.transfer!.tracking!.anchor!;
    anchor.quantityMicros++;
    await expect(save()).rejects.toMatchObject({ code: "stale" });
    expect((await holding(manual.positionId)).holding).toBeTruthy();
    anchor.quantityMicros--;
    event.transfer!.tracking!.mark!.priceMicros *= 2;
    await expect(save()).rejects.toMatchObject({ code: "stale" });
    event.transfer!.tracking!.mark!.priceMicros /= 2;
    const baseline = new D1PortfolioBaselineRepository(db);
    const before = await baseline.getState(subject);
    const incomplete = structuredClone(draft);
    delete incomplete.replaceEstimate;
    const unpriced = incomplete.distributionReview.events[0]!;
    if (unpriced.kind !== "in_kind") throw Error("Expected release");
    unpriced.transfer!.positionId = null;
    unpriced.transfer!.tracking!.anchor = null;
    unpriced.transfer!.tracking!.mark = null;
    unpriced.transfer!.ticker = "UNLISTED";
    unpriced.securityLabel = "UNLISTED";
    const waiting = await purchases.acceptDistributions(
      subject,
      source.id,
      incomplete,
    );
    expect((await baseline.getState(subject)).summary!.unknownValueCount).toBe(
      before.summary!.unknownValueCount + 1,
    );
    draft.expectedReceiptId = waiting.id;
    const accepted = await save();
    const after = await baseline.getState(subject);
    expect(after.summary?.privatePaperValueMinor).toEqual(
      before.summary?.privatePaperValueMinor,
    );
    expect(after.summary?.publicMarketValueMinor).toEqual(
      before.summary?.publicMarketValueMinor,
    );
    expect(
      after.positions.find((p) => p.id === source.id)?.inTransitMinor,
    ).toBe(40000);
    const read = await holding(source.id);
    prove<number | undefined | null>(
      { task },
      "Retiring the estimate loses the distribution",
      "An accepted D1 review must replace the exact value without basis",
      read.holding.inTransit?.[0]?.valueMinor,
      undefined,
      (v) => {
        expect(v).toBe(40000);
      },
    );
    expect(read.page.holdings.some((h) => h.id === manual.positionId)).toBe(
      false,
    );
    expect(
      read.page.investmentHoldings.exposureView.exposures
        .flatMap((g) => g.contributions)
        .find((c) => c.positionId === source.id)?.allocatedValueMinor,
    ).toBe(4240000);
    await expect(save()).rejects.toMatchObject({ code: "stale" });

    const increased = publicInventoryCostInput(2, false);
    const first = increased.rows[0]!;
    first.quantityMicros = 3_000_000;
    first.marketValueMinor = 36000;
    const update = await imports.stagePlaidInvestmentsHoldingImport(
      subject,
      increased,
    );
    await imports.autoAdjudicatePlaidInvestmentsHoldingImport(
      subject,
      update.preview.id,
    );
    const history = new D1InvestmentHistoryRepository(db);
    const scope = await history.scope(
      subject,
      connection,
      update.preview.id,
      increased.canonicalScope.rows.map((r) => ({
        accountKey: r.protectedAccountKey,
        positionKey: r.protectedPositionKey,
      })),
      increased.canonicalScope.containers.map((c) => c.protectedAccountKey),
    );
    const changed = scope.positions.find((v) => v.id === p.id)!;
    expect(changed.quantityMicros).toBe(3000000);
    expect((await holding(source.id)).holding.inTransit?.[0]).toMatchObject({
      confirmedMicros: 0,
      quantityMicros: 2000000,
      heldForReviewMicros: 2000000,
    });
    const capturedAt = new Date(
      Date.parse(accepted.acceptedAt) + 86400000,
    ).toISOString();
    const postedOn = capturedAt.slice(0, 10);
    const accountId = "container:" + changed.containerId;
    const id = "b".repeat(64);
    const capture: InvestmentHistoryCapture = {
      id,
      connectionId: connection,
      importId: update.preview.id,
      capturedAt,
      providerUpdatedAt: capturedAt,
      evidence: [],
      contexts: [
        {
          readContextId: id,
          accountId,
          positionId: null,
          capturedAt,
          providerUpdatedAt: capturedAt,
          quantityEffectiveOn: null,
          priceAsOf: null,
          holdingsSnapshotId: null,
          coverage: {
            status: "complete",
            requestedFrom: "2026-08-01",
            requestedThrough: postedOn,
            lastSuccessfulSyncAt: capturedAt,
            missingPeriods: [],
            scope: "provider_reported_window",
          },
          lastAttemptStatus: "succeeded",
        },
      ],
      positions: [
        {
          id: changed.id,
          containerId: changed.containerId,
          snapshotId: changed.snapshotId,
          quantityMicros: changed.quantityMicros,
          lots: [],
          lotsAvailable: false,
        },
      ],
      transactions: [
        {
          id: "c".repeat(64),
          providerTransactionId: "synthetic-delivery",
          accountId,
          positionId: p.id,
          securityId: changed.key,
          securityName: "Synthetic public security",
          ticker: "S0",
          type: "transfer",
          subtype: "transfer in",
          postedOn,
          initiatedAt: null,
          initiationPrecision: "provider_supplied_unknown",
          quantityPrecision: "exact_millionths",
          quantityMicros: 2000000,
          unitPriceMicros: null,
          feesMinor: 0,
          cashDeltaMinor: 0,
          currency: "USD",
          evidenceId: id,
          receivedAt: capturedAt,
          fingerprint: "d".repeat(64),
        },
      ],
    };
    await db.batch([
      db
        .prepare(
          "INSERT INTO connector_accounts(id,household_id,connector_type,display_label,secret_reference,status,last_synced_at,provider_account_key,created_at) VALUES('delivery-account','hh_demo','plaid-investments','Synthetic account','synthetic-ref','active',NULL,?,?)",
        )
        .bind("f".repeat(64), capturedAt),
      db
        .prepare(
          "INSERT INTO connector_investment_connection_versions VALUES('delivery-account-link','hh_demo','delivery-account',?,1,NULL,?,1)",
        )
        .bind(connection, capturedAt),
    ]);
    const admit = async (run: string, at: string) => {
      await db.batch([
        db
          .prepare(
            "INSERT INTO connector_sync_runs (id,household_id,connector_account_id,status,started_at,finished_at,cursor,discovered_count,proposed_count,error_code) VALUES (?,'hh_demo','delivery-account','running',?,NULL,NULL,0,0,NULL)",
          )
          .bind(run, at),
        db
          .prepare(
            "INSERT INTO connector_sync_investment_connections VALUES(?,'hh_demo',?,?,?,1)",
          )
          .bind("link-" + run, run, connection, at),
      ]);
      expect(await history.admit(subject, connection, run, at)).not.toBeNull();
    };
    await admit("synthetic-admission", capturedAt);
    const admitted = {
      ...capture,
      admissionRunId: "synthetic-admission",
      remainingWriteBudget: 20,
    };
    const tx = capture.transactions[0]!;
    expect(
      await prepareStockReceipt(db, scope.householdId, {
        ...admitted,
        deliveryActivity: [tx, { ...tx, id: "other", type: "buy" }],
      }),
    ).toBeUndefined();
    expect(
      await prepareStockReceipt(db, scope.householdId, {
        ...admitted,
        remainingWriteBudget: 19,
      }),
    ).toBeUndefined();
    const receipt = await prepareStockReceipt(db, scope.householdId, admitted);
    expect(receipt).toBeDefined();
    const meter = measureD1(db);
    const measured = new D1InvestmentHistoryRepository(meter.database);
    const missing = await prepareStockReceipt(
      meter.database,
      scope.householdId,
      {
        ...admitted,
        positions: [{ ...admitted.positions[0]!, id: "empty" }],
        transactions: [{ ...tx, positionId: "empty" }],
      },
    );
    expect(missing).toBeUndefined();
    expect(meter.cost.rowsWritten).toBe(0);
    expect(meter.cost.rowsRead).toBeLessThan(120);
    const [candidate] = meter.queries;
    const plan = await db
      .prepare("EXPLAIN QUERY PLAN " + candidate)
      .bind(scope.householdId, p.id)
      .all<{ detail: string }>();
    expect(plan.results.some((row) => /^SCAN (h|r)\b/u.test(row.detail))).toBe(
      false,
    );
    meter.reset();
    await measured.record(scope, admitted);
    expect(meter.cost.roundTrips).toBeLessThanOrEqual(4);
    expect(meter.cost.rowsRead).toBeLessThan(600);
    expect(meter.cost.rowsWritten).toBeLessThanOrEqual(64);
    const delivery = [...meter.byQuery].find(([sql]) =>
      sql.includes("INSERT INTO holding_purchase_reviews"),
    );
    expect(delivery?.[1].rowsWritten).toBeGreaterThan(0);
    expect(delivery?.[1].rowsWritten).toBeLessThanOrEqual(20);
    await db.batch([receipt!]);
    const settled = (await holding(source.id)).holding;
    expect(settled.purchaseContext?.receipt?.deliveryDecision).toMatchObject({
      transactionId: tx.id,
      eventId: event.id,
      quantityMicros: 2000000,
    });
    expect(settled.inTransit?.[0]).toMatchObject({
      confirmedMicros: 2000000,
      quantityMicros: 2000000,
      heldForReviewMicros: 0,
      valueMinor: 20000,
    });
    // A second full activity window includes the already accepted transfer.
    // Advancing the inventory confirms only the second installment.
    const complete = publicInventoryCostInput(3, false);
    complete.rows[0]!.quantityMicros = 5_000_000;
    complete.rows[0]!.marketValueMinor = 60000;
    const last = await imports.stagePlaidInvestmentsHoldingImport(
      subject,
      complete,
    );
    await imports.autoAdjudicatePlaidInvestmentsHoldingImport(
      subject,
      last.preview.id,
    );
    const finalScope = await history.scope(
      subject,
      connection,
      last.preview.id,
      [
        {
          accountKey: complete.canonicalScope.rows[0]!.protectedAccountKey,
          positionKey: changed.key,
        },
      ],
      complete.canonicalScope.containers.map((c) => c.protectedAccountKey),
    );
    const finalAt = new Date(Date.parse(capturedAt) + 86400000).toISOString();
    const day = finalAt.slice(0, 10),
      captureId = "e".repeat(64);
    await db
      .prepare(
        "UPDATE connector_sync_runs SET status='succeeded',finished_at=? WHERE id=?",
      )
      .bind(capturedAt, admitted.admissionRunId)
      .run();
    await admit("second-admission", finalAt);
    const lastTx = {
      ...tx,
      id: "7".repeat(64),
      fingerprint: "8".repeat(64),
      providerTransactionId: "second-transfer",
      postedOn: day,
      receivedAt: finalAt,
      evidenceId: captureId,
    };
    const priorContext = admitted.contexts[0]!;
    const finalCapture = {
      ...admitted,
      admissionRunId: "second-admission",
      importId: last.preview.id,
      id: captureId,
      capturedAt: finalAt,
      providerUpdatedAt: finalAt,
      positions: [
        {
          ...admitted.positions[0]!,
          quantityMicros: 5000000,
          snapshotId: finalScope.positions[0]!.snapshotId,
        },
      ],
      contexts: [
        {
          ...priorContext,
          readContextId: captureId,
          capturedAt: finalAt,
          providerUpdatedAt: finalAt,
          coverage: {
            ...priorContext.coverage,
            requestedThrough: day,
            lastSuccessfulSyncAt: finalAt,
          },
        },
      ],
      transactions: [
        { ...tx, evidenceId: captureId, receivedAt: finalAt },
        lastTx,
      ],
    };
    meter.reset();
    await measured.record(finalScope, finalCapture);
    const delivered = (await holding(source.id)).holding;
    expect(delivered.inTransit).toBeUndefined();
    expect(
      delivered.purchaseContext?.receipt?.deliveryDecision?.transactionId,
    ).toBe(lastTx.id);
    expect(meter.cost.rowsWritten).toBeLessThanOrEqual(84);
    expect(meter.cost.rowsRead).toBeLessThan(600);
  } finally {
    await fixture.close();
  }
}, 15_000);

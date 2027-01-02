import { prove } from "./test-support/prove";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { D1AlphaRepository } from "../packages/database/src/index";
import { D1CashAccountsRepository } from "../packages/database/src/cash-accounts";
import { D1CashFlowRepository } from "../packages/database/src/cash-flow";
import { D1LiabilitiesRepository } from "../packages/database/src/liabilities";
import { D1InvestmentConnectionsRepository } from "../packages/database/src/investment-connections";
import { D1InvestmentPositionViewRepository } from "../packages/database/src/position-read-model";
import { D1HoldingsPageRepository } from "../packages/database/src/holdings-page";
import { D1HoldingImportRepository } from "../packages/database/src/holding-imports";
import { D1PortfolioWatchRepository } from "../packages/database/src/portfolio-watch";
import { D1ExposureRepository } from "../packages/database/src/exposures";
import { createCostFixtureDatabase } from "./test-support/cost-database";
import { measureD1 } from "./test-support/d1-cost";
import {
  COST_SUBJECT,
  COST_TIME,
  seedCostHoldings,
  syntheticDigest,
} from "./test-support/cost-fixtures";

let fixture: Awaited<ReturnType<typeof createCostFixtureDatabase>>;
let measured: ReturnType<typeof measureD1>;
let importId: string;
beforeAll(async () => {
  fixture = await createCostFixtureDatabase({ operation: "read-budgets" });
  const setup = fixture.initialResult;
  if (setup?.operation !== "read-budgets")
    throw new Error("Read-budget fixture setup was incomplete");
  measured = measureD1(fixture.database);
  // Includes the documented maximum of 100 containers. The former row lookup
  // loop alone required 100 round trips before any import data was persisted.
  expect(setup.initialCapture.roundTrips).toBeLessThanOrEqual(35);
  importId = setup.importId;
  expect(setup.acceptedCapture.roundTrips).toBeLessThanOrEqual(35);
  console.info(
    JSON.stringify({
      captureQueries: setup.captureQueries,
    }),
  );
  expect(setup.acceptedCapture.rowsRead).toBeLessThanOrEqual(60_000);
  expect(setup.acceptedCapture.rowsWritten).toBeLessThanOrEqual(8_000);
  expect(setup.continuityCount).toBe(120);
  console.info(
    JSON.stringify({ syntheticAcceptedCapture: setup.acceptedCapture }),
  );
}, 60_000);
afterAll(async () => {
  await fixture?.close();
});

async function readWithin<T>(
  name: string,
  read: () => Promise<T>,
  trips: number,
  rows: number,
) {
  measured.reset();
  const result = await read();
  expect(measured.cost.roundTrips, name).toBeLessThanOrEqual(trips);
  expect(measured.cost.rowsRead, name).toBeLessThanOrEqual(rows);
  expect(measured.cost.rowsWritten, name).toBe(0);
  console.info(
    JSON.stringify({ syntheticReadBudget: { name, ...measured.cost } }),
  );
  return result;
}

describe("real D1 reads at collection scale", () => {
  it("bounds the maximum 20 pending cash and debt proposals with 120 rows and 100 historical proposals without per-proposal requests", async ({
    task,
  }) => {
    const cash = await readWithin(
      "cash proposals",
      () =>
        new D1CashAccountsRepository(measured.database).getState(
          COST_SUBJECT,
          true,
        ),
      8,
      5_000,
    );
    prove(
      { task },
      "Historical proposals displace an actionable cash proposal",
      "Only the real pending page exercises the proposal limit after history grows",
      cash.pendingProposals.length,
      19,
      (count) => {
        expect(count).toBe(20);
      },
    );
    expect(
      cash.pendingProposals.flatMap((proposal) => proposal.rows),
    ).toHaveLength(120);
    const debts = await readWithin(
      "debt proposals",
      () =>
        new D1LiabilitiesRepository(measured.database).getState(
          COST_SUBJECT,
          true,
        ),
      8,
      5_000,
    );
    expect(debts.pendingProposals).toHaveLength(20);
    expect(
      debts.pendingProposals.flatMap((proposal) => proposal.rows),
    ).toHaveLength(120);
    await readWithin(
      "cash flow",
      () =>
        new D1CashFlowRepository(measured.database).getState(
          COST_SUBJECT,
          true,
        ),
      6,
      1_000,
    );
  });

  it("loads the maximum 50 brokerage statuses in three requests", async ({
    task,
  }) => {
    const state = await readWithin(
      "investment status",
      () =>
        new D1InvestmentConnectionsRepository(measured.database).getState(
          COST_SUBJECT,
          true,
        ),
      3,
      5_000,
    );
    prove(
      { task },
      "The brokerage status query loses the last allowed connection",
      "Use the complete D1 result at maximum supported provider capacity",
      state.connections.length,
      49,
      (count) => {
        expect(count).toBe(50);
      },
    );
  });

  it("keeps accepted position and import reads within independent budgets", async ({
    task,
  }) => {
    const positions = await readWithin(
      "positions",
      () =>
        new D1InvestmentPositionViewRepository(measured.database).list(
          COST_SUBJECT,
          COST_TIME,
        ),
      8,
      20_000,
    );
    expect(
      positions.connections
        .flatMap((connection) => connection.containers)
        .flatMap((container) => container.positions),
    ).toHaveLength(120);
    await fixture.database
      .prepare(
        `INSERT INTO cash_balance_review_decisions
      (id, household_id, proposal_id, proposal_row_id, reviewer_user_id, decision, change_note, decided_at, immutable)
      VALUES ('accepted-cash-example','hh_demo','cost-cash-proposal-0','cost-cash-row-0','usr_demo','accepted','Synthetic review',?,1)`,
      )
      .bind(COST_TIME)
      .run();
    const overview = await readWithin(
      "holdings overview with accepted positions and cash",
      () =>
        new D1HoldingsPageRepository(measured.database).getPage(
          COST_SUBJECT,
          "available",
          "overview",
        ),
      16,
      5_000,
    );
    const { D1PortfolioBaselineRepository } =
      await import("../packages/database/src/portfolio-baseline");
    expect(overview.overview?.baseline).toEqual(
      await new D1PortfolioBaselineRepository(measured.database).getState(
        COST_SUBJECT,
      ),
    );
    const expectedCash = [
      {
        id: "accepted-cash-example",
        valueMinor: 100_000,
        accountLabel: "Synthetic account 0",
      },
    ];
    expect(overview.acceptedCashAccounts).toMatchObject(expectedCash);
    expect(overview.overview?.baseline?.cashAccounts).toMatchObject(
      expectedCash,
    );
    expect(overview.overview?.baseline?.summary?.cashAccountValueMinor).toBe(
      100_000,
    );
    expect(overview.overview?.brokerageCheckDue).toBeTypeOf("boolean");
    const preview = await readWithin(
      "import preview",
      () =>
        new D1HoldingImportRepository(measured.database).getHoldingImport(
          COST_SUBJECT,
          importId,
        ),
      5,
      12_000,
    );
    prove(
      { task },
      "An import preview silently stops at the first hundred rows",
      "Read the staged rows through the actual import projection at collection scale",
      preview.rows.length,
      100,
      (count) => {
        expect(count).toBe(120);
      },
    );
    await readWithin(
      "pending imports",
      () =>
        new D1HoldingImportRepository(
          measured.database,
        ).listPendingHoldingImports(COST_SUBJECT),
      2,
      5_000,
    );
  });

  it("keeps review and edit readbacks bounded across accepted import history", async ({
    task,
  }) => {
    const local = await createCostFixtureDatabase();
    try {
      const meter = measureD1(local.database);
      const imports = new D1HoldingImportRepository(meter.database);
      const pages = new D1HoldingsPageRepository(meter.database);
      const readPending = async () => {
        meter.reset();
        const result = await imports.listPendingHoldingImports(COST_SUBJECT);
        expect(meter.cost.roundTrips).toBeLessThanOrEqual(2);
        expect(meter.cost.rowsWritten).toBe(0);
        return result.map((entry) => entry.id);
      };
      const { D1PortfolioBaselineRepository } =
        await import("../packages/database/src/portfolio-baseline");
      const baseline = new D1PortfolioBaselineRepository(meter.database);
      const readOverview = async () => {
        meter.reset();
        const result = await pages.getPage(
          COST_SUBJECT,
          "available",
          "overview",
        );
        const cost = { ...meter.cost };
        console.info({ holdingsOverview: cost });
        expect(cost.rowsWritten).toBe(0);
        expect(cost.roundTrips).toBeLessThanOrEqual(10);
        expect(cost.statements).toBeLessThanOrEqual(10);
        expect(cost.rowsRead).toBeLessThanOrEqual(2300);
        expect(result.overview).toEqual({
          baseline: await baseline.getState(COST_SUBJECT),
          market: { reviews: [], observations: [] },
          brokerageCheckDue: false,
        });
        return { result, cost };
      };
      let firstOverview = 0;
      let initial = 0;
      for (let revision = 1; revision <= 4; revision++) {
        await local.setup({ operation: "holdings", revision });
        if (revision === 1) {
          expect(await readPending()).toEqual([]);
          initial = meter.cost.rowsRead;
          firstOverview = (await readOverview()).cost.rowsRead;
        }
      }
      expect(await readPending()).toEqual([]);
      prove(
        { task },
        "Empty review loads recheck every historical row",
        "D1 measures work hidden by empty SQL output and fixed query counts",
        meter.cost.rowsRead,
        initial + 360,
        (value) => {
          expect(value).toBeLessThanOrEqual(initial + 12);
        },
      );
      await local.execute(`
        INSERT INTO users VALUES ('scope-owner','scope-subject','scope@example.invalid','Synthetic owner','${COST_TIME}');
        INSERT INTO households VALUES ('scope-home','scope-owner','Synthetic household','USD','${COST_TIME}');
      `);
      await local.setup({ operation: "holdings", subject: "scope-subject" });
      // Keep each version on the same account so only the ownership
      // history grows. Use distinct synthetic source keys for corrections.
      for (let version = 1; version <= 3; version++) {
        const applied = await local.database
          .prepare(
            `
            INSERT INTO holding_position_ownerships
              (id,household_id,container_id,position_id,protected_position_key,
               association_basis,evidence_sha256,version,supersedes_ownership_id,accepted_by_user_id,accepted_at,immutable)
             SELECT 'ownership-'|| (version+1) ||'-'|| position_id,household_id,container_id,position_id,
                    printf('aaaa%060x',rowid),'reviewed_import',evidence_sha256,version+1,id,accepted_by_user_id,accepted_at,1
             FROM holding_position_ownerships
             WHERE household_id='hh_demo' AND version=?`,
          )
          .bind(version)
          .run();
        expect(applied.meta.changes).toBe(120);
      }
      const page = await pages.getPage(COST_SUBJECT, "available");
      expect(page.holdings).toHaveLength(120);
      const { result, cost } = await readOverview();
      const positions = result.investmentHoldings.positionView.connections
        .flatMap((connection) => connection.containers)
        .flatMap((container) => container.positions);
      expect(positions).toHaveLength(120);
      expect(
        positions.every((position) => position.ownershipVersion === 4),
      ).toBe(true);
      expect(result.holdings).toEqual(page.holdings);
      expect(result.acceptedCashAccounts).toEqual(page.acceptedCashAccounts);
      prove(
        { task },
        "A second planning projection rereads positions or scans their import history",
        "Measure the overview after 360 snapshots, 360 ownership corrections and another household",
        cost.rowsRead,
        9808,
        (value) => {
          expect(value).toBeLessThanOrEqual(firstOverview + 12);
        },
      );
      const expected = page.holdings[0]!;
      for (const subject of [COST_SUBJECT, "scope-subject"]) {
        meter.reset();
        const result = await pages.getPrivateHolding(subject, expected.id);
        expect(result).toEqual(subject === COST_SUBJECT ? expected : null);
        expect(meter.cost.roundTrips).toBeLessThanOrEqual(8);
        expect(meter.cost.rowsWritten).toBe(0);
        expect(meter.cost.rowsRead).toBeLessThanOrEqual(
          subject === COST_SUBJECT ? 150 : 20,
        );
      }
      const pending = await seedCostHoldings(
        local.database,
        COST_SUBJECT,
        5,
        false,
        { stageOnly: true },
      );
      expect(await readPending()).toEqual([pending]);
      expect(meter.cost.rowsRead).toBeLessThanOrEqual(30);
    } finally {
      await local.close();
    }
  }, 60000);

  it("selects at most 30 jobs from 120 watch targets without bootstrap writes", async ({
    task,
  }) => {
    const watch = new D1PortfolioWatchRepository(measured.database);
    measured.reset();
    const first = await watch.prepareScan("hh_demo");
    prove(
      { task },
      "A discovery scan exceeds its job cap",
      "The D1 selection must apply its limit across all eligible targets",
      first.jobs.length,
      31,
      (count) => {
        expect(count).toBe(30);
      },
    );
    expect(measured.cost.roundTrips).toBe(1);
    expect(measured.cost.rowsRead).toBeLessThanOrEqual(8_000);
    expect(measured.cost.rowsWritten).toBe(0);
    await readWithin(
      "repeat source discovery",
      () => watch.prepareScan("hh_demo"),
      3,
      2_000,
    );
  });

  it("keeps the 50-source limit when two discovery batches race after reading the same capacity", async ({
    task,
  }) => {
    const parent = await fixture.database
      .prepare(
        "SELECT id FROM portfolio_watch_sources WHERE company_id = 'cost-company-1' LIMIT 1",
      )
      .first<{ id: string }>();
    if (!parent) throw new Error("Synthetic parent missing");
    await fixture.database
      .prepare(
        "UPDATE portfolio_watch_sources SET status = 'active' WHERE id = ?",
      )
      .bind(parent.id)
      .run();
    let arrivals = 0;
    let release: () => void = () => undefined;
    const bothRead = new Promise<void>((resolve) => {
      release = resolve;
    });
    const racing = {
      prepare: fixture.database.prepare.bind(fixture.database),
      batch: async (statements: D1PreparedStatement[]) => {
        if (++arrivals === 2) release();
        await bothRead;
        return fixture.database.batch(statements);
      },
    } as D1Database;
    const watch = new D1PortfolioWatchRepository(racing);
    const source = await watch.getSource(parent.id);
    if (!source) throw new Error("Synthetic source missing");
    await Promise.all(
      ["first", "second"].map((batch) =>
        watch.registerCandidates(
          source.id,
          Array.from({ length: 40 }, (_, index) => ({
            canonicalUrl: `${source.allowedOrigin}/news/${batch}-${index}`,
            sourceKind: "official_company_web" as const,
            discoveryMethod: "synthetic-racing-discovery",
            grade: source.grade,
          })),
          COST_TIME,
        ),
      ),
    );
    const total = await fixture.database
      .prepare(
        "SELECT COUNT(*) AS count FROM portfolio_watch_sources WHERE watch_target_id = ?",
      )
      .bind(source.watchTargetId)
      .first<{ count: number }>();
    prove(
      { task },
      "Competing discovery batches both consume the remaining slot",
      "The persisted source count reveals a race that individual responses can hide",
      total?.count,
      51,
      (count) => {
        expect(count).toBe(50);
      },
    );
  });

  it("bounds forty source discoveries and observations and makes replay read-only", async ({
    task,
  }) => {
    const watch = new D1PortfolioWatchRepository(measured.database);
    const row = await fixture.database
      .prepare(
        "SELECT id FROM portfolio_watch_sources WHERE company_id = 'cost-company-0' LIMIT 1",
      )
      .first<{ id: string }>();
    if (!row) throw new Error("Synthetic source missing");
    await fixture.database
      .prepare(
        "UPDATE portfolio_watch_sources SET status = 'active' WHERE id = ?",
      )
      .bind(row.id)
      .run();
    const source = await watch.getSource(row.id);
    if (!source) throw new Error("Synthetic source missing");
    const candidates = Array.from({ length: 40 }, (_, index) => ({
      canonicalUrl: `${source.allowedOrigin}/news/synthetic-${index}`,
      sourceKind: "official_company_web" as const,
      discoveryMethod: "synthetic-cost-test",
      grade: source.grade,
    }));
    measured.reset();
    expect(
      await watch.registerCandidates(source.id, candidates, COST_TIME),
    ).toHaveLength(40);
    expect(measured.cost.roundTrips).toBeLessThanOrEqual(4);
    expect(measured.cost.rowsRead).toBeLessThanOrEqual(5_000);
    expect(measured.cost.rowsWritten).toBeLessThanOrEqual(800);
    console.info(JSON.stringify({ syntheticDiscovery: measured.cost }));
    await readWithin(
      "discovery replay",
      () => watch.registerCandidates(source.id, candidates, COST_TIME),
      3,
      500,
    );
    const observations = candidates.map((candidate, index) => ({
      sourceId: source.id,
      objectKey: "synthetic/source.html",
      contentType: "text/html",
      byteSize: 1_000,
      sha256: syntheticDigest(90_000),
      retrievedAt: COST_TIME,
      sourceUrl: candidate.canonicalUrl,
      sourceTitle: `Synthetic news ${index}`,
      publishedAt: COST_TIME,
      eventType: "company_update" as const,
      observedFact: `Synthetic company announcement ${index}`,
      modelConfidencePpm: 900_000,
      financingFacts: null,
      fingerprint: syntheticDigest(90_100 + index),
    }));
    // A position in another company must not read discovery history or
    // count the household's pending evidence on each edit.
    const pages = new D1HoldingsPageRepository(measured.database);
    const other = (
      await pages.getPage(COST_SUBJECT, "available")
    ).holdings.find((holding) => holding.companyId === "cost-company-1")!;
    expect(other).toBeDefined();
    measured.reset();
    expect(await pages.getPrivateHolding(COST_SUBJECT, other.id)).toEqual(
      other,
    );
    const unrelatedBaseline = measured.cost.rowsRead;
    measured.reset();
    expect(await watch.recordObservations(observations)).toBe(40);
    expect(measured.cost.roundTrips).toBeLessThanOrEqual(4);
    expect(measured.cost.rowsRead).toBeLessThanOrEqual(2_000);
    expect(measured.cost.rowsWritten).toBeLessThanOrEqual(1_000);
    console.info(JSON.stringify({ syntheticObservationBatch: measured.cost }));
    measured.reset();
    expect(await pages.getPrivateHolding(COST_SUBJECT, other.id)).toEqual(
      other,
    );
    prove(
      { task },
      "Unrelated source history inflates private edit reads",
      "D1 counters include filtered observations and evidence counts",
      measured.cost.rowsRead - unrelatedBaseline,
      41,
      (growth) => {
        expect(growth).toBe(0);
      },
    );
    expect(measured.cost.rowsWritten).toBe(0);
    expect(measured.cost.roundTrips).toBeLessThanOrEqual(8);
    expect(
      await readWithin(
        "observation replay",
        () => watch.recordObservations(observations),
        2,
        200,
      ),
    ).toBe(0);
    expect(
      await fixture.database.prepare("PRAGMA foreign_key_check").all(),
    ).toMatchObject({ results: [] });
  });

  it("excludes prior months from recurring cash usage counts", async ({
    task,
  }) => {
    const cash = new D1CashAccountsRepository(measured.database);
    await fixture.database
      .prepare(
        `INSERT INTO connector_sync_runs
      (id, household_id, connector_account_id, status, started_at, finished_at, cursor, discovered_count, proposed_count, error_code)
      VALUES ('cost-current-live', 'hh_demo', 'cost-cash', 'succeeded', ?, ?, 'cash-live-v1', 0, 0, NULL)`,
      )
      .bind(COST_TIME, COST_TIME)
      .run();
    measured.reset();
    const before = await cash.getState(COST_SUBJECT, true);
    const beforeCost = { ...measured.cost };
    await fixture.database
      .prepare(
        `INSERT INTO connector_sync_runs
      (id, household_id, connector_account_id, status, started_at, finished_at, cursor, discovered_count, proposed_count, error_code)
      SELECT 'cost-old-cash-' || value, 'hh_demo', 'cost-cash', 'succeeded', '2025-01-01T00:00:00.000Z',
        '2025-01-01T00:00:00.000Z', 'cash-live-v1', 0, 0, NULL FROM json_each(?)`,
      )
      .bind(JSON.stringify(Array.from({ length: 120 }, (_, index) => index)))
      .run();
    measured.reset();
    expect(await cash.getState(COST_SUBJECT, true)).toEqual(before);
    prove(
      { task },
      "Current cash usage scans all prior months",
      "Compare actual D1 work before and after inserting 120 old syncs",
      measured.cost.rowsRead - beforeCost.rowsRead,
      120,
      (growth) => {
        expect(growth).toBeLessThanOrEqual(10);
      },
    );
    expect(measured.cost.rowsWritten).toBe(0);
  });

  it("keeps history and unrelated households out of the dashboard and continuity read cost", async ({
    task,
  }) => {
    const alpha = new D1AlphaRepository(measured.database);
    await readWithin(
      "alpha before history",
      () => alpha.getAlphaData(COST_SUBJECT),
      40,
      40_000,
    );
    const before = { ...measured.cost };
    const forecastCounts = `SELECT snapshot.id, snapshot.version, snapshot.created_at,
        (SELECT COUNT(*) FROM company_forecasts WHERE forecast_snapshot_id = snapshot.id) AS companies,
        (SELECT COUNT(*) FROM liquidity_curves WHERE forecast_snapshot_id = snapshot.id) AS curves,
        (SELECT COUNT(*) FROM forecast_outputs WHERE forecast_snapshot_id = snapshot.id) AS outputs
      FROM forecast_snapshots snapshot WHERE snapshot.household_id = 'hh_demo'`;
    const source = await fixture.database
      .prepare(
        `${forecastCounts} ORDER BY snapshot.created_at DESC, snapshot.id DESC LIMIT 1`,
      )
      .first<{
        id: string;
        version: number;
        created_at: string;
        companies: number;
        curves: number;
        outputs: number;
      }>();
    if (
      !source ||
      Math.min(source.companies, source.curves, source.outputs) === 0
    )
      throw new Error("Expected a populated synthetic forecast to copy");
    expect(source.id).not.toMatch(/^synthetic-cost-history-/);
    expect(await fixture.setup({ operation: "forecast-history" })).toEqual({
      operation: "forecast-history",
      completed: true,
    });
    const history = await fixture.database
      .prepare(
        `${forecastCounts} AND snapshot.id GLOB 'synthetic-cost-history-*' ORDER BY snapshot.version`,
      )
      .all();
    expect(history.results).toEqual(
      Array.from({ length: 120 }, (_, index) => ({
        ...source,
        id: `synthetic-cost-history-${index}`,
        version: source.version + index + 1,
      })),
    );
    await readWithin(
      "alpha after 120 snapshots",
      () => alpha.getAlphaData(COST_SUBJECT),
      40,
      40_000,
    );
    expect(measured.cost.rowsRead - before.rowsRead).toBeLessThanOrEqual(1_000);
    const exposures = new D1ExposureRepository(measured.database);
    measured.reset();
    await exposures.reconcileRetainedPositionContinuity(COST_SUBJECT);
    const continuityBefore = { ...measured.cost };
    await fixture.database.batch([
      fixture.database
        .prepare(
          "INSERT INTO users VALUES ('cost-other-user', 'synthetic-other-cost-subject', 'cost@example.invalid', 'Synthetic cost user', ?)",
        )
        .bind(COST_TIME),
      fixture.database
        .prepare(
          "INSERT INTO households VALUES ('cost-other-household', 'cost-other-user', 'Synthetic cost household', 'USD', ?)",
        )
        .bind(COST_TIME),
    ]);
    await fixture.setup({
      operation: "holdings",
      subject: "synthetic-other-cost-subject",
    });
    measured.reset();
    await exposures.reconcileRetainedPositionContinuity(COST_SUBJECT);
    prove(
      { task },
      "Continuity reconciliation scans another household's positions",
      "The same subject must stay within its D1 budget after unrelated positions are imported",
      measured.cost.rowsRead - continuityBefore.rowsRead,
      120,
      (growth) => {
        expect(growth).toBeLessThanOrEqual(10);
      },
    );
    expect(measured.cost.rowsWritten).toBe(0);
    await readWithin(
      "alpha with unrelated household",
      () => alpha.getAlphaData(COST_SUBJECT),
      40,
      40_000,
    );
    expect(measured.cost.rowsRead - before.rowsRead).toBeLessThanOrEqual(1_000);
  }, 60_000);

  it("reads accepted legal names for 120 SPVs independently of decision history and other households", async ({
    task,
  }) => {
    const reader = new D1InvestmentPositionViewRepository(measured.database);
    const read = async (household = "hh_demo") =>
      (await reader.listForHousehold(household)).connections.flatMap(
        (connection) =>
          connection.containers.flatMap((container) => container.positions),
      );
    const imported = await readWithin(
      "SPVs with no legal decisions",
      () => read(),
      3,
      20_000,
    );
    expect(imported).toHaveLength(120);
    expect(
      imported.every((position) => position.acceptedLegalName === undefined),
    ).toBe(true);
    const unlinkedRows = measured.cost.rowsRead;
    await fixture.database
      .prepare(
        `
      INSERT INTO legal_entities (id, household_id, created_by_user_id, created_at, immutable)
      SELECT 'cost-legal:' || p.id, p.household_id, h.owner_user_id, '${COST_TIME}', 1
      FROM holding_positions p JOIN households h ON h.id = p.household_id
      JOIN json_each(?) chosen ON chosen.value = p.id
      WHERE p.household_id = 'hh_demo';
    `,
      )
      .bind(JSON.stringify(imported.map(({ id }) => id)))
      .run();
    await fixture.execute(`
      INSERT INTO legal_entity_versions (
        id, household_id, legal_entity_id, version, legal_name, entity_type, relationship,
        interest_status, recorded_by_user_id, recorded_at, immutable
      )
      SELECT id || ':1', household_id, id, 1, 'Synthetic Reviewed SPV ' || row_number() OVER (ORDER BY id) || ', LLC',
        'llc', 'investment_vehicle', 'current', created_by_user_id, created_at, 1
      FROM legal_entities WHERE household_id = 'hh_demo' AND id LIKE 'cost-legal:%';
      INSERT INTO legal_entity_source_decisions (
        id, household_id, source_kind, source_reference, source_name, source_label, source_as_of,
        relationship, interest_status, decision, legal_entity_id, version, decided_by_user_id, decided_at, immutable
      )
      SELECT e.id || ':decision:1', p.household_id, 'holding_position', p.id, p.legal_vehicle_name,
        'Synthetic agreement', substr(e.created_at, 1, 10), 'investment_vehicle', 'current', 'linked',
        e.id, 1, e.created_by_user_id, e.created_at, 1
      FROM legal_entities e JOIN holding_positions p ON e.id = 'cost-legal:' || p.id
      WHERE p.household_id = 'hh_demo';
    `);
    const linked = await readWithin(
      "SPVs with accepted legal names",
      () => read(),
      3,
      unlinkedRows + 600,
    );
    expect(linked).toHaveLength(120);
    expect(
      linked.every((position) =>
        position.acceptedLegalName?.startsWith("Synthetic Reviewed SPV "),
      ),
    ).toBe(true);
    const linkedRows = measured.cost.rowsRead;

    for (let version = 2; version <= 9; version++) {
      await fixture.execute(`
        INSERT INTO legal_entity_source_decisions (
          id, household_id, source_kind, source_reference, source_name, source_label, source_as_of,
          relationship, interest_status, decision, legal_entity_id, version, supersedes_decision_id,
          decided_by_user_id, decided_at, immutable
        )
        SELECT legal_entity_id || ':decision:${version}', household_id, source_kind, source_reference,
          source_name, source_label, source_as_of, relationship, interest_status, decision, legal_entity_id,
          ${version}, id, decided_by_user_id, decided_at, 1
        FROM legal_entity_source_decisions WHERE household_id = 'hh_demo' AND version = ${version - 1}
          AND legal_entity_id LIKE 'cost-legal:%';
      `);
    }
    await fixture.execute(`
      INSERT INTO users VALUES ('legal-cost-other-user', 'legal-cost-other-subject', 'legal-cost@example.invalid', 'Synthetic cost user', '${COST_TIME}');
      INSERT INTO households VALUES ('legal-cost-other-household', 'legal-cost-other-user', 'Synthetic legal cost household', 'USD', '${COST_TIME}');
    `);
    await fixture.setup({
      operation: "holdings",
      subject: "legal-cost-other-subject",
    });
    const grown = await readWithin(
      "SPVs after 960 additional decisions and unrelated positions",
      () => read(),
      3,
      linkedRows + 10,
    );
    prove(
      { task },
      "A prior legal decision duplicates a reviewed position",
      "Compare the complete projection after nine decisions per investment and unrelated household growth",
      grown,
      [...linked, linked[0]!],
      (rows) => {
        expect(rows).toEqual(linked);
      },
    );
    await fixture.database
      .prepare(
        `
      INSERT INTO legal_entity_source_decisions (
        id, household_id, source_kind, source_reference, source_name, source_label, source_as_of,
        relationship, interest_status, decision, legal_entity_id, version, supersedes_decision_id,
        decided_by_user_id, decided_at, immutable
      )
      SELECT id || ':excluded', household_id, source_kind, source_reference, source_name, source_label,
        source_as_of, relationship, interest_status, 'not_llc', NULL, version + 1, id,
        decided_by_user_id, decided_at, 1
      FROM legal_entity_source_decisions WHERE household_id = 'hh_demo' AND version = 9
        AND source_kind = 'holding_position' AND source_reference = ?;
    `,
      )
      .bind(grown[0]!.id)
      .run();
    const reviewed = await readWithin(
      "SPVs with a superseding same-time decision",
      () => read(),
      3,
      linkedRows + 10,
    );
    expect(reviewed).toHaveLength(120);
    expect(
      reviewed.filter((position) => position.acceptedLegalName === undefined),
    ).toEqual([{ ...grown[0], acceptedLegalName: undefined }]);
    expect(
      await readWithin(
        "SPVs in a missing household",
        () => read("missing-household"),
        3,
        10,
      ),
    ).toEqual([]);
  }, 60_000);
});

it("bounds an unresolved duplicate decision across a full brokerage and rejects a changed snapshot", async ({
  task,
}) => {
  const { createCostDatabase } = await import("./test-support/d1-cost");
  const { publicSourceCaptureInput } =
    await import("./test-support/public-source-capture-cost-worker");
  const { createHash } = await import("node:crypto");
  const { currentPosition } =
    await import("../apps/api/src/agent-api/resources");
  const fixture = await createCostDatabase();
  const db = fixture.database;
  const subject = "synthetic-access-subject";
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  try {
    const imports = new D1HoldingImportRepository(db);
    for (const label of ["Original", "Current"]) {
      const connection = await new D1InvestmentConnectionsRepository(
        db,
      ).upsertConnection(
        subject,
        "synthetic-cost-secret",
        hash(label),
        "synthetic-" + label,
        label,
      );
      const input = publicSourceCaptureInput(12, "public");
      input.canonicalScope.connection = {
        mode: "existing",
        connectionId: connection.id,
      };
      input.canonicalScope.containers[0]!.displayLabel = label;
      if (label === "Original") {
        input.objectKey = "synthetic/previous.json";
        input.normalizedFingerprint = hash(label + "-rows");
        input.sha256 = hash(label + "-source");
        input.effectiveDate = "2026-08-10";
        input.retrievedAt = "2026-08-10T12:00:00.000Z";
        input.rows = [
          {
            ...input.rows[0]!,
            observedOn: input.effectiveDate,
            marketValueMinor: 10100,
            naturalKeySha256: hash(label + "-position"),
          },
        ];
        input.canonicalScope.rows = [
          {
            ...input.canonicalScope.rows[0]!,
            protectedPositionKey: hash("old-key"),
          },
        ];
      }
      const staged = await imports.stagePlaidInvestmentsHoldingImport(
        subject,
        input,
      );
      const accepted =
        await imports.autoAdjudicatePlaidInvestmentsHoldingImport(
          subject,
          staged.preview.id,
        );
      expect(accepted.autoAppliedCount).toBe(input.rows.length);
      if (label === "Original")
        await db
          .prepare(
            `INSERT INTO ownership_container_versions
        SELECT 'old-account-scope',v.household_id,v.container_id,2,v.display_label,'unresolved','unknown',
          v.id,v.recorded_by_user_id,v.recorded_at,1 FROM ownership_container_versions v JOIN ownership_containers c ON c.id=v.container_id
        WHERE c.connection_id=? AND v.version=1`,
          )
          .bind(connection.id)
          .run();
    }
    const measured = measureD1(db);
    const repo = new D1HoldingImportRepository(measured.database);
    const view = await new D1InvestmentPositionViewRepository(
      measured.database,
    ).list(subject);
    expect(view.duplicates).toHaveLength(1);
    expect(measured.cost.roundTrips).toBe(5);
    expect(measured.cost.rowsWritten).toBe(0);
    const comparison = view.duplicates![0]!;
    const decision = { comparison, decision: "exclude" as const };
    measured.reset();
    expect(
      await repo.reviewBrokerageDuplicate(subject, {
        ...decision,
        comparison: {
          ...comparison,
          retained: { ...comparison.retained!, snapshotId: "replaced" },
        },
      }),
    ).toBe(false);
    expect(measured.cost.rowsWritten).toBe(0);
    measured.reset();
    expect(await repo.reviewBrokerageDuplicate(subject, decision)).toBe(true);
    const saved = { ...measured.cost };
    expect(saved.roundTrips).toBe(6);
    expect(saved.rowsRead).toBeLessThan(15000);
    expect(saved.rowsWritten).toBeLessThan(40);
    const older = await currentPosition(
      measured.database,
      "hh_demo",
      comparison.older.positionId,
    );
    prove(
      { task },
      "The ignored historical holding is still presented as unresolved",
      "Real D1 review triggers and the position read model must agree about the saved exclusion",
      older?.ownership,
      "unresolved",
      (result) => {
        expect(result).toBe("superseded");
      },
    );
    expect(
      (await currentPosition(db, "hh_demo", comparison.retained!.positionId))
        ?.ownership,
    ).toBe("recorded");
    const plans = await Promise.all(
      [...measured.queries]
        .filter(
          (sql) =>
            sql.includes("INSERT INTO public_holding_source_reviews") ||
            sql.includes("ignored.decision"),
        )
        .map(async (sql) => {
          const result = await db
            .prepare("EXPLAIN QUERY PLAN " + sql)
            .bind(...Array(sql.match(/\?/gu)?.length ?? 0).fill(null))
            .all<{ detail: string }>();
          return result.results.map((row) => row.detail);
        }),
    );
    expect(plans).toHaveLength(2);
    expect(
      plans
        .flat()
        .filter((x) =>
          /SCAN (active|kept|ignored|other|ownership_container_versions)\b/u.test(
            x,
          ),
        ),
    ).toEqual([]);
    console.log(JSON.stringify({ brokerageDuplicate: saved }));
  } finally {
    await fixture.close();
  }
}, 120_000);

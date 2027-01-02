import { prove } from "./test-support/prove";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertMigrationSafety,
  IMPLEMENTED_BASELINE_TABLES,
  MIGRATION_SAFETY_SOURCES,
  MigrationSafetyReceiptSchema,
  MigrationSafetyScenarioSchema,
  migrationSourceDigest,
  migrationFootprint,
  readMigrationSafetyRegistry,
  validateMigrationSafetyReceipt,
  type MigrationSafetyReceipt,
} from "./d1-migration-safety";
import {
  preserveMigrationFixture,
  type PopulatedMigrationFixture,
} from "./test-support/populated-migration";

const now = new Date("2026-09-01T12:00:00.000Z");
const gitSha = "a".repeat(40);
const pending: string[] = [];
const futureMigration = "0107_unmeasured.sql";
const immutableFrontier = "0089_manual_holdings.sql";
const distributionFrontier = "0090_distribution_reviews.sql";
const sourceFrontier = "0091_public_source_reviews.sql";
const inventoryFrontier = "0092_public_holding_inventories.sql";
const gpFrontier = "0093_gp_reported_total_refresh.sql";
const appFrontier = "0094_app_access.sql";
const investmentFrontier = "0095_investment_history.sql";
const economicsFrontier = "0096_economics_snapshot_lookup.sql";
const metadataFrontier = "0097_price_metadata_continuation.sql";
const closeFrontier = "0098_exposure_closing_prices.sql";
const proxyFrontier = "0099_market_proxy_basis.sql";
const observedFrontier = "0100_observed_daily_closes.sql";
const provenanceFrontier = "0101_daily_close_source.sql";
const providerFrontier = "0102_latest_provider_import.sql";
const runwayFrontier = "0104_runway_scenarios.sql";
const receiptsFrontier = "0105_preview_job_receipts.sql";
const frontier = "0106_runway_defaults.sql";
const budgetFrontier = "0103_history_and_watch_budgets.sql";
const temporaryRoots: string[] = [];
function isolatedRegistry() {
  const root = mkdtempSync(join(tmpdir(), "keel-migration-contract-"));
  temporaryRoots.push(root);
  cpSync(
    "packages/database/migrations",
    join(root, "packages/database/migrations"),
    { recursive: true },
  );
  cpSync(
    ".tugling/d1-migrations.json",
    join(root, ".tugling/d1-migrations.json"),
    { recursive: true },
  );
  return root;
}
function tableRows(
  history: 12 | 24,
  terminal = true,
  publicHistory = true,
  metadata = true,
) {
  return {
    ...Object.fromEntries(
      IMPLEMENTED_BASELINE_TABLES.filter(
        (t) =>
          t !== "runway_defaults" &&
          t !== "runway_scenarios" &&
          t !== "preview_job_receipts",
      )
        .filter(
          (table) =>
            (metadata && terminal) || table !== "holding_price_metadata_heads",
        )
        .filter(
          (table) =>
            terminal ||
            !/^(investment_history_|investment_transaction_|investment_tax_lots$|app_access_|public_holding_|portfolio_baseline_public_source_versions$)/u.test(
              table,
            ),
        )
        .filter((table) => terminal || !table.startsWith("app_access_"))
        .map((table) => [table, 0]),
    ),
    holding_positions: publicHistory ? 481 : 241,
    holding_position_snapshots: (publicHistory ? 240 : 120) * (history + 2) + 1,
    holding_purchase_reviews: 120 * history + 1,
    holding_price_quotes: 240 * (history + 5),
    holding_price_source_heads: 240,
    ...(metadata && terminal ? { holding_price_metadata_heads: 240 } : {}),
    portfolio_baseline_items: 120,
    manual_holding_submissions: 1,
    households: 2,
  };
}
function oldTableRows(history: 12 | 24, terminal = true, publicHistory = true) {
  return Object.fromEntries(
    Object.entries(tableRows(history, terminal, publicHistory, false)).filter(
      ([name]) => !name.startsWith("exposure_market_"),
    ),
  );
}
// Every synthetic receipt starts from the same checkout. Admission still
// hashes the live sources independently on every validation.
const sourceDigest = migrationSourceDigest();
function receipt(): MigrationSafetyReceipt {
  return MigrationSafetyReceiptSchema.parse({
    version: 2,
    gitSha,
    sourceDigest,
    generatedAt: now.toISOString(),
    baseline: {
      kind: "baseline",
      id: "runway-defaults-schema-v1",
      frontier,
      pending: [],
      scenarios: [
        {
          history: 24,
          mainPositions: 120,
          unrelatedPositions: 120,
          fixtureHash: "d".repeat(64),
          tableRows: {
            ...tableRows(24),
            runway_scenarios: 240,
            preview_job_receipts: 17,
            runway_defaults: 0,
            provider_portfolio_agents: 4,
            provider_portfolio_runs: 720,
            portfolio_watch_checks: 960,
            investment_history_admissions: 480,
            investment_history_captures: 240,
          },
          tablesPreserved: 170,
          schemaObjectsPreserved: 853,
          foreignKeyViolations: 0,
          immutableProbes: 3,
          validation: "applied-schema-preservation",
          migrationMeasurement: "not-applicable-no-pending-sql",
          inboundForeignKeyPlans: "observed-existing-index-and-scan-plans",
          foreignKeyPlanEvidence: {
            digest: "e".repeat(64),
            foreignKeys: 2,
            emptyLookups: 2,
            positiveLookups: 1,
            indexSearches: 1,
            tableScans: 2,
          },
          physicalIntegrity: "unsupported-in-local-d1",
        },
      ],
    },
    cases: readMigrationSafetyRegistry().cases.map((review) => ({
      kind: "upgrade",
      id: review.id,
      frontier: review.frontier,
      pending: review.migrations.map((item) => item.name),
      scenarios: [12, 24].map((history) => ({
        ...upgradeScenario(),
        history,
        fixtureHash: (history === 12 ? "c" : "d").repeat(64),
        tableRows:
          review.id === "runway-defaults-v1" ||
          review.id === "preview-job-receipts-v1" ||
          review.id === "runway-scenarios-v1" ||
          review.id === "history-and-watch-budgets-v1" ||
          review.id === "latest-provider-import-v1" ||
          review.id === "daily-close-source-v1"
            ? {
                ...tableRows(history as 12 | 24),
                ...(review.id === "runway-defaults-v1" && {
                  runway_scenarios: 240,
                  preview_job_receipts: 17,
                }),
                ...(review.id === "preview-job-receipts-v1" && {
                  runway_scenarios: 0,
                }),
                ...(review.id === "history-and-watch-budgets-v1" && {
                  investment_history_admissions: 20 * history,
                  investment_history_captures: 10 * history,
                  portfolio_watch_checks: 40 * history,
                }),
                ...(review.id === "latest-provider-import-v1" && {
                  provider_portfolio_agents: 4,
                  provider_portfolio_runs: 20 * history + 240,
                }),
                exposure_market_observations: 240 * history,
              }
            : review.id === "market-proxy-basis-v1" ||
                review.id === "observed-daily-closes-v1"
              ? {
                  ...Object.fromEntries(
                    Object.entries(tableRows(history as 12 | 24)).filter(
                      ([name]) => name !== "exposure_market_observations",
                    ),
                  ),
                  exposure_market_members: 240,
                  exposure_market_closes: 240 + history,
                }
              : review.id === "exposure-closing-prices-v1"
                ? Object.fromEntries(
                    Object.entries(tableRows(history as 12 | 24)).filter(
                      ([name]) => !name.startsWith("exposure_market_"),
                    ),
                  )
                : [
                      "economics-snapshot-lookup-v1",
                      "price-metadata-continuation-v1",
                    ].includes(review.id)
                  ? oldTableRows(history as 12 | 24)
                  : Object.fromEntries(
                      Object.entries(
                        oldTableRows(
                          history as 12 | 24,
                          review.id === "app-access-v1" ||
                            review.id === "investment-history-v1",
                          review.id !== "distribution-reviews-v1",
                        ),
                      ).filter(
                        ([name]) =>
                          !name.startsWith("app_access_") &&
                          !name.startsWith("investment_history_") &&
                          !name.startsWith("investment_transaction_") &&
                          name !== "investment_tax_lots",
                      ),
                    ),
        tablesPreserved:
          review.id === "runway-scenarios-v1" ||
          review.id === "daily-close-source-v1" ||
          review.id === "latest-provider-import-v1" ||
          review.id === "history-and-watch-budgets-v1"
            ? 167
            : review.id === "market-proxy-basis-v1" ||
                review.id === "observed-daily-closes-v1"
              ? 166
              : review.id === "exposure-closing-prices-v1"
                ? 160
                : [
                      "economics-snapshot-lookup-v1",
                      "price-metadata-continuation-v1",
                    ].includes(review.id)
                  ? 159
                  : review.id === "preview-job-receipts-v1"
                    ? 168
                    : review.id === "runway-defaults-v1"
                      ? 169
                      : Object.keys(
                          oldTableRows(
                            history as 12 | 24,
                            review.id === "app-access-v1" ||
                              review.id === "investment-history-v1",
                            review.id !== "distribution-reviews-v1",
                          ),
                        ).filter(
                          (name) =>
                            !name.startsWith("app_access_") &&
                            !name.startsWith("investment_history_") &&
                            !name.startsWith("investment_transaction_") &&
                            name !== "investment_tax_lots",
                        ).length,
        rowsRead: 10,
        rowsWritten: 4,
        inboundForeignKeyPlans:
          review.id === "latest-provider-import-v1"
            ? "index-only-no-parent-rebuild"
            : review.id === "market-proxy-basis-v1" ||
                review.id === "daily-close-source-v1" ||
                review.id === "history-and-watch-budgets-v1"
              ? "nullable-column-and-trigger-no-table-dml"
              : review.id === "public-source-reviews-v1" ||
                  review.id === "public-inventory-v1" ||
                  review.id === "price-metadata-continuation-v1"
                ? "indexed-current-head-backfill-no-parent-rebuild"
                : review.id === "runway-defaults-v1" ||
                    review.id === "runway-scenarios-v1" ||
                    review.id === "app-access-v1" ||
                    review.id === "observed-daily-closes-v1" ||
                    review.id === "exposure-closing-prices-v1" ||
                    review.id === "investment-history-v1"
                  ? "indexed-new-tables-no-parent-rebuild"
                  : review.id === "preview-job-receipts-v1"
                    ? "standalone-table-no-foreign-keys"
                    : "not-applicable-trigger-only-no-table-dml",
      })),
    })),
  });
}
function futureCase(root: string) {
  const sql = "CREATE TABLE synthetic_unmeasured (id TEXT PRIMARY KEY);\n";
  writeFileSync(
    join(root, "packages/database/migrations", futureMigration),
    sql,
  );
  return {
    kind: "upgrade" as const,
    id: "unimplemented-upgrade-v1",
    frontier,
    migrations: [
      {
        name: futureMigration,
        sha256: createHash("sha256").update(sql).digest("hex"),
      },
    ],
    fixture: "holding-history-v1",
    mainPositions: 120 as const,
    unrelatedPositions: 120 as const,
    histories: [12, 24] as [12, 24],
    maxRowsRead: 20_000,
    maxRowsWritten: 10_000,
  };
}
function upgradeScenario() {
  return {
    history: 12 as const,
    mainPositions: 120 as const,
    unrelatedPositions: 120 as const,
    fixtureHash: "c".repeat(64),
    tableRows: tableRows(12, false, false),
    tablesPreserved: 137,
    schemaObjectsPreserved: 693,
    foreignKeyViolations: 0 as const,
    immutableProbes: 3 as const,
    physicalIntegrity: "unsupported-in-local-d1" as const,
    statements: 1,
    rowsRead: 13_000,
    rowsWritten: 7_000,
    measuredFromFirstStatement: true as const,
    counterSource: "local-workerd-d1-meta" as const,
    inboundForeignKeyPlans:
      "indexed-positive-and-empty-before-destructive-statements" as const,
    completeSequence: "preparation-through-cleanup" as const,
  };
}
const admit = (evidence: unknown, request = { frontier, pending, gitSha }) =>
  assertMigrationSafety({ ...request, receipt: evidence, now });

afterEach(() => {
  for (const root of temporaryRoots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function rejection(
  owner: Parameters<typeof prove>[0],
  action: () => unknown,
  reason: string,
) {
  let message = "";
  try {
    action();
  } catch (e) {
    if (!(e instanceof Error)) throw e;
    message = e.message;
  }
  if (reason) expect(message).toContain(reason);
  prove(
    owner,
    "Invalid migration evidence accepted",
    "The admission check must reject " + (reason || "incomplete verification"),
    message.length > 0,
    false,
    (v) => {
      expect(v).toBe(true);
    },
  );
}
describe("populated D1 migration evidence", () => {
  it("registers every migration and keeps applied SQL byte-identical", ({
    task,
  }) => {
    const registry = readMigrationSafetyRegistry();
    expect(registry.immutableMigrations.at(-1)).toEqual({
      name: immutableFrontier,
      sha256:
        "ee26f2377d723ca9e7d4752b1e1d56de675a9fb4d3b7fbdc05e32d9877281ea2",
    });
    expect(registry.cases).toMatchObject([
      {
        id: "distribution-reviews-v1",
        frontier: immutableFrontier,
        migrations: [{ name: distributionFrontier }],
      },
      {
        id: "public-source-reviews-v1",
        frontier: distributionFrontier,
        migrations: [{ name: sourceFrontier }],
      },
      {
        id: "public-inventory-v1",
        frontier: sourceFrontier,
        migrations: [{ name: inventoryFrontier }],
      },
      {
        id: "gp-reported-total-v1",
        frontier: inventoryFrontier,
        migrations: [{ name: gpFrontier }],
      },
      {
        id: "app-access-v1",
        frontier: gpFrontier,
        migrations: [{ name: appFrontier }],
      },
      {
        id: "investment-history-v1",
        frontier: appFrontier,
        migrations: [{ name: investmentFrontier }],
      },
      {
        id: "economics-snapshot-lookup-v1",
        frontier: investmentFrontier,
        migrations: [{ name: economicsFrontier }],
      },
      {
        id: "price-metadata-continuation-v1",
        frontier: economicsFrontier,
        migrations: [{ name: metadataFrontier }],
      },
      {
        id: "exposure-closing-prices-v1",
        frontier: metadataFrontier,
        migrations: [{ name: closeFrontier }],
      },
      {
        id: "market-proxy-basis-v1",
        frontier: closeFrontier,
        migrations: [{ name: proxyFrontier }],
      },
      {
        id: "observed-daily-closes-v1",
        frontier: proxyFrontier,
        migrations: [{ name: observedFrontier }],
      },
      {
        id: "daily-close-source-v1",
        frontier: observedFrontier,
        migrations: [{ name: provenanceFrontier }],
      },
      {
        id: "latest-provider-import-v1",
        frontier: provenanceFrontier,
        migrations: [{ name: providerFrontier }],
      },
      {
        id: "history-and-watch-budgets-v1",
        frontier: providerFrontier,
        migrations: [{ name: budgetFrontier }],
      },
      {
        id: "runway-scenarios-v1",
        frontier: budgetFrontier,
        migrations: [{ name: runwayFrontier }],
      },
      {
        id: "preview-job-receipts-v1",
        frontier: runwayFrontier,
        migrations: [{ name: receiptsFrontier }],
      },
      {
        id: "runway-defaults-v1",
        frontier: receiptsFrontier,
        migrations: [{ name: frontier }],
      },
    ]);
    expect(registry.baseline).toMatchObject({
      kind: "baseline",
      id: "runway-defaults-schema-v1",
      frontier,
      pending: [],
    });
    prove(
      { task },
      "New table omitted from preservation",
      "The schema manifest must cover Runway",
      IMPLEMENTED_BASELINE_TABLES.includes("runway_scenarios") &&
        IMPLEMENTED_BASELINE_TABLES.includes("runway_defaults"),
      false,
      (v) => {
        expect(v).toBe(true);
      },
    );
    expect(IMPLEMENTED_BASELINE_TABLES).toHaveLength(170);
  });

  it("refuses a registry that attempts to approve rewritten applied history", ({
    task,
  }) => {
    const root = isolatedRegistry();
    const path = join(root, ".tugling/d1-migrations.json");
    const registry = JSON.parse(readFileSync(path, "utf8"));
    const first = registry.immutableMigrations[0];
    const sqlPath = join(root, "packages/database/migrations", first.name);
    const changed =
      readFileSync(sqlPath, "utf8") + "\n-- Synthetic historical rewrite.\n";
    writeFileSync(sqlPath, changed);
    first.sha256 = createHash("sha256").update(changed).digest("hex");
    writeFileSync(path, JSON.stringify(registry));
    rejection(
      { task },
      () => readMigrationSafetyRegistry(root),
      "manifest is immutable",
    );
  });

  it("blocks a new migration until its populated old-schema case is registered", ({
    task,
  }) => {
    const root = isolatedRegistry();
    writeFileSync(
      join(root, "packages/database/migrations/0091_unmeasured.sql"),
      "CREATE TABLE synthetic_unmeasured (id TEXT PRIMARY KEY);\n",
    );
    rejection(
      { task },
      () => readMigrationSafetyRegistry(root),
      "Every new migration requires",
    );
  });

  it("blocks changed historical SQL and missing reviewed migration bytes", ({
    task,
  }) => {
    const root = isolatedRegistry();
    const file = join(root, "packages/database/migrations", immutableFrontier);
    writeFileSync(
      file,
      readFileSync(file, "utf8") + "\n-- Changed historical SQL.\n",
    );
    rejection(
      { task },
      () => readMigrationSafetyRegistry(root),
      "Migration source changed",
    );
    rmSync(file);
    expect(() => readMigrationSafetyRegistry(root)).toThrow(
      "Applied migration history",
    );
  });

  it("blocks duplicate cases and skipped source frontiers", ({ task }) => {
    const root = isolatedRegistry();
    const file = join(root, ".tugling/d1-migrations.json");
    const registry = readMigrationSafetyRegistry();
    const review = futureCase(root);
    registry.cases.push(review, review);
    writeFileSync(file, JSON.stringify(registry));
    rejection(
      { task },
      () => readMigrationSafetyRegistry(root),
      "Duplicate migration safety case",
    );
    registry.cases.pop();
    registry.cases[0]!.frontier = "0088_wefunder_exact_entity_links.sql";
    writeFileSync(file, JSON.stringify(registry));
    expect(() => readMigrationSafetyRegistry(root)).toThrow(
      "exact ordered frontier",
    );
  });

  it("admits only the exact pending suffix and conservatively reserves the largest measured holdout", ({
    task,
  }) => {
    const evidence = receipt();
    expect(
      migrationFootprint([
        { tableRows: { households: 3, holding_position_snapshots: 1681 } },
        { tableRows: { households: 2, holding_position_snapshots: 3121 } },
      ]),
    ).toEqual({ households: 3, holding_position_snapshots: 3121 });
    const admitted = admit(evidence);
    prove(
      { task },
      "Treats a current schema as an upgrade",
      "Admission selects the terminal baseline",
      admitted.kind as string,
      "upgrade",
      (v) => {
        expect(v).toBe("baseline");
      },
    );
    expect(admitted).toMatchObject({
      kind: "baseline",
      caseId: "runway-defaults-schema-v1",
      migrationCost: null,
      footprint: { households: 2, holding_position_snapshots: 6241 },
    });
    expect(Object.keys(admitted.footprint).sort()).toEqual(
      IMPLEMENTED_BASELINE_TABLES,
    );
    expect(admitted.receiptDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(admitted).not.toHaveProperty("rowsRead");
    expect(admitted).not.toHaveProperty("rowsWritten");
  });

  it("admits only the certified terminal suffix and preserves earlier cases", ({
    task,
  }) => {
    const evidence = receipt();
    expect(
      validateMigrationSafetyReceipt(evidence, { gitSha, now }).cases[0]
        ?.scenarios[0],
    ).toMatchObject({ rowsRead: 10, rowsWritten: 4 });
    expect(
      admit(evidence, {
        frontier: receiptsFrontier,
        pending: [frontier],
        gitSha,
      }),
    ).toMatchObject({
      kind: "upgrade",
      caseId: "runway-defaults-v1",
      migrationCost: { rowsRead: 10, rowsWritten: 4 },
    });
    const sparse = receipt();
    sparse.cases.at(-4)!.scenarios[1].tableRows.portfolio_watch_checks = 240;
    rejection(
      { task },
      () => admit(sparse),
      "Daily budgets need prior admissions",
    );
    sparse.cases.at(-4)!.scenarios[1].tableRows.portfolio_watch_checks = 960;
    sparse.cases.at(-5)!.scenarios[1].tableRows.provider_portfolio_runs = 480;
    expect(() => admit(sparse)).toThrow("populated capture history");
    // An older target has several pending migrations; no individual case claims that complete sequence.
    expect(() =>
      admit(evidence, {
        frontier: immutableFrontier,
        pending: [
          distributionFrontier,
          sourceFrontier,
          inventoryFrontier,
          gpFrontier,
          appFrontier,
          investmentFrontier,
          economicsFrontier,
          metadataFrontier,
          closeFrontier,
          proxyFrontier,
          observedFrontier,
          provenanceFrontier,
          providerFrontier,
          budgetFrontier,
          runwayFrontier,
          receiptsFrontier,
          frontier,
        ],
        gitSha,
      }),
    ).toThrow("no exact baseline or populated OLD-schema evidence");
    for (const patch of [
      { rowsRead: 2001 },
      { rowsWritten: 101 },
      {
        inboundForeignKeyPlans:
          "indexed-positive-and-empty-before-destructive-statements" as const,
      },
    ]) {
      const invalid = receipt();
      Object.assign(invalid.cases[0]!.scenarios[0], patch);
      expect(() => admit(invalid)).toThrow("actual D1 row budget");
    }
    for (const patch of [
      { rowsRead: 15001 },
      { rowsWritten: 10001 },
      { rowsRead: 0, rowsWritten: 0 },
    ]) {
      const invalid = receipt();
      Object.assign(invalid.cases[1]!.scenarios[0], patch);
      expect(() => admit(invalid)).toThrow();
    }
    const zero = receipt();
    for (const scenario of zero.cases[0]!.scenarios) {
      scenario.rowsRead = 0;
      scenario.rowsWritten = 0;
    }
    expect(() =>
      validateMigrationSafetyReceipt(zero, { gitSha, now }),
    ).not.toThrow();
  });

  it("refuses a populated legacy upgrade because forward indexes would run too late", ({
    task,
  }) => {
    const legacyFrontier =
      readMigrationSafetyRegistry().immutableMigrations.at(-2)!.name;
    rejection(
      { task },
      () =>
        admit(undefined, {
          frontier: legacyFrontier,
          pending: [
            immutableFrontier,
            distributionFrontier,
            sourceFrontier,
            inventoryFrontier,
            gpFrontier,
            appFrontier,
            investmentFrontier,
            economicsFrontier,
            metadataFrontier,
            closeFrontier,
            proxyFrontier,
            observedFrontier,
            provenanceFrontier,
            providerFrontier,
            budgetFrontier,
            runwayFrontier,
            receiptsFrontier,
            frontier,
          ],
          gitSha,
        }),
      "forward indexes run after the unsafe rebuild",
    );
  });

  it("rejects unknown frontiers and omitted, reordered or injected pending migrations", ({
    task,
  }) => {
    for (const request of [
      { frontier: "9999_unknown.sql", pending, gitSha },
      { frontier, pending: [futureMigration], gitSha },
      { frontier, pending: [futureMigration, "0091_injected.sql"], gitSha },
      { frontier, pending: ["0091_injected.sql", futureMigration], gitSha },
    ])
      rejection(
        { task },
        () => admit(receipt(), request),
        "frontier and pending sequence",
      );
  });

  it("rejects absent, different-source, different-revision and stale or future receipts", ({
    task,
  }) => {
    rejection({ task }, () => admit(undefined), "");
    const otherSource = receipt();
    otherSource.sourceDigest = "b".repeat(64);
    expect(() => admit(otherSource)).toThrow("this revision and source");
    const otherRevision = receipt();
    otherRevision.gitSha = "b".repeat(40);
    expect(() => admit(otherRevision)).toThrow("this revision and source");
    // Use the real source layout and registry, with only synthetic edits.
    const root = isolatedRegistry();
    for (const path of MIGRATION_SAFETY_SOURCES)
      cpSync(path, join(root, path), { recursive: true });
    const evidence = receipt();
    for (const independent of [
      "scripts/test-support/watchdog-removal.ts",
      "scripts/test-support/pdf-sandbox-caller.ts",
      "packages/database/src/cash-accounts.ts",
      "packages/database/src/cash-accounts.test.ts",
    ])
      writeFileSync(join(root, independent), "// synthetic edit");
    expect(migrationSourceDigest(root)).toBe(evidence.sourceDigest);
    expect(() =>
      validateMigrationSafetyReceipt(
        evidence,
        { gitSha: "b".repeat(40), now },
        root,
      ),
    ).toThrow("this revision and source");
    let prior = evidence.sourceDigest;
    for (const sensitive of [
      "scripts/test-support/legal-documents.ts",
      "scripts/test-support/new-migration-input.ts",
      "packages/database/src/holding-imports.ts",
      "packages/database/src/new-unit.test.ts",
    ]) {
      writeFileSync(join(root, sensitive), "// synthetic edit");
      const changed = migrationSourceDigest(root);
      expect(changed, sensitive).not.toBe(prior);
      prior = changed;
    }
    expect(() =>
      validateMigrationSafetyReceipt(evidence, { gitSha, now }, root),
    ).toThrow("this revision and source");
    for (const generatedAt of [
      "2026-08-31T11:59:59.999Z",
      "2026-09-01T12:00:00.001Z",
    ]) {
      const stale = receipt();
      stale.generatedAt = generatedAt;
      expect(() => admit(stale)).toThrow("stale or from a future clock");
    }
  });

  it("rejects missing, duplicate and wrongly ordered history or case evidence", ({
    task,
  }) => {
    const missing = { ...receipt(), baseline: undefined };
    rejection({ task }, () => admit(missing), "");
    const duplicate = receipt();
    duplicate.cases.push({
      kind: "upgrade",
      id: "unimplemented-upgrade-v1",
      frontier,
      pending: [futureMigration],
      scenarios: [
        upgradeScenario(),
        {
          ...upgradeScenario(),
          history: 24,
          fixtureHash: "d".repeat(64),
          tableRows: tableRows(24),
        },
      ],
    });
    expect(() => admit(duplicate)).toThrow("omitted or duplicated");
    const histories = receipt();
    expect(() =>
      admit({
        ...histories,
        baseline: {
          ...histories.baseline,
          scenarios: [{ ...histories.baseline.scenarios[0], history: 12 }],
        },
      }),
    ).toThrow();
    const repeatedBaseline = receipt();
    repeatedBaseline.baseline.scenarios.push(
      repeatedBaseline.baseline.scenarios[0],
    );
    expect(() => admit(repeatedBaseline)).toThrow();
    const upgrade = duplicate.cases[0]!;
    for (const holdouts of [
      [],
      [upgrade.scenarios[0]],
      [...upgrade.scenarios].reverse(),
    ])
      expect(() =>
        MigrationSafetyReceiptSchema.parse({
          ...receipt(),
          cases: [{ ...upgrade, scenarios: holdouts }],
        }),
      ).toThrow();
    const absentHoldout = receipt();
    absentHoldout.baseline.scenarios.pop();
    expect(() => admit(absentHoldout)).toThrow();
  });

  it("rejects missing actual counters, unsafe integers, over-budget work and failed preservation", ({
    task,
  }) => {
    prove(
      { task },
      "Admit an unmetered schema change",
      "Validate the counters before admission",
      MigrationSafetyScenarioSchema.safeParse({
        ...upgradeScenario(),
        rowsRead: undefined,
      }).success,
      true,
      (v) => {
        expect(v).toBe(false);
      },
    );
    expect(
      MigrationSafetyScenarioSchema.parse(upgradeScenario()),
    ).toMatchObject({ rowsRead: 13_000, rowsWritten: 7_000 });
    for (const patch of [
      { statements: 0 },
      { rowsRead: undefined },
      { rowsRead: 0 },
      { rowsRead: Number.MAX_SAFE_INTEGER + 1 },
      { rowsWritten: 0 },
      { rowsWritten: -1 },
      { measuredFromFirstStatement: false },
      { inboundForeignKeyPlans: "indexed-only-after-migration" },
      { completeSequence: "preparation-omitted" },
    ])
      expect(() =>
        MigrationSafetyScenarioSchema.parse({ ...upgradeScenario(), ...patch }),
      ).toThrow();
    const unauthorized = receipt();
    unauthorized.cases.push({
      kind: "upgrade",
      id: "unimplemented-upgrade-v1",
      frontier,
      pending: [futureMigration],
      scenarios: [
        { ...upgradeScenario(), rowsRead: 20_001 },
        {
          ...upgradeScenario(),
          history: 24,
          fixtureHash: "d".repeat(64),
          tableRows: tableRows(24),
          rowsWritten: 10_001,
        },
      ],
    });
    expect(() => admit(unauthorized)).toThrow("omitted or duplicated");
    for (const patch of [
      { foreignKeyViolations: 1 },
      { immutableProbes: 2 },
      { tablesPreserved: 136 },
      { schemaObjectsPreserved: 690 },
      { inboundForeignKeyPlans: "indexed-positive-and-empty" },
      { statements: 0 },
      { rowsRead: 0 },
      { rowsWritten: 0 },
    ]) {
      const invalid = receipt();
      Object.assign(invalid.baseline.scenarios[0], patch);
      expect(() =>
        validateMigrationSafetyReceipt(invalid, { gitSha, now }),
      ).toThrow();
    }
  });

  it("rejects incomplete footprints, underfilled scale and reused history fixtures", ({
    task,
  }) => {
    const absent = receipt();
    delete absent.baseline.scenarios[0].tableRows.holding_positions;
    rejection({ task }, () => admit(absent), "footprint evidence");
    const differentTables = receipt();
    delete differentTables.baseline.scenarios[0].tableRows
      .actual_liquidity_events;
    differentTables.baseline.scenarios[0].tableRows.synthetic_other_table = 0;
    expect(() => admit(differentTables)).toThrow("footprint evidence");
    const tooLittleHistory = receipt();
    tooLittleHistory.baseline.scenarios[0].tableRows.holding_position_snapshots =
      tableRows(12).holding_position_snapshots;
    expect(() => admit(tooLittleHistory)).toThrow("populated scale");
    const tooFewReviews = receipt();
    tooFewReviews.baseline.scenarios[0].tableRows.holding_purchase_reviews =
      tableRows(12).holding_purchase_reviews;
    expect(() => admit(tooFewReviews)).toThrow("populated scale");
    const sameFixture = receipt();
    sameFixture.cases.push({
      kind: "upgrade",
      id: "unimplemented-upgrade-v1",
      frontier,
      pending: [futureMigration],
      scenarios: [
        upgradeScenario(),
        { ...upgradeScenario(), history: 24, tableRows: tableRows(24) },
      ],
    });
    expect(() => MigrationSafetyReceiptSchema.parse(sameFixture)).toThrow(
      "same fixture",
    );
  });
  it("refuses metadata-only future baseline and upgrade registrations", ({
    task,
  }) => {
    const root = isolatedRegistry();
    const path = join(root, ".tugling/d1-migrations.json");
    const registry = readMigrationSafetyRegistry();
    registry.baseline.fixture = "unimplemented-fixture-v2";
    writeFileSync(path, JSON.stringify(registry));
    rejection(
      { task },
      () => readMigrationSafetyRegistry(root),
      "implemented fixture and canonical runner",
    );
    registry.baseline.fixture = "holding-history-v1";
    registry.cases.push(futureCase(root));
    writeFileSync(path, JSON.stringify(registry));
    expect(() => readMigrationSafetyRegistry(root)).toThrow("exact terminal");
    registry.baseline.frontier = futureMigration;
    writeFileSync(path, JSON.stringify(registry));
    expect(() => readMigrationSafetyRegistry(root)).toThrow(
      "metadata-only approval",
    );
  });

  it("rejects a wrong-frontier baseline, nonempty baseline pending SQL and fake baseline counters", ({
    task,
  }) => {
    const wrong = receipt();
    wrong.baseline.frontier = "0088_wefunder_exact_entity_links.sql";
    rejection(
      { task },
      () => admit(wrong),
      "exact registered terminal frontier",
    );
    expect(() =>
      MigrationSafetyReceiptSchema.parse({
        ...receipt(),
        baseline: { ...receipt().baseline, pending: [futureMigration] },
      }),
    ).toThrow();
    expect(() =>
      MigrationSafetyReceiptSchema.parse({
        ...receipt(),
        baseline: {
          ...receipt().baseline,
          scenarios: receipt().baseline.scenarios.map((scenario) => ({
            ...scenario,
            rowsRead: 0,
            rowsWritten: 0,
          })),
        },
      }),
    ).toThrow();
  });

  it("rejects missing or fabricated baseline foreign-key plan coverage", ({
    task,
  }) => {
    for (const patch of [
      { emptyLookups: 1 },
      { positiveLookups: 0 },
      { positiveLookups: 3 },
      { indexSearches: 0 },
      { tableScans: 0 },
      { tableScans: 3 },
    ]) {
      const invalid = receipt();
      Object.assign(
        invalid.baseline.scenarios[0].foreignKeyPlanEvidence,
        patch,
      );
      rejection({ task }, () => admit(invalid), "");
    }
  });

  it("rejects extra schema objects and changed definitions during exact baseline preservation", async ({
    task,
  }) => {
    const object = {
      type: "table",
      name: "synthetic_preserved",
      sql: "CREATE TABLE synthetic_preserved (id TEXT PRIMARY KEY)",
    };
    const fixture = {
      tables: [],
      objects: [object],
    } as unknown as PopulatedMigrationFixture;
    const database = (objects: unknown[]) =>
      ({
        batch: () => Promise.resolve([]),
        prepare: (sql: string) => ({
          all: () =>
            Promise.resolve({
              results: sql === "PRAGMA foreign_key_check" ? [] : objects,
            }),
        }),
      }) as unknown as D1Database;
    const kept = await preserveMigrationFixture(
      database([object]),
      fixture,
      true,
    );
    prove(
      { task },
      "Schema object vanished after migration",
      "Only the schema verifier compares exact object definitions",
      kept.schemaObjectsPreserved,
      0,
      (n) => {
        expect(n).toBe(1);
      },
    );
    await expect(
      preserveMigrationFixture(
        database([
          object,
          {
            type: "index",
            name: "synthetic_extra",
            sql: "CREATE INDEX synthetic_extra ON synthetic_preserved(id)",
          },
        ]),
        fixture,
        true,
      ),
    ).rejects.toThrow("complete schema object set");
    await expect(
      preserveMigrationFixture(
        database([
          { ...object, sql: "CREATE TABLE synthetic_preserved (id TEXT)" },
        ]),
        fixture,
        true,
      ),
    ).rejects.toThrow("lost or changed old schema object");
  });
});

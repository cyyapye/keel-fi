import { investmentMigrationHistory } from "./investment-migration-history";
import { publicMigrationHistory } from "./public-migration-history";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Miniflare, Log, LogLevel, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";
import { z } from "zod";
import { D1HoldingImportRepository } from "../../packages/database/src/holding-imports";
import { D1PositionPurchaseRepository } from "../../packages/database/src/position-purchases";
import { D1ManualHoldingRepository } from "../../packages/database/src/manual-holdings";
import { LegalDocumentTestD1 } from "./legal-documents";
import { syntheticWefunderImport } from "./wefunder-holdings";
import { copyCostSeed, costSeedInput, sealCostSeed } from "./d1-cost-seed";
import { allocateCostDirectory } from "./d1-cost";
import {
  EncodedMigrationFixturesSchema,
  POPULATED_FIXTURE_BYTE_LIMIT,
  PopulatedFixtureFrontierSchema,
  fixtureOutput,
  readExpectedFixtureStore,
} from "./populated-migration-fixture-store";

// Validate each complete row once at the fixture boundary. Millions of
// numeric and null cells would otherwise allocate failed string-union issues.
type Cell = string | number | null;
const fixtureRow = z.custom<Cell[]>(
  (value) =>
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        item === null ||
        typeof item === "string" ||
        (typeof item === "number" && Number.isFinite(item)),
    ),
);
const SchemaObject = z.object({
  type: z.string(),
  name: z.string(),
  sql: z.string().nullable(),
});
const Table = z.object({
  name: z.string(),
  columns: z.array(z.string()),
  rows: z.array(fixtureRow),
  sha256: z.string(),
});
const FixtureSchema = z.object({
  frontier: PopulatedFixtureFrontierSchema,
  history: z.number().int().min(12).max(24),
  mainPositions: z.literal(120),
  unrelatedPositions: z.literal(120),
  tables: z.array(Table),
  objects: z.array(SchemaObject),
  foreignKeys: z.array(
    z.object({
      child: z.string(),
      parent: z.string(),
      from: z.string(),
      indexed: z.boolean(),
    }),
  ),
  counts: z.record(z.string(), z.number().int().nonnegative()),
  hash: z.string(),
});
export type PopulatedMigrationFixture = z.infer<typeof FixtureSchema>;
const runtimePlatformObjects = new WeakMap<
  D1Database,
  z.infer<typeof SchemaObject>[]
>();
const TableDigestSchema = z.object({
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  rows: z.number().int().nonnegative(),
});
const runtimeTableDigests = new WeakMap<
  D1Database,
  (
    tables: PopulatedMigrationFixture["tables"],
  ) => Promise<z.infer<typeof TableDigestSchema>[]>
>();
export const migrationDigest = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
const identifier = (value: string) => `"${value.replaceAll('"', '""')}"`;
const sortedRows = (rows: unknown[][]) =>
  rows.map((row) => JSON.stringify(row)).sort();
const canonicalRows = (sorted: string[]) => "[" + sorted.join(",") + "]";
const normalizedSql = (sql: unknown) =>
  String(sql)
    .split("\n")
    .filter((line) => !/^\s*--/u.test(line))
    .map((line) => line.trimEnd())
    .filter((line) => line.trim())
    .join("\n");
const time = "2026-08-20T12:00:00.000Z";

export function hasUsableMigrationForeignKeyIndex(
  db: DatabaseSync,
  child: string,
  column: string,
) {
  return db
    .prepare(`PRAGMA index_list(${identifier(child)})`)
    .all()
    .some((index) => {
      const name = String(index.name);
      if (
        db.prepare(`PRAGMA index_info(${identifier(name)})`).all()[0]?.name !==
        column
      )
        return false;
      if (index.partial === 0) return true;

      // Equality on the child key excludes NULL. Accept only that exact
      // partial predicate, and prove SQLite can use it without adding a filter
      // to the foreign-key lookup. Arbitrary partial indexes are insufficient.
      const sql = db
        .prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name=?")
        .get(name)?.sql;
      const predicate = /\bWHERE\s+(.+)$/isu
        .exec(String(sql))?.[1]
        ?.trim()
        .replace(/;$/u, "")
        .replace(/\s+/gu, " ")
        .toUpperCase();
      if (
        ![column, identifier(column)].some(
          (key) => predicate === `${key} IS NOT NULL`.toUpperCase(),
        )
      )
        return false;
      const details = db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT ${identifier(column)} FROM ${identifier(child)} WHERE ${identifier(column)}=?`,
        )
        .all("synthetic-missing-reference")
        .map((row) => String(row.detail));
      return details.some(
        (detail) =>
          /\bSEARCH\b/u.test(detail) &&
          !/\bSCAN\b/u.test(detail) &&
          detail.includes(name),
      );
    });
}

class ManualFixtureD1 extends LegalDocumentTestD1 {
  override batch(statements: Parameters<LegalDocumentTestD1["batch"]>[0]) {
    this.sqlite.exec("BEGIN");
    try {
      const results = statements.map((statement) =>
        /^\s*(SELECT|WITH|EXPLAIN|PRAGMA)\b/iu.test(statement.sql)
          ? {
              success: true,
              results: this.sqlite
                .prepare(statement.sql)
                .all(...statement.values),
              meta: { changes: 0 },
            }
          : { ...statement.execute(), results: [] },
      );
      this.sqlite.exec("COMMIT");
      return Promise.resolve(results);
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
}

function insertBaseline(
  db: DatabaseSync,
  round: number,
  positions: { position_id: string; snapshot_id: string }[],
) {
  const base = db
    .prepare(
      "SELECT * FROM forecast_snapshots WHERE scenario_id='scn_fi' ORDER BY version DESC LIMIT 1",
    )
    .get()!;
  const snapshotId = `synthetic_migration_forecast_${round}`;
  const data = {
    ...base,
    id: snapshotId,
    version: Number(base.version) + 1,
    input_hash: migrationDigest(`synthetic migration baseline ${round}`),
    trigger: "Portfolio baseline",
  };
  const columns = Object.keys(data);
  db.prepare(
    `INSERT INTO forecast_snapshots (${columns.map(identifier).join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
  ).run(
    ...columns.map(
      (column) => data[column as keyof typeof data] as SQLInputValue,
    ),
  );
  const baselineId = `synthetic_migration_baseline_${round}`;
  db.prepare(
    `INSERT INTO portfolio_baselines (id,household_id,source_revision,source_observed_at,position_count,public_market_value_minor,private_paper_value_minor,unknown_value_count,potential_duplicate_count,prior_fi_eligible_liquid_minor,fi_eligible_liquid_minor,base_forecast_snapshot_id,cash_flow_plan_id,forecast_snapshot_id,goal_version_id,change_note,created_by_user_id,created_at,immutable) VALUES (?,'hh_demo',?,'2026-08-20T00:00:00.000Z',?,0,0,?,0,182500000,182500000,?,'cf_fi',?,NULL,'Synthetic populated migration cost.','usr_demo',?,1)`,
  ).run(
    baselineId,
    migrationDigest(`baseline ${round}`),
    positions.length,
    positions.length,
    base.id!,
    snapshotId,
    time,
  );
  const insert = db.prepare(
    `INSERT INTO portfolio_baseline_items (id,household_id,baseline_id,position_id,snapshot_id,provider,classification,value_minor,value_state,observed_at,duplicate_key,created_at) VALUES (?,'hh_demo',?,?,?,'wefunder','private_paper',NULL,'not_reported','2026-08-20T00:00:00.000Z',NULL,?)`,
  );
  for (const [index, row] of positions.entries())
    insert.run(
      `synthetic_migration_baseline_item_${round}_${index}`,
      baselineId,
      row.position_id,
      row.snapshot_id,
      time,
    );
}

function seedPriceMetadataHistory(db: DatabaseSync, history: number) {
  const sources = db
    .prepare(
      `SELECT p.id,p.household_id,a.import_row_id FROM holding_positions p
    JOIN holding_import_application_heads head ON head.position_id=p.id
    JOIN holding_import_applications a ON a.id=head.application_id
    WHERE p.provider='wefunder' ORDER BY p.household_id,p.id`,
    )
    .all();
  if (sources.length !== 240)
    throw new Error("Missing main/unrelated price history sources");
  const insert = db.prepare(`INSERT INTO holding_price_quotes
    (id,household_id,source_position_id,import_row_id,review_id,price_micros,price_date,share_class,basis_json,source_label,source_url,observed_at,accepted_at,decision_policy)
    VALUES(?,?,?,?,NULL,?,?,?,?,'Synthetic source',NULL,?,?,'accepted-import-price-v1')`);
  for (const source of sources) {
    for (let revision = 0; revision < history + 5; revision++) {
      const initial = revision === 0;
      const split = revision === history;
      const classOnly = revision === history + 1;
      const historical = revision === history + 2;
      const future = revision === history + 3;
      insert.run(
        `synthetic-price-${String(source.id)}-${String(revision).padStart(3, "0")}`,
        source.household_id!,
        source.id!,
        source.import_row_id!,
        initial ? 200_000_000 : 20_000_000,
        historical
          ? "2026-08-19"
          : future
            ? "2026-08-21"
            : revision < history
              ? "2026-08-20"
              : null,
        initial || classOnly
          ? "Common"
          : historical || future
            ? "Ineligible class"
            : null,
        initial || split || historical || future
          ? JSON.stringify({
              key: "issuer-original",
              unitsPerOriginal: initial ? 1 : split ? 10 : 999,
            })
          : null,
        revision < history
          ? time
          : `2026-08-20T12:00:${String(revision - history + 1).padStart(2, "0")}.000Z`,
        revision < history
          ? time
          : `2026-08-20T12:00:${String(revision - history + 1).padStart(2, "0")}.000Z`,
      );
    }
  }
}

function seedMarketDecisions(db: DatabaseSync, history: number) {
  db.exec(`INSERT INTO companies(id,household_id,legal_name,status,created_at,updated_at)
    SELECT 'synthetic-issuer-'||id,id,'Synthetic issuer','active','2026-08-20','2026-08-20' FROM households;
    INSERT INTO canonical_exposures
    (id,household_id,exposure_kind,canonical_name,company_id,resolution_method,evidence_sha256,created_by_user_id,created_at,immutable)
    SELECT 'synthetic-listed-'||id,id,'private_company','Synthetic issuer','synthetic-issuer-'||id,'reviewed_company',hex(zeroblob(32)),owner_user_id,'2026-08-20',1
    FROM households;
    INSERT INTO holding_position_exposure_mappings
    (id,household_id,position_id,exposure_id,relationship_kind,allocation_ppm,status,decision_source,decision_reference,
     evidence_sha256,effective_at,version,supersedes_mapping_id,accepted_by_user_id,accepted_at,immutable)
    SELECT 'synthetic-listed-'||p.id,h.id,p.id,'synthetic-listed-'||h.id,'look_through',1000000,'active','review','Synthetic fixture',
      hex(zeroblob(32)),'2026-08-20',1,NULL,h.owner_user_id,'2026-08-20',1
    FROM holding_positions p JOIN households h ON h.id=p.household_id WHERE p.provider='wefunder';
    INSERT INTO exposure_market_listings
    SELECT DISTINCT m.exposure_id,'synthetic-issuer','SYN','Exchange','Common','original','2026-08-20','https://example.invalid/listing','USD'
    FROM holding_position_exposure_heads m JOIN holding_positions p ON p.id=m.position_id
    WHERE p.provider='wefunder' AND m.status='active';
    INSERT INTO exposure_market_closes SELECT exposure_id || '-q1',exposure_id,first_session,1,25000000,1,
      'https://example.invalid/close','2026-08-20T18:00:00Z' FROM exposure_market_listings;
    INSERT INTO exposure_market_decisions
    SELECT l.exposure_id||'-d1',l.exposure_id,1,l.exposure_id||'-q1',h.owner_user_id,'follow','old-review',
      json_group_array(json_object('id',m.position_id,'mappingId',m.mapping_id)),'2026-08-21T08:00:00Z'
    FROM exposure_market_listings l JOIN holding_position_exposure_heads m ON m.exposure_id=l.exposure_id
    JOIN households h ON h.id=m.household_id GROUP BY l.exposure_id;`);
  // Same-session corrections grow history independently of the active member count.
  const revise = db.prepare(`INSERT INTO exposure_market_closes
    SELECT l.exposure_id||'-r'||?1,l.exposure_id,l.first_session,?1,25000000+?1,1,
    'https://example.invalid/correction','2026-08-21T09:00:00Z'
    FROM exposure_market_listings l WHERE l.exposure_id IN
    (SELECT min(m.exposure_id) FROM exposure_market_members m JOIN canonical_exposures e ON e.id=m.exposure_id GROUP BY e.household_id)`);
  for (let revision = 2; revision <= history; revision++)
    revise.run({ "1": revision });
}

function seedProviderRuns(db: DatabaseSync, history: number) {
  // The latest finish has many tied completions. Its newest request wins,
  // even though a later request finished earlier. One agent has only failures.
  // Keep 120 runs per foreign agent while doubling each main history.
  db.exec(`INSERT INTO provider_portfolio_agents
    (id, household_id, provider, registered_by_user_id, interval, last_seen_at, created_at, updated_at)
    SELECT substr(provider,1,1)||CASE WHEN id='hh_demo' THEN '1' ELSE '2' END,
      id, provider, owner_user_id, 'off',
      '${time}', '${time}', '${time}'
    FROM households CROSS JOIN (SELECT 'sydecar' provider UNION ALL SELECT 'tokenfolio')`);
  const document = db.prepare(`INSERT INTO source_documents
    (id,household_id,object_key,file_name,content_type,byte_size,sha256,effective_date,
     retrieved_at,source_label,review_status,created_at)
    VALUES (?,?,?,'capture.csv','text/csv',100,?,'2026-08-20',?,'Synthetic capture','pending_review',?)`);
  const capture = db.prepare(`INSERT INTO holding_imports
    (id,household_id,source_document_id,provider,parser_schema,row_count,created_by,created_at)
    VALUES (?,?,?,?,?,1,?,?)`);
  for (const agent of db
    .prepare("SELECT * FROM provider_portfolio_agents ORDER BY id")
    .all()) {
    for (const kind of ["prior", "latest"]) {
      const id = `${kind}-${String(agent.id)}`;
      document.run(
        id,
        agent.household_id!,
        `synthetic/${id}.csv`,
        migrationDigest(id),
        time,
        time,
      );
      capture.run(
        id,
        agent.household_id!,
        id,
        agent.provider!,
        `${String(agent.provider)}_keel_template_v1`,
        agent.registered_by_user_id!,
        time,
      );
    }
  }
  db.prepare(
    `WITH RECURSIVE runs(n) AS (
      VALUES(1) UNION ALL SELECT n+1 FROM runs WHERE n < ?1
    ), history AS (
      SELECT *, id = 't1' OR n = depth failed,
        strftime('%Y-%m-%dT%H:%M:%fZ','2026-08-20','+'||n||' seconds') requested
      FROM (SELECT *, CASE WHEN household_id='hh_demo' THEN ?1 ELSE 120 END depth
        FROM provider_portfolio_agents) CROSS JOIN runs WHERE n <= depth
    )
    INSERT INTO provider_portfolio_runs
      (id,household_id,agent_id,requested_by_user_id,request_kind,status,
       import_id,error_code,requested_at,started_at,finished_at)
    SELECT id||'-'||n,household_id,id,registered_by_user_id,'manual',
      CASE WHEN failed THEN 'failed' ELSE 'completed' END,
      CASE WHEN NOT failed THEN (CASE WHEN n = depth-2 THEN 'latest-' ELSE 'prior-' END)||id END,
      CASE WHEN failed THEN 'unexpected_failure' END,requested,requested,
      CASE WHEN n = depth-1 THEN '2026-08-20T11:00:00.000Z' ELSE '${time}' END
    FROM history`,
  ).run({ "1": history * 10 });
}

function seedDailyBudgets(db: DatabaseSync, history: number) {
  // Legacy fractional limits, both open and settled reservations, tied watch
  // timestamps, and two households sharing each virtual day.
  db.exec(`INSERT INTO connector_accounts
    (id, household_id, connector_type, display_label, secret_reference, status, created_at)
    SELECT 'budget-'||id,id,'plaid-investments','Synthetic budget','synthetic','active','${time}' FROM households;
    INSERT INTO connector_sync_runs
      (id, household_id, connector_account_id, status, started_at, finished_at, discovered_count, proposed_count)
    WITH RECURSIVE days(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM days WHERE n<${history * 10})
    SELECT 'budget-'||h.id||'-'||n,h.id,'budget-'||h.id,'succeeded',
      date('2025-01-01','+'||n||' days')||'T00:00:00.000Z',
      date('2025-01-01','+'||n||' days')||'T00:01:00.000Z',0,0 FROM households h CROSS JOIN days;
    INSERT INTO investment_history_admissions
    SELECT r.id,r.household_id,(SELECT min(connection_id) FROM holding_import_connections WHERE household_id=r.household_id),
      substr(r.started_at,1,10),r.started_at,1900,90.5
    FROM connector_sync_runs r WHERE r.id LIKE 'budget-%';
    INSERT INTO investment_history_captures
    SELECT 'capture-'||a.run_id,a.household_id,a.connection_id,
      (SELECT min(import_id) FROM holding_import_connections WHERE connection_id=a.connection_id),
      a.admitted_at,a.admitted_at,'{}','investment-history-v1',(SELECT COALESCE(MAX(sequence),0) FROM investment_history_captures)+row_number() OVER (ORDER BY a.run_id),a.run_id,1800
    FROM investment_history_admissions a WHERE a.household_id='hh_demo';
    INSERT INTO portfolio_watch_sources
      (id, household_id, watch_target_id, company_id, source_kind, source_class, canonical_url, allowed_origin,
       allowed_path_prefix, status, authority_ppm, identity_confidence_ppm, operational_health_ppm, coverage_json, created_at, updated_at)
    SELECT 'watch-'||household_id,household_id,id,company_id,'official_company_web','official_company',
      'https://synthetic.example/','https://synthetic.example','/','active',1000000,1000000,1000000,'{}','${time}','${time}'
    FROM portfolio_watch_targets WHERE company_id='synthetic-issuer-'||household_id;
    INSERT INTO portfolio_watch_runs
    SELECT run_id,household_id,'scheduled',admitted_at,utc_day||'T00:15:00.000Z' FROM investment_history_admissions
    UNION ALL SELECT 'm-'||run_id,household_id,'manual',utc_day||'T01:00:00.000Z',utc_day||'T01:15:00.000Z'
    FROM investment_history_admissions;
    INSERT INTO portfolio_watch_checks(id,run_id,source_id,state,requested_at,completed_at)
    SELECT id,id,'watch-'||household_id,'succeeded',requested_at,deadline_at FROM portfolio_watch_runs;`);
}

type Frontier = PopulatedMigrationFixture["frontier"];

async function buildFixture(
  history: number,
  target: Frontier,
  captureOld?: (fixture: PopulatedMigrationFixture) => void,
) {
  const withBudgets =
    target === "0102-budget" ||
    target === "0103" ||
    target === "0104" ||
    target === "0105" ||
    target === "0105-runway" ||
    target === "0106";
  const withRuns = target === "0101-runs" || target === "0102" || withBudgets;
  const withObservations =
    target === "0100-observations" || target === "0101" || withRuns;
  const frontier =
    withObservations ||
    target === "0100" ||
    target === "0099" ||
    target === "0098-market"
      ? "0098"
      : target;
  const oldFiles = migrationFiles("0088");
  const db = new DatabaseSync(":memory:");
  // Re-read the SQLite oracle at every frontier. Only reuse the sort and
  // hash when the complete ordered cell and column bytes still match.
  const previous = new Map<string, z.infer<typeof Table>>();
  // Keep the existing receipt identity (an array of serialized strings).
  // Preservation hashes an array of rows instead, avoiding a second round
  // of escaping and copying every nested document on each D1 readback.
  const receiptHashes = new Map<string, string>();
  const sameCells = (row: unknown[], prior: unknown[]) =>
    row.length === prior.length &&
    row.every((value, index) => Object.is(value, prior[index]));
  // The pinned Node version returns keyed objects from StatementSync.all().
  // Collect the native SQL values in projection order without materializing
  // and copying a keyed object for each row. The oracle still visits every
  // cell, validates its type and hashes it independently of D1's JSON path.
  let collecting: unknown[][] | undefined;
  db.function(
    "capture_fixture_row",
    { varargs: true, directOnly: true },
    (...cells) => {
      if (!collecting) throw new Error("Unexpected fixture row");
      collecting.push(cells);
      return null;
    },
  );
  const statements = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
  try {
    db.exec("PRAGMA foreign_keys=ON");
    if (db.prepare("PRAGMA foreign_keys").get()?.foreign_keys !== 1)
      throw new Error("SQLite fixture must enforce foreign keys");
    for (const file of [...oldFiles, "packages/database/seed/synthetic.sql"])
      db.exec(readFileSync(file, "utf8"));
    const prepare = db.prepare.bind(db);
    db.prepare = (sql) => {
      let statement = statements.get(sql);
      if (statement === undefined) {
        statement = prepare(sql);
        statements.set(sql, statement);
      }
      return statement;
    };
    db.prepare(
      "INSERT INTO users(id,access_subject,email,display_name,created_at) VALUES ('usr_migration_foreign','synthetic-migration-foreign','migration-foreign@example.invalid','Synthetic Foreign User',?)",
    ).run(time);
    db.prepare(
      "INSERT INTO households(id,owner_user_id,name,base_currency,created_at) VALUES ('hh_migration_foreign','usr_migration_foreign','Synthetic unrelated household','USD',?)",
    ).run(time);
    const repository = new D1HoldingImportRepository(
      new LegalDocumentTestD1(db).asD1(),
    );
    const purchases = new D1PositionPurchaseRepository(
      new LegalDocumentTestD1(db).asD1(),
    );
    for (const [subject, rounds] of [
      ["synthetic-access-subject", history],
      ["synthetic-migration-foreign", 2],
    ] as const) {
      const template = await syntheticWefunderImport({
        count: 120,
        legalName: (index) =>
          `Synthetic Migration ${subject === "synthetic-access-subject" ? "Main" : "Foreign"} SPV ${index}`,
        investmentPrefix: `Synthetic Migration ${subject}`,
      });
      for (let round = 0; round < rounds; round++) {
        const input = {
          ...template,
          sha256: migrationDigest(`${subject}:120:${round}`),
          objectKey: `synthetic/migration/${subject}/${round}.csv`,
          rows: template.rows.map((row) => ({
            ...row,
            investedMinor: row.investedMinor + round,
          })),
        };
        const staged = await repository.stageHoldingImport(subject, input);
        await repository.applyHoldingImport(subject, staged.preview.id, {
          currency: "USD",
          decisions: staged.preview.rows.map((row) => ({
            rowId: row.id,
            decision: "accepted" as const,
            rationale: "Accepted synthetic populated migration fixture.",
          })),
        });
        if (subject === "synthetic-access-subject") {
          const positions = db
            .prepare(
              "SELECT a.position_id,a.snapshot_id FROM holding_import_applications a JOIN holding_import_rows r ON r.id=a.import_row_id WHERE r.import_id=? ORDER BY a.position_id",
            )
            .all(staged.preview.id) as {
            position_id: string;
            snapshot_id: string;
          }[];
          if (positions.length !== 120)
            throw new Error("Incomplete synthetic main import");
          for (const [index, row] of positions.entries()) {
            const prior = db
              .prepare(
                "SELECT review_id FROM holding_purchase_heads WHERE position_id=?",
              )
              .get(row.position_id);
            await purchases.acceptValuation(subject, row.position_id, {
              expectedSnapshotId: row.snapshot_id,
              expectedReceiptId:
                typeof prior?.review_id === "string" ? prior.review_id : null,
              method: "total",
              record: {
                id: `synthetic_migration_estimate_${round}_${index}`,
                origin: "judgment",
                totalMinor: 140000 + round,
                priceMicros: null,
                effectiveDate: "2026-08-20",
                priceDate: null,
                shareClass: null,
                carryStatus: "unknown",
                sourceLabel: "Synthetic migration estimate",
                sourceUrl: null,
                sourceEvidenceId: null,
                sourcePositionId: null,
                sourceCapturedAt: null,
                watchEvidenceId: null,
              },
            });
          }
          if (round === rounds - 1) insertBaseline(db, round, positions);
        }
      }
    }
    if (captureOld) captureOld(snapshotFixture("0088"));
    if (frontier !== "0088") {
      statements.clear();
      const priorIndexes = new Set(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type='index'")
          .all()
          .map((row) => String(row.name)),
      );
      for (const sql of unstable_splitSqlQuery(
        readFileSync(
          "scripts/test-support/synthetic-historical-foreign-key-indexes.sql",
          "utf8",
        ),
      ).filter((sql) => !sql.includes("manual_holding_submissions")))
        db.exec(sql);
      const auxiliaryIndexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type='index'")
        .all()
        .map((row) => String(row.name))
        .filter((name) => !priorIndexes.has(name));
      db.exec("BEGIN");
      db.exec(
        readFileSync(
          "packages/database/migrations/0089_manual_holdings.sql",
          "utf8",
        ),
      );
      db.exec("COMMIT");
      for (const name of auxiliaryIndexes)
        db.exec(`DROP INDEX IF EXISTS ${identifier(name)}`);
      statements.clear();
      await new D1ManualHoldingRepository(new ManualFixtureD1(db).asD1(), {
        put: () => Promise.resolve(null),
      }).create("synthetic-access-subject", {
        submissionId: "f0000000-0000-4000-8000-000000000001",
        classification: "private_paper",
        name: "Synthetic migration manual investment",
        kind: "spv_interest",
        owner: { mode: "new", label: "Synthetic migration manual owner" },
        company: { mode: "unassigned" },
        cashPaidMinor: null,
        investmentDate: null,
        valuation: { state: "unknown" },
      });
    }
    if (
      [
        "0090",
        "0090-public",
        "0091",
        "0092",
        "0093",
        "0094",
        "0095",
        "0096",
        "0096-prices",
        "0097",
        "0098",
      ].includes(frontier)
    ) {
      if (captureOld) captureOld(snapshotFixture("0089"));
      statements.clear();
      db.exec(
        readFileSync(
          "packages/database/migrations/0090_distribution_reviews.sql",
          "utf8",
        ),
      );
    }
    if (
      frontier === "0090-public" ||
      frontier === "0091" ||
      frontier === "0092" ||
      ["0093", "0094", "0095", "0096", "0096-prices", "0097", "0098"].includes(
        frontier,
      )
    ) {
      statements.clear();
      if (captureOld) captureOld(snapshotFixture("0090"));
      await publicMigrationHistory(db, history);
      if (captureOld) captureOld(snapshotFixture("0090-public"));
    }
    if (
      frontier === "0091" ||
      frontier === "0092" ||
      ["0093", "0094", "0095", "0096", "0096-prices", "0097", "0098"].includes(
        frontier,
      )
    ) {
      statements.clear();
      db.exec(
        readFileSync(
          "packages/database/migrations/0091_public_source_reviews.sql",
          "utf8",
        ),
      );
    }
    if (
      frontier === "0092" ||
      ["0093", "0094", "0095", "0096", "0096-prices", "0097", "0098"].includes(
        frontier,
      )
    ) {
      statements.clear();
      if (captureOld) captureOld(snapshotFixture("0091"));
      db.exec(
        readFileSync(
          "packages/database/migrations/0092_public_holding_inventories.sql",
          "utf8",
        ),
      );
    }
    if (
      ["0093", "0094", "0095", "0096", "0096-prices", "0097", "0098"].includes(
        frontier,
      )
    ) {
      statements.clear();
      if (captureOld) captureOld(snapshotFixture("0092"));
      db.exec(
        readFileSync(
          "packages/database/migrations/0093_gp_reported_total_refresh.sql",
          "utf8",
        ),
      );
    }
    if (
      ["0094", "0095", "0096", "0096-prices", "0097", "0098"].includes(frontier)
    ) {
      statements.clear();
      if (captureOld) captureOld(snapshotFixture("0093"));
      db.exec(
        readFileSync(
          "packages/database/migrations/0094_app_access.sql",
          "utf8",
        ),
      );
    }
    if (["0095", "0096", "0096-prices", "0097", "0098"].includes(frontier)) {
      statements.clear();
      if (captureOld) captureOld(snapshotFixture("0094"));
      db.exec(
        readFileSync(
          "packages/database/migrations/0095_investment_history.sql",
          "utf8",
        ),
      );
      investmentMigrationHistory(db);
    }
    if (["0096", "0096-prices", "0097", "0098"].includes(frontier)) {
      statements.clear();
      if (captureOld) captureOld(snapshotFixture("0095"));
      db.exec(
        readFileSync(
          "packages/database/migrations/0096_economics_snapshot_lookup.sql",
          "utf8",
        ),
      );
    }
    if (["0096-prices", "0097", "0098"].includes(frontier)) {
      if (captureOld) captureOld(snapshotFixture("0096"));
      seedPriceMetadataHistory(db, history);
    }
    if (frontier === "0097" || frontier === "0098") {
      statements.clear();
      if (captureOld) captureOld(snapshotFixture("0096-prices"));
      db.exec(
        readFileSync(
          "packages/database/migrations/0097_price_metadata_continuation.sql",
          "utf8",
        ),
      );
    }
    if (frontier === "0098") {
      statements.clear();
      if (captureOld) captureOld(snapshotFixture("0097"));
      db.exec(
        readFileSync(
          "packages/database/migrations/0098_exposure_closing_prices.sql",
          "utf8",
        ),
      );
    }
    if (
      target === "0098-market" ||
      target === "0099" ||
      target === "0100" ||
      withObservations
    ) {
      if (captureOld) captureOld(snapshotFixture("0098"));
      seedMarketDecisions(db, history);
    }
    if (target === "0099" || target === "0100" || withObservations) {
      statements.clear();
      if (captureOld) captureOld(snapshotFixture("0098-market"));
      db.exec(
        readFileSync(
          "packages/database/migrations/0099_market_proxy_basis.sql",
          "utf8",
        ),
      );
    }
    if (target === "0100" || withObservations) {
      statements.clear();
      if (captureOld) captureOld(snapshotFixture("0099"));
      db.exec(
        readFileSync(
          "packages/database/migrations/0100_observed_daily_closes.sql",
          "utf8",
        ),
      );
    }
    if (withObservations) {
      if (captureOld) captureOld(snapshotFixture("0100"));
      db.exec(`INSERT INTO canonical_exposures
        (id,household_id,exposure_kind,canonical_name,resolution_method,evidence_sha256,created_by_user_id,created_at,immutable)
        SELECT 'quote-'||row_number() OVER (ORDER BY p.id),h.id,'unresolved','Synthetic price '||row_number() OVER (ORDER BY p.id),'unresolved',hex(zeroblob(32)),h.owner_user_id,'2026-08-20',1
        FROM holding_positions p JOIN households h ON h.id=p.household_id WHERE p.provider='wefunder';
        INSERT INTO exposure_market_listings
        SELECT id,id,'SYN','Exchange','Common','original','2026-08-20','https://example.invalid/listing','USD'
        FROM canonical_exposures WHERE id LIKE 'quote-%'`);
      const insert = db.prepare(`INSERT INTO exposure_market_observations
        SELECT exposure_id,first_session,strftime('%Y-%m-%dT%H:%M:%fZ',first_session,'+1 day','+'||?1||' minutes'),10000000+?1
        FROM exposure_market_listings`);
      for (let index = 0; index < history; index++) insert.run({ "1": index });
      if (target === "0101" || withRuns) {
        if (captureOld) captureOld(snapshotFixture("0100-observations"));
        db.exec(
          readFileSync(
            "packages/database/migrations/0101_daily_close_source.sql",
            "utf8",
          ),
        );
      }
      if (withRuns) {
        if (captureOld) captureOld(snapshotFixture("0101"));
        seedProviderRuns(db, history);
      }
      if (target === "0102" || withBudgets) {
        if (captureOld) captureOld(snapshotFixture("0101-runs"));
        db.exec(
          readFileSync(
            "packages/database/migrations/0102_latest_provider_import.sql",
            "utf8",
          ),
        );
      }
      if (withBudgets) {
        if (captureOld) captureOld(snapshotFixture("0102"));
        seedDailyBudgets(db, history);
      }
      if (
        target === "0103" ||
        target === "0104" ||
        target === "0105" ||
        target === "0105-runway" ||
        target === "0106"
      ) {
        if (captureOld) captureOld(snapshotFixture("0102-budget"));
        db.exec(
          readFileSync(
            "packages/database/migrations/0103_history_and_watch_budgets.sql",
            "utf8",
          ),
        );
      }
    }
    if (
      target === "0104" ||
      target === "0105" ||
      target === "0105-runway" ||
      target === "0106"
    ) {
      if (captureOld) captureOld(snapshotFixture("0103"));
      db.exec(
        readFileSync(
          "packages/database/migrations/0104_runway_scenarios.sql",
          "utf8",
        ),
      );
    }
    if (target === "0105" || target === "0105-runway" || target === "0106") {
      if (captureOld) captureOld(snapshotFixture("0104"));
      db.exec(
        readFileSync(
          "packages/database/migrations/0105_preview_job_receipts.sql",
          "utf8",
        ),
      );
    }
    if (target === "0105-runway" || target === "0106") {
      if (captureOld) captureOld(snapshotFixture("0105"));
      db.exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<120)
        INSERT INTO runway_scenarios(id,household_id,name,created_at,snapshot_json)
        SELECT 'scenario-'||id||'-'||i,id,'Trial '||i,'2026-10-01',json_object('revision',i)
        FROM households CROSS JOIN n;
        WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i<16)
        INSERT INTO preview_job_receipts(slot,due_at,invoked_at,git_sha)
        SELECT i,'2026-10-01','2026-10-01',lower(hex(zeroblob(20))) FROM n`);
      if (target === "0106") {
        if (captureOld) captureOld(snapshotFixture("0105-runway"));
        db.exec(
          readFileSync(
            "packages/database/migrations/0106_runway_defaults.sql",
            "utf8",
          ),
        );
      }
    }
    return snapshotFixture(target);
  } finally {
    statements.clear();
    db.close();
  }

  function snapshotFixture(boundary: Frontier) {
    if (db.prepare("PRAGMA foreign_key_check").all().length)
      throw new Error("Invalid old-schema fixture foreign keys");
    const names = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((row) => String(row.name));
    const tables = names.map((name) => {
      const columns = db
        .prepare(`PRAGMA table_info(${identifier(name)})`)
        .all()
        .map((row) => String(row.name));
      const rows: unknown[][] = [];
      collecting = rows;
      try {
        db.exec(
          `SELECT capture_fixture_row(${columns.map(identifier).join(",")}) FROM ${identifier(name)}`,
        );
      } finally {
        collecting = undefined;
      }
      const prior = previous.get(name);
      if (
        prior &&
        sameCells(columns, prior.columns) &&
        rows.length === prior.rows.length &&
        rows.every((row, index) => sameCells(row, prior.rows[index]!))
      )
        return prior;
      const sorted = sortedRows(rows);
      receiptHashes.set(name, migrationDigest(JSON.stringify(sorted)));
      return {
        name,
        columns,
        rows,
        sha256: migrationDigest(canonicalRows(sorted)),
      };
    });
    const foreignKeys = names.flatMap((child) =>
      db
        .prepare(`PRAGMA foreign_key_list(${identifier(child)})`)
        .all()
        .filter(
          (row) =>
            child === "runway_defaults" ||
            child === "runway_scenarios" ||
            child.startsWith("app_access_") ||
            child.startsWith("exposure_market_") ||
            child.startsWith("investment_history_") ||
            child.startsWith("investment_transaction_") ||
            child === "investment_tax_lots" ||
            [
              "holding_import_rows",
              "holding_position_snapshots",
              "portfolio_baseline_items",
            ].includes(String(row.table)) ||
            [
              "public_holding_inventory_evidence",
              "public_holding_inventories",
              "public_holding_account_inventory_heads",
              "public_holding_presence_heads",
              "public_holding_active_positions",
            ].includes(child),
        )
        .map((row) => ({
          child,
          parent: String(row.table),
          from: String(row.from),
          indexed: hasUsableMigrationForeignKeyIndex(
            db,
            child,
            String(row.from),
          ),
        })),
    );
    const objects = db
      .prepare(
        "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
      )
      .all();
    const counts = Object.fromEntries(
      tables
        .filter((table) =>
          /holding_import_rows|holding_positions$|holding_position_snapshots|holding_import_applications|holding_purchase_reviews|portfolio_baseline_items|households/.test(
            table.name,
          ),
        )
        .map((table) => [table.name, table.rows.length]),
    );
    const current = FixtureSchema.parse({
      frontier: boundary,
      history,
      mainPositions: 120,
      unrelatedPositions: 120,
      tables,
      foreignKeys,
      objects,
      counts,
      hash: migrationDigest(
        JSON.stringify(
          tables.map(({ name }) => {
            const sha256 = receiptHashes.get(name);
            if (!sha256) throw new Error("Missing receipt table hash");
            return { name, sha256 };
          }),
        ),
      ),
    });
    // Keep the validated table identity if every ordered cell matched.
    // Only the frozen 0092 basis can also reuse a packed digest.
    for (const [index, table] of current.tables.entries()) {
      const prior = previous.get(table.name);
      if (prior && tables[index] === prior) current.tables[index] = prior;
      else {
        freezeTable(table);
        previous.set(table.name, table);
      }
    }
    return current;
  }
}

export function migrationFiles(frontier: string): string[] {
  return readdirSync("packages/database/migrations")
    .filter((file) => file.endsWith(".sql") && file.slice(0, 4) <= frontier)
    .sort()
    .map((file) => `packages/database/migrations/${file}`);
}

const fixtureByteLimit = POPULATED_FIXTURE_BYTE_LIMIT;
// These two snapshots also carry both households' legacy budget ledgers.
// Only the combined accounting with shared, already validated 0092 tables
// grows. Keep the wire, file and individual inflation limits unchanged.
function expandedLimit(frontier: Frontier) {
  return (
    fixtureByteLimit +
    (frontier === "0102-budget" ||
    frontier === "0103" ||
    frontier === "0104" ||
    frontier === "0105" ||
    frontier === "0105-runway" ||
    frontier === "0106"
      ? 512 * 1024
      : 0)
  );
}

// The public inventory frontier contains the large ledgers and evidence
// used in subsequent cases. Share only byte-identical expected tables within
// one history. Each D1 clone still inserts all rows and runs its own checks.
const basis = "0092";
const Reference = z
  .object({ from0092: z.string().regex(/^[a-f0-9]{64}$/u) })
  .strict();
const PackedFixture = FixtureSchema.extend({
  tables: z.array(z.union([Reference, Table])),
});
type Basis = Map<string, { table: z.infer<typeof Table>; bytes: number }>;

const frozenDigests = new WeakMap<z.infer<typeof Table>, string>();

function freezeTable(table: z.infer<typeof Table>) {
  for (const row of table.rows) Object.freeze(row);
  Object.freeze(table.rows);
  Object.freeze(table.columns);
  Object.freeze(table);
}

function indexTables(fixture: PopulatedMigrationFixture): Basis {
  return new Map(
    fixture.tables.map((table) => {
      const text = JSON.stringify(table);
      freezeTable(table);
      const digest = migrationDigest(text);
      frozenDigests.set(table, digest);
      return [digest, { table, bytes: Buffer.byteLength(text) }];
    }),
  );
}

function packFixture(fixture: PopulatedMigrationFixture, tables?: Basis) {
  let saved = 0;
  const encoded = fixture.tables.map((table) => {
    if (!tables || table.rows.length === 0) return table;
    const ref = {
      from0092:
        frozenDigests.get(table) ?? migrationDigest(JSON.stringify(table)),
    };
    const same = tables.get(ref.from0092);
    if (!same) return table;
    saved += same.bytes - Buffer.byteLength(JSON.stringify(ref));
    return ref;
  });
  const json = JSON.stringify({ ...fixture, tables: encoded }) + "\n";
  if (
    Buffer.byteLength(json) > fixtureByteLimit ||
    Buffer.byteLength(json) + saved > expandedLimit(fixture.frontier)
  )
    throw new Error("Populated migration fixture exceeds its size limit");
  return brotliCompressSync(json, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 4 },
  }).toString("base64");
}

function unpack(
  packed: string | undefined,
  history: number,
  frontier: Frontier,
) {
  if (packed === undefined)
    throw new Error("Missing populated migration fixture boundary");
  const data = brotliDecompressSync(Buffer.from(packed, "base64"), {
    maxOutputLength: fixtureByteLimit,
  });
  const fixture = PackedFixture.parse(JSON.parse(data.toString("utf8")));
  if (fixture.history !== history || fixture.frontier !== frontier)
    throw new Error("Unexpected populated migration fixture boundary");
  return { fixture, bytes: data.length };
}

export function populatedMigrationFixtures(selectedFrontier?: Frontier) {
  const fixtures = new Map<
    12 | 24,
    Promise<Partial<Record<Frontier, string>>>
  >();

  const bases = new Map<number, Basis>();
  return async (history: 12 | 24, frontier: Frontier) => {
    if (selectedFrontier !== undefined && frontier !== selectedFrontier)
      throw new Error("Requested a boundary outside the selected fixture");
    let result = fixtures.get(history);
    if (!result) {
      const store = process.env.KEEL_TEST_POPULATED_MIGRATION_FIXTURES;
      result =
        store !== undefined
          ? Promise.resolve().then(() => {
              const packed = readExpectedFixtureStore(store, history);
              return selectedFrontier === undefined
                ? packed
                : {
                    [selectedFrontier]: packed[selectedFrontier],
                    [basis]: packed[basis],
                  };
            })
          : fixtureOutput(history, selectedFrontier ?? "both").then(
              (stdout) => {
                if (selectedFrontier !== undefined) {
                  const selected = FixtureSchema.parse(JSON.parse(stdout));
                  return { [selectedFrontier]: packFixture(selected) };
                }
                return EncodedMigrationFixturesSchema.parse(JSON.parse(stdout));
              },
            );
      fixtures.set(history, result);
    }
    const bundle = await result;
    const { fixture, bytes } = unpack(bundle[frontier], history, frontier);
    let expanded = bytes;
    const tables = fixture.tables.map((entry) => {
      if (!("from0092" in entry)) return entry;
      if (frontier === basis) throw new Error("Recursive fixture reference");
      let index = bases.get(history);
      if (!index) {
        index = indexTables(
          FixtureSchema.parse(unpack(bundle[basis], history, basis).fixture),
        );
        bases.set(history, index);
      }
      const shared = index.get(entry.from0092);
      if (!shared)
        throw new Error("Missing expected table in the same history");
      expanded += shared.bytes - Buffer.byteLength(JSON.stringify(entry));
      if (expanded > expandedLimit(frontier))
        throw new Error("Expanded fixture exceeds its size limit");
      return shared.table;
    });
    return { ...fixture, tables };
  };
}

const quote = (value: Cell) =>
  value === null
    ? "NULL"
    : typeof value === "number"
      ? String(value)
      : `'${value.replaceAll("'", "''")}'`;

function fixtureInsertionOrder(fixture: PopulatedMigrationFixture) {
  // Alphabetical insertion creates unresolved child references, then makes
  // every later parent insertion probe those children. Historical schemas
  // deliberately lack some child-key indexes. Order setup by the actual FK
  // graph instead; keep deferred checks for cycles and retain every row.
  const schema = new DatabaseSync(":memory:");
  try {
    for (const object of fixture.objects)
      if (object.type === "table" && object.sql) schema.exec(object.sql);
    const tables = new Map(fixture.tables.map((table) => [table.name, table]));
    const visited = new Set<string>();
    const visiting = new Set<string>();
    const ordered: PopulatedMigrationFixture["tables"] = [];
    const visit = (name: string) => {
      if (visited.has(name) || visiting.has(name)) return;
      const table = tables.get(name);
      if (!table) throw new Error(`Missing fixture parent table ${name}`);
      visiting.add(name);
      const parents = schema
        .prepare(`PRAGMA foreign_key_list(${identifier(name)})`)
        .all()
        .map((row) => String(row.table));
      for (const parent of [...new Set(parents)].sort()) visit(parent);
      visiting.delete(name);
      visited.add(name);
      ordered.push(table);
    };
    for (const table of fixture.tables) visit(table.name);
    return ordered;
  } finally {
    schema.close();
  }
}

// Only the deeply frozen, validated reference tables can reuse SQL text.
// The table order and actual inserts are still evaluated per database.
const sharedInserts = new WeakMap<z.infer<typeof Table>, string[]>();
function fixtureInserts(fixture: PopulatedMigrationFixture): string[] {
  return fixtureInsertionOrder(fixture).flatMap((table) => {
    const existing = sharedInserts.get(table);
    if (existing) return existing;
    const prefix = `INSERT INTO ${identifier(table.name)} (${table.columns.map(identifier).join(",")}) VALUES `;
    const statements: string[] = [];
    let values: string[] = [];
    let bytes = prefix.length;
    for (const row of table.rows) {
      const next = `(${row.map(quote).join(",")})`;
      if (bytes + next.length > 48_000 && values.length) {
        statements.push(prefix + values.join(","));
        values = [];
        bytes = prefix.length;
      }
      values.push(next);
      bytes += next.length + 1;
    }
    if (values.length) statements.push(prefix + values.join(","));
    if (
      Object.isFrozen(table) &&
      Object.isFrozen(table.rows) &&
      table.rows.every(Object.isFrozen) &&
      Object.isFrozen(table.columns)
    )
      sharedInserts.set(table, statements);
    return statements;
  });
}

const CounterSchema = z.object({
  statement: z.number().int().nonnegative(),
  rowsRead: z.number().int().nonnegative().safe(),
  rowsWritten: z.number().int().nonnegative().safe(),
});
export type MigrationCounters = z.infer<typeof CounterSchema>;
const worker = `import { createHash } from 'node:crypto';
export default { async fetch(request, env) {
  const body = await request.json();
  if (body.kind === 'bootstrap') {
    for (const batch of body.batches) await env.DB.batch(batch.map(sql => env.DB.prepare(sql)));
    return Response.json({ok:true});
  }
  if (body.kind === 'plans') {
    const statements = body.lookups.map(({sql, value}) => env.DB.prepare(sql).bind(value));
    const plans = await env.DB.batch(statements);
    return Response.json(plans.map(plan => plan.results.map(row => row.detail)));
  }
  if (body.kind === 'digests') {
    // The private clone has no other writer. Release each group of rows
    // before decoding the next instead of holding every table at once.
    // Only preservation reads are split. Measured SQL stays in one batch.
    const digests = [];
    const width = 16;
    for (let start = 0; start < body.sql.length; start += width) {
      const statements = body.sql.slice(start, start + width).map(sql => env.DB.prepare(sql));
      const results = await env.DB.batch(statements);
      if (results.length !== statements.length) throw new Error('Incomplete preservation batch');
      for (const result of results) {
        const rows = result.results.map(row => {
          if (typeof row.encoded !== 'string' || row.encoded.length < 2) throw new Error('Missing preservation row');
          return row.encoded;
        });
        digests.push({
          rows: rows.length,
          sha256: createHash('sha256').update('[' + rows.sort().join(',') + ']').digest('hex'),
        });
      }
    }
    return Response.json(digests);
  }
  const results = await env.DB.batch(body.sql.map(sql => env.DB.prepare(sql)));
  return Response.json(results.map((result, statement) => ({statement, rowsRead:result.meta.rows_read, rowsWritten:result.meta.rows_written})));
} };`;

const runtimeOptions = {
  script: worker,
  modules: true as const,
  compatibilityFlags: ["nodejs_compat"],
  d1Databases: ["DB"],
  compatibilityDate: "2026-07-28",
};

// Frontiers before the public inventory share only the empty schema.
const schemaFrontier = "0088";

function schemaBatches(frontier: string, after = "") {
  return migrationFiles(frontier)
    .filter((file) => file.split("/").at(-1)!.slice(0, 4) > after)
    .map((file) => unstable_splitSqlQuery(readFileSync(file, "utf8")));
}

// Only incremental copies already have a sealed population. Inspect the
// actual D1 schema after advancing to OLD, before inserting the remaining
// rows. Never infer trigger ownership from SQL text or a naming convention.
export function incrementalFixtureTriggers(
  fixture: PopulatedMigrationFixture,
  inventory: unknown,
) {
  const triggers = fixture.objects.filter(
    (object) => object.type === "trigger",
  );
  const reset = new Set(
    fixture.tables
      .filter((table) => table.rows.length)
      .map((table) => table.name),
  );
  // Plain INSERT cannot cascade updates or deletes. A table-level conflict
  // policy could replace a row, so keep the full reset in that case.
  if (
    fixture.objects.some(
      (object) =>
        object.type === "table" &&
        reset.has(object.name) &&
        /\bREPLACE\b/iu.test(object.sql ?? ""),
    )
  )
    return triggers;

  // The original loader reinstalls all triggers in fixture order. Preserve
  // that relative creation order per table or view, even if a preceding
  // migration re-created one member of an otherwise untouched group.
  const order = new Map(triggers.map(({ name }, index) => [name, index]));
  const owners = new Map<string, string>();
  const last = new Map<string, number>();
  const rows = z
    .array(z.object({ name: z.string(), tbl_name: z.string() }))
    .parse(inventory);
  for (const { name, tbl_name: owner } of rows) {
    const index = order.get(name);
    if (index === undefined || owners.has(name))
      throw new Error("Unexpected OLD trigger inventory");
    if (index < (last.get(owner) ?? -1)) reset.add(owner);
    last.set(owner, index);
    owners.set(name, owner);
  }
  if (owners.size !== triggers.length) throw new Error("Missing OLD trigger");
  return triggers.filter(({ name }) => reset.has(owners.get(name)!));
}

type PopulatedMigrationSeed = {
  kind: "schema" | "populated";
  directory: string;
  platformSchemaObjects: z.infer<typeof SchemaObject>[];
  close: () => void;
};

function populatedMigrationSeedInput(
  fixture: PopulatedMigrationFixture,
  platformSchemaObjects: z.infer<typeof SchemaObject>[],
  kind: PopulatedMigrationSeed["kind"],
) {
  const frontier = kind === "schema" ? schemaFrontier : fixture.frontier;
  // Bind exact source bytes and ordered rows without rebuilding every INSERT
  // to validate a clone. Only deeply frozen tables can reuse their digest.
  return costSeedInput(
    JSON.stringify({
      kind,
      frontier,
      sources: migrationFiles(frontier).map((file) => [
        file,
        migrationDigest(readFileSync(file)),
      ]),
      population:
        kind === "schema"
          ? null
          : {
              history: fixture.history,
              objects: fixture.objects,
              tables: fixture.tables.map(
                (table) =>
                  frozenDigests.get(table) ??
                  migrationDigest(JSON.stringify(table)),
              ),
            },
      runtimeOptions,
      platformSchemaObjects,
    }),
  );
}

// A closed workerd seed can still have a WAL as large as its database.
// Fold committed pages into the owned file before enforcing the seed cap.
function checkpointHistory(directory: string) {
  const root = join(directory, "d1", "miniflare-D1DatabaseObject");
  if (
    !lstatSync(join(directory, "d1")).isDirectory() ||
    !lstatSync(root).isDirectory()
  )
    throw new Error("Unexpected D1 history layout");
  const files = readdirSync(root);
  const databases = files.filter((name) =>
    /^[a-f0-9]{64}\.sqlite$/u.test(name),
  );
  if (
    databases.length !== 1 ||
    files.some((name) => {
      const info = lstatSync(join(root, name));
      return !info.isFile() || info.nlink !== 1;
    })
  )
    throw new Error("Unexpected D1 history files");
  const db = new DatabaseSync(join(root, databases[0]!));
  try {
    if (db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()?.busy !== 0)
      throw new Error("Incomplete D1 fixture checkpoint");
  } finally {
    db.close();
  }
}

export async function preparePopulatedMigrationSeed(
  fixture: PopulatedMigrationFixture,
  kind: PopulatedMigrationSeed["kind"] = "populated",
  schema?: PopulatedMigrationSeed,
): Promise<PopulatedMigrationSeed> {
  if (schema && (kind !== "populated" || schema.kind !== "schema"))
    throw new Error("Seed setup requires a pristine schema");
  const directory = mkdtempSync(join(tmpdir(), "keel-migration-seed-"));
  try {
    const source = await openMigrationRuntime(
      fixture,
      {
        ...(schema && { seed: schema }),
      },
      { directory, kind },
    );
    let platformSchemaObjects: z.infer<typeof SchemaObject>[];
    try {
      platformSchemaObjects = z
        .array(SchemaObject)
        .parse(source.platformSchemaObjects);
    } finally {
      await source.close();
    }
    checkpointHistory(directory);
    sealCostSeed(
      directory,
      populatedMigrationSeedInput(fixture, platformSchemaObjects, kind),
    );
    return {
      kind,
      directory,
      platformSchemaObjects,
      close: () => rmSync(directory, { recursive: true, force: true }),
    };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

// 0089 shares the private ledgers through 0091. The public inventory
// rebuild changes those rows, so 0092 starts an independent lineage. The
// revision counter is replaced by later fixture setup, so always insert it
// at the target frontier. Never use a pending migration to prepare its own OLD
// database. The caller checks every OLD table and object before metering.
export async function prepareHistorySeed(
  fixture: PopulatedMigrationFixture,
  schema?: PopulatedMigrationSeed,
) {
  if (fixture.frontier !== "0089" && fixture.frontier !== basis)
    throw new Error("Expected an 0089 or 0092 history");
  const initial = {
    ...fixture,
    tables: fixture.tables.map((table) =>
      fixture.frontier === basis && table.name === "company_identity_revisions"
        ? { ...table, rows: [] }
        : table,
    ),
  };
  indexTables(initial);
  return {
    initial,
    seed: await preparePopulatedMigrationSeed(initial, "populated", schema),
  };
}

export function additionalHistory(
  initial: PopulatedMigrationFixture,
  target: PopulatedMigrationFixture,
) {
  if (
    (initial.frontier !== basis && initial.frontier !== "0089") ||
    target.frontier < initial.frontier ||
    (initial.frontier === "0089" && target.frontier >= basis) ||
    initial.history !== target.history
  )
    throw new Error("Incompatible D1 history seed");
  const populated = new Map(
    initial.tables.filter((t) => t.rows.length).map((t) => [t.name, t]),
  );
  const tables = target.tables.map((table) => {
    const old = populated.get(table.name);
    if (!old) return table;
    populated.delete(table.name);
    const size = old.rows.length;
    if (
      JSON.stringify(table.columns) !== JSON.stringify(old.columns) ||
      table.rows.length < size ||
      ((!frozenDigests.has(table) ||
        frozenDigests.get(table) !== frozenDigests.get(old)) &&
        JSON.stringify(table.rows.slice(0, size)) !== JSON.stringify(old.rows))
    )
      throw new Error(`Incompatible history for ${table.name}`);
    return { ...table, rows: table.rows.slice(size) };
  });
  if (populated.size)
    throw new Error("History table missing from OLD frontier");
  return { ...target, tables };
}

type MigrationRuntimeOptions = {
  seed?: PopulatedMigrationSeed;
  initial?: PopulatedMigrationFixture;
  replayWorker?: string;
};

export function populatedMigrationDatabase(
  fixture: PopulatedMigrationFixture,
  options: MigrationRuntimeOptions = {},
) {
  return openMigrationRuntime(fixture, options);
}

async function openMigrationRuntime(
  fixture: PopulatedMigrationFixture,
  options: MigrationRuntimeOptions,
  staging?: Pick<PopulatedMigrationSeed, "directory" | "kind">,
) {
  const schemaOnly = staging?.kind === "schema";
  const { directory } = allocateCostDirectory(
    options.seed && process.env.CI === "true"
      ? process.env.KEEL_PROVIDER_DAY_SCRATCH
      : undefined,
    5,
  );
  let runtime: Miniflare | undefined;
  const close = async () => {
    try {
      await runtime?.dispose();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };
  try {
    if (
      staging &&
      (options.initial ||
        options.replayWorker ||
        options.seed?.kind === "populated")
    )
      throw new Error("A migration seed must use a fresh owned destination");
    if (options.initial && (options.seed?.kind !== "populated" || schemaOnly))
      throw new Error("History requires a sealed populated seed");
    const resourcePersistencePath = staging?.directory ?? directory;
    const persist = join(resourcePersistencePath, "d1");
    const carriedPlatformObjects = options.seed
      ? z.array(SchemaObject).parse(options.seed.platformSchemaObjects)
      : undefined;
    if (options.seed)
      copyCostSeed(
        options.seed.directory,
        persist,
        populatedMigrationSeedInput(
          options.initial ?? fixture,
          carriedPlatformObjects!,
          options.seed.kind,
        ),
      );
    const { script, modules, ...bindings } = runtimeOptions;
    runtime = new Miniflare(
      convertV4MiniflareOptions({
        ...bindings,
        ...(options.replayWorker
          ? {
              modules: [
                {
                  type: "ESModule" as const,
                  path: "populated-main.js",
                  contents: `import bootstrap from './populated-bootstrap.js';
import replay from './populated-replay.js';
export default { fetch(request, env, context) {
  return (new URL(request.url).pathname === '/replay' ? replay : bootstrap).fetch(request, env, context);
} };`,
                },
                {
                  type: "ESModule" as const,
                  path: "populated-bootstrap.js",
                  contents: script,
                },
                {
                  type: "ESModule" as const,
                  path: "populated-replay.js",
                  contents: options.replayWorker,
                },
              ],
            }
          : { script, modules }),
        log: new Log(LogLevel.NONE),
        resourcePersistencePath,
      }),
    );
    const database = await runtime.getD1Database("DB");
    // Miniflare adds bookmark schema after evaluating the first query's SQL.
    await database.prepare("SELECT 1").first();
    const platformSchemaObjects =
      carriedPlatformObjects ??
      z
        .array(SchemaObject)
        .parse(
          (
            await database
              .prepare(
                "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
              )
              .all()
          ).results,
        );
    if (
      platformSchemaObjects.some((platform) =>
        fixture.objects.some((object) => object.name === platform.name),
      )
    )
      throw new Error(
        "Application schema collides with pristine D1 platform schema",
      );
    runtimePlatformObjects.set(database, platformSchemaObjects);
    runtimeTableDigests.set(database, async (tables) => {
      const response = await runtime!.dispatchFetch(
        "https://synthetic-populated-migration.invalid",
        {
          method: "POST",
          body: JSON.stringify({
            kind: "digests",
            // Keep the oracle on the independent JS encoding. Return one
            // ordered JSON array per row from D1 instead of a keyed object
            // for every cell. Sort and hash every projection afresh.
            sql: tables.map(
              (table) =>
                `SELECT json_array(${table.columns.map(identifier).join(",")}) AS encoded FROM ${identifier(table.name)}`,
            ),
          }),
        },
      );
      if (!response.ok)
        throw new Error(`Preservation read failed with ${response.status}`);
      return z.array(TableDigestSchema).parse(await response.json());
    });
    if (options.initial || options.seed?.kind !== "populated") {
      const bootstrap = async (batches: string[][]) => {
        if (!batches.length) return;
        const response = await runtime!.dispatchFetch(
          "https://synthetic-populated-migration.invalid",
          {
            method: "POST",
            body: JSON.stringify({ kind: "bootstrap", batches }),
          },
        );
        if (!response.ok)
          throw new Error(
            `Old-schema bootstrap failed with ${response.status}`,
          );
      };
      const frontier = schemaOnly ? schemaFrontier : fixture.frontier;
      const after =
        options.initial?.frontier ?? (options.seed ? schemaFrontier : "");
      if (frontier < after)
        throw new Error("Migration seed is ahead of the fixture");
      await bootstrap(schemaBatches(frontier, after));
      if (!schemaOnly) {
        const population = options.initial
          ? additionalHistory(options.initial, fixture)
          : fixture;
        const triggers = options.initial
          ? incrementalFixtureTriggers(
              population,
              (
                await database
                  .prepare(
                    "SELECT name,tbl_name FROM sqlite_master WHERE type='trigger' ORDER BY rowid",
                  )
                  .all()
              ).results,
            )
          : fixture.objects.filter((object) => object.type === "trigger");
        await bootstrap(
          [
            triggers.map(({ name }) => `DROP TRIGGER ${identifier(name)}`),
            [
              "PRAGMA defer_foreign_keys=ON",
              ...fixtureInserts(population),
              "PRAGMA defer_foreign_keys=OFF",
            ],
            triggers.map(({ sql }) => z.string().parse(sql)),
          ].filter((batch) => batch.length),
        );
      }
    }
    if (
      (await database.prepare("PRAGMA foreign_keys").first("foreign_keys")) !==
      1
    )
      throw new Error("D1 foreign keys must be enabled");
    return {
      database,
      platformSchemaObjects,
      close,
      dispatchFetch: runtime.dispatchFetch.bind(runtime),
      async execute(sql: string[]) {
        const response = await runtime!.dispatchFetch(
          "https://synthetic-populated-migration.invalid",
          { method: "POST", body: JSON.stringify({ kind: "measured", sql }) },
        );
        if (!response.ok)
          throw new Error(`Measured migration failed with ${response.status}`);
        const records = z.array(CounterSchema).parse(await response.json());
        if (records.length !== sql.length)
          throw new Error("Missing migration statement counters");
        return {
          records,
          ...records.reduce(
            (sum, record) => ({
              rowsRead: sum.rowsRead + record.rowsRead,
              rowsWritten: sum.rowsWritten + record.rowsWritten,
            }),
            { rowsRead: 0, rowsWritten: 0 },
          ),
          statements: records.length,
        };
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

type MigrationPreservationCheck = {
  fixture: PopulatedMigrationFixture;
  exactObjects: boolean;
};
const preservationProjection = (
  table: PopulatedMigrationFixture["tables"][number],
) => JSON.stringify([table.name, table.columns]);

export async function preserveMigrationFixtures(
  database: D1Database,
  checks: readonly [
    MigrationPreservationCheck,
    ...MigrationPreservationCheck[],
  ],
) {
  const projections = new Map<
    string,
    PopulatedMigrationFixture["tables"][number]
  >();
  for (const { fixture } of checks)
    for (const table of fixture.tables)
      projections.set(preservationProjection(table), table);
  const tables = [...projections.values()];
  const readDigests = runtimeTableDigests.get(database);
  const digests = readDigests
    ? await readDigests(tables)
    : (
        await database.batch<Record<string, unknown>>(
          tables.map((table) =>
            database.prepare(
              `SELECT ${table.columns.map(identifier).join(",")} FROM ${identifier(table.name)}`,
            ),
          ),
        )
      ).map((result, index) => ({
        rows: result.results.length,
        sha256: migrationDigest(
          canonicalRows(
            sortedRows(
              result.results.map((row) =>
                tables[index]!.columns.map((column) => row[column]),
              ),
            ),
          ),
        ),
      }));
  if (digests.length !== tables.length)
    throw new Error("Missing preservation table digests");
  const byProjection = new Map(
    tables.map((table, index) => [
      preservationProjection(table),
      digests[index]!,
    ]),
  );
  const check = await database.prepare("PRAGMA foreign_key_check").all();
  if (check.results.length)
    throw new Error("Migration introduced foreign-key violations");
  const objects = (
    await database
      .prepare(
        "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
      )
      .all()
  ).results;
  const objectKey = (type: unknown, name: unknown) =>
    JSON.stringify([type, name]);
  const byName = new Map(
    objects.map((row) => [objectKey(row.type, row.name), row]),
  );
  if (byName.size !== objects.length)
    throw new Error("Ambiguous migration schema object");
  const verify = ({ fixture, exactObjects }: MigrationPreservationCheck) => {
    for (const table of fixture.tables) {
      const actual = byProjection.get(preservationProjection(table))!;
      if (actual.rows !== table.rows.length || actual.sha256 !== table.sha256)
        throw new Error(`Old rows changed in ${table.name}`);
    }
    const expectedObjects = [
      ...fixture.objects,
      ...(runtimePlatformObjects.get(database) ?? []),
    ];
    const changed = expectedObjects.find((old) => {
      const row = byName.get(objectKey(old.type, old.name));
      return (
        !row ||
        (exactObjects && normalizedSql(row.sql) !== normalizedSql(old.sql))
      );
    });
    if (changed)
      throw new Error(
        `Migration lost or changed old schema object ${changed.type} ${changed.name}`,
      );
    if (exactObjects && objects.length !== expectedObjects.length) {
      const extra = objects.filter(
        (row) =>
          !expectedObjects.some(
            (old) => row.type === old.type && row.name === old.name,
          ),
      );
      throw new Error(
        `Migration changed complete schema object set: ${extra.map((row) => `${String(row.type)} ${String(row.name)} ${normalizedSql(row.sql)}`).join(", ")}`,
      );
    }
    return {
      tablesPreserved: fixture.tables.length,
      schemaObjectsPreserved: fixture.objects.length,
      foreignKeyViolations: 0 as const,
    };
  };
  return [verify(checks[0]), ...checks.slice(1).map(verify)] as const;
}

export async function preserveMigrationFixture(
  database: D1Database,
  fixture: PopulatedMigrationFixture,
  exactObjects = false,
) {
  return (
    await preserveMigrationFixtures(database, [{ fixture, exactObjects }])
  )[0];
}

export async function immutableMigrationProbes(
  database: D1Database,
  fixture: PopulatedMigrationFixture,
) {
  for (const [name, sql] of [
    [
      "holding_position_snapshots",
      "UPDATE holding_position_snapshots SET invested_minor=0 WHERE id=?",
    ],
    [
      "holding_purchase_reviews",
      "UPDATE holding_purchase_reviews SET receipt_json='{}' WHERE id=?",
    ],
    [
      "portfolio_baseline_items",
      "DELETE FROM portfolio_baseline_items WHERE id=?",
    ],
  ]) {
    const table = fixture.tables.find((table) => table.name === name)!;
    const id = table.rows[0]?.[table.columns.indexOf("id")];
    if (typeof id !== "string")
      throw new Error(`Missing immutable fixture ${name}`);
    let failure = "";
    try {
      await database.prepare(sql!).bind(id).run();
    } catch (error) {
      failure = String(error);
    }
    if (!/immutable/iu.test(failure))
      throw new Error(`Immutable record mutation accepted in ${name}`);
  }
  return 3 as const;
}

export async function migrationForeignKeyPlans(
  runtime: Pick<
    Awaited<ReturnType<typeof populatedMigrationDatabase>>,
    "dispatchFetch"
  >,
  fixture: PopulatedMigrationFixture,
) {
  const lookups = fixture.foreignKeys.flatMap((fk) => {
    const table = fixture.tables.find((table) => table.name === fk.child)!;
    const column = table.columns.indexOf(fk.from);
    const positive = table.rows.find((row) => row[column] !== null)?.[column];
    return [
      "synthetic-missing-reference",
      ...(positive === undefined ? [] : [positive]),
    ].map((value) => ({ ...fk, value }));
  });
  // Keep prepare and bind beside D1. The host proxy otherwise makes two
  // synchronous calls per lookup before it can submit the same batch.
  const response = await runtime.dispatchFetch(
    "https://synthetic-populated-migration.invalid",
    {
      method: "POST",
      body: JSON.stringify({
        kind: "plans",
        lookups: lookups.map(({ child, from, value }) => ({
          sql: `EXPLAIN QUERY PLAN SELECT ${identifier(from)} FROM ${identifier(child)} WHERE ${identifier(from)}=?`,
          value,
        })),
      }),
    },
  );
  if (!response.ok)
    throw new Error(`Foreign key inspection failed with ${response.status}`);
  const plans = z
    .array(z.array(z.string().min(1)).min(1))
    .length(lookups.length)
    .parse(await response.json());
  return lookups.map((lookup, index) => ({
    ...lookup,
    details: plans[index]!,
  }));
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url) &&
  process.argv[2] === "fixture"
) {
  let uuid = 0;
  Object.defineProperty(crypto, "randomUUID", {
    value: () =>
      `10000000-0000-4000-8000-${(++uuid).toString(16).padStart(12, "0")}`,
  });
  const originalDate = Date;
  globalThis.Date = new Proxy(originalDate, {
    construct(target, args: unknown[]) {
      return Reflect.construct(target, args.length ? args : [time]) as Date;
    },
    get(target, key, receiver) {
      return key === "now"
        ? () => originalDate.parse(time)
        : (Reflect.get(target, key, receiver) as unknown);
    },
  });
  const history = z
    .union([z.literal(12), z.literal(24)])
    .parse(Number(process.argv[3]));
  const frontier = z
    .enum([
      "0088",
      "0089",
      "0090",
      "0090-public",
      "0091",
      "0092",
      "0093",
      "0094",
      "0095",
      "0096",
      "0096-prices",
      "0097",
      "0098",
      "0098-market",
      "0099",
      "0100",
      "0100-observations",
      "0101",
      "0101-runs",
      "0102",
      "0102-budget",
      "0103",
      "0104",
      "0105",
      "0105-runway",
      "0106",
      "both",
    ])
    .parse(process.argv[4]);
  if (frontier === "both") {
    const fixtures: Partial<Record<Frontier, string>> = {};
    let tables: Basis | undefined;
    const terminal = await buildFixture(history, "0106", (fixture) => {
      fixtures[fixture.frontier] = packFixture(fixture, tables);
      if (fixture.frontier === basis) tables = indexTables(fixture);
    });
    console.log(
      JSON.stringify({ ...fixtures, "0106": packFixture(terminal, tables) }),
    );
  } else {
    console.log(JSON.stringify(await buildFixture(history, frontier)));
  }
}

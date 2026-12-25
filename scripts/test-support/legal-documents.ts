import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { createSqliteFixture, type FixtureDatabase } from "./sqlite-fixture";
import type {
  LegalDocumentScan,
  ProviderLegalDocumentCapture,
} from "../../packages/domain/src/provider-legal-documents";

export function syntheticDocumentScan(
  bytes: Uint8Array = syntheticAgreementPdf(),
  scannedAt = "2026-09-01T12:00:00.000Z",
): LegalDocumentScan {
  return {
    version: 1,
    engineVersion: "1.5.3",
    databaseVersion: 28000,
    databaseUpdatedAt: scannedAt,
    scannedAt,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    outcome: "clean",
  };
}

export function syntheticAgreementPdf(
  lines: readonly string[] = [
    "Subscription Agreement",
    "Issuer: Synthetic Atlas SPV LLC",
  ],
  following: readonly (readonly string[])[] = [],
): Uint8Array<ArrayBuffer> {
  const pages = [lines, ...following];
  const kids = pages.map(
    (_, i) => `${(i === 0 ? 3 : 4 + 2 * i).toString()} 0 R`,
  );
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages.length.toString()} >>`,
  ];
  for (const [page, content] of pages.entries()) {
    const dense = content.length > 36;
    const stream = `BT /F1 ${dense ? "3" : "12"} Tf 50 750 Td ${content.map((line, index) => `${index === 0 ? "" : dense ? "0 -7 Td " : "0 -20 Td "}(${line.replace(/[()\\]/gu, "\\$&")}) Tj`).join(" ")} ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents ${(5 + 2 * page).toString()} 0 R >>`,
    );
    if (page === 0)
      objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    objects.push(
      `<< /Length ${Buffer.byteLength(stream).toString()} >>\nstream\n${stream}\nendstream`,
    );
  }
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${(index + 1).toString()} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  const size = offsets.length.toString();
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((offset) => `${offset.toString().padStart(10, "0")} 00000 n \n`)
    .join(
      "",
    )}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref.toString()}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

export function syntheticDocumentCapture(): ProviderLegalDocumentCapture {
  const bytes = syntheticAgreementPdf();
  return {
    version: 1,
    naturalKeySha256: "a".repeat(64),
    ownershipLabel: "Synthetic Family LLC",
    problem: null,
    documents: [
      {
        documentKey: "b".repeat(64),
        sha256: createHash("sha256").update(bytes).digest("hex"),
        fileName: "synthetic-agreement.pdf",
        byteSize: bytes.length,
        checkedAt: "2026-09-01T12:00:00.000Z",
        scan: syntheticDocumentScan(bytes),
        extraction: {
          version: 1,
          pageCount: 1,
          problem: null,
          citations: [
            {
              legalName: "Synthetic Atlas SPV LLC",
              page: 1,
              quote: "Issuer: Synthetic Atlas SPV LLC",
              role: "issuer",
            },
          ],
        },
      },
    ],
  };
}

class TestStatement {
  public constructor(
    private readonly prepare: FixtureDatabase["statement"],
    public readonly sql: string,
    private readonly owner: LegalDocumentTestD1,
    public readonly values: SQLInputValue[] = [],
  ) {}
  public bind(...values: SQLInputValue[]) {
    return new TestStatement(this.prepare, this.sql, this.owner, values);
  }
  public async first<T>(column?: string): Promise<T | null> {
    const row = this.prepare(this.sql).get(...this.values);
    if (this.owner.afterFirst) await this.owner.afterFirst(row !== undefined);
    if (row === undefined) return null;
    return (column === undefined ? row : row[column]) as T;
  }
  public async all<T>() {
    if (this.owner.beforeAll) await this.owner.beforeAll(this.sql);
    return { results: this.prepare(this.sql).all(...this.values) as T[] };
  }
  public run() {
    return Promise.resolve(this.execute());
  }
  public execute() {
    const result = this.prepare(this.sql).run(...this.values);
    return { success: true, meta: { changes: Number(result.changes) } };
  }
}
export class LegalDocumentTestD1 {
  public readonly queries: string[] = [];
  public readonly statements: TestStatement[] = [];
  public beforeBatch: (() => void) | null = null;
  public beforeAll: ((sql: string) => Promise<void>) | null = null;
  public afterFirst: ((found: boolean) => Promise<void>) | null = null;
  public constructor(
    public readonly sqlite: DatabaseSync,
    private readonly prepareStatement: FixtureDatabase["statement"] = (sql) =>
      sqlite.prepare(sql),
  ) {}
  public prepare(sql: string) {
    this.queries.push(sql);
    const statement = new TestStatement(this.prepareStatement, sql, this);
    this.statements.push(statement);
    return statement;
  }
  public batch(statements: TestStatement[]) {
    const before = this.beforeBatch;
    this.beforeBatch = null;
    before?.();
    this.sqlite.exec("BEGIN");
    try {
      const results = statements.map((statement) => statement.execute());
      this.sqlite.exec("COMMIT");
      return Promise.resolve(results);
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
  public asD1() {
    return this as unknown as D1Database;
  }
}
export function legalDocumentTestDatabase() {
  const root = resolve(process.cwd(), "packages/database");
  const sqlite = createSqliteFixture([
    ...readdirSync(resolve(root, "migrations"))
      .filter((file) => /^\d{4}_.+\.sql$/u.test(file))
      .sort()
      .map((file) => resolve(root, "migrations", file)),
    resolve(root, "seed/synthetic.sql"),
  ]);
  return new LegalDocumentTestD1(sqlite, (sql) => sqlite.statement(sql));
}

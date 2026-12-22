import { execFile } from "node:child_process";
import { appendFile, lstat, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";

import { readMigrationSafetyRegistry } from "./d1-migration-safety";

const maxMigrations = 1024;
// Fetch one extra entry so an oversized ledger can never look complete.
const appliedQuery = `SELECT id, name, count(*) OVER () AS total
  FROM (SELECT id, name FROM d1_migrations ORDER BY id LIMIT ${maxMigrations + 1})
  ORDER BY id`;
const history = z.tuple([
  z.object({
    success: z.literal(true),
    results: z
      .array(
        z.object({
          id: z.number().int().positive(),
          name: z.string().min(1),
          total: z.number().int().positive(),
        }),
      )
      .min(1)
      .max(maxMigrations),
  }),
]);

function reviewedPlan(appliedBefore: number) {
  // Also checks the ordered SQL files and their digests against the reviewed
  // migration cases. A file diff cannot establish the deployed frontier.
  const registry = readMigrationSafetyRegistry();
  const migrations = [
    ...registry.immutableMigrations,
    ...registry.cases.flatMap((review) => review.migrations),
  ].map(({ name }) => name);
  const frontier = migrations[appliedBefore - 1];
  if (!frontier || migrations.length > maxMigrations)
    throw new Error("Unknown Preview migration frontier");
  const pending = migrations.slice(appliedBefore);
  if (pending.length === 0)
    return { migrations, appliedBefore, action: "current" as const };

  // The native gate certifies complete cases. Never concatenate individually
  // tested upgrades or replay the legacy rebuild on a populated database.
  if (
    frontier < registry.immutableThrough ||
    !registry.cases.some(
      (review) =>
        review.frontier === frontier &&
        review.migrations.length === pending.length &&
        review.migrations.every(({ name }, i) => name === pending[i]),
    )
  )
    throw new Error("No reviewed upgrade covers the complete pending sequence");
  return { migrations, appliedBefore, action: "apply" as const };
}

export function previewMigrationPlan(result: unknown) {
  const [{ results }] = history.parse(result);
  const plan = reviewedPlan(results.length);
  if (
    results.some(
      (row, i) =>
        row.total !== results.length ||
        row.name !== plan.migrations[i] ||
        (i > 0 && row.id <= results[i - 1]!.id),
    )
  )
    throw new Error(
      "D1 history is not a complete prefix of reviewed migrations",
    );
  return plan;
}

async function inspect() {
  // Wrangler migrations list initializes the bookkeeping table. Use only a
  // bounded SELECT against the generated Preview binding before any backup.
  const { stdout } = await promisify(execFile)(
    "node_modules/.bin/wrangler",
    [
      "d1",
      "execute",
      "DB",
      "--remote",
      "--json",
      "--config",
      "apps/api/wrangler.preview.jsonc",
      "--command",
      appliedQuery,
    ],
    { timeout: 30_000, maxBuffer: 256 * 1024 },
  );
  return previewMigrationPlan(JSON.parse(stdout) as unknown);
}

const attempt = z.object({
  GITHUB_SHA: z.string().regex(/^[a-f0-9]{40}$/u),
  GITHUB_RUN_ID: z.string().regex(/^[1-9][0-9]*$/u),
  GITHUB_RUN_ATTEMPT: z.string().regex(/^[1-9][0-9]*$/u),
  KEEL_PREVIEW_MIGRATION_PLAN_PATH: z.string().min(1),
});

export async function saveMigrationPlan(
  raw: NodeJS.ProcessEnv,
  plan: ReturnType<typeof previewMigrationPlan>,
) {
  const { KEEL_PREVIEW_MIGRATION_PLAN_PATH: path, ...identity } =
    attempt.parse(raw);
  await writeFile(path, JSON.stringify({ ...identity, ...plan }), {
    flag: "wx",
    mode: 0o600,
  });
}

export async function readPrivateEvidence(path: string): Promise<unknown> {
  const file = await lstat(path);
  if (!file.isFile() || file.size <= 0 || file.size > 256 * 1024)
    throw new Error("Invalid deployment evidence file");
  const bytes = await readFile(path);
  if (bytes.length !== file.size)
    throw new Error("Deployment evidence changed during read");
  return JSON.parse(bytes.toString("utf8")) as unknown;
}

export async function readMigrationPlan(raw: NodeJS.ProcessEnv) {
  const { KEEL_PREVIEW_MIGRATION_PLAN_PATH: path, ...identity } =
    attempt.parse(raw);
  const plan = z
    .strictObject({
      GITHUB_SHA: z.literal(identity.GITHUB_SHA),
      GITHUB_RUN_ID: z.literal(identity.GITHUB_RUN_ID),
      GITHUB_RUN_ATTEMPT: z.literal(identity.GITHUB_RUN_ATTEMPT),
      migrations: z.array(z.string()).max(maxMigrations),
      appliedBefore: z.number().int().positive().max(maxMigrations),
      action: z.enum(["current", "apply"]),
    })
    .safeParse(await readPrivateEvidence(path));
  if (!plan.success)
    throw new Error(
      "Schema evidence does not match or belongs to a different deployment attempt",
    );
  const expected = reviewedPlan(plan.data.appliedBefore);
  if (
    plan.data.action !== expected.action ||
    plan.data.migrations.length !== expected.migrations.length ||
    plan.data.migrations.some((name, i) => name !== expected.migrations[i])
  )
    throw new Error("Schema evidence does not match the reviewed upgrade");
  return expected;
}

async function main() {
  const plan = await inspect();
  if (process.argv[2] === "plan") {
    await saveMigrationPlan(process.env, plan);
    await appendFile(
      z.string().min(1).parse(process.env.GITHUB_OUTPUT),
      `action=${plan.action}\n`,
    );
  } else if (
    process.argv[2] !== "verify" ||
    plan.action !== "current" ||
    (await readMigrationPlan(process.env)).action !== "apply"
  ) {
    throw new Error("Migration did not reach the reviewed frontier");
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch(() => {
    console.error(
      "Could not verify Preview D1 history. Provider output withheld.",
    );
    process.exitCode = 1;
  });
}

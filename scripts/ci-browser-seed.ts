// Only for fresh hosted browser fixtures. Replay the same ordered batches
// through one local Wrangler binding instead of booting workerd per migration.
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { getPlatformProxy, unstable_splitSqlQuery } from "wrangler";

const root = resolve(process.argv[2] ?? "");
if (
  process.argv.length !== 3 ||
  realpathSync(root) !== root ||
  !root.startsWith(resolve(".keel-local") + "/") ||
  readdirSync(root).length !== 0
) {
  throw new Error("Expected a fresh owned local browser fixture");
}
const proxy = await getPlatformProxy<{ DB: D1Database }>({
  configPath: "apps/api/wrangler.jsonc",
  environment: "local",
  envFiles: [],
  remoteBindings: false,
  persist: { path: resolve(root, "v3") },
});
try {
  const db = proxy.env.DB;
  const directory = "packages/database/migrations";
  const files = readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  const statements = (path: string) =>
    unstable_splitSqlQuery(readFileSync(path, "utf8")).map((sql) =>
      db.prepare(sql),
    );
  await db
    .prepare(
      `CREATE TABLE "d1_migrations"(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
  )`,
    )
    .run();
  for (const file of files) {
    await db.batch([
      ...statements(resolve(directory, file)),
      db.prepare("INSERT INTO d1_migrations(name) VALUES (?)").bind(file),
    ]);
  }
  await db.batch(statements("packages/database/seed/synthetic.sql"));
  if ((await db.prepare("PRAGMA foreign_key_check").all()).results.length > 0)
    throw new Error("Invalid browser fixture relationships");
} finally {
  await proxy.dispose();
}

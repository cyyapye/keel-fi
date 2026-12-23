// Fresh hosted and scoped browser fixtures only. The canonical replay and
// the independent readback of this closed database still use the Wrangler CLI.
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { unstable_readConfig, unstable_splitSqlQuery } from "wrangler";
import { z } from "zod";

const root = resolve(process.argv[2] ?? "");
if (
  process.argv.length !== 3 ||
  realpathSync(root) !== root ||
  !root.startsWith(resolve(".keel-local") + "/") ||
  readdirSync(root).length !== 0
) {
  throw new Error("Expected a fresh owned local browser fixture");
}

// Read only configuration. Do not load dev vars, the app or remote bindings.
const localConfig = z.object({
  name: z.literal("keel-api-local"),
  compatibility_date: z.string(),
  compatibility_flags: z.array(z.string()),
  d1_databases: z.tuple([
    z.object({
      binding: z.literal("DB"),
      database_name: z.literal("keel-local"),
      database_id: z.literal("00000000-0000-0000-0000-000000000000"),
      preview_database_id: z.never().optional(),
      remote: z.literal(false).optional(),
    }),
  ]),
});
const config = localConfig.parse(
  unstable_readConfig({ config: "apps/api/wrangler.jsonc", env: "local" }),
);

const directory = "packages/database/migrations";
const statements = (path: string) =>
  unstable_splitSqlQuery(readFileSync(path, "utf8"));
const migrations = readdirSync(directory)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => ({ name, sql: statements(resolve(directory, name)) }));
const seed = statements("packages/database/seed/synthetic.sql");

// Keep statement handles inside workerd. Each migration and its bound ledger
// entry still commit in one D1 batch. Only the embedded module supplies SQL.
const endpoint = "http://localhost/" + randomUUID();
const worker = `
import input from "./fixture.txt";
export default {
  async fetch(request, { DB: db }) {
    if (request.method !== "POST" || request.url !== ${JSON.stringify(endpoint)})
      return new Response(null, { status: 404 });
    const { migrations, seed } = JSON.parse(input);
    const prepare = (sql) => db.prepare(sql);
    await db.prepare('CREATE TABLE "d1_migrations"(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)').run();
    for (const { name, sql } of migrations) {
      await db.batch([
        ...sql.map(prepare),
        db.prepare("INSERT INTO d1_migrations(name) VALUES (?)").bind(name),
      ]);
    }
    await db.batch(seed.map(prepare));
    if ((await db.prepare("PRAGMA foreign_key_check").all()).results.length > 0)
      throw new Error("Invalid browser fixture relationships");
    return new Response(null, { status: 204 });
  }
};
`;
const runtime = new Miniflare(
  convertV4MiniflareOptions({
    modules: [
      { type: "ESModule", path: "browser-seed.js", contents: worker },
      {
        type: "Text",
        path: "fixture.txt",
        contents: JSON.stringify({ migrations, seed }),
      },
    ],
    d1Databases: { DB: config.d1_databases[0].database_id },
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    cf: false,
    resourcePersistencePath: resolve(root, "v3"),
  }),
);
try {
  const response = await runtime.dispatchFetch(endpoint, { method: "POST" });
  if (response.status !== 204) throw new Error("Browser D1 replay failed");
} finally {
  await runtime.dispose();
}

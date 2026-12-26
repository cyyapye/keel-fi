import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { API } from "typescript/sync";
import { parse } from "yaml";
import { z } from "zod";

const root = resolve(import.meta.dirname, "..");
const text = (path) => readFileSync(join(root, path), "utf8");
const lock = z
  .object({ packages: z.record(z.string(), z.unknown()) })
  .parse(parse(text("pnpm-lock.yaml")));
const version = z
  .object({ version: z.string() })
  .parse(JSON.parse(text("node_modules/typescript/package.json"))).version;
assert.match(version, /^7\./u);
// A transitive legacy compiler would survive a check of the root binary alone.
assert.deepEqual(
  Object.keys(lock.packages).filter((name) =>
    /^(?:typescript|@typescript\/typescript6)@/u.test(name),
  ),
  ["typescript@" + version],
);

// Neither a transitive install nor a leftover executable may retain
// the retired lint engine in a development image.
for (const name of [
  ...Object.keys(lock.packages),
  ...readdirSync(join(root, "node_modules/.pnpm")),
]) {
  assert.doesNotMatch(name, /eslint/iu);
}
assert.equal(existsSync(join(root, "node_modules/.bin/eslint")), false);

// Exercise the actual platform binaries after copying into the final image.
const dir = mkdtempSync(join(root, ".keel-compiler-"));
function run(tool, args, expected) {
  const result = spawnSync(
    process.execPath,
    [join(root, "node_modules", tool), ...args],
    { cwd: dir, timeout: 20000, maxBuffer: 1024 * 1024, encoding: "utf8" },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, expected, result.stderr + result.stdout);
  assert.equal(result.stderr, "");
  return result.stdout;
}
try {
  const path = join(dir, "probe.ts");
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        types: [],
        target: "ES2023",
        lib: ["ES2023"],
      },
      files: ["probe.ts"],
    }),
  );
  writeFileSync(path, "export const checked: number = 1;\n");
  using api = new API({ cwd: dir });
  assert.deepEqual(api.parseConfigFile(join(dir, "tsconfig.json")).fileNames, [
    path,
  ]);
  assert.equal(
    run("typescript/bin/tsc", ["--version"], 0).trim(),
    "Version " + version,
  );
  const tsc = ["--noEmit", "--pretty", "false", "-p", "tsconfig.json"];
  const lint = [
    "--type-aware",
    "--deny-warnings",
    "--disable-nested-config",
    "--no-ignore",
    "-c",
    join(root, ".oxlintrc.json"),
    "-f",
    "json",
    "probe.ts",
  ];
  assert.equal(run("typescript/bin/tsc", tsc, 0), "");
  const report = z.object({
    number_of_files: z.literal(1),
    diagnostics: z.array(z.object({ code: z.string(), severity: z.string() })),
  });
  const check = (expected) =>
    report.parse(JSON.parse(run("oxlint/bin/oxlint", lint, expected)))
      .diagnostics;
  assert.deepEqual(check(0), []);
  writeFileSync(path, 'export const broken: number = "invalid";\n');
  assert.match(run("typescript/bin/tsc", tsc, 2), /error TS2322:/u);
  writeFileSync(path, "Promise.resolve(1);\n");
  assert.deepEqual(check(1), [
    { code: "typescript(no-floating-promises)", severity: "error" },
  ]);
  console.log("Verified native TypeScript", version, "and type-aware Oxlint");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

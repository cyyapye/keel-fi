import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";

const root = resolve(import.meta.dirname, "../..");
export function fixtureLintConfig() {
  const config = z
    .looseObject({
      jsPlugins: z.array(z.object({ name: z.string(), specifier: z.string() })),
      overrides: z.array(
        z.looseObject({
          files: z.array(z.string()),
          rules: z.record(z.string(), z.unknown()).optional(),
        }),
      ),
      ignorePatterns: z.array(z.string()),
    })
    .parse(JSON.parse(readFileSync(join(root, ".oxlintrc.json"), "utf8")));
  for (const plugin of config.jsPlugins)
    plugin.specifier = resolve(root, plugin.specifier);
  return config;
}

const report = z.object({
  number_of_files: z.number().int(),
  diagnostics: z.array(
    z.object({
      filename: z.string(),
      code: z.string(),
      severity: z.enum(["error", "warning"]),
      labels: z.array(z.object({ span: z.object({ line: z.number() }) })),
    }),
  ),
});

// Use production overrides against real paths, including the catalogue.
// Keep diagnostics with no rule code (e.g. parser errors) from passing a
// negative case as a clean lint result.
export function lintFixtures(files: { file: string; source: string }[]) {
  const cwd = mkdtempSync(join(tmpdir(), "keel-rule-coverage-"));
  try {
    for (const { file, source } of files) {
      const target = join(cwd, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, source);
    }
    writeFileSync(
      join(cwd, ".oxlintrc.json"),
      JSON.stringify(fixtureLintConfig()),
    );
    const run = spawnSync(
      process.execPath,
      [
        join(root, "node_modules/oxlint/bin/oxlint"),
        "--deny-warnings",
        "--disable-nested-config",
        "--no-ignore",
        "-c",
        ".oxlintrc.json",
        "-f",
        "json",
        ...files.map((f) => f.file),
      ],
      { cwd, encoding: "utf8", timeout: 10000, maxBuffer: 1024 * 1024 },
    );
    if (run.error) throw run.error;
    const result = report.parse(JSON.parse(run.stdout));
    if (
      run.stderr ||
      run.status !== (result.diagnostics.length ? 1 : 0) ||
      result.number_of_files !== files.length
    )
      throw new Error("Unexpected lint result " + run.stderr);
    return result.diagnostics;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

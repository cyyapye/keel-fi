import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";

const summary = z.object({
  number_of_files: z.number().int().positive(),
  diagnostics: z.array(z.unknown()),
});

// Use the exact files selected by the owning verifier. Neither local git
// ignores nor a nested configuration can silently narrow that list.
export function lintSources(cwd, files) {
  if (!files.length || files.some((file) => file.startsWith("-")))
    throw new Error("Expected source file paths");
  const result = spawnSync(
    process.execPath,
    [
      resolve(import.meta.dirname, "../node_modules/oxlint/bin/oxlint"),
      "--type-aware",
      "--deny-warnings",
      "--disable-nested-config",
      "--no-ignore",
      "-c",
      ".oxlintrc.json",
      "-f",
      "json",
      ...files,
    ],
    { cwd, encoding: "utf8", maxBuffer: 8 * 1024 * 1024, timeout: 120000 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error("Oxlint failed\n" + result.stderr + result.stdout);
  const checked = summary.parse(JSON.parse(result.stdout));
  if (checked.number_of_files !== files.length || checked.diagnostics.length)
    throw new Error("Oxlint returned incomplete or non-clean results");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  lintSources(process.cwd(), process.argv.slice(2));
}

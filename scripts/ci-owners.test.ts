import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { z } from "zod";
import owners from "./ci-owners.json" with { type: "json" };
import browserFiles from "./browser-test-files.json" with { type: "json" };

const api = owners.api.map((name) => `apps/api/src/${name}.ts`);
const database = owners.database.map(
  (name) => `packages/database/src/${name}.ts`,
);
const entries = z
  .object({
    flows: z.array(z.object({ id: z.string(), sources: z.array(z.string()) })),
  })
  .parse(
    JSON.parse(readFileSync(".tugling/pilot-verification.json", "utf8")),
  ).flows;

// Follow local runtime imports, including dynamic imports, package exports,
// re-exports and barrels. Explicit roots include child processes and Worker
// builds which have no import edge in the parent. External packages and
// resolution configuration are protected by the selector's tree fingerprint.
async function dependencies(roots: string[]) {
  const result = await build({
    entryPoints: [...new Set(roots)],
    bundle: true,
    write: false,
    metafile: true,
    treeShaking: false,
    platform: "node",
    format: "esm",
    outdir: "out",
    plugins: [
      {
        name: "workspace-imports",
        setup(builder) {
          builder.onResolve({ filter: /^[^./]/ }, (args) => {
            if (args.kind === "entry-point" || args.path.startsWith("@keel/"))
              return;
            return { path: args.path, external: true };
          });
        },
      },
    ],
  });
  return new Set(Object.keys(result.metafile.inputs));
}

it("keeps live PDF imports and populated migration workers out of unrelated change scopes", async () => {
  const pdf = await dependencies(
    entries
      .filter((f) =>
        [
          "pdf-sandbox-build",
          "pdf-isolation",
          "provider-document-runtime",
        ].includes(f.id),
      )
      .flatMap((f) => f.sources.filter((p) => p.endsWith(".ts"))),
  );
  expect(pdf).toContain("scripts/legal-document-extraction.ts");
  expect(pdf).toContain("scripts/subscription-issuer.ts");
  expect(pdf).toContain("packages/domain/src/agreement-economics.ts");
  expect(pdf).toContain(
    "packages/connectors/src/provider-holdings-template-csv.ts",
  );
  const migrations = await dependencies([
    "scripts/populated-migration-d1-cost.test.ts",
    "scripts/public-source-reviews-d1-cost.test.ts",
    "scripts/test-support/public-source-capture-cost-worker.ts",
    "scripts/test-support/public-inventory-cost-worker.ts",
  ]);
  expect(migrations).toContain("packages/database/src/holding-imports.ts");
  const draftModules = z
    .array(z.string())
    .parse(
      JSON.parse(
        execFileSync(
          "python3",
          [
            "-I",
            "-c",
            'import json, runpy; print(json.dumps(sorted(runpy.run_path("scripts/ci-draft-plan.py")["MODULES"])))',
          ],
          { encoding: "utf8", timeout: 5000 },
        ),
      ),
    );
  expect(pdf).toContain("packages/domain/src/position-value.ts");
  expect(
    [...pdf].filter(
      (p) =>
        draftModules.includes(p) ||
        api.includes(p) ||
        database.includes(p) ||
        p.startsWith("apps/web/") ||
        p.startsWith("packages/ui/") ||
        p.startsWith("e2e/"),
    ),
  ).toEqual([]);
  expect(
    [...migrations].filter(
      (p) =>
        api.includes(p) ||
        p.startsWith("apps/web/") ||
        p.startsWith("packages/ui/") ||
        p.startsWith("e2e/"),
    ),
  ).toEqual([]);
  for (const file of [...api, ...database])
    expect(readFileSync(file).length, file).toBeGreaterThan(0);
  const specs = Object.values(browserFiles).flat();
  for (const { components, specs: targets } of owners.features) {
    for (const component of components)
      expect(
        readFileSync(`apps/web/src/${component}.tsx`).length,
      ).toBeGreaterThan(0);
    for (const target of targets) expect(specs).toContain(target + ".spec.ts");
  }
});

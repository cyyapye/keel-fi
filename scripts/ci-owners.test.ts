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
  // The document host also starts a separate client to prove caller death.
  // Its orphan transport is shared with the watchdog, so a change to it
  // must never be admitted by either narrower profile.
  const shared = await dependencies([
    "scripts/pdf-sandbox.ts",
    "scripts/test-support/ci-pdf-images.ts",
    "scripts/test-support/pdf-orphan-client.ts",
    "scripts/test-support/sandbox-proof-diagnostics.ts",
  ]);
  const documentInputs = await dependencies(
    owners.pdfDocuments.filter((p) => p.endsWith(".ts")),
  );
  expect(documentInputs).toContain(
    "scripts/test-support/pdf-sandbox-caller.ts",
  );
  const deadlineInputs = await dependencies(owners.pdfDeadlines);
  for (const file of [
    ...owners.pdfDocuments,
    ...owners.pdfDeadlines,
    ...owners.pdfIndependent,
  ]) {
    expect(readFileSync(file).length, file).toBeGreaterThan(0);
    expect(shared.has(file), file).toBe(false);
    if (owners.pdfDeadlines.includes(file)) {
      expect(documentInputs.has(file), file).toBe(false);
    } else {
      expect(deadlineInputs.has(file), file).toBe(false);
    }
  }
  expect(owners.pdfIndependent.filter((p) => pdf.has(p))).toEqual([
    "scripts/subscription-issuer.ts",
  ]);
  const issuer = await dependencies(["scripts/subscription-issuer.ts"]);
  expect([...issuer].filter((p) => p.startsWith("scripts/"))).toEqual([
    "scripts/subscription-issuer.ts",
  ]);
  const migrations = await dependencies([
    "scripts/d1-migration-safety.test.ts",
    "scripts/prepare-d1-cost-seed.ts",
    "scripts/test-support/sqlite-vitest-global.ts",
    "scripts/test-support/sqlite-vitest-worker.ts",
    "scripts/populated-migration-d1-cost.test.ts",
    "scripts/public-source-reviews-d1-cost.test.ts",
    "scripts/test-support/public-source-capture-cost-worker.ts",
    "scripts/test-support/public-inventory-cost-worker.ts",
  ]);
  expect(migrations).toContain("packages/database/src/holding-imports.ts");
  // The heavy 0089 proof uses the same fixture generator as current upgrades.
  // A new runtime edge into a scoped owner must prevent its omission.
  for (const file of owners.upgradeIndependent) {
    expect(readFileSync(file).length, file).toBeGreaterThan(0);
    expect(migrations.has(file), file).toBe(false);
    if (file.endsWith(".test.ts"))
      expect(owners.upgradeIndependent).toContain(
        file.replace(".test.ts", ".ts"),
      );
  }
  // The fast reference can omit CLI replay only while both seed entry
  // points stay independent of changes admitted by the selector.
  const seeds = [
    "scripts/local-seed-scenarios.ts",
    "scripts/ci-browser-seed.ts",
  ];
  expect([...(await dependencies(seeds))].sort()).toEqual(seeds.sort());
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
        (owners.pdfDocuments.includes(p) &&
          !p.startsWith("scripts/test-support/")) ||
        owners.pdfIndependent.includes(p) ||
        p.startsWith("apps/web/") ||
        p.startsWith("packages/ui/") ||
        p.startsWith("e2e/"),
    ),
  ).toEqual([]);
  for (const file of [...api, ...database])
    expect(readFileSync(file).length, file).toBeGreaterThan(0);
  // View-only changes may omit steady-state D1 probes only while none
  // of the tests or their separately bundled workers consume those views.
  const webProbes = z
    .array(z.string())
    .nonempty()
    .parse(
      JSON.parse(
        execFileSync(
          "python3",
          [
            "-I",
            "-c",
            'import json, runpy; print(json.dumps(sorted(runpy.run_path("scripts/ci-impact.py")["WEB_D1_SUITES"])))',
          ],
          { encoding: "utf8", timeout: 5000 },
        ),
      ),
    );
  const probeInputs = await dependencies([
    ...webProbes,
    "scripts/test-support/automatic-investment-cost-worker.ts",
    "scripts/test-support/cost-fixtures-worker.ts",
    "scripts/test-support/session-check-cost-worker.ts",
    "scripts/test-support/sql-replay-worker.ts",
  ]);
  expect(probeInputs).toContain("apps/web/src/bounded-polling.ts");
  expect(probeInputs).toContain("apps/web/src/api.ts");
  expect(
    [...probeInputs].filter(
      (p) =>
        p.startsWith("e2e/") ||
        /^(?:apps\/web|packages\/ui)\/src\/.*\.(?:tsx|css)$/u.test(p),
    ),
  ).toEqual([]);
  // The isolated Sources launcher wraps the real API with a named service.
  // A reverse import would put synthetic write access in a deployable Worker.
  const apiRuntime = await dependencies(["apps/api/src/index.ts"]);
  expect([...apiRuntime].filter((path) => path.startsWith("e2e/"))).toEqual([]);
  const mcp = "apps/api/src/app-access/mcp.ts";
  const companion = "scripts/app-access.test.ts";
  expect(apiRuntime.has(mcp)).toBe(true);
  const mcpInputs = await dependencies([mcp, companion]);
  expect(
    [...mcpInputs].filter((path) =>
      /^(?:apps\/web|packages\/ui|e2e)\//u.test(path),
    ),
  ).toEqual([]);
  for (const graph of [pdf, shared, migrations]) {
    expect(graph.has(mcp)).toBe(false);
    expect(graph.has(companion)).toBe(false);
  }
  const specs = Object.values(browserFiles).flat();
  // Vite, the pricing catalogue, the page-side search import and the provider
  // callback subprocess have separate entry points from the Playwright specs.
  const mockInputs = await dependencies([
    "apps/web/src/main.tsx",
    "apps/web/src/collection-search.ts",
    "apps/web/vite.config.ts",
    "e2e/ui-catalogue/keel-ui-catalogue.tsx",
    "playwright.config.ts",
    "scripts/browser-test-server.ts",
    "scripts/provider-google-account.ts",
    ...[
      ...browserFiles.mocked,
      ...browserFiles["mocked-development"],
      ...browserFiles.catalogue,
    ].map((file) => "e2e/" + file),
  ]);
  expect(mockInputs).toContain("apps/web/src/App.tsx");
  expect(mockInputs).toContain("scripts/provider-portfolio-mac-agent.ts");
  expect(mockInputs.has(companion)).toBe(false);
  expect(
    [...mockInputs].filter(
      (p) => p.startsWith("apps/api/") || p.startsWith("packages/database/"),
    ),
  ).toEqual([]);
  for (const { components, specs: targets } of owners.features) {
    for (const component of components)
      expect(
        readFileSync(`apps/web/src/${component}.tsx`).length,
      ).toBeGreaterThan(0);
    for (const target of targets) expect(specs).toContain(target + ".spec.ts");
  }
});

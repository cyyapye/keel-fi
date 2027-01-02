import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import * as ts from "./compiler";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { prove } from "./test-support/prove";

// Follow production entrypoints, including browser-evaluated fetches and local
// agent helpers. A new timer, queue fanout or remote call requires budget review.
const roots = [
  "apps/api/src/index.ts",
  "apps/web/src/main.tsx",
  "apps/web/src/worker.ts",
  "scripts/angellist-mac-agent.ts",
  "scripts/provider-portfolio-mac-agent.ts",
  "scripts/linux-agent-setup-session.ts",
  "scripts/ingestion-dlq-redrive.ts",
  "scripts/brokerage-history.ts",
  "scripts/preview-deployment-storage.ts",
  "scripts/replay-preview-daily-prices.ts",
  "scripts/personal-price-sync.ts",
  "scripts/preview-deployment-smoke.ts",
  "scripts/preview-security.ts",
  "scripts/verification-clock/worker.ts",
];
it("accounts for every runtime timer, network and queue call in the entrypoint graph", ({
  task,
}) => {
  using api = new ts.API();
  const config = api.parseConfigFile(resolve("tsconfig.json"));
  expect(config.errors ?? []).toEqual([]);
  using resolver = api.createModuleResolver(config.options);
  const visited = new Set<string>();
  const entries: string[] = [];
  function visitFile(file: string) {
    file = resolve(file);
    if (visited.has(file) || file.includes("/node_modules/")) return;
    visited.add(file);
    using lease = api.createSourceFile(file, readFileSync(file, "utf8"));
    const source = lease.sourceFile;
    function visit(node: ts.Node, owner: ts.Node = source) {
      if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node))
        owner = node;
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        const target = resolver.resolveModuleName(
          node.moduleSpecifier.text,
          dirname(file),
        ).resolvedModule?.resolvedFileName;
        if (target && /\.tsx?$/u.test(target)) visitFile(target);
      }
      if (ts.isCallExpression(node)) {
        if (
          node.expression.kind === ts.SyntaxKind.ImportKeyword &&
          node.arguments[0] &&
          ts.isStringLiteral(node.arguments[0])
        ) {
          const target = resolver.resolveModuleName(
            node.arguments[0].text,
            dirname(file),
          ).resolvedModule?.resolvedFileName;
          if (target && /\.tsx?$/u.test(target)) visitFile(target);
        }
        const callee = node.expression.getText(source);
        const kind =
          /(?:^|\.)(?:fetch|fetchImpl|fetchImplementation|fetcher|macAgentApi|goto|fallback)$/u.test(
            callee,
          )
            ? "network"
            : /(?:^|\.)(?:setTimeout|setInterval|sleep|delay)$/u.test(callee)
              ? "timer"
              : /\.(?:sendBatch)$/u.test(callee) ||
                  /(?:INGESTION_QUEUE\.send|queued\.retry)$/u.test(callee)
                ? "queue"
                : /(?:DOCUMENTS|automationStore|bucket|backupStore).*\.(?:get|put|delete|head|list)$/u.test(
                      callee,
                    )
                  ? "storage"
                  : null;
        if (kind) {
          const label =
            ts.isFunctionDeclaration(owner) || ts.isMethodDeclaration(owner)
              ? (owner.name?.getText(source) ?? "anonymous")
              : "module";
          const material = node.getText(source).replace(/\s+/gu, " ");
          const fingerprint = createHash("sha256")
            .update(material)
            .digest("hex")
            .slice(0, 16);
          entries.push(
            `${relative(process.cwd(), file)} | ${label} | ${kind} | ${callee} | ${fingerprint}`,
          );
        }
      }
      node.forEachChild((child) => visit(child, owner));
    }
    visit(source);
  }
  roots.forEach(visitFile);
  // Scheduler and retry configuration can multiply unchanged call sites.
  for (const file of [
    "apps/api/wrangler.jsonc",
    "apps/web/wrangler.jsonc",
    "scripts/verification-clock/wrangler.jsonc",
    ".github/workflows/ci-review.yml",
    ".github/workflows/full-verification.yml",
    ".github/workflows/preview-security.yml",
    ".github/workflows/security.yml",
    ".github/workflows/tugling.yml",
  ]) {
    entries.push(
      `${file} | deployment configuration | ${createHash("sha256")
        .update(readFileSync(file, "utf8"))
        .digest("hex")
        .slice(0, 16)}`,
    );
  }
  expect(visited.size).toBeGreaterThan(80);
  expect(entries.length).toBeGreaterThan(60);
  const scheduled = entries
    .filter((entry) => entry.startsWith(".github/"))
    .map((entry) => entry.split(" | ")[0]!)
    .sort();
  const trigger = z.object({
    on: z.union([
      z.string(),
      z.array(z.string()),
      z.record(z.string(), z.unknown()),
    ]),
  });
  const expected = readdirSync(".github/workflows")
    .filter((file) => /\.ya?ml$/u.test(file))
    .map((file) => ".github/workflows/" + file)
    .filter((path) => {
      const { on } = trigger.parse(parse(readFileSync(path, "utf8")));
      if (typeof on === "string") return on === "schedule";
      return Array.isArray(on)
        ? on.includes("schedule")
        : Object.hasOwn(on, "schedule");
    })
    .sort();
  prove(
    { task },
    "A scheduled workflow disappears from the budget inventory",
    "Compare every deployed trigger against the captured configuration paths",
    scheduled,
    scheduled.filter((file) => !file.endsWith("/security.yml")),
    (value) => {
      expect(value).toEqual(expected);
    },
  );
  expect(entries.sort()).toMatchSnapshot();
});

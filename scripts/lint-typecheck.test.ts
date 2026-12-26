import childProcess, { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it, vi } from "vitest";
import { lintFixtures, fixtureLintConfig } from "./test-support/oxlint";
import { prove } from "./test-support/prove";

const root = resolve(import.meta.dirname, "..");
const command = resolve(root, "scripts/lint-typecheck.mjs");
type CheckResult = { status: 0 | 1; stdout: string; stderr: string };
type FixtureProcess = {
  readonly pid: number | undefined;
  request(cwd: string, budget?: number): Promise<CheckResult>;
  close(): Promise<void>;
};
const { FixtureProcess } = (await import(
  pathToFileURL(join(root, "scripts/test-support/lint-typecheck-fixture.mjs"))
    .href
)) as { FixtureProcess: new (worker?: URL) => FixtureProcess };
let session: FixtureProcess | undefined;
function fixtureSession() {
  return (session ??= new FixtureProcess());
}
async function closeSession() {
  const owned = session;
  session = undefined;
  await owned?.close();
}
// Every request loads fresh compiler state and lint configuration. Keep only
// the module imports warm across the distinct temporary workspaces.
afterAll(closeSession);

const typecheck = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  .scripts.typecheck as string;
type Fixture = {
  source?: string;
  options?: Record<string, unknown>;
  files?: Record<string, string>;
  rootConfig?: string;
  rootFiles?: string[];
  rootExtra?: Record<string, unknown>;
  ignores?: string[];
  rules?: Record<string, string>;
  configExtra?: string;
  preamble?: string;
  programDrift?: "options" | "roots";
  packageCommand?: string;
  workspace?: string;
};

async function withFixture<T>(
  fixture: Fixture,
  action: (cwd: string) => T | Promise<T>,
) {
  const cwd = mkdtempSync(join(tmpdir(), "keel-lint-types-"));
  const write = (name: string, value: string) => {
    mkdirSync(dirname(join(cwd, name)), { recursive: true });
    writeFileSync(join(cwd, name), value);
  };
  const options = {
    target: "ES2023",
    // Keep the real compiler and its core declarations. Only cases that
    // exercise a particular global need to load its additional library.
    lib: ["ES5"],
    module: "ESNext",
    moduleResolution: "Bundler",
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  };
  try {
    mkdirSync(join(cwd, "apps"));
    mkdirSync(join(cwd, "packages"));
    symlinkSync(join(root, "node_modules"), join(cwd, "node_modules"), "dir");
    write(
      "package.json",
      JSON.stringify({
        type: "module",
        scripts: { typecheck: fixture.packageCommand ?? typecheck },
      }),
    );
    write(
      "pnpm-workspace.yaml",
      fixture.workspace ??
        readFileSync(join(root, "pnpm-workspace.yaml"), "utf8"),
    );
    write(".oxlintrc.json", JSON.stringify(fixtureLintConfig()));
    write(
      "main.ts",
      fixture.source ?? 'export const title: string = "synthetic";\n',
    );
    write(
      "tsconfig.json",
      fixture.rootConfig ??
        JSON.stringify({
          compilerOptions: {
            ...options,
            ...fixture.options,
          },
          files: fixture.rootFiles ?? ["main.ts"],
          ...fixture.rootExtra,
        }),
    );
    write(
      "e2e/ui-catalogue/index.ts",
      'export const label: string = "synthetic";\n',
    );
    write(
      "e2e/ui-catalogue/tsconfig.json",
      JSON.stringify({
        compilerOptions: options,
        files: ["index.ts"],
      }),
    );
    // Change the actual config after discovery, before the fresh native
    // program is compared. Exercise both root and option mismatches.
    const drift = fixture.programDrift
      ? `import {readFileSync,writeFileSync} from "node:fs";
const file=new URL("./tsconfig.json", import.meta.url);
const config=JSON.parse(readFileSync(file,"utf8"));
${fixture.programDrift === "roots" ? 'config.files.push("extra.ts");' : "config.compilerOptions.strict=false;"}
writeFileSync(file,JSON.stringify(config));`
      : "";
    write(
      "eslint.config.mjs",
      `import base from ${JSON.stringify(pathToFileURL(join(root, "eslint.config.mjs")).href)};
${drift}
${fixture.preamble ?? ""}
export default [...base,
  { ignores: ${JSON.stringify(fixture.ignores ?? [])} },
  { files: ["**/*.{ts,tsx}"], rules: ${JSON.stringify(fixture.rules ?? {})} }
  ${fixture.configExtra ?? ""}
];\n`,
    );
    for (const [name, value] of Object.entries(fixture.files ?? {}))
      write(name, value);
    return await action(cwd);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function run(fixture: Fixture = {}) {
  return withFixture(fixture, async (cwd) => {
    const result = await fixtureSession().request(cwd);
    return { status: result.status, output: result.stdout + result.stderr };
  });
}

function cli(
  cwd: string,
  args: string[] = [],
  group = "quality",
  part?: string,
) {
  const result = spawnSync(process.execPath, [command, ...args], {
    cwd,
    // The CLI exercises the isolated hosted workers. FixtureProcess checks
    // in-process serial execution and stale program rejection separately.
    env: {
      ...process.env,
      GITHUB_ACTIONS: "true",
      GROUP: group,
      KEEL_CI_QUALITY_PART: part,
      KEEL_BROWSER_TYPECHECK: group === "catalogue" ? "1" : undefined,
    },
    encoding: "utf8",
    timeout: 20_000,
    maxBuffer: 1024 * 1024,
  });
  expect(result.error, result.stderr).toBeUndefined();
  return { status: result.status, output: result.stdout + result.stderr };
}

async function refusesWorker(
  cwd: string,
  worker: string,
  failure: { message?: string; code?: string },
) {
  const owned = new FixtureProcess(pathToFileURL(join(cwd, worker)));
  const result = owned.request(cwd);
  const pid = owned.pid;
  try {
    await expect(result).rejects.toMatchObject(failure);
    expect(pid).toBeTypeOf("number");
    expect(() => process.kill(pid!, 0)).toThrow();
  } finally {
    await owned.close();
  }
  expect(() => process.kill(pid!, 0)).toThrow();
}

it("preserves compiler diagnostics and the complete lint failure contract", async ({
  task,
}) => {
  // Keep one intentional fault per line. An unrelated error on the same
  // source must never satisfy the expected diagnostic.
  const faults = {
    "triple-slash-reference": '/// <reference path="./extra.ts" />',
    "await-thenable": "await 42;",
    "ban-ts-comment": "// @ts-ignore",
    "no-array-constructor": "Array(1, 2);",
    "no-array-delete": "delete values[0];",
    "no-base-to-string": "String({});",
    "no-duplicate-enum-values": "export enum Same { A = 1, B = 1 }",
    "no-duplicate-type-constituents":
      "export type Duplicate = string | string;",
    "no-empty-object-type": "export type Empty = {};",
    "no-explicit-any": "export type Anything = any;",
    "no-extra-non-null-assertion": "export const twice = values[0]!!;",
    "no-floating-promises": "Promise.resolve(1);",
    "no-for-in-array": "for (const key in values) consume(key);",
    "no-implied-eval": "setTimeout('run()', 1);",
    "no-misused-new": "export interface Wrong { new(): Wrong }",
    "no-misused-promises":
      "values.forEach(async () => await Promise.resolve());",
    "no-namespace": "export namespace Legacy { export const v = 1; }",
    "no-non-null-asserted-optional-chain":
      "export const asserted = maybe?.length!;",
    "no-redundant-type-constituents": "export type Redundant = string | 'a';",
    "no-require-imports": "require('synthetic');",
    "no-this-alias":
      "export function alias(this: object) { const self = this; return self; }",
    "no-unnecessary-type-assertion": "consume(text as string);",
    "no-unnecessary-type-constraint":
      "export type Loose<T extends unknown> = T;",
    "no-unsafe-argument": "consume(JSON.parse(text));",
    "no-unsafe-assignment": "export const unsafe = JSON.parse(text);",
    "no-unsafe-call": "JSON.parse(text)();",
    "no-unsafe-declaration-merging":
      "export interface Mixed { a: number } export class Mixed {}",
    "no-unsafe-enum-comparison": "export const equal = Same.A === 1;",
    "no-unsafe-function-type": "export type Callable = Function;",
    "no-unsafe-member-access": "consume(JSON.parse(text).field);",
    "no-unsafe-return": "export function parse() { return JSON.parse(text); }",
    "no-unsafe-unary-minus": "export const minus = -text;",
    "no-unused-expressions": "42;",
    "no-unused-vars": "const abandoned = 1;",
    "no-wrapper-object-types": "export type Box = String;",
    "only-throw-error": "export function fail() { throw text; }",
    "prefer-as-const": "export const literal = 'value' as 'value';",
    "prefer-namespace-keyword": "export module Old { export const x = 1; }",
    "prefer-promise-reject-errors": "void Promise.reject(text);",
    "require-await": "export async function sync() { return 1; }",
    "restrict-plus-operands": "export const plus = text + values;",
    "restrict-template-expressions": "export const label = `${values}`;",
    "unbound-method": "export const detached = instance.action;",
    "consistent-type-imports": "import { Label } from './extra';",
  };
  // Oxlint defaults can hide unused names and runtime values used only
  // in a type query. Check each binding at its own source line.
  const unused = [
    "const _abandoned = 42;",
    "export function take(_arg: string) {}",
    "const example = 1; export type Example = typeof example;",
  ];
  const source = [
    ...Object.values(faults),
    ...unused,
    "export type Alias = Label;",
    "declare const text: string, values: string[], maybe: string | undefined;",
    "declare function consume(value: string): void;",
    "declare const instance: { action(): void };",
  ].join("\n");
  const exempt = new Set([
    "no-unsafe-assignment",
    "no-unsafe-argument",
    "no-unsafe-member-access",
  ]);
  const paths = [
    "main.ts",
    "main.test.ts",
    "playwright.config.ts",
    "e2e/scenario.ts",
    "view.tsx",
    "view.test.tsx",
    "e2e/example.tsx",
  ];
  await withFixture(
    {
      source,
      options: { lib: ["ES2023", "DOM"], jsx: "preserve" },
      rootFiles: [...paths, "extra.ts"],
      files: {
        "main.test.ts": source,
        "view.tsx": source,
        "view.test.tsx": source,
        "e2e/example.tsx": source.replaceAll("./extra", "../extra"),
        "playwright.config.ts": source,
        "e2e/scenario.ts": source.replaceAll("./extra", "../extra"),
        "extra.ts": "export type Label = string;\n",
      },
    },
    (cwd) => {
      const ox = spawnSync(
        process.execPath,
        [
          join(root, "node_modules/oxlint/bin/oxlint"),
          "--type-aware",
          "--deny-warnings",
          "--disable-nested-config",
          "--no-ignore",
          "-c",
          ".oxlintrc.json",
          "-f",
          "json",
          ...paths,
        ],
        { cwd, encoding: "utf8", timeout: 20000, maxBuffer: 1024 * 1024 },
      );
      expect(ox.error).toBeUndefined();
      expect(ox.status, ox.stderr).toBe(1);
      const { diagnostics } = JSON.parse(ox.stdout) as {
        diagnostics: {
          filename: string;
          code: string;
          severity: string;
          labels: { span: { line: number } }[];
        }[];
      };
      const core = new Set([
        "no-array-constructor",
        "no-unused-expressions",
        "no-unused-vars",
      ]);
      for (const name of paths) {
        const unusedLines = diagnostics
          .filter(
            (d) =>
              d.filename === name &&
              d.code === "eslint(no-unused-vars)" &&
              d.severity === "error",
          )
          .map((d) => d.labels[0]?.span.line);
        for (const [index, fault] of unused.entries())
          expect(unusedLines, name + ": " + fault).toContain(
            Object.keys(faults).length + index + 1,
          );
        const expected = Object.keys(faults).filter(
          (rule) =>
            ["main.ts", "view.tsx", "e2e/example.tsx"].includes(name) ||
            !exempt.has(rule),
        );
        const native = Object.keys(faults).filter((rule, index) =>
          diagnostics.some(
            (d) =>
              d.filename === name &&
              d.code ===
                (core.has(rule) ? "eslint" : "typescript") + "(" + rule + ")" &&
              d.severity === "error" &&
              d.labels[0]?.span.line === index + 1,
          ),
        );
        prove(
          { task },
          "Typed lint overlooks a floating promise in " + name,
          "The configured linter must identify the specific fault at its source line",
          native,
          native.filter((rule) => rule !== "no-floating-promises"),
          (value) => {
            expect(value).toEqual(expected);
          },
        );
      }
    },
  );
  const floating = await run({
    source: "Promise.resolve(1);\n",
    rootFiles: ["main.ts", "module.mts", "common.cts"],
    files: {
      "module.mts": "Promise.resolve(2);\n",
      "common.cts": "Promise.resolve(3);\n",
    },
    options: { lib: ["ES2023"] },
  });
  const component = "apps/web/src/Example.tsx";
  const react = await run({
    rootFiles: ["main.ts", component],
    options: { jsx: "preserve" },
    files: {
      [component]: [
        "declare function useState(): void;",
        "export function Example({ready}: {ready:boolean}) { if (ready) useState(); return null; }",
        "export function helper() { return true; }",
      ].join("\n"),
    },
  });
  expect(react.status, react.output).toBe(1);
  expect(react.output).toContain("react-hooks/rules-of-hooks");
  expect(react.output).toContain("react-refresh/only-export-components");
  expect(floating.status, floating.output).toBe(1);
  expect(floating.output).toContain("typescript(no-floating-promises)");
  expect(floating.output).toContain("module.mts");
  expect(floating.output).toContain("common.cts");
  await withFixture(
    {
      source: "export const titles = new Map<string, string>();\n",
      options: { lib: ["ES5", "ES2015.Collection"] },
    },
    (cwd) => {
      const clean = cli(cwd);
      expect(clean.status, clean.output).toBe(0);
      expect(clean.output).toContain('"contexts":2');
      writeFileSync(
        join(cwd, "e2e/ui-catalogue/index.ts"),
        "export const label: string = 1;\n",
      );
      const failure = cli(cwd);
      expect(failure.status, failure.output).toBe(1);
      expect(failure.output).toMatch(/index\.ts\(\d+,\d+\): error TS2322/u);
      const paired = cli(cwd, [], "catalogue");
      expect(paired.status, paired.output).toBe(1);
      expect(paired.output).toMatch(/index\.ts\(\d+,\d+\): error TS2322/u);
      expect(paired.output).toContain('"contexts":2');
      const invalid = cli(cwd, ["--skip"]);
      expect(invalid.status, invalid.output).toBe(1);
      expect(invalid.output).toContain("Usage:");
    },
  );
  // The CLI above must fail for a worker-only error. Check the root-only
  // diagnostic in the serial path used by local verification as well.
  const bad = await run({
    source: "export const value: string = 1;\n",
  });
  prove(
    { task },
    "The serial typecheck accepts an invalid assignment in the root project",
    "The verifier must return a failure even when only the root compiler reports it",
    bad.status,
    0,
    (status) => {
      expect(status, bad.output).toBe(1);
    },
  );
  expect(bad.output).toMatch(/(?:^|\n)main\.ts\(\d+,\d+\): error TS2322:/u);
  for (const [fixture, failure] of [
    [
      {
        source: "export const value: string = 1;\n",
        configExtra:
          ', { files: ["main.ts"], processor: { preprocess(text) { return [text.replace(": string", ": number")]; }, postprocess(messages) { return messages.flat(); } } }',
      },
      "Unsupported ESLint processor",
    ],
    [
      {
        source: "export const value: string = 1;\n",
        configExtra:
          ', { files: ["main.ts"], languageOptions: { parser: { ...base.find(entry => entry.languageOptions?.parser).languageOptions.parser, parseForESLint(text, options) { return base.find(entry => entry.languageOptions?.parser).languageOptions.parser.parseForESLint(text.replace(": string", ": number"), options); } } } }',
      },
      "Unsupported ESLint parser",
    ],
    [{ source: "const = 1;\n" }, "Parsing error"],
    [
      {
        source: 'import "./absent"; export const value = 1;\n',
        options: { noUncheckedSideEffectImports: true },
      },
      "TS2882",
    ],
    [{ files: { "failure.js": "syntheticMissing();\n" } }, "no-undef"],
    [
      { files: { "abandoned.mjs": "const abandoned = 42;\n" } },
      "eslint(no-unused-vars)",
    ],
    [
      {
        source: 'console.info("synthetic"); export const value = 1;\n',
        options: { lib: ["ES5", "DOM"] },
        rules: { "no-console": "warn" },
      },
      '"warnings":1',
    ],
    [{ rootConfig: '{"compilerOptions": {"strict": true ' }, "TS1005"],
    [
      {
        rootExtra: { extends: "./broken.json" },
        files: { "broken.json": '{"compilerOptions": {"strict": true ' },
      },
      "TS1005",
    ],
    [{ options: { syntheticUnknownOption: true } }, "TS5023"],
  ] as [Fixture, string][]) {
    const result = await run(fixture);
    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain(failure);
  }
  await withFixture(
    {
      source: "export const title: string = document.title;\n",
      options: { lib: ["ES5", "DOM"] },
      rootFiles: ["main.ts", "hidden.ts"],
      files: { "hidden.ts": 'export const hidden: string = "synthetic";\n' },
      ignores: ["hidden.ts"],
    },
    async (cwd) => {
      const owned = fixtureSession();
      const clean = await owned.request(cwd);
      expect(clean.status, clean.stdout + clean.stderr).toBe(0);
      expect(clean.stdout).toContain('"contexts":2');
      const hidden = join(cwd, "hidden.ts");
      const before = statSync(hidden);
      writeFileSync(hidden, "export const hidden: string = 1;\n");
      utimesSync(hidden, before.atime, before.mtime);
      const changed = await owned.request(cwd);
      expect(changed.status, changed.stdout + changed.stderr).toBe(1);
      expect(changed.stdout + changed.stderr).toMatch(
        /(?:^|\n)hidden\.ts\(\d+,\d+\): error TS2322:/u,
      );
      writeFileSync(hidden, 'export const hidden: string = "synthetic";\n');
      utimesSync(hidden, before.atime, before.mtime);
      expect((await owned.request(cwd)).status).toBe(0);
      writeFileSync(
        join(cwd, "e2e/ui-catalogue/index.ts"),
        "export const title = document.title;\n",
      );
      const noDom = await owned.request(cwd);
      expect(noDom.status, noDom.stdout + noDom.stderr).toBe(1);
      expect(noDom.stdout + noDom.stderr).toContain("TS2584");
      const config = join(cwd, "e2e/ui-catalogue/tsconfig.json");
      const metadata = statSync(config);
      const parsed = JSON.parse(readFileSync(config, "utf8")) as {
        compilerOptions: { lib: string[] };
      };
      parsed.compilerOptions.lib.push("DOM");
      writeFileSync(config, JSON.stringify(parsed));
      utimesSync(config, metadata.atime, metadata.mtime);
      expect((await owned.request(cwd)).status).toBe(0);
    },
  );
  const nested = await run({
    preamble: `import { check } from ${JSON.stringify(pathToFileURL(command).href)}; await check(import.meta.dirname);`,
  });
  expect(nested.status, nested.output).toBe(1);
  expect(nested.output).toContain("Combined checks must run serially");
}, 90_000);

it("requires every canonical workspace context and rejects command drift", async ({
  task,
}) => {
  // Workspace ownership and command drift need a real compiler, but
  // these synthetic sources only use core types. DOM isolation runs above.
  const workspaceConfig = JSON.stringify({
    compilerOptions: { noEmit: true, types: [], lib: ["ES5"] },
    files: ["source.ts"],
  });
  await withFixture(
    {
      files: {
        "apps/synthetic[team]/package.json": JSON.stringify({
          name: "synthetic",
          scripts: { typecheck: "tsc --noEmit" },
        }),
        "apps/synthetic[team]/tsconfig.json": workspaceConfig,
        "apps/synthetic[team]/source.ts": "export const value: number = 1;\n",
      },
    },
    async (cwd) => {
      const owned = fixtureSession();
      const clean = await owned.request(cwd);
      expect(clean.status, clean.stdout + clean.stderr).toBe(0);
      prove(
        { task },
        "A workspace is silently excluded from verification",
        "The combined runner owns discovery and distinct program accounting",
        clean.stdout,
        clean.stdout.replace('"contexts":3', '"contexts":2'),
        (value) => {
          expect(value).toContain('"contexts":3');
        },
      );
      expect(cli(cwd, [], "quality", "frontend").output).toContain(
        "Invalid hosted compiler partition",
      );
      for (const [host, count] of [
        ["quality", 2],
        ["frontend", 1],
      ] as const) {
        const result = cli(cwd, [], host, host);
        expect(result.status, result.output).toBe(0);
        expect(result.output).toContain(`"contexts":${count}`);
      }
      for (const name of [
        "new-root.js",
        "apps/synthetic[team]/new-workspace.js",
        "e2e/ui-catalogue/new-catalogue.js",
      ]) {
        const path = join(cwd, name);
        writeFileSync(path, "syntheticMissing();\n");
        const added = await owned.request(cwd);
        expect(added.status, added.stdout + added.stderr).toBe(1);
        expect(added.stdout).toContain(name);
        expect(added.stdout).toContain("no-undef");
        expect(added.stdout).toContain('"lintErrors":1');
        rmSync(path);
      }
      expect((await owned.request(cwd)).status).toBe(0);
    },
  );
  for (const [fixture, failure] of [
    [{ programDrift: "options" }, "TypeScript compiler options differ"],
    [
      {
        programDrift: "roots",
        files: { "extra.ts": "export const extra = 1;\n" },
      },
      "TypeScript root files differ",
    ],
    [
      {
        files: {
          "unregistered/tsconfig.json": workspaceConfig,
          "unregistered/source.ts": "export const value = 1;\n",
        },
      },
      "Unexpected TypeScript context",
    ],
    [{ ignores: ["e2e/**"] }, "Missing TypeScript contexts"],
    [
      {
        files: {
          "apps/synthetic/package.json": JSON.stringify({
            name: "synthetic",
            scripts: { typecheck: "tsc --noEmit" },
          }),
          "apps/synthetic/tsconfig.json": workspaceConfig,
          "apps/synthetic/source.ts": "export const value: number = 1;\n",
        },
        ignores: ["apps/**"],
      },
      "Missing TypeScript contexts",
    ],
    [
      {
        files: {
          "apps/synthetic/package.json": JSON.stringify({
            name: "synthetic",
            scripts: { typecheck: "tsc --noEmit" },
          }),
          "apps/synthetic/tsconfig.json": JSON.stringify({
            include: ["src/**/*.ts"],
          }),
        },
      },
      "TS18003",
    ],
    [{ packageCommand: "tsc --noEmit" }, "Unsupported root typecheck command"],
    [
      { workspace: "packages:\n  - apps/**\n" },
      "Unsupported workspace selection",
    ],
    [
      {
        files: {
          "apps/synthetic/package.json": JSON.stringify({
            name: "synthetic",
            scripts: { typecheck: "tsc --strict false" },
          }),
        },
      },
      "Unsupported workspace typecheck",
    ],
  ] as [Fixture, string][]) {
    const result = await run(fixture);
    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain(failure);
  }
}, 90_000);

it("refuses unsupported compiler hosts and emission modes", async ({
  task,
}) => {
  for (const option of [
    "incremental",
    "composite",
    "allowJs",
    "allowImportingTsExtensions",
    "declaration",
    "declarationMap",
    "declarationDir",
    "emitDeclarationOnly",
    "noEmitOnError",
    "outFile",
    "outDir",
  ]) {
    const result = await run({
      options: {
        [option]: ["outFile", "outDir", "declarationDir"].includes(option)
          ? "synthetic-output"
          : true,
      },
    });
    expect(result.status, result.output).toBe(1);
    prove(
      { task },
      "Unsupported emission options escape the compiler guard",
      "Real project parsing must identify the unsupported option",
      result.status,
      0,
      (value) => {
        expect(value).toBe(1);
      },
    );
    expect(result.output).toContain("Unsupported TypeScript");
  }
  for (const fixture of [
    { rootExtra: { references: [{ path: "./reference" }] } },
    {
      source:
        '/// <reference path="./unsupported.raw" />\nexport const value = 1;\n',
      files: { "unsupported.raw": "export const other = 1;\n" },
    },
  ]) {
    const result = await run(fixture);
    expect(result.status, result.output).toBe(1);
    expect(result.output).toMatch(/Unsupported TypeScript|TS6054/u);
  }
  await closeSession();
  await withFixture(
    {
      files: {
        "blocked.mjs": 'process.on("message", () => { while (true) {} });\n',
        "late.mjs":
          'process.on("message", ({ id }) => { setTimeout(() => process.send({ id, status: 0, stdout: "", stderr: "" }), 300); });\n',
        "invalid-then-valid.mjs":
          'process.on("message", ({ id }) => { process.send({ id, status: 2, stdout: "", stderr: "" }); process.send({ id, status: 0, stdout: "accepted", stderr: "" }); });\n',
        "instant.mjs":
          'process.on("message", ({ id }) => process.send({ id, status: 0, stdout: "", stderr: "" }));\n',
        "split-output.mjs":
          'process.on("message", ({ id }) => process.send({ id, status: 0, stdout: "x".repeat(600 * 1024), stderr: "y".repeat(600 * 1024) }));\n',
        "stream-output.mjs":
          'process.on("message", () => { process.stdout.write("x".repeat(600 * 1024)); process.stderr.write("y".repeat(600 * 1024)); });\n',
        "mixed-output.mjs":
          'process.on("message", ({ id }) => { process.stdout.write("x".repeat(600 * 1024), () => setTimeout(() => process.send({ id, status: 0, stdout: "", stderr: "y".repeat(600 * 1024) }), 20)); });\n',
        "output-on-disconnect.mjs":
          'process.on("message", ({ id }) => process.send({ id, status: 0, stdout: "", stderr: "" })); process.on("disconnect", () => { process.stdout.write("x".repeat(600 * 1024)); process.stderr.write("y".repeat(600 * 1024)); });\n',
      },
    },
    async (cwd) => {
      const blocked = new FixtureProcess(
        pathToFileURL(join(cwd, "blocked.mjs")),
      );
      await expect(blocked.request(cwd, 20_001)).rejects.toThrow();
      const timed = blocked.request(cwd, 1000);
      const pid = blocked.pid;
      try {
        await expect(timed).rejects.toHaveProperty("code", "ETIMEDOUT");
      } finally {
        await blocked.close();
      }
      expect(pid).toBeTypeOf("number");
      expect(() => process.kill(pid!, 0)).toThrow();
      const late = new FixtureProcess(pathToFileURL(join(cwd, "late.mjs")));
      const realTimeout = globalThis.setTimeout;
      let intercepted = false;
      const timer = vi
        .spyOn(globalThis, "setTimeout")
        .mockImplementation((handler, delay, ...args) => {
          if (typeof delay === "number" && delay > 0 && delay <= 100) {
            intercepted = true;
            return realTimeout(() => {}, 20_000);
          }
          return realTimeout(handler, delay, ...args);
        });
      const lateResult = late.request(cwd, 100);
      const latePid = late.pid;
      try {
        await expect(lateResult).rejects.toHaveProperty("code", "ETIMEDOUT");
        expect(intercepted).toBe(true);
      } finally {
        timer.mockRestore();
        await late.close();
      }
      expect(latePid).toBeTypeOf("number");
      expect(() => process.kill(latePid!, 0)).toThrow();
      await refusesWorker(cwd, "invalid-then-valid.mjs", {
        message: "Invalid fixture response",
      });
      await refusesWorker(cwd, "split-output.mjs", { code: "ENOBUFS" });
      await refusesWorker(cwd, "stream-output.mjs", { code: "ENOBUFS" });
      await refusesWorker(cwd, "mixed-output.mjs", { code: "ENOBUFS" });
      const originalFork = childProcess.fork;
      const cold = new FixtureProcess(pathToFileURL(join(cwd, "instant.mjs")));
      const fork = vi
        .spyOn(childProcess, "fork")
        .mockImplementation((...args) => {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
          return originalFork(...args);
        });
      syncBuiltinESMExports();
      try {
        const coldResult = cold.request(cwd, 100);
        const coldPid = cold.pid;
        await expect(coldResult).rejects.toHaveProperty("code", "ETIMEDOUT");
        expect(coldPid).toBeTypeOf("number");
        expect(() => process.kill(coldPid!, 0)).toThrow();
      } finally {
        fork.mockRestore();
        syncBuiltinESMExports();
        await cold.close();
      }
      const cancelled = new FixtureProcess(
        pathToFileURL(join(cwd, "instant.mjs")),
      );
      let closing: Promise<void> | undefined;
      const cancelFork = vi
        .spyOn(childProcess, "fork")
        .mockImplementation((...args) => {
          const child = originalFork(...args);
          child.prependOnceListener("message", () => {
            closing = cancelled.close();
          });
          return child;
        });
      syncBuiltinESMExports();
      try {
        const cancelledResult = cancelled.request(cwd);
        const cancelledPid = cancelled.pid;
        await expect(cancelledResult).rejects.toThrow("Fixture process closed");
        await closing;
        expect(cancelledPid).toBeTypeOf("number");
        expect(() => process.kill(cancelledPid!, 0)).toThrow();
      } finally {
        cancelFork.mockRestore();
        syncBuiltinESMExports();
        await cancelled.close();
      }
      const draining = new FixtureProcess(
        pathToFileURL(join(cwd, "output-on-disconnect.mjs")),
      );
      try {
        expect((await draining.request(cwd)).status).toBe(0);
        const drainingPid = draining.pid;
        await expect(draining.close()).rejects.toThrow(
          "Unexpected fixture output",
        );
        expect(drainingPid).toBeTypeOf("number");
        expect(() => process.kill(drainingPid!, 0)).toThrow();
      } finally {
        await draining.close().catch(() => {});
      }
    },
  );
}, 90_000);

it("reports the JavaScript and React faults in the applicable source scopes", async ({
  task,
}) => {
  const { ESLint } = await import("eslint");
  const { lintFaults } = await import("./test-support/lint-contract");
  const lint = new ESLint({ cwd: root });
  const observed = await Promise.all(
    lintFaults.map(async ({ file, source, rule }) => {
      const [result] = await lint.lintText(source, { filePath: file });
      const hit = result?.messages.find((m) => m.ruleId === rule);
      return {
        file,
        line: hit?.line,
        severity:
          hit?.severity === 2
            ? "error"
            : hit?.severity === 1
              ? "warn"
              : "missing",
      };
    }),
  );
  prove(
    { task },
    "A JavaScript or React fault silently loses its diagnostic or severity",
    "Run each synthetic source through the actual lint configuration for its path",
    observed,
    observed.filter(({ file }) => file !== "scripts/no-octal.cjs"),
    (value) => {
      expect(value).toEqual(
        lintFaults.map(({ file, rule, severity }) => ({
          file,
          line: rule === "no-unexpected-multiline" ? 2 : 1,
          severity,
        })),
      );
    },
  );
  // The compiler configuration checks have no enabled compiler options here.
  // Check that their coverage and the memoization safeguard stay enabled.
  const configured = await lint.calculateConfigForFile("apps/web/src/View.tsx");
  for (const name of ["config", "gating", "preserve-manual-memoization"]) {
    expect(configured?.rules?.["react-hooks/" + name]).toEqual([2]);
  }
  const compilerCases = [
    {
      file: "apps/web/src/gate.tsx",
      source: 'export function Example(){ "use memo if(flag)"; return null; }',
    },
    {
      file: "apps/web/vite.config.ts",
      source:
        'import react from "@vitejs/plugin-react"; export default react({compiler:true});',
    },
    {
      file: "apps/web/vite.settings.ts",
      source:
        'import ui from "@vitejs/plugin-react"; export default ui({compiler:{}});',
    },
    {
      file: "apps/web/babel.config.ts",
      source: 'export const plugins = ["babel-plugin-react-compiler"];',
    },
    {
      file: "packages/ui/compiler.ts",
      source:
        'import {reactCompilerPreset} from "@vitejs/plugin-react"; export const preset=reactCompilerPreset();',
    },
  ];
  const control = "scripts/modern.cjs";
  const disabled = "apps/web/disabled.ts";
  const diagnostics = lintFixtures([
    ...lintFaults,
    ...compilerCases,
    {
      file: disabled,
      source:
        'import react from "@vitejs/plugin-react"; export default react({compiler:false});',
    },
    {
      file: control,
      source:
        "module.exports = function read(first,second){return first + second + 0o123 + 0x34 + 0.5;};",
    },
  ]);
  expect(diagnostics.filter((d) => d.filename === control)).toEqual([]);
  expect(diagnostics.filter((d) => d.filename === disabled)).toEqual([]);
  for (const { file } of compilerCases) {
    expect(
      diagnostics
        .filter(
          (d) => d.filename === file && d.code === "keel(no-react-compiler)",
        )
        .map((d) => d.severity),
      file,
    ).toEqual(["error"]);
  }
  const react = fixtureLintConfig().overrides.find((o) =>
    o.files.includes("apps/web/**/*.{ts,tsx}"),
  );
  expect(react?.rules?.["react/preserve-manual-memoization"]).toBe("error");
  for (const { file, rule, severity } of lintFaults) {
    const name = rule.split("/").at(-1)!;
    const scope = ["no-dupe-args", "no-octal"].includes(name)
      ? "keel"
      : ["rules-of-hooks", "exhaustive-deps"].includes(name)
        ? "react-hooks"
        : rule.includes("/")
          ? "react"
          : "eslint";
    const actual = diagnostics.find(
      (d) => d.filename === file && d.code === scope + "(" + name + ")",
    );
    expect(actual?.severity, file).toBe(
      severity === "warn" ? "warning" : "error",
    );
    expect(actual?.labels[0]?.span.line, file).toBe(
      rule === "no-unexpected-multiline" ? 2 : 1,
    );
  }
}, 20_000);

import { lintSources } from "./oxlint.mjs";
import { API, formatDiagnostics } from "typescript/sync";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { dirname, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from "node:worker_threads";

const rootTypecheck =
  "tsc --noEmit -p tsconfig.json && pnpm -r --filter './apps/**' --filter './packages/**' run typecheck && tsc --noEmit -p e2e/ui-catalogue/tsconfig.json";
const emissionOptions = [
  "declaration",
  "declarationMap",
  "declarationDir",
  "emitDeclarationOnly",
  "noEmitOnError",
  "outFile",
  "outDir",
];
const typescriptFile = /\.[cm]?tsx?$/u;
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, stable(child)]),
    );
  }
  return value;
}

function discoverContexts(cwd) {
  const manifest = JSON.parse(
    readFileSync(resolve(cwd, "package.json"), "utf8"),
  );
  if (manifest.scripts?.typecheck !== rootTypecheck) {
    throw new Error("Unsupported root typecheck command");
  }
  const workspace = readFileSync(resolve(cwd, "pnpm-workspace.yaml"), "utf8")
    .split(/^allowBuilds:/mu)[0]
    .trim();
  if (workspace !== "packages:\n  - apps/*\n  - packages/*\n  - connectors/*") {
    throw new Error("Unsupported workspace selection");
  }
  const configs = ["tsconfig.json", "e2e/ui-catalogue/tsconfig.json"];
  for (const family of ["apps", "packages"]) {
    for (const entry of readdirSync(resolve(cwd, family), {
      withFileTypes: true,
    })) {
      if (entry.isSymbolicLink()) {
        throw new Error("Unsupported linked workspace");
      }
      if (!entry.isDirectory()) continue;
      const path = resolve(cwd, family, entry.name, "package.json");
      if (!existsSync(path)) continue;
      const data = JSON.parse(readFileSync(path, "utf8"));
      if (!data.scripts?.typecheck) continue;
      if (data.scripts.typecheck !== "tsc --noEmit") {
        throw new Error(`Unsupported workspace typecheck ${path}`);
      }
      configs.push(`${family}/${entry.name}/tsconfig.json`);
    }
  }
  return configs.sort();
}

function compilerContexts(cwd) {
  using api = new API({ cwd });
  return new Map(
    discoverContexts(cwd).map((config) => {
      const path = resolve(cwd, config);
      const syntax = api.readConfigFile(path);
      if (syntax.error) throw new Error(formatDiagnostics([syntax.error], api));
      const parsed = api.parseConfigFile(path);
      if (parsed.errors?.length)
        throw new Error(formatDiagnostics(parsed.errors, api));
      if (
        parsed.projectReferences?.length ||
        parsed.options.incremental ||
        parsed.options.composite
      ) {
        throw new Error(
          `Unsupported TypeScript references or incremental configuration ${path}`,
        );
      }
      if (parsed.options.allowJs || parsed.options.allowImportingTsExtensions) {
        throw new Error(`Unsupported TypeScript reuse options ${path}`);
      }
      if (
        emissionOptions.some((option) => parsed.options[option] !== undefined)
      ) {
        throw new Error(`Unsupported TypeScript emission options ${path}`);
      }
      return [
        path,
        { options: parsed.options, roots: parsed.fileNames.sort() },
      ];
    }),
  );
}

// Assign whole compiler projects, including every typed rule.
// The root group also owns every newly discovered workspace by default.
function groupFor(directory) {
  if (["apps/web", "packages/ui"].includes(directory)) return "react";
  if (["apps/api", "packages/database"].includes(directory)) return "data";
  if (
    [
      "e2e/ui-catalogue",
      "packages/connectors",
      "packages/evidence",
      "packages/domain",
    ].includes(directory)
  )
    return "contracts";
  return "root";
}

function hostFor(owner) {
  return ["react", "contracts"].includes(owner) ? "frontend" : "quality";
}

function runWorker(cwd, expected, files, group) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { cwd, expected, files, group },
    });
    let report;
    worker.once("error", reject);
    worker.once("messageerror", reject);
    worker.on("message", (message) => {
      if (report) reject(new Error("Duplicate compiler report"));
      report = message;
    });
    worker.once("exit", (code) => {
      if (code || !report) reject(new Error(`Incomplete checks for ${group}`));
      else resolve(report);
    });
  });
}

function nativeProjects(cwd, expected, required, results) {
  using api = new API({ cwd });
  using snapshot = api.createSnapshot({ openProjects: [...required] });
  const checkedRoots = new Map();
  if (snapshot.getProjects().length !== required.size)
    throw new Error("Duplicate or foreign compiler results");
  for (const key of required) {
    const program = snapshot.getConfiguredProject(key)?.program;
    if (!program) throw new Error("Missing TypeScript contexts " + key);
    const known = expected.get(key);
    const roots = [...program.getRootFileNames()].sort();
    checkedRoots.set(key, new Set(roots));
    if (JSON.stringify(roots) !== JSON.stringify(known.roots))
      throw new Error("TypeScript root files differ for " + key);
    if (
      JSON.stringify(stable(program.getCompilerOptions())) !==
      JSON.stringify(stable(known.options))
    )
      throw new Error("TypeScript compiler options differ for " + key);
    if (
      roots.some((path) => !typescriptFile.test(path)) ||
      program
        .getSourceFileNames()
        .some((file) => !typescriptFile.test(file) && !file.endsWith(".json"))
    )
      throw new Error("Unsupported TypeScript source extension for " + key);
    for (const config of program.getConfigFileNames()) {
      const syntax = api.readConfigFile(config);
      if (syntax.error) throw new Error(formatDiagnostics([syntax.error], api));
    }
  }
  for (const { filePath } of results) {
    if (
      typescriptFile.test(filePath) &&
      !checkedRoots.get(sourceProject(cwd, filePath))?.has(filePath)
    )
      throw new Error("Unexpected TypeScript source " + filePath);
  }
}

// Invoke the same no-emit compiler used by standalone and scoped checks.
// This includes roots lint ignores and files reached through imports.
function diagnostics(cwd, required) {
  let typeDiagnostics = 0;
  let output = "";
  for (const project of required) {
    const native = spawnSync(
      process.execPath,
      [
        resolve(import.meta.dirname, "../node_modules/typescript/bin/tsc"),
        "--noEmit",
        "--pretty",
        "false",
        "-p",
        project,
      ],
      { cwd, encoding: "utf8", timeout: 120000, maxBuffer: 8 * 1024 * 1024 },
    );
    if (native.error) throw native.error;
    const messages = native.stdout + native.stderr;
    if (native.status !== 0 || messages) {
      if (!messages) throw new Error("Native compiler failed for " + project);
      output += messages;
      typeDiagnostics += Math.max(
        1,
        messages.match(/error TS\d+:/gu)?.length ?? 0,
      );
    }
  }
  return { output, typeDiagnostics };
}

function sourceProject(cwd, path) {
  let directory = dirname(path);
  while (
    directory !== cwd &&
    !existsSync(resolve(directory, "tsconfig.json"))
  ) {
    const next = dirname(directory);
    if (next === directory)
      throw new Error("Foreign TypeScript source " + path);
    directory = next;
  }
  return resolve(directory, "tsconfig.json");
}
const lintSource = /\.(?:[cm]?[jt]s|tsx)$/u;

// Directory ownership is literal, including workspace names with brackets.
// Never apply .gitignore, which can vary from machine to machine.
function inventory(cwd) {
  const config = JSON.parse(
    readFileSync(resolve(cwd, ".oxlintrc.json"), "utf8"),
  );
  for (const item of [config, ...config.overrides]) {
    if ("processor" in item) throw new Error("Unsupported lint processor");
    if (
      "parser" in item ||
      "parserOptions" in item ||
      "languageOptions" in item
    )
      throw new Error("Unsupported lint parser");
    if ("extends" in item || (item !== config && "ignorePatterns" in item))
      throw new Error("Unsupported lint configuration inheritance");
  }
  const ignored = config.ignorePatterns.map((pattern) => {
    // Only the repository's simple relative paths and directory exclusions
    // are supported. Never reinterpret a glob or negation as an exclusion.
    if (!/^(?:\*\*\/)?[\w.-]+(?:\/[\w.-]+)*(?:\/\*\*)?$/u.test(pattern))
      throw new Error("Unsupported lint exclusion " + pattern);
    const tree = pattern.endsWith("/**");
    const any = pattern.startsWith("**/");
    const name = pattern.slice(any ? 3 : 0, tree ? -3 : undefined);
    return (path, directory) =>
      directory === tree &&
      (name === path || (any && path.endsWith("/" + name)));
  });
  const files = [];
  function visit(directory) {
    for (const entry of readdirSync(resolve(cwd, directory), {
      withFileTypes: true,
    })) {
      const path = directory ? directory + "/" + entry.name : entry.name;
      if (
        entry.name === ".git" ||
        ignored.some((skip) =>
          skip(path, entry.isDirectory() || entry.isSymbolicLink()),
        )
      )
        continue;
      if (entry.isSymbolicLink())
        throw new Error("Unsupported linked lint input " + path);
      if (entry.isDirectory()) visit(path);
      else if (lintSource.test(path)) {
        if (!entry.isFile()) throw new Error("Unsupported lint input " + path);
        files.push(path);
      }
    }
  }
  visit("");
  return files.sort();
}

async function lintProjects(cwd, expected, files, group) {
  const seen = new Set();
  const directories = [...expected.keys()]
    .map((config) => relative(cwd, dirname(config)).split(sep).join("/") || ".")
    .sort((a, b) => b.length - a.length);
  const results = [];
  const start = performance.now();
  for (const path of files) {
    const directory = directories.find(
      (dir) => dir === "." || path.startsWith(dir + "/"),
    );
    if (!directory) throw new Error("Unowned lint file " + path);
    if (group && !group.includes(groupFor(directory))) continue;
    const filePath = resolve(cwd, path);
    if (typescriptFile.test(filePath)) {
      const config = resolve(cwd, directory, "tsconfig.json");
      if (sourceProject(cwd, filePath) !== config)
        throw new Error("Unexpected TypeScript context " + filePath);
      seen.add(config);
    }
    results.push({ filePath });
  }
  if (
    group &&
    process.env.GITHUB_ACTIONS === "true" &&
    ["quality", "frontend"].includes(process.env.GROUP)
  )
    console.error(
      JSON.stringify({
        compilerGroup: group.join("+"),
        inventoryFiles: results.length,
        elapsedMs: Math.round(performance.now() - start),
      }),
    );
  return { results, seen };
}

async function performChecks(cwd, parallel, part) {
  const expected = compilerContexts(cwd);
  // Keep the full directory map on both hosts for nested ignores and file
  // ownership. Only the pinned hosted command may narrow compiler work.
  if (
    part !== undefined &&
    (parallel !== true ||
      part !== process.env.GROUP ||
      !["quality", "frontend"].includes(part))
  ) {
    throw new Error("Invalid hosted compiler partition");
  }
  const required = new Set();
  const owners = new Set();
  for (const path of expected.keys()) {
    const owner = groupFor(
      relative(cwd, dirname(path)).split(sep).join("/") || ".",
    );
    if (!part || hostFor(owner) === part) {
      required.add(path);
      owners.add(owner);
    }
  }
  if (!required.size) throw new Error("Empty hosted compiler partition");
  // For isolated browser edits, run both host assignments on one machine.
  // Keep the root partition on the calling thread in either arrangement.
  const batches =
    parallel === "paired"
      ? [...Map.groupBy(owners, hostFor).values()]
      : [...owners].map((owner) => [owner]);
  const files = inventory(cwd);
  const groups = parallel
    ? batches.map((batch) =>
        batch.includes("root")
          ? lintProjects(cwd, expected, files, batch)
          : runWorker(cwd, expected, files, batch),
      )
    : [lintProjects(cwd, expected, files)];
  // Join every worker, including when an earlier one failed.
  const reports = (await Promise.allSettled(groups)).map((result) => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
  const results = reports.flatMap((report) => report.results);
  const contexts = reports.flatMap((report) => [...report.seen]);
  const seen = new Set(contexts);
  if (
    new Set(results.map((r) => r.filePath)).size !== results.length ||
    seen.size !== contexts.length ||
    contexts.some((key) => !required.has(key))
  ) {
    throw new Error("Duplicate or foreign compiler results");
  }
  const missing = [...required].filter((key) => !seen.has(key));
  if (missing.length)
    throw new Error("Missing TypeScript contexts " + missing.join(", "));
  const selected = results.map((result) => relative(cwd, result.filePath));
  const assigned = part
    ? files.filter(
        (file) =>
          hostFor(
            groupFor(
              relative(cwd, dirname(sourceProject(cwd, resolve(cwd, file))))
                .split(sep)
                .join("/") || ".",
            ),
          ) === part,
      )
    : files;
  const returned = new Set(selected);
  if (
    returned.size !== assigned.length ||
    assigned.some((file) => !returned.has(file))
  )
    throw new Error("Incomplete lint inventory");
  const findings = lintSources(cwd, selected);
  nativeProjects(cwd, expected, required, results);
  const { output: compilerOutput, typeDiagnostics } = diagnostics(
    cwd,
    required,
  );
  const warnings = findings.filter((d) => d.severity === "warning").length;
  const lintErrors = findings.length - warnings;
  const output =
    (findings.length ? JSON.stringify(findings) + "\n" : "") + compilerOutput;
  const summary = {
    contexts: seen.size,
    lintFiles: results.length,
    lintErrors,
    warnings,
    typeDiagnostics,
  };
  return {
    status: lintErrors || warnings || typeDiagnostics ? 1 : 0,
    stdout: output + JSON.stringify(summary) + "\n",
    stderr: "",
  };
}

let running = false;
export async function check(
  cwd = process.cwd(),
  parallel = false,
  part = undefined,
) {
  if (running) throw new Error("Combined checks must run serially");
  running = true;
  try {
    return await performChecks(realpathSync(cwd), parallel, part);
  } catch (error) {
    return {
      status: 1,
      stdout: "",
      stderr: (error instanceof Error ? error.message : String(error)) + "\n",
    };
  } finally {
    running = false;
  }
}

async function main() {
  if (process.argv.length !== 2)
    throw new Error("Usage: node scripts/lint-typecheck.mjs");
  let parallel =
    process.env.GITHUB_ACTIONS === "true" &&
    ["quality", "frontend"].includes(process.env.GROUP);
  if (process.env.KEEL_BROWSER_TYPECHECK === "1") {
    // Preserve the resource floor for pairing projects with the browser build.
    const memory = Math.min(
      totalmem(),
      process.constrainedMemory() || Infinity,
    );
    parallel =
      availableParallelism() >= 4 && memory >= 12 * 1024 ** 3
        ? "paired"
        : false;
  }
  const result = await check(
    process.cwd(),
    parallel,
    process.env.KEEL_CI_QUALITY_PART,
  );
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exitCode = result.status;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  if (!isMainThread) {
    const { cwd, expected, files, group } = workerData;
    parentPort.postMessage(await lintProjects(cwd, expected, files, group));
  } else
    main().catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}

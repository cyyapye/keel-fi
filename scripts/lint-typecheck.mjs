import { lintSources } from "./oxlint.mjs";
import { ESLint } from "eslint";
import { ts, tseslint, parser } from "../packages/config/legacy-lint.mjs";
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
const diagnosticHost = {
  getCurrentDirectory: ts.sys.getCurrentDirectory,
  getNewLine: () => ts.sys.newLine,
  getCanonicalFileName: (file) =>
    ts.sys.useCaseSensitiveFileNames ? file : file.toLowerCase(),
};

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
  return new Map(
    discoverContexts(cwd).map((config) => {
      const path = resolve(cwd, config);
      const syntax = ts.readConfigFile(path, ts.sys.readFile);
      if (syntax.error) {
        throw new Error(ts.formatDiagnostics([syntax.error], diagnosticHost));
      }
      const parsed = ts.getParsedCommandLineOfConfigFile(
        path,
        { noEmit: true },
        {
          ...ts.sys,
          onUnRecoverableConfigFileDiagnostic(diagnostic) {
            throw new Error(ts.formatDiagnostics([diagnostic], diagnosticHost));
          },
        },
      );
      if (!parsed) throw new Error(`Missing TypeScript configuration ${path}`);
      if (parsed.errors.length) {
        throw new Error(ts.formatDiagnostics(parsed.errors, diagnosticHost));
      }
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

// Assign whole compiler projects, including every typed rule. The React
// checks alone occupy about as much time as several smaller projects.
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

function runWorker(cwd, expected, group) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { cwd, expected, group },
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

async function lintProjects(cwd, expected, group) {
  const seen = new Set();
  const programs = new WeakSet();
  const diagnosticOutput = [];
  let typeDiagnostics = 0;
  const collector = {
    meta: { schema: [] },
    create(context) {
      return {
        Program() {
          const program = context.sourceCode.parserServices?.program;
          if (!program) return;
          if (context.languageOptions.parser !== tseslint.parser) {
            throw new Error("Unsupported ESLint parser in combined typecheck");
          }
          if (programs.has(program)) return;
          programs.add(program);
          const options = program.getCompilerOptions();
          const key = options.configFilePath;
          const known = expected.get(key);
          if (!known) throw new Error(`Unexpected TypeScript context ${key}`);
          if (
            JSON.stringify(program.getRootFileNames().slice().sort()) !==
            JSON.stringify(known.roots)
          ) {
            throw new Error(`TypeScript root files differ for ${key}`);
          }
          if (
            program
              .getRootFileNames()
              .some((path) => !typescriptFile.test(path)) ||
            program
              .getSourceFiles()
              .some(
                (file) =>
                  !typescriptFile.test(file.fileName) &&
                  !file.fileName.endsWith(".json"),
              )
          ) {
            throw new Error(
              `Unsupported TypeScript source extension for ${key}`,
            );
          }
          const actual = { ...options, noEmit: true };
          if (actual.allowNonTsExtensions !== true) {
            throw new Error(
              `Unexpected TypeScript parser adapter options ${key}`,
            );
          }
          delete actual.allowNonTsExtensions;
          if (
            JSON.stringify(stable(actual)) !==
            JSON.stringify(stable(known.options))
          ) {
            throw new Error(`TypeScript compiler options differ for ${key}`);
          }
          if (seen.has(key))
            throw new Error(`Replaced TypeScript program for ${key}`);
          seen.add(key);
          const diagnostics = ts.getPreEmitDiagnostics(program);
          typeDiagnostics += diagnostics.length;
          if (diagnostics.length) {
            diagnosticOutput.push(
              ts.formatDiagnostics(diagnostics, {
                ...diagnosticHost,
                getCurrentDirectory: () => cwd,
              }),
            );
          }
        },
      };
    },
  };
  const directories = [...expected.keys()].map(
    (config) => relative(cwd, dirname(config)).split(sep).join("/") || ".",
  );
  const partitions = directories
    .map((directory) => ({
      directory,
      ignorePatterns: directories
        .filter(
          (other) =>
            other !== directory &&
            (directory === "." || other.startsWith(directory + "/")),
        )
        .map((other) => other.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&") + "/**"),
    }))
    .sort((left, right) =>
      left.directory === "."
        ? 1
        : right.directory === "."
          ? -1
          : left.directory.localeCompare(right.directory),
    );
  const ownership = [...partitions].sort(
    (left, right) => right.directory.length - left.directory.length,
  );
  const results = [];
  const seenFiles = new Set();
  for (const partition of partitions) {
    if (group && !group.includes(groupFor(partition.directory))) continue;
    const start = performance.now();
    const eslint = new ESLint({
      cwd,
      ignorePatterns: partition.ignorePatterns,
      errorOnUnmatchedPattern: false,
      overrideConfig: [
        {
          files: ["**/*.{ts,tsx}"],
          plugins: { "keel-types": { rules: { diagnostics: collector } } },
          rules: { "keel-types/diagnostics": "error" },
        },
      ],
    });
    try {
      const batch = await eslint.lintFiles([partition.directory]);
      for (const result of batch) {
        const path = relative(cwd, result.filePath).split(sep).join("/");
        const owner = ownership.find(
          ({ directory }) =>
            directory === "." || path.startsWith(directory + "/"),
        );
        if (owner !== partition || seenFiles.has(path)) {
          throw new Error(`Duplicate or foreign lint file ${path}`);
        }
        seenFiles.add(path);
      }
      const configurations = await Promise.all(
        batch.map((result) => eslint.calculateConfigForFile(result.filePath)),
      );
      if (configurations.some((configuration) => configuration?.processor)) {
        throw new Error("Unsupported ESLint processor in combined typecheck");
      }
      // ESLint result getters retain its instance and last typed Program.
      results.push(
        ...batch.map((result) => Object.fromEntries(Object.entries(result))),
      );
    } finally {
      // A worker owns one checkout for its lifetime. Reuse its project
      // service across partitions. Serial checks release each program.
      if (!group) parser.clearCaches();
      else if (
        process.env.GITHUB_ACTIONS === "true" &&
        ["quality", "frontend"].includes(process.env.GROUP)
      )
        console.error(
          JSON.stringify({
            compilerGroup: group.join("+"),
            project: partition.directory,
            elapsedMs: Math.round(performance.now() - start),
          }),
        );
    }
  }
  return { results, seen, diagnosticOutput, typeDiagnostics };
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
  const groups = parallel
    ? batches.map((batch) =>
        batch.includes("root")
          ? lintProjects(cwd, expected, batch)
          : runWorker(cwd, expected, batch),
      )
    : [lintProjects(cwd, expected)];
  // Finish the local parser work before releasing the shared cache guard,
  // even when a worker fails first.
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
  const diagnosticOutput = reports.flatMap((report) => report.diagnosticOutput);
  const typeDiagnostics = reports.reduce(
    (sum, report) => sum + report.typeDiagnostics,
    0,
  );
  const formatter = await new ESLint({ cwd }).loadFormatter("stylish");
  const lintOutput = formatter.format(results);
  let output = lintOutput;
  const missing = [...required].filter((key) => !seen.has(key));
  if (missing.length) {
    return {
      status: 1,
      stdout: output,
      stderr: `Missing TypeScript contexts ${missing.join(", ")}\n`,
    };
  }
  output += diagnosticOutput.join("");
  const lintErrors = results.reduce(
    (total, result) => total + result.errorCount,
    0,
  );
  const warnings = results.reduce(
    (total, result) => total + result.warningCount,
    0,
  );
  if (!lintErrors && !warnings && !typeDiagnostics)
    lintSources(
      cwd,
      results.map((result) => relative(cwd, result.filePath)),
    );
  // Run the native CLI against every selected project, including files
  // ignored by lint. Keep the legacy parser comparison during the transition.
  if (!lintErrors && !warnings && !typeDiagnostics) {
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
      if (native.status !== 0 || native.stderr || native.stdout)
        throw new Error(
          native.stdout + native.stderr ||
            "Native compiler failed for " + project,
        );
    }
  }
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

if (
  parser.parseForESLint !== tseslint.parser.parseForESLint ||
  typeof parser.clearCaches !== "function"
)
  throw new Error("Parser reset API differs");
let running = false;
export async function check(
  cwd = process.cwd(),
  parallel = false,
  part = undefined,
) {
  if (running) throw new Error("Combined checks must run serially");
  running = true;
  try {
    parser.clearCaches();
    return await performChecks(realpathSync(cwd), parallel, part);
  } catch (error) {
    return {
      status: 1,
      stdout: "",
      stderr: (error instanceof Error ? error.message : String(error)) + "\n",
    };
  } finally {
    try {
      parser.clearCaches();
    } finally {
      running = false;
    }
  }
}

async function main() {
  if (process.argv.length !== 2)
    throw new Error("Usage: node scripts/lint-typecheck.mjs");
  let parallel =
    process.env.GITHUB_ACTIONS === "true" &&
    ["quality", "frontend"].includes(process.env.GROUP);
  if (process.env.KEEL_BROWSER_TYPECHECK === "1") {
    // Two parsers peak near 6 GiB before Vite and other system work.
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
    const { cwd, expected, group } = workerData;
    parentPort.postMessage(await lintProjects(cwd, expected, group));
  } else
    main().catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { DEV_HOST, isolatedWorkerRegistry, resolveDevPorts } from "./dev-ports";
import {
  parseLocalSeedScenario,
  prepareLocalSeedScenario,
} from "./local-seed-scenarios";

const { apiPort, rootDir, webPort } = resolveDevPorts();

async function assertPortAvailable(name: string, port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const server = createServer();

    server.once("error", () => {
      reject(
        new Error(
          `${name} port ${port} is unavailable. Set KEEL_WEB_PORT and KEEL_API_PORT to a free pair.`,
        ),
      );
    });
    server.once("listening", () => {
      server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
    server.listen(port, DEV_HOST);
  });
}

await Promise.all([
  assertPortAvailable("Web", webPort),
  assertPortAvailable("API", apiPort),
]);

const requestedPersistTo = process.env.KEEL_LOCAL_PERSIST_TO;
const acceptancePersistRoot = path.resolve(rootDir, ".keel-local/acceptance");
const e2ePersistRoot = path.resolve(rootDir, ".keel-local/e2e");
const isAcceptanceProfile =
  requestedPersistTo !== undefined &&
  path.resolve(rootDir, requestedPersistTo) === acceptancePersistRoot;
const isE2eProfile =
  process.env.KEEL_E2E_ISOLATED === "1" &&
  requestedPersistTo !== undefined &&
  path.resolve(rootDir, requestedPersistTo) === e2ePersistRoot;
if (requestedPersistTo !== undefined && !isAcceptanceProfile && !isE2eProfile) {
  throw new Error(
    "KEEL_LOCAL_PERSIST_TO may only select a disposable Keel runtime profile.",
  );
}
if (
  (isAcceptanceProfile || isE2eProfile) &&
  !existsSync(isAcceptanceProfile ? acceptancePersistRoot : e2ePersistRoot)
) {
  throw new Error(
    isAcceptanceProfile
      ? "The local acceptance profile is missing. Run make local-acceptance-apply first."
      : "The isolated browser-test profile is missing. Run make db-reset-e2e first.",
  );
}

const localScenario =
  isAcceptanceProfile || isE2eProfile
    ? null
    : parseLocalSeedScenario(process.env.KEEL_LOCAL_SCENARIO);
const selectedPersistRoot = isAcceptanceProfile
  ? acceptancePersistRoot
  : isE2eProfile
    ? e2ePersistRoot
    : prepareLocalSeedScenario({
        rootDir,
        scenario: localScenario ?? "default",
      });
const dataProfileLabel = isAcceptanceProfile
  ? "acceptance"
  : isE2eProfile
    ? "browser-test"
    : localScenario;

console.log("Starting Keel local services:");
console.log(`  Web: http://${DEV_HOST}:${webPort}`);
console.log(`  API: http://${DEV_HOST}:${apiPort}/api/alpha`);
console.log(`  Data: ${dataProfileLabel}`);
console.log("Use Ctrl+C to stop both services.");

const safeProcessEnvironment = { ...process.env };
delete safeProcessEnvironment.KEEL_LOCAL_ACCEPTANCE_PROFILE_JSON;
delete safeProcessEnvironment.KEEL_LOCAL_ACCEPTANCE_PROFILE_STDIN;
const environment = {
  ...safeProcessEnvironment,
  KEEL_API_ORIGIN: `http://${DEV_HOST}:${apiPort}`,
  KEEL_API_PORT: String(apiPort),
  KEEL_WEB_PORT: String(webPort),
  WRANGLER_LOG_PATH:
    process.env.WRANGLER_LOG_PATH ??
    path.join(selectedPersistRoot, "logs", "wrangler.log"),
};
const childEnvironment = {
  ...environment,
  ...(isAcceptanceProfile
    ? {
        KEEL_ACCEPTANCE_PROFILE: "real-company",
        VITE_KEEL_ACCEPTANCE_PROFILE: "real-company",
        WRANGLER_LOG_PATH: path.join(
          acceptancePersistRoot,
          "logs",
          "wrangler.log",
        ),
      }
    : isE2eProfile
      ? {
          WRANGLER_LOG_PATH: path.join(e2ePersistRoot, "logs", "wrangler.log"),
          ...isolatedWorkerRegistry(e2ePersistRoot),
        }
      : {}),
};
const children = new Map<ChildProcess, string>();

function start(name: string, args: readonly string[]): ChildProcess {
  const child = spawn("pnpm", args, {
    cwd: rootDir,
    env: childEnvironment,
    stdio: "inherit",
  });
  children.set(child, name);
  return child;
}

function terminateChild(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  child.kill(signal);
}

let stopping = false;

function stopAll(signal: NodeJS.Signals): void {
  if (stopping) {
    return;
  }

  stopping = true;
  for (const child of children.keys()) {
    terminateChild(child, signal);
  }

  setTimeout(() => {
    for (const child of children.keys()) {
      terminateChild(child, "SIGKILL");
    }
  }, 5_000).unref();
}

start("API", [
  "--filter",
  "@keel/api",
  "exec",
  "wrangler",
  "dev",
  ...(isE2eProfile
    ? [
        "../../e2e/public-source-fixture-worker.ts",
        "--config",
        "wrangler.jsonc",
      ]
    : []),
  "--env",
  "local",
  "--port",
  String(apiPort),
  "--persist-to",
  selectedPersistRoot,
]);
start("Web", [
  "--filter",
  "@keel/web",
  "exec",
  "vite",
  "--host",
  DEV_HOST,
  "--port",
  String(webPort),
  "--strictPort",
]);

for (const [child, name] of children) {
  child.once("error", (error) => {
    console.error(`${name} failed to start: ${error.message}`);
    process.exitCode = 1;
    stopAll("SIGTERM");
  });
  child.once("exit", (code, signal) => {
    if (stopping) {
      return;
    }

    if (code === 0 || signal === "SIGINT" || signal === "SIGTERM") {
      console.log(`${name} stopped; stopping the remaining local service.`);
      process.exitCode = 0;
      stopAll("SIGTERM");
      return;
    }

    console.error(
      `${name} stopped unexpectedly (${signal ?? `exit ${code ?? 1}`}).`,
    );
    process.exitCode = code && code > 0 ? code : 1;
    stopAll("SIGTERM");
  });
}

process.once("SIGINT", () => {
  process.exitCode = 130;
  stopAll("SIGINT");
});
process.once("SIGTERM", () => {
  process.exitCode = 143;
  stopAll("SIGTERM");
});

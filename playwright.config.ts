import { defineConfig, devices } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { BROWSER_TEST_VITE_READINESS_PATH } from "./scripts/browser-test-readiness";
import {
  BROWSER_TEST_EXECUTION,
  browserTestDirectory,
  resolveBrowserTestLane,
  resolveScreenshotMode,
} from "./scripts/browser-test-lanes";
import { resolveDevPorts } from "./scripts/dev-ports";

const screenshotMode = resolveScreenshotMode({
  mode: process.env.KEEL_SCREENSHOT_MODE,
  ci: Boolean(process.env.CI),
  platform: process.platform,
  architecture: process.arch,
  args: process.argv,
});
process.stderr.write(
  `Keel screenshots: ${screenshotMode}${screenshotMode === "functional" ? " (pixel comparisons disabled)" : " (Linux x64)"}\n`,
);

const repositoryRoot = fileURLToPath(new URL(".", import.meta.url));
const browserLane = resolveBrowserTestLane({
  e2eDirectory: browserTestDirectory(repositoryRoot),
  lane: process.env.KEEL_BROWSER_LANE,
});
const testServerEnvironment = {
  KEEL_E2E_ISOLATED: "1",
  KEEL_LOCAL_SCENARIO: "default",
  ...(browserLane.lane === "all" && {
    KEEL_LOCAL_PERSIST_TO: fileURLToPath(
      new URL("./.keel-local/e2e", import.meta.url),
    ),
  }),
};
const localPorts = resolveDevPorts({
  env: { ...process.env, ...testServerEnvironment },
});
const webPort =
  browserLane.lane === "all"
    ? localPorts.webPort
    : BROWSER_TEST_EXECUTION[browserLane.lane].webPort;
const baseURL = webPort === null ? undefined : `http://127.0.0.1:${webPort}`;
const readinessURL =
  browserLane.lane === "all"
    ? `${baseURL}/api/alpha`
    : browserLane.frontend === "development"
      ? `${baseURL}${BROWSER_TEST_VITE_READINESS_PATH}`
      : browserLane.server === "stateful"
        ? `${baseURL}/api/holdings-page`
        : baseURL;

export default defineConfig({
  testDir: "./e2e",
  testMatch: browserLane.files,
  fullyParallel: true,
  workers: browserLane.workers,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  ignoreSnapshots: screenshotMode === "functional",
  metadata: { screenshotMode },
  snapshotPathTemplate:
    "{testDir}/{testFilePath}-snapshots/{arg}-{projectName}-{platform}{ext}",
  use: {
    ...(baseURL && { baseURL }),
    screenshot: "only-on-failure",
    serviceWorkers: browserLane.server === "mocked" ? "block" : "allow",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      grepInvert: /@mobile-only\b/u,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "mobile-chromium",
      grepInvert: /@desktop-only\b/u,
      use: { ...devices["Pixel 7"] },
    },
  ],
  ...(readinessURL && {
    webServer: {
      // Developer profiles can read a live provider key from the OS keychain.
      env: testServerEnvironment,
      command:
        browserLane.lane === "all"
          ? "pnpm dev"
          : "node --import tsx scripts/browser-test-server.ts",
      reuseExistingServer: false,
      timeout: 120_000,
      // Development lanes finish Vite's module graph before Playwright starts a
      // browser. Every stateful lane also waits for its synthetic API projection
      // through the same web proxy the browser consumes.
      url: readinessURL,
    },
  }),
});

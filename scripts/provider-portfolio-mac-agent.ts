import {
  TokenfolioHistorySchema,
  type TokenfolioHistory,
} from "../packages/domain/src/investment-details";
import { localScannerForProviderOperation } from "./pdf-scanner-auto";
import { spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  MAX_PROVIDER_HOLDINGS_TEMPLATE_CSV_BYTES,
  MAX_PROVIDER_HOLDINGS_TEMPLATE_CSV_ROWS,
  PROVIDER_HOLDINGS_CAPTURE_CSV_PREAMBLES,
  providerHoldingsTemplateCsvHeaders,
} from "../packages/connectors/src/index";
import {
  MacAgentAuthorizationSchema,
  ProviderPortfolioAgentLeaseSchema,
  ProviderPortfolioAgentOverviewSchema,
  ProviderPortfolioAgentProviderSchema,
  ProviderPortfolioAgentRunRequestSchema,
  ProviderSessionRenewalLeaseSchema,
  ProviderSessionRenewalFailureSchema,
  ProviderSessionRenewalVerificationSchema,
  type ProviderSessionRenewalFailure,
  type ProviderSessionRenewalVerification,
  type MacAgentAuthorization,
  type ProviderPortfolioAgentErrorCode,
  type ProviderPortfolioAgentLease,
  type ProviderPortfolioAgentProvider,
} from "../packages/domain/src/index";
import { waitForKeelSession } from "./keel-session-check";
import {
  readProviderGoogleAccount,
  storeProviderGoogleAccount,
  verifiedProviderGoogleAccount,
} from "./provider-google-account";
import {
  createProviderGoogleRecovery,
  isSydecarGooglePopupRequest,
} from "./provider-google-recovery";
import { runProviderAgentPolling } from "./provider-agent-polling";
import {
  MacAgentAccessError,
  linuxAgentAuthorizationPath,
  linuxAgentSiblingAuthorizationDirectories,
  macAgentApi,
  readMacAgentAuthorization,
  storeMacAgentAuthorization,
} from "./mac-agent-auth";
import {
  macAgentInstanceId,
  retireMatchingLegacyLaunchAgent,
} from "./mac-agent-instance";
import {
  agentApplicationDirectory,
  agentLogDirectory,
  chromeExecutable,
  chromeProcessIdsForProfile,
  controlledChromeArguments,
  installSystemdAgentService,
  linuxSystemAgentLayout,
  removeStaleChromeProfileLocks,
  validateInteractiveSetupEnvironment,
  validateLinuxSystemdUser,
  waitForProfileChromeExit,
} from "./browser-agent-runtime";
import {
  leaseProviderBrowserSession,
  ProviderBrowserRuntimeError,
  rotateProviderAgentAuthorization,
  runProviderBrowserSession,
  validateProviderBrowserRuntime,
} from "./provider-browser-reconnect";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type ConnectOverCDPOptions,
  type Locator,
  type Page,
  type Request as BrowserRequest,
  type Response as BrowserResponse,
  type Route,
} from "@playwright/test";
import { z } from "zod";
import {
  AgreementRecheckError,
  createProviderAgreementCollector,
  type AgreementCollector,
} from "./provider-legal-document-capture";

const SETUP_SESSION_CHECK_TIMEOUT_MS = 30_000;
const DAILY_CHECK_INTERVAL_SECONDS = 24 * 60 * 60;
// D1 owns the daily/weekly schedule. The service must also notice an explicit
// queued update promptly, without a restart or an extra daily provider scrape.
const POLL_INTERVAL_MS = 60_000;
const PAGE_TIMEOUT_MS = 45_000;
const SESSION_RENEWAL_REQUEST_LIMIT = 150;

type Command = "once" | "run" | "serve" | "setup";

type ProviderConfig = {
  label: string;
  origin: string;
  portfolioUrl: string;
  profileName: string;
};

const PROVIDERS: Record<ProviderPortfolioAgentProvider, ProviderConfig> = {
  tokenfolio: {
    label: "Tokenfolio",
    origin: "https://app.tokenfolio.co",
    portfolioUrl: "https://app.tokenfolio.co/portfolio?tab=active",
    profileName: "Tokenfolio Agent",
  },
  sydecar: {
    label: "Sydecar",
    origin: "https://app.sydecar.io",
    portfolioUrl: "https://app.sydecar.io/investments",
    profileName: "Sydecar Agent",
  },
};

class AgentFailure extends Error {
  public constructor(public readonly code: ProviderPortfolioAgentErrorCode) {
    super(code);
    this.name = "AgentFailure";
  }
}

class SessionRenewalFailure extends AgentFailure {
  public constructor(public readonly failure: ProviderSessionRenewalFailure) {
    super(failure.errorCode);
  }
}

const CliOptionsSchema = z
  .object({
    command: z.enum(["once", "run", "serve", "setup"]),
    provider: ProviderPortfolioAgentProviderSchema,
    keelOrigin: z
      .url()
      .transform((value) => new URL(value))
      .refine(
        (url) =>
          ["http:", "https:"].includes(url.protocol) &&
          url.username === "" &&
          url.password === "" &&
          url.pathname === "/" &&
          url.search === "" &&
          url.hash === "",
        "Keel URL must be an HTTP(S) origin.",
      ),
  })
  .strict();

const TokenfolioDetailSchema = z
  .object({
    company: z.string().trim().min(1).max(1_000),
    entity: z.string().trim().min(1).max(1_000),
    committedOn: z.string().trim().min(1).max(100),
    committed: z.string().trim().min(1).max(100),
    currentValue: z.string().trim().min(1).max(100),
  })
  .strict();

const SydecarReportedDetailSchema = z
  .object({
    title: z.string().trim().min(1).max(1_000),
    commitment: z.string().trim().min(1).max(100),
    funded: z.string().trim().min(1).max(100),
    activities: z
      .array(
        z
          .object({
            label: z.string().trim().min(1).max(200),
            date: z.string().trim().min(1).max(100),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

const SydecarUndatedDetailSchema = z
  .object({
    title: z.string().trim().min(1).max(1_000),
    commitment: z.string().trim().min(1).max(100),
    funded: z.null(),
    activities: z.tuple([]),
  })
  .strict();

type CaptureRow = {
  investment: string;
  legalPosition: string;
  positionType: "SPV";
  heldThrough: string;
  status: "Live";
  investmentDate: string | null;
  asOfDate: string;
  investedMinor: bigint;
  committedMinor: bigint;
  currentValueMinor: bigint | null;
  realizedValueMinor: bigint;
  instrument: string;
  managementFeePpm: number | null;
  carryPpm: number | null;
  identityKey: string;
  providerInvestmentId: string;
  sharePrices?: {
    exitHistory?: TokenfolioHistory;
    shareBasis?: { key: string; unitsPerOriginal: number } | null;
    costMicros: number | null;
    markMicros: number | null;
    markDate: string | null;
    shareClass: string | null;
  };
};

function parseOptions(argv: readonly string[]) {
  const args = argv.filter((argument) => argument !== "--");
  const command = (args[0] ?? "setup") as Command;
  const providerIndex = args.indexOf("--provider");
  const provider =
    providerIndex < 0 ? undefined : args[providerIndex + 1]?.trim();
  const keelUrlIndex = args.indexOf("--keel-url");
  const keelOrigin =
    keelUrlIndex < 0 ? undefined : args[keelUrlIndex + 1]?.trim();
  if (provider === undefined || provider.length === 0) {
    throw new Error("Pass --provider tokenfolio or --provider sydecar.");
  }
  if (keelOrigin === undefined || keelOrigin.length === 0) {
    throw new Error("Pass --keel-url with the target Keel origin.");
  }
  return CliOptionsSchema.parse({ command, provider, keelOrigin });
}

function providerPaths(
  provider: ProviderPortfolioAgentProvider,
  keelOrigin: URL,
  platform: NodeJS.Platform = process.platform,
) {
  const config = PROVIDERS[provider];
  const legacyAppDirectory = agentApplicationDirectory(config.profileName, {
    platform,
  });
  const instanceId = macAgentInstanceId(keelOrigin);
  const appDirectory = path.join(legacyAppDirectory, "Instances", instanceId);
  const profileDirectory = path.join(appDirectory, "Chrome");
  const legacyLaunchAgentLabel = `com.keel.${provider}-agent`;
  const launchAgentLabel = `${legacyLaunchAgentLabel}.${instanceId}`;
  return {
    appDirectory,
    profileDirectory,
    devToolsActivePort: path.join(profileDirectory, "DevToolsActivePort"),
    instanceId,
    legacyLaunchAgentPath: path.join(
      os.homedir(),
      "Library",
      "LaunchAgents",
      `${legacyLaunchAgentLabel}.plist`,
    ),
    launchAgentLabel,
    launchAgentPath: path.join(
      os.homedir(),
      "Library",
      "LaunchAgents",
      `${launchAgentLabel}.plist`,
    ),
  };
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function fileExists(file: string): Promise<boolean> {
  return stat(file)
    .then(() => true)
    .catch(() => false);
}

async function activeDevToolsPort(
  provider: ProviderPortfolioAgentProvider,
  keelOrigin: URL,
): Promise<number | null> {
  try {
    const [line = ""] = (
      await readFile(
        providerPaths(provider, keelOrigin).devToolsActivePort,
        "utf8",
      )
    ).split(/\r?\n/u);
    if (!/^\d{1,5}$/u.test(line)) {
      return null;
    }
    const port = Number(line);
    if (port < 1 || port > 65_535) {
      return null;
    }
    const response = await fetch(
      `http://127.0.0.1:${port.toString()}/json/version`,
    );
    return response.ok ? port : null;
  } catch {
    return null;
  }
}

async function ensureChrome(
  provider: ProviderPortfolioAgentProvider,
  keelOrigin: URL,
): Promise<number> {
  const paths = providerPaths(provider, keelOrigin);
  await mkdir(paths.profileDirectory, { mode: 0o700, recursive: true });
  await chmod(paths.appDirectory, 0o700);
  await chmod(paths.profileDirectory, 0o700);
  const active = await activeDevToolsPort(provider, keelOrigin);
  if (active !== null) {
    return active;
  }
  const chromePath = await chromeExecutable();
  await stopProfileChrome(provider, keelOrigin, chromePath);
  await rm(paths.devToolsActivePort, { force: true });

  const chrome = spawn(
    chromePath,
    controlledChromeArguments(paths.profileDirectory),
    { detached: true, stdio: "ignore" },
  );
  chrome.unref();

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const port = await activeDevToolsPort(provider, keelOrigin);
    if (port !== null) {
      return port;
    }
    await sleep(250);
  }
  throw new Error("Keel could not start the dedicated Chrome profile.");
}

function manualSetupChromeArguments(
  provider: ProviderPortfolioAgentProvider,
  keelOrigin: URL,
): string[] {
  const paths = providerPaths(provider, keelOrigin);
  return [
    `--user-data-dir=${paths.profileDirectory}`,
    "--disable-background-mode",
    "--no-first-run",
    "--no-default-browser-check",
    "--new-window",
    PROVIDERS[provider].portfolioUrl,
    new URL("/holdings", keelOrigin).toString(),
  ];
}

function profileChromeProcessIds(
  profileDirectory: string,
  chromePath: string,
): number[] {
  const result = spawnSync("ps", ["-axo", "pid=,command="], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(
      result.stderr.trim() ||
        result.error?.message ||
        "Keel could not inspect the dedicated Chrome process.",
    );
  }
  return chromeProcessIdsForProfile(
    result.stdout,
    profileDirectory,
    chromePath,
  );
}

async function stopProfileChrome(
  provider: ProviderPortfolioAgentProvider,
  keelOrigin: URL,
  chromePath: string,
): Promise<void> {
  const paths = providerPaths(provider, keelOrigin);
  for (const pid of profileChromeProcessIds(
    paths.profileDirectory,
    chromePath,
  )) {
    try {
      process.kill(pid, "SIGTERM");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
        throw error;
      }
    }
  }

  const stopped = await waitForProfileChromeExit(
    () => profileChromeProcessIds(paths.profileDirectory, chromePath),
    sleep,
  );
  if (!stopped) {
    throw new Error(
      `Quit the dedicated ${PROVIDERS[provider].label} Chrome window, then rerun setup.`,
    );
  }
  await removeStaleChromeProfileLocks(paths.profileDirectory);
}

async function closeControlledChrome(
  provider: ProviderPortfolioAgentProvider,
  keelOrigin: URL,
  runtime = {
    activeDevToolsPort,
    chromeExecutable,
    connectOverCDP: (endpoint: string) =>
      chromium.connectOverCDP(endpoint, { noDefaults: true }),
    profileChromeProcessIds,
    waitForProfileChromeExit,
    removeStaleChromeProfileLocks,
    stopProfileChrome,
  },
): Promise<void> {
  const paths = providerPaths(provider, keelOrigin);
  const chromePath = await runtime.chromeExecutable();
  const remaining = () =>
    runtime.profileChromeProcessIds(paths.profileDirectory, chromePath);
  if (remaining().length === 0) {
    await runtime.removeStaleChromeProfileLocks(paths.profileDirectory);
    return;
  }
  const port = await runtime.activeDevToolsPort(provider, keelOrigin);
  let requested = false;
  if (port !== null) {
    const browser = await runtime
      .connectOverCDP(`http://127.0.0.1:${port.toString()}`)
      .catch(() => null);
    const session = await browser?.newBrowserCDPSession().catch(() => null);
    if (session !== null && session !== undefined) {
      requested = true;
      await session.send("Browser.close").catch(() => undefined);
    }
    await browser?.close().catch(() => undefined);
  }
  // Browser.close acknowledges the request before Chrome finishes flushing its
  // profile. Sending SIGTERM immediately can lose a newly rotated refresh token
  // even though the in-page verification already passed. Wait for normal exit;
  // forced termination is cleanup only and must not publish renewal success.
  if (
    !requested ||
    !(await runtime.waitForProfileChromeExit(remaining, sleep))
  ) {
    await runtime.stopProfileChrome(provider, keelOrigin, chromePath);
    throw new Error(
      "The provider browser could not finish saving its session.",
    );
  }
  await runtime.removeStaleChromeProfileLocks(paths.profileDirectory);
}

async function waitForProviderSignInConfirmation(
  provider: ProviderPortfolioAgentProvider,
): Promise<void> {
  const providerLabel = PROVIDERS[provider].label;
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      `${providerLabel} setup needs an interactive Terminal. Run the copied setup command directly in Terminal.`,
    );
  }
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    await terminal.question(
      "When both pages are ready, return to Terminal and press Enter. Keel will close the setup window and continue. ",
    );
  } finally {
    terminal.close();
  }
}

async function completeProviderSignIn(
  provider: ProviderPortfolioAgentProvider,
  keelOrigin: URL,
): Promise<void> {
  validateInteractiveSetupEnvironment();
  await closeControlledChrome(provider, keelOrigin);
  const paths = providerPaths(provider, keelOrigin);
  await mkdir(paths.profileDirectory, { mode: 0o700, recursive: true });
  await chmod(paths.appDirectory, 0o700);
  await chmod(paths.profileDirectory, 0o700);
  const chromePath = await chromeExecutable();

  console.info(
    `Sign in to ${PROVIDERS[provider].label} and Keel in the normal Chrome window. Keep it open while you sign in.`,
  );
  const chrome = spawn(
    chromePath,
    manualSetupChromeArguments(provider, keelOrigin),
    { stdio: "ignore" },
  );
  await new Promise<void>((resolve, reject) => {
    chrome.once("spawn", resolve);
    chrome.once("error", reject);
  });
  await waitForProviderSignInConfirmation(provider);
  await stopProfileChrome(provider, keelOrigin, chromePath);
}

type ConnectOverCDP = (
  endpointUrl: string,
  options?: ConnectOverCDPOptions,
) => Promise<Browser>;

async function connectContext(
  provider: ProviderPortfolioAgentProvider,
  keelOrigin: URL,
  getPort: (
    provider: ProviderPortfolioAgentProvider,
    keelOrigin: URL,
  ) => Promise<number> = ensureChrome,
  connectOverCDP: ConnectOverCDP = (endpointUrl, options) =>
    chromium.connectOverCDP(endpointUrl, options),
): Promise<BrowserContext> {
  const port = await getPort(provider, keelOrigin);
  const browser = await connectOverCDP(`http://127.0.0.1:${port.toString()}`, {
    noDefaults: true,
  });
  const context = browser.contexts()[0];
  if (context === undefined) {
    throw new Error("The dedicated Chrome profile is unavailable.");
  }
  return context;
}

async function withProviderBrowser<T>(
  provider: ProviderPortfolioAgentProvider,
  keelOrigin: URL,
  operation: (context: BrowserContext) => Promise<T>,
  runtime = { connectContext, closeControlledChrome },
): Promise<T> {
  let context: BrowserContext | null = null;
  let result: { ok: true; value: T } | { ok: false; error: unknown };
  try {
    context = await runtime.connectContext(provider, keelOrigin);
    const directory = providerPaths(provider, keelOrigin).appDirectory;
    googleRecoveryScopes.set(context, {
      directory,
      expectedHash: undefined,
    });
    result = { ok: true, value: await operation(context) };
  } catch (error) {
    result = { ok: false, error };
  }
  try {
    // Sydecar's open page eventually logs out an idle browser and clears its
    // saved sign-in. Close the owned browser after work; keep the same profile
    // for the next lease without extending or copying provider credentials.
    if (provider === "sydecar") {
      await runtime.closeControlledChrome(provider, keelOrigin);
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "provider_portfolio_browser_cleanup_failed",
        provider,
      }),
    );
    if (result.ok) result = { ok: false, error };
  } finally {
    if (context !== null) {
      await googleRecoveryScopes.get(context)?.recovery?.dispose(result.ok);
      googleRecoveryScopes.delete(context);
    }
    // CDP close only disconnects this client. Tokenfolio keeps its existing
    // browser lifetime; Sydecar requires the explicit owned-browser shutdown.
    await context
      ?.browser()
      ?.close()
      .catch(() => undefined);
  }
  if (!result.ok) throw result.error;
  return result.value;
}

function pageAtOrigin(context: BrowserContext, origin: string): Page | null {
  return (
    context.pages().find((page) => {
      try {
        return new URL(page.url()).origin === origin;
      } catch {
        return false;
      }
    }) ?? null
  );
}

const controlledPages = new WeakMap<
  BrowserContext,
  { pages: Set<Page>; creating: Promise<void> }
>();

async function newControlledPage(context: BrowserContext): Promise<Page> {
  let state = controlledPages.get(context);
  if (state === undefined) {
    state = { pages: new Set(), creating: Promise.resolve() };
    controlledPages.set(context, state);
    const owned = state;
    await context.route("**/*", async (route) => {
      let requestPage: Page | null = null;
      try {
        requestPage = route.request().frame().page();
      } catch {
        // Restored tabs can navigate before Chromium exposes their frame.
      }
      if (
        (requestPage !== null && owned.pages.has(requestPage)) ||
        isSydecarGooglePopupRequest(route.request())
      ) {
        await route.fallback();
      } else {
        await route.abort("blockedbyclient").catch(() => undefined);
      }
    });
    context.on("page", (candidate) => {
      // A new explicit about:blank page is registered before it navigates.
      // Closing unowned restored tabs also prevents their count growing on
      // every restart. Document popups retain their existing bounded handler.
      void owned.creating
        .then(async () => {
          if (
            !owned.pages.has(candidate) &&
            (await candidate.opener()) === null
          )
            await candidate.close();
        })
        .catch(() => undefined);
    });
  }
  let created!: () => void;
  state.creating = new Promise<void>((resolve) => {
    created = resolve;
  });
  try {
    const page = await context.newPage();
    state.pages.add(page);
    const owned = state;
    await Promise.all(
      context.pages().map(async (candidate) => {
        if (!owned.pages.has(candidate) && (await candidate.opener()) === null)
          await candidate.close().catch(() => undefined);
      }),
    );
    return page;
  } finally {
    created();
  }
}

async function keelPage(
  context: BrowserContext,
  keelOrigin: URL,
): Promise<Page> {
  const page = controlledPages.has(context)
    ? await newControlledPage(context)
    : (pageAtOrigin(context, keelOrigin.origin) ?? (await context.newPage()));
  if (new URL(page.url()).origin !== keelOrigin.origin) {
    await page.goto(new URL("/holdings", keelOrigin).toString(), {
      waitUntil: "domcontentloaded",
    });
  }
  return page;
}

async function portfolioPage(
  context: BrowserContext,
  provider: ProviderPortfolioAgentProvider,
): Promise<Page> {
  const config = PROVIDERS[provider];
  const page =
    provider === "sydecar"
      ? await newControlledPage(context)
      : (pageAtOrigin(context, config.origin) ?? (await context.newPage()));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(config.portfolioUrl, {
    timeout: PAGE_TIMEOUT_MS,
    waitUntil: "domcontentloaded",
  });
  return page;
}

async function providerPageReady(
  page: Page,
  provider: ProviderPortfolioAgentProvider,
  timeout = 1_000,
): Promise<boolean> {
  if (new URL(page.url()).origin !== PROVIDERS[provider].origin) {
    return false;
  }
  const isSydecar = provider === "sydecar";
  return (
    page
      .locator(
        isSydecar
          ? '[data-testid="investments-table"]'
          : 'button#portfolio-tab-active[role="tab"]',
      )
      // Sydecar keeps its populated desktop table mounted but hidden while the
      // interactive reconnect window uses its responsive card layout. The
      // subsequent saved-session verification restores the capture viewport and
      // still requires the table to be visible before any provider data is read.
      .waitFor({ state: isSydecar ? "attached" : "visible", timeout })
      .then(async () => !(await providerSignInVisible(page, provider)))
      .catch(() => false)
  );
}

async function providerPageReadyNow(
  page: Page,
  provider: ProviderPortfolioAgentProvider,
): Promise<boolean> {
  if (new URL(page.url()).origin !== PROVIDERS[provider].origin) return false;
  const control = page.locator(
    provider === "sydecar"
      ? '[data-testid="investments-table"]'
      : 'button#portfolio-tab-active[role="tab"]',
  );
  const present =
    provider === "sydecar"
      ? (await control.count()) > 0
      : await control.isVisible();
  return present && !(await providerSignInVisible(page, provider));
}

const googleRecoveryScopes = new WeakMap<
  BrowserContext,
  {
    directory: string;
    expectedHash: string | null | undefined;
    recovery?: ReturnType<typeof createProviderGoogleRecovery>;
  }
>();

async function providerSignInVisible(
  page: Page,
  provider: ProviderPortfolioAgentProvider,
): Promise<boolean> {
  // A missing portfolio control is not evidence of an expired sign-in.
  const url = new URL(page.url());
  if (
    provider === "tokenfolio" &&
    url.origin === "https://tokenfolio.eu.auth0.com"
  ) {
    // Tokenfolio redirects to its dedicated Auth0 tenant. Require a recognized
    // authentication route and visible credential controls within one form.
    if (!/^\/u\/(?:login|mfa)(?:\/|$)/u.test(url.pathname)) return false;
    const form = page
      .locator("form")
      .filter({ visible: true })
      .filter({
        has: page.locator(
          'input[type="password"]:visible, input[type="email"]:visible, input[autocomplete="username"]:visible, input[autocomplete="one-time-code"]:visible',
        ),
      })
      .filter({
        has: page
          .getByRole("button", {
            name: /^(?:continue|sign in|log in|verify)$/iu,
          })
          .filter({ visible: true }),
      });
    return form.first().isVisible();
  }
  if (url.origin !== PROVIDERS[provider].origin) return false;
  const credentials = page.locator(
    'input[type="password"]:visible, input[autocomplete="one-time-code"]:visible',
  );
  if (await credentials.first().isVisible()) {
    return true;
  }
  const email = page.locator('input[type="email"]:visible');
  const signIn = page.getByRole("button", {
    name: /^(?:sign in|log in|send (?:me )?(?:a )?(?:login |sign.in )?(?:code|link))(?: with email)?$/iu,
  });
  if ((await email.first().isVisible()) && (await signIn.first().isVisible())) {
    return true;
  }
  if (provider === "tokenfolio") {
    // Passkey-only sign-in does not need a password or email field. Required
    // enrollment can also interrupt an existing session, including in a dialog
    // over still-mounted portfolio controls. Keep ordinary security settings
    // out of this check and never read the credential or challenge values.
    if (
      await page
        .getByRole("button", {
          name: /^(?:sign in|log in) with (?:a |your )?passkey[.!]?$/iu,
        })
        .filter({ visible: true })
        .first()
        .isVisible()
    ) {
      return true;
    }
    const portfolioVisible = await page
      .locator('button#portfolio-tab-active[role="tab"]')
      .isVisible();
    const challenge = page
      .locator(
        portfolioVisible
          ? 'dialog, [role="dialog"]'
          : 'dialog, [role="dialog"], form',
      )
      .filter({
        has: page
          .getByRole("heading", {
            name: /^(?:verify your identity|(?:(?:set up|setup|enable) )?(?:two-factor|multi-factor) authentication|set up (?:a |your )?passkey)[.!]?$/iu,
          })
          .filter({ visible: true }),
      })
      .filter({
        has: page
          .getByRole("button", {
            name: /^(?:verify|continue|set up|enable|(?:use|sign in with) (?:a |your )?passkey)[.!]?$/iu,
          })
          .filter({ visible: true }),
      })
      .filter({ visible: true });
    if (await challenge.first().isVisible()) {
      return true;
    }
  }
  // A provider may render its dedicated sign-in page before mounting the form.
  // Require both its auth route and visible sign-in copy, never a generic login
  // link, a redirect query, or an unrelated page's heading alone.
  return (
    /^\/(?:auth\/)?(?:log-?in|sign-?in)\/?$/iu.test(url.pathname) &&
    (await page
      .getByText(
        /^(?:(?:log in|sign in)(?: to (?:your account|sydecar|tokenfolio))?|welcome back)[.!]?$/iu,
      )
      .filter({ visible: true })
      .first()
      .isVisible())
  );
}

async function requireProviderPageReady(
  page: Page,
  provider: ProviderPortfolioAgentProvider,
  timeout = PAGE_TIMEOUT_MS,
): Promise<void> {
  const scope = googleRecoveryScopes.get(page.context());
  if (scope !== undefined) {
    const deadline = Date.now() + timeout;
    if (scope.expectedHash === undefined)
      scope.expectedHash = await readProviderGoogleAccount(
        scope.directory,
        provider,
      );
    scope.recovery ??= createProviderGoogleRecovery({
      provider,
      context: page.context(),
      expectedHash: scope.expectedHash,
      interactive: false,
      deadline,
      isReady: (candidate) => providerPageReadyNow(candidate, provider),
      needsInput: (candidate) => providerSignInVisible(candidate, provider),
    });
    while (Date.now() < deadline) {
      const state = await scope.recovery.check(page);
      if (state === "ready") {
        await scope.recovery.dispose(true);
        if (
          scope.expectedHash === null &&
          scope.recovery.accountHash !== null
        ) {
          await storeProviderGoogleAccount(
            scope.directory,
            provider,
            scope.recovery.accountHash,
          );
          scope.expectedHash = scope.recovery.accountHash;
        }
        return;
      }
      if (state === "input_required")
        throw new AgentFailure("provider_sign_in_required");
      if (state === "unavailable") throw new AgentFailure("unexpected_failure");
      await sleep(Math.min(250, Math.max(0, deadline - Date.now())));
    }
    throw new AgentFailure("unexpected_failure");
  }
  if (await providerPageReady(page, provider, timeout)) return;
  throw new AgentFailure(
    (await providerSignInVisible(page, provider))
      ? "provider_sign_in_required"
      : "page_not_supported",
  );
}

async function verifySavedProviderSession(
  keelOrigin: URL,
  provider: ProviderPortfolioAgentProvider,
  interactiveHash?: string | null,
): Promise<void> {
  // runProviderBrowserSession has gracefully closed the interactive browser.
  // Verify the ordinary background launch path against the saved profile.
  // Sydecar closes again after verification, even if queueing the update fails.
  try {
    await withProviderBrowser(provider, keelOrigin, async (context) => {
      const scope = googleRecoveryScopes.get(context);
      if (scope !== undefined && interactiveHash !== undefined)
        scope.expectedHash = interactiveHash;
      await requireProviderPageReady(
        await portfolioPage(context, provider),
        provider,
      );
      if (interactiveHash !== undefined && interactiveHash !== null) {
        await storeProviderGoogleAccount(
          providerPaths(provider, keelOrigin).appDirectory,
          provider,
          interactiveHash,
        );
      }
    });
    console.info(
      JSON.stringify({ event: "provider_saved_session_verified", provider }),
    );
  } catch (error) {
    const code =
      error instanceof AgentFailure ? error.code : "page_not_supported";
    console.error(
      JSON.stringify({
        event: "provider_saved_session_verification_failed",
        provider,
        code,
      }),
    );
    throw new ProviderBrowserRuntimeError(
      code === "provider_sign_in_required"
        ? "provider_sign_in_incomplete"
        : "browser_unavailable",
      "Keel could not verify the saved provider session.",
    );
  }
}

async function validateSetupSessions(
  portfolio: Page,
  keel: Page,
  keelOrigin: URL,
  provider: ProviderPortfolioAgentProvider,
): Promise<void> {
  const deadline = Date.now() + SETUP_SESSION_CHECK_TIMEOUT_MS;
  let providerReady = false;
  while (Date.now() < deadline) {
    if (await providerPageReady(portfolio, provider)) {
      providerReady = true;
      break;
    }
    await sleep(1_000);
  }
  if (!providerReady) {
    throw new Error(
      `${PROVIDERS[provider].label} sign-in was not completed in the first Chrome window. Rerun setup and finish both sign-ins before closing it.`,
    );
  }
  if (
    !(await waitForKeelSession(
      keel,
      keelOrigin,
      SETUP_SESSION_CHECK_TIMEOUT_MS,
    ))
  ) {
    throw new Error(
      "Keel sign-in was not completed in the first Chrome window. Rerun setup and finish both sign-ins before closing it.",
    );
  }
}

type PageApiResult = { body: unknown; status: number };

async function pageApi(page: Page, pathName: string): Promise<PageApiResult> {
  return page.evaluate(async (apiPath) => {
    const response = await fetch(apiPath, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "X-Keel-Mac-Setup": "1",
      },
    });
    return {
      status: response.status,
      body: await response.json().catch(() => null),
    };
  }, pathName);
}

function agentPath(
  provider: ProviderPortfolioAgentProvider,
  suffix: string,
): string {
  return `/api/automation/provider-holdings/${provider}${suffix}`;
}

async function authorize(
  page: Page,
  provider: ProviderPortfolioAgentProvider,
): Promise<MacAgentAuthorization> {
  const response = await pageApi(
    page,
    agentPath(provider, "/mac-agent/authorize"),
  );
  if (response.status !== 200) {
    throw new AgentFailure("keel_sign_in_required");
  }
  const authorization = MacAgentAuthorizationSchema.parse(response.body);
  if (authorization.target !== provider) {
    throw new AgentFailure("unexpected_failure");
  }
  return authorization;
}

async function lease(
  authorization: MacAgentAuthorization,
  provider: ProviderPortfolioAgentProvider,
): Promise<ProviderPortfolioAgentLease> {
  const response = await macAgentApi(
    authorization,
    agentPath(provider, "/mac-agent/lease"),
    { method: "POST" },
  );
  if (response.status !== 200) {
    throw new AgentFailure("upload_failed");
  }
  return ProviderPortfolioAgentLeaseSchema.parse(response.body);
}

async function requestRun(
  authorization: MacAgentAuthorization,
  provider: ProviderPortfolioAgentProvider,
) {
  const response = await macAgentApi(
    authorization,
    agentPath(provider, "/mac-agent/run"),
    { method: "POST" },
  );
  if (response.status !== 202) {
    throw new AgentFailure("upload_failed");
  }
  return ProviderPortfolioAgentRunRequestSchema.parse(response.body);
}

function normalizedText(value: string): string {
  return value.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

function requiredText(value: string): string {
  const normalized = normalizedText(value);
  const first = normalized[0];
  const containsControlCharacter = [...normalized].some((character) => {
    const codePoint = character.codePointAt(0);
    return codePoint !== undefined && (codePoint <= 31 || codePoint === 127);
  });
  if (
    normalized.length === 0 ||
    normalized.length > 1_000 ||
    containsControlCharacter ||
    first === "=" ||
    first === "+" ||
    first === "-" ||
    first === "@"
  ) {
    throw new AgentFailure("identity_ambiguous");
  }
  return normalized;
}

function parseUsdMinor(value: string): bigint {
  const normalized = normalizedText(value).replaceAll("\u00a0", " ");
  const match =
    /^(?:(?:US)?\$|USD\s*)?\s*([0-9]+(?:,[0-9]{3})*)(?:\.([0-9]{1,2}))?$/iu.exec(
      normalized,
    );
  if (match === null) {
    throw new AgentFailure("page_not_supported");
  }
  const whole = BigInt((match[1] ?? "").replaceAll(",", ""));
  const fraction = (match[2] ?? "").padEnd(2, "0");
  const minor = whole * 100n + BigInt(fraction === "" ? "0" : fraction);
  if (minor < 0n || minor > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new AgentFailure("page_not_supported");
  }
  return minor;
}

function parseOptionalUsdMinor(value: string): bigint | null {
  const normalized = normalizedText(value).toLowerCase();
  return ["", "-", "—", "n/a", "not available"].includes(normalized)
    ? null
    : parseUsdMinor(value);
}

function formatUsdMinor(value: bigint): string {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new AgentFailure("page_not_supported");
  }
  const whole = value / 100n;
  const fraction = (value % 100n).toString().padStart(2, "0");
  return `$${whole.toString()}.${fraction}`;
}

function parsePercentagePpm(value: string): number {
  const normalized = normalizedText(value);
  const match = /^(\d{1,3})(?:\.(\d{1,4}))?%$/u.exec(normalized);
  if (match === null) {
    throw new AgentFailure("page_not_supported");
  }
  const ppm =
    Number(match[1]) * 10_000 + Number((match[2] ?? "").padEnd(4, "0"));
  if (!Number.isSafeInteger(ppm) || ppm > 1_000_000) {
    throw new AgentFailure("page_not_supported");
  }
  return ppm;
}

function formatPercentagePpm(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0 || value > 1_000_000) {
    throw new AgentFailure("page_not_supported");
  }
  const whole = Math.floor(value / 10_000);
  const fractional = (value % 10_000)
    .toString()
    .padStart(4, "0")
    .replace(/0+$/u, "");
  return `${whole.toString()}${fractional === "" ? "" : `.${fractional}`}%`;
}

function parseProviderDate(value: string): string {
  const normalized = normalizedText(value).replace(
    /\b(\d{1,2})(?:st|nd|rd|th)\b/giu,
    "$1",
  );
  if (/^\d{4}-\d{2}-\d{2}$/u.test(normalized)) {
    const exact = new Date(`${normalized}T00:00:00.000Z`);
    if (
      !Number.isNaN(exact.getTime()) &&
      exact.toISOString().slice(0, 10) === normalized
    ) {
      return normalized;
    }
  }
  const parsed = new Date(`${normalized} UTC`);
  if (Number.isNaN(parsed.getTime())) {
    throw new AgentFailure("page_not_supported");
  }
  return parsed.toISOString().slice(0, 10);
}

function csvCell(value: string): string {
  return /[",\r\n]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function rowsToCsv(
  provider: ProviderPortfolioAgentProvider,
  rows: readonly CaptureRow[],
): Uint8Array {
  if (
    rows.length === 0 ||
    rows.length > MAX_PROVIDER_HOLDINGS_TEMPLATE_CSV_ROWS
  ) {
    throw new AgentFailure("incomplete_snapshot");
  }
  const identityKeys = rows.map((row) => row.identityKey);
  if (new Set(identityKeys).size !== identityKeys.length) {
    throw new AgentFailure("identity_ambiguous");
  }
  const lines = rows.map((row) => {
    let providerTerms: string[] = [];
    if (provider === "sydecar") {
      const { carryPpm, managementFeePpm } = row;
      if (managementFeePpm === null || carryPpm === null) {
        throw new AgentFailure("incomplete_snapshot");
      }
      providerTerms = [
        formatPercentagePpm(managementFeePpm),
        formatPercentagePpm(carryPpm),
      ];
    }
    return [
      row.investment,
      row.legalPosition,
      row.positionType,
      row.heldThrough,
      row.status,
      row.investmentDate ?? "",
      row.asOfDate,
      formatUsdMinor(row.investedMinor),
      formatUsdMinor(row.committedMinor),
      row.currentValueMinor === null
        ? ""
        : formatUsdMinor(row.currentValueMinor),
      formatUsdMinor(row.realizedValueMinor),
      row.instrument,
      ...providerTerms,
      row.providerInvestmentId,
      ...(provider === "tokenfolio"
        ? [JSON.stringify(row.sharePrices ?? null)]
        : []),
    ]
      .map(csvCell)
      .join(",");
  });
  const document = `${provider === "tokenfolio" ? "Keel Tokenfolio holdings template v4" : PROVIDER_HOLDINGS_CAPTURE_CSV_PREAMBLES[provider]}\n${providerHoldingsTemplateCsvHeaders(provider, provider === "tokenfolio" ? 4 : 3).join(",")}\n${lines.join("\n")}\n`;
  const bytes = new TextEncoder().encode(document);
  if (bytes.byteLength > MAX_PROVIDER_HOLDINGS_TEMPLATE_CSV_BYTES) {
    throw new AgentFailure("incomplete_snapshot");
  }
  return bytes;
}

function tokenfolioTabCount(value: string): number {
  const match = /^Active Holdings\s*(\d[\d,]*)$/u.exec(normalizedText(value));
  if (match === null) {
    throw new AgentFailure("page_not_supported");
  }
  const count = Number((match[1] ?? "").replaceAll(",", ""));
  if (
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > MAX_PROVIDER_HOLDINGS_TEMPLATE_CSV_ROWS
  ) {
    throw new AgentFailure("incomplete_snapshot");
  }
  return count;
}

async function waitForTokenfolioTabCount(activeTab: Locator): Promise<number> {
  const deadline = Date.now() + PAGE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      return tokenfolioTabCount(await activeTab.innerText());
    } catch (error) {
      if (
        !(error instanceof AgentFailure) ||
        error.code !== "page_not_supported"
      ) {
        throw error;
      }
    }
    await sleep(250);
  }
  throw new AgentFailure("page_not_supported");
}

// Read only the labelled exit section in the same verified investment drawer.
// Missing or changed portal layouts leave the history unknown. Never treat
// realized gain as proceeds or derive shares delivered from a percentage.
function tokenfolioHistory(
  units: string,
  section: string | null,
): TokenfolioHistory {
  function micros(value: string) {
    const match = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,6}))?$/u.exec(
      value.trim(),
    );
    if (!match) return null;
    const amount =
      BigInt(match[1]!.replaceAll(",", "")) * 1_000_000n +
      BigInt((match[2] ?? "").padEnd(6, "0"));
    return amount <= 1_000_000_000_000n ? Number(amount) : null;
  }
  const estimatedUnitsMicros = micros(units);
  const unknown = { estimatedUnitsMicros, exits: null };
  if (!section || section.length > 12000) return unknown;
  const lines = section.split(/\r?\n/u).map(normalizedText).filter(Boolean);
  if (lines.shift() !== "Exit History") return unknown;
  const count = lines.shift();
  if (!count || !/^(?:[1-9]|1\d|20)$/u.test(count)) return unknown;
  const exits = [];
  while (lines.length) {
    const percent = /^(\d{1,3})(?:\.(\d{1,18}))?\s*% exited$/u.exec(
      lines.shift()!,
    );
    const dateLabel = lines.shift();
    const status = lines.shift();
    if (
      !percent ||
      !dateLabel ||
      !status ||
      !/^[A-Z][a-z]{2} \d{1,2}(?:st|nd|rd|th)?, \d{4}$/u.test(dateLabel)
    )
      return unknown;
    let date;
    try {
      date = parseProviderDate(dateLabel);
    } catch {
      return unknown;
    }
    if (
      new Date(date + "T00:00:00Z").toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      }) !== dateLabel.replace(/(\d)(st|nd|rd|th)/u, "$1")
    )
      return unknown;
    const fraction = (percent[2] ?? "").padEnd(5, "0");
    const exitedPpm =
      Number(percent[1]) * 10000 +
      Number(fraction.slice(0, 4)) +
      (fraction[4]! >= "5" ? 1 : 0);
    const price = /^Exit Price:\s*\$(.+)$/u.exec(lines[0] ?? "");
    if (price) lines.shift();
    if (lines[0]?.startsWith("Realized Gain/Loss:")) lines.shift();
    exits.push({
      date,
      status,
      exitedPpm,
      priceMicros: price ? micros(price[1]!) : null,
    });
  }
  if (exits.length !== Number(count)) return unknown;
  const parsed = TokenfolioHistorySchema.safeParse({
    estimatedUnitsMicros,
    exits,
  });
  return parsed.success ? parsed.data : unknown;
}

function tokenfolioActiveHoldingStatus(value: string): boolean {
  // Active Holdings includes remaining shares after partial exits. Retain live
  // participation; this label does not establish investor cash or vehicle closure.
  return ["active", "completed", "funds received", "partially exited"].includes(
    normalizedText(value).toLowerCase(),
  );
}

type TokenfolioCaptureStage =
  | "active_tab"
  | "company"
  | "committed"
  | "current_value"
  | "csv"
  | "detail_reconcile"
  | "documents"
  | "drawer_close"
  | "drawer_open"
  | "entity"
  | "final_reconcile"
  | "investment_date"
  | "row_count"
  | "row_shape"
  | "stale_drawer"
  | "status"
  | "tab_count"
  | "tab_selection";

type TokenfolioCaptureStageObserver = (stage: TokenfolioCaptureStage) => void;

async function readTokenfolioDetail(
  closeDrawer: Locator,
  expected: {
    committed: bigint;
    company: string;
    currentValue: bigint | null;
  },
) {
  const deadline = Date.now() + PAGE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const dialog = closeDrawer.locator('xpath=ancestor::*[@role="dialog"][1]');
    const siblingText = async (label: Locator) => {
      if ((await label.count()) !== 1) {
        return "";
      }
      return label
        .locator("xpath=following-sibling::*[1]")
        .innerText({ timeout: 1_000 })
        .catch(() => "");
    };
    const raw = {
      company: await dialog
        .locator("h1, h2, h3")
        .first()
        .innerText({ timeout: 1_000 })
        .catch(() => ""),
      entity: await siblingText(
        dialog.locator("dt").filter({ hasText: /^Entity$/u }),
      ),
      committedOn: await siblingText(
        dialog.locator("dt").filter({ hasText: /^Committed On$/u }),
      ),
      committed: await siblingText(
        dialog
          .locator(".text-xs.text-gray-400.mb-1.truncate")
          .filter({ hasText: /^Committed$/u }),
      ),
      currentValue: await siblingText(
        dialog
          .locator(".text-xs.text-gray-400.mb-1.truncate")
          .filter({ hasText: /^Current Value$/u }),
      ),
    };
    const parsed = TokenfolioDetailSchema.safeParse(raw);
    if (parsed.success) {
      try {
        const committed = parseUsdMinor(parsed.data.committed);
        const currentValue = parseOptionalUsdMinor(parsed.data.currentValue);
        if (
          normalizedText(parsed.data.company).toLowerCase() ===
            expected.company.toLowerCase() &&
          committed === expected.committed &&
          currentValue === expected.currentValue &&
          committed !== 0n
        ) {
          return parsed.data;
        }
      } catch (error) {
        if (!(error instanceof AgentFailure)) {
          throw error;
        }
      }
    }
    await sleep(250);
  }
  throw new AgentFailure("page_not_supported");
}

async function activateHtmlElement(element: Locator): Promise<void> {
  await element.dispatchEvent("click");
}

async function waitForTokenfolioDrawerUrl(page: Page, open: boolean) {
  await page.waitForURL(
    (url) => {
      const investmentId = url.searchParams.get("investmentId");
      return (
        url.origin === PROVIDERS.tokenfolio.origin &&
        url.pathname === "/portfolio" &&
        (open
          ? /^[a-f0-9-]{36}$/u.test(investmentId ?? "")
          : investmentId === null)
      );
    },
    { timeout: PAGE_TIMEOUT_MS },
  );
}

async function captureTokenfolio(
  page: Page,
  asOfDate: string,
  onStage: TokenfolioCaptureStageObserver = () => undefined,
  agreements?: AgreementCollector,
) {
  onStage("stale_drawer");
  const staleClose = page.getByRole("button", { name: "Close drawer" });
  if (await staleClose.isVisible().catch(() => false)) {
    await activateHtmlElement(staleClose);
    await staleClose.waitFor({ state: "hidden", timeout: PAGE_TIMEOUT_MS });
  }
  onStage("active_tab");
  await requireProviderPageReady(page, "tokenfolio");
  const activeTab = page.locator('button#portfolio-tab-active[role="tab"]');
  onStage("tab_selection");
  if ((await activeTab.getAttribute("aria-selected")) !== "true") {
    await activeTab.click();
    if ((await activeTab.getAttribute("aria-selected")) !== "true") {
      throw new AgentFailure("page_not_supported");
    }
  }
  onStage("tab_count");
  const expectedCount = await waitForTokenfolioTabCount(activeTab);
  const rowSelector = 'div[role="button"].relative.cursor-pointer';
  const rows = page.locator(rowSelector);
  onStage("row_count");
  await rows.first().waitFor({ state: "visible", timeout: PAGE_TIMEOUT_MS });
  if ((await rows.count()) !== expectedCount) {
    throw new AgentFailure("incomplete_snapshot");
  }

  const captured: CaptureRow[] = [];
  for (let index = 0; index < expectedCount; index += 1) {
    const row = page.locator(rowSelector).nth(index);
    const cells = row.locator(":scope > div").first().locator(":scope > div");
    onStage("row_shape");
    if ((await cells.count()) !== 7) {
      throw new AgentFailure("page_not_supported");
    }
    onStage("company");
    const company = requiredText(
      await cells.nth(0).locator("span").last().innerText(),
    );
    onStage("committed");
    const listCommitted = parseUsdMinor(
      await cells.nth(3).locator(":scope > span").last().innerText(),
    );
    onStage("current_value");
    const currentValueCell = cells.nth(5).locator(":scope > span").last();
    let listCurrentText = await currentValueCell.innerText();
    for (const suffix of await currentValueCell
      .locator(":scope > span")
      .allInnerTexts()) {
      listCurrentText = listCurrentText.replace(suffix, "");
    }
    listCurrentText = listCurrentText.trim();
    const listCurrent = parseOptionalUsdMinor(listCurrentText);
    onStage("status");
    const status = await cells
      .nth(6)
      .locator(":scope > span")
      .last()
      .innerText();
    if (!tokenfolioActiveHoldingStatus(status)) {
      throw new AgentFailure("page_not_supported");
    }

    onStage("drawer_open");
    await waitForTokenfolioDrawerUrl(page, false);
    await activateHtmlElement(row);
    const close = page.getByRole("button", { name: "Close drawer" });
    await close.waitFor({ state: "visible", timeout: PAGE_TIMEOUT_MS });
    onStage("detail_reconcile");
    const detail = await readTokenfolioDetail(close, {
      committed: listCommitted,
      company,
      currentValue: listCurrent,
    });
    const committed = parseUsdMinor(detail.committed);
    const currentValue = parseOptionalUsdMinor(detail.currentValue);
    if (
      normalizedText(detail.company).toLowerCase() !== company.toLowerCase() ||
      committed !== listCommitted ||
      currentValue !== listCurrent ||
      committed === 0n
    ) {
      throw new AgentFailure("incomplete_snapshot");
    }
    onStage("entity");
    const heldThrough = requiredText(detail.entity);
    onStage("investment_date");
    const investmentDate = parseProviderDate(detail.committedOn);
    await waitForTokenfolioDrawerUrl(page, true);
    const providerInvestmentId = new URL(page.url()).searchParams.get(
      "investmentId",
    );
    if (providerInvestmentId === null)
      throw new AgentFailure("identity_ambiguous");
    const dialog = close.locator('xpath=ancestor::*[@role="dialog"][1]');
    const readOptional = async (name: RegExp) => {
      const label = dialog
        .locator("dt, .text-xs.text-gray-400.mb-1.truncate")
        .filter({ hasText: name });
      return (await label.count()) === 1
        ? (
            await label.locator("xpath=following-sibling::*[1]").innerText()
          ).trim()
        : null;
    };
    const price = (value: string | null) => {
      if (!value) return null;
      const match =
        /^(?:USD\s*|\$)?([0-9]+(?:,[0-9]{3})*)(?:\.([0-9]{1,6}))?$/.exec(value);
      if (!match) return null;
      const result =
        BigInt(match[1]!.replaceAll(",", "")) * 1_000_000n +
        BigInt((match[2] ?? "").padEnd(6, "0"));
      return result > 0n && result <= 1_000_000_000_000n
        ? Number(result)
        : null;
    };
    const rowPrice = async (cellIndex: number, label: RegExp) => {
      const cell = cells.nth(cellIndex);
      const spans = cell.locator(":scope > span");
      if (
        (await spans.count()) !== 2 ||
        !label.test((await spans.first().innerText()).trim())
      )
        return null;
      return price((await spans.last().innerText()).trim());
    };
    const costMicros = await rowPrice(
      2,
      /^(?:Entry Price|Cost\s*\/\s*(?:sh|share)):?$/iu,
    );
    const markMicros = await rowPrice(
      4,
      /^(?:\*?TF Price|Mark\s*\/\s*(?:sh|share)):?$/iu,
    );
    const reportedMarkDate = await readOptional(/^(?:Mark date|Mark as of)$/iu);
    let markDate: string | null = null;
    if (reportedMarkDate) {
      try {
        markDate = parseProviderDate(reportedMarkDate);
      } catch {
        /* Unknown is not the capture date. */
      }
    }
    const shareClass = await readOptional(/^Share class$/iu);
    const basisText = await readOptional(
      /^(?:Share basis|Price basis|Stock split basis)$/iu,
    );
    const shareBasis =
      basisText && /^(?:pre[- ]split|before split)$/iu.test(basisText)
        ? { key: "issuer-original", unitsPerOriginal: 1 }
        : basisText &&
            /^(?:post[- ]split|after) 10[- ](?:for|to)[- ]1(?: split)?$/iu.test(
              basisText,
            )
          ? { key: "issuer-original", unitsPerOriginal: 10 }
          : null;
    const exitLabel = dialog
      .getByText("Exit History", { exact: true })
      .filter({ visible: true });
    const historySection =
      (await exitLabel.count()) === 1
        ? await exitLabel.locator("../..").innerText()
        : null;
    const unitCell = cells.nth(1).locator(":scope > span");
    const exitHistory = tokenfolioHistory(
      (await unitCell.count()) === 2 &&
        /^(Estimated Units|Remaining Shares|Units|Shares):?$/iu.test(
          (await unitCell.first().innerText()).trim(),
        )
        ? await unitCell.last().innerText()
        : "",
      historySection,
    );
    const capturedRow: CaptureRow = {
      sharePrices: {
        costMicros,
        markMicros,
        markDate,
        shareClass,
        shareBasis,
        ...(historySection !== null ||
        normalizedText(status).toLowerCase() === "partially exited"
          ? { exitHistory }
          : {}),
      },
      investment: company,
      legalPosition: requiredText(`Tokenfolio position in ${company}`),
      positionType: "SPV",
      heldThrough,
      status: "Live",
      investmentDate,
      asOfDate,
      investedMinor: committed,
      committedMinor: committed,
      currentValueMinor: currentValue,
      realizedValueMinor: 0n,
      instrument: "Tokenfolio private position",
      managementFeePpm: null,
      carryPpm: null,
      identityKey: providerInvestmentId,
      providerInvestmentId,
    };
    captured.push(capturedRow);
    if (agreements !== undefined) {
      onStage("documents");
      // Tokenfolio paints drawer details before updating its URL. Clear the
      // preceding drawer URL before opening a row, then wait for this one;
      // otherwise a Deal Snapshot can be paired with a stale investment ID.
      await waitForTokenfolioDrawerUrl(page, true);
      await agreements.collect(page, capturedRow);
    }
    onStage("drawer_close");
    // Legacy document capture returns to the list with the drawer already closed.
    if (await close.isVisible()) {
      await activateHtmlElement(close);
      await close.waitFor({ state: "hidden", timeout: PAGE_TIMEOUT_MS });
    }
    await waitForTokenfolioDrawerUrl(page, false);
    if (agreements !== undefined) {
      // A document return can paint the active tab before its rows mount.
      // Require the full list before advancing, including after the final row.
      onStage("row_count");
      await rows.nth(expectedCount - 1).waitFor({
        state: "visible",
        timeout: PAGE_TIMEOUT_MS,
      });
      if ((await rows.count()) !== expectedCount) {
        throw new AgentFailure("incomplete_snapshot");
      }
    }
  }

  onStage("final_reconcile");
  if (
    tokenfolioTabCount(await activeTab.innerText()) !== expectedCount ||
    (await page.locator(rowSelector).count()) !== expectedCount
  ) {
    throw new AgentFailure("incomplete_snapshot");
  }
  onStage("csv");
  return rowsToCsv("tokenfolio", captured);
}

type SydecarListRow = {
  investment: string;
  heldThrough: string;
  status: string;
  commitment: string;
  funded: string;
  managementFee: string;
  carry: string;
};

type SydecarCaptureStage =
  | "amounts"
  | "activity"
  | "csv"
  | "date"
  | "detail"
  | "detail_commitment"
  | "detail_funded"
  | "detail_read"
  | "detail_reconcile"
  | "documents"
  | "final_list"
  | "initial_list"
  | "return_list"
  | "row_open"
  | "row_reconcile"
  | "status"
  | "table";

type SydecarCaptureStageObserver = (stage: SydecarCaptureStage) => void;

async function openSydecarRow(row: Locator): Promise<void> {
  // Sydecar continuously animates its investment rows, so Playwright never
  // considers them stable. The row was reconciled immediately before this
  // click; force only bypasses that animation check.
  await row.click({ force: true, noWaitAfter: true });
}

async function readSydecarListRow(row: Locator): Promise<SydecarListRow> {
  const cells = row.locator(":scope > td");
  if ((await cells.count()) !== 10) {
    throw new AgentFailure("page_not_supported");
  }
  return {
    investment: requiredText(
      await row.getByTestId("investment-name").innerText(),
    ),
    heldThrough: requiredText(
      await row.getByTestId("investment-investing-as").innerText(),
    ),
    status: normalizedText(
      await row.locator('[data-testid^="investment-status-"]').innerText(),
    ).toLowerCase(),
    commitment: await cells.nth(3).innerText(),
    funded: await cells.nth(4).innerText(),
    managementFee: await row.getByTestId("investment-mgmt-fee").innerText(),
    carry: await row.getByTestId("investment-carry").innerText(),
  };
}

function sydecarListRowsMatch(
  expected: SydecarListRow,
  actual: SydecarListRow,
): boolean {
  return (
    normalizedText(expected.investment).toLowerCase() ===
      normalizedText(actual.investment).toLowerCase() &&
    normalizedText(expected.heldThrough).toLowerCase() ===
      normalizedText(actual.heldThrough).toLowerCase() &&
    normalizedText(expected.status).toLowerCase() ===
      normalizedText(actual.status).toLowerCase() &&
    parseUsdMinor(expected.commitment) === parseUsdMinor(actual.commitment) &&
    parseUsdMinor(expected.funded) === parseUsdMinor(actual.funded) &&
    parsePercentagePpm(expected.managementFee) ===
      parsePercentagePpm(actual.managementFee) &&
    parsePercentagePpm(expected.carry) === parsePercentagePpm(actual.carry)
  );
}

async function readSydecarList(page: Page): Promise<SydecarListRow[]> {
  const table = page.locator('[data-testid="investments-table"]:visible');
  const rows = table.locator('tbody tr[data-testid="investment-row"]');
  const count = await rows.count();
  if (count < 1 || count > MAX_PROVIDER_HOLDINGS_TEMPLATE_CSV_ROWS) {
    throw new AgentFailure("incomplete_snapshot");
  }
  const result: SydecarListRow[] = [];
  for (let index = 0; index < count; index += 1) {
    result.push(await readSydecarListRow(rows.nth(index)));
  }
  return result;
}

const sydecarClock = { now: () => Date.now(), sleep };

async function stableSydecarList(
  page: Page,
  clock: typeof sydecarClock,
): Promise<SydecarListRow[]> {
  let previousCount = -1;
  let stablePasses = 0;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await clock.sleep(500);
    const rows = await readSydecarList(page);
    if (rows.length === previousCount) {
      stablePasses += 1;
      if (stablePasses >= 2) {
        return rows;
      }
    } else {
      previousCount = rows.length;
      stablePasses = 0;
    }
  }
  throw new AgentFailure("incomplete_snapshot");
}

async function readSydecarDetail(page: Page, clock: typeof sydecarClock) {
  const deadline = clock.now() + PAGE_TIMEOUT_MS;
  let undatedStablePasses = 0;
  while (clock.now() < deadline) {
    const visibleText = async (testId: string) => {
      const field = page.locator(`[data-testid="${testId}"]:visible`);
      if ((await field.count()) !== 1) {
        return "";
      }
      return field.innerText({ timeout: 1_000 }).catch(() => "");
    };
    const history = page.locator(
      '[data-testid="investor-activity-log"]:visible',
    );
    const activities: Array<{ date: string; label: string }> = [];
    if ((await history.count()) === 1) {
      const labels = history.getByTestId("investor-activity-log.label");
      for (let index = 0; index < (await labels.count()); index += 1) {
        const label = labels.nth(index);
        const date = label
          .locator("xpath=..")
          .getByTestId("investor-activity-log.date");
        activities.push({
          label: await label.innerText({ timeout: 1_000 }).catch(() => ""),
          date:
            (await date.count()) === 1
              ? await date.innerText({ timeout: 1_000 }).catch(() => "")
              : "",
        });
      }
    }
    const title = await visibleText("invest-deal-card.title");
    const commitment = await visibleText(
      "invest-deal-card.commitment-amount-fixed",
    );
    const funded = await visibleText("amount-funded-value.currently-funded");
    const reported = SydecarReportedDetailSchema.safeParse({
      title,
      commitment,
      funded,
      activities,
    });
    if (reported.success) {
      return reported.data;
    }
    const undated = SydecarUndatedDetailSchema.safeParse({
      title,
      commitment,
      funded: funded === "" ? null : funded,
      activities,
    });
    const alternateLayout = await page
      .getByTestId("investment-docs-heading")
      .isVisible()
      .catch(() => false);
    if (undated.success && alternateLayout) {
      undatedStablePasses += 1;
      if (undatedStablePasses >= 12) {
        return undated.data;
      }
    } else {
      undatedStablePasses = 0;
    }
    await clock.sleep(250);
  }
  throw new AgentFailure("page_not_supported");
}

async function captureSydecar(
  page: Page,
  asOfDate: string,
  onStage: SydecarCaptureStageObserver = () => undefined,
  agreements?: AgreementCollector,
  clock = sydecarClock,
) {
  onStage("table");
  await requireProviderPageReady(page, "sydecar");
  onStage("initial_list");
  const initial = await stableSydecarList(page, clock);
  const captured: CaptureRow[] = [];
  const centralDocumentPositions: Array<
    CaptureRow & {
      sourceDisplayNameUnique: boolean;
      sydecarLegacyDocumentUrl?: string;
    }
  > = [];
  const sourceDisplayNameCounts = new Map<string, number>();
  for (const row of initial) {
    const key = normalizedText(row.investment).toLowerCase();
    sourceDisplayNameCounts.set(
      key,
      (sourceDisplayNameCounts.get(key) ?? 0) + 1,
    );
  }
  const providerIds = new Set<string>();

  for (let index = 0; index < initial.length; index += 1) {
    const listRow = initial[index];
    if (listRow === undefined) {
      throw new AgentFailure("incomplete_snapshot");
    }
    onStage("amounts");
    const commitment = parseUsdMinor(listRow.commitment);
    const funded = parseUsdMinor(listRow.funded);
    const managementFeePpm = parsePercentagePpm(listRow.managementFee);
    const carryPpm = parsePercentagePpm(listRow.carry);
    if (funded === 0n) {
      continue;
    }
    onStage("status");
    if (
      commitment < funded ||
      !["closed", "participating in", "participating"].includes(listRow.status)
    ) {
      throw new AgentFailure("page_not_supported");
    }

    onStage("row_reconcile");
    const rows = page
      .locator('[data-testid="investments-table"]:visible')
      .locator('tbody tr[data-testid="investment-row"]');
    if ((await rows.count()) !== initial.length) {
      throw new AgentFailure("incomplete_snapshot");
    }
    const currentListRow = await readSydecarListRow(rows.nth(index));
    if (!sydecarListRowsMatch(listRow, currentListRow)) {
      throw new AgentFailure("incomplete_snapshot");
    }
    onStage("row_open");
    await openSydecarRow(rows.nth(index));
    await page.waitForURL(
      (url) =>
        url.origin === PROVIDERS.sydecar.origin &&
        /^\/investments\/[A-Za-z0-9_-]{8,128}$/u.test(url.pathname),
      { timeout: PAGE_TIMEOUT_MS },
    );
    const providerId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
    if (providerIds.has(providerId)) {
      throw new AgentFailure("identity_ambiguous");
    }
    providerIds.add(providerId);
    onStage("detail");
    const detail = await readSydecarDetail(page, clock);
    onStage("detail_read");
    const detailCommitment = parseUsdMinor(detail.commitment);
    onStage("detail_commitment");
    const detailFunded =
      detail.funded === null ? funded : parseUsdMinor(detail.funded);
    onStage("detail_funded");
    onStage("detail_reconcile");
    if (detailCommitment !== commitment || detailFunded !== funded) {
      throw new AgentFailure("incomplete_snapshot");
    }
    onStage("activity");
    const initialActivity = detail.activities.find(
      (activity) =>
        normalizedText(activity.label).toLowerCase() === "initial investment",
    );
    if (initialActivity === undefined && detail.funded !== null) {
      throw new AgentFailure("page_not_supported");
    }
    onStage("date");
    const investmentDate =
      initialActivity === undefined
        ? null
        : parseProviderDate(initialActivity.date);
    const capturedRow: CaptureRow = {
      investment: listRow.investment,
      legalPosition: requiredText(`Sydecar SPV in ${listRow.investment}`),
      positionType: "SPV",
      heldThrough: listRow.heldThrough,
      status: "Live",
      investmentDate,
      asOfDate,
      investedMinor: funded,
      committedMinor: commitment,
      currentValueMinor: null,
      realizedValueMinor: 0n,
      instrument: "Sydecar SPV interest",
      managementFeePpm,
      carryPpm,
      identityKey: providerId,
      providerInvestmentId: providerId,
    };
    captured.push(capturedRow);
    if (agreements !== undefined) {
      onStage("documents");
      const hasLegacyDocuments = await page
        .getByTestId("investment-docs-heading")
        .isVisible()
        .catch(() => false);
      // The central list may include a governing agreement absent from an
      // older detail page. Read it for every position, retaining the exact
      // already-reconciled detail URL only as a bounded legacy fallback.
      centralDocumentPositions.push({
        ...capturedRow,
        sourceDisplayNameUnique:
          sourceDisplayNameCounts.get(
            normalizedText(capturedRow.investment).toLowerCase(),
          ) === 1,
        ...(hasLegacyDocuments ? { sydecarLegacyDocumentUrl: page.url() } : {}),
      });
    }
    onStage("return_list");
    await page.goto(PROVIDERS.sydecar.portfolioUrl, {
      timeout: PAGE_TIMEOUT_MS,
      waitUntil: "domcontentloaded",
    });
    await page
      .locator('[data-testid="investments-table"]:visible')
      .waitFor({ state: "visible", timeout: PAGE_TIMEOUT_MS });
  }

  onStage("final_list");
  const finalRows = await stableSydecarList(page, clock);
  if (
    finalRows.length !== initial.length ||
    finalRows.some(
      (row, index) =>
        initial[index] === undefined ||
        !sydecarListRowsMatch(initial[index], row),
    )
  ) {
    throw new AgentFailure("incomplete_snapshot");
  }
  if (agreements !== undefined && centralDocumentPositions.length > 0) {
    onStage("documents");
    await agreements.collectSydecarDocuments(page, centralDocumentPositions);
  }
  onStage("csv");
  return rowsToCsv("sydecar", captured);
}

async function uploadCompletion(
  authorization: MacAgentAuthorization,
  provider: ProviderPortfolioAgentProvider,
  run: NonNullable<ProviderPortfolioAgentLease["run"]>,
  asOfDate: string,
  bytes: Uint8Array,
): Promise<void> {
  const body = new FormData();
  body.append(
    "file",
    new Blob([Uint8Array.from(bytes)], { type: "text/csv" }),
    `keel-${provider}-capture-${asOfDate}.csv`,
  );
  const result = await macAgentApi(
    authorization,
    agentPath(
      provider,
      `/mac-agent/runs/${encodeURIComponent(run.id)}/complete`,
    ),
    {
      method: "POST",
      headers: { "X-Keel-Agent-Lease": run.leaseToken },
      body,
    },
  );
  if (result.status !== 200) {
    const serverError = z
      .object({
        error: z.string(),
        reason: z
          .enum([
            "canonical_scope",
            "document_store",
            "review_staging",
            "validation",
            "unexpected",
          ])
          .optional(),
      })
      .safeParse(result.body);
    const category = serverError.success
      ? (serverError.data.reason ?? "rejected")
      : "rejected";
    console.error(
      JSON.stringify({
        category,
        event: "provider_portfolio_upload_rejected",
        provider,
        status: result.status,
      }),
    );
    throw new AgentFailure("upload_failed");
  }
  ProviderPortfolioAgentOverviewSchema.parse(result.body);
}

async function reportFailure(
  authorization: MacAgentAuthorization,
  provider: ProviderPortfolioAgentProvider,
  run: NonNullable<ProviderPortfolioAgentLease["run"]>,
  code: ProviderPortfolioAgentErrorCode,
): Promise<void> {
  await macAgentApi(
    authorization,
    agentPath(provider, `/mac-agent/runs/${encodeURIComponent(run.id)}/fail`),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Keel-Agent-Lease": run.leaseToken,
      },
      body: JSON.stringify({ errorCode: code }),
    },
  ).catch(() => undefined);
}

async function executeRun(
  keelOrigin: URL,
  authorization: MacAgentAuthorization,
  provider: ProviderPortfolioAgentProvider,
  run: NonNullable<ProviderPortfolioAgentLease["run"]>,
  useBrowser = withProviderBrowser,
): Promise<void> {
  let captureStage: SydecarCaptureStage | TokenfolioCaptureStage | null = null;
  let captureComplete = false;
  try {
    const { asOfDate, bytes } = await useBrowser(
      provider,
      keelOrigin,
      async (context) => {
        const page = await portfolioPage(context, provider);
        const asOfDate = new Date().toISOString().slice(0, 10);
        const agreements = await createProviderAgreementCollector(
          authorization,
          provider,
          run,
          localScannerForProviderOperation(),
        );
        const bytes =
          provider === "tokenfolio"
            ? await captureTokenfolio(
                page,
                asOfDate,
                (stage) => {
                  captureStage = stage;
                },
                agreements,
              )
            : await captureSydecar(
                page,
                asOfDate,
                (stage) => {
                  captureStage = stage;
                },
                agreements,
              );
        captureComplete = true;
        await agreements.flush();
        return { asOfDate, bytes };
      },
    );
    // Keep the lease until browser cleanup finishes. A second queued run must
    // not acquire this profile while the previous run is still shutting it down.
    await uploadCompletion(authorization, provider, run, asOfDate, bytes);
  } catch (error) {
    if (error instanceof MacAgentAccessError) {
      throw error;
    }
    const code =
      error instanceof AgentFailure ? error.code : "unexpected_failure";
    if (error instanceof AgreementRecheckError) {
      // Bounded operational reason only: no document IDs, names, links or text.
      console.error(
        JSON.stringify({
          event: "agreement_recheck_failed",
          provider,
          reason: error.reason,
        }),
      );
    }
    if (captureStage !== null && !captureComplete) {
      console.error(
        JSON.stringify({
          event: "provider_portfolio_capture_failed",
          provider,
          stage: captureStage,
        }),
      );
    }
    await reportFailure(authorization, provider, run, code);
    throw error instanceof AgentFailure ? error : new AgentFailure(code);
  }
}

async function pollOnce(
  keelOrigin: URL,
  provider: ProviderPortfolioAgentProvider,
  authorization = readMacAgentAuthorization(keelOrigin, provider),
  useBrowser = withProviderBrowser,
): Promise<boolean> {
  const work = await lease(authorization, provider);
  if (work.run === null) {
    return false;
  }
  await executeRun(keelOrigin, authorization, provider, work.run, useBrowser);
  return true;
}

const SessionExpirySchema = z
  .object({
    access: z.number().int().nonnegative().max(20_000_000_000).nullable(),
    refresh: z.number().int().nonnegative().max(20_000_000_000).nullable(),
  })
  .strict();

const SydecarRefreshErrorSchema = z.object({
  error_key: z.enum([
    "EXPIRED_REFRESH_TOKEN",
    "INVALID_REFRESH_TOKEN",
    "UNKNOWN_REFRESH_TOKEN",
  ]),
});

interface RefreshEvents {
  on(
    event: "request" | "requestfailed",
    listener: (request: BrowserRequest) => void,
  ): unknown;
  on(event: "response", listener: (response: BrowserResponse) => void): unknown;
  off(
    event: "request" | "requestfailed",
    listener: (request: BrowserRequest) => void,
  ): unknown;
  off(
    event: "response",
    listener: (response: BrowserResponse) => void,
  ): unknown;
}

function observeSydecarRefresh(
  context: RefreshEvents,
  ownsRequest: (request: BrowserRequest) => boolean,
) {
  let requests = 0;
  let status: number | null = null;
  let refreshErrorCode:
    z.infer<typeof SydecarRefreshErrorSchema>["error_key"] | null = null;
  let refreshResponseKind: "json" | "html" | "other" | null = null;
  let responseSequence = 0;
  const pendingResponses: Promise<void>[] = [];
  let transport: "dns" | "timeout" | "blocked" | "connection" | "other" | null =
    null;
  const matches = (request: BrowserRequest) => {
    try {
      const url = new URL(request.url());
      return (
        request.method() === "POST" &&
        url.origin === "https://api-backend.sydecar.io" &&
        url.pathname === "/authenticate/refresh_tokens" &&
        ownsRequest(request)
      );
    } catch {
      return false;
    }
  };
  const requested = (request: BrowserRequest) => {
    if (matches(request)) requests++;
  };
  const responded = (response: BrowserResponse) => {
    if (!matches(response.request())) return;
    status = response.status();
    const sequence = ++responseSequence;
    refreshErrorCode = null;
    const headers = response.headers();
    const contentType = headers["content-type"] ?? "";
    refreshResponseKind = /\b(?:application\/(?:[a-z0-9.+-]+\+)?json)\b/iu.test(
      contentType,
    )
      ? "json"
      : /\btext\/html\b/iu.test(contentType)
        ? "html"
        : "other";
    if (status < 400 || refreshResponseKind !== "json") return;
    // Bound the extra diagnostic read before materializing its body. Encoded
    // or unbounded responses still retain their HTTP status and content kind.
    const length = headers["content-length"] ?? "";
    if (
      !/^\d{1,4}$/u.test(length) ||
      Number(length) > 4_096 ||
      ![undefined, "identity"].includes(headers["content-encoding"])
    )
      return;
    pendingResponses.push(
      (async () => {
        try {
          // Only a fixed public error category survives this boundary. Never
          // retain or emit provider messages, account fields, or token values.
          const body = await response.body();
          if (body.byteLength > 4_096) return;
          const parsed = SydecarRefreshErrorSchema.safeParse(
            JSON.parse(body.toString("utf8")) as unknown,
          );
          if (sequence === responseSequence && parsed.success)
            refreshErrorCode = parsed.data.error_key;
        } catch {
          // Missing, malformed and unreadable bodies remain unclassified.
        }
      })(),
    );
  };
  const failed = (request: BrowserRequest) => {
    if (!matches(request)) return;
    const error = request.failure()?.errorText ?? "";
    transport = /NAME_NOT_RESOLVED|DNS/u.test(error)
      ? "dns"
      : /TIMED_OUT|TIMEOUT/u.test(error)
        ? "timeout"
        : /BLOCKED_BY/u.test(error)
          ? "blocked"
          : /CONNECTION|INTERNET_DISCONNECTED/u.test(error)
            ? "connection"
            : "other";
  };
  context.on("request", requested);
  context.on("response", responded);
  context.on("requestfailed", failed);
  return {
    reportFailure: async (
      error: unknown,
      refreshExpiresAt?: string,
    ): Promise<ProviderSessionRenewalFailure> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.allSettled(pendingResponses),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 1_000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      const reason =
        status === 401 || status === 403
          ? "authorization"
          : transport !== null
            ? "transport"
            : status !== null && status >= 500
              ? "unavailable"
              : error instanceof AgentFailure &&
                  error.code === "provider_sign_in_required"
                ? "authorization"
                : "unverified";
      const failure = ProviderSessionRenewalFailureSchema.parse({
        errorCode:
          reason === "authorization"
            ? "provider_sign_in_required"
            : "unexpected_failure",
        reason,
        ...(refreshExpiresAt === undefined ? {} : { refreshExpiresAt }),
      });
      // The provider clears its saved login on any refresh exception, including
      // transport failures. A visible sign-in page alone cannot identify why.
      // Never log URLs, headers, bodies, token values or raw browser errors.
      console.error(
        JSON.stringify({
          event: "provider_session_renewal_failed",
          provider: "sydecar",
          code: failure.errorCode,
          refreshRequests: requests,
          refreshStatus: status,
          refreshTransport: transport,
          refreshErrorCode,
          refreshResponseKind,
          reason,
        }),
      );
      return failure;
    },
    dispose: () => {
      context.off("request", requested);
      context.off("response", responded);
      context.off("requestfailed", failed);
    },
  };
}

async function renewSavedSydecarSession(
  context: BrowserContext,
  now = Date.now,
): Promise<ProviderSessionRenewalVerification> {
  // Preserve only an expiry number before the provider can clear its own login
  // after a network exception. This is a retry horizon, never proof of access.
  await context.addInitScript(() => {
    if (location.origin !== "https://app.sydecar.io") return;
    let expiry: number | null = null;
    try {
      const encoded = localStorage.getItem("refresh_token")?.split(".")[1];
      if (encoded !== undefined) {
        const payload: unknown = JSON.parse(
          atob(encoded.replaceAll("-", "+").replaceAll("_", "/")),
        );
        if (
          typeof payload === "object" &&
          payload !== null &&
          "exp" in payload &&
          typeof payload.exp === "number" &&
          Number.isSafeInteger(payload.exp)
        )
          expiry = payload.exp;
      }
    } catch {
      /* Missing metadata cannot authorize extra retries. */
    }
    Object.defineProperty(window, "__keelRenewalExpiry", {
      value: expiry,
      configurable: true,
    });
  });
  const observation = observeSydecarRefresh(
    context,
    (request) =>
      controlledPages.get(context)?.pages.has(request.frame().page()) === true,
  );
  try {
    return await verifySydecarSessionRenewal(context, now);
  } catch (error) {
    const page = [...(controlledPages.get(context)?.pages ?? [])].find(
      (candidate) =>
        !candidate.isClosed() &&
        new URL(candidate.url()).origin === PROVIDERS.sydecar.origin,
    );
    const value: unknown = await page
      ?.evaluate(
        () =>
          (window as unknown as { __keelRenewalExpiry?: unknown })
            .__keelRenewalExpiry,
      )
      .catch(() => undefined);
    const expiry = z
      .number()
      .int()
      .nonnegative()
      .max(253_402_300_799)
      .safeParse(value);
    const refreshExpiresAt = expiry.success
      ? new Date(expiry.data * 1_000).toISOString()
      : undefined;
    throw new SessionRenewalFailure(
      await observation.reportFailure(error, refreshExpiresAt),
    );
  } finally {
    observation.dispose();
  }
}

function readSydecarSessionExpiry() {
  // Keep this callback self-contained: tsx adds a Node-side __name helper
  // to nested named functions, which is unavailable in the provider page.
  const result: { access: number | null; refresh: number | null } = {
    access: null,
    refresh: null,
  };
  for (const [kind, key] of [
    ["access", "auth_token"],
    ["refresh", "refresh_token"],
  ] as const) {
    try {
      const token = localStorage.getItem(key);
      if (token === null) continue;
      const encoded = token.split(".")[1];
      if (encoded === undefined) continue;
      const payload: unknown = JSON.parse(
        atob(encoded.replaceAll("-", "+").replaceAll("_", "/")),
      );
      if (
        typeof payload !== "object" ||
        payload === null ||
        !("exp" in payload)
      )
        continue;
      result[kind] =
        typeof payload.exp === "number" && Number.isSafeInteger(payload.exp)
          ? payload.exp
          : null;
    } catch {
      // Missing or malformed expiry stays unverified.
    }
  }
  // Only expiry metadata crosses the browser boundary. Tokens and other
  // account claims stay inside the existing dedicated Chrome profile.
  return result;
}

function verifySydecarExpiry(
  value: unknown,
  timestamp: number,
  exhausted: boolean,
) {
  const expiry = SessionExpirySchema.parse(value);
  if (expiry.refresh !== null && expiry.refresh <= timestamp)
    throw new AgentFailure("provider_sign_in_required");
  if (
    exhausted ||
    expiry.access === null ||
    expiry.access <= timestamp ||
    expiry.refresh === null ||
    expiry.refresh < timestamp + 8 * 60 * 60
  ) {
    // A ready cached shell does not prove renewal. Require enough actual
    // provider-issued lifetime for the next six-hour check plus discovery.
    throw new AgentFailure("unexpected_failure");
  }
  return expiry.refresh;
}

async function verifySydecarSessionRenewal(
  context: BrowserContext,
  now: () => number,
): Promise<ProviderSessionRenewalVerification> {
  let admittedRequests = 0;
  let exhausted = false;
  const admit = async (route: Route) => {
    if (admittedRequests >= SESSION_RENEWAL_REQUEST_LIMIT) {
      exhausted = true;
      await route.abort("blockedbyclient").catch(() => undefined);
      return;
    }
    admittedRequests++;
    await route.fallback().catch(() => undefined);
  };
  // The provider's ordinary application performs its own token refresh. We do
  // not replay credentials, rewrite expiry, or simulate human activity. Bound
  // all page, API, asset and auxiliary requests for this maintenance operation.
  await context.route("**/*", admit);
  // Keep the cap attached through shutdown. Removing it before Browser.close
  // would allow late provider timers to start unbudgeted requests.
  const page = await portfolioPage(context, "sydecar");
  await requireProviderPageReady(page, "sydecar");
  const expiry = SessionExpirySchema.parse(
    await page.evaluate(readSydecarSessionExpiry),
  );
  const timestamp = now() / 1_000;
  const refresh = verifySydecarExpiry(expiry, timestamp, exhausted);
  console.info(
    JSON.stringify({
      event: "provider_session_renewal_verified",
      provider: "sydecar",
      admittedRequests,
      refreshRemainingSeconds: Math.floor(refresh - timestamp),
    }),
  );
  return ProviderSessionRenewalVerificationSchema.parse({
    refreshExpiresAt: new Date(refresh * 1_000).toISOString(),
  });
}

async function withRenewalDeadline<T>(operation: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new AgentFailure("unexpected_failure")),
          120_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function checkSessionRenewal(
  keelOrigin: URL,
  authorization = readMacAgentAuthorization(keelOrigin, "sydecar"),
  useBrowser = withProviderBrowser,
  renew: (
    context: BrowserContext,
  ) => Promise<ProviderSessionRenewalVerification | void> = renewSavedSydecarSession,
): Promise<void> {
  const prefix = agentPath("sydecar", "/mac-agent/session-renewal");
  const response = await macAgentApi(authorization, `${prefix}/lease`, {
    method: "POST",
  });
  if (response.status !== 200) throw new AgentFailure("unexpected_failure");
  const { renewal } = ProviderSessionRenewalLeaseSchema.parse(response.body);
  if (renewal === null) return;
  let failure: ProviderSessionRenewalFailure | null = null;
  let verification: ProviderSessionRenewalVerification | void = undefined;
  try {
    verification = await useBrowser("sydecar", keelOrigin, (context) =>
      withRenewalDeadline(() => renew(context)),
    );
  } catch (error) {
    failure =
      error instanceof SessionRenewalFailure
        ? error.failure
        : {
            errorCode:
              error instanceof AgentFailure &&
              error.code === "provider_sign_in_required"
                ? "provider_sign_in_required"
                : "unexpected_failure",
          };
  }
  const completion = await macAgentApi(
    authorization,
    `${prefix}/${failure === null ? "complete" : "fail"}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Keel-Agent-Lease": renewal.leaseToken,
      },
      ...(failure === null
        ? verification === undefined
          ? {}
          : { body: JSON.stringify(verification) }
        : { body: JSON.stringify(failure) }),
    },
  );
  if (completion.status !== 200) throw new AgentFailure("unexpected_failure");
  z.object({ version: z.literal(1) })
    .strict()
    .parse(completion.body);
  if (failure !== null) throw new SessionRenewalFailure(failure);
}

function xml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

type LaunchAgentPlistOptions = {
  keelOrigin: URL;
  logDirectory: string;
  nodeExecutable: string;
  pnpmCli: string;
  provider: ProviderPortfolioAgentProvider;
  repositoryRoot: string;
  scriptPath: string;
};

function buildLaunchAgentPlist(options: LaunchAgentPlistOptions): string {
  const paths = providerPaths(options.provider, options.keelOrigin);
  const arguments_ = [
    options.nodeExecutable,
    options.pnpmCli,
    "exec",
    "tsx",
    options.scriptPath,
    "once",
    "--provider",
    options.provider,
    "--keel-url",
    options.keelOrigin.origin,
  ];
  const argumentXml = arguments_
    .map((argument) => `      <string>${xml(argument)}</string>`)
    .join("\n");
  const environmentPath = [
    path.dirname(options.nodeExecutable),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
  ].join(path.delimiter);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key>
    <string>${paths.launchAgentLabel}</string>
    <key>ProgramArguments</key>
    <array>
${argumentXml}
    </array>
    <key>EnvironmentVariables</key>
    <dict>
      <key>PATH</key>
      <string>${xml(environmentPath)}</string>
    </dict>
    <key>WorkingDirectory</key>
    <string>${xml(options.repositoryRoot)}</string>
    <key>RunAtLoad</key>
    <true/>
    <key>StartInterval</key>
    <integer>${(options.provider === "sydecar" ? 60 * 60 : DAILY_CHECK_INTERVAL_SECONDS).toString()}</integer>
    <key>ProcessType</key>
    <string>Background</string>
    <key>StandardOutPath</key>
    <string>${xml(path.join(options.logDirectory, `${options.provider}-agent-${paths.instanceId}.log`))}</string>
    <key>StandardErrorPath</key>
    <string>${xml(path.join(options.logDirectory, `${options.provider}-agent-${paths.instanceId}.error.log`))}</string>
  </dict>
</plist>
`;
}

async function installLaunchAgent(
  keelOrigin: URL,
  provider: ProviderPortfolioAgentProvider,
): Promise<void> {
  if (process.platform !== "darwin") {
    throw new Error("The background agent installer currently supports macOS.");
  }
  const pnpmCli = process.env.npm_execpath;
  if (pnpmCli === undefined || !(await fileExists(pnpmCli))) {
    throw new Error(
      "Run setup through pnpm so Keel can install the background agent.",
    );
  }
  const paths = providerPaths(provider, keelOrigin);
  const scriptPath = fileURLToPath(import.meta.url);
  const repositoryRoot = path.resolve(path.dirname(scriptPath), "..");
  await mkdir(path.dirname(paths.launchAgentPath), { recursive: true });
  const logDirectory = agentLogDirectory({ platform: "darwin" });
  await mkdir(logDirectory, { mode: 0o700, recursive: true });
  const plist = buildLaunchAgentPlist({
    keelOrigin,
    logDirectory,
    nodeExecutable: process.execPath,
    pnpmCli,
    provider,
    repositoryRoot,
    scriptPath,
  });
  await writeFile(paths.launchAgentPath, plist, { mode: 0o600 });
  await chmod(paths.launchAgentPath, 0o600);

  const getuid = process.getuid;
  if (getuid === undefined) {
    throw new Error("macOS user identity is unavailable.");
  }
  const domain = `gui/${getuid().toString()}`;
  spawnSync("launchctl", ["bootout", domain, paths.launchAgentPath], {
    stdio: "ignore",
  });
  const bootstrap = spawnSync(
    "launchctl",
    ["bootstrap", domain, paths.launchAgentPath],
    { encoding: "utf8" },
  );
  if (bootstrap.status !== 0) {
    throw new Error(
      bootstrap.stderr.trim() ||
        "macOS could not install the background agent.",
    );
  }
  await retireMatchingLegacyLaunchAgent(
    domain,
    paths.legacyLaunchAgentPath,
    keelOrigin,
  );
}

async function installLinuxService(
  keelOrigin: URL,
  provider: ProviderPortfolioAgentProvider,
): Promise<string> {
  const tsxCli = fileURLToPath(import.meta.resolve("tsx/cli"));
  if (!(await fileExists(tsxCli))) {
    throw new Error(
      "Run make bootstrap so Keel can install the background agent.",
    );
  }
  const scriptPath = fileURLToPath(import.meta.url);
  const repositoryRoot = path.resolve(path.dirname(scriptPath), "..");
  const paths = providerPaths(provider, keelOrigin, "linux");
  const chromePath = await chromeExecutable();
  const xdgConfigHome = process.env.XDG_CONFIG_HOME?.trim();
  const xdgStateHome = process.env.XDG_STATE_HOME?.trim();
  return installSystemdAgentService({
    appDirectory: paths.appDirectory,
    chromePath,
    credentialDirectory: path.dirname(
      linuxAgentAuthorizationPath(keelOrigin, provider),
    ),
    inaccessibleCredentialDirectories:
      linuxAgentSiblingAuthorizationDirectories(keelOrigin, provider),
    instanceId: paths.instanceId,
    keelOrigin,
    label: PROVIDERS[provider].label,
    nodeExecutable: process.execPath,
    platform: "linux",
    providerArgument: provider,
    repositoryRoot,
    scriptPath,
    target: provider,
    tsxCli,
    ...(xdgConfigHome ? { xdgConfigHome } : {}),
    ...(xdgStateHome ? { xdgStateHome } : {}),
  });
}

async function installBackgroundAgent(
  keelOrigin: URL,
  provider: ProviderPortfolioAgentProvider,
): Promise<string | null> {
  if (process.platform === "darwin") {
    await installLaunchAgent(keelOrigin, provider);
    return null;
  }
  if (process.platform === "linux") {
    return installLinuxService(keelOrigin, provider);
  }
  throw new Error("Keel portfolio agents support macOS and Linux only.");
}

async function setup(
  keelOrigin: URL,
  provider: ProviderPortfolioAgentProvider,
): Promise<void> {
  if (process.platform === "linux") {
    validateLinuxSystemdUser(undefined, {
      systemUserName: linuxSystemAgentLayout(keelOrigin, provider).user,
    });
    await validateProviderBrowserRuntime();
  }
  await completeProviderSignIn(provider, keelOrigin);
  await withProviderBrowser(provider, keelOrigin, async (context) => {
    const portfolio = await portfolioPage(context, provider);
    await portfolio.bringToFront();
    console.info(
      `Checking the ${PROVIDERS[provider].label} session from the first Chrome window.`,
    );

    const keel = await keelPage(context, keelOrigin);
    await keel.bringToFront();
    console.info("Checking the Keel session from the first Chrome window.");
    await validateSetupSessions(portfolio, keel, keelOrigin, provider);
    const authorization = await authorize(keel, provider);
    storeMacAgentAuthorization(keelOrigin, authorization);
    const account = await verifiedProviderGoogleAccount(portfolio, provider);
    if (account !== null)
      await storeProviderGoogleAccount(
        providerPaths(provider, keelOrigin).appDirectory,
        provider,
        account,
      );
  });
  // Finish saving and closing the setup browser before starting its worker.
  const linuxUnit = await installBackgroundAgent(keelOrigin, provider);
  if (linuxUnit === null) {
    console.info(
      `${PROVIDERS[provider].label} updates are ready for ${keelOrigin.origin}. The credential is in macOS Keychain, and Keel will check once daily without another Keel sign-in. Run make provider-agent-run PROVIDER=${provider} KEEL_URL=${keelOrigin.origin} for an immediate update.`,
    );
  } else {
    console.info(
      `${PROVIDERS[provider].label} updates are ready for ${keelOrigin.origin}. The credential is stored for this Linux user, and ${linuxUnit} will stay available for reconnects and check for updates once daily. Run make provider-agent-run PROVIDER=${provider} KEEL_URL=${keelOrigin.origin} for an immediate update.`,
    );
  }
}

async function runLocally(
  keelOrigin: URL,
  provider: ProviderPortfolioAgentProvider,
): Promise<void> {
  const authorization = readMacAgentAuthorization(keelOrigin, provider);
  const requested = await requestRun(authorization, provider);
  if (requested.status === "running") {
    console.info(`${PROVIDERS[provider].label} update is already in progress.`);
    return;
  }
  if (!(await pollOnce(keelOrigin, provider, authorization))) {
    console.info(
      `${PROVIDERS[provider].label} update is queued for another agent check.`,
    );
    return;
  }
  console.info(
    `${PROVIDERS[provider].label} update is in Keel and ready for review.`,
  );
}

async function handleManagedReconnect(
  keelOrigin: URL,
  provider: ProviderPortfolioAgentProvider,
  authorization: MacAgentAuthorization,
  session: NonNullable<
    Awaited<ReturnType<typeof leaseProviderBrowserSession>>["session"]
  >,
): Promise<boolean> {
  await closeControlledChrome(provider, keelOrigin);
  const paths = providerPaths(provider, keelOrigin, "linux");
  const config = PROVIDERS[provider];
  let remoteContext: BrowserContext | null = null;
  const expectedHash = await readProviderGoogleAccount(
    paths.appDirectory,
    provider,
  );
  let recovery: ReturnType<typeof createProviderGoogleRecovery> | undefined;
  let interactiveHash: string | null | undefined;
  let result: "connected" | "terminated";
  try {
    result = await runProviderBrowserSession({
      appDirectory: paths.appDirectory,
      authorization,
      chromePath: await chromeExecutable({ platform: "linux" }),
      isProviderReady: async (endpointUrl) => {
        if (remoteContext?.browser()?.isConnected() !== true) {
          const browser = await chromium.connectOverCDP(endpointUrl, {
            noDefaults: true,
          });
          remoteContext = browser.contexts()[0] ?? null;
        }
        const context = remoteContext;
        if (context === null) {
          return false;
        }
        const page =
          pageAtOrigin(context, config.origin) ?? context.pages()[0] ?? null;
        if (page === null) return false;
        recovery ??= createProviderGoogleRecovery({
          provider,
          context,
          expectedHash,
          interactive: true,
          deadline: Date.parse(session.expiresAt),
          isReady: (candidate) => providerPageReadyNow(candidate, provider),
          needsInput: (candidate) => providerSignInVisible(candidate, provider),
        });
        const state = await recovery.check(page);
        if (state === "unavailable")
          throw new ProviderBrowserRuntimeError(
            "browser_unavailable",
            "Provider sign-in recovery could not be verified.",
          );
        if (state === "ready") interactiveHash = recovery.accountHash;
        return state === "ready";
      },
      label: config.label,
      lease: session,
      profileDirectory: paths.profileDirectory,
      provider,
      startUrl: config.portfolioUrl,
      verifySavedSession: () =>
        verifySavedProviderSession(keelOrigin, provider, interactiveHash),
    });
  } finally {
    await recovery?.dispose();
  }
  if (result === "connected") {
    let updateAuthorization = authorization;
    try {
      const replacement = await rotateProviderAgentAuthorization(
        authorization,
        provider,
      );
      storeMacAgentAuthorization(keelOrigin, replacement);
      updateAuthorization = replacement;
    } catch {
      console.error(
        JSON.stringify({
          event: "provider_portfolio_agent_rotation_deferred",
          provider,
        }),
      );
    }
    await requestRun(updateAuthorization, provider).catch(() => undefined);
    return true;
  }
  return false;
}

async function serve(
  command: "once" | "serve",
  keelOrigin: URL,
  provider: ProviderPortfolioAgentProvider,
): Promise<void> {
  if (command === "once") {
    await pollOnce(keelOrigin, provider);
    if (provider === "sydecar") await checkSessionRenewal(keelOrigin);
    return;
  }
  await runProviderAgentPolling({
    ...(provider === "sydecar"
      ? { checkSessionRenewal: () => checkSessionRenewal(keelOrigin) }
      : {}),
    updateIntervalMs: POLL_INTERVAL_MS,
    checkReconnect: async () => {
      const authorization = readMacAgentAuthorization(keelOrigin, provider);
      const reconnect = await leaseProviderBrowserSession(
        authorization,
        provider,
      );
      if (reconnect.session === null) {
        return "idle";
      }
      return (await handleManagedReconnect(
        keelOrigin,
        provider,
        authorization,
        reconnect.session,
      ))
        ? "connected"
        : "handled";
    },
    checkUpdates: async () => {
      await pollOnce(keelOrigin, provider);
    },
    onError: (error) => {
      const code =
        error instanceof MacAgentAccessError
          ? "mac_access_required"
          : error instanceof ProviderBrowserRuntimeError
            ? error.code
            : error instanceof AgentFailure
              ? error.code
              : "unexpected_failure";
      console.error(
        JSON.stringify({
          event: "provider_portfolio_agent_poll_failed",
          provider,
          code,
        }),
      );
      return error instanceof MacAgentAccessError
        ? "authorization"
        : "retryable";
    },
  });
}

async function main(): Promise<void> {
  await import("./require-hybrid-tls");
  const options = parseOptions(process.argv.slice(2));
  if (options.command === "setup") {
    await setup(options.keelOrigin, options.provider);
    return;
  }
  if (options.command === "run") {
    await runLocally(options.keelOrigin, options.provider);
    return;
  }
  await serve(options.command, options.keelOrigin, options.provider);
}

export const __providerPortfolioMacAgentTest = {
  AgentFailure,
  observeSydecarRefresh,
  readSydecarSessionExpiry,
  verifySydecarExpiry,
  SessionRenewalFailure,
  queuedUpdatePollIntervalMs: POLL_INTERVAL_MS,
  lease,
  keelPage,
  pollOnce,
  closeControlledChrome,
  withProviderBrowser,
  checkSessionRenewal,
  renewSavedSydecarSession,
  withRenewalDeadline,
  buildLaunchAgentPlist,
  captureSydecar,
  captureTokenfolio,
  chromeProcessIdsForProfile,
  formatUsdMinor,
  formatPercentagePpm,
  manualSetupChromeArguments,
  openSydecarRow,
  parseOptions,
  parseProviderDate,
  parsePercentagePpm,
  parseUsdMinor,
  portfolioPage,
  providerPageReady,
  providerPageReadyNow,
  providerSignInVisible,
  requireProviderPageReady,
  providerPaths,
  rowsToCsv,
  tokenfolioHistory,
  tokenfolioActiveHoldingStatus,
  tokenfolioTabCount,
};

const entrypoint = process.argv[1];
if (
  entrypoint !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(entrypoint)).href
) {
  void main().then(
    () => process.exit(0),
    (error: unknown) => {
      const code =
        error instanceof MacAgentAccessError
          ? "mac_access_required"
          : error instanceof AgentFailure
            ? error.code
            : "unexpected_failure";
      console.error(
        JSON.stringify({ event: "provider_portfolio_agent_failed", code }),
      );
      process.exit(1);
    },
  );
}

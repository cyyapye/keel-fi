import { prove } from "./test-support/prove";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { PLAID_INVESTMENTS_DAILY_SYNC_CRON } from "../packages/connectors/src/plaid-investments-schedule";

import {
  PreviewDeploymentEnvironmentSchema,
  macAgentApiOrigin,
  plaidWebhookUrl,
  writePreviewApiSecrets,
  writePreviewBackupPassphrase,
  writePreviewDeploymentFiles,
} from "./preview-deployment-config";

const temporaryDirectories: string[] = [];

const syntheticDailyFeed = JSON.stringify({
  apiKey: "synthetic-daily-feed-key",
  householdId: "hh_demo",
  exposureId: "8ac48cd8-9f31-40b7-8623-146960dacd8f",
  basisKey: "reviewed-cedar-common",
  listing: {
    company: "Cedar Robotics",
    issuerId: "0000000001",
    ticker: "CDR",
    venue: "Nasdaq",
    shareClass: "Class A",
    firstSession: "2026-11-19",
    identitySourceUrl: "https://example.test/cedar/filing",
  },
});
function environment(root: string): NodeJS.ProcessEnv {
  return {
    CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
    CLOUDFLARE_API_TOKEN: "synthetic-cloudflare-token-for-tests",
    GITHUB_SHA: "b".repeat(40),
    KEEL_PREVIEW_ACCESS_AUD: "synthetic-preview-audience",
    KEEL_PREVIEW_ACCESS_CLIENT_ID: "synthetic-preview-service-token.access",
    KEEL_PREVIEW_ACCESS_CLIENT_SECRET:
      "synthetic-preview-service-secret-for-tests",
    KEEL_PREVIEW_ACCESS_TEAM_DOMAIN: "team.example.com",
    KEEL_PREVIEW_API_WORKER: "keel-preview-api",
    KEEL_PREVIEW_BACKUP_PASSPHRASE:
      "synthetic-preview-backup-passphrase-for-tests",
    KEEL_PREVIEW_D1_ID: "00000000-0000-4000-8000-000000000001",
    KEEL_PREVIEW_D1_NAME: "keel-preview",
    KEEL_PREVIEW_DEPLOYMENT_SMOKE_TOKEN:
      "synthetic-preview-smoke-token-for-tests",
    KEEL_PREVIEW_CONNECTOR_CREDENTIAL_KEY: "a".repeat(43),
    KEEL_PREVIEW_PLAID_CLIENT_ID: "synthetic-plaid-client-id",
    KEEL_PREVIEW_PLAID_ENVIRONMENT: "sandbox",
    KEEL_PREVIEW_PLAID_REDIRECT_URI:
      "https://keel-preview.example.com/holdings",
    KEEL_PREVIEW_PLAID_SECRET: "synthetic-plaid-secret",
    KEEL_PREVIEW_ALPHA_VANTAGE_PERSONAL_FEED: syntheticDailyFeed,
    KEEL_PREVIEW_MASSIVE_API_KEY: "synthetic-massive-key",
    KEEL_PREVIEW_BRAVE_SEARCH_API_KEY: "synthetic-website-search-key",
    KEEL_PREVIEW_QUEUE: "keel-preview-ingestion",
    KEEL_PREVIEW_QUEUE_DLQ: "keel-preview-ingestion-dlq",
    KEEL_PREVIEW_R2_BUCKET: "keel-preview-private-documents",
    KEEL_PREVIEW_URL: "https://keel-preview.example.com",
    KEEL_PREVIEW_WEB_WORKER: "keel-preview-web",
    RUNNER_TEMP: join(root, "runner-temp"),
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((path) => rm(path, { force: true, recursive: true })),
  );
});

describe("preview deployment configuration", () => {
  it("derives a dedicated same-zone webhook hostname", () => {
    expect(
      plaidWebhookUrl(new URL("https://keel-preview.example.com")).href,
    ).toBe("https://keel-preview-webhooks.example.com/webhooks/plaid");
    expect(() =>
      plaidWebhookUrl(new URL(`https://${"a".repeat(60)}.example.com`)),
    ).toThrow();
    expect(
      macAgentApiOrigin(new URL("https://keel-preview.example.com")).href,
    ).toBe("https://keel-preview-agents.example.com/");
  });

  it("fails closed on a non-origin preview URL or partial Git SHA", ({
    task,
  }) => {
    const enabled = environment("/tmp/unused");
    enabled.KEEL_PREVIEW_PLAID_WEBHOOK_ENABLED = "true";
    expect(PreviewDeploymentEnvironmentSchema.safeParse(enabled).success).toBe(
      true,
    );
    for (const key of Object.keys(enabled)) {
      if (
        key.startsWith("KEEL_PREVIEW_PLAID_") &&
        key !== "KEEL_PREVIEW_PLAID_WEBHOOK_ENABLED"
      )
        delete enabled[key];
    }
    delete enabled.KEEL_PREVIEW_CONNECTOR_CREDENTIAL_KEY;
    prove(
      { task },
      "An enabled webhook deploys without any Plaid credentials",
      "The Preview schema is the last boundary before generation of deployed bindings",
      PreviewDeploymentEnvironmentSchema.safeParse(enabled).success,
      true,
      (value) => {
        expect(value).toBe(false);
      },
    );
    const invalid = environment("/tmp/unused");
    invalid.GITHUB_SHA = "abc123";
    invalid.KEEL_PREVIEW_URL = "https://keel-preview.example.com/path";

    expect(PreviewDeploymentEnvironmentSchema.safeParse(invalid).success).toBe(
      false,
    );

    const grant = environment("/tmp/unused");
    grant.KEEL_PREVIEW_AGENT_READ_SERVICE_SUBJECT = "a".repeat(32) + ".access";
    expect(PreviewDeploymentEnvironmentSchema.safeParse(grant).success).toBe(
      false,
    );
    grant.KEEL_PREVIEW_AGENT_READ_HOUSEHOLD_ID = "hh_demo";
    expect(PreviewDeploymentEnvironmentSchema.safeParse(grant).success).toBe(
      true,
    );
    const writer = {
      ...grant,
      KEEL_PREVIEW_AGENT_GOAL_WRITE_SERVICE_SUBJECT: "b".repeat(32) + ".access",
    };
    expect(PreviewDeploymentEnvironmentSchema.safeParse(writer).success).toBe(
      false,
    );
    const complete = {
      ...writer,
      KEEL_PREVIEW_AGENT_GOAL_WRITE_HOUSEHOLD_ID: "hh_demo",
    };
    expect(PreviewDeploymentEnvironmentSchema.safeParse(complete).success).toBe(
      true,
    );
    expect(
      PreviewDeploymentEnvironmentSchema.safeParse({
        ...complete,
        KEEL_PREVIEW_AGENT_GOAL_WRITE_SERVICE_SUBJECT:
          grant.KEEL_PREVIEW_AGENT_READ_SERVICE_SUBJECT,
      }).success,
    ).toBe(false);
    grant.KEEL_PREVIEW_ACCESS_CLIENT_ID =
      grant.KEEL_PREVIEW_AGENT_READ_SERVICE_SUBJECT;
    expect(PreviewDeploymentEnvironmentSchema.safeParse(grant).success).toBe(
      false,
    );

    const partialConnector = environment("/tmp/unused");
    delete partialConnector.KEEL_PREVIEW_PLAID_SECRET;
    expect(
      PreviewDeploymentEnvironmentSchema.safeParse(partialConnector).success,
    ).toBe(false);

    const invalidUsagePlan = environment("/tmp/unused");
    invalidUsagePlan.KEEL_PREVIEW_PLAID_CASH_USAGE_PLAN = "unlimited";
    expect(
      PreviewDeploymentEnvironmentSchema.safeParse(invalidUsagePlan).success,
    ).toBe(false);
  });

  it("generates complete private Wrangler configuration outside tracked files", async ({
    task,
  }) => {
    const root = await mkdtemp(join(tmpdir(), "keel-preview-config-"));
    temporaryDirectories.push(root);

    const service = "d".repeat(32) + ".access";
    const jobs = {
      ...environment(root),
      KEEL_PREVIEW_JOBS_SERVICE_SUBJECT: service,
    };
    expect(PreviewDeploymentEnvironmentSchema.safeParse(jobs).success).toBe(
      false,
    );
    const active = { ...jobs, KEEL_PREVIEW_JOBS_HOUSEHOLD_ID: "hh_demo" };
    expect(
      PreviewDeploymentEnvironmentSchema.safeParse({
        ...active,
        KEEL_PREVIEW_ACCESS_CLIENT_ID: service,
      }).success,
    ).toBe(false);
    expect(
      PreviewDeploymentEnvironmentSchema.safeParse({
        ...active,
        KEEL_PREVIEW_AGENT_READ_SERVICE_SUBJECT: service,
        KEEL_PREVIEW_AGENT_READ_HOUSEHOLD_ID: "hh_demo",
      }).success,
    ).toBe(false);
    const paths = await writePreviewDeploymentFiles(active, root);
    await writePreviewApiSecrets(environment(root));
    const apiConfig = JSON.parse(await readFile(paths.apiConfigPath, "utf8"));
    const webConfig = JSON.parse(await readFile(paths.webConfigPath, "utf8"));
    const apiSecrets = JSON.parse(await readFile(paths.apiSecretsPath, "utf8"));

    expect(apiConfig.vars).toMatchObject({
      JOBS_SERVICE_SUBJECT: service,
      JOBS_HOUSEHOLD_ID: "hh_demo",
    });
    expect(webConfig.vars).not.toHaveProperty("JOBS_SERVICE_SUBJECT");
    const { z } = await import("zod");
    const limits = z
      .array(
        z.object({
          name: z.string(),
          namespace_id: z.string().regex(/^[1-9][0-9]*$/),
          simple: z.object({ limit: z.number().int(), period: z.literal(60) }),
        }),
      )
      .parse(apiConfig.ratelimits);
    expect(new Set(limits.map((rule) => rule.namespace_id)).size).toBe(
      limits.length,
    );
    const budgets = Object.fromEntries(
      limits.map((rule) => [rule.name, rule.simple.limit]),
    );
    prove(
      { task },
      "A deployment applies a read allowance to OAuth registration",
      "Generated Preview settings are the source of the deployed one-minute budgets",
      budgets,
      { ...budgets, SENSITIVE_LIMITER: 300 },
      (value) => {
        expect(value).toEqual({
          APP_ACCESS_LIMITER: 60,
          MACHINE_LIMITER: 120,
          READ_LIMITER: 300,
          WRITE_LIMITER: 30,
          TOKEN_LIMITER: 20,
          SENSITIVE_LIMITER: 5,
        });
      },
    );
    expect(apiConfig).toMatchObject({
      name: "keel-preview-api",
      workers_dev: false,
      preview_urls: false,
      vars: {
        ENVIRONMENT: "preview",
        PERSONAL_DAILY_PRICES_ENABLED: "true",
        DEPLOYED_GIT_SHA: "b".repeat(40),
        INVESTMENTS_NEW_CONNECTIONS_ENABLED: "true",
        MAC_AGENT_API_ORIGIN: "https://keel-preview-agents.example.com",
        APP_ACCESS_API_ORIGIN: "https://keel-preview-agents.example.com",
        APP_ACCESS_WEB_ORIGIN: "https://keel-preview.example.com",
        PLAID_WEBHOOK_ENABLED: "false",
        PLAID_WEBHOOK_URL:
          "https://keel-preview-webhooks.example.com/webhooks/plaid",
        PLAID_CASH_USAGE_PLAN: "paid",
      },
      compatibility_flags: ["global_fetch_strictly_public", "nodejs_compat"],
      secrets: {
        required: [
          "ACCESS_AUD",
          "ACCESS_TEAM_DOMAIN",
          "DEPLOYMENT_SMOKE_TOKEN",
          "MASSIVE_PERSONAL_FEED",
          "BRAVE_SEARCH_API_KEY",
          "CONNECTOR_CREDENTIAL_KEY",
          "PLAID_CLIENT_ID",
          "PLAID_ENVIRONMENT",
          "PLAID_REDIRECT_URI",
          "PLAID_SECRET",
        ],
      },
      version_metadata: { binding: "CF_VERSION_METADATA" },
      queues: {
        consumers: [
          {
            queue: "keel-preview-ingestion",
            dead_letter_queue: "keel-preview-ingestion-dlq",
          },
        ],
      },
      triggers: {
        crons: [PLAID_INVESTMENTS_DAILY_SYNC_CRON, "30 0,1 * * 2-6"],
      },
    });
    expect(webConfig).toMatchObject({
      name: "keel-preview-web",
      routes: [
        { pattern: "keel-preview.example.com" },
        { pattern: "keel-preview-webhooks.example.com" },
        { pattern: "keel-preview-agents.example.com" },
      ],
      services: [{ service: "keel-preview-api" }],
      vars: {
        DEPLOYED_GIT_SHA: "b".repeat(40),
        MAC_AGENT_API_HOST: "keel-preview-agents.example.com",
        PLAID_WEBHOOK_HOST: "keel-preview-webhooks.example.com",
      },
      assets: { run_worker_first: true },
    });
    expect({
      ...apiSecrets,
      MASSIVE_PERSONAL_FEED: JSON.parse(apiSecrets.MASSIVE_PERSONAL_FEED),
    }).toEqual({
      ACCESS_AUD: "synthetic-preview-audience",
      ACCESS_TEAM_DOMAIN: "team.example.com",
      CONNECTOR_CREDENTIAL_KEY: "a".repeat(43),
      DEPLOYMENT_SMOKE_TOKEN: "synthetic-preview-smoke-token-for-tests",
      PLAID_CLIENT_ID: "synthetic-plaid-client-id",
      PLAID_ENVIRONMENT: "sandbox",
      PLAID_REDIRECT_URI: "https://keel-preview.example.com/holdings",
      PLAID_SECRET: "synthetic-plaid-secret",
      MASSIVE_PERSONAL_FEED: {
        ...JSON.parse(syntheticDailyFeed),
        apiKey: "synthetic-massive-key",
      },
      BRAVE_SEARCH_API_KEY: "synthetic-website-search-key",
    });
    expect(JSON.stringify([apiConfig, webConfig])).not.toContain(
      "synthetic-daily-feed-key",
    );
    expect(JSON.stringify(apiConfig)).not.toContain(
      "synthetic-website-search-key",
    );
    expect(JSON.stringify(apiConfig)).not.toContain(
      "synthetic-preview-service-secret-for-tests",
    );
    expect((await stat(paths.apiSecretsPath)).mode & 0o777).toBe(0o600);
    const backup = environment(root);
    await expect(
      stat(join(backup.RUNNER_TEMP!, "keel-preview-backup-passphrase")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      writePreviewBackupPassphrase({
        ...backup,
        KEEL_PREVIEW_BACKUP_PASSPHRASE: "",
      }),
    ).rejects.toThrow();
    const passphrase = await writePreviewBackupPassphrase(backup);
    expect((await stat(passphrase)).mode & 0o777).toBe(0o600);
    const disabled = environment(root);
    delete disabled.KEEL_PREVIEW_MASSIVE_API_KEY;
    await expect(writePreviewDeploymentFiles(disabled, root)).rejects.toThrow(
      "KEEL_PREVIEW_MASSIVE_API_KEY",
    );
    delete disabled.KEEL_PREVIEW_ALPHA_VANTAGE_PERSONAL_FEED;
    await writePreviewDeploymentFiles(disabled, root);
    expect(
      JSON.parse(await readFile(paths.apiConfigPath, "utf8")).vars
        .PERSONAL_DAILY_PRICES_ENABLED,
    ).toBe("false");
  });
});

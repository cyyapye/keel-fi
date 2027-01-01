import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { z } from "zod";

import { DeploymentSmokeResultSchema } from "../apps/api/src/deployment-smoke";
import { dashboardHeaders } from "../apps/web/src/dashboard-security";
import {
  macAgentApiOrigin,
  plaidWebhookUrl,
} from "./preview-deployment-config";
import { readDeploymentVersions } from "./preview-deployment-evidence";

const GitShaSchema = z.string().regex(/^[0-9a-f]{40}$/);
const PreviewUrlSchema = z
  .string()
  .url()
  .transform((value) => new URL(value));
const VersionIdSchema = z.string().min(1).max(128);

const PreviewSmokeEnvironmentSchema = z.object({
  GITHUB_SHA: GitShaSchema,
  KEEL_API_VERSION_ID: VersionIdSchema,
  KEEL_PREVIEW_ACCESS_CLIENT_ID: z.string().min(16).max(512),
  KEEL_PREVIEW_ACCESS_CLIENT_SECRET: z.string().min(32).max(1024),
  KEEL_PREVIEW_DEPLOYMENT_SMOKE_TOKEN: z.string().min(32).max(1024),
  KEEL_PREVIEW_URL: PreviewUrlSchema,
  KEEL_WEB_VERSION_ID: VersionIdSchema,
});

const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.literal("keel-api"),
  deployedGitSha: GitShaSchema,
  workerVersionId: VersionIdSchema,
  workerVersionTag: GitShaSchema,
});

type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

type Delay = (milliseconds: number) => Promise<void>;

class DeploymentVersionMismatch extends Error {}

type EventuallyOptions = {
  attempts?: number;
  shouldRetry?: (error: unknown) => boolean;
};

function accessHeaders(configuration: PreviewSmokeEnvironment): Headers {
  return new Headers({
    "CF-Access-Client-Id": configuration.KEEL_PREVIEW_ACCESS_CLIENT_ID,
    "CF-Access-Client-Secret": configuration.KEEL_PREVIEW_ACCESS_CLIENT_SECRET,
  });
}

async function request(
  fetchImplementation: FetchLike,
  url: URL,
  init: RequestInit = {},
): Promise<Response> {
  return fetchImplementation(url, {
    ...init,
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
}

async function requestHeaders(
  fetchImplementation: FetchLike,
  url: URL,
  init?: RequestInit,
): Promise<Pick<Response, "ok" | "status" | "headers">> {
  const response = await request(fetchImplementation, url, init);
  await response.body?.cancel();
  return response;
}

async function requireSuccessfulResponse(
  response: Response,
  label: string,
): Promise<void> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${label} returned HTTP ${response.status}.`);
  }
}

async function parseJson(response: Response, label: string): Promise<unknown> {
  await requireSuccessfulResponse(response, label);
  try {
    return await response.json();
  } catch {
    throw new Error(`${label} did not return JSON.`);
  }
}

// One failed public request must not leave another in flight when we retry
// a host or start using credentials. Keep these batches small and explicit.
async function checkPublicBatch<T>(
  items: readonly T[],
  probe: (item: T) => Promise<void>,
): Promise<void> {
  const results = await Promise.allSettled(items.map(probe));
  for (const result of results) {
    if (result.status === "rejected") throw result.reason;
  }
}

async function eventually<T>(
  operation: () => Promise<T>,
  delay: Delay,
  options: EventuallyOptions = {},
): Promise<T> {
  const attempts = options.attempts ?? 12;
  const shouldRetry = options.shouldRetry ?? (() => true);
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt < attempts && shouldRetry(error)) {
        await delay(5_000);
      } else {
        break;
      }
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("Preview deployment did not become ready.");
}

type PreviewSmokeEnvironment = z.infer<typeof PreviewSmokeEnvironmentSchema>;

export async function runPreviewDeploymentSmoke(
  rawEnvironment: NodeJS.ProcessEnv,
  fetchImplementation: FetchLike = fetch,
  delay: Delay = (milliseconds) =>
    new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds)),
): Promise<void> {
  const configuration = PreviewSmokeEnvironmentSchema.parse(rawEnvironment);
  const baseUrl = configuration.KEEL_PREVIEW_URL;
  const agentApiOrigin = macAgentApiOrigin(baseUrl);
  const webhookUrl = plaidWebhookUrl(baseUrl);

  await checkPublicBatch(
    [
      { label: "an unauthenticated request", init: {} },
      {
        label: "an invalid service token",
        init: {
          headers: {
            "CF-Access-Client-Id": "invalid.access",
            "CF-Access-Client-Secret": "invalid",
          },
        },
      },
    ],
    async ({ label, init }) => {
      const response = await requestHeaders(fetchImplementation, baseUrl, init);
      if (response.ok) throw new Error(`Cloudflare Access allowed ${label}.`);
    },
  );

  const webhookHostRoot = new URL(webhookUrl);
  webhookHostRoot.pathname = "/";
  const webhookRootResponse = await requestHeaders(
    fetchImplementation,
    webhookHostRoot,
  );
  if (webhookRootResponse.status !== 404) {
    throw new Error("Plaid webhook host exposed an unexpected route.");
  }
  const unsignedWebhookResponse = await requestHeaders(
    fetchImplementation,
    webhookUrl,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    },
  );
  if (![401, 503].includes(unsignedWebhookResponse.status)) {
    throw new Error("Plaid webhook endpoint did not fail closed.");
  }

  await eventually(async () => {
    const agentRootResponse = await requestHeaders(
      fetchImplementation,
      agentApiOrigin,
    );
    if (agentRootResponse.status !== 404) {
      throw new Error("Mac agent host exposed an unexpected route.");
    }
    const metadataResponse = await request(
      fetchImplementation,
      new URL("/.well-known/oauth-authorization-server", agentApiOrigin),
    );
    const metadata = z
      .object({
        issuer: z.string(),
        authorization_endpoint: z.string(),
        token_endpoint: z.string(),
      })
      .parse(await metadataResponse.json());
    if (
      metadataResponse.status !== 200 ||
      metadata.issuer !== agentApiOrigin.origin ||
      metadata.authorization_endpoint !==
        new URL("/oauth/authorize", baseUrl).href ||
      metadata.token_endpoint !== new URL("/oauth/token", agentApiOrigin).href
    )
      throw new Error(
        "App access discovery points to the wrong preview environment.",
      );
    const schemaResponse = await request(
      fetchImplementation,
      new URL("/api/v1/openapi.json", agentApiOrigin),
    );
    const schema = z
      .object({ servers: z.array(z.object({ url: z.string() })) })
      .parse(await schemaResponse.json());
    if (
      schemaResponse.status !== 200 ||
      schema.servers[0]?.url !== new URL("/api/v1", agentApiOrigin).href
    )
      throw new Error(
        "The owner API schema points to the wrong preview environment.",
      );
    await checkPublicBatch(
      [
        ["/api/v1/goals", "GET"],
        ["/mcp", "POST"],
      ] as const,
      async ([path, method]) => {
        const response = await requestHeaders(
          fetchImplementation,
          new URL(path, agentApiOrigin),
          { method },
        );
        if (
          response.status !== 401 ||
          !response.headers
            .get("WWW-Authenticate")
            ?.includes(
              agentApiOrigin.origin +
                "/.well-known/oauth-protected-resource/mcp",
            )
        )
          throw new Error("App access did not require a scoped credential.");
      },
    );
    await checkPublicBatch(
      [
        "/api/automation/angellist/mac-agent/lease",
        "/api/automation/provider-browser/angellist/mac-agent/lease",
        "/api/automation/provider-holdings/tokenfolio/mac-agent/runs/11111111-1111-4111-8111-111111111111/document-manifest",
        "/api/automation/provider-holdings/sydecar/mac-agent/runs/22222222-2222-4222-8222-222222222222/documents",
      ],
      async (pathname) => {
        const unauthenticatedAgentResponse = await requestHeaders(
          fetchImplementation,
          new URL(pathname, agentApiOrigin),
          { method: "POST" },
        );
        if (unauthenticatedAgentResponse.status !== 401) {
          throw new Error(
            "Mac agent endpoint did not require its device token.",
          );
        }
      },
    );
  }, delay);

  // Two independent, credential-free GETs outside both allowlists. The web
  // Worker itself returns 404 here. Require the edge to reject them first.
  await checkPublicBatch(
    [webhookUrl, new URL("/webhooks/plaid", agentApiOrigin)],
    async (url) => {
      const response = await requestHeaders(fetchImplementation, url);
      if (response.status !== 403 || !response.headers.get("cf-ray"))
        throw new Error("Dedicated host firewall check failed.");
    },
  );

  const authenticatedHeaders = accessHeaders(configuration);
  await eventually(async () => {
    const response = await request(
      fetchImplementation,
      new URL("/health", baseUrl),
      { headers: authenticatedHeaders },
    );
    const health = HealthResponseSchema.parse(
      await parseJson(response, "Health smoke"),
    );
    if (
      health.deployedGitSha !== configuration.GITHUB_SHA ||
      health.workerVersionId !== configuration.KEEL_API_VERSION_ID ||
      health.workerVersionTag !== configuration.GITHUB_SHA ||
      response.headers.get("X-Keel-Web-Git-Sha") !== configuration.GITHUB_SHA ||
      response.headers.get("X-Keel-Web-Version-Id") !==
        configuration.KEEL_WEB_VERSION_ID ||
      response.headers.get("X-Keel-Web-Version-Tag") !==
        configuration.GITHUB_SHA
    ) {
      throw new Error("Health smoke reached a different deployed version.");
    }
  }, delay);

  const dashboardResponse = await request(fetchImplementation, baseUrl, {
    headers: authenticatedHeaders,
  });
  await requireSuccessfulResponse(dashboardResponse, "Dashboard smoke");
  for (const [name, expected] of Object.entries(dashboardHeaders)) {
    const value = dashboardResponse.headers.get(name);
    if (
      name === "Content-Security-Policy"
        ? !value?.split(",").some((policy) => policy.trim() === expected)
        : value !== expected
    ) {
      throw new Error(`Dashboard smoke is missing ${name} protection.`);
    }
  }
  if (
    !dashboardResponse.headers
      .get("Cache-Control")
      ?.split(",")
      .some((rule) => rule.trim().toLowerCase() === "no-store")
  ) {
    throw new Error("Dashboard smoke is missing no-store protection.");
  }
  const dashboardHtml = await dashboardResponse.text();
  if (!/<div\s+id=["']root["']>/.test(dashboardHtml)) {
    throw new Error(
      "Dashboard smoke did not return the Keel application shell.",
    );
  }
  const assetPath = dashboardHtml.match(
    /<script[^>]+src=["']([^"']+)["'][^>]*><\/script>/,
  )?.[1];
  if (assetPath === undefined) {
    throw new Error(
      "Dashboard smoke could not identify the application asset.",
    );
  }
  const assetUrl = new URL(assetPath, baseUrl);
  if (assetUrl.origin !== baseUrl.origin) {
    throw new Error(
      "Dashboard smoke resolved an asset outside the preview origin.",
    );
  }
  const assetResponse = await requestHeaders(fetchImplementation, assetUrl, {
    headers: authenticatedHeaders,
  });
  if (!assetResponse.ok)
    throw new Error(
      `Dashboard asset smoke returned HTTP ${assetResponse.status}.`,
    );

  const resourceHeaders = accessHeaders(configuration);
  resourceHeaders.set(
    "X-Keel-Deployment-Smoke-Token",
    configuration.KEEL_PREVIEW_DEPLOYMENT_SMOKE_TOKEN,
  );
  await eventually(
    async () => {
      const resourceResponse = await request(
        fetchImplementation,
        new URL("/api/deployment-smoke", baseUrl),
        { method: "POST", headers: resourceHeaders },
      );
      const resourceSmoke = DeploymentSmokeResultSchema.parse(
        await parseJson(resourceResponse, "Resource smoke"),
      );
      if (
        resourceSmoke.deployedGitSha !== configuration.GITHUB_SHA ||
        resourceSmoke.workerVersionId !== configuration.KEEL_API_VERSION_ID ||
        resourceSmoke.workerVersionTag !== configuration.GITHUB_SHA
      ) {
        throw new DeploymentVersionMismatch(
          "Resource smoke reached a different API deployment.",
        );
      }
    },
    delay,
    {
      attempts: 3,
      shouldRetry: (error) => error instanceof DeploymentVersionMismatch,
    },
  );

  console.info(`Preview smokes passed for ${configuration.GITHUB_SHA}.`);
}

export async function smokeFromDeployment(
  environment: NodeJS.ProcessEnv,
  request?: FetchLike,
): Promise<void> {
  const versions = await readDeploymentVersions(environment);
  await runPreviewDeploymentSmoke(
    {
      ...environment,
      KEEL_API_VERSION_ID: versions.apiVersionId,
      KEEL_WEB_VERSION_ID: versions.webVersionId,
    },
    request,
  );
}

const entrypoint = process.argv[1];
if (
  entrypoint !== undefined &&
  import.meta.url === pathToFileURL(resolve(entrypoint)).href
) {
  await smokeFromDeployment(process.env).catch(() => {
    console.error("Preview verification failed. Private details withheld.");
    process.exitCode = 1;
  });
}

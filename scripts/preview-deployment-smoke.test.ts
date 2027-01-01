import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";
import { prove } from "./test-support/prove";
import { dashboardHeaders } from "../apps/web/src/dashboard-security";

import {
  runPreviewDeploymentSmoke,
  smokeFromDeployment,
} from "./preview-deployment-smoke";

const gitSha = "c".repeat(40);
const applicationHtml = readFileSync(
  new URL("../apps/web/index.html", import.meta.url),
  "utf8",
).replace('src="/src/main.tsx"', 'src="/assets/app.js"');

type FetchImplementation = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

function environment(): NodeJS.ProcessEnv {
  return {
    GITHUB_SHA: gitSha,
    KEEL_API_VERSION_ID: "api-version-1",
    KEEL_PREVIEW_ACCESS_CLIENT_ID: "synthetic-preview-service-token.access",
    KEEL_PREVIEW_ACCESS_CLIENT_SECRET:
      "synthetic-preview-service-secret-for-tests",
    KEEL_PREVIEW_DEPLOYMENT_SMOKE_TOKEN:
      "synthetic-preview-smoke-token-for-tests",
    KEEL_PREVIEW_URL: "https://keel-preview.example.com",
    KEEL_WEB_VERSION_ID: "web-version-1",
  };
}

function successfulFetch(dashboardHtml = applicationHtml) {
  return vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(
      input instanceof Request ? input.url : input.toString(),
    );
    const headers = new Headers(init?.headers);
    if (
      url.pathname === "/webhooks/plaid" &&
      (init?.method ?? "GET") === "GET" &&
      [
        "keel-preview-agents.example.com",
        "keel-preview-webhooks.example.com",
      ].includes(url.hostname)
    )
      return Promise.resolve(
        new Response(null, { status: 403, headers: { "cf-ray": "synthetic" } }),
      );
    if (url.hostname === "keel-preview-webhooks.example.com") {
      return Promise.resolve(
        new Response(null, {
          status: url.pathname === "/webhooks/plaid" ? 401 : 404,
        }),
      );
    }
    if (url.hostname === "keel-preview-agents.example.com") {
      if (url.pathname === "/.well-known/oauth-authorization-server")
        return Promise.resolve(
          Response.json({
            issuer: url.origin,
            authorization_endpoint:
              "https://keel-preview.example.com/oauth/authorize",
            token_endpoint: url.origin + "/oauth/token",
          }),
        );
      if (url.pathname === "/api/v1/openapi.json")
        return Promise.resolve(
          Response.json({ servers: [{ url: url.origin + "/api/v1" }] }),
        );
      if (url.pathname === "/api/v1/goals" || url.pathname === "/mcp")
        return Promise.resolve(
          new Response(null, {
            status: 401,
            headers: {
              "WWW-Authenticate": `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource/mcp"`,
            },
          }),
        );
      const agentPathnames = new Set([
        "/api/automation/angellist/mac-agent/lease",
        "/api/automation/provider-browser/angellist/mac-agent/lease",
        "/api/automation/provider-holdings/tokenfolio/mac-agent/runs/11111111-1111-4111-8111-111111111111/document-manifest",
        "/api/automation/provider-holdings/sydecar/mac-agent/runs/22222222-2222-4222-8222-222222222222/documents",
      ]);
      return Promise.resolve(
        new Response(null, {
          status: agentPathnames.has(url.pathname) ? 401 : 404,
        }),
      );
    }
    const authenticated =
      headers.get("CF-Access-Client-Id") ===
        "synthetic-preview-service-token.access" &&
      headers.get("CF-Access-Client-Secret") ===
        "synthetic-preview-service-secret-for-tests";
    if (!authenticated) {
      return Promise.resolve(new Response(null, { status: 403 }));
    }
    if (url.pathname === "/health") {
      return Promise.resolve(
        Response.json(
          {
            status: "ok",
            service: "keel-api",
            deployedGitSha: gitSha,
            workerVersionId: "api-version-1",
            workerVersionTag: gitSha,
          },
          {
            headers: {
              "X-Keel-Web-Git-Sha": gitSha,
              "X-Keel-Web-Version-Id": "web-version-1",
              "X-Keel-Web-Version-Tag": gitSha,
            },
          },
        ),
      );
    }
    if (url.pathname === "/api/deployment-smoke") {
      return Promise.resolve(
        Response.json({
          status: "ok",
          service: "keel-api",
          deployedGitSha: gitSha,
          workerVersionId: "api-version-1",
          workerVersionTag: gitSha,
          checks: {
            alpha: true,
            d1: true,
            queue: true,
            r2: true,
            issuerLookup: true,
          },
        }),
      );
    }
    if (url.pathname.startsWith("/assets/")) {
      return Promise.resolve(
        new Response("export {};", {
          headers: { "Content-Type": "text/javascript" },
        }),
      );
    }
    return Promise.resolve(
      new Response(dashboardHtml, {
        headers: {
          ...dashboardHeaders,
          "Content-Type": "text/html",
          "Cache-Control": "private, no-store",
        },
      }),
    );
  });
}

describe("preview deployment runtime verification", () => {
  it("checks Access, dashboard assets, resources, and both exact Worker versions", async ({
    task,
  }) => {
    const fetchImplementation = successfulFetch();
    const directory = await mkdtemp(join(tmpdir(), "keel-smoke-"));
    try {
      const env = environment();
      for (const kind of ["API", "WEB"]) {
        const file = join(directory, kind + ".jsonl");
        const worker = "synthetic-" + kind;
        const versionKey = "KEEL_" + kind + "_VERSION_ID";
        await writeFile(
          file,
          JSON.stringify({
            type: "deploy",
            worker_name: worker,
            version_id: env[versionKey],
          }),
        );
        env["KEEL_" + kind + "_WRANGLER_OUTPUT_PATH"] = file;
        env["KEEL_PREVIEW_" + kind + "_WORKER"] = worker;
        delete env[versionKey];
      }
      await expect(
        smokeFromDeployment(env, fetchImplementation),
      ).resolves.toBeUndefined();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }

    expect(fetchImplementation).toHaveBeenCalledTimes(19);
    const blockedHosts = fetchImplementation.mock.calls.flatMap(
      ([input, init]) => {
        const url = new URL(input instanceof Request ? input.url : input);
        return url.pathname === "/webhooks/plaid" &&
          (init?.method ?? "GET") === "GET" &&
          !init?.headers &&
          init?.redirect === "manual"
          ? [url.hostname]
          : [];
      },
    );
    prove(
      { task },
      "The release misses a removed agent firewall rule",
      "Only a real delegated smoke exercises both isolated hosts before authenticated checks",
      blockedHosts,
      ["keel-preview-webhooks.example.com"],
      (hosts) => {
        expect(hosts).toEqual([
          "keel-preview-webhooks.example.com",
          "keel-preview-agents.example.com",
        ]);
      },
    );
    expect(fetchImplementation).toHaveBeenCalledWith(
      new URL("/assets/app.js", environment().KEEL_PREVIEW_URL),
      expect.any(Object),
    );
  });

  it("refuses to authenticate after either missing edge block", async ({
    task,
  }) => {
    const outcomes = [];
    for (const [role, status] of [
      ["agents", 404],
      ["webhooks", 403],
    ] as const) {
      const base = successfulFetch();
      const env = environment();
      let authenticated = false;
      const result = await runPreviewDeploymentSmoke(
        env,
        (input, init) => {
          const url = new URL(input instanceof Request ? input.url : input);
          if (
            new Headers(init?.headers).get("CF-Access-Client-Id") ===
            env.KEEL_PREVIEW_ACCESS_CLIENT_ID
          )
            authenticated = true;
          if (
            url.hostname === "keel-preview-" + role + ".example.com" &&
            url.pathname === "/webhooks/plaid" &&
            !init?.method
          )
            return Promise.resolve(new Response(null, { status }));
          return base(input, init);
        },
        () => Promise.resolve(),
      ).then(
        () => "passed",
        (error: unknown) =>
          error instanceof Error ? error.message : "unknown",
      );
      outcomes.push({ result, authenticated });
    }
    const denied = {
      result: "Dedicated host firewall check failed.",
      authenticated: false,
    };
    prove(
      { task },
      "A missing firewall rule goes unnoticed when the Worker itself rejects a request",
      "Check both the edge response and release ordering before sending credentials",
      outcomes,
      [denied, { result: "passed", authenticated: true }],
      (value) => {
        expect(value).toEqual([denied, denied]);
      },
    );
  });

  it.for([
    [
      "a page without the Keel mount",
      applicationHtml.replace('id="root"', 'id="different-app"'),
      "did not return the Keel application shell",
    ],
    [
      "a page without an app script",
      applicationHtml.replace(/<script\b[^>]*><\/script>/, ""),
      "could not identify the application asset",
    ],
    [
      "an app script outside the preview origin",
      applicationHtml.replace(
        "/assets/app.js",
        "https://different-app.example.com/app.js",
      ),
      "resolved an asset outside the preview origin",
    ],
  ] as const)(
    "rejects %s",
    async ([description, dashboardHtml, message], { task }) => {
      const outcome = await runPreviewDeploymentSmoke(
        environment(),
        successfulFetch(dashboardHtml),
        () => Promise.resolve(),
      ).then(
        () => "accepted",
        (error: unknown) =>
          error instanceof Error ? error.message : "unknown",
      );
      prove(
        { task },
        "Release accepts " + description,
        "The protected dashboard response must fail for the expected reason",
        { outcome },
        { outcome: "accepted" },
        (value) => {
          expect(value).toEqual({ outcome: expect.stringContaining(message) });
        },
      );
    },
  );

  it("rejects a dashboard with its content security policy stripped at the edge", async ({
    task,
  }) => {
    const base = successfulFetch();
    const outcome = await runPreviewDeploymentSmoke(
      environment(),
      async (input, init) => {
        const response = await base(input, init);
        response.headers.delete("Content-Security-Policy");
        return response;
      },
      () => Promise.resolve(),
    ).then(
      () => "accepted",
      (error: unknown) => (error instanceof Error ? error.message : "unknown"),
    );
    prove(
      { task },
      "A deployment loses the dashboard policy without failing verification",
      "The deployment check sees the headers delivered through the edge",
      { outcome },
      { outcome: "accepted" },
      (result) => {
        expect(result).toEqual({
          outcome: expect.stringContaining(
            "Dashboard smoke is missing Content-Security-Policy",
          ),
        });
      },
    );
  });

  it("settles independent public probes before retry or authenticated access", async ({
    task,
  }) => {
    const base = successfulFetch();
    const env = environment();
    const delay = vi.fn(() => Promise.resolve());
    const started = new Set<string>();
    let notifyStarted!: () => void;
    const firstBatch = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let authenticated = false;
    let openBodies = 0;
    let peakBodies = 0;
    let openAtAuthentication = 0;
    const smoke = runPreviewDeploymentSmoke(
      env,
      async (input, init) => {
        const path = new URL(input instanceof Request ? input.url : input)
          .pathname;
        if (
          new Headers(init?.headers).get("CF-Access-Client-Id") ===
          env.KEEL_PREVIEW_ACCESS_CLIENT_ID
        ) {
          authenticated = true;
          openAtAuthentication = Math.max(openAtAuthentication, openBodies);
        }
        if (
          path.startsWith("/api/automation/") &&
          delay.mock.calls.length === 0
        ) {
          started.add(path);
          notifyStarted();
          if (path.endsWith("/documents")) await blocked;
          if (path === "/api/automation/angellist/mac-agent/lease")
            return new Response(null, { status: 200 });
        }
        const response = await base(input, init);
        if (authenticated || response.body !== null) return response;
        openBodies++;
        peakBodies = Math.max(peakBodies, openBodies);
        return new Response(
          new ReadableStream({
            async cancel() {
              await setImmediate();
              openBodies--;
            },
          }),
          response,
        );
      },
      delay,
    );
    // The unexpected success cannot trigger another attempt while a sibling
    // probe is blocked. Let the current turn drain without sleeping on a timer.
    await firstBatch;
    await setImmediate();
    expect(started.size).toBe(4);
    expect(delay).not.toHaveBeenCalled();
    expect(authenticated).toBe(false);
    release();
    await smoke;
    expect(delay).toHaveBeenCalledExactlyOnceWith(5_000);
    expect(authenticated).toBe(true);
    expect(peakBodies).toBeLessThanOrEqual(4);
    prove(
      { task },
      "A credential is sent before the last public body closes",
      "The delayed response observes the actual ordering at the authentication boundary",
      { openAtAuthentication },
      { openAtAuthentication: 1 },
      (value) => {
        expect(value).toEqual({ openAtAuthentication: 0 });
      },
    );
    expect(openBodies).toBe(0);

    for (const exposed of [null, "invalid.access"]) {
      await expect(
        runPreviewDeploymentSmoke(
          env,
          async (input, init) => {
            const id = new Headers(init?.headers).get("CF-Access-Client-Id");
            return id === exposed
              ? new Response(null, { status: 200 })
              : base(input, init);
          },
          delay,
        ),
      ).rejects.toThrow("Cloudflare Access allowed");
    }
    expect(delay).toHaveBeenCalledTimes(1);
  });

  it("waits for a new Mac agent hostname to resolve", async ({ task }) => {
    const baseFetch = successfulFetch() as unknown as FetchImplementation;
    let agentRootAttempts = 0;
    const fetchImplementation = vi.fn(
      (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : input.toString(),
        );
        if (
          url.hostname === "keel-preview-agents.example.com" &&
          url.pathname === "/"
        ) {
          agentRootAttempts += 1;
          if (agentRootAttempts < 3) {
            return Promise.reject(new TypeError("fetch failed"));
          }
        }
        return baseFetch(input, init);
      },
    );
    const delay = vi.fn(() => Promise.resolve());

    await expect(
      runPreviewDeploymentSmoke(environment(), fetchImplementation, delay),
    ).resolves.toBeUndefined();

    prove(
      { task },
      "A newly resolvable agent host is skipped after temporary DNS failure",
      "The controlled fetch verifies that the host becomes reachable before release",
      { agentRootAttempts },
      { agentRootAttempts: 2 },
      (value) => {
        expect(value).toEqual({ agentRootAttempts: 3 });
      },
    );
    expect(delay).toHaveBeenCalledTimes(2);
    expect(delay).toHaveBeenNthCalledWith(1, 5_000);
    expect(delay).toHaveBeenNthCalledWith(2, 5_000);
  });

  it("fails when the public health route reports a different merged SHA", async ({
    task,
  }) => {
    const baseFetch = successfulFetch() as unknown as FetchImplementation;
    const fetchImplementation = vi.fn(
      (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : input.toString(),
        );
        if (url.pathname === "/health") {
          return Promise.resolve(
            Response.json(
              {
                status: "ok",
                service: "keel-api",
                deployedGitSha: "d".repeat(40),
                workerVersionId: "api-version-1",
                workerVersionTag: "d".repeat(40),
              },
              {
                headers: {
                  "X-Keel-Web-Git-Sha": gitSha,
                  "X-Keel-Web-Version-Id": "web-version-1",
                  "X-Keel-Web-Version-Tag": gitSha,
                },
              },
            ),
          );
        }
        return baseFetch(input, init);
      },
    );

    const outcome = await runPreviewDeploymentSmoke(
      environment(),
      fetchImplementation,
      () => Promise.resolve(),
    ).then(
      () => "accepted",
      (error: unknown) => (error instanceof Error ? error.message : "unknown"),
    );
    prove(
      { task },
      "A healthy response for an older merged revision is accepted",
      "The exact Worker health contract distinguishes release identity from availability",
      { outcome },
      { outcome: "accepted" },
      (value) => {
        expect(value).toEqual({
          outcome: expect.stringContaining("different deployed version"),
        });
      },
    );
  });

  it("retries a resource version mismatch at most three times", async ({
    task,
  }) => {
    const baseFetch = successfulFetch() as unknown as FetchImplementation;
    let resourceAttempts = 0;
    const fetchImplementation = vi.fn(
      (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : input.toString(),
        );
        if (url.pathname === "/api/deployment-smoke") {
          resourceAttempts += 1;
          if (resourceAttempts < 3) {
            return Promise.resolve(
              Response.json({
                status: "ok",
                service: "keel-api",
                deployedGitSha: gitSha,
                workerVersionId: "api-version-previous",
                workerVersionTag: gitSha,
                checks: {
                  alpha: true,
                  d1: true,
                  queue: true,
                  r2: true,
                  issuerLookup: true,
                },
              }),
            );
          }
        }
        return baseFetch(input, init);
      },
    );
    const delay = vi.fn(() => Promise.resolve());

    await expect(
      runPreviewDeploymentSmoke(environment(), fetchImplementation, delay),
    ).resolves.toBeUndefined();

    prove(
      { task },
      "The resource probe skips a stale version before propagation completes",
      "The simulated version switches on the third resource read",
      { resourceAttempts },
      { resourceAttempts: 1 },
      (value) => {
        expect(value).toEqual({ resourceAttempts: 3 });
      },
    );
    expect(delay).toHaveBeenCalledTimes(2);
    expect(delay).toHaveBeenNthCalledWith(1, 5_000);
    expect(delay).toHaveBeenNthCalledWith(2, 5_000);
  });

  it("stops after three resource version mismatches", async ({ task }) => {
    const baseFetch = successfulFetch() as unknown as FetchImplementation;
    let resourceAttempts = 0;
    const fetchImplementation = vi.fn(
      (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : input.toString(),
        );
        if (url.pathname === "/api/deployment-smoke") {
          resourceAttempts += 1;
          return Promise.resolve(
            Response.json({
              status: "ok",
              service: "keel-api",
              deployedGitSha: gitSha,
              workerVersionId: "api-version-previous",
              workerVersionTag: gitSha,
              checks: {
                alpha: true,
                d1: true,
                queue: true,
                r2: true,
                issuerLookup: true,
              },
            }),
          );
        }
        return baseFetch(input, init);
      },
    );
    const delay = vi.fn(() => Promise.resolve());

    await expect(
      runPreviewDeploymentSmoke(environment(), fetchImplementation, delay),
    ).rejects.toThrow("different API deployment");

    prove(
      { task },
      "A stale resource version triggers an unbounded release retry",
      "The permanently stale fixture must stop at the established attempt budget",
      { resourceAttempts },
      { resourceAttempts: 4 },
      (value) => {
        expect(value).toEqual({ resourceAttempts: 3 });
      },
    );
    expect(delay).toHaveBeenCalledTimes(2);
  });

  it("does not retry resource HTTP or authentication failures", async ({
    task,
  }) => {
    const baseFetch = successfulFetch() as unknown as FetchImplementation;
    let resourceAttempts = 0;
    const fetchImplementation = vi.fn(
      (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : input.toString(),
        );
        if (url.pathname === "/api/deployment-smoke") {
          resourceAttempts += 1;
          return Promise.resolve(new Response(null, { status: 503 }));
        }
        return baseFetch(input, init);
      },
    );
    const delay = vi.fn(() => Promise.resolve());

    await expect(
      runPreviewDeploymentSmoke(environment(), fetchImplementation, delay),
    ).rejects.toThrow("Resource smoke returned HTTP 503");

    prove(
      { task },
      "An HTTP failure is retried as if it were a version mismatch",
      "The first unavailable resource response must stop credentialed requests",
      { resourceAttempts },
      { resourceAttempts: 3 },
      (value) => {
        expect(value).toEqual({ resourceAttempts: 1 });
      },
    );
    expect(delay).not.toHaveBeenCalled();
  });
});

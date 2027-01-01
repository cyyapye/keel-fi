import { prove } from "../../../scripts/test-support/prove";
import { describe, expect, it, vi } from "vitest";

import worker, { handleRequest, type WebWorkerBindings } from "./worker";

function bindings() {
  const apiFetch = vi.fn((request: Request) => {
    void request;
    return Promise.resolve(new Response("api"));
  });
  const assetsFetch = vi.fn((request: Request) => {
    void request;
    return Promise.resolve(new Response("assets"));
  });

  return {
    apiFetch,
    assetsFetch,
    value: {
      API: { fetch: apiFetch },
      ASSETS: { fetch: assetsFetch },
    } satisfies WebWorkerBindings,
  };
}

describe("web Worker routing", () => {
  it.for(["/api", "/api/alpha", "/health"])(
    "forwards %s to the private API service",
    async (pathname, { task }) => {
      const testBindings = bindings();
      const request = new Request(
        `https://keel-preview.example.com${pathname}`,
        {
          headers: { "Cf-Access-Jwt-Assertion": "synthetic-test-assertion" },
        },
      );

      const response = await handleRequest(request, testBindings.value);

      prove(
        { task },
        "An authorized agent route falls through to assets",
        "Sending each operation through the dedicated host covers the path and method filter",
        await response.text(),
        "assets",
        (v) => {
          expect(v).toEqual("api");
        },
      );
      expect(testBindings.apiFetch).toHaveBeenCalledWith(request);
      expect(testBindings.assetsFetch).not.toHaveBeenCalled();
      const forwarded = testBindings.apiFetch.mock.calls[0]?.[0];
      prove(
        { task },
        "A forwarded API request loses its Access assertion",
        "The worker binding records the actual authentication header sent downstream",
        forwarded?.headers.get("Cf-Access-Jwt-Assertion"),
        null,
        (value) => {
          expect(value).toBe("synthetic-test-assertion");
        },
      );
    },
  );

  it("serves application routes from static assets", async ({ task }) => {
    const testBindings = bindings();
    const request = new Request("https://keel-preview.example.com/holdings");

    const response = await handleRequest(request, testBindings.value);

    prove(
      { task },
      "Application navigation is forwarded to the private service",
      "The asset reply proves the dashboard shell owns the navigation",
      await response.text(),
      "api",
      (v) => {
        expect(v).toEqual("assets");
      },
    );
    expect(testBindings.assetsFetch).toHaveBeenCalledWith(request);
    expect(testBindings.apiFetch).not.toHaveBeenCalled();
  });

  it("protects the dashboard shell on deep links while keeping provider flows available", async ({
    task,
  }) => {
    const { value, assetsFetch } = bindings();
    assetsFetch.mockResolvedValueOnce(
      new Response("<!doctype html>", {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "public, max-age=0",
          ETag: '"shell"',
        },
      }),
    );
    const reply = await handleRequest(
      new Request("https://keel.example.com/oauth/authorize"),
      value,
    );
    const policy = reply.headers.get("Content-Security-Policy");
    const directives = new Map(
      policy?.split(";").map((rule) => {
        const [name, ...sources] = rule.trim().split(/\s+/u);
        return [name, sources] as const;
      }),
    );
    prove(
      { task },
      "The sign-in and consent screen can be embedded by another site",
      "Only the public Worker sees the final headers of a fallback HTML response",
      directives.get("frame-ancestors"),
      ["*"],
      (sources) => {
        expect(sources).toEqual(["'none'"]);
      },
    );
    for (const rule of ["default-src", "base-uri", "object-src"])
      expect(directives.get(rule)).toEqual(["'none'"]);
    expect(directives.get("script-src")).toEqual(
      expect.arrayContaining([
        "'self'",
        "https://cdn.plaid.com/link/v2/stable/link-initialize.js",
        "https://accounts.google.com/gsi/client",
      ]),
    );
    for (const source of ["'unsafe-inline'", "'unsafe-eval'", "*", "https:"])
      expect(directives.get("script-src")).not.toContain(source);
    expect(directives.get("connect-src")).toEqual(
      expect.arrayContaining([
        "'self'",
        "https://sheets.googleapis.com",
        "https://production.plaid.com",
        "https://sandbox.plaid.com",
      ]),
    );
    expect(directives.get("frame-src")).toEqual(
      expect.arrayContaining([
        "https://cdn.plaid.com",
        "https://accounts.google.com/gsi/",
      ]),
    );
    expect(reply.headers.get("X-Frame-Options")).toBe("DENY");
    expect(reply.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(reply.headers.get("Referrer-Policy")).toBe("strict-origin");
    expect(reply.headers.get("Cache-Control")).toContain("no-store");
    expect(await reply.text()).toBe("<!doctype html>");
  });

  it("exposes only the Plaid endpoint on the dedicated webhook host", async ({
    task,
  }) => {
    const testBindings = bindings();
    const webhookBindings = {
      ...testBindings.value,
      PLAID_WEBHOOK_HOST: "keel-preview-webhooks.example.com",
    };
    const webhook = new Request(
      "https://keel-preview-webhooks.example.com/webhooks/plaid",
      { method: "POST", body: "{}" },
    );

    const response = await handleRequest(webhook, webhookBindings);

    prove(
      { task },
      "Webhook POST falls through to static content",
      "A valid public route must reach the verification service",
      await response.text(),
      "assets",
      (v) => {
        expect(v).toEqual("api");
      },
    );
    expect(testBindings.apiFetch).toHaveBeenCalledWith(webhook);
    expect(
      await handleRequest(
        new Request("https://keel-preview-webhooks.example.com/"),
        webhookBindings,
      ),
    ).toMatchObject({ status: 404 });
    expect(
      await handleRequest(
        new Request("https://keel-preview.example.com/webhooks/plaid", {
          method: "POST",
          body: "{}",
        }),
        webhookBindings,
      ),
    ).toMatchObject({ status: 404 });
  });

  it("exposes only scoped POST routes on the Mac agent host", async ({
    task,
  }) => {
    const testBindings = bindings();
    const agentBindings = {
      ...testBindings.value,
      MAC_AGENT_API_HOST: "keel-preview-agents.example.com",
    };
    const routes = [
      "/api/automation/angellist/mac-agent/lease",
      "/api/automation/angellist/mac-agent/run",
      "/api/automation/angellist/mac-agent/runs/11111111-1111-4111-8111-111111111111/complete",
      "/api/automation/provider-browser/angellist/mac-agent/lease",
      "/api/automation/provider-browser/tokenfolio/mac-agent/rotate",
      "/api/automation/provider-browser/sydecar/mac-agent/sessions/33333333-3333-4333-8333-333333333333/status",
      "/api/automation/provider-browser/angellist/mac-agent/sessions/44444444-4444-4444-8444-444444444444/ready",
      "/api/automation/provider-browser/tokenfolio/mac-agent/sessions/55555555-5555-4555-8555-555555555555/complete",
      "/api/automation/provider-browser/sydecar/mac-agent/sessions/66666666-6666-4666-8666-666666666666/fail",
      "/api/automation/provider-holdings/tokenfolio/mac-agent/lease",
      "/api/automation/provider-holdings/tokenfolio/mac-agent/runs/11111111-1111-4111-8111-111111111111/document-manifest",
      "/api/automation/provider-holdings/sydecar/mac-agent/runs/22222222-2222-4222-8222-222222222222/documents",
      "/api/automation/provider-holdings/sydecar/mac-agent/runs/22222222-2222-4222-8222-222222222222/fail",
    ];

    for (const route of routes) {
      const response = await handleRequest(
        new Request(`https://keel-preview-agents.example.com${route}`, {
          method: "POST",
        }),
        agentBindings,
      );
      prove(
        { task },
        "An authorized agent route falls through to assets",
        "Sending each operation through the dedicated host covers the path and method filter",
        await response.text(),
        "assets",
        (v) => {
          expect(v).toEqual("api");
        },
      );
    }
    await expect(
      handleRequest(
        new Request(
          "https://keel-preview-agents.example.com/api/automation/angellist/status",
        ),
        agentBindings,
      ),
    ).resolves.toMatchObject({ status: 404 });
    await expect(
      handleRequest(
        new Request(
          "https://keel-preview-agents.example.com/api/automation/angellist/mac-agent/lease",
          { method: "GET" },
        ),
        agentBindings,
      ),
    ).resolves.toMatchObject({ status: 404 });
    await expect(
      handleRequest(
        new Request(
          "https://keel-preview-agents.example.com/api/automation/provider-holdings/tokenfolio/mac-agent/authorize",
          { method: "POST" },
        ),
        agentBindings,
      ),
    ).resolves.toMatchObject({ status: 404 });
    await expect(
      handleRequest(
        new Request(
          "https://keel-preview-agents.example.com/api/automation/provider-browser/angellist/mac-agent/sessions/not-a-session/ready",
          { method: "POST" },
        ),
        agentBindings,
      ),
    ).resolves.toMatchObject({ status: 404 });
  });

  it("identifies the exact web deployment on the health response", async ({
    task,
  }) => {
    const testBindings = bindings();
    const request = new Request("https://keel-preview.example.com/health");

    const response = await handleRequest(request, {
      ...testBindings.value,
      CF_VERSION_METADATA: {
        id: "web-version-1",
        tag: "a".repeat(40),
      },
      DEPLOYED_GIT_SHA: "a".repeat(40),
    });

    prove(
      { task },
      "Health reports the wrong web revision",
      "The deployment smoke reads this exact header from the combined health reply",
      response.headers.get("X-Keel-Web-Git-Sha"),
      "b".repeat(40),
      (v) => {
        expect(v).toEqual("a".repeat(40));
      },
    );
    expect(response.headers.get("X-Keel-Web-Version-Id")).toBe("web-version-1");
    expect(response.headers.get("X-Keel-Web-Version-Tag")).toBe("a".repeat(40));
  });
});

it("requires negotiated hybrid TLS before routing any deployed request", async ({
  task,
}) => {
  const { value, apiFetch, assetsFetch } = bindings();
  const statuses: number[] = [];
  const hybrid = "X25519MLKEM768";
  for (const group of [
    undefined,
    "UNK",
    "NONE",
    "X25519",
    "P-256",
    `${hybrid}-extra`,
    hybrid,
  ]) {
    const request = new Request("https://keel.example.com/api/alpha", {
      headers: { "X-TLS-Key-Exchange-Group": hybrid },
    });
    if (group !== undefined)
      Object.assign(request, { cf: { tlsClientKeyExchangeGroup: group } });
    const response = await worker.fetch(request, value);
    statuses.push(response.status);
    if (response.status === 403)
      expect(response.headers.get("Cache-Control")).toBe("no-store");
  }
  prove(
    { task },
    "A classical or unknown handshake reaches the private API",
    "The deployed fetch handler must reject even spoofed group headers before a service call",
    statuses,
    [200, 403, 403, 200, 403, 403, 200],
    (v) => {
      expect(v).toEqual([403, 403, 403, 403, 403, 403, 200]);
    },
  );
  expect(apiFetch).toHaveBeenCalledOnce();
  expect(assetsFetch).not.toHaveBeenCalled();
});

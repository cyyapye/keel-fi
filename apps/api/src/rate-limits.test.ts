import type {
  AlphaRepository,
  MacAgentCredentialRepository,
  PortfolioBaselineRepository,
} from "@keel/database";
import { expect, it, vi } from "vitest";
import { prove } from "../../../scripts/test-support/prove";
import { createApp } from "./app";
import worker from "./index";
import type { Env } from "./types";

const web = "https://keel.example.com";
const api = "https://keel-agents.example.com";
const webhook = "https://keel-webhooks.example.com/webhooks/plaid";
const lease = api + "/api/automation/angellist/mac-agent/lease";
const device = "Bearer keel_agent_v1_" + "s".repeat(43);
const bearer = "Bearer keel_key_" + "k".repeat(43);

function fixture() {
  const calls: string[] = [];
  const block = new Set<string>();
  const policy = (name: string) => ({
    limit({ key }: { key: string }) {
      calls.push(key);
      return Promise.resolve({ success: !block.has(name) });
    },
  });
  const prepare = vi.fn(() => {
    throw Error("Unexpected database access");
  });
  const env = {
    ENVIRONMENT: "preview",
    APP_ACCESS_API_ORIGIN: api,
    APP_ACCESS_WEB_ORIGIN: web,
    MAC_AGENT_API_ORIGIN: api,
    PLAID_WEBHOOK_URL: webhook,
    DB: { prepare },
    APP_ACCESS_LIMITER: policy("device"),
    MACHINE_LIMITER: policy("machine"),
    READ_LIMITER: policy("read"),
    WRITE_LIMITER: policy("write"),
    TOKEN_LIMITER: policy("token"),
    SENSITIVE_LIMITER: policy("sensitive"),
  } as unknown as Env;
  const send = async (path: string, method = "POST", authorization = bearer) =>
    worker.fetch(
      new Request(path, {
        method,
        headers: {
          Authorization: authorization,
          "CF-Connecting-IP": "192.0.2.1",
        },
      }),
      env,
      {} as ExecutionContext,
    );
  return { calls, block, env, send, prepare };
}

it("stops public traffic before credential and webhook work with independent source limits", async ({
  task,
}) => {
  const { calls, block, send, prepare } = fixture();
  block.add("sensitive");
  block.add("machine");
  const register = await send(api + "/oauth/register");
  expect(register.headers.get("Retry-After")).toBe("60");
  expect(register.headers.get("Cache-Control")).toContain("no-store");
  expect(register.headers.get("Access-Control-Expose-Headers")).toContain(
    "Retry-After",
  );
  // An exhausted registration budget must leave token exchange available.
  expect((await send(api + "/oauth/token")).status).toBe(400);
  block.add("token");
  const statuses = [
    register.status,
    (await send(api + "/oauth/token")).status,
    (await send(api + "/mcp")).status,
    (await send(api + "/api/v1/goals", "GET")).status,
    (await send(lease, "POST", device)).status,
    (await send(webhook)).status,
    (await send(api + "/api/v1/openapi.json", "GET")).status,
  ];
  prove(
    { task },
    "An over-budget webhook still enters provider verification",
    "The deployed Worker must reject before dispatch even without a configured provider",
    statuses,
    [429, 429, 429, 429, 429, 503, 429],
    (value) => {
      expect(value).toEqual([429, 429, 429, 429, 429, 429, 429]);
    },
  );
  expect(prepare).not.toHaveBeenCalled();
  expect(calls[0]).not.toBe(calls[1]);
  expect(calls[3]).toBe(calls[4]);
  expect(new Set([calls[3], calls[5], calls[6], calls[7]]).size).toBe(4);
  expect(calls.every((key) => key.endsWith("192.0.2.1"))).toBe(true);
  expect((await send(api + "/oauth/register", "OPTIONS")).status).toBe(204);
  expect((await send(api + "/mcp", "OPTIONS")).status).toBe(204);
});

it("fails closed at the Worker boundary on absent or faulty admission", async ({
  task,
}) => {
  const { env, send } = fixture();
  delete env.READ_LIMITER;
  const health = await send(web + "/health", "GET");
  prove(
    { task },
    "A deployment with missing bindings passes health verification",
    "The entry point also protects requests outside the application middleware",
    { status: health.status, cache: health.headers.get("Cache-Control") },
    { status: 200, cache: null },
    (value) => {
      expect(value).toEqual({ status: 503, cache: "no-store" });
    },
  );
  env.READ_LIMITER = { limit: () => Promise.resolve({ success: true }) };
  expect((await send(web + "/health", "GET")).status).toBe(200);
  env.MACHINE_LIMITER = {
    limit: () => Promise.reject(Error("synthetic hidden detail")),
  };
  const outage = await send(api + "/mcp");
  expect(outage.status).toBe(503);
  expect(await outage.text()).not.toContain("hidden detail");
  env.MACHINE_LIMITER = {
    limit: () => Promise.resolve({ success: "false" }),
  } as unknown as RateLimit;
  expect((await send(api + "/mcp")).status).toBe(503);
});

it("isolates read, write, expensive operation and provider budgets after authentication", async ({
  task,
}) => {
  const { env, calls, block, prepare } = fixture();
  const authenticate = vi.fn(() => Promise.resolve("synthetic-owner"));
  const app = createApp({
    verifyAccess: (subject) =>
      Promise.resolve({ kind: "user", subject, email: null }),
    repository: {
      getHoldingImport: () =>
        Promise.resolve({ provider: "plaid_investments" }),
    } as unknown as AlphaRepository,
    retainedPublicExposureReconciler: {
      reconcile: () =>
        Promise.resolve({
          documentCount: 0,
          skippedDocumentCount: 0,
          identityCount: 0,
        }),
    },
    portfolioBaselineRepository: {
      getState: () => Promise.resolve({ status: "empty" }),
    } as unknown as PortfolioBaselineRepository,
    macAgentCredentialRepository: {
      authenticate,
    } as unknown as MacAgentCredentialRepository,
  });
  const access = (path: string, method = "POST", subject = "synthetic-owner") =>
    app.request(
      web + path,
      { method, headers: { "Cf-Access-Jwt-Assertion": subject, Origin: web } },
      env,
    );
  block.add("read");
  block.add("write");
  expect((await access("/api/session", "GET")).status).toBe(429);
  expect((await access("/api/session", "GET", "another-owner")).status).toBe(
    429,
  );
  expect((await access("/api/plan-inputs")).status).toBe(429);
  block.delete("write");
  block.add("sensitive");
  for (const path of [
    "/api/watch/scan",
    "/api/legal-entity-export",
    "/api/cash-accounts/connections/example/refresh",
    "/api/investment-connections/example/sync",
    "/api/investment-connections/auto-sync",
    "/api/cash-flow/connections/example/sync",
    "/api/cash-accounts/auto-refresh",
    "/api/liabilities/connections/example/refresh",
    "/api/valuation-proxies/refresh",
  ])
    expect((await access(path)).status).toBe(429);
  expect(calls[0]).not.toBe(calls[1]);
  expect(calls[0]).not.toBe(calls[2]);
  expect(calls[4]).not.toBe(calls[6]);
  // The user already saved a decision. Neither follow-up calls a new provider.
  expect(
    (await access("/api/holding-imports/example/exposures/refresh")).status,
  ).toBe(200);
  expect((await access("/api/portfolio-baseline/refresh")).status).toBe(200);
  block.add("device");
  const denied = await app.request(
    lease,
    { method: "POST", headers: { Authorization: device } },
    env,
  );
  prove(
    { task },
    "A blocked authenticated device proceeds to the lease handler",
    "Exercise source admission and fresh credential validation before device throttling",
    { status: denied.status, retry: denied.headers.get("Retry-After") },
    { status: 200, retry: null },
    (value) => {
      expect(value).toEqual({ status: 429, retry: "60" });
    },
  );
  expect(authenticate).toHaveBeenCalledOnce();
  expect(calls.at(-1)).not.toContain(device.slice(7));
  expect(prepare).not.toHaveBeenCalled();
});

it("shares a grant budget across MCP and REST while reauthorizing internal calls exactly once", async ({
  task,
}) => {
  const { env, calls, send } = fixture();
  const first = vi.fn(() =>
    Promise.resolve({
      grant_id: "grant",
      household_id: "demo",
      access_subject: "synthetic-owner",
      credential_id: "key",
      kind: "key",
      agent_rotation: 0,
      expires_at: null,
      scopes_json: '["holdings:read"]',
    }),
  );
  env.DB = {
    prepare: () => ({ bind: () => ({ first }) }),
  } as unknown as D1Database;
  const mcp = await worker.fetch(
    new Request(api + "/mcp", {
      method: "POST",
      headers: { Authorization: bearer, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "listPositions", arguments: { after: "invalid" } },
      }),
    }),
    env,
    {} as ExecutionContext,
  );
  expect(mcp.status).toBe(200);
  prove(
    { task },
    "A single tool request consumes two source and two grant allowances",
    "Real internal dispatch must check the grant again without spending its budget again",
    { admissions: calls.length, authorizations: first.mock.calls.length },
    { admissions: 4, authorizations: 2 },
    (value) => {
      expect(value).toEqual({ admissions: 2, authorizations: 2 });
    },
  );
  const [source, grant] = calls;
  expect(grant).not.toBe(source);
  expect(grant).not.toContain(bearer.slice(7));
  env.MACHINE_LIMITER = {
    limit: ({ key }) => Promise.resolve({ success: key !== grant }),
  };
  expect((await send(api + "/api/v1/positions", "GET")).status).toBe(429);
  expect((await send(api + "/mcp")).status).toBe(429);
});

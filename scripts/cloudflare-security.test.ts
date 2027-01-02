import { readFileSync } from "node:fs";
import * as ts from "./compiler";
import { expect, it } from "vitest";
import { z } from "zod";
import { runSecurity } from "./cloudflare-security";
import { comparePreview, readDomains, renewalDue } from "./preview-security";
import {
  changes,
  configuration,
  fingerprint,
  firewallRules,
  Phase,
  Rule,
} from "./cloudflare-security-policy";
import { workerRateLimits } from "./preview-deployment-config";
import { prove } from "./test-support/prove";

type LiveRule = z.infer<typeof Rule>;
const sibling: LiveRule = {
  id: "f".repeat(32),
  description: "Unrelated app",
  action: "block",
  expression:
    '(http.host eq "shop.example.com" and http.request.uri.path eq "/other")',
  enabled: true,
};
const policies = [
  { id: "allow", decision: "allow", include: [{ group: { id: "owners" } }] },
  {
    id: "service",
    decision: "non_identity",
    include: [{ service_token: { token_id: "synthetic" } }],
  },
];
const id = (n: number) => String(n).padStart(32, "0");

function zone(stage: "preview" | "production" = "preview") {
  const prefix = "KEEL_" + stage.toUpperCase() + "_";
  const label = stage === "preview" ? "keel-preview" : "keel";
  const env: NodeJS.ProcessEnv = {
    ENV: stage,
    [prefix + "URL"]: "https://" + label + ".example.com",
    [prefix + "ACCOUNT_ID"]: id(1),
    [prefix + "ZONE_ID"]: id(2),
    [prefix + "ACCESS_APP_ID"]: "11111111-1111-4111-8111-111111111111",
    [prefix + "ACCESS_AUD"]: "synthetic-audience",
    [prefix + "ACCESS_POLICY_SHA256"]: fingerprint(policies),
    [prefix + "SECURITY_READ_TOKEN"]: "synthetic-read-token-for-tests",
    [prefix + "SECURITY_WRITE_TOKEN"]: "synthetic-write-token-for-tests",
  };
  const t = configuration(env);
  const rules: LiveRule[] = [
    ...firewallRules(t).map(({ rule }, index) => ({
      ...rule,
      id: id(4 + index),
    })),
    { ...sibling },
  ];
  // Independent examples of the separately administered Preview controls.
  const tls: LiveRule = {
    id: id(19),
    description: "Keel Preview - require TLS 1.3 for HTTPS requests",
    action: "block",
    enabled: true,
    expression:
      '(ssl and cf.tls_version ne "TLSv1.3" and http.host in {"keel-preview.example.com" "keel-preview-agents.example.com" "keel-preview-webhooks.example.com"})',
  };
  const hsts = {
    id: id(20),
    description: "Keel Preview - HSTS on missing HTTPS responses",
    action: "rewrite",
    enabled: true,
    expression:
      '(ssl and http.host in {"keel-preview.example.com" "keel-preview-agents.example.com" "keel-preview-webhooks.example.com"} and not any(lower(http.response.headers.names[*])[*] eq "strict-transport-security"))',
    action_parameters: {
      headers: {
        "Strict-Transport-Security": {
          operation: "set",
          value: "max-age=63072000",
        },
      },
    },
  };
  const account = "/accounts/" + t.account;
  const root = "/zones/" + t.zoneId + "/rulesets";
  const entry = root + "/phases/" + Phase + "/entrypoint";
  const paths = root + "/" + id(3) + "/rules";
  const domains = account + "/workers/domains?service=";
  const scripts = account + "/workers/scripts/";
  const app = account + "/access/apps/" + t.appId;
  const limits = workerRateLimits(stage).map((b) => ({
    ...b,
    type: "ratelimit",
  }));
  const text = (name: string, value: string) => ({
    name,
    text: value,
    type: "plain_text",
  });
  const attached = [t.hostname, t.agent, t.webhook].map((hostname) => ({
    hostname,
    service: t.web,
    zone_name: t.zone,
    zone_id: t.zoneId,
    environment: "production",
    enabled: true,
    previews_enabled: false,
  }));
  const routes = [{ script: "shop", pattern: "shop.example.com/*" }];
  const accessSecret = { type: "secret_text", name: "ACCESS_AUD" };
  const application = {
    id: t.appId,
    type: "self_hosted",
    domain: t.hostname,
    aud: t.aud,
    ...(stage === "preview" && {
      http_only_cookie_attribute: true,
      enable_binding_cookie: true,
    }),
  };
  const data: Record<string, unknown> = {
    [app]: application,
    [app + "/policies"]: structuredClone(policies),
    [domains + t.web]: attached,
    [domains + t.api]: [],
    [scripts + t.web + "/settings"]: {
      bindings: [
        { type: "service", name: "API", service: t.api },
        text("MAC_AGENT_API_HOST", t.agent),
        text("PLAID_WEBHOOK_HOST", t.webhook),
      ],
    },
    [scripts + t.api + "/settings"]: {
      bindings: [
        accessSecret,
        { type: "secret_text", name: "ACCESS_TEAM_DOMAIN" },
        text("ENVIRONMENT", stage),
        text("APP_ACCESS_WEB_ORIGIN", t.origin),
        text("APP_ACCESS_API_ORIGIN", "https://" + t.agent),
        text("MAC_AGENT_API_ORIGIN", "https://" + t.agent),
        text("PLAID_WEBHOOK_URL", "https://" + t.webhook + "/webhooks/plaid"),
        ...limits,
      ],
    },
    [scripts + t.web + "/subdomain"]: {
      enabled: false,
      previews_enabled: false,
    },
    [scripts + t.api + "/subdomain"]: {
      enabled: false,
      previews_enabled: false,
    },
    ["/zones/" + t.zoneId + "/workers/routes"]: routes,
    [root]: [],
  };
  const writes: string[] = [];
  const transforms: LiveRule[] = [hsts];
  if (stage === "preview") {
    rules.push(tls);
    const phase = "http_response_headers_transform";
    data[root + "/phases/" + phase + "/entrypoint"] = {
      kind: "zone",
      phase,
      rules: transforms,
    };
  }
  const state = { absent: false, concurrent: false, loseWrite: false };
  const ok = (result: unknown) => Response.json({ success: true, result });
  const send: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    expect(url.origin).toBe("https://api.cloudflare.com");
    expect(init?.redirect).toBe("error");
    const path = url.pathname.slice("/client/v4".length) + url.search;
    const auth = new Headers(init?.headers).get("Authorization");
    if (init?.method === "GET") {
      expect(auth).toBe("Bearer " + t.readToken);
      if (path === entry) {
        if (state.absent)
          return Response.json(
            { success: false, result: null },
            { status: 404 },
          );
        return ok({
          phase: Phase,
          kind: "zone",
          id: id(3),
          version: String(writes.length),
          rules,
        });
      }
      expect(Object.hasOwn(data, path)).toBe(true);
      return ok(data[path]);
    }
    expect(auth).toBe("Bearer " + t.writeToken());
    writes.push(init?.method + " " + path);
    const body = z
      .record(z.string(), z.unknown())
      .parse(await new Response(init?.body).json());
    if (!state.loseWrite) {
      if (path === root && init?.method === "POST" && state.absent) {
        expect(body).toMatchObject({ phase: Phase, kind: "zone" });
        rules.push(
          Rule.parse({
            ...z
              .array(z.record(z.string(), z.unknown()))
              .length(1)
              .parse(body.rules)[0],
            id: id(7),
          }),
        );
        state.absent = false;
      } else if (path === paths && init?.method === "POST") {
        rules.push(Rule.parse({ ...body, id: id(8) }));
      } else if (path === paths + "/" + id(4) && init?.method === "PATCH") {
        Object.assign(rules[0]!, body);
      } else throw new Error("Unexpected shared-zone write");
    }
    if (state.concurrent)
      rules.find((r) => r.id === sibling.id)!.description =
        "Sibling edited concurrently";
    return ok({});
  };
  const run = (mode: string) => runSecurity(mode, env, send);
  const approve = async () => {
    const plan = await run("plan");
    if (!("approval" in plan) || !plan.approval)
      throw new Error("Missing approval");
    env[prefix + "SECURITY_APPROVAL"] = plan.approval;
  };
  return {
    run,
    send,
    approve,
    env,
    rules,
    t,
    writes,
    paths,
    root,
    limits,
    attached,
    routes,
    accessSecret,
    data,
    app,
    application,
    tls,
    hsts,
    transforms,
    state,
  };
}

it("isolates the two deployment reads and refuses incomplete Preview inventory", async ({
  task,
}) => {
  const f = zone();
  const root =
    "https://api.cloudflare.com/client/v4/accounts/" +
    id(1) +
    "/workers/domains?service=";
  const urls: string[] = [];
  const deployment = "synthetic-domain-credential";
  const input = await readDomains(
    { KEEL_PREVIEW_ACCOUNT_ID: id(1), CLOUDFLARE_API_TOKEN: deployment },
    (url, init) => {
      urls.push(z.string().parse(url));
      expect(init?.method).toBe("GET");
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer " + deployment,
      );
      return Promise.resolve(
        Response.json({
          success: true,
          result: z.string().parse(url).endsWith("-web") ? f.attached : [],
        }),
      );
    },
  );
  prove(
    { task },
    "The deployment credential fetches an unapproved Worker",
    "Exercise the two fixed requests made by the privileged step",
    urls,
    [...urls, root + "keel-web"],
    (value) => {
      expect(value).toEqual([
        root + "keel-preview-web",
        root + "keel-preview-api",
      ]);
    },
  );
  const reads: string[] = [];
  const reader: typeof fetch = async (url, init) => {
    reads.push(z.string().parse(url));
    return f.send(url, init);
  };
  await comparePreview(f.env, input, reader);
  expect(reads.some((url) => url.startsWith(root))).toBe(false);
  expect(reads.length).toBeLessThanOrEqual(9);
  await expect(
    comparePreview(
      { ...f.env, CLOUDFLARE_API_TOKEN: deployment },
      input,
      reader,
    ),
  ).rejects.toThrow("inputs");
  await expect(
    comparePreview(f.env, { ...input, account: id(2) }, reader),
  ).rejects.toThrow("inputs");
  await expect(
    comparePreview(
      { ...f.env, KEEL_PREVIEW_ACCESS_POLICY_SHA256: id(9).repeat(2) },
      input,
      reader,
    ),
  ).rejects.toThrow("drift");
  input.responses[0]!.result_info = { total_pages: 2 };
  await expect(comparePreview(f.env, input, reader)).rejects.toThrow(
    "Incomplete",
  );
  expect(f.writes).toEqual([]);
});

it("alerts on the fourteenth UTC day before live reader expiry and clears after renewal", async ({
  task,
}) => {
  const raw = {
    KEEL_PREVIEW_ACCOUNT_ID: id(1),
    KEEL_PREVIEW_SECURITY_READ_TOKEN: "synthetic-preview-reader",
  };
  let valid = true;
  let until: string | null = "2030-02-02T07:59:59Z";
  let calls = 0;
  const send: typeof fetch = (url, init) => {
    calls++;
    expect(url).toBe(
      "https://api.cloudflare.com/client/v4/accounts/" +
        id(1) +
        "/tokens/verify",
    );
    expect(init?.method).toBe("GET");
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer synthetic-preview-reader",
    );
    return Promise.resolve(
      Response.json({
        success: true,
        result: { status: valid ? "active" : "disabled", expires_on: until },
      }),
    );
  };
  const day = (value: string) =>
    renewalDue(raw, Date.parse(value + "T03:37:00Z"), send);
  const result = [
    await day("2030-01-18"),
    await day("2030-01-19"),
    await day("2030-01-20"),
  ];
  until = "2031-02-02T07:59:59Z";
  result.push(await day("2030-01-20"));
  prove(
    { task },
    "A delayed daily check misses renewal or ignores the rotated reader",
    "Use the live response format with a deterministic clock",
    result,
    [false, false, true, false],
    (value) => {
      expect(value).toEqual([false, true, true, false]);
    },
  );
  valid = false;
  await expect(day("2030-01-20")).rejects.toThrow();
  valid = true;
  until = null;
  await expect(day("2030-01-20")).rejects.toThrow();
  until = "2030-01-19T20:00:00Z";
  await expect(day("2030-01-20")).rejects.toThrow("Expired reader");
  expect(calls).toBe(7);
});

it("requires Preview TLS, HSTS and cookie controls without adopting the shared-host block for writes", async ({
  task,
}) => {
  const f = zone();
  await f.run("verify");
  await f.approve();
  await f.run("apply");
  const expression = f.tls.expression;
  f.tls.expression = expression.replace(
    "keel-preview.example.com",
    "shop.example.com",
  );
  const refused = await f.run("verify").then(
    () => "accepted",
    () => "rejected",
  );
  prove(
    { task },
    "An unrelated host replaces the Preview dashboard in the TLS block",
    "Validate all three exact hosts independently of route policy ownership",
    refused,
    "accepted",
    (value) => {
      expect(value).toBe("rejected");
    },
  );
  f.tls.expression = expression;
  f.tls.enabled = false;
  await expect(f.run("plan")).rejects.toThrow("TLS");
  f.tls.enabled = true;
  f.rules.splice(-1, 0, {
    ...sibling,
    id: id(21),
    action: "skip",
    expression: '(http.host eq "keel-preview.example.com")',
  });
  await expect(f.run("verify")).rejects.toThrow("skip");
  f.rules.splice(-2, 1);
  f.rules.pop();
  await expect(f.run("verify")).rejects.toThrow("TLS");
  f.rules.push(f.tls);
  const headers = f.hsts.action_parameters.headers;
  headers["Strict-Transport-Security"].value = "max-age=0";
  await expect(f.run("verify")).rejects.toThrow("HSTS");
  headers["Strict-Transport-Security"].value = "max-age=63072000";
  const guard = f.hsts.expression;
  f.hsts.expression = "ssl";
  await expect(f.run("verify")).rejects.toThrow("HSTS");
  f.hsts.expression = guard;
  const removal = {
    ...sibling,
    action: "rewrite",
    expression: "ssl",
    action_parameters: {
      headers: { "strict-transport-security": { operation: "remove" } },
    },
  };
  f.transforms.push(removal);
  await expect(f.run("verify")).rejects.toThrow("HSTS");
  removal.expression = '(http.host eq "shop.example.com")';
  f.transforms[0] = {
    ...f.hsts,
    action_parameters: {
      headers: {
        "strict-transport-security": headers["Strict-Transport-Security"],
      },
    },
  };
  await f.run("verify");
  for (const name of ["http_only_cookie_attribute", "enable_binding_cookie"]) {
    f.data[f.app] = { ...f.application, [name]: false };
    await expect(f.run("verify")).rejects.toThrow("cookie");
  }
  expect(f.writes).toEqual([]);
});

it("recognizes the dashboard rules and keeps Worker limits separate across environments", async ({
  task,
}) => {
  const z1 = zone();
  // Independent allowlists read from the dashboard, using example hosts only.
  const observed = [
    '(http.host eq "keel-preview-webhooks.example.com" and not ( (http.request.method eq "POST" and http.request.uri.path eq "/webhooks/plaid") or (http.request.method eq "GET" and http.request.uri.path eq "/") or starts_with(http.request.uri.path, "/.well-known/acme-challenge/") or starts_with(http.request.uri.path, "/cdn-cgi/") ))',
    '(http.host eq "keel-preview-agents.example.com" and not ( (http.request.method eq "GET" and http.request.uri.path eq "/") or (http.request.method in {"GET" "OPTIONS"} and http.request.uri.path in {"/.well-known/oauth-protected-resource" "/.well-known/oauth-protected-resource/mcp" "/.well-known/oauth-authorization-server"}) or (http.request.method in {"POST" "OPTIONS"} and http.request.uri.path in {"/oauth/register" "/oauth/token"}) or (http.request.method in {"GET" "POST" "OPTIONS"} and http.request.uri.path eq "/mcp") or (http.request.method in {"GET" "POST" "PATCH" "OPTIONS"} and starts_with(http.request.uri.path, "/api/v1/")) or (http.request.method eq "POST" and starts_with(lower(http.request.uri.path), "/api/automation/") and lower(http.request.uri.path) contains "/mac-agent/") or starts_with(http.request.uri.path, "/.well-known/acme-challenge/") or starts_with(http.request.uri.path, "/cdn-cgi/") ))',
  ];
  prove(
    { task },
    "Generated policy broadens the scope beyond a dedicated hostname",
    "An independent allowlist catches routing errors shared by apply and verify",
    z1.rules.slice(0, 2).map((r) => r.expression),
    [sibling.expression, observed[1]!],
    (value) => {
      expect(value).toEqual(observed);
    },
  );
  for (const r of z1.rules.slice(0, 2)) r.ref = r.id;
  await expect(z1.run("verify")).resolves.toMatchObject({
    firewall: "verified",
  });
  await z1.approve();
  await z1.run("apply");
  expect(z1.writes).toEqual([]);
  const namespaces = new Set<string>();
  for (const stage of ["preview", "production"] as const) {
    const config =
      stage === "preview" ? "wrangler.preview.example.jsonc" : "wrangler.jsonc";
    const path = "apps/api/" + config;
    using api = new ts.API();
    const parsed = api.parseConfigFileTextToJson(
      path,
      readFileSync(path, "utf8"),
    );
    expect(parsed.error).toBeUndefined();
    expect(
      z.object({ ratelimits: z.array(z.unknown()) }).parse(parsed.config)
        .ratelimits,
    ).toEqual(workerRateLimits(stage));
    for (const rule of workerRateLimits(stage)) {
      expect(namespaces.has(rule.namespace_id)).toBe(false);
      namespaces.add(rule.namespace_id);
    }
  }
});

it("limits writes to a reviewed Keel rule ID and appends a missing rule without replacing the zone", async ({
  task,
}) => {
  const f = zone();
  f.rules[0]!.enabled = false;
  f.rules.splice(1, 1);
  await expect(f.run("verify")).rejects.toThrow("Firewall drift");
  await expect(f.run("apply")).rejects.toThrow("approval");
  await f.approve();
  f.rules[1]!.enabled = false;
  await expect(f.run("apply")).rejects.toThrow("approval");
  expect(f.writes).toEqual([]);
  f.rules[1]!.enabled = true;
  await f.run("apply");
  prove(
    { task },
    "Updating Keel replaces an unrelated zone rule",
    "The transport observes the specific resource and HTTP verb",
    f.writes,
    ["PUT " + f.root],
    (v) => {
      expect(v).toEqual(["PATCH " + f.paths + "/" + id(4), "POST " + f.paths]);
    },
  );
  expect(f.rules[1]).toEqual(sibling);
  await f.run("verify");
  const fresh = zone("production");
  fresh.rules.splice(0);
  fresh.state.absent = true;
  await fresh.approve();
  await fresh.run("apply");
  expect(fresh.writes).toEqual(["POST " + fresh.root, "POST " + fresh.paths]);
  expect(fresh.rules.map((r) => r.expression.split('"')[1])).toEqual([
    "keel-webhooks.example.com",
    "keel-agents.example.com",
  ]);
});

it("rejects shared-host collisions, approval races and unverified writes", async ({
  task,
}) => {
  const f = zone();
  const first = f.rules[0]!;
  const snapshot: NonNullable<Parameters<typeof changes>[1]> = {
    id: id(3),
    kind: "zone" as const,
    phase: Phase,
    version: "1",
    rules: f.rules,
  };
  const skip: LiveRule = {
    ...sibling,
    id: id(6),
    action: "skip",
    action_parameters: { ruleset: "current" },
    expression: '(http.host eq "shop.example.com")',
  };
  f.rules.unshift(skip);
  await f.run("verify");
  skip.expression = "true";
  await expect(f.run("verify")).rejects.toThrow("skip");
  for (const target of [
    { phase: "current" },
    {},
    { unrecognized: true },
    { phases: [Phase] },
  ]) {
    skip.action_parameters = target;
    await expect(f.run("plan")).rejects.toThrow("skip");
  }
  skip.action_parameters = { phases: ["http_request_firewall_managed"] };
  await f.run("verify");
  f.rules.shift();
  const safe = first.expression;
  first.expression = safe + " or " + sibling.expression;
  const collision = () => changes(f.t, snapshot);
  expect(collision).toThrow("Conflicting");
  first.expression = safe.replace(
    "))",
    ')) or (http.request.method eq "POST" and (true ))',
  );
  expect(collision).toThrow("Conflicting");
  first.expression = sibling.expression;
  expect(collision).toThrow("Conflicting");
  first.expression = safe;
  f.rules.push({ ...first, id: id(9) });
  expect(collision).toThrow("Ambiguous");
  f.rules.pop();
  f.rules.splice(
    1,
    1,
    ...[11, 12, 13, 14].map((n) => ({ ...sibling, id: id(n) })),
  );
  expect(collision).toThrow("slots");
  for (const fault of ["concurrent", "loseWrite"] as const) {
    const fixture = zone();
    fixture.rules[0]!.enabled = false;
    fixture.rules.splice(1, 1);
    await fixture.approve();
    fixture.state[fault] = true;
    await expect(fixture.run("apply")).rejects.toThrow(
      fault === "concurrent" ? "Concurrent" : "did not verify",
    );
    expect(fixture.writes).toHaveLength(1);
  }
  const conflict = zone();
  conflict.rules[0]!.expression = sibling.expression;
  const failed = await conflict.run("plan").then(
    () => "accepted",
    (error: unknown) => (error instanceof Error ? error.message : "unknown"),
  );
  prove(
    { task },
    "A reused Keel description captures another app",
    "A real plan must reject an unrelated host even with a known reference",
    { result: failed },
    { result: "accepted" },
    (v) => {
      expect(v).toEqual({
        result:
          "Conflicting name, role or host. Review the shared zone manually",
      });
    },
  );
});

it("withholds approval on Worker, origin and Access drift without making a write", async ({
  task,
}) => {
  const f = zone();
  await f.approve();
  for (const pattern of [
    "*.example.com/*",
    "https://keel-preview-agents.example.com/*",
    "*example.com/*",
  ]) {
    f.routes[0]!.pattern = pattern;
    await expect(f.run("apply")).rejects.toThrow("route");
  }
  f.routes[0]!.pattern = "shop.example.com/*";
  f.attached[1]!.previews_enabled = true;
  await expect(f.run("verify")).rejects.toThrow("ownership");
  f.attached[1]!.previews_enabled = false;
  f.attached[2]!.enabled = false;
  await expect(f.run("verify")).rejects.toThrow("ownership");
  f.attached[2]!.enabled = true;
  f.accessSecret.name = "UNRELATED";
  await expect(f.run("verify")).rejects.toThrow("bindings");
  f.accessSecret.name = "ACCESS_AUD";
  f.attached[0]!.service = "shop";
  await expect(f.run("apply")).rejects.toThrow("ownership");
  f.attached[0]!.service = f.t.web;
  f.limits[0]!.simple.limit++;
  const refused = await f.run("verify").then(
    () => "accepted",
    (error: unknown) => (error instanceof Error ? error.message : "unknown"),
  );
  prove(
    { task },
    "A changed deployed limit is reported as verified",
    "Read back the actual binding allowance as well as its name",
    { result: refused },
    { result: "accepted" },
    (v) => {
      expect(v).toEqual({
        result:
          "Worker rate limit drift. Redeploy the reviewed Worker configuration",
      });
    },
  );
  f.limits[0]!.simple.limit--;
  f.data[f.app + "/policies"] = [
    ...policies,
    { ...policies[0], id: "unexpected" },
  ];
  await expect(f.run("plan")).resolves.toMatchObject({
    access: "review required",
    approval: undefined,
  });
  await expect(f.run("apply")).rejects.toThrow("Access policy drift");
  f.data[f.app + "/policies"] = [
    ...policies,
    { ...policies[0], id: "bypass", decision: "bypass" },
  ];
  await expect(f.run("verify")).rejects.toThrow("Access application");
  for (const origin of [
    "https://shop.example.com",
    "https://keel.example.com",
    "https://*.example.com",
    "https://keel-preview.example.com:443",
  ]) {
    expect(() =>
      configuration({ ...f.env, KEEL_PREVIEW_URL: origin }),
    ).toThrow();
  }
  expect(() => configuration({ ...f.env, ENV: "production" })).toThrow();
  expect(f.writes).toEqual([]);
});

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import {
  changes,
  checkPreviewHsts,
  CloudflareId,
  configuration,
  fingerprint,
  Phase,
  requireSecurity,
  responsePhase,
  Ruleset,
  SecurityError,
  type Snapshot,
  type Target,
} from "./cloudflare-security-policy";
import { workerRateLimits } from "./preview-deployment-config";

const Mode = z.enum(["plan", "verify", "apply"]);
const Envelope = z.object({
  success: z.boolean(),
  result: z.unknown(),
  result_info: z
    .object({
      total_pages: z.number().optional(),
      total_count: z.number().optional(),
      cursors: z.object({ after: z.string().nullish() }).optional(),
    })
    .optional(),
});

function client(target: Target, send: typeof fetch) {
  const zone = "/zones/" + target.zoneId + "/rulesets";
  async function request(
    path: string,
    token: string,
    method = "GET",
    body?: unknown,
  ) {
    const response = await send("https://api.cloudflare.com/client/v4" + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const {
      success,
      result,
      result_info: info,
    } = Envelope.parse(await response.json());
    if (
      !success &&
      response.status === 404 &&
      path === zone + "/phases/" + Phase + "/entrypoint" &&
      method === "GET"
    )
      return null;
    requireSecurity(
      response.ok && success,
      "Cloudflare refused the security operation (HTTP " +
        response.status +
        ")",
    );
    requireSecurity(
      !info?.cursors?.after &&
        (info?.total_pages ?? 1) <= 1 &&
        (!Array.isArray(result) ||
          (info?.total_count ?? result.length) === result.length),
      "Incomplete Cloudflare inventory",
    );
    return result;
  }
  const read = (path: string) => request(path, target.readToken);
  async function snapshot(): Promise<Snapshot> {
    const state = await read(zone + "/phases/" + Phase + "/entrypoint");
    if (state !== null) return Ruleset.parse(state);
    // A 404 alone could be caused by permission or routing errors.
    const all = z
      .array(z.object({ phase: z.string() }))
      .parse(await read(zone));
    requireSecurity(
      !all.some((s) => s.phase === Phase),
      "Cannot confirm an empty firewall phase",
    );
    return null;
  }
  async function write(
    before: Snapshot,
    change: ReturnType<typeof changes>[number],
  ) {
    const token = target.writeToken();
    requireSecurity(
      token !== target.readToken,
      "Provide a separate zone write credential",
    );
    if (!before) {
      await request(zone, token, "POST", {
        name: "Zone custom rules",
        kind: "zone",
        phase: Phase,
        rules: [change.rule],
      });
      return;
    }
    const path = zone + "/" + before.id + "/rules";
    if (change.operation === "create")
      await request(path, token, "POST", change.rule);
    else if (change.operation === "update") {
      // Preserve the rule's existing ref, ID, position and all other rules.
      await request(path + "/" + change.id, token, "PATCH", {
        action: "block",
        enabled: true,
        expression: change.rule.expression,
      });
    }
  }
  return { read, snapshot, write };
}

type Reader = ReturnType<typeof client>["read"];
const Domain = z.object({
  hostname: z.string(),
  service: z.string(),
  zone_id: CloudflareId,
  zone_name: z.string(),
  environment: z.string(),
  enabled: z.boolean(),
  previews_enabled: z.boolean(),
});
const Settings = z.object({
  bindings: z.array(z.looseObject({ type: z.string(), name: z.string() })),
});
const Subdomain = z.object({
  enabled: z.literal(false),
  previews_enabled: z.literal(false),
});

// A zone route can take precedence over a custom domain. Treat every path
// and both schemes on a matching host as an ownership conflict.
function matchesHost(pattern: string, hosts: string[]) {
  const host = pattern
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]
    ?.replace(/\.$/, "");
  requireSecurity(
    host && /^\*?[a-z0-9.-]*$/.test(host),
    "Unrecognized Worker route",
  );
  return hosts.some((name) =>
    host.startsWith("*") ? name.endsWith(host.slice(1)) : name === host,
  );
}

async function checkWorkers(t: Target, read: Reader) {
  const base = "/accounts/" + t.account + "/workers";
  const scripts = base + "/scripts/";
  const domains = base + "/domains?service=";
  const [
    webDomains,
    apiDomains,
    webSettings,
    apiSettings,
    webDev,
    apiDev,
    routes,
  ] = await Promise.all([
    read(domains + t.web),
    read(domains + t.api),
    read(scripts + t.web + "/settings"),
    read(scripts + t.api + "/settings"),
    read(scripts + t.web + "/subdomain"),
    read(scripts + t.api + "/subdomain"),
    read("/zones/" + t.zoneId + "/workers/routes"),
  ]);
  const attached = z.array(Domain).parse(webDomains);
  const hosts = [t.hostname, t.agent, t.webhook];
  requireSecurity(
    attached.length === 3 &&
      hosts.every((hostname) =>
        attached.some(
          (d) =>
            d.enabled &&
            !d.previews_enabled &&
            d.zone_id === t.zoneId &&
            d.zone_name === t.zone &&
            d.hostname === hostname &&
            d.service === t.web &&
            d.environment === "production",
        ),
      ) &&
      z.array(Domain).parse(apiDomains).length === 0,
    "Keel domain ownership mismatch",
  );
  requireSecurity(
    Subdomain.safeParse(webDev).success &&
      Subdomain.safeParse(apiDev).success &&
      !z
        .array(z.object({ script: z.string().nullish(), pattern: z.string() }))
        .parse(routes)
        .some(
          (r) =>
            r.script === t.web ||
            r.script === t.api ||
            matchesHost(r.pattern, hosts),
        ),
    "Unexpected Worker route or development URL",
  );
  const web = Settings.parse(webSettings).bindings;
  const api = Settings.parse(apiSettings).bindings;
  const unique = (items: typeof web) =>
    new Set(items.map((b) => b.name)).size === items.length;
  const text = (items: typeof web, name: string) =>
    items.find((b) => b.name === name && b.type === "plain_text")?.text;
  requireSecurity(
    unique(web) &&
      unique(api) &&
      ["ACCESS_AUD", "ACCESS_TEAM_DOMAIN"].every((name) =>
        api.some((b) => b.type === "secret_text" && b.name === name),
      ) &&
      web.some(
        (b) =>
          b.name === "API" &&
          b.type === "service" &&
          b.service === t.api &&
          (b.environment ?? "production") === "production",
      ) &&
      text(web, "MAC_AGENT_API_HOST") === t.agent &&
      text(web, "PLAID_WEBHOOK_HOST") === t.webhook &&
      text(api, "ENVIRONMENT") === t.stage &&
      text(api, "APP_ACCESS_WEB_ORIGIN") === t.origin &&
      text(api, "APP_ACCESS_API_ORIGIN") === "https://" + t.agent &&
      text(api, "MAC_AGENT_API_ORIGIN") === "https://" + t.agent &&
      text(api, "PLAID_WEBHOOK_URL") ===
        "https://" + t.webhook + "/webhooks/plaid",
    "Keel Worker bindings or environment mismatch",
  );
  const limits = api.filter((b) => b.type === "ratelimit");
  const wanted = workerRateLimits(t.stage);
  requireSecurity(
    limits.length === wanted.length &&
      wanted.every((expected) =>
        limits.some(
          (b) =>
            b.name === expected.name &&
            b.namespace_id === expected.namespace_id &&
            fingerprint(b.simple) === fingerprint(expected.simple),
        ),
      ),
    "Worker rate limit drift. Redeploy the reviewed Worker configuration",
  );
}

const Policy = z.looseObject({
  id: z.string().min(1),
  decision: z.enum(["allow", "non_identity", "deny"]),
  include: z.array(z.record(z.string(), z.unknown())).min(1),
});

async function checkAccess(t: Target, read: Reader) {
  const path = "/accounts/" + t.account + "/access/apps/" + t.appId;
  const [application, policies] = await Promise.all([
    read(path),
    read(path + "/policies"),
  ]);
  const app = z
    .object({
      id: z.literal(t.appId),
      type: z.literal("self_hosted"),
      domain: z.literal(t.hostname),
      aud: z.literal(t.aud),
      self_hosted_domains: z.array(z.literal(t.hostname)).optional(),
      destinations: z
        .array(
          z.object({ type: z.literal("public"), uri: z.literal(t.hostname) }),
        )
        .optional(),
    })
    .safeParse(application);
  const result = z.array(Policy).safeParse(policies);
  if (t.stage === "preview")
    requireSecurity(
      z
        .object({
          http_only_cookie_attribute: z.literal(true),
          enable_binding_cookie: z.literal(true),
        })
        .safeParse(application).success,
      "Preview Access cookie protection missing",
    );
  requireSecurity(
    app.success &&
      result.success &&
      result.data.some((p) => p.decision === "allow") &&
      result.data.some((p) => p.decision === "non_identity") &&
      result.data.every(
        (p) =>
          p.decision === "deny" ||
          !p.include.some((rule) => "everyone" in rule),
      ),
    "Access application or policy mismatch",
  );
  return fingerprint(
    result.data.sort((a, b) => a.id.localeCompare(b.id, "en")),
  );
}

type State = Awaited<ReturnType<typeof inspect>>;
async function inspect(target: Target, api: ReturnType<typeof client>) {
  const [snapshot, policyHash] = await Promise.all([
    api.snapshot(),
    checkAccess(target, api.read),
    checkWorkers(target, api.read),
    target.stage === "preview" &&
      api
        .read(
          "/zones/" +
            target.zoneId +
            "/rulesets/phases/" +
            responsePhase +
            "/entrypoint",
        )
        .then((ruleset) => checkPreviewHsts(target, ruleset)),
  ]);
  const plan = changes(target, snapshot);
  return {
    snapshot,
    policyHash,
    plan,
    approval:
      target.stage +
      ":" +
      fingerprint({
        account: target.account,
        zone: target.zoneId,
        application: target.appId,
        policyHash,
        snapshot,
        plan,
      }),
  };
}

function verifyChange(before: State, after: State, role: string) {
  const old = before.plan.find((p) => p.role === role);
  const revised = after.plan.find((p) => p.role === role);
  requireSecurity(
    revised?.operation === "keep" &&
      (old?.operation === "create" || old?.id === revised.id) &&
      (!before.snapshot || before.snapshot.id === after.snapshot?.id) &&
      before.policyHash === after.policyHash,
    "Keel rule did not verify after writing",
  );
  const others = (snapshot: Snapshot, id?: string) =>
    (snapshot?.rules ?? []).filter((r) => r.id !== id);
  requireSecurity(
    fingerprint(others(before.snapshot, old?.id)) ===
      fingerprint(others(after.snapshot, revised.id)),
    "Concurrent firewall edits detected. Stop and review the zone",
  );
}

export async function runSecurity(
  modeInput: string,
  raw: NodeJS.ProcessEnv,
  send: typeof fetch = fetch,
) {
  const mode = Mode.parse(modeInput);
  const t = configuration(raw);
  const api = client(t, send);
  let state = await inspect(t, api);
  if (mode === "plan")
    return {
      environment: t.stage,
      rules: state.plan.map((p) => ({ role: p.role, operation: p.operation })),
      accessPolicyFingerprint: state.policyHash,
      access: t.policyPin === state.policyHash ? "verified" : "review required",
      approval: t.policyPin === state.policyHash ? state.approval : undefined,
    };
  requireSecurity(
    t.policyPin === state.policyHash,
    "Access policy drift or missing private policy fingerprint",
  );
  if (mode === "apply") {
    requireSecurity(
      t.approval === state.approval,
      "Missing or stale approval. Review a fresh security plan",
    );
    for (const change of state.plan) {
      if (change.operation === "keep") continue;
      const before = await inspect(t, api);
      requireSecurity(
        state.approval === before.approval,
        "Concurrent changes detected before writing",
      );
      await api.write(before.snapshot, change);
      state = await inspect(t, api);
      verifyChange(before, state, change.role);
    }
  }
  requireSecurity(
    state.plan.every((p) => p.operation === "keep"),
    "Firewall drift. Review security-plan",
  );
  return {
    environment: t.stage,
    firewall: "verified",
    workers: "verified",
    access: "verified",
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  runSecurity(process.argv[2] ?? "", process.env)
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error: unknown) => {
      console.error(
        error instanceof SecurityError
          ? error.message
          : "Security check failed. Check private inputs, API access and response formats.",
      );
      process.exitCode = 1;
    });
}

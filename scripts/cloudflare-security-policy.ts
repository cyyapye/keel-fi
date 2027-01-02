import { createHash } from "node:crypto";
import { z } from "zod";
import {
  macAgentApiOrigin,
  plaidWebhookUrl,
} from "./preview-deployment-config";

export const Environment = z.enum(["preview", "production"]);
export const CloudflareId = z.string().regex(/^[0-9a-f]{32}$/);
export const Token = z.string().regex(/^[\w.-]{20,512}$/);

export function configuration(raw: NodeJS.ProcessEnv) {
  const stage = Environment.parse(raw.ENV);
  const prefix = "KEEL_" + stage.toUpperCase() + "_";
  const value = (name: string) => raw[prefix + name];
  const label = stage === "preview" ? "keel-preview" : "keel";
  // The label and Worker names are fixed independently of the supplied zone.
  const url = z
    .string()
    .regex(/^https:\/\/[a-z0-9.-]+\/?$/)
    .parse(value("URL"));
  const origin = new URL(url);
  const zone = origin.hostname.slice(label.length + 1);
  if (
    !origin.hostname.startsWith(label + ".") ||
    !z.hostname().safeParse(zone).success ||
    !zone.includes(".") ||
    zone.endsWith(".") ||
    url.replace(/\/$/, "") !== origin.origin
  )
    throw new Error("Unexpected Keel origin");
  return {
    stage,
    label,
    zone,
    origin: origin.origin,
    hostname: origin.hostname,
    webhook: plaidWebhookUrl(origin).hostname,
    agent: macAgentApiOrigin(origin).hostname,
    api: label + "-api",
    web: label + "-web",
    account: CloudflareId.parse(value("ACCOUNT_ID")),
    zoneId: CloudflareId.parse(value("ZONE_ID")),
    appId: z.uuid().parse(value("ACCESS_APP_ID")),
    aud: z.string().min(8).max(256).parse(value("ACCESS_AUD")),
    policyPin: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional()
      .parse(value("ACCESS_POLICY_SHA256")),
    readToken: Token.parse(value("SECURITY_READ_TOKEN")),
    // Do not even read a write token when planning or verifying.
    writeToken: () => Token.parse(value("SECURITY_WRITE_TOKEN")),
    approval: value("SECURITY_APPROVAL"),
    legacyIds: {
      webhook: CloudflareId.optional().parse(value("WEBHOOK_RULE_ID")),
      agent: CloudflareId.optional().parse(value("AGENT_RULE_ID")),
    },
  };
}
export type Target = ReturnType<typeof configuration>;

const root = '(http.request.method eq "GET" and http.request.uri.path eq "/")';
const exceptions = [
  'starts_with(http.request.uri.path, "/.well-known/acme-challenge/")',
  'starts_with(http.request.uri.path, "/cdn-cgi/")',
];

export function firewallRules(
  target: Pick<Target, "stage" | "agent" | "webhook">,
) {
  const label = target.stage === "preview" ? "Preview" : "Production";
  function block(
    role: "webhook" | "agent",
    description: string,
    paths: string[],
  ) {
    const host = target[role];
    const allowed = [...paths, ...exceptions].join(" or ");
    return {
      role,
      host,
      rule: {
        ref: `keel_${target.stage}_${role}`,
        description: `Keel ${label} - restrict ${description}`,
        action: "block",
        enabled: true,
        expression: `(http.host eq "${host}" and not ( ${allowed} ))`,
      },
    };
  }
  return [
    block("webhook", "webhook routes", [
      '(http.request.method eq "POST" and http.request.uri.path eq "/webhooks/plaid")',
      root,
    ]),
    block("agent", "agent and OAuth routes", [
      root,
      '(http.request.method in {"GET" "OPTIONS"} and http.request.uri.path in {"/.well-known/oauth-protected-resource" "/.well-known/oauth-protected-resource/mcp" "/.well-known/oauth-authorization-server"})',
      '(http.request.method in {"POST" "OPTIONS"} and http.request.uri.path in {"/oauth/register" "/oauth/token"})',
      '(http.request.method in {"GET" "POST" "OPTIONS"} and http.request.uri.path eq "/mcp")',
      '(http.request.method in {"GET" "POST" "PATCH" "OPTIONS"} and starts_with(http.request.uri.path, "/api/v1/"))',
      '(http.request.method eq "POST" and starts_with(lower(http.request.uri.path), "/api/automation/") and lower(http.request.uri.path) contains "/mac-agent/")',
    ]),
  ];
}

// Fingerprints bind a private plan to the reviewed inputs without printing
// credentials, rule IDs, policy principals or the zone's unrelated expressions.
export function fingerprint(value: unknown) {
  return createHash("sha256")
    .update(
      JSON.stringify(value, (_, item: unknown) =>
        item && typeof item === "object" && !Array.isArray(item)
          ? Object.fromEntries(
              Object.entries(item).sort(([a], [b]) => a.localeCompare(b, "en")),
            )
          : item,
      ),
    )
    .digest("hex");
}

export const Phase = "http_request_firewall_custom";
export const Rule = z.looseObject({
  id: CloudflareId,
  ref: z.string().optional(),
  description: z.string().optional(),
  expression: z.string(),
  enabled: z.boolean(),
  action: z.string(),
});
export const Ruleset = z.object({
  id: CloudflareId,
  kind: z.literal("zone"),
  phase: z.literal(Phase),
  version: z.string(),
  rules: z.array(Rule),
});
export type Snapshot = z.infer<typeof Ruleset> | null;

export class SecurityError extends Error {}
export function requireSecurity(ok: unknown, message: string): asserts ok {
  if (!ok) throw new SecurityError(message);
}

// Only compare whitespace outside quoted strings. A changed literal is drift.
const normalized = (expression: string) =>
  expression
    .trim()
    .replace(/"[^"]*"|\s+/g, (part) => (part.startsWith('"') ? part : " "));

// A prefix alone cannot establish ownership. An outer OR could make a
// formerly dedicated rule govern other applications. Reject unfamiliar syntax.
function scoped(expression: string, host: string) {
  const prefix = `(http.host eq "${host}" and not ( `;
  if (!expression.startsWith(prefix) || !expression.endsWith(" ))"))
    return false;
  const body = expression.slice(prefix.length, -3).replace(/"[^"\\]*"/g, "");
  if (/["\\#]|http\.host/i.test(body)) return false;
  let depth = 0;
  for (const char of body) {
    if (char === "(") depth++;
    if (char === ")" && --depth < 0) return false;
  }
  return depth === 0;
}

// Only these explicitly later phases cannot skip the custom rules here.
// Treat current phase, current ruleset, rule lists and unknown shapes as unsafe.
const laterPhases = z.strictObject({
  phases: z
    .array(
      z.enum([
        "http_ratelimit",
        "http_request_firewall_managed",
        "http_request_sbfm",
      ]),
    )
    .min(1),
});

type LiveRule = z.infer<typeof Rule>;

function otherHost(expression: string, hosts: string[]) {
  const host = /^\(?http\.host eq "([a-z0-9.-]+)"\)?$/i.exec(
    normalized(expression),
  )?.[1];
  return !!host && !hosts.includes(host.toLowerCase());
}

function checkEarlierSkips(
  rules: LiveRule[],
  live: LiveRule | undefined,
  hosts: string[],
) {
  const earlier = live ? rules.slice(0, rules.indexOf(live)) : rules;
  for (const other of earlier) {
    if (!other.enabled || other.action !== "skip") continue;
    if (laterPhases.safeParse(other.action_parameters).success) continue;
    requireSecurity(
      otherHost(other.expression, hosts),
      "Review preceding skip rule before continuing",
    );
  }
}

const hostSet = (t: Target) => `{"${t.hostname}" "${t.agent}" "${t.webhook}"}`;

// This rule covers all three hosts and is never a route-rule write target.
// Keep it in the snapshot for quota, approval and concurrent-change checks.
function previewTransport(t: Target, rules: LiveRule[]) {
  const matches = rules.filter(
    (r) =>
      r.description === "Keel Preview - require TLS 1.3 for HTTPS requests",
  );
  const rule = matches[0];
  requireSecurity(
    rule &&
      matches.length === 1 &&
      rule.enabled &&
      rule.action === "block" &&
      normalized(rule.expression) ===
        `(ssl and cf.tls_version ne "TLSv1.3" and http.host in ${hostSet(t)})` &&
      !firewallRules(t).some(
        ({ role, rule: expected }) =>
          rule.id === t.legacyIds[role] || rule.ref === expected.ref,
      ),
    "Preview TLS request block missing or changed",
  );
  checkEarlierSkips(rules, rule, [t.hostname, t.agent, t.webhook]);
  return rule;
}

export const responsePhase = "http_response_headers_transform";
const hstsName = "strict-transport-security";
const hstsSetting = z.strictObject({
  headers: z
    .record(
      z.string().refine((name) => name.toLowerCase() === hstsName),
      z.strictObject({
        operation: z.literal("set"),
        value: z.literal("max-age=63072000"),
      }),
    )
    .refine((headers) => Object.keys(headers).length === 1),
});

export function checkPreviewHsts(t: Target, value: unknown) {
  const { rules } = z
    .object({
      kind: z.literal("zone"),
      phase: z.literal(responsePhase),
      rules: z.array(Rule),
    })
    .parse(value);
  const matches = rules.filter(
    (r) => r.description === "Keel Preview - HSTS on missing HTTPS responses",
  );
  const rule = matches[0];
  const expected = `(ssl and http.host in ${hostSet(t)} and not any(lower(http.response.headers.names[*])[*] eq "strict-transport-security"))`;
  requireSecurity(
    rule &&
      matches.length === 1 &&
      rule.enabled &&
      rule.action === "rewrite" &&
      normalized(rule.expression) === expected &&
      hstsSetting.safeParse(rule.action_parameters).success,
    "Preview HSTS response rule missing or changed",
  );
  for (const other of rules) {
    if (
      other === rule ||
      !other.enabled ||
      otherHost(other.expression, [t.hostname, t.agent, t.webhook])
    )
      continue;
    const actions = z
      .object({ headers: z.record(z.string(), z.unknown()) })
      .safeParse(other.action_parameters);
    requireSecurity(
      actions.success &&
        !Object.keys(actions.data.headers).some(
          (name) => name.toLowerCase() === hstsName,
        ),
      "Review overlapping Preview HSTS transforms",
    );
  }
}

export function changes(target: Target, snapshot: Snapshot) {
  const rules = snapshot?.rules ?? [];
  requireSecurity(
    new Set(rules.map((r) => r.id)).size === rules.length,
    "Duplicate rule IDs",
  );
  const transport =
    target.stage === "preview" ? previewTransport(target, rules) : undefined;
  const candidates = rules.filter((r) => r !== transport);
  const plan = firewallRules(target).map(({ role, host, rule }) => {
    const matches = candidates.filter(
      (r) =>
        r.id === target.legacyIds[role] ||
        r.ref === rule.ref ||
        r.description === rule.description ||
        r.expression.toLowerCase().includes('"' + host + '"'),
    );
    requireSecurity(matches.length <= 1, "Ambiguous Keel rule ownership");
    const live = matches[0];
    checkEarlierSkips(rules, live, [host]);
    if (!live) {
      requireSecurity(
        !target.legacyIds[role],
        "Missing pinned rule. Review before replacement",
      );
      return { role, rule, operation: "create" as const };
    }
    const exact = normalized(live.expression) === rule.expression;
    // Opaque dashboard refs require either exact parity or a private ID pin.
    const pin = target.legacyIds[role];
    requireSecurity(
      (!pin || pin === live.id) &&
        live.description === rule.description &&
        live.action === "block" &&
        (live.ref === rule.ref || exact || pin === live.id) &&
        scoped(normalized(live.expression), host),
      "Conflicting name, role or host. Review the shared zone manually",
    );
    return {
      role,
      rule,
      id: live.id,
      operation:
        exact && live.enabled ? ("keep" as const) : ("update" as const),
    };
  });
  requireSecurity(
    rules.length + plan.filter((p) => p.operation === "create").length <= 5,
    "Insufficient free rule slots. No shared rules may be displaced",
  );
  return plan;
}

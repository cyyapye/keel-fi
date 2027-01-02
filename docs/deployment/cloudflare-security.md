# Recreating Keel's Cloudflare security controls

The [policy](../../scripts/cloudflare-security-policy.ts) owns two exact-host
Block rules for each environment. The
[operator command](../../scripts/cloudflare-security.ts) reads Worker and Access
settings and can change only these firewall rules. Creating a Worker, domain,
Access application, credential or database is a separate
[deployment](cloudflare.md#production-configuration). There is no scheduled
reconciliation or automatic production deployment.

## Automated Preview verification

[Keel Preview security](../../.github/workflows/preview-security.yml) runs on
GitHub Actions using the protected `preview` environment on main. It compares
live settings after each successful Preview deployment, on Monday at 16:23 UTC
and on dispatch. It does not deploy or modify Cloudflare. A comparison failure
after deployment needs investigation. It does not roll back either Worker.

A successful `make security-apply ENV=preview` dispatches the workflow via the
authenticated GitHub CLI. After dashboard edits, direct API changes or a
partially successful operation, run `make preview-security-check` immediately.
Follow the returned run to completion on the expected main SHA. If dispatch
fails, retry only the check. Never replay a write to trigger verification.
Out-of-band changes have no event subscription and rely on Monday's backstop.

The dedicated account reader checks its live status and expiry daily at 03:37
UTC and on direct dispatch. The daily job fails starting 14 UTC calendar days
before expiry until renewal, including after a missed day. A missing expiry,
invalid reader or failed comparison also fails the relevant job. Enable
[failed workflow notifications](https://docs.github.com/en/subscriptions-and-notifications/how-tos/managing-github-actions-notifications)
for the operator who owns the schedule. Confirm delivery privately. GitHub
schedules can be delayed or dropped. Check the last successful run after
schedule changes or prolonged inactivity.

Renew the reader in place or replace it in private storage before expiry. After
replacement, dispatch the check and confirm both steps before retiring the old
reader. Never grant token management to this workflow. Keep the approved policy
fingerprint independent of the observed settings. When a policy change is
intentional, review it privately before replacing the pin. See the
[environment setup](../../.github/workflows/README.md#github-preview-environment)
and
[verification budget](../engineering/recurring-work-budgets.md#preview-security-verification).

## Preview edge controls

Provision these separately before running the operator on Preview. The operator
verifies these controls and never creates or edits them. Keep the shared zone
defaults unchanged. Use only the three exact Preview hosts listed below.

- Enable HttpOnly and Binding Cookie on the dashboard Access application.
- Add an active custom Block rule named
  `Keel Preview - require TLS 1.3 for HTTPS requests`. Use the exact expression
  in `previewTransport` in the
  [policy](../../scripts/cloudflare-security-policy.ts). This filters HTTPS
  requests after negotiation. A per-host handshake minimum requires
  [Advanced Certificate Manager](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/minimum-tls/).
- Add the response header transform named
  `Keel Preview - HSTS on missing HTTPS responses`. Use the expression and
  static header setting in `checkPreviewHsts`. Match header names
  case-insensitively to preserve stronger policies. Verify that unauthenticated
  Access redirects and both machine host roots send exactly one two-year HSTS
  header and that agent discovery retains its additional directives. Check TLS
  1.2 receives 403 and hybrid TLS 1.3 retains normal responses. Use no
  credentials for these probes.

## Transport checks

The deployed web Worker requires Cloudflare's
[negotiated group](https://developers.cloudflare.com/changelog/post/2026-12-15-tls-client-key-exchange-group/)
to be `X25519MLKEM768` on every dashboard, webhook, agent and app-access
request. Missing, unknown and classical groups get an empty uncached 403 before
assets or API dispatch. A Worker cannot change the handshake or protect request
bytes already sent. Use hybrid-only senders for machine credentials. The
protected smoke must pass using the pinned Node runtime. Separately check that a
classical-only client cannot fetch public agent discovery. Keep all hostnames,
tokens and connection records private. Reconnect viewer hosts, external provider
browsers, Worker outbound fetches and Access sign-in have separate TLS owners.

## Set up an environment

Use the existing private Preview resources or the separately approved production
resources. In the following examples replace `example.com` with the managed zone
privately. The host labels and service names are fixed by the policy.

| Environment | Dashboard                  | Web Worker         | Private API        |
| ----------- | -------------------------- | ------------------ | ------------------ |
| Preview     | `keel-preview.example.com` | `keel-preview-web` | `keel-preview-api` |
| Production  | `keel.example.com`         | `keel-web`         | `keel-api`         |

1. Protect the exact dashboard hostname with one self-hosted Access app. Review
   the owner's allow policies, identity requirements and deployment
   service-token policy privately. Keep the companion apps and dedicated machine
   hosts separate. No bypass or everyone grant is expected.
2. Deploy the private API with the matching `ENVIRONMENT`, Access audience and
   issuer. Use the
   [six native limits](../engineering/recurring-work-budgets.md#http-rate-limits).
   The generator and both Wrangler templates are tested together. Preview uses
   namespaces 11094–11099 and production uses 11194–11199.
3. Following the
   [Preview generator](../../scripts/preview-deployment-config.ts), add
   `-webhooks` and `-agents` to the first dashboard label. Bind exactly these
   three custom domains to the web Worker. Disable `workers.dev` and preview
   URLs on both Workers. Keep the API off public routes. Set the web `API`
   service to the matching API Worker, `MAC_AGENT_API_HOST` to the agent
   hostname and `PLAID_WEBHOOK_HOST` to the webhook hostname. Set API
   `APP_ACCESS_WEB_ORIGIN` to the dashboard origin, `MAC_AGENT_API_ORIGIN` and
   `APP_ACCESS_API_ORIGIN` to the agent origin, and `PLAID_WEBHOOK_URL` to the
   webhook origin followed by `/webhooks/plaid`. Use HTTPS. Cloudflare calls the
   live version of each separately named service its `production` environment,
   including Preview.
4. Check the live configuration as below before opening the environment to users
   or connecting providers. These checks require the Workers and domains to
   exist first. Keep normal authentication and the Worker allowlists enabled.

## Private operator inputs

Run from a reviewed checkout with the pinned project dependencies. Inject
variables into a private process environment from a secret manager. Never put
values in Git, command-line arguments, shared logs or the worktree. Prefix each
suffix below with `KEEL_PREVIEW_` or `KEEL_PRODUCTION_` for the selected target.
Use separate credentials and approvals. The command has no default environment.

| Suffix                             | Required value                                                                                                                                                         |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `URL`                              | Exact HTTPS dashboard origin                                                                                                                                           |
| `ACCOUNT_ID`, `ZONE_ID`            | Cloudflare account and zone IDs                                                                                                                                        |
| `ACCESS_APP_ID`, `ACCESS_AUD`      | Dashboard Access application UUID and audience                                                                                                                         |
| `SECURITY_READ_TOKEN`              | Read access to the target zone WAF and Worker routes, account Worker domains and settings, and Access apps and policies. Preview also needs Zone Transform Rules Read. |
| `ACCESS_POLICY_SHA256`             | Privately reviewed fingerprint of the dashboard application's policy list                                                                                              |
| `SECURITY_WRITE_TOKEN`             | Apply only, a distinct short-lived WAF write token scoped to that zone                                                                                                 |
| `SECURITY_APPROVAL`                | Apply only, the environment and digest from an approved plan                                                                                                           |
| `WEBHOOK_RULE_ID`, `AGENT_RULE_ID` | Optional private pins for existing dashboard-created rules                                                                                                             |

Keep the write credential out of regular deployments. Cloudflare permissions can
cover other apps in the same zone. Review the plan and the code that will use
the token. Do not run an untrusted checkout with live credentials.

## Plan, apply and verify

```sh
make security-plan ENV=preview
make security-verify ENV=preview
```

Both commands issue GETs only. On first setup, review the application, policy
principals, groups, decisions and service tokens directly in Cloudflare before
pinning the plan's `accessPolicyFingerprint` privately. Never automatically copy
a changed fingerprint into the trusted configuration. The fingerprint covers the
returned application policy objects, including their selectors. It cannot prove
the membership of external groups or the configuration of an identity provider.
A missing or different pin withholds approval and fails verification.

Review the [exact expressions](../../scripts/cloudflare-security-policy.ts) and
compare the plan's `keep`, `create` or `update` operations against the expected
hosts. A clean verification exits zero. Treat an error, incomplete inventory,
unexpected origin, changed limit or unresolved drift as a release blocker.
Repair Access or Worker drift through its owning deployment. Re-run the plan
after any repair.

Only if a firewall change is approved, inject the exact plan's `approval` and
the separate write credential for that invocation. Run the following commands
and then remove both inputs from the process environment.

```sh
make security-apply ENV=preview
make security-verify ENV=preview
```

For a future production release, use `ENV=production` with its own private
inputs, reviewed plan and explicit production authorization. Never reuse the
Preview plan, secrets or application audience.

## Shared zone and recovery

- A matching zone route, disabled custom domain, enabled preview URL or earlier
  skip with ambiguous scope blocks the comparison. Check the Worker secret
  binding names for the Access audience and issuer. The authenticated release
  smoke checks the configured values in use.
- Keep the Free path-only rate rule unused by Keel. The two environments
  together use five custom rules including the Preview TLS block. The tool
  counts unrelated rules against the five-slot ceiling and never upgrades a
  plan.
- Existing dashboard rules must have the matching description, Block action and
  exact expression. Future updates to a changed allowlist require the managed
  reference or the reviewed private ID of the legacy rule. An ambiguous match or
  a different host scope stops the operation.
- [New rules](https://developers.cloudflare.com/waf/custom-rules/create-api/)
  are appended.
  [Changes](https://developers.cloudflare.com/ruleset-engine/rulesets-api/update-rule/)
  target one rule ID. A confirmed empty phase can be initialized with a new
  entry point. No whole-zone replacement, reordering, deletion or wildcard
  routing is performed.
- Serialize operators. The API calls are separate, so concurrent changes and
  partial success are possible. Every write gets a fresh preflight and readback.
  On failure, inspect the zone, compare unrelated rules with the prior state and
  generate a new plan. Do not replay the previous approval. For an outage,
  disable only the affected Keel rule, retain Access and Worker authentication,
  then restore the last reviewed policy under a new approval.
- Preview releases independently test both disallowed GETs, expected root
  responses, OAuth discovery, webhook and agent authentication, Access and the
  exact Worker versions. This checks observable behavior without giving CI a WAF
  credential. Run the authenticated configuration comparison at provisioning,
  before sign-off and after policy changes. Repeat the same behavior checks for
  an approved production deployment.

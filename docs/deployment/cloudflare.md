# Cloudflare deployment runbook

This runbook covers the automatic private preview and the manually approved
production path. Repository bootstrap never deploys resources or requests
deployment secrets.

## Resources

Create in a private Cloudflare account:

- D1 database for canonical records;
- R2 bucket with public access disabled;
- Queue for ingestion proposals and a separate dead-letter Queue with no
  automatic consumer;
- private API Worker with its daily 13:00 UTC Cron Trigger and a static-assets
  Worker with a service binding; and
- Access application protecting the public app origin. When Robinhood is
  enabled, the same web Worker also owns a dedicated webhook custom domain that
  exposes only `POST /webhooks/plaid` and relies on Plaid signature validation
  instead of Access. Local portfolio agents use a separate custom domain that
  exposes only exact machine routes and requires a Keel device token.

Replace the D1 template ID in `apps/api/wrangler.jsonc` only in private
deployment configuration. Do not commit account IDs, database IDs, audiences,
team domains, or tokens.

## Isolating the firewall on a shared zone

Use the [security provisioning runbook](cloudflare-security.md) to plan, apply
and verify these controls. Use two custom Block rules. Put one exact hostname
match outside each entire negated allowlist. Keep the browser host and sibling
applications out of both rules. Leave the zone-wide Free rate rule unused
because its path filter cannot distinguish hosts. The private API Worker owns
the
[request budgets](../engineering/recurring-work-budgets.md#http-rate-limits).
Use separate limiter namespaces across environments and Keel-prefixed counters.
Do not add a wildcard Worker route.

- The webhook host permits only `POST /webhooks/plaid` for application traffic.
- The agent host permits read and preflight for the three OAuth discovery paths,
  POST and preflight for registration and token exchange, GET, POST and
  preflight for MCP, and GET, POST, PATCH and preflight under `/api/v1/`. Permit
  POST for the automation routes containing `/mac-agent/`. The web Worker still
  checks exact operations before private dispatch.
- Both rules leave `GET /` to the existing 404 deployment checks and preserve
  Cloudflare and certificate validation paths under `/cdn-cgi/` and
  `/.well-known/acme-challenge/`.

Read back the exact hostname, expression, Block action and active status after
any change. Check the deployment probes for both dedicated hosts. If a rule
blocks legitimate traffic, disable only that rule. Keep Access, authentication,
webhook verification and the Worker route checks enabled. Review these
allowlists when adding a public endpoint.

## Local D1

```sh
pnpm install --frozen-lockfile
pnpm db:migrate:local
pnpm db:seed:local
pnpm db:check:local
pnpm dev
```

These commands use the populated `default` local scenario. Set
`KEEL_LOCAL_SCENARIO=empty-holdings` to prepare the empty Holdings state, or use
the discoverable Make targets documented in the repository README. Wrangler
persists named local D1 profiles under the ignored `.keel-local/scenarios`
directory.

## Automatic preview deployment

Every exact SHA pushed to `main` must first pass complete native verification,
secret scanning and the pinned project contract. The same workflow then enters
the GitHub `preview` environment and runs one serialized deployment:

1. Validate every environment value and generate ignored private Wrangler
   configuration.
2. Export D1 to the isolated deployment runner, encrypt it with the independent
   preview backup passphrase, decrypt and byte-compare a verification copy,
   record both hashes, and delete plaintext copies. Store the complete encrypted
   export and manifest in the separate private R2 bucket with 14-day retention
   locks and expiry, then read them back and verify their lengths and hashes.
   The workflow removes runner-local copies during its final cleanup.
3. Apply every pending D1 migration. Ordinary deployments never seed, reset,
   import, or restore the remote preview database.
4. Deploy the private API Worker with the merged SHA as its version tag, then
   build and deploy the web Worker with the same tag.
5. Use a dedicated Access service token to prove unauthenticated and invalid
   requests are denied, while an authenticated request reaches the protected
   health and dashboard surfaces. Separately prove the webhook hostname root is
   `404`, its unsigned Plaid endpoint fails closed, the agent hostname root is
   `404`, and an unauthenticated agent request is rejected.
6. Run the preview-only resource smoke. It performs `SELECT 1` through the D1
   binding, writes/reads/deletes a constant non-financial R2 canary, and
   publishes a typed Queue canary whose handler has an acknowledge-only path. It
   does not query a household, read a document, run a source scan, or mutate
   accepted records.
7. Compare the API and web runtime SHA/version metadata with Wrangler's
   deployment output, then store and read-back verify the non-sensitive release
   record in private R2 with 90-day retention.

The job is fail-closed: no migration occurs unless the encrypted backup uploads
and complete read-back verify successfully. The web Worker cannot deploy until
the API deploy succeeds, and a smoke or exact-version mismatch fails the
deployment. Cloudflare D1 also keeps Time Travel history and captures a backup
when migrations apply; the encrypted export is the separate release recovery
point. GitHub artifact quota does not gate this storage path. The destination,
capacity guard and scoped temporary credentials are defined in
[backup and recovery](backup-and-recovery.md).

### Completed pre-live M9 cutover

The M9.2 canonical-only cutover completed against fully synthetic preview state
in
[run `31919271581`](https://github.com/cyyapye/keel-fi/actions/runs/31919271581).
The run retained an encrypted backup, rebuilt D1 through migration `0019`,
proved the removed transition objects and contract value were absent, deployed
the exact merge SHA, and passed the protected smokes. The temporary reset action
was then removed. Current preview workflows only apply forward migrations and
never seed, reset, import, or restore remote D1.

Configure the GitHub environment and Access service policy as documented in
[the workflow README](../../.github/workflows/README.md). Cloudflare account,
database, Worker, R2, Queue, Access, and token values remain outside Git.

The preview ingestion consumer must name its dedicated dead-letter Queue. The
checked-in production template uses `keel-ingestion-dlq`; create that Queue
before the first deployment. A failed message is retained there after the
consumer's three retries instead of being deleted.

## Production configuration

Configure these bindings outside Git:

- `ACCESS_AUD`: Access application audience;
- `ACCESS_TEAM_DOMAIN`: the exact team hostname used as JWT issuer;
- `MAC_AGENT_API_ORIGIN`: the dedicated HTTPS origin that accepts only scoped
  portfolio-agent requests;
- the complete shared Plaid connector secret group documented in
  [Robinhood holdings sync](robinhood-holdings-sync.md) and
  [cash accounts](cash-accounts.md), when either integration is enabled;
- any other future connector token as an isolated secret, not a general
  environment variable;
- `R2_SIGNING_KEY` only if the selected signed-URL mechanism requires one.

Production `ENVIRONMENT` remains `production`. Do not set it to `local` or add a
fallback. Keep the API Worker off `workers.dev` and preview URLs. Route `/api/*`
through the public web Worker to the API Worker with a service binding so the
Access assertion is preserved. If Robinhood is enabled, route only
`POST /webhooks/plaid` from a dedicated custom domain through the same service
binding, set its exact URL as `PLAID_WEBHOOK_URL`, and return `404` for every
other path on that hostname. Route only the documented portfolio-agent machine
paths from a separate custom domain, set its origin as `MAC_AGENT_API_ORIGIN`,
and return `404` for every other path on that hostname.

## Manually approved production sequence

1. Complete [the deployment checklist](checklist.md).
2. Export and verify the current D1 database.
3. Apply forward migrations to a preview database.
4. Run synthetic/preview smoke tests and Access negative tests.
5. Apply migrations to production.
6. Deploy the private API Worker, then the web Worker and static assets. Follow
   the [shared-zone security runbook](cloudflare-security.md) and require
   `make security-verify ENV=production` before accepting traffic.
7. Verify missing, malformed, and valid Access assertions.
8. Verify the dashboard, evidence review, D1 writes, private R2 behavior, and
   Queue binding.
9. Record deployed Git commit, migration list, resource versions, and evidence.

Wrangler command shapes:

```sh
pnpm exec wrangler d1 migrations apply keel-production \
  --remote --config apps/api/wrangler.jsonc
pnpm --filter @keel/api exec wrangler deploy
pnpm --filter @keel/web build
pnpm --filter @keel/web exec wrangler deploy
```

Run production commands only after replacing private deployment configuration
and obtaining explicit deployment approval. Do not reuse the automatic preview
job or its credentials for production.

## Queue failure recovery

The Plaid holdings path retries every two minutes. Its third and final retry
therefore runs after the five-minute D1 sync lease can be reclaimed. A real
Worker/D1 fake-clock test covers termination immediately after the first lease,
the blocked retries, stale-lease expiration, successful processing, and replay.

The ingestion dead-letter Queue has no automatic consumer. Inspect it with a
Cloudflare API token scoped to Queues read/write in the intended account:

```sh
pnpm queue:dlq list
```

The command prints only Cloudflare message ID, attempts, timestamps, Keel job
type, and opaque internal message ID. It never prints the body. For a selected
message, first run the validation-only form:

```sh
pnpm queue:dlq redrive --message-id <cloudflare-message-id>
```

After fixing or confirming the cause and obtaining recovery approval, apply the
same exact selection:

```sh
pnpm queue:dlq redrive --message-id <cloudflare-message-id> --apply
```

The tool validates the job against Keel's current Zod queue contracts,
re-publishes the same body and message ID to `keel-ingestion`, and only then
purges the exact peeked DLQ reference. Set `KEEL_INGESTION_DLQ_NAME` and
`KEEL_INGESTION_QUEUE_NAME`, or pass `--source` and `--destination`, for preview
or another explicitly approved environment. `CLOUDFLARE_ACCOUNT_ID` and
`CLOUDFLARE_API_TOKEN` are required and must not be logged or committed.

Recovery remains at-least-once. If re-publication or purge is not confirmed, the
command fails closed and tells the operator to reconcile the destination and D1
delivery/run state before retrying; do not assume an unconfirmed request did
nothing. Leave unsupported message types in the DLQ for investigation.

The web Worker must keep `workers_dev` and preview URLs disabled in private
deployment configuration. Public app routes remain Access-protected. The
optional Plaid hostname is webhook-only and signature-authenticated. Queue
consumers accept typed opaque internal IDs and resolve all provider or source
state from D1 before work begins. The agent hostname is machine-route-only and
each request is authenticated by a target-scoped token whose digest lives in D1.

## Access validation

The API independently verifies the `Cf-Access-Jwt-Assertion` signature against
the exact team issuer and application audience. A production request with a
missing assertion must return `401`; an invalid assertion must also return
`401`. These checks are release blockers.

## R2

Keep public development URLs and custom public domains disabled. Object keys
must be opaque and absent from ordinary API output and logs. Document reads must
be authorized by household and expire within five minutes.

## Rollback

Worker code can roll back to a previously verified version. D1 migrations are
forward-only: do not edit or reverse a deployed migration casually. If a schema
change breaks the release, roll back compatible Worker code or restore into a
new D1 database following [backup and recovery](backup-and-recovery.md).

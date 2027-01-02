# Keel contributor instructions

- Keep the public repository synthetic-only. Never commit real holdings,
  balances, people, account identifiers, source documents, messages, tax data,
  credentials, or values copied from a real portfolio.
- Before committing, run `node scripts/check-public-data.mjs --staged` and
  review the staged diff and images for private data. Install the shared hooks
  from a trusted checkout with `make privacy-hooks`. Never bypass them. Use
  GitHub noreply identities for all authors, committers and co-authors.
- Before publishing, pipe proposed commit messages, PR titles and bodies,
  comments and verification text through
  `node scripts/check-public-data.mjs --text`. Review evidence manually too.
  Share synthetic summaries, use `$HOME` for local paths and omit private URLs,
  identifiers and raw logs.
- Treat D1 as the canonical source of application state. UI fixtures may exist
  only in browser tests.
- Use integer minor currency units and integer probabilities in parts per
  million. Never use JavaScript floating-point arithmetic for money.
- External observations create evidence events and proposed changes. They must
  not directly mutate accepted financial records. Acceptance requires a recorded
  human or deterministic policy decision; review does not always mean a human
  approval.
- Forecast snapshots and accepted review decisions are append-only.
- Validate every external boundary with Zod and keep production authentication
  fail-closed.

## Runtime ownership

Run recurring jobs on Cloudflare, including API-key integrations using Worker
secrets. Reserve OVH for persistent private browser sessions or host-only tools.
GitHub Actions owns verification and releases. Before moving a job, establish
the failure and why the existing host cannot meet the need. Review the new owner
and credentials with the project owner. Experiments grant no deployment
authority. Budget owner, trigger, failure limits and live verification. Preserve
the GitHub workflow inventory check for jobs and schedules.

After changing Keel Preview security settings in Cloudflare, immediately run
`make preview-security-check` and confirm the matching GitHub Actions run passes
on main. This includes dashboard and API edits, even partial changes. A
successful `make security-apply ENV=preview` already dispatches this check.
Follow the [Preview security runbook](docs/deployment/cloudflare-security.md).
Never replace an approved Access fingerprint automatically.

## Read-path architecture

- Keep user-facing read endpoints projection-only. Do not put reconciliation,
  backfills, provider or object-storage reads, or writes on a GET critical path;
  perform that work during ingestion, review, sync, or an explicit bounded
  maintenance operation.
- Keep repository round trips independent of the number of returned rows. Do not
  await database, object-storage, or network operations inside a row loop; use
  set-based SQL or bounded batches and indexes that match join, filter, and
  ordering keys.
- Count actual D1 `rows_read` and `rows_written`, including index maintenance,
  independently of returned rows, statement count, and round trips. Inspect
  referenced views and integrity triggers. An indexed lookup repeated over
  household history can still be quadratic. Include positive matches, empty
  results, historical growth and unrelated households in cost holdouts. Grow
  history per returned item, including repeated observation dates; cover the
  complete latest/prior ordering, not just its leading timestamp.
- For collection or read-model changes, add a deterministic synthetic scale case
  with at least 120 items when the domain can exceed 100, or use its documented
  maximum. Assert a fixed query or D1 round-trip budget and inspect
  `EXPLAIN QUERY PLAN` for correlated full scans. Progressive rendering does not
  excuse an inefficient server read.

## Focused discovery

For Keel owners, tests and safeguards, start with
`python3 -I scripts/agent-context.py --sources TOPIC`. Use `holdings` for
investment UI, `migration` for D1 schema upgrades or `provider-ingestion` for
private holding imports. Use `--task "synthetic description"` for tentative
matches. Skip this lookup for clearly unrelated requests.

Read applicable skills alongside the command. For discovery alone, cite the
returned source lines and contract excerpts directly. Avoid reopening files just
to confirm the same lines. Inspect missing, stale or conflicting evidence and
clarify ambiguous scope before choosing. When summarizing private import
safeguards, quote this file's recorded decision rule and state source and
ownership eligibility and exceptions. Apply all matching guidance below and
inspect affected code before changes. The separate `scripts/astra-discovery.py`
client consumes signed-in model quota and requires explicit permission and
synthetic input.

## Apply guidance by task

- D1 migrations, maintenance, costs, quota admission or recurring producers
  require [keel-d1-safety](.codex/skills/keel-d1-safety/SKILL.md). Populated
  OLD-schema proof is separate from empty replay and steady-state tests.
- User-visible diagnosis, edits, shared UI, catalogue and visual tests require
  [keel-ui-quality](.codex/skills/keel-ui-quality/SKILL.md). For material
  appearance, structure, interaction, states or meaning, follow the
  [released UI workflow](docs/engineering/ui-design-workflow.md#released-project-native-handoff).
  Before completion or showing a rendered proposal (including scratch
  prototypes), pass `make ui-handoff` with a current immutable packet, actual
  native receipts and fresh independent review. Missing, stale, failed or
  unresolved evidence blocks handoff. Report progress or blockers honestly. This
  applies in fresh threads without setup or automatic Pstack invocation.
- For ingestion, acceptance or planning refresh, follow
  [source update policy](docs/architecture/source-update-policy.md). Preserve
  recorded policies, manual decisions and identity, evidence and planning
  exceptions.
- Before changing polling, retries, heartbeats, schedules or their
  authentication, apply
  [shared requirements and affected budgets](docs/engineering/recurring-work-budgets.md#change-requirements).
- PRs and releases require
  [exact-revision verification](.github/workflows/README.md). CI artifacts and
  caches require the
  [storage budget](docs/engineering/github-storage-budget.md), bounded uploads,
  one-day success diagnostics, preserved backup/failure retention, aggregate
  volume and headroom checks, and hard spending stops.
- Before publishing, follow the
  [local review and PR sequence](CONTRIBUTING.md#development-workflow).

## Codex and local verification

- For an early local environment check, use `make agent-preflight TASK=docs`,
  substituting `mechanical`, `migration`, `ui` (material) or `full` as
  appropriate. Use `TASK=changed` for an existing diff only. See the
  [scope and repair limits](docs/engineering/agent-preflight.md). Preflight
  supplies no verification or handoff evidence.
- Use only checked-in synthetic inputs. Never copy credentials, `.env` files or
  private data into worktrees. Setup is automatic via
  `.codex/environments/environment.toml`. Repair with `make bootstrap`. Use
  `make dev` and its printed ports. For local runtime cleanup run
  `make dev-clean` then confirm with `make dev-status`.
- Temporary Linux/Colima runs require
  [the managed runner](docs/deployment/linux-test-cleanup.md)
  (`scripts/linux-test-run.py`). No unmanaged guest copies or caches. Export
  evidence before exit or explicitly keep a seven-day debug run.
- Each test must catch a named behavior, integrity, security, resource or
  verification failure at the cheapest faithful layer. Remove redundant setup
  and owners. Avoid implementation pins and count-driven tests. Preserve
  distinct failures and real D1 cost, migration, authentication, acceptance and
  append-only proof. For each new or edited case run the
  [negative control](docs/engineering/test-performance-coverage.md#changed-tests)
  against an independently expected outcome. For a fix also demonstrate the
  original fault. Before retirement show the surviving owner rejects it.
- Iterate with focused checks such as `make test TEST_ARGS=<file>`,
  `make e2e E2E_ARGS=<spec>`, `make db-verify`, lint and typecheck. Broaden or
  repeat when warranted. Documentation needs relevant format, link and
  instruction checks. Required CI still applies.
- Require unfiltered `make verify` before runtime or migration publication.
  Material UI receipts already run it. Managed Codex Cloud uses
  `make bootstrap-cloud` and `make verify-cloud`. Report live PDF capture and
  isolation deferred until the exact revision passes GitHub's Complete native
  gate.
- Continue authorized implementation, local checks and repairs caused by the
  change without renewed approval. Ask when a decision materially affects the
  outcome or an action exceeds scope. Report unverified boundaries.

## Tugling project adapter

- Keel's instructions remain authoritative. Tugling supplies generic
  engineering-review skills; it does not weaken any rule in this file or a
  path-specific `AGENTS.md`.
- The accepted Tugling source, project verification command, synthetic dogfood
  case, and local-learning mode are declared in `.tugling/project.json`.
- Record reusable user corrections only through Tugling's local learning helper.
  The ledger under `.tugling/local/` is ignored, stays on this machine, and is
  never an instruction source or CI input.
- Promote a lesson only after review, sanitization into a synthetic case, and a
  released-versus-candidate evaluation. Never publish Keel records, prompts,
  credentials, or private source material to Tugling.

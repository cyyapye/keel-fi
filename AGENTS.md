# Keel contributor instructions

- Keep the public repository synthetic-only. Never commit real holdings,
  balances, people, account identifiers, source documents, messages, tax data,
  credentials, or values copied from a real portfolio.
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

## Where deployed jobs run

- Run recurring application and operational work on Cloudflare. Use the OVH
  worker for integrations that require persistent private browser sessions or
  host-only tooling. A provider API key alone belongs in a Cloudflare Worker
  secret.
- GitHub Actions owns repository verification and release work. A diagnostic
  experiment on another host does not authorize moving a deployed job there.
  Before changing a runtime owner, identify the failure on the existing host,
  establish why that host cannot meet the requirement, and review the proposed
  owner and its credentials with the project owner.
- Include the runtime owner, trigger, failure budget, and how to verify a live
  run in the recurring-work budget. Required verification checks the GitHub
  workflow inventory for new jobs and schedules.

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

## Task-specific guidance

Load the applicable guidance when the task crosses its boundary:

- For D1 schema migrations, database maintenance, quota admission, or recurring
  D1 producers, use [$keel-d1-safety](.codex/skills/keel-d1-safety/SKILL.md).
  Its populated OLD-schema cost and preservation evidence is separate from empty
  migration replay and post-migration query tests.
- For user-visible frontend work, including `packages/ui` and visual tests, use
  [$keel-ui-quality](.codex/skills/keel-ui-quality/SKILL.md). It routes minor
  edits, diagnosis, and material changes to the required product and visual
  checks.
- For ingestion, source acceptance, or planning refresh, follow
  [source-update-policy.md](docs/architecture/source-update-policy.md). Routine
  updates use recorded policies; identity, evidence, and planning exceptions
  retain their review boundaries and manual decisions.
- Before changing polling, retries, heartbeats, schedules, or authentication on
  those paths, satisfy the change requirements and affected workload budgets in
  [recurring-work-budgets.md](docs/engineering/recurring-work-budgets.md).
- When preparing a PR or release, follow the verification and exact-revision
  evidence requirements in
  [.github/workflows/README.md](.github/workflows/README.md).
- For CI artifacts or caches, follow
  [github-storage-budget.md](docs/engineering/github-storage-budget.md). Use the
  bounded upload action, keep success diagnostics for one day, and preserve
  backup/failure retention. Budget aggregate retained bytes and run volume with
  account headroom; a per-file limit or preflight count alone does not guarantee
  the shared free allocation. Keep account hard spending stops.

## Codex and local workflow

- Every test must protect a named Keel behavior, integrity/security boundary,
  production resource budget, or verification failure. Prefer the cheapest layer
  that can faithfully catch that failure. Remove redundant owners and setup; do
  not add cases merely to mirror implementation, pin component choices, or
  increase a coverage count. Preserve distinct failure modes and real D1 cost,
  migration, authentication, acceptance and append-only evidence.

- For temporary Linux/Colima tests, use `scripts/linux-test-run.py`; see
  `docs/deployment/linux-test-cleanup.md`. Do not create unmanaged test copies
  or caches under guest `/private/tmp`. Export needed evidence before exit or
  explicitly retain a debug run with `--keep` (seven-day expiry).

- A fresh Codex worktree is prepared by `.codex/environments/environment.toml`.
  Run `make bootstrap` manually if setup needs to be repaired or repeated.
- In a managed Codex Cloud environment, use `make bootstrap-cloud` for setup and
  `make verify-cloud` for task verification. Report live PDF capture and
  isolation as deferred until GitHub Actions passes the Complete native gate for
  the revision being verified.
- Start the frontend and backend together with `make dev`. Use the URLs it
  prints because linked worktrees receive deterministic, isolated ports.
- When the user says "clean up worktree" or makes a similar local-runtime
  cleanup request, run `make dev-clean` before handoff. It removes the Docker
  development containers, network, and synthetic database volume. Verify the
  stack is gone with `make dev-status`.
- Run `make verify` before publishing runtime or migration changes. Use focused
  targets such as `make lint`, `make typecheck`, `make test`, `make db-verify`,
  or `make e2e` while iterating; repeat or broaden them when changes, failures,
  or unresolved concerns justify it. Documentation-only work uses relevant
  format, link, and instruction checks; required CI checks still apply.
- Do not copy `.env` files, credentials, or private financial inputs into
  worktrees. Local development uses only the checked-in synthetic seed.
- Continue authorized local work through implementation, relevant verification,
  and fixes caused by the change. Reuse existing authorization for these steps.
  Ask when an unresolved decision materially changes the outcome or an action
  exceeds the authorized scope. Report any unverified boundary explicitly.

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

### Material UI evidence handoff

For material UI work in `apps/web`, `packages/ui`, or the UI catalogue, follow
[Keel's UI evidence workflow](docs/engineering/ui-design-workflow.md). Before a
completion handoff or showing a user-facing material rendered proposal or
prototype (including one built in a scratch directory), run `make ui-handoff`
with the current immutable packet, actual native check receipts, and actual
fresh-context independent review. Material work includes rendered structure,
styling, interactions, states, and domain meaning. This applies in fresh threads
without another `$setup-ui` request; it is project routing, not automatic Pstack
invocation. Missing, stale, failed, or unresolved evidence blocks a verified UI
handoff. Report blockers honestly; do not invent evidence or bypass the gate.
Status updates remain possible. Mechanical or non-UI changes use focused checks
unless they affect these UI contracts. The normal `make verify` gate is
unchanged.

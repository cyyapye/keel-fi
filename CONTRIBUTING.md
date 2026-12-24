# Contributing to Keel

Thank you for helping make private-asset decision systems more trustworthy.

## Non-negotiable data rule

Contributions must contain code, documentation, and fabricated examples only. Do
not open an issue or pull request containing real:

- people, holdings, balances, valuations, cap-table details, or account IDs;
- portfolio-derived values, even if rounded or partially redacted;
- SPV, tax, legal, email, statement, or source-document contents;
- tokens, credentials, private URLs, secret references, or deployment exports.

If sensitive data enters Git history, stop work and follow
[the incident response plan](docs/security/incident-response.md). Deleting it in
a later commit is not sufficient.

## Publication privacy

Run `make privacy-hooks` from a trusted checkout to install or refresh the Git
hooks for this clone and its linked worktrees. Developer and Cloud bootstrap
install missing hooks. The installer keeps a snapshot in the shared Git
directory so switching branches cannot silently change the checks. It leaves
custom hooks and `core.hooksPath` alone. If setup reports a conflict, integrate
both checks into your existing hooks before publishing. Call the staged check
below from pre-commit and run
`node scripts/check-public-data.mjs --pre-push "$1"` with Git's original
standard input from pre-push. Use Node on the Git client's PATH.

- Pre-commit runs `node scripts/check-public-data.mjs --staged` against the
  index, including partially staged files. Review screenshots for synthetic
  provenance separately. Keep browser sessions, database exports and populated
  configuration outside Git.
- Pre-push checks all commits going to the named remote, including intermediate
  changes later reverted. Fetch the destination history before pushing. Set
  `git config --local user.email` to your GitHub noreply address. Authors,
  committers and co-authors must use GitHub noreply identities or the accepted
  automation addresses. Fix unpublished commits before retrying.
- Pipe proposed messages, PR titles and descriptions and verification summaries
  to `node scripts/check-public-data.mjs --text` before posting. Use example or
  reserved test domains in fixtures and `$HOME` in shared commands. Review for
  private data that patterns cannot identify, including private URLs and
  portfolio values.
- The required Secret scan checks incoming commits and PR text on GitHub. A push
  or PR edit is already visible by then. If something was published, follow the
  incident response plan above.

## Development workflow

1. Create a focused branch.
2. Run `make bootstrap` in a fresh clone or worktree.
3. Start both local services with `make dev` and use the printed URLs.
4. Make the smallest cohesive change.
5. Run `make feedback` for a quick partial check of mixed edits. It reports
   files without direct tests. For stricter selection, `make verify-changed`
   compares the branch and working tree with the merge base of `origin/main`.
   Use `BASE=<revision>` to choose another base. Unsupported changes run the
   full suite.
6. After focused checks, get independent review of the complete change locally.
   Fix related findings together, rerun the affected checks and refresh review
   on the updated diff before pushing. Preserve any required order for
   task-specific evidence, including rendered UI review.
7. Finish all required checks on the settled revision, including unfiltered
   `make verify` before publication. After further edits or a rebase, refresh
   review and rerun invalidated checks. Prepare and
   [privacy-check](#publication-privacy) the final PR title and body locally.
   Explain calculation, migration, security, and data-provenance effects.
8. Only push or open a PR with authorization. Once local checks pass and
   independent review has no open findings, open the PR ready for review unless
   a draft is intended. Keep intentional drafts until authorized and ready.
   Marking a draft ready starts fresh checks even on the same commit.

Bootstrap reuses the host's registered PDF runtime. On a host with an existing
configured checkout, run `make pdf-sandbox-register` there once. For a new host,
follow the
[PDF runtime setup](docs/deployment/pdf-sandbox.md#development-worktree-bootstrap).
Bootstrap reports missing or inaccessible infrastructure before seeding D1.

See [CI performance](docs/engineering/ci-performance.md) for the partial check
scope, full verification timings and platform limits. Use `make test` and
`make e2e` for explicit filters.

Review the [development toolchain](docs/engineering/development-toolchain.md)
before changing dependency pins or overrides.

The isolated [Tugling candidate pilot](docs/engineering/tugling-pilot.md) adds
`make pilot-verify` for complete native case accounting on a committed revision.
Its separate source pin and PR-head evidence do not promote the candidate or
replace the accepted release/deployment checks.

Before an authorized merge, resolve all review findings and conversations and
require [current PR checks](.github/workflows/README.md#pull-request-checks).
Merge groups and the merged commit require separate verification. The post-merge
workflow deploys eligible changes to protected Preview.

## Design constraints

- Use integer minor currency units or explicit fixed-precision integers.
- Keep deterministic calculations in `packages/domain`.
- Validate inputs and external boundaries with Zod.
- Create evidence proposals instead of mutating accepted facts.
- Preserve forecast snapshots and accepted review history.
- Scope every repository query by the authenticated household.
- Never weaken production's Cloudflare Access fail-closed behavior.
- Do not introduce AI-generated calculations or an AI runtime dependency.

Schema changes require a forward migration, synthetic seed compatibility, and a
documented recovery consideration. Never edit an already-deployed migration.

## Reporting vulnerabilities

Do not file public security issues. Follow [SECURITY.md](SECURITY.md).

By participating, you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

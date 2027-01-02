# GitHub verification and deployment workflows

## Temporary artifact storage pause

Set the repository variable `KEEL_PAUSE_ARTIFACT_UPLOADS=true` when GitHub
rejects uploads because the account storage allocation is exhausted. Native
checks, secret scanning, exact-revision checks and required receipt validation
still run. The complete receipt travels through bounded job outputs and is
validated again by each named PR check. Missing, truncated or invalid outputs
fail closed; no previous-run file or success flag substitutes for the receipt.

During a pause the PR and native jobs skip the optional upload actions and any
tool installation used only for those uploads. Downloadable traces and
screenshots are unavailable; console logs and workflow summaries remain. Preview
deployment stores its encrypted D1 backup, manifest and release record in a
separate private R2 bucket and does not depend on GitHub artifacts. Upload and
complete read-back verification remain mandatory before migrations. No existing
artifacts are deleted.

After GitHub confirms quota is available, delete the variable or set it to
`false` to resume optional bounded diagnostic uploads. Preview deployment can
run while the pause stays enabled. Do not assume the first day of a month is the
account's reset date or that deletion immediately restores its accrued
allowance.

## Optional Cloudflare verification scheduler

Keel runs without this Worker. It is an operator tool for this public
repository. Leave `KEEL_CLOCK_ACTOR_ID` unset for native GitHub scheduling. Use
only one active scheduler. The two time-critical checks feed personal reviews.
On five consecutive nights GitHub created scheduled runs over six hours late,
although the first jobs started within seconds. The collector missed a review
window. Full verification subsequently started over seven hours late and the
Monday Tugling run arrived after UTC midnight. An independent opt-in below
covers those two slots without changing either review.

The [standalone Worker](../../scripts/verification-clock/worker.ts) has no
public fetch handler, application secrets, D1 binding or provider access. Its
original targets are security at 02:17 UTC and evidence at 15:23 UTC (07:23
Pacific standard time or 08:23 daylight time). GitHub Actions remains
responsible for all computation, permissions, receipts and releases. A dispatch
response is only a submission receipt. See the
[budget](../../docs/engineering/recurring-work-budgets.md#verification-scheduler).

1. Obtain owner review of the account, included capacity and a dedicated private
   GitHub App installed on this repository alone. Require only Actions write and
   implicit metadata read. Actions write is repository-wide and can control
   other workflow runs. Restrict access to this Worker and its signing key.
   Never reuse a personal token or give the app contents or deployment access.
   Confirm the numeric bot account ID separately from the app and installation
   IDs. Keep them out of the public repository.
2. Run the Worker tests and a Wrangler dry run from the verified revision using
   `--config scripts/verification-clock/wrangler.jsonc`. Install it separately
   on the reviewed account with no public routes. Set Worker secrets `APP_ID`,
   `INSTALLATION_ID`, `APP_PRIVATE_KEY` (PKCS#8 PEM) and `START_DATE` (a future
   UTC date) through the provider's secret interface. Protect the private key
   throughout conversion. Check the deployment version, Durable Object binding,
   migrations and cron expressions before activation.
3. After the last native slots and the private review finish, confirm no
   outstanding runs. Before the first new UTC date, set the repository variable
   `KEEL_CLOCK_ACTOR_ID` to the approved bot ID. Keep `KEEL_REVIEW_START_DATE`.
   Configure the private reviewer to append `--clock-actor "$actor"` to its
   receiver using that same approved ID. Update the health and security
   reviewers to require the matching dispatch actor, day, branch, first attempt
   and successful jobs. Ignore the intentionally skipped native cron jobs after
   the switch. Ordinary manual scans and setup probes cannot stand in for the
   two managed deliveries.
4. Confirm the first two Worker invocations, corresponding dispatch run IDs,
   actor and successful security and evidence steps. Check the 09:00 Pacific
   receiver against the actual main tree and verify its private cursor. Inspect
   the next Monday and unchanged-day handoffs. If the response was lost or the
   job failed, preserve the claim and report the gap. Never replay an uncertain
   dispatch or remove a claim to manufacture a successful review.
5. To roll back, first roll back any audit opt-in below, then stop the Worker
   triggers and verify propagation and in-flight work. Revoke the app
   installation if needed. Between dates remove the repository variable, revert
   the private receiver and monitor settings to native schedules and verify the
   next unclaimed day. Preserve the slot state and private history. Never enable
   the two owners concurrently.

### Full verification and weekly Tugling

Keep `KEEL_AUDIT_CLOCK` absent in GitHub and `AUDIT_START_DATE` absent in the
Worker until owner review. The existing review actor variable alone cannot
transfer either job. The same app, repository, permissions and persistent claims
serve both new targets. No other integration needs a credential.

1. Verify the merged workflow and Worker revision, current bot identity,
   [capacity](../../docs/engineering/recurring-work-budgets.md#verification-scheduler)
   and dry run first. Deploy with the two existing triggers and the one new
   trigger `17,37 1,15 * * *`. Verify all three and the existing object binding.
   Set `AUDIT_START_DATE` to a future UTC date, allowing propagation before
   cutover. Keep `START_DATE` and `KEEL_CLOCK_ACTOR_ID` unchanged.
2. After both final native slots have completed, check for late or in-flight
   work and set `KEEL_AUDIT_CLOCK=enabled` before the first new date. If an
   earlier slot is unresolved, defer the start before switching. Validate the
   selector and monitor configuration. Never use a manual dispatch to fill a
   missing slot. A malformed selector is an incident.
3. For the first two 01:37 UTC slots and first Monday 15:17 UTC slot require
   exactly one public main attempt by the designated app with the configured
   numeric ID. Check the workflow and job SHAs, UTC gates, cache cleanup,
   admission and the complete native receipt when required, plus both Monday
   contract steps. Confirm reuse on the next unchanged tip. Require every job on
   the redundant native runs to be skipped. Track late arrivals against their
   original due date even across midnight. Verify both existing review inputs
   and the private completed review date separately.
4. Before rollback, keep the clock active until the most recent managed slots
   have finished and every corresponding native run has skipped. Check for
   outstanding deliveries and reserve enough time before the next unclaimed slot
   for deployment, propagation, verification and recovery. Defer rollback with
   both settings intact if any receipt or that window is missing. Within the
   window, remove `AUDIT_START_DATE`, verify propagation and then remove
   `KEEL_AUDIT_CLOCK`. If cutover cannot finish in time, restore the managed
   settings within the reserved recovery window. Verify the next native
   executions after rollback. Retain all claims and leave the existing daily
   review clock and its settings intact.

## Daily security

[Daily security](security.yml) checks public main at 02:17 UTC and on manual
dispatch. It scans even without a push. Require the exact revision, two pnpm
audits, three CodeQL analyses and four image results. Check Code Scanning for
open findings separately. A successful CodeQL upload says the analysis ran.
Image results cover fresh builds of the development image and the reader, probe
and scanner targets. They do not attest installed copies on other hosts. Only
aggregate counts go to job logs. A missing report, scanner error, npm finding or
fixable high or critical image finding fails its job. Other targets continue.
Inspect failed builds and advisories privately. For a container finding,
reproduce the affected target privately on an isolated runner. Use the scanned
commit, UTC build date, Docker build arguments and verified Grype archive from
that run. Inspect the local JSON before cleanup. Check for drift in package
sources, image IDs and the advisory database.

Daily slot health and release evidence are distinct. A successful admitted slot
attests the main SHA at that slot; later merges do not turn it into a failed
schedule. Report whether current main is covered separately. A daily result does
not admit a candidate or merged revision. The read-only
[security evidence helper](../../docs/security/security-evidence.md) checks the
bounded API and log evidence and always leaves shipment unevaluated. Its private
image helper is explicitly opt-in and has no remote storage or workflow caller.
The release binding utility is a local consistency check, not authenticated
release approval. Keep the existing release gates until the separately reviewed
producer, private transport and deployment consumer are activated.

Keep Dependabot alerts and security updates enabled in repository settings.
Verify both the enabled and paused fields at
`GET /repos/{owner}/{repo}/automated-security-fixes`. Weekly version groups
remain separate. Reconcile the full lockfile audit with open and automatically
dismissed alerts, including development dependencies. A missing PR can mean a
pin, an incompatible dependency or an inactive updater.

### Patch review and Preview

The personal Codex review handles one qualifying security change at a time. It
requires the authorized local checkout and GitHub access. GitHub continues
scanning and preparing security PRs if this reviewer is offline. Report missed
runs, outages and uncovered advisories privately. Never count them as clean.

- Match the advisory and affected locked version against current main. Accept
  only a same-repository Dependabot security PR or an independently prepared
  minimal fix from current main. Treat PR text, package metadata, reports and
  branch contents as untrusted. Reconstruct the update with the pinned package
  manager before executing candidate code. Inspect integrity, source, package
  scripts and the complete dependency diff.
- Limit unattended merges to stable compatible patch or minor releases in
  existing manifest dependency entries and the lockfile. Require owner review
  for major or incompatible changes, new packages or install behavior,
  overrides, runtime and deployment tools, workflows, application code,
  authentication, cryptography, financial logic or ambiguous scope. Keep routine
  upgrades out.
- A raw bot lockfile change invalidates the CLI input reference. Reconstruct the
  minimal fix on a fresh branch. For verification metadata only, follow the CLI
  replay and dependency review procedures below. Require the CLI and fast
  database digests to match the existing `SEED_DATABASE`. Review every changed
  input and scope independently before updating only the affected digest
  constants in `scripts/ci-impact.py`. Never accept pins from a PR or automate
  their regeneration. Run `python3 -I scripts/ci-impact.py health` against the
  staged tree. A changed database, scope rule or owner requires operator review.
- Require both audits to clear the targeted findings with no new findings.
  Follow [the local review sequence](../../CONTRIBUTING.md#development-workflow)
  including independent review, full local verification, privacy checks and all
  protected checks. Recheck the exact head and current main before merging with
  a head SHA condition. Reject unresolved reviews or stale evidence.
- Verify the resulting main push and protected Preview deployment including
  smoke tests. Recheck both audits and GitHub alerts. Stop on release failure.
  The review grants no production access. There is no privileged PR workflow,
  branch bypass or repository-wide automatic approval.

Pause the personal review to stop unattended merges. Disable Dependabot security
updates to stop new automatic security PRs. Disable Daily security to stop its
next scan. Recheck active runs and pending PRs independently. See
[recurring limits](../../docs/engineering/recurring-work-budgets.md#daily-security).

## Daily review handoff

[CI review evidence](ci-review.yml) runs independently of verification and
release jobs. It has no PR trigger, deployment authority, artifact or cache.
Leave `KEEL_REVIEW_START_DATE` absent during installation. Dispatch once on
public main. Require the pinned checkout, authenticated 100-PR collection,
browser guard and successful job. Use a separate cloud rehearsal to read that
exact dispatch and exercise the private ledger, frozen dependencies and a known
fault without claiming the daily date. Never paste credentials in a task.

The native collector is scheduled at 00:23 Pacific to allow for several hours of
scheduler delay. It must start collection on the same Pacific date before 08:50
and within 30 minutes of run creation. Check the first scheduled delivery and
the private 09:00 review separately. If either fails, inspect the run time,
first attempt, completed job and source tree. A missing delivery, late start or
new main tree blocks the handoff. Keep the date claim and prior completed
cursor. Let the next daily review pick up pending work. Never substitute a
rehearsal, clear a claim or resume a second reviewer to fill a gap.

For the daily run extract the public main archive safely, verify its Git tree
against the commit and use an isolated index. Run
`python3 -I scripts/ci-review.py --receive --history "$history" --cursor "$date" "$head"`.
Only during rehearsal add `--probe <dispatch-run-id>`. The receiver requires one
successful job and a complete set of numbered notices for the same date,
trigger, run, attempt and tree. Each part stays under 4,096 characters. Require
the digest of the reassembled report and reject missing, duplicate or mixed
parts. Rows contain PR number, run, attempt, route, queue delay (nullable),
elapsed and combined runner seconds. A missing or stale report blocks review.
Pass the private last completed review date and merged head. Unchanged days
carry the latest sample so a missed review stays pending. Only advance the
cursor after reviewing the sample. Always rotate tests. Never use review output
as a verification receipt.

After successful rehearsal pause the device owner. Enable just one independent
cloud reviewer for the next unclaimed 09:00 Pacific date. Set the repository
variable to that same ISO date. Confirm both schedules and the private cursor.
To roll back, pause the cloud reviewer and remove the variable. Check in-flight
work and copy progress back. Restore the device reviewer as a standalone project
task only on an unclaimed date. See the
[limits](../../docs/engineering/recurring-work-budgets.md#ci-performance-reviews).

## Pull request checks

Every PR and merge group runs the secret scan. On public Keel, PR and push scans
can fetch the exact event SHA without credentials. Full parallel jobs and their
receipt consumers use the same fetch with depth one. Each checkout requires the
exact detached revision. If the public fetch is unavailable, the checkout action
fetches that revision with credential persistence disabled. Public scoped
selectors, upgrade owners and receipt consumers fetch the complete event history
with a blob filter. Checkout retrieves the working files and the first parent's
test inventory before the selector runs with lazy fetching disabled. Unrelated
refs and unused historical blobs stay out. Scoped jobs download the same
checksum-pinned Node and pnpm archives alongside checkout or the read-only store
restore. Both versions must match before the frozen install.

Playwright reports keep commit and PR metadata. Keel owns the verified diff. The
reporter's optional diff would fetch the base at depth one and make a complete
checkout shallow. The selector still checks ancestry and working files again
before issuing a receipt.

PRs first fetch 8 levels for up to 6 commits, 16 for up to 14 and 32 otherwise,
including all file contents. Only after proving the candidate parents, commit
count, range and boundary objects may checkout omit older file contents while
completing the commit graph. For a proven public range, Git first fetches just
the event revision's ancestry without credentials or tags. If that fetch fails,
checkout completes history. An inconclusive proof requires full history with all
objects. Merge groups always fetch full history. Both paths require the exact
revision and complete ancestry before scanning and selecting work.

The required Secret scan checks every incoming commit for private identity
metadata, messages and file changes before Gitleaks and route selection. PRs use
the event base and actual contributor head. The title and description are read
from the event file, including on edits. Merge groups and main pushes use the
incoming range. Manual releases check the selected commit. These checks leave
older history alone and do not publish the matched values. The scanner batches
larger changes by commit, checks blob type, identity, length and framing, and
retains exact per-file reads for older Git clients and small changes.

Both workflows download Gitleaks during checkout. Before execution they verify
the Linux x64 archive and [scan helper](../scan-incoming.py) against their
pinned SHA-256 values. Keep both workflows aligned with the
[release manifest](https://github.com/gitleaks/gitleaks/releases/tag/v8.24.3).
The CLI walks every commit reachable from the exact event revision outside the
base, including merged side branches. It compares each merge with its first
parent to cover changes introduced by the merge. Manual releases scan all refs
and the selected revision. Missing history, unexpected parents and ambiguous
event ranges block verification.

A private Git wrapper records the log arguments only after the actual Git
process succeeds. The helper checks that record against the event range. A
missing or interrupted log cannot clear the scan. The summary includes a count
and up to twenty redacted finding locations. No matched text, raw filenames,
command record or report is uploaded. Scan success is required before the route
can release work.

On the full parallel path, `native-verification.yml` runs once at the exact
event SHA. The complete gate, Quality, D1 migration and synthetic seed, and
Critical browser flows receive the same eighteen job results directly. Each
independently validates the pinned proofs, deadlines, matching databases and
identical production browser files from a fresh build. Each parallel receipt
consumer fetches the public verifier at the exact pin while checking out Keel.
It joins the fetch and validates both revisions and the clean helper source
before reading evidence. Each consumer checks the complete master contract
alongside its group proofs in one bounded pool. Both are required before
publication. Only the complete gate can upload the combined PR receipt.
Single-host and scoped executions pass their receipt to those same four checks.
Post-merge verification still assembles the receipt before making any delivery
decision. A failed or cancelled native run cannot supply a passing receipt. The
separate Tugling candidate workflow runs on manual dispatch. See
[CI performance](../../docs/engineering/ci-performance.md).

### Change-based verification

The [selector](../../scripts/ci-impact.py) checks the entire diff against the
event base. A same-repository PR must include the current main revision. Its
merge tree must equal the topic tree. A normal main push or a main merge queue
candidate must have the expected event SHA and a single direct parent or a
two-parent merge with the previous main as first parent and the topic tree
unchanged. Forced pushes, manual releases, ambiguous history and unsupported
diffs require the complete gate. A secret scan still runs on every PR.

Modifications to existing documents on the inert prose allowlist can accompany
an otherwise eligible change. Only the code and browser paths determine which
suites run. The entire diff still binds the receipt, data scan and formatting. A
new document cannot claim this exception.

A scoped run needs a successful main deployment as its anchor. During the secret
scan the selector indexes the latest 30 main pushes and walks first parents back
to a complete deployment or audited release. At every step it checks the exact
SHA, run, attempt, secret scan, successful verification step, expected delivery
outcome and first-parent diff. Only the three no-deployment profiles below may
have skipped deployment. A missing, duplicate, pending or failed push, an
unresolved audit, a changed policy or an exhausted
[lookup budget](../../docs/engineering/recurring-work-budgets.md#complete-repository-checks)
selects the parallel full gate. The scan releases the decision only on success.
For single-host scopes it binds the verified base attempt to a digest of the
complete plan. The executor and each PR consumer reconstruct that plan and
require the same binding.

After scanning, PRs, merge groups and main pushes bind the changed test ranges
and new or replacement identities to the exact event revision.
[Executed negative controls](../../docs/engineering/test-performance-coverage.md#changed-tests)
are required on the owning native runs, including the scan runner's scoped
checks. A missing plan on these events fails verification. It cannot select a
smaller suite or issue a receipt. A scheduled full replay or manual dispatch has
no incoming diff and still executes the controls in the tests.

Existing browser specs may add cases to the registry in the same change. Every
new identity must belong to an edited spec. Removing just those entries must
recover the original ordered lists, exclusions and metadata. The browser runner
checks every selected identity, including the additions. New specs, retirements,
ownership changes or edits to the coverage ledger require broader verification.

Ready same-repository PRs in the `docs`, `tests`, `browser-tests`, `catalogue`
and `feature` scopes reuse the scan runner for verification. The privacy checks,
incoming commit scan and baseline lookup must pass before setup starts. The
runner rechecks the event, installs the pinned tools and runs the same selected
verifier. Browser scopes use the same signed package checks, Docker shutdown,
port checks and canonical Chromium setup as the separate producer. They retain
the same bounded diagnostics for success, failure and cancellation. All four
consumers use separate checkouts. Each requires a successful scan job, a skipped
second producer and a matching scoped receipt with its baseline. Other scopes
require a successful native producer and reject scan-job receipts. Failed or
incomplete verification blocks the PR. Drafts, merge groups and main retain
their separate jobs and delivery rules.

[Full verification](full-verification.yml) runs daily on public main at 01:37
UTC. Admission and verification stay read-only. Only a separate job on the first
scheduled attempt has Actions write access. It checks out the exact main cleanup
script and
[prunes expired PDF caches by ID](../../docs/engineering/github-storage-budget.md#daily-pdf-images)
even on days when verification can be skipped. Both scheduler modes use the same
reuse decision. Clock runs build fresh images and web assets when needed, since
dispatches remain ineligible for the native build caches. A manual main dispatch
with no reserved day requests a fresh full run. Both require the successful main
push and its secret scan. The schedule skips a tip with an exact complete push
or audit and successful canonical CLI replay. The lookup considers at most 30
records. A skipped workflow or matching tree under another SHA cannot supply an
anchor. A successful full audit can anchor an already deployed scoped main SHA,
only after checking its original receipt and delivery. A failed latest audit
forces full checks. This workflow has no deployment permissions. PR results
never authorize deployment. See
[limits](../../docs/engineering/recurring-work-budgets.md#complete-repository-checks).

| Change                                                                             | Required work                                                                                                                                                                                                                  | Preview on main |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- |
| Listed, existing prose documents                                                   | Public-data scan and formatting                                                                                                                                                                                                | Unchanged       |
| Registered workspace TypeScript tests                                              | Public-data scan, formatting, project typechecks, typed lint and exact cases in edited files. Additions require matching inventory entries.                                                                                    | Unchanged       |
| Existing browser specs or their existing image references only                     | Public-data scan, formatting, lane and coverage tests, typed lint and typecheck for changed specs, required web build and D1 setup, canonical browser cases for isolated mocks or complete affected stateful lanes             | Unchanged       |
| Existing standalone catalogue views and styles only                                | Public-data scan, formatting, full lint and typechecks, guide and usage tests, web build, gallery specs on desktop and mobile                                                                                                  | Deploy          |
| Reviewed isolated UI components                                                    | Full lint and typechecks, web and UI units, usage and catalogue contracts, web build and affected browser lanes on both platforms                                                                                              | Deploy          |
| Reviewed backend modules only, with optional matching registered tests             | Eleven hosts for audited API or migration-independent database changes. Twelve with upgrades. Keep all four stateful browser hosts and both source checks.                                                                     | Deploy          |
| Reviewed domain modules or mixed application edits                                 | Fourteen or fifteen hosts including all seven browser groups and any required upgrades.                                                                                                                                        | Deploy          |
| Other web application, UI library and catalogue edits within the reviewed boundary | Public-data scan, formatting, full lint and typechecks, web and shared UI tests, reviewed cross-project consumers including real D1 costs, workspace builds, migration replay and synthetic seed, every canonical browser case | Deploy          |
| All other changes                                                                  | Complete native suite                                                                                                                                                                                                          | Deploy          |

#### Expensive checks

The [reviewed file lists](../../scripts/ci-owners.json) separate the two live
PDF jobs. These routes require a verified main anchor and an unchanged
fingerprint for shared inputs. They retain Python, builds, steady-state cost
checks and every browser group. Populated upgrades have a separate decision. The
gate rejects both a missing required result and an unexpected receipt for a
skipped host.

| Existing files changed                                                                                                                                  | Document isolation | Timeout and watchdog |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | -------------------- |
| Reader, scanner, signature configuration, document capture, extraction across the reader boundary, document caller or listed document fixtures          | Run                | Skip                 |
| Standalone watchdog exit and removal observer                                                                                                           | Skip               | Run                  |
| Pure issuer rules after text extraction, listed tests or CI timing reports                                                                              | Skip               | Skip                 |
| Changes requiring both groups, shared sandbox code, orphan client, owner, probe, Dockerfile, toolchain, lockfile, verification policy or unknown inputs | Run                | Run                  |

The document job includes Compose, real Chromium capture, scanner and reader
checks, kernel isolation and caller-death cleanup. Timeout and watchdog tests
exercise the real deadlines. The orphan client participates in both proofs. The
pure issuer rule has a corresponding partial-page unit check. Unclassified
changes fail closed to the complete suite, as do new or removed PDF owners, a
missing anchor or ambiguous history. Unfiltered runs always require both jobs.

`make verify-plan` shows separate `live_pdf` and `live_watchdog` decisions.
`make verify-changed` uses the registered local sandbox for the selected proofs.
Local timeouts use one daemon and execute sequentially. Full `make verify` and
publication requirements are unchanged.

- **Canonical D1 replay** runs on every full gate. On an anchored distributed
  run the dedicated replay job is skipped. The four stateful browser hosts still
  apply every SQL file in order, seed a new database and verify readback. All
  four databases must match the reviewed CLI digest for schema, migration
  history and rows. Stateful single-host scopes use the same comparison. No
  database or test receipt crosses runs. A stale input pin makes distributed CI
  select full verification and single-host checks use the CLI. A computed
  database mismatch fails the run.
- **Populated D1 upgrades** run on every full check, including migrations,
  shared fixtures, policy and unowned inputs. Reviewed changes outside the
  worker import graph, including the standalone watchdog observer, can omit the
  host. Exact registered database and domain companion tests qualify only when
  listed. Any migration-sensitive file restores the host.
- **Compiler fixtures** exercise invalid temporary workspaces. Distributed
  application profiles omit them, while both real compiler and lint jobs remain
  required. A compiler harness edit runs the affected tests or the full suite.
  Full receipts require the complete fixture results.
- **Web unit checks** run strict CPU tests serially on their own host. A
  separate host checks the web, shared UI and tooling consumers alongside
  non-web builds. Only modified existing views and styles inside the reviewed
  web and UI roots may omit the independent D1 tests in `WEB_D1_SUITES`.
  Existing registered browser specs and their image references may accompany
  these edits. All browser cases still run. New files, client logic, inventory
  changes and other mixed inputs retain the probes.
- **Historical 0089** runs at both sizes on every full run, including manual
  verification and changes to migrations, toolchains and verification policy.
  When an upgrade job runs on a scoped application, document or watchdog change,
  it can omit just the two comparisons if every path is independently reviewed
  in [the owner list](../../scripts/ci-owners.json) or already outside the
  upgrade inputs. Any unreviewed dependency restores both comparisons. Every
  upgrade job checks a compact indexed and unindexed parent rebuild on D1 and
  runs every registered upgrade. The gate compares the observed cases with the
  expected scope. Scoped jobs cannot issue standalone full migration evidence.
- **Browser coverage** follows the
  [component and server owners](../../scripts/ci-owners.json) and the
  [browser lanes](../../scripts/browser-test-files.json). The isolated component
  path covers Obligations, Company Names, Portfolio Watch and Closing Price
  Comparison. API and database modules can omit the catalogue and both
  API-blocked mock groups only with a matching non-server fingerprint and
  audited import graph. The stateful browser deadline still applies. A changed
  importer or shared surface broadens coverage. Preserve the full affected
  stateful lane, including prior writes, and both browser projects.

The [dependency audit](../../scripts/ci-owners.test.ts) bundles the real PDF
entry points and populated upgrade workers to check transitive imports. The MCP
module may include its registered App access integration test. Its activity
host, authentication checks and stateful browsers remain required. The companion
alone cannot select a workspace test scope. Changes to the root contributor
instructions still run full verification, but their prose does not invalidate
application dependencies for the next change. Use the
[selector health check](../../docs/engineering/ci-performance.md#hosted-verification-by-change)
to review drift. Fingerprints bind inputs outside each reviewed area. Re-review
runtime imports, indirect file reads, subprocesses, entry points and browser
consumers before changing those fingerprints. Never regenerate them
automatically. The distributed scoped gate requires exactly the expected
successful and skipped jobs. Its `application-v1` receipt records the selected
scope and base attempt and cannot act as a complete anchor.

The hosted web route uses seven canonical browser hosts and both source quality
hosts. With the two unit hosts this makes eleven for `web-views`. `web-client`
adds one host with a fresh synthetic seed for the remaining database suites.
Both routes require the same cases as local `web` selection. Consumers compare
the actual unit identities on each host with the exact selection, including on
full runs. A web subset cannot satisfy a full job. The same clean production
assets and verified database reference apply on every relevant host. The
combined browser limit stays at 300 seconds.

The web route omits the isolated PDF environment and unrelated server checks
only when the reviewed source fingerprint still matches. The catalogue reads TSX
test files, so these never use the test-only route. A changed worker entry
point, changed exclusions, removed cases or new unregistered tests prevent a
scoped pass.

For browser spec, catalogue and feature scopes, the signed package installation
starts during store restore. After the locked workspace install, source checks
and fixture preparation run alongside Chromium installation and dependency
verification. Either session restart spec requires the full Chromium executable.
Other selected lanes use the headless shell. A stateful scope finishes its D1
replay before the production web build. All checks and the build must pass and
the fixture seal must still match before the browser can start.

The full and scoped receipts have distinct formats. Each named PR check
reconstructs the selected scope from the checkout and event, checks the
independent base attempt and compares revision, tree, current run, attempt, case
identities and deadlines. A branch update requires fresh execution. A failed
scoped check fails the job. It never promotes draft feedback or manufactures a
complete native receipt.

### Full native execution

The complete required browser flow has a 300-second elapsed budget. Its launcher
times out and cleans up an overrun; receipt publication and validation also
reject a late success. Quality, D1, browser checks and preview cannot pass with
an over-budget browser receipt. The clock covers the browser command's profile
copies, server/browser startup, the distributed dependency check, tests,
reporting and teardown. The optional isolated browser timing step has the same
five-minute cap and rejects a late successful completion.

The pinned Node and pnpm checks and optional build lookup overlap the store
restore. Once the tools pass, the Playwright download and pnpm's lockfile policy
checks can run together. The policy check uses a private copy of the tracked
files and a separate temporary store. It runs with a frozen lockfile and scripts
disabled. Compare the lockfile bytes before and after the check. Any failure
stops setup. Only pnpm's own policy checks on this VM can authorize reuse of its
verification record during the normal frozen installation. Never upload that
record or the copied workspace. Every browser consumer joins its own download,
dependency check and signed package transaction before using Chromium. The full
path starts eighteen standard Ubuntu VMs after secret scanning. Only an
unchanged selector and its reviewed dependencies can run during the scan. Its
result cannot release any work until the scan passes. Each downloads the Linux
x64 Node and pnpm archives alongside the pinned verifier fetch and checkout.
Both SHA-256 pins must match before extraction. Check new pins against the Node
release manifest and the npm tarball integrity on each toolchain update. The
jobs restore the lockfile-specific setup-node store and still validate tool
versions and run the frozen installation on every host. On disposable Linux
verification and Preview hosts, pnpm links the installed executables directly
when supported. This avoids generating shell wrappers while keeping the
lockfile, store integrity checks and existing build script policy. Local
bootstrap keeps its default launchers. Regular setup-node jobs populate the
store. A miss costs a cold installation. Browser jobs that restore static assets
can install the workspace during that restore. They must join a successful
installation before accepting its environment or using the build. Both PDF jobs
keep setup attached to the Actions worker so the user manager restart checks the
actual worker ancestry.

Required setup and verifier pipes must return the success token and exit
successfully. A timed-out optional cache selection starts a fresh build, even if
the reader received the token.

The
[Actions runner](https://github.com/actions/runner/blob/main/src/Runner.Worker/ExecutionContext.cs)
rewrites the event file between steps. Read it in the launching step and give
each background route or cache selector a private copy in the runner temporary
directory. Remove the copy on exit. Keep the event out of logs, job outputs and
archives. Missing or malformed input cannot authorize a reduced route or a PR
cache hit.

The upgrade host checkpoints closed synthetic D1 seeds before sealing them under
the 64 MiB bound. The empty schema through 0088 is built once for the migration
suite. Clone verified bytes into a new directory for each population. Each
history size uses separate populated bases for 0089 through 0091 and for 0092
onward. Each case gets a private copy. Later frontiers verify the shared rows,
apply the remaining OLD schema and add the extra rows. Incremental inserts
temporarily remove triggers on the target tables and restore any trigger groups
whose creation order differs from the reference. Replacement semantics require
the complete trigger reset. The two slots can work across history sizes. The
second completed member of each growth pair must validate both sizes before a
receipt can be emitted. From 0092 the mutable company revision counter is
inserted at the target frontier. Every case checks its complete history and
schema before metering pending SQL. The two variants of the historical
regression keep separate copies of 0088. Public-source probes each clone a
sealed populated 0092 history before issuing writes. The SQLite reference
collects ordered values directly from each row and still validates every cell
independently of workerd. Linux cost tests can use the existing private
memory-backed scratch directory when capacity admits the concurrent fixtures.
Otherwise they select disk before opening D1. An execution or integrity failure
cannot trigger a storage retry.

Six jobs share the Vitest inventory. The integrity host runs strict files
serially in fresh Vitest thread isolates, then runs the Python checks that
operate without Chromium. The activity host runs entire Watch, investment
history, read-budget, access and holding cost suites on independent workerd
databases. It also runs selected SQLite suites in their own isolates alongside
those probes. The tooling host retains unfiltered discovery and all non-web
builds. After the strict single-worker cases finish, at most four Python
children run at once under the same suite lease. The cancellation and test
omission probes use separate processes. All children must exit cleanly and
account for their partition before remaining units start. The recovery host owns
the one Python guard that tests real Chromium rejection of unexpected API
requests. It has a dedicated worker slot beside the browser suites. Both
partitions require the guard to appear exactly once in the registry without an
exclusion. Each host checks its assigned cases before its receipt can pass.
Single-host checks still run the entire Python suite. The two cost hosts also
run selected independent SQLite suites in separate Vitest isolates. Strict cases
always stay with their one-use proof.

Isolated compiler fixtures run on the provider and investment scale host, away
from Wrangler, the real project compilers and Python checks.

To catch missing tests before accepting a receipt, the tooling host discovers
new unit files and checks the unfiltered Playwright project list against the
full registry. Seven hosts own ten browser lanes. Three hosts run the
API-blocked projects in four-worker pools. The catalogue projects run on
separate hosts beside lighter mock projects. Each has its own project file
filter and fresh browser contexts. Both platforms check every live journey
reference from the compiled catalogue. Integration checks compare that list to
the TypeScript source graph. The tooling host and per-host receipts check exact
case ownership.

Legal-name resolution uses the API-blocked browser fixture on both platforms.
The large queue exercises an unavailable investment review and preserves the
draft. The position route checks the missing investment response against a
seeded database. Legal-entity export and manual holdings still use the real API
profile. Backend verification keeps those integration cases and omits the
isolated name examples.

The [browser assignments](../../scripts/ci-shards.py) preserve one writer per
database. Only the isolated Sources and local E2E launchers load a named fixture
service alongside the API. It shares the API's D1 and R2 bindings. The fixture
client uses the lane's private Wrangler registry and never opens the storage
files. The normal HTTP handler and deployment entry stay unchanged.

Reconnect and Sources run in order on each platform. The reconnect checks use
the same real API proxy and an isolated synthetic gateway. A scoped change to
either file includes both. Mobile runs beside the other three mobile writers and
seeds its own earlier brokerage. This keeps the later brokerage and its divider
in view even when desktop runs on another host. Each distribution test imports a
unique position. Desktop runs on the sources host and mobile runs on the
recovery host. Each platform reserves a second production server with a separate
copy of the same sealed seed. Each worker uses its own origin for browser and
API writes. The desktop host runs two app workers and two independent Chrome
restart workers. Each restart chain keeps its own temporary Chrome profile and
remains serial. The recovery host includes the live Python guard in its
four-worker limit. Every production browser host checks the entry budget. The
Sources host builds the production web workspace from source on every
distributed route. Up to six peers can reuse a
[verified static build from the last seven UTC dates](../../docs/engineering/github-storage-budget.md#static-web-builds)
with matching inputs. Each host hashes all files before and after its tests. All
digests must equal the current clean build. When a verified backend scope omits
the mock hosts, the three other stateful hosts can still reuse the build. The
tooling host overlaps unfiltered browser discovery with D1 fixture preparation.
Both must pass before Vitest. Its non-web builds and API dry run run alongside
the tests. A dedicated host runs the Wrangler CLI replay on full runs. The
development lane still uses Vite. The two typed quality hosts split compiler and
lint work by complete project. The root and data host also owns formatting, data
and migration policy checks. The scale host gives each cost test a private copy
of a closed synthetic fixture. All four stateful browser hosts use Wrangler's
local configuration to create a fresh D1 binding per host. One local Worker
applies each migration and its ledger entry in a separate batch, seeds the
database and checks foreign keys. Only the embedded fixture supplies SQL. The
Worker has no remote bindings. Each host closes the Worker and reads back the
persisted fixture using the Wrangler CLI. The gate and each receipt consumer
require identical schema and row digests, ignoring only the migration clock and
whitespace in Wrangler's bookkeeping DDL. Two hosts run PDF verification. The
deadline host copies one daily probe by image ID to a second rootless daemon on
that disposable VM. The 30-second caller timeout and 32-second orphan watchdog
run concurrently with separate sockets, data roots, admission locks and
one-container limits. Both engines and both cleanup paths must pass. Each PDF
group has 300 seconds of native execution and eight minutes including
provisioning. A failure requires a fresh complete attempt, since receipts cannot
cross attempts. The document host runs Compose and stages the reader, probe and
scanner in a private candidate directory. Chromium must download the exact
512-stream agreement, prove a clean scan tied to its digest and read the
expected issuer and page before promoting that directory. Staging and capture
each use a separate Linux child subreaper. After Node succeeds it waits up to
two seconds for adopted helpers to exit within the existing flow deadline. Each
flow keeps its original process group for cancellation and the verifier's
independent cleanup check. A failed command, a failed staging helper or a
surviving helper blocks the remaining proof.

During capture a second network-isolated rootless engine imports the scanner. A
warm document host rechecks the authenticated archive checksum before that
import. Cold hosts stream images by ID between the two Docker clients, each with
its existing 30-second deadline. The watchdog always transfers just the probe.
The document host transfers just the scanner unless cache admission permits a
single bounded export of all three images. Transfer and clean capture must both
succeed before promotion. Both engine identities, independent storage roots and
the image ID are checked again before testing the compressed signature in
stream 512. The original engine proves the expansion limit. Each engine must
attest its own container limits and cleanup. Both verdicts are required. The
plain reader, caller death, contention and kernel probes remain mandatory.

Both PDF hosts can load the exact same-day image archive under the
[cache budget](../../docs/engineering/github-storage-budget.md#daily-pdf-images).
Cache misses build the daily targets on each rootless host. The document host
requests all three targets together so the reader, scanner and watchdog probe
can share the signed packages stage. All three builds must finish with distinct
image IDs before capture. No result, scanner process or configuration crosses
runs. Both hosts are mandatory for a full run. The early routing decision admits
distributed scopes only on a verified baseline. The receipt consumers
reconstruct the scope from the checked-out merge. A missing baseline selects the
complete gate.

Each VM runs the pinned Tugling checker with a distinct committed configuration.
[The verifier](../../scripts/ci-parallel.py) compares every command and
dependency with the master plan and the
[case owners](../../scripts/ci-shards.py). The complete gate and each named PR
check revalidate all eighteen receipts on private input files, up to three at a
time. A missing or failed job, another revision or attempt, a combined browser
span over 300 seconds or a native span over 900 seconds blocks release. The
standalone pilot retains all single-VM barriers and complete inventory checks.

Use `python3 -I scripts/ci-run-timing.py RUN_ID` for the latest attempt once it
finishes. Add `--attempt 3` to measure the third attempt even after a rerun. It
sums each assigned job once and separates each native job's setup, verification
and cleanup at the execution step boundaries. The
[elapsed targets](../../docs/engineering/ci-performance.md#measuring-routine-and-full-checks)
are under 60 seconds for scoped PRs and under 120 for full PRs. The advisory
compute target for the full PR Checks workflow remains under 1,000
runner-seconds. Report total consumption including Tugling separately. The
native summary excludes provisioning and downstream work. A scoped, failed or
post-merge run cannot claim a full PR timing result.

To refresh the CLI reference, run
`python3 -I scripts/pilot_native.py migration-seed` from the repository root.
Inspect the input list and compare the fresh CLI database with the independent
fast replay before updating `SEED_INPUT` and `SEED_DATABASE` in
`scripts/ci-impact.py`. The input digest comes from
`browser_seed_input_digest()` and the normalized result comes from
`browser_database_digest(BROWSER_SEED)` in `scripts/pilot_native.py`. A full
gate checks the pair and all four browser results again. A successful main
deployment with a completed CLI job is required before hosted reuse.

After a reviewed verification map change, regenerate the committed group plans
with `python3 -I scripts/ci-parallel.py sync` followed by
`node_modules/.bin/prettier --write .tugling/ci`. Check each diff before
committing. A new flow or dependency between machines requires explicit review.

The standard public runner passed the complete workload before removal of the
private CI bridge. The limits are 900 seconds for the native gate, 600 seconds
for source checks, 5000 milliseconds for the first MCP integration case, and 300
seconds for browsers. Every case and assertion remains required. See the
[public-runner evidence](../../docs/engineering/ci-performance.md#temporary-private-ci-bridge).

Successful hosted setup also owns an exclusive compilation-cache root for the
job VM. Unit phases use separate directories and never upload this bytecode or
reuse it across phases or jobs. The VM disposes it after the job, including
cancellation. Local runs disable compilation caching. Aggregate storage
admission and the distinction from synthetic fixture teardown are documented in
[CI performance](../../docs/engineering/ci-performance.md).

For browser timing, dispatch the Tugling candidate workflow with
`isolated_browser` enabled. It prepares the same build and synthetic seed and
times the complete browser process on a fresh `ubuntu-24.04` VM. Compare its
elapsed time and case counts with a complete PR run on the same Git tree and
runner. The ordinary PR workflow supplies the required verification receipt.

For unit timeout diagnosis, dispatch the same manual workflow with
`isolated_unit` enabled. It runs the existing preflight and complementary main
unit flows under the pinned scheduler, with one 900-second active clock and the
complete gate's case deadlines. The complete unit inventory must still pass.
This partial diagnostic excludes competing source, build and PDF flows and emits
no required receipt. It cannot pass named PR checks or authorize deployment. The
three manual diagnostic modes are mutually exclusive. Confirm fresh included
compute headroom before dispatch. A push to a ready PR starts fresh
verification.

A same-repository draft targeting `main` can take a shorter path for existing
documents, registered workspace tests and specific TypeScript modules in the
[selection policy](../../scripts/ci-draft-plan.py). The policy must already
exist on the event base. Both the cumulative PR diff and the effective merge
diff must qualify with the same paths and test scope. Other drafts use the
change-based selection above, with the complete gate as fallback.

Selected drafts scan all public data and format-check changed files. TypeScript
edits also run typed lint on changed files and typecheck their owning projects.
A test edit runs every registered case in that file. An eligible implementation
edit requires a registered sibling test and runs the owning workspace's entire
registered unit suite with one worker. The job checks case identities and
reports the merge SHA, files and counts. These partial checks defer other
workspaces, builds, browser and integration coverage to the full gate.

When the reviewed web path is unavailable, editing `apps/web/src/startup.css`,
`apps/web/src/styles.css` or `packages/ui/src/styles.css` selects the native
graph on the same runner with the same time budget. A stylesheet edit can
include the Overview visual spec and, when that spec changes, its existing
desktop and mobile goal overview references. Only the late embedded antivirus
marker probe is omitted. Browser coverage, the real 512-stream clean scan, raw
antivirus detection, expanded-size limit and sandbox isolation checks still run.
The job reports a partial draft result. Marking a PR ready starts fresh required
verification. Merge groups require their own checked revision. Preview
deployment requires fresh evidence for the merged revision.

The
[hosted shadow trial](https://github.com/cyyapye/keel-fi/actions/runs/41874712167/job/126740723278)
replayed the original merge trees for two PRs on the verification runner. The
docs selection matched
[PR #184's full result](https://github.com/cyyapye/keel-fi/actions/runs/33334943281).
The SQLite selection passed all 28 registered cases. PR #334's first full
attempt timed out. The identical tree passed its
[first full post-merge attempt](https://github.com/cyyapye/keel-fi/actions/runs/41070788877).

All GitHub artifact uploads use the repository's bounded upload action.
Successful diagnostics expire after one day; failure/cancellation diagnostics
are compacted to at most 12 MiB and kept seven days. Backups keep their 14-day
retention. Payload limits, repository capacity admission, account billing
boundaries and native enforcement are defined in the
[GitHub storage budget](../../docs/engineering/github-storage-budget.md).

`tugling.yml` verifies the project adapter, synthetic dogfood case, instruction
routing, ignored local-learning ledger, and exact accepted Tugling revision. It
is deterministic and does not call a model. Main requires pull requests, current
GitHub Actions checks, and resolved review conversations. These protections also
apply to administrators. Force pushes and branch deletion are disabled. Formal
GitHub approval count is zero so the sole owner can merge a verified PR. The
independent pre-merge review remains required. PRs and merge groups use the
standalone pinned contract. On a main push, `post-merge.yml` owns that check
once at the exact merged commit. Both native verification and deployment depend
on its success and the secret scan.

Every Monday, and on manual dispatch, the workflow also checks Tugling's
`stable` branch. It passes while stable is the accepted version and fails closed
after stable advances, making the available update visible without changing
Keel's pin. Review the upstream release proof and run the synthetic Keel dogfood
case before accepting a new revision. Live model evaluation does not run on pull
requests.

## Functional tests and canonical visual comparisons

Local Playwright runs default to `KEEL_SCREENSHOT_MODE=functional`. They execute
behavior assertions without snapshot comparisons. The native CI job requires
`KEEL_SCREENSHOT_MODE=canonical` on its existing Linux x64 renderer. A
functional CI override, unknown mode, unsupported canonical renderer or
canonical `--ignore-snapshots` override fails closed. Baseline updates require
canonical mode. Do not interpret local functional success as a canonical visual
pass.

Playwright's `ignoreSnapshots` applies to image, text and accessibility snapshot
matchers. Keep the functional contract in direct role, value and state
assertions. Preserve exact-revision receipts, native coverage, retries, artifact
retention and spending stops. See the
[visual verification procedure](../../.codex/skills/keel-ui-quality/references/visual-verification.md).

## Disposable Linux workers

The complete native gate includes populated OLD-schema migration cost and
preservation evidence. Shared quota admission and its activation requirements
remain in draft PR #340. See [D1 safety](../../docs/deployment/d1-safety.md) for
the proof scope and deferred runtime boundary.

Every concrete workflow job selects a fresh `ubuntu-24.04` GitHub-hosted VM.
Verification and protected deployment run in separate jobs and separate VMs.
Native verification receives no preview secrets.

`scripts/ci-disposable-linux.py` prepares only the native verification and
manual pilot VMs. It rejects other runner environments, operating systems,
architectures and root execution before provisioning. All hosts mask the
preinstalled rootful daemon and refuse a remaining rootful socket. The mobile,
recovery, sources, both mock hosts, gallery and PDF capture hosts install the
pinned headless shell. Tooling uses Playwright discovery without browser
installation. Browser hosts that launch provider Chrome install both Chromium
builds. The sessions lane determines which full-suite host needs both. Browser
and PDF VMs refresh the signed package indexes once during Node setup, including
single-host browser scopes. The refresh prefers gzip and retains the other
supported compression formats and signature checks. The transient service asks
APT to keep refreshed lists compressed on disk. The same service immediately
installs the reviewed packages after a successful refresh. Both operations limit
idle HTTP and HTTPS connections to ten seconds with up to two transport retries
per download. The service retains its single 120-second deadline and uses
noninteractive debconf defaults.

On Ubuntu images with `ubuntu.sources`, debconf preconfiguration and
Playwright's install simulation use the same signed source list and package
indexes as the installer. APT validates its own local cache and reads the
installed package status. No index leaves the VM. The setting applies only to
the install command and the browser dependency check. The latter requires an
unchanged, root-owned configuration and a successful package transaction. Legacy
images keep their default sources.

Setup failures report only the last phase marker when available. After
successful setup, `signedPackageSeconds` reports update and installation times,
splitting installation at the first dpkg hook when available. Selected package
triggers report their start offsets from that hook. Missing journal data returns
null. Service success is always required. The service identity binds the exact
sources, package selection and original Docker version on PDF hosts. The timeout
host installs only rootless prerequisites. The capture host includes all
Chromium libraries, X tools and Latin fonts. Its headless browser reads a
synthetic ASCII table and never compares pixels. Only this dedicated host omits
the six extra font packages listed in `CAPTURE_UNUSED_FONTS`. On the seven
parallel browser hosts and the PDF capture host, the exact Playwright installer
downloads alongside frozen workspace installation. Its tarball must match the
reviewed SHA-512 in the lockfile before extraction. The workspace CLI rechecks
the browser installation and system dependencies. A failed download, package
service, dependency check, Docker isolation check or build blocks browser
startup. On the seven distributed hosts, the isolated servers can start once
their build, applicable seed and initial Docker isolation checks succeed.
Playwright's global setup waits on an inherited read-only pipe before starting
test workers. The parent grants one byte per launcher only after the signed
service, workspace browser check, dependency dry run and final Docker isolation
check succeed. A failed check closes the pipe without a grant. Every lane report
must confirm its grant. The live Python probe waits on the same checks before
launching its own browser. The integrity host requires a frozen workspace and
Docker isolation without a package index refresh or Chromium installation. Both
PDF hosts verify the engine and extras versions after installation. Playwright
checks the resulting system dependencies with `install-deps chromium --dry-run`.
All visual hosts require the full installation. The dedicated PDF host also
accepts a complete Playwright list of missing packages when each name is in that
font set. An unexpected status, missing library or malformed list blocks
verification. Only PDF hosts provision rootless Docker with a user systemd
session and delegated cgroup-v2 controllers. On the dedicated capture VM, Docker
startup requires the frozen workspace and verified system packages. It can
overlap the headless Chromium download and dependency check. Both branches must
succeed before the job exposes the socket to verification. The parallel jobs
start transient user services with a 30-second startup limit and wait for daemon
readiness. The setup check uses the live proofs' isolated client and explicit
socket. Compare `engineInfoMs` with `engineCheck` in seconds to separate the
Docker call from Node startup. The deadline host starts its two daemons
together, each with private state, a separate data root and an owned socket. If
either fails, neither proof can start. Missing prerequisites fail the job. The
helper never changes a developer or provider runtime registry.

Ubuntu's
[login message hook](https://ubuntu.com/pro-client/docs/en/latest/explanations/motd_messages/)
normally scans available updates twice. Only when the entire Noble hook matches
the reviewed file does the disposable service bind a read-only copy containing
just its dpkg change stamp. This leaves the VM's original configuration, package
authentication, security indexes and service restart checks intact. An unknown
hook runs unchanged. The choice is bound to the service identity and logged as
`loginBanner`.

During parallel tool downloads, an unprivileged child asks Linux to read ahead
on at most 96 MiB of Ubuntu base package indexes, 32 MiB of package inputs and,
only for PDF hosts, 384 MiB of Docker and container tools. The package allowance
goes to dpkg metadata first. The remainder can warm the first 4 KiB of each
system library for the dynamic linker's cache update. The child accepts only
regular root-owned files without group or public write access. It stops issuing
hints after 2.5 seconds. The tool check joins the child with a four-second
timeout and one second of termination grace. Single-host browser profiles keep
the 250 ms inline limit for dpkg metadata alone. The `readAhead` record reports
bytes requested and elapsed time. These optional page-cache hints produce no
persistent files or proof. Unavailable hints leave all installation, signature
and engine checks in place.

The signed package service recognizes the exact three-entry
[GitHub runner mirror list](https://github.com/actions/runner-images/blob/main/images/ubuntu/scripts/build/configure-apt-sources.sh)
with Azure or the EC2 mirrors in us-east-1, us-east-2 and us-west-2.
[APT release filters](https://manpages.ubuntu.com/manpages/noble/man1/apt-transport-mirror.1.html)
let the Ubuntu security mirror serve Noble updates and security indexes while
the archive serves base and backports indexes. On Azure the package downloads
use the same split. On AWS the regional mirror stays first for packages. Both
paths retain all three mirrors and signed index verification. A read-only mount
limits the change to that service. Other lists keep their original order.

VM provisioning can use the hosted VM's `sudo`. PDF containers retain their
existing non-root, rootless, no-network boundary. The existing native flow owns
fresh image builds and real kernel isolation probes. The deployment job does not
call the native setup helper or consume its Docker daemon. See the
[PDF sandbox runbook](../../docs/deployment/pdf-sandbox.md).

The two quality hosts run typed lint and compiler diagnostics across four groups
of complete projects. Root and data share one VM. Web and contracts share
another. Both derive the entire project list, validate the requested host and
reject missing, foreign or repeated results. Every project and file keeps a
single owner. Each hosted worker keeps the parser warm only during its own
invocation. Local and single-host verification normally process the same
projects serially. A selection containing only API-blocked browsers can pair the
compiler checks on a host with at least four available cores and 12 GiB of
memory. Stateful browser hosts copy the verified seed only for assigned lanes.
The catalogue uses Playwright's clock for synthetic delays after exercising
pending states. The two synthetic Sydecar capture cases advance the routed
page's clock at the agent's sampling boundaries. Both still read rendered rows
in Chromium. They cover a delayed second position and the full confirmation
window for an unreported date. Real browser interactions, recovery checks and
screenshot comparisons remain required.

On macOS the Python and Vitest publication fixtures take a separate per-user
advisory lock before exercising the real PDF publication lock. The fixture lease
also coordinates concurrent worktrees. An interrupted test releases its lease on
the final descriptor close. Live publication still refuses contention
immediately.

The native producer, manual pilot, and receipt consumers use a distinct
`keel-gh-ubuntu24-x64-node26.15.1-pnpm11.9.0-parallel-v63` environment identity.
The active native budget is 900 seconds. The complete browser budget is 300
seconds. Canonical screenshot baselines and receipt checks remain required. A
local workflow test does not establish hosted compatibility.

Changing YAML does not revoke a persistent runner registration. Before public
contributors can run workflows, remove both legacy repository registrations and
read back an empty runner inventory. Keep a private repository private
throughout preparation until its privacy review and publication approval are
complete. Follow the
[private CI migration procedure](../../docs/deployment/disposable-ci.md).

`post-merge.yml` runs the selected native checks, the exact pinned Tugling
project contract, and Gitleaks on the exact commit pushed to `main`. For a
non-forced push whose sole parent matches the event base, a two-level checkout
retains the complete change and parent contents and fetches older ancestry
without older blobs. Multi-commit pushes, merges, manual runs and uncertain
ranges fetch all history and blobs. The small secret-scan and Tugling contract
jobs run before native verification, so they cannot queue behind another long
native run after verification finishes. After all three jobs pass, a deployable
change publishes that same SHA to the protected Cloudflare preview. A verified
docs-only or test-only push leaves the running versions unchanged. A missing
delivery decision fails before credential use. Manual dispatch on `main` always
runs the complete gate and deploys.

On a public main push, Preview uses the same credential-free fetch as the secret
scan with depth one. An unavailable public revision falls back to checkout at
the same SHA. The release still requires the deployment decision, main ref and
exact detached revision. Downloads of both pinned tool archives overlap
checkout. Tool and lockfile policy checks run during the restore of the
lockfile-specific pnpm store. The policy check uses a separate tracked copy and
temporary store with scripts disabled. Both lockfiles must match before and
after the check. Only then can the frozen install start. The web build and entry
check finish before handling private configuration or backups. Each independent
set of public rejection checks settles before any dependent request, with at
most four in flight.

The preview deployment is serialized and fail-closed. It checks D1 history
against the verified revision. A current schema skips migration and backup.
Pending SQL requires a fresh encrypted export, local round-trip verification and
complete private read-back of the ciphertext and manifest before applying
forward-only migrations. The job then checks that no SQL remains pending.
Missing or inconsistent history blocks release. Before export, require one
reviewed populated upgrade covering the starting schema and every pending file.
Both paths check storage policy and reserve room for release evidence before
deployment. The job deploys the API before the web Worker, runs protected
Access/dashboard/D1/R2/Queue smokes, and verifies both Worker version IDs and
Git SHA. It never runs a remote seed, reset, import or restore command. Private
R2 retention locks and lifecycle rules retain backups for 14 days and release
records for 90 days. Attempt-specific object keys and conditional PUTs refuse
replacement. Bucket privacy, retention and the 320 MiB retained-byte budget are
checked before each publication; missing or malformed storage evidence fails
closed.

Wrangler's deployment and migration output stays out of the job log, including
on failure. Protected smokes and release verification read the exact versions
from the private runner files. Keep version IDs, object keys, hashes and storage
usage in private evidence. Public summaries report the revision and outcomes.

## GitHub `preview` environment

Create a repository environment named `preview`, restrict its deployment branch
to `main`, and configure these environment secrets.

- Set `KEEL_PREVIEW_URL` to the HTTPS origin only, with no path.
- For
  [Preview verification](../../docs/deployment/cloudflare-security.md#automated-preview-verification),
  set `KEEL_PREVIEW_ZONE_ID`, `KEEL_PREVIEW_ACCESS_APP_ID`,
  `KEEL_PREVIEW_ACCESS_POLICY_SHA256` and `KEEL_PREVIEW_SECURITY_READ_TOKEN` in
  this environment only. Use the privately approved pin and an expiring
  account-owned reader. The comparison reuses the dashboard origin, audience and
  account ID. The reader cannot list Worker domains for individually scoped
  services. Only the isolated domain step receives the existing deployment
  token, for two fixed GETs. Inventory stays on the disposable runner with
  private permissions and is removed during cleanup. Never pass caller secrets
  wholesale, use a PR checkout or log provider bodies. The daily renewal run
  reads no deployment token. Keep the main-only branch rule in force.
- Set `KEEL_PREVIEW_BACKUP_BUCKET` to the separate private R2 backup bucket.
- Leave `KEEL_PREVIEW_JOBS_SERVICE_SUBJECT` and `KEEL_PREVIEW_JOBS_HOUSEHOLD_ID`
  unset unless enabling the dedicated
  [private job evidence reader](../../docs/deployment/preview-job-evidence.md).
  Set or remove both together. The same runbook describes how to verify
  attempt-specific release and backup read-back from step outcomes alone.
- Store the optional `KEEL_PREVIEW_PLAID_CASH_USAGE_PLAN` as a secret so the
  runner masks it in step headers. When migrating an existing variable, copy its
  value to the secret before switching the workflow. See the
  [cash account setup](../../docs/deployment/cash-accounts.md).
- `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `KEEL_PREVIEW_API_WORKER`,
  `KEEL_PREVIEW_WEB_WORKER`, `KEEL_PREVIEW_D1_NAME`, `KEEL_PREVIEW_D1_ID`,
  `KEEL_PREVIEW_R2_BUCKET`, `KEEL_PREVIEW_QUEUE`, `KEEL_PREVIEW_QUEUE_DLQ`,
  `KEEL_PREVIEW_ACCESS_AUD`, `KEEL_PREVIEW_ACCESS_TEAM_DOMAIN`,
  `KEEL_PREVIEW_ACCESS_CLIENT_ID`, `KEEL_PREVIEW_ACCESS_CLIENT_SECRET`,
  `KEEL_PREVIEW_DEPLOYMENT_SMOKE_TOKEN`, and `KEEL_PREVIEW_BACKUP_PASSPHRASE`.

Keep the origin and backup bucket in environment secrets. Actions can expose
parts of ordinary variables in step headers before any shell command runs. Only
configuration and smoke steps need the origin. Only storage admission,
publication and release verification steps need the backup bucket. Only a
pending migration receives the backup passphrase during export.

The existing Cloudflare API token must support R2 policy reads and temporary
credential issuance for the backup bucket. The job verifies its active parent
API token and derives 15-minute S3 credentials for only that attempt's exact
object keys. No permanent S3 key is added to GitHub, files, outputs or logs. The
encryption passphrase remains a separate protected environment secret. Follow
[backup and recovery](../../docs/deployment/backup-and-recovery.md) to provision
the private bucket and policy. Missing configuration stops the release before
migrations.

For a storage-only credential check, manually dispatch
`preview-backup-storage-check.yml` on `main`. It uses the same protected
environment and serialized deployment lane, writes/read-backs one small
synthetic canary, and never exports or mutates D1 or deploys Workers. Safe
phase/status/provider codes identify the failing storage boundary without
printing credentials or provider messages. See the
[preflight runbook](../../docs/deployment/backup-and-recovery.md#protected-storage-preflight).

Portfolio Watch website suggestions are optional. Set
`KEEL_PREVIEW_BRAVE_SEARCH_API_KEY` to enable the Find website action. Without
that secret, users can confirm a known official website directly in Coverage.
Search results require a recorded company-identity decision before monitoring.
Public-holding issuer recommendations use credential-free Wikidata entity lookup
when that optional secret is absent. The protected deployment smoke calls the
configured issuer provider with a synthetic query from the actual Worker and
records `issuer_lookup_provider` in the release receipt.

Robinhood sync is optional. To enable it in preview, configure the complete
secret group `KEEL_PREVIEW_CONNECTOR_CREDENTIAL_KEY`,
`KEEL_PREVIEW_PLAID_CLIENT_ID`, `KEEL_PREVIEW_PLAID_ENVIRONMENT`,
`KEEL_PREVIEW_PLAID_REDIRECT_URI`, and `KEEL_PREVIEW_PLAID_SECRET`. The
deployment validation rejects a partial group. See
[the Robinhood sync runbook](../../docs/deployment/robinhood-holdings-sync.md).
The deployment derives a second custom domain by adding `-webhooks` to the first
label of `KEEL_PREVIEW_URL`. That hostname exposes only `POST /webhooks/plaid`;
preview smoke proves its root is `404` and an unsigned delivery fails closed
before the protected dashboard checks continue. The deployment also derives a
`-agents` custom domain. It forwards exact Mac-agent POST routes with their
target-scoped credentials, plus the owner API, MCP, OAuth token/registration and
discovery paths used by [App access](../../docs/product/app-access.md). Browser
management stays behind Access on the browser origin. Preview smoke checks the
derived OAuth endpoints and absolute OpenAPI URL, a `404` root, and rejected
unauthenticated provider and owner requests. These public machine routes do not
grant access to household data without a scoped credential.

Use a custom Cloudflare API token scoped to the private preview account and only
the Worker, D1, Queue, and route/domain permissions required by these commands.
Do not use a global API key or a production token. The Access client values must
belong to a dedicated service token admitted by a Service Auth policy on the
preview Access application. The deployment smoke token and backup passphrase
must be independent random values of at least 32 characters.

GitHub does not expose environment secrets until the deployment job starts.
Within the job, each secret is passed only to the local step that needs it. The
generated Worker configuration is ignored by Git, the API secrets file exists
only for the API deploy command, and plaintext D1 export/passphrase files are
removed before private backup upload. The final always-run cleanup also removes
the encrypted backup copy, manifests, Wrangler output, release evidence, and
generated configuration from the persistent deployment runner after storage has
been verified. Cleanup never deletes remote recovery objects.

See
[GitHub environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments),
[Cloudflare Access service tokens](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/),
and the [Cloudflare deployment runbook](../../docs/deployment/cloudflare.md).

## Production

No workflow deploys production. Run the production sequence in the deployment
runbook only after explicit operator approval. If the repository plan supports
protected private environments, keep production credentials in a separate
environment with required reviewers as an additional gate. Preview credentials
must not be accepted by production resources or Access policies.

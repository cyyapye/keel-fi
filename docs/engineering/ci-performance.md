# CI performance contract

The current CI split keeps runtime quota admission in draft PR #340. Earlier
measurements below describe the combined branch at their recorded revisions. Its
quota-owner tests are deferred with that implementation. The current registered
inventory and required receipt define executable coverage for the CI-only
branch.

Ready PRs and merged revisions use
[change-based verification](../../.github/workflows/README.md#change-based-verification).
Merge groups must independently qualify against the event base. PR merge
candidates and merged commits require separate execution. Named checks validate
the current producer's receipt. Selected cases retain the same native
assertions, explicit platform exclusions and rejection of flaky successes.

## Measuring routine and full checks

Aim for at least 99 of every 100 ready PRs to finish in under 60 seconds with a
verified scoped receipt. Aim for every full PR run to finish in under 120
seconds. A 60-second scoped run or a 120-second full run misses its target.
Performance targets never authorize omissions.

Track the last 100 merged PRs with a successful **PR Checks** result on the
final head. Count one final result per PR, including changes to CI itself.
Separately report the percentage with a scoped receipt under 60 seconds and the
nearest-rank p99 across the window (the second slowest of 100). Count a full run
as full even if it takes less than a minute. Show missing matches, other
attempts, failed or cancelled runs and queue delay separately. Report smaller
samples as observations. A new selector needs its own sample before it can
support a claim about its p99.

Measure PR Checks from workflow start to workflow completion, including all
required checks. Sum assigned job time across PR Checks and Tugling once per
job. Report the merged revision separately, including delivery and protected
smoke checks when required. A successful no-deployment decision leaves the
served revision unchanged.

### Reviewing CI regressions

Use the [performance report](../../scripts/ci-performance.py) with authenticated
GitHub CLI access. The report reads Actions metadata. It never dispatches work,
replays checks or changes a budget.

```sh
python3 -I scripts/ci-performance.py --check
python3 -I scripts/ci-performance.py --weekly --check
```

The scan summary counts newly registered cases separately from retirements. The
[changed-test check](test-performance-coverage.md#changed-tests) also covers
body edits under unchanged names. The Vitest and Playwright reporters print the
slowest affected case and a count of repeated failure and layer descriptions in
that run. Check repeated descriptions for distinct conditions using the existing
per-case timings. Explain expensive additions in the PR, including the failure
they catch, their measured cost and why a cheaper layer would miss it. Review
the scope decision in the scan log. Loss of a verified base or CLI seed produces
a warning and still selects full verification. Use the
[selector probes](#hosted-verification-by-change) to investigate changed routes.

The complete PR check uses validated group windows for early observations. These
windows exclude setup, final checks and teardown, so they can establish only a
lower bound. The three largest overruns appear in the summary. An isolated slow
runner does not block a merge. The existing verification deadlines and coverage
checks remain mandatory.

The [daily cloud review](../../.github/workflows/README.md#daily-review-handoff)
uses the same report for the latest ten merged PRs. For local analysis pass
`--since <head>` with the last successfully reviewed head to skip an unchanged
day. On Mondays replace that review with `--weekly` for the last 100. Each PR
contributes the last successful attempt on its final head completed by merge
time, paired with Tugling on that head. A later rerun cannot replace it. The
report separates additional attempts seen on those heads and shows queue delay
for first attempts only. It excludes earlier work from the paired compute, so
this is not total spend. Historical p99 covers all 100 final heads across
workflow versions. Report smaller samples without a p99. Keep post-merge
delivery timings separate.

| Signal                         | Investigate when the latest five runs of that type show                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Full PR elapsed                | Median more than 5% above 108.5 seconds                                                                                   |
| Full PR compute                | Median of at least 1,000 runner-seconds including Tugling                                                                 |
| Full PR setup and verification | Median aggregate setup more than 10% above 243 runner-seconds or any native job step more than 10% above its fixed median |
| Scoped PRs                     | Median of at least 60 seconds. Separate the affected profiles before attributing a cause                                  |

The initial reference uses the 22 full checks from PRs #477 through #501.
Compare individual steps only with the matching 18-host layout. The weekly
review also flags fewer than 99 scoped results under 60 seconds. A change of
host layout requires review. Baselines are checked in. Lower them after
repeatable, equivalent improvements. Increasing them requires explicit approval.

With `--check`, exit 2 requests investigation. Exit 1 means missing or invalid
evidence. Never use a partial report as a clean result. Confirm a suspected
regression on comparable revisions and inventory. Inspect
[ranked cases](#per-case-timings-from-linux-job-logs), setup and the last job to
finish. Compare cold and warm runs separately. Benchmark a focused repair with
the same failure probes and complete coverage. A slower median alone cannot
identify the responsible change or justify deleting a test. See the
[review budget](recurring-work-budgets.md#ci-performance-reviews).

### Removing duplicate work

The
[first full run with explicit browser owners](https://github.com/cyyapye/keel-fi/actions/runs/51264636152)
took 115 seconds and used 1,211 runner-seconds including
[Tugling](https://github.com/cyyapye/keel-fi/actions/runs/51264635969). The
[preceding run](https://github.com/cyyapye/keel-fi/actions/runs/51260919726)
took 112 seconds and used 1,162 runner-seconds including
[Tugling](https://github.com/cyyapye/keel-fi/actions/runs/51260919675). Both ran
on 18 native hosts with warm PDF images. The smaller inventory reduced the work
assigned to the catalogue, but overall elapsed time and compute both rose on
this pair.

Eight catalogue scenarios now have a single browser owner. Both projects
rejected the same faults before consolidation. The probes covered component
targets, navigation, accessible return values, disabled controls, proposal
labels, IPO pricing, individual GP marks and false success on a failed save.
Together the omitted copies accounted for 13.1 to 19.7 seconds of summed case
time across five earlier runs. Parallel case time does not predict elapsed
savings. Fifteen desktop-only provider checks no longer register a mobile case
that immediately skips. All 290 remaining browser cases ran. Every retained case
outcome and all 35 D1 measurements matched.

Keep separate owners for real differences in layout, input, permissions,
persistence or recovery. Before removing a duplicate, identify its remaining
owner in the [coverage ledger](../../.tugling/test-layering.json) and verify
that a plausible fault still fails there.

## Comparing PDF jobs

Measure cold and same-day warm attempts separately. Include selection, restore,
archive validation, load, export and save in the wall and runner totals. Compare
both PDF jobs, including provisioning and cleanup. On every attempt require the
real clean capture, expansion-limit block and embedded malware-marker block
alongside the reader, kernel and lifecycle proofs. A cache hit changes image
preparation only. See the
[storage contract](github-storage-budget.md#daily-pdf-images).

Both hosts report `proofImageTransferMs` for transfer to the separate rootless
engine. On the document host this overlaps the clean capture. A cold
save-eligible run includes the single image export in this interval. A warm
document run rechecks and imports the original authenticated archive. Count each
host's elapsed time once, including the wait for both operations.

## Elapsed time and aggregate compute

Run `python3 -I scripts/ci-run-timing.py <run-id> [<run-id>...]` with
authenticated GitHub CLI access. Compare completed attempts with the same scope,
inventory and outcomes. The report uses the latest attempt's start and update
timestamps for elapsed seconds. It sums individual job durations across all
hosts, including setup, cleanup, gate and failed jobs. Skipped jobs and
cancelled jobs with explicit null runner identity and no steps contribute zero.
Assigned cancelled jobs count for their actual duration. Rounding each job up to
a minute gives a planning estimate, not a billing statement. The gate also
reports native runner-seconds from the validated execution windows. This counts
overlapping work on one VM once and excludes setup and cleanup.

Compare the complete set of browser hosts. Desktop pairs two app workers with
two independent Chrome restart workers. The mobile host runs four app workers.
Desktop legal and manual holding checks share the Sources host on a separate
database. The recovery host also checks the live Python API guard. Account for
both Python timing records together, including all exclusions, when comparing
with older single-host results.

For material UI evidence, `make ui-evidence-checks` now uses the same parallel
path as `make verify`. Its log includes elapsed time and CPU seconds consumed by
child processes (user plus system). Separate daemons and VM work can fall
outside that CPU measure. Keep local and hosted measures separate.

The three API-blocked pools each have four workers. Desktop and mobile catalogue
cases run on separate hosts alongside other mock tests. Compare all three hosts
and both platforms together. Stateful browsers keep one writer per profile.
Distribution workers have separate origins and copies of the same sealed seed.
Each Sources project shares a single writer with its platform's reconnect
checks. The interstitial uses the real API. The authenticated viewer uses a
synthetic gateway and real WebSocket connections. The mobile project creates and
checks its previous brokerage independently of desktop.

Regular native runs check distribution geometry, target visibility and scrolling
and retain failure screenshots. Direct Playwright, material UI evidence and
explicit design captures also save the review images for distributions, share
basis, private updates and catalogue import states. Canonical reference
comparisons run unchanged. Screenshot checks wait for fonts, scrolling and
target geometry to settle. Synthetic Chrome restarts discard the old debugger
endpoint and attach to the new browser's socket. Populated migration proofs use
up to two independent D1 instances at once. Independent 12-capture cases can
start alongside the historical comparison. The two history sizes can finish in
either order. Growth checks require both sets of measurements before the
complete receipt. The migration suite starts each population from a verified
private copy of the same empty 0088 schema. Within one history size, private
populated copies share setup through 0091 and start from a separate base
at 0092. The independent applied-schema baseline runs at 24 captures. The SQLite
reference reads every table at every frontier and reuses a digest only for
identical column and row bytes. D1 projects each row in column order as a JSON
array and freshly sorts and hashes all rows for every preservation check. The
digest input is a JSON array of those ordered rows, including duplicates. The
independent fixture generator keeps the original receipt hash over the
serialized row strings. The migration Worker prepares and binds each foreign-key
lookup on the same database as the migration. The inventory Worker meters the
latest and missing-cash captures separately. The host independently checks the
IDs, readbacks and budgets. Reject unresolved references, recursive references
and oversized reconstructed fixtures. Every case still measures its own D1 work.
The empty Wrangler replay is independent.

The preview asset test bundles the real catalogue in the single-worker
preflight, away from the Wrangler replay and workspace compilers. Its
five-second deadline covers bundling, the guide index and every reference check.
The tooling and workspace unit hosts use a fresh Vitest thread per file after
any strict preflight. Workspace tests use the SQLite snapshot and skip preparing
the unused workerd database. An unexpected D1 cost consumer receives an unsealed
seed directory and must fail.

## Fast feedback and full verification

The local change commands compare the current tree with the merge base of
`origin/main`. Use `BASE=HEAD` for uncommitted work or `BASE=<revision>` for
another baseline. Only full verification can supply local publication evidence.

| Command               | Scope                                                                                                                                                                                                                                                                                                                                                            |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make verify-plan`    | Print the local profile, live PDF decision, populated upgrade decision and selected browser coverage. Runs no tests.                                                                                                                                                                                                                                             |
| `make feedback`       | For mixed edits, scan public data, check formatting of supported changes, run typed lint on changed TypeScript and run edited Vitest files plus same-name sibling tests. Lists changes without a direct test. Omits project typechecks, indirect tests, builds, Python, browser and live PDF checks.                                                             |
| `make verify-changed` | For [listed documents, modules and registered workspace tests](../../scripts/ci-draft-plan.py), run the selected checks, including affected TypeScript projects and the whole owning unit suite for module edits. Reviewed API, database, domain, web, isolated component and browser edits follow the expensive-check rules below. Otherwise run `make verify`. |
| `make verify`         | Start source checks and builds, live PDF verification and unit/D1 tests together while preparing the isolated Wrangler seed. Run Python probes in the next free slot. Require every check before starting browsers.                                                                                                                                              |

Same-repository drafts to `main` use the
[base revision's policy](../../.github/workflows/README.md). The topic and
effective merge must agree. The draft shortcut requires existing reviewed files.
Other changes go through the hosted selector. All 50 first-parent changes ending
at `e60b1f9a` would have selected full verification as complete diffs. Use
`make feedback` for early results on changes of that size. Never use a partial
result for a release.

### When expensive checks run

Use `make verify-plan BASE=origin/main` before a local run. The
[trigger table](../../.github/workflows/README.md#expensive-checks) and
[reviewed owners](../../scripts/ci-owners.json) define the boundaries. A change
to `apps/api/src/public-company-search.ts` keeps the real steady-state D1 probes
and browser flows while omitting the historical D1 fixtures and live PDF
sandbox. Adding `packages/database/src/cash-accounts.ts` restores all registered
upgrades and the compact D1 foreign key check. The separate `historical_0089`
decision stays off for this reviewed combination. Changes to migration inputs,
unrecognized paths and full verification restore both historical comparisons. An
issuer-only edit to `scripts/subscription-issuer.ts` follows the API profile.
Full verification applies to `packages/domain/src/position-value.ts`, which the
document runtime loads through the domain index. A policy change always
exercises full CI.

Hosted selection requires an exact verified base. It follows first parents
through successful scoped main commits until it finds a complete deployment or
an audited release. Missing or ambiguous evidence, including history beyond the
[bounded lookup](recurring-work-budgets.md#complete-repository-checks), selects
parallel full verification before assigning runners.

Local selection includes staged and unstaged work. Untracked files, ambiguous
history and unsupported edits fall back to full verification. Local feedback
never authorizes deployment. Run unfiltered `make verify` before publishing
runtime or migration changes. Only hosted checks compare canonical screenshots.

### Hosted verification by change

Run `python3 -I scripts/ci-impact.py health` with edits staged. It reports
representative routes against the index using the current checkout's selector,
names stale dependency boundaries and fails on drift. It issues no receipt and
does not change the pins. The native regression exercises the real tree and
registry. It rejects a stale CLI reference and checks the exact routes for
representative API, database, component, web, browser and PDF edits. It permits
broader coverage only for the affected routes when a dependency changes.

If a boundary changes, inspect the affected graph, including indirect file
reads, worker entry points and subprocesses. Check the exclusions in
`scripts/ci-owners.test.ts` and review the corresponding fingerprint in
`scripts/ci-impact.py`. Never automatically refresh pins. A new dependency
requires updating the proof or broadening the affected scope. For the seed
follow the
[independent CLI comparison](../../.github/workflows/README.md#full-native-execution).
Changes to the selector itself take full verification.

In
[the Portfolio Watch test change](https://github.com/cyyapye/keel-fi/actions/runs/51271160260),
the ten selected cases finished in a 2.92-second Vitest invocation. The PR
workflow took 61 seconds and used 74 runner-seconds plus 8 for
[the pinned contract](https://github.com/cyyapye/keel-fi/actions/runs/51271160171).
The scan finished 10 seconds after the workflow started. Starting another
runner, checking out the same revision and preparing tools and dependencies took
another 17 seconds before the verifier began.

Ready same-repository PRs reuse the scanned checkout for reviewed prose,
eligible registered workspace `.test.ts` files, selected browser specs,
catalogue views and isolated components. Four independent runners still check
the receipt. For eligible unit edits, local and hosted commands overlap
zero-warning lint, complete owning-project typechecks and isolated unit
execution. A suite with a strict timing budget waits for the source checks to
release the host. Any failed command prevents a successful receipt.

A registered workspace `.test.tsx` edit can qualify for local test-file checks.
The catalogue and shared usage checks read TSX files, so hosted verification
requires broader coverage. The current workspace TSX tests use distributed web
checks on a verified base and require deployment on main.

| Change                                                                                        | PR seconds | Runner-seconds including Tugling | Checks                                             |
| --------------------------------------------------------------------------------------------- | ---------: | -------------------------------: | -------------------------------------------------- |
| [Valuation fixture](https://github.com/cyyapye/keel-fi/actions/runs/51276408067)              |         49 |                               71 | 14 unit cases                                      |
| [History browser spec](https://github.com/cyyapye/keel-fi/actions/runs/51295373598)           |         76 |                               94 | 12 unit and four canonical browser cases           |
| [Build ownership and D1 fixture](https://github.com/cyyapye/keel-fi/actions/runs/51300605217) |        107 |                            1,211 | Full gate, 18 native hosts, seven fresh web builds |

These are individual observations. The browser change needed a separate full
gate after review of the dependency fingerprints. Only the final head counts
toward the rolling p99. Include the compute from earlier attempts separately.
Editing a live PR title or body also triggers verification for the new public
text. In the history example the
[cancelled attempt](https://github.com/cyyapye/keel-fi/actions/runs/51296756893)
used 171 runner-seconds before the
[replacement](https://github.com/cyyapye/keel-fi/actions/runs/51296827351)
completed. Prepare and privacy-check the title and description before opening a
PR to avoid a second run for a routine edit.

The
[successful second attempt for PR #422](https://github.com/cyyapye/keel-fi/actions/runs/50325766993/attempts/2)
took 803 seconds from attempt start to completion. The secret scan took 18
seconds, the native job 660 seconds and deployment 83 seconds. Queue and handoff
time contribute to the total. A 100-fold speedup would allow 8.03 seconds for
everything, less than the secret scan in this sample.

Local replays of the hosted checks on synthetic Git revisions took 0.36 seconds
for a listed document and 1.66 seconds for a nine-case test edit with
dependencies already installed. That earlier web route selected 279 unit cases
and all 309 browser cases, including reviewed platform exclusions. GitHub setup,
canonical rendering and actual release duration must be measured on Actions.

The web selection pins the files outside the reviewed UI boundary. After changes
there, review the omitted tests and their transitive dependencies before
updating `WEB_CONSUMERS` and `PARTITION` in `scripts/ci-impact.py`. Inspect the
candidate tree with
`python3 -I -c 'import runpy; print(runpy.run_path("scripts/ci-impact.py")["partition"]("HEAD"))'`.
A change outside the pinned web boundary requires the broader application checks
if the API or database fingerprint still matches. Otherwise the full suite runs.
Do not refresh the fingerprints automatically. Manual dispatch remains the full
verification and redeployment path.

### Browser and catalogue ownership

[Browser file ownership](../../scripts/browser-test-files.json) is shared by
Playwright, local selection and the independent receipt checkers. An edit to an
existing spec runs both projects for that spec on isolated mocks. Stateful tests
run the entire affected lane to preserve ordering, account history and readback.
When only the catalogue spec changes, it can use all four workers. A change to a
catalogue view also runs the pricing spec, reserving one of those workers for
pricing. Other isolated mock selections use up to three workers for one lane or
two per lane for two lanes. Mixed selections keep one writer per D1 profile. The
separate catalogue lane is independently selectable because its
[mock fixture](../../e2e/api-mocked-test.ts) blocks unhandled API traffic. The
existing browser budget, worker cap, platform exclusions, exact case accounting
and canonical pixel comparisons apply to selected hosted checks. Local
`make verify-changed` runs functional checks on eligible source edits. A
reference image or registry change requires full local verification.

Hosted selection can include existing reference image edits and new cases in
edited, registered specs. Removing only the added identities must recover the
original ordered registry, exclusions and metadata. Every selected identity must
run. New specs, removed cases, changes of ownership or edits to the coverage
ledger require broader checks. Review the affected dependency fingerprints
before merging a browser change. Stale fingerprints expand later checks even if
the browser edit itself qualified for a scoped receipt.

Changes confined to existing top-level catalogue TSX and CSS files exercise both
catalogue specs, the web build, lint and typechecks, guide, usage, journey, lane
and coverage checks. The separate catalogue asset is deployed on main. Shared
TypeScript data also feeds cash, watch and burn tests and retains web coverage.
Review all importers outside the isolated views before changing
`CATALOGUE_PARTITION`. An importer change disables the narrower catalogue path.

For selections using only API-blocked browsers, the web build runs alongside the
source checks. Where full lint and typechecks are required, hosts with at least
four available CPUs and 12 GiB of memory check both compiler assignments in
parallel. Smaller hosts use the serial compiler. Browsers wait for the build and
all source checks to pass. Stateful selections keep the original scheduling.

The search matcher now checks every former area and alias in Vitest. Both
browser projects exercise keyboard and pointer navigation, history and focus.
Desktop owns the 1053 and 1440 pixel layout checks. Mobile owns 320, 390 and 393
pixels. Real API/D1 tests retain both quantity and price conversions and their
immutable receipts. Mock tests concentrate on rejection, pending saves, keyboard
order, draft recovery, proxy previews and clearing a basis.

### Local observations

On macOS with installed dependencies, single synthetic edits took 0.51 seconds
for a document, 1.82 seconds for a nine-case domain test file, 4.32 seconds for
a domain module (225 cases), and 6.39 seconds for a web test file (eight cases).
Replaying the 57-file diff of `e60b1f9a` through `make feedback` took 15.84
seconds including 155 cases in 11 files. Expensive directly edited tests still
run in full.

The original full local run took 945.53 seconds. The parallel run took 315.06
seconds with the same 1,796 unit/D1 and 294 functional browser passes, one unit
exclusion and 15 browser exclusions. Browser execution spanned 167.96 seconds.
These are single observations with other local work in progress. The integrated
rerun on top of `d4101b54` took 302.27 seconds, with a 171.38-second browser
span. A single run cannot establish a percentile or canonical Linux screenshot
results.

The populated migration suite now clones a sealed, empty D1 schema through
`0088` within the current run. Each upgrade still builds its own OLD frontier,
inserts its synthetic history and measures real D1 execution. A focused 27-case
comparison took 67.39 and 60.04 seconds, respectively. The baseline and all 12
upgrade records matched exactly, including row counts and preservation evidence.
Test-only Vite preview also serves built assets and the catalogue without
repeated loopback compression. The deployed build is unchanged.

### Parallel hosted execution

The [full gate](../../.github/workflows/README.md#full-native-execution)
projects eleven native commands onto eighteen disposable Ubuntu runners. Every
unit and browser case has one owner. Browser hosts prepare only their required
builds and synthetic databases locally to avoid sharing mutable state or reusing
prior runs. In return for lower contention, this increases aggregate runner
time. The complete browser deadline covers the earliest shard start through the
last shard's cleanup including any skew. The document host overlaps real capture
with scanner preparation on a second isolated rootless engine. The deadline host
runs the 30-second caller timeout and 32-second independent watchdog on distinct
rootless engines, with one admitted container per engine. Local and fallback
verification keep all probes on one daemon.

The
[parallel compiler trial](https://github.com/cyyapye/keel-fi/actions/runs/50523201840)
ran the root and API checks in a second Node worker. All nine contexts and 746
lint files passed. Source verification took 110.5 seconds, up from 106.1 in the
[preceding ready run](https://github.com/cyyapye/keel-fi/actions/runs/50521195818).
The concurrent CLI replay went from 49.1 to 75.9 seconds. The trial did not
establish a hosted gain and was reverted.

On the six non-PDF hosts that launch Chromium and both PDF hosts, the one signed
apt index refresh starts after revision validation and overlaps Node setup.
Installation requires a successful refresh with the same package sources and
Docker version selection on PDF hosts. The six non-PDF hosts can install their
fixed libraries immediately after refresh in the same service. Dedicated
populated upgrade tests construct their own OLD frontiers. They omit the
unrelated steady-state D1 seed and current-schema SQLite snapshot. The ordinary
unit path still prepares both.

The [next full run](https://github.com/cyyapye/keel-fi/actions/runs/50524399980)
used 1,563 runner-seconds and took 199 seconds. All case outcomes and 31 D1
measurements matched the ready run. The real PDF deadline proof fell from 84.7
to 52.6 seconds. Setup across the twelve hosts took 428 seconds. The last job
ran source checks for 139.7 seconds alongside a 62.7-second canonical migration
replay. The tooling host finished in 84 seconds including setup. Its third
execution slot now owns that replay. All four browser database digests must
still match the independent CLI result before the gate can pass.

After that move,
[full verification](https://github.com/cyyapye/keel-fi/actions/runs/50525230510)
took 200 seconds and used 1,495 runner-seconds. Typed lint and compilation
consumed 132.7 seconds on the dedicated quality host. The next trial groups web
and UI projects together, API, database and the catalogue together, and all
remaining projects with the root. Each group runs the full compiler and lint
rules. The parent checks coverage before accepting the combined result. Compare
complete workflow elapsed time and summed job seconds, since worker startup and
GC can offset the benefit of overlap.

Catalogue tests advance only synthetic JavaScript timers with Playwright's
clock. In focused local runs, 38 desktop cases fell from 28.37 to 19.96 seconds
and 12 pricing cases from 23.25 to 11.47 seconds. Combined process CPU rose from
50.04 to 53.80 seconds. Hosted comparisons must still check both projects and
the canonical screenshots.

The
[three-group trial](https://github.com/cyyapye/keel-fi/actions/runs/50533547739)
passed in 204 seconds with 1,483 runner-seconds. The compiler and typed lint
took 65.9 seconds. Pricing and catalogue case durations summed to 191.6 seconds,
down from 238.6. Overall browser work still rose from 376.2 to 394.6 seconds
across the five hosts. All 2,188 outcomes and 31 D1 readings matched.

Recovery and provider sessions finished last. Synthetic provider portfolio tests
used 36.4 seconds of that host's single worker. They now run with the
API-blocked holdings and pricing files. Real browser restarts keep their
dedicated profiles. The two production D1 profiles shared by each desktop and
mobile host used 16.9 and 140.6 seconds of case time across projects. The
shorter profile now takes app access, provider lifecycle, provider documents and
share basis. Each profile still has a single writer. Both hosted projects still
run each applicable case and compare their original canonical screenshots.

The
[rebalanced run](https://github.com/cyyapye/keel-fi/actions/runs/50534491236)
finished in 174 seconds and used 1,442 runner-seconds. Recovery fell from 155 to
103 seconds. The isolated mock job grew from 89 to 104 seconds. All original
outcomes matched and 14 additional Python tests from main passed. The capture
host spent 53 seconds in setup and 82 seconds in verification. Its headless
download can start after workspace installation, its dependency check after
system installation, and rootless startup after both installations. The receipt
still requires the download, dependency check, engine validation, live capture
and isolation proofs.

The
[integrated run](https://github.com/cyyapye/keel-fi/actions/runs/50535241668)
took 179 seconds and 1,390 runner-seconds. All 2,202 outcomes and 31 D1
measurements matched the
[main baseline](https://github.com/cyyapye/keel-fi/actions/runs/50532874114).
Tooling finished last. Its unit command ran for 116.6 seconds alongside 112.2
seconds of migration replay and 56.5 seconds of builds. The compiler regression
file alone used 54.3 seconds. It now runs with the workspace units, reusing the
fixture process across temporary workspaces with a parser reset per request. The
CLI must fail on a worker-only error. Serial checks still cover root-only
diagnostics and same-timestamp changes to compiler inputs.

The
[first twelve-runner attempt](https://github.com/cyyapye/keel-fi/actions/runs/50452882994)
failed in 331 seconds. One Overview crop changed height by a pixel and only
passed on retry. Measure the crop after scrolling and font readiness. Original
reference images, thresholds and retry rejection stay in force. The slowest
setup took 135 seconds, including Node provisioning, downloads and installation.
The
[second attempt](https://github.com/cyyapye/keel-fi/actions/runs/50453706746)
failed after 279 seconds. The Overview crop passed. With fresh mobile-only
source history a source screenshot differed by one pixel in height. The failure
interrupted the adjacent Watch example. Keep the two source projects on one
profile and assert the failure control is armed before testing the error.

Three production browser hosts once spent 45–65 seconds each on the CLI replay.
Stateful hosts now apply ordered migration batches to separate local D1
bindings. A full run also requires an independent CLI replay. Compare schema,
rows and migration order in the combined receipt and all downstream checks.

The Sources host builds the production web assets on every distributed route.
Peers may reuse [verified assets](github-storage-budget.md#static-web-builds).
Each browser host checks the entry budget and hashes its tree before and after
its assigned cases. The receipt verifier compares every tree with the fresh
build. The tooling host runs the other workspace builds. Its Playwright
discovery uses the pinned package without launching Chromium.

The document host stages three immutable image IDs. A real Chromium capture of
the 512-stream clean agreement checks the document size, independently generated
SHA-256, scanner digest, clean verdict and exact issuer and page before
promotion. Isolation checks plain extraction, the expansion limit, the
compressed antivirus marker in the final stream and the kernel boundaries. These
three scanner starts cover distinct outcomes. Local and standalone checks keep
their separate preflight and raw marker. Both PDF hosts provision Docker extras
in the same apt transaction as their other prerequisites and verify both
versions against the initial engine.

On the [cold run](https://github.com/cyyapye/keel-fi/actions/runs/50574961173),
PR Checks took 171 seconds and 1,361 runner-seconds. The document host took 137
seconds including 52 seconds of setup, 73 seconds of native work and 6 seconds
to export and save the daily images. The independent deadline host took 110
seconds. The 223,617,112-byte cache is scoped to this PR. Both hosts still have
to prove isolation on every full attempt.

The
[first green twelve-runner run](https://github.com/cyyapye/keel-fi/actions/runs/50454572311)
took 244 seconds and occupied 1,801 runner-seconds. All four browser database
digests matched. The three single-binding replays took 7.5–9.7 seconds each. The
combined native span was 162.6 seconds. The slowest job ran source and
distribution checks in sequence for 130.3 seconds. These now use separate
profiles on the same host, with desktop and mobile history preserved within each
profile. The two D1 suites using populated migration fixtures now share one
store per run. Generate the 12- and 24-capture histories independently and join
both generators before cleanup or publication.

The
[next complete run](https://github.com/cyyapye/keel-fi/actions/runs/50455297468)
took 270 seconds and occupied 1,816 runner-seconds. The source and distribution
tests fell to 74.0 seconds. The two D1 jobs used 191.1 seconds of combined
execution time, down from 233.8. All 31 logged migration and public-source
measurements matched. The longest path shifted to development, with 51.6 seconds
of CLI replay before 103.6 seconds of browser work. The CLI replay now runs
alongside source checks and each consumer verifies its twelve proofs on three
workers. These observations include machine variability.

The [next attempt](https://github.com/cyyapye/keel-fi/actions/runs/50455980197)
rejected another flaky Overview capture on mobile. Aligning the origin alone
still allowed Playwright to round the element edges in separate measurements.
Capture the full measured dimensions in one document clip and assert stable
bounds. Keep the original reference, pixel tolerances and rejection of retries.

The
[run before test pruning](https://github.com/cyyapye/keel-fi/actions/runs/50456509996)
passed in 237 seconds. The
[pruned run](https://github.com/cyyapye/keel-fi/actions/runs/50460540439) passed
in 236 seconds. The changed browser cases took 17.5 aggregate seconds, down from
25.6. Setup across twelve jobs took 392 runner-seconds, down from 516. Occupied
time across all PR Checks jobs increased from 1,712 to 1,753 runner-seconds. The
change in elapsed time is within the variation observed between hosts. All 31
logged D1 measurements matched. The Overview crop now waits for the upstream
portfolio snapshot to finish loading before measuring its position.

The latter run spent 36 seconds after the last group finished. On parallel PRs
the four protected consumers now verify the raw job results concurrently. Each
requires a complete set of successful jobs and validates all selected pinned
proofs before writing its own combined receipt. Only the complete gate retains
the bounded upload. No earlier attempt can supply a missing job.

For a distributed run, pass the complete attempt log to the case timing decoder.
Each shard records consecutive ranges in the exact revision's ordered registry.
The decoder rejects missing and duplicate entries across jobs.

The
[last three-runner run](https://github.com/cyyapye/keel-fi/actions/runs/50451149246)
took 389 seconds and occupied 987 runner-seconds. Main unit verification took
252 seconds, browser workflows 227 seconds, source checks 120 seconds and PDF
isolation 102 seconds. The previous measurements below describe earlier runs.
The earlier 60-second target included setup, secret scanning and receipt checks.
Deployment time is separate on PRs and counts toward the main push target.

The
[first complete three-runner result](https://github.com/cyyapye/keel-fi/actions/runs/50450479325)
passed in 373 seconds from PR Checks start through the last named check. The
[earlier single-runner PR attempt](https://github.com/cyyapye/keel-fi/actions/runs/50226347175/attempts/2)
took 704 seconds. These were different revisions and hosts. Total occupied job
time in PR Checks rose from 710 to 908 seconds. The separate project contract
and post-merge deployment are outside those figures.

| Group                       | Setup through job completion | Active execution | Longest command                |
| --------------------------- | ---------------------------: | ---------------: | ------------------------------ |
| Unit, integrity and D1 cost |                        292 s |            225 s | Main units and D1 cost, 182 s  |
| Source, Compose and PDF     |                        238 s |            184 s | PDF isolation, 93 s            |
| Build, seed and browsers    |                        321 s |            261 s | Canonical browser suite, 217 s |

The failed
[earlier run on this PR](https://github.com/cyyapye/keel-fi/actions/runs/50449015576)
took 861 seconds. Its mobile plan monitoring screenshot was one pixel shorter
after two stateful profiles were combined. Keeping plan and cash data isolated
from position and baseline writes restored the original screenshot. No visual
thresholds, expected images, retries or deadlines changed. Exclude this failed
attempt from speed comparisons.

### Hosted limits and next measurements

Before these changes,
[PR #421's successful native job](https://github.com/cyyapye/keel-fi/actions/runs/50226347175/job/154911129494)
spent about 81 seconds on setup and 573 seconds in verification. Browser work
took 237 seconds after 336 seconds of prerequisites. The
[merged revision](https://github.com/cyyapye/keel-fi/actions/runs/50230412608/job/154918953960)
hit the 300-second browser limit. A
[previous protected deployment](https://github.com/cyyapye/keel-fi/actions/runs/49445209941/job/152209614173)
took about 81 seconds after verification. Compare the next complete Linux runs
by setup, unit/D1, browser span, active gate and deployment time. Include queue
and receipt checks separately.

The VM overlaps workspace and Chromium setup with signed package provisioning.
It omits AppStream and command suggestions from the index download. It checks
Ubuntu package sources, including security updates, and requires both setup
paths to succeed before verification. Deployment starts the installed tools
directly where possible and retains the encrypted backup, migration readback,
exact versions and protected smokes.

- A Bun switch would need parity for Node SQLite, workerd, test reporting and
  the PDF process boundary. A Rust rewrite would still need real D1 and browser
  execution. Neither has a measured end-to-end benefit here.
- [Flashwright](https://github.com/xcodebeast/flashwright) changes browser reuse
  and waiting behavior. A trial would need to demonstrate equivalent context
  isolation, failure detection, traces and canonical screenshots.
- [Sharding across runners](https://playwright.dev/docs/test-sharding) would
  need independent seeded profiles and a verifier that binds every shard to the
  same revision and attempt. Preserve the complete inventory and storage budget.
  Reuse setup within a run, never prior test results.
- Retire a case only after identifying the cheaper check that catches the same
  failure. Keep real billing, authentication, browser and kernel evidence.

## Temporary private CI bridge

The private CI bridge used a 1500-second complete native budget, a 900-second
source limit, a 15,000-millisecond first MCP deadline, and a 420-second browser
cap. Publication followed a separate privacy review and explicit approval.

The complete public baseline in
[run 43637621724](https://github.com/cyyapye/keel-fi/actions/runs/43637621724)
passed all 11 flows at `06e63a7e` with those temporary limits unchanged. The
actual runner reported four CPU cores. Active verification took 639.847 seconds,
source checks took 286.839 seconds, browsers took 191.416 seconds, and the first
MCP case took 1.873 seconds. All 1,718 unit cases, 59 Python cases, and 190
browser cases passed, with the same 15 reviewed browser exclusions. Complete
case timing vectors and the required receipt bind this evidence to that attempt.

The configured limits return to 900 seconds for the native gate, 600 seconds for
source checks, 5000 milliseconds for the first MCP case, and 300 seconds for
browsers. The isolated unit diagnostic also uses the 900-second active clock.
Worker counts, cases, assertions, canonical references, schedules, and all other
deadlines remain unchanged.
[Standard public runner compute is free](https://docs.github.com/en/billing/concepts/product-billing/github-actions).
The included-compute-only policy and one-dollar Actions hard stop remain
unchanged.

One public baseline establishes that attempt, not a recurrence guarantee. The
restoration still requires complete exact-head and exact-main receipts under the
original limits. Preserve earlier failed private attempts and their recorded
limits. If the original limits fail, repair the measured bottleneck before
claiming the public performance target is met.

## Baseline and budgets

The September 21 UTC baseline is PR run `35548798219` plus pilot run
`35548798262`: ordinary PR checks took 96.1 minutes elapsed, including a
separate 47.9-minute pilot using the same runner. The pilot's required execution
step took 46.0 minutes; ordinary quality and browser jobs took 26.9 and 19.5
minutes. Dependency setup was approximately 16 seconds per job. These are
observations, not fixed machine benchmarks; compare active execution separately
from waiting.

The complete successful merged run `35645412914` at `fa9db84b` is the baseline
for bounded parallel execution: 2,616.849 seconds active, including 1,168.481
seconds for browsers and 885.347 seconds for unit/D1 tests. PDF isolation took
232.225 seconds and source checks 226.340 seconds. It passed 1,151 unit/D1 cases
and 288 browser cases, with 44 reviewed browser exclusions and no flakes.

`.tugling/pilot.json` enforces a 900-second active native budget. The complete
receipt records elapsed execution time, each flow duration and a sorted timing
summary. Concurrent flow durations are not added to claim wall-clock time.
Exceeding that budget fails required verification without silently dropping
checks. Watchdogs remain independent safety ceilings. Do not raise the budget to
hide a regression.

The complete `browser-workflows` command has a separate **300-second elapsed
budget** in `.tugling/pilot-verification.json`. It includes profile copies,
server/browser startup, all registered cases, report validation and owned
runtime teardown. Queue time and the existing build/seed prerequisite flows
remain separate. The native launcher terminates an overrun. Receipt publication
and every downstream receipt check also compare the measured duration with the
declared limit, so observing an exit-code-zero process just after its deadline
cannot produce a green check. The 900-second whole-gate budget also applies.

Keep browser lanes balanced as coverage grows. The carry/share-basis change
added 24 executions to one serial production lane, taking its passing count from
38 to 62. Required browsers grew from 240.149 seconds to 341.573 seconds on that
feature's merge candidate, then 338.356 seconds on `f5b1034a`. Purchase-details,
share-basis and legal-name-resolution specs now move to the other equivalent
production lane. The observed case-body loads predict roughly 237/239 seconds
instead of 312/165. These are scheduling estimates, not a measured CI
improvement. Every case, assertion, snapshot and platform exclusion remains;
each stateful lane still has one worker and the global cap stays four. The
active required gate must establish the resulting Linux timing.

The first required attempt, `42339574169`, reached the new browser deadline and
failed closed. Its 303.050-second duration includes termination and owned
cleanup; remaining cases did not run and no complete receipt was published. The
rebalance alone is insufficient under that run's concurrent load. Host samples
show memory pressure and 2,398.6 MiB of swap in use; sampled process RSS peaks
were 8,242 MiB for browsers, 3,667 MiB for source checks and 2,638 MiB for
unit/D1 work. These peaks are not additive physical-memory measurements.
Browsers now wait for source checks and unit/D1 verification to release their
resources. Their existing work remains required within the 900-second native
gate, and browser execution has its 300-second limit.

The same tree, `83cee0ee`, passes the complete canonical Linux browser suite in
208.228 seconds in isolated diagnostic run `42340411992`: all 151 executions and
the same 15 exclusions. This supports removing competing heavy work; the
required gate must still establish both elapsed budgets with the new schedule.

The complete local functional replay on macOS passes all 151 executions and the
same 15 exclusions in 96.717 seconds through the actual 300-second launcher
deadline, including report accounting and cleanup. This isolated run does not
establish canonical Linux pixels or elapsed time under concurrent CI work.
Functional mode accepts the native runner's read-only `--update-snapshots=none`;
actual snapshot-update modes remain rejected.

Use Actions job creation/start/completion timestamps to measure queue and setup
time separately. Compare complete successful workflows at the same coverage; do
not count cancelled or filtered runs as speed improvements. Desired future
service targets are p95 queue under two minutes and p95 PR completion under 15
minutes. These are service targets, not a claim established by one successful
run.

## Capacity and further reductions

The historical baseline used one `keel-ci` runner to serialize verification.
Adding YAML jobs alone did not add capacity. That host also served other
workloads; measure peak CPU, memory, I/O and queue pressure before adding
runners or increasing worker counts. Keep the credential-bearing deployment
account separate.

Run the small release gates before admitting expensive native verification on
this single runner. PR native verification waits for its secret scan; post-merge
native verification waits for both the full-history secret scan and the pinned
Tugling project contract. Preview still depends on all three gates. This
prevents a completed native run from waiting behind another long native job
merely to finish its small release checks. It does not eliminate queueing before
verification or add capacity for simultaneous native runs.

The need was observed in merged run `35771028409`: native verification passed at
19:14:10 UTC, but a Dependabot native job occupied the runner from 19:14:45 to
19:27:47. The contract and secret scan completed only at 19:28:14 and 19:28:27,
so preview finished at 19:30:01. Native execution itself took 698.799 seconds
(11m39s), versus 1,337.720 seconds before this optimization round. Its browser
flow took 425.105 seconds and unit/D1 flow 511.484 seconds; 1,159 unit tests and
288 browser cases passed, with 44 unchanged browser exclusions and no flakes.
The 28m52s end-to-end workflow includes that queue gap and must not be
represented as an 11m39s delivery.

Prioritize the real D1 cost fixtures and browser tests using measured receipt
and native-report timings. Preserve the full-day provider scenarios and real D1
cost assertions. Browser tests that share mutable D1 state remain serial.
API-mocked cases reject unexpected application API calls and own their browser
contexts and fixtures. Stateful partitions use independent D1 directories,
servers, ports and cleanup; each partition remains serial internally.

## Bounded execution plan

The verification map admits an exclusive preflight before any heavy flow. The
existing integrity flow first executes the strict workload and migration files
with one Vitest worker, then runs native Python accounting. The main unit flow
executes the complementary cases. Both reports must account for the entire
reviewed Vitest inventory exactly once. Missing, stale, substituted or
overlapping preflight evidence fails verification.

Source checks, the PDF image build and workspace build now wait for that gate,
along with the flows that already depended on integrity. After preflight, at
most three native flows run concurrently. Admission follows the reviewed map's
first-ready order. The main unit flow has priority over the independent PDF
image build and migration flow, so neither delays its admission. Unit work may
overlap source checks. Browsers wait for both flows to complete, avoiding three
competing heavy phases. PDF isolation waits for source checks, so its scanner
cannot overlap the compiler flow; it may overlap browsers after the unit flow
completes. Source checks still must pass in the same complete receipt.
Configured scanner and compiler limits do not establish observed memory use or
available host capacity. The 900-second active budget and current per-case
deadlines apply. Native main units and standalone execution use three workers
after the two-worker trial below failed the complete budget.

Draft PR #340 tried admitting the workspace build before the main unit suite in
[run 41803819700](https://github.com/cyyapye/keel-fi/actions/runs/41803819700).
All 11 flows passed. Compared with the preceding run, the browser suite started
55.640 seconds earlier but took 39.265 seconds longer to execute. The complete
gate fell from 828.915 to 812.540 seconds and missed the 750-second trial
cutoff. The map restores the previous order.

The native source flow uses `make lint-typecheck` to run the native TypeScript
compiler on the original project files. ESLint applies the JavaScript, React and
shared control checks. Type-aware Oxlint checks the same selected files. A
missing file, warning or diagnostic fails verification. The flow retains every
active root, workspace and catalogue context, their lint files and rules, and
the zero-warning limit. Standalone `make lint` and `make typecheck` remain
available. The historical [carry proposal](../../e2e/carry-proposal/README.md)
has opt-in replay checks. Its compiler context and dummy fixture are retired
from ordinary CI now that the shipped feature has domain, API, D1 and browser
coverage. The public-data scan and formatting checks still include the archive.
The combined command validates canonical context discovery, configuration
syntax, CLI options, complete roots and supported source types. Missing contexts
and unsupported compiler modes fail rather than silently reducing coverage.
Alternative parsers and processors are refused because transformed input can
hide diagnostics from the original source. It creates no persistent cache or
receipt.

Compiler contexts now define disjoint directory partitions. Each keeps the
repository's ESLint configuration and root working directory. Ancestors exclude
only literal descendant context directories, so root JavaScript, new files and
workspace files retain an owner. Duplicate or foreign paths fail. Empty or
ignored partitions still fail the complete-context check. Every program keeps
the existing full-root, compiler-option, parser and processor validations.

Compiler discovery reads every configuration with the TypeScript API. After
linting, a fresh native snapshot must match the discovered options and roots.
Each linted TypeScript file must belong to its expected project. The pinned CLI
then checks each selected project with no emit, including ignored roots. A
separate typed lint run must report the full selected file count. All processes
finish before a success result is returned.

Five alternating private macOS pairs preserved the exact nine-context, 613-file
result with zero diagnostics or lint findings. Median child CPU fell from 70.6
seconds to 60.9 seconds, with ranges 67.7–73.7 and 59.3–64.4 seconds. These
unprofiled prototype measurements justify a Linux trial; they do not establish
hosted deadline compliance. That trial kept the 600-second source, 900-second
native and 300-second browser gates unchanged.

Its regression fixtures reuse loaded modules in an owned child while each
operation creates new compiler and lint state. The strict CLI is checked
separately. The existing per-fixture timeout and aggregate output bound still
apply, including rejection of a result received after its deadline. Same-path
source/configuration changes verify that batching cannot accept a stale compiler
result. The child closes between logical cases and before CLI smokes.

Normal run `41600540573` spent 269.761 seconds in source checks and admitted
wide phases at offset 351.88. It failed a browser case that passed on retry at
893.586 active seconds, before the 900-second boundary. Remaining unit and
browser work was interrupted. A private five-pair macOS prototype comparison
found less compiler CPU work, no elapsed improvement and higher reported child
peak RSS. That experiment justifies testing reuse on Linux; it does not
establish whole-run headroom.

The next ordinary attempt, `41612724486`, spent 222.061 seconds in source checks
but failed a different retry-success case at 843.066 active seconds. Main unit
work and the final browser lane remained incomplete. Removing source-check
serialization is an experiment alongside work reductions, not a forecast. The
bounded resource summary now distinguishes weighted host execution, steal,
iowait and idle from the existing raw tick samples. Its legacy busy peak
includes steal. These are host-wide observations; flow CPU remains a sampled
lower bound.

The same samples also expose host logical CPU count, total memory and total swap
from their existing buffers. Per-flow resident memory is a peak of sums of
observed process RSS. Shared pages can be counted more than once, and containers
outside the owned process tree are excluded. This is not aggregate physical
memory or an effective CPU quota. Sampling frequency, target paths and read
bounds remain unchanged. One page-size query per sampler converts resident pages
to bytes without assuming a host page size.

Run `41627807001` passes all eleven flows, 1,648 unit cases, 426 browser cases
with 32 existing exclusions and 49 Python cases at 861.783 active seconds. Its
38.217-second margin is insufficient practical headroom. Browser work is
critical at 605.639 seconds; main units take 693.996 seconds and source checks
408.303 seconds. Host samples show memory and I/O pressure, but do not attribute
that pressure to a particular flow.

The native-main-only two-worker trial, run `41635613228`, fails the global
budget at 903.027 active seconds. All browser cases and 49 Python cases pass,
but main unit work is interrupted after 797.248 seconds and the complete unit
union is not established. Source checks take 372.072 seconds and browser work
578.553 seconds. These are different attempts, not an isolated causal
comparison. Restore three native main workers and retain the proven duplicate
browser-read removal. The exclusive one-worker preflight, native-flow and
browser ceilings, complete inventory, assertions and all deadlines remain.

Run `41641925007` fails within budget at 835.421 seconds when the exposure
continuity migration case exceeds its unchanged five-second deadline. The other
1,647 unit cases and all 49 Python cases pass; browser work is interrupted. The
next partition moves the complete 28-case exposure file into the existing
one-worker preflight. All its cases use in-process SQLite and repositories. The
cold migration body, frontier and deadline remain. Preflight now accounts for 84
unit cases and main for 1,564, with the same complete 1,648-case union. The
gate's 120-second budget remains and needs actual Linux acceptance.

Three ordinary SQLite fixture helpers also reuse the existing content-keyed
snapshot helper. Five alternating local pairs pass all 590 selected case
executions. Median wall time falls from 6.510 to 1.267 seconds and reported
child CPU from 13.389 to 3.730 seconds; largest reported child peak RSS
increases slightly and is not aggregate memory. These are Darwin component
measurements, not a full Linux result. Explicit migration frontiers and all 59
cases, 235 assertions, adapters, ordered inputs and per-case business SQL
remain.

Four further ordinary setup prefixes reuse that same helper. Five local pairs
preserve all 280 executions in the selected five-file subset, including the
unchanged one-use API fixture. Median wall time is 2.048 to 1.498 seconds and
reported child CPU is 6.445 to 4.020 seconds. Exact state, foreign keys,
rollback and clone cleanup remain; this establishes no full-run speedup.

The PDF-priority trial in run `41658444196` fails the global budget at 900.513
seconds. All 1,648 unit cases and 49 Python cases pass, but browser work is
interrupted after 383 successful pass lines. Source checks take 292.011 seconds
and main units 609.437 seconds; browsers start at 383.035 seconds. These
different attempts do not isolate a causal speedup. Reject that map order and
restore the source-before-PDF dependency and prior browser priority. Retain the
ordinary fixture improvements. All 11 flows, deadlines, case coverage and
concurrency ceilings remain required.

The restored policy in run `41663108413` also fails the global budget, at
901.127 seconds. All 1,648 unit cases and 49 Python cases pass; browsers stop
after 413 successful pass lines, including 23 of the final 36-case tail. This is
not a complete passing receipt or a fast-run result.

The manual visual fixture separates route registration from opening the creation
editor. Six existing-holding or inventory journeys avoid the unused creation
visit. The complete private paired file retains all 32 identities and observed
states, 24 mutations and 16 reloads. It records 12 fewer document navigations,
12 fewer Holdings projection GETs and 24 fewer options GETs. These are counted
requests, including canceled reads, rather than elapsed savings. The
stale-identity and single-company Fund preludes remain: removing the Fund
prelude let a draft-key collision pass. Seven paired fault families retain their
rejection boundaries. Named screenshots use separate private Darwin references;
all 22 Linux PNGs remain unchanged. Extra diagnostic captures initially match 29
of 32 pairs; six bounded settled follow-up pairs match. This component proof
does not establish complete Linux fit or useful headroom.

Run `41670925141` fails within budget at 811.453 seconds. All 1,648 units, 49
Python cases and the 32 manual visual identities pass; the latter have zero
retries and match the exact published tree. A purchase-history case misses its
unchanged five-second Edit valuation assertion, then passes on retry. Native
accounting rejects that flaky result and cancels the other browser roots. The
364 successful browser pass lines do not form a complete receipt.

Purchase visuals previously mocked financial mutations while an accepted
valuation also waited for live Alpha data from unrelated test-database state.
The fixture now uses the existing fail-closed API guard and explicit background
responses. The Alpha initializer and three contexts move unchanged from the
holding-detail spec into a shared browser fixture. Small background response
initializers reuse existing synthetic values. All original callback bodies,
financial routes, assertions, project settings and deadlines remain.

A controlled HTTP pair passes 30 purchase and two holding-detail cases on each
side. Browser Alpha calls remain 34; owned Alpha HTTP visits fall from 26 to
zero and all owned backend visits from 34 to zero. One candidate holding-detail
case makes one additional already-mocked review GET with the same body and no
backend visit. Request-count parity is not universal. Mock valuation
fulfillments remain 16 per side; only 14 responses are browser-observed after an
original immediate reload, so receipt delivery is not inferred from fixture
acceptance. Subsequent projection and history readback remain separate proof.

An eight-second Alpha response reproduces the old five-second failure in both
projects; isolated cases pass. Failed valuation, stale projection, empty history
and absent exposure controls still reject. All 32 settled states and final
camera pairs match; original crop assertions and Linux PNGs remain unchanged.
These are private Darwin and controlled HTTP results, not real-D1 parity,
complete Linux acceptance or elapsed savings. Production still awaits Alpha;
this test change does not fix or certify that latency behavior, and the exact CI
failure cause remains unproven without its unavailable trace.

The standalone provider-document boundary runs real Chromium through the
production tsx entrypoint, scanner and reader after image provisioning and
integrity. It retains the former browser wrapper's 50-second child timeout, 128
KiB output bound and exact counts/name/page assertions. Both the UI suite and
the remaining PDF isolation probes depend on this boundary. This prevents a
fifth browser worker and concurrent PDF callers while allowing CPU-light kernel
watchdogs to overlap UI work. The full PDF suite remains mandatory for success.
The UI suite also waits for the sealed fixture and build. Formatting and linting
exclude ignored runtime/fixture/cache directories; repository sources and tests
remain in scope.

The declared prerequisites are:

```mermaid
flowchart LR
  integrity[Strict workloads and integrity] --> source[Source checks]
  integrity --> build[Build and entry budget]
  integrity --> pdfBuild[PDF security-image build]
  integrity --> compose[Compose validation]
  integrity --> migrations[Migrations and seed]
  integrity --> provider[Real provider document boundary]
  pdfBuild --> provider
  provider --> pdf[PDF isolation]
  integrity --> unit[Unit and D1 tests]
  source --> pdf
  migrations --> browserFixture[Browser fixture]
  build --> browser[Browser suite]
  provider --> browser
  browserFixture --> browser
```

Only three ready flows execute at once; an arrow means the prerequisite must
finish successfully. Source checks use at most two Make jobs, and PDF proof uses
one independently limited container per daemon across processes. Kernel
ownership serializes the scanner/reader and adversarial sequences through
confirmed cleanup; all original probes remain required. The fixture uses a slot
released by an earlier flow and can overlap remaining source/PDF work. No UI
browser consumer starts before its fixture, real provider document boundary and
build succeed. All PDF isolation probes must pass before the gate succeeds.

The populated migration fixture hashes every selected row beside real D1 and
returns each table's row count and SHA-256 digest. This avoids transporting
large preservation results through the Node binding proxy. The host compares all
table digests with the independent OLD-schema snapshot. SQL, schema and
foreign-key checks, immutable probes and actual migration billing counters
remain required. PR340 run `41518998047` rejected serial source checks at the
unchanged 600-second flow deadline. Source goals retain their prior two-job
limit. That failed attempt also exceeded the historical 24-capture case's
unchanged 120-second deadline; the revised driver requires a fresh complete
native receipt.

The historical comparison prepares one closed real-D1 OLD-schema seed inside its
timed case. Both branches receive fresh verified copies. The seal binds the
exact bootstrap SQL, runtime configuration, lockfile and pristine platform
schema. Existing 64 MiB and 32-file bounds remain. Complete preservation still
precedes measurement on each copy. This removes a duplicate unmeasured bootstrap
without moving setup outside the unchanged 120-second deadline. Run
`41522276828` retained one failure at that deadline before this seed trial; all
other 1,645 unit cases and the complete browser inventory passed. A fresh
complete native receipt must establish this candidate's Linux fit.

Standalone and native main-unit execution use three workers. Preflight uses one.
Priority alone did not isolate the strict CPU workloads: run `41587011543` timed
out both the runtime graph and capacity day before browser startup while
source/migration work was active. The explicit gate supersedes priority-only
admission for those two files. Cash-account, purchase-route and provider-usage
files also run in the one-worker preflight. The purchase-route case previously
exceeded its unchanged five-second deadline during browser overlap in run
`41383958842`. Its authentication, validation, accepted-write, valuation,
history and fixture work remain inside that same test and deadline. The two D1
cost files remain in main, which can run alongside source checks and browsers.
Main unit files retain their measured cost priorities. Run `42772244012`,
attempt 2, exposed a 104.9-second cash-history fixture: it started at offset
483.12 of main Vitest and finished at 588.04, while every other file finished by
535.98. Early admission then exceeded the unchanged 120-second case deadline in
run `42777326654`. Its setup now executes the same production bank-refresh and
holding-import operations beside D1, following the existing rename fixture
pattern. The host still meters every original history read and checks its query
plans. All 100 bank accounts, 120 brokerage positions, historical growth,
foreign-household checks, assertions and deadlines remain. A managed Linux
replay completed the file in 11.1 seconds (case body 5.7 seconds), with exactly
the original counters: bank reads 3,206/6,406 and brokerage reads 11/20, zero
writes, and three/two read-model round trips respectively. This focused replay
supplies a 12-second scheduling hint, not a whole-gate headroom claim.

Cost fixtures without a timing hint receive early admission for both
`-cost.test.ts` and `-d1-cost.test.ts` names. These priorities retain every
discovered specification and worker count. The failed complete run also started
main units at offset 113.423 after the image build, despite units having only
the completed integrity gate as a prerequisite. Admitting units before those
independent flows removes that avoidable wait; a new full Linux receipt must
establish the resulting gate duration.

The automatic-review day/history case has early main-phase priority after run
`40443347834` exceeded its unchanged 90-second deadline during browser overlap.
That run's host CPU pressure (`some avg10`) had a 65.6% median. Those admission
changes retained its 120-item histories, request envelope, D1 assertions, worker
pool and timeout. The two-worker native trial was rejected above. A complete
Linux run remains the acceptance check. The reviewed-rename cost fixture runs
its synthetic import and 240 company-review operations inside its existing
workerd fixture to avoid repeated Node-to-D1 bridge calls. It uses the same
repository methods, accepted decisions and link records. The test still meters
every positive, history, empty and unrelated-household read against real D1,
with the same 120-position scale, row budgets and query-plan assertions.

The full local browser gate runs ten lanes on four worker slots. Development
hands off to provider mocks, followed by isolated Chrome restarts. Production
profile A waits for development and the first mock lane. Profile B can run
alongside A and hands off to Sources. Distributions wait for profile B, Sources
and development. Legal checks follow the catalogue. At most three APIs run
together, each with its own synthetic database. Mocked browsers cannot use a
live API. Both platforms check the populated dashboard link against a position
saved within the same manual holding case. The separate dashboard suite can
exercise empty holdings without relying on a write in another file.

A November 8 Linux x64 canonical replay accounted for all 178 cases: 163 passed,
15 existing exclusions, zero unexpected or flaky results. Its merged browser
span was 276.477 seconds and the enclosing 300-second command passed. Across 140
two-second host samples, available memory stayed above 4,033 MiB of 11,676 MiB.
This standalone browser trial is separate from the complete exact-revision CI
gate and is not an isolated causal comparison.

The checked-in case inventory defines the required executions and explicit
exclusions on each platform. Each retired case and its remaining coverage are
recorded in [test performance coverage](test-performance-coverage.md).

The manual-holding visual tests and UI catalogue use the fail-closed API-mocked
fixture on separate production preview servers. API mocking belongs to each
test's fixture, independently of its lane's server. The fixture blocks service
workers and rejects unhandled API reads and writes. Each stateful partition
receives a separate copy of the verified, closed synthetic seed and owns
distinct API/web ports. The legal-entity suite uses the built frontend and
bundles the actual collection search module for its browser timing check. The
development stateful lane owns the recovery, navigation and Watch development
behavior. Its provider cases use controlled browser profiles or provider pages,
and the reconnect interstitial still reaches the local API. Missing production
JS or CSS fails startup. Each retained visual comparison uses its existing
platform reference. Each lane owns its dependency cache and output. Development
readiness validates the initial module graph; stateful readiness also checks the
actual holdings projection through the web proxy. A simpler health endpoint
cannot hide a cold first read.

The migration flow runs every migration and the base synthetic seed, then copies
its closed D1 tree into a dedicated allowlisted browser path before applying
default-scenario additions and checking all canonical invariants. It verifies
the browser binding/readback and seals both source inputs and complete fixture
contents. The required browser command only accepts that seal, clones three
profiles and consumes the seed; it never falls back to a reset on the browser
critical path. The standalone `pilot_native.py playwright` command retains its
reset-and-verify behavior and uses a separate seed path. All commands share the
Playwright lease while touching browser runtime/report paths.

Stateful Wrangler instances use OS-assigned inspector ports so debugger
listeners cannot collide even though application ports are distinct.

The image build is an explicit required flow, with its failure, timing and
cancellation included in the exact-revision receipt and 900-second budget. Daily
`SECURITY_REFRESH_DATE` package refresh, freshclam signature refresh,
rootless-engine validation, immutable digests, atomic configuration writes and
the clean-scanner preflight remain unchanged. No consumer uses partially built
images. Native and manual pilot workflows do not build the images a second time
outside the dependency graph.

## Test layers and coverage preservation

Policy permutations belong in unit or integration tests that call production
code. Browser tests own browser behavior; real PDF tests own the executable and
kernel boundary. `.tugling/test-layering.json` maps the migration from
`1ee7afcc` to exact replacement and retained boundary case identities. Its
native test rejects a missing or excluded replacement or browser boundary. The
complete case inventory still rejects filtering, omissions, retries and flaky
success.

The migration retains all prior unit/D1 cases and all visual baselines. It moves
agreement scan/cache/recheck/budget permutations to the production capture core;
renewal diagnostics to the real event observer with synthetic Request/Response
boundaries; and expiry rules to the same storage reader and decision function
used by the worker. Provider DOM tests use registered synthetic PDF text, while
the production `tsx` capture still uses real Chromium, scanning and extraction.
Production factories retain their real scanner/reader defaults.

Other moved matrices cover investment-link identity, ambiguity and survivor
selection; timezone/DST formatting using real Node Intl; Google SDK outcomes;
120/1,000-item search; ownership percentages; and agreement page bounds. Shared
synthetic domain constructors keep the old and replacement inputs aligned.
Browser tests retain form binding, unsaved choices, rejected drafts, reload,
history, local timezone display, SDK callback wiring and search DOM/read limits.
The 1,000-item browser search keeps its real-browser p95 limit of 50 ms.

`.tugling/test-layering-proof.json` records paired negative controls. Six
document defects, four renewal defects and three investment-link defects were
rejected by both the original browser tests and their replacements. An
additional HTTP-classification defect was caught only by the replacement: the
old browser fixture's sign-in fallback masked it. These controls demonstrate
retained fault detection for the changed rules; they are not a universal
equivalence proof. Exact-revision complete native verification remains the
release requirement.

The remaining browser files were reviewed by boundary:

| Boundary                       | Retained checks                                                                                                                                                                               |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Navigation and loading         | Entry-script failure, deferred modules, router/history, keyboard focus, lazy rendering and script/style loss.                                                                                 |
| Holdings and collection search | Responsive grouping, hidden cash, progressive rendering, highlights, 1,000-item DOM limits, browser performance and one projection read.                                                      |
| Review and legal entities      | Distinct visual states, form bindings, manual decisions, independent saves, rejected drafts, exact reload/readback, downloads and SDK script integration.                                     |
| Planning, goals and cash flow  | UI-triggered refreshes, linked goal navigation, confirmation boundaries, save/readback and responsive summaries. Public/private/cash refresh scenarios retain their separate component paths. |
| Portfolio Watch                | Async loading/error/recovery, source disclosure, review actions, history, evidence navigation and distinct visual states.                                                                     |
| Provider agents                | Delayed DOM readiness, count reconciliation, drawers, exact source association, URL routing, popup ownership, real process shutdown, persisted profiles and cold restarts.                    |
| Reconnect and sessions         | Actual access/tunnel/viewer behavior, token rotation across process restarts, the simulated full day, request admission and browser storage serialization.                                    |

The mandatory PDF suite retains real clean and complex PDF extraction, malware
and archive/stream limits, filesystem/network/process isolation, unsafe-kernel
handshake rejection, killed-caller cleanup, orphan reaping and absence of
retained containers. Mocking these would weaken validation. Runtime
timer/network inventory changes only the owning function name for the unchanged
document fetch; its call digest, schedules and admission limits remain
unchanged. The reader watchdog tightening described below is the sole deadline
change.

For performance comparison, use the complete successful PR323 merged run
`39872116335` at `1ee7afcc`: 661.445 seconds active, including 376.629 seconds
for browser workflows and 247.068 seconds for PDF isolation. It passed 1,282
Linux unit/D1 cases and 351 executable browser cases with 45 reviewed browser
exclusions. Compare new complete receipts on the same runner against this
baseline, using the migration map to account for changed layer membership;
focused local timings are not a full-CI benchmark.

The September 23 UTC cold refresh in run `35800328085` took 120 seconds before
the native gate: approximately 56 seconds for the reader/base and 63 seconds for
the scanner, with a cached probe. Using the measured flow durations and
three-slot schedule, moving that build into the graph projects approximately 92
seconds (11%) saved on this cold path. Warm builds around 25 seconds offer about
3% savings. This is a scheduling projection, not a measured cold run of the new
graph; source/build contention can change the result. Preserve daily security
freshness rather than skipping refreshes to meet the budget.

CI uses `make bootstrap-ci` for the toolchain, locked dependencies and Chromium.
The required migration flow owns the default database reset and readback. The
developer `make bootstrap` still seeds a ready-to-use local database. Removing
the duplicate CI reset does not remove the migration or seed verification.

New or unclassified specs fail partition validation. Each report must match its
assigned cases and the merged results must match the complete reviewed
inventory. The 300-second deadline covers the full browser span including
teardown. Suite leases reject duplicate writers. Cancellation cleans up process
groups before removing the isolated database profiles. On a shared host each
delayed lane waits for its predecessors to pass verification and release their
process groups and ports. Hosted jobs enforce the same four-worker cap per
machine and verify the exact project partition before accepting the combined
results.

The initial OVH capacity inspection found six CPUs, 11.4 GiB RAM, approximately
9.3 GiB available memory and low CPU/I/O pressure. This is a starting snapshot,
not peak-load proof. Measure pressure during complete concurrent runs before
raising either concurrency limit. One native runner job still owns all work; no
additional persistent runner or deployment credential access is introduced.

Failure, timeout, cancellation, missing cases, duplicate cases and flaky retry
success remain failures. The scheduler stops admitting dependent work after a
failure and cleans up only process groups it owns. Exact project, map, helper,
environment, run and attempt binding remains mandatory for receipt consumers.

Validation includes real scheduler dependency/overlap and cleanup holdouts,
browser partition and unexpected-API rejection checks, same-suite lock
contention across processes, swapped-lane/worker-count rejection and
missing/duplicate lane report rejection. The browser guard is exercised through
real Chromium: a known synthetic GET succeeds, while an unknown GET and an
unexpected POST to a read-only fixture fail. Delivery requires a complete
successful exact-revision PR gate, merged-revision gate and protected preview
smokes. A faster filtered or failed run is not a performance result.

## Test layers

Use unit tests for pure scheduling and decision rules, fast SQLite integration
for SQL-backed behavior, and real D1 for billing counters, index maintenance,
migration compatibility and scale holdouts. SQLite changed-row counts cannot
stand in for D1 billed writes. Keep browser coverage for actual user workflows
and Worker runtime boundaries, without repeating every decision permutation.

Provider document browser cases retain real DOM, popups, source association,
downloads and page restoration. Scan/cache/backfill policy matrices execute
against the production capture core with explicit scan/extraction boundaries.
The standalone production tsx integration retains real Chromium, scanning and
extraction; the dedicated PDF suite retains every adversarial scanner and
isolation probe.

The provider full-day gate runs all five scenarios through the production
client, web proxy, API, authentication and repositories using in-memory SQLite.
It records every SQL operation, binding, result and atomic batch, then replays
the complete trace inside workerd. Every D1 result must match. The original
HTTP, Worker invocation, round-trip and actual D1 billing ceilings still apply;
no averages, sampled requests or shorter virtual days replace them. The replay
fixture rejects unsupported metadata-dependent behavior rather than supplying
fake D1 billing metadata. The cash-request fixture may consume mutation
`meta.changes` only: each consumed value is recorded and independently compared
with real D1 during replay, including trigger effects. Reads of billing metadata
or metadata reflection fail closed. Required browser tests continue to cover
Worker HTTP behavior.

Session setup and browser reconnect checks use the same complete-trace proof.
Each test retains its shared application and trace state across scenarios. Each
measurement checkpoint replays the accumulated trace into a fresh D1 database,
excluding prior setup and scenarios from that checkpoint's billed region. This
preserves state transitions without applying a write twice to one replay target.
Every scenario still checks its full request count and actual D1 billing.

The collection read-budget fixture meters both production capture passes beside
D1 and returns their actual counters, query diagnostics and continuity count for
the original assertions. Only the remaining proposal, Watch, connection and
unrelated-household setup is unmeasured. All eight read, discovery, race and
history cases retain their original request paths, ceilings and watchdogs.

`scripts/sql-replay.test.ts` checks result divergence, missing operations,
missing metadata, transaction rollback, setup exclusion and real index-write
billing. A negative-control experiment restoring one-minute heartbeat writes
rejected 8,637 billed writes against the unchanged 2,000-write ceiling. The
fixed idle day reads 77,165 rows and writes 1,725, matching the previous harness
exactly. All five scenarios retained their previous measured billing totals.

On the same local macOS checkout, the old idle case took 33.6 seconds and replay
took 13.3 seconds. The complete five-scenario replay suite took 57.4 seconds.
These local measurements do not establish OVH timings or the 15-minute target.
Use the native timing receipt and Vitest artifact for the eventual OVH
comparison.

The private-continuity D1 holdout runs its unmeasured synthetic setup inside the
same workerd database: initial legacy holdings, three complete same-date history
imports and an unrelated household. This avoids repeated cross-process setup
transport while retaining the production import repositories, all 120 items and
real database constraints. The measured import, reconciliation, retry, read and
query-plan assertions still use actual D1 metadata. Its 90-second watchdog and
all billing ceilings remain unchanged.

The same boundary applies to holdings, Portfolio Watch, automatic-investment,
participation, company-identity and investment-event fixtures: only unmeasured
setup moves beside D1. Production repositories, real review transitions,
append-only history, unrelated households and database constraints remain.
Measured client/API requests still run through their original path.

The purchase-history holdout runs all 960 production accepts beside D1,
resetting the real meter for each operation. It returns all 960 billing records
and all eight history-read records for the unchanged per-operation assertions.
Ordered position/version accounting and a 960-receipt database readback reject
partial execution; household isolation and query-plan checks remain on the host.
No write transactions are combined and no billing values are synthesized.

The source-capture write-budget holdout also executes beside D1, with its meter
covering every setup, capture and automatic-review operation. It retains all 120
investments, 24 captured documents, 96 exceptions and the combined 8,000-write
ceiling. The source/capture/review measurement boundaries remain unchanged; only
the host transport is removed.

The 120-position baseline holdout retains one actual review transition and
directly seeds the other 118 historical reviews using schema-validated states
and normal database triggers. All history, unrelated-household, retained
exception, query-plan and read/write ceilings remain. Review workflow and
stale-evidence behavior remain covered by their dedicated integration tests.

## Failure and recovery

Preview release run `41014840234` failed twice on the unchanged 90-match private
provider continuity migration fixture's five-second deadline. The storage-only
protected check had already passed; neither attempt reached D1 export,
migrations or deployment. Both bounded failure bundles were preserved.

That fresh in-memory fixture now reuses prepared statements, following the cash
fixture's existing pattern. All SQL executions, bound values, constraints and
read-model round trips remain. It still seeds 180 positions across three
providers, executes the actual migration twice, checks 90 exact continuities and
180 retained snapshots, and runs foreign-key/integrity checks. Cached reads must
observe the real schema change; the existing before/after assertions prove that
behavior. No test identity, timeout, retry, exclusion, worker count or complete
gate budget changes. A focused macOS run measured 360.681 ms before and 296.190
ms after; all 28 exposure tests pass. These are local measurements, not a Linux
headroom or complete-CI speedup claim. Exact-revision Linux verification remains
required before release.

PR run `39363608558` exhausted the unchanged 900-second gate with unit and
browser work incomplete. Unit work started at 138.7 seconds after waiting for
PDF images; PDF isolation waited for a slot until 195.2 seconds and finished at
464.2 seconds, although the build and browser fixture were ready by 269.3
seconds. That attempt led to removing the unit image dependency and prioritizing
ready PDF isolation within the existing three-flow cap. The later test-layering
and independent-build work below supersedes that admission order: real provider
document verification precedes UI and remaining PDF probes. The current map
preserves all required boundaries under the 900-second gate budget.

These observed admission delays are not guaranteed wall-time savings: moving
work changes contention on the shared host. A complete exact-revision Linux
receipt must finish within the 900-second budget. Record active duration,
remaining headroom, all flow timings, native case accounting and resource
pressure. One successful run establishes that attempt, not a recurrence
guarantee; robustness needs matched coverage under representative host load and
the daily image security refresh. Preserve earlier failed attempts when
comparing results.

PR run `37951901830` exposed contention across independent native and browser
fixtures: one attempt timed out an unchanged cash cost case at 60 seconds; the
next timed out an unchanged cash integration case at five seconds and a browser
waiting for its initial portfolio read at 30 seconds. Host samples around the
second failures averaged 90.1% CPU busy with CPU pressure reaching 66.19%.
Reducing Vitest to two workers removed those failures in run `37960063713`: all
328 browser cases passed, but the complete gate exhausted its 900-second budget
with unit work still unfinished. Admit the unit flow immediately after its real
integrity and image prerequisites, before migration and browser preparation, and
start the costly native fixtures earlier. The later two-worker schedule retains
this early admission and the measured priorities. Keep all cases, assertions,
watchdogs and retries unchanged. Those failed trials also kept the 900-second
complete-gate budget. They diagnose scheduling and contention but do not prove
the revised schedule's readiness or performance. Only a complete exact-revision
receipt can establish that.

Run `37963326704` completed 1,259 unit cases but timed out the remaining rename
scale fixture at 300 seconds. It started late, during browser execution; host
samples during it averaged 90.3% CPU busy with pressure reaching 73.74%. That
fixture lacked a scheduling hint despite its completed 200-second execution in
run `37951901830`. Include that observed duration in the existing longest-first
sequencer so the fixture starts in the early native pool. Its 120-position
scale, historical and foreign-household cases, D1 limits and watchdog remain
unchanged.

Run `37965665802` completed the rename fixture in 246.8 seconds after scheduling
it early. Its remaining unit failure was a five-second runtime-inventory
watchdog during browser overlap; nearby samples averaged 94.4% CPU busy. Restore
two unit workers while retaining early admission and the measured priorities.
The prior two-worker budget failure started native work 153.8 seconds later and
had not yet included the rename timing hint. Full unchanged membership and a
complete successful receipt remain the acceptance criteria for this schedule.

Native CI uses loopback web ports 31031–31036 and API ports 32033, 32035 and
32036, outside local development ranges and the usual Linux ephemeral range
(32768-60999). A preflight checks port availability and the live kernel range
before expensive verification. This avoids automatic outbound-port allocation
colliding with browser startup after the unit suite; it does not reserve ports
against unrelated explicit listeners. The browser server still fails closed on a
later conflict and never reuses another server. Keep one native job per
dedicated runner and do not kill an unknown port owner.

Receipt consumers require the producer's success, the exact artifact name from
the current run, and matching project/config/map/helper/environment/run/attempt
identities. Missing, failed, partial, expired or stale evidence fails closed.
Rerun the entire workflow: rerunning only a consumer in a new attempt correctly
rejects evidence from the previous attempt. Receipt artifacts expire after seven
days; learning ledgers and provider data are never uploaded.

Receipt jobs skip cancelled workflows so obsolete runs release their concurrency
slot instead of waiting for the shared runner. A failed native producer still
runs the receipt jobs, which reject its unsuccessful result before downloading.

The manual candidate workflow retains the synthetic polling-regression rejection
experiment. Post-merge native verification, secret scanning, pinned released
adapter validation, protected backup/migration/deployment and smoke checks
remain required before claiming preview delivery.

## September 22 optimization experiment

The next measured round targets the complete native gate, using merged run
`35690710837` (1,337.720 seconds) as its baseline. Browser elapsed time was
959.120 seconds; unit/D1 elapsed time was 1,056.354 seconds. Both branches must
improve because their completion times differ by only 55 seconds.

The experiment preserves every reviewed case, desktop/mobile variant, real D1
billing assertion, migration boundary, failure outcome, and exact-revision
receipt. It changes only test transport, unmeasured fixture initialization and
scheduling. Each accepted optimization must pass focused integrity tests and the
complete OVH gate; timing from a failed or filtered run is diagnostic only.

Execution slices:

1. Profile provider initialization, scenario execution and D1 replay separately.
   Batch only consecutive standalone SELECTs during synthetic replay, keeping
   all results and actual rows-read/write metadata. Preserve original production
   round-trip accounting independently of replay transport calls. Never combine
   writes, existing transactions or setup/measurement boundaries.
2. Move repeated unmeasured D1 initialization and scale-fixture setup beside the
   database, keeping a fresh database per test and all measured operations.
3. Run three independently seeded stateful browser partitions and separate
   production/development mocked partitions with distinct ports, runtime state,
   diagnostics and owned cleanup. Compare their complete union with the
   unchanged reviewed browser inventory.
4. Run read-only source goals with at most two Make jobs. Permit three native
   flows so PDF isolation can overlap migration verification. Build and consumer
   prerequisites remain explicit; runtime and migration outputs are not shared.
5. Keep scanner/reader and kernel-probe sequences independent, but serialize
   actual containers through one cross-process daemon owner with unchanged
   limits. Prove caller death and racing real readers without retries. Wait for
   both branches and confirmed cleanup before checking for leftovers.
6. Start the historically expensive Vitest files first, preserving discovered
   specifications and test order within each file. This avoids a large final
   fixture leaving the other workers idle.
7. Inspect the resulting critical path and host resource pressure. Pursue
   another candidate when its credible complete-gate improvement exceeds 5%;
   validate promising scheduling choices with a complete same-host comparison.

The stopping report must distinguish measured savings, rejected experiments, and
untested architectural opportunities. A finite benchmark cannot prove that no
possible future optimization exceeds 5%. No additional runner, larger host,
removed assertion, relaxed watchdog or increased retry count is assumed.

The native job owns one read-only resource observer during verification. It
retains the five-second cadence, at most 361 samples and the independent
30-minute deadline. Host CPU, memory, swap and pressure fields retain their
existing meanings. The job stops and reaps the observer on success or failure;
observer errors do not trigger retries or application requests. It performs no
network, D1 or object-storage work. Diagnostics share the existing seven-day
artifact retention and contain no process arguments, credentials or portfolio
data.

`flow_resources` adds CPU and main-thread run-queue delay deltas for each mapped
native flow. Ownership requires the observer's original parent PID/start time, a
descendant of the expected pinned pilot coordinator, an exact mapped command, a
matching checkout directory, and a new flow session. Descendants are followed
through ancestry even when they start another session. CPU includes each
observed process's threads; scheduling delay covers only its main thread and
requires the kernel's `sched_schedstats` flag to be enabled. Disabled or
unreadable scheduler statistics produce `null`, without changing host settings.

These are sampled lower bounds, not whole-flow totals or elapsed time. Only
matching PID/start-time and flow-root identities in adjacent samples contribute
deltas. New processes, lost processes, counter resets, contributing-process
counts, read errors and discovery/tracking limits are explicit. No matching
counter pair produces `null`; a valid unchanged pair produces zero. Short-lived
processes between samples, startup/exit tails, inaccessible or reparented
processes, other users and work delegated to an existing daemon or a container
may be absent. Missing ancestors and identity changes are excluded. If a flow
has partial coverage, its numeric delta still covers only the reported
contributing processes. Use the complete native receipt to establish which flows
ran; an unobserved flow is not evidence of zero work.

Discovery examines at most 8,192 `/proc` directory entries and 2,048 PIDs per
sample, with at most 32 ancestry steps and 512 tracked processes. The mapping is
read once with a 128-KiB/32-flow bound; command, process-stat and scheduler-stat
reads are capped at 8,192, 4,096 and 128 bytes. No per-thread scan or
environment read is performed. The worst case is bounded by 2,048 process-stat
reads, 4,096 command reads, 2,048 cwd lookups, 512 counter/identity pairs and
6,144 root-chain identity reads per sample; early ownership checks ordinarily
make these much smaller. Output includes collection CPU/wall time and monotonic
sample intervals. These collection timings exclude JSON output and startup, so
observer overhead must also be measured externally. Regression fixtures cover
120 descendants, PID reuse, ancestry boundaries, incomplete reads, bounds and
counter resets. The sampler does not change flow scheduling, assertions, worker
counts, isolation, resource limits or the configured native verification budget.

## Evaluated remaining source-check optimizations

An unchanged two-job local source run took 50.19 seconds: lint took 48.47
seconds and typecheck 29.69 seconds. Repeating it with ESLint's supported
`--concurrency 2`, without caching or selection changes, took 54.27 seconds:
lint stayed at 48.41 seconds while typecheck rose to 40.75 seconds. Separate
ESLint workers duplicate their TypeScript project services and increased CPU
work. Keep lint concurrency disabled.

The lint command gives its single Node process a 4 GiB old-space ceiling. PR run
`37834913601` exhausted Node 22's default 2 GiB heap while the runner still had
at least 5 GiB available throughout the sampled gate. Apply this limit only to
ESLint, whose type-aware project services retain the workspace type graph; do
not increase every concurrent Node process's allowance. Full file selection,
type-aware rules and zero-warning enforcement remain unchanged.

OVH run `35764220712` is diagnostic evidence, not a successful-gate benchmark:
source checks took 167.974 seconds, with typecheck finishing approximately 28
seconds before lint. A TypeScript-only cache cannot advance that source
boundary, and even zero-time lint cannot remove the remaining typecheck work.
Ordinary per-file lint caching is unsafe for type-aware rules when imported
types change. Keep the full checks; removing repeated parsing would require a
separately measured design that preserves every workspace's type environment.

## October 22 fixture and critical-path optimization

PR #323 exhausted the unchanged 900-second budget twice (900.884 and 900.459
seconds). Both full attempts left unit work incomplete, with browser work
cancelled at the deadline. These are failed baselines, not accepted benchmarks.
The repeated results rule out relying on another unchanged retry.

The SQLite behavior fixtures now build an immutable, process-local snapshot once
per ordered migration/seed content digest. Every case opens its own database
copy and removes its owned temporary directory on close. No mutable database,
transaction, connection, application state or test outcome is shared. Changed
input bytes or order invalidate the snapshot; a failed migration cannot populate
it. Disposable memory journals retain rollback, triggers, foreign keys and
unique constraints without adding disk durability absent from the old in-memory
fixtures. Independent migration tests and the real D1 migration/seed gate still
execute migrations directly. D1 billing fixtures are unchanged.

The complete SQL trace also reuses prepared SQLite statements within one owned
trace. Every invocation, binding, result, production round trip, transaction and
real D1 replay remains required. No virtual day is shortened or sampled.

A local 20-fixture comparison, including every table and schema definition,
produced identical SHA-256 digests. Setup and complete readback took 3,357 ms
before and 381 ms after (88.7% less elapsed time). This is a focused local
measurement; only the complete exact-revision Linux receipt establishes overall
CI speed or headroom.

PDF isolation is admitted before migration setup when a native slot opens. Its
real image prerequisite, all probes and one-container ownership limit remain.
The provider portfolio browser contract moves from stateful-a to stateful-b to
balance measured lane work. Both lanes retain one worker, independent seed
copies, identical projects/cases and unchanged snapshots. All five reports and
the strict union inventory remain mandatory. No watchdog, retry, budget,
security refresh, production boundary or assertion has been relaxed.

The first fixture candidate, run `39859822324`, also exhausted the 900-second
budget. Provider-day tests improved from 361.4 to 320.3 seconds, but unit work
remained incomplete and browser execution was cancelled after 502.6 seconds. It
is a failed experiment, not readiness evidence.

The next candidate removes two more repeated costs:

- Trace capture marks a single-statement UPDATE as zero-write only when SQLite's
  cumulative change counter, including trigger work, is unchanged. Replay may
  group those operations (including one-statement API batches) with adjacent
  standalone reads. Every marked operation must independently report exactly
  zero actual D1 rows written. Actual writes, every multi-statement production
  batch, setup/measurement boundaries and the 100-statement transport bound stay
  separate. Complete results, all original production round trips and every real
  D1 counter remain checked. A negative control that labels a real write as zero
  fails. The matched six-day comparison preserved all workload and D1 counters;
  idle replay transport fell from 11,297 to 3,531 calls and local replay time
  fell from 1,913 to 989 ms.
- The native unit command builds one fresh real D1 migration/seed snapshot,
  closes workerd, and seals its SQL/dependency inputs and all persisted bytes.
  Each cost case verifies the seal and writes a private copy into a fresh
  runtime. Missing, modified, stale, oversized or symlinked seed contents fail
  without falling back to a rebuild. No result or mutable database is shared
  across cases or runs. The parent owns the temporary seed and removes it on
  success, failure and real cancellation. Direct local cost fixtures still
  support independent migration replay, and the separate real migration/seed
  gate is unchanged.

The seed holdout compares complete schemas, seeded rows and actual D1 metadata
against an independently bootstrapped fixture, then checks state isolation and
corruption rejection. Native ownership tests exercise normal exit, an exception,
SIGTERM and preservation of an unrelated sentinel. The second candidate adds two
unit cases and one Python case; it removes no prior case or exclusion.

Unmeasured `*-d1-cost.test.ts` files now receive early admission ahead of the
historical duration hints. The complete local suite exposed a 16.8-second
share-price scale case at the very end; it had no historical hint. This rule
prevents newly added scale fixtures from silently becoming a long serial tail.
It preserves discovery and within-file order.

The second candidate, run `39863437995`, completed 1,280 unit cases but failed
two unchanged five-second deadlines: reconnect setup and TypeScript runtime
inventory scanning. Unit execution took 746.8 seconds; provider-day tests took
149.7 seconds. Browser work was cancelled on that failure. This is diagnostic
evidence, not a passing full-gate benchmark. The minimum available memory was
2.9 GiB, CPU busy averaged 81.4%, and steal averaged 4.3%.

The next candidate moves only unmeasured reconnect fixture registration into its
existing workerd runtime and caches repeated TypeScript module resolution within
the inventory scan. Both five-second deadlines and all assertions remain. It
evaluates three unit workers, while retaining three concurrent native flows and
four browser workers. The canonical migration flow now performs the complete
default scenario replay and invariant readback once, copies its closed owned
`v3` D1 tree, and runs the independent browser binding/readback on that copy.
All lanes still receive separate mutable databases. The source and complete-tree
seal, exclusive lease, fail-closed stale/missing/mutated input checks, and
standalone browser reset remain. A failed migration or browser readback cannot
produce a valid seal. This removes a duplicate migration pass, not a migration
or browser assertion. Full Linux execution must establish the resulting
headroom.

Run `39866552058` completed all 1,282 Linux unit cases without skips or
failures; unit execution took 526.1 seconds and its complete native flow took
534.2 seconds. The gate still failed at 784.9 seconds on browser evidence:
copying the populated default scenario changed the original browser fixture, and
one mobile nested expansion passed only on retry. These are retained failed
results, not accepted headroom. The corrected export now copies the base seed
before default-only additions. An independent original browser rebuild matched
all 131 tables and the entire schema, excluding only migration execution
timestamps. The mobile flow waits for actual parent layout transitions and
asserts the nested control's expanded state; its original screenshots and
deadlines remain unchanged.

Run `39869099587` passed the corrected migration/browser seed checks but stopped
at 294.8 seconds on the real orphan-watchdog proof; its final error did not name
the assertion. The isolated same-host probe subsequently proved caller death
left the container running and that no container remained after 35 seconds.
Fixed stage/boolean diagnostics now distinguish creation, acknowledgement,
caller disconnection and deadline failure without exposing Docker output. The
watchdog, cleanup assertions and timing limits remain unchanged.

That run also exposed another five-second reconnect test timeout. The complete
120/1,200-history reconnect operation sequence now executes beside real D1 and
returns Zod-validated evidence. Host assertions still check session identity,
viewer binding, positive/foreign/empty results, every original read/write and
round-trip budget, historical growth and both indexed query-plan searches. Only
Node-to-D1 bridge traffic is removed; the five-second deadline remains.

A fresh-database comparison of the original host-side and new in-worker
reconnect sequences produced identical results, plans and every D1 counter at
both history sizes: each positive lease used six round trips, 14 rows read and
three rows written. The runtime inventory walker also carries its nearest owning
declaration during traversal instead of allocating parent links throughout the
TypeScript AST; its complete existing call-site snapshot is unchanged.

The first PR324 attempt (`39891256030`) failed the unchanged 35-second orphan
absence assertion. A focused real-container diagnosis found the worker dead but
Docker still removing the container at 35 seconds, and absence by 36 seconds.
The independent reader watchdog is now stricter at 32 seconds, leaving cleanup
headroom before that same 35-second assertion. Reader execution stays at 30
seconds; scanner execution/watchdog stay at 90/95 seconds. No retries or relaxed
absence deadline are introduced. Reader images must be rebuilt with the runtime
because entrypoint attestation rejects the former 35-second image.

The second PR324 run (`39892578296`) passed real PDF isolation, including the
unchanged 35-second absence assertion, but failed two existing unit deadlines
under browser contention: the full idle day at 30 seconds and runtime inventory
at five seconds. It is not a passing benchmark. The unchanged inventory passed
alone on the same Linux host in 2.21 seconds. These two files now receive early
admission before browser startup; their cases and deadlines remain unchanged.
The agent-usage fixture also reuses the existing sealed SQLite fixture helper
and caches only prepared SQL within each fresh database. Every binding,
execution, transaction, authorization and round-trip counter remains. A local
before/after run preserved all 7,225 HTTP requests, 14,450 worker invocations,
34,921 database round trips, 1,725 changed rows and zero browser starts; the
complete 13-case file fell from 2.482 to 1.034 seconds. Full Linux verification
must establish resulting gate performance.

Run `39894284586` is the first complete passing layered-test result: 1,356
unit/integration cases, 333 executable browser cases, 33 reviewed browser
exclusions and all 10 required flows, with no failures or flakes. It took
847.753 seconds, leaving only 52.247 seconds. That is slower than the historical
661.445-second baseline, so it does not establish an overall speedup.

Its critical path delayed canonical migrations until source checks ended at
237.687 seconds, then delayed browser admission until 379.743 seconds. Unit work
was already occupying a native slot and competing for CPU. The next schedule
admits unit work after source checks and canonical migrations, leaving those
startup dependencies concurrent with real PDF isolation. That scheduling trial
retained the same three native slots, three unit workers, four browser workers,
complete cases, commands, security refresh and 900-second budget. A complete
receipt remained required to establish actual headroom.

The source-gated unit experiment (`39895875897`) failed at 820.111 seconds: all
four initial browser lanes passed, but the real cash-request day exceeded its
existing 60-second deadline and the authenticated SQLite cash day exceeded its
existing five-second deadline. Postponing units until source checks ended
shifted too many heavy D1 fixtures into browser execution and reduced available
memory to about 2 GiB. This experiment is rejected, not a passing benchmark.

Unit admission now waits only for canonical migrations in addition to integrity
and PDF-image provisioning, giving browser setup an early slot without waiting
for source checks. Deadline-sensitive cash, inventory and provider-day files
receive first admission. The cash SQLite fixture also reuses prepared statements
within one fresh database, preserving every binding, execution, transaction, JWT
path and query counter. All 21 existing cash cases pass locally, including
rollback, authentication and both full-day workloads. No deadline, workload,
worker limit or validation case is removed or relaxed.

The remaining application-to-PDF dependency is removed by extracting the
existing standalone production-tsx capture from its Playwright wrapper into the
required `provider-document-runtime` flow. It launches the exact same child
fixture and real Chromium/scanner/reader, with the same 50-second/128-KiB child
bounds and 60-second outer deadline. Zod additionally validates the complete
capture. The original request/download counts, one capture/document and
legal-name/page assertions remain. `make verify` includes this boundary as well.
UI validation can start after this short boundary instead of waiting for all
adversarial PDF watchdogs, including on a cold daily image rebuild. Both
branches must pass. The boundary completes before UI launch, preserving the
four-browser-worker cap. Case accounting records 332 executable Playwright cases
plus this required standalone Chromium flow, 32 reviewed browser exclusions and
11 required native flows. No real browser/PDF boundary or assertion is removed.

The final admission graph restores early unit execution and puts canonical
migrations ahead of the provider/PDF flows. Unit tests no longer wait for image
builds: all positive reader/scanner/Chromium proof is already in the two
required real-runtime flows. The native unit command supplies an absent PDF
configuration inside its owned temporary seed directory and rejects an
unexpectedly present file. A new Python holdout checks ambient-config
replacement, rejection and cleanup. This leaves 30 Python integrity cases, with
all 1,356 unit identities unchanged. Fresh-image provisioning and both real
boundaries still fail the complete gate on any error.

Run `39897541194` passed all 1,356 Linux unit cases but failed at 790.460
seconds on an existing investment-event screenshot. Inspection of its expected,
actual and diff images identified only the Save event button's hover inversion:
the new button occupied the preceding click position. The first attempted fix
moved the pointer outside and asserted non-hover state before the same snapshot.
The next run proved that this was the wrong baseline state; the correction is
described below. Neither failed run is a benchmark pass.

The complete local native unit run with deliberately unavailable PDF images
passed all 1,355 macOS cases in 71.31 seconds, with its one existing Linux-only
exclusion accounted for. All 30 Python integrity cases also passed. Local visual
verification stopped earlier on an unrelated nine-pixel macOS text-rendering
difference; that baseline remains unchanged. The exact-revision Linux run must
verify the repaired screenshot and every real-runtime boundary.

### Real-D1 source-day boundary and screenshot state

Run `39899417924` failed closed after 704.837 seconds: one source-day D1 fixture
exceeded its unchanged 120-second deadline, the Sydecar popup-ownership case
passed only on retry, and the event-review snapshot differed at the Save button.
It is not a performance or readiness pass.

At the time of the comparison, the source-day fixture executed the production
scheduler and source jobs beside real D1, avoiding repeated Node/workerd bridge
calls. It retained all 24 hourly admissions, 40 sources with 40 extracted events
each, duplicate replay, four outage attempts per source, the following idle day,
real billing counters and every former assertion. The response is strictly
validated and its native case identity and 120-second deadline are unchanged. A
matched local run reduced this case from 17.508 to 1.055 seconds. Discovery
still used 564 round trips, 967 statements and 45,883 writes; replay remained
80/80/0 and outage 480/960/1,600. Discovery reads were 58,625 and 58,627 across
independently generated UUIDs; the unchanged 150,000-row limit applies. The
isolated Linux case passed in 6.406 seconds. These are focused measurements, not
complete CI savings.

The saved event-review screenshot includes the secondary Save button's hover
state. The test now explicitly hovers that button and checks `:hover` before
capturing the unchanged baseline. Moving the pointer away was the wrong state;
that failed experiment is retained above. No tolerance or retry was increased.

The corrected screenshot and unchanged Sydecar popup-ownership case each passed
three consecutive isolated Linux executions, with zero retries (six passes in
29.3 seconds). The managed temporary checkout and servers were cleaned on exit.
These focused passes precede, and cannot substitute for, the complete gate.

### Independent workspace-build admission

Run `39901568601` passed all 11 flows, 1,356 unit/D1 cases and 332 executable
browser cases with 32 reviewed exclusions and zero flakes in 800.497 seconds. It
left 99.503 seconds below the unchanged limit. This was 47.256 seconds faster
than the earlier layered pass, but 139.052 seconds slower than the historical
661.445-second baseline. Host CPU steal averaged about 4 percent, versus 0.16
percent in that baseline; this does not establish the cause of the difference.
The passing measurement is retained, but does not establish the speed target.

Its browser build waited 235.109 seconds to begin, even though workspace builds
consume only repository source. The build flow now has no artificial dependency
on source checks or D1 migration output and may use an earlier available slot.
Every workspace compilation, declaration emission, API dry-run build, web build,
entry budget, source check and migration remains required. The native
concurrency cap stays three. UI tests still wait for the completed build, sealed
migration fixture and real Chromium/PDF boundary. The integrity holdout checks
that the independent source/migration/build flows are all still required for
acceptance. Only a new complete exact-revision benchmark can establish the
scheduling gain.

### Cash-request deadline: remove the host bridge bottleneck

PR #326's first attempt on `3bbf5f3` timed out in the unchanged 60-second
cash-request day; its unchanged rerun passed that case in 43.426 seconds. The
failed window had CPU pressure `some.avg10` between 60.49 and 74.51 and as
little as 2,875.7 MiB available memory; the passing window ranged from 41.38 to
68.86 with at least 4,710.9 MiB available. These host samples show contention
but do not identify which competing process caused it. The original case passed
locally in 9.162 seconds. Neither an unchanged rerun nor early file scheduling
removes its sensitivity to the host/Miniflare bridge.

The cash fixture was still executing every D1 operation through Node's binding
proxy. Unlike the provider/session full-day fixtures, it could not use the
complete SQL trace because cash refresh admission consumes `meta.changes`. The
trace deliberately rejected all metadata. It now supports only explicitly
consumed mutation counts, using SQLite's total-change delta including triggers
and comparing every such count with real D1. It still rejects fabricated billing
metadata, incomplete replay and any differing result, binding, transaction or
consumed count. The Worker validates the replay payload with Zod.

The real client, web proxy, authenticated API, repositories and both complete
24-hour days still execute. Each of the 48 requests/day is authenticated and
each hourly state still contains 20 connections and 100 accepted accounts. Every
SQL operation and result is replayed into a fresh real D1 database, including
prior scenario state before the measurement boundary. Production round trips are
counted from the original trace; grouping replay transport cannot lower them.
That replay change kept the existing deadlines, row/round-trip ceilings, outage
calls, worker counts and overall 900-second gate unchanged.

| Scenario                | Client requests | Production D1 trips/statements | D1 rows read | D1 rows written | Host replay requests |
| ----------------------- | --------------- | ------------------------------ | ------------ | --------------- | -------------------- |
| Unchanged day           | 48              | 360                            | 111,528      | 0               | 1                    |
| Object-store outage day | 48              | 485                            | 97,003       | 180             | 2                    |

The old and new fixtures produce exactly these same D1 counters. The native cash
test now independently limits host replay requests to one/two per day, while
keeping the existing 250,000-read, 600-production-trip and 0/400-write ceilings.
This makes reintroducing hundreds of host database calls a regression. The
replay holdout separately proves consumed counts for ignored inserts and atomic
batches, validates trigger writes independently of index billing, rejects a
deliberately false affected-row count, and refuses other metadata access or
reflection. Existing divergence, rollback and complete-trace holdouts remain.

A matched macOS/Node 22.13.0 experiment added 75 ms to every host-side D1 call
in isolated synthetic copies of the original and candidate fixtures. All
workload assertions and the original 60-second deadline were retained. The old
case took 48.846 seconds; the candidate took 1.662 seconds with identical cost
counters. With a matched 125 ms host-call delay, the original case failed at its
unchanged 60-second deadline (60.005 seconds observed); the candidate passed in
2.210 seconds. This second holdout charged the same delay to the candidate's
three replay requests as well as every host D1 binding call. The delay was
injected only into synthetic test-host transports, not into production or the
Worker-side D1 operations. These are focused transport-sensitivity measurements,
not a complete CI speedup claim. Full Linux required-gate evidence is still
required for the changed revision.

## Per-case timings from Linux job logs

Once a native suite passes its existing case accounting, its runner writes one
`KEEL_CASE_TIMINGS_V1` line to the job log. This works while artifact uploads
are paused. Python measures each unittest case with the monotonic clock. Vitest
timing comes from the complete merged JSON report. Playwright uses the duration
of the single native result. The ranked CSV reports integer microseconds rounded
up. An explicit platform exclusion has a blank duration. A missing measurement
from a required case suppresses that suite's timing line. The maximum line size
is 16 KiB, including its checksum and metadata.

Get the checkout SHA from the native verification job's
`Uses: .../native-verification.yml@refs/pull/.../merge (...)` log line or its
checkout step. On a pull request this identifies the synthetic merge commit. The
PR head SHA describes a different checkout. Run the following from Keel with
`RUN`, `ATTEMPT` and `REVISION` set to the values for the same CI attempt.

```sh
gh run view "$RUN" --attempt "$ATTEMPT" --log > native-run.log
git cat-file -e "$REVISION^{commit}" || git fetch --no-tags origin "$REVISION"
python3 -I scripts/ci-case-timings.py native-run.log \
  --revision "$REVISION" --run "$RUN" --attempt "$ATTEMPT" > cases.csv
```

The decoder loads the ordered registry and exclusions from that Git object. It
validates the revision, run, attempt, platform, checksum, expected exclusions
and vector lengths before writing CSV. The default requires complete Python,
Vitest and Playwright vectors. Pass `--suite python`, `--suite vitest` or
`--suite playwright` to rank a completed suite when another was interrupted. An
unavailable historical merge object must be recovered from an existing checkout
of that revision before the log can be decoded.

## Owner API release fixture work

PR #354 run `42556673393`, attempt 2, passed all 1,682 reviewed Vitest cases but
reached the complete gate's 900-second deadline during the browser lanes. The
earlier-start scheduling trial used the public-source review fixture's measured
265-second duration. In run `42559752387`, its 24-history case exceeded the
existing 120-second deadline under CPU pressure. The trial was reverted.

The public-source read cases require only the populated `0092` schema. Their
fixture builder previously also collected, hashed and serialized five unused
older-schema snapshots. The builder now accepts a selected frontier, retains the
same history cache and produces that single snapshot through the existing
fixture construction path. Migration certification still requests every old
frontier. The direct and previous forms produced identical complete fixtures at
12 and 24 captures. All 13 affected local D1 cases passed. The full native gate
remains the release proof. SQL workloads, data scale, actual billing assertions,
worker counts and all deadlines stay the same.

## Reconnect release verification follow-up

Run `42821941589`, attempt 3, completed all unit cases but reached 900 seconds
during the final browser work. Its mobile inventory capture also differed only
in the existing Hide activity hover underline. Both inventory references now
establish their intended hover explicitly after the capture mask settles.

Independent provider restart, catalogue and API-mocked visual cases are balanced
among the existing lanes. These cases own their synthetic provider pages or API
mocks and do not depend on the destination lane's D1 fixture. Mocked contexts
continue blocking service workers and rejecting unhandled application APIs. The
rebalance kept the reviewed cases, renderer, database copies, assertions, worker
caps and 300/900-second deadlines unchanged. A complete passing receipt is still
required to establish the resulting timing.

Successful disposable-hosted setup creates an exclusive `node-compile` scratch
root and publishes its exact path for the unit runner. Each unit phase gets a
different directory. Required seed preparation warms only that phase's cache,
inside its clock. Every test and result check still executes. The cache stays
outside the sealed D1 seed and migration fixtures and never enters diagnostic
uploads or Actions caches.

The job VM owns final cache disposal. Phase teardown does not remove bytecode
while a cancelled descendant may still flush it. Synthetic seed and fixture
cleanup remains unchanged. Without the setup capability, including local and
managed Linux runs, Node caching is explicitly disabled for direct and forked
children. An invalid supplied capability fails. Workflow ordering and observed
hosted-platform checks establish this setup boundary; it is not cryptographic
attestation against arbitrary code running as the same user.

At most two exclusive phase slots, 8,192 entries and 64 MiB of both logical and
allocated storage are admitted before allocation and before accepting success.
These scans bound accepted results, not concurrent or cancelled writers. Failed
jobs retain their cache until VM disposal and cannot publish a passing receipt.
No directory is reused across phases or jobs.

Source checking and validated hosted unit Node children use one V8 background
pool thread while retaining their existing heaps, Vitest workers, overlap and
deadlines. Local unit children keep the ordinary V8 pool. Five alternating
complete source-command pairs reduced local median CPU from 64.278 to 57.367
seconds, with respective ranges 60.778–70.361 and 54.822–60.724 seconds.
Isolated elapsed time increased from 35.186 to 37.489 seconds. A separate full
source/unit comparison with caching disabled did not establish an overall
improvement, so that policy was rejected for hosted jobs. These local results do
not establish complete hosted timing. Complete local source/unit comparisons
also did not establish an overall elapsed improvement. The exact-revision full
native receipt remains required.

The first balanced run completed those lanes but reached the overall deadline
with two cases left in the late mocked lane. A lower source-check CPU priority
trial in run `42835342170` did not pass either: units took 554.9 seconds versus
556.3, while source checks grew from 367.5 to 450.5 seconds. That trial was
reverted. All complete-gate and browser deadlines remain unchanged.

The source scale fixture's two captures now run their unchanged production
repository operations beside real D1, using the same `measureD1` wrapper to
export actual billing counters. Their synthetic capture inputs are unchanged.
The calling test retains its original acceptance, read/write/round-trip
ceilings, history growth, empty and foreign state, query plans and integrity
assertions. Only the test-host bridge is removed from these capture operations;
this does not combine or omit any production database call.

Focused macOS/Node 22.13.0 runs passed all four cases in 49.7 seconds for the
original fixture and 31.6 seconds for the candidate. All 24 reported D1 counter
records match exactly. Both capture inputs and the 65 original assertion
matchers, expected values and ordering match structurally. These are local
transport measurements; the complete native receipt remains the release proof.

Run `42805759768` reached the complete 900-second limit without a failed case.
Its source-review fixture took 214.2 seconds, but stale estimates admitted it
behind shorter files. Refreshing those estimates in run `42808790553` preserved
all unit cases and their deadlines, but increased complete unit time from 541.1
to 561.6 seconds and did not pass the overall gate. That scheduling trial was
reverted.

The source browser fixtures now run their unchanged production repository
operations beside the same isolated local D1/R2 bindings. Node sends one bounded
setup message instead of proxying each fixture statement across processes.
Fixture operations and synthetic values are byte-identical after the move;
reconciliation, browser reads, assertions and screenshots continue through the
ordinary API. The local ten-case browser file passed in 29.8 seconds. The
managed canonical Linux replay passed all ten cases with unchanged images in 1.1
minutes, compared with 1.9 minutes for the preceding transport. A complete
exact-revision receipt remains the release proof.

The inventory desktop reference also included a hovered Check now action without
establishing hover after its capture-only layout mask. Explicit hover
preparation replayed all ten source cases on the canonical Linux renderer with
the existing images and thresholds. Case identities and coverage are unchanged.

## Investment history release follow-up

The investment history merge candidate passed the complete native gate in
801.004 seconds in run `43273958104`. The identical merged tree in
`43276772878`, attempt 1, reached 900.899 seconds during browser verification;
its unit/D1 and source flows took 637.782 and 425.819 seconds. Attempt 2 failed
with the historical 24-capture migration case's 120-second timeout and the
reconnect cost case's five-second timeout. Its source flow took 468.782 seconds.
Deployment was skipped for both attempts.

Attempt 2's resource samples show 98.5% CPU busy, 13.7% I/O wait and 1,962.4 MiB
of swap in use. Serializing source checks after units in run `43284386960`
passed all 1,707 unit cases but failed the complete gate at 900.980 seconds. The
two-worker trial in `43287538480` also passed all unit cases, but reached
901.426 seconds during browsers. Both scheduling trials are rejected; restore
the existing three-worker pool and source/unit overlap.

Populated migration setup now inserts parents before children according to the
fixture's actual foreign-key graph. Cycles retain deferred checks. The empty
SQLite schema is used only to inspect relationships; the real D1 bootstrap,
rows, source migrations, constraints, preservation checks and measured upgrade
remain. A paired Linux setup probe at the 0088 frontier preserved identical
fixture hashes and all 134 tables/667 schema objects. Setup took 4.687/9.813
seconds before and 3.701/4.150 seconds after at 12/24 captures. All 15 local
migration cases passed in 42.41 seconds, with every reported certification
record, actual D1 counter and integrity result identical to the preceding full
local verification.

## Shared expected migration fixtures

The first two hosted runs at `3b06f899` completed source checks in 505.974 and
526.374 seconds, inside their 600-second deadline. Both failed the existing
120-second historical migration case at 24 captures. One also failed the
90-second automatic-review case. Late counter output does not turn a timed-out
case into a pass.

The migration and public-source test files independently generated the same
expected Node SQLite fixtures at 12 and 24 captures. The main unit phase now
generates both complete history bundles once and shares them through a fresh
owned input store. Preparation and cleanup remain inside the complete unit and
native clocks. Expected fixture generation moves to this shared owner; each case
retains its actual OLD-schema D1 bootstrap, pending SQL, billing counters, row
and schema preservation, foreign-key checks and append-only probes.

The store contains two fixed files and a strict manifest. It binds the current
fixture dependencies, raw migration sources, package lock, preparation and
launcher code, runtime and workflow attempt. Preparation rejects source drift
before publication. Readers verify current inputs, ownership, permissions, file
hashes and bounds through the acquired descriptors. A declared invalid store
fails without regeneration. Each encoded history retains its 32 MiB limit;
aggregate payload is bounded at 64 MiB. Selected fixtures retain their 32 MiB
inflation limit and complete schema validation. For the populated 0102 budget
case and 0103 baseline, the total logical snapshot including already verified
0092 tables has a further 512 KiB allowance for the two households' admission,
capture and Watch ledgers. The compressed store, individual inflation, upload
and deadline limits stay unchanged. The public-source owner keeps only its
requested frontier after reading. The owned unit context removes the store on
completion, failure and handled cancellation. Stores never come from a prior
workflow artifact.

Five alternating macOS pairs executed the complete 17 migration and four
public-source cases, including fresh preparation and cleanup. Every case and
comparable D1 receipt matched. Median process-tree CPU fell from 63.52 to 58.01
seconds, with ranges 62.13–64.51 and 57.15–58.50 seconds. Whole-phase elapsed
times overlapped, so this establishes less local CPU work without an elapsed or
hosted speedup claim. All source statements, populations, histories, assertions,
three unit workers, source/unit overlap, screenshots and deadlines remain. A new
integrity case rejects stale, modified, missing, unsafe and oversized expected
inputs. The complete exact-revision hosted gate remains required before release.

The reconnect cost case uses a dedicated worker bundle instead of loading the
unrelated portfolio fixture operations. It invokes the same existing
`providerReconnectCost` function; all repository operations, 120/1,200
histories, result checks, query plans and billing assertions remain. Its bundle
falls from 1,670,524 to 786,333 bytes. Five alternating local pairs preserved
identical results and counters, with median setup times of 0.171 and 0.142
seconds. A single Linux pair took 0.910 and 1.033 seconds, so it does not
establish a Linux latency gain. The same five-second case deadline and
120-second migration deadlines apply. All native membership, worker ceilings and
complete 300/900-second budgets stayed unchanged for those optimizations. A
fresh complete exact-revision receipt is still required to establish release
fit.

## Reconnect fixture runtime admission

The reconnect fixture performs its foreign-key admission read through the real
Worker binding before running the same repository operations. It no longer
creates a Node D1 proxy just for that read. Both fixture paths share the sealed
seed, runtime configuration and owned cleanup. Fixtures that use host-side SQL
retain their D1 handle and foreign-key check. The reconnect case keeps its
five-second deadline, 120/1,200 histories, complete assertions, query plans and
actual D1 billing counters.

Five alternating macOS pairs ran the original complete test against the same
sealed seed, including teardown. All ten executions passed. Median case time
fell from 212.0 to 164.7 milliseconds, with ranges 208.5–222.2 and 162.9–169.6
milliseconds. Median complete-process time fell from 0.784 to 0.738 seconds and
child-process CPU from 1.214 to 1.125 seconds. These are local measurements;
complete hosted verification still determines release fit. Native/source/browser
limits, workers, case inventories and screenshots remain unchanged.

## App access boundary fixtures

Each App access protocol and credential case keeps its own fresh real D1
instance. The MCP metadata case stages and accepts one position in one ownership
container. The other three cases need only the synthetic owner and create their
own grants, credentials, goals and foreign household. They no longer construct
120 unrelated holdings or load the complete portfolio fixture worker. The
holdings cost operation still requires at least 120 positions; its default 120
positions and 100 containers remain unchanged. Separate MCP/read-cost scale
owners retain their complete populations and billing assertions.

Five alternating macOS pairs ran the complete four-case file with the same
sealed base seed, runtime and worker settings. All 40 case executions passed.
Median complete-process elapsed time fell from 2.527 to 2.202 seconds, with
ranges 2.470–2.551 and 2.185–2.207 seconds. This is local evidence of less
fixture work, not a whole-native or hosted timing result. Those comparisons
preserved all case identities, assertions, the five-second protocol deadline,
explicit credential-case deadlines, three unit workers, native overlap and
browser references. Complete exact-revision hosted receipts remain required
before release.

## Grouped migration preservation observations

Fourteen upgrade cases validate OLD and terminal fixtures on the same untouched
post-migration database. Their grouped preservation call now reads each distinct
table and ordered-column projection once. Every expected row count and hash is
still checked independently, as are each fixture's schema requirements. The
foreign-key and schema observations are fresh for that call. Nothing is cached
across calls, writes or databases. The single-fixture wrapper remains fresh;
baseline corruption probes also reject a mismatched second expectation and
verify a different column ordering. Historical original/corrected databases
remain separate.

Five alternating macOS pairs ran all 17 migration and four public-source cases,
including fresh input preparation and cleanup. All 210 case executions passed
with identical comparable migration, counter and integrity receipts. Median
process-tree CPU fell from 59.38 to 57.60 seconds, with ranges 59.03–60.15 and
56.93–58.21 seconds. Complete elapsed medians were 42.513 and 40.493 seconds,
with nonoverlapping ranges. These are local results; they do not establish
whole-native or hosted release fit. Source SQL, complete populations and
histories, per-statement D1 counters, schema/row/FK/append-only assertions, case
identities and all verification limits remain unchanged.

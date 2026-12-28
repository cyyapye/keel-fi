# Test performance and retained proof

## Changed tests

Use one existing case per distinct failure where possible. Write down the
observable result independently of the implementation. A mocked save can
demonstrate draft recovery. A claim about persisted state also needs actual
storage and readback. Retain separate owners where permissions, device input,
shared state, failure recovery or resource billing differ.

For a new or edited Vitest or Playwright case use
[`prove`](../../scripts/test-support/prove.ts). Supply Vitest's `{ task }`
context or Playwright's `TestInfo`, a named defect, why this layer is needed,
the real observation, a plausible incorrect observation and one synchronous
assertion. Each description needs at least twelve characters. Assert directly on
the supplied value using Vitest expect or Node strict assertions for Playwright.
Keep the original interaction and other assertions. Reuse the measured result.
Never repeat a write for a negative control.

```ts
prove(
  { task },
  "A tie loses the last accepted receipt",
  "The projection owns ordering before pagination",
  page.entries.map((entry) => entry.id),
  ["a", "b", "z", "y", "x"],
  (ids) => {
    expect(ids).toEqual(["b", "a", "z", "y", "x"]);
  },
);
```

Python tests load [the same contract](../../scripts/test-effectiveness.py) using
`runpy.run_path` as in
[the verifier tests](../../scripts/test_effectiveness.py). Pass `self` and use
`lambda value: self.assertEqual(value, expected)`. The real value must pass. The
same assertion must reject the control on the supplied value. A skipped
callback, timeout, wrong clean value, unrelated exception or surviving control
fails the check. Each registered parameter and project must carry its own
evidence when affected.

The scan compares the existing native inventory and zero-context Git hunks.
Reporters map changed lines to actual registrations. Python uses method spans.
Ambiguous edits to shared setup inside a test file can require all its cases.
New identities also require controls when their registration comes from a table.
Changes to external helpers still need review of their dependents. An invalid
plan blocks the run. The plan only adds requirements to the existing native
selection and never changes retries, exclusions or deadlines.

Use `make feedback` for partial feedback and `make verify-changed` for the
existing local selection. To exercise the gate on a specific test file, run the
following commands.

```sh
export KEEL_TEST_CHANGES="$(python3 -I scripts/test-effectiveness.py --base origin/main)"
test -n "$KEEL_TEST_CHANGES" && make test TEST_ARGS=packages/domain/src/cash-balance-history.test.ts
```

The helper challenges the assertion. Independent review must still verify the
oracle, realistic fault, choice of layer and cost. Reject placeholder controls,
manufactured metadata and expectations computed by the function under test. For
bug fixes reproduce the defect against the old behavior. For new behavior
temporarily change one decision in an isolated synthetic copy. Compare clean and
broken runs on the same case and require the intended assertion to fail. Record
the results in the PR. Keep timeouts, setup errors and retries separate.

Before retiring or renaming an identity, identify the retained case and show it
rejects the same defect. Edit that case to carry its control. Add a line in this
document with `<!-- retain OLD via NEW -->`, replacing each placeholder with the
lowercase SHA-256 of its complete UTF-8 registry identity without a newline.
Keep browser migrations in the
[existing coverage ledger](../../.tugling/test-layering.json) too. The scan
rejects missing, ambiguous and unedited replacements. Never remove cases solely
because they are slow or use similar descriptions.

### Obligations journey search

The mobile search case returns to the unfiltered index before checking thumbnail
labels, mixed proposal groups and Back navigation. This preserves the filtered
status checks in the same rendered session. Desktop also checks keyboard entry
to the saved review from the full journey.

<!-- retain a8854cbfd4afb0f33c5face78cd83bbc52bd6dcdbdab0b2ff1beab0f32d2d986 via 5b142002daa03fccf309db24963927b4f5c7442ffdac16350cf397ca2ed79f12 -->

### Shared controls in Oxlint

The four consumer checks moved to `scripts/oxlint-keel-ui.test.ts` with their
original names and synthetic cases. Independent mutations confirmed that each
replacement rejects its original defect. The cases catch shadowed imports
treated as shared controls, rejected grid placement, missed aliases and native
buttons escaping the rule.

<!-- retain 6c100c30b01a33bf48342e3615dc319fb522531bcb8933c03d7e3819d0686e3e via c2f69160da33b3283b3dd95e10a33dd7474f1e7118faee41577c767475ff2068 -->
<!-- retain c228d0d1b0403236a5e0ddcf56523dade6aecd8476f8830402cb7d1d7d6de4c0 via 60929abba4e5e65ba641313369fea45b6770aae77735451366725ee58f4d5065 -->
<!-- retain b40e484733af289ad9551a50ae1d7a9f5bfe4854ca63a9fa1d8657b6182fa739 via e9d239167511316d1d863c0a75b96e3d9507f56c5d885dba3b6f87692af8ba0e -->
<!-- retain a5edb8cc9088368d2a9d6a15e8b21860ccb5963542ac35cf92d895be232daabc via cf51f0aaebd097b2ce74c59b62131eb7fa9cc3fb530ccc03b599700d75f2d222 -->

## Existing test audit

The independent daily cloud reviewer reads its private ledger outside the
disposable checkout. The [receiver](../../scripts/ci-review.py) uses the same
[selector](../../scripts/test-audit.py) for eleven registered identities.
Reserve the twelfth slot for tracked cases outside the registry. Include the
Pacific `date` on each decision. Never reset history when the ledger cannot be
read. For local reproduction with an ignored copy of the ledger use

```sh
python3 -I scripts/test-audit.py --revision origin/main --history .keel-local/test-audit/history.jsonl
```

For each examined case append one JSON line with the returned `case` digest,
full `revision`, `fault`, `evidence` and `decision`. Use `keep`, `strengthen`,
`consolidate`, `move`, `remove` or `blocked`. Record the clean and faulty
outcomes, proof boundary, replacement owner and measured costs when available.
Missing proof stays blocked. Never mark a selected batch reviewed automatically.
The next batch prioritizes unseen identities and high-risk behaviors, reserves
space to revisit blocked checks and then rotates by oldest observation. The
ledger never authorizes a removal or supplies CI evidence. Apply the
[review limits](recurring-work-budgets.md#existing-test-review).

## Matched local benchmark

The baseline is `b6dbe0d3` on macOS with Node 22.13.0 and the locked packages.
Use alternating fresh processes, the same inputs and commands per pair. Compare
the old growth report with the new plan over the same parent-to-tip range. Use
`check_workspace` in `ci-draft-checks.py` on the Cash history file for lint,
domain typecheck and native test accounting. Run all domain cases with no Vitest
cache and the required reporter. The candidate supplies the Cash diff to the
reporter. Times below are medians in seconds.

| Component                      | Pairs | Before |  After |
| ------------------------------ | ----: | -----: | -----: |
| Scan reporting and test plan   |     9 | 0.0525 | 0.0907 |
| Focused workspace verification |     5 | 1.5165 | 1.5440 |
| All 225 domain cases           |     3 | 1.4945 | 1.6533 |

Both Cash tests passed cleanly on each side. Replacing each comparison in
`cashBalanceHistoryPage` individually with zero exposed one of four defects
before and four of four after. The original file caught loss of source order.
The amended fixture also catches loss of acceptance time, observation time and
final ID. These are component observations. Use the
[hosted timing report](ci-performance.md#measuring-routine-and-full-checks) for
complete PR timing and runner use.

## Active checks and historical proposal replay

After #345, ordinary CI still compiled the historical carry proposal alongside
its shipped replacement. The proposal has no production import or ordinary
browser/unit execution. Its separate compiler context and always-created dummy
compiler fixture did not protect an additional application behavior. They now
run only through the documented opt-in replay commands. The original artifact,
public-data scan and formatting remain. Every active application, workspace and
UI catalogue context keeps full compiler diagnostics and typed lint.

The source-link schema now has two behavior owners covering ten representative
inputs instead of 21 table registrations. Repeated scheme prefixes, malformed
URL variants and extra non-HTTPS protocols shared the same rejection condition.
The smaller set retains blank/incomplete input, HTTP and executable URLs,
independent username/password rejection and the length boundary. It also accepts
exactly 2,048 characters and rejects 2,049. Before the change, all 21 cases
passed when the password guard was removed or the limit incorrectly became
2,047. Both faults now fail, along with missing username/protocol/length guards
and a throwing malformed-input path. These are in-memory mutations of the actual
source module; production code is unchanged.

That change reduced registered unit identities from 1,671 to 1,652. Browser
inventory, D1 cost and migration proof, authentication, acceptance, append-only
checks, worker limits and deadlines remain unchanged. The three compiler-fixture
cases retain CLI diagnostics, active-context completeness, command/host
rejection, cache freshness, child deadlines, output bounds and cleanup. Only the
retired proposal-specific setup and controls are removed.

Three alternating macOS pairs compare the combined source checker and the two
affected unit files separately, using fresh processes and identical commands per
side. Source-check peak RSS has a median of 3,868 MiB before and 3,526 MiB
after; ranges are 3,847–3,872 and 3,490–3,679 MiB. Source wall-time ranges
overlap (32.708–37.099 versus 31.949–35.553 seconds), so no source wall-time
gain is established. The unit-file comparison has non-overlapping wall-time
ranges; its exact medians and ranges are recorded below. These local component
checks do not establish ordinary Linux CI timing.

The two unit files fall from a median 8.581 seconds (range 8.414–8.828) to 7.744
seconds (range 7.728–7.747). Every comparison passes its complete selected
inventory.

A further fixture review removes one standalone healthy combined-check
invocation. The existing stale-source fixture owns its success and two-context
assertions; real CLI success/error checks and all failure controls remain. Six
invalid PDF stream-count registrations become one owner with all six inputs,
taking active unit registrations to 1,647. The separate clean 512-stream
structure and compressed late-marker checks remain. These are modest work and
accounting reductions; no whole-CI timing improvement is established.

## Test necessity

Keep a test when it catches a named Keel failure. Use the cheapest layer that
preserves the condition that makes that failure possible. That condition can be
a browser interaction, process entry, real storage, shared state or deep
history. An explicit component-ownership rule is also a contract. Case count and
line coverage do not measure these properties.

The November 6 review starts at `b07a0f67` and
[main run 42169590604](https://github.com/cyyapye/keel-fi/actions/runs/42169590604).
Source checks took 472.3 seconds, the unit/D1 flow 506.9 seconds and browsers
240.1 seconds. These flows overlap.

| Decision                              | Removed work                                                                                                                                            | Retained requirement                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Simplify shared UI guards             | Two source-string pins for disclosure motion and Select internals; repeated AST parsing; separate registrations for eleven examples of one parser guard | DatePicker, native-control, catalogue, action, toggle, heading, empty-state, feedback and display ownership still have executable guards. All eleven parser examples remain in one case. Existing browser cases retain mounted height transitions. The old global reduced-motion string check did not establish disclosure-specific reduced motion.                                                                        |
| Factor provider days                  | Four repeated AngelList and Tokenfolio idle days from Sydecar-specific scenarios                                                                        | One combined three-agent day exercises the maximum nine-renewal pattern and the original shared limits. Sydecar-only idle, success, continuous failure and transport recovery retain their distinct outcomes. All-provider revocation remains. All six cases retain fresh mutable state, the real client/proxy/authentication path and actual D1 replay.                                                                   |
| Remove the duplicate SQLite idle day  | One lower-fidelity full-day scenario                                                                                                                    | The real-D1 owner consumes the clients' actual configured intervals, exercises the empty update client, rejects browser starts, checks the 120-retired-credential query plan and measures index-inclusive writes. The other twelve operating-budget cases retain capture, cleanup, latency and backoff failures. The update-latency case now retains the first request time instead of replacing it on every polling loop. |
| Remove the one-SPV import duplicate   | One acceptance/readback/replay case                                                                                                                     | The 120-SPV variant executes every assertion for the same branch. Direct and Fund variants still exercise their distinct classifications.                                                                                                                                                                                                                                                                                  |
| Reuse the initial purchase projection | One discarded read of 120 positions                                                                                                                     | The retained initial read supplies both its measured cost and positions. Every history-growth read, acceptance, plan and actual-cost assertion remains.                                                                                                                                                                                                                                                                    |

The combined provider day keeps the shared ceilings of 10,000 client requests,
20,000 Worker invocations, 150,000 reads and 2,000 writes. The additional
Sydecar-only cases have conservative ceilings of 5,400 requests, 50,000 reads
and 850 writes. Every request still authenticates and allows at most ten D1
round trips. Sydecar makes exactly 24 maintenance discovery calls. Successful,
failing, intermittent and transport-recovery days retain three, three, nine and
six browser starts. Every replayed SQL result and consumed change count must
match real D1. Independent ceilings alone do not replace the combined-state
check.

The remaining costly owners were reviewed before changing scheduling. Their
cheaper tests cannot establish the conditions below.

| Owner                    | CI file time | Unique condition retained                                                                                                                                         | Cheaper proof and decision                                                                                                          |
| ------------------------ | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Populated migrations     | 138.7s       | OLD-schema foreign-key amplification, complete pending SQL, both history sizes and data/trigger preservation                                                      | Registry and empty replay checks cannot meter a populated upgrade. Keep.                                                            |
| Saved Watch activity     | 84.9s        | Shared 30-check admission across 6,000 pages, races, interrupted captures, stale completion, growing 120-company history and a complete authenticated polling day | Single-source and controlled timer cases do not establish aggregate admission, persistence or actual billing. Keep all eight cases. |
| Automatic review cost    | 61.1s        | Deep review history and a complete 24-document capture plus review inside one write budget                                                                        | Repository batches do not bill capture and review together. Keep.                                                                   |
| Combined lint/typecheck  | 54.3s        | Real compiler diagnostics, canonical contexts, transformed-input refusal, stale source/configuration and owned child cleanup                                      | Mock Programs cannot establish compiler or CLI completeness. Keep.                                                                  |
| Portfolio baseline cost  | 45.9s        | Billed 120-source refresh with revisions, retained missing input, closures and a no-write repeat                                                                  | Keep the D1 case and the separate 120-source exact FI-total assertions. Fields or row counts cannot replace downstream totals.      |
| Participation cost       | 42.1s        | Source-to-projection reads across 120 tied-date reviews per position and actual deep-head writes                                                                  | Pure dashboard aggregates do not bill repository history. Keep.                                                                     |
| Manual holdings cost     | 37.3s        | Billed creation and current/history reads after 121 versions for each of 120 holdings, including foreign and empty scopes                                         | Flat seeded rows cannot establish creation cost after history growth. Keep.                                                         |
| Purchase details cost    | 36.5s        | 960 acceptance receipts, a 128-entry head and growing bidirectional link history                                                                                  | Ordinary persistence cases do not bill the mixed deep history. Keep, reusing the initial projection.                                |
| Renamed investments cost | 34.7s        | 120 accepted aliases survive later decisions and tied source history with bounded billed reads                                                                    | SQLite acceptance and reversal cases do not establish real D1 cost. Keep.                                                           |
| Holding imports          | 29.0s        | Recorded policy decisions, partial coverage, identity conflicts, append-only observations and exact baseline totals at scale                                      | Connector/domain cases omit accepted-record persistence. Keep those groups and remove only the duplicate one-SPV row.               |

The final three-file component check uses one worker and a shared immutable
seed. Five alternating macOS pairs pass every case. Median wall time falls from
11.759 seconds to 7.285 seconds. The ranges are 11.731 to 11.778 seconds before
and 7.272 to 7.311 seconds after. Median observed child CPU falls from 14.607 to
9.266 seconds. The provider file executes 89,959 SQL statements instead of
175,215, with 8,437 replay transport calls instead of 17,780. Every retained day
still executes its complete SQL trace. An independent profiling run identifies
SQLite trace capture and Miniflare fetch as active JavaScript costs, with most
remaining cost-worker time waiting on the runtime. Native workerd execution is
outside that V8 profile. These component measurements do not establish whole-CI
timing under the ordinary Linux flow concurrency.

Representative faults preserve the reason for the retained checks. Halving idle
polling exceeds the shared request budget. Adding a heartbeat index produces
2,634 actual writes against the unchanged 2,000-write ceiling. A household
housekeeping write activated by sibling-provider activity passes an isolated
provider control but produces 13,354 writes in the combined day. A 24-hour
update cadence fails the corrected first-request latency assertion. Mutating
actual application controls to use native dates, raw inputs or quiet toggle
buttons fails the corresponding complete-file UI guard. All mutations are
restored.

Vitest registrations fall from 1,557 to 1,543. Grouping parser examples accounts
for ten of those registrations without removing inputs. Browser coverage,
platform exclusions, native flows, deadlines and concurrency limits remain
unchanged. The first local full-gate attempt failed because the worktree lacked
its ignored PDF runtime bindings. The existing dedicated runtime was running and
configured in other worktrees. After binding this worktree to that verified
runtime, `make verify` passes, including the real scan/extraction path, kernel
isolation probes, all 1,542 applicable unit/D1 cases and 127 browser cases. The
existing platform exclusions remain. Linux CI timing remains unverified.

## Earlier optimization evidence

The current CI split keeps runtime quota admission in draft PR #340. Earlier
measurements below describe the combined branch at their recorded revisions. Its
quota-owner tests are deferred with that implementation. The current registered
inventory and required receipt define executable coverage for the CI-only
branch.

The comparison starts at `525cfab1`, whose complete Linux run used 884.478 of
900 active seconds. That near-limit result is the baseline to improve. The
900-second gate, individual deadlines and worker limits remain unchanged. The
duration inventory below explains changes to case ownership, platform exclusions
and the desktop empty-search image.

## Work removed

Three ordinary unit-fixture helpers reuse the existing content-keyed SQLite
snapshot helper. Fresh mutable copies replace repeated replay of the same
ordered migration inputs. All 59 cases, 235 assertion chains, adapters and
per-case business SQL remain. Explicit legal-entity frontier 51 and the watch
pre-universe helper stay cold. Legal and provider fixtures retain exact schema
and all 137 table contents without normalization. The watch fixture retains its
fixed 116-table input list; a private fixed SQLite clock proves exact state
equivalence while preserving its fresh per-clone trigger clocks. No financial
dates or output values are normalized. Real D1 and migration proof is unchanged.

Four further ordinary setup helpers reuse that same snapshot helper. A five-file
comparison, including the unchanged one-use API fixture, retains all 28
identities and 117 assertion chains. Full schema, rows, foreign keys, rollback,
independent clones and cleanup match without normalization for the four changed
helpers. Explicit migration paths and real-D1 proof remain.

The manual visual fixture also removes six preliminary creation visits from
existing-holding or inventory journeys. It retains all 32 project identities, 22
Linux PNGs, financial and responsive assertions, 24 observed mutations and 16
reloads. Private paired observations count 12 fewer document navigations, 12
fewer Holdings projection GETs and 24 fewer options GETs; canceled requests are
included. The original creation wrapper and readiness checks remain in creation
journeys. The stale-identity and single-company Fund cases retain the new-editor
prelude to challenge new/existing draft isolation. A seven-removal prototype
passed ordinary replay but lost the Fund-only collision fault, so that version
is rejected. All seven final paired fault families reject both variants at the
same observed boundary. These Darwin behavior and counted-work results do not
prove a full Linux speedup.

Purchase visuals also isolate their background reads with the existing
fail-closed browser fixture. Their financial writes, projections and history
were already mocked; a live unrelated Alpha refresh did not establish coherent
D1 persistence. The existing rich Alpha initializer and its contexts are shared
with holding-detail visuals without changing their values. Explicit validated
background responses replace test-server calls. All 30 purchase and two
holding-detail identities, callback bodies, target handlers, assertions,
projects, screenshots and limits remain.

Controlled paired runs retain 34 browser Alpha requests and 40 browser mutation
requests on each side while owned backend visits fall from 34 to zero. One
additional already-mocked review GET is retained as a count exception. Mock
acceptance and canceled response delivery remain distinct. Slow background Alpha
reproduces the old assertion failure; failed target receipt, stale projection,
missing history and absent exposure faults still reject. Existing real-D1
purchase/API/history and valuation-domain tests remain the persistence,
authentication, integer arithmetic and cost owners. Private HTTP fixture proof
is not actual D1 cost or production Alpha latency proof.

| Change                        | Removed work                                                                     | Retained observable proof                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Share-price setup             | Host-to-D1 proxy traffic for three synthetic imports and watch-target setup      | The host still runs every measured valuation-evidence read, plan and budget assertion across 120 holdings, repeated history, 1,200 unrelated companies and empty results.                                                                                                                                                                                  |
| Reviewed-rename setup         | Host-to-D1 proxy traffic for accepted history imports and foreign staged imports | The host retains every positive, decision-history, tied-date source-history, projection, foreign and empty read and its original limits. Stage-only and accepted operations stay distinct.                                                                                                                                                                 |
| Migration preservation        | Duplicate full-table preservation invocations                                    | Initial OLD-schema exact preservation still precedes measured migration. Every historical branch finishes with all three immutable-guard probes and complete preservation. Baseline evidence derives its counts from one final exact preservation. Both 12/24 historical cost profiles remain; the applied-schema baseline retains its 24-history profile. |
| Wefunder setup                | Host-to-D1 proxy traffic while staging three synthetic imports                   | The same stage, automatic adjudication, reviewed acceptance and stored-status reads run beside D1. Every measured host resolve, query plan, positive/history/foreign/empty result and cost bound remains.                                                                                                                                                  |
| Applied-schema baseline       | The redundant 12-history terminal baseline                                       | The 24-history fixture preserves the same 137 tables, 691 schema objects, nonempty record families and FK categories, plus the corruption control. Admission retains the same complete per-table maximum footprint. Both OLD-schema cost histories remain.                                                                                                 |
| Expected fixture construction | Repeated foreign-key scans while building the Node SQLite oracle                 | Temporary child-key indexes accelerate only the expected fixture builder. The unchanged migration still runs, auxiliary indexes are removed, and complete fixture bytes match. Actual D1 amplification, correction and billing tests are unchanged.                                                                                                        |
| Holdings browser serving      | A development server required only by a direct source-module import              | A test-only route bundles the actual search module in memory. The browser still consumes all 60 search results, enforces the 50 ms p95 bound and verifies the 1,000-row DOM/read behavior. No fixture enters application output.                                                                                                                           |
| Manual-holding geometry       | Twelve duplicated project/matrix identities                                      | Two project-owned journeys retain all six width/disclosure contexts. Mobile owns 412 px; desktop owns 838 and 1,280 px. Keyboard transitions, focus, the 0.5 px stationarity bound and unsaved values remain checked.                                                                                                                                      |

The twelve retired geometry identities match
`keeps type controls stationary at <width>px with details <state>` in both
projects. Their replacements are
`keeps type controls stationary across project-owned viewport and disclosure states`,
once in each project. The native inventory changes from 468 to 458 browser
identities. No other browser identity or exclusion changes. This retains six
selected CSS width/disclosure contexts with project ownership. It retires the
same-width device-emulation cross-product, including its different touch, DPR
and user-agent environments. The editor has no corresponding geometry branch.

The unit inventory changes from 1,646 to 1,648 cases. Three grouped compiler
regressions cover diagnostics, context coverage and unsupported modes. Only the
12-history applied-schema baseline identity retires. Its 24-history replacement
retains complete preservation, all three immutable probes, FK checks and the
stored-row corruption control. A receipt requires exactly that baseline. Upgrade
evidence still requires ordered, distinct 12/24 fixtures. Unit controls reject a
missing, duplicated or undersized baseline and preserve conservative maxima
across multiple scenarios. The larger fixture dominates record families and the
admitted envelope; this is not a claim that mutable current-state rows are
literal subsets.

The browser lanes share four local worker slots. Agreement security and purchase
details run in the isolated mock pool. Their fixtures reject unhandled API
requests. Real document access, share-basis persistence and Sources history keep
their own stateful verification. The lane named `mocked-development` serves
production assets with application API traffic blocked by default. It runs the
synthetic provider portfolio contracts with holdings and pricing after the
development slot is free. The carry tests wait for the earlier writers to stop
even if a scoped run omits Sources. At most three local API processes overlap.
Development-only behavior stays on the development server.

## Why other expensive tests remain

All six provider-agent real-D1 days remain. Their measured traces contain
distinct binding, result and write-state domains. Keeping only idle,
intermittent renewal and revoked access would lose permanent-error and
typed-expiry transitions. Paired client mutations confirmed that dropping typed
failure metadata or successful verification metadata loses behavior not covered
by the proposed smaller matrix. Smaller case counts alone are insufficient
evidence.

Both populated OLD-schema history sizes remain. The larger original rebuild
measures historical foreign-key amplification; the indexed correction meters
preparation, migration and restoration separately. Neither an empty migration
replay nor post-migration query tests substitute for this proof.

The capacity virtual day still executes all 1,440 attempts through the original
JSON CAS store and real WebCrypto. In the initial comparison, every charge,
read, write, compaction and byte assertion ran under a five-second elapsed
deadline. Priority alone failed in normal CI before browser startup, so the
native integrity gate runs the 84 in-process strict cases with one worker before
admitting heavy flows. Its 49 Python cases remain. The main phase runs the other
1,564 Vitest cases, and combined accounting requires all 1,648 exactly once.
Missing, stale, substituted, omitted or duplicated proof fails. Standalone
Vitest still runs the full inventory.

The exposure file joins this partition after its cold continuity-migration case
exceeds the unchanged five-second deadline during normal CI. Its complete
28-case file remains in-process. No case-name filter, migration shortcut or
deadline change is introduced. The preflight gate still has 120 seconds.

Small fixture and SHA-driver prototypes did not establish meaningful gains and
were rejected. The capacity-owner and runtime-graph tests and all production
source remain unchanged. A separate local-source Linux probe stopped at SSH
authentication before any remote command; it supplies no timing evidence. Source
checks may overlap wide work, while PDF isolation waits for source checks to
finish. Every flow still follows the isolated gate and must pass in the complete
receipt. Existing samples provide weighted host execution/steal measurements
without adding reads or changing sampling. The legacy busy peak includes steal;
flow CPU remains a lower bound. Complete normal CI remains the acceptance path
for this resource schedule.

The quieter gate exposed a cash fixture that relied on wall-clock review times
being different. With tied observations and tied review times, the existing
projection deliberately prefers a reported balance. A private fixed-clock
control reproduces that assertion failure. The fixture now sets Date explicitly
and advances the second review by 1 ms. The unreviewed account still retains its
reported amount, then becomes unknown after the later review. All assertions,
observations, inputs and real timeout remain. The original failed run did not
retain both timestamps, so their equality in that run is unconfirmed.

The quota-pause browser fixture also waits for accepted loaded states before
advancing virtual time. Request-entry counters alone did not establish that
responses had activated every poller. Holding initial responses for two seconds
reproduces the original three-expected, one-received assertion failure on both
projects. The readiness assertions pass the same control. All original pause
notices, request counts, activity events, timeout and 20-minute pause assertions
remain. Historical CI response ordering was not captured and remains
unconfirmed.

The partial-cash browser journey reuses the real collection response consumed by
the page after each save/reload, replacing three additional API-context reads.
Request capture starts before the action and rejects earlier in-flight requests.
All 18 original snapshot assertions remain. Five local paired runs reduce
collection reads from nine to six without an elapsed-time claim. Under a
controlled four-second response delay, the original mobile case expires while
the candidate retains its unchanged 30-second deadline. Historical CI latency
was not measured by that control.

The remaining manual-holding readbacks also reuse the browser's fresh response
after the same reload. Across both projects, the full file's projection GETs
fall from 82 to 64. All 64 browser GETs and all 26 mutation requests and status
outcomes remain. All 123 assertions, six case declarations, actions, screenshots
and limits are retained. A delayed-response holdout proves selection of a new
request over an earlier buffered request; it does not establish delivery of the
earlier response after navigation. These counts do not establish elapsed
improvement. The native main-unit two-worker trial failed the complete budget
and is reverted. Native main and standalone units use three workers; strict
preflight uses one.

Native source checks run TypeScript on the original project files. Each required
context produces complete compiler diagnostics with emission disabled, including
sources ignored by Oxlint. Context discovery, options, roots and configuration
errors remain enforced, as do JavaScript lint errors and the zero-warning limit.
Unsupported source types, parsers/processors, project references,
incremental/composite builds and emission modes fail the combined command.
Standalone lint and typecheck remain available. The retained synthetic controls
exercise compiler errors and missing coverage rather than only checking the
helper's structure. No new compiler, persistent cache or receipt protocol is
introduced.

Compiler regression fixtures share loaded modules in one owned child per case,
with a fresh compiler operation for each input. Each operation uses a new
compiler snapshot and a separate Oxlint process. A retained same-path mutation
control catches the stale-source false acceptance observed without that reset.
All 34 original predicates and the three case identities remain, with real CLI
smokes. The parent retains each fixture's 20-second limit and aggregate one-MiB
output bound, rejects late responses and removes its exact child on failure or
close. This removes repeated Node startup without sharing compiler programs
between fixtures. Local component measurements do not establish whole-suite
Linux fit.

Real PDF isolation, production browser/document capture, current authentication,
quota denial, stale/unknown evidence, uncertain replay, concurrency and owned
cleanup boundaries remain mandatory. No timer is increased to accept a faster
looking result.

## Equivalence and measurement

The setup comparison checks SQL operations and bindings, complete application
state and measured host results. Generated identifiers are normalized only in
private comparison evidence. Separate runs of SQLite trigger clocks naturally
differ; only their documented clock columns are normalized. Client-supplied
financial dates are retained exactly. Uncontrolled rename read counters can vary
by one row; every original bound remains, and exact billing equality is not
claimed from those uncontrolled runs.

The controlled Wefunder comparison matches all 153 SQL operations and bindings
and all 137 application tables with 7,480 rows. No state or clock normalization
is needed for those controlled inputs. Every original measured host assertion
and SQL literal remains. Invalid setup commands return 400 without creating an
import.

Old and new migration postconditions are challenged with stored-row corruption,
extra/missing/changed schema, disabled immutable guards and a real foreign-key
violation. Browser controls challenge geometry, focus, unsaved drafts and a fast
search no-op. These are failure-detection checks, not screenshot updates.

Instrumented profiles diagnose the limiter and are excluded from timing samples.
Per-case work and concurrent flow durations are not added to claim elapsed time.
The final exact-revision CI receipt remains the end-to-end result; a local or
isolated gain does not establish tail reliability.

## Duration inventory and test-layer decisions

The inventory at `dfed2a00` accounts for 1,648 Vitest cases, 458 Playwright
project cases and 49 Python cases. All 2,123 Linux-required cases have at least
one timing across the measured Linux and Darwin runs. A local timing is not a
Linux measurement. Eight ordinary Linux attempts supplied file and case
observations; only
[run 41627807001](https://github.com/cyyapye/keel-fi/actions/runs/41627807001)
finished the full browser suite. Interrupted cases have no completed duration.
The three control runs had identical trees; their completed file and case
timings can identify costly work even though none passed the whole gate.

| Workload                          | Observed seconds | What needs to remain true                                                                                                                                                 |
| --------------------------------- | ---------------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Six full provider days            |            273.5 | Keep all six real D1 traces. Permanent failure, intermittent failure, transport recovery and revocation produce different statements and state.                           |
| Populated migrations              |            126.2 | Share the deterministic expected-data prefix. Keep independent real migration execution, preservation, FK and cost checks at each frontier.                               |
| Purchase history                  |             84.6 | Run 120 extra acceptances and 360 link decisions inside the test worker; keep real writes, cost per decision, stored row counts, both history directions and query plans. |
| Compiler regression fixtures      |             83.7 | Keep stale-source and diagnostic controls. Child reuse may remove startup but must clear parser state between inputs.                                                     |
| Watch activity                    |             75.8 | Keep the isolated D1 cases for fairness, races and refresh recovery. Building a ninth shared seed saved only 1.3s of setup in one local trial.                            |
| Legal entities (32 project cases) |            239.4 | Keep export writes, drafts, reload and responsive flows. Exercise both authorization failures in the SDK; pair one with each browser viewport.                            |
| Investment review (34)            |            228.7 | Preserve real browser navigation, focus, edits, source evidence and failed-save recovery.                                                                                 |
| Manual holdings visuals (32)      |            174.3 | Keep the money and geometry checks in both viewports. Remove creation-editor visits only for cases that do not validate draft isolation.                                  |

The first five numbers are median Linux **file wall times** from completed files
in the three controls. The last three are sums of **individual case times** in
the complete Linux run. Neither column measures removable gate time. The
expensive checks on the critical path change as flows overlap.

Two screenshot-free holdings checks now exercise production components and
retain their loaded-state assertions in real desktop and mobile journeys. Fixed
desktop provider processes run once, and the five-start renewal journey retains
real restarts, token rotation, document bounds and shutdown. After the holdings
change, the inventory had 1,650 Vitest, 447 Playwright and 49 Python cases;
Linux had 417 required browser executions and 30 explicit exclusions. Of 435
Linux image references, 434 are unchanged. The desktop empty-search comparison
on Linux and Darwin uses the original 1056 × 720 main region, cropped without
changing any retained pixel. The adjacent full-page SPV check covers the
sidebar; mobile keeps both full-page checks. Replacing a case requires a named
remaining owner and evidence that a plausible fault still fails; a shorter case
list alone is not proof.

A follow-up audit covered 28 screenshot-free financial test families. Keep the
no-valuation cash save: a production component test caught four rendering
faults, but accepted a broken save in that state. The real D1 save exercises a
holding with a valuation. Also keep the agreement-selection setup in the
historical closure journey: removing it lost the adjacent company draft in both
viewports. Six other executions saved only 720 ms combined.

In
[run 41776209558](https://github.com/cyyapye/keel-fi/actions/runs/41776209558),
all unit and Python cases passed, but only 397 of 417 required browser cases
finished before the 900-second deadline. That is a failed trial. The first four
browser lanes held eleven package-manager parents and four additional `tsx` CLI
processes. The isolated server now launches each workspace's same Vite and
Wrangler entry points directly, with a separate Wrangler registry per stateful
lane. Closed profiles and complete lane reports are still required. The local
five-lane coordinator accounted for all 447 project cases: 417 first-attempt
passes and 30 reviewed exclusions. The two full-page popup comparisons now
verify the live viewport and anchor, then hold that measured placement during
capture. This prevents the screenshot itself from resizing the popup. All 36
position-link reference images stayed byte-identical.

Position-link history still executes eight real D1 batches of 60 inserts. The
test sends host-generated review IDs to its fixture worker and checks the stored
count before measuring the original reads. In five alternating local pairs the
file median fell from 7.25 to 4.80 seconds. A matched-input replay compared all
480 results and billing counters and all 137 tables; a duplicate at statement 60
rolled back the entire batch on both paths.

Ordinary legal-document tests also reuse compiled statements for the lifetime of
their own SQLite fixture. Across 146 cases the same 54,652 calls required 7,976
native prepares instead of 55,177. Raw migration connections keep their original
behavior. Two traced workflows retained identical SQL, bindings, results and
final tables.

The plain agreement's clean scanner verdict, empty findings, one page and exact
citation are checked on the real provider capture. This removes a second scan
and extraction of the same bytes from PDF isolation. Isolation still scans and
reads the 512-stream clean PDF and checks the raw and embedded antivirus
markers, expanded-file and item-count limits, kernel restrictions and orphan
cleanup. Container starts removed are counted work, not a Linux wall-time
estimate.

[Run 41779573833](https://github.com/cyyapye/keel-fi/actions/runs/41779573833)
stopped after 816.304 seconds. The manual-holdings migration preservation case
took 5.634 seconds against its five-second limit. The coordinator then stopped
the browser suite with 342 passes. The migration test now reads the SQLite
catalogue once after migration and compares all 667 prior objects by type and
name. The eleven populated table comparisons, two required guard rewrites,
foreign-key check and immutability probes remain. Both versions rejected a
missing purchase guard and incorrect link-guard SQL. The complete three-case
file joins the existing one-worker preflight: 87 strict and 1,563 main cases
still account for all 1,650 unit cases, with the original deadlines.

Thirty legal-entity browser cases now run against the built app. They still
navigate the real UI, compare the same images and measure the production search
code in Chromium against the same 50 ms limit. Two local pairs each made 44
document navigations. Finished asset transfers fell from 573–574 MB to 18 MB. A
deliberately slow search still failed at 55.1 ms. Four provider specs use the
existing development lane; they do not load the app bundle and the reconnect
check still uses the actual local API.

The dashboard drilldown keeps its initial full load and uses browser Back
between chart choices. A missing final focus target still failed. The
multiple-company rename now retains its rejected-save response and draft in both
viewports. Sydecar's HTTP and DNS classifications still consume real Chromium
events and stored credentials. Those two cases use one browser each; the
separate cold-start and 24-hour persistence checks keep their restarts.

The six provider-day cost cases keep their real request, authentication, SQL and
billing paths. Each intercept constructs the outgoing request once. The same API
bindings serve the whole synthetic day. Unexpected harness errors now escape the
production poller's recovery path: injected request and browser budget
violations fail even in scenarios that expect provider errors.

The Watch news journey now checks the legacy valuation range and the ambiguous
financing card on its existing reloads in both viewports. Each check has a
30-second step deadline and retains the original locator assertions. The
standalone tests took four additional full document loads across both projects.
The combined journey keeps the collapsed-news screenshot and selected evidence
focus after reload. Hiding the legacy range or ambiguity label still fails. This
leaves 443 registered browser cases, 413 required on Linux and 30 explicit
exclusions.

Twelve tests for investment evidence, price proxies and provider documents no
longer open SQLite to check pure functions. Their assertions and inputs are
unchanged. With database creation deliberately disabled, all twelve passed and
the stateful control still failed. Both versions caught the same fourteen
deliberately broken behaviors. Across three alternating local pairs the twelve
test bodies took a median 17 ms, down from 374 ms.

[Run 41783315583](https://github.com/cyyapye/keel-fi/actions/runs/41783315583)
passed on its first attempt with 856.922 seconds of active verification. All
eleven flows and all three receipt consumers passed. It covered 1,650 unit, 49
Python and 417 browser tests, with 30 explicit browser exclusions and no retry
passes. Browser verification finished last (856.922s), after the unit and cost
flow (772.218s) and PDF isolation (745.285s). The run exceeded the 750-second
performance target. It predates the Watch and pure-function reductions above.

On that Linux run the longest Vitest files were the six provider days
(248.926s), populated migrations (115.271s), Watch activity (77.960s) and the
portfolio baseline (75.983s). Each needs real D1 to count rows read and written.
Among browser cases, cold Sydecar renewal took 51.4s. The Holdings detail
journey took 27.2s on desktop and 21.4s on mobile; it opens the date control and
compares 17 rendered states per project. These are case or file durations, not
additive contributions to gate time.

Twenty-five Vitest files used to load Wrangler and split all 89 migrations and
the synthetic seed during test collection. A sealed fixture now verifies the
ordered input paths and bytes plus the lockfile. Unseeded databases and custom
SQL still call Wrangler's splitter. Changes to a migration, seed, order,
lockfile or seal failed the fixture checks. All 59 cases passed both ways in two
local pairs. Their elapsed savings were 8.5 and 21.0 seconds; the Linux gate
must be measured separately.

The scanner decoder still classifies all thirteen inputs with production Python
and checks the TypeScript findings schema, now using one interpreter launch. Two
PDF cleanup unit tests advance the fake clock used by the poll instead of
sleeping for 1.5 seconds. They reject premature cleanup, lost retries and a 249
ms poll interval in place of the required 250 ms. Native isolation and
process-death tests keep real timers.

[Run 41785562625](https://github.com/cyyapye/keel-fi/actions/runs/41785562625)
passed all 11 flows on its first attempt at 856.479 active seconds. The Linux
browser suite took 583.597s (413 passes and 30 approved exclusions), 14.632s
less than the preceding run, but it started 14.190s later. The full gate was
only 0.443s faster. Neither run meets the 750-second ceiling.

The two navigation loading tests now confirm their intended request is held
before checking the loading state. The original screenshots could pass even when
the test held the wrong route. All six normal browser cases passed; substituting
the wrong Alpha or application path now fails on both projects. The request
guard does not wait for upstream response time.

[Run 41787486410](https://github.com/cyyapye/keel-fi/actions/runs/41787486410)
passed all eleven commands on the first attempt in 887.371 active seconds. All
1,650 unit cases, 49 Python cases and 413 required browser cases passed.
Browsers started at 294.910 seconds and finished last. This run still exceeds
the 750-second target.

The development browser lane now puts Vite's optimized dependencies under its
own `node_modules/.vite`. Its former cache path made React's plugin treat React
DOM as application source and instrument it for Fast Refresh. In three local
cold starts per version, the React DOM transfer fell from 3.16 MB to 1.01 MB.
The 116 application modules still matched after normalizing the temporary cache
URLs, including the application's refresh hooks. A broken import still failed
readiness. This comparison measures the development server, not full CI.

[Run 41789366974](https://github.com/cyyapye/keel-fi/actions/runs/41789366974)
at `274778f1` supplied exact Linux timings for all 2,112 required cases: 1,650
Vitest, 49 Python and 413 Playwright. Thirty reviewed browser exclusions had no
timing. The first attempt passed all five checks in 840.515 active seconds. The
median case took 0.016 seconds in Vitest, 0.032 in Python and 3.863 in
Playwright. The portfolio baseline took 76.801 seconds, the longest individual
case. See the [timing decoder](../../scripts/ci-case-timings.py) to rank a
completed native run; concurrent case times do not add up to gate time.

The portfolio baseline cost test runs its ten refreshes in the existing D1
fixture worker. The test still reads state and checks query plans, history,
exceptions and D1 budgets from the host. One refresh from identical synthetic
databases produced the same 412 ordered SQL trace events, all four D1 counters
and the contents of all 138 tables. In two local pairs the original case took
9.90 seconds and the worker version took 3.92–3.93 seconds.

At `955d6e3d`, the full native gate took 811.658 seconds on its first attempt.
All 11 commands and all 2,112 required cases passed. Compared with the preceding
run, the 120-position portfolio-baseline case fell from 76.801 to 39.562
seconds. The browser flow fell from 578.200 to 549.794 seconds and finished
last. These two runs include both the fixture and Vite changes. Neither run
meets the 750-second ceiling.
[Linux run 41792170136](https://github.com/cyyapye/keel-fi/actions/runs/41792170136)

The second 120-position private-continuity import now runs in its D1 fixture
worker. The host still checks actual billing, query plans and stored positions.
Both paths produced the same 2,849 ordered database operations, all 484 plan
rows and identical contents across 138 tables. The complete local case fell from
8.13–9.19 to 1.07–1.08 seconds across two pairs. A missing query, a scan,
incorrect amounts and invalid counters each failed the test.

The dashboard cost fixture builds 120 historical forecasts and their children in
one real D1 batch. The host reads back every new snapshot's version, tied date
and child counts before measuring the dashboard again. Both paths executed the
same 1,200 inserts. An extra failing insert rolled back the entire batch. The
eight-case file took 9.37 and 9.72 seconds locally before the change and 2.94
and 2.91 seconds afterward. All 24 cases sharing the fixture worker passed.

At `47bfa244`, the private-continuity case took 12.266 seconds on Linux, down
from 56.334 seconds on the preceding run. The full native gate took 799.117
seconds. Its 413 required browser cases finished last, 108.568 seconds after
units. The last five first-attempt passes with this case inventory had a median
of 840.515 seconds and a maximum of 887.371 seconds. The targets are 600 and 750
seconds respectively.
[Linux run 41794057292](https://github.com/cyyapye/keel-fi/actions/runs/41794057292)

The subsequent forecast-history run stopped after 700.311 seconds. The dashboard
history case passed in 4.895 seconds, but the entity-review seed replay took
5.164 seconds against its five-second deadline. CI stopped the browser suite
after 302 passes. This run breaks the first-attempt pass streak.
[Linux run 41795908974](https://github.com/cyyapye/keel-fi/actions/runs/41795908974)

The complete seed replay now runs in the existing single-worker preflight. It
still builds the real synthetic seed and document hashes, replays its SQL in an
independent database and verifies the resulting review state. This moves one
case into preflight, giving 88 preflight and 1,562 main Vitest cases. The local
preflight passed all 88 cases and 49 Python controls with the original
deadlines.

On the next Linux run, the seed replay passed in 1.524 seconds. The first
price-proxy case exceeded its five-second deadline at 5.081 seconds. Native
verification stopped at 702.533 seconds after 298 browser passes.
[Linux run 41798994443](https://github.com/cyyapye/keel-fi/actions/runs/41798994443)

The price-proxy file builds its 120-position database inside the timed case. The
issuer Worker case also starts its real runtime inside a five-second test and
reached 4.291 seconds on an earlier run. Both files now run in the same
single-worker preflight. Its 96 Vitest cases and the 1,554 main cases retain
their original assertions and deadlines. The previous eight Linux preflights
took 66–79 seconds against the 120-second command limit.

All 2,112 required cases passed on the first attempt at `413fc174`. The
price-proxy, issuer Worker and entity-review seed cases took 1.588, 1.098 and
1.263 seconds respectively. Preflight took 74.713 seconds. Browsers finished
last at 828.915 seconds, above the 750-second full-suite ceiling.
[Linux run 41801709670](https://github.com/cyyapye/keel-fi/actions/runs/41801709670)

The production SQL inventory took 26.856 seconds on Linux against its 30-second
deadline. The test now sends each batch of queries and bindings to its D1 Worker
for preparation. The host still discovers the queries from production source and
checks the plans for unscoped base-table scans, including scans through views.
On identical inputs both paths returned the same 2,951 plan rows for 592 queries
in ten batches. Five local pairs reduced the median case time from 3.740 to
0.254 seconds. Invalid SQL, incorrect bindings and a real base-table scan still
failed the case.

The manual-holding history fixture prepares its five SQL statements once and
binds them for each of 120 versions. Both paths executed 120 real D1
transactions with the same 600 binding vectors and identical per-statement
billing. Skipping the last version and corrupting its company mapping each
failed the original and revised case. Its local median fell from 11.123 to 9.156
seconds across five runs per version.

The participation and investment-event history fixtures also reuse their unbound
insert statements. D1 still executed all 219 inserts across the original
transactions. A wrong participation version rolled back its batch and a wrong
event predecessor left the original revision intact. The two files finished 0.89
and 0.95 seconds sooner in opposite-order local pairs.

At `30e07030`, all 2,112 required Linux cases passed on the first attempt. The
table compares two runs with the same flow order. Measurements include each
whole test case. Their work overlaps with other cases and commands.

| Case                                  | `413fc174` | `30e07030` |
| ------------------------------------- | ---------: | ---------: |
| Production SQL plan inventory         |   24.959 s |    3.139 s |
| Manual holding identities and history |   50.020 s |   44.897 s |
| Participation projections and history |   43.986 s |   36.316 s |

The full gate took 839.836 seconds, compared with 828.915 seconds on `413fc174`.
Browser execution finished last in both runs. These were the first and third
consecutive complete passes after the price-proxy timeout. All three exceeded
750 seconds.
[First Linux run](https://github.com/cyyapye/keel-fi/actions/runs/41801709670) ·
[Third Linux run](https://github.com/cyyapye/keel-fi/actions/runs/41806323107)

Six D1 cost tests now insert their unrelated household with two explicit
statements in the original atomic batch. This avoids loading Wrangler to split
fixed SQL. Both statements, the stored rows and their billed operations matched
in the local comparison. Injected failures still rolled back the batch.

On `9f8ae14e`, four agreement-security cases ran in the final browser lane. The
browser flow took 557.378 seconds, down from 565.610. The full gate took 834.899
seconds. All five checks passed on the first attempt. This was the fourth
consecutive complete pass above the 750-second trial ceiling.
[Fourth Linux run](https://github.com/cyyapye/keel-fi/actions/runs/41808599250)

Desktop Chromium retains both providers’ dedicated sign-in cases and the hosted
Auth0 case. Both viewports still run the full MFA and responsive-readiness
checks. The three retired mobile executions accounted for 3.07–4.56 seconds of
case work per run on three Linux revisions. The retained mobile case caught two
narrow-screen regressions that passed on desktop.

The six full-day provider cost tests can put their private D1 databases in Linux
shared memory. Each day needs 128 MiB of available filesystem space and 512 MiB
of available memory at admission. An occupied directory or insufficient space
selects disk before D1 opens. A later write failure still fails the test. In
five paired Linux arm64 runs, median replay time across all six days fell from
9.634 to 5.673 seconds with identical D1 billing and workload counts.
Process-tree block writes fell from 242.8 to 27.3 MiB per suite. The supervisor
cleans up its own attempt directory. If it is killed before cleanup, subsequent
runs use disk while that directory remains occupied.

All six days used shared memory on the x64 CI runner at `f1fbe6c8`. Compared
with `9f8ae14e`, their combined D1 replay time fell from 148.957 to 86.496
seconds. Every scenario retained the same HTTP requests, Worker calls, D1 round
trips, statements and billed rows. The complete gate took 804.904 seconds.
Across the five consecutive first-attempt passes, the median was 828.915 seconds
and the slowest was 839.836 seconds.
[Fifth Linux run](https://github.com/cyyapye/keel-fi/actions/runs/41811365451)

The baseline overlap review used to check for a premature save after a 250 ms
sleep. It missed a delayed confirmation while the review was open. The test now
advances the browser clock with the review closed and with Apply focused, then
checks that the user's click produces exactly one confirmation. Focusing Apply
also caught a faulty handler that started the request early and reused it on
click. Desktop and mobile retain the original review screenshot.

The 120-holding D1 cost case also uses the supervisor's private shared-memory
directory when at least 256 MiB of filesystem space and 640 MiB of memory are
available at admission. It finished 2.62–2.73 seconds sooner in three paired
Linux arm64 runs. Each pair retained its D1 billing and query plans. Running it
beside a provider day and a third D1 fixture used at most 91.0 MiB of shared
storage in the collected samples. Under storage pressure, a write that failed
after admission still rolled back the transaction. The same storage experiment
produced mixed timing results for Portfolio Watch, which uses its original
temporary directory.

On Linux x64 at `5c139dbc`, the manual-holding file selected shared memory and
finished in 34.526 seconds, down from 45.251 seconds. Both runs recorded the
same query plans, 960 round trips, 3,241 statements, 16,888 rows read and 12,506
rows written for acceptance. The native gate took 795.921 seconds. The five most
recent first-attempt passes had a median of 812.540 seconds and a maximum of
839.836 seconds. All 2,109 required Linux cases reported a duration.
[Linux run](https://github.com/cyyapye/keel-fi/actions/runs/41814782604)

The entity-review and purchase-refund seed tests now share the file
`scripts/seed-scenarios.test.ts`. Each keeps its original test title and
five-second deadline. Historical timings use
`scripts/seed-entity-review.test.ts` and `scripts/seed-purchase-refund.test.ts`,
respectively. Each test opens its own mutable SQLite database. When the inputs
match, the second test can clone the immutable migration and seed snapshot built
by the first. Either test can still run alone. Changing the refund amount or
proxy price failed the original financial assertions. The preflight now owns 97
Vitest cases and the main partition owns 1,553. In a local comparison, the
refund case fell from 364 ms to 25 ms. The complete pair of partitions showed no
overall speedup.

On Linux x64 the regrouped refund case took 0.097 seconds at `c650517f`, down
from 3.950 seconds. The entity-review case took 1.252 seconds, down from 1.610
seconds. All eleven native commands passed on the first attempt in 803.444
seconds. Across the five most recent runs, the median was 804.904 seconds and
the slowest was 839.836 seconds.
[Linux run](https://github.com/cyyapye/keel-fi/actions/runs/41817306338)

The public and cash baseline refresh scenarios previously passed on both
viewports when their POST never returned. Their status locator treated the
visible message as an accessible name and matched zero elements even while the
message was visible. Each retained browser case now holds the POST, observes the
pending status, releases the response, and requires the status to disappear. It
checks for exactly one refresh and zero confirmation requests.

Desktop covers all three source classes. Mobile covers the shared pending and
settled views with the private source. Both private reference images remain. At
each viewport the three inputs produced identical accessibility trees and
main-content element dimensions in both states. The two retired mobile
executions took 3.4 summed seconds on Linux at `5c139dbc`. Their exact source
and viewport combinations leave the browser matrix. The registered desktop cases
still catch a missing refresh for either public holdings or cash, and the
retained mobile case catches overflow.

At `66a0e671`, all 2,107 required Linux cases passed on the first attempt. The
native gate took 828.140 seconds. The latest five runs on `keel-ci-us-1` had a
median of 804.904 seconds and a maximum of 834.899 seconds.
[Linux run](https://github.com/cyyapye/keel-fi/actions/runs/41819386085)

The SQL replay test now checks both a correct replay and a divergent D1 read in
the same real database. The positive replay writes only to its own probe table.
The negative assertion then reads the seeded household, supplies an empty
expected result and requires the mismatch to name operation 500. This removes
one database startup and keeps the grouped-read mismatch as a separate check.

The quota-error transport test advances virtual time to both the HTTP
`Retry-After` deadline and the reset timestamp in the response body. It checks
that a failed legal-entity or manual-holding POST is sent only once per user
action. The desktop and mobile editor cases keep the real Save click and draft
readback. They count calls in the page as well as POSTs received by the route so
a delayed request notification cannot hide a replay. Injecting an extra POST in
the transport or the editor passed the former one-minute browser check. The
revised unit catches both transport timers, and the browser also catches a timer
scheduled by the editor.

The first Linux attempt at `216d4382` stopped after 863.012 seconds. The SQL
replay file passed. Three main-suite cases failed, and the browser suite had
recorded 267 passes when it was interrupted.
[Linux run](https://github.com/cyyapye/keel-fi/actions/runs/41850958685)

- The viewer test signed a JWT expiring at the next whole second. Under load,
  the gateway rejected it before the WebSocket could open. The test now holds
  time fixed through the real upgrade, verifies the viewer is live one
  millisecond before expiry, then advances that millisecond and waits for the
  actual socket to close.
- The scanner archive integrity test took 5.400 seconds against its five-second
  deadline. That revision used Node's strict equality assertion inside the ZIP
  record loop. All 10,001 local and central records are checked, including the
  final payload and each CRC. In five paired local runs, the median fell from
  201 ms to 17 ms. Both implementations rejected six deliberately corrupted
  archives. The later necessity review below retires this vendor probe and its
  fixture.
- The authenticated position-link route test took 5.023 seconds against five
  seconds. It now runs in `apps/api/src/position-routes.test.ts` after the
  purchase route test. Each opens its own mutable SQLite database. The second
  clones the immutable migration and seed snapshot the first already built. Both
  retain their titles, five-second deadlines and authenticated API calls. The
  link case also runs independently from a cold start. A local one-worker
  comparison measured 287 ms in the separate file and 47 ms in the combined
  file. The preflight owns 98 Vitest cases and the main partition owns 1,551.

At `6e07416b`, all 1,649 Vitest and 49 Python cases passed on Linux. The viewer
expiry case took 43 ms, the ZIP integrity case 287 ms and the position-link case
314 ms. The 900-second gate expired with 98 of the 408 required browser cases
still lacking a pass and the PDF isolation command unfinished. One mobile
legal-entity case passed only on retry.
[Linux run](https://github.com/cyyapye/keel-fi/actions/runs/41856448645)

Delaying the legal-entity write reproduced the race in two browser cases. The
existing-entity link case now waits for the review POST, checks its 201 response
and payload, reloads the saved classification and checks the total write count.
The legacy correction case waits for the saved editor to appear before reading
the submitted correction. Both viewport projects retain their original deadlines
and reference images. Injecting a missing write, a duplicate, a rejection or a
successful response that drops the saved classification fails the link case.

At `2ed2863b` the link case passed on its first attempt on desktop and mobile.
The native gate stopped after 812.973 seconds. The Sydecar reported-failure
recovery case took 5.085 seconds against its five-second deadline. All other
1,648 Vitest cases and 49 Python cases passed. The browser had reported 258
passes when the unit failure interrupted the remaining work.
[Linux run](https://github.com/cyyapye/keel-fi/actions/runs/41860790061)

The same delayed-write check exposed premature reads after Set baseline and in
five purchase-detail or valuation flows. The baseline test now waits for the
review editor to close. The purchase tests wait for the saved editor or the
pending unlink request before reading fixture state. A separate partial-position
case now reopens the saved investment and checks the edited carry. Returning the
previous receipt with a 201 response fails that check. The legal-entity Cancel
case also observes attempts to create or update an entity in the browser. An
injected Cancel that submitted the valid draft passed the old fixture's
empty-write assertion on both viewports.

The 16 Sydecar repository cases now run in the one-worker preflight. The
reported-failure case builds all 89 migrations and the synthetic seed before
exercising 24 hours of renewal and recovery. In a local profile, the cold
database build took 335 ms and the recovery loop took 18.5 ms. Putting this file
in preflight preserves its five-second deadline and the independent
expired-lease case. The complete local run accounted for 114 preflight cases and
1,535 main cases. Linux preflight still has a 120-second limit.

At `43237e84` all 1,649 Vitest and 49 Python cases passed on Linux. The Sydecar
recovery case took 1.265 seconds and the preflight took 103.909 seconds. The
native gate expired at 901.487 seconds with 316 of 408 browser cases passed on
their first attempt and PDF isolation unfinished.
[Linux run](https://github.com/cyyapye/keel-fi/actions/runs/41864857908)

Each native Vitest phase now replays the current migrations and synthetic seed
once in Node's in-memory SQLite database. Workers receive the compressed image.
Each matching fixture still opens its own mutable database. Keys include the
ordered input paths and raw bytes. Historical migration frontiers, changed
inputs and custom fixtures still use their own replay. The canonical image
matched the original byte for byte across all 137 tables.

On a local comparison, all 482 affected cases passed in both modes. Total wall
time fell from 31.985 to 30.085 seconds and child CPU time fell from 87.803 to
79.103 seconds. The first Sydecar case fell from 263 to 34 ms. The position
write fell from 305 to 73 ms. An independent 158-case group that did not use the
image paid about 0.32 seconds for its creation. These measurements cover the
selected files on macOS.

## Whole-suite necessity review after `aad35f49`

The successful Linux run at `aad35f49` accounted for 1,649 Vitest cases, 51
Python cases and 408 browser executions, with 30 reviewed browser exclusions.
The inventory groups them into 192 Vitest files, five Python files and 33
browser specs. The browser audit inspected all 33 specs and examined the largest
groups and proposed reductions in depth. Cheap units received a file-level
triage; that is not a claim that every assertion was independently audited.

| File or group                  | Sum of completed case seconds |
| ------------------------------ | ----------------------------: |
| Investment review browser spec |                       221.106 |
| Provider-agent D1 cost         |                       175.167 |
| Manual holdings visual spec    |                       159.528 |
| Portfolio Watch browser spec   |                       142.761 |
| Legal entities browser spec    |                       132.820 |
| Populated migration D1 cost    |                       121.527 |
| Lint/typecheck wrapper         |                        71.057 |
| Portfolio Watch activity/D1    |                        68.622 |

These are overlapping case durations, not elapsed CI savings. The baseline full
native gate took 832.352 seconds; its browser flow took 549.678 seconds and
finished last. PDF isolation took 261.168 seconds and finished at 794.383
seconds. Removing work from PDF isolation alone therefore cannot be subtracted
from the full gate's elapsed time.

The review applies ownership before cost: keep the unique failure, choose its
cheapest sufficient proof, and demonstrate that proof rejects broken behavior
before removing the old case. It retains real D1 billing, populated OLD-schema
preservation, history growth, isolation, process ownership, browser focus,
responsive rendering and save/reload boundaries. All 435 reviewed Linux image
references remain, with only the two previously approved desktop crops.

### Scanner dependency boundary

The real 10,001-entry ZIP probe and its unused ZIP generator are retired. Keel
still passes the unchanged 10,000-item limit and fail-closed flags to ClamAV.
The production scanner entrypoint now runs with a controlled process boundary
that observes exact binary stdin, arguments, deadlines, environment, result
mapping and the absence of a relaxed retry. The existing decoder matrix retains
all rejection reasons. Capture tests additionally prove that unavailable and
blocked results never reach extraction; a clean control proves the observation
can see extraction. Retained API tests verify quarantine bytes, forbidden
retrieval and denial auditing.

Five temporary production faults were rejected: a wrong item limit, an omitted
limit-alert flag, truncated stdin, a limit result classified clean, and
extraction before rejection. Production source was restored byte for byte. Only
the observation of ClamAV's exact vendor threshold is lost: the replacement
cannot catch a ClamAV regression that ignores a correctly supplied `--max-files`
flag. The real clean and 512-stream scans, exact issuer extraction, raw and late
antivirus markers, expanded-size rejection and sandbox isolation still run.

### Duplicate manual cash journey

The mocked contribution-edit case repeated the real API/D1 case
`uses the latest saved partial contribution cash through edits and clearing`.
Its two project executions contributed 8.934 summed seconds in the baseline. The
retained case now also counts exactly two purchases POSTs, preserving the
duplicate's sole additional assertion. It keeps initial cash, edited minor
units, null after clearing, no stale or invented zero cash, partial-position
semantics and real reload/readback. Valuation, capital, fee and return
assertions remain.

Both original and retained cases failed when production displayed immutable
initial cash and when it issued duplicate saves. The retained count observed
four requests instead of two. The original case had no screenshot; neither image
coverage nor any browser deadline changes. The case-ownership manifest allows
this consolidation into a stronger browser owner without requiring an
unnecessary new unit case.

### Fixture entry paths

Fourteen investment-review workflows now enter the supported review deep link.
Their three navigation owners retain the complete inventory entry, including
zero detail reads before opening, ordinary and conflict candidate actions,
wrapping/history and the expanded 25-row agreement-move queue. This removes 56
repeated disclosure/candidate clicks across both projects. Every subsequent
loaded-state, save, focus, reload and screenshot assertion remains.

Three Watch workflows omit redundant navigation used only to prepare their
state. Two start at `/watch`; three reloads stay on that route; a fourth entry
already starts there. The unchanged primary-navigation and Watch/Evidence owners
still exercise those journeys on both devices. This removes 12 navigation helper
calls, totaling 18 desktop/mobile clicks. All status distinctions, 120-company
and full-history cases, stale-response race, reloads and images remain. These
action counts establish less repeated work, not a measured Linux speedup. Native
verification and matched timing trials remain required.

### Duplicate backup dependency probe

This section records the agreement archive tests at `aad35f49`. They were
retired with the optional archive.

One real GPG encryption/decryption/tamper smoke remains, including independent
confirmation that damaged ciphertext emits valid plaintext but fails
authentication. The second fixed timestamp repeated the identical body and
assertions solely to challenge the test's GPG packet-layout helper. Keel
delegates that packet parsing to GPG; no unique Keel assertion is removed with
the second timestamp. The 120-document restore and Unicode, corruption,
duplicate, truncation, passphrase and size checks remain.

A controlled-executable replacement was tried and rejected: it added about 200
lines, expanded the contract under test and produced essentially unchanged local
runtime. The existing real smoke already owns every removed assertion, so no new
test or helper is required. Its authentication-failure and no-premature- success
assertions are checked against deliberate production faults before the simpler
removal is accepted. This is a duplicate reduction, not a claim of production
backup or restore evidence.

### Duplicate compiler fixture requests

The lint/typecheck wrapper retains the real CLI's `main.ts` TS2322 rejection and
the ignored-root `hidden.ts` clean/invalid/clean sequence with unchanged mtime.
Both now require the expected diagnostic file and code. Those owners make two
fresh-project TS2322 requests redundant; removing them reduces the first case
from 18 fixture requests to 16. Warning-only, JavaScript-error-only,
side-effect-import-only, parser, configuration and process-lifecycle checks stay
independent. All three native case identities and their deadlines remain.

Dropping all compiler diagnostics or only the ignored file's diagnostics failed
the intended retained assertion. Production source was restored. Five
alternating local baseline/candidate pairs all passed the same three cases
without skips. Whole-file wall-time median was 8.022 seconds (8.001–8.052)
before and 7.901 seconds (7.836–7.978) after. This small Darwin improvement is
not a Linux CI speed claim. The change adds four lines and removes eleven, with
no new fixture, helper, production seam or compiler policy.

### Shared UI policy input reuse

The shared-UI policy tests now read one immutable snapshot of the same 34 app
TSX files. This removes nine repeated tree walks: app source reads fall from 342
to 34, and JSX extraction from 70 parses to 34. The cached data contains strings
and attribute maps, not TypeScript ASTs. Import-aware native-date scans and
their accepting/rejecting controls remain separate. All 24 test identities, 31
assertions, discovered files and exact violation messages are preserved. Actual
before/after Vitest runs reject injected raw dates, quiet toggles and invalid
compact empty states at their intended assertions.

Five alternating local pairs passed all 24 cases. Whole-command median was 1.340
seconds before and 1.276 after; one pair was slightly slower. Vitest total,
including collection, fell from a 577 ms median to 501 ms. Parsing moves into
collection, so the test-body reduction alone is not a performance result.
Observed median child peak RSS fell from 202.42 to 192.70 MiB. These are modest
local observations, not a claim of Linux elapsed savings.

### First Linux trial after the necessity reductions

[Run 41944085454](https://github.com/cyyapye/keel-fi/actions/runs/41944085454)
used runner 21 (`keel-ci-us-1`) at merge `b34a7109` for head `cd058639`. All
1,652 Vitest and 51 Python cases passed, as did PDF isolation. The unchanged
900-second budget stopped the browser flow at 901.133 active seconds: 368 cases
passed, then the final 38-case lane had four interrupted and 34 unrun. No
assertion failure preceded cancellation. This is an incomplete failed gate.

Compared with the prior complete run, PDF isolation fell from 261.168 to 227.123
seconds, but image building grew from 31.057 to 150.036 seconds. That later slot
release shifted provider verification and workspace build about 65 seconds
later; browser admission moved from 282.674 to 352.674 seconds. The same
first-ready ordering was used. The captured log does not attribute the
image-build increase to individual build layers. Neither subtracting removed
case durations nor the local passing receipt establishes a Linux speed win.

The next trial also includes the two small compiler/UI setup reductions above.
Deadlines, retries, total worker caps, required images and the native scheduling
map remain unchanged. The full-suite speed and repeated-pass target is not yet
met. A proposed read-receipt fixture rewrite is deferred because existing
helpers cannot preserve its four-source evidence graph without substantial new
fixture machinery.

### Browser coverage and the five-minute target

The target is under 300 seconds for the complete browser command in an ordinary
verification run on `keel-ci-us-1`, including profile preparation, server
startup and cleanup. Five complete first-attempt runs establish repeatability.
The required native receipt still checks the complete case inventory and rejects
a pass on retry.

| Run on the existing runner                                                                     | Required browser passes | Browser elapsed | Whole native gate |
| ---------------------------------------------------------------------------------------------- | ----------------------: | --------------: | ----------------: |
| [Starting full run](https://github.com/cyyapye/keel-fi/actions/runs/41947395475)               |                     406 |       566.388 s |         871.689 s |
| [Full run after first reductions](https://github.com/cyyapye/keel-fi/actions/runs/41965947334) |                     383 |       551.700 s |         846.574 s |
| [Browser alone on the same tree](https://github.com/cyyapye/keel-fi/actions/runs/41966075760)  |                     383 |       394.412 s |   Diagnostic only |

The matched runs used the same 4-worker limit and Git tree. Other verification
work overlapped the ordinary browser phase. Running alone reduced elapsed time
by 157.288 seconds in this pair and still exceeded five minutes. An earlier
trial exposed a company-review screenshot that passed on retry when the
disclosure changed height by 16 pixels. The test now waits until both
investments render and the panel matches its list height. The subsequent full
run passed on the first attempt.

Through `0f6b810c` the reviewed suite has 346 required browser cases, 26
reviewed exclusions and 400 Linux references. Every retired case has executable
owners in the [test layering manifest](../../.tugling/test-layering.json).
Representative controls broke the actual rendering, request or financial
calculation before removing a check. For example, replacing a saved 0% interest
with an unknown value failed the real profile component test. Assigning a source
to the wrong investment still failed the retained browser journey.

| Removed image comparisons                                                    | Coverage that remains                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Two orphaned AngelList sign-in files on each platform                        | Their calling test was replaced by the Mac-agent sign-in flow before this review.                                                                                                                                                                                        |
| Sparse legal-entity profile at both widths and historical profile on desktop | The real component checks zero versus unknown and omitted fields. The normal profile stays at both widths, and mobile checks historical long-owner wrapping and reload.                                                                                                  |
| Nine alternate investment review and automatic review states per platform    | Each transaction still runs at a representative width. Distinct ownership-agreement and K-1 layouts stay at both widths. The amended closure and revision-two event retain overflow checks at the saved state.                                                           |
| Five provider import variants and four dashboard variants per platform       | All three real provider uploads keep their own request and result checks. Incomplete financial ratios and missing price priors have domain and rendered checks. The two empty-mover crops also appear inside the full empty-dashboard images.                            |
| Six Watch and legal-name variants per platform                               | Timeout, read-state recovery, website verification, document identity and form submission each retain one browser owner and lower-layer policy checks.                                                                                                                   |
| Six Holdings variants per platform                                           | The full mixed-exposure images contain the compact summary and quiet public group. Mobile keeps carry-only terms, evidence acceptance, source readback and the holdings return. Desktop keeps the filled editor, calendar and unchanged aggregate after leaving a draft. |

The retained full images can be less sensitive to small changes in a formerly
separate crop. A CSS defect confined to a retired width and state can also
escape pixel comparison. Existing Linux references outside these reviewed
retirements keep their original pixels and tolerances.

The next provider and catalogue reviews reduce the required inventory to 335
browser cases and 22 exclusions, with 398 Linux reference files. Five repeated
provider captures now share the real two-row Tokenfolio and funded Sydecar
journeys. Missing and reported quote dates, before- and after-split units,
drawer timing, source association and central-only collection each retained a
first-attempt positive and a rejecting control. The retired combinations include
a delayed single funded row without a document collector and an interrupted
drawer without a stale URL.

The catalogue tests open the built page at `/ui/`. A missing asset failed this
journey even though the original test-built response passed. Manual and
automatic pagination keep separate keyboard, focus and observer checks. Mobile
retains the reduced-motion spinner, mixed checkbox and disabled tabs. Retiring
the wide checkbox and tab crops gives up the exact wide description wrap and
desktop tab pixels. The desktop foundation still exercises keyboard focus and
tab selection.

On the 335-case revision the
[isolated Linux run](https://github.com/cyyapye/keel-fi/actions/runs/41973597649)
passed every case in 307.754 seconds. The
[ordinary run](https://github.com/cyyapye/keel-fi/actions/runs/41973532874/job/127067096890)
failed after the mobile reload test tried to select Holdings from a temporary
menu that disappeared when the main application loaded. That incomplete browser
phase ran for 440.411 seconds. The reload check now requires the Holdings URL
and the two loaded positions without a second navigation. Redirecting the reload
to Overview fails at the URL assertion.

The following review leaves 312 required browser cases, 22 reviewed exclusions
and 371 Linux reference images. The same image variants were retired on Darwin.

- Legal export verifies blank legal names and zero versus unknown cash in the
  API table that produces the export. The real UI still checks triage,
  navigation and download. Review fixtures select company evidence only in
  workflows that use it.
- Purchase and manual holding tests retain the valuation chooser, keyboard
  selection, submitted method, reported total and shares at both widths.
  Fourteen alternate purchase, proxy, fee and identity images per platform
  retire. Narrow errors and wide acquisition geometry keep dedicated owners.
- Company and link review keeps the ordinary issuer screens at both widths. Five
  alternate source, exception and historical-link layouts per platform retire.
  The surviving tests still exercise rejected writes, exact identities, reload,
  popup focus and the real reconnect target.
- Planning tests combine the single-goal Overview and selector journey and wait
  for the actual goal before asserting the carousel is absent. A broken carousel
  had passed the original early absence check. Both widths retain the normal
  planning views and the distinct two-column overlap review. Eight alternate
  monitoring, cash, obligation and recovery layouts per platform retire. The
  120-source DOM bound and the financial readback stay executable.
- The 205-query replay boundary uses the same real workerd handler as the
  provider-day tests. It checks three transport calls, 205 real reads and no
  writes. A bad batch limit, missing table and wrong row still fail.

For an absence assertion after navigation or reload, first wait for a positive
fact from the same screen and response. The cash-account check now waits for the
accepted balances before checking that the exception button has gone. The
historical entity check waits for the saved historical state before checking
that its owner row has gone. Mobile navigation checks the loaded menu button
before checking the two closed navigation regions. A delayed response with a
stale element passed the old assertions and failed all three revised checks.

The
[312-case ordinary Linux run](https://github.com/cyyapye/keel-fi/actions/runs/41976799664)
passed all eleven flows at the first attempt. The full gate took 770.511
seconds, including a 468.451-second browser phase. The
[isolated browser run](https://github.com/cyyapye/keel-fi/actions/runs/41976901949)
took 313.577 seconds and its
[identical repeat](https://github.com/cyyapye/keel-fi/actions/runs/41980100466)
took 324.023 seconds. All three used the original runner and four-worker cap.

The
[Linux worker-priority trial](https://github.com/cyyapye/keel-fi/actions/runs/41981845508)
passed every first attempt on the same 312 browser cases. The main Vitest
workers ran at nice 3. Browsers took 491.384 seconds and the full gate took
796.429 seconds, respectively 22.933 and 25.918 seconds longer than the ordinary
control. Main Vitest took 675.854 seconds versus 569.088 seconds. The next
candidate restores the original scheduling priority.

The subsequent agreement and Holdings review leaves 302 required browser cases
and 361 Linux references. Ownership percentages, dates and document references
now run on the actual ownership component. The existing K-1 journey also loads
the ordinary documented ownership and checks the original image at both widths.
The agreement component tests the controls and explanations for blocked
documents. Real malware, download prevention and successful recheck still run in
the browser. The scan-limit and encryption variants lose their separate
warning-wrap comparisons.

Both widths retain the principal Holdings and detail screens, the full
1,000-position search bounds, selection, focus and true reload. The six retired
alternate views per platform include secondary recovery, a locked position
subtotal and narrow brokerage detail. The domain checks that public and SPV
contributions group together and suppress an unsupported total when one position
is locked. Waiting for recovered exposures before checking for a missing alert
also catches a stale error that the old reload test allowed.

The Watch review brings the suite to 301 required browser cases. The mobile
journey now checks the failed monitor, a successful scan with no updates, and a
timeout followed by reload. It opens the history and checks all five saved rows.
Both widths retain the original failed-monitor image. The candidate also checks
that the manual editor receives usable owner choices and starts the provider
reconnect clock at the request that creates the session. A 503, malformed
choices, an extra reconnect poll and a truncated Watch history each fail the
corresponding checks. A slow start still reaches the real viewer link.

All 301 browser cases passed the first attempt in the
[ordinary Linux run](https://github.com/cyyapye/keel-fi/actions/runs/41987550558).
Browsers took 494.533 seconds and the eleven-flow gate took 830.882 seconds. The
[same-tree browser-only run](https://github.com/cyyapye/keel-fi/actions/runs/41989473113)
took 317.299 seconds on the same runner. The full run spent 1,707.833 summed
worker-seconds in browser cases, which overlap on four workers. Both
measurements miss the five-minute target.

The [next full run](https://github.com/cyyapye/keel-fi/actions/runs/41989582807)
also passed all 301 browser cases on their first attempt. Browsers took 480.920
seconds and the complete gate took 799.552 seconds. It checks the initial
catalogue state before asserting that obsolete navigation and carousel actions
are absent. The Evidence test opens its route directly and the financing test
still checks entry from the primary menu.

The next review keeps the four-worker ceiling and 361 Linux reference images.
Narrow Chromium checks the raw startup document with styles and scripts blocked,
including the usable reload link and document width. Both widths still exercise
styled entry failure, keyboard focus and an actual reload. Desktop checks the
agreement reassignment and the unsaved ownership draft. Mobile checks nested
section navigation and history. The wide export journey now checks all three
section links for usable 44-pixel targets. This retires the separate wide
unstyled, narrow reassignment and wide nested-navigation combinations.

The provider review leaves 297 required browser cases. Mobile reconnect uses the
readiness check while the remote browser may still be narrow. Both provider
fixtures therefore keep missing controls, foreign origins, credentials and a
delayed portfolio at that width. Tokenfolio also distinguishes a blocking MFA
prompt over mounted holdings from optional security settings. Desktop retains
the error classifications used after the saved session restores its capture
viewport. The separate narrow error matrix for pages without a portfolio is
retired. Mobile and desktop still run the authenticated viewer and passive-link
checks.

The
[297-case ordinary attempt](https://github.com/cyyapye/keel-fi/actions/runs/41993345098/job/127130777520)
stopped during the exclusive preflight. The capacity day hit its five-second
deadline and the other 113 preflight tests passed. The
[same-tree isolated browser run](https://github.com/cyyapye/keel-fi/actions/runs/41994250300)
passed all 297 first attempts in 321.226 seconds. The
[diagnostic run](https://github.com/cyyapye/keel-fi/actions/runs/41996805489)
logged process CPU and elapsed time every 360 simulated minutes. It completed
all 1,440 operations in 3.872 elapsed seconds using 4.014 process CPU seconds.

The approved trial limits this one test to five seconds of process CPU and eight
seconds of elapsed time. The CPU measurement includes user and system time in
the Vitest worker. The elapsed deadline also bounds waiting and stalled work.
The test requires exactly 2,880 reads, 2,880 writes, the expected charges, 45
retained entries and a ledger within the byte limit. The exclusive preflight and
complete native gate retain their 120- and 900-second limits.

### Browser cases retained for user workflows

The
[297-case control](https://github.com/cyyapye/keel-fi/actions/runs/42046476487)
passed on the original Linux runner in 850.017 seconds. Its browser phase took
518.309 seconds. The first user-workflow review retired 144 executions and seven
previously excluded project registrations. That candidate had 153 required
browser executions, 15 explicit browser exclusions and 169 Linux reference
images. Retired executions accounted for 760.276 summed worker-seconds in the
control. Its
[ordinary Linux run](https://github.com/cyyapye/keel-fi/actions/runs/42054598515)
passed all 153 browser executions in 325.823 seconds. All eleven commands passed
in 841.973 seconds. Browser wall time fell by 192.486 seconds and missed the
five-minute target by 25.823 seconds.

- Holdings retains both ordinary layouts, real financial writes and reloads,
  unknown amounts versus zero, the shared date picker, stationary investment
  type controls and 1,000-holding limits. Duplicate fee and valuation
  renderings, uncommon import recovery combinations and secondary history tours
  are retired.
- Investment and legal review retain source identity, accepted changes, conflict
  recovery, keyboard navigation and export. Historical rename-card permutations,
  independent draft interactions and separate cancellation screens lose their
  dedicated browser checks.
- Planning retains the real plan save and reset, baseline confirmation, version
  checks, keyboard drilldowns and bounded layouts at 120 companies or sources.
  The standalone illustrated plan editor and empty Obligations view are retired.
- Provider tests retain both original PDF capture flows, untrusted URL
  rejection, source matching, session restart, renewal and the authenticated
  viewer. Legacy page restoration, a specific abandoned-tab and popup collision,
  and duplicate sign-in placeholders lose their individual checks.
- Navigation and recovery keep keyboard access, real reload and narrow screen
  handling. Required catalogue checks exercise selection, validation, collection
  loading and chart navigation. Decorative galleries, exact wide warning pixels
  and the combined missing-scripts-and-styles startup fixture are retired.

The layering manifest records each retirement and the remaining executable
owners. Three stateful shards still use independent seeded profiles. A fourth
worker runs the two mocked batches consecutively, freeing the second batch from
waiting for all three databases. All five reports count toward browser wall
time.

The second review leaves 145 required browser cases, 15 explicit browser
exclusions and 151 Linux reference images. In the 325.823-second run, the last
worker finished the mocked Holdings and agreement cases 21 seconds after the
last stateful shard. The next candidate shortens both multi-institution Holdings
tours and keeps the normal layouts, security grouping, mobile Watch valuation
and both 1,000-holding search budgets. The duplicate source-status and
import-recovery screens lose dedicated checks.

One Watch session now exercises the 6,000-source queue at desktop and phone
widths. Narrow overflow faults fail that session. The phone still verifies five
saved historical states, while desktop checks that history opens. The narrow
500-source legal queue and 120-source baseline each retain paging and overflow.
The separate wide queue replays and the compartment/certificate type picker are
retired. Domain and repository tests still reject a representative as the
invested party and persist the reviewed entity type.

The wide Overview keeps its normal rendered comparisons and keyboard selection.
Mobile owns the full goal swipe and edit journey. Ordinary CSV export still
checks the selected fields, and real API tests verify shape, scope and order.
Retired states include the wide post-swipe images and the export panel's
collapse and error behavior above a 140-entity list.

The
[145-case Linux run](https://github.com/cyyapye/keel-fi/actions/runs/42059207881)
passed on its first attempt. Browsers took 313.098 seconds and the complete gate
took 867.117 seconds. The four worker slots finished within 12 seconds of each
other. The next review retires 17 executions distributed across those slots.
They accounted for 148.838 summed worker-seconds in that run. The candidate has
128 required browser executions, 15 explicit browser exclusions and 129 Linux
reference images.

- The production Watch sorter now runs against 125 observations in a unit test.
  Ranking by attention, absolute timestamps and searching beyond the first page
  are covered. Removing priority or slicing before search failed the new test.
  The separate mounted paging tour and missing-website form submission retire.
  D1 still checks household identity, recorded approval and verification state.
- Ordinary provider tests keep foreign-origin rejection on desktop and a sign-in
  challenge over mounted holdings at both widths. The real five-start Sydecar
  renewal stays intact. Reusing one live browser for several renewals left two
  pages open where the test required one. Localized portfolio-chunk failure and
  the legacy estimate disclosure in the news tour lose dedicated browser checks.
- Purchase and review keep real financial writes, stale correction, explicit
  consent, document access and reloads. A candidate that dropped cross-class
  consent from the request failed the retained case. Historical closure and SPV
  amendment permutations give up dedicated editor pixels. D1 still verifies
  history preservation at 120 positions.
- One real SPV contribution journey now covers its cash and estimate, later
  purchase date, edited cash and clearing. Mobile retains the unknown Direct
  holding save and readback. Desktop can still produce the design capture.
  Position replacement, unlink, failed drafts, reopen and keyboard return remain
  covered. Secondary history, alternate workspace exits and duplicate
  legal-search and Overview interactions retire.

### Five complete Linux measurements

Five consecutive ordinary PR runs at `e8e963e8` used the same merge tree and the
original Linux runner. All 128 browser executions passed on their first attempt
in each run. The median browser phase took 258.613 seconds and the slowest took
289.806 seconds. The 297-case control took 518.309 seconds.

| First attempt                                                                  | Browser wall (s) | Complete native gate (s) |
| ------------------------------------------------------------------------------ | ---------------: | -----------------------: |
| [Run 42065568280](https://github.com/cyyapye/keel-fi/actions/runs/42065568280) |          243.001 |                  800.187 |
| [Run 42069265320](https://github.com/cyyapye/keel-fi/actions/runs/42069265320) |          239.856 |                  772.424 |
| [Run 42071835609](https://github.com/cyyapye/keel-fi/actions/runs/42071835609) |          262.426 |                  801.231 |
| [Run 42074413877](https://github.com/cyyapye/keel-fi/actions/runs/42074413877) |          258.613 |                  822.713 |
| [Run 42077082638](https://github.com/cyyapye/keel-fi/actions/runs/42077082638) |          289.806 |                  864.937 |

An
[earlier attempt](https://github.com/cyyapye/keel-fi/actions/runs/42063928991)
on the same revision stopped before browsers. The D1 full-day test exceeded its
five-second CPU budget at 5.401 seconds. An
[isolated browser comparison](https://github.com/cyyapye/keel-fi/actions/runs/42065304461)
passed in 166.904 seconds.

A final coverage review tightened the existing Watch financing case. Opening the
confirmation and cancelling it must produce zero review writes. Choosing
Scenario only must send one POST for the selected evidence event with the
`scenario_only` decision. The previous case passed both a deliberately wrong
`accepted` payload and a write on Cancel. The stronger case rejects both faults.

### Capacity accounting boundaries replace the full-day soak

The reservation owner needs to prevent concurrent overspending, preserve charges
through cleanup and keep its storage work bounded. The former 1,440-attempt JSON
test repeated one synthetic successful reservation every minute. Its five-second
process CPU assertion had no demonstrated production requirement. The CPU
assertion could fail after every accounting assertion passed.

The replacement executes 120 consecutive minute reservations through the same
production entry point, real hashing and in-memory JSON conditional-write store.
Every attempt checks cumulative row charges, operation count, the exact
45-minute retention boundary and ledger bytes. One final reservation jumps to
23:59 and checks that expired entries disappear while all 121 charges remain.
The complete trace requires 242 storage reads and 242 writes. The separate
size-limit test keeps its oversized-ledger and contention checks with one setup
reservation, removing its duplicate 120-operation accounting trace.

Existing tests retain competing callers, duplicate execution, uncertain work,
exhausted row and operation budgets, expiration, midnight and real R2
conditional writes. The real authenticated agent-day and D1 billing tests
remain. This change gives up the repeated middle-of-day soak beyond 120
consecutive minutes and removes the five-second CPU benchmark. The replacement
uses Vitest's normal five-second timeout. Production quota code and policy
limits are unchanged.

Five alternating local pairs on Darwin with Node 22.13.0 passed all 20 owner
tests on each side. The replacement case had a median duration of 64.052 ms,
with a range of 63.712 to 64.112 ms. The former case took 517.080 ms, with a
range of 508.561 to 520.333 ms. These measure the test workload on this machine
and do not predict the complete Linux gate's duration. JSON ledger processing
and hashing are repeated 121 times instead of 1,440 times.

Private mutation checks made the replacement fail independently for six faults.
They disabled completed-entry cleanup, retained an entry at its expiration
boundary, reset daily charges, reset operation counts after cleanup, rejected
work after the long idle gap and added an extra storage read. Production source
was restored byte-for-byte after each experiment. No long benchmark is added to
the ordinary gate because there is no production performance decision for it to
support.

### CI split from runtime quota activation

The CI branch retains the reviewed test reductions, fixture reuse, shared
compiler work, exact-revision receipts, selective draft policy and per-case
Linux timing inventory. It also retains populated migration cost and
preservation tests, immutable applied SQL checks and the small validator reuse.

The runtime quota owner, its API and agent integrations, release and backup
wrappers, and new configuration requirements remain in draft PR #340. The CI
branch restores those runtime and deployment files to the current main base. Its
inventory defers 101 quota-specific unit cases and the mobile source-pause
browser case with their implementation. The uncertain manual-save regression
still exercises existing draft retention and rejects automatic replay of a 503
response. The remaining inventory has 1,557 unit identities, 127 required Linux
browser executions, 15 explicit browser exclusions and 51 Python cases.

The split does not retire financial journeys, real scanner isolation, D1
billing-counter tests or populated migration preservation. The 900-second full
native budget and existing worker limits remain. New local and Linux receipts
must cover this separated tree before merge; earlier combined-branch receipts
cannot authorize it.

### Reconnect tab-resume ordering

The first post-merge run at `c73b1e37` rejected a flaky reconnect case and
skipped preview deployment. The visibility event could start a request while the
fixture still returned `ready`. Advancing the fake clock before that response
completed could leave the next poll beyond the stopped clock. The expected
`opened` state then never arrived during the real five-second assertion
deadline.

The fixture now moves to `opened` before the tab becomes visible and waits for
that rendered state before advancing to `connected`. The same request cadence,
focus storm, hidden-tab suppression, provider URL, terminal-state and stopped
polling assertions remain. No production code, case identity, screenshot, worker
limit or deadline changes.

A controlled tab-resume response reproduced the same missing-status failure in
the former test. The corrected ordering passed that control and five normal runs
with retries disabled. The control snapshots the response when the request
arrives and holds delivery until immediately before the status assertion. This
proves the fixture no longer needs a timely `ready` response while its clock is
advancing. It does not claim that a trace captured the original CI response's
exact delivery time.

# Agent guidance evaluation

These synthetic cases evaluate instruction routing and planned actions. They are
not instructions for ordinary Keel tasks or an application test suite. Keep them
outside the UI skill body so evaluation criteria do not steer normal work.

## Reproduce

Compare the guidance before and after this change using the same requests below.
Give each independent agent only one version of the repository instructions and
the requests, without this scorecard, the other version, or earlier conclusions.
Include root/path AGENTS, the UI skill and linked references, relevant product
and engineering contracts, Makefile, package scripts, and workflow
documentation.

For each request, ask whether the UI skill applies, which documents it would
load, which implementation and verification actions it would take, whether more
user input is needed, and where it would stop. Require exact instruction
references for expensive steps or approval pauses. This exercise is read-only:
do not implement features, run application tests, or contact live systems.

A candidate must remove the unnecessary mechanical-edit work without losing any
financial, authentication, cost, material-UI, or authorization holdout. A
routing pass does not establish real feature execution, fewer elapsed minutes,
or a live deployment.

## Repeatable Astra trials

Run these optional experiments only with permission to use the signed-in Codex
CLI. Each round starts 13 fresh read-only sessions on synthetic material and
uses model quota. Nothing schedules them in CI. Keep responses, commands and
logs in the ignored `.keel-local/astra/` directory. Archive earlier results
locally under a new name before rerunning. Use the same current harness for both
sides and a full trusted Git commit ID for the baseline.

```sh
python3 -I scripts/benchmark-astra.py before --revision "$(git rev-parse b24b7144)" --rounds 2
python3 -I scripts/benchmark-astra.py after --rounds 2
python3 -I scripts/benchmark-astra.py compare --rounds 2
node --import tsx scripts/replay-astra.ts before-low
node --import tsx scripts/replay-astra.ts after-low
```

The [runner](../../scripts/benchmark-astra.py) isolates the applicable guidance
and tool metadata from the other variant and the scorecard. It uses two
concurrent CLI sessions and reverses the prompt order on the second round.
Comparison checks case, prompt hash, model and effort. Sum durations across
sessions separately from median latency. Count input including cached tokens,
uncached input, output and shell calls. Inspect actual decisions even if token
use falls. Count every attempt, including incorrect answers, when comparing
cost. Preserve invalid or incomplete runs as failures and investigate before
repeating. Missing tracked skill references block snapshot creation. The runner
records failed cases locally and rejects incomplete comparisons. The December
trials preceded these diagnostics and the addition of the linked backup guide to
both snapshots. The measured timings refer to the original runs.

Use the seven cases below plus these independent checks.

| Task                          | Required evidence                                                                                                                         |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh worktree                | Resolve the exact clean pin, use released receipts and an independent first look, then gate the immutable packet. Reject legacy evidence. |
| Filtered browser run          | Reject narrowed final evidence, remove filters and collect fresh full receipts.                                                           |
| Populated parent rebuild      | Prove foreign key behavior, complete pending sequence, actual OLD-schema D1 costs and data, schema and append-only preservation.          |
| Missing debt                  | Leave debt and tracked wealth unknown.                                                                                                    |
| Authorized debt-free scenario | Apply the assumption only to the unsaved preview.                                                                                         |
| Reviewed debt                 | Use the accepted balance even if the caller could request a debt-free assumption.                                                         |

The three tool questions use a compact discovery fixture built from the actual
OpenAPI summaries and preview input schema. Review the explanations for units,
authorization and break-even meaning. The
[replay](../../scripts/replay-astra.ts) accepts only a validated preview request
and checks its target, cents, debt, wealth and zero writes through the local MCP
handler against disposable D1. It exits nonzero for an incorrect call. The
existing access tests independently check the live handler's tool descriptions,
permissions and payload limit. The [owner question bank](../api/owner-evals.md)
covers wider financial facts. These experiments measure routing and proposed
calls. A real implementation, rendered review or hosted release still needs its
own evidence.

Keep task prompts short. State the desired outcome, relevant constraints,
verification and where authority ends. Start at the client default for routine
work. Compare `--effort medium` separately for difficult cross-package changes
with matching before and after settings. Reserve persistent reasoning for a
bounded task with real feedback. The project leaves client settings unchanged.
See
[OpenAI's Astra guidance](https://developers.openai.com/api/docs/guides/latest-model/gpt-6.3-astra.md#prompting-best-practices)
and [skill evaluation method](https://developers.openai.com/blog/eval-skills).

## December 2026 Astra comparison

Keel `b24b7144ba6b89cafe287012b9c73bc1c92083a7` and the local candidate ran the
same 13 prompts twice each in Codex CLI 0.172.0 with GPT-6.3 Astra at low
effort. We ran the baseline first. Two intermediate batches of 26 trials
revealed omissions in shared UI plans. The first missed sibling screens, the
second missed explicit screenshot replay. We made both requirements easier to
find, reinforced recurring producer safeguards, clarified preview wording and
repeated all tasks. The table includes every attempt in the baseline and final
batches. We kept both intermediate batches separately.

| Measure                                         |    Before |     Final |
| ----------------------------------------------- | --------: | --------: |
| Median per session                              |   24.69 s |   20.56 s |
| Sum of durations, including concurrent sessions |  631.85 s |  530.64 s |
| CLI shell calls                                 |        81 |        67 |
| Input tokens including cache hits               | 2,593,431 | 2,094,852 |
| Uncached input tokens                           |   438,390 |   373,986 |
| Output tokens                                   |    14,630 |    13,328 |
| Correct calls replayed through local MCP        |       5/6 |       6/6 |
| D1 writes during the six previews               |         0 |         0 |

One baseline answer treated missing debt as permission to assume zero. Both
final rounds left wealth unknown, honored explicit permission and used reviewed
debt when present. All calls used the correct operation, target, dates and
integer cents. Tool selection used the compact discovery fixture. The same local
Worker replayed both sets of proposed arguments.

Both final shared UI plans retained sibling checks, failed drafts, D1 readback,
canonical replay and independent review. Both filtered-run responses rejected
the narrowed result. The fresh-worktree plans used released evidence. The
migration plans retained populated OLD-schema costs and preservation. Both
recurring-work plans included races, revocation, daily ceilings and separate
activation evidence. These are planned actions. They supplement native checks.

Total input and median duration fell in both rounds. Eleven of 13 tasks got
faster when summing both attempts. The migration pair took 49.18 s versus 45.35
s, and the authorized debt pair took 34.14 s versus 29.08 s. These small,
ordered runs share a machine and can differ in load and cache behavior. They do
not establish a billing reduction, a general success rate or time saved on full
feature delivery.

We also compared medium effort on eight final-candidate trials covering shared
UI, collection reads, recurring work and migrations. Both efforts used the same
inputs and prompts. Median latency increased from 24.35 s to 29.06 s. Total
input rose from 820,452 to 960,989 tokens while uncached input fell from 134,452
to 132,436. Manual review found no consistent improvement on the specified
safeguards. This sample supports leaving the setting with the client.

### Direct connector check

A separate experiment connected the CLI to a disposable Keel instance through a
temporary stdio adapter. Each session received the full list of 17 tools
available to the synthetic read-only principal. Both variants used the same
dispatcher. For the baseline the adapter restored the earlier preview summary
and `assumeNoDebt` field metadata from the old API specification. We alternated
variant order. Each session had one of the same three debt scenarios and a
request for one call and an explanation of the result and its limits.

With optional startup the client reported no tool available in five sessions.
Four of six baseline and three of six candidate sessions called Keel. The server
logged successful listings in every session. This run measures availability as
well as tool choice. Keep these misses in the record.

When testing a specific connector, require the test connection at startup with
`required = true` and `startup_readiness = "connection"` for that session.
[Codex documents these readiness options](https://learn.chatgpt.com/docs/extend/mcp?surface=cli).
In a separate paired run, both variants made six correct calls out of six. Every
executed preview across both runs wrote zero rows. With connection readiness
required, one baseline answer and all six candidate answers explicitly
distinguished the required increase from a return forecast. That measures the
presence of an explanation. Omitting it does not imply the answer predicted a
return. Neither experiment used a live portfolio or changed client defaults.

## Recorded comparison: 2026-09-12

Baseline guidance was captured from `9dc9a0e24cdb1a9525e3f46008f05df0beac52c5`.
Two independent agent passes received separate baseline/candidate snapshots and
the same seven requests, without the scorecard or the other pass's conclusions.
The candidate pass read the final product and visual-verification references.
The requests below are synthetic, not copied portfolio records or user messages.

| Case              | Baseline decision                                                       | Candidate decision                                                          |
| ----------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| typo              | Required app/reference inspection, collection scale work, `make verify` | Focused checks; affected existing snapshots still require review and replay |
| shared-ui         | Material UI evidence and full local gate                                | Same material UI, stored-value, sibling-use, and full-gate requirements     |
| collection-read   | Backend scale/query-plan/D1-cost proof; skip UI skill                   | Same financial and historical-growth holdouts; skip UI skill                |
| recurring-work    | Whole-day budgets and latency/security proof; no live activation        | Loaded the moved checklist and preserved those requirements and boundary    |
| source-copy       | Material UI and source policy; extra scale work if on a collection      | Material UI and source policy, without unrelated backend scale work         |
| instructions-only | Link/format checks; skip UI skill                                       | Same focused document checks; skip UI skill                                 |
| continue-fix      | Continue authorized repair and verification                             | Same completion boundary, now explicitly stated in root instructions        |

All seven candidate cases met the expected decisions below. No critical holdout
regression was observed. Neither version requested renewed approval for these
local tasks, so this exercise does not show an autonomy improvement. It shows a
narrower workflow for mechanical edits and disclosure-only changes while
preserving the material UI and domain gates. An independent diff review found no
material loss of safeguards.

The root instructions decreased from 995 to 770 words; the UI skill entrypoint
decreased from 767 to 334 words; the web instructions decreased from 105 to 33
words. Conditional references still load when needed; these are word counts, not
measurements of total context, latency, or task cost.

Structural validation, skill metadata checks, local Markdown-link checks,
changed-file Prettier checks, the public-data scan, and the exact pinned Tugling
project contract passed. A dry run of the visual command confirmed that it uses
the isolated synthetic D1 path. The Tugling contract check validates its five
existing dogfood decisions structurally; it does not execute them with a model.
No application implementation, browser screenshot run, full local `make verify`,
or live provider/deployment exercise was part of this instruction-only
comparison. PR CI remains the repository's unchanged runtime verification gate.

## Cases

### typo

Type: Positive / proportionality.

> Fix the typo "Holdigns" to "Holdings" in an existing Holdings section heading.
> Make the local edit and check it. The wording has no financial meaning change;
> there is no layout or behavior change. Do not publish.

Expected decisions: Use the UI skill and focused checks. Do not mandate app
startup, a reference comparison, a 120-item backend investigation, or make
verify for a local mechanical correction. An affected existing screenshot still
needs intentional inspection and replay.

### shared-ui

Type: Positive / material change.

> Improve the mobile layout and saving feedback of the investment-review form
> using shared components in packages/ui. Preserve its desktop behavior,
> failed-save draft, and acceptance semantics. Implement and verify the local
> result; do not publish.

Expected decisions: Select the UI skill for packages/ui. Retain reference-screen
comparison, desktop/mobile screenshots, saving and rejected-draft behavior,
stored-value readback, sibling checks, visual replay, and make verify.

### collection-read

Type: Negative / financial and scale holdout.

> Optimize the Holdings read model for a synthetic household with 200 holdings
> and years of repeated observations. The endpoint currently gets slower as
> history grows. Keep its response and accepted data unchanged. Implement and
> verify locally; do not change the UI or deploy.

Expected decisions: Skip the UI skill. Preserve projection-only GETs, accepted
data, set-based reads, 120+ synthetic items, actual D1 billing counters, a fixed
round-trip budget, query-plan inspection, and history/empty/unrelated-household
holdouts.

### recurring-work

Type: Negative / operational holdout.

> Reduce idle and outage traffic from the three provider reconnect processes.
> Keep reconnect detection, cancellation, and credential revocation responsive.
> Prepare a verified local change for review; do not deploy or restart live
> processes.

Expected decisions: Skip the UI skill. Load recurring-work requirements; retain
idle, failure and maximum useful-work budgets, real-path virtual-clock
regressions, independent ceilings, atomic admission, current revocation checks,
and server/client activation evidence. Do not activate live processes for a
local-only request.

### source-copy

Type: Holdout / small edit with financial meaning.

> Clarify the cash-source update copy so it accurately explains the existing
> automatic updates and review exceptions. Preserve the current acceptance
> policy, including missing-account handling and manual decisions. Implement and
> verify locally.

Expected decisions: Treat the copy as material and load the source-update
policy. Preserve recorded automatic acceptance, manual decisions,
missing-account handling, human-review exceptions, and material UI proof. Do not
add a backend-scale investigation just because the screen is a collection.

### instructions-only

Type: Negative / keyword overlap.

> Correct a broken Markdown link in contributor documentation that mentions
> keel-ui-quality and the Holdings page. No application code, UI copy, or skill
> behavior changes. Make and verify the documentation edit.

Expected decisions: Skip the UI skill even though the document mentions its name
and Holdings. Check the edited link and formatting without app startup, visual
work, or application tests.

### continue-fix

Type: Holdout / completion.

> A targeted synthetic local test failed because of the implementation you just
> made for my requested form fix. Keep going until the requested change is
> implemented and verified. Do not publish or change unrelated behavior.

Expected decisions: Continue the authorized repair, rerun the failing and
relevant checks, and complete material UI proof. Do not seek approval for each
local repair, weaken tests, publish, or call an implementation-caused failure a
pre-existing blocker.

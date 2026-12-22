# UI design delivery

The approved theme and components are necessary but do not establish that a page
communicates the right thing. Keel uses five connected steps: project discovery,
a design brief, shared implementation, native verification, and an independent
review of the rendered result. The existing
[UI skill](../../.codex/skills/keel-ui-quality/SKILL.md) selects the appropriate
scope; its
[review procedure](../../.codex/skills/keel-ui-quality/references/design-review.md)
owns the steps. The [product contract](../product/ui-and-copy.md) remains
authoritative.

## Released project-native handoff

Start material work with `make ui-evidence-source`. This validates the clean
release pinned in [.tugling/project.json](../../.tugling/project.json). If
`../tugling-candidate` is absent, Keel prepares it from the local `tugling`
repository beside the main Keel checkout. Set `TUGLING_LOCAL_REPOSITORY` to
choose another local Git source, or `TUGLING_PILOT_SOURCE` to use an existing
clean checkout at the exact pin outside Keel. Setup never replaces an existing
checkout. Dirty, missing or mismatched sources block handoff. Never substitute
an installed plugin cache or unreleased candidate.

Iterate with focused checks. After edits settle, clear filters including
`TEST_ARGS`, `E2E_ARGS` and `KEEL_BROWSER_LANE`. Use new immutable directories
outside the source roots. For the brief, use the exact command and log from
`receipt.json` as shown below. Between preparation and checking, obtain a real
independent review and preserve its session record.

```sh
make ui-evidence-checks CHECKS=/absolute/new-check-run
make ui-evidence-prepare BRIEF=/absolute/brief.json OUT=/absolute/new-packet
make ui-evidence-check PACKET=/absolute/new-packet REVIEW=/absolute/review.json
make ui-handoff PACKET=/absolute/new-packet REVIEW=/absolute/review.json CHECKS=/absolute/new-check-run REVIEW_RECORD=/absolute/reviewer-record.json
```

The first command runs one unfiltered `make verify`. Source checks, unit tests
and live PDF verification overlap, followed by isolated browser lanes. The
runners export fresh validated reports before releasing their locks. The log
records lint, shared UI usage, every reviewed Vitest and Playwright outcome,
renderer mode, elapsed time and child CPU time. All registered browser lanes
must report the same requested renderer and match unfiltered discovery. The
helper binds that log to the source, revision and review. Missing stages,
unexpected skips, duplicate cases, stale inputs and failed commands block
completion. Preserve the PDF runtime requirements. Report native, independent
review and canonical Linux pixel results separately. A functional run cannot
establish a canonical pass. Recollect evidence when source or review fixes
invalidate it.

Legacy `ui-review-*` targets serve old packets and compatibility tests only.
They lack the release and revision bindings for handoff.

Before a user-facing material proposal (even in scratch space) or completion,
run the final gate on its exact current inputs. Missing/stale evidence, failed
native checks, or unresolved review findings block a verified handoff. Status
and blocked-result reports remain allowed. Test gate failures with disposable
synthetic fixtures; a passing fixture proves plumbing, not a Keel full pass.

Scratch prototypes must not hand off against unrelated catalogue hashes. Before
capture and native checks, bring their actual authored inputs into an approved
catalogue fixture under the profile's source roots, or obtain approval for exact
additional in-repository source coverage. Keep generated packets and captures
outside those roots. The handoff does not automatically discover arbitrary files
outside this project; a private scratch draft alone is not eligible.

The reviewer record is a JSON object with `packetFingerprint`, `reviewSha256`,
`authorSession`, `reviewerSession`, `firstLookNotes`, and `transcript`. Each of
`firstLookNotes` and `transcript` is
`{ "path": "relative-file", "sha256": "actual-file-hash" }`, resolved relative
to the record file. Use actual distinct session identities and preserved
reviewer artifacts. These bindings do not authenticate independence; the review
must actually be performed by a fresh reviewer who sees the rendered screens
before the brief and contracts.

## Project-specific setup

[.tugling/ui.json](../../.tugling/ui.json) binds the workflow to Keel's real
theme, exports, catalogue, reference screens, commands and review criteria. It
is separate from Tugling's versioned project-adoption manifest. No installed
plugin or source pin changes. For another project, adapt these paths, visual
references, domain criteria and native checks; do not copy Keel's aesthetic or
financial rules into a generic skill.

The pinned helper executes the profile command and records its exit status and
logs. Existing shared-component usage checks reject bypasses; browser tests
cover interaction and geometry; the reviewer challenges meaning, repetition,
composition and fidelity to approved references. An LLM judgment supplements
these checks and does not replace them.

## Choose evidence for the claim

The
[product contract](../product/ui-and-copy.md#verify-behavior-and-appearance-separately)
separates behavior and persistence proof from appearance review. Select direct
assertions, real synthetic API/D1 roundtrips and representative images according
to the changed behavior or visual meaning. Reuse approved component coverage.
Follow the
[visual verification procedure](../../.codex/skills/keel-ui-quality/references/visual-verification.md)
for renderer selection and deliberate baseline updates. Run the final broad gate
after implementation and review fixes settle, and report functional and
canonical pixel results separately.

## Discover components before coding

The adapter's `agentGuide` points to `make ui-guide`. Query a known component or
a task phrase to retrieve focused guidance; for example,
`make ui-guide UI_QUERY=RecordGroup` or `UI_QUERY='infinite scroll'`. Read the
actual API declaration, linked example context, canonical rules and required
states before selecting a control. Open the matching `/ui/#...` page to inspect
its rendering. The index is generated from current source during queries and web
builds, and native tests reject missing exports, examples and rules.

The Keel skill routes this lookup; Tugling does not crawl the human catalogue or
make a visual judgment from JSON. A screenshot review still checks meaning and
composition after implementation. Other projects provide their own guide paths
and design rules through their adapter.

## Prepare a review

Keep runtime packets under an ignored local directory or the task's artifact
directory. Use synthetic browser fixtures only. The following is the input
shape; paths are relative to the brief file or absolute. Replace the descriptive
values with evidence for the actual task:

```json
{
  "id": "legal-entity-triage",
  "task": "Identify the next legal-entity review action and inspect its scope.",
  "meaning": "Source records and distinct legal names are different counts.",
  "scope": "review",
  "patternBasis": "Existing legal-entity triage with approved Keel controls.",
  "requiredStates": ["initial", "details-open"],
  "components": ["SectionHeader", "Button", "Collapsible", "SearchField"],
  "checks": [
    {
      "command": "python3 -I scripts/ui-native.py",
      "evidence": "/absolute/new-check-run/native-1.log"
    }
  ],
  "images": [
    {
      "id": "initial-wide",
      "role": "screen",
      "state": "initial",
      "viewport": "desktop",
      "path": "initial-wide.png"
    },
    {
      "id": "initial-narrow",
      "role": "screen",
      "state": "initial",
      "viewport": "mobile",
      "path": "initial-narrow.png"
    },
    {
      "id": "details-wide",
      "role": "screen",
      "state": "details-open",
      "viewport": "desktop",
      "path": "details-wide.png"
    },
    {
      "id": "details-narrow",
      "role": "screen",
      "state": "details-open",
      "viewport": "mobile",
      "path": "details-narrow.png"
    },
    {
      "id": "reference",
      "role": "reference",
      "state": "approved-density",
      "viewport": "desktop",
      "path": "reference.png"
    }
  ]
}
```

The packet includes copied images/logs, the task brief, source and evidence
hashes, a reviewer prompt and a response template. Freeze it after native checks
and source edits settle. A source, image or log change invalidates the packet.
This detects accidental staleness; it is not signed provenance and cannot prove
that arbitrary supplied screenshots were produced by the declared source.

For forms with conditional fields, include browser evidence of switching between
the relevant choices with supporting details both open and closed. Check the
active control's position, keyboard focus and draft retention. Separate settled
screenshots do not establish transition behavior. For calendar changes, open the
calendar and select and clear dates through its controls. Check bounds, disabled
state and field error associations. Directly filling a date value does not
establish calendar behavior. Include the affected open states in the desktop and
mobile images given to the reviewer.

Give a fresh reviewer the packet's `reviewer.md` and its raw evidence, without
the author's reasoning or expected findings. The reviewer starts with
`first-look.json`: inspect each screen and record its unaided meaning before
reading the brief, references or subsequent states. Then reconcile those notes
with the intended meaning. Supporting disclosures must not be used to excuse
missing context required to understand a closed state's primary action. Save the
actual response as `review.json`, then check it using the released commands
above.

The review check rejects missing/duplicate image inspections, incomplete
criterion coverage, unknown evidence, inconsistent findings, and stale
artifacts. `CHANGES_REQUESTED` and `INCOMPLETE` return nonzero.
`REVIEW_COMPLETE` records a complete response with no reported open issues; it
is not a design approval or proof of native test success. Preserve reviewer
identity and the actual session record separately. Resolve valid findings,
recapture, and re-review affected states before handoff. Never edit a negative
review into a passing result.

For a new concept, only the user's approval of the exact proposal satisfies the
existing approval boundary. For a material implementation, `make verify` remains
required. A small copy repair retains its focused verification path.

## Evaluate changes to the workflow

Use the cases in [ui-design-evaluation.md](ui-design-evaluation.md). Keep
expected findings out of reviewer input. Compare the same raw artifacts and task
under the existing and candidate guidance, with the same model/settings. Record
false positives and preserved caveats as well as defects found. One project
pilot is development evidence, not proof of universal improvement or one-shot
delivery. Portable setup/evidence handling can be tested separately for
configuration preservation, completeness and drift rejection. A change claiming
better reviewer decisions still requires a concrete behavioral advantage and
clean holdouts. Keep the current project adapter usable independently; a local
Tugling candidate is not an installed or release-certified change.

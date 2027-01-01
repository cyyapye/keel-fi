# Private security evidence

The helpers in this change are local, testable implementations. They do not
change Actions triggers, the clock Worker, credentials, storage, production or
the installed reviewer. Private image capture requires an explicit environment
opt-in and an existing supported runner. Release integration remains disabled.

## Daily review

`scripts/security-review.py` makes only authenticated GitHub GET requests. Use
the approved actor ID from the separately verified repository configuration; do
not obtain an expected identity from an untrusted run or put private numeric
identifiers in the public repository.

```sh
python3 -I scripts/security-review.py \
  --day "$REVIEW_DAY" --clock-actor "$APPROVED_CLOCK_ACTOR" \
  --private-output "$PRIVATE_PARENT/new-security-review"
```

The output directory must not already exist and must be outside the checkout. It
contains private API responses, the job-log archive and a bounded summary. No PR
text, package description or log command is executed. An unavailable variable
list, truncated inventory, unexpected actor/day, duplicate delivery, rerun,
incomplete jobs, missing results or invalid archive fails closed. After the
clock switch, only fully skipped native jobs are excluded. Every admitted bot
job must pass its UTC date gate and log the same date. The dispatch must be
created in the ten-minute window beginning at 02:17 UTC. A timestamp before
02:17 or at or after 02:27 falls outside that window. Before the UTC cutover
date, native scheduling remains required even if the actor variable is set.
Thereafter the native schedule path is supported only when the expected clock
actor is empty and the repository variable is absent; its dispatch-only gate is
skipped by design.

When the collector exits nonzero, check the private `failure.json` for the
stage, a fixed reason and the number of attempted reads. Discovery saves
`snapshot.json` before slot validation. Invalid or ambiguous slots stop before
requesting logs. For a completed failed run, require the same repository,
revision, actor, timing, attempt and day gates, all five completed jobs and
matching run and job conclusions. Only then fetch the archive once for
diagnosis. Keep the failed job names even if the archive cannot be verified.
Complete evidence adds both audit scopes, image counts and alerts to the failure
record. Zero counts cannot clear a failed job. A blocked review issues no
`summary.json`, current-revision coverage or shipment approval. If the private
directory itself is unavailable, report the gap.

Daily health binds the admitted run's exact main SHA. `current_revision_covered`
requires a successful scan of current main. A later merge leaves daily health
intact and makes coverage false. `findings_clear` requires both audits, the
independent CodeQL alert list and both Dependabot alert states to be clear.
Three successful analyses are not evidence of zero open CodeQL alerts. Critical
and high CodeQL counts are reported separately. Lower-severity image matches
retain `image_reproduction_required`; no local summary admits shipment.

The read budget is 32 calls and five minutes, one page per source, no retries or
pagination, at most four runs. CodeQL's analysis page is a bounded time window:
require unique positive IDs and GitHub's documented newest-first timestamp
order. A full page must end strictly before the admitted run starts, proving no
relevant analysis was omitted; otherwise stop. Alert inventories still reject a
full page. This avoids treating retained historical analyses as a permanent
outage. JSON responses are streamed with an 8 MiB limit; the log archive limit
is 16 MiB, 150 entries and 64 MiB expanded. Files are read in memory from the
archive, never extracted by a supplied path. Public logs remain aggregates.
Private files never belong in commits, PR text or comments.

## Exact release bindings

`security-release.py` connects a producer context, private capture seal,
reviewer and final consumer. It has no installed workflow or deployment caller
and its consumer defaults to `activated=False`, performing no reads in that
state. Synthetic integration tests exercise the complete chain using real
private files and injected authenticated-API responses. The real caller must
supply the bounded GitHub reader and an authenticated private evidence reader;
there is no remote storage adapter or credential fallback. The private reader
must supply authenticated upload-time commitments binding receipt digest and
capture ID to the actual run, attempt, source SHA, job ID and runner ID. These
commitments must come from job-scoped authenticated producer identity outside
the bundle; neither a locally written seal nor caller-supplied JSON qualifies.
Missing commitments fail closed, including relabeled and resealed copies.

The producer binds the actual same-repository PR head targeting main or the
exact main push. Look up CodeQL analyses and open alerts separately on the
[PR merge ref and main ref](https://docs.github.com/en/rest/code-scanning/code-scanning#list-code-scanning-alerts-for-a-repository).
Require the exact scanned SHA even when looking up a PR. A synthetic merge SHA
alone cannot certify the candidate. The reviewer requires five successful scan
jobs, the admission step, immutable workflow content matching the verified base,
scans within two hours, both audits, independent alert checks and matching
private report counts/date. Private reports are read back and lower-severity
findings require a separate retained reproduction, whose drift is recomputed.
Capture IDs reject copied directories. The reproduction has its own producer
seal and successful GitHub-hosted job on a distinct runner; its admission step
must pass, and its private bytes must match the authenticated transport
commitment. The consumer requires identical candidate/merged trees, the verified
single parent and current main both before and after checking. The adapter fits
a 64-read/five-minute caller budget. It adds no polling, upload, merge or
deployment capability.

`release_binding` remains only the final consistency check underneath that
adapter. Its raw dictionaries alone have no independent authentication and must
never be used as release approval. A manual release scan cannot substitute for a
missing daily slot.

Before activating that integration, require a reviewed producer workflow
revision, first attempt, allowed purpose/event/ref, exact candidate and base,
complete audits/analyses/images, scanner and database identity, successful
private evidence readback, existing protected checks and resolved reviews.
Re-read current base before conditional merge. The merged commit must have that
verified parent and pass a separate exact-SHA scan before Preview. If the base
changes, stop; do not keep chasing it with automatic retries. The six protected
checks and existing Preview/backup/Worker-smoke gates continue to apply.

## Private Linux image capture and reproduction

`scripts/security-images.py` is a credential-free driver for an already approved
Linux x64 runner. It does not start Colima, provision a runner, upload artifacts
or create storage. It reuses `linux-test-run.py` for a private synthetic tracked
checkout, lease and process cleanup. The current trusted driver can reproduce a
source revision that predates the helper. It verifies copied files against the
immutable Git blobs at the supplied SHA and rejects dirty or substituted source.

The Docker client and daemon must support platform-specific image inspection.
For a containerd image store the driver also needs platform-specific image
export and `tar`. It streams the export through a pipe, retains only the
original manifest in scratch space and checks its digest before comparing the
configuration ID with Grype. It never extracts or saves the layers. This step
allows 45 seconds per target within the existing deadline, a 2 GiB ceiling on
the size reported by Docker and 64 KiB for the manifest and diagnostics. The
reported size is not a byte count of the stream.

```sh
KEEL_SECURITY_PRIVATE_CAPTURE=1 python3 -I scripts/security-images.py \
  --source "$SYNTHETIC_CHECKOUT" --source-sha "$SCANNED_SHA" \
  --build-date "$SCANNED_UTC_DATE" \
  --grype-archive "$VERIFIED_GRYPE_ARCHIVE" \
  --database-archive "$ORIGINAL_DATABASE_ARCHIVE" \
  --database-sha256 "$VERIFIED_DATABASE_SHA256" \
  --private-output "$EXISTING_PRIVATE_DIRECTORY"
```

Reproduction additionally supplies `--original-receipt` from a complete retained
capture. The helper first reads back every original report and SBOM and verifies
their hashes and content. It imports the provided original database with update
disabled, validates its status and age, and checks the reported scanner and
image identities. A mismatched or unavailable database cannot stand in for the
original.

One Grype invocation produces both JSON findings and CycloneDX JSON containing
the complete package inventory. This is the pinned release's
[multi-output interface](https://github.com/anchore/grype/blob/v0.124.0/cmd/grype/cli/options/grype.go)
and
[complete SBOM presenter](https://github.com/anchore/grype/blob/v0.124.0/grype/presenter/cyclonedx/presenter.go).
No additional scanner package is introduced. Receipts retain source SHA, UTC
build date, platform, build arguments, base references, image ID, scanner
archive hash, database archive hash and status, and report/SBOM/package/finding
hashes.

Capture completeness and release eligibility are separate. When Grype supplies
an empty or unknown fix state for a high or critical finding, the private
summary counts it under `unknown_fix`. Preserve the raw evidence for review. The
command exits nonzero and private release verification stops even with zero
confirmed fixable findings. Missing fields and unrecognized nonempty states
still fail validation. A fresh scan cannot recover an earlier report.

The comparison reports image, package and finding drift separately. Mutable
package indexes can produce different bytes from the same Dockerfile and date. A
comparison does not turn drift into an equivalent reproduction, and a missing
report remains a gap. Fresh-database assessment must be a separate admitted run;
it cannot overwrite the original capture.

The output directory must already be owned, mode `0700`, and outside both source
and driver checkouts. Each capture gets a new directory and never overwrites
earlier evidence. Four targets have 300-second build and 120-second scan bounds,
one 180-second database import, a 34-minute work deadline and up to one minute
for owned-image cleanup. Ordinary target failures retain completed reports and
continue other targets. Resource exhaustion aborts the managed job; all scanner
children inherit its cancellable process group. Cleanup removes only unique tags
created by that attempt, never shared images or caches. No untracked input,
`.env` file, provider session or application credential enters the build
context.

The proposed local report/SBOM bundle cap is 12 MiB including its receipt. Input
archives are bounded at 128 MiB for Grype and 512 MiB for the public database;
these are temporary local inputs, not an approved retained cloud-storage budget.
Actual pinned Linux execution, representative bundle size, image drift and
database availability still need supported-runner proof. Synthetic tests are not
that proof and no original report can be recovered from aggregate logs alone.

## Activation proposal and rollback

1. Independently review and verify the helper code and negative controls. Keep
   the default capture opt-in unset and do not install the proposed reviewer
   yet.
2. On a supported isolated Linux x64 runner, measure one real four-target
   capture and bounded reproduction using synthetic source inputs. Confirm
   cleanup, archive identity, output size and explicit package/database drift
   behavior.
3. Obtain owner review for private evidence storage and scoped credentials. Use
   a dedicated private destination and authenticated readback. Do not reuse app
   or deployment credentials, publish reports to this public repository, depend
   on paused GitHub artifacts, or consume protected backup capacity. Choose
   retention and aggregate admission from measured payloads and confirmed
   included capacity. A storage outage or exceeded cap must stop admission
   without deletion or retry.
4. Integrate one common scanner implementation into daily, candidate and merged
   verification with separate trusted admission. Until authenticated producer
   and deployment-consumer wiring is independently verified, leave release
   integration unavailable. No successful local binding result substitutes for
   this step.
5. Review the aggregate compute budget before enabling extra runs. Existing
   daily scans reserve 99 runner-minutes. At most two full release scans add 198
   minutes on a security-release day. Each of the daily, candidate and merged
   scans can require a separate 35-minute reproduction, adding at most 105. This
   upper bound is 402 runner-minutes on that useful/failure day, not an already
   authorized allowance. An idle day is 99 without reproduction or 134 with one.
   The reviewer still stops after two wall-clock hours. Bound reproductions and
   releases atomically, retain one candidate per day, and keep hard spending
   stops. A future storage writer needs its own measured API/byte budget.
6. Install the reviewed private reviewer instructions and verify the first
   actual bot slot plus one admitted reproduction. Preserve expected bot
   identity, date gates, duplicate rejection, existing six checks and Preview
   recovery evidence.

Rollback disables the new capture/release caller and restores the previous
reviewer instruction version; the existing daily scheduler and scanning
continue. Do not remove existing evidence or change retention to roll back a
consumer.

## Proposed private reviewer instructions (not installed)

Require the approved clock actor, first attempt, public main, one admitted UTC
slot and all five successful job/day proofs. Assess the scheduled SHA separately
from current main. Later commits create a coverage gap, not a missed slot. With
no eligible advisory-backed update, report "no eligible patch" and any gaps;
there is no pending shipment. With a candidate, require authenticated
exact-base, candidate and merged evidence and all existing release checks. Never
accept a local JSON receipt as authority. Inspect independent CodeQL alerts even
when the analysis job passes. Missing private reports, unsupported reproduction,
changed scanner/database identity, incomplete coverage or unavailable access
remain explicit blockers for the applicable release decision.

Run `make security-evidence-test` for focused synthetic proofs. All three
modules are also included in the complete native Python inventory; full
verification and independent review remain required before publication.

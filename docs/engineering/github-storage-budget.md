# GitHub storage budget

Keel must stay within the account's included storage. All GitHub artifact
uploads use `.github/actions/upload-bounded-artifact`; no workflow may upload a
directory or use `actions/upload-artifact` directly. The action checks actual
file bytes, validates and paginates GitHub's complete repository artifact
inventory, counts all nonexpired artifacts regardless of their name or workflow,
and stops before upload if the proposed total exceeds **300 MiB**. Unavailable,
malformed or incomplete inventory fails closed. It requires only `actions: read`
in addition to normal artifact-upload credentials. It never deletes remote
artifacts.

| Artifact                                            | Payload ceiling | Retention |
| --------------------------------------------------- | --------------- | --------- |
| Required same-attempt receipt                       | 256 KiB         | 7 days    |
| Successful native/manual-pilot diagnostics          | 1 MiB           | 1 day     |
| Failed or cancelled native/manual-pilot diagnostics | 12 MiB          | 7 days    |
| Encrypted pre-migration backup and manifest         | 16 MiB combined | 14 days   |
| Exact deployment receipt                            | 256 KiB         | 90 days   |

The admission check reserves another 64 KiB per upload for outer ZIP overhead.
The backup/release rows describe retained legacy GitHub artifacts. New preview
backups and release records use the separate private R2 budget below. Legacy
backups keep their original expiry and are never deleted to reclaim quota.
Secret scans keep their existing findings, job summaries and failure gates;
their implicit SARIF artifact uploads are disabled.

## Diagnostic contents

Twelve hosted jobs share the success diagnostic limit. Other jobs report success
in logs only. All eighteen jobs can upload on failure or cancellation. For each
limit, reserve 64 KiB per additional eligible job for outer ZIPs and divide the
remainder equally among eligible jobs, rounding down. The aggregate still fits
within 1 MiB plus one outer ZIP allowance on success and 12 MiB plus one
allowance on failure or cancellation, including mixed outcomes. Large reports
can be omitted from the diagnostic ZIP. Every test report is validated before
packaging. The bounded upload and retention rules remain unchanged. Job outputs
carry all eighteen proofs into one combined required receipt.

`scripts/ci-diagnostics.py` creates one ZIP in the owned
`.tugling/local/ci-upload/diagnostics.zip` location. Exact native reports,
resource samples and verification JSON take priority. Success bundles omit
browser output. Failure and cancellation bundles then admit error contexts, PNGs
and traces from exactly `browser-results/<lane>/<test>/<file>`, in that order,
until the compressed-byte budget is full. Nested Chromium profiles, caches,
downloaded sources, runtime databases and the local corrections ledger are
excluded. Source evidence is never modified or removed.

The bundle's `manifest.json` lists included files, omission counts and a bounded
sample of omitted paths/reasons. A single input over 8 MiB is recorded as
omitted; discovery above 5,000 candidate files fails closed. A cancellation
before reports exist still produces a manifest. Widespread failures can exceed
the evidence budget: review the full JSON failure list, omission manifest and
job logs, then reproduce affected cases locally. Do not increase the cap or
weaken test assertions to hide the failure. The original native test reporters,
screenshots, traces, assertions and required receipt validation remain
unchanged.

## Shared allowance and hard stop

GitHub's smallest published included artifact/Packages storage pool is 500 MB.
Use that conservative baseline even if the account has a larger plan. The 300
MiB Keel threshold leaves roughly 185 MB for other repositories, Packages,
archive overhead, billing lag and concurrent uploads. GitHub separately includes
10 GB of cache per repository. Keep the default cache ceiling; do not opt into
paid capacity. Current `setup-node` dependency caches need no additional copies.
See
[GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions).

This repository inventory check is an admission signal, not an atomic account
reservation. Other repositories, Packages and concurrent uploads can consume
headroom after it runs. Retention and per-upload limits alone cannot guarantee
the shared free quota for unlimited run volume. Keep **account-wide Actions and
Packages hard budgets** enabled, with **Stop usage when budget limit is
reached** and included-usage alerts. These are the billing backstop, not a
promise that uploads will always remain available. Both
$0
budgets visibly showed “Usage blocked” when inspected on 2026-10-26; repository
checks cannot attest or change hosted account settings. For a new no-charge
configuration, use $0
hard budgets. An existing operator-approved hard stop can remain unchanged for a
bounded trial only when the complete run envelope fits within confirmed included
usage. Record that approval and the live allowance privately. Do not raise a
budget or spend beyond included usage to enable a run. Recheck them after
billing or plan changes in
[Budgets and alerts](https://github.com/settings/billing/budgets), following
[GitHub's budget guidance](https://docs.github.com/en/billing/how-tos/set-up-budgets).

Storage accrues over time in GB-hours; deleting a file does not undo the month's
accrued usage, and reporting can lag by 6–12 hours. Keep failure evidence and
backups until their normal expiry. If the guard refuses admission, wait for
expiry or inspect the account's full usage before choosing a reviewed change. Do
not auto-delete backup, active, foreign or failure artifacts to make a run
green. Workflow logs, Packages, billing settings and other repositories are
outside the repository artifact inventory.

During an account quota block, the temporary
[artifact-upload pause](../../.github/workflows/README.md#temporary-artifact-storage-pause)
keeps native verification running and transports its complete receipt through
bounded job outputs. Diagnostic downloads wait for GitHub storage to resume.
Preview uses private R2 backup and release storage, with verified database
backups still required before migrations.

## Run-volume envelope and enforcement

For a planning example, 10 successful native runs/day at the full 1 MiB cap and
one failed/cancelled run/day at 12 MiB retain about **120 MiB**, including seven
days of 256 KiB receipts and ZIP reserves. Legacy backup/release artifacts still
count until their normal expiry. Every GitHub upload records observed retained
and proposed bytes. The 300 MiB guard stops increased volume rather than
silently expanding storage. A sustained failure day of 10 failed runs/day would
retain 840 MiB of diagnostics alone over seven days and is unsupported.
Additional workflows, caches or run rates require a reviewed aggregate budget.

The public main audit shares that envelope. A skipped audit uploads nothing. A
daily success adds up to one day of diagnostics and seven receipts. Reserving
for twelve diagnostic ZIPs and a receipt ZIP per run gives at most 4 MiB
retained. Seven daily failures reserve up to 12 MiB each plus ZIP overhead and
any receipt, under 92 MiB combined. Even the larger increment leaves over 80 MiB
below the 300 MiB stop in the planning example. Count manual audits in the same
totals. Do not raise the cap when an audit is refused.

## Preview backup storage outside GitHub

Preview deployment uses a separate private R2 bucket with a **320 MiB** retained
object admission budget, including all names and objects awaiting lifecycle
expiry. Its whole backup/manifest ceiling remains 16 MiB with 14-day retention;
release records remain capped at 256 KiB with 90-day retention. Matching bucket
locks protect the retention window. The script refuses missing privacy or
retention configuration and never truncates or deletes backups for admission.
See [backup and recovery](../deployment/backup-and-recovery.md).

Only deployments with verified pending SQL take a fresh D1 backup. All Preview
deployments reserve space for a 256 KiB release record. The existing R2
lifecycle automatically expires backup pairs after 14 days and release records
after 90 days. Do not create a second cleanup writer.

A synthetic planning example with two migrations per day, each with a 10 MiB
backup pair and a 20 KiB release record, retains about 284 MiB. That leaves
about 36 MiB for lifecycle lag and retries. The maximum payload on every attempt
can exceed that allowance. Admission then fails closed. Reassess the temporary
increase once backups from before the migration-only policy expire. The cap
applies to this destination alone. Preserve existing account spending controls
and include other R2 workloads before increasing the cap or adding writers.
GitHub quota and spending settings are unchanged.

`make ci-storage-test` exercises the real packager on success, failure,
cancellation, partial output, repeat packaging, foreign files, links and 120
synthetic failing browser cases. The normal Vitest suite checks API pagination
across 120 artifacts, empty/expired/foreign results, malformed/inaccessible
inventory, payload limits, aggregate admission, retention and workflow routing.
`make check`/`make verify` run these checks; the complete native CI gate
includes both suites in its reviewed case inventory and required resource rule.

Tugling's available scale/cost and enforcement guidance already requires
recurring retention/cost estimates and owned artifact capacity tests. The
missing control here was Keel's upload policy and executable gates. This change
adds those controls locally; it does not require another generic skill or alter
the accepted Tugling release.

## Static web builds

[The web build helper](../../scripts/ci-web-build.py) stores only generated
production assets. It never transports installed packages, browser profiles,
test outputs or verification results. One clean build runs on the Sources host.
All browser hosts verify the entry budget, run every assigned case and compare
their complete file trees with that fresh build. Files must remain unchanged
throughout the tests and through packing. A different tree fails the gate.

The key covers the UTC day, platform, source trees, pinned tool downloads,
lockfile, producer attempt and SHA-256 of the compressed zlib payload. The
[reviewed exclusions](../../scripts/ci-web-build.py) cover top-level Playwright
specs and their reference images, five browser helpers for mocked requests,
stable capture, stateful views, synthetic Chrome and catalogue controls, browser
scheduling and provisioning, CI orchestration, four named D1-only test files,
selected Preview release scripts and operational documentation. Draft selection,
timing reports, the runtime inventory snapshot, privacy hooks and named
verification tests also run outside the web build. This includes the MCP
integration and Owner API evaluation tests, the Astra replay client and the two
Owner API guides. These exclusions apply only to static asset reuse. Privacy
checks, browser setup, D1 tests and cost measurements still run when required.
Keep catalogue and sibling fixture inputs, TSX tests used by the component
index, guide contracts, Vite plugins and unknown files in those trees in the
key. Review these boundaries when changing build imports. A difference from the
new clean build blocks the receipt even on an exact cache hit. The Sources host
also runs in scopes that omit the mock hosts. Reuse requires the same successful
producer and independent job-step checks as the PDF cache, with the web job and
its own key digest. Only verified main pushes and scheduled runs may save new
web builds. Main accepts only main. A same-repository PR can restore a verified
main build or a still-valid archive from its own earlier runs. The PR's clean
host skips the lookup and upload. Forks, merge groups and dispatches build
locally on the runner.

For static assets only, consider today and the preceding six UTC dates. Keep the
platform and current input digest fixed. The cache key date, creation date and
successful producer attempt start date must agree. Check only the newest
matching date under the existing four-request limit for producer metadata.
Recheck the age and input digest before restoring. A qualifying build avoids a
duplicate save across midnight. On main the clean host looks up the key during
dependency setup. A hit on that host skips only a duplicate upload. It must
still build from source. A miss requires fresh inventory, provenance and quota
checks before saving. This window does not apply to PDF images.

A miss or unavailable inventory requires a fresh build. A corrupt exact hit
fails verification. Only allowlisted static paths may be recreated in an empty
directory. Each file is written as a new regular file after checksum
verification.

The v2 transport uses a single bounded zlib stream around the stored ZIP. The
checksum covers the compressed bytes. Limit both the transport and the decoded
ZIP including its directory to 24 MiB each, with at most 512 files. Reject
trailing, concatenated, truncated or oversized streams before restoring files.
Only regular allowlisted stored entries can be reconstructed.

When a new input builds byte-identical output, the main producer can save a
short reference instead of another copy. The reference binds the new input,
producer, original object key and shared checksum. Only a verified direct main
object can be referenced. No chaining or extension of its lifetime is allowed.
Readers check both successful producer attempts and both job records within the
same four metadata requests. A missing object or unverifiable reference requires
a fresh build. Only the object is downloaded. Every run retains the fresh
Sources build and compares every browser host with it.

Before each save, require the complete repository cache inventory. At 99 entries
stop web saves to preserve room for the PDF writer. Reserve the exact encoded
byte count of the object or reference plus 2 MiB for transport. Count every web
entry including v1 across all refs toward the 256 MiB web ceiling. Count all
caches and one concurrent PDF reservation toward the 7 GiB repository ceiling.
Stop saving if any web entry is seven UTC days old. More runs can still build
fresh. Keep all existing spending stops, diagnostic caps and retention.

## Daily PDF images

GitHub Actions may cache only the reader, scanner and probe image layers from a
successful document job. No artifacts, credentials, configuration files,
documents or verdicts belong in this archive. Keep the default 10 GB cache limit
and at most seven days of retention. Reuse expires at midnight UTC even if an
older entry remains in storage.

Before private staging and again before saving,
[the admission check](../../scripts/ci-pdf-images.py) requires a complete
repository cache inventory. Sum every entry across refs and refuse new saves if
any PDF entry is seven UTC days old. The repository owner checks the 10 GB and
seven-day settings separately. Keep verification jobs read-only even when the
settings API refuses the job token. Reserve 448 MiB for the raw tar and 8 MiB
for overhead. Refuse writes above 4 GiB across PDF keys or 7 GiB across all
caches, including this reservation. For PR writes, also refuse a total above 2
GiB across non-main PDF keys including the reservation. This leaves half the PDF
allowance available for main images reusable across PRs. That leaves over 2 GB
of headroom below 10 GB for concurrent writes and lag. An incomplete or
unreadable inventory disables the save. These are admission limits. Concurrent
saves can observe the same inventory. No job changes limits or requests paid
space.

GitHub's eviction clock is based on last use. The daily verification schedule
therefore runs
[a separate cleanup job](../../.github/workflows/full-verification.yml) on the
first attempt on public main only. The
[optional clock](../../.github/workflows/README.md#full-verification-and-weekly-tugling)
selects the authenticated daily dispatch in place of the native cron. Only the
approved numeric actor and matching UTC date qualify in that mode. Preview the
batch with `python3 -I scripts/ci-prune-pdf.py`. The job validates the full
inventory before deleting by numeric ID. Read in creation order, 100 entries per
page. Stop above 500 entries or after eight seconds across all reads. For
multiple pages require two identical passes over the IDs, keys, refs, creation
times and sizes. Reject short pages and changing totals. Cache save limits stay
unchanged. Only complete v1 or v2 PDF keys for main or PR merge refs qualify.
The UTC key day and creation day must match and precede today. Keep current
entries, other formats, other refs and unrelated caches. Reject ambiguous IDs,
incomplete listings and batches above 4 GiB. Process at most 20 IDs per day,
lowest first. A failure stops deletion. Inspect the next inventory and the
scheduled job summary before any manual intervention. The job never downloads an
archive or reads a PR checkout. PRs, manual runs, reruns and all verification
jobs have no cache deletion permission.

On an eligible cold run, the document host streams all three images by ID to the
independent proof engine and retains the same bytes in the private candidate
directory. At the raw size limit it stops staging any excess and completes the
live proof without saving. A successful clean capture promotes the directory.
After all document proofs pass, the job checks storage again and matches every
promoted ID and the complete archive checksum to the original export. Only the
tar enters the cache. The local transfer and export share one disk reservation.

The exact key binds the Ubuntu architecture, UTC day, committed build context
and tooling, producer run and attempt, three immutable image IDs and SHA-256 of
the archive. The v2 key binds the actual Node and pnpm download checksums, the
lockfile and the build, load, capture and verification helpers. Changing job
assignments or host package installation alone keeps identical image inputs
eligible. Earlier keys miss and remain in storage accounting. The successful
document job must have recorded the key digest in its save step before either
host can select it. A successful main push or scheduled full main verification
can supply images to main and PRs. A successful same-repository PR can supply
its own images. Main accepts only main. Forks, merge groups and dispatches build
cold. An exact hit must pass checksum and rootless image inspection before use.
Try the first candidate on each eligible ref before considering a second on
either ref. All lookups together get at most four producer and job requests per
host, in addition to the inventory request. Both hosts run fresh live proofs.

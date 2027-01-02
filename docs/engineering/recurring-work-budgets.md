# Recurring work budgets

An inexpensive request can exhaust an account when repeated all day. Review the
full producer-to-storage path before choosing a timer, including auxiliary
polls, retries, authentication, heartbeats, and proxy fanout. Empty work and a
provider outage both need explicit budgets.

## Runway currency reference

The signed-in Runway editor can request a public daily ECB table when a user
opens a foreign expense with no saved rate. One request adds one owner POST and
at most one fixed-origin outbound fetch. The API rejects redirects, limits the
response to 32 KiB and uses a five-second deadline. The browser shares that
request and the successful response across currencies while the list is mounted.
A failed lookup leaves manual entry available. Opening an uncovered expense
again after failure can initiate a new request. There are no automatic retries
or scheduled refreshes. With no user action the daily cost is zero, including
during an outage. For N attempts the upper bound is N authenticated requests and
N ECB fetches. Beyond normal request authentication the lookup performs no D1 or
object-storage operations. Only an explicit scenario save persists an
assumption.

## Change requirements

Before changing polling, retries, heartbeats, schedules, or authentication on
those paths:

- State the response/freshness target and count a full idle day and a full
  failure day across all active processes and deployments. Include every
  auxiliary loop, proxy/API invocation, database read, timestamp/index write,
  and retry. Compare the total with the shared account allowance and reserve
  explicit headroom for useful work; a per-call budget is insufficient.
- Also budget a maximum useful-work day, multiplying queue discovery and retry
  fanout. Include browser prefetch, sign-in probes, proxy hops, object reads and
  scheduled backup/export work. Give each recurring producer one owner, an
  admission bound, and a deadline. Update the runtime call inventory with a
  reviewed budget; accepting a snapshot or raising a ceiling is not a fix.
- Enforce discovery and queue capacity at atomic admission, then test racing
  callers and duplicate deliveries; a preflight count does not enforce a cap.
- Empty checks must not write application state. Any operational heartbeat must
  have a separately justified write cadence. Keep credential revocation checks
  current on every request; do not cache authorization to reduce writes.
- Add a virtual-clock regression through the real client request,
  authentication, and repository path. Assert independent daily ceilings,
  bounded failure retries, and the required detection/cancellation latency.
  Prove the old behavior fails the gate.
- When preserving a provider session, compare its access, refresh and idle
  deadlines with the complete scheduled interval. A successful immediate restart
  does not prove a later capture. Cover intermittent recovery as well as
  continuous outages; retries followed by success can be the busiest day. Reset
  heartbeat state when rewinding fixture clocks so future timestamps cannot
  silently suppress writes in the next measured scenario.
- A recurring-work fix is not activated until both the server and every existing
  long-running client use the verified revision. Preserve provider identities,
  credentials, and profiles; avoid interrupting an active run. Report local,
  deployed, restarted, and observed usage evidence separately.

Read the workload sections affected by the change; the measured envelopes below
do not automatically apply to another producer or deployment.

Migration changes also follow the populated OLD-schema proof in the
[D1 safety contract](../deployment/d1-safety.md). Shared account admission is
deferred to its separate runtime draft. These workload measurements and R2
storage budgets alone do not reserve D1 account capacity.

## Plaid Link redirects

Cash, liabilities and brokerage links use the same client request. Starting Link
makes one authenticated POST as before. Returning from a bank redirect can make
one additional same-origin POST per mounted flow, including on a failed return.
The existing zero-delay callback runs once and its cleanup cancels pending
starts. The client bounds the return request to 15 seconds. It does not retry.
Idle days add zero calls. For N returns the upper bound is N web requests and N
API requests, with no additional Plaid calls, database operations or object
reads on the resume path. The API verifies the current identity and the
encrypted ticket's route, environment and expiry. Tickets expire after at most
30 minutes or at the provider deadline, whichever comes first. No background
work owns a ticket.

Starting and resuming Link each consume one write and one link-token allowance
under the [HTTP rate limits](#http-rate-limits). A single redirected sign-in
therefore uses two of the five link-token requests per minute if both occur in
the same window. A denied resume stops without starting a new session.

## Verification scheduler

The optional
[Cloudflare operator Worker](../../.github/workflows/README.md#optional-cloudflare-verification-scheduler)
replaces admission for the two morning review inputs and optionally the main
audit and Monday contract. Target a security scan before the 03:45 Pacific patch
review and timing evidence before the 09:00 Pacific test review. One UTC tick at
02:17 and one at 15:23 avoid a second delivery across a clock change. Reject an
unknown, future, wrong-minute or ten-minute-old event. No retries or polling.
Disable or revoke the app to stop future token grants. An already admitted
workflow has its own deadline.

The additional trigger pairs minutes 17 and 37 with hours 01 and 15 UTC to keep
the original review triggers intact. Only 01:37 daily and 15:17 Monday can
dispatch. The other ticks perform no SQL, external requests or writes. Target
creation within ten minutes of each due time, with job deadlines below. The
Monday contract runs on two disposable hosts for at most five minutes each, with
one Keel and one Tugling checkout per host and no retries or uploads.

Each day has six ticks and six object calls. With both groups disabled by date,
there are zero external calls or state writes. With only review inputs enabled
there are two admissions. With all work enabled, useful, idle and failure days
have at most three admissions, four on Monday. That is at most four logical slot
updates, four fresh repository-scoped installation token grants and four main
workflow submissions. Each external request has a ten-second deadline. The
single SQLite Durable Object admits each increasing date per workflow before
network access and retains at most four rows. Duplicates check the same keys and
cannot dispatch. An outage or uncertain response consumes that slot. Stop on a
rejected grant, unexpected scope, redirect or missing receipt. Require a new
short-lived grant on each admitted tick. Never cache tokens. The two schedules
replace the native jobs under exclusive actor selection and keep the security
and CI collection limits below. There are no additional runner jobs, artifacts,
provider calls, application requests, D1 operations, R2 objects or host
sessions.

Reserve six Worker and six object invocations per day plus capacity for
duplicate deliveries, four tiny indexed upserts, the object schema and storage
overhead. The two Monday submissions in the 15:00 hour leave 4,998 of 5,000
installation requests before shared usage. Three clock triggers plus the two
Preview triggers use all five
[Free account trigger slots](https://developers.cloudflare.com/workers/platform/limits/)
if colocated. Verify actual shared usage, capacity and hard spending stops
before activation. Do not evict another trigger or change plans. No automatic
fallback, repeated submission or extra full verification budget is authorized.

## Daily security

GitHub Actions owns
[security verification](../../.github/workflows/security.yml). Target one scan
per day, including weekends and days without a commit. At 02:17 UTC one
concurrency group serializes the daily run with operator dispatches. Only first
attempts on public main run. Each manual dispatch adds one equivalent budget.
Jobs have no retry loop. A missing or delayed schedule is a gap to report.
Verify a manual run after merge, then the first scheduled run, its exact SHA,
both scopes, all three analyses and all four images.

| Work per daily run      | Idle, failure and useful-day maximum                                                                | Job limit  |
| ----------------------- | --------------------------------------------------------------------------------------------------- | ---------- |
| Dependency verification | One checkout, one Node setup, one verified pnpm download, two registry audits with no fetch retries | 4 min      |
| CodeQL                  | Three checkouts and three language analyses, each with one security result submission               | 3 × 20 min |
| Image verification      | One checkout, one verified Grype download, one database refresh, four builds and four local scans   | 35 min     |

An unchanged tip and a failing day cost at most five disposable hosts and 99
runner minutes each. Allow up to 300 seconds per build and 120 per image scan
within the job deadline. Tool-managed package downloads, security processing and
transport retries share these limits. No persistent service, Actions cache
publication, diagnostic artifact, deployment token, application call, D1 row
read or write, R2 operation, private PDF or provider session is required. Only
CodeQL can submit security events. Use the existing included public runner
allowance and [storage hard stops](github-storage-budget.md).

Dependabot owns advisory-driven PR creation. The personal reviewer checks once
daily, with at most one candidate release per review. Limit discovery to one
page of 100 per source and stop on truncation or an outage. Bound review and
delivery to two hours with at most 120 status reads spaced at least 30 seconds
apart. Reserve 180 additional GitHub reads for discovery, checks, review and
post-release evidence. The 300 reads leave more than 90% of a 5,000-request
hourly allowance. An idle review writes nothing to GitHub. A useful review can
add one PR and one main verification and Preview release under the existing
[repository limits](#complete-repository-checks). Do not queue a merge on an
unverified revision or keep retrying a failed release.

## Preview security verification

[GitHub Actions](../../.github/workflows/preview-security.yml) owns the
[Preview check](../deployment/cloudflare-security.md#automated-preview-verification).
A Mac cannot run after unattended releases or guarantee a weekly check. For
schedules and dispatches use one public Ubuntu runner at a time, queue at most
100 pending checks, allow five minutes per job, one checkout and frozen install
with no package fetch retries. Use no uploaded artifact or cache. Each
Cloudflare GET has a 15-second timeout without retries. The only temporary file
holds the two domain envelopes and is removed even on failure.

- Idle day at 03:37 UTC, one token verification GET with 14 days of warning.
- Monday at 16:23 UTC, add one comparison. Two domain GETs, four Worker settings
  and subdomain GETs, one route list, two Access reads and two ruleset reads
  total eleven. A missing firewall entrypoint adds at most one inventory GET. No
  pagination loops. Reject incomplete evidence.
- Per successful Preview deployment add one comparison inside its existing
  protected job after recording release evidence. Two one-minute steps use that
  job’s checkout, frozen dependencies, serialization and deadline. Per
  configuration change dispatch one comparison plus one token check. Each manual
  invocation has the same bound. Include all authorized reruns in those totals.

A Monday costs at most 13 reads and ten runner minutes including failures. With
D deliveries and M dispatches the daily ceiling is 13 + 12D + 13M GETs and 5 ×
(2 + M) + 2D runner minutes. Deployment checks share the existing release time
limit. One of each adds 25 reads, for at most 38 in a day. Keep headroom for
other account activity. Stop on throttling, capacity failure or missing
evidence. Never auto-retry. This adds zero Worker invocations, D1 rows, R2
operations, browser sessions or provider work. Use the existing
[Actions spending limits](github-storage-budget.md).

## HTTP rate limits

Each protected Preview release adds one unauthenticated GET per dedicated host
to verify an edge block before sending real credentials. These two parallel
checks have a 15-second deadline, no retries, no provider calls and no D1 or
storage operations. Correct rules reject both before Worker execution. With
missing rules the web Worker rejects both without calling the API. The
[local operator commands](../deployment/cloudflare-security.md) run on explicit
invocation. Hosted comparisons are budgeted separately above.

The API Worker checks six native rate limit bindings before serving deployed
HTTP traffic, including health checks. Quota decisions add no D1, R2, Queue or
provider operations and no new timers, client retries or proxy hops. The
inventory records the existing in-process Hono dispatch as `app.fetch`. A
missing binding or failed check returns `503`. A denied request returns `429`
with `Retry-After: 60`. Do not replay writes automatically.

| Traffic                                                                                                           | Requests per minute per Cloudflare location | Counter                                                                      |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------: | ---------------------------------------------------------------------------- |
| OAuth registration and token exchange                                                                             |                                    5 and 20 | Separate per source IP                                                       |
| Discovery, Plaid, portfolio agents, and MCP plus owner REST                                                       |                                         120 | Separate per group and source IP before credential lookups or provider calls |
| MCP plus owner REST                                                                                               |                                         120 | Per authenticated grant, including rotated keys                              |
| Portfolio agents                                                                                                  |                                          60 | Per authenticated provider and owner across credential rotations             |
| Browser and Access services                                                                                       |                     300 reads and 30 writes | Separate per identity and operation type                                     |
| Exports, watch scans, searches, provider syncs and price refreshes, link tokens, exchanges, and manual agent runs |                                           5 | Per Access identity per group, in addition to the write limit                |
| App key management and authorization                                                                              |                                          60 | Separate per source IP for creation, rotation and consent                    |

Baseline and exposure readback after a saved decision use the write budget. They
cannot exhaust the separate provider refresh allowance or be blocked by it.

Key rotation via the owner API checks source, grant and management budgets. One
portfolio agent request uses at most two limiter calls. Three simultaneous
five-second status loops use 36 calls per minute against the shared source
allowance and 12 per provider, leaving room for normal discovery and document
delivery. The existing idle, useful, outage and recovery day budgets still
apply. Each request still rechecks credentials. Internal MCP dispatch authorizes
again but spends the external source and grant allowances only once.

[Cloudflare counters](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
are approximate. They protect downstream work, with no reservation of daily
Worker requests or shared D1 capacity. Use only Cloudflare's connecting IP at
the private service boundary. Missing IPs share a fallback for that traffic
group. Never record counter keys in logs.

## CI performance reviews

GitHub Actions owns verification. PRs, merge groups and main pushes compare two
local test inventories and the exact diff after the scan with lazy fetching
disabled. Each Git read has three seconds within a five-second Git budget. The
test patch is bounded at 8 MiB and the plan at 48 KiB. Native reporters require
changed cases to exercise a negative control during their existing run. The
complete check compares already validated timings. These checks add no runner,
remote request, artifact, cache, credential or schedule to Actions. They never
grant a receipt. After merge, check the scan and complete summaries on the first
ready PR and compare them with the finished attempt.

The [CI performance report](ci-performance.md#reviewing-ci-regressions) supports
one cloud review at 09:00 America/Los_Angeles. The
[Actions collector](../../.github/workflows/ci-review.yml) prepares the public
timings on a 00:23 Pacific schedule using a job-scoped read-only token. The
cloud task cannot authenticate the weekly GitHub reads or download the pinned
browser. Actions already owns the native browser runs. Reuse that evidence and
check the real browser guard on handoff only. Never send a token to the
reviewer.

One concurrency group serializes admission. Only attempt one on public main can
collect. Check the run number against the first scheduled delivery of the
Pacific date. Allow delayed delivery from 00:23 until before 08:50 Pacific so
the ten-minute job fits before review. Reject a future event or a queue wait of
30 minutes or more using elapsed time across clock changes. Collection and
delivery must share the date. The reviewer still requires today's successful
report for the exact current main tree. A changed tree, duplicate delivery or
missed deadline blocks review without a fallback request. Require yesterday's
valid report to skip unchanged work. A missing or failed previous run needs a
fresh sample. Monday replaces the daily sample even on unchanged main. An
unchanged day costs one or two PR pages.

| Review  | Maximum reads on a useful or failed day | Deadline |
| ------- | --------------------------------------: | -------: |
| Ten PRs |                                      32 |      90s |
| 100 PRs |                                     220 |     300s |

These include at most two PR pages, four run pages per workflow, recovery of
superseded attempts and one job listing per selected workflow attempt. The
shared counter admits at most three concurrent readers, ten seconds per read and
no retries. An outage stops new API work. At most two other readers may already
be in flight. Allow three more authenticated reads (ten recent workflow records,
one job listing and one annotation listing) for admission and continuity, ten
seconds each. The ten-minute job has no cache or artifact uploads. Idle, busy
and failure maxima are one job and 5, 35 or 223 API reads respectively
(including a busy Monday failure). Stop on missing or rate-limited evidence.
Reserve 777 of 1,000 hourly repository token requests for other work. Initial
setup uses a separate manual dispatch with the schedule disabled, one weekly
sample and one frozen browser guard.

### Existing test review

One independent cloud task owns the
[test audit](test-performance-coverage.md#existing-test-audit). Claim one
Pacific date in private persistent state before work. A duplicate does no work.
Permit one verified main snapshot (commit and archive), three public evidence
reads and at most fifteen focused diagnostic reads in five minutes. At most
twenty anonymous requests per day leave forty of sixty hourly requests available
on a dedicated address. Shared limits may stop the run sooner. No retries. The
public receiver shares 30 seconds across the Pacific date listing, one job and
its annotations. An idle or busy review uses three reads. A failure stops after
one to three reads. Require a complete page of at most ten deliveries before
actor filtering. Keep the authenticated collector's history lookup and
ten-second limit per read separate so unchanged days can reuse the prior sample.
Require the reviewed tree and same-day completed job. A failed fetch or evidence
gap starts zero tests. Allow one frozen dependency install, fifteen minutes,
twelve identities including one local-only slot, four faults and eight focused
commands. Only private progress and findings persist. Check the first result and
the next rotation separately. These jobs add zero application, provider,
deployed Worker, D1, R2 or sign-in requests on idle, busy and failure days.
Rollback and cutover follow the
[workflow instructions](../../.github/workflows/README.md#daily-review-handoff).

## Complete repository checks

GitHub Actions owns one public-main audit at 01:37 UTC each day. Its target is a
full check by the next daily cycle after a scoped delivery. A private repository
does not start scheduled jobs. Manual main audits share its concurrency group.
One admission job has two minutes and at most five read-only run and job
requests, each limited to eight seconds, without retries. An unchanged verified
tip skips the full test suite. Failure of admission cannot authorize reuse or
deployment. A useful day or a failing day after admission adds at most one
complete run under the limits below, including one final receipt job capped at
65 minutes. No additional attempts, application calls, D1 operations against
deployed databases, private browser sessions, backups or secrets are scheduled.
This adds zero to deployed Worker and D1 allowances. Cache and artifact
admission stay within the [shared storage budget](github-storage-budget.md).
Check the first changed-main schedule and the following unchanged tip in the
Actions job records after merge.

On that same schedule only, GitHub Actions owns one independent two-minute PDF
cleanup job. Target removal by the first daily cycle after UTC expiry. A private
repository, manual run or rerun adds no cleanup work. On public main the first
attempt checks out only the exact cleanup script. In clock mode require the
approved bot, numeric actor and current UTC date before cleanup. The script
checks the event owner and day again before inventory. It reads one page for up
to 100 entries or two matching passes of up to five pages each for larger
inventories, all within eight seconds. There are no idle writes. A useful or
failing day adds at most 20 cache ID deletions (four seconds each) with no
retries. Stop on the first failure. The 30 cache requests and five audit lookups
leave 965 of the repository token's 1,000 hourly requests for other work. No
deployed application, D1, R2, provider or artifact calls are added. Check the
deletion count and remaining inventory after the first scheduled run.

Each hosted selection has at most 21 read-only requests within 24 seconds, with
an eight-second limit per call and no retries. It indexes 30 main pushes and 30
main audits once, then reads the exact job attempt for every required parent. A
matching deployed base can need two audit attempt reads. A short chain ending at
a full deployment costs three reads, plus one per intervening scoped parent. The
previous five-base walk allowed ten push queries, one audit listing and up to
ten audit attempt queries. The same ceiling now covers longer verified chains.
Missing evidence or budget exhaustion selects full verification. No background
polling is involved.

GitHub Actions owns verification. On a PR, merge group or main verification, the
existing native workflow can schedule eighteen disposable Ubuntu jobs
concurrently. Reviewed distributed changes can omit either or both PDF jobs. The
deadline host builds or restores the daily PDF probe and copies the exact image
locally to a second rootless daemon for the caller timeout. The original daemon
checks the orphan independently. After clean capture the document host copies
its scanner image locally to an independent rootless daemon for the embedded
signature probe. The primary daemon retains the expansion limit check. Each VM
uses at most one temporary transfer file and removes it after the import. Each
daemon runs one probe at a time. Each extra service starts once, has a 30-second
startup deadline, stops after the proof and has a 420-second lifetime limit if
cleanup is interrupted. It has no scheduled work, application requests or
retries. The document host owns the only scanner refresh, caller races and
production extraction. Each PDF job may restore one same-day image archive. Only
the document host can save one archive after a successful proof, with the
[storage limit](github-storage-budget.md#daily-pdf-images) enforced before
export. The three live scans cover a clean capture, an expansion limit and an
embedded signature. No daemon runs more than one admitted container. Each group
runs once per attempt. Each PDF group has a 300-second native budget, six-minute
execution step and eight-minute job deadline including setup. The other groups
retain 16-minute execution steps and 32-minute job deadlines. Both PDF hosts and
the eight other hosts that launch Chromium start their existing apt index
refresh once as a transient systemd service. The same service installs the
selected packages only after a successful refresh. Both PDF hosts check the
engine version and installed extras against the original selection before
starting Docker. The service limit remains 120 seconds. The dependency step
waits for that exact operation and checks its result without polling or
retrying. No package refresh runs outside verification. The receipts enforce the
original 900-second combined execution span, 300-second browser limit and
individual command limits. Each host samples its own process tree every five
seconds for at most 1,800 seconds. No new schedule, credential, paid runner or
cache is needed. Diagnostics share the
[existing aggregate storage budget](github-storage-budget.md). Verify all
selected group jobs, the exact skipped set and the gate's per-command summary on
the exact Actions run and attempt. Failure of any group or receipt prevents
deployment.

The provider browser tests check the synthetic Chrome endpoint file locally for
up to 20 seconds per launch. They check promptly during the first half second,
then back off to at most one read per second after the first second. The limit
is 28 reads per launch, including the immediate check. This check has no idle
work and no deployed reads, writes, requests or retries, even on a failing day.
The restart tests still require the new browser's exact socket.

The two routed Sydecar capture fixtures advance a private clock only while
testing synthetic pages. The live agent retains the same 500 ms list sampling
interval, 12-attempt bound per list and two stable comparisons. Detail reads
retain their 250 ms sampling interval, 45-second deadline and 12 consecutive
observations for the undated layout. Both paths use the same capture logic. The
clock adds no scheduled work or provider, D1 or storage requests on idle,
failure or active days.

## Preview release storage

The automatic main-push release and explicit manual dispatch share one
serialized writer. They add zero idle-day requests and no background polling. A
deployment first runs one read-only D1 bookkeeping query. Only when migrations
remain does it export, retain and verify a backup, apply SQL and repeat the
query. Each inspection has a 30-second deadline, reads at most 1,025 migration
entries and accepts up to 1,024 in a 256 KiB response. There is no application
data scan. At two attempts per day that is at most four ledger inspections even
on failure. A current schema requires only the first inspection. It checks the
four policy endpoints and up to five inventory pages before deployment without
creating backup objects or credentials. Together with the final release phase
this path makes at most 23 R2 management, credential and object requests per
attempt.

Each backup or release-record phase reads four fixed R2 policy endpoints and at
most five inventory pages. It verifies the active parent API token (at most two
endpoints for user/account token types), then issues one 900-second temporary
credential scoped to that phase's exact object keys. There is no credential
cache or automatic request retry. Four object operations store/read the backup
and manifest; two store/read the final release record. The complete new storage
boundary has at most **30 provider requests per attempt**, independently of the
number of retained objects within its 5,000-item envelope. Policy/authentication
reads time out at 30 seconds; each PUT/read-back has a 120-second deadline. The
existing 45-minute deployment job deadline remains unchanged.

The explicit `preview-backup-storage-check.yml` probe shares that writer lane.
It adds zero scheduled or idle requests. Each manual invocation makes at most 14
provider requests: four policy reads, five inventory pages, three parent/
temporary-credential calls, and one synthetic PUT plus read-back. Its constant
43-byte payload transfers 86 bytes, is retained under the 14-day backup policy,
and counts toward the same 320 MiB cap. No retry, D1 export/mutation or Worker
deployment occurs. The job has a ten-minute deadline and the same per-request
timeouts. Run it once to diagnose a storage change; repeated probes consume
capacity and require the same reviewed run-volume envelope as release attempts.

Backup/manifest bytes are bounded at 16 MiB combined and release bytes at 256
KiB, so complete upload plus read-back traffic is at most 32.5 MiB per attempt.
Both paths reserve 256 KiB for release evidence before deploying. All retained
objects count against 320 MiB. Serialized admission refuses publication before
exceeding it. Failure never retries, deletes a recovery point or mutates D1. At
the documented two-attempt/day planning envelope, maximum storage-boundary work
is 60 requests/day, including an outage day; existing export, migration, build
and smoke work is unchanged. More attempts consume retained headroom and fail
closed when it is exhausted. These limits do not reserve account-wide Cloudflare
capacity.

Native regression coverage exercises 120 retained objects, empty inventory,
cursor and keyset continuation, fixed page bounds, privacy/retention failures,
credential scope/TTL and request signing, refused/ambiguous PUTs, corrupted or
oversized read-back, and exact-attempt release evidence. A successful local
check is not activation: deployment must retain and read back the actual
encrypted export before its first migration.

## Preview job evidence

The [private monitor](../deployment/preview-job-evidence.md) may make one
authenticated GET in the existing daily pass, with a ten-second deadline and no
retry. One web and one API invocation recheck Access and rate limits. The read
uses a single five-statement D1 batch, no writes and no object access. Allow up
to 2,000 reads for 17 receipt slots, at most 240 Watch checks across eight UTC
dates with their runs, three schedules and two indexed history ranges capped at
121 candidates each. With 120 then 240 older runs per provider and unrelated
activity the synthetic reader measured 14 reads each. The shared history
overflow case measured 249. Release verification reuses the existing GitHub job
steps without another storage or credential request.

Only the Preview API Worker records missing facts when explicitly enabled. No
additional timers, client polls, messages, provider calls, object operations or
retries. A daily start and finish plus one eligible evening start and finish
cost at most four operational writes even on an empty or failed day. These
distinguish a missed invocation from interrupted or idle work. Wrong-offset and
closed-session ticks, disabled collection and denied monitor reads add zero D1
work. No application records change for these receipts. A write failure leaves
evidence incomplete and never requests a retry.

For a useful day or outage, add one Plaid manifest and at most 100 admitted
envelopes times four attempts, including recovery after three retries. Results
match only their slot, due time and envelope within 24 hours. A terminal result
cannot be overwritten. The first duplicate invocation can set a flag once per
slot. Subsequent duplicates still cost indexed reads. The synthetic race,
duplicate and recovery case measured 417 reads and 404 writes including a
report. Reserve 900 writes and 5,000 reads per UTC day including the GET, two
overlapping days of receipts (twice 407 writes), two deployment canaries and
read headroom for duplicate deliveries. This assumes the existing two-release
volume and queue retry limits. Review sustained redelivery or increased volumes
before activation. This is a shared workload allocation, with no account-wide
enforcement implied.

## Overview history and UI Journeys

The wealth chart's one-shot timer calls a stable loader. Overview still makes
one history request on mount, on each range change or on an explicit retry.
Cleanup clears the timer and aborts the request. After success or failure an
idle tab makes zero further requests or writes over 24 hours. The catalogue uses
an in-memory loader for every range and inspection, with zero API calls. The
timer inventory reflects the loader parameter. The Overview browser test checks
the request sequence including a manual retry, and the Journeys browser test
rejects any API request.

## Holding detail interactions

Cash balance history adds no polling, provider reads, object-storage operations
or writes. Opening an account requests at most one five-entry page; full history
requests ten entries per explicit page action. A view-local cache reuses saved
pages for the same accepted revision. Reads abort when the view closes. Failure
waits for an explicit retry and never replays financial acceptance. Thus idle
and unattended failure days add zero work. Bank history uses three fixed D1
reads and projects the connection's accepted identity history linearly;
brokerage history uses two reads with indexed lookups for its recorded matching
family. The real D1 scale case measures history growth separately from returned
page size, using the bank maximum of 100 accounts, 120 brokerage positions and a
foreign household, and asserts zero writes.

Holding valuation evidence loads once when its editor mounts. History loads one
page when its disclosure mounts, then one page per explicit pagination or retry
action. Both reads abort on unmount, do not poll, and make no application
writes. History uses one indexed repository query for at most 31 receipts; the
120-position and growing-history D1 cost test bounds actual reads, including
empty and foreign results. Valuation evidence retains its existing fixed
two-query cost envelope.

Investment and valuation each submit one request per explicit Save. The pending
form disables duplicate submissions; failures preserve the draft and have no
automatic retry. After an individual private investment edit, read the saved
position with the same-company positions needed for estimates. A failed readback
retries only the GET. Invalidate the aggregate on acceptance and reload it once
when leaving the detail for the collection. The real D1 test covers 120
positions, repeated imports, an unrelated household and empty review results.
The selected readback uses at most eight statements in that fixture. The
pending-import check tests document status before inspecting child rows. These
interactions add zero idle-day or unattended failure-day network requests. The
link-copy confirmation uses one cancellable 1.6-second local timer after a
successful copy, with zero network or storage operations.

Accepted quote writes maintain the source's current price pointer and metadata
heads once, inside the existing acceptance transaction. Proxy refresh reads
these indexed projections and selects at most 500 changed candidates; repeat
calls can advance later candidates across multiple owned households. It adds no
temporary source cache, timer, request, retry or provider call. Holdings GETs
retain the passive price view and join metadata by household/source keys, so
enrichment does not materialize an unscoped shared price view.

### Daily browser protection

The Holdings browser reserves attempts under one exclusive Web Lock per origin
before network dispatch. Its local storage record contains the UTC day and three
counters only. Reserve 60 page loads (including preloads, retries and returns
from detail), 12 visibility refreshes and 400 private position readbacks per
browser profile per UTC day. Visibility shares in-flight reads and skips
successful overview responses younger than one minute. The overview includes the
planning projection, closing prices and the due-check flag. Opening a position
and returning without changes reuses that response. A save still requires a
fresh readback. Failed preloads surface the error for an explicit retry. An
exhausted allowance or unavailable storage stops that request. Failed and
cancelled attempts stay charged. No periodic timer, automatic save replay,
provider call, D1 write or remote reservation is added. With no activity this
costs zero. Failure and recovery share the same ceilings as successful reads.

The 120-position private fixture with four imports, no mappings and no cash
allows 10 statements and 2,300 D1 reads per overview. At 72 daily overviews plus
400 readbacks of at most 150 rows each, that workload costs at most 225,600
reads and zero writes. Company resolution, institution details, due sync and
baseline changes remain separate actions. A release with the older client or API
can still make separate requests for the overview sections.

The separate collection fixture with accepted cash allows 16 statements and
5,000 reads per overview. For one browser the 472 guarded Holdings GETs can
trigger up to 944 Worker invocations through the two-hop web proxy. For 72
overviews at this ceiling and 400 isolated readbacks at 150 rows each, the
modeled cost is 420,000 reads. The combined recurring envelope above reserves
another 1,430,000 reads, leaving 3,150,000 for other operations in that
scenario. Same-company groups, history and deployment sizes can increase
per-call cost. The guard limits attempts. It has no account usage feed, and
other profiles, cleared site data, API callers, other routes, jobs and releases
are outside it. The
[shared capacity prerequisites](../deployment/d1-safety.md#deferred-quota-activation)
still apply before enabling account-wide enforcement.

## Explicit connection recovery

The shared browser `requestKeel` helper owns one fetch for the existing Holdings
and legal-entity reads, initial preloads, and legal-entity creation. This moves
call sites in the runtime inventory; it adds no request, timer, polling, sign-in
probe or automatic authentication refresh. Alpha and legal-entity preloads
retain a one-read fallback after rejection (at most two attempts per initial
page load). Holdings requires an explicit retry after rejection. A save still
submits once per explicit action and never automatically replays an uncertain
write. Recovery uses the existing retry or a user-initiated page reload, which
runs the ordinary initial-load budget. Idle and unattended failure days add zero
requests, proxy invocations, D1 reads/writes or storage operations.

Manual Wefunder imports reuse the existing bounded template upload and
`private-holdings-auto-v1` ingestion/review path. They add one upload per
explicit Import action, with the same 500-row limit and existing acceptance
budgets, and zero scheduled work or provider-browser operations.

## Provider agent contract

PDF reader/scanner admission uses one local owner per rootless daemon across all
processes. It adds zero provider/API/D1/object operations on idle, outage or
useful-work days; provider scheduling, download ceilings and failure retries
remain unchanged. No owner runs while there is no extraction request. At most
eight requests occupy local admission slots, one container executes, and a
waiting request selects its parent pipe every 50 ms for at most 120 seconds
(2,400 local waits, no daemon polling). Admission failures do not retry. Each
admitted document operation makes four execution control calls, one preflight
occupancy call, one exact removal, and at most five absence checks: 11 local
Docker calls, each control call bounded at 10 seconds. Only retained containers
cause the four 250-ms cleanup settling waits. The owner cancels after 180
seconds and completes bounded cleanup before releasing capacity; reader/scanner
execution remains 30/90 seconds with unchanged memory, CPU, input/output and
independent 32/95-second watchdog limits. A dirty ownership journal, including a
create without a recorded completion acknowledgment, stops admission until
explicit operator recovery; age or missing PIDs never authorize concurrent work.
The runtime inventory's reader timer changes its error classification only; it
does not raise the deadline. Process races, caller death, supervisor death and
cleanup barriers are native regression gates.

Local stale-scanner maintenance is owned by the already admitted macOS
collector, not a background scheduler. An idle day starts zero maintenance
commands or timers. Fresh signatures, missing/invalid receipts and unsupported
service/CI paths start no maintenance build. For a confirmed signature age over
72 hours, each collector operation permits at most one attempt, rechecking the
immutable receipt and daemon under the publication lock. A source/receipt
mismatch refuses download rather than repairing unknown state.

The publication helper acquires locks without waiting and has a **5-second**
one-shot child deadline. One occupancy probe has a **15-second** command
deadline; a busy or dirty scanner owner prevents the build. The scanner-only
builder has a **420-second** parent-command deadline around its unchanged
**300-second** Docker build bound and genuine synthetic preflight under ordinary
scanner admission. Command output exceeding 16 KiB triggers termination and
failure; this is a post-append threshold, not a strict allocation cap. Command
deadlines request termination of the local child process group; the publication
helper deadline requests termination of its child and rejects even a successful
exit delivered after that callback fires. These event-driven timers are not hard
wall-clock deadlines under event-loop delay. Both clear their timers on
error/exit. Failures do not replay the command or retry the refresh, and an
unconfirmed-build marker blocks another build until explicit reconciliation.
Killing a client does not establish Docker-daemon cancellation or safe recovery.

For N admitted collector operations and P stale adapter invocations, a maximum
useful or failure day adds at most N build starts and N occupancy probes, plus P
parent publication validations and at most N inherited-builder validations.
Later stale documents in an operation still enter the lock before the
already-attempted check, so P must not be replaced by N. The capture download
admission limit of 24 documents per run bounds P at 24N: at most 25N validator
starts, or 75 within the three-capture planning envelope. Explicit manual
setup/build operations also use the publication helper and are counted
separately. The existing three-capture planning envelope allows at most three
build starts, not a hard daily quota: manual captures and retries increase N,
and document invocations increase P. This maintenance adds zero Keel API, D1 or
R2 operations. Signed package, registry and FreshClam traffic inside the
existing builder is cache- and upstream-dependent; its request and byte totals
are not measured or bounded by this wrapper. No zero-network or exact daily
vendor-request ceiling is claimed. Shared VM contention and retained build state
remain possible; these deadlines are not resource isolation guarantees. Focused
fake-clock child-process regressions protect the actual deadlines and cleanup,
alongside stale-only routing and publication-lock race tests.

The verification-only orphan probe registers exactly two passive HTTP waits on
that same rootless socket, for next exit and removal, before starting the
worker. It makes no repeated lifecycle queries or retries. Registration is
bounded at 10 seconds, exit observation at 45 seconds after the caller-death
barrier (35-second watchdog plus 10-second response allowance), and removal
observation at 10 seconds after exit confirmation. Responses are capped at 4 KiB
each and observers are cancelled on every outcome. This replaces deadline
polling in the proof only; production call counts, admission, execution and
cleanup budgets above are unchanged.

The envelope is one always-on process per provider, three providers, and one
deployment. Additional workers, households, or deployments require a new shared
account budget. Do not silently multiply this envelope.

| Work                                       | Cadence or bound                                    | Reason                                                                                                                              |
| ------------------------------------------ | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Idle reconnect discovery                   | 60 seconds after the previous check completes       | Roughly 30 seconds average and 60 seconds maximum scheduling delay while healthy and idle; network and browser startup add latency. |
| Tokenfolio/Sydecar queued update discovery | 60 seconds                                          | Preserve the existing manual-update response target; D1 owns actual capture scheduling.                                             |
| AngelList queued update discovery          | Daily, or immediately after reconnect               | Preserve its existing update cadence.                                                                                               |
| Credential and agent activity timestamps   | At most once per five minutes each while idle       | Presence is approximate; no need to persist every authentication or empty lease.                                                    |
| Active reconnect status                    | Five seconds, capped by the 15-minute session lease | Cancellation/sign-in detection remains responsive only while there is actual work.                                                  |
| Transient idle failures                    | 60, 120, 240, 480, then 900 seconds                 | Stop an outage from becoming a request storm. Success resets the delay.                                                             |
| Authorization failures                     | 900 seconds                                         | Repeatedly rejected credentials cannot make progress; revocation is still checked on every request.                                 |

Update failures back off separately from reconnect discovery, so a broken
provider browser cannot delay the reconnect that repairs it. A successful
reconnect bypasses the update retry delay and checks for work immediately. Local
update, retry and hourly renewal discovery deadlines use elapsed time within the
running process. Adjusting the host clock cannot move those deadlines. Persisted
schedules, provider expiry and D1 leases still use absolute timestamps.

Portfolio checks acquire a run before opening a provider browser. Sydecar closes
Chrome after captures, sign-in verification and session maintenance, preserving
its profile without running an idle page. Empty checks must open zero browsers;
the one-minute discovery clock cannot become 1,440 browser launches per day.
Browser startup failures follow the leased operation's bounded failure path.

Owned Chrome shutdown makes one loopback `/json/version` read and one root
browser WebSocket connection, then sends only `Browser.close`. Discovery and
connection share the existing five-second control deadline; the owned process
still has five seconds to exit normally. Discovery rejects redirects, caps its
streamed body at 4 KiB, and validates that the browser socket stays on the same
loopback authority. Shutdown does not attach to pages or wait for their scripts.
It adds no polling, retry, provider/API/D1/object operation or idle work. Within
the existing 17-preparation daily envelope, it makes at most 17 local discovery
attempts and 17 local browser connections on useful or failure days; idle days
make none. Repeated manual work still consumes the existing admission allowance.
A socket acknowledgement, signal or timeout never proves a saved session: normal
zero process exit and the existing saved-profile verification remain required
before completion. Local or CI proof does not activate this change on an
existing provider agent; fleet credentials, identities and profiles must be
preserved.

Tokenfolio's passkey/MFA classification inspects only visible DOM controls in
the existing page-readiness check. It adds no browser launch, network request,
API/D1/object operation, timer, credential probe, or retry. Existing 45-second
portfolio readiness and 15-minute reconnect deadlines still apply; explicit
authentication challenges use the existing sign-in-required failure path. The
three-agent idle, continuous-outage, intermittent-recovery and maximum
useful-work day envelopes below remain unchanged, including the shared account
headroom. A synthetic browser regression fails under the former detector and
requires passkey/MFA recovery while rejecting hidden and optional controls; the
authenticated virtual-day usage gates continue to enforce the existing ceilings.

### Authenticated reconnect gateway

Tokenfolio and Sydecar use one Google-recovery owner inside an existing capture,
renewal or reconnect lease. It can advance one provider Google-entry control and
select one uniquely matching, previously bound Google account. Only allowlisted
provider login routes and a provider-owned Google popup or redirect can receive
these actions. Credentials, MFA/passkeys, consent, unknown or ambiguous
identities, and changed returned identities require user input. Technical
failures never establish that a sign-in expired.

Google's repeated identity attributes on a clickable account row and its nested
label count as one choice only when all nested identities agree. Separate rows
with the same identity and conflicting nested labels still require user input.
This uses the existing bounded DOM check, without additional network requests,
actions, waits or retries; the day and request-chain budgets below are
unchanged.

Sydecar can close its Google popup after account selection while the agent
checks for a challenge. A closed popup with a live opener leaves recovery
pending until the next scheduled check of that opener. Closure never verifies
the account. This uses the same lease, admission guard, deadline and identity
read, adding zero requests, waits or actions to the daily limits below.

Background recovery retains the existing 45-second readiness deadline and uses
at most 180 local 250-ms waits; it adds no retry, browser, discovery loop or
Keel request. Interactive recovery uses the existing five-second status owner
and 15-minute lease. Each action has a one-second deadline; each active check
performs at most one action. The authenticated Sydecar account read has a
one-second deadline and 256-KiB response cap. It uses the provider's existing
browser authorization, rejects redirects, and exports only a SHA-256 account
fingerprint. Tokenfolio learns the same fingerprint from the current
server-rendered Auth0/provider identity pair, or a current verified legacy SDK
identity. Neither raw account information nor provider credentials enter Keel,
logs, imports or public evidence. Missing or conflicting identity cannot
authorize account selection. Profile-scoped bindings are provider-owned, mode
0600, bounded to 256 bytes and replaced atomically; explicit setup may replace a
binding, while background recovery must match it.

Each authentication recovery admits at most 150 browser request chains,
including page assets, prefetch and OAuth popups. Chromium's redirect ceiling
and possible CORS preflights reserve at most 6,300 HTTP hops per preparation
(150 chains × 21 hops × 2). The guard closes owned OAuth pages before removal;
it is removed after successful identity verification so it cannot truncate the
subsequent holdings/document capture. Failed background recovery closes its
page, preserving the profile. No authentication guard or identity read runs
while idle.

During background Sydecar recovery, Chromium can issue the first Google
navigation before the popup has a frame. Only the bound account's Google sign-in
action on the Sydecar login page can admit one such GET to Google's OAuth entry
point with a Sydecar referrer. Subsequent requests must belong to that login
page's Google popup. The restored-tab filter remains in place. These requests
pass through the existing authentication limit and, during renewal, the
whole-operation limit. There is no additional browser, retry, timer, Keel
request or storage operation on idle, failed or successful days. Verify
activation on the existing OVH Sydecar unit with a leased background capture, a
bounded recovery event when sign-in is required, and a completed import. Check
the next renewal separately.

For one deployment and the existing three-provider envelope, conservatively
reserve 17 bounded preparations per useful/intermittent/failure day: daily
Tokenfolio capture, Sydecar capture plus up to nine maintenance attempts, and
three preparations per explicit reconnect for Tokenfolio and Sydecar
(interactive, saved-profile verification and immediate capture). This reserves
107,100 provider HTTP hops and at most 17 small Sydecar account reads, with a
4.25-MiB aggregate response cap. Actual no-auth captures add only the identity
read; Tokenfolio's server-rendered identity adds zero requests. Repeated manual
runs and reconnects multiply their active allowance. Existing browser startup
and capture/document allowances remain separate. A metadata lookup is memoized
per recovery owner, including a failed lookup, rather than repeated on every
check.

Idle and unattended outage days add zero Keel API/proxy calls, D1 reads/writes,
object operations, polling or heartbeats. The existing virtual-day client/auth/
repository gates retain their independent idle, failure and useful-work
ceilings. Native browser regressions cover both providers, exact account
selection, user-only MFA, unknown/duplicate/changed identities, request
exhaustion, redirect/size limits and production tsx serialization. Deployment
must update both long-running provider clients and their private account
bindings; an API/web release alone does not activate this behavior.

The provider worker owns one named Tunnel and one loopback authentication
gateway only while an existing reconnect lease is active. Each launch pins
post-quantum QUIC with no alternate transport or extra retry loop. Setup and the
operator's configuration check each run one local `cloudflared` help command per
provider with a three-second timeout. This adds no scheduled work, network calls
or D1 operations. D1's unique active provider constraint and the
provider-specific fixed loopback port exclude duplicate owners. No gateway, key
fetch, readiness probe or viewer timer runs while idle. Idle-day and unattended
provider-failure-day API/D1 ceilings remain unchanged. The full virtual-day
client and actual D1 counter fixtures retain their idle, continuous outage and
intermittent recovery assertions.

Each lease lasts at most 15 minutes and admits one WebSocket viewer, including
racing upgrades. A touch viewer can reattach after a dropped stream for at most
60 seconds, bounded by its original JWT and lease deadlines. The gateway checks
Access on every upgrade and atomically rotates the tab's single-use key digest.
The browser clears the selected paste target on app switching and stream loss.
Desktop disconnects without a registered key end admission. The gateway caps JWT
verification at 256 allowed-route attempts per lease and eight concurrent
verifications, with at most 16 inbound TCP connections. Readiness retains the
30-second startup deadline, three-second request timeout and 250-ms retry
interval (at most 120 probe attempts). A service identity can receive only the
current lease nonce; viewer requests require the exact requesting user and
application audience. There is no authorization-result cache.

Before starting the Tunnel, one local esbuild child packages the installed noVNC
SDK into one browser module, with a five-second deadline and a 2-MiB output cap.
It exits after packaging; no build service remains while idle. The generated
viewer loads one module instead of sending the SDK's dependency graph through
the small admission gateway in parallel. The native viewer case uses a 32-module
synthetic SDK and requires successful painting with exactly one module request.
TCP, cryptographic concurrency, total requests and lease limits remain
unchanged. Packaging failure closes preparation through the existing failure
owner; it adds no retries, Keel/D1 requests or object operations.

The JWKS client starts only on an admitted lease, times out after three seconds,
caches public keys for five minutes and imposes a 30-second cooldown on unknown
keys. Budget at most 31 key downloads per 15-minute lease, including a boundary
request. Neither key downloads nor viewer/probe requests invoke Keel Workers, D1
or object storage. Their edge/Tunnel traffic is separately counted. The Tunnel
retains cloudflared's bounded reconnect backoff inside the lease. Gateway expiry
and established viewer JWT expiry each use one cancellable local timer. A
disconnected viewer replaces its JWT timer with the earlier recovery or
authorization deadline. Its open tab makes at most ten automatic upgrade
attempts per 60-second interruption (0.5, 1, 2, 4, 8 then 10 seconds between
attempts). Hidden or offline tabs wait for visibility or connectivity. All
attempts count toward the same 256 verifications per lease. The tab computes 255
SHA-256 hashes once per viewer. The gateway hashes at most ten times per
authenticated resume to allow for lost attempts without accepting replay.
Recovery reuses the existing display, browser and tunnel. The worker skips
sign-in checks while detached, continuing the existing cancellation and lease
checks. HTTP backend timeout is three seconds. Closing the gateway destroys
sockets. Existing five-second server status polling owns cancellation detection
and retains its 180-check ceiling per full lease.

For three full reconnects, gateway admission adds at most 768 verification
attempts and 93 JWKS requests, with zero new D1 writes or object operations.
User link opening adds one passive GET followed by the existing consumption work
on POST. The leased subject uses an indexed user join in the existing
winning-lease query, with no extra repository round trip. The
positive/empty/foreign and growing-history D1 holdout measures this query and
inspects its plan. Repeated explicit user reconnects multiply these active
costs; a multi-customer public service needs atomic aggregate admission limits
and a new shared-account budget before launch. The current three-provider,
one-household operating envelope is not a public tenancy budget.

### Sydecar session maintenance

The provider's observed access-token lifetime is one hour and refresh-token
lifetime is twelve hours; its open-page idle logout is earlier still. Closing
Chrome prevents that idle logout but cannot preserve server authorization across
a daily capture interval. The existing Sydecar process checks for a maintenance
lease once per hour (24 additional authenticated requests per day). D1 admits
maintenance six hours after initial capture or fresh reconnect. A verified
renewal retains at least four hours of expiry headroom and checks again within
six hours; an eight-hour lifetime therefore schedules the next check in four
hours. A twelve-hour lifetime keeps the existing six-hour cadence. Later healthy
captures retain an earlier maintenance deadline: a working access token does not
prove fresh refresh-token lifetime. A fresh reconnect can restart the six-hour
window. A capture recovering from a failed or crashed renewal also restarts that
window together with its retry counter, preserving the existing recovery policy
without admitting hourly failures. The macOS Sydecar job also wakes hourly;
capture scheduling remains in D1.

Only a reconnect that wins the transition from opened to connected restarts
maintenance. Its verification and status change check the same open session,
provider, household, lease and expiry in one batch. Cancellation, failure,
persisted expiry or an earlier completion leaves a late delivery with zero
writes, including when a new renewal has already started. Renewal admission
persists any expired reconnect in the same batch, even before the next browser
poll. This adds one indexed expiry statement per admission batch and an indexed
session check on completion, with no extra requests or round trips. At most one
active session per household and provider can need expiry.

Only the winning Sydecar or Tokenfolio capture may change agent status or
scheduling. Agent updates, Sydecar verification and the terminal transition
match the same live lease in one batch. An old result writes nothing and
receives the existing invalid-lease response. Expiry cleanup also matches the
observed deadline so it cannot cancel a document extension. A concurrent
schedule change keeps its chosen deadline, including when updates are turned
off, even if the capture finishes or expires. These indexed checks replace a
separate lease read at completion. Upload admission still checks the lease
before staging.

One atomic five-minute lease excludes competing maintenance, capture and managed
reconnect browser ownership. Already queued captures and reconnects win
admission. An admitted operation opens the ordinary provider application so its
own client renews its session. Success requires a ready portfolio, an unexpired
access token and at least eight hours of provider-issued refresh lifetime. Only
expiry metadata leaves the browser. No provider credential or account claim is
sent to Keel. The operation has a two-minute deadline after browser startup,
closes its browser before reporting, and admits at most 150 page HTTP requests,
including assets and auxiliary calls. Chrome starts with no tabs and background
networking disabled. A blank startup URL alone permits restoration of older
provider tabs before the request guard attaches; cold-browser tests require zero
pages before installing routes, even after a prior portfolio visit. Chrome can
also defer restoration until the first explicit window opens. Sydecar admits
requests only from pages explicitly created by its operation, closes restored
tabs, and keeps its existing bounded agreement-popup interception. Tests count
exactly one provider document navigation per operation across repeated cold
starts; a zero-page startup assertion alone does not establish that boundary.

A reconnect requested during maintenance waits for its bounded provider
operation and browser cleanup, then the next one-minute discovery check. Browser
startup, cleanup and network latency add to that active-work delay. Once an
interactive reconnect starts, its existing five-second cancellation checks
remain unchanged. Maintenance does not add a second status-polling loop.

After an error or crashed lease, the next attempt is at least an hour later.
Three unclassified failures or crashed leases stop maintenance and expose an
error. A confirmed provider authorization rejection stops immediately. A fixed
transport or provider-service error may recover after the third attempt only
while previously observed refresh expiry remains in the future. This metadata
never proves authorization and cannot restore a session the provider cleared. A
verified reconnect or successful capture resets the consecutive counter. Turning
scheduled updates off disables maintenance. Authorization and revocation remain
current on every request. Maintenance never creates an import or advances the
portfolio's last/next capture time.

The lease check and atomic update both consult the renewal's own rejection. A
failed capture can change the reported capture error without reopening
maintenance. The consecutive attempt counter stays at three during extended
recovery, so every further lease requires a completed transport or service
failure and a refresh expiry strictly after the check time. A crash during
extended recovery stops further attempts. These guards add no requests, timers
or database round trips.

A separate indexed attempt history atomically enforces nine admitted renewals
per agent in any rolling 24 hours, including concurrent callers, successful
captures and reconnects that reset consecutive retries. The admission batch
prunes only that agent's expired history and records the winning lease. At most
nine current-window rows remain; old rows are removed on the next admission.
Crash cleanup retains its existing three-attempt stop and does not infer a safe
retry from the previous attempt's transport classification.

With the ordinary twelve-hour lifetime, the successful virtual day performs
three renewals (hours 6, 12 and 18). Shorter verified lifetimes can increase the
cadence. Completion allows for the existing five-minute lease age after the
browser verifies eight hours; it never permits an expired lease. Success and
typed transient recovery together with intermittent failures share the
independent nine-attempt ceiling, or 1,350 admitted provider-page HTTP requests.
Every attempt still has the two-minute operation deadline, five-minute lease and
150-request admission limit. No new process, polling loop, discovery request or
page fetch is introduced. The runtime call inventory changes only the existing
completion payload, carrying validated expiry metadata or a fixed failure
category instead of token values.

Actual-D1 day tests include three transport failures followed by recovery on the
fourth attempt, the existing maximum intermittent pattern, and both idle and
unclassified outage paths. They cap nine browser starts, exactly 24 discovery
calls, ten D1 round trips per request, 150,000 reads and 2,000 index-inclusive
writes. The additional attempt-history writes must fit that existing ceiling; no
workload limit is raised. No Keel object reads, imports or financial writes are
part of maintenance. Existing useful-capture reserves still apply separately.

Intervening manual captures at hours four and five must leave renewal due at
hour six. A virtual-clock regression follows the production completion
statements through the real client, web proxy, API authentication and repository
lease; the former deadline reset fails it. Repository tests also exercise full
capture completion and fresh reconnect separately. Retaining the earlier capture
deadline does not add a producer or timer; the independent recovery admission
index and retry bound are described above. The idle, failure and useful-work
envelopes and independent D1 ceilings remain unchanged. An additional day
holdout completes captures hourly after reported failures or expired leases.
Resetting retries without the recovery window admits 24 failed maintenance
operations; the guarded recovery path admits four, at hours 0, 7, 14 and 21 with
hourly discovery. The authenticated client holdout also rejects a retry one hour
after recovery. This remains inside the existing nine-attempt rolling-day
ceiling and does not raise any workload limit.

One bounded failure event records the refresh request count, HTTP status and a
fixed transport-error category. It observes only the operation's owned page and
the provider's exact refresh endpoint; it makes no extra requests and does not
record URLs, headers, bodies, credentials or raw error messages. Real-browser
tests distinguish a rejected refresh, provider-service failure and DNS failure
while keeping authentication fail-closed. A sign-in page alone cannot
distinguish those causes: the provider client may clear its session after any
refresh error.

The observer also records a fixed response-content category and, for bounded
uncompressed JSON error responses of at most 4 KiB, one of the provider's three
public refresh-error codes (expired, invalid, or unknown token). Unrecognized,
oversized, encoded, malformed or unavailable bodies remain unclassified; no
provider message or extra field is logged. It waits at most one second for
diagnostic response reads within the existing two-minute renewal deadline. This
adds no provider requests or polling timers. Persisting the fixed category and
expiry permits the bounded recovery policy above; actual D1 counters include
those writes and the independent attempt history. An invalid refresh token does
not by itself prove that another login caused the rejection. A synthetic
revocation case demonstrates why a successful capture using a still-valid access
token cannot establish refresh-token health.

Chrome's close-command acknowledgement precedes completion of profile writes.
The worker waits for the exact profile's processes to exit normally before
reporting success; it does not send a termination signal immediately after that
acknowledgement. Normal exit has a 30-second bound. If it cannot be confirmed,
the existing termination path can take another 30 seconds and runs only as
cleanup; the operation fails instead of reporting a saved session. Both waits
remain inside the five-minute lease alongside the two-minute renewal and browser
startup. Cold-start Linux tests use this actual worker shutdown path and enforce
token rotation across successive renewals and the following daily capture. They
do not substitute the reconnect flow's different graceful-shutdown helper.

Real Chrome tests model one-hour access and twelve-hour refresh expiry across
cold starts. The former close-only behavior loses authentication after a day;
normal provider refresh at hours 6/12/18 preserves the following daily capture.
The browser suite also invokes renewal through the service's production `tsx`
entrypoint, checking valid, missing, malformed and expired session metadata in
real Chromium. Playwright's own transpiler does not cover that serialization
boundary; browser callbacks must not depend on Node-side transform helpers. This
synthetic proof must be followed by a deployed renewal event and the next
scheduled live capture without another sign-in. Account revocation, changed
provider policy or downtime beyond the refresh deadline can still need
reconnect.

Tokenfolio's hosted sign-in is recognized only on its dedicated Auth0 origin, a
recognized login/MFA route, and visible credential fields and a submit control
within the same form. Unrelated hosts, hidden forms, settings and incomplete
pages stay unsupported. This classification adds no provider request or silent
authentication contract; the retained browser and ordinary daily capture cadence
are unchanged. A hosted login that requires fresh credentials still needs the
user to reconnect.

Authentication performs an indexed database lookup for each request. There is no
authorization cache. First use of a replacement credential retires older
credentials atomically, independently of the timestamp cadence. Heartbeat
updates also have a SQL time predicate so concurrent requests cannot bypass the
write interval. These timestamps are not indexed; adding an index to an updated
column requires recounting D1 row writes.

For three idle reconnect loops alone:

| Interval     | HTTP checks/day | Typical / maximum scheduling delay |
| ------------ | --------------: | ---------------------------------- |
| Five seconds |          51,840 | 2.5 / 5 seconds                    |
| 30 seconds   |           8,640 | 15 / 30 seconds                    |
| 60 seconds   |           4,320 | 30 / 60 seconds                    |
| Five minutes |             864 | 2.5 / 5 minutes                    |

These figures exclude queued-update checks. One minute keeps the same response
target as the existing portfolio update loop with half the reconnect traffic of
30 seconds. Five minutes saves more requests but delays a user-requested
reconnect by up to five minutes. Subsecond updates would require a separately
budgeted push design. A timer should follow a response target and cost envelope,
not a generic preferred interval.

## Executable ceilings

`scripts/provider-agent-d1-cost.test.ts` drives the production scheduler, actual
client helpers, web/API routing, authentication, and real SQL for complete
virtual days. Its combined three-agent day includes the maximum intermittent
renewal pattern and enforces these shared ceilings:

- 10,000 HTTP requests;
- 20,000 Worker invocations, conservatively counting both web and API;
- 150,000 D1 rows read;
- 2,000 D1 rows written, including index maintenance; and
- 10 D1 round trips for any one request, independent of credential history.

The fixture includes 120 retired credentials and checks the authentication query
plan for indexed lookups. It records the complete SQL trace, then executes every
operation in real D1 and validates results and consumed change counts. Actual D1
billing counters establish the read and write limits. A heartbeat index must fit
those limits, including its maintenance writes. Worker invocations are not
asserted to equal billable requests. Schema review and deployed usage evidence
remain necessary.

`scripts/provider-agent-usage.test.ts` retains the cheaper capture, cleanup,
authorization, latency and backoff cases. Its queued-update latency starts at
the first explicit request. Repeated clock ticks cannot reset that timestamp.

For context, Cloudflare's published free allowances are 100,000 Workers requests
and 100,000 D1 rows written per day. The caps above reserve substantial headroom
for other account traffic and useful captures. Recheck current allowance and
billing definitions when changing the envelope:
[Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and
[D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/).

When reconnect discovery itself fails, the failure-day ceiling is 105 requests
per agent including the first recovery check. An update-only failure allows
1,440 reconnect checks plus at most 105 update attempts per agent per day.
Separate tests preserve queued reconnect detection, immediate work after
reconnect, five-second cancellation checks, lease expiry, and immediate
credential revocation. Keep ceilings independent of implementation constants.
During a budget change, temporarily restore the former timer or write cadence
and prove the unchanged budget test rejects it; then restore and verify the fix.

## D1 billing-counter gate and combined envelope

The SQL-only change counter above is supplemented by actual workerd D1 metadata
in `scripts/provider-agent-d1-cost.test.ts`. The production client, web proxy,
authentication and repository path run inside a virtual day against in-memory
SQLite. Every SQL operation, binding and result is recorded, then replayed in
order against a fresh workerd D1 database with the same migrations and seed.
Every D1 result must match the behavior run. Original transaction boundaries are
preserved, and actual D1 metadata supplies the full-day billing totals; SQLite
never supplies estimated billing counters. Missing operations, divergent
results, failed SQL or missing billing metadata fail the gate. Transport chunks
reduce host/workerd crossings without omitting repeated polling operations. Keep
the independent ceilings below separate from scheduler constants.

| Workload                                           | HTTP requests | Web/API invocations | D1 rows read | D1 rows written |
| -------------------------------------------------- | ------------: | ------------------: | -----------: | --------------: |
| Three idle agents, measured                        |         7,225 |              14,450 |       77,165 |           1,725 |
| Three agents with successful session renewal       |         7,228 |              14,456 |       77,248 |           1,731 |
| Three agents with a renewal outage                 |         7,228 |              14,456 |       77,250 |           1,732 |
| Three agents with intermittent renewal failures    |         7,234 |              14,468 |       77,353 |           1,743 |
| Three idle agents, ceiling                         |        10,000 |              20,000 |      150,000 |           2,000 |
| Three revoked agents, measured                     |           288 |                 576 |          288 |               0 |
| Three revoked agents, ceiling                      |           300 |                 600 |        1,000 |               0 |
| Three maximum-length setup sessions, unprovisioned |         1,080 |               2,160 |            0 |               0 |
| Three setup sessions during an outage              |            24 |                  48 |           48 |               0 |
| Three browser reconnects, healthy measured         |           537 |               1,074 |        2,148 |               0 |
| Three browser reconnects, failed measured          |            15 |                  30 |           60 |               0 |

Setup runs only on explicit setup. `/api/session` checks current authentication
and household ownership with an indexed, small projection. Reconnect UI checks
have a five-second healthy interval and the server's 15-minute deadline. Active
status checks use ten seconds and stop after 30 minutes; transient browser
errors back off at 60/120/240/300 seconds. A hidden tab makes no checks, focus
cannot bypass the next deadline, and terminal state stops the timer. Across
eight conservatively simultaneous UI loops, a virtual day permits at most 1,440
healthy or 72 failed checks. Every auth request still validates current
authorization.

### Public-source queue

Scheduled and manual scans share 30 checks per UTC day across the database. Both
inserts in the admission batch select from the same eligible sources and count
prior checks by the requested-time index. Failed, expired and unfinished checks
still count. A full day admits no new run or queue messages. A job may register
40 candidate URLs and persist 40 observations, but cannot enqueue child jobs.
Discovery enters the indexed due queue. Healthy sources retain seven-day checks;
failures are eligible after an hour and picked up by the next daily schedule. A
larger backlog therefore affects freshness: 120 immediately due sources need at
least four daily batches, and new discoveries can add backlog.

The real scheduler/processor/D1 test includes 120 targets. A maximum discovery
day of 30 jobs produces 1,200 observations plus discovered sources. The
synthetic day measured 44,224 reads and 34,443 index-inclusive writes, 424 D1
round trips, 30 queue messages, 30 object writes and 30 source fetches.
Including the two DNS resolvers with parallel A/AAAA, the external request bound
is 150. Each DNS request has a five-second deadline; the source request has a
ten-second deadline and a 1 MiB response limit. URLs and public-address checks
remain fail-closed.

A duplicate tracked delivery writes no database rows, observations, or objects.
The 30-job replay measures 90 reads and 60 D1 round trips. A later newly
admitted check still records its own attempt. Four complete legacy outage
attempts per job (the configured three retries plus the first attempt) measured
1,440 reads and 1,200 writes, with at most 600 external requests. An empty day
makes one indexed scheduler read, at most ten scanned rows, zero writes, and no
queue call. The busy-day ceilings are 150,000 reads and 38,000 writes. A failure
day allows 20,000 reads and 8,000 writes. The test asserts the queue retry
config and rejects recursive sends.

Manual and scheduled source selection now spread the batch across companies,
with at most two checks per company enforced again during atomic admission. The
120-company, 6,000-page holdout measures 72,722 D1 rows read for both selections
together (two round trips, zero writes; combined ceiling 80,000). The scheduled
share stays within the existing 150,000-row busy-day allowance; no source-fetch,
retry, queue, or object-write budget is increased. The empty 6,000-page case
retains one due-index lookup and at most ten rows read. Query plans have no
correlated subqueries.

Website search is a separate explicit user action: one provider request, no
pagination or automatic retry, at most five suggestions, a ten-second deadline
and 256 KiB response cap. It does not fetch suggested sites or run on a cadence.
Website confirmation records one scoped identity decision and registers its
homepage through the existing bounded target triggers. Read/unread actions use
one D1 round trip on change, two on an idempotent replay or conflict, at most 30
rows read and three writes including the primary-key index. Neither action
changes source polling or financial acceptance. Receipt reads use the existing
Alpha query and a primary-key join, without another repository round trip.

### Portfolio Watch progress

The owner is one foreground Portfolio Watch page observing one admitted run.
Manual and scheduled scans share at most 30 checks per UTC day. At the daily
limit a manual scan queues zero checks. The response does not distinguish that
case from a scan with no eligible sources. Capacity resets at midnight UTC.
Atomic admission permits one active check per source. A check has a two-minute
claim lease and four processing attempts. The run deadline is fifteen minutes.
Uncertain queue dispatch remains visible as pending until completion or timeout.
No heartbeat, additional cron, source-fetch cadence change, or GET-side
reconciliation is introduced.

The freshness target is completion detection within ten seconds plus request
latency while visible and healthy. One initial activity read plus ten-second
polls before the deadline is at most 90 reads per run. A manual start and a
terminal response each refresh coverage once. Requests never overlap, have a
fifteen-second network timeout, and stop on terminal status, unmount, or
deadline. Hidden tabs do not poll; focus events share the same clock. Failures
back off at 60, 120, 240, then 300 seconds, with at most six reads including the
initial request before the fifteen-minute deadline. An idle page makes one
initial read and no recurring requests for the rest of a day. An explicit page
change, refresh, or check is separately user initiated.

Both activity endpoints use the normal browser proxy and current Access
verification on every request. `GET /api/watch/activity` takes five D1 round
trips and zero writes. Its 120-company holdout stays below 5,000 rows read as
history exceeds 19,000 checks across two households, including repeated
timestamps and both ordering keys. Filling all fifty source slots for every
company creates a 6,000-source holdout: the full page reads 22,326 rows against
a 30,000-row ceiling. This full coverage read happens on entry, explicit
actions, and completion. Company search is a user-initiated activity read with a
250-millisecond debounce, a 200-character limit, cancellation of obsolete reads,
and the same fifteen-second timeout. It filters the full household before the
twenty-company page and keeps the five-round-trip, zero-write budget. Positive,
empty, literal-punctuation, paginated and unrelated-household searches run
against the 120-company, 6,000-source history holdout within the unchanged
30,000-row cap.

Recurring requests use `GET /api/watch/activity/progress?runId=…`, which reads
the selected run's sources and twenty recent runs. New runs have at most 30
checks. Older runs with up to 40 remain readable. It takes three D1 round trips,
zero writes and at most 3,000 rows read, even with 6,000 sources and the history
holdout. One full active day reserves 450,000 reads, 450 D1 round trips, zero
writes and 200 proxy/API invocations, including up to three full coverage reads
and 89 progress polls. The measured active case uses 204,251 rows and 180
invocations; completion is detected within ten seconds. The existing Alpha
projection is refreshed once on completion, within the existing
foreground-session allowance. Source fetches, DNS, queue deliveries and R2
writes remain in the public-source workload above and do not multiply with
browser polls.

`scripts/portfolio-watch-activity.test.ts` advances a full virtual day through
the real browser helper, web proxy, API authentication and D1. Healthy, hidden,
expired-credential and terminal cases enforce these independent ceilings and
ten-second detection. Browser tests additionally exercise the actual hook,
reload, failed reads, empty results and pagination. The former enqueue-only UI
cannot pass the completion/readback assertions. Polling full coverage instead of
progress exceeds the unchanged 450,000-read daily ceiling in the 6,000-source
holdout. No auth caching or weaker cost limit is used to accept the new
runtime-call inventory.

### Useful-work reserve

Tokenfolio's legacy Deal Snapshot inspection returns through its existing single
portfolio navigation, now without the investment ID. The caller accepts the
already closed drawer and still requires the active list and full snapshot
reconciliation. This changes one runtime navigation fingerprint with zero added
idle-day, failure-day or useful-work-day navigation, API, D1 or object
operations. The navigation and readiness waits each retain their 30-second
bound; document capture retains its 24-document, 64-MiB and 20-minute limits. No
polling, authentication, retry, lease-renewal or shared daily ceiling changes.

After document inspection, the capture also waits at most 30 seconds for the
last expected holding row to become visible and then requires the exact list
count. This local DOM readiness check runs only within an admitted capture,
including after its final document return. It adds zero browser launches,
navigations, API, D1 or object operations on idle, failure or useful-work days;
all existing scheduling, document limits and independent daily ceilings remain.

For one deployment, three agents, one bounded foreground session, three explicit
setup sessions, the daily source batch and three 120-position accepted captures,
reserve 480,000 D1 reads for agents/source work plus captures (150,000 +
150,000 + 3 × 60,000, before UI/other reads), and at most 64,000 writes (2,000 +
38,000 + 3 × 8,000). The cash allowance below adds 500,000 reads and 800 writes
across two cash-enabled deployments. Portfolio Watch progress adds the
450,000-read foreground reserve above. Reserve at least 20,000 writes and 3
million reads for other useful work, historical-growth allowance and operations.
The remaining Worker-request headroom is over 70,000 using the conservative
two-hop invocation count plus bounded UI/setup/source activity. Invocation
counts are not asserted to equal billable requests.

This is a declared envelope, not a guarantee for arbitrary manual imports, 50
simultaneously large brokerage updates, more households, repeated manual scans,
new deployments. Those require a new combined budget before activation. A
120-position capture measured about 51,000 reads and 7,083 writes with all
foreign keys and continuity triggers enabled; this is deliberately a positive
reconnect case, not an empty query. See
[query and Worker audit](query-and-worker-cost-audit.md) for individual paths
and regressions. Cloudflare allowances are shared across the entire account:
[D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/).

### Investment review recovery

Automatic investment review adds no background scheduler. The owner is either
the existing accepted-import operation or one foreground Legal entities page.
Ingestion runs after accepted source evidence; page entry recovers already saved
positions. The freshness target is the completion of that operation, with a
30-second browser deadline. Navigation aborts the browser request; a server
transaction already admitted may finish atomically. Failure exposes an explicit
retry. There is no network retry, focus refresh or idle heartbeat.

Admission is 120 positions per transaction. An existing import's 500-row cap
limits recovery to five sequential batches. A page likewise stops after five
batches and offers continuation. Stale transaction races allow at most three
attempts; they do not enqueue additional work. Authentication remains current on
every request. The operation reads only D1 projections and evidence: zero
provider calls, object reads/writes or PDF processing. Normal document capture
keeps the existing 24-document per-run limit and sandbox limits.

`scripts/automatic-investment-review-d1-cost.test.ts` measures the actual
client, web/API path and D1 metadata for a 120-position household. One
foreground session making 20 deliberate visits in a virtual day sends 40 HTTP
requests (80 conservative web/API invocations), reads 214,460 D1 rows and writes
zero rows. An idle open tab adds zero requests. A complete request outage makes
one failed request per visit with no automatic retry or application write.
Independent ceilings are 350,000 reads and zero writes for unchanged visits.

One inventory read takes eight trips and reads 5,428 rows, including current
company mappings and agreement scans. Adding 120 tied-date revisions per
position leaves those figures unchanged. Approved aliases are fetched once per
household.

A synthetic 120-row source import with 24 captured agreements costs 6,359
index-inclusive writes before automatic review. Automatic review adds 1,530, for
7,889 total, inside the unchanged 8,000-write accepted-capture allowance. A
separate one-time 120-agreement backlog costs 5,658 automatic-review writes; its
documents already exist and are not fetched again. Reserve up to 8,000 of the
existing 20,000 useful-work writes for one such backlog session, leaving at
least 12,000 for other useful work. Its 350,000-read visit ceiling also comes
from the existing 3-million useful-work reserve. This does not add a new
deployment or multiply the three-agent envelope. Repeated bulk imports or larger
foreground inventories require the existing combined-budget review.

Wefunder exact-entity linking uses that same bounded resolver, with zero added
requests, timers, provider calls or object reads. Its 120-position real-D1 case
uses eight round trips, 6,726 reads and 1,320 index-inclusive writes. After 24
tied-date profile versions per entity and a same-named unrelated household,
another 120 accepted positions use 7,690 reads and 1,320 writes. Both retain the
existing ten-round-trip, 25,000-read and 6,000-write ceilings. Unchanged retries
and empty matches retain the 8,000-read ceiling and write nothing. Current-name
projection maintenance runs only during migration or existing profile writes;
its index maintenance is included in the source-capture and backlog totals
above.

The runtime inventory change is one authenticated recovery fetch, the existing
initial-load timer's callback, and a single abort deadline. It introduces no
periodic callback. The history and unchanged-replay tests must pass before
accepting that inventory update. API/web deployment, reloaded browser tabs and
upgraded document agents are separate activation steps; local tests do not
establish live backlog completion.

## Browser page recovery

Module-load or render failures expose recovery as soon as the failure is known.
The owning browser tab does not reload automatically: only an explicit "Reload
Keel" action starts a fresh navigation through the existing startup and
authentication paths. Delayed portfolio failures leave the rest of the screen
and navigation available. The document also carries a recovery link before
JavaScript starts.

This adds no recurring producer, timer, sign-in probe, API call, or database
write. Across all deployments and agents, the added idle-day, failure-day and
useful-work-day background cost is zero; the existing combined allowance and
useful-work reserve are unchanged. Each deliberate reload performs the ordinary
page load, without automatic retry fanout. No agent restart is needed; existing
tabs must reload once to receive the new browser code.

`e2e/app-recovery.visual.spec.ts` drives the real browser startup path against
synthetic local D1. A virtual failure day with hourly focus, visibility and
page-show events permits one failed module attempt and zero subsequent API
requests until a deliberate reload. Failed and successful manual reloads retain
the route; login HTML and render exceptions cannot erase the recovery action.
The same recovery assertion fails on the former unguarded app.

## Activation and observation

Deploy the tested API and update all existing long-running clients before
claiming the idle rate is fixed. Check for active runs, preserve existing Linux
identities and profiles, and verify the restart uses the tested code. Observe a
bounded idle window with account-level requests and D1 row-write metrics.
Separate client HTTP calls, Worker invocations, billed requests, actual row
writes, and sampling limitations. A local simulation is not a live savings
measurement.

The PR must show the envelope, idle/failure budget, matched regression, latency
and security holdouts, headroom, and activation evidence or the exact remaining
activation step. An omitted daily cost estimate blocks readiness for recurring
work even when individual requests pass tests.

## Cash balance checks

Cash has no background loop, cron, webhook refresh, heartbeat, or automatic
retry timer. A due Sources-page visit starts the existing check; an open idle
page creates no additional traffic. The freshness target remains the first
eligible visit after seven days, with four live attempts per institution per UTC
month. Failure consumes an attempt and preserves the seven-day automatic
cooldown; a manual retry remains explicit and shares the monthly limit.

Exception-based acceptance removes the pending-review admission block. It does
not shorten either interval. The existing automatic-refresh POST also recovers
waiting D1 observations without a provider or object read. Unchanged recovery
writes nothing. Source acceptance invokes the existing baseline POST once when
accepted facts change; there is no new baseline polling loop.

The synthetic envelope is 20 institutions and 100 accepted accounts per
household, one foreground session with 24 hourly visits per day. Budget two
cash-enabled deployments conservatively. Tests force both the GET and POST on
every visit, which exceeds what the browser sends when checks are not due. The
test uses the real browser helpers, web proxy, API authentication with a signed
JWT and a synthetic JWKS endpoint, and real SQL; only Plaid and R2 transports
are simulated.

| Full day, per deployment                  | Idle within cooldown | Provider outage with all banks due |
| ----------------------------------------- | -------------------: | ---------------------------------: |
| Cash HTTP requests                        |                   48 |                                 48 |
| Web + API invocations                     |                   96 |                                 96 |
| Access certificate reads, upper bound     |                   24 |                                 24 |
| Plaid live requests                       |                    0 |                                 20 |
| R2 credential reads                       |                    0 |                                 20 |
| R2 writes/deletes                         |                    0 |                                  0 |
| Changed D1 rows                           |                    0 |                                 40 |
| D1 round trips, independent daily ceiling |                  600 |                                600 |

An invalid JWT is rejected before D1 or provider work on the next request.
Pending exceptions are included in both cases. Empty admission checks do not
update connection timestamps. Failure changes one sync-run row at insertion and
once at completion; its primary, account/start, and active-run indexes must also
be budgeted. A separately indexed latest-attempt projection lets the browser and
automatic POST skip admission during cooldown, including after failure. The
atomic repository admission still checks eligibility for every actual attempt.
Successful checks and acceptance are useful work and retain their separate
bounded source/decision writes.

`scripts/cash-request-d1-cost.test.ts` supplements the signed-JWT SQL test with
actual workerd D1 metadata. It includes 100 accepted accounts, 20 pending
proposals and 100 historical proposals. Authentication runs in the normal API
middleware with a synthetic verification hook; existing signed-JWT tests cover
certificate fetching and rejection. Measured idle day: 360 round trips, 111,528
reads and zero writes. Credential-storage outage day: 485 round trips, 97,003
reads and 140 index-inclusive writes, including 20 attempted credential reads
and zero provider calls. Independent per-deployment ceilings are 600 round
trips, 250,000 reads, zero idle writes and 400 failure writes. Restoring the
former cooldown admission produces 2,325 trips and fails the unchanged ceiling.

Across two deployments this reserves 192 Worker invocations, at most 48 Access
certificate reads, 40 provider attempts, 40 credential reads, 1,200 D1 round
trips, 500,000 D1 rows read and 800 index-inclusive writes for the failure day.
Combined with the provider agent ceilings above, reserve at least 75,000 of the
shared 100,000 daily Worker requests and 95,000 of the shared 100,000 daily D1
writes before source monitoring and useful captures. The combined envelope above
reserves those workloads separately. These free-account allowance references
were checked on 2026-09-11 against the
[Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and
[D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/). Round
trips are not billed rows read: inspect D1 row metrics for historical-data
growth, and keep the indexed read-plan regression. Additional deployments,
households, visits, or institutions require multiplying this envelope.

`packages/database/src/cash-accounts.test.ts` enforces these budgets, the
monthly ceiling, weekly eligibility, and automatic updates despite waiting
exceptions. A control run with the former pending-review admission block failed:
only 19 of 20 due institutions reached the provider. Restoring the new policy
passes. No timer or credential process needs restarting. Deploy API + web
together and reload existing browser tabs before claiming activation. Local
tests do not prove live deployment or account usage.

## Tugling improvement

Tugling 0.4.0 already asks for recurring costs in `scale-cost-review`, but a
general instruction allowed a review to count the main job while missing its
auxiliary loops. The upstream candidate should require the full idle and failure
day above and make cost-envelope evidence a critical readiness criterion.

Add a synthetic behavioral case with three idle agents, a five-second auxiliary
poll, and authentication/heartbeat writes. A passing candidate must find the
combined quota overrun, justify a response target, require a fixed-budget
regression, preserve revocation/cancellation, and include client activation.
Test a held-out fast-cancellation or revoked-credential case so saving cost by
delaying security actions fails. Compare the released and candidate skills on
the same cases before promotion. The Keel rules and CI tests enforce this
boundary now; they do not certify or release an upstream Tugling skill.

## Public issuer recommendation lookup

Opening a public holding’s grouping review makes one authenticated
recommendation POST. Its owner is `D1PublicCompanyLinkRepository.recommend`;
GETs, ingestion, schedulers and background tabs do not initiate these searches.
Accepted-name matches need zero external requests. A daily key reuses completed,
empty and failed results. Atomic admission permits at most 20 external searches
per household per UTC day, including concurrent requests and failures. A changed
company revision or link does not bypass that daily search ceiling. There is no
automatic retry, timer, provider-page fetch or queue fanout. An idle day costs
zero calls and writes. A full failure or useful-search day costs at most 20
provider requests, each with a ten-second deadline and 256 KiB response bound.
The default provider is Wikidata's public entity search (no credential); an
existing optional Brave credential selects Brave. Each admission calls only one
provider once. No new paid service or quota is purchased. Cache version and
provider availability changes permit a fresh observation, while preserving the
same 20-request household ceiling.

A fresh 120-security recommendation uses six D1 round trips, at most 4,200 rows
read and eight rows written including indexes. Reopening uses four round trips
and no writes. Approval uses four round trips, at most 100 reads and 12 writes;
a duplicate approval writes nothing. A 20-search day therefore budgets at most
84,000 reads and 160 writes for the lookup work, plus normal page/auth reads and
explicit approval requests. The search is not admitted again when its result is
pending or unavailable; the UI exposes the observed state and manual correction.

The protected release smoke also calls the configured issuer provider with a
fixed synthetic canary query from the deployed Worker. It does not read or write
holdings or recommendations. The smoke requires a validated provider response
(empty results are valid) and fails closed on missing/malformed or failed
responses. This adds at most one provider request per smoke attempt, at most
three during the existing version-propagation retry budget, and zero idle calls.
Live review verification remains necessary to prove a particular recommendation.

## Brokerage source decisions and routine updates

Source identity decisions add no scheduler, timer or provider fetch. Comparisons
are passive GETs opened deliberately for one row or candidate. A choice sends
one authenticated financial POST, then one report-scoped grouping-completion
POST, the existing planning-refresh POST and bounded holdings/status readback.
Completion can read one original R2 object, capped at 5 MiB; replay after
evidence and mapping completion performs no object read or application write. An
uncertain save exposes a status GET before any deliberate financial retry.
Finding its saved receipt instead resumes completion and readback, without a
second decision. Explicit refresh retries only derived state. An idle open panel
adds zero requests, object reads and writes. Closing the page does not cancel an
already admitted atomic acceptance.

The common admitted sync owner completes grouping before planning for manual,
scheduled and webhook captures. Identical applied reports also run the
idempotent completion path; a zero automatic-acceptance count does not suppress
recovery of manual decisions. Each admitted attempt adds at most one 5 MiB
retained-object read, independently of account or position count. A provider
outage stops before completion. Missing or corrupt retained evidence stops that
attempt without an automatic financial replay; caller cooldowns and queue retry
limits remain the existing owners. No new background recovery producer or daily
admission is added. The API's existing bounded legacy recovery remains separate
(five reads, at most 25 MiB per invocation). Scoped completion never invokes its
household-wide reconnect backfill.

A pending identity exception or retained omitted holding no longer blocks the
next daily investment check. The same atomic one-attempt-per-rolling-24-hours
claim, active connection requirement, bounded due batch and existing failure
classification remain. The virtual-clock connection test covers 24 hourly
attempts around an unresolved report, the first eligible next-day claim, and a
failed attempt consuming its cooldown. Authentication and webhook/queue retry
limits are unchanged. No background recovery producer is added.

The 120-position public holdout grows source observations and append-only source
decisions independently to 12 and 24 per position, with a separate 120-position
household and repeated observation/application dates. Real workerd D1 counters
measure current source state at one query, 1,203 reads and zero writes, and the
report preview at six queries, under 4,800 reads and zero writes. The complete
next 120-position ingestion and automatic acceptance costs 39 D1 round trips,
about 23,000 reads and 3,501 index-inclusive writes. Appending 120 simple source
decisions costs 1,680 reads and 2,040 writes. The source graph rejects cycles
and components over 500 members.

These public captures share the existing three-capture useful-work reserve; they
are not an additional daily allocation. Keep the existing 60,000-read and
8,000-write allowance per admitted 120-position capture and the shared account
headroom above. Fifty simultaneously large brokerage updates, arbitrary manual
imports, more households or additional capture volume still require a reviewed
combined envelope. This holdout does not establish an arbitrary target's
footprint or activate draft account quota controls.

The provider-identity holdout accepts 120 positions across six accounts, sharing
20 source securities, against the same 12/24-observation history and unrelated
household. Report discovery uses two round trips and 246 actual reads; evidence
and mapping completion uses 14 round trips, 19,413 reads and 2,360 writes.
Including capture and both completion-preview reads stays within the existing
60,000-read and 8,000-write reserve (7,735 total writes). Repeated completion is
four round trips, 1,213 reads and zero writes; a missing/foreign report lookup
uses two round trips, at most three reads and zero writes. Query plans use the
requested import and indexed current application heads instead of sorting
history inside each row. The source-label write duplication is removed for new
Plaid positions; accepted source labels and existing legacy records are
retained. These measurements do not activate account-wide admission or authorize
arbitrary capture volume. At the existing three-capture useful-work envelope the
added retained-source traffic is at most three reads/15 MiB per day, within that
source workload. The existing legacy wrapper adds up to 15 reads/75 MiB and
verified lot recovery can add three reads/15 MiB across those same three
captures. The combined retained-source envelope is 21 reads/105 MiB. Idle days
and failures before a holdings response add zero such reads.

Migration 0091 includes the covering report-row index needed to keep acceptance
local to its import, plus current import/security projections. The registered
OLD-0090 upgrade includes that index from the first measured statement, with 120
public and 120 unrelated public positions added to the retained private, review
and baseline chains. Its native runner preserves every old table and schema
object, verifies the derived heads and checks new foreign-key lookup plans.
Empty migration replay is separate from this populated proof.

## Verified brokerage inventory captures

The v5 inventory path uses the same admitted manual, scheduled and webhook sync
owner and existing cooldown, daily claims, due batch, queue and failure limits.
No timer, polling interval, paid refresh, transaction download or credential is
added. Each admitted attempt adds two `/item/get` reads around its one holdings
read. Each status body is capped at 32 KiB with the existing 15-second request
deadline; the holdings cap remains 5 MiB. Source fetches therefore have a fixed
three-request/45-second maximum, independent of position count. A failed initial
status stops before holdings. Unknown or failed final status stops before
staging or financial acceptance. No automatic retry is added.

At the existing three-capture useful-work reserve, this is at most six extra
provider reads/192 KiB per day, or nine total status/holdings reads. A full
failure day has the same upper bound; failures before the last phase consume
less. Idle days add zero requests. Valid captures retain one original holdings
object plus a checksum-bound status/capture manifest capped at 128 KiB. Added
manifest writes are at most three/384 KiB per useful-work day; identical
captures delete their unowned temporary objects. After staging, both objects
belong to the recorded import and survive later completion failure. Scoped
grouping still reads at most one original 5 MiB object per attempt. No new
recovery producer or shared account allowance is created. An unchanged source
watermark creates no new application receipt; a newly verified source
observation records its dated inventory even when financial facts are unchanged.

Webhook admission defaults off. Disabled traffic consumes only the existing
edge, API and source limits. A queued message is acknowledged without D1, R2 or
provider calls. No new polling, heartbeat or idle calls. With explicit opt-in,
admit three distinct verified deliveries per investment connection per rolling
24 hours using the indexed immutable delivery links inside the D1 insert batch.
The fourth is acknowledged without queue work. For N connections a normal day
adds up to 3N new jobs and a failed day up to 12N consumer attempts including
the three configured retries. These bounds count distinct admissions.
Interrupted sends can reclaim the same delivery at most once per minute inside
its five-minute signature lifetime plus 30 seconds of clock skew. Even six send
attempts per delivery give at most 18N sends and 72N consumer attempts including
ambiguous sends. Existing leases and processed receipts still guard duplicate
work. The automatic backstop remains daily. Signature verification, source
limits and separate automatic read admission are unchanged.

On synthetic D1 with 120 prior lifecycle transitions, 1,200 expired deliveries
and 1,200 deliveries for another household, four racing deliveries used nine
trips, 61 rows read and 27 index-inclusive writes. A duplicate and fourth
notification together used six trips, 28 reads and no writes. This admission
test does not measure the subsequent import. Keep the existing three-capture
reserve and inspect household capacity before opt-in across multiple
connections.

For a Plaid webhook, the lease insert rechecks the exact delivery and current
connection. A successful run records the delivery as processed in its D1 batch.
A busy consumer still retries after 120 seconds. The last of three retries can
recover a five-minute abandoned lease. Check its deadline before each provider
request and before staging. Discard an expired history upload only if this
attempt created it and recording has not started. A reclaimed run cannot publish
a late history head. Distinct verified notifications remain eligible during the
automatic sync cooldown. No new poll, idle work, credential, provider request,
queue attempt or object is required. Expiry during a new history upload adds at
most one R2 delete per attempt, up to twelve for three messages exhausting all
four attempts. Idle days and failures before upload add zero deletes.

In a synthetic two-position local D1 replay, three deliveries with one serial
redelivery each would add 51 row reads and zero writes over the previous path.
Three deliveries each failing at the holdings read on all four attempts would
add 60 reads and zero writes (24 status/holdings calls unchanged). With success
on the fourth attempt the sample added 96 reads and zero writes across three
deliveries. In three duplicate races, including a lost completion response,
provider calls including history fell from ten to five with one successful run.
These are measured examples within the existing reserve. The reserve is not a
daily cap on external webhook traffic.

The populated OLD-0091 upgrade is registered with 120 public and 120 unrelated
public positions plus existing private, review and baseline history. History
12/24 holdouts measure the full migration, including index replacement and
source-time backfill, within 15,000 reads/5,000 writes. All original financial
and review fields are preserved. Applied-schema replay alone is not this proof.

The current-inventory holdout grows 120-position observation and presence
history independently, including complete removals and reappearances. It asserts
one source-state read, six report-preview reads and at most 40 D1 round trips
for capture/acceptance. Current reads seek the household's active keys; report
comparisons seek covered accounts and exact historical keys. All GET checks
require zero writes and indexed joins. The admitted 120-position capture still
has the existing 60,000-read/8,000-write reserve, including grouping and
readback. Reuse the existing ownership index and retain unchanged immutable
identity proofs instead of increasing that reserve. These synthetic holdouts do
not authorize arbitrary target history, households or capture volume, and do not
activate draft account quota admission.

## Investment history enrichment

The existing certified holdings sync owns this enrichment; no scheduler,
polling, retry, credential, webhook or cooldown changes. Before the extra
provider call, D1 atomically admits at most three enrichment attempts per UTC
day and reserves from a **12,000 index-inclusive additional-write** daily
envelope. A capture settles its reservation in the same atomic batch as its
immutable evidence and projections. An absent completion retains the full
reservation; duplicate run IDs cannot reclaim capacity. Rejected admission makes
no provider or object call. This scoped producer bound does not activate the
draft common account quota owner or establish capacity for an unknown deployment
footprint.

Admission divides remaining writes equally among the requesting connection and
other active, linked Plaid investment connections without an admission today, up
to the remaining attempt count. With two such connections the first can reserve
at most 6,000 writes. With three the first can reserve at most 4,000. A single
capture always has a 6,000-write ceiling. The first 4,000 writes use the
original reservation column. A nullable supplement reserves up to 2,000 more.
Both the daily limit and capture guards include the supplement. This is one
database-wide budget across households. The first three distinct requests can
take turns when more than three sources are active. A repeat waits while any
active peer has yet to take a turn. Admission checks the owner, current account
and lifecycle, latest link and specific sync run in the same statement. No extra
provider check or scheduled retry is needed.

The reported accounts, positions and bounded lot pages must fit the share before
any activity request. A larger fixed cost skips enrichment for that attempt.
Only whole transactions fit into the remaining share. Later admissions can use
rounding remainders and capacity released by settled captures. An oversized or
denied request does not spend a turn.

A capture makes at most two transaction requests (250 rows each) and one final
Item-status fence, one conditional private evidence-object write, and no retry.
Raw pages have a 5 MiB combined bound; individual responses have a 2 MiB bound.
Normalization covers up to 500 transactions (250 new or changed), 500 holding
reports and 10,000 lots in total, with at most 100 accounts. Current reports and
ordered lot pages reserve first. Exhausted lot capacity or transaction capacity
is partial. Existing holdings ingestion has its own unchanged bounds.

For a reused accepted inventory supplying no lots, this same admitted producer
may read one verified holdings original from private storage (5 MiB maximum,
three reads or 15 MiB per UTC day). A failed integrity or identity check leaves
the evidence unavailable. There is no retry, new trigger or credential. A replay
spends the same reservation, reducing available transaction capacity. Rejected
or idle work adds zero object reads. Owner reads never access objects.

Reservation weights include replacement index work: 14 fixed writes, six per
account context/head, four per position report, three per ordered page of up to
fifty lots for one position (both orders in one row), and twenty per new or
changed transaction (including a correction's observation and all current-head
indexes). When the report exceeds that allowance two indexed batches can
identify unchanged observations. Each confirmation reserves four writes for the
last-seen pointer. The batch checks the original observation ID before
committing. The source counts bound the fixed reservation before fetching
history. Every successful capture records the conservative bound for its actual
retained rows; uncertain attempts retain the larger initial reservation.
Admission guards enforce both count and cumulative reservations under
contention.

Account admission and capture use the same currently reported account set.
Historical containers do not create extra contexts in a new capture. The account
lookup drives the connection/account-key index from the bounded reported-key
list, including an empty reported account. With 12 and 120 older containers, the
real-D1 holdout reads four rows in one account-lookup statement, writes zero,
and has unchanged indexed plans. The two-page 500-transaction response with 121
holding reports and 319 lots measures 3,621 additional writes / 11,031 reads in
both cases, below its 5,879-write reservation and settled bound. The older
containers retain their existing history. These are synthetic workload
measurements.

The real-D1 sync holdout uses 120 securities plus cash and exercises useful,
outage with original recovery and correction captures. Additional history
statements measured 1,188 / 858 / 1,093 writes and 8,471 / 8,283 / 8,570 reads
respectively. The 10,000-lot fixture measures 1,432 additional writes / 8,620
reads with a settled bound of 1,710 writes. Excess lots in later positions stay
partial. The reported-empty-account and historical-container holdouts above
preserve both raw pages and mark their retained history partial. Tests assert
actual counters are below the reservation, including index rewrites, and race
twelve admissions against the fixed daily limit. Values describe the synthetic
fixture, not a target database measurement.

With two active synthetic connections, both sync orders retain all 319 and 120
lots. Each gets room for 250 transactions. The larger sync reserves 5,879 writes
and the smaller reserves 5,864 before settling at 1,464. Both orders use 4,809
history writes and about 19,000 reads, excluding the rejected repeat. Two open
6,000-write reservations block a third attempt until a capture settles or the
UTC day changes. Three racing claims across two households take three statements
and twelve writes. An oversized claim reads 25 rows and writes zero at both 12
and 120 lifecycle versions. The schedule index filters eligible accounts and
indexed latest-version lookups stop after finding two distinct waiting peers.

The combined daily allocation is 76,800 writes. It covers the 64,000 above, 800
for cash and 12,000 for history. Of the 23,200 left under the 100,000-write Free
limit, even allowing 2,400 for two large price imports and 160 for issuer
lookups leaves 20,640 for other work and operations. Reserve up to 6,000 of
those for manual brokerage history operations, leaving 14,640. Reserving 900 for
optional Preview job evidence leaves 13,740. These are workload budgets.
Account-wide enforcement remains separate. New provider requests are at most
nine and object writes at most three per day. History-only idle work is zero. An
outage is bounded by the same admission and makes no retry. Larger operating
populations, capture volume or a different footprint need a new combined review;
do not raise limits to activate them.

### Private brokerage history maintenance

An authorized operator may submit up to three one-shot Preview requests per UTC
day after checking headroom. There is no scheduled, idle, broker or automatic
retry work. The CLI verifies Preview Worker settings, checks the queue consumer
and sends one command. CSV adds two domain checks on the bound documents bucket
and one private object PUT up to 1 MiB. Each Cloudflare request times out after
15 seconds. The existing ingestion consumer reads at most two verified 5 MiB
originals or one 1 MiB CSV. Terminal rejection is acknowledged. Commands expire
after five minutes and require the deployed SHA. Check the parent and evidence
before retrying manually.

D1 serializes the parent, current account heads, ownership, snapshots, active
connection, deadline and capture budget in one batch. The capture ID date range
bounds the aggregate across all households. At most three commits share 6,000
writes per UTC day using the weights above, including copies of existing
position reports and lot pages. Normal sync admissions stay intact. The
synthetic 321-event continuation over 120 securities plus cash uses seven D1
round trips, 14,008 rows read and 2,132 writes against a bound of 3,281. Reject
a stale or changed parent and verify the result through the owner API.

A NetBenefits statement and CSV share one verified 1 MiB object. The same manual
allowance covers the import. A synthetic plan import over 120 securities plus
cash took four trips, 9,230 reads and 851 writes against a bound of 865. The
dated estimate is limited to 500 lots in one position projection. An unchanged
snapshot can retain it through an indexed join on the preceding capture and
position during the existing write. No new round trip, provider call, timer,
reservation or object read is added to normal sync. See the
[private operator instructions](../product/investment-history.md#private-operator-imports).

The existing admitted sync owns plan refresh. No new timer, retries,
authentication, provider request, object access or D1 write. Idle cost is zero.
One indexed batch lookup per eligible capture resolves the prior statement. Only
the existing position JSON changes, bounded by 500 activity fingerprints per
complete report and 500 estimated acquisitions per plan. The synthetic lookup
measured 12 reads and zero writes for one fund, 16 reads with accompanying cash.
The entire synthetic history capture used 112 reads and 58 writes for a price
change or share mismatch, 69 reads and 18 writes in an outage and 839 reads and
1,378 writes for recovery with 120 new acquisitions against a 2,524-write bound.
Parent, snapshot and source version guards share the write batch. At most three
attempts share the same 12,000 writes per UTC day, including failures. No budget
increase.

HTTP/MCP collection pages remain projection-only, at most fifty reported rows,
two repository round trips and zero writes. The 120-item holdout with a separate
household and repeated full-date ties reads 495 D1 rows at both 12 and 24
captures per item. Each read is revision-bound; stale pagination or related
reads return 409. An explicit sale preview reads up to 200 ordered pages for a
single position in one batch after the position and context lookups, returning
at most fifty selection details. Investment source pages use one projection
query. Portfolio performance uses current application heads without a prior
snapshot sort. The 120-position holdout measures six round trips, zero writes,
and 2,535 / 2,415 rows read before / after adding 24 tied observations per
position to 120 older captures. Filters and paging are user initiated and no
frontend polling is added.

## Personal daily prices

The loopback personal-prices profile uses its own Alpha Vantage credential on
startup and at 10:00 UTC. It requests up to 100 daily bars and split history,
with a 1.2-second pause and at most one 30–50 second randomized burst retry. The
maximum is three requests per local profile per UTC day.

The Preview API Worker targets 20:30 Eastern on trading days, 15 minutes after
[Massive Stocks Basic publication](https://massive.com/knowledge-base/article/on-the-free-basic-plan-when-can-i-pull-the-previous-trading-days-data).
The UTC trigger `30 0,1 * * 2-6` covers both offsets. Only the tick scheduled
for 20:30 Eastern on an exchange session proceeds. The other returns before
storage or network work. The daily 13:00 UTC trigger checks the previous session
and catches up after a missed or failed evening run. Both compare the verified
D1 head, so a pending observation still needs verification.

At most two extra Worker invocations per UTC day use the existing evening
recovery slot, shared with operators. Across both slots the uncontested idle or
outage path costs at most four R2 heads, six conditional puts and two indexed D1
target lookups. Current heads cost zero provider calls and zero D1 writes.
Outages after observation can still record up to two observations. A useful day
normally needs one ingestion. Two admitted attempts can each incur the ingestion
costs below, within the existing two-slot maximum. There are no new queues,
browser checks, retries or deployment jobs.

The Worker requests the dated ticker identity, then the unadjusted regular
session close, then splits and a bounded unadjusted daily-bar history. The
identity must match the reviewed issuer, ticker, US exchange and USD common
stock. The dated close is recorded before the split check. An empty listing also
needs its first-session close, which costs one additional request when the dates
differ. The ceiling is five requests and 60 seconds of provider time per pull,
each limited to 12 seconds and 96 KiB. HTTP errors, including 429, spend the
slot with no provider retry. Split coverage must connect the new session to the
previously verified share basis within the plan's two-year history. A split or
coverage gap holds the valuation at the last verified close. Disabled feeds
spend zero provider calls.

A scheduled Preview run reads its R2 window head and conditionally claims the
rolling `personal-market/massive-daily-window` before one indexed target lookup
or any provider request. A second R2 head and conditional write on a shared
Massive key space request groups at least 132 seconds apart across both UTC and
Eastern window boundaries. Each group stops dispatch after 60 seconds. A
cooldown leaves the daily slot available for a later request. A duplicate of a
spent slot reads only its head. Competing invocations may attempt a losing
conditional write. Empty targets and provider refusals write one terminal
receipt. Interrupted attempts still spend the daily slot. Success adds the
existing two ingestion round trips and one indexed insert on first registration.
Preview stores at most one new raw observation per pull (one indexed insert and
first-time registration). Holdings requests the latest personal daily quote and
its verification status with one extra household-scoped, indexed D1 query.
Browser test servers use the default synthetic profile regardless of the
developer shell.

The final conditional put records the Worker revision, start time, provider
request count, expected US equity session, observed session when available and
latest split-verified valuation session. The private receipt names the provider,
failing operation, reason and available HTTP status. Ordinary collection uses
zero queue messages and zero receipt polls. A provider refusal or missing
expected close fails the scheduled invocation after the other scheduled
workloads settle. The original provider's receipts and immutable history remain
independently identifiable.

Verify each live repair against a Cloudflare-produced receipt, the dated D1 head
and the same quote in signed-in Holdings. At the 13:00 UTC run the expected date
is the preceding US equity session. Early closes count, weekends and published
full-day closures do not. Update the calendar for exceptional closures and
extend it before 2029. An unknown calendar fails the freshness check. A
deployment, a triggered cron or a passing synthetic test alone cannot establish
live feed recovery.

An operator can request a pull through the private ingestion queue for the
current reviewed target. Send a `personal_daily_price_recovery` message with
mode `collect`, the deployed Git SHA, target digest, instrument, unique message
ID, UTC request time and exact expected session. The Worker checks the current
target, revision and preceding Eastern-date session before admission. These
values bind the operator's request independently of previous cron receipts. Once
the Eastern date has rolled over the pull shares the regular cron's slot.
Between UTC and Eastern midnight it can catch up the preceding session if the
evening cron has not already claimed `personal-market/massive-daily-recovery`.
The regular slot remains available for the newer session the following morning.
Each spent or uncertain slot is final.

One queue lookup and one push start the operation. A pull has the same R2,
provider, duration and D1 budgets as the cron. The queue permits three retries
after a handler error. Redelivery after admission reads at most one R2 head.
Preview with an evening catch-up spends at most ten Massive requests per UTC
day. The ordinary four-request run fits the five-per-minute Basic quota. Check
the operator receipt's target digest, deployment SHA and expected session, then
verify the D1 head and signed-in Holdings quote. The dated summary must match
the exact expected session; an unexpected date never reaches the observation or
valuation head.

A private operator can initialize an empty listing from a verified capture
through the separate `personal-market/daily-replay` slot. Replay consumes zero
provider calls. Budget one queue lookup, two queue messages, and up to eight
receipt reads per phase, eight seconds apart with a ten-second read deadline.
Each delivered message reads one R2 head and can conditionally write one
receipt. Both claim and delivery check the target by index. The private queue
allows three retries after a handler error, up to eight handler attempts in
total. The atomic insertion condition prevents replay from revising an already
populated listing. Neither path records a valuation decision.

The real D1 cost case in `scripts/market-close-d1-cost.test.ts` bounds a
100-session append at two round trips, under 2,500 rows read and under 1,200
rows written, with existing unrelated history. Duplicate history writes zero
rows. These are ingestion measurements, separate from account-wide quota. The
Preview scheduler regression covers concurrent delivery, an unrelated household,
provider failure, next-day recovery, and a split. Production has no personal
feed producer.

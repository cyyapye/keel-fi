# Preview job evidence

Use two sources for the private daily review. The Preview API reports work
observed in the application. GitHub's attempt-specific deployment steps report
private object read-back at publication. Neither requires access to provider
sessions, object contents, customer records or raw logs.

## Private monitor contract

The reader and new receipts are off by default. Once authorized, use a trusted
read-only integration outside the checkout for one
`GET /api/operations/preview-jobs` on the protected Preview origin. No
parameters, body, redirects, polling or retry. Use a ten-second deadline inside
the existing single daily pass at 15:30 Pacific. Keep credentials and the origin
outside the monitor. Never execute checkout code, open a browser, probe a host,
read private files, query D1 or R2 directly, contact providers or trigger
repairs. If the integration is unavailable, report the coverage gap.

Accept only a fresh HTTP 200 private JSON response with `version: 1`. Check
`asOf` against the request and response times, allowing for measured clock skew,
and `gitSha` against the verified Preview release. Report missing, malformed,
future, stale or ambiguous evidence as unverified. Cover the interval since the
previous review, revisiting unfinished work. Disclose any gap before `since` or
`captureSince`, including time before activation. Retain only the private review
summary and its coverage times. Never publish the response.

### Scheduled workloads and delivery

`days` contains today and seven prior UTC dates, newest first. Match by `dueAt`,
including the revision deployed at that time. A revision transition,
`duplicate: true` or Plaid `changedRevision: true` needs separate attribution. A
duplicate cannot replace the first attempt's receipt. A failed receipt write can
leave a gap without changing workload retry policy.

- `daily` covers the 13:00 UTC tick. `evening` covers the preceding Eastern date
  at 20:30 on a US equity session, 00:30 or 01:30 UTC depending on DST. Ignore
  the other UTC tick. `closed` and `not_due` carry no obligation.
  `unknown_calendar`, `invalid`, `missing` and `stale` leave coverage open.
- `invoked` records entry only. `settled` records that the scheduled handlers
  returned or rejected. Inspect each outcome, even on a failed invocation.
  `invokedAt` and `finishedAt` bracket the handlers, which can finish before the
  queue drains.
- For either slot, only `price: current` or `updated` confirms the expected
  close and final receipt. Report `partial` for a backfill gap. `blocked`
  includes lost admission and already-spent slots. Keep `disabled`, `failed` and
  `incomplete` visible. A successful catch-up cannot erase a missed evening.
- For `daily.plaid` and `daily.watch`, `idle` means zero queued. `completed`
  requires all expected deliveries to succeed. Inspect `queued`, `successful`,
  `skipped`, `failed`, `pending` and `retried`. Distinguish disabled, failed
  dispatch, skipped work and incomplete processing. The timing fields span
  retained attempts. Plaid matches only admitted queue envelopes. Watch matches
  persisted scheduled checks for the same tick. These are deployment-wide job
  counts. They do not certify acceptance of observations or optional enrichment.
- `queueCanary.state` of `consumed` proves the ingestion consumer handled a
  deployment smoke and called ack. Match its SHA and `sentAt` to the protected
  smoke step of that attempt, even on a redeploy of the same SHA. Check
  `consumedAt` separately. Only the latest canary is retained. A send alone
  leaves delivery unverified. No inference about other messages, backlog or the
  dead-letter queue follows from a canary.

### Scheduled captures

`captures` covers AngelList, Sydecar and Tokenfolio for the single granted
household. Read each provider's `interval`, `nextDueAt` and eight-day `runs`
history. Compare scheduled requests with previously observed due times. Only
`status: completed` with ordered request, start and finish times proves a
capture. Report failures even if a later run succeeded. A heartbeat, manual run
or session renewal cannot satisfy a scheduled capture. Check `pending`,
`overdue`, `stale`, `missing`, `invalid` and `disabled` individually. Missing
schedule history cannot establish earlier obligations. More than 120 candidates
in either source, including manual runs, gives `truncated` for every provider
sharing that source. Never infer a successful capture from truncated history.

## Release and backup read-back

Use the existing trusted, read-only GitHub run and jobs metadata within the
monitor's 24-request total, ten seconds per request, one bounded page per
lookup, no pagination or retries. Disclose truncation. Match the repository,
`.github/workflows/post-merge.yml`, eligible main push or manual main dispatch,
full SHA, run ID and attempt. A skipped deployment on a docs-only push supplies
no release evidence. Never borrow steps from another attempt or use the
synthetic storage preflight. Require a successful completed
`Deploy exact SHA to preview` job. Check these steps once each in order with
completed success, subject to the migration exception below.

1. `Confirm exact main SHA`
2. `Inspect applied Preview D1 migrations`
3. `Export and encrypt D1 before migration` (migration only)
4. `Retain encrypted pre-migration D1 backup` (migration only)
5. `Require the matching recovery evidence and release capacity`
6. `Apply forward-only D1 migrations` (migration only)
7. `Deploy private API Worker`
8. `Deploy web Worker`
9. `Run protected post-deploy smokes`
10. `Record exact deployment evidence`
11. `Retain preview release evidence`

All three migration-only steps skipped together after successful inspection and
authorization mean the current schema needed no backup. Mixed, absent, ambiguous
or changed steps leave proof incomplete. Keep any observed failures visible. The
two retention commands in [the workflow](../../.github/workflows/post-merge.yml)
call [the storage verifier](../../scripts/preview-deployment-storage.ts).
Success requires conditional publication and complete read-back with matching
length and SHA-256 for the release record and, when applicable, both encrypted
backup and manifest. Report this as read-back at publication under the 90-day
release and 14-day backup policies. Current object presence and restore
readiness remain separate checks outside the monitor.

## Activation and withdrawal

1. Complete independent review, unfiltered `make verify` and the required
   exact-revision native and migration checks. Confirm the target footprint and
   [combined budgets](../engineering/recurring-work-budgets.md#preview-job-evidence).
   Migration 0105 has a populated upgrade from applied 0104 only. A different
   pending sequence needs its own proof. Follow the protected
   [backup and recovery](backup-and-recovery.md) gate before applying SQL.
2. Obtain owner approval for a dedicated Access Service Auth identity on the
   protected origin and the trusted integration. Limit it to this GET. Configure
   both optional Preview environment secrets `KEEL_PREVIEW_JOBS_SERVICE_SUBJECT`
   (lowercase Access service common name) and `KEEL_PREVIEW_JOBS_HOUSEHOLD_ID`
   (approved provider scope). Keep smoke and agent identities separate. The
   Worker receives only the subject and scope. The integration owns its
   authentication material. No new host, scheduler or agent configuration is
   required.
3. After an authorized release, verify the exact attempt above, dedicated
   access, rejection of unrelated identities and the matching consumed canary.
   Confirm subsequent eligible ticks, queue outcomes and each provider's next
   due capture through normal operation. Compare observed usage with the budget.
   Until observed, report live coverage as pending.
4. To withdraw, revoke the dedicated Access grant and remove both settings on
   the next authorized release. This disables new receipts and reads. Leave the
   additive table in place. Slots rotate on qualifying writes, with no deletion
   timer or retrospective backfill.

# Investment activity and tax lots

The holding detail answers three separate questions: what is owned now, what the
broker reported happening, and which purchase lots the broker still reports.
Activity never adds an asset to the current holdings total. Reported lots retain
their source meaning. The Tax lots tab, owner API and MCP expose separate plan
estimates when supported by a reconciled statement.

The approved synthetic proposal is `investment-history-v1`, SHA-256
`4b5191c0375789bac9310b2bcb400779a7bda4d60b4a6e5d2d3e8a67a58d4d74`. The task
approval covers the holding-detail Activity and Tax lots views, account-wide
activity, source disclosures, filtering and pagination. It does not introduce a
trading, order-editing or lot-election workflow.

## Ordinary task and ownership

For a fictional security, inspect purchases, open their original source details,
compare the recorded inclusion status, then sort remaining reported lots by
highest adjusted basis per share. Posting dates, initiation timestamps and
purchase prices keep their provider meaning. A broker's refresh or price date
does not establish the effective time of a position's quantity. The present
Plaid capture therefore reports inclusion as unestablished when that timing is
missing. It never manufactures an opening quantity, purchase or cash balance.

The existing holdings sync owns ingestion and recorded deterministic acceptance.
Immutable capture and transaction observations own provenance and correction
history. D1 projections own every UI, owner API and MCP read. The holding detail
owns inspection; the existing Sources flow owns checks. No background UI timer,
new primary navigation, editable record or separate planning allocation is
added.

The effort budget is an initial status/activity read, explicit filter or tab
changes and at most fifty displayed rows per page. Opening source details adds
no request. Keyboard users can reach the tabs, filters, disclosure and paging
controls through normal navigation. Mobile controls retain the shared touch
target contract. Existing RecordItem, Tabs, Collapsible, Input, Select and
Button contracts are reused without a shared-library API change.

## Incomplete and changed evidence

- Unknown and absent lot reports are not zero lots. Invalid reports have a
  different disclosure from a report the broker did not supply.
- Partial lot quantities and unknown basis stay visible, with incomplete
  coverage disclosed before using the highest-basis ordering.
- A failed activity request retains the last successful history and its source
  window. Its failure is separate from the latest holdings/lot observation.
- Corrections replace the current transaction projection while retaining the
  predecessor. Repeated unchanged facts do not create new financial revisions.
- A transaction absent from a later complete report remains as previously
  reported evidence with unconfirmed current status. Absence alone is not a
  cancellation, reversal or additional cash movement.
- An expired read context requires an explicit reload. Pagination and related
  reads cannot silently mix source revisions. A newer accepted holding snapshot
  invalidates an older lot comparison.

Active brokerages share a daily history budget of 12,000 writes and three
attempts, resetting at midnight UTC. Each capture can reserve up to 6,000
writes. A first sync leaves room for other active brokerages. Repeat history
requests wait until all have had a turn. An attempt that cannot fit its account,
position and lot reports can still refresh holdings without capturing history.

Each admitted capture covers up to 500 holding reports and 10,000 broker lots in
provider order, subject to the write reservation. Activity uses up to two
provider pages of 250 transactions. The first capture can store up to 250 new
events. Subsequent captures can confirm unchanged observations at lower cost and
fit more of the report. The window remains partial until every reported event
fits in one capture. Truncated lot reports disclose `capture_limit`. The owner
API shows quantity, basis and date coverage on positions. Unsaved sale estimates
require an exact match to the active snapshot and capture. See
[sale assumptions](../api/README.md#portfolio-and-sale-questions).

Original bounded transaction pages and holdings responses stay private. The next
admitted sync can recover previously omitted lots. If an unchanged, reused
import supplies no lots, Keel may read its verified original. This requires
matching owner, connection, import, provider watermark, item, institution,
persistent account and security identities, quantities, currencies and basis.
The immediately preceding linked run must have captured the same lot report,
verified by digest or by the original retrieval for older captures. A missing,
damaged or different original supplies no lots. A fresh report with any lots
wins in full. `retainedReportAt` distinguishes the original from the new
capture.

New captures store ordered pages of fifty in the existing append-only table. The
reader also supports older single-lot rows. Once pages exist, keep this dual
reader when reverting other changes or roll forward. No historical row is
rewritten. A missing report shows as not yet synced. Imported historical
observations remain after they age out of the provider window.

## Private operator imports

Protected Preview supports an explicit continuation from its two retained pages,
older account activity and a remaining-lots report for a missing position. No
additional broker request is needed. Completion covers the reported dates only.
CSV activity cannot certify earlier periods as complete.

Run `node --import tsx scripts/brokerage-history.ts` with a private JSON object
on stdin. Use the current Preview `gitSha`, `connectionId`, `parent` (current
account readContextId) and `source`. The default validates the request locally.
Do not place private selectors, account exports or reports inside a checkout.

- For a retained continuation use `{"kind":"retained_activity"}` as the source.
- For older USD activity supply `kind` of `activity_csv`, the exact `accountId`
  and `--file` pointing to a single-account export. Accepted headers are
  `Activity Date,Process Date,Settle Date,Instrument,Description,Trans Code,Quantity,Price,Amount`
  for supported Robinhood codes, or
  `id,posted_on,type,symbol,description,quantity,price_usd,fees_usd,cash_delta_usd`.
  Use stable IDs, signed cash deltas, ISO posting dates and one of buy, sell,
  cash, fee, transfer or cancel. Native dates may be month/day/year. Keep all
  identical fills together. New rows require previously unimported posting
  dates. Unknown codes, malformed fields and conflicting IDs stop the import.
  Split large reports on date boundaries with at most 250 new rows per request
  and fewer when the current capture leaves less capacity.
- For one broker-issued, long-only USD report supply `kind` of `lots_csv`,
  `accountId`, `positionId`, `snapshotId` (current holdingsSnapshotId) and
  `--file` with header
  `lot_id,acquired_at,quantity,purchase_price_usd,adjusted_basis_usd`. Bind the
  report to the exact position and snapshot before submitting. Leave unknown
  prices, adjusted totals and acquisition timestamps blank. Use ISO timestamps
  with timezone when supplied. Every quantity must be positive and exact at six
  decimal places. A new broker capture supersedes this snapshot.

CSV files are UTF-8, at most 1 MiB and 500 rows. After confirming the source,
scope, backup headroom and remaining daily allowance, add `--apply` using the
private Preview Cloudflare profile. This uploads any CSV to private storage and
sends a five-minute command to the ingestion queue. A queue receipt only
acknowledges submission. Check the new capture ending in the message ID, verify
coverage and page through the account activity or position lots. On rejection or
uncertain delivery inspect the current capture and private object before another
attempt. Never blindly redrive a maintenance command.

### Fidelity NetBenefits

Use `netbenefits_csv` with the same account, position and snapshot selectors as
a lot report. Provide the original single-plan Transaction History CSV and a
separate top-level `statement` object on stdin. Confirm the account,
`planNumber` (string), exact CSV `fund` label and matching `ticker` in
NetBenefits. Verify the position started at zero. Enter `asOf`,
`firstPurchaseOn` and `lastActivityOn` as ISO dates, `activityCount` for this
fund, `quantityMicros` from Holding details and `costBasisMinor` from Investment
Performance and Research, Balance Overview. Check the activity dates against the
website. Use `dateOffsetDays` of 0 when they agree or 1 when this export is
uniformly a calendar day early. Reject mixed offsets. The importer checks the
endpoints, count, share total and basis independently.

The private object holds the original UTF-8 text and controls together within 1
MiB. The operator can use `--stage` instead of `--apply` for separate private
queue delivery. This uploads the validated object and prints a short-lived
command containing private selectors and the digest. Keep the command private
and submit it once as JSON to the verified Preview ingestion queue.

The projection accepts up to 500 acquisitions, including exchange-ins,
contributions and reinvested dividends. A fee sale needs one same-day realized
gain or loss. Acquisitions count before fees that day. Keel allocates the units
sold proportionally to units held, and the basis removed (proceeds less realized
gain) proportionally to remaining cost. Cumulative integer rounding preserves
the totals. The estimates cannot establish which specific shares were sold.
Ambiguous events, duplicate rows, unsupported activity or discrepancies block
the entire report. The importer never duplicates plan activity in the broker
transaction ledger.

When the broker omits lots and the statement matches the current holding, the
Tax lots tab shows the dated Fidelity totals above the estimated lots. Each row
shows approximate remaining shares and basis per share. Expand it for the lot
basis and acquisition type, then open Source for the method and evidence.
Sorting uses the unrounded ratios or acquisition order within the same report.
The holding summary prefers broker cost. A matching statement or a complete
activity reconstruction can supply investment cost when the broker omits it.
Estimated lots do not count toward broker coverage or sale previews.

### Reviewed cost

For a missing USD broker basis with no reported lots or plan evidence, use
`reviewed_basis` with the same account, position and snapshot selectors and a
private JSON file. Record `decision` as `accept_investment_basis`, the `ticker`,
an ISO `asOf` date, `quantityMicros`, `amountMinor` and `sourceLabel`. Review
the evidence and full quantity before submitting. The decision applies to the
matching snapshot only. It creates neither a reported basis nor lots.

### Refresh from Plaid

For a single-fund Fidelity retirement account, a complete sync checks the
original NetBenefits statement against account activity. Keel can match an
opening purchase, cash or purchase contributions, reinvested dividends and fee
sales with a same-day gain or loss when the statement confirms that convention.
It compares remaining shares to the accepted holding at full precision.
Price-only changes do not change estimated lots.

The Tax lots tab shows the latest estimated basis alongside the dated statement.
Source identifies both records. Each additional group of fifty rows uses the
same report and sort order. Incomplete activity waits for a complete sync. The
original holding snapshot can still show the dated statement with a warning. A
discrepancy, unsupported activity or an expired statement requires review.
Import a newer verified statement when the two-year window no longer reaches the
statement date. An initial match needs the opening acquisition as well. The
limit is 500 activity rows per source and 500 remaining acquisitions.

## Verification

The browser contract includes ordinary activity, source correction details,
account-only events, date/type filters, highest-basis/oldest ordering, missing
and partial lots, expired-context recovery, keyboard navigation and mobile
geometry. Real D1 ingestion verifies recorded acceptance, failure retention,
source limits and atomic daily admission. Separate HTTP/MCP tests exercise
120-item ownership, 12/24 captures per item, repeated dates, corrections,
foreign households, pagination, zero-write reads and indexed plans. See
[recurring-work budgets](../engineering/recurring-work-budgets.md) and
[the API reference](../api/reference.md).

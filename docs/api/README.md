# Ask your portfolio a question

Keel's owner API answers questions about recorded wealth, savings goals, cash
runway and the evidence behind a holding. Start with a local synthetic
portfolio. The same requests work on a protected deployment with a household
read credential.

## Long-term spending scenarios

[Runway](../product/runway.md) uses all four read areas, like Outlook. Use
`listRunway` (`GET /api/v1/runway`) for the current source revision, accepted
amounts and saved headers. Pass `next` as `after` for older headers. Use
`getRunway` (`GET /api/v1/runway/{id}`) for a frozen source and settings. For a
read-only replay send the scenario ID as `savedId` to `previewRunway`
(`POST /api/v1/runway/preview`). For a fresh preview supply the listing's
`revision`. Optional `changes` replace individual settings, including whole
arrays. A changed live revision returns 409. Use USD cents and integer ppm.

For an active reserve, set `reserve` in cents and `refill` to an object with a
`target` in cents and `policy` of `refill` (sell through declines) or `pause`
(skip below-opening prices for optional sales). A null `refill` keeps warnings
only. Each company's linked rules share the same `annualRate` in ppm. Access and
costs remain specific to each position. Use `cashEquivalent` only on an eligible
Treasury position with a settlement date and known proceeds.

An `itemized` budget replaces the annual total. Supply `expenses` with one
annual `rent` ID and distinct monthly IDs. Use each currency's minor units for
`amount` and ppm for `inflation`. Provide one `quotes` entry per non-USD code.
Its `rate` is foreign units per USD in millionths. A quote of 800000 for EUR
means EUR 0.80 per dollar. Check `yearOne` for the converted annual total and
`checkpoints` for remaining values in USD cents and quantities in millionths of
a share. A null quantity is unknown.

For example, the following API body models flat annual spending with a two-year
bridge on the current household projection.

```json
{ "changes": { "budget": 12500000, "months": 300, "bridge": 24 } }
```

MCP takes the request under `body`. It returns the same summary and omits
monthly rows unless you supply the separate `month` argument, such as
`2029-03-01`. The HTTP preview returns the full ledger. Both are unsaved. Report
coverage, bridge failure, source dates and conditional assumptions alongside any
confidence estimate. Only the signed-in application can save.

## Connect on a deployed environment

Open **Settings → App access**. Copy the Server URL into a compatible chat app's
custom MCP connector and choose OAuth. Keel asks which areas to grant when the
app attempts to connect. Alternatively, open API keys, create a scoped key, and
copy its API URL into your tool; send the key as
`Authorization: Bearer YOUR_KEY`. The screen supplies the correct URLs for that
environment. No per-user Worker variables are required. See
[App access](../product/app-access.md) for permissions, expiry, rotation and
revocation.

Deployed MCP and owner API requests share a per-grant request budget. On `429`,
wait for the number of seconds in `Retry-After` before another request. Avoid
automatic write retries. A temporary `503` does not require reconnecting the
app. See the
[request budgets](../engineering/recurring-work-budgets.md#http-rate-limits).

## Dedicated Keel sessions

For a Codex session that depends on an already configured MCP server named
`keel`, require its connection for this invocation only. Substitute the
configured server name in both flags. Keep credentials in the client.

```sh
codex -c 'mcp_servers.keel.required=true' -c 'mcp_servers.keel.startup_readiness="connection"'
```

Check the tools available to this session. If connection or authentication
fails, say which check failed and stop the financial lookup. If a tool is
missing, explain what the current grant leaves unverified. Never infer a zero
balance from unavailable access. Outlook and baseline reads require all four
read areas. Marks require holdings and evidence. A connection alone establishes
neither permission nor freshness.

### Answering with MCP

Lead with the answer, then give the decisive dated records and any assumptions.
Use the optional top-level `view` on `getOutlook` and `previewOutlook` when one
section answers the question. Leave it out for the full response. These options
only reduce what the connector returns. The underlying reads, grant checks and
REST contract stay the same.

| Question                          | View        | Evidence to keep                                                                                                                                                                                      |
| --------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How far short are my saved goals? | `goals`     | Cite the revision, unit and current gap. Pace requires a deadline and a matching forecast. Follow `nextAfterGoal` with `afterGoal`.                                                                   |
| How much must wealth grow?        | `wealth`    | Cite the accepted baseline ID, source date and reviewed liability evidence. Give the assumed change after spending and the break-even increase, even if zero. Required growth cannot predict returns. |
| Can I cover a cash call?          | `liquidity` | Give the plan effective date separately from `evaluatedOn`, constant burn, payment coverage, first breach and any conditional spending cut.                                                           |
| What changed between reviews?     | `review`    | Compare the prior retained outlook with the new one. Cite both baseline IDs. Reconcile paper, liquid assets, reviewed debt and ending cash. Identify any unexplained difference.                      |

For example, these `previewOutlook` arguments model an immediate $1.3 million
cash outflow. Use the requested through-date. Money is integer USD cents.

```json
{
  "view": "liquidity",
  "body": { "through": "2027-11-09", "immediateCashOutflowMinor": 130000000 }
}
```

The preview leaves the plan unchanged. The outflow affects liquidity only.
Missing reviewed debt stays unknown. Set `body.assumeNoDebt` only with explicit
owner permission for this one scenario. Recorded debt still applies. For an
unexplained null, inspect coverage and the full outlook before drawing a
conclusion. A field omitted by a view carries no information about its value.

For a known SPV, call `listBaselineMarks` with `baselineId` and optionally
`positionId`. The filter applies to each page. Repeat both IDs with
`after: nextAfter` on empty pages until found or exhausted. Compare snapshot IDs
even when observation dates match. Use `getEvidence` for the provider document
and public observation when needed. Distinguish observation, capture and
valuation dates. Company news cannot price a membership interest. `getPosition`
supplies recorded instrument and terms. These tools cannot read a GP inbox,
reconcile agreements, approve a mark or book terms.

## Try it locally

1. From a bootstrapped Keel checkout, run `make dev`.
2. Copy the printed API origin, including its port. Drop the trailing
   `/api/alpha`.
3. Give an agent with local HTTP access the following prompt, replacing
   `<origin>`.

> Use Keel at `<origin>`. Discover its contract at `/api/v1/openapi.json`. Read
> my saved goals. Which one has the largest dollar shortfall? Which deadlines
> have enough evidence to assess my pace? Cite the records and their dates. Use
> only reads and unsaved previews.

For a terminal run, use `node examples/api/outlook.mjs <origin>`. The
[walkthrough](owner-outlook-v1.md) includes the scenario request body and
[protected-preview setup](owner-outlook-v1.md#enable-an-agent-in-protected-preview).

## Choose a question

| Ask                                                 | Start with                                                                | Follow the evidence                                                                                                                                                                |
| --------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Am I on track for my one-year and ten-year targets? | `GET /outlook` for saved targets or `POST /outlook/preview` for a what-if | Compare today's gap, the target-date gap under a stated assumption, and the required annual improvement. A missing baseline or debt review can leave all three unknown.            |
| Would a capital call force me below my reserve?     | `POST /outlook/preview` with a through-date and an immediate outflow      | Report the first breach, the shortfall, the maximum monthly spending, and the plan date.                                                                                           |
| Did this SPV's valuation change?                    | Use the baseline ID from `GET /outlook` in `GET /marks`                   | Compare the baseline, latest provider snapshot and reviewed valuation. Follow the position and evidence IDs. A company financing announcement alone cannot price the SPV interest. |
| Did I move the goalposts?                           | `GET /goals/{goalId}/versions`                                            | Compare recorded revisions and dates. Asset performance requires separate evidence.                                                                                                |

Paths in the table are relative to `/api/v1`. Amounts for these scenarios are
integer USD cents. Published share prices use millionths of a dollar per share.
The read credential permits unsaved previews. A separate goal-write credential
permits goal creation, revision and archive. Keep credentials with the calling
client.

## Position quantities and cost basis

`listPositions` / `GET /positions` and `getPosition` /
`GET /positions/{positionId}` include `ticker`, `quantityMicros` and
`costBasisMinor` from the latest accepted source snapshot. For equities,
1,000,000 quantity units equal one share; fractional shares retain six decimal
places. Cost basis is the source-reported total for that quantity, in the
position's currency minor units (USD cents). Use `observedAt`,
`latestSnapshotId` and `evidenceId` to report freshness and provenance. These
are recorded observations, not live quotes.

Follow every `nextAfter` page and use only `ownership: "recorded"` positions
when totaling current holdings across accounts. Closed positions retain their
historical snapshot. A `null` quantity or cost basis is unavailable, not zero;
do not infer it from invested capital, market value or another account. Zero is
a known value. Whole-position price scenarios require both quantity and cost
basis; these fields do not supply tax lots, sale proceeds or realized gains.

Exclude `superseded` positions (including linked or ignored identities) and
`unresolved` records from totals. For active noncash brokerage positions inspect
`lotReport` on each page. Compare reported and covered quantity,
`allBasisKnown`, `knownBasisMinor`, `allDatesKnown` and the position basis. An
absent flag on an older report is unknown. Follow `listTaxLots` for the
individual lots. `retainedReportAt` identifies a recovered original report.

## Portfolio and sale questions

- `getWealthHistory` uses `GET /wealth-history?range=YTD` with all four read
  areas. Choose `1D`, `1W`, `1M`, `3M`, `YTD` or `All`. Preserve gaps and their
  reasons. Contributions and withdrawals can change wealth.
- `getPortfolioPerformance` uses `GET /portfolio-performance` with holdings
  access. Report the eligible and estimated counts alongside the aggregate
  holding return, strict return, private after-carry return, TVPI or DPI. Ratios
  use parts per million. TVPI identifies cost marks, funding estimates and
  unknown carry. DPI requires reviewed paid-in capital. Each measure has its own
  coverage, so avoid combining their totals.
- `listInvestmentSources` uses `GET /investment-sources` with holdings and cash
  access. Join on `connectionId`. Compare the latest linked run, failure code,
  last import, activity attempt and provider date. An admission without a
  capture means the latest evidence may predate that run. Null means unknown.
- `previewSale` uses `POST /sales/preview` with holdings access. Supply the
  following JSON as the REST request or the MCP `body`. Replace the synthetic
  identifiers with the recorded position ID, its `latestSnapshotId` and its
  `lotReport.readContextId`. Restart on 409.

```json
{
  "positionId": "synthetic-position",
  "snapshotId": "synthetic-snapshot",
  "readContextId": "synthetic-capture",
  "saleDate": "2027-09-01",
  "quantityMicros": 1500000,
  "priceMicros": 42000000,
  "sort": "highest_basis"
}
```

This models 1.5 units at USD 42 each. Compare with `oldest` using the same
report. A null estimate includes a reason. Only exact, dated long lots with
complete quantity and reconciled USD basis qualify. Keel prorates partial basis
and rounds cumulative gross proceeds to cents. The term split uses reported
acquisition dates and a period longer than one year for long-term gains. Totals
cover all selected lots, with details for up to fifty. Confirm account treatment
separately. The preview excludes fees, taxes and special basis or holding-period
adjustments. It saves nothing and submits no order or lot election.

## Reference and evaluation

- [Operation reference](reference.md) lists verbs, paths, inputs and purpose.
- [OpenAPI 3.1 JSON](openapi.json) supplies the machine-readable contract for
  this revision. On a running instance, discover its own version at
  `GET /api/v1/openapi.json`.
- [Resource design](owner-api-design.md) explains write preconditions,
  pagination and the planned SPV review workflow.
- [Owner question evals](owner-evals.md) gives the answer criteria and replay
  commands.

For a release, run `pnpm docs:api` and include the generated reference and JSON
in the same change as the API. The docs test checks both against the Worker
contract. The Markdown renders on GitHub and the JSON can be downloaded directly
from the matching tag. These public files contain schemas and synthetic
examples. Live portfolio responses stay behind the household grant.

Investment inspection uses `listInvestmentTransactions`, `listTaxLots` and
`getInvestmentReconciliation` through both the owner API and MCP. Activity needs
both `holdings:read` and `cash:read`; lots and reconciliation need
`holdings:read`. Filter transactions by exactly one position or account, posting
date and type. Lots require a position and support highest-basis or oldest
order. Follow every page and reuse `readContextId`; restart the related read
on 409.

History is evidence about activity, separate from the position asset total.
Responses disclose provider coverage, the latest successful activity sync,
failed attempts and source capture IDs. Null is unknown. Missing lots do not
prove zero shares; a transaction absent from a complete report does not confirm
cancellation. Quantity is in millionths of a unit, per-unit prices are in
millionths of USD, and total money is USD cents. Posting and order-initiation
dates do not establish exact execution time. Broker-reported lots are available
only when supplied and accepted. A dated Fidelity NetBenefits statement can
supply missing position `costBasisMinor`. Cite `basisSupplement.asOf` and
`basisSupplement.evidenceId` for that total. On the matching tax-lots page,
`estimate.lots` holds proportional estimates in acquisition order with calendar
dates, microshares and USD cents. They never contribute to reported `items`,
coverage or sale previews. Do not add them to holdings or infer a lot election.
After an automatic refresh, `estimate.summary` still describes the original
statement. Use `estimate.refresh` for the latest estimated quantity, total
basis, lot count, date and Plaid evidence. Position `estimatedBasis` carries the
same estimate. A new snapshot cannot use that estimate as `costBasisMinor`.
Check `coverage.estimateStatus` when incomplete activity or a discrepancy
prevents a refresh. See [the product contract](../product/investment-history.md)
for first-release capture bounds and unestablished reconciliation cases.

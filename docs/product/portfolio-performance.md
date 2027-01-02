# Overview portfolio performance

The homepage keeps the existing hero, goal progress and portfolio charts. Its
summary answers what the portfolio is worth and how supported investments have
performed. Mapped value and top-five concentration describe the holdings chart,
so they remain supporting information beside that chart.

The summary uses existing DataList and Collapsible patterns. Holdings remains
the owner of valuations, invested capital and fees. No new editor or decision
step is introduced. Opening the calculation basis takes one activation and
requires no inputs. The disclosure compares the headline return with a stricter
return on cost basis, followed by TVPI and DPI. Use compact currency suffixes
for rounded headline amounts and show exact inputs in the disclosure. Retain
brief fee and refund notes. Explain differing TVPI/DPI coverage only when it
occurs. Keep the full methodology in this document.

## Meaning and scope

- **Portfolio value:** the existing accepted value total, including cash and
  separately recorded other liquid assets. Unknown values remain excluded.
- **Cost basis** sums supported public basis and private net invested capital
  from position economics across open investments, including those without
  supported valuations or payouts. Show the coverage count and identify
  estimates. Cash has no investment basis here. This figure does not establish a
  tax basis.
- **Open holdings return** combines supported public holdings with the exact
  private TVPI population. Use public cost plus private paid-in capital. Keep
  the estimate label whenever either group includes estimates.
- **Strict return** appears under Performance basis. It requires a supported
  cost basis, reconciled payouts and a valuation after applicable carry. Keep
  its own percentage, coverage and estimate status. The eligible holdings can
  differ in either direction.

Both returns are capital-weighted and cover open investments in the displayed
currency since purchase. They exclude cash balances, closed positions and
holdings missing the required inputs. Neither is annualized or measures lifetime
account performance.

- **Private TVPI:** current private remaining value plus distributions, divided
  by paid-in cash for the same holdings. Use the after-carry valuation when
  available. A holding without a mark can contribute its invested amount as an
  estimated remaining value. Use reported funded capital when reviewed paid-in
  cash is missing. Keep the estimate label and coverage visible. Put at-cost
  counts, estimated paid-in cash and unknown carry counts in Performance basis.
- **Private DPI** divides distributions, including stock at its release value,
  by paid-in cash. It needs no valuation. When coverage differs, Performance
  basis also shows DPI restricted to the holdings in TVPI.

Open a coverage count to check included holdings, exclusions, sources and
follow-up actions. Check possible duplicates across accounts before making a
source decision. Matching ticker, instrument, shares and cost are a reason to
compare records. Both stay included until the owner resolves them.

Show current-holdings scope and eligible/total holding counts without opening a
disclosure. An absent denominator produces an unavailable result, never 0% or
0x. A known zero distribution with positive paid-in capital produces 0x DPI.
Private estimates remain labeled. Value and performance may have different
coverage and value treatments; the calculation disclosure states the amounts and
basis rather than implying the headline portfolio value is the return's
numerator. Returned cash and valuations retain their accepted source dates; the
projection's as-of timestamp is not a new historical valuation date.

## Calculations

Use integer minor units and ratios in parts per million. Sum numerator and
denominator amounts before division; do not average holding percentages. Count
each legal position once regardless of its exposure mappings.

For the headline, add supported public value and payouts to TVPI's unrounded
remaining value and returned cash. Subtract the combined public cost and private
paid-in capital, then divide by that same combined capital. With only private
holdings the underlying result is TVPI minus one before rounding. Count each
eligible position once, even if it also qualifies for strict return.

The canonical `calculatePositionPerformance` supplies public results and the
strict return's basis and refund treatment. Private net invested capital is
after upfront deductions and received refunds. A refund already reducing net
invested is removed from distributions when its inclusion was recorded. Public
positions prefer provider basis, then verified statement or reconciled activity,
complete dated broker lots and reviewed investment evidence. Strict return
requires supported capital. Unreconciled refunds prevent both private multiples.

An investor can link a stock distribution to a brokerage holding and record
original cost, delivery and sales. Pending releases remain separate. Confirmed
transfers reduce the vehicle's outstanding capital by the original allocated
cost. Match the ticker, destination, reporting date and remaining units before
assigning the unsold cost. Withhold ambiguous public returns for review. When
both positions qualify for a portfolio return, count the original funding once
and replace the corresponding historical stock value with the market value of
the shares still held. Private multiples retain the release at historical value.
These estimates do not establish tax lots.

Reviewed shares in transit contribute to wealth at their dated estimate or a
newer supported price. Show the outstanding quantity separately from the
remaining SPV value. Exclude possible overlap with brokerage inventory while
delivery needs review. Unpriced shares remain visible. No in-transit balance is
available for spending, sale previews or planning. A later receipt moves only
the delivered quantity to the brokerage. Keep the original release price for
private DPI and TVPI.

TVPI and DPI prefer reviewed **cash paid**, including separately paid fees. Both
can use a positive reported funded amount as estimated paid-in cash when
reviewed cash is missing. A reviewed zero takes precedence. Received refunds
count as returned cash here, while paid in is unchanged. Add a received refund
only when its recorded distribution treatment is excluded; never double-count an
included refund. Unknown refund inclusion prevents both multiples. A commitment
is not evidence of paid-in cash.

Use a current, matching carry treatment whenever available. A reported
after-carry value is used directly. A before-carry value uses the existing carry
estimator and reviewed terms; the result is labeled estimated. Do not deduct
upfront fees from value again. When carry treatment, rate, basis or prior carry
is unknown, TVPI uses the existing valuation and flags the undeducted carry.
Strict return still requires supported after-carry proceeds. When a live holding
has no reported mark, Holdings can estimate its value at invested cost. Prefer
reviewed net capital, then reviewed cash invested after separately paid fees and
received refunds. A provider's funded amount supplies an at-cost estimate when
reviewed net capital or usable fee terms are unavailable. A locked provider mark
stays locked in Holdings. For estimated TVPI, the same independently recorded
cost can supply remaining value while the mark is locked. A reported loss or
zero takes precedence over the default. TVPI can use this estimate with reviewed
or estimated paid-in cash and reconciled distributions. The headline reuses
these TVPI estimates. Strict return requires a valuation mark.

## Checked synthetic combinations

All amounts below are integer minor units:

| Case                            | Public value / basis / distributions | Private value after carry / net capital / paid in / distributions                          | Result                                                                                                              |
| ------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Mixed supported holdings        | 20,000 / 10,000 / 1,000              | 18,000 / 9,000 / 12,000 / 3,000, including a 1,000 refund                                  | Headline 20,000 / 22,000 = 909,090 ppm. Strict 22,000 / 19,000 = 1,157,894 ppm. TVPI 1,750,000 ppm. DPI 250,000 ppm |
| Same refund separately reported | Unchanged                            | Provider distributions 2,000 plus 1,000 explicitly excluded refund                         | Same results; refund counted once                                                                                   |
| Estimated carry                 | Unchanged                            | Before-carry value 20,000. 20% carry over 9,000 net capital gives after-carry value 17,800 | Headline 900,000 ppm. Strict 1,147,368 ppm. TVPI 1,733,333 ppm. DPI unchanged                                       |
| Missing private carry treatment | Unchanged                            | Paid in and returned cash supported with the existing mark                                 | Headline and TVPI estimated. Strict covers only the public holding. DPI 250,000 ppm                                 |

## Recorded wealth history

Overview defaults to All, from the first saved portfolio baseline through the
request time. The shorter ranges use the prior 24 hours, seven days, one or
three calendar months clamped to month end, or January 1 UTC. Use the last
record available at the start, retaining its actual timestamp in the tooltip.
Lead with the latest total. Directly below, show the selected window’s dollar
change and, for a positive opening balance, its percentage change. The active
filter and chart axis identify the period. While inspecting a point by mouse,
touch or keyboard, show that record’s total and change from the same window
opening. Place its actual timestamp above the guide. Leaving the chart,
dismissing the selection or choosing another window restores the latest total. A
single observation or missing endpoint cannot establish a change. Changes in
recorded wealth can include transfers, deposits and changes in coverage.

Use the owner outlook calculation at each cutoff. Accepted liquid assets
(including cash) plus private paper less the latest accepted balance per debt
give tracked net worth. A debt decision changes wealth from its recorded time.
For 80,000 liquid and 20,000 private, a reviewed debt of 30,000 gives 70,000
net. A subsequent balance of 25,000 raises recorded wealth by 5,000. The
before-debt value stays at 100,000. These amounts are integer USD cents.

Use one series throughout a window. If the latest net worth is unsupported,
label the chart Known assets and omit the list of missing inputs. Never assume
debt is zero. Asset-only dates come from the baseline. Overlaps and ambiguous
baseline timestamps leave gaps. Do not bridge missing net values, substitute
forecast amounts, or manufacture prices for sparse periods.

Use a smooth monotone curve between observations. Tooltips and keyboard
navigation expose recorded values only. Keep the range buttons unboxed and
underline the selection independently of keyboard focus.

## Read and verification boundaries

The performance summary is a pure projection over the existing
investment-holdings response and portfolio-baseline response. It adds zero
database/network calls or GET writes. One linear traversal plus an ID map
computes performance. Domain tests include 120 positions, losses, unavailable
inputs, refund variants and safe-integer overflow. Browser assertions retain the
fixed one-holdings/one-baseline request budget, and test ordinary, incomplete,
empty, failure/retry and open-basis states on desktop/mobile. They reject the
former headline mapping/concentration metrics.

History loads separately from the summary. Each initial load, range change or
explicit retry requests one private, uncached projection. Cancel obsolete
requests and never poll. Read the first household baseline by index, then batch
at most 181 equally spaced as-of lookups with the owner outlook debt window.
Collapse repeated observations and retain original timestamps. The query uses
the household and creation time index for both the predecessor and tie check.
The cost test covers 150 baselines, additional same-time history, unrelated
households, missing debt and empty results.

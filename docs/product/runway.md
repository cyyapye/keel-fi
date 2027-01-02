# Runway

Open **Plan long-term runway** from Scenarios or the five-year outlook in
Overview. The first question is whether you can pay every bill until you
diversify. A large future distribution can coexist with a missed payment today.
The result reports the first missed date, the first sale, the capital available
after costs at transition, and the amount needed for the remaining term. Check
the shortfall even when the constant-return projection pays every bill. A plan
can pass that projection and still miss the modeled success target.

To practice, open **Journeys** in the UI catalogue and search for **Runway**.
The [Runway walkthrough](ui-library.md#runway-in-journeys) starts with an
example scenario. Its rates are illustrative and its saved copies disappear when
you leave the walkthrough.

## Saved versions

**Set as default** pins one version. Runway reloads its settings and original
inventory, then recalculates. **Clear default** restores the current plan view.
**Edit scenario** saves a new version. **Duplicate** and **New scenario** start
independent plans. None of these actions move the default.

In **Compare baselines**, select a valuation. Read the first reserve breach and
unpaid bill after each change to the original plan. The valuation date moves the
growth clock. Updated marks use original access for comparison only. The rebased
draft locks new and changed sources and resets debt choices. Review exclusions
before saving. If every benchmark position changed, select eligible holdings
again or leave the benchmark.

The owner approved scenario versions proposal 1 on January 2, 2027 UTC with
shorter copy. The desktop and mobile Journey uses the same workspace with
temporary examples.

## Try a decision

1. Review the dated baseline, spending and obligations. **Use $120k example**
   sets an illustrative budget, calendar and market assumptions. It keeps your
   funding sources, dated payments and debt choices. It supplies no portfolio or
   forecast of a company's exit. Confirm the no-debt assumption only if
   appropriate. With no baseline you can add hypothetical assets.
2. In **Companies** under **Funding order & exits**, add a hypothetical cash
   reserve of $300,000. For a
   standalone exercise use a hypothetical $5
   million private position and no other spendable assets. Set all-in retention
   to 70% and add one full cash distribution on January 1, 2029. Preview. Before
   the third rent payment the available amount is $3,508,160. Pin this result in
   **Compare paths**.
3. Delay the distribution a month and preview. Only $8,160 remains for $13,230
   rent on January 1. The first unpaid amount is $5,070. Inspect year three and
   January in **Timeline & monthly ledger**. The table gives exact monthly
   values and event descriptions. The monthly unpaid total also includes the
   month-end payment. Moving diversification to February changes the target but
   leaves the January bill unpaid. Try increasing opening cash or lowering
   spending.
4. Change a company path or its distribution terms and compare with the pin. The
   pin survives edits in this workspace. It is temporary. **Save scenario**
   stores a named copy. Reopen it from Saved scenarios, duplicate it or check
   for a newer baseline. Inspect the differences before refreshing. A refresh
   starts a draft, clears changed sources' access rules and asks for debt
   assumptions again. Review the dates before previewing. A holding opens
   separately so the working draft stays in place.

Saving, previewing or refreshing a Runway scenario leaves Plan inputs, Goals,
forecast history, holdings and source decisions unchanged. The short-term
protected runway still uses the saved cash-flow plan. A Runway sale is always
hypothetical. Save before leaving the workspace to preserve a draft.

## Cash policy

**Warn only** keeps the original sale order and draws just enough for bills. New
drafts start here and earlier saved scenarios keep this behavior. For automatic
replenishment, set **Minimum cash**, choose **Sell even in downturns**, and set
**Refill to** at or above the minimum. Preview the change. Until
diversification, Runway uses accessible cash first and checks the balance at the
start, after payments and at month-end. A balance strictly below the minimum
triggers sales in priority order toward the target. Access dates, available
holdings and net proceeds limit each sale. A missed refill and an unpaid bill
are separate outcomes. **Skip stocks below opening price** skips those holdings
for optional refills. They can still pay bills.

**Refill only to minimum below opening price** caps the refill when selling a
position below its initial reference price. Above or at that price the target
applies. Choose **Month-end only** to test the minimum after all monthly
spending. A bill that falls due earlier still requires payment on its own date.
The first outside cash requirement measures the amount missing at the first
failed check, including any unpaid bill then due. The ledger adds no imaginary
deposit. **First sales by company** identifies the first account sold for each
linked company.

An eligible taxable SGOV holding can count as cash. Selecting it assumes
immediate access at full value unless you set other terms in **Companies**.
Runway counts the accessible net proceeds once, applies the cash return and
reduces the holding as cash is spent. Verify the assumed settlement date. Hover,
tap or use the arrow keys on **Month-end cash** to inspect a month. The monthly
ledger separates sales for bills from sales for refills.

## Spending

Use **Annual budget** for one total including rent. **Itemized expenses**
replaces that total with one annual rent payment and up to eleven monthly
categories. For a dated category set its first payment month. Use an annual
total split monthly to preserve every cent or pay upfront every one or more
years. A multi-year replacement escalates annually from its first purchase.
Choose either replacement savings or scheduled purchases. Including both blocks
the preview. The first breakdown rounds the non-rent share to the nearest
monthly cent. Review the new year-one total. Each category increases on its own
anniversary at its own inflation rate in the original currency.

Expenses start in USD. Edit a payment and select another currency to see the
native amount alongside its USD equivalent for the same period. Runway requests
the public
[ECB reference table](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html)
without sending expense details. It divides the currency's euro quote by the USD
euro quote and rounds to six decimal places. Enter a rate manually if the table
is unavailable or lacks a quote. A missing or invalid rate blocks preview and
saving.

Each currency shares one fixed rate in units per dollar. Change it inside any
expense in that currency or restore the dated reference. Review the effect on
year-one spending if a dollar buys 10% less of that currency. Saving pins the
rate. Reopening keeps that version's assumptions. Each payment converts to USD
cents after inflation. The projection, comparisons and simulation use the same
payment calendar.

## Companies and holdings left

Set **Annual growth** independently for each company, including locked holdings.
The rate compounds monthly on the unsold value, including shares received in a
distribution. Linked positions share the assumption and retain their own costs
and access dates. A blank rate uses the general equity assumption. **Use annual
growth** replaces a cumulative change or common shock.

**Decline and recover** compounds from the initial price to the specified low
point, then compounds to the corresponding steady price in the recovery month.
For annual growth `g`, decline fraction `d` and recovery month `R`, the low is
`1 − d` and the recovery target is `(1 + g)^(R/12)` times the original price.
The annual rate continues thereafter. A sale reduces shares without resetting
the price path.

Choose **Include in public benchmark** for each eligible public security to
apply the general equity rate once per position. Cash and selected cash
equivalents fund spending first under an active refill policy. Unselected
equities and private assets stay outside the benchmark. Explicitly review access
and net proceeds for retirement holdings. Simulated retirement cash access has
no effect on the accepted account.

**Holdings left** compares unsold market value and shares at the close of plan
years 3, 5, 7 and 10 within the selected horizon. The close precedes any
diversification on the following day. It includes locked positions and excludes
cash and Treasury funds. Missing or incompatible share quantities appear as
unknown. **Exact figures** switches between abbreviated and full values without
changing the draft. Share quantities have up to six decimal places.

## What can pay a bill

The opening inventory uses individual accepted Portfolio Baseline items. The
aggregate FI number can include manual estimates or the very same positions.
Adding it to the inventory would overstate funding. Enter any additional,
non-overlapping amounts explicitly. Check dates on individual items. The 90-day
notice compares a mark with the scenario start. A newer mark applied to a
historical start is hypothetical. Missing values, possible duplicates,
superseded positions, changed snapshot heads and unresolved public ownership are
excluded. Age alone is a warning. Review changes in Holdings, reconcile
ownership and accept a replacement baseline there. In Runway check for a newer
baseline and compare values before refreshing the draft. New and changed
positions, including bank cash, require a fresh access decision. Check linked
growth assumptions and obligations before saving a new copy. An asset with a
known value but no spendable proceeds stays locked. The same brokerage
investment reported by multiple sources uses the visible holding and its
reviewed company link. For a partially distributed investment, a cumulative or
unresolved total cannot fund another payout. Confirm the remaining mark in
Holdings first. An approved closing-price proxy values the shares left after
delivery. Check the valuation date, especially for at-cost and proxy estimates.
A baseline estimate without a verified mark date shows **Date unknown**.

- Reviewed cash and explicitly entered short Treasuries start with full access.
  Verify maturity and settlement dates. Other securities, including retirement
  holdings, need an access date and net terms. Granting access means the modeled
  sale can settle that day. Priority runs from lowest number to highest, with
  stable inventory order for ties. Cash receipts are spent first. The cash
  minimum is never added to the diversified target.
- Choose a common cumulative change across linked single-company positions, or
  enter a company override. Partially allocated, multi-company or unmapped
  positions require individual selection. Each wrapper has its own basis, sale
  rules and exits. A linear change applies through the bridge, an early step
  occurs in the first growth interval, a late step at the end, and recovery
  starts from a 50% decline and interpolates to the final change. These paths
  have no assigned probabilities. Cash and equity rates elsewhere are annual and
  compounded.
- Private marks alone cannot fund spending. Specify dated distributions as
  percentages of the original stake. A subsequent tranche releases its share of
  the remaining interest. Cash settles immediately. Distributed shares require
  an explicit sale date and have already borne the modeled costs. Without a
  distribution the interest stays locked even after an IPO.
- All-in retention is the fraction of the displayed mark left after all
  incremental costs. Alternatively, itemize an exit fee on gross value, carry on
  positive gain after fee and allocated basis, then incremental taxes on
  remaining gain. A supported after-carry mark skips carry. Unresolved mark
  treatment, basis or required carry prevents itemized proceeds. Use an explicit
  all-in estimate when warranted. This simplified calculation cannot infer tax
  lots, multi-tier waterfalls or tax law.
- Recurring spending includes ordinary withdrawal taxes. Enter only additional
  exit taxes in sale terms. The saved household and business burn seed the
  annual budget. Reviewed debts already included in spending add nothing.
  Reserve treatments consume the full balance once at inception. Additional
  scheduled payments recur monthly for the term. The ledger combines them on the
  first of each month. Spending shows the components. If a debt ends sooner,
  include it in the modeled budget and enter its actual payments separately
  after removing that cost from recurring spending. Check for overlap with dated
  payments. Unresolved liabilities suppress confidence and inverse answers.

## How the engine reconciles the plan

The [engine](../../packages/domain/src/runway.ts) uses USD cents and rates and
probabilities in parts per million. The start is the first day of a month. By
default all growth starts then. With **Equity growth begins** set to the
valuation month end, equity growth includes completed months between that close
and the projection start. Cash still starts earning at projection start. The
baseline disclosure separates opening marks, net proceeds and pre-start totals.
Enter planned net contributions once after the opening observation. The first
ledger row includes these pre-start flows. Exact duplicate dated payments are
rejected. Rent is payable immediately and on anniversaries. In annual budget
mode, other spending is split into twelve month-end amounts with the remainder
assigned one cent at a time to the first months. Escalate each category on its
anniversary, rounding to the nearest cent.

On a date, settle private distributions, then measure capital if this is the
transition. That measurement precedes recurring and dated cash flows for the new
period. Apply dated income before bills, draw eligible balances as needed, and
grow only what remains. Compound partial months by actual days in that month.
Pay ordinary monthly spending after the last day's growth. Sales and
distributions transfer existing value and retire the sold or distributed
portion. For each month, the three closing balances total opening balances plus
growth and income, less costs and spending due, plus unpaid spending.
Pre-transition ledger balances show eligible marks before transaction costs. The
transition comparison uses net liquidation proceeds. The first funding gap
remains visible even after an exit.

At transition, invest available non-group proceeds first, then sell only enough
of the selected group to reach the target, if possible. Retention is shown in
after-cost equivalents. Already distributed cash is outside the remaining
company stake. Later unlocks, later exits and retained positions stay outside
the funded pool. Move the transition to consider them. **Hold to end without
diversification** keeps the portfolio through the last close, with no terminal
forced sale. A legacy bridge set to the plan duration still uses the following
month boundary. The no-distribution case and deterministic return comparisons
use the same starting snapshot. The 36-month comparison changes the bridge
duration. Compare alternative reserve floors by pinning a preview.

**Spending & capital needed** reports the fully diversified starting amount and
additional opening cash needed with this particular bridge. Extra cash earns the
cash rate and is spent first. The spending solver holds rent, setup, dated
flows, separately modeled liabilities and end balance fixed, varying only
year-one non-rent spending. Break-even solves for the minimum nonnegative group
change through +2,000% with other assumptions fixed. The engine searches integer
cents or parts per million and rechecks the selected boundary. No group gain can
solve a missed payment before access. Unknown inputs and unreachable targets can
leave a result unavailable.

With automatic refills, a small change can move a sale by months and reverse the
outcome of a search. Runway leaves extra opening cash, sustainable spending and
the break-even change unavailable for these policies. Itemized spending also has
no single non-rent amount to vary for the spending search. Compare specific
drafts by pinning a preview.

## Reproducing the success estimate

The 40% stocks, 50% bonds and 10% cash example specifies a constant mix with an
externally supplied combined nominal annual arithmetic mean of 6.8%, volatility
of 7.9% and fee of 0.1%. Adjust the combined assumptions when changing weights.
Weights alone cannot identify asset returns or correlations. Bridge withdrawals
follow sale priority. The ledger uses the post-transition mean less the
multiplicative fee for a single illustrative path.

For annual mean `m`, deviation `s` and fee `f`, set
`v = ln(1 + (s / (1 + m))²)`. Draw independent monthly log gross returns with
mean `(ln(1 + m) - v / 2 + ln(1 - f)) / 12` and deviation `sqrt(v / 12)`. The
fee enters once. Use Mulberry32, two midpoint uniforms per month and the cosine
Box–Muller draw. Round dimensionless growth factors to billionths and apply them
with integer arithmetic. Retain the same calendar draws when changing budgets or
transition dates.

Work backwards from the terminal target through each path. For each growth
interval find the least whole-cent principal whose rounded proceeds cover the
required close and any end payment. Add opening bills, subtract opening income
and floor at zero. This prevents borrowing from a later receipt. Select the
sorted threshold at one-based rank `ceil(confidence × paths)`. Success counts
paths meeting every bill and the terminal target with the capital actually
committed. It is conditional on a successful bridge and the assumed access
dates. No probability is attached to private exits or to remaining concentrated.
Independent lognormal draws omit regime changes, serial dependence and extreme
liquidity freezes. Stress those separately.

### Synthetic acceptance checks

| Case                                               | Expected result                          |
| -------------------------------------------------- | ---------------------------------------- |
| January 2027 setup and first rent                  | $60,000                                  |
| No growth after 12, 24 and 36 months               | $168,000, $291,840 and $419,647.20 spent |
| Third year                                         | $127,807.20 including $13,230 rent       |
| $290,000 available, all else locked                | $1,840 unpaid on December 31, 2028       |
| $120,000 flat for 25 years with no setup or growth | $3,000,000                               |
| Escalating example with setup and no growth        | $4,558,326.45                            |
| Group fixture, flat and +50%                       | $2,868,160 and $4,223,160 at transition  |
| Group fixture, fixed $2,990,000 target             | +4.4960% at whole-ppm precision          |
| Delay the second private exit in the flat fixture  | $1,818,160 at transition                 |

The [independent fixture checks](../../packages/domain/src/runway.test.ts) use
$300,000 cash, $150,000 of other eligible assets, $400,000 public stock
and $1.8
million and
$1.5 million private marks with 70% retention. With
zero other growth, the first two years leave $158,160
outside the group. The group contributes $2,710,000 times one plus its
cumulative return.

Run `node_modules/.bin/tsx scripts/runway-benchmark.ts` offline. Engine
`runway-1`, seed 1729 and 300,000 paths give
$2,947,853.30 at inception
and $2,885,933.50 at month 24 for 95% modeled success.
The 90% transition target is
$2,687,368.10. Three binomial standard errors around the 95th
percentile rank span about 359 ranks each way. The resulting intervals
are $2,941,709.86–$2,954,409.22 and $2,879,432.31–$2,892,881.84.
Allow $15,000
around the approximate $2.95 million and $2.89 million checks for sampling
variation and rounding the reference to $10,000. This measures sampling error
only. Interactive previews use 100–4,096 paths, initially 1,000. Their quantiles
will differ.

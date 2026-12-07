# Overview portfolio performance

The homepage keeps the existing hero, goal progress and portfolio charts. Its
summary answers what the portfolio is worth and how supported investments have
performed. Mapped value and top-five concentration describe the holdings chart,
so they remain supporting information beside that chart.

The summary uses existing DataList and Collapsible patterns. Holdings remains
the owner of valuations, invested capital and fees. No new editor or decision
step is introduced. Opening the calculation basis takes one activation and
requires no inputs. The disclosure uses three compact calculation rows: gain
relative to capital for return, remaining value plus returned cash relative to
paid in for TVPI, and returned cash relative to paid in for DPI. Show the
supported amounts, mark displayed amounts as rounded, and retain brief fee and
refund notes. Explain differing TVPI/DPI coverage only when it occurs; keep the
full methodology in this document.

## Meaning and scope

- **Portfolio value:** the existing accepted value total, including cash and
  separately recorded other liquid assets. Unknown values remain excluded.
- **Total return:** a capital-weighted, non-annualized return on supported
  current holdings in the displayed currency. It excludes closed positions, cash
  and unsupported holdings. It is not an account's time-weighted or
  money-weighted return and does not establish lifetime portfolio performance.
- **Private TVPI:** current private remaining value plus returned cash, divided
  by paid-in cash for the same holdings. Use the after-carry valuation when
  available. A holding without a mark can contribute its invested amount as an
  estimated remaining value. Use reported funded capital when reviewed paid-in
  cash is missing. Identify at-cost holdings, estimated paid-in cash and
  valuations with unknown carry.
- **Private DPI:** returned cash divided by paid-in cash. It does not require a
  current valuation, so its eligible cohort may differ from TVPI's.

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

The canonical `calculatePositionPerformance` supplies the return's capital basis
and refund treatment. Private net invested capital is after upfront deductions
and received refunds. A refund already reducing net invested is removed from
distributions when its inclusion was recorded. Public positions use supported
provider cost basis. Total return requires a supported capital basis.
Unreconciled refunds prevent both private multiples.

TVPI and DPI prefer reviewed **cash paid**, including separately paid fees. TVPI
can use a positive reported funded amount as estimated paid-in cash when
reviewed cash is missing. A reviewed zero takes precedence. DPI requires
reviewed cash. Received refunds count as returned cash here, while paid in is
unchanged. Add a received refund only when its recorded distribution treatment
is excluded; never double-count an included refund. Unknown refund inclusion
prevents both multiples. A commitment is not evidence of paid-in cash.

Use a current, matching carry treatment whenever available. A reported
after-carry value is used directly. A before-carry value uses the existing carry
estimator and reviewed terms; the result is labeled estimated. Do not deduct
upfront fees from value again. When carry treatment, rate, basis or prior carry
is unknown, TVPI uses the existing valuation and flags the undeducted carry.
Private total return still requires supported after-carry proceeds. When a live
holding has no reported mark, Holdings can estimate its value at invested cost.
Prefer reviewed net capital, then reviewed cash invested after separately paid
fees and received refunds. A provider's funded amount supplies an at-cost
estimate when reviewed net capital or usable fee terms are unavailable. A locked
provider mark stays locked in Holdings. For estimated TVPI, the same
independently recorded cost can supply remaining value while the mark is locked.
A reported loss or zero takes precedence over the default. TVPI can use this
estimate with reviewed or estimated paid-in cash and reconciled distributions.
Total return still requires a valuation mark.

## Checked synthetic combinations

All amounts below are integer minor units:

| Case                            | Public value / basis / distributions | Private value after carry / net capital / paid in / distributions                       | Result                                                                                  |
| ------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Mixed supported holdings        | 20,000 / 10,000 / 1,000              | 18,000 / 9,000 / 12,000 / 3,000, including a 1,000 refund                               | Return gain 22,000 on 19,000 basis = 1,157,894 ppm; TVPI 1,750,000 ppm; DPI 250,000 ppm |
| Same refund separately reported | Unchanged                            | Provider distributions 2,000 plus 1,000 explicitly excluded refund                      | Same results; refund counted once                                                       |
| Estimated carry                 | Unchanged                            | Before-carry value 20,000; 20% carry over 9,000 net capital => after-carry value 17,800 | Return gain 21,800 = 1,147,368 ppm; TVPI 1,733,333 ppm; DPI unchanged                   |
| Missing private carry treatment | Unchanged                            | Paid in and returned cash supported; value treatment unknown                            | Public-only return, estimated TVPI using the existing mark, supported 250,000 ppm DPI   |

## Read and verification boundaries

This is a pure projection over the existing investment-holdings response and
portfolio-baseline response. It adds zero database/network calls or GET writes.
One linear traversal plus an ID map computes performance. Domain tests include
120 positions, losses, unavailable inputs, refund variants and safe-integer
overflow. Browser assertions retain the fixed one-holdings/one-baseline request
budget, and test ordinary, incomplete, empty, failure/retry and open-basis
states on desktop/mobile. They reject the former headline mapping/concentration
metrics.

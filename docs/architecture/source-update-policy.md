# Source updates and planning decisions

Routine source updates do not need a human approval. Importing still records the
original evidence first, then applies a recorded deterministic decision. These
operations run during ingestion or an authenticated POST, never a GET.

## Holdings

Public brokerage inventories follow the policy below. AngelList, Tokenfolio,
Sydecar, and Wefunder use `private-holdings-auto-v1`. It accepts normalized USD
rows with a valid source and ownership scope, including clearly identified new
legal positions. Partial templates can update reported positions but cannot
establish omissions.

Duplicate keys, invalid scope or currency, instrument changes, and possible
identity replacements remain exceptions. A newly reported key is not assumed to
be a new asset when a prior position disappears in the same complete account
snapshot, or the same legal vehicle appears under a different owner or key.
Separate vehicles investing in the same company remain separate positions.
Missing private positions retain their prior accepted values; absence is never a
sale. The verified public-inventory policy below has a different
current-ownership boundary.

Older dated observations are recorded as ignored policy decisions. Unchanged
facts reuse their snapshot. Unique row decisions and atomic application batches
make identical retries converge, including a retry after projection failure. The
database also rejects a stale automatic acceptance at insertion time. Exceptions
can be explicitly accepted when their identity is confirmed, or dismissed while
preserving prior holdings. Invalid source rows require a corrected import.
Accepted keys are reused by later imports.

Source updates are limited to 500 rows. Reconciliation reads whole sets, with no
database calls inside a position loop. A synthetic 120-position case asserts a
fixed round-trip budget and an indexed latest-observation query plan. Opening
Holdings can recover its bounded pending queue of at most 20 imports through
separate authenticated POSTs, after the initial read has rendered.

### Public brokerage source updates

`plaid-investments-holdings-auto-v5` accepts a verified complete account
inventory as a set. A distinct new security is an addition even when another
security has disappeared. A unique verified CUSIP, ISIN or SEDOL in the same
account, currency and instrument type still establishes continuity before
additions and removals. Recorded source-identity matches retain their separate
v4 policy and manual boundaries. Names, tickers and equal amounts never
establish a match.

An admitted capture reads bounded `/item/get` status before and after the
holdings response. Both must identify the same Item/institution, have no Item
error, and establish the same non-null successful Investments update with no
later failed update. A price date or successful HTTP response is not ownership
freshness. Unknown, failed, changing or future status stops acceptance. Original
holdings bytes remain unchanged in private object storage. A checksum-bound
capture manifest retains their key/hash/size and the status pair; the import's
source document identifies that manifest. Derived grouping reads the original
object once and validates its separate checksum, while its recorded evidence
continues to bind the owning capture document.

`public-holding-inventory-v1` records eligible accounts, source time, previous
snapshots, closures, returns and changed-fact count in one immutable receipt.
Financial applications, verified identity decisions and that receipt commit
atomically. Eligibility is per account: complete coverage, explicit cash (or no
securities and an explicit USD account balance of zero), valid USD rows,
established account scope, and accepted rows or recorded manual exclusions. A
newly seen account accompanied by a missing accepted account is ambiguous; it
cannot silently duplicate an account whose provider ID changed. A missing entire
account, partial/malformed data, stale source or genuine identity conflict
preserves that account's accepted state. Other clear accounts can proceed. A
current-report manual identity choice retains its boundary until a subsequent
authoritative report.

When explicit cash is the only missing coverage in a verified account report,
the policy can update positions with an active exact account/security match and
records `account_cash_missing` on each acceptance. Unmatched rows, removals and
the account's complete inventory watermark still require a qualifying report.
Sources discloses missing cash at the account and excludes retained cash from
that report's accepted holdings total. Planning uses the account's prior
baseline inputs until cash can be accepted alongside the securities. A replay of
the latest report can recover unapplied matching rows even when other accounts
already committed their inventory; receipt and freshness guards still apply.

Absence from an eligible inventory stops contributing to current holdings,
exposures, connection totals and subsequent FI baselines. It does not create a
sale, proceeds, realized return, zero-price loss or tax lot. Historical
snapshots and decisions remain. A later return reuses the account/security
identity and is counted once. The current source watermark is guarded against
both accepted inventories and legacy accepted observations. Application heads
cache that accepted public source time; a newer inventory can update ownership
even when its price date is older. Unchanged facts reuse their snapshot
independently of the capture time. An unchanged provider watermark reuses its
existing report.

Only genuine incoming identity exceptions need a decision. Closures, returns,
share changes and reported cash appear in optional, bounded activity. Earlier
reports show saved source quantities and values without changing current totals
or offering financial actions. Manual exclusions remain authoritative.
Deliberate Same/Separate/Ignore corrections to the current inventory project
their stated effects; editing historical identity alone cannot revive ownership
absent from a newer inventory. A decision elsewhere does not block the next due
source check. Daily admission and retry budgets remain unchanged.

This is positions-only reconciliation. The admitted holdings sync separately
captures bounded investment activity and broker-reported lots, with their own
stable transaction IDs, coverage, corrections and retained evidence. It does not
activate paid `/investments/refresh` or infer realized performance. The separate
plan policy below estimates remaining lots from verified evidence. An admitted
sync for an unchanged accepted import can recover broker lots from the same
verified original when the current response supplies none. This creates a new
history capture and preserves the accepted holdings. History capture uses only
accounts in the current verified provider response, including reported empty
accounts. Older account containers retain their prior history and do not consume
the new report's account-write reservation. See
[investment history](../product/investment-history.md).

The source comparison offers three direct choices using recorded facts: confirm
the same holding, add a separate holding, or ignore this reported position. It
shows the resulting accepted total before saving; an unavailable amount remains
unknown. A recorded match counts one actual accepted position and snapshot,
retaining both source histories. Separate counts both; Ignore retains the prior
holding. Ignore applies to this report and repeated copies of it. A later report
is evaluated afresh against evidence and the saved identity decision.

Acceptance is followed by security grouping before holdings and planning
readback. Completion reuses a verified global identifier, or the exact provider
security ID scoped to its Plaid Item when no global identifier is supplied.
Same-Item account positions can therefore share one exposure while remaining
separate legal positions. Cash and crypto retain their existing structured
identity policies. Names and tickers never establish a grouping.

The authenticated `POST /api/holding-imports/:importId/exposures/refresh`
completes only accepted rows in that report. It reads at most one checksum-bound
original source object (5 MiB maximum), appends derived evidence and policy
mappings, and performs no provider fetch or household-wide reconnect backfill. A
failed completion retains the financial decision. Refresh retries only derived
state and readback. When an uncertain save's status read finds the receipt, the
client completes that readback instead of asking for the financial choice again.
GETs remain passive. Existing accepted but unmapped positions can be completed
by this operation or the next admitted source sync; no second add is required.

Manual sync, scheduled sync and webhook processing share the ordered acceptance,
grouping and planning path. Identical reports re-enter idempotent acceptance and
finish interrupted derived work, including manually accepted reports with zero
automatically applied rows. Accepted source objects remain retained after later
failures. The existing cooldowns, queue limits and explicit retry boundaries do
not change.

A confirmed same-holding family displays its latest accepted observation using
its existing accepted exposure allocation. A later explicit grouping review,
including a withdrawn allocation, has precedence over automatic mappings.
Otherwise a verified global identifier takes precedence over a provider-only
fallback, then the original accepted grouping is retained. Separate and Ignore
corrections project the current family again without rewriting the underlying
mappings or financial history. Current application heads, including the full
applied/observed/ID ordering, govern completion; old observations cannot replace
a current mapping. New Plaid positions reuse the reported label from their
accepted source row instead of writing a duplicate legacy unresolved-label
record. Existing legacy records remain untouched.

Source decisions are append-only. Activity can change the recorded choice
without rewriting earlier decisions or accepted snapshots. Report-only ignores
do not accept financial facts. Corrections to an already included source can
exclude that record and restore the dated prior holding. Accepted planning
baselines reuse the same confirmed aliases and exclusions; they do not ask for
the identity decision again or infer a sale. Each subsequent baseline binds its
source graph version at commit, while existing manual planning choices remain.

Migration `0091` establishes source review history and projections. It backfills
indexed latest-import and current-security projections, maintains them during
ingestion/acceptance, and guards manual decisions, unique verified policy
matches, stale snapshots, cycles, account/household scope and append-only
history. Routine policy acceptance rechecks the latest report, observation and
identity atomically. GETs read these projections without recovery or writes. The
UI loads one comparison on demand, bounds activity to 20 rows per batch, and
never replays an uncertain financial write automatically. A failed save keeps
the selection and offers an explicit status read before another deliberate
attempt.

Migration `0092` adds inventory evidence/receipts, current account heads and an
indexed active-position set. It adds the public source-time cache to existing
application heads, replaces the existing ownership-scope index with one that
also seeks exact source keys, and adds provider ordering to the existing
household-position index without adding another index to private acceptance. It
avoids rewriting unchanged security identity proofs. Populated OLD-0091
certification preserves every old table column and record, explicitly verifies
these index/trigger/cache transformations, tests append-only history, and
measures the complete upgrade before its first SQL statement. Current GETs use
projections only; history is never reconciled on a read.

### Manual Wefunder template

Use **Holdings → Sources → Import holdings → Wefunder** to download Keel’s CSV
template. Copy one row per legal position, retaining the first two lines. Enter
the actual legal position separately from its company and owner; choose Direct,
SPV, or Fund to match the investment. Enter funded cash in Invested USD, and
leave unknown current values and investment dates blank. Supply the dated source
observation as As Of Date; do not substitute an unknown valuation date. This is
a manually completed Keel template, not a native Wefunder export or automated
connector.

The upload retains private evidence before the existing deterministic policy
accepts clear rows. Duplicate and identity exceptions remain reviewable. Company
grouping and legal identity retain their existing review boundaries; creating a
legal entity alone does not create a financial holding. Re-uploading the same
file converges on the same records. Template coverage is partial and never
removes an omitted position. Migration `0087` must precede the API/web release;
it preserves baseline history and its immutable guards.

The accepted **Legal Position** field is available as legal-name evidence,
labelled as a manually completed Wefunder template rather than an agreement or
provider-verified name. The **Investment** and **Held Through** columns do not
identify the legal vehicle. `wefunder-legal-entity-exact-v1` automatically links
a position when exactly one current entity in the household has the identical
legal name and a compatible reviewed type. This applies to Direct, SPV and Fund
positions and needs no separate PDF. The receipt pins the accepted CSV row,
entity version, policy and source-link decision in one transaction. It does not
create or merge entity profiles, change ownership or tax details, or merge
financial positions. Duplicate names, historical names that have been renamed,
conflicting evidence/types and existing manual identity decisions retain their
review boundaries. Company grouping remains a separate decision.

The bounded explicit resolver also recovers previously accepted Wefunder rows;
no re-import or GET-side repair is required. Migration `0088` maintains an
indexed current-name projection from append-only entity versions and verifies
that the match is still unique when the link is committed. It must precede the
API/web release. Existing new-entity, evidence, revision and financial guards
remain enforced.

## Investment identity and terms

`investment-review-auto-v1` completes clear investment reviews after source
acceptance. It also recovers existing accepted positions through authenticated
`POST /api/legal-entities/resolve`. Opening Legal entities renders its
projection first, then starts this bounded operation. Neither read endpoint
performs it.

An exact, unambiguous legal vehicle name can establish a new entity. Matching
names never merge existing entities. A company mapping requires a clean,
strongly associated agreement citation. An existing unique, full-position
mapping accepted by `private-company-exact-reviewed-v1` also remains confirmed
when the latest source still exactly names that reviewed company or an approved
alias. This reuses the recorded decision; a provider label alone never creates a
new company decision in the legal review resolver. A later contradictory clean
agreement still reopens company review. Multiple mappings or conflicting
companies remain exceptions. Provider participation status needs no extra
confirmation. Ownership percentages and trust or tax conclusions are never
inferred.

Legal entities and the counsel export use the current single, full-position
private company mapping for the underlying company. The legal vehicle keeps its
own exact name. Approved company aliases and original source labels are search
terms only. A missing or split mapping cannot revive a superseded company.

An LLC identified by the subscription issuer extractor requires individual
review. The cited name, PDF page and excerpt support a decision to add or link
the vehicle. A class of interests is separate from the name. Neither automatic
review nor bulk confirmation accepts this proposal. The proposal supplies no
authority to change financial terms, ownership or investment history.

Fee acceptance requires explicit management rate and prepaid term (zero annual
management needs no term), setup rate, carry, currency, and gross capital
evidence. All fees must reconcile to the source amount using integer money and
ppm. Missing is not zero. A net import keeps its imported amount and records the
evidenced gross amount separately; carry only applies to exit gains. Incomplete,
conflicting, unsupported, blocked, or ambiguously associated evidence stays in
the position's financial evidence as unresolved. Missing optional fee terms do
not create a Legal entities review task or imply zero fees. Genuine identity,
participation and document exceptions remain in the legal queue. Investment
inputs, fees, refunds, shares, carry and valuation are edited in the existing
Holdings position workspace; Legal entities links to that exact position. Source
commitment corrections remain a distinct secondary action because they do not
change cash paid or funded capital.

A company or owner label alone does not create a legal-entity review task when
only its legal name or company citation is missing. Named vehicles, existing
legal decisions, agreements, specific document failures and other legal
exceptions remain eligible. This triage filter preserves the source, stored
policy issues, position classification and export; it never accepts a company
name as a vehicle or links investments by company alone.

Until a position has a unified Investment details review, current
single-purchase notices can supply management and carry evidence. Disagreement
with provider or agreement terms remains an exception. Underlying purchase fees
retain their rate, basis and receipt; they apply once to capital after SPV fees.
Multiple purchases or stale purchase evidence require review. The transaction
checks the purchase receipt head before accepting these terms.

Each automatic decision records its policy, source revision, accepted sections,
exceptions and supporting evidence. Manual identity, participation, company and
fee decisions take precedence. A later source amount can require a new fee
decision, but cannot silently replace a manual one. Every accepted record stays
editable through the existing versioned review forms.

The transaction checks the current source, review heads, entity version, mapping
set, incoming document assignments and scan state before any acceptance. Racing
manual edits win; duplicate recovery converges without new writes. The operation
processes 120 positions per batch, with at most three transaction attempts for a
stale race. Import recovery covers its existing 500-row maximum; page recovery
stops after five batches or a 30-second client deadline, with an explicit
continuation or retry. It performs no provider, PDF or object read and adds no
polling loop.

Migration `0059` must precede the API/web release. Extraction v6 adds explicit
fee citations; older extraction versions remain valid evidence but do not gain
invented fee terms. Existing agents need the verified revision and their normal
bounded capture to obtain new citations. Tests do not establish that a live
backlog has been recaptured or automatically accepted.

## Renamed investment records

A reviewed same-investment link can keep one current or historical SPV while
preserving both dated source records, fee evidence, documents, purchases and
events. Historical records cannot supply a current valuation. A replacement
requires a current surviving SPV; a company rename requires the same reviewed
company, provider account, legal vehicle, owner and investment date. Neither a
rename nor an underlying stock disposal establishes an investor distribution or
vehicle winding-up. Tax basis is not a cash contribution.

Opening a duplicate-record review prefills a unique matching pair and its
same-investment or rename relationship. The suggestion requires the same
provider account, legal vehicle, owner, investment date, reviewed company,
currency and participation. It prefers a reviewed cash receipt, then reviewed
terms or participation; otherwise it keeps the earlier source. Multiple matches,
missing identity evidence or conflicting identity fields remain manual choices.
Opening or reloading the form does not accept a link, and reloading after a
failed save does not replace the user's selected draft.

The linking workspace also includes private-provider records from reviewed
history. A unique historical record with the same provider, legal vehicle,
owner, investment date, currency and participation can prefill a proposed pair
with a source-account record, even when the older account or company identity
has not been confirmed. The source-account record stays selected to keep;
historical fallback containers never establish account equivalence. The rename
acceptance guard still requires the same confirmed account and reviewed company,
and the form explains the outstanding identity review before allowing Apply.

The review shows the surviving contribution, ownership, status, source dates and
fee terms before applying. For duplicate records, the single exact saved
legal-entity match is preselected for its separate identity decision; no entity
is created or linked just by opening the review. Missing or conflicting terms
keep their own acceptance boundary.

Migration `0080` extends the existing `0078` link ledger with source-backed old
and new company names. A later rotated import key can reuse the reviewed
provider/account/SPV/date/instrument identity only for those known names and
matching contribution amounts and participation. Unknown names, ambiguous
groups, changed cash amounts and a live report for a historical survivor require
review. Each reused alias records its governing link decision; concurrent
reversal fails closed. Unlinking appends a reversal, restores separate counting
and removes the rename display and future alias reuse. It does not undo
subsequent source updates or delete their evidence.

## Cash accounts

`cash-balances-auto-v1` accepts a newer valid live balance for a previously
accepted account, using its protected identity or an explicitly resolved match.
A normal balance movement, including a reported zero, needs no human approval.
Unchanged and older observations receive no new accepted fact. A policy decision
records its rule, reason, and prior accepted decision; source evidence and both
human and automatic decisions remain append-only.

First-time account inclusion, unsupported or missing values, changed account
types, conflicting same-date values, and cached replacements stay in review.
Missing accounts keep their last accepted value until the user explicitly marks
it unavailable. Repeated values respect the user's previous exclusion; a changed
value can be considered again. Unresolved rows do not block other accounts or
later checks. New complete checks supersede older waiting rows without rewriting
their evidence. Review submissions contain only remaining exceptions; obsolete
submissions fail closed.

Possible identifier rotations can be matched before the new record is accepted.
**Same account** records the link and applies the valid balance once; **Keep
separate** leaves the new account's inclusion as a user decision. Names only
suggest a match. They never merge accounts automatically.

The existing authenticated `POST /api/cash-accounts/auto-refresh` first
processes waiting observations from D1, without fetching their objects or
calling Plaid. This also recovers reviews created before the policy shipped.
Ingestion uses the same operation after recording evidence. Atomic batches and
unique row decisions make repeated recovery converge. SQL guards reject an
obsolete acceptance. GETs only project state, in five round trips independent of
the account count. The regression uses the documented maximum of 100 accepted
accounts, and a policy batch needs six round trips. One observation can contain
100 reported accounts plus 100 missing prior accounts; recovery processes at
most 20 current proposals and 20 superseded proposals per call, using set-based
decisions. Current exceptions cannot starve the cleanup of old observations. The
existing provider limits apply even when exceptions are waiting: a configured
free plan checks at most daily with 31 monthly attempts, while the default paid
plan checks weekly with four monthly attempts. Once Plaid actually reports a
Balance rate limit, D1 enforces seven days between subsequent attempts for that
institution. Exhausted free credits suspend automatic checks.

After an accepted cash change, the browser invokes the existing baseline refresh
POST and reloads Holdings and planning values. The initial baseline and genuine
planning exceptions keep their existing review boundary.

## Planning baseline

The initial baseline is a user decision. Later accepted-source updates use
`accepted-sources-auto-v1`, preserving the established manual cash amount,
inclusion treatment, goals, burn, and other planning assumptions. The same
atomic confirmation transaction records the baseline and forecast history; an
additional append-only policy record identifies the prior baseline and rule.

New cash that may overlap a manual amount, uncertain values used by the FI plan,
possible holding overlaps, and unexplained removed baseline sources require
review. Routine price and balance changes do not. `accepted-sources-auto-v2`
refreshes eligible sources even when other sources need a decision. Each
unresolved source keeps its exact prior baseline snapshot or cash decision; an
uncertain new source stays outside the baseline. A new source appearing
alongside a missing source in the same ownership scope or cash connection is
held too, preventing double counting a possible replacement. It can be reviewed
as separate, or become eligible after the missing source is explicitly removed.
Retained values remain dated and visible in the exception review. A user reviews
one source at a time, previews its FI-liquid effect, and explicitly includes the
cash, excludes an unavailable value, or removes the missing source from the
plan. Removing a source never records a sale. Other unresolved sources remain
unchanged. No eligible changes means no new baseline or forecast, including
repeated refresh requests. Private paper remains outside FI liquid, so its value
updates do not require another planning approval. Positions excluded because
their accepted provider status is realized or their recorded participation is
historical or cancelled also refresh automatically, including baselines created
before those exclusions were projected. The baseline reads the latest accepted
snapshot and participation review for its prior sources, including records
hidden by a recorded continuity link, so it can distinguish an accepted closure
from a missing source. These closures do not create possible-replacement
warnings for other positions in the same ownership scope. Original holdings,
source evidence, and participation decisions remain unchanged; the existing
append-only baseline policy receipt records the refresh. A later participation
change invalidates the source revision. The existing batched read resolves this
evidence with indexed lookups; no additional database round trips or polling are
needed. The existing source-revision and forecast-version checks reject stale
work. Repeating a completed refresh is a no-op.

Migration `0068` allows an explicitly reviewed empty baseline and adds the
selective policy version without rewriting prior decisions. It must precede the
API/web release. Reads remain 14 D1 round trips; a refresh including
confirmation uses at most 46, independent of source count. The 120-source
holdout covers retained exceptions, repeated observation dates, growing history,
retries and an unrelated household; budgets are 18,000 rows read and 1,000 rows
written per refresh, and 6,000 rows read with no writes for projection or no-op
recovery. Existing refresh triggers and schedules are unchanged; no polling is
added.

`POST /api/portfolio-baseline/refresh` is the bounded refresh and recovery path
for accepted cash or holding changes, including updates accepted before this
policy shipped. GETs remain projections. Failures leave a retry action visible;
they do not imply that an automatic update succeeded.

## Reviewed company names

Company names share one household-scoped identity after an explicit review in
**Legal entities → Company names**. Case and surrounding spaces support exact
matching; punctuation and legal suffixes only suggest possible duplicates. Names
with unrelated wording can also be reviewed. No company-specific names or rules
are embedded in the application.

The reviewer chooses the alternative name and the existing company, previews all
affected investments, and records why they belong together. Existing company
duplicates receive redirects to that company. The operation appends replacement
exposure mappings, preserving each legal position, financial snapshot, source
citation and prior decision. Original legal names remain in agreement evidence
and legal-entity records. Aliases do not assert that distinct legal entities are
legally identical. Subsequent position reviews supersede the grouping receipt
for that position.

Manual review, exact private-company import matching and automatic agreement
review all use the same canonical company choices and approved aliases. An
unfamiliar legal suffix that resembles an existing company remains an identity
exception. An alias never makes a provider deal label or an unscanned or
ambiguously associated document sufficient evidence. Search matches approved
aliases while displaying one current company choice.

`GET /api/companies/identity` is a projection-only read: three database round
trips for up to 5,000 current companies and 10,000 alternative names. Candidate
formation runs over that bounded set and the browser renders at most 100 search
options or 20 suggested groups initially. Preview is an explicit POST, with four
reads. A review handles up to 500 affected positions, at most 10,000 current
source/target mapping heads and 1.5 MB per evidence binding, in one atomic
batch. It rejects changed catalogs or mappings and replays identical request IDs
without additional writes. Neither endpoint reads source objects or providers.

Migrations `0062` and `0063` precede the API/web release. Alias decisions are
append-only; names, redirects and current receipt tables are projections. The
current exposure-head projection also keeps allocation checks and Portfolio
Watch target maintenance independent of mapping history. The 120-position D1
holdout measures actual reads/writes with repeated tied-date history and an
unrelated household, checks empty results and retries, and enforces at most six
review round trips, 18,000 rows read and 5,000 rows written. In that holdout,
the catalog and preview budgets are 1,000 and 4,000 rows read respectively;
reads write nothing.

### Investment amount corrections

AngelList's personal investment amount comes from `Invested`; `Allocation`
remains source deal metadata. Other private sources retain their reported
commitment semantics. Both original source fields remain unchanged.

A reviewed amount correction overrides only the investment amount used for
commitment and fee calculations. It records the original source amount,
snapshot, reason and time in the investment review history. Later imports and
unrelated review decisions preserve it. Returning to the source amount records a
new decision and uses the latest source amount. Funded capital, distributions,
reported values and earlier decisions are not rewritten. Fee terms whose
accepted amount no longer matches require review.

### Historical private-position continuity

Migration `0069` and subsequent successful import reconciliation automatically
link a retained-history position to its newer provider position when provider,
adapter, owner, legal vehicle, reported company, investment date, instrument and
currency uniquely match on both sides. Source export dates describe
observations, not separate investments. Realized positions qualify, and a known
matching investment date allows amounts to change without breaking identity.
Undated legacy pairs still require matching invested and allocation amounts.
Different owners, vehicles, investment dates and ambiguous lots stay separate.
Public-security reconnect requirements remain unchanged.

The deployment backfills existing matches; later ingestion uses the same rule.
The existing continuity receipt records both position and snapshot IDs. Original
snapshots, documents and review decisions remain unchanged. Only the successor
appears in the position inventory; historical successors remain excluded from
current holdings. Reads perform no reconciliation.

### Unified investment details

USD SPV positions use one Investment details editor in Holdings detail and
Investment review. A single explicit Save records up to 20 purchases, canonical
reviewed economic terms and a review of the provider mark. Partial data and
carry-only terms are valid. This optional workflow never gates source
acceptance. The separate shares view shows saved calculations and links to this
editor.

Cash paid, total upfront deductions and net capital invested are exact integer
money per purchase. A received allocation refund is recorded separately from
fees, with its receipt date when known. An unknown date does not prevent
recording an already received refund; the date remains null and is never
inferred from a scheduled payout. Cash paid minus received refunds is the
capital available before upfront deductions; any two capital amounts determine
the third after that refund. Conflicting or negative totals cannot be saved.
Optional fee component rates do not determine or need to add up to the entered
total deductions. When final net capital and deductions are unknown, a one-time
rate with an explicit gross/net basis previews estimated fees and net capital
after the allocation refund. Expected refunds affect this preview only. The
estimate never becomes accepted invested capital, an underlying share count, or
a provider valuation. Entered allocation amounts take precedence over rate
estimates. Nominal SPV units are separate from underlying shares; no conversion
is inferred. Whole-position cash coverage is an explicit decision separate from
remaining-share coverage. Reviewed cash drives return cost basis, regardless of
whether the unchanged imported amount is gross, net or unknown. An already-net
import is never reduced by the fees again.

A received allocation refund preserves original paid-in cash but reduces net
invested capital. Net-invested return removes a refund already included in
provider distributions and never adds an excluded refund to its numerator.
Paid-in DPI and TVPI add excluded refunds once and retain included refunds once.
Unknown inclusion withholds dependent gain, return and multiples. Source binding
must remain valid; a newer receipt timestamp alone does not renew old evidence.
Carry above cash uses cash retained after received allocation refunds.
Allocation-refund capture does not change cash-account balances or automatically
refresh the FI baseline, and does not replace the actual-liquidity and
forecast-reconciliation ledger.

Annual management fees and carry have independently nullable rates and explicit
cash/net/unknown bases. Blank is unknown; zero is an evidenced absence of a fee.
Annual fees are not multiplied by a prepaid term or folded into upfront totals.
Carry applies to positive gains above the chosen capital basis. The provider
mark records source snapshot, source label, optional valuation date and
before-carry/after-carry/unknown classification. Capture date is not valuation
date. Classification only applies to that exact source snapshot and amount. A
carry-only proceeds illustration never replaces the provider mark or charges an
after-carry mark again. The legacy remaining-value illustration does not model
earlier distributions. Neither method establishes taxes or unrecorded exit
expenses. Unknown inputs prevent dependent net estimates.

### Distribution-aware carry

An explicit `capital_return_first_v1` review adds received cash or securities to
the supported cumulative carry calculation. Each event records a stable ID,
actual received date, nullable historical investor-attributed value after
advisor carry, and its evidence. In-kind security and quantity metadata may be
unknown. An accepted historical value never follows today's stock price.
Securities retained inside an SPV are not an investor distribution.

The review declares whether history is complete since inception through its
recorded date and whether total carry already charged is known. Complete empty
history requires explicitly zero previous carry. Omission remains unreviewed;
incomplete history and unknown event values can be saved. A review supports at
most 100 events and 64 KiB of serialized UTF-8 JSON.

For the supported single-rate rule, reconstruct historical gross distributions
as historical investor values plus known prior carry. Apply the rate to positive
cumulative value above the accepted capital basis, round total carry once in
integer minor units, then subtract carry previously charged once. Never invent a
clawback credit. Withhold an estimate whose incremental carry exceeds the
remaining value. The capital-first basis and net-invested return denominator
retain their distinct fee and refund treatment. Actual distributions do not
reduce accepted net invested capital.

A cumulative remaining-value estimate needs complete history covering its
valuation date and cannot use a value dated before a recorded distribution.
Share-derived remaining values also need remaining-share evidence dated through
the latest in-kind distribution. An approved public-close estimate can roll its
reviewed balance forward using gross shares released in accepted, dated SPV
notices on the same security and split basis. The original quantity and GP mark
remain available. A separate brokerage observation establishes shares received,
which may differ from the gross release when the vehicle withholds shares.
Unknown source carry classification still prevents a net estimate; reported
after-carry values and a known zero rate do not acquire unnecessary history
requirements.

For a position total with payouts, record whether it covers only the remaining
investment, includes earlier distributions or is unknown. This answer belongs to
the selected valuation and its source snapshot. It is independent of both carry
classification and provider inclusion of realized proceeds. A replacement total,
changed source snapshot, GP refresh or material change to distribution history
requires a fresh answer. Editing evidence notes or reconciling provider
inclusion alone preserves the answer. Until the total is confirmed to exclude
payouts, keep the reported figure visible and withhold incremental carry,
combined returns and TVPI. Never infer a remaining value by subtracting payouts.
A share calculation uses its own remaining-share evidence.

Historical-return reconciliation binds the canonical position snapshot and its
reported realized amount, independently of a linked NAV source. The first
version supports all recorded distributions included, all excluded, unknown or
explicitly unsupported mixed inclusion. An included amount is counted once; an
excluded amount is added once. Unknown, mixed or unexplained residual amounts
withhold dependent performance. Allocation refunds are reconciled separately.
DPI can use supported historical distributions through their reviewed coverage
date when a remaining value cannot support TVPI or return. Historical events
never add their value again to current portfolio wealth or create brokerage
holdings or cash-account entries.

### Stock awaiting delivery

A reviewed net stock release can carry a dated market estimate, separately from
the original payout, cost and gross SPV share debit. A reviewer confirms that
the remaining investment excludes those shares. Linking a broker saves the
accepted account, security position, snapshot and quantity. A legacy release
keeps its old treatment until reviewed. A same-company direct manual estimate
with no capital or distributions can move to history in the same batch when its
selected amount and date match the pending estimate. A changed identity,
receipt, snapshot or balance blocks that conversion.

Tokenfolio exit percentages, dates, prices and estimated remaining units are
evidence. Keep them separate from reviewed releases and broker receipts. Missing
or unsupported details stay unknown. Provider updates never infer net shares
from percentages, investor proceeds from gains, or delivery from a completed
exit.

During admitted brokerage history ingestion, `broker-stock-receipt-v1` may
append one receipt for a unique pending lot. Require a fresh, exact inbound
stock transfer, complete account coverage since review and an equal positive
change in accepted units at the linked destination. Check current evidence,
heads and first revision in the transaction. A partial receipt advances the
baseline. Replays, corrections and ambiguous activity cannot confirm arrival.
The decision reserves 20 write units inside the existing capture budget. When
evidence or budget is insufficient, leave delivery for review. The read
projection excludes potential overlap without writing a decision.

The authenticated `POST /api/investment-positions/:positionId/distributions`
owns this partition. It checks the expected snapshot and receipt, then appends a
receipt preserving investment, fees, remaining shares, valuation and their
original evidence bindings. Corrections and removals preserve earlier receipts
in the existing history. A stale retry has no second financial effect. Purchase
saves preserve an omitted distribution partition and reject a conflicting copy;
valuation saves and automatic quote refresh preserve it.

Migration `0089` protects the new partition and preserves unchanged accepted
evidence without renewing its eligibility. Unchanged distribution partitions
skip event validation during quote refresh. Reads use existing receipt heads,
with no additional GET queries, reconciliation, provider calls or writes. The
120-position D1 holdouts cover populated bounded reviews, tied history,
unrelated households, changed distribution saves and automatic quote refresh.

Executed evidence, historical deal snapshots, source dates and disagreement
notes are retained as provenance. Paste GP notice extracts only explicit bounded
facts and keeps the source text. It prefills blank reviewed rates only when
explicit and unopposed by provider observations; it never fabricates a rate or
basis. Source observations stay read-only. An explicit choice can adopt a notice
rate into the one canonical reviewed record. PDF extraction remains separate.

Legacy receipts and fee reviews remain immutable. Opening an old receipt can
prefill missing exact cash from current, fully funded legacy economics, but the
new draft needs review and Save. Migration `0079` binds the unified receipt to
the current legacy fee review and prevents parallel fee writers or a downgrade
to a legacy receipt. Automatic reviews retain the unified manual terms; a later
source snapshot requires fresh review. No import or historical review is
rewritten.

Each purchase can retain a share class, integer micro-unit share price, entry
reference price, gross cash, net share capital, one-time fee and its gross/net
basis, source reference, and remaining attributable shares with their date.
Calculated original shares require explicit confirmation that there have been no
sales, splits or conversions. A dated price and source for the identical share
class must cover every purchase for a matching-share estimate. An explicit proxy
decision can instead retain a class mismatch or unknown price date as described
below. The reviewer must also confirm that the purchases cover the entire
remaining position. A mismatch or incomplete evidence leaves the existing
valuation fallback intact. A new source snapshot retains purchase history but
requires a fresh review before using its share estimate. Reported or manually
accepted marks retain precedence; the share estimate is shown separately, before
carry and remaining expenses.

Accepted purchase records are append-only and atomically advance an indexed
current head. The POST checks household ownership, position, snapshot and prior
review in the write transaction. Stale submissions fail without overwriting
newer work. GETs join current heads and perform no writes or source reads.
Migrations `0070` and `0079` must precede the API and web release. The
120-position holdout covers empty heads, repeated reviews and
unrelated-household lookups, with fixed three-round-trip position reads and
two-round-trip purchase writes. Saving sends one POST per explicit confirmation,
with the action disabled while saving. It adds no polling, automatic retry or
idle request; the existing holdings reload follows success. It counts actual D1
rows and index writes. Historical fee reviews remain available as evidence.
Current summaries use the same saved cash and terms; reported return keeps the
mark's reviewed carry status separate from estimated proceeds.

### Public issuer grouping recommendations

Opening **Holdings → Group with company** shows one focused issuer review. Keel
proposes a unique match from accepted company names or aliases, ignoring
recognized share-class labels and legal suffixes. A ticker or partial name alone
is insufficient. If saved names do not identify a match, one bounded public
issuer search uses Wikidata when no optional Brave credential is configured.
Wikidata candidates require exact normalized matches for both the public issuer
and an accepted company name/alias on the same entity, using structured labels
and matched aliases rather than description text. The proposal links to that
record and explicitly identifies Wikidata as its evidence; it never accepts the
identity automatically. Brave results require issuer identity evidence on an
accepted official company domain, or an explicit alias statement in a regulatory
source. Conflicting matches remain unresolved. The recommendation shows its
reason and source. **Approve grouping** records the human decision; **Change
company** opens the manual correction form.

An authenticated POST atomically admits one lookup per security,
company-identity revision, current link, lookup version/availability and UTC
day. Reopening reuses that result, including empty and failed results; there is
no idle polling or automatic retry. One lookup requests at most five results,
has a ten-second deadline and a 256 KiB response limit, and fetches no candidate
pages. Fetch uses Workers-supported manual redirects and rejects non-success
responses before parsing; redirect destinations are never fetched. Only the
public issuer name is sent to search. An interrupted lookup stays visible as
pending for that daily key; **Check again** reads its completion, and manual
correction remains available. Lookup version and availability are part of the
cache key so fixing a missing provider does not preserve an unavailable result
until tomorrow. Existing observations remain immutable; the household daily
admission cap still applies across versions.

Migration `0073` records the observation and proposed match before acceptance.
Completed evidence is immutable. Approval checks the identity revision, issuer,
current link and one-day evidence age inside the database transaction; repeated
approval converges on the same receipt. GETs project accepted state and never
search. The catalog uses three queries over current mapping heads. The synthetic
120-security holdout covers tied mapping history, unrelated households, empty
results, recommendation reuse and acceptance with real D1 read/write counters.
Grouping preserves each position and its existing valuation method.

### Refreshing GP-reported totals on linked investments

When a reviewed same-investment link supplies the reported value and the
surviving holding selects a GP-reported total, `accepted-gp-total-v1` follows a
changed accepted balance from that linked source. The balance must be live,
reported in USD, created after the valuation receipt, and observed no earlier
than the reviewed total. Missing, historical, cancelled, older and future-dated
reports retain the saved value. Custom estimates, selected share calculations
and independent GP corrections on an unlinked holding keep their existing
selection rules.

Ingestion appends a purchase receipt recording the prior receipt, accepted
source application and snapshot, and reviewed link. It preserves investment
inputs, fees, refunds, distributions, shares and the independently dated GP
share price. The new balance uses its source observation date; it does not
advance the share-price date. An unspecified source carry treatment stays
unknown. Original receipts and price quotes remain immutable. A concurrent
manual edit or link change wins, and native guards reject stale sources and
changes to other investment inputs.

Import replay and the existing authenticated
`POST /api/valuation-proxies/refresh` recover interrupted propagation from D1.
GETs never refresh records. Each batch handles at most 500 eligible holdings in
two round trips; unchanged or empty work uses one round trip and writes nothing.
The real-D1 120-link holdout grows tied source history and unrelated households
within 7,000 rows read and 1,000 rows written, including integrity triggers and
index maintenance. Migration `0093` must precede the API release; it also adds
the followed-price continuation described below. No provider schedule or
additional polling is introduced.

### Reusing per-share valuation evidence

Tokenfolio version 4 captures retain the explicitly labelled entry and marked
share prices at millionth-dollar precision. A missing mark date or share class
stays unknown; retrieval time is not a valuation date. These source observations
are immutable and become selectable only through accepted position snapshots.
The valuation editor finds prices through reviewed company/exposure links within
the household, alongside Portfolio Watch news as company-level context. News and
company valuations never become per-share prices automatically.

For a single fully funded purchase, missing share capital can be prefilled from
current accepted economics. Existing capital and actual remaining-share counts
are preserved. The user confirms unchanged shares and comparable securities,
provides missing price evidence, and saves a purchase review. The server rejects
changed source prices and class mismatches. Estimates remain before carry and
separate from reported values; returns use the position's reviewed net capital,
or a separately identified estimate from complete reviewed fee terms. Received
capital refunds reduce that basis and are excluded from return distributions;
unknown inclusion keeps return pending. Source investment amounts with an
unknown gross/net basis never become net capital automatically.

### Legacy one-time proxy share estimates

A reviewer can choose **Use as proxy estimate** on imported per-share evidence
when it is the closest available price. The purchase review records the source
revision, captured timestamp, source share class (or unknown), actual mark date
(or unknown), a required rationale, and the explicit proxy decision. Capture
time never substitutes for a mark date. Proxy use does not assert matching
securities. Original-share and whole-position coverage confirmations still
apply. The price, reported date, known source class, capture time and latest
source revision are checked on acceptance; the transaction rejects obsolete
source evidence.

Proxy estimates are labeled separately in Holdings and valuation details, before
carry and remaining expenses. Their assumptions remain expandable after saving.
An unknown price date stays unknown throughout projection. Reported and accepted
manual values retain precedence. Later source evidence does not silently reprice
the proxy; changing it requires another recorded purchase decision. Migration
`0076` must precede the API/web release. Read and write query budgets are
unchanged.

### Linked price proxy method

The valuation editor can explicitly select a persistent source with
`linked-price-proxy-v1`. Migration `0086` projects accepted import prices and
reviewed GP price corrections into an immutable quote ledger keyed by the stable
provider position. A reviewed link resolves a visible holding back to that
source; unrelated company labels never establish comparability. Reported
balance, price, quantity and observation dates remain independent. A price
correction never updates or re-dates the source holding's reported dollar
balance.

The user's source selection authorizes subsequent deterministic calculations,
not changes to accepted cash, refunds, fees, carry or investment identity. Each
calculation appends a purchase receipt with the quote and quantity receipt IDs,
policy, normalized quantity and integer minor-unit value. It preserves manual
valuation records but the selected proxy controls the current value until a new
recorded selection supersedes it. The reviewed quantity and investment terms
remain applicable across balance observations until superseded; a new quote does
not require the same quantity to be entered with a later date.

Documented estimated shares retain their status, derivation, evidence, effective
date and split basis. A confirmed replacement supersedes that lot instead of
adding another allocation. Different share classes require an explicit
indicative-proxy decision and remain separately classified. Quantity and quote
bases use ratios to the same original issuer basis. Normalize their ratio with
integer arithmetic once, then round the final currency amount; never rescale
reported dollar balances or persist a second split-adjusted allocation.

The existing scheduled Tokenfolio capture includes per-share prices and any
explicit mark date, share class and split basis supplied by the portal. Unknown
metadata remains unknown, including when an email or reviewed correction has a
known date that the portal does not supply. There is no automatic email reader.
Accepted imports and reviewed price corrections invoke bounded write-side
recalculation. Newer dated quotes advance the source; a same-date reviewed
correction may supersede it. Migration `0093` also projects later accepted
source observations and reviewed GP prices for explicitly followed proxies,
including a changed same-date or undated per-share price. A provider capture
accepted before a newer reviewed correction cannot undo that correction, and
explicitly older or future-dated prices remain ineligible. The original dated
quote stays immutable.

If the later observation omits its date, class or split basis,
`accepted-source-continuation-v1` records the proxy's previously accepted quote
as a metadata anchor. The raw source fields remain unknown; its class and split
basis are reused only as disclosed assumptions. Capture time bounds the
applicability of reviewed quantities but never becomes the mark date. A missing
mark date also remains unavailable to date-dependent carry calculations. Known
new metadata is used directly, including documented split normalization;
incompatible bases and unapproved class changes retain the last valid estimate
and expose a stale source with observation and successful sync times. New source
selections still require the original complete reviewed inputs; the continuation
policy cannot establish a new source or invent share metadata. The user can
correct source metadata through the existing valuation editor; failed source
syncs use the existing Sources recovery controls.

Migration `0097` maintains the selected price pointer and source-owned metadata
heads for the latest eligible share class and split basis, including undated
accepted corrections. Each field binds its own immutable quote. Refresh recovers
a correction even if propagation failed or the proxy was temporarily deselected,
and repairs metadata dependencies when the price quote itself is unchanged.
Pending repair is disclosed as stale. Only previously accepted followed
relationships can reuse these assumptions; a new source still needs the original
complete reviewed inputs.

The populated OLD-schema upgrade includes 120 main and 120 unrelated sources
with growing quote histories. Its 12/24-history holdouts measured 55,716/87,396
reads and 486 writes, preserving all old table data and verifying the exact
index replacement. The synthetic source capture with known metadata measured
13,668 reads and 7,924 writes within the existing 60,000/8,000 capture envelope.
Backfill preserves the recorded dated/current source heads. For tied historical
acceptance timestamps, it does not invent the order of other quotes: metadata
not retained by those heads may require a fresh source review. Runtime future or
historical prices cannot replace eligible metadata. Source corrections reuse the
GP valuation editor and bounded refresh; they preserve reported totals, original
quantities and unknown mark dates. The quote-to-quantity basis ratio applies
once, including quantities already recorded on the post-split basis. A covering
source-version index keeps refresh inside its existing read budget;
source-capture measurements include index maintenance and metadata-head writes
inside the existing admission envelope.

A failed propagation can be retried by replaying the accepted import or the
authenticated `POST /api/valuation-proxies/refresh` maintenance operation.
Compare-and-swap guards preserve concurrent user edits and reject changed
quotes. GETs only read projections. Relationships are capped at 500 per
household; the 120-position real-D1 holdout grows tied observation history and
an unrelated household and enforces two round trips, at most 6,000 rows read and
1,000 rows written, including integrity triggers and index maintenance. A no-op
uses one round trip and writes nothing. This method does not alter provider
schedules or acceptance boundaries.

## Investment history and reported lots

`investment-history-v1` is a recorded deterministic evidence-admission policy
following an already accepted, certified holdings sync. It does not accept a new
holding, alter quantity/basis/cash, or change the planning baseline. Captures,
account contexts, lot observations and transaction revisions are append-only;
current heads are disposable projections. Account/position associations use the
existing protected identities and accepted import receipt, never ticker
matching.

The transaction key combines the protected account identity with the provider
transaction ID. A changed normalized fact creates a predecessor-linked revision;
an unchanged repeat only advances its last-seen projection. Missing IDs in a
later complete in-window report get an unconfirmed-presence disclosure on reads,
not an inferred cancellation. A failed request preserves the prior successful
coverage and its evidence ID, so failure cannot create false disappearance.

Lots retain nullable acquisition dates, provider IDs, quantity, price and basis.
A missing provider lot ID has only a capture-local identity. Price and adjusted
basis are independent; unknown basis is not inferred from price. Quantities use
integer millionths, with original precision and rounding disclosed. The retained
private provider evidence preserves additional precision. USD totals use integer
cents; per-unit prices use integer millionths of USD. Unsupported currencies and
malformed or changing page/security scopes fail closed for history enrichment
while already accepted holdings remain intact.

The current Plaid adapter does not receive a comparable quantity-effective date.
It records unknown inclusion rather than treating refresh, retrieval or price
dates as execution/settlement evidence. Read endpoints only return stored
projections. Deep-history and retained-payload backfills need an explicit
bounded ingestion operation; they never run while a GET or MCP tool is
answering.

The investment-history-v1 maintenance policy accepts history evidence only for
the current owner, active connection, accepted snapshot and latest successful
history context. A continuation verifies the original holdings and activity
bytes, item, accounts, pages and window. The ordered account mapping must match
its digest. Older pages require exact saved transaction keys and containers for
the prior prefix with at least one confirmed row per account represented in
activity. A private operator can bind a broker CSV to one account or a missing
lot report to one exact accepted position. The operator is responsible for
verifying the file's origin and selectors. Only activity before the reported
window is eligible. Days with retained provider activity block overlap. Imported
events remain account-only. Corrections to an existing CSV ID require review
outside this importer. A lot report must cover the entire positive position
quantity exactly and cannot replace a reported or invalid lot set. Neither path
revises accepted holdings, assigns basis by inference, updates the provider
clock or changes a planning choice. The new immutable capture records evidence
digests, source, parent and processing time. See
[operator imports](../product/investment-history.md#private-operator-imports).

The NetBenefits supplement records the private export, operator-verified
statement controls and deterministic `proportional_fee_sales_v1` decision. It
requires a Fidelity retirement account, an exact accepted USD position and
snapshot with missing basis and missing lots, and matching ticker, shares,
dates, activity count and aggregate cost. The reported total can fill the owner
API basis for that snapshot. Individual lot estimates have their own provenance
and do not establish broker coverage or eligibility for sale previews. An
unchanged snapshot may retain the direct statement. A different snapshot cannot
inherit reported cost. Broker lot evidence supersedes estimates.

The admitted Plaid sync records a `single_fund_plan_v1` decision for an accepted
Fidelity retirement position without broker basis or lots. It follows the
preceding account head to the original statement on the same protected
connection, account and position. The first complete replay must reproduce the
statement dates, counts, totals and every estimated lot. The account must have
one noncash investment. The ticker is a consistency check only. Identified
predecessor activity through the opening exchange is excluded. Any other
identified activity, unsupported cash movement, duplicate, correction, missing
in-window event or share discrepancy withholds the refresh for review.

Keel replays subsequent contributions, reinvested dividends and paired fee
dispositions from the dated opening on each complete report. A same-day cash
entry can offset a fee only after the opening statement confirms this pairing
convention. A partial or failed report cannot extend the estimate. On the exact
original snapshot, the dated statement remains available with a refresh warning.
The capture stores the original evidence key and checked transaction
fingerprints for recovery and rolling-window comparison. The batch checks the
same parent, accepted snapshot and household source version before commit. A
newer verified statement can replace a refreshed opening. Activity stays at
account scope. A successful reconstruction can supply an estimated investment
basis on the reconciled snapshot. It cannot supply reported cost on a new
snapshot or change sale eligibility, cash, planning or a manual decision.

Only the leased AngelList export can attach setup costs. Validate the unique
export key, row, date and investment amount before recording a policy decision
on an accepted position. Keep the deduction separate from reported funding. Only
a matching review without conflicting terms or manual economics can use the
amount as an estimate. Skip ambiguous or missing detail. Re-evaluate a retained
setup cost on subsequent imports against date and funding.

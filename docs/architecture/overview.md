# Architecture overview

Keel's first deployment is a private, single-user alpha, but every canonical
record is household-scoped so the authorization boundary is explicit from day
one.

The diagram below describes the shipped architecture. The released model for
connecting multiple investment institutions, keeping same-security holdings
separate by account, and keeping same-company SPV interests legally distinct is
[ADR 005: Multi-source holdings identity](./adr-005-multi-source-holdings-identity.md).
Its additive connection, container, coverage, and exposure persistence contract,
provider-neutral ingestion path, canonical position/exposure reads, and
multi-institution Holdings operations shipped in M9 through PR #82 and exact-SHA
workflow `31960175926`. Because every environment is synthetic and disposable,
Keel retains no holdings backfill, dual-read, or transitional association layer.
Additional-institution authorization remains fail-closed until private coverage
and pricing approval; Robinhood and AngelList remain the operated holding
sources. The deterministic comparison between saved plans and reviewed actuals
is defined by
[ADR 006: Plan versus actual monitoring](./adr-006-plan-actual-monitoring.md)
and shipped in M10 through PR #84, release merge `a5d7890`, and exact-SHA
workflow `31963952670`.

```mermaid
flowchart LR
  Browser["React private-alpha UI"] -->|"Access JWT + validated JSON"| API["Hono Worker"]
  API -->|"household-scoped SQL"| D1["D1 canonical record"]
  API -->|"short-lived read only"| R2["Private R2 documents"]
  Sources["Connectors and uploads"] --> Queue["Queues-compatible ingestion"]
  Plaid["Plaid holdings webhook"] -->|"ES256 + exact-body verification"| API
  API -->|"opaque delivery ID"| Queue
  Cron["Daily 13:00 UTC Worker Cron"] -->|"up to 100 due connection IDs"| Queue
  Queue --> HoldingProposal["Holding import proposal"]
  HoldingProposal --> HoldingReview["Holding review"]
  HoldingReview --> AcceptedHolding["Accepted source facts"]
  API -->|"explicit accounts fetch"| PlaidCash["Plaid cash accounts"]
  PlaidCash --> CashProposal["Dated cash proposal"]
  CashProposal --> CashReview["Cash review"]
  CashReview --> AcceptedCash["Accepted cash facts"]
  API -->|"explicit liabilities fetch"| PlaidLiability["Plaid liabilities"]
  PlaidLiability --> LiabilityProposal["Dated obligation proposal"]
  LiabilityProposal --> LiabilityReview["Obligation review + payment treatment"]
  LiabilityReview --> AcceptedLiability["Accepted obligation baseline"]
  AcceptedLiability --> ObligationImpact["Net liquidity, burn, runway, FI gap view"]
  API -->|"explicit cursor sync"| PlaidTransactions["Plaid Transactions"]
  PlaidTransactions --> RedactedMutations["Redacted mutation revisions"]
  RedactedMutations --> BurnProposal["Three-month burn proposal"]
  AcceptedLiability --> BurnProposal
  BurnProposal --> BurnReview["Category review + plan draft"]
  BurnReview --> PlanEditor
  AcceptedCash --> Monitoring["Plan versus actual projection"]
  AcceptedLiability --> Monitoring
  BurnReview --> Monitoring
  PlanVersion --> Monitoring
  VersionBundle --> Monitoring
  Monitoring --> ActionQueue["Overview decision queue"]
  ActionQueue --> Cooldown["Exact-source review later"]
  Cooldown --> D1
  AcceptedHolding --> BaselineReview["Portfolio baseline review"]
  AcceptedCash --> BaselineReview
  BaselineReview --> VersionBundle["New FI plan, forecast, and goal versions"]
  D1 --> PlanEditor["Runway plan edit and preview"]
  PlanEditor --> PlanVersion["New FI plan and forecast versions"]
  Public["Allowlisted public sources"] --> Observation["Public observation"]
  Observation --> EvidenceProposal["Evidence proposal"]
  EvidenceProposal --> EvidenceReview["Evidence review"]
  EvidenceReview --> Snapshot["New immutable forecast snapshot"]
  AcceptedHolding --> D1
  VersionBundle --> D1
  PlanVersion --> D1
  Snapshot --> D1
```

## Boundaries

- `apps/web` renders validated API output. It has no embedded financial
  fixtures; the Playwright harness exercises locally seeded D1.
- `apps/api` authenticates the Access assertion, adds secure headers, logs only
  redacted request metadata, and invokes household-scoped repositories.
- `packages/database` contains the normalized Drizzle schema, forward D1
  migration, repository, and fabricated seed.
- `packages/domain` owns integer-only financial and projection calculations.
- `packages/evidence` owns evidence validation and one-way review transitions.
- `packages/connectors` defines size-limited documents, queue envelopes, and
  evidence-proposal contracts, including the official-company-web source policy
  and bounded HTML/feed extraction.
- Portfolio Watch stores public observations separately from derived valuation
  estimates. Source reliability describes the observation; model confidence
  describes the inference. D1 holds the automatically discovered source
  registry; Queue jobs contain only internal source IDs. Real public sources are
  exercised by an opt-in runtime acceptance command while all checked-in
  portfolio data remains fabricated.
- The user confirms the initial Portfolio Baseline. Later accepted holdings and
  cash observations refresh it under the
  [source update policy](./source-update-policy.md); unresolved exceptions and
  planning choices still require review. The baseline records the exact reviewed
  source revision, keeps unavailable values unknown, requires overlap checks for
  cross-provider positions and linked cash versus the manual residual, and
  proposes reviewed public-market holdings plus reviewed cash and the residual
  as the FI-eligible replacement. Private paper remains outside current
  liquidity. Confirmation writes the new FI cash plan, forecast, and primary FI
  goal version in one D1 batch.
- Multi-source investment identity uses HMAC-derived connection, container, and
  position keys. Institution and account labels are versioned metadata rather
  than identity. `holding_positions` and their accepted snapshots remain the
  only source of Portfolio Baseline value. Position, exposure, and baseline
  views consume one authoritative accepted-position projection; exposure
  mappings add grouping provenance and integer allocation but never another copy
  of value. Direct ingestion writes connections, containers, coverage, and
  position associations without reconstructing them from labels or older
  records. Any synthetic environment that applied the removed transition
  experiment must be rebuilt from the checked-in migration chain before release.
  Holdings reads those canonical projections, defaults to exact-account
  positions, and exposes grouped exposure drill-down without another value path.
  Add, check, reconnect, pause, and disconnect actions remain scoped to one
  connection. See the
  [multi-source holdings runbook](../deployment/multi-source-holdings.md).
- Cash-account linking requests only Plaid Auth and eligible US depository
  subtypes. The initial cached account response and every explicit live balance
  check become proposals. D1 retains HMAC-derived account keys and normalized
  integer facts; the raw response and encrypted access token stay in private R2.
  Applying a proposal cannot change the FI plan, and missing or unsupported
  accounts cannot be silently accepted as zero.
- Liability linking requests only Plaid Liabilities and supported US debt
  subtypes. Each response or manual entry becomes a proposal. Review classifies
  revolving versus scheduled debt and chooses whether the next payment reserves
  liquidity, adds household burn, or is already represented in the plan.
  Outstanding principal remains debt context rather than an immediate cash
  subtraction; unknown, stale, missing, unsupported, and overdue states remain
  explicit. The derived obligation view does not mutate the accepted plan,
  Portfolio Baseline, goal, or forecast.
- Observed cash flow reuses reviewed Plaid cash Items only after explicit
  deployment-price confirmation. User-triggered `/transactions/sync` calls
  retain HMAC keys, dates, integer amounts, pending state, and primary category
  in D1 while discarding raw pages, descriptions, counterparties, and provider
  IDs. Three complete months and full reviewed-institution coverage are required
  before aggregate categories can propose a runway-plan draft. Pending,
  unsupported, and unreviewed-account activity remains excluded and visible. The
  accepted plan changes only through the existing explicit save path.
- Plan-versus-actual monitoring reads the current saved runway plan, latest
  accepted Portfolio Baseline cash, accepted cash accounts and obligations, and
  latest reviewed burn. A deterministic projection emits at most one item for
  each of cash, debt, burn, and runway after review, overdue, and freshness
  priority. It never changes a plan or accepted fact. Seven-day review-later
  decisions are household-scoped, append-only, and valid only for the exact
  source revision. There is no monitoring schedule or external notification
  channel. See the
  [monitoring runbook](../deployment/plan-actual-monitoring.md).
- [Long-term Runway](../product/runway.md) is a separate scenario workspace. A
  projection-only D1 batch reads accepted baseline items, current eligibility,
  the latest spending plan, reviewed liabilities and a page of saved headers.
  Brokerage inventories add two set-based queries for the connected source
  families and their reviewed company links. The projection uses the visible
  family member and withholds ambiguous private distribution totals. No sync or
  provider lookup runs on this path. The API Worker validates assumptions and
  computes the versioned ledger and inverse solutions outside the UI thread. No
  scheduled producer is required. Each explicit owner save appends a
  household-scoped immutable snapshot to `runway_scenarios` with its source
  digest, dated values, rules, assumptions, seed and engine version. An
  identical retry reads back the same row. Reusing an ID with different contents
  or submitting a stale source revision fails. A replay uses the frozen inputs.
  Keep version-specific replay support when changing engines. The first version
  caps inventories at 500 positions and 100 cash accounts, uses 30 saved headers
  per page, and supports 600 months and 120 distributions. Missing coverage is
  reported. The API rejects oversize snapshots and unsafe amounts.
- The Scenarios runway editor changes only household burn, business burn, and
  the protected cash floor. FI-eligible liquid remains owned by reviewed
  Holdings and the FI target remains owned by Goals. Saving appends a cash-flow
  plan and attributed forecast snapshot while preserving the accepted forecast
  artifacts; it does not create a goal version.
- Plaid's dedicated webhook hostname exposes exactly one POST route. The web
  Worker forwards it through the private API service binding; the API verifies
  the signed raw body and queues only an opaque internal delivery ID. Processing
  stages a holding proposal for the exact investment connection and stops at the
  same review boundary as a manual investment check.
- Holdings starts a deferred due check after its projection renders. A daily
  13:00 UTC API Worker Cron Trigger queues at most 100 due connections as a
  backstop. Both routes atomically claim the same 24-hour connection cooldown,
  use the standard cached holdings read, and stop at the same review boundary.
- A separate portfolio-agent hostname exposes only exact queue, lease,
  completion, and failure routes. One-time user authorization stores a
  target-scoped token in macOS Keychain or a mode-`0600` Linux user file and
  only its SHA-256 digest in D1. Agent uploads create pending imports and never
  cross the review boundary.

## Value semantics

The model intentionally avoids a single overloaded “value” column:

| Concept                   | Meaning                                    | Decision use      |
| ------------------------- | ------------------------------------------ | ----------------- |
| Administrator NAV         | Current administrator-reported value       | Reconciliation    |
| External mark             | Latest observed external economic mark     | Evidence input    |
| FI underwriting           | Conservative policy value                  | FI planning       |
| Reviewed cash balance     | Accepted dated USD available/current value | Baseline input    |
| Reviewed obligation       | Accepted dated debt and payment treatment  | Obligation view   |
| FI-eligible baseline      | Public holdings + cash + manual residual   | FI plan input     |
| Thesis-weighted value     | Conditional probability-weighted economics | Scenario analysis |
| Timing-adjusted liquidity | Value discounted for timing/probability    | Forecasting       |
| Actual liquidity          | Distributed cash that actually occurred    | Reconciliation    |

All currency is represented as integer minor units. Probabilities are integer
parts per million. Quantity fields use explicit integer scales.

## Immutability and audit

Cash-flow plans, forecast snapshots, outputs, company forecasts, liquidity
curves, portfolio baseline records and items, cash-account review decisions,
liability proposal rows and review decisions, cash-flow activation events,
aggregate burn proposals and reviews, other review decisions, and
actual-liquidity events are guarded by D1 triggers against rewriting. Monitoring
cooldowns are also append-only and cannot rewrite the plan or reviewed actuals.
Investment connections and containers use immutable identities plus versioned
metadata; accepted position ownership, coverage, exposure identities, and
mapping versions are also append-only. Accepted marks and accepted evidence
cannot be deleted. Redacted transaction revisions are append-only until the
24-month retention boundary or explicit disconnect deletes them. A new provider
observation, forecast, Portfolio Baseline, or runway-plan save changes the
accepted record by appending a new version.

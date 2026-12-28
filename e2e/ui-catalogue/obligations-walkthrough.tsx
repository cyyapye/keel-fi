import { useState } from "react";
import { Button, DropdownNavigation } from "@keel/ui";
import {
  createLiabilityImpact,
  type AcceptedLiability,
  type LiabilityProposal,
  type LiabilitiesState,
  type LiabilityApplyInput,
  type LiabilityReviewReceipt,
} from "../../packages/domain/src/index";
import {
  ObligationReview,
  type Comparison,
} from "../../apps/web/src/ObligationReview";
import { CaptureControls } from "./capture-controls";

const examples = [
  { value: "card", label: "Card payment" },
  { value: "batch", label: "Multiple accounts" },
  { value: "missing", label: "Unknown payment" },
  { value: "empty", label: "Nothing pending" },
  { value: "failure", label: "Failed save" },
  { value: "update", label: "New statement" },
  { value: "receipt", label: "Saved review" },
];
const planning = {
  currentFiEligibleLiquidMinor: 182_500_000,
  protectedCashFloorMinor: 10_300_000,
  householdBurnMonthlyMinor: 2_850_000,
  businessBurnMonthlyMinor: 1_250_000,
  fiTargetMinor: 325_000_000,
};

const time = "2026-11-15T16:00:00.000Z";
const card: AcceptedLiability = {
  id: "demo-card",
  accountLabel: "Everyday card",
  institutionLabel: "Northstar Demo Bank",
  source: "plaid",
  connectionId: "demo-bank",
  naturalKeySha256: "1".repeat(64),
  kind: "credit_card",
  classification: "revolving",
  paymentMinor: 12_000,
  balanceMinor: 240_000,
  paymentTreatment: "reserve_from_liquidity",
  nextPaymentDueDate: "2026-12-01",
  interestRatePpm: null,
  isOverdue: false,
  valueState: "reported",
  freshness: "current",
  effectiveDate: "2026-11-15",
  observedAt: time,
  retrievedAt: time,
  acceptedAt: time,
};
const loan: AcceptedLiability = {
  ...card,
  id: "demo-loan",
  accountLabel: "Graduate loan",
  naturalKeySha256: "2".repeat(64),
  kind: "student_loan",
  classification: "scheduled",
  paymentMinor: 45_000,
  balanceMinor: 4_800_000,
  paymentTreatment: "add_to_household_burn",
  nextPaymentDueDate: "2026-12-12",
};
const later = "2026-12-15T16:00:00.000Z";
const update: AcceptedLiability = {
  ...card,
  paymentMinor: 9500,
  balanceMinor: 190_000,
  nextPaymentDueDate: "2027-01-01",
  effectiveDate: "2026-12-15",
  observedAt: later,
  retrievedAt: later,
  acceptedAt: later,
};
const missing: AcceptedLiability = {
  ...loan,
  paymentMinor: null,
  paymentTreatment: "already_in_plan",
  nextPaymentDueDate: null,
};

const first: LiabilityReviewReceipt = {
  proposalId: "first",
  decidedAt: time,
  changeNote: "Reviewed the card payment.",
  rows: [{ ...card, issues: [] }],
};
const firstComparison: Comparison = {
  before: createLiabilityImpact(planning, []),
  after: createLiabilityImpact(planning, [card]),
  prior: [],
  planning,
};

function exampleState(example: string) {
  const reviewed = example === "update" || example === "receipt";
  const entries =
    example === "batch"
      ? [card, loan]
      : example === "update"
        ? [update]
        : example === "missing"
          ? [missing]
          : [card];
  const rows: LiabilityProposal["rows"] = entries.map((fact) => ({
    ...fact,
    issues: [],
    priorBalanceMinor: reviewed ? card.balanceMinor : null,
    priorValueState: reviewed ? "reported" : null,
    action: reviewed ? "update_obligation" : "new_obligation",
  }));
  if (example === "batch")
    rows.push({
      ...rows[0]!,
      id: "unsupported",
      naturalKeySha256: "3".repeat(64),
      accountLabel: "Foreign revolving line",
      balanceMinor: null,
      paymentMinor: null,
      valueState: "unsupported",
      action: "needs_attention",
      issues: ["Only USD obligations are supported."],
    });
  const proposal: LiabilityProposal = {
    id: "statement",
    connectionId: card.connectionId,
    institutionLabel: card.institutionLabel,
    source: "plaid",
    refreshKind: reviewed ? "live" : "initial",
    status: "pending_review",
    observedAt: reviewed ? later : time,
    retrievedAt: reviewed ? later : time,
    rows,
    summary: {
      rowCount: rows.length,
      reportedCount: entries.length,
      needsAttentionCount: rows.length - entries.length,
      notReportedCount: 0,
      totalReportedMinor: Number(
        entries.reduce((sum, f) => sum + BigInt(f.balanceMinor ?? 0), 0n),
      ),
    },
  };
  const state: LiabilitiesState = {
    version: 1,
    configured: true,
    status: "ready",
    connections: [],
    planning,
    errorCode: null,
    acceptedLiabilities: reviewed ? [card] : [],
    recentReviews: reviewed ? [first] : [],
    pendingProposals:
      example === "empty" || example === "receipt" ? [] : [proposal],
    impact: reviewed ? firstComparison.after : firstComparison.before,
  };
  return { entries, proposal, state };
}

export function ObligationsWalkthrough({ stepId }: { stepId: string }) {
  const [example, pick] = useState(
    stepId === "obligations-impact"
      ? "receipt"
      : stepId === "obligations-review"
        ? "batch"
        : "card",
  );
  const [version, reset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState(false);
  const [data, setData] = useState(() => exampleState(example));
  const { state, entries, proposal } = data;
  function restart(value: string) {
    if (busy) return;
    pick(value);
    setData(exampleState(value));
    setFail(value === "failure");
    reset((v) => v + 1);
  }
  async function apply(id: string, input: LiabilityApplyInput) {
    await new Promise((resolve) => window.setTimeout(resolve, 500));
    if (fail) {
      setFail(false);
      throw new Error("Synthetic save failure");
    }
    const choices = new Map(
      input.decisions.map((d) => [d.rowId, d.paymentTreatment]),
    );
    const next = new Map(state.acceptedLiabilities.map((f) => [f.id, f]));
    for (const fact of entries) {
      const paymentTreatment = choices.get(fact.id);
      if (paymentTreatment) next.set(fact.id, { ...fact, paymentTreatment });
    }
    const acceptedLiabilities = [...next.values()];
    const impact = createLiabilityImpact(planning, acceptedLiabilities);
    const review = {
      proposalId: id,
      decidedAt: proposal.retrievedAt,
      changeNote: input.changeNote,
      rows: proposal.rows.map((row) => ({
        ...row,
        paymentTreatment: choices.get(row.id) ?? null,
      })),
    };
    setData({
      ...data,
      state: {
        ...state,
        acceptedLiabilities,
        impact,
        pendingProposals: [],
        recentReviews: [review, ...state.recentReviews],
      },
    });
    const acceptedCount = input.decisions.filter(
      (d) => d.decision === "accepted",
    ).length;
    return {
      proposalId: id,
      acceptedCount,
      excludedCount: proposal.rows.length - acceptedCount,
      planning,
      impact,
    };
  }
  return (
    <>
      <CaptureControls>
        <DropdownNavigation
          label="Obligation example"
          items={examples}
          value={example}
          onNavigate={restart}
        />
        {state.pendingProposals.length > 0 && (
          <Button
            disabled={busy}
            aria-pressed={fail}
            onClick={() => setFail(!fail)}
          >
            Fail next review: {fail ? "on" : "off"}
          </Button>
        )}
        <Button tone="quiet" disabled={busy} onClick={() => restart(example)}>
          Reset
        </Button>
      </CaptureControls>
      {/* @journey-screen obligations-proposal obligations-review obligations-impact | Payment decisions and reviewed statements */}
      <section aria-label="Synthetic application">
        <ObligationReview
          key={version}
          state={state}
          initialComparisons={{ first: firstComparison }}
          busy={busy}
          setBusy={setBusy}
          apply={apply}
          refresh={() => Promise.resolve()}
        />
      </section>
    </>
  );
}

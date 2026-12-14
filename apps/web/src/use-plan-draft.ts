import type { CashFlowPlanSuggestion, PlanInputState } from "@keel/domain";
import { useState } from "react";

export type PlanInputDraft = {
  householdBurnMonthly: string;
  businessBurnMonthly: string;
  protectedCashFloor: string;
};

export function moneyInputValue(minorUnits: number): string {
  const amount = BigInt(minorUnits);
  const dollars = amount / 100n;
  const cents = amount % 100n;
  return cents === 0n
    ? dollars.toLocaleString("en-US")
    : `${dollars.toLocaleString("en-US")}.${cents.toString().padStart(2, "0")}`;
}

// Spending review and Plan inputs share one draft and one pending save.
export function usePlanDraft() {
  const [plan, setPlan] = useState<PlanInputState | null>(null);
  const [draft, setDraft] = useState<PlanInputDraft | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [changeNote, setChangeNote] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<
    "idle" | "saving" | "saved" | "error" | "conflict"
  >("idle");
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [cashFlowProposalId, setCashFlowProposalId] = useState<string | null>(
    null,
  );
  const [cashFlowRevision, setCashFlowRevision] = useState(0);
  const [lastLoadedProposalId, setLastLoadedProposalId] = useState<string>();
  const locked = saveState === "saving" || saveState === "conflict" || !plan;

  function loadSuggestion(suggestion: CashFlowPlanSuggestion) {
    if (locked || !plan) return;
    setDraft({
      householdBurnMonthly: moneyInputValue(
        suggestion.householdBurnMonthlyMinor,
      ),
      businessBurnMonthly: moneyInputValue(suggestion.businessBurnMonthlyMinor),
      protectedCashFloor: moneyInputValue(plan.values.protectedCashFloorMinor),
    });
    setChangeNote(suggestion.changeNote);
    setCashFlowProposalId(suggestion.proposalId);
    setLastLoadedProposalId(suggestion.proposalId);
    setSaveState("idle");
    setSaveMessage(null);
  }

  return {
    plan,
    setPlan,
    draft,
    setDraft,
    changeNote,
    setChangeNote,
    saveState,
    setSaveState,
    saveMessage,
    setSaveMessage,
    cashFlowProposalId,
    setCashFlowProposalId,
    reviewing,
    setReviewing,
    locked,
    loadSuggestion,
    lastLoadedProposalId,
    setLastLoadedProposalId,
    reloadKey,
    setReloadKey,
    cashFlowRevision,
    setCashFlowRevision,
  };
}

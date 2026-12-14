import { ScenariosHeader } from "../../apps/web/src/ScenariosHeader";
import { JourneyHeader } from "./journey-header";
import { monitoringScope } from "./journey-scope";
import { CaptureControls } from "./capture-controls";
import { ActionGroup, Button, Screen, TextLink } from "@keel/ui";
import { useEffect, useRef, useState } from "react";

import { ObservedCashFlow } from "../../apps/web/src/ObservedCashFlow";
import { PlanActualMonitoring } from "../../apps/web/src/PlanActualMonitoring";
import { PlanInputsEditor } from "../../apps/web/src/PlanInputsEditor";
import type { CashFlowPlanSuggestion } from "../../packages/domain/src/index";
import { createObservedBurnExample } from "./observed-burn-fixture";

export function ObservedBurnWalkthrough() {
  const [example] = useState(createObservedBurnExample);
  const [screen, setScreen] = useState<"august" | "overview" | "november">(
    "august",
  );
  const [suggestion, setSuggestion] = useState<CashFlowPlanSuggestion | null>(
    null,
  );
  const [suggestionVersion, setSuggestionVersion] = useState(0);
  const [saves, setSaves] = useState(0);
  const screenRegion = useRef<HTMLElement>(null);
  useEffect(() => {
    if (screen !== "august") screenRegion.current?.focus();
  }, [screen]);
  const laterOverview = () => {
    example.openLaterObservation();
    setSuggestion(null);
    setScreen("overview");
  };
  const overview = screen === "overview";
  const area = overview ? "Overview" : "Scenarios";
  const comparisonBase = example.comparisonBase();
  const period =
    screen === "august"
      ? "Aug 15, 2026 · May–July spending"
      : "Nov 15, 2026 · August–October spending";
  const context = (
    <p className="catalogue-note">
      {overview && <strong>Overview · </strong>}
      {period}
      {!overview && comparisonBase && (
        <>
          {" "}
          · Compare burn uses version {comparisonBase.source}. Plan inputs show
          the current saved version {comparisonBase.saved}.
        </>
      )}
    </p>
  );
  return (
    <>
      <JourneyHeader
        route="observed-burn"
        scope={overview ? monitoringScope : undefined}
      />
      {overview || example.canOpenLaterObservation() ? (
        <CaptureControls key={screen}>
          {context}
          {!overview && (
            <ActionGroup>
              <Button onClick={laterOverview}>
                {screen === "august"
                  ? "Compare spending in Overview"
                  : "Return to Overview"}
              </Button>
            </ActionGroup>
          )}
          {overview && (
            <TextLink onClick={() => setScreen("november")}>
              Return to Scenarios
            </TextLink>
          )}
        </CaptureControls>
      ) : (
        context
      )}
      <section aria-label={area + " capture"} ref={screenRegion} tabIndex={-1}>
        <Screen>
          {!overview && (
            /* @journey-screen observed-burn | Scenario workspace */ <ScenariosHeader />
          )}
          {overview ? (
            /* @journey-screen observed-burn@overview | Monitor actuals */
            <PlanActualMonitoring
              requests={example.monitoringRequests}
              onNavigate={(route) => {
                if (route === "scenarios") setScreen("november");
              }}
            />
          ) : (
            <>
              {example.hasProposal() && (
                /* @journey-screen observed-burn | Review spending */
                <ObservedCashFlow
                  lastLoadedProposalId={suggestion?.proposalId}
                  requests={example.cashFlowRequests}
                  reloadKey={saves}
                  onPreparePlanDraft={(next) => {
                    setSuggestion(next);
                    setSuggestionVersion((version) => version + 1);
                  }}
                />
              )}
              {/* @journey observed-burn | Edit or save the draft */}
              <PlanInputsEditor
                requests={example.planRequests}
                suggestion={suggestion}
                suggestionVersion={suggestionVersion}
                onSaved={() => {
                  setSuggestion(null);
                  setSaves((count) => count + 1);
                  return Promise.resolve();
                }}
              />
            </>
          )}
        </Screen>
      </section>
    </>
  );
}

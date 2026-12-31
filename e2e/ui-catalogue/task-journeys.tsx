import { RunwayWalkthrough } from "./runway-walkthrough";
import { JourneySteps } from "./journey-steps";
import { BaselineWalkthrough } from "./baseline-walkthrough";
import { ObservedBurnWalkthrough } from "./observed-burn-walkthrough";
import { CashHistoryWalkthrough } from "./cash-history-walkthrough";
import { AppAccessWalkthrough } from "./app-access-walkthrough";
import { SourceUpdatesWalkthrough } from "./source-updates-walkthrough";
import { ObligationsWalkthrough } from "./obligations-walkthrough";
import { WatchEvidenceWalkthrough } from "./watch-evidence-walkthrough";
import { EvidenceWalkthrough } from "./evidence-walkthrough";
import { PlanningWalkthrough } from "./planning-walkthrough";
import { PortfolioWalkthrough } from "./portfolio-walkthrough";
import { EmptyState, RecordItem, Screen, TextLink } from "@keel/ui";
import { evidenceProposalRoute } from "./journey-status";
import { taskJourneys } from "./task-journey-spec";

export function TaskJourney({ stepId }: { stepId: string }) {
  const journey = taskJourneys.find((item) =>
    item.steps.some((step) => step.id === stepId),
  );
  const step = journey?.steps.find((item) => item.id === stepId);
  if (!journey || !step)
    return (
      <EmptyState
        title="Step not found"
        actions={<TextLink href="#journeys">Return to Journeys</TextLink>}
      />
    );
  if (journey.id === "portfolio-changes")
    return (
      <Screen>
        <JourneySteps steps={journey.steps} activeId={step.id} />
        <PortfolioWalkthrough stepId={step.id} />
      </Screen>
    );
  if (journey.id === "runway") return <RunwayWalkthrough stepId={stepId} />;
  if (journey.id === "observed-burn") return <ObservedBurnWalkthrough />;
  if (journey.id === "cash" || journey.id === "baseline") {
    return (
      <Screen>
        {journey.id === "cash" ? (
          <CashHistoryWalkthrough
            key={stepId}
            view={location.hash.split("/")[2]}
            accountId={location.hash.split("/")[3]}
          />
        ) : (
          <BaselineWalkthrough key={stepId} stepId={stepId} />
        )}
      </Screen>
    );
  }
  const proposal = location.hash === "#journeys/" + evidenceProposalRoute;
  if (journey.id === "evidence") {
    return (
      <Screen>
        {proposal ? (
          <>
            <EvidenceWalkthrough />
            <TextLink href="#journeys/evidence-watch">
              Back to Watch capture
            </TextLink>
          </>
        ) : (
          <WatchEvidenceWalkthrough stepId={stepId} />
        )}
      </Screen>
    );
  }
  const sourceValueStep =
    journey.id === "source-updates" && stepId !== "source-updates-entities";
  return (
    <Screen>
      {step.id === "source-updates-entities" && (
        <JourneySteps steps={journey.steps} activeId={step.id} />
      )}
      {sourceValueStep ? (
        <SourceUpdatesWalkthrough stepId={stepId} />
      ) : journey.id === "app-access" ? (
        <AppAccessWalkthrough stepId={stepId} />
      ) : journey.id === "planning" ? (
        <PlanningWalkthrough stepId={stepId} steps={journey.steps} />
      ) : journey.id === "obligations" ? (
        <ObligationsWalkthrough key={stepId} stepId={stepId} />
      ) : (
        /* @journey-screen source-updates-entities | Written route note */
        <RecordItem title={step.title} detail={`Product route: ${step.route}`}>
          <div className="catalogue-fact-values">
            <p>
              {step.action} {step.result}
            </p>
            <p>{step.context}</p>
            <p className="catalogue-note">{step.alternate}</p>
          </div>
        </RecordItem>
      )}
    </Screen>
  );
}

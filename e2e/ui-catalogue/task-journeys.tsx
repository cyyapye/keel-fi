import { BaselineWalkthrough } from "./baseline-walkthrough";
import { ObservedBurnWalkthrough } from "./observed-burn-walkthrough";
import { CashHistoryWalkthrough } from "./cash-history-walkthrough";
import { AppAccessWalkthrough } from "./app-access-walkthrough";
import { SourceUpdatesWalkthrough } from "./source-updates-walkthrough";
import { ObligationsWalkthrough } from "./obligations-walkthrough";
import { WatchEvidenceWalkthrough } from "./watch-evidence-walkthrough";
import { EvidenceWalkthrough } from "./evidence-walkthrough";
import { PlanningWalkthrough } from "./planning-walkthrough";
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
      {!sourceValueStep &&
        journey.id !== "obligations" &&
        journey.id !== "app-access" && (
          <nav
            aria-label="Journey steps"
            className="catalogue-journey-navigation"
          >
            <ol>
              {journey.steps.map((item, i) => (
                <li key={item.id}>
                  <TextLink
                    href={`#journeys/${item.id}`}
                    aria-current={item.id === step.id ? "step" : undefined}
                  >
                    <span
                      className="catalogue-journey-step-number"
                      aria-hidden="true"
                    >
                      {String(i + 1).padStart(2, "0")}
                    </span>
                    <span>{item.title}</span>
                  </TextLink>
                </li>
              ))}
            </ol>
          </nav>
        )}
      {sourceValueStep ? (
        <SourceUpdatesWalkthrough stepId={stepId} />
      ) : journey.id === "app-access" ? (
        <AppAccessWalkthrough stepId={stepId} />
      ) : journey.id === "planning" ? (
        <PlanningWalkthrough stepId={stepId} />
      ) : journey.id === "obligations" ? (
        <ObligationsWalkthrough stepId={stepId} />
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

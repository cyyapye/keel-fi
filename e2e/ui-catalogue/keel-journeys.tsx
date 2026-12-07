import {
  DiscoveryStatement,
  statementPath,
  statementDocumentSuffix,
} from "./discovery-statement";
import { DiscoveryWatch } from "./discovery-watch";
import {
  DiscoveryWatchNotice,
  findDiscoveryWatchNotice,
} from "./discovery-watch-sources";
import { JourneyDiscovery } from "./journey-discovery";
import { OwnershipPosition } from "./ownership-position";
import { CaptureControls } from "./capture-controls";
import { HoldingsTotalJourney } from "./holdings-total-journey";
import { ValuationJourney } from "./closing-price-journey";
import { valuationRoute, ipoExampleParams } from "./valuation-scenarios";
import { TaskJourney } from "./task-journeys";
import { taskJourneys } from "./task-journey-spec";
import { OwnershipChart, OwnershipExposures } from "./ownership-entry";
import { useState } from "react";
import {
  ActionGroup,
  EmptyState,
  Field,
  Screen,
  SectionHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  TextLink,
} from "@keel/ui";
import { steps, type StepId } from "./journey-spec";

const href = (id: StepId) => `#journeys/${id}`;
const alderUrl = (suffix: string) => "#journeys/" + statementPath + suffix;
export function Journeys({ stepId }: { stepId?: string | undefined }) {
  const [scenario, setScenario] = useState("ordinary");
  const step = steps.find((item) => item.id === stepId);
  const valuation = valuationRoute(stepId);
  if (stepId === "watch") {
    const route = location.hash.slice("#journeys/".length);
    const suffix = route.slice(statementPath.length);
    if (route === statementPath || route.startsWith(statementPath + "/")) {
      const notice = findDiscoveryWatchNotice(suffix);
      const review = /^\/review(?:\/(applied|ignored))?$/u.test(suffix);
      if (!suffix || review)
        return (
          <Screen>
            <TextLink href="#journeys">All journeys</TextLink>
            <DiscoveryWatch
              key={route}
              review={review}
              requested={suffix.split("/")[2]}
              url={alderUrl}
            />
          </Screen>
        );
      if (suffix === statementDocumentSuffix) return <DiscoveryStatement />;
      if (notice) return <DiscoveryWatchNotice notice={notice} />;
    }
  }
  if (stepId === "holdings-total")
    return <HoldingsTotalJourney view="holdings" />;
  if (stepId === "holdings-total-position")
    return <HoldingsTotalJourney view="position" />;
  if (stepId === "holdings-total-valuation")
    return <HoldingsTotalJourney view="valuation" />;
  if (valuation)
    return (
      <ValuationJourney
        key={
          valuation.scenario === "closing-price" && ipoExampleParams()
            ? "ipo-example"
            : valuation.scenario
        }
        {...valuation}
      />
    );
  if (
    stepId &&
    taskJourneys.some((journey) =>
      journey.steps.some((item) => item.id === stepId),
    )
  )
    return <TaskJourney stepId={stepId} />;
  if (stepId && !step)
    return (
      <EmptyState
        title="Step not found"

        actions={<TextLink href="#journeys">Return to Journeys</TextLink>}
      />
    );
  if (!step)
    return (
      <Screen>
        <JourneyDiscovery />
      </Screen>
    );
  const index = steps.indexOf(step);
  return (
    <Screen>
      <TextLink href="#journeys">All journeys</TextLink>
      <nav aria-label="Journey steps" className="catalogue-journey-navigation">
        <ol>
          {steps.map((item, i) => (
            <li key={item.id}>
              <TextLink
                href={href(item.id)}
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

      {step.id === "lots" && (
        <CaptureControls key={step.id}>
          <Field label="Scenario">
            <Select
              value={scenario}
              onValueChange={(value) =>
                setScenario(typeof value === "string" ? value : "ordinary")
              }
            >
              <SelectTrigger aria-label="Scenario">
                <SelectValue>
                  {scenario === "missing"
                    ? "No reported lots"
                    : "Reported lots · incomplete timing"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ordinary">
                  Reported lots · incomplete timing
                </SelectItem>
                <SelectItem value="missing">No reported lots</SelectItem>
              </SelectContent>
            </Select>
          </Field>
        </CaptureControls>
      )}
      <section
        className={
          step.id === "portfolio" || step.id === "company"
            ? "catalogue-example catalogue-stack"
            : "catalogue-example"
        }
        aria-label="Synthetic screen preview"
      >
        {step.id === "portfolio" && (
          /* @journey-screen portfolio |  */
          <OwnershipChart />
        )}
        {step.id === "company" && (
          /* @journey-screen company |  */
          <OwnershipExposures key={location.hash} />
        )}
        {(step.id === "position" ||
          step.id === "activity" ||
          step.id === "lots") && (
          <OwnershipPosition
            step={step.id}
            missingLots={scenario === "missing"}
          />
        )}
      </section>
      <div className="catalogue-grid">
        <section>
          <SectionHeader title="Action and result" />
          <p>
            <strong>Trigger:</strong> {step.trigger}
          </p>
          <p>
            <strong>Result:</strong> {step.result}
          </p>
          <p>
            <strong>Context:</strong> {step.context}
          </p>
        </section>
      </div>

      <ActionGroup wrap>
        {index > 0 && (
          <TextLink href={href(steps[index - 1]!.id)}>Previous step</TextLink>
        )}
        {index < steps.length - 1 ? (
          <TextLink href={href(steps[index + 1]!.id)}>Next step</TextLink>
        ) : (
          <TextLink href={href("company")}>Recover company context</TextLink>
        )}
      </ActionGroup>
    </Screen>
  );
}

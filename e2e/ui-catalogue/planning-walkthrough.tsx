import {
  GoalHeroContent,
  RunwayComparison,
} from "../../apps/web/src/GoalProgress";
import { runwayProgressPercent } from "../../apps/web/src/format";
import { ForecastHistoryEntry } from "../../apps/web/src/ForecastHistoryEntry";
import { ScenariosHeader } from "../../apps/web/src/ScenariosHeader";
import { JourneySteps } from "./journey-steps";
import type { TaskStep } from "./task-journey-spec";
import { CaptureControls } from "./capture-controls";
import React, { useState, useEffect, useRef } from "react";
import {
  Panel,
  PageHeader,
  Screen,
  SectionHeader,
  Badge,
  Button,
  Field,
  Input,
  InputGroup,
  Stat,
  StatGroup,
  ActionGroup,
  FormMessage,
  Spinner,
} from "@keel/ui";

const measured = 9;
const medianMinor = 5_000_000;

export function PlanningWalkthrough({
  stepId,
  steps,
}: {
  stepId: string;
  steps: TaskStep[];
}) {
  const [name, N] = useState("Demo reserve goal");
  const [metric, M] = useState("Protected runway");
  const [target, T] = useState("12");
  const parsedTarget =
    target.trim() === ""
      ? null
      : /^\d+$/.test(target.trim()) && Number.isSafeInteger(Number(target))
        ? Number(target)
        : undefined;
  const [note, Q] = useState("");
  const [saved, S] = useState(false);
  const [versions, setVersions] = useState<
    Array<{
      name: string;
      note: string;
      metric: string;
      target: number | null;
    }>
  >([]);
  const receipt = versions[0];
  const version = versions.length + 1;
  const [error, E] = useState("");
  const [fail, F] = useState(false);
  const [busy, B] = useState(false);
  const screen = useRef<HTMLElement>(null);
  useEffect(() => {
    screen.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [stepId]);
  const go = (id: string) => {
    if (!busy) location.hash = `#journeys/${id}`;
  };
  const canSave =
    !busy &&
    !saved &&
    name.trim() !== "" &&
    metric.trim() !== "" &&
    note.trim() !== "" &&
    parsedTarget !== undefined;
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    B(true);
    E("");
    setTimeout(() => {
      B(false);
      if (fail) {
        F(false);
        E("Couldn’t save this goal. Try again.");
      } else {
        S(true);
        setVersions((previous) => [
          { name, note, metric: metric.trim(), target: parsedTarget },
          ...previous,
        ]);
      }
    }, 350);
  };
  return (
    <>
      <JourneySteps steps={steps} activeId={stepId} busy={busy} />
      <div className="planning-polished">
        <CaptureControls key={stepId}>
          <ActionGroup wrap>
            {stepId === "planning-goal" && (
              <Button
                disabled={busy}
                onClick={() => F(!fail)}
                aria-pressed={fail}
              >
                Fail next goal save: {fail ? "on" : "off"}
              </Button>
            )}
            <Button
              disabled={busy}
              tone="quiet"
              onClick={() => {
                N("Demo reserve goal");
                M("Protected runway");
                T("12");
                Q("");
                S(false);
                setVersions([]);
                E("");
                F(false);
                go("planning-overview");
              }}
            >
              Restart walkthrough
            </Button>
          </ActionGroup>
        </CaptureControls>
        <section
          aria-label={steps.find((item) => item.id === stepId)?.title}
          className="planning-screen"
          ref={screen}
          tabIndex={-1}
        >
          {stepId === "planning-overview" ? (
            /* @journey-screen planning-overview |  */
            <>
              <section className="hero">
                <GoalHeroContent
                  eyebrow={"Primary goal · saved plan v" + version}
                  name={receipt?.name || "Demo reserve goal"}
                  description={receipt?.metric || "Protected runway"}
                  onEdit={() => go("planning-goal")}
                >
                  <RunwayComparison
                    inverse
                    current={measured}
                    label={receipt?.metric || "Protected runway"}
                    target={receipt ? receipt.target : 12}
                  />
                </GoalHeroContent>
              </section>
            </>
          ) : stepId === "planning-goal" ? (
            /* @journey-screen planning-goal |  */
            <>
              <PageHeader
                eyebrow="Planning priorities"
                title="Goals"
                actions={<Badge tone="neutral">1 active goal</Badge>}
              />
              <div className="goal-edit-grid">
                <form className="goal-form" onSubmit={save} noValidate>
                  <Panel
                    className="goal-form__panel"
                    eyebrow={
                      saved ? `Version ${version}` : `Editing v${version}`
                    }
                    title={saved ? "Goal details" : "Create a new version"}
                    action={<Badge tone="positive">Primary</Badge>}
                  >
                    <div className="goal-form__fields">
                      <Field
                        label="Goal name"
                        variant="filled"
                        wide
                        error={!name.trim() ? "Enter a goal name." : undefined}
                      >
                        {(props) => (
                          <Input
                            {...props}
                            value={name}
                            required
                            maxLength={120}
                            disabled={busy}
                            onChange={(e) => {
                              N(e.target.value);
                              S(false);
                              E("");
                            }}
                          />
                        )}
                      </Field>
                      <Field
                        label="How success is measured"
                        error={!metric.trim() ? "Name the measure." : undefined}
                        variant="filled"
                        wide
                      >
                        {(props) => (
                          <Input
                            {...props}
                            maxLength={120}
                            value={metric}
                            required
                            disabled={busy}
                            onChange={(e) => {
                              M(e.target.value);
                              S(false);
                              E("");
                            }}
                          />
                        )}
                      </Field>
                      <Field
                        label="Target · optional"
                        variant="filled"
                        wide
                        error={
                          parsedTarget === undefined
                            ? "Enter 0 or more whole months."
                            : undefined
                        }
                      >
                        {(props) => (
                          <InputGroup suffix="months">
                            <Input
                              {...props}
                              inputMode="numeric"
                              value={target}
                              disabled={busy}
                              onChange={(e) => {
                                T(e.target.value);
                                S(false);
                                E("");
                              }}
                            />
                          </InputGroup>
                        )}
                      </Field>
                      <Field
                        label="What changed"
                        error={
                          !note.trim()
                            ? "Required to save this version."
                            : undefined
                        }
                        variant="filled"
                        wide
                      >
                        {(props) => (
                          <Input
                            {...props}
                            value={note}
                            maxLength={500}
                            required
                            disabled={busy}
                            onChange={(e) => {
                              Q(e.target.value);
                              S(false);
                              E("");
                            }}
                          />
                        )}
                      </Field>
                    </div>
                    {saved && (
                      <FormMessage role="status" tone="success">
                        Saved in this walkthrough. Forecast unchanged.
                      </FormMessage>
                    )}
                    {error && (
                      <FormMessage role="alert" tone="error">
                        {error}
                      </FormMessage>
                    )}
                    <ActionGroup
                      className="goal-form__actions"
                      mobileLayout="stack"
                    >
                      <Button type="submit" tone="primary" disabled={!canSave}>
                        {busy ? (
                          <>
                            <Spinner />
                            Saving…
                          </>
                        ) : (
                          "Save new version"
                        )}
                      </Button>
                    </ActionGroup>
                  </Panel>
                </form>
                <Panel
                  className="goal-preview goal-preview--runway"
                  aria-live="polite"
                  eyebrow="Live preview"
                  title={name || "Untitled goal"}
                >
                  <RunwayComparison
                    current={measured}
                    label={metric || "Runway"}
                    target={parsedTarget}
                    note={
                      saved
                        ? ""
                        : "Runway and forecasts stay fixed as you edit the target."
                    }
                  />
                </Panel>
              </div>
            </>
          ) : stepId === "planning-scenario" ? (
            /* @journey-screen planning-scenario |  */
            <Screen>
              <ScenariosHeader />
              <section aria-label="Scenario comparison">
                <SectionHeader title="Base case" />
                <StatGroup className="planning-scenario-metrics">
                  <Stat
                    variant="financial"
                    label="Conditional value"
                    value="$80,000"
                    detail="If the modeled liquidity events occur"
                  />
                  <Stat
                    variant="financial"
                    label="Timing-adjusted liquidity"
                    value="$50,000"
                    detail="Projected future proceeds"
                  />
                </StatGroup>
              </section>
            </Screen>
          ) : (
            /* @journey-screen planning-history | Saved version */
            <Screen>
              <PageHeader eyebrow="Saved decisions" title="Forecast History" />
              <Panel>
                <div className="history-list">
                  {versions.map((entry, index) => (
                    <ForecastHistoryEntry
                      key={version - index}
                      version={version - index}
                      name={entry.name}
                      change={entry.note}
                      p50Minor={medianMinor}
                      priorP50Minor={medianMinor}
                    >
                      <Stat
                        as="div"
                        variant="financial"
                        label={entry.metric}
                        value={`${measured} months`}
                        detail={
                          entry.target === null
                            ? "No target set"
                            : entry.target < measured
                              ? `Above ${entry.target}-month target`
                              : `${runwayProgressPercent(measured, entry.target)}% of ${entry.target}-month target`
                        }
                      />
                    </ForecastHistoryEntry>
                  ))}
                  <ForecastHistoryEntry
                    version={1}
                    name="Demo reserve goal"
                    change="Starting plan"
                    p50Minor={medianMinor}
                    priorP50Minor={null}
                  />
                </div>
              </Panel>
            </Screen>
          )}
        </section>
      </div>
    </>
  );
}

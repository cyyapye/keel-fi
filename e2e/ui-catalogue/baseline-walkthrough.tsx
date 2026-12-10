import { CaptureControls } from "./capture-controls";
import { readPlanningBaseline } from "../../apps/web/src/portfolio-baseline-refresh";
import { useCallback, useEffect, useState } from "react";
import type { PortfolioBaselineState } from "../../packages/domain/src/index";
import {
  ActionGroup,
  Button,
  Field,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  TextLink,
} from "@keel/ui";
import {
  BaselineRefreshStatus,
  PortfolioBaselineExceptions,
} from "../../apps/web/src/PortfolioBaselineReconciliation";
import {
  exampleSource,
  savedExample,
  scenarioCopy,
  restartExample,
  routineExamples,
  reviewExamples,
  type Example,
} from "./baseline-fixture";
import { formatMoney } from "../../apps/web/src/format";

function BaselineExample({ example }: { example: Example }) {
  const [source] = useState(() => exampleSource(example));
  const [state, setState] = useState<PortfolioBaselineState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(
    (signal?: AbortSignal) =>
      readPlanningBaseline(
        {
          load: source.load,
          refresh: source.refresh,
          display: (next) => {
            setState(next);
            setError(null);
          },
        },
        signal,
      ),
    [source],
  );
  const retry = useCallback(
    (signal?: AbortSignal) => {
      void reload(signal).catch((failure: unknown) => {
        if (!signal?.aborted)
          setError(
            failure instanceof Error
              ? failure.message
              : "Planning values could not be refreshed.",
          );
      });
    },
    [reload],
  );
  useEffect(() => {
    const controller = new AbortController();
    retry(controller.signal);
    return () => controller.abort();
  }, [retry]);
  const complete =
    state && !state.automaticUpdateCount && !state.exceptions?.length;
  if (complete) {
    return (
      <section className="baseline-example-outcome" aria-label="Updated plan">
        <h2>{scenarioCopy[example].outcome}</h2>
        <p role="status">
          Your financial independence plan now counts{" "}
          <strong>
            {formatMoney(state.planning.currentFiEligibleLiquidMinor)}
          </strong>{" "}
          in liquid assets toward its{" "}
          {formatMoney(state.planning.fiTargetMinor)} target. No sources need a
          decision in Holdings.
        </p>
      </section>
    );
  }
  return (
    <>
      <p className="baseline-example-story">
        {scenarioCopy[example].description}
      </p>
      {!state || state.automaticUpdateCount ? (
        /* @journey-screen baseline-refresh baseline-exceptions | Refresh and retry */ <BaselineRefreshStatus
          error={error}
          onRetry={() => retry()}
        />
      ) : (
        /* @journey baseline-exceptions | Review an exception */ <PortfolioBaselineExceptions
          state={state}
          onConfirm={source.confirm}
          onUpdated={reload}
        />
      )}
    </>
  );
}

export function BaselineWalkthrough({ stepId }: { stepId: string }) {
  const routine = stepId === "baseline-refresh";
  const examples = routine ? routineExamples : reviewExamples;
  const [example, setExample] = useState<Example>(
    () => savedExample(routine) ?? examples[0],
  );
  const [run, setRun] = useState(0);
  return (
    <>
      <div className="baseline-example-intro">
        <Field label="Example scenario" variant="filled">
          <Select
            value={example}
            onValueChange={(value) => {
              const selected = examples.find((item) => item === value);
              if (selected && selected !== example) {
                restartExample(routine);
                setExample(selected);
              }
            }}
          >
            <SelectTrigger aria-label="Example scenario">
              <SelectValue>{scenarioCopy[example].title}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {examples.map((item) => (
                <SelectItem key={item} value={item}>
                  {scenarioCopy[item].title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <BaselineExample key={example + run} example={example} />
      </div>
      <CaptureControls key={stepId}>
        <TextLink
          href={
            routine
              ? "#journeys/baseline-exceptions"
              : "#journeys/baseline-refresh"
          }
        >
          {routine
            ? "Inspect a source that needs review"
            : "See the routine refresh"}
        </TextLink>

        <ActionGroup>
          <Button
            tone="quiet"
            onClick={() => {
              restartExample(routine);
              setRun((current) => current + 1);
            }}
          >
            Restart example
          </Button>
        </ActionGroup>
        <p className="catalogue-note">
          Decisions stay in this example when you reload. Restart example
          restores its starting values.
        </p>
      </CaptureControls>
    </>
  );
}

import { StalePortfolioBaselineError } from "./portfolio-baseline-refresh";
import { useEffect, useRef, useState } from "react";
import {
  addMinorUnits,
  type PortfolioBaselineConfirmInput,
  type PortfolioBaselineState,
} from "@keel/domain";
import {
  ActionGroup,
  Button,
  Field,
  Input,
  InputGroup,
  Notice,
  RecordGroup,
  RecordRow,
} from "@keel/ui";
import {
  dollarInputToMinorUnits,
  minorUnitsToDollarInput,
  formatDate,
  formatMoney,
} from "./format";

export const PORTFOLIO_BASELINE_CHANGE_PAGE_SIZE = 12;

export function BaselineRefreshStatus({
  error,
  onRetry,
}: {
  error: string | null;
  onRetry: () => void;
}) {
  return error === null ? (
    <p role="status">Updating planning values…</p>
  ) : (
    <section className="portfolio-baseline portfolio-baseline--error">
      <Notice tone="error">{error}</Notice>
      <Button onClick={onRetry} tone="secondary">
        Retry automatic update
      </Button>
    </section>
  );
}

export function PortfolioBaselineExceptions({
  state,
  onConfirm,
  onUpdated,
}: {
  state: PortfolioBaselineState;
  onConfirm: (input: PortfolioBaselineConfirmInput) => Promise<unknown>;
  onUpdated: () => Promise<void>;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(
    PORTFOLIO_BASELINE_CHANGE_PAGE_SIZE,
  );
  const [cashInput, setCashInput] = useState(
    minorUnitsToDollarInput(state.suggestedOtherFiEligibleLiquidMinor),
  );
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const revision = JSON.stringify([
    state.sourceRevision,
    state.baseForecastSnapshotId,
    state.baseForecastSnapshotVersion,
  ]);
  const [reviewRevision, setReviewRevision] = useState(revision);
  if (reviewRevision !== revision) {
    // Clear only the old draft and conflict. Keep the pending Overview
    // readback mounted so it can still report a failure after a saved decision.
    setReviewRevision(revision);
    setSelectedKey(null);
    if (error instanceof StalePortfolioBaselineError) setError(null);
  }
  const stale = error instanceof StalePortfolioBaselineError;
  const reloadAction = (
    <Button tone="primary" onClick={() => window.location.reload()}>
      Reload latest values
    </Button>
  );
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (selectedKey !== null) headingRef.current?.focus();
  }, [selectedKey]);
  const exceptions = state.exceptions ?? [];
  const selected = exceptions.find((item) => item.key === selectedKey);
  const explanations = {
    removed:
      "This source is missing from the current planning data. Removing it changes only your plan and does not record a sale.",
    unavailable:
      "The latest source has no usable value. Your plan keeps its previous treatment until you decide otherwise.",
    cash_overlap:
      "Your plan already counts the cash you entered manually. Reduce “Cash held elsewhere” by the amount of this account’s balance you already counted there.",
    overlap:
      "This new source appeared alongside a missing source in the same account or ownership scope. Review the missing source first if this is its replacement, or include it as a separate source.",
  };
  const reasonLabels = {
    removed: "Missing from current planning data",
    unavailable: "Value unavailable",
    cash_overlap: "May already be counted as cash held elsewhere",
    overlap: "Possible holding overlap",
  };
  const otherCash =
    selected?.reason === "cash_overlap"
      ? dollarInputToMinorUnits(cashInput)
      : state.suggestedOtherFiEligibleLiquidMinor;
  const proposedLiquid =
    selected === undefined || otherCash === null
      ? null
      : addMinorUnits(
          state.planning.currentFiEligibleLiquidMinor,
          selected.fiEligibleChangeMinor,
          otherCash,
          -state.suggestedOtherFiEligibleLiquidMinor,
        );
  const apply = async () => {
    if (
      stale ||
      selected === undefined ||
      otherCash === null ||
      state.sourceRevision === null ||
      state.baseForecastSnapshotId === null ||
      state.baseForecastSnapshotVersion === null
    )
      return;
    setWorking(true);
    setError(null);
    try {
      await onConfirm({
        sourceRevision: state.sourceRevision,
        baseForecastSnapshotId: state.baseForecastSnapshotId,
        baseForecastSnapshotVersion: state.baseForecastSnapshotVersion,
        otherFiEligibleLiquidMinor: otherCash,
        duplicateReviewConfirmed: selected.reason === "overlap",
        cashOverlapReviewConfirmed: true,
        reviewedExceptionKeys: [selected.key],
        changeNote:
          `${reasonLabels[selected.reason]}: reviewed ${selected.name}.`.slice(
            0,
            500,
          ),
      });
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure
          : new Error("The decision could not be saved. Try again."),
      );
      setWorking(false);
      return;
    }
    setSelectedKey(null);
    try {
      await onUpdated();
    } catch {
      setError(
        new Error(
          "Your decision was saved, but the plan could not be reloaded. Refresh to see it.",
        ),
      );
    } finally {
      setWorking(false);
    }
  };
  return (
    <section
      className="portfolio-baseline-review baseline-decision"
      aria-labelledby="baseline-exceptions-title"
    >
      <header className="portfolio-baseline-review__heading">
        <p className="eyebrow">Financial independence plan</p>
        <h2 id="baseline-exceptions-title" ref={headingRef} tabIndex={-1}>
          {selected === undefined
            ? `${exceptions.length} ${exceptions.length === 1 ? "source needs" : "sources need"} your decision`
            : selected.name}
        </h2>
        <p className="baseline-decision__context">
          {selected ? (
            selected.context
          ) : (
            <>
              Your plan counts{" "}
              <strong>
                {formatMoney(state.planning.currentFiEligibleLiquidMinor)}
              </strong>{" "}
              in liquid assets toward your financial independence target of{" "}
              <strong>{formatMoney(state.planning.fiTargetMinor)}</strong>.
            </>
          )}
        </p>
        {selected && (
          <p className="baseline-decision__explanation">
            {explanations[selected.reason]}
          </p>
        )}
      </header>
      {!selected && error && (
        <>
          <Notice tone="error">{error.message}</Notice>
          {stale && <ActionGroup>{reloadAction}</ActionGroup>}
        </>
      )}
      {selected === undefined ? (
        <div>
          <RecordGroup aria-label="Sources to review">
            {exceptions.slice(0, visibleCount).map((item) => (
              <RecordRow
                key={item.key}
                title={item.name}
                detail={reasonLabels[item.reason]}
                metadata={item.context}
                action={
                  <Button
                    tone="secondary"
                    disabled={stale || working}
                    aria-label={`Review ${item.name}`}
                    onClick={() => {
                      setSelectedKey(item.key);
                      setCashInput(
                        minorUnitsToDollarInput(
                          state.suggestedOtherFiEligibleLiquidMinor,
                        ),
                      );
                      setError(null);
                    }}
                  >
                    Review
                  </Button>
                }
              />
            ))}
          </RecordGroup>
          {visibleCount < exceptions.length && (
            <Button
              tone="quiet"
              onClick={() =>
                setVisibleCount(
                  (count) => count + PORTFOLIO_BASELINE_CHANGE_PAGE_SIZE,
                )
              }
            >
              Show more
            </Button>
          )}
        </div>
      ) : (
        <>
          <div className="baseline-decision__facts">
            <div className="baseline-decision__fact">
              <span>Previous source value</span>
              <strong>
                {selected.previousValueMinor === null
                  ? "None"
                  : formatMoney(selected.previousValueMinor)}
              </strong>
            </div>
            {selected.previousObservedAt !== null && (
              <p>
                Previous value as of {formatDate(selected.previousObservedAt)}
              </p>
            )}
            <div className="baseline-decision__fact">
              <span>Latest source value</span>
              <strong>
                {selected.proposedValueMinor === null
                  ? "Unavailable"
                  : formatMoney(selected.proposedValueMinor)}
              </strong>
            </div>
            {selected.reason === "cash_overlap" && (
              <Field
                variant="filled"
                className="baseline-decision__cash"
                htmlFor="exception-other-cash"
                label="Cash held elsewhere"
                description="Enter the cash remaining outside your linked accounts."
                error={
                  otherCash === null ? "Enter a valid cash amount." : undefined
                }
              >
                {(inputProps) => (
                  <InputGroup prefix="$">
                    <Input
                      {...inputProps}
                      inputMode="decimal"
                      disabled={working}
                      readOnly={stale}
                      value={cashInput}
                      onChange={(event) =>
                        setCashInput(event.currentTarget.value)
                      }
                    />
                  </InputGroup>
                )}
              </Field>
            )}
            <div className="baseline-decision__impact">
              <span>
                {selected.reason === "removed"
                  ? "Liquid assets after removal"
                  : "Liquid assets after this decision"}
              </span>
              <strong>
                {formatMoney(state.planning.currentFiEligibleLiquidMinor)} →{" "}
                {proposedLiquid === null
                  ? "Enter a valid amount"
                  : formatMoney(proposedLiquid)}
              </strong>
              <span>
                Financial independence target ·{" "}
                {formatMoney(state.planning.fiTargetMinor)}
              </span>
            </div>
          </div>
          {selected.reason === "unavailable" && (
            <p>
              Excluding the unavailable value removes its contribution from this
              plan. It does not record a sale or change the source holding.
            </p>
          )}
          {error && <Notice tone="error">{error.message}</Notice>}
          <ActionGroup as="footer" wrap>
            <Button
              tone="quiet"
              disabled={working}
              onClick={() => {
                if (!stale) setError(null);
                setSelectedKey(null);
              }}
            >
              Decide later
            </Button>
            {stale ? (
              reloadAction
            ) : (
              <Button
                tone="primary"
                disabled={working || otherCash === null}
                onClick={() => void apply()}
              >
                {working
                  ? "Saving…"
                  : selected.reason === "removed"
                    ? "Remove from plan"
                    : selected.reason === "unavailable"
                      ? "Exclude unavailable value"
                      : selected.reason === "overlap"
                        ? "Include as separate source"
                        : "Include account balance"}
              </Button>
            )}
          </ActionGroup>
        </>
      )}
    </section>
  );
}

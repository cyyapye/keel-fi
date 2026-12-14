import {
  addMinorUnits,
  subtractMinorUnits,
  createCashFlowComparison,
  type CashFlowProposal,
  type CashFlowState,
  type CashFlowTreatment,
} from "@keel/domain";
import {
  ActionGroup,
  Badge,
  Button,
  Field,
  FormMessage,
  Input,
  Notice,
  Panel,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatGroup,
  Text,
  ValueChange,
} from "@keel/ui";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  disconnectCashAccount,
  loadCashFlow,
  reviewCashFlow,
  syncCashFlow,
} from "./api";
import type { usePlanDraft } from "./use-plan-draft";
import { formatCompactCurrency, formatDate } from "./format";

const treatmentLabels: Record<CashFlowTreatment, string> = {
  household: "Household burn",
  business: "Business burn",
  excluded: "Exclude from burn",
  debt_payment: "Debt payment",
};

const treatmentOptions = (
  Object.entries(treatmentLabels) as Array<[CashFlowTreatment, string]>
).map(([value, label]) => ({ label, value }));

function monthLabel(month: string, includeYear = true): string {
  const [year, monthNumber] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    year: includeYear ? "numeric" : undefined,
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year ?? 0, (monthNumber ?? 1) - 1, 1)));
}

function spendingAmount(minor: number) {
  return formatCompactCurrency(minor, "USD").replace("USD ", "$");
}

function observedSpending({
  months,
  periodStartMonth,
  periodEndMonth,
}: CashFlowProposal) {
  const year = periodEndMonth.slice(0, 4);
  const sameYear = periodStartMonth.startsWith(year);
  const first = months[0];
  if (
    first &&
    months.every((month) => month.outflowMinor === first.outflowMinor)
  ) {
    const range =
      monthLabel(periodStartMonth, !sameYear) +
      "–" +
      monthLabel(periodEndMonth);
    return range + " · " + spendingAmount(first.outflowMinor) + " each month";
  }
  const amounts = months
    .map(
      ({ month, outflowMinor }) =>
        monthLabel(month, !sameYear) + " " + spendingAmount(outflowMinor),
    )
    .join(" · ");
  return sameYear ? year + " · " + amounts : amounts;
}

function runway(burn: number, months: number) {
  return burn === 0 ? "No monthly burn" : months + " mo";
}

function excludedTransactions(proposal: CashFlowProposal) {
  const {
    pendingExcludedCount: pending,
    unsupportedExcludedCount: unsupported,
    unreviewedAccountExcludedCount: unreviewed,
  } = proposal;
  const reasons = [];
  if (pending)
    reasons.push(`${pending} pending transaction${pending === 1 ? "" : "s"}`);
  if (unsupported)
    reasons.push(
      `${unsupported} transaction${unsupported === 1 ? "" : "s"} with an unsupported currency or amount`,
    );
  if (unreviewed)
    reasons.push(
      `${unreviewed} transaction${unreviewed === 1 ? "" : "s"} from unreviewed accounts`,
    );
  return new Intl.ListFormat("en-US").format(reasons);
}

function roundedAverage(totalMinor: number): number {
  return Number((BigInt(totalMinor) + 1n) / 3n);
}

function draftComparison(
  proposal: CashFlowProposal,
  treatments: Readonly<Record<string, CashFlowTreatment>>,
) {
  const totals = proposal.categories.reduce(
    (result, category) => {
      const treatment =
        treatments[category.id] ??
        category.reviewedTreatment ??
        category.defaultTreatment;
      if (treatment === "household") {
        result.household = addMinorUnits(result.household, category.totalMinor);
      } else if (treatment === "business") {
        result.business = addMinorUnits(result.business, category.totalMinor);
      }
      return result;
    },
    { household: 0, business: 0 },
  );
  const observedLoanPaymentInBurn = proposal.categories.some((category) => {
    const treatment =
      treatments[category.id] ??
      category.reviewedTreatment ??
      category.defaultTreatment;
    return (
      category.category === "LOAN_PAYMENTS" &&
      (treatment === "household" || treatment === "business")
    );
  });
  return createCashFlowComparison(
    proposal.planning,
    roundedAverage(totals.household),
    roundedAverage(totals.business),
    !observedLoanPaymentInBurn,
  );
}

function outcomeCopy(state: CashFlowState): string {
  if (state.status === "needs_attention") {
    return "The last check did not finish. Review the issue and try again.";
  }
  switch (state.latestOutcome) {
    case "history_incomplete":
      return "A proposal needs spending in each of the last three complete months.";
    case "coverage_incomplete":
      return "Check every reviewed cash institution before comparing burn.";
    case "no_material_change":
      return "Observed burn does not differ enough to suggest a plan change.";
    case "proposal_ready":
      return "A burn proposal is ready for review.";
    case "never_checked":
      return "Start with the last three complete months.";
  }
}

const defaultRequests = {
  loadCashFlow,
  reviewCashFlow,
  syncCashFlow,
  disconnectCashAccount,
};

export function ObservedCashFlow({
  planDraft,
  requests = defaultRequests,
}: {
  planDraft: ReturnType<typeof usePlanDraft>;
  requests?: typeof defaultRequests;
}) {
  const {
    plan,
    reviewing,
    setReviewing,
    locked,
    loadSuggestion,
    lastLoadedProposalId,
    reloadKey,
    cashFlowRevision,
    saveState,
  } = planDraft;
  const [state, setState] = useState<CashFlowState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [workingConnection, setWorkingConnection] = useState<string | null>(
    null,
  );
  const [disconnectId, setDisconnectId] = useState<string | null>(null);
  const [pricingConfirmed, setPricingConfirmed] = useState<
    Record<string, boolean>
  >({});
  const [treatments, setTreatments] = useState<
    Record<string, CashFlowTreatment>
  >({});
  const [changeNote, setChangeNote] = useState("Reviewed observed burn.");
  const [message, setMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const refresh = useCallback(
    (signal?: AbortSignal) =>
      requests.loadCashFlow(signal).then((next) => {
        setState(next);
        setLoadError(null);
        return next;
      }),
    [requests],
  );

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setLoadError(
          error instanceof Error
            ? error.message
            : "Observed cash flow could not be loaded.",
        );
      }
    });
    return () => controller.abort();
  }, [reloadKey, cashFlowRevision, refresh]);

  const proposal = state?.pendingProposals[0] ?? null;

  const outdated =
    proposal !== null &&
    plan !== null &&
    (proposal.planning.baseCashFlowPlanId !== plan.baseCashFlowPlanId ||
      proposal.planning.baseForecastSnapshotId !==
        plan.baseForecastSnapshotId ||
      proposal.planning.baseForecastSnapshotVersion !==
        plan.baseForecastSnapshotVersion);
  const blocked = locked || outdated || reviewing;
  const comparison = useMemo(
    () => (proposal === null ? null : draftComparison(proposal, treatments)),
    [proposal, treatments],
  );

  const check = async (connectionId: string, requiresConfirmation: boolean) => {
    setWorkingConnection(connectionId);
    setActionError(null);
    setMessage(null);
    try {
      const next = await requests.syncCashFlow(
        connectionId,
        requiresConfirmation ? pricingConfirmed[connectionId] === true : false,
      );
      setState(next);
      setMessage(
        next.pendingProposals.length > 0
          ? "Observed burn is ready to review."
          : outcomeCopy(next),
      );
    } catch (error: unknown) {
      setActionError(
        error instanceof Error
          ? error.message
          : "Observed cash flow could not be checked.",
      );
    } finally {
      setWorkingConnection(null);
    }
  };

  const review = async () => {
    if (proposal === null || blocked) {
      return;
    }
    setReviewing(true);
    setActionError(null);
    setMessage(null);
    try {
      const result = await requests.reviewCashFlow(proposal.id, {
        changeNote: changeNote.trim(),
        decisions: proposal.categories.map((category) => ({
          categoryId: category.id,
          treatment: treatments[category.id] ?? category.defaultTreatment,
        })),
      });
      if (result.planSuggestion === null) {
        setState(await requests.loadCashFlow());
        setMessage(
          "Review complete. The current burn plan remains reasonable.",
        );
      } else {
        loadSuggestion(result.planSuggestion);
        setState(await requests.loadCashFlow());
      }
    } catch (error: unknown) {
      setActionError(
        error instanceof Error
          ? error.message
          : "The cash-flow review could not be completed.",
      );
    } finally {
      setReviewing(false);
    }
  };

  const disconnect = async (connectionId: string) => {
    setWorkingConnection(connectionId);
    setActionError(null);
    setMessage(null);
    try {
      await requests.disconnectCashAccount(connectionId);
      setState(await requests.loadCashFlow());
      setDisconnectId(null);
      setMessage(
        "Bank access removed. Reviewed balances and plan history remain.",
      );
    } catch (error: unknown) {
      setActionError(
        error instanceof Error
          ? error.message
          : "The bank could not be disconnected.",
      );
    } finally {
      setWorkingConnection(null);
    }
  };

  if (loadError !== null) {
    return (
      <Panel
        className="cash-flow cash-flow--error"
        eyebrow="Observed cash flow"
        title="Cash flow is unavailable"
      >
        <Notice tone="error">{loadError}</Notice>
        <Button
          onClick={() => {
            setLoadError(null);
            setState(null);
            void refresh().catch((error: unknown) =>
              setLoadError(
                error instanceof Error
                  ? error.message
                  : "Observed cash flow could not be loaded.",
              ),
            );
          }}
        >
          Try again
        </Button>
      </Panel>
    );
  }

  if (state === null) {
    return (
      <Panel
        className="cash-flow"
        eyebrow="Observed cash flow"
        title="Burn check"
      >
        <p className="cash-flow__copy">Loading observed cash flow…</p>
      </Panel>
    );
  }

  if (proposal !== null && comparison !== null) {
    const currentTotal = addMinorUnits(
      proposal.planning.householdBurnMonthlyMinor,
      proposal.planning.businessBurnMonthlyMinor,
    );
    const proposedTotal = addMinorUnits(
      comparison.proposedHouseholdBurnMonthlyMinor,
      comparison.proposedBusinessBurnMonthlyMinor,
    );
    const readyForPlan = proposal.status === "ready_for_plan";
    const conflict = saveState === "conflict";
    const source = outdated || conflict ? "Prior" : "Current";
    const stage = readyForPlan ? "Reviewed" : "Proposed";
    const wasLoaded = proposal.id === lastLoadedProposalId;
    const exclusions = excludedTransactions(proposal);
    const debtPayment = subtractMinorUnits(
      comparison.proposedHouseholdBurnMonthlyMinor,
      comparison.observedHouseholdMonthlyMinor,
    );
    return (
      <Panel
        action={
          <Badge
            tone={
              readyForPlan && !outdated && !conflict ? "positive" : "warning"
            }
          >
            {outdated || conflict
              ? "Plan changed"
              : readyForPlan
                ? "Plan draft ready"
                : "Review needed"}
          </Badge>
        }
        className="cash-flow cash-flow-review"
        eyebrow="Observed cash flow"
        title="Compare burn"
      >
        <StatGroup
          aria-label="Burn comparison"
          className="cash-flow__comparison"
        >
          <div>
            <Text variant="supporting">Monthly burn</Text>
            <ValueChange
              beforeLabel={source + " monthly burn"}
              before={spendingAmount(currentTotal)}
              afterLabel={stage + " monthly burn"}
              after={spendingAmount(proposedTotal)}
            />
          </div>
          <div>
            <Text variant="supporting">Protected runway</Text>
            <ValueChange
              beforeLabel={source + " protected runway"}
              before={runway(currentTotal, comparison.currentRunwayMonths)}
              afterLabel={stage + " protected runway"}
              after={runway(proposedTotal, comparison.proposedRunwayMonths)}
            />
          </div>
        </StatGroup>
        <div className="cash-flow__heading">
          <p>{observedSpending(proposal)}</p>
          <small>
            {proposal.transactionCount} posted{" "}
            {proposal.transactionCount === 1 ? "outflow" : "outflows"} ·{" "}
            {proposal.coveredConnectionCount} reviewed{" "}
            {proposal.coveredConnectionCount === 1
              ? "institution"
              : "institutions"}
          </small>
        </div>
        {exclusions && (
          <p className="cash-flow__exclusions">Excludes {exclusions}.</p>
        )}

        <div className="cash-flow__categories">
          <header>
            <h3>Categories</h3>
            <span>Monthly average</span>
            <span>Count as</span>
          </header>
          {proposal.categories.map((category) => {
            const treatment =
              treatments[category.id] ??
              category.reviewedTreatment ??
              category.defaultTreatment;
            return (
              <div className="cash-flow__category" key={category.id}>
                <span>
                  <strong>{category.label}</strong>
                  <small>
                    {category.transactionCount}{" "}
                    {category.transactionCount === 1
                      ? "transaction"
                      : "transactions"}
                  </small>
                </span>
                <b>{spendingAmount(category.averageMonthlyMinor)}</b>
                {readyForPlan ? (
                  <span className="cash-flow__treatment">
                    {treatmentLabels[treatment]}
                  </span>
                ) : (
                  <Field
                    className="cash-flow__choice"
                    variant="filled"
                    label={
                      <span className="visually-hidden">
                        {category.label} treatment
                      </span>
                    }
                  >
                    <Select
                      disabled={reviewing}
                      items={treatmentOptions}
                      onValueChange={(value) => {
                        if (
                          value !== "household" &&
                          value !== "business" &&
                          value !== "excluded" &&
                          value !== "debt_payment"
                        ) {
                          return;
                        }
                        setTreatments((current) => ({
                          ...current,
                          [category.id]: value,
                        }));
                        setMessage(null);
                        setActionError(null);
                      }}
                      value={treatment}
                    >
                      <SelectTrigger aria-label={`${category.label} treatment`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {treatmentOptions.map((option) => (
                          <SelectItem key={option.value} value={option.value}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                )}
              </div>
            );
          })}
        </div>
        {debtPayment > 0 && (
          <p className="cash-flow__trust">
            Household burn includes {spendingAmount(debtPayment)} per month in
            loan payments from Obligations.
          </p>
        )}

        {!readyForPlan && (
          <Field
            className="cash-flow__note"
            label="Review note"
            variant="filled"
            wide
          >
            <Input
              disabled={reviewing}
              maxLength={500}
              onChange={(event) => setChangeNote(event.target.value)}
              value={changeNote}
            />
          </Field>
        )}
        <p className="cash-flow__trust">
          {conflict
            ? "Reset to the latest plan below before loading another draft."
            : outdated
              ? `This comparison uses forecast version ${proposal.planning.baseForecastSnapshotVersion}. It can’t replace the latest plan.`
              : readyForPlan
                ? wasLoaded
                  ? "Reloading the draft replaces any edits in Plan inputs below."
                  : "Loading the draft replaces edits in Plan inputs."
                : "Preparing a draft records your choices. Your plan changes only when you select Save plan."}
        </p>
        {actionError !== null && (
          <FormMessage tone="error">{actionError}</FormMessage>
        )}
        {message !== null && <FormMessage>{message}</FormMessage>}
        <ActionGroup
          align="end"
          className="cash-flow__actions"
          mobileLayout="stack"
        >
          {readyForPlan ? (
            <Button
              disabled={blocked || proposal.planSuggestion === null}
              onClick={() => {
                if (proposal.planSuggestion !== null) {
                  loadSuggestion(proposal.planSuggestion);
                  setMessage(null);
                }
              }}
              tone={wasLoaded ? "secondary" : "primary"}
            >
              {wasLoaded ? "Reload plan draft" : "Load plan draft"}
            </Button>
          ) : (
            <Button
              disabled={blocked || changeNote.trim().length === 0}
              onClick={() => void review()}
              tone="primary"
            >
              {reviewing ? "Preparing…" : "Prepare plan draft"}
            </Button>
          )}
        </ActionGroup>
      </Panel>
    );
  }

  const sourceConnections = state.connections;
  return (
    <Panel
      action={
        <Badge
          tone={
            state.status === "needs_attention"
              ? "negative"
              : state.status === "consent_required"
                ? "warning"
                : "neutral"
          }
        >
          {state.status === "setup_required"
            ? "Setup needed"
            : state.status === "disconnected"
              ? "No cash account"
              : state.status === "waiting_for_cash_review"
                ? "Cash review needed"
                : state.status === "consent_required"
                  ? "Pricing confirmation"
                  : "No proposal"}
        </Badge>
      }
      className="cash-flow"
      eyebrow="Observed cash flow"
      title="Compare burn"
    >
      <p className="cash-flow__copy">
        {state.status === "setup_required"
          ? "Plaid settings are required before Keel can compare observed burn."
          : state.status === "disconnected"
            ? "Connect and review a cash account in Holdings first."
            : state.status === "waiting_for_cash_review"
              ? "Review a linked cash account in Holdings before using its activity."
              : outcomeCopy(state)}
      </p>

      {sourceConnections.map((connection) => {
        const needsCashReview = connection.acceptedAccountCount === 0;
        const needsConsent =
          !needsCashReview && connection.pricingConfirmedAt === null;
        const working = workingConnection === connection.id;
        const confirming = disconnectId === connection.id;
        return (
          <div className="cash-flow__source" key={connection.id}>
            <span>
              <strong>{connection.institutionLabel}</strong>
              <small>
                {connection.lastCheckedAt === null
                  ? `${connection.acceptedAccountCount} reviewed ${
                      connection.acceptedAccountCount === 1
                        ? "account"
                        : "accounts"
                    }`
                  : `Checked ${formatDate(connection.lastCheckedAt)} · ${connection.dailyChecksRemaining} checks left today`}
              </small>
            </span>
            {needsConsent && (
              <label className="cash-flow__consent">
                <Input
                  checked={pricingConfirmed[connection.id] === true}
                  onChange={(event) =>
                    setPricingConfirmed((current) => ({
                      ...current,
                      [connection.id]: event.target.checked,
                    }))
                  }
                  type="checkbox"
                />
                <span>
                  I confirmed this deployment’s Plaid Transactions price.
                  Starting activates its monthly subscription for this bank.
                </span>
              </label>
            )}
            <ActionGroup
              align="end"
              className="cash-flow__source-actions"
              mobileLayout="grid"
            >
              {confirming ? (
                <>
                  <small>
                    This removes all Plaid access and normalized transaction
                    history. Reviewed records remain.
                  </small>
                  <Button
                    disabled={working}
                    onClick={() => setDisconnectId(null)}
                    tone="quiet"
                  >
                    Keep connected
                  </Button>
                  <Button
                    disabled={working}
                    onClick={() => void disconnect(connection.id)}
                    tone="danger"
                  >
                    {working ? "Disconnecting…" : "Disconnect bank"}
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    disabled={working}
                    onClick={() => setDisconnectId(connection.id)}
                    tone="quiet"
                  >
                    Disconnect
                  </Button>
                  <Button
                    disabled={
                      working ||
                      needsCashReview ||
                      connection.dailyChecksRemaining === 0 ||
                      (needsConsent && pricingConfirmed[connection.id] !== true)
                    }
                    onClick={() => void check(connection.id, needsConsent)}
                    tone={needsConsent ? "primary" : "secondary"}
                  >
                    {working
                      ? "Checking…"
                      : needsCashReview
                        ? "Review cash first"
                        : needsConsent
                          ? "Start comparison"
                          : "Check cash flow"}
                  </Button>
                </>
              )}
            </ActionGroup>
          </div>
        );
      })}

      {sourceConnections.length > 0 && (
        <p className="cash-flow__trust">
          Raw descriptions are discarded. Checks use existing bank consent and
          never request a paid refresh.
        </p>
      )}
      {actionError !== null && (
        <FormMessage tone="error">{actionError}</FormMessage>
      )}
      {message !== null && <FormMessage>{message}</FormMessage>}
    </Panel>
  );
}

import {
  createLiabilityImpact,
  type AcceptedLiability,
  type LiabilitiesState,
  type LiabilityProposal,
  type LiabilityProposalRow,
  type LiabilityPaymentTreatment,
  type LiabilityReviewReceipt,
  type LiabilityApplyInput,
  type LiabilityApplyResult,
  type LiabilityImpact,
} from "@keel/domain";
import {
  ActionGroup,
  Button,
  DataList,
  DataItem,
  EmptyState,
  Field,
  FormMessage,
  Input,
  InfoTip,
  PageHeader,
  RadioGroup,
  SectionHeader,
  Spinner,
  StatGroup,
  Stat,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@keel/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatDate as date, formatMoney } from "./format";
import "./obligation-review.css";

const money = (v: number | bigint) => formatMoney(v).replace(/\.00$/u, "");
type Decision = "" | LiabilityPaymentTreatment | "exclude";
type Fact = LiabilityProposalRow | LiabilityReviewReceipt["rows"][number];
type Draft = {
  choices: Record<string, Decision>;
  note: string;
  paused: boolean;
  failed: boolean;
};
export type Comparison = {
  before: LiabilityImpact;
  after: LiabilityImpact;
  planning: LiabilitiesState["planning"];
  prior: AcceptedLiability[];
};

function treatment(row: Fact) {
  return row.classification === "revolving"
    ? "reserve_from_liquidity"
    : "add_to_household_burn";
}

function initialDraft(
  proposal: LiabilityProposal,
  prior: AcceptedLiability[],
): Draft {
  const choices: Record<string, Decision> = {};
  const previous = new Map(prior.map((f) => [f.naturalKeySha256, f]));
  for (const row of proposal.rows) {
    choices[row.id] =
      row.valueState === "unsupported"
        ? "exclude"
        : row.paymentMinor === null
          ? ""
          : previous.get(row.naturalKeySha256)?.paymentTreatment ===
              "already_in_plan"
            ? "already_in_plan"
            : treatment(row);
  }
  const first = proposal.rows[0];
  const note =
    proposal.rows.length > 1
      ? "Reviewed the statement."
      : first?.paymentMinor === null
        ? "Reviewed the missing payment."
        : first?.action === "update_obligation"
          ? "Reviewed the updated payment."
          : first?.kind === "credit_card"
            ? "Reviewed the card payment."
            : "Reviewed the payment.";
  return { choices, note, paused: false, failed: false };
}

function previewLiabilities(
  state: LiabilitiesState,
  proposal: LiabilityProposal,
  choices: Draft["choices"],
): AcceptedLiability[] {
  const next = new Map(
    state.acceptedLiabilities.map((liability) => [
      liability.naturalKeySha256,
      liability,
    ]),
  );
  for (const row of proposal.rows) {
    const selection = choices[row.id];
    if (
      !selection ||
      selection === "exclude" ||
      row.valueState === "unsupported"
    ) {
      continue;
    }
    next.set(row.naturalKeySha256, {
      id: `draft-${row.id}`,
      naturalKeySha256: row.naturalKeySha256,
      connectionId: proposal.connectionId,
      source: row.source,
      institutionLabel: row.institutionLabel,
      accountLabel: row.accountLabel,
      kind: row.kind,
      classification: row.classification,
      balanceMinor: row.balanceMinor,
      valueState: row.valueState,
      paymentMinor: row.paymentMinor,
      paymentTreatment: selection,
      interestRatePpm: row.interestRatePpm,
      nextPaymentDueDate: row.nextPaymentDueDate,
      isOverdue: row.isOverdue,
      effectiveDate: row.effectiveDate,
      observedAt: row.observedAt,
      retrievedAt: proposal.retrievedAt,
      acceptedAt: proposal.retrievedAt,
      freshness: "current",
    });
  }
  return [...next.values()];
}

function Impact({
  comparison,
  saved,
  scheduled,
}: {
  comparison: Comparison;
  saved: boolean;
  scheduled: boolean;
}) {
  const { before, after, planning } = comparison;
  const cash =
    BigInt(after.netLiquidityMinor) - BigInt(before.netLiquidityMinor);
  const burn =
    BigInt(after.adjustedHouseholdBurnMonthlyMinor) -
    BigInt(before.adjustedHouseholdBurnMonthlyMinor);
  const changes = [
    cash !== 0n
      ? cash > 0n
        ? money(cash) + " more cash available"
        : money(-cash) + " less cash available"
      : null,
    burn !== 0n
      ? burn > 0n
        ? money(burn) + " more per month"
        : money(-burn) + " less per month"
      : null,
  ].filter(Boolean);
  const months = after.protectedRunwayMonths;
  // Net liquidity is floored at zero. The missing cash still has to
  // cover the entire reserve before the floor and the next month.
  const afterReserves =
    BigInt(planning.currentFiEligibleLiquidMinor) -
    BigInt(after.reservedPaymentMinor);
  const fullMonthGap =
    (BigInt(months) + 1n) * BigInt(after.adjustedTotalBurnMonthlyMinor) -
    (afterReserves - BigInt(planning.protectedCashFloorMinor));
  const metric = (label: string, oldValue: string, newValue: string) => (
    <tr>
      <th scope="row">{label}</th>
      <td>{oldValue}</td>
      <td>{newValue}</td>
    </tr>
  );
  return (
    <div className="impact">
      <div aria-live="polite" aria-atomic="true">
        <SectionHeader
          eyebrow={saved ? "Saved impact" : "Plan impact"}
          action={
            <InfoTip label="How this adds up">
              <DataList layout="rows" className="obligation-calculation">
                <DataItem
                  label="Cash floor"
                  value={money(planning.protectedCashFloorMinor)}
                />
                <DataItem
                  label="Household burn"
                  value={money(after.adjustedHouseholdBurnMonthlyMinor) + "/mo"}
                />
                <DataItem
                  label="Business burn"
                  value={money(planning.businessBurnMonthlyMinor) + "/mo"}
                />
                <DataItem
                  label={saved ? "Saved FI gap" : "FI gap after review"}
                  value={money(after.obligationAdjustedFiGapMinor)}
                />
              </DataList>
              <span>
                Runway counts full months of household and business spending
                after setting aside the cash floor.
              </span>
            </InfoTip>
          }
          title={changes.join("\n") || "No change to cash or spending"}
        />
        <table aria-label="Planning comparison">
          <thead>
            <tr>
              <th scope="col">
                <span className="visually-hidden">Measure</span>
              </th>
              <th scope="col">{saved ? "Before" : "Now"}</th>
              <th scope="col">{saved ? "Saved" : "After review"}</th>
            </tr>
          </thead>
          <tbody>
            {metric(
              "Net liquidity",
              money(before.netLiquidityMinor),
              money(after.netLiquidityMinor),
            )}
            {scheduled &&
              metric(
                "Household burn",
                money(before.adjustedHouseholdBurnMonthlyMinor),
                money(after.adjustedHouseholdBurnMonthlyMinor),
              )}
            {metric(
              "Protected runway",
              before.protectedRunwayMonths + " mo",
              months + " mo",
            )}
          </tbody>
        </table>
        {afterReserves < 0n && (
          <p className="context">
            Payment reserves exceed available cash by {money(-afterReserves)}.
          </p>
        )}
        {months < before.protectedRunwayMonths &&
          after.adjustedTotalBurnMonthlyMinor > 0 && (
            <p className="context">
              After the cash floor, you’re {money(fullMonthGap)} short of{" "}
              {months === 0
                ? "one full month"
                : String(BigInt(months) + 1n) + " full months"}
              .
            </p>
          )}
      </div>
    </div>
  );
}
function Account({
  fact,
  decision,
  prior,
  saved,
  busy,
  change,
}: {
  fact: Fact;
  decision: Decision;
  prior: AcceptedLiability | undefined;
  saved: boolean;
  busy: boolean;
  change: (choice: Decision) => void;
}) {
  if (fact.valueState === "unsupported")
    return (
      <article aria-label={fact.accountLabel} className="account">
        <SectionHeader title={fact.accountLabel} />
        <p>
          Excluded · {fact.issues.join(" ") || "This account isn’t supported."}
        </p>
        {prior && <p className="context">Previous review kept</p>}
      </article>
    );
  const {
    paymentMinor: amount,
    balanceMinor: balance,
    nextPaymentDueDate: due,
  } = fact;
  const cardPayment = fact.classification === "revolving";
  const kind =
    fact.kind === "credit_card" ? "Card" : cardPayment ? "Revolving" : "Loan";
  const payment = amount === null ? "Unknown" : money(amount);
  const action = cardPayment
    ? "Reserve " + payment + " from cash"
    : "Add " + payment + " to monthly burn";
  const exclude = prior ? "Keep the previous review" : "Exclude this account";
  const result =
    decision === "exclude"
      ? prior
        ? "Previous review kept"
        : "Report excluded"
      : decision === "already_in_plan"
        ? "Already in plan"
        : cardPayment
          ? payment + " reserved from cash"
          : payment + " added to monthly burn";
  return (
    <article className="account" aria-label={fact.accountLabel}>
      <SectionHeader title={fact.accountLabel} />
      <p className="context">
        {fact.institutionLabel} · As of {date(fact.effectiveDate)}
        {fact.isOverdue === true && " · Overdue"}
      </p>
      {fact.issues.length > 0 && (
        <p className="context">{fact.issues.join(" ")}</p>
      )}
      <StatGroup className="obligation-review__facts">
        <Stat
          variant="financial"
          label={
            saved && decision === "exclude"
              ? "Reported payment"
              : "Next payment"
          }
          value={payment}
          detail={due ? "Due " + date(due) : "Due date unknown"}
        />
        <Stat
          variant="financial"
          label={
            decision === "exclude" ? "Reported balance" : kind + " balance"
          }
          value={balance === null ? "Unknown" : money(balance)}
          detail={
            !decision
              ? "Awaiting decision"
              : decision === "exclude"
                ? prior
                  ? "Update excluded"
                  : saved
                    ? "Not applied"
                    : "Excluded from plan"
                : balance === null
                  ? "No balance counted"
                  : saved
                    ? "Counted as debt"
                    : "Will count as debt"
          }
        />
      </StatGroup>
      {prior && (
        <p className="context">
          {decision === "exclude" ? "Still in plan" : "Previous review"} ·{" "}
          {prior.balanceMinor === null
            ? "Balance unknown"
            : money(prior.balanceMinor) + " balance"}{" "}
          ·{" "}
          {prior.paymentTreatment === "already_in_plan"
            ? "Payment already in plan"
            : prior.paymentMinor === null
              ? "Payment unknown"
              : money(prior.paymentMinor) +
                (prior.paymentTreatment === "reserve_from_liquidity"
                  ? " reserved"
                  : " added monthly")}
        </p>
      )}
      {saved ? (
        <p className="result">{result}</p>
      ) : (
        <>
          {amount === null && (
            <p>
              Count this account only if its payment is already in your plan.
            </p>
          )}
          <RadioGroup
            label={
              amount === null
                ? "How should Keel handle this account?"
                : "How should Keel count this payment?"
            }
            value={decision}
            disabled={busy}
            options={[
              ...(amount === null
                ? []
                : [{ value: treatment(fact), label: action }]),
              {
                value: "already_in_plan",
                label: "Already included in my plan",
              },
              { value: "exclude", label: exclude },
            ]}
            onValueChange={(v) => {
              if (
                v === treatment(fact) ||
                v === "already_in_plan" ||
                v === "exclude"
              )
                change(v);
            }}
          />
        </>
      )}
      {decision === "exclude" && !saved && (
        <p className="context">
          {prior
            ? "Apply to keep the previous values for this account."
            : "Apply to leave this account out of the plan."}
        </p>
      )}
      {decision === "already_in_plan" && (
        <p className="context">No extra payment is added.</p>
      )}
    </article>
  );
}
function ReviewActions({
  draft,
  busy,
  blocked,
  setNote,
  pause,
  submit,
}: {
  draft: Draft;
  busy: boolean;
  blocked: boolean;
  setNote: (value: string) => void;
  pause: () => void;
  submit: () => Promise<void>;
}) {
  const choices = Object.values(draft.choices);
  const included = choices.filter(
    (value) => value && value !== "exclude",
  ).length;
  const undecided = choices.includes("");
  const invalid = !draft.note.trim();
  return (
    <>
      <Field
        label="Review note"
        variant="filled"
        error={invalid ? "Enter a review note to apply." : undefined}
      >
        {(props) => (
          <Input
            {...props}
            disabled={busy}
            required
            value={draft.note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
          />
        )}
      </Field>
      <p className="boundary">
        {choices.length > 1 && !undecided && (
          <>
            <strong>
              {included} included · {choices.length - included} excluded
            </strong>{" "}
            across this report.
            <br />
          </>
        )}
        For planning only. No payment is sent.
      </p>
      {draft.failed && (
        <FormMessage tone="error">Couldn’t save the review.</FormMessage>
      )}
      <ActionGroup align="end" mobileLayout="grid">
        <Button tone="quiet" disabled={busy} onClick={pause}>
          Review later
        </Button>
        <Button
          tone="primary"
          disabled={busy || blocked || invalid || undecided}
          onClick={() => void submit()}
        >
          {busy ? (
            <>
              <Spinner /> Applying…
            </>
          ) : draft.failed ? (
            "Try again"
          ) : (
            "Apply review"
          )}
        </Button>
      </ActionGroup>
    </>
  );
}

type ReviewProps = {
  state: LiabilitiesState;
  requestedId?: string | null;
  blocked?: boolean;
  busy: boolean;
  setBusy: (value: boolean) => void;
  apply: (
    id: string,
    input: LiabilityApplyInput,
  ) => Promise<LiabilityApplyResult>;
  refresh: () => Promise<unknown>;
  initialComparisons?: Record<string, Comparison>;
  children?: ReactNode;
};

export function ObligationReview({
  state,
  requestedId,
  blocked = false,
  busy,
  setBusy,
  apply,
  refresh,
  initialComparisons,
  children,
}: ReviewProps) {
  const { pendingProposals: pending, recentReviews: history } = state;
  const [tab, setTab] = useState(
    !pending.length && (history.length || state.acceptedLiabilities.length)
      ? "reviewed"
      : "pending",
  );
  const [current, choose] = useState(requestedId);
  // A new manual entry or refreshed institution opens its report without
  // unmounting the other reports and losing their paused drafts.
  const [opened, setOpened] = useState(requestedId);
  if (requestedId !== opened) {
    setOpened(requestedId);
    choose(requestedId);
    setTab("pending");
  }
  const [selected, select] = useState<string>();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [comparisons, setComparisons] = useState<Record<string, Comparison>>(
    initialComparisons ?? {},
  );
  const [readError, setReadError] = useState(false);
  const title = useRef<HTMLDivElement>(null);
  const saved = tab === "reviewed";
  const proposal = pending.find((p) => p.id === current) ?? pending[0];
  const receipt = history.find((r) => r.proposalId === selected) ?? history[0];
  const draft =
    proposal &&
    (drafts[proposal.id] ?? initialDraft(proposal, state.acceptedLiabilities));
  const rows = saved ? receipt?.rows : proposal?.rows;
  const undecided = draft && Object.values(draft.choices).includes("");
  const comparison = saved
    ? receipt && comparisons[receipt.proposalId]
    : proposal && draft && !undecided
      ? {
          before: state.impact,
          after: createLiabilityImpact(
            state.planning,
            previewLiabilities(state, proposal, draft.choices),
          ),
          planning: state.planning,
          prior: state.acceptedLiabilities,
        }
      : undefined;
  const previous = new Map(
    (comparison?.prior ?? (saved ? [] : state.acceptedLiabilities)).map((f) => [
      f.naturalKeySha256,
      f,
    ]),
  );
  function orient() {
    requestAnimationFrame(() => title.current?.focus());
  }
  useEffect(() => {
    if (requestedId) orient();
  }, [requestedId]);

  function change(update: Partial<Draft>) {
    if (!proposal || !draft || busy) return;
    setDrafts((all) => ({ ...all, [proposal.id]: { ...draft, ...update } }));
  }
  async function readBack() {
    try {
      await refresh();
      setReadError(false);
      setTab("reviewed");
      orient();
    } catch {
      setReadError(true);
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    if (
      !proposal ||
      !draft ||
      !comparison ||
      !draft.note.trim() ||
      saved ||
      busy ||
      blocked ||
      draft.paused ||
      readError ||
      undecided
    )
      return;
    setBusy(true);
    const input: LiabilityApplyInput = {
      changeNote: draft.note.trim(),
      decisions: proposal.rows.map((row) => {
        const choice = draft.choices[row.id];
        return choice && choice !== "exclude"
          ? { rowId: row.id, decision: "accepted", paymentTreatment: choice }
          : { rowId: row.id, decision: "excluded", paymentTreatment: null };
      }),
    };
    let result: LiabilityApplyResult;
    try {
      result = await apply(proposal.id, input);
    } catch {
      change({ failed: true });
      setBusy(false);
      return;
    }
    // A confirmed write is never replayed if the subsequent projection fails.
    // Keep comparisons only for the visible receipts. A plan changed by
    // another session must not inherit the draft's cash floor or burn.
    if (
      result.proposalId === proposal.id &&
      result.planning &&
      Object.entries(comparison.planning).every(
        ([key, value]) =>
          result.planning?.[key as keyof Comparison["planning"]] === value,
      ) &&
      Object.entries(comparison.after).every(
        ([key, value]) => result.impact[key as keyof LiabilityImpact] === value,
      )
    ) {
      setComparisons((all) => {
        const next: Record<string, Comparison> = {
          [result.proposalId]: comparison,
        };
        for (const { proposalId } of history.slice(0, 9)) {
          const previous = all[proposalId];
          if (previous) next[proposalId] = previous;
        }
        return next;
      });
    }
    select(result.proposalId);
    setDrafts((all) => {
      const next = { ...all };
      delete next[proposal.id];
      return next;
    });
    await readBack();
  }

  return (
    <div className="obligation-workspace">
      <div ref={title} tabIndex={-1}>
        <PageHeader title="Obligations" />
      </div>
      {readError ? (
        <div className="waiting">
          <FormMessage tone="error">
            Review saved. Couldn’t load the updated plan.
          </FormMessage>
          <Button
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void readBack();
            }}
          >
            {busy ? (
              <>
                <Spinner /> Loading…
              </>
            ) : (
              "Reload plan"
            )}
          </Button>
        </div>
      ) : (
        <Tabs
          value={tab}
          onValueChange={(v) => {
            if (!busy) setTab(String(v));
          }}
        >
          <TabsList variant="line" aria-label="Obligations">
            <TabsTrigger value="pending" disabled={busy}>
              To review
              {pending.length
                ? " · " +
                  pending.length +
                  (pending.length === 1 ? " report" : " reports")
                : ""}
            </TabsTrigger>
            <TabsTrigger value="reviewed" disabled={busy}>
              Reviewed{history.length ? " · " + history.length : ""}
            </TabsTrigger>
          </TabsList>
          <TabsContent value={tab}>
            {!saved && proposal && pending.length > 1 && (
              <RadioGroup
                className="dates"
                label="Report"
                disabled={busy}
                value={proposal.id}
                options={pending.map((p, i) => ({
                  value: p.id,
                  label:
                    i +
                    1 +
                    ". " +
                    (p.rows.length === 1
                      ? p.rows[0]?.accountLabel
                      : p.institutionLabel) +
                    " · " +
                    date(p.retrievedAt),
                }))}
                onValueChange={(v) => choose(v)}
              />
            )}
            {saved && receipt && history.length > 1 && (
              <RadioGroup
                className="dates"
                label={
                  history.length === 10 ? "Latest 10 reviews" : "Statement date"
                }
                value={receipt.proposalId}
                options={history.map((r, i) => ({
                  value: r.proposalId,
                  label:
                    i +
                    1 +
                    ". " +
                    (r.rows.length === 1
                      ? r.rows[0]?.accountLabel
                      : r.rows[0]?.institutionLabel) +
                    " · " +
                    date(r.rows[0]?.effectiveDate ?? r.decidedAt),
                }))}
                onValueChange={(v) => select(v)}
              />
            )}
            {!saved && draft?.paused && proposal ? (
              <section className="waiting">
                <SectionHeader title="Review paused" />
                <p>
                  {proposal.institutionLabel} · Your choices are here until you
                  reload or leave Obligations. Nothing was applied.
                </p>
                <Button
                  tone="primary"
                  disabled={busy}
                  onClick={() => {
                    change({ paused: false });
                    orient();
                  }}
                >
                  Resume review
                </Button>
              </section>
            ) : rows ? (
              <section
                className="workspace"
                aria-label={saved ? "Saved review" : "Pending review"}
              >
                <div>
                  {rows.map((fact) => (
                    <Account
                      key={fact.id}
                      fact={fact}
                      decision={
                        saved && "paymentTreatment" in fact
                          ? (fact.paymentTreatment ?? "exclude")
                          : (draft?.choices[fact.id] ?? "")
                      }
                      prior={previous.get(fact.naturalKeySha256)}
                      saved={saved}
                      busy={busy}
                      change={(decision) =>
                        change({
                          choices: { ...draft?.choices, [fact.id]: decision },
                        })
                      }
                    />
                  ))}
                </div>
                <div className="review-end">
                  {comparison ? (
                    <Impact
                      comparison={comparison}
                      saved={saved}
                      scheduled={rows.some(
                        (row) => row.classification === "scheduled",
                      )}
                    />
                  ) : (
                    !saved && (
                      <SectionHeader
                        eyebrow="Plan impact"
                        title="Choose how to count each payment"
                        descriptionPlacement="title-group"
                        description="If you’re unsure, leave it for later."
                      />
                    )
                  )}
                  {saved && receipt ? (
                    <>
                      <p className="note">
                        <strong>Review note</strong>
                        {receipt.changeNote}
                      </p>
                      <p className="boundary">
                        Reviewed {date(receipt.decidedAt)}. No payment was made.
                      </p>
                    </>
                  ) : (
                    draft && (
                      <ReviewActions
                        draft={draft}
                        busy={busy}
                        blocked={blocked}
                        setNote={(note) => change({ note })}
                        pause={() => {
                          change({ paused: true });
                          orient();
                        }}
                        submit={submit}
                      />
                    )
                  )}
                </div>
              </section>
            ) : !saved || !state.acceptedLiabilities.length ? (
              <EmptyState
                compact
                icon={null}
                title={saved ? "No reviews yet" : "Nothing waiting for review"}
                actions={
                  saved && proposal ? (
                    <Button onClick={() => setTab("pending")}>
                      Back to review
                    </Button>
                  ) : !saved && history.length ? (
                    <Button onClick={() => setTab("reviewed")}>
                      View saved review
                    </Button>
                  ) : undefined
                }
              >
                {saved
                  ? "Applied decisions will appear here."
                  : history.length
                    ? "Your decision is under Reviewed."
                    : "Add an obligation manually or check a connected institution."}
              </EmptyState>
            ) : null}
            {saved && children}
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}

import { holdingReadbackMessage } from "./holdings-budget";
import {
  ManualEstimates,
  BrokerageDestinations,
  useHoldingServices,
} from "./holding-services";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import type { Holding } from "@keel/domain";
import {
  deliverySelection,
  PurchaseReceiptSchema,
} from "@keel/domain/position-purchases";
import { z } from "zod";
import {
  ActionGroup,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DisclosureIndicator,
  FormMessage,
  RecordItem,
  Spinner,
  Stat,
  StatGroup,
  Text,
} from "@keel/ui";
import { HoldingDate, HoldingInput, HoldingSelect } from "./HoldingFields";
import { decimal, scaled } from "./decimal-input";
import { formatDate, formatMoney } from "./format";
import { needsRemainingValue } from "@keel/domain/valuation-record";
import { carryUnavailableReason, holdingValueSummary } from "./holding-value";
import {
  distributionCoverageOptions,
  distributionInclusionOptions,
  draftDistributions,
  newDistribution,
  parseDistributionDraft,
  type DistributionDraft,
  type DistributionEventDraft,
} from "./holding-distributions";

type Editor = {
  phase: "editing" | "saving" | "failed" | "refresh_failed" | "refreshing";
  draft: DistributionDraft;
  error: string | null;
  conflict: boolean;
};
const ErrorSchema = z.object({ error: z.string() });
function replacementTarget(draft: DistributionDraft) {
  const pending = draft.events.filter(
    (e) =>
      e.kind === "in_kind" &&
      e.transfer?.tracking &&
      e.transfer.delivery === "pending",
  );
  const event = pending[0];
  return pending.length === 1 &&
    event &&
    event.transfer!.positionId !== "waiting"
    ? event.id
    : null;
}
export function HoldingDistributions({
  holding,
  disabled,
  onAccepted,
  onEditingChange,
  onReadbackPendingChange,
}: {
  holding: Holding;
  disabled: boolean;
  onAccepted: () => Promise<void>;
  onEditingChange: (editing: boolean) => void;
  onReadbackPendingChange: (pending: boolean) => void;
}) {
  const { request: fetch } = useHoldingServices();
  const destinations = useContext(BrokerageDestinations);
  const estimates = useContext(ManualEstimates);
  const history = holding.tokenfolioHistory;
  const context = holding.purchaseContext!;
  const review = context.receipt?.details.distributionReview;
  const closeQuote = context.receipt?.publicClose;
  const [editor, setEditor] = useState<Editor | null>(null);
  const [expanded, setExpanded] = useState(true);
  const form = useRef<HTMLFormElement>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  const inFlight = useRef(false);
  const editing = editor !== null;
  useLayoutEffect(() => {
    if (editing)
      form.current
        ?.querySelector<HTMLElement>('[role="combobox"], input')
        ?.focus();
    else if (restore.current) {
      restore.current = false;
      edit.current?.focus();
    }
  }, [editing]);
  const start = () => {
    if (holding.realizedValueMinor == null) return;
    setExpanded(true);
    setEditor({
      phase: "editing",
      error: null,
      conflict: false,
      draft: draftDistributions({
        snapshotId: context.snapshotId,
        remainingSnapshotId:
          holding.linkedReportedValue?.snapshotId ?? context.snapshotId,
        remainingSelection: deliverySelection(context.receipt),
        receiptId: context.receipt?.id ?? null,
        realizedValueMinor: holding.realizedValueMinor,
        review,
      }),
    });
    onEditingChange(true);
  };
  const close = () => {
    onReadbackPendingChange(false);
    restore.current = true;
    setEditor(null);
    onEditingChange(false);
  };
  const update = (draft: DistributionDraft) =>
    setEditor((old) =>
      old
        ? {
            ...old,
            draft:
              draft.replaceEstimate &&
              (!replacementTarget(draft) ||
                replacementTarget(old.draft) !== replacementTarget(draft))
                ? { ...draft, replaceEstimate: undefined }
                : draft,
            phase: "editing",
            error: old.conflict ? old.error : null,
          }
        : null,
    );
  const updateEvent = (id: string, event: DistributionEventDraft) => {
    if (editor)
      update({
        ...editor.draft,
        events: editor.draft.events.map((item) =>
          item.id === id ? event : item,
        ),
      });
  };
  function updateTracking(
    event: DistributionEventDraft,
    values: Partial<
      NonNullable<NonNullable<DistributionEventDraft["transfer"]>["tracking"]>
    >,
  ) {
    const t = event.transfer!;
    const anchor =
      destinations.find((p) => p.id === t.positionId)?.anchor ?? null;
    updateEvent(event.id, {
      ...event,
      transfer: {
        ...t,
        tracking: {
          ...(t.tracking ?? {
            remainingOnly: false,
            received: "",
            price: "",
            date: "",
            anchor,
          }),
          ...values,
          ...("received" in values ||
          anchor?.quantityMicros === t.tracking?.anchor?.quantityMicros
            ? { anchor }
            : {}),
        },
      },
    });
  }
  const parsed = editor ? parseDistributionDraft(editor.draft) : null;
  const preview = parsed?.success
    ? holdingValueSummary(holding, parsed.data.distributionReview)
    : null;
  const changed =
    parsed?.success &&
    (parsed.data.replaceEstimate != null ||
      JSON.stringify(parsed.data.distributionReview) !==
        JSON.stringify(review));
  const busy = editor?.phase === "saving" || editor?.phase === "refreshing";
  const save = async () => {
    if (
      !editor ||
      !parsed?.success ||
      !changed ||
      busy ||
      editor.conflict ||
      inFlight.current
    )
      return;
    const pending = editor;
    inFlight.current = true;
    setEditor({ ...pending, phase: "saving", error: null });
    let accepted = false;
    try {
      const response = await fetch(
        `/api/investment-positions/${encodeURIComponent(holding.id)}/distributions`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(parsed.data),
        },
      );
      const body: unknown = await response.json();
      if (!response.ok) {
        const conflict = response.status === 409;
        const error = ErrorSchema.safeParse(body);
        setEditor({
          ...pending,
          phase: "failed",
          conflict,
          error: conflict
            ? "The source or investment changed. Your draft is kept. Cancel, reload this page, and reopen to review the current record before saving."
            : error.success
              ? error.data.error
              : "Distributions could not be saved. Try again.",
        });
        return;
      }
      PurchaseReceiptSchema.parse(body);
      accepted = true;
      onReadbackPendingChange(true);
      await onAccepted();
      close();
    } catch (error) {
      setEditor({
        ...pending,
        phase: accepted ? "refresh_failed" : "failed",
        error: accepted
          ? holdingReadbackMessage(error)
          : "Distributions could not be saved. Try again.",
      });
    } finally {
      inFlight.current = false;
    }
  };
  const reloadSaved = async () => {
    if (!editor || inFlight.current) return;
    const pending = editor;
    inFlight.current = true;
    setEditor({ ...pending, phase: "refreshing" });
    try {
      await onAccepted();
      close();
    } catch (error) {
      setEditor({
        ...pending,
        phase: "refresh_failed",
        error: holdingReadbackMessage(error),
      });
    } finally {
      inFlight.current = false;
    }
  };
  const reason =
    preview?.carry.status === "unavailable"
      ? carryUnavailableReason(preview.carry.reason)
      : null;
  return (
    <Collapsible
      className="holding-distributions"
      open={expanded}
      onOpenChange={setExpanded}
    >
      <div className="holding-section-heading distribution-heading">
        <div className="holding-terms-line">
          <h3>
            {!editor && review?.events.length ? (
              <CollapsibleTrigger layout="inline">
                {holding.inTransit?.length
                  ? "Stock distributions and receipts"
                  : "Received distributions"}{" "}
                <DisclosureIndicator />
              </CollapsibleTrigger>
            ) : editor?.draft.events.some(
                (e) => e.transfer?.delivery === "pending",
              ) ? (
              "Stock distributions and receipts"
            ) : (
              "Received distributions"
            )}
          </h3>
          {!editor && review && (
            <Text
              as="span"
              variant={
                review.coverage.status === "complete" ? "supporting" : "primary"
              }
            >
              {review.coverage.status === "complete"
                ? "Complete"
                : "Partial history"}{" "}
              through {formatDate(review.coverage.throughDate)}
            </Text>
          )}
        </div>
        {!editor && (
          <Button
            ref={edit}
            tone="quiet"
            aria-label={review ? "Edit distributions" : "Add distributions"}
            disabled={disabled || holding.realizedValueMinor == null}
            onClick={start}
          >
            {review ? "Edit" : "Add"}
          </Button>
        )}
      </div>
      {history && (
        <div className="holding-metadata">
          <p>
            Tokenfolio
            {history.estimatedUnitsMicros !== null
              ? " · " +
                decimal(history.estimatedUnitsMicros, 6) +
                " estimated units remaining"
              : ""}
            . A completed exit does not confirm brokerage delivery.
          </p>
          {history.exits?.map((item, i) => (
            <p key={i}>
              {formatDate(item.date)} · {decimal(item.exitedPpm, 4)}% exited ·{" "}
              {item.status}
              {item.priceMicros !== null
                ? " · $" + decimal(item.priceMicros, 6) + " per share"
                : ""}
            </p>
          )) ?? <p>Exit details unavailable</p>}
        </div>
      )}
      {!editor && holding.realizedValueMinor == null && (
        <p className="holding-metadata">
          Recording distributions requires a known provider-reported
          distribution total.
        </p>
      )}
      {editor?.phase === "refresh_failed" || editor?.phase === "refreshing" ? (
        <>
          <FormMessage tone="error">{editor.error}</FormMessage>
          <Button
            tone="primary"
            disabled={busy}
            onClick={() => void reloadSaved()}
          >
            {busy && <Spinner />}Reload saved distributions
          </Button>
        </>
      ) : editor ? (
        <form
          ref={form}
          aria-label="Distribution editor"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={busy} className="holding-form-fieldset">
            {editor.draft.events.map((event, index) => (
              <section
                key={event.id}
                className="distribution-event"
                aria-label={`Distribution ${index + 1}`}
              >
                <div className="distribution-event-heading">
                  {editor.draft.events.length > 1 && (
                    <h4>Distribution {index + 1}</h4>
                  )}
                  <Button
                    tone="quiet"
                    aria-label={`Remove distribution ${index + 1}`}
                    onClick={() =>
                      update({
                        ...editor.draft,
                        events: editor.draft.events.filter(
                          (item) => item.id !== event.id,
                        ),
                      })
                    }
                  >
                    Remove
                  </Button>
                </div>
                <div className="holding-fields">
                  <HoldingSelect
                    label="Received as"
                    value={event.kind}
                    options={[
                      { value: "cash", label: "Cash" },
                      { value: "in_kind", label: "Stock" },
                    ]}
                    onChange={(kind) =>
                      updateEvent(event.id, {
                        ...event,
                        kind: kind as DistributionEventDraft["kind"],
                        security:
                          event.security ||
                          (kind === "in_kind"
                            ? (closeQuote?.ticker ?? "")
                            : ""),
                      })
                    }
                  />
                  <HoldingDate
                    label={
                      event.kind === "in_kind" && event.transfer
                        ? "Release date"
                        : "Received on"
                    }
                    value={event.receivedOn}
                    onChange={(receivedOn) =>
                      updateEvent(event.id, { ...event, receivedOn })
                    }
                  />
                  {event.kind === "in_kind" && (
                    <>
                      <HoldingInput
                        label={
                          event.transfer
                            ? "Security released"
                            : "Security received"
                        }
                        value={event.security}
                        description="Optional when the security is unknown."
                        onChange={(security) =>
                          updateEvent(event.id, { ...event, security })
                        }
                      />
                      <HoldingInput
                        label={
                          event.transfer
                            ? "Shares released to you"
                            : "Shares received"
                        }
                        value={event.quantity}
                        numeric
                        description={
                          event.transfer
                            ? "Enter the net shares after carry, before any sales."
                            : "Optional when the quantity is unknown."
                        }
                        onChange={(quantity) =>
                          updateEvent(event.id, { ...event, quantity })
                        }
                      />
                      {(event.debit || closeQuote) && (
                        <HoldingInput
                          label={`${event.debit?.quote.ticker ?? closeQuote!.ticker} shares released by the SPV`}
                          numeric
                          value={event.debit?.shares ?? ""}
                          description="Include shares withheld for carry. Leave blank if the SPV’s gross share count is unknown."
                          onChange={(shares) => {
                            const quote = event.debit?.quote ?? closeQuote!;
                            updateEvent(event.id, {
                              ...event,
                              debit: {
                                shares,
                                quote: {
                                  ticker: quote.ticker,
                                  shareBasis: quote.shareBasis,
                                },
                              },
                            });
                          }}
                        />
                      )}
                    </>
                  )}
                  <HoldingInput
                    label={
                      event.kind === "in_kind"
                        ? "Historical value · $"
                        : "Cash received · $"
                    }
                    value={event.amount}
                    numeric
                    description={
                      event.kind === "in_kind" && event.transfer
                        ? "Enter the value at release after advisor carry."
                        : "After advisor carry. Leave blank if unknown."
                    }
                    error={
                      event.amount.trim() &&
                      !Number.isSafeInteger(scaled(event.amount, 2))
                        ? "Enter a nonnegative amount with up to two decimal places."
                        : undefined
                    }
                    onChange={(amount) =>
                      updateEvent(event.id, { ...event, amount })
                    }
                  />
                  {event.kind === "in_kind" &&
                    (destinations.length > 0 ||
                      event.transfer ||
                      holding.positionKind === "spv_interest") && (
                      <>
                        <HoldingSelect
                          label="Brokerage holding"
                          description="Link shares only when you know the receiving account."
                          value={event.transfer?.positionId ?? "unlinked"}
                          options={[
                            { value: "unlinked", label: "Not linked" },
                            {
                              value: "waiting",
                              label: "In transit · destination unknown",
                            },
                            ...destinations.map((p) => ({
                              value: p.id,
                              label: p.label,
                            })),
                            ...(event.transfer &&
                            event.transfer.positionId !== "waiting" &&
                            !destinations.some(
                              (p) => p.id === event.transfer?.positionId,
                            )
                              ? [
                                  {
                                    value: event.transfer.positionId,
                                    label:
                                      event.transfer.ticker + " · unavailable",
                                  },
                                ]
                              : []),
                          ]}
                          onChange={(id) => {
                            const destination = destinations.find(
                              (p) => p.id === id,
                            );
                            updateEvent(event.id, {
                              ...event,
                              security: destination?.ticker ?? event.security,
                              transfer:
                                destination || id === "waiting"
                                  ? {
                                      positionId: id,
                                      ticker:
                                        destination?.ticker ?? event.security,
                                      tracking: {
                                        remainingOnly:
                                          event.transfer?.tracking
                                            ?.remainingOnly ?? false,
                                        anchor: destination?.anchor ?? null,
                                        received: "",
                                        price:
                                          event.transfer?.tracking?.price ?? "",
                                        date:
                                          event.transfer?.tracking?.date ?? "",
                                      },
                                      delivery: "pending",
                                      basis: event.transfer?.basis ?? "",
                                      sold: "",
                                    }
                                  : undefined,
                            });
                          }}
                        />
                        {event.transfer && (
                          <>
                            <HoldingSelect
                              label="Broker delivery"
                              value={event.transfer.delivery}
                              options={[
                                { value: "pending", label: "In transit" },
                                { value: "received", label: "Received" },
                              ]}
                              onChange={(delivery) =>
                                updateEvent(event.id, {
                                  ...event,
                                  transfer: {
                                    ...event.transfer!,
                                    ...(event.transfer!.tracking && {
                                      tracking: {
                                        ...event.transfer!.tracking,
                                        anchor:
                                          destinations.find(
                                            (p) =>
                                              p.id ===
                                              event.transfer!.positionId,
                                          )?.anchor ?? null,
                                        received: "",
                                      },
                                    }),
                                    delivery:
                                      delivery === "received"
                                        ? "received"
                                        : "pending",
                                  },
                                })
                              }
                            />
                            {event.transfer.tracking &&
                              event.transfer.delivery === "pending" &&
                              event.transfer.tracking.anchor &&
                              destinations.some(
                                (p) =>
                                  p.id === event.transfer?.positionId &&
                                  p.anchor?.quantityMicros !==
                                    event.transfer.tracking?.anchor
                                      ?.quantityMicros,
                              ) && (
                                <Button
                                  type="button"
                                  onClick={() =>
                                    updateTracking(event, {
                                      received:
                                        event.transfer!.tracking!.received,
                                    })
                                  }
                                >
                                  Confirm received shares against latest balance
                                </Button>
                              )}
                            {event.transfer.tracking &&
                              event.transfer.delivery === "pending" && (
                                <>
                                  {event.transfer.positionId !== "waiting" && (
                                    <HoldingInput
                                      label="Shares already received"
                                      numeric
                                      value={event.transfer.tracking.received}
                                      description="From this release only. Leave blank if none have arrived."
                                      onChange={(received) =>
                                        updateTracking(event, { received })
                                      }
                                    />
                                  )}
                                  <HoldingInput
                                    label="Current share price · $"
                                    numeric
                                    value={event.transfer.tracking.price}
                                    description="Optional dated estimate for shares in transit. A newer supported market price replaces it."
                                    onChange={(price) =>
                                      updateTracking(event, { price })
                                    }
                                  />
                                  <HoldingDate
                                    anchorToField
                                    label="Share price date"
                                    value={event.transfer.tracking.date}
                                    onChange={(date) =>
                                      updateTracking(event, { date })
                                    }
                                  />
                                </>
                              )}
                            {(event.transfer.tracking ||
                              event.transfer.delivery === "pending") && (
                              <HoldingSelect
                                label="SPV value after release"
                                value={
                                  event.transfer.tracking?.remainingOnly
                                    ? "yes"
                                    : "unknown"
                                }
                                options={[
                                  {
                                    value: "unknown",
                                    label: "Check remaining value",
                                  },
                                  {
                                    value: "yes",
                                    label: "Excludes these shares",
                                  },
                                ]}
                                description="Confirm the remaining investment excludes this release to track its current value separately."
                                onChange={(v) =>
                                  updateTracking(event, {
                                    remainingOnly: v === "yes",
                                  })
                                }
                              />
                            )}
                            <HoldingInput
                              label="Transferred cost basis · $"
                              numeric
                              value={event.transfer.basis}
                              description="Original investment cost. Leave blank if unknown."
                              onChange={(basis) =>
                                updateEvent(event.id, {
                                  ...event,
                                  transfer: { ...event.transfer!, basis },
                                })
                              }
                            />
                            {event.transfer.delivery === "received" && (
                              <HoldingInput
                                label="Shares sold"
                                numeric
                                value={event.transfer.sold}
                                error={
                                  event.transfer.sold.trim() &&
                                  (!Number.isSafeInteger(
                                    scaled(event.transfer.sold, 6),
                                  ) ||
                                    (scaled(event.transfer.sold, 6) ?? 0) >
                                      (scaled(event.quantity, 6) ?? 0))
                                    ? "Enter a valid sale up to the shares released to you."
                                    : undefined
                                }
                                description="Enter sales from this release only. Leave blank if you still hold every share."
                                onChange={(sold) =>
                                  updateEvent(event.id, {
                                    ...event,
                                    transfer: { ...event.transfer!, sold },
                                  })
                                }
                              />
                            )}
                          </>
                        )}
                      </>
                    )}
                  <HoldingInput
                    label="Evidence"
                    value={event.evidence}
                    onChange={(evidence) =>
                      updateEvent(event.id, { ...event, evidence })
                    }
                  />
                </div>
                {event.kind === "in_kind" && (
                  <p className="holding-metadata">
                    {event.transfer
                      ? "Use the release date and value. In-transit shares count toward SPV distributions. Brokerage basis requires a matching delivery."
                      : "Record the historical value on the received date. Today's stock price does not change this distribution."}
                  </p>
                )}
              </section>
            ))}
            {editor.draft.events.length === 0 && (
              <p>No distributions recorded.</p>
            )}
            <ActionGroup>
              <Button
                tone="quiet"
                disabled={editor.draft.events.length >= 100}
                onClick={() =>
                  update({
                    ...editor.draft,
                    events: [...editor.draft.events, newDistribution()],
                  })
                }
              >
                Add distribution
              </Button>
            </ActionGroup>
            <div className="holding-fields distribution-coverage-fields">
              {estimates.length > 0 && replacementTarget(editor.draft) && (
                <HoldingSelect
                  label="Replace manual estimate"
                  value={editor.draft.replaceEstimate?.positionId ?? "none"}
                  options={[
                    { value: "none", label: "Keep all manual holdings" },
                    ...estimates.map((e) => ({
                      value: e.positionId,
                      label: e.label,
                    })),
                  ]}
                  description="Choose the same shares with a matching date and value. Saving moves the estimate to history and counts the release once."
                  onChange={(id) => {
                    const e = estimates.find((item) => item.positionId === id);
                    update({
                      ...editor.draft,
                      replaceEstimate: e
                        ? {
                            positionId: e.positionId,
                            snapshotId: e.snapshotId,
                            receiptId: e.receiptId,
                            identityVersion: e.identityVersion,
                          }
                        : undefined,
                    });
                  }}
                />
              )}
              <HoldingSelect
                label="Distribution history"
                value={editor.draft.coverage}
                options={distributionCoverageOptions}
                onChange={(coverage) =>
                  update({
                    ...editor.draft,
                    coverage: coverage as DistributionDraft["coverage"],
                  })
                }
              />
              <HoldingDate
                label="History through"
                value={editor.draft.throughDate}
                description="Actual date reviewed, even when completeness is unknown."
                onChange={(throughDate) =>
                  update({ ...editor.draft, throughDate })
                }
              />
              <HoldingInput
                label="Carry already charged · $"
                value={editor.draft.priorCarryAmount}
                numeric
                description="Leave blank if unknown. Enter 0 only when confirmed."
                onChange={(priorCarryAmount) =>
                  update({ ...editor.draft, priorCarryAmount })
                }
              />
              <HoldingSelect
                label="Recorded distributions in provider total"
                value={editor.draft.inclusion}
                options={distributionInclusionOptions}
                description={`Provider-reported distributions: ${formatMoney(editor.draft.realizedValueMinor)} · ${holding.sourceLabel}.`}
                onChange={(inclusion) =>
                  update({
                    ...editor.draft,
                    inclusion: inclusion as DistributionDraft["inclusion"],
                  })
                }
              />
            </div>
            {editor.draft.providerBindingStale && (
              <p className="holding-metadata">
                The provider statement changed. Inclusion starts as Unknown;
                review it against the current statement.
              </p>
            )}
            <p className="holding-metadata">
              Inclusion determines whether recorded distributions add to
              provider-reported distributions for total return. It does not
              change the contributed-capital hurdle for carry.
            </p>
            <div className="distribution-preview" aria-live="polite">
              <h4>Proposed effect</h4>
              {parsed && !parsed.success ? (
                <FormMessage tone="error">
                  {editor.draft.events.some(
                    (event) =>
                      event.amount.trim() &&
                      !Number.isSafeInteger(scaled(event.amount, 2)),
                  )
                    ? "Correct the highlighted amount to preview and save."
                    : parsed.message}
                </FormMessage>
              ) : needsRemainingValue(preview?.distributionScope) ? (
                <p className="distribution-result-limit">
                  {editor.draft.events.some((e) => e.transfer?.tracking)
                    ? "For total return, edit the SPV valuation after saving to confirm whether it excludes all past distributions."
                    : "After saving, edit the valuation to confirm whether the total excludes earlier distributions."}
                </p>
              ) : preview?.after ? (
                <StatGroup className="distribution-preview-values">
                  <Stat
                    variant="financial"
                    label={
                      preview.after.alreadyAfterCarry
                        ? "Reported remaining value · After carry"
                        : "Estimated remaining value · After carry"
                    }
                    value={formatMoney(preview.after.proceedsMinor)}
                  />
                  {preview.after.carryMinor !== null && (
                    <Stat
                      variant="financial"
                      label="Estimated remaining carry"
                      value={formatMoney(preview.after.carryMinor)}
                    />
                  )}
                </StatGroup>
              ) : reason ? (
                <p className="distribution-result-limit">
                  No after-carry estimate. {reason}
                </p>
              ) : null}
              {preview?.historical.status === "unavailable" &&
                preview.historical.reason !==
                  (preview.carry.status === "unavailable"
                    ? preview.carry.reason
                    : null) && (
                  <p className="distribution-result-limit">
                    Total return unavailable.{" "}
                    {carryUnavailableReason(preview.historical.reason)}
                  </p>
                )}
            </div>
            {editor.error && (
              <FormMessage tone="error">{editor.error}</FormMessage>
            )}
            <ActionGroup wrap>
              <Button
                type="submit"
                tone="primary"
                disabled={
                  !parsed?.success || !changed || busy || editor.conflict
                }
              >
                {busy && <Spinner />}
                {busy
                  ? "Saving…"
                  : editor.phase === "failed" && !editor.conflict
                    ? "Retry save"
                    : "Save distributions"}
              </Button>
              <Button tone="quiet" disabled={busy} onClick={close}>
                Cancel
              </Button>
            </ActionGroup>
          </fieldset>
        </form>
      ) : (
        <>
          {review ? (
            <>
              <CollapsibleContent>
                {review.events.map((event) => (
                  <RecordItem
                    className="distribution-summary"
                    key={event.id}
                    headingAs="h4"
                    title={
                      event.kind === "cash"
                        ? "Net cash"
                        : `${event.quantityMicros !== null ? `${decimal(event.quantityMicros, 6)} ` : ""}${event.securityLabel ?? "Stock distribution"}`
                    }
                    metadata={
                      <time dateTime={event.receivedOn}>
                        {formatDate(event.receivedOn)}
                      </time>
                    }
                  >
                    <div className="distribution-amount">
                      <strong>
                        {event.investorValueMinor === null
                          ? "Unknown"
                          : formatMoney(event.investorValueMinor)}
                      </strong>
                      {event.kind === "in_kind" && (
                        <p className="holding-metadata">
                          {event.transfer ? (
                            <>
                              {event.securityLabel !== event.transfer.ticker &&
                                event.transfer.ticker + " · "}
                              {event.transfer.delivery === "received"
                                ? "Received"
                                : "In transit"}{" "}
                              {event.transfer.basisMinor === null
                                ? " · Cost unknown"
                                : " · " +
                                  formatMoney(event.transfer.basisMinor) +
                                  " estimated cost"}
                              {holding.inTransit
                                ?.filter((t) => t.eventId === event.id)
                                .map((t) => (
                                  <span key={t.eventId}>
                                    {" "}
                                    {t.confirmedMicros > 0 &&
                                      " · " +
                                        decimal(t.confirmedMicros, 6) +
                                        " received"}
                                    · {decimal(t.quantityMicros, 6)} pending
                                    {t.valueMinor === null
                                      ? " · Price unknown"
                                      : " · " +
                                        formatMoney(t.valueMinor) +
                                        " estimated" +
                                        (t.priceDate
                                          ? " as of " + formatDate(t.priceDate)
                                          : "")}
                                    {t.reviewRemaining
                                      ? " · Confirm the remaining SPV value. Shares excluded pending review."
                                      : t.heldForReviewMicros
                                        ? " · Confirm delivery of " +
                                          decimal(t.heldForReviewMicros, 6) +
                                          " shares. Possible overlap excluded."
                                        : ""}
                                  </span>
                                ))}
                              {event.transfer.soldMicros > 0 && (
                                <>
                                  {" "}
                                  · {decimal(event.transfer.soldMicros, 6)} sold
                                </>
                              )}
                            </>
                          ) : (
                            "Net value at receipt"
                          )}
                        </p>
                      )}
                    </div>
                  </RecordItem>
                ))}
              </CollapsibleContent>
              {!review.events.length && <p>No distributions recorded.</p>}
            </>
          ) : (holding.realizedValueMinor ?? 0) > 0 ? (
            <p className="holding-metadata">
              Provider-reported total ·{" "}
              {formatMoney(holding.realizedValueMinor!)}
            </p>
          ) : null}
        </>
      )}
    </Collapsible>
  );
}

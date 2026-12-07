import { useState, type ReactNode } from "react";
import type {
  AlphaData,
  EvidenceInboxItem,
  PublicSourceObservation,
  SignalReconciliationGroup,
} from "@keel/domain";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DisclosureIndicator,
  Notice,
  Stat,
} from "@keel/ui";
import {
  type MappedStatement,
  EvidenceReportBody,
  EvidenceReportLayout,
  EvidenceValueChange,
} from "./EvidenceReportLayout";
import { WatchReportRow } from "./WatchReportRow";
import { WatchFilingRow } from "./WatchFilingRow";
import { formatCompactMoney, formatDate, formatProbability } from "./format";
import {
  type FinancingFacts,
  financingRoundLabel,
  financingAmbiguityLabel,
  financingAmountLabel,
  financingValuationBasisLabel,
  financingScenarioTermsLabel,
  financingSourceExcerpt,
} from "./financing-report-format";
import { formatWatchTime } from "./portfolio-watch-format";

function sourceClassLabel(sourceClass: PublicSourceObservation["sourceClass"]) {
  return {
    official_company: "Official company",
    regulatory_filing: "Regulatory filing",
    reputable_reporting: "Named reporting",
    secondary_source: "Secondary source",
  }[sourceClass];
}

function sourceHost(sourceUrl: string) {
  try {
    return new URL(sourceUrl).hostname;
  } catch {
    return sourceUrl;
  }
}

function FinancingAmbiguities({ facts }: { facts: FinancingFacts }) {
  if (facts.ambiguities.length === 0) {
    return null;
  }

  return (
    <small className="financing-ambiguity">
      Check source wording:{" "}
      {facts.ambiguities.map(financingAmbiguityLabel).join(", ")}
    </small>
  );
}

function ReportedFinancingTerms({
  facts,
  sourceExcerpt,
}: {
  facts: FinancingFacts;
  sourceExcerpt?: string | null;
}) {
  const displayedExcerpt =
    sourceExcerpt ??
    facts.announcedAmount?.evidenceText ??
    facts.companyValuation?.evidenceText ??
    null;
  return (
    <div className="reported-financing-terms">
      <span>Reported financing</span>
      <strong>{financingRoundLabel(facts)}</strong>
      {facts.announcedAmount !== null && (
        <div>
          <b>{financingAmountLabel(facts.announcedAmount)}</b>
        </div>
      )}
      {facts.companyValuation !== null && (
        <div>
          <b>
            {financingAmountLabel(facts.companyValuation)} ·{" "}
            {financingValuationBasisLabel(facts.companyValuation)}
          </b>
        </div>
      )}
      {displayedExcerpt !== null && (
        <small className="financing-source-excerpt">
          Source wording: “{displayedExcerpt}”
        </small>
      )}
      <FinancingAmbiguities facts={facts} />
    </div>
  );
}

export function WatchNewsRow({
  observation,
  sourceHref,
  readControl,
  needsDecision,
  showDecisionLabel = true,
  onReview,
  onRead,
}: {
  observation: AlphaData["portfolioWatch"]["observations"][number];
  sourceHref?: string | null | undefined;
  needsDecision: boolean;
  showDecisionLabel?: boolean;
  onReview: (eventId: string) => void;
} & (
  | {
      onRead: (id: string, read: boolean, version: number) => Promise<void>;
      readControl?: never;
    }
  | { onRead?: never; readControl: ReactNode }
)) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unread = observation.readAt == null;
  const href = sourceHref === undefined ? observation.sourceUrl : sourceHref;
  const readAction = onRead ? (
    <Button
      tone="quiet"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        setError(null);
        void onRead(observation.id, unread, observation.readVersion ?? 0)
          .catch((caught: unknown) =>
            setError(
              caught instanceof Error
                ? caught.message
                : "Couldn’t save read status.",
            ),
          )
          .finally(() => setBusy(false));
      }}
    >
      {busy ? "Saving…" : unread ? "Mark read" : "Mark unread"}
    </Button>
  ) : (
    readControl
  );
  if (
    href &&
    observation.eventType === "public_listing_announced" &&
    !needsDecision
  ) {
    return (
      <WatchFilingRow
        title={observation.sourceTitle}
        href={href}
        metadata={
          <>
            {observation.companyName} · {sourceHost(observation.sourceUrl)} ·{" "}
            <time
              dateTime={observation.publishedAt}
              title={`Found ${formatWatchTime(observation.retrievedAt)}`}
            >
              {formatDate(observation.publishedAt.slice(0, 10))}
            </time>
          </>
        }
        action={readAction}
      >
        {error !== null && <Notice tone="error">{error}</Notice>}
      </WatchFilingRow>
    );
  }
  const fullSummary =
    observation.financingFacts === null
      ? observation.observedFact.trim()
      : financingScenarioTermsLabel(observation.financingFacts);
  const summary =
    fullSummary.length > 240
      ? fullSummary.slice(0, 240).replace(/\s+\S*$/, "") + "…"
      : fullSummary;
  return (
    <WatchReportRow
      company={observation.companyName}
      source={sourceHost(observation.sourceUrl)}
      status={
        needsDecision && showDecisionLabel ? "Decision needed" : undefined
      }
      headline={observation.sourceTitle}
      link={
        href ? { href, kind: sourceHref ? "document" : "report" } : undefined
      }
      summary={fullSummary !== observation.sourceTitle.trim() ? summary : null}
      dates={
        <>
          Published{" "}
          {observation.publishedAt === null
            ? "date unavailable"
            : formatWatchTime(observation.publishedAt)}{" "}
          · Found {formatWatchTime(observation.retrievedAt)}
        </>
      }
      review={
        needsDecision
          ? {
              label: "Review decision",
              onClick: () => onReview(observation.evidenceEventId),
            }
          : undefined
      }
      actions={readAction}
    >
      <Collapsible>
        <CollapsibleTrigger className="watch-news-details-trigger">
          Details <DisclosureIndicator />
        </CollapsibleTrigger>
        <CollapsibleContent className="watch-news-details">
          <p>
            {sourceClassLabel(observation.sourceClass)} ·{" "}
            {sourceHost(observation.sourceUrl)}
          </p>
          {observation.financingFacts !== null && (
            <ReportedFinancingTerms
              facts={observation.financingFacts}
              sourceExcerpt={financingSourceExcerpt(
                observation.financingFacts,
                observation.observedFact,
              )}
            />
          )}
          {observation.financingFacts !== null && (
            <p>{observation.inference}</p>
          )}
          {observation.financingFacts === null &&
            observation.valuationLowMinor !== null &&
            observation.valuationMiddleMinor !== null &&
            observation.valuationHighMinor !== null && (
              <p>
                <strong>Estimated range</strong>{" "}
                {formatCompactMoney(observation.valuationLowMinor)} –{" "}
                {formatCompactMoney(observation.valuationHighMinor)}
              </p>
            )}
          <p>{observation.limitations}</p>
          <Button
            tone="quiet"
            onClick={() => onReview(observation.evidenceEventId)}
          >
            View evidence
          </Button>
        </CollapsibleContent>
      </Collapsible>
      {error !== null && <Notice tone="error">{error}</Notice>}
    </WatchReportRow>
  );
}

export function EvidenceCard({
  busy,
  mappedStatement,
  item,
  sourceHref,
  onApply,
  onReview,
  reconciliation,
}: {
  busy: boolean;
  mappedStatement?: MappedStatement | undefined;
  item: EvidenceInboxItem;
  sourceHref?: string | undefined;
  onApply: (eventId: string) => void;
  onReview: (
    eventId: string,
    decision: "accepted" | "rejected" | "scenario_only",
  ) => void;
  reconciliation?: {
    relationship: SignalReconciliationGroup["reports"][number]["relationship"];
    reviewOrder: number;
  };
}) {
  const pending = item.status === "pending_review";
  const reviewable = pending && reconciliation?.relationship !== "superseded";
  const application = item.financingFacts === null ? item.application : null;
  const canApply =
    item.financingFacts === null &&
    item.status === "accepted" &&
    application !== null &&
    !application.applied;
  const [showAcceptPreview, setShowAcceptPreview] = useState(false);
  const statusLabel = application?.applied
    ? "accepted & applied"
    : item.status.replaceAll("_", " ");
  return (
    <EvidenceReportLayout
      id={`evidence-${item.id}`}
      item={item}
      pending={pending}
      statusLabel={statusLabel}
      reconciliation={reconciliation}
      position={mappedStatement?.position}
    >
      <EvidenceReportBody
        item={item}
        sourceHref={sourceHref}
        statement={mappedStatement}
        impact={
          item.financingFacts === null && (
            <Stat
              as="div"
              className="forecast-impact"
              {...(mappedStatement ? {} : { variant: "financial" as const })}
              title="50th-percentile estimate"
              label="Estimated middle-outcome impact"
              value={`${item.forecastImpactMinor >= 0 ? "+" : ""}${formatCompactMoney(item.forecastImpactMinor)}`}
              detail="Applied only after a new snapshot is created"
            />
          )
        }
      >
        {item.financingFacts === null ? (
          <EvidenceValueChange
            comparison={
              mappedStatement && application
                ? application.applied
                  ? "applied"
                  : "proposed"
                : undefined
            }
            label={
              mappedStatement && application?.applied
                ? "Applied change"
                : "Proposed change"
            }
            before={item.priorValue}
            reported={item.replacementValue}
            detail={
              item.modelConfidencePpm === null
                ? `${formatProbability(item.confidencePpm)} source confidence`
                : `${formatProbability(item.confidencePpm)} source reliability · ${formatProbability(item.modelConfidencePpm)} model confidence`
            }
          />
        ) : (
          <>
            <ReportedFinancingTerms
              facts={item.financingFacts}
              sourceExcerpt={item.sourceExcerpt}
            />
            <Stat
              as="div"
              variant="financial"
              label="Holding impact"
              value="Not calculated"
              detail="Company terms do not set this holding’s value."
            />
          </>
        )}
      </EvidenceReportBody>
      {(item.financingFacts === null || reviewable) && (
        <footer
          className={
            item.financingFacts === null ? undefined : "financing-review-footer"
          }
        >
          {item.financingFacts === null && (
            <p>
              {application?.applied
                ? `Accepted and applied to ${application.label}.`
                : "A review preserves both values. Applying updates only the mapped accepted record; scenario-only keeps the proposal out of it."}
            </p>
          )}
          {showAcceptPreview && (reviewable || canApply) ? (
            <div className="evidence-apply-preview">
              <div>
                <span>
                  {application === null
                    ? "Accept as reviewed evidence"
                    : "Apply to accepted record"}
                </span>
                {application === null ? (
                  <p>
                    {item.financingFacts === null
                      ? "This proposal has no financial record target yet. Accepting records the evidence without applying a value."
                      : `Record ${financingRoundLabel(item.financingFacts)} as reviewed company evidence.`}
                  </p>
                ) : (
                  <p>
                    Update {application.label}: {item.priorValue} →{" "}
                    {item.replacementValue}
                  </p>
                )}
                <small>
                  {item.financingFacts !== null
                    ? "No holding mark or forecast changes."
                    : item.application === null
                      ? "Use Scenario only to model its impact."
                      : "Creates an accepted mark on the effective date; forecast impact still requires a new snapshot."}
                </small>
              </div>
              <div>
                {application !== null && (
                  <Button
                    disabled={busy}
                    onClick={() => onApply(item.id)}
                    tone="primary"
                  >
                    Confirm & apply
                  </Button>
                )}
                {reviewable && (
                  <Button
                    disabled={busy}
                    onClick={() => {
                      setShowAcceptPreview(false);
                      onReview(item.id, "accepted");
                    }}
                    tone={application === null ? "primary" : "quiet"}
                  >
                    {application === null
                      ? "Accept evidence"
                      : "Accept without applying"}
                  </Button>
                )}
                <Button
                  disabled={busy}
                  onClick={() => setShowAcceptPreview(false)}
                  tone="quiet"
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : canApply ? (
            <div>
              <Button
                disabled={busy}
                onClick={() => setShowAcceptPreview(true)}
                tone="primary"
              >
                Apply accepted evidence
              </Button>
            </div>
          ) : (
            <div>
              <Button
                disabled={!reviewable || busy}
                onClick={() => onReview(item.id, "rejected")}
                tone="quiet"
              >
                Reject
              </Button>
              <Button
                disabled={!reviewable || busy}
                onClick={() => onReview(item.id, "scenario_only")}
              >
                Scenario only
              </Button>
              <Button
                disabled={!reviewable || busy}
                onClick={() => setShowAcceptPreview(true)}
                tone="primary"
              >
                Accept evidence
              </Button>
            </div>
          )}
        </footer>
      )}
    </EvidenceReportLayout>
  );
}

import { EvidenceInboxHeader } from "../../apps/web/src/EvidenceReportLayout";
import { CaptureControls } from "./capture-controls";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  ActionGroup,
  Button,
  EmptyState,
  Notice,
  PageHeader,
  TextLink,
} from "@keel/ui";
import type { EvidenceInboxItem } from "../../packages/domain/src/index";
import { financingScenarioTermsLabel } from "../../apps/web/src/financing-report-format";
import {
  EvidenceCard,
  WatchNewsRow,
} from "../../apps/web/src/WatchEvidenceReport";
import { WatchReportRow } from "../../apps/web/src/WatchReportRow";
import { SampleWatchFiling } from "./watch-filing";
import { formatDate, formatCompactMoney } from "../../apps/web/src/format";
import { evidenceProposalRoute } from "./journey-status";
import {
  PortfolioWatchScreen,
  WatchUnreadEmptyState,
  WatchReadAction,
  WatchReviewBoundary,
  watchTriage,
  type WatchFilter,
} from "./portfolio-watch-screen";
import {
  harborStatement,
  markReport,
  inboxReports,
  watchObservations,
} from "./watch-evidence-reports";

const savedKey = "keel-catalogue-watch-evidence-v1";
const reviewState = z.enum([
  "accepted",
  "rejected",
  "scenario_only",
  "applied",
]);
const progressSchema = z.object({
  decisions: z.record(z.string(), reviewState),
  read: z.array(z.string()),
  filter: z.enum(["unread", "decisions", "all"]).default("unread"),
});
type Progress = z.infer<typeof progressSchema>;
const empty: Progress = { decisions: {}, read: [], filter: "unread" };
function readProgress(): Progress {
  try {
    return progressSchema.parse(
      JSON.parse(sessionStorage.getItem(savedKey) ?? "null"),
    );
  } catch {
    return empty;
  }
}

const watchHref = "#journeys/evidence-watch";
const inboxHref = "#journeys/evidence-review";
const scenarioHref = "#journeys/evidence-scenario";
function openReport(id: string) {
  location.hash = inboxHref + "/" + encodeURIComponent(id);
}

const updates = [
  ...watchObservations.map((observation) => ({
    kind: "news" as const,
    id: observation.id,
    observation,
  })),
  { kind: "statement" as const, id: markReport.id },
  { kind: "filing" as const, id: "cedar-ipo-filing" },
];
type WatchUpdate = (typeof updates)[number];

function needsReview(row: WatchUpdate, progress: Progress) {
  if (row.kind === "filing") return false;
  if (row.kind === "statement")
    return (
      markReport.status === "pending_review" &&
      !progress.decisions[markReport.id]
    );
  const report = row.observation;
  return (
    report.evidenceStatus === "pending_review" &&
    report.financingFacts !== null &&
    !progress.decisions[report.evidenceEventId]
  );
}

function WatchUpdates({
  progress,
  sourceLinks,
  onRead,
  onFilterChange,
}: {
  progress: Progress;
  sourceLinks: ReadonlyMap<string, string>;
  onRead: (ids: readonly string[], read: boolean) => void;
  onFilterChange: (filter: WatchFilter) => void;
}) {
  const filter = progress.filter;
  const triage = watchTriage(
    updates,
    filter,
    (row) => needsReview(row, progress),
    (row) => progress.read.includes(row.id),
  );
  return (
    <PortfolioWatchScreen
      filter={filter}
      unreadCount={triage.unreadCount}
      decisionCount={triage.decisions.length}
      onFilterChange={onFilterChange}
      bulkRead={{
        count: triage.eligibleUnread.length,
        onMarkRead: () =>
          onRead(
            triage.eligibleUnread.map((row) => row.id),
            true,
          ),
      }}
    >
      {triage.visible.length ? (
        <div className="watch-news-list">
          {triage.visible.map((row) => {
            const pending = triage.decisions.includes(row);
            const read = progress.read.includes(row.id);
            const action = (
              <WatchReadAction
                pending={pending}
                read={read}
                onReadChange={(next) => onRead([row.id], next)}
              />
            );
            if (row.kind === "filing")
              return <SampleWatchFiling key={row.id} action={action} />;
            if (row.kind === "statement")
              return (
                <WatchReportRow
                  key={row.id}
                  company={markReport.companyName}
                  source="Fund administrator"
                  headline={harborStatement.title}
                  link={{ href: harborStatement.href, kind: "document" }}
                  dates={
                    <>
                      Effective{" "}
                      <time dateTime={markReport.effectiveDate}>
                        {formatDate(markReport.effectiveDate)}
                      </time>
                    </>
                  }
                  review={
                    pending
                      ? {
                          label: "Review decision",
                          onClick: () => openReport(markReport.id),
                        }
                      : undefined
                  }
                  actions={action}
                />
              );
            return (
              <WatchNewsRow
                showDecisionLabel={false}
                key={row.id}
                observation={{
                  ...row.observation,
                  readAt: read ? row.observation.retrievedAt : null,
                }}
                sourceHref={
                  sourceLinks.get(row.observation.evidenceEventId) ?? null
                }
                needsDecision={pending}
                onReview={openReport}
                readControl={action}
              />
            );
          })}
        </div>
      ) : filter === "unread" ? (
        <WatchUnreadEmptyState />
      ) : (
        <EmptyState title="No decisions needed" />
      )}
      <WatchReviewBoundary />
    </PortfolioWatchScreen>
  );
}

export function WatchEvidenceWalkthrough({ stepId }: { stepId: string }) {
  const [progress, setProgress] = useState(readProgress);
  // The real controls link to an official source in another tab. Supply a
  // local facsimile for each synthetic URL so inspecting a source also works offline.
  const [sourceLinks] = useState(
    () =>
      new Map(
        watchObservations.map((row) => [
          row.evidenceEventId,
          URL.createObjectURL(
            new Blob(
              [
                [
                  row.companyName,
                  row.sourceTitle,
                  row.publishedAt.slice(0, 10),
                  row.observedFact,
                  "Synthetic source for the Keel catalogue.",
                ].join("\n\n"),
              ],
              { type: "text/plain;charset=utf-8" },
            ),
          ),
        ]),
      ),
  );
  useEffect(
    () => () => {
      for (const href of sourceLinks.values()) URL.revokeObjectURL(href);
    },
    [sourceLinks],
  );
  const [scenario, setScenario] = useState<EvidenceInboxItem | null>(null);
  const [busy, setBusy] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [failNext, setFailNext] = useState(false);
  const pending = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const selectedId = location.hash.split("/")[2] ?? null;
  const watch = stepId === "evidence-watch";
  const inbox = stepId === "evidence-review";
  useEffect(() => {
    try {
      sessionStorage.setItem(savedKey, JSON.stringify(progress));
    } catch {
      /* Tab storage is optional. */
    }
  }, [progress]);
  useEffect(() => {
    const timers = pending.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    if (!inbox || !selectedId) return;
    const frame = requestAnimationFrame(() => {
      const card = document.getElementById("evidence-" + selectedId);
      card?.focus({ preventScroll: true });
      card?.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [inbox, selectedId]);
  function decide(id: string, decision: z.infer<typeof reviewState>) {
    if (pending.current.has(id)) return;
    const item = inboxReports.find((report) => report.id === id);
    if (!item) return;
    setBusy((previous) => [...previous, id]);
    setError(null);
    if (failNext) setFailNext(false);
    const timer = setTimeout(() => {
      pending.current.delete(id);
      setBusy((previous) => previous.filter((eventId) => eventId !== id));
      if (failNext) {
        setError(
          decision === "applied"
            ? "Evidence application could not be recorded."
            : "Evidence review returned 503.",
        );
        return;
      }
      setProgress((previous) => ({
        ...previous,
        decisions: { ...previous.decisions, [id]: decision },
      }));
      if (decision === "scenario_only") {
        setScenario(item);
        location.hash = scenarioHref;
      }
    }, 250);
    pending.current.set(id, timer);
  }
  const reports = inboxReports.map((item): EvidenceInboxItem => {
    const decision = progress.decisions[item.id];
    return {
      ...item,
      status: decision === "applied" ? "accepted" : (decision ?? item.status),
      application: item.application && {
        ...item.application,
        applied: decision === "applied",
      },
    };
  });
  return (
    <div className="catalogue-stack catalogue-watch-evidence">
      <nav aria-label="Captured screens">
        <ActionGroup wrap>
          <TextLink href={watchHref} aria-current={watch ? "page" : undefined}>
            Portfolio Watch
          </TextLink>
          <TextLink href={inboxHref} aria-current={inbox ? "page" : undefined}>
            Evidence Inbox
          </TextLink>
        </ActionGroup>
      </nav>
      <CaptureControls key={stepId}>
        <p className="catalogue-note">
          Synthetic company news, a mapped statement and an IPO filing. Watch
          opens the selected event in the full inbox. The administrator
          statement has its own mapped mark. Source links open local sample
          documents. This capture omits monitoring, grouped report
          reconciliation and the scenario editor.
        </p>
        <p className="catalogue-note">
          Product reference · Keel 33ad9f3 · PortfolioWatch, EvidenceInbox and
          Scenarios in apps/web/src/App.tsx.
        </p>
        <ActionGroup wrap>
          <Button
            tone="quiet"
            disabled={busy.length > 0}
            aria-pressed={failNext}
            onClick={() => setFailNext(!failNext)}
          >
            Fail next review
          </Button>
          <Button tone="quiet" onClick={() => openReport("unavailable-report")}>
            Open unavailable report
          </Button>
          <Button
            tone="quiet"
            disabled={busy.length > 0}
            onClick={() => {
              setProgress(empty);
              setScenario(null);
              setError(null);
              setFailNext(false);
              location.hash = watchHref;
            }}
          >
            Reset synthetic reports
          </Button>
        </ActionGroup>
        <p className="catalogue-note">
          Demo decisions and personal read state stay in this tab. Reloading
          clears the scenario banner. No application requests are made.
        </p>
        <TextLink href={"#journeys/" + evidenceProposalRoute}>
          Explore the Apply / Ignore proposal
        </TextLink>
      </CaptureControls>
      {watch ? (
        /* @journey-screen evidence-watch | Watch reports and filters */
        <WatchUpdates
          progress={progress}
          sourceLinks={sourceLinks}
          onFilterChange={(filter) =>
            setProgress((previous) => ({ ...previous, filter }))
          }
          onRead={(ids, read) => {
            setProgress((previous) => {
              const eligible = updates
                .filter(
                  (row) => ids.includes(row.id) && !needsReview(row, previous),
                )
                .map((row) => row.id);
              return {
                ...previous,
                read: read
                  ? [...new Set([...previous.read, ...eligible])]
                  : previous.read.filter((id) => !eligible.includes(id)),
              };
            });
          }}
        />
      ) : inbox ? (
        /* @journey-screen evidence-review | Inbox and selected report */
        <section className="evidence-screen" aria-label="Report review">
          <EvidenceInboxHeader
            pendingCount={
              reports.filter((item) => item.status === "pending_review").length
            }
          />
          {selectedId && !reports.some((item) => item.id === selectedId) && (
            /* @journey evidence-review | Unavailable report */
            <Notice tone="error">
              This update is no longer available in the inbox.
            </Notice>
          )}
          {error && <Notice tone="error">{error}</Notice>}
          <div className="evidence-list evidence-list--review">
            {reports.map((item) => (
              <EvidenceCard
                key={item.id}
                mappedStatement={
                  item.id === markReport.id ? harborStatement : undefined
                }
                item={item}
                sourceHref={sourceLinks.get(item.id)}
                busy={busy.includes(item.id)}
                onReview={decide}
                onApply={(id) => decide(id, "applied")}
              />
            ))}
          </div>
        </section>
      ) : (
        /* @journey-screen evidence-scenario | Reviewed report context */
        <section aria-label="Scenario workspace excerpt">
          <PageHeader title="Scenarios" />
          {scenario ? (
            <div className="scenario-context" role="status">
              <div>
                <p className="eyebrow">
                  {scenario.financingFacts
                    ? "Reported financing context"
                    : "Scenario-only evidence"}
                </p>
                <strong>{scenario.headline}</strong>
                {scenario.financingFacts ? (
                  <>
                    <small>
                      Reported terms:{" "}
                      {financingScenarioTermsLabel(scenario.financingFacts)}.
                    </small>
                    <small>
                      Holding impact not calculated. No holding mark or forecast
                      changes.
                    </small>
                  </>
                ) : (
                  <small>
                    {scenario.priorValue} → {scenario.replacementValue} ·
                    estimated impact{" "}
                    {scenario.forecastImpactMinor >= 0 ? "+" : ""}
                    {formatCompactMoney(scenario.forecastImpactMinor)}
                  </small>
                )}
              </div>
              <Button tone="quiet" onClick={() => setScenario(null)}>
                Dismiss
              </Button>
            </div>
          ) : (
            <p className="catalogue-note">
              Open a report and choose Scenario only to see its context here.
            </p>
          )}
          <p className="catalogue-note">
            This excerpt shows the report context. Editing assumptions and
            saving a scenario are separate actions in Scenarios.
          </p>
        </section>
      )}
    </div>
  );
}

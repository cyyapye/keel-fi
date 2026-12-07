import { useEffect, useRef, useState } from "react";
import {
  ActionGroup,
  Badge,
  Button,
  EmptyState,
  Notice,
  PageHeader,
  Text,
  ValueChange,
} from "@keel/ui";
import { StatementCitation } from "../../apps/web/src/StatementCitation";
import { WatchReportRow } from "../../apps/web/src/WatchReportRow";
import { CaptureControls } from "./capture-controls";
import { discoveryWatchFeed as feed } from "./discovery-watch-sources";
import {
  reportedValue,
  statement,
  statementDocumentSuffix,
} from "./discovery-statement";
import {
  PortfolioWatchScreen,
  WatchReadAction,
  WatchReviewBoundary,
  WatchUnreadEmptyState,
  watchTriage,
  type WatchFilter,
} from "./portfolio-watch-screen";

type Decision = "applied" | "ignored" | "pending";
type Saved = Exclude<Decision, "pending">;
const key = "discovery." + statement.id + ".";
// Preserve this synthetic walkthrough across route changes even when the
// browser disallows storage or rejects a write after earlier successful reads.
const inMemory = new Map<string, string | null>();
function readProgress(name: string) {
  if (inMemory.has(name)) return inMemory.get(name);
  try {
    return sessionStorage.getItem(key + name);
  } catch {
    return null;
  }
}
function saveProgress(name: string, value: string | null = null) {
  inMemory.set(name, value);
  try {
    if (value === null) sessionStorage.removeItem(key + name);
    else sessionStorage.setItem(key + name, value);
  } catch {
    // The in-memory copy lasts until this tab reloads.
  }
}

function outcome(value: string | null | undefined): Decision {
  return value === "applied" || value === "ignored" ? value : "pending";
}

export function DiscoveryWatch({
  review,
  requested,
  url,
}: {
  review: boolean;
  requested: string | undefined;
  url: (suffix: string) => string;
}) {
  const [decision, setDecision] = useState<Decision>(() =>
    outcome(readProgress("decision") ?? requested),
  );
  const [filter, setFilter] = useState<WatchFilter>(() => {
    const saved = readProgress("filter");
    return saved === "all" || saved === "decisions" ? saved : "unread";
  });
  const [read, setRead] = useState(() =>
    feed
      .filter((item) => readProgress(item.id) === "read")
      .map((item) => item.id),
  );
  const [saving, setSaving] = useState<Saved | null>(null);
  const [failure, setFailure] = useState<Saved | null>(null);
  const [failNext, setFailNext] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const apply = useRef<HTMLButtonElement>(null);
  const ignore = useRef<HTMLButtonElement>(null);
  const status = useRef<HTMLHeadingElement>(null);
  const controls = useRef<HTMLButtonElement>(null);
  const pending = decision === "pending";
  const reviewSuffix = "/review" + (pending ? "" : "/" + decision);
  const triage = watchTriage(
    feed,
    filter,
    (item) => item.review && pending,
    (item) => read.includes(item.id),
  );

  useEffect(() => {
    if (!review) return;
    // An outcome link can show a sample without recording a decision.
    // Saved decisions and an explicit reset take precedence over old links.
    history.replaceState(null, "", url(reviewSuffix));
  }, [decision, review, reviewSuffix, url]);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  useEffect(() => {
    if (failure) (failure === "applied" ? apply : ignore).current?.focus();
  }, [failure]);
  useEffect(() => {
    if (!pending && review) status.current?.focus({ preventScroll: true });
  }, [pending, review]);

  function setReadFlag(id: string, isRead: boolean) {
    if (isRead) saveProgress(id, "read");
    else saveProgress(id);
    setRead((previous) =>
      isRead
        ? [...new Set([...previous, id])]
        : previous.filter((other) => other !== id),
    );
  }
  function markEligibleRead() {
    const ids = triage.eligibleUnread.map((item) => item.id);
    for (const id of ids) saveProgress(id, "read");
    setRead((previous) => [...new Set([...previous, ...ids])]);
  }
  function changeFilter(next: WatchFilter) {
    saveProgress("filter", next);
    setFilter(next);
  }
  function reset() {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    for (const item of feed) saveProgress(item.id);
    saveProgress("decision", "pending");
    setDecision("pending");
    setRead([]);
    changeFilter("unread");
    setSaving(null);
    setFailure(null);
    setFailNext(false);
    setControlsOpen(false);
    controls.current?.focus();
    if (review) {
      history.replaceState(null, "", url(""));
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    }
  }
  function decide(next: Saved) {
    if (!pending || timer.current !== null) return;
    setSaving(next);
    setFailure(null);
    timer.current = setTimeout(() => {
      timer.current = null;
      setSaving(null);
      if (failNext) {
        setFailNext(false);
        setFailure(next);
      } else {
        saveProgress("decision", next);
        setDecision(next);
      }
    }, 350);
  }

  return (
    <div className="discovery-watch">
      <div className="discovery-demo">
        <p className="discovery-scope">
          Single-position proposal · Fictional reports, fund and values
        </p>
        <CaptureControls
          open={controlsOpen}
          onOpenChange={setControlsOpen}
          triggerRef={controls}
        >
          <ActionGroup wrap>
            <Button tone="quiet" onClick={reset}>
              Reset journey
            </Button>
            {review && pending && (
              <Button
                tone="quiet"
                disabled={saving !== null}
                aria-pressed={failNext}
                onClick={() => setFailNext(!failNext)}
              >
                Fail next decision
              </Button>
            )}
          </ActionGroup>
        </CaptureControls>
      </div>
      {review ? (
        /* @journey-screen watch/anthropic-alder-spv-i-quarterly-statement/review | Single-position decision */
        <section aria-label="Single-position report">
          <PageHeader title="Evidence Inbox" />
          <article
            className="discovery-position"
            aria-labelledby="spv-identity"
          >
            <div className="discovery-position-heading">
              <h2 id="spv-identity" ref={status} tabIndex={-1}>
                {statement.issuer} · {statement.position}
                <span className="visually-hidden">
                  {" "}
                  · {pending ? "Pending review" : decision}
                </span>
              </h2>
              <Badge tone={pending ? "accent" : "neutral"}>
                {pending
                  ? "Pending review"
                  : decision === "applied"
                    ? "Applied"
                    : "Ignored"}
              </Badge>
            </div>
            <div className="discovery-value">
              <Text variant="supporting">
                {decision === "ignored"
                  ? "Current position value"
                  : pending
                    ? "Current to reported position value"
                    : "Previous to applied position value"}
              </Text>
              {decision === "ignored" ? (
                <>
                  <strong className="discovery-retained">
                    {statement.current}
                  </strong>
                  <Text variant="supporting" className="discovery-declined">
                    Ignored reported value · {reportedValue}
                  </Text>
                </>
              ) : (
                <ValueChange
                  before={statement.current}
                  after={reportedValue}
                  beforeLabel={pending ? "Current value" : "Previous value"}
                  afterLabel={pending ? "Reported value" : "Applied value"}
                />
              )}
            </div>
            <StatementCitation
              title={statement.title}
              href={url(statementDocumentSuffix)}
              effectiveDate={statement.effective}
              retrievedAt={statement.retrieved}
            />
            {pending && (
              <>
                {failure && (
                  <Notice tone="error">
                    Couldn’t save the decision. Try again.
                  </Notice>
                )}
                <ActionGroup
                  aria-label="Report decisions"
                  aria-busy={saving !== null}
                >
                  <Button
                    ref={apply}
                    tone="primary"
                    disabled={saving !== null}
                    onClick={() => decide("applied")}
                  >
                    {saving === "applied" ? "Applying…" : "Apply"}
                  </Button>
                  <Button
                    ref={ignore}
                    disabled={saving !== null}
                    onClick={() => decide("ignored")}
                  >
                    {saving === "ignored" ? "Ignoring…" : "Ignore"}
                  </Button>
                </ActionGroup>
              </>
            )}
          </article>
        </section>
      ) : (
        /* @journey-screen watch/anthropic-alder-spv-i-quarterly-statement | Single-position feed */
        <PortfolioWatchScreen
          filter={filter}
          unreadCount={triage.unreadCount}
          decisionCount={triage.decisions.length}
          bulkRead={{
            count: triage.eligibleUnread.length,
            onMarkRead: markEligibleRead,
          }}
          onFilterChange={changeFilter}
        >
          {triage.visible.length ? (
            <div className="watch-news-list">
              {triage.visible.map((item) => (
                <WatchReportRow
                  key={item.id}
                  company={item.issuer}
                  source={item.source}
                  headline={item.headline}
                  {...(item.documentSuffix && {
                    link: { href: url(item.documentSuffix), kind: "document" },
                  })}
                  dates={item.date}
                  status={
                    item.review && !pending
                      ? decision === "applied"
                        ? "Applied"
                        : "Ignored"
                      : undefined
                  }
                  review={
                    item.review
                      ? {
                          href: url(reviewSuffix),
                          label: pending ? "Review report" : "View decision",
                          accessibleLabel:
                            (pending ? "Review report" : "View decision") +
                            " for " +
                            statement.issuer +
                            " · " +
                            statement.position,
                        }
                      : undefined
                  }
                  actions={
                    filter !== "decisions" && (
                      <WatchReadAction
                        pending={item.review && pending}
                        read={read.includes(item.id)}
                        onReadChange={(isRead) => setReadFlag(item.id, isRead)}
                      />
                    )
                  }
                />
              ))}
            </div>
          ) : filter === "unread" ? (
            <WatchUnreadEmptyState />
          ) : (
            <EmptyState title="No decisions needed" />
          )}
          <WatchReviewBoundary />
        </PortfolioWatchScreen>
      )}
    </div>
  );
}

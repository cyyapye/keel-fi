import { CaptureControls } from "./capture-controls";
import {
  useEffect,
  useState,
  type SetStateAction,
  type RefObject,
} from "react";
import { z } from "zod";
import { Button, EmptyState, Screen, TextLink } from "@keel/ui";
import {
  close,
  firstCloseExample,
  ipoExampleParams,
  closingDate,
  href,
  money,
  type Step,
  type WatchStep,
} from "./valuation-scenarios";
import {
  PortfolioWatchScreen,
  WatchUnreadEmptyState,
  WatchReadAction,
  watchTriage,
} from "./portfolio-watch-screen";
import { WatchReportRow } from "../../apps/web/src/WatchReportRow";
import { SampleWatchFiling } from "./watch-filing";
import { formatDate } from "../../apps/web/src/format";

// This is tab-local walkthrough progress for the two entrances to the synthetic IPO.
const walkthroughStorageName = "keel-catalogue-ipo-v2";
const Walkthrough = z.object({
  close: z.enum(["awaiting", "first", "next"]),
  anchor: z.enum(["first", "next"]),
  decision: z.enum(["undecided", "follow", "keep"]),
  filingRead: z.boolean(),
  closeRead: z.boolean(),
  laterGroveMark: z.boolean(),
});
type IpoState = z.infer<typeof Walkthrough>;
export function initialIpo(close: IpoState["close"]): IpoState {
  return {
    close,
    decision: "undecided",
    anchor: "first",
    filingRead: false,
    closeRead: false,
    laterGroveMark: false,
  };
}
export function startIpoWalkthrough() {
  try {
    sessionStorage.removeItem(walkthroughStorageName);
  } catch {
    /* Storage is optional in the catalogue. */
  }
}
export function useIpoWalkthrough(active: boolean, step: Step) {
  // A named index example carries its own synthetic progress in its links.
  // Back, reload and opening a link in another tab can replay the same screen.
  const sample = active ? ipoExampleParams() : null;
  const persistent = active && !sample;
  const [state, setState] = useState<IpoState>(() => {
    if (persistent) {
      try {
        const stored = Walkthrough.safeParse(
          JSON.parse(sessionStorage.getItem(walkthroughStorageName) ?? "null"),
        );
        if (stored.success) return stored.data;
      } catch {
        /* An unavailable store starts a fresh walkthrough. */
      }
    }
    return initialIpo(step === "watch" ? "awaiting" : "first");
  });
  useEffect(() => {
    if (persistent) {
      try {
        sessionStorage.setItem(walkthroughStorageName, JSON.stringify(state));
      } catch {
        /* The live walkthrough still works in memory. */
      }
    }
  }, [persistent, state]);

  const first = initialIpo("first");
  const overrides =
    sample &&
    Object.fromEntries(
      Array.from(sample, ([key, value]) => [
        key,
        value === "true" ? true : value === "false" ? false : value,
      ]),
    );
  const current = sample
    ? Walkthrough.catch(first).parse({ ...first, ...overrides })
    : state;

  function update(
    action: SetStateAction<IpoState>,
    destination?: string,
    replace = false,
  ) {
    let url = destination;
    if (sample) {
      const next = typeof action === "function" ? action(current) : action;
      const params = new URLSearchParams(firstCloseExample);
      for (const key of Walkthrough.keyof().options) {
        if (next[key] !== first[key]) params.set(key, String(next[key]));
      }
      const path = (destination ?? location.hash).split("?")[0];
      url = path + "?" + params.toString();
    } else setState(action);
    if (url) {
      if (replace || !destination) location.replace(url);
      else location.hash = url;
    }
  }

  return [current, update] as const;
}

export function sampleIssuer() {
  const defaults = { company: "Cedar Robotics", ticker: "CDR" };
  if (!["127.0.0.1", "localhost"].includes(location.hostname)) return defaults;
  const query = new URLSearchParams(location.search);
  const issuer = z
    .object({
      company: z
        .string()
        .max(60)
        .regex(/^[A-Za-z][A-Za-z .-]*$/u),
      ticker: z.string().regex(/^[A-Z]{1,5}$/u),
    })
    .safeParse({ company: query.get("company"), ticker: query.get("ticker") });
  return issuer.success ? issuer.data : defaults;
}

const watchSteps = {
  unread: "watch",
  decisions: "watch-decisions",
  all: "watch-all",
} as const;

export function IpoWatch({
  step,
  state,
  update,
  restart,
  headingRef,
  reviewHref,
}: {
  step: WatchStep;
  state: IpoState;
  update: (patch: Partial<IpoState>, destination?: string) => void;
  restart: () => void;
  headingRef: RefObject<HTMLHeadingElement | null>;
  reviewHref: string;
}) {
  const { company, ticker } = sampleIssuer();
  const hasClose = state.close !== "awaiting";
  const pending = hasClose && state.decision === "undecided";
  const filter =
    step === "watch-decisions"
      ? "decisions"
      : step === "watch-all"
        ? "all"
        : "unread";
  const decisions = filter === "decisions";
  const rows: ("filing" | "close")[] = hasClose
    ? ["close", "filing"]
    : ["filing"];
  const triage = watchTriage(
    rows,
    filter,
    (row) => row === "close" && pending,
    (row) => (row === "close" ? state.closeRead : state.filingRead),
  );
  const showClose = triage.visible.includes("close");
  const showFiling = triage.visible.includes("filing");
  // Only the checked-in issuer has a source document for this quote.
  const closeSource =
    company === "Cedar Robotics" && ticker === "CDR"
      ? "/ui/sources/cedar-robotics-first-close.html"
      : null;
  return (
    <>
      <Screen className="catalogue-stack">
        <TextLink href="#journeys">All journeys</TextLink>
        <CaptureControls key={step}>
          {!hasClose ? (
            <Button
              onClick={() => {
                update(
                  { close: "first" },
                  href("closing-price", "watch-decisions"),
                );
              }}
            >
              Preview first close
            </Button>
          ) : (
            <Button tone="quiet" onClick={restart}>
              Restart Watch walkthrough
            </Button>
          )}
        </CaptureControls>
        {/* @journey-screen ipo-watch | Updates and decision filters */}
        <PortfolioWatchScreen
          filter={filter}
          unreadCount={triage.unreadCount}
          bulkRead={{
            count: triage.eligibleUnread.length,
            onMarkRead: () =>
              update({
                ...(triage.eligibleUnread.includes("filing") && {
                  filingRead: true,
                }),
                ...(triage.eligibleUnread.includes("close") && {
                  closeRead: true,
                }),
              }),
          }}
          decisionCount={Number(pending)}
          headingRef={headingRef}
          onFilterChange={(filter) => {
            window.location.hash = href("closing-price", watchSteps[filter]);
          }}
        >
          {showClose || showFiling ? (
            <div className="watch-news-list">
              {showClose && (
                /* @journey ipo-watch | First public close */
                <WatchReportRow
                  label="First public close"
                  company={company}
                  source={`${ticker} · First public close`}
                  headline={`${company} closes at ${money(close(false))}/share`}
                  link={
                    closeSource
                      ? { href: closeSource, kind: "document" }
                      : undefined
                  }
                  summary={
                    pending
                      ? "2 eligible positions"
                      : state.decision === "follow"
                        ? "Both positions follow the close"
                        : "Both positions kept their prior sources"
                  }
                  dates={
                    <>
                      Trading date{" "}
                      <time dateTime={closingDate(false)}>
                        {formatDate(closingDate(false))}
                      </time>
                    </>
                  }
                  review={
                    pending
                      ? {
                          label: "Review valuation",
                          href: reviewHref,
                          accessibleLabel: `Review valuation for ${company}`,
                        }
                      : undefined
                  }
                  actions={
                    <WatchReadAction
                      pending={pending}
                      read={state.closeRead}
                      onReadChange={(closeRead) => update({ closeRead })}
                    />
                  }
                />
              )}
              {showFiling && (
                /* @journey closing-price-watch closing-price-watch-all | Filing news */
                <SampleWatchFiling
                  company={company}
                  action={
                    <WatchReadAction
                      pending={false}
                      read={state.filingRead}
                      onReadChange={(filingRead) => update({ filingRead })}
                    />
                  }
                />
              )}
            </div>
          ) : decisions ? (
            /* @journey closing-price-watch-decisions | No decisions pending */
            <EmptyState
              className="watch-updates-empty"
              compact
              headingAs="h4"
              icon={null}
              actions={
                state.decision === "follow" && (
                  <TextLink href={href("closing-price")}>
                    View Holdings
                  </TextLink>
                )
              }
              title="No decisions needed"
            >
              {state.decision === "follow"
                ? `Grove SPV and Summit SPV both follow ${ticker}’s closing price.`
                : state.decision === "keep"
                  ? "Both positions kept their prior valuation sources."
                  : "The first public close will be available to review here."}
            </EmptyState>
          ) : (
            /* @journey closing-price-watch | No unread updates */
            <WatchUnreadEmptyState />
          )}
        </PortfolioWatchScreen>
      </Screen>
    </>
  );
}

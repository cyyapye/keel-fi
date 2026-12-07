import { useCallback, useRef, type ReactNode, type RefObject } from "react";
import {
  ActionGroup,
  Button,
  EmptyState,
  PageHeader,
  SectionHeader,
} from "@keel/ui";

export type WatchFilter = "unread" | "decisions" | "all";

const headings = {
  unread: "Unread news",
  decisions: "Decisions needed",
  all: "All updates",
};

/** Read history is independent of the decision which keeps an update in Unread. */
export function watchTriage<T>(
  items: readonly T[],
  filter: WatchFilter,
  needsDecision: (item: T) => boolean,
  isRead: (item: T) => boolean,
) {
  const decisions = items.filter(needsDecision);
  const eligibleUnread = items.filter(
    (item) => !needsDecision(item) && !isRead(item),
  );
  const unread = items.filter((item) => needsDecision(item) || !isRead(item));
  return {
    decisions,
    eligibleUnread,
    unreadCount: unread.length,
    visible:
      filter === "all" ? items : filter === "decisions" ? decisions : unread,
  };
}

export function WatchReadAction({
  pending,
  read,
  onReadChange,
}: {
  pending: boolean;
  read: boolean;
  onReadChange: (read: boolean) => void;
}) {
  if (pending) return null;
  return (
    <Button tone="quiet" onClick={() => onReadChange(!read)}>
      {read ? "Mark unread" : "Mark read"}
    </Button>
  );
}

export function WatchReviewBoundary() {
  return (
    <p className="catalogue-note">
      Reading news does not change a holding. Financial changes have their own
      review.
    </p>
  );
}

export function WatchUnreadEmptyState() {
  return (
    <EmptyState title="No unread updates">
      Read news is available in All updates.
    </EmptyState>
  );
}

export function PortfolioWatchScreen({
  filter,
  unreadCount,
  decisionCount,
  bulkRead,
  onFilterChange,
  headingRef,
  children,
}: {
  filter: WatchFilter;
  unreadCount: number;
  decisionCount: number;
  bulkRead?: { count: number; onMarkRead: () => void };
  onFilterChange: (filter: WatchFilter) => void;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  children: ReactNode;
}) {
  const unreadButton = useRef<HTMLButtonElement>(null);
  const bindHeading = useCallback(
    (section: HTMLElement | null) => {
      if (!headingRef) return;
      // IPO route navigation restores focus to the PageHeader's actual heading.
      const heading = section?.querySelector("h1") ?? null;
      if (heading) heading.tabIndex = -1;
      headingRef.current = heading;
    },
    [headingRef],
  );
  const filters = [
    ["unread", `Unread (${unreadCount})`],
    ["decisions", `Decisions (${decisionCount})`],
    ["all", "All updates"],
  ] as const;
  return (
    <section
      ref={bindHeading}
      className="watch-screen"
      aria-label="Watch updates"
    >
      <PageHeader
        title="Portfolio Watch"
        description="Public news and updates for your private holdings."
      />
      <SectionHeader
        className="watch-updates-heading"
        title={headings[filter]}
        action={
          <ActionGroup wrap>
            <ActionGroup
              aria-label="Filter updates"
              className="catalogue-watch-filters"
              role="group"
              style={{ maxWidth: "100%" }}
              wrap
            >
              {filters.map(([key, label]) => (
                <Button
                  key={key}
                  ref={key === "unread" ? unreadButton : undefined}
                  size="compact"
                  aria-pressed={filter === key}
                  onClick={() => onFilterChange(key)}
                >
                  {label}
                </Button>
              ))}
            </ActionGroup>
            {filter === "unread" && bulkRead && bulkRead.count >= 2 && (
              <Button
                size="compact"
                tone="quiet"
                onClick={() => {
                  unreadButton.current?.focus();
                  bulkRead.onMarkRead();
                }}
              >
                Mark {bulkRead.count} updates read
              </Button>
            )}
          </ActionGroup>
        }
      />
      {children}
    </section>
  );
}

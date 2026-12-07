import { ActionGroup, Button, ButtonLink } from "@keel/ui";
import type { ReactNode } from "react";

type WatchReview =
  | { label: string; onClick: () => void }
  | { label: string; href: string; accessibleLabel: string };

function WatchReviewAction({ review }: { review: WatchReview }) {
  if ("href" in review) {
    return (
      <ButtonLink
        className="watch-review-action"
        href={review.href}
        aria-label={review.accessibleLabel}
      >
        {review.label}
      </ButtonLink>
    );
  }
  return <Button onClick={review.onClick}>{review.label}</Button>;
}

export function WatchReportRow({
  label,
  company,
  source,
  status,
  headline,
  link,
  summary,
  dates,
  review,
  actions,
  children,
}: {
  label?: string;
  company: string;
  source: string;
  status?: string | undefined;
  headline: string;
  link?: { href: string; kind: "report" | "document" } | undefined;
  summary?: ReactNode;
  dates: ReactNode;
  review?: WatchReview | undefined;
  actions: ReactNode;
  children?: ReactNode;
}) {
  return (
    <article className="watch-news-row" aria-label={label ?? headline}>
      <div className="watch-news-content">
        <p className="watch-news-meta">
          <strong>{company}</strong> · {source}
          {status && <span className="watch-decision-label">{status}</span>}
        </p>
        <h3>
          {link ? (
            <ButtonLink
              className={
                link.kind === "document" ? "watch-source-headline" : undefined
              }
              href={link.href}
              target="_blank"
              rel="noreferrer"
              tone="plain"
            >
              {headline}
            </ButtonLink>
          ) : (
            headline
          )}
        </h3>
        {summary != null && <p className="watch-news-summary">{summary}</p>}
        <p className="watch-news-dates">{dates}</p>
        {children}
      </div>
      <ActionGroup className="watch-news-actions" wrap>
        {review && <WatchReviewAction review={review} />}
        {actions}
      </ActionGroup>
    </article>
  );
}

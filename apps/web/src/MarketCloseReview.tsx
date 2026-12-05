import { useState } from "react";
import {
  ActionGroup,
  Badge,
  Button,
  LoadingStatus,
  Notice,
  Screen,
  TextLink,
} from "@keel/ui";
import {
  dailyCloseProvider,
  type MarketReview,
} from "@keel/domain/market-close";
import { useMarketReviews } from "./use-market-reviews";
import { requestKeel } from "./api-request";
import { decimal } from "./decimal-input";
import { formatSharePrice } from "./format";
import { ClosingPriceComparison } from "./ClosingPriceComparison";

export function MarketReviewLink({
  review,
  from = "holdings",
  compact = false,
}: {
  review: MarketReview;
  from?: "watch" | "holdings";
  compact?: boolean;
}) {
  return (
    <TextLink
      href={`/${from}?valuation=${encodeURIComponent(review.exposureId)}`}
      aria-label={`${compact ? "Change source" : "Review valuation"} for ${review.name}`}
      className={compact ? "" : "valuation-review-chip"}
    >
      {compact ? (
        "Change source"
      ) : (
        <Badge tone="accent">Review valuation</Badge>
      )}
    </TextLink>
  );
}
export function MarketCloseReview({
  id,
  from,
}: {
  id: string;
  from: "watch" | "holdings";
}) {
  const scope =
    new URLSearchParams(window.location.search).get("scope") === "active"
      ? "active"
      : undefined;
  const {
    reviews,
    observations,
    error: readError,
  } = useMarketReviews(id, scope, true);
  const observation = observations.find((row) => row.exposureId === id);
  const review = reviews?.find((r) => r.exposureId === id);
  const [draft, setDraft] = useState<{
    token: string;
    choice: "follow" | "keep";
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const holdingsHref = `/holdings?exposure=${encodeURIComponent(id)}`;
  const back = from === "watch" ? "/watch?filter=decisions" : holdingsHref;
  async function save(choice: "follow" | "keep") {
    if (!review || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await requestKeel(
        `/api/exposure-closes/${encodeURIComponent(id)}/decision`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            choice,
            scope,
            ...(choice === "follow" &&
              review.positions.some((p) => p.proxyBasis) && {
                acceptProxyBasis: true,
              }),
            token: review.token,
            requestId: crypto.randomUUID(),
          }),
        },
      );
      if (!res.ok)
        throw new Error(
          res.status === 409
            ? "This valuation changed. Reload to review the latest figures."
            : "Keel could not confirm the save. Reload to check the decision.",
        );
      window.location.assign(
        from === "watch"
          ? `/watch?filter=decisions&reviewed=${encodeURIComponent(id)}`
          : holdingsHref,
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "The valuation could not be saved.",
      );
      setBusy(false);
    }
  }
  const following = review?.choice === "follow";
  const choice =
    draft && draft.token === review?.token
      ? draft.choice
      : (review?.choice ?? "follow");
  return (
    <Screen>
      <TextLink href={back}>
        Back to {from === "watch" ? "Portfolio Watch" : "Holdings"}
      </TextLink>
      {readError ? (
        <Notice tone="error">{readError}</Notice>
      ) : !reviews ? (
        <LoadingStatus>Loading valuation</LoadingStatus>
      ) : !review ? (
        <p>No eligible positions for this closing price.</p>
      ) : (
        <>
          <ClosingPriceComparison
            choice={choice}
            disabled={busy}
            onChoiceChange={(value) => {
              setDraft({ token: review.token, choice: value });
              setError("");
            }}
            observation={observation}
            dailyClose={Boolean(dailyCloseProvider(review.quote))}
            company={review.name}
            ticker={review.quote.ticker}
            shareClass={review.quote.shareClass}
            price={formatSharePrice(review.quote.priceMicros)}
            date={review.quote.date}
            following={following}
            positions={review.positions.map((p) => ({
              id: p.id,
              name: p.name,
              shares: decimal(p.quantityMicros, 6),
              proxyBasis: p.proxyBasis,
              privateClasses: p.privateClasses,
              closeMinor: p.valueMinor,
              priorMinor: p.previousMinor,
              priorSource: p.previousSource,
            }))}
          />
          {error && <Notice tone="error">{error}</Notice>}
          <ActionGroup wrap>
            <Button
              tone="primary"
              disabled={busy}
              onClick={() => {
                if (choice === review.choice) window.location.assign(back);
                else void save(choice);
              }}
            >
              {busy
                ? "Saving…"
                : `${choice === "follow" ? `Follow ${review.quote.ticker}` : following ? "Restore sources" : "Keep sources"} for ${review.positions.length} ${review.positions.length === 1 ? "position" : "positions"}`}
            </Button>
          </ActionGroup>
        </>
      )}
    </Screen>
  );
}

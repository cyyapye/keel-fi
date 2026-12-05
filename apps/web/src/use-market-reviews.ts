import { useEffect, useState } from "react";
import {
  MarketCloseReadSchema,
  MarketReviewSchema,
  type ObservedDailyClose,
  type MarketReview,
} from "@keel/domain/market-close";
import { requestKeel } from "./api-request";
export function useMarketReviews(
  id?: string | null,
  scope?: "active",
  includeObservations = false,
) {
  const [reviews, setReviews] = useState<MarketReview[] | null>(null);
  const [observations, setObservations] = useState<ObservedDailyClose[]>([]);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (id === null) return;
    const controller = new AbortController();
    async function read() {
      try {
        const query = new URLSearchParams();
        if (scope) query.set("scope", scope);
        if (includeObservations) query.set("observations", "1");
        const path = id
          ? "/api/exposure-closes/" + encodeURIComponent(id)
          : "/api/exposure-closes";
        const response = await requestKeel(
          path + (query.size ? "?" + query.toString() : ""),
          {
            signal: controller.signal,
          },
        );
        if (!response.ok)
          throw new Error(
            "Closing-price reviews could not be loaded. Reload to try again.",
          );
        const data: unknown = await response.json();
        const result = includeObservations
          ? MarketCloseReadSchema.parse(data)
          : {
              reviews: MarketReviewSchema.array().parse(data),
              observations: [],
            };
        if (!controller.signal.aborted) {
          setReviews(result.reviews);
          setObservations(result.observations);
          setError("");
        }
      } catch (err) {
        if (!controller.signal.aborted)
          setError(
            err instanceof Error
              ? err.message
              : "Closing-price reviews are unavailable.",
          );
      }
    }
    void read();
    const visible = () => {
      if (document.visibilityState === "visible") void read();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", visible);
    };
  }, [id, revision, scope, includeObservations]);
  return {
    reviews,
    observations,
    error,
    refresh: () => setRevision((n) => n + 1),
  };
}

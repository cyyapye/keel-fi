import { useMemo, useState, useRef } from "react";
import type {
  PublicCompanyLinkCatalog,
  PublicCompanyLinkReview,
} from "../../packages/domain/src/public-company-links";

export function useSampleIssuerReview({
  exposureId,
  companyId,
  companyName,
  securityName,
  reason,
  sampleFiling,
  sourceTitle,
}: {
  exposureId: string;
  companyId: string;
  companyName: string;
  securityName: string;
  reason: string;
  sampleFiling: string;
  sourceTitle: string;
}) {
  const [catalog, setCatalog] = useState<PublicCompanyLinkCatalog>({
    companies: [
      { id: companyId, name: companyName },
      { id: "demo-orchard", name: "Orchard Industries" },
    ],
    securities: [
      {
        exposureId,
        name: securityName,
        positionCount: 2,
        companyId: null,
        reviewId: null,
      },
    ],
  });
  const snapshot = useRef(catalog);
  const actions = useMemo(() => {
    const save = (companyId: string) => {
      const receipt = {
        id: crypto.randomUUID(),
        exposureId,
        companyId,
        reviewedAt: "2026-09-02T12:00:00.000Z",
      };
      const next = {
        ...snapshot.current,
        securities: snapshot.current.securities.map((item) => ({
          ...item,
          companyId,
          reviewId: receipt.id,
        })),
      };
      snapshot.current = next;
      setCatalog(next);
      return receipt;
    };
    return {
      load: () => Promise.resolve(snapshot.current),
      recommend: () =>
        Promise.resolve({
          id: "demo-issuer-recommendation",
          exposureId,
          status: "recommended" as const,
          companyId,
          companyName,
          reason,
          sourceUrl: sampleFiling,
          sourceTitle,
        }),
      approve: (recommendationId: string) => {
        if (recommendationId !== "demo-issuer-recommendation")
          throw new Error("Check the recommendation again.");
        return Promise.resolve(save(companyId));
      },
      review: (input: PublicCompanyLinkReview) => {
        if (
          input.exposureId !== exposureId ||
          input.expectedReviewId !== snapshot.current.securities[0]?.reviewId
        ) {
          throw new Error(
            "Company evidence changed. Check the recommendation again.",
          );
        }
        return Promise.resolve(save(input.companyId));
      },
    };
  }, [companyId, companyName, exposureId, reason, sampleFiling, sourceTitle]);
  return { catalog, actions };
}

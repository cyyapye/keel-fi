import { useCallback, useState } from "react";
import { TopHoldingsPanel } from "../../apps/web/src/PortfolioSnapshot";
import {
  ExposureSection,
  ExposureView,
  type ExposureTab,
} from "../../apps/web/src/InvestmentHoldings";
import {
  ownershipSnapshot,
  ownershipView,
  primaryExposure,
  primaryPosition,
} from "./ownership-entry-fixture";

const companyPath = "#journeys/company";
const positionPath = "#journeys/position";
const openablePositions = new Set([primaryPosition]);
const positionLimits = new Map<string, number>();
// These synthetic, fully resolved positions fit on one page.
const unavailableAction = () => {};

export function OwnershipChart() {
  return (
    <TopHoldingsPanel
      snapshot={ownershipSnapshot}
      onViewExposure={(id) => {
        location.hash =
          id === primaryExposure
            ? companyPath
            : companyPath + "?exposure=" + encodeURIComponent(id);
      }}
      onViewHoldings={() => {
        location.hash = companyPath + "?view=all";
      }}
    />
  );
}

export function OwnershipExposures() {
  const query = new URLSearchParams(location.hash.split("?")[1]);
  const exposureId =
    query.get("view") === "all"
      ? null
      : (query.get("exposure") ?? primaryExposure);
  const [open, setOpen] = useState(
    () => new Set(exposureId ? [exposureId] : []),
  );
  const [tab, setTab] = useState<ExposureTab>("all");
  const [descending, setDescending] = useState(true);
  const toggle = useCallback((id: string, expanded: boolean) => {
    setOpen((previous) => {
      if (previous.has(id) === expanded) return previous;
      const next = new Set(previous);
      if (expanded) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  return (
    <ExposureSection data={ownershipView}>
      <ExposureView
        data={ownershipView}
        holdings={[]}
        market={{ reviews: [], observations: [], error: "" }}
        activeTab={tab}
        onTabChange={setTab}
        openExposureIds={open}
        onExposureOpenChange={toggle}
        requestedExposure={
          exposureId
            ? { type: "exposure", exposureId, focusTarget: "group" }
            : null
        }
        openableHoldingIds={openablePositions}
        positionHref={() => positionPath}
        onOpenHolding={() => {
          location.hash = positionPath;
        }}
        searchMatches={null}
        searchQuery=""
        sortDirection={descending ? "descending" : "ascending"}
        onSortChange={() => setDescending((value) => !value)}
        visibleExposureCount={ownershipView.exposureView.exposures.length}
        visiblePositionCounts={positionLimits}
        onLoadMoreExposures={unavailableAction}
        onLoadMorePositions={unavailableAction}
        exposureReviewState={{
          version: 2,
          positions: [],
          companies: [],
          exactBatch: {
            revision: "0".repeat(64),
            positionCount: 0,
            companyCount: 0,
            existingCompanyCount: 0,
            newCompanyCount: 0,
            excludedPositionCount: 0,
          },
        }}
        exposureReviewPositionId={null}
        exposureReviewError={null}
        exposureReviewBusyPositionId={null}
        exposureReviewBatchBusy={false}
        exposureReviewBatchError={null}
        resolutionFeedback={null}
        onApplyExactBatch={unavailableAction}
        onBeginExposureReview={unavailableAction}
        onSubmitExposureReview={unavailableAction}
        onCancelExposureReview={unavailableAction}
      />
    </ExposureSection>
  );
}

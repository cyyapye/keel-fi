import { useEffect, useMemo, useRef } from "react";
import { Screen } from "@keel/ui";
import { LegacyHoldingDetailWorkspace } from "../../apps/web/src/App";
import { HoldingPositionBack } from "../../apps/web/src/HoldingPositionFrame";
import {
  InvestmentHistory,
  type HistoryView,
} from "../../apps/web/src/InvestmentHistory";
import { PositionCompanyGrouping } from "../../apps/web/src/PositionCompanyGrouping";
import { PublicCompanyLinkEditor } from "../../apps/web/src/PublicCompanyLinkEditor";
import {
  brokeragePositions,
  primaryExposure,
  primaryPosition,
} from "./ownership-entry-fixture";
import { ownershipHistoryRequest } from "./ownership-history-fixture";
import { useSampleIssuerReview } from "./sample-issuer-review";
type Step = "position" | "activity" | "lots";
function path(step: Step, positionId: string, action?: "account" | "group") {
  const query = new URLSearchParams();
  if (positionId !== primaryPosition) query.set("position", positionId);
  if (action) query.set("view", action);
  return "#journeys/" + step + (query.size ? "?" + query.toString() : "");
}
const positionHref = (id: string) => path("position", id);

export function OwnershipPosition({
  step,
  missingLots,
}: {
  step: Step;
  missingLots: boolean;
}) {
  const query = new URLSearchParams(location.hash.split("?")[1]);
  const holding =
    brokeragePositions.find((p) => p.id === query.get("position")) ??
    brokeragePositions[0]!;
  const grouping = query.get("view") === "group";
  const active: HistoryView =
    step === "lots"
      ? "lots"
      : step === "activity" && query.get("view") === "account"
        ? "account"
        : "activity";
  const host = useRef<HTMLDivElement>(null);
  const request = useMemo(
    () => ownershipHistoryRequest(holding.id, missingLots),
    [holding.id, missingLots],
  );
  const { catalog, actions } = useSampleIssuerReview({
    exposureId: primaryExposure,
    companyId: "demo-northstar",
    companyName: "Northstar Robotics",
    securityName: "NSTR · Northstar Robotics",
    reason: "The brokerage statement names Northstar Robotics as the issuer.",
    sampleFiling: "/ui/sources/northstar-brokerage-a-statement.html",
    sourceTitle: "Northstar Robotics · Brokerage statement",
  });
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const selector = grouping
      ? ".entity-review__navigation a"
      : step === "position"
        ? "#holding-detail-title"
        : '[role="tab"][aria-selected="true"]';
    const focus = () => {
      const target = element.querySelector<HTMLElement>(selector);
      if (!target) return false;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center" });
      return true;
    };
    if (focus()) return;
    const observer = new MutationObserver(() => {
      if (focus()) observer.disconnect();
    });
    observer.observe(element, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-selected"],
    });
    return () => observer.disconnect();
  }, [step, holding.id, grouping, active]);
  const setView = (view: HistoryView) => {
    location.hash = path(
      view === "lots" ? "lots" : "activity",
      holding.id,
      view === "account" ? "account" : undefined,
    );
  };
  return (
    <div ref={host}>
      {grouping ? (
        /* @journey position activity lots | Review company link */
        <PublicCompanyLinkEditor
          exposureId={primaryExposure}
          returnPositionId={holding.id}
          positionHref={path(step, holding.id)}
          actions={actions}
        />
      ) : (
        /* @journey position activity lots | Holdings screen */
        <Screen className="holdings-screen">
          {/* @journey position activity lots | Back to Holdings */}
          <HoldingPositionBack href="#journeys/company">
            Back to holdings
          </HoldingPositionBack>
          {/* @journey-screen position activity lots | Brokerage position | Button Collapsible CollapsibleTrigger CollapsibleContent DisclosureIndicator DataList DataItem TextLink */}
          <LegacyHoldingDetailWorkspace
            key={holding.id}
            holding={holding}
            isBrokerage
            related={brokeragePositions
              .filter((p) => p.id !== holding.id)
              .map((p) => ({
                id: p.id,
                entityId: p.ownerLabel,
                label: p.ownerLabel,
              }))}
            positionHref={positionHref}
            onValueAccepted={async () => {}}
            companyGroupingAction={
              /* @journey position activity lots | Company grouping */
              <PositionCompanyGrouping
                href={path(step, holding.id, "group")}
                positionCount={brokeragePositions.length}
                linked={Boolean(catalog.securities[0]?.companyId)}
              />
            }
            historyPanel={
              /* @journey position activity lots | Activity and Tax lots tabs */
              <InvestmentHistory
                key={String(missingLots)}
                positionId={holding.id}
                view={active}
                onViewChange={setView}
                request={request}
              />
            }
          />
        </Screen>
      )}
    </div>
  );
}

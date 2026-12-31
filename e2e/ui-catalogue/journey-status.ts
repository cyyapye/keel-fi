// Status describes the product behavior shown by the fixture. An approval to
// build a catalogue example does not authorize its adoption in the app.
import { valuationRoute } from "./valuation-scenarios";

type StepStatus = {
  detail: string;
  evidence: string;
  proposalNote?: string;
} & (
  | { stage: "Proposal" | "Shipped" }
  | { stage: "Approved for implementation"; approvalSha256: string }
);

function shipped(
  detail: string,
  evidence: string,
  proposalNote?: string,
): StepStatus {
  return {
    stage: "Shipped",
    detail,
    evidence,
    ...(proposalNote && { proposalNote }),
  };
}
function proposal(detail: string, evidence: string): StepStatus {
  return { stage: "Proposal", detail, evidence };
}

const app = "apps/web/src/App.tsx";
const watchProposal =
  "Watch lets you mark one update as read at a time. This proposal lets you mark several at once and keeps pending decisions unread.";
const holdings = "apps/web/src/InvestmentHoldings.tsx";
const history = "apps/web/src/InvestmentHistory.tsx";
const access = "apps/web/src/AppAccess.tsx";
const gp = "apps/web/src/HoldingValuation.tsx";
const obligations = shipped(
  "To review and Reviewed share the app’s payment choices, planning comparison, pause and saved review. Examples use synthetic statements.",
  "apps/web/src/ObligationReview.tsx",
);
export const evidenceProposalRoute = "evidence-review/proposals/apply-ignore";
export const alderWatchRoute =
  "watch/anthropic-alder-spv-i-quarterly-statement";
const simplifiedEvidence: StepStatus = {
  stage: "Approved for implementation",
  detail:
    "Approved for one mapped position report. Apply and Ignore are demonstrated here with synthetic data.",
  evidence: "docs/product/ui-library.md",
  approvalSha256:
    "0ccde30ba8feb7144d69218cd21ac2e21edd8fc992b2860a9a5c2bf9edbed523",
};

const runway: StepStatus = {
  stage: "Approved for implementation",
  detail:
    "Runway v7 uses the application workspace with synthetic balances, exchange rates and temporary scenario saves.",
  evidence: "apps/web/src/Runway.tsx",
  approvalSha256:
    "ad6a2abeef5668e333ed8f2a2218cad9fadeca9613df918bb497325ae15ea9ef",
};

const byId: Readonly<Record<string, StepStatus | undefined>> = {
  runway,
  "runway-spending": runway,
  "runway-companies": runway,
  "runway-holdings": runway,
  "baseline-refresh": shipped(
    "Holdings updates the liquid assets counted toward the financial independence target.",
    app,
  ),
  "baseline-exceptions": shipped(
    "Review which holdings and cash count toward the financial independence target.",
    "apps/web/src/PortfolioBaselineReconciliation.tsx",
  ),
  "observed-burn": shipped(
    "Prepare a runway draft in Scenarios, explicitly save it, and follow a later burn decision from Overview.",
    "apps/web/src/PlanInputsEditor.tsx",
  ),
  "cash-history": shipped(
    "Inspect an account’s recorded balance changes in Holdings.",
    "apps/web/src/CashHoldings.tsx",
  ),
  "portfolio-performance": shipped(
    "Compare open holdings and strict returns, private TVPI and DPI.",
    "apps/web/src/PortfolioSnapshot.tsx",
  ),
  "net-worth": shipped(
    "Inspect a recorded balance and its change since the selected range began.",
    "apps/web/src/WealthChart.tsx",
  ),
  portfolio: shipped(
    "Open a company exposure from Overview.",
    "apps/web/src/PortfolioSnapshot.tsx",
  ),
  company: shipped(
    "Inspect the separate positions in a Holdings exposure group.",
    holdings,
  ),
  position: shipped("Open the selected position and its activity.", app),
  activity: shipped(
    "Read position or account activity in the holding’s Activity tab.",
    history,
  ),
  lots: shipped(
    "Inspect reported lots in the position’s Tax lots tab.",
    history,
  ),
  "holdings-total": shipped(
    "Reconcile the total across legal positions and underlying exposures.",
    holdings,
  ),
  "holding-detail": shipped(
    "Review remaining value, carry and net distributions on a single SPV.",
    "apps/web/src/SpvHoldingDetail.tsx",
  ),
  "holdings-total-position": shipped(
    "Review net invested and the selected valuation on the legal position.",
    "apps/web/src/SpvHoldingDetail.tsx",
  ),
  "holdings-total-valuation": shipped(
    "Add or change the position’s valuation. Saves apply only to this walkthrough.",
    gp,
  ),
  "planning-overview": shipped(
    "Compare current runway with the saved target and open the goal in Goals.",
    app,
  ),
  "planning-goal": shipped(
    "Preview the runway gap as you edit the target. Saves apply only to this walkthrough.",
    app,
  ),
  "planning-scenario": shipped(
    "Open Scenarios separately to compare planning assumptions. This example uses fixed results.",
    app,
  ),
  "planning-history": shipped(
    "Open Forecast History to inspect saved forecasts.",
    app,
  ),
  "evidence-watch": shipped(
    "Open a Watch update to review that report in Evidence.",
    app,
    watchProposal,
  ),
  "evidence-review": shipped(
    "Review the chosen report with the decisions available for its claim. The mapped example shows the approved value-first layout and a synthetic supporting statement.",
    "apps/web/src/WatchEvidenceReport.tsx",
  ),
  "evidence-scenario": shipped(
    "Inspect the reviewed report’s context in Scenarios.",
    app,
  ),
  [evidenceProposalRoute]: simplifiedEvidence,
  [alderWatchRoute]: proposal(
    "Explore synthetic updates for the single-position report.",
    "e2e/ui-catalogue/discovery-watch.tsx",
  ),
  [alderWatchRoute + "/review"]: proposal(
    "Review the fictional Alder statement and choose Apply or Ignore.",
    "e2e/ui-catalogue/discovery-watch.tsx",
  ),
  "obligations-proposal": obligations,
  "obligations-review": obligations,
  "obligations-impact": obligations,
  "source-updates-sources": proposal(
    "Open a position’s selected value directly from the accepted source report.",
    "apps/web/src/HoldingImportOutcome.tsx",
  ),
  "source-updates-outcome": proposal(
    "See why one position’s value changed or stayed the same. Keel already applies eligible updates to a followed GP total.",
    "packages/database/src/gp-reported-totals.ts",
  ),
  "source-updates-entities": shipped(
    "Inspect legal vehicles and ownership profiles in Holdings.",
    "apps/web/src/LegalEntities.tsx",
  ),
  "app-access-settings": shipped(
    "Inspect connected apps, API keys and their permissions. This walkthrough is read-only.",
    access,
  ),
  "app-access-consent": shipped(
    "Review an incoming connection request’s scope and lifetime. This walkthrough grants no access.",
    access,
  ),
  "app-access-lifecycle": shipped(
    "Inspect access lifetime and revocation. The examples here are read-only.",
    access,
  ),
};

const closeDecision = shipped(
  "Review the closing price and choose a valuation source for the eligible positions together.",
  "apps/web/src/MarketCloseReview.tsx",
);
const watch = shipped(
  "Inspect filing news and pending valuation decisions in Portfolio Watch. The feed is simulated.",
  "apps/web/src/PortfolioWatchMonitor.tsx",
  watchProposal,
);
const closeDetail = shipped(
  "Inspect the position’s current value, its GP evidence and any available closing price.",
  "apps/web/src/SpvHoldingDetail.tsx",
);
const gpDetail = shipped(
  "Inspect the individual position’s price source and valuation basis.",
  "apps/web/src/SpvHoldingDetail.tsx",
);
const gpReview = proposal(
  "A shorter GP source picker. Keel’s valuation editor already supports choosing a price source for a position.",
  gp,
);
const gpHoldings = proposal(
  "Show GP source changes in the Holdings summary. Keel already distinguishes a followed price from a one-time estimate.",
  gp,
);

export function journeyStepStatus(route?: string): StepStatus | undefined {
  if (!route) return;
  if (Object.hasOwn(byId, route)) return byId[route];
  if (route.startsWith(alderWatchRoute + "/review/"))
    return byId[alderWatchRoute + "/review"];
  const id = route.split("/")[0]!;
  const valuation = valuationRoute(id);
  if (!valuation) return Object.hasOwn(byId, id) ? byId[id] : undefined;
  const { scenario, step } = valuation;
  if (scenario === "closing-price") {
    if (step === "review" || step === "watch-review") return closeDecision;
    if (step === "watch" || step === "watch-decisions" || step === "watch-all")
      return watch;
    if (step === "holdings")
      return shipped(
        "Open the eligible exposure’s closing-price review from Holdings.",
        holdings,
      );
    return closeDetail;
  }
  if (step === "review") return gpReview;
  if (step !== "holdings") return gpDetail;
  return scenario === "gp-separate"
    ? shipped(
        "Inspect the separately reported marks for positions in one company.",
        holdings,
      )
    : gpHoldings;
}

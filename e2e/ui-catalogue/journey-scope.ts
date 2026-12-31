import {
  holdingsNavigation,
  navigation,
  pathForScreen,
} from "../../apps/web/src/app-navigation";
import { alderWatchRoute, evidenceProposalRoute } from "./journey-status";
import { valuationRoute } from "./valuation-scenarios";

type ProductScreen = (typeof navigation)[number]["id"] | "entities" | "sources";
export type JourneyScope = {
  kind:
    "Component excerpt" | "Walkthrough" | "Note" | "Proposal" | "Full screen";
  subject: string;
  screen: string;
  destination?: ProductScreen;
};

function capture(
  kind: JourneyScope["kind"],
  subject: string,
  screen: string,
  destination?: ProductScreen,
): JourneyScope {
  return { kind, subject, screen, ...(destination && { destination }) };
}

const position = capture(
  "Component excerpt",
  "Position summary and valuation",
  "Holding position",
  "holdings",
);
const watch = capture(
  "Walkthrough",
  "News and decision filters",
  "Portfolio Watch",
  "watch",
);
const observedBurn = capture(
  "Component excerpt",
  "Observed spending and plan inputs",
  "Scenarios",
  "scenarios",
);
export const monitoringScope = capture(
  "Component excerpt",
  "Plan versus actual",
  "Overview",
  "dashboard",
);

const fixed: Record<string, JourneyScope | undefined> = {
  [alderWatchRoute]: capture(
    "Proposal",
    "Single-position report feed",
    "Portfolio Watch",
    "watch",
  ),
  [alderWatchRoute + "/review"]: capture(
    "Proposal",
    "Alder Access SPV I statement",
    "Evidence Inbox",
    "evidence",
  ),
  "portfolio-performance": capture(
    "Component excerpt",
    "Portfolio snapshot, open holdings return and Performance basis",
    "Overview",
    "dashboard",
  ),
  "net-worth": capture(
    "Component excerpt",
    "Inspect net worth history by timeframe",
    "Overview",
    "dashboard",
  ),
  portfolio: capture(
    "Component excerpt",
    "Select a company bar in Top 10 holdings",
    "Overview",
    "dashboard",
  ),
  company: capture(
    "Component excerpt",
    "Open Brokerage A in the Northstar Robotics (NSTR) group",
    "Holdings",
    "holdings",
  ),
  position: capture(
    "Component excerpt",
    "Brokerage A position summary and history",
    "Holding position",
    "holdings",
  ),
  activity: capture(
    "Component excerpt",
    "Activity tab on the brokerage position",
    "Holding position",
    "holdings",
  ),
  lots: capture(
    "Component excerpt",
    "Tax lots tab on the brokerage position",
    "Holding position",
    "holdings",
  ),
  "holdings-total": capture(
    "Walkthrough",
    "Exposure and resolution views",
    "Holdings",
    "holdings",
  ),
  "holding-detail": capture(
    "Walkthrough",
    "SPV holding detail",
    "Holding position",
    "holdings",
  ),
  "holdings-total-position": position,
  "holdings-total-valuation": capture(
    "Component excerpt",
    "Edit the position’s valuation",
    "Holding valuation",
    "holdings",
  ),
  "cash-history": capture(
    "Component excerpt",
    "Cash accounts and balance history",
    "Holdings",
    "holdings",
  ),
  "baseline-refresh": capture(
    "Walkthrough",
    "Planning baseline refresh and result",
    "Holdings",
    "holdings",
  ),
  "baseline-exceptions": capture(
    "Component excerpt",
    "Planning baseline exceptions",
    "Holdings",
    "holdings",
  ),
  "observed-burn": observedBurn,
  runway: capture(
    "Full screen",
    "Cash policy and monthly sales",
    "Runway",
    "scenarios",
  ),
  "runway-spending": capture(
    "Full screen",
    "Recurring costs and currencies",
    "Runway",
    "scenarios",
  ),
  "runway-companies": capture(
    "Full screen",
    "Company growth and access",
    "Runway",
    "scenarios",
  ),
  "runway-holdings": capture(
    "Full screen",
    "Holdings left and scenario saves",
    "Runway",
    "scenarios",
  ),
  "planning-overview": capture(
    "Component excerpt",
    "Goal and runway meter",
    "Overview",
    "dashboard",
  ),
  "planning-goal": capture(
    "Component excerpt",
    "Goal draft and runway preview",
    "Goals",
    "goals",
  ),
  "planning-scenario": capture(
    "Walkthrough",
    "Compare planning assumptions",
    "Scenarios",
    "scenarios",
  ),
  "planning-history": capture(
    "Walkthrough",
    "Saved forecasts",
    "Forecast History",
    "history",
  ),
  "evidence-watch": watch,
  "evidence-review": capture(
    "Component excerpt",
    "Inbox header and report cards",
    "Evidence Inbox",
    "evidence",
  ),
  "evidence-scenario": capture(
    "Walkthrough",
    "Reviewed report in a scenario",
    "Scenarios",
    "scenarios",
  ),
  [evidenceProposalRoute]: capture(
    "Proposal",
    "Apply or ignore one mapped report",
    "Evidence Inbox",
    "evidence",
  ),
  "obligations-proposal": capture(
    "Walkthrough",
    "Next payment and balance",
    "Obligations",
    "obligations",
  ),
  "obligations-review": capture(
    "Walkthrough",
    "Review multiple accounts",
    "Obligations",
    "obligations",
  ),
  "obligations-impact": capture(
    "Walkthrough",
    "Saved decision and impact",
    "Obligations",
    "obligations",
  ),
  "source-updates-sources": capture(
    "Proposal",
    "Accepted source report",
    "Holding sources",
    "sources",
  ),
  "source-updates-outcome": capture(
    "Proposal",
    "Selected value after an import",
    "Holding import result",
    "sources",
  ),
  "source-updates-entities": capture(
    "Note",
    "Legal entity context",
    "Legal entities",
    "entities",
  ),
  "app-access-settings": capture(
    "Walkthrough",
    "Connected apps and API keys",
    "Settings",
    "settings",
  ),
  "app-access-consent": capture(
    "Walkthrough",
    "Requested permissions and expiry",
    "App authorization",
  ),
  "app-access-lifecycle": capture(
    "Walkthrough",
    "Access lifetime and revocation",
    "Settings",
    "settings",
  ),
};

export function journeyScope(route: string): JourneyScope | undefined {
  if (Object.hasOwn(fixed, route)) return fixed[route];
  if (route.startsWith(alderWatchRoute + "/review/"))
    return fixed[alderWatchRoute + "/review"];
  const id = route.split("/")[0]!;
  if (
    id === "cash-history" &&
    ["recent", "full"].includes(route.split("/")[1] ?? "")
  )
    return fixed[id];
  if (id === "evidence-review") return fixed[id];
  const valuation = valuationRoute(id);
  if (!valuation) return undefined;
  const { step, scenario } = valuation;
  if (step === "watch" || step === "watch-decisions" || step === "watch-all")
    return watch;
  if (step === "holdings")
    return capture(
      scenario === "closing-price" || scenario === "gp-separate"
        ? "Walkthrough"
        : "Proposal",
      "Exposure and price sources",
      "Holdings",
      "holdings",
    );
  if (step === "review" || step === "watch-review")
    return scenario === "closing-price"
      ? capture(
          "Walkthrough",
          "Review a closing price",
          "Closing-price review",
          "holdings",
        )
      : capture(
          "Proposal",
          "Choose a GP price source",
          "Holding valuation",
          "holdings",
        );
  return position;
}

export function productDestination(id: ProductScreen) {
  if (id === "entities" || id === "sources") {
    const entry = holdingsNavigation.find((item) => item.id === id)!;
    return { path: entry.path, label: entry.label };
  }
  return {
    path: pathForScreen(id),
    label: navigation.find((item) => item.id === id)!.label,
  };
}

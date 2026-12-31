import { referenceTitle } from "./component-references";
import { journeyScope } from "./journey-scope";
import {
  alderWatchRoute,
  evidenceProposalRoute,
  journeyStepStatus,
} from "./journey-status";
import { areas, steps } from "./journey-spec";
import { taskJourneys } from "./task-journey-spec";
import { scenarios, valuationDestinations } from "./valuation-scenarios";
import {
  clinicReport,
  financingReport,
  markReport,
} from "./watch-evidence-reports";

export type DiscoveryRoute = ReturnType<typeof route>;
export type DiscoveryGroup = {
  title: string;
  detail?: string;
  steps: DiscoveryRoute[];
  alternatives?: DiscoveryRoute[];
};
const areaNames = new Map<string, string>(
  areas.map(([id, title]) => [id, title]),
);
const entryAreas = new Map(
  taskJourneys.map((journey) => [
    journey.steps[0]!.id,
    journey.areas.map((area) => areaNames.get(area) ?? area),
  ]),
);
const searchAliases: Record<string, string[]> = {
  runway: [
    "Plan long-term runway",
    "Cash policy",
    "reserve",
    "replenishment",
    "monthly ledger",
    "Scenarios",
  ],
  "runway-spending": [
    "Scenarios",
    "Runway",
    "Spending",
    "itemized expenses",
    "FX",
    "currency",
    "inflation",
  ],
  "runway-companies": [
    "Scenarios",
    "Runway",
    "Companies",
    "growth",
    "access",
    "sale order",
    "distributions",
  ],
  "runway-holdings": [
    "Scenarios",
    "Runway",
    "Holdings left",
    "retention",
    "shares",
    "Exact figures",
    "save scenario",
  ],
  "portfolio-performance": [
    "Portfolio value",
    "Cost basis",
    "Strict return",
    "Private TVPI",
    "Private DPI",
  ],
  "net-worth": [
    "Wealth chart",
    "Networth",
    "History range",
    "1D 1W 1M 3M YTD All",
    "Hover",
    "Tap",
    "Arrow keys",
  ],
  portfolio: ["Company ownership journey", "Holdings"],
  "closing-price": ["Valuation sources"],
  "holdings-total": ["Reconcile holdings"],
  "holding-detail": [
    "Holdings",
    "SPV",
    "Return Story",
    "Received distributions",
    "Valuation",
  ],
  "closing-price-watch": ["IPO filing to first close"],
  "source-updates-sources": ["Sources"],
  "source-updates-entities": ["Legal entities"],
};
function route(id: string, label = referenceTitle(id)) {
  const scope = journeyScope(id)!;
  return {
    id,
    label,
    aliases: [...(entryAreas.get(id) ?? []), ...(searchAliases[id] ?? [])],
    screen: scope.screen,
    kind: scope.kind,
    subject: scope.subject,
    status: journeyStepStatus(id)!.stage,
  };
}
const report = (id: string, label: string) =>
  route("evidence-review/" + id, label);
const special: Record<
  string,
  Pick<DiscoveryGroup, "steps" | "alternatives">
> = {
  cash: {
    steps: [
      route("cash-history", "View cash accounts"),
      route("cash-history/recent", "View recent balances"),
      route("cash-history/full", "Open full history"),
    ],
  },
  evidence: {
    steps: [
      route("evidence-watch", "Browse portfolio updates"),
      report(markReport.id, "Review report · Horizon SPV statement"),
    ],
    alternatives: [
      route("evidence-review", "Evidence Inbox"),
      report(financingReport.id, "Review financing announcement"),
      report(clinicReport.id, "Inspect clinic news"),
      route("evidence-scenario"),
      route(evidenceProposalRoute),
      report("unavailable-report", "Unavailable report"),
    ],
  },
  planning: {
    steps: ["planning-overview", "planning-goal", "planning-history"].map(
      (id) => route(id),
    ),
    alternatives: [route("planning-scenario")],
  },
  "app-access": {
    steps: [route("app-access-settings")],
    alternatives: [route("app-access-consent"), route("app-access-lifecycle")],
  },
  baseline: {
    steps: [route("baseline-refresh")],
    alternatives: [route("baseline-exceptions")],
  },
  "source-updates": {
    steps: [route("source-updates-sources"), route("source-updates-outcome")],
    alternatives: [route("source-updates-entities")],
  },
};
export const discoveryGroups: DiscoveryGroup[] = [
  {
    title: "What do I own in this company?",
    steps: steps.map((item) => route(item.id, item.title)),
  },
  ...Object.entries(scenarios).map(([scenario, title]) => {
    const destinations = valuationDestinations.filter(
      (item) => item.scenario === scenario,
    );
    const mainIds =
      scenario === "closing-price"
        ? ["closing-price-watch", "closing-price-watch-review"]
        : [
            scenario,
            ...destinations
              .filter((item) => item.step === "review")
              .map((item) => item.id),
          ];
    return {
      title,
      steps: mainIds.map((id) =>
        route(
          id,
          id === "closing-price-watch"
            ? "Start from Portfolio Watch"
            : referenceTitle(id),
        ),
      ),
      alternatives: destinations
        .filter((item) => !mainIds.includes(item.id))
        .map((item) => route(item.id, referenceTitle(item.id))),
    };
  }),
  {
    title: "What counts toward my holdings total?",
    steps: [
      "holdings-total",
      "holdings-total-position",
      "holdings-total-valuation",
    ].map((id) => route(id)),
  },
  {
    title: "What is my return after carry?",
    steps: [route("holding-detail")],
  },
  {
    title: "Watch → Evidence",
    detail: "Anthropic · Alder Access SPV I",
    steps: [
      route(alderWatchRoute, "Browse portfolio updates"),
      route(alderWatchRoute + "/review", "Review report"),
    ],
  },
  ...taskJourneys.map((group) => ({
    title: group.title,
    ...(special[group.id] ?? {
      steps: group.steps.map((item) => route(item.id, item.title)),
    }),
  })),
];

export function searchJourneys(query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const phrase = terms.join(" ");
  const matches = (value: string) =>
    terms.every((term) => value.toLowerCase().includes(term));
  const groups = discoveryGroups
    .map((group) => {
      const include = (step: DiscoveryRoute) =>
        matches(
          [
            group.title,
            group.detail,
            step.label,
            step.screen,
            step.subject,
            step.kind,
            step.status,
            ...step.aliases,
          ].join(" "),
        );
      // Generic scope text can match sibling screens. Prefer the exact step label.
      const allSteps = [...group.steps, ...(group.alternatives ?? [])];
      const exact = allSteps.some((step) => matches(step.label));
      const proposal = allSteps.every((step) => step.status === "Proposal");
      const filter = (step: DiscoveryRoute) =>
        !terms.length ||
        (exact
          ? matches(step.label) ||
            step.aliases.some((alias) => alias.toLowerCase() === phrase)
          : include(step));
      return {
        ...group,
        proposal,
        steps: group.steps.filter(filter),
        alternatives: group.alternatives?.filter(filter) ?? [],
      };
    })
    .filter((group) => group.steps.length || group.alternatives.length);
  return { groups, searching: terms.length > 0 };
}

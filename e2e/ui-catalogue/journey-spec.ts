import { groups } from "./catalogue-manifest";

/** Reference metadata only. Financial fixtures belong to the browser catalogue. */
export const journeyVersion = {
  version: 1,
  sourceRevision: "06e63a7ea70873dfecf1f4d701163dae3bd49b9c",
  approvedProposalSha256:
    "2f8bf2dcf1620fc6fb3e36463f3890fc08912e5e631a3bfced2b607c4a341e9a",
} as const;
export const areas = [
  ["overview", "Overview", "See portfolio value, concentration and access."],
  ["goals", "Goals", "Set the outcomes planning should serve."],
  ["holdings", "Holdings", "Understand what you own and its evidence."],
  ["obligations", "Obligations", "Understand committed outflows."],
  ["watch", "Portfolio Watch", "Monitor portfolio developments."],
  ["evidence", "Evidence Inbox", "Review incoming evidence."],
  ["scenarios", "Scenarios", "Explore planning alternatives."],
  ["forecasts", "Forecast History", "Revisit recorded forecasts."],
  ["settings", "Settings", "Manage application configuration."],
] as const;
export const steps = [
  {
    id: "portfolio",
    title: "Overview",
    source: "apps/web/src/PortfolioSnapshot.tsx",
    trigger: "Select the Northstar Robotics bar in Top 10 holdings.",
    result: "Open the matching group in Holdings.",
    context: "The selected company opens inside the Holdings list.",
  },
  {
    id: "company",
    title: "Company exposure",
    source: "apps/web/src/InvestmentHoldings.tsx",
    trigger:
      "Expand Northstar Robotics (NSTR) and open Brokerage A’s position.",
    result:
      "Enter one account-specific position, not a combined company record.",
    context:
      "Keep the company group as the return destination. Holdings remain separate.",
  },
  {
    id: "position",
    title: "Holding position",
    source: "apps/web/src/App.tsx",
    trigger: "Inspect the position summary, then its Activity tab.",
    result:
      "See market value, cost basis and reported trades for the same position.",
    context:
      "Account and position remain the scope. History adds no current value.",
  },
  {
    id: "activity",
    title: "Activity",
    source: "apps/web/src/InvestmentHistory.tsx",
    trigger: "Choose Tax lots, or switch to account activity.",
    result:
      "Lots show reported remaining holdings. Account activity hides lots.",
    context:
      "Position tabs keep position scope. Account activity is a separate scope.",
  },
  {
    id: "lots",
    title: "Tax lots",
    source: "apps/web/src/InvestmentHistory.tsx",
    trigger: "Back to holdings.",
    result: "Return to the company group and its independent positions.",
    context:
      "The position’s back link returns to the expanded Northstar group.",
  },
] as const;
export type StepId = (typeof steps)[number]["id"];
export const edges = [
  { from: "portfolio", to: "company", action: "View exposure" },
  { from: "company", to: "position", action: "Open position" },
  { from: "position", to: "activity", action: "Activity" },
  { from: "activity", to: "lots", action: "Tax lots" },
  { from: "lots", to: "company", action: "Back to holdings" },
] as const;
export function componentPage(name: string) {
  return Object.values(groups).find((group) => group.names.includes(name))
    ?.page;
}
export function validateJourney() {
  const ids = new Set(steps.map((step) => step.id));
  if (ids.size !== steps.length) throw new Error("Duplicate journey step ID");
  for (const edge of edges)
    if (!ids.has(edge.from) || !ids.has(edge.to) || !edge.action)
      throw new Error("Invalid journey edge");
}
validateJourney();

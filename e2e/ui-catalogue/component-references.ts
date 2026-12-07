import { journeyScope } from "./journey-scope";
import { evidenceProposalRoute } from "./journey-status";
import { steps } from "./journey-spec";
import { taskJourneys } from "./task-journey-spec";
import {
  firstCloseExample,
  scenarios,
  valuationRoute,
} from "./valuation-scenarios";

export type ComponentPart = {
  state: string;
  owner: string;
  screen?: string;
  components: string[];
};
export type JourneyComponentIndex = Record<string, ComponentPart[]>;
declare const CATALOGUE_JOURNEY_COMPONENTS: JourneyComponentIndex;

export function componentParts(
  route: string,
  index = CATALOGUE_JOURNEY_COMPONENTS,
) {
  if (Object.hasOwn(index, route)) return index[route]!;
  const base = route.split("/")[0]!;
  if (base === "evidence-review" || base === "cash-history")
    return index[base] ?? [];
  const v = valuationRoute(base);
  if (!v) return [];
  return index[v.scenario + (v.step === "holdings" ? "" : "-" + v.step)] ?? [];
}
// Named examples must be reachable independently of progress in a walkthrough.
export function referenceHref(id: string) {
  const review =
    id === "closing-price-review" || id === "closing-price-watch-review";
  return "#journeys/" + id + (review ? "?" + firstCloseExample : "");
}

export function referenceTitle(id: string) {
  const v = valuationRoute(id);
  if (v)
    return (
      scenarios[v.scenario] +
      " · " +
      (v.step === "holdings"
        ? "Holdings"
        : v.step === "review"
          ? "Review valuation"
          : v.step === "watch-review"
            ? "Review from Watch"
            : v.step === "watch"
              ? "Unread updates"
              : v.step === "watch-all"
                ? "All updates"
                : v.step === "watch-decisions"
                  ? "Decisions"
                  : v.step[0]!.toUpperCase() + v.step.slice(1) + " SPV")
    );
  if (id === evidenceProposalRoute) return "Apply / Ignore report";
  return (
    steps.find((s) => s.id === id)?.title ??
    taskJourneys.flatMap((j) => j.steps).find((s) => s.id === id)?.title ??
    journeyScope(id)!.subject
  );
}
export function stepsUsing(
  names: readonly string[],
  index = CATALOGUE_JOURNEY_COMPONENTS,
) {
  return Object.entries(index).flatMap(([id, parts]) => {
    const matching = parts.filter((part) =>
      part.components.some((name) => names.includes(name)),
    );
    return matching.length
      ? [
          {
            id,
            title: referenceTitle(id),
            screens: [
              ...new Set(
                matching.map((p) => p.screen ?? journeyScope(id)!.screen),
              ),
            ],
            states: matching.map((p) => p.state).filter(Boolean),
          },
        ]
      : [];
  });
}

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DisclosureIndicator,
  EmptyState,
  SearchField,
  TextLink,
} from "@keel/ui";
import { useState } from "react";
import { DiscoveryJourney, type JourneyStep } from "./discovery-journey";
import { discoveryGroups, type DiscoveryRoute } from "./discovery-routes";
import { startIpoWalkthrough } from "./ipo-watch-journey";
import { firstCloseExample } from "./valuation-scenarios";
import thumbnailFiles from "./journey-thumbnails/routes.json";

const images: Record<string, string> = thumbnailFiles;
function thumbnail(step: DiscoveryRoute, proposal: boolean): JourneyStep {
  const review =
    step.id === "closing-price-review" ||
    step.id === "closing-price-watch-review";
  return {
    id: step.id,
    label: step.label,
    href: "#journeys/" + step.id + (review ? "?" + firstCloseExample : ""),
    image: "/ui/journey-thumbnails/" + images[step.id],
    status:
      step.status === "Shipped" || (proposal && step.status === "Proposal")
        ? undefined
        : step.status,
    onOpen: step.id === "closing-price-watch" ? startIpoWalkthrough : undefined,
  };
}
export function JourneyDiscovery() {
  const [query, setQuery] = useState(
    () => new URLSearchParams(location.hash.split("?")[1]).get("q") ?? "",
  );
  function search(value: string) {
    setQuery(value);
    history.replaceState(
      null,
      "",
      "#journeys" +
        (value ? "?" + new URLSearchParams({ q: value }).toString() : ""),
    );
  }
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
      const proposal = allSteps.every((step) => step.status !== "Shipped");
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
  return (
    <div className="journey-discovery">
      <div className="discovery-search">
        <p className="discovery-field-label">Search journeys</p>
        <SearchField
          label="Search journeys"
          placeholder="Try full history or review report"
          value={query}
          onValueChange={search}
          resultLabel={
            terms.length
              ? groups.length +
                " " +
                (groups.length === 1 ? "journey" : "journeys")
              : undefined
          }
        />
      </div>
      {groups.map((group) => (
        <section className="discovery-group" key={group.title}>
          <DiscoveryJourney
            title={group.title}
            detail={group.detail}
            proposal={group.proposal}
            steps={group.steps.map((step) => thumbnail(step, group.proposal))}
          />
          {group.title === "IPO listing" && !terms.length && (
            <TextLink href="#journeys/closing-price">
              Start from Holdings
            </TextLink>
          )}
          {group.alternatives.length > 0 &&
            (terms.length ? (
              <DiscoveryJourney
                alternatives
                title="Other views and branches"
                steps={group.alternatives.map((step) =>
                  thumbnail(step, group.proposal),
                )}
              />
            ) : (
              <Collapsible>
                <CollapsibleTrigger layout="inline">
                  Other views and branches ({group.alternatives.length}){" "}
                  <DisclosureIndicator />
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <DiscoveryJourney
                    alternatives
                    title={group.title + " · Other views and branches"}
                    steps={group.alternatives.map((step) =>
                      thumbnail(step, group.proposal),
                    )}
                  />
                </CollapsibleContent>
              </Collapsible>
            ))}
        </section>
      ))}
      {!groups.length && (
        <EmptyState title="No matching journeys">
          Try another search or clear the field.
        </EmptyState>
      )}
    </div>
  );
}

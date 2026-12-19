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
import { searchJourneys, type DiscoveryRoute } from "./discovery-routes";
import { startIpoWalkthrough } from "./ipo-watch-journey";
import { referenceHref } from "./component-references";
import thumbnailFiles from "./journey-thumbnails/routes.json";

const images: Record<string, string> = thumbnailFiles;
function thumbnail(step: DiscoveryRoute, proposal: boolean): JourneyStep {
  return {
    id: step.id,
    label: step.label,
    href: referenceHref(step.id),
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
  const { groups, searching } = searchJourneys(query);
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
            searching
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
          {group.title === "IPO listing" && !searching && (
            <TextLink href="#journeys/closing-price">
              Start from Holdings
            </TextLink>
          )}
          {group.alternatives.length > 0 &&
            (searching ? (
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

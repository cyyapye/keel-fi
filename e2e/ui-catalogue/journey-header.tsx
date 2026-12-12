import { Badge, PageHeader, TextLink } from "@keel/ui";
import { discoveryGroups } from "./discovery-routes";
import { journeyScope, productDestination } from "./journey-scope";
import { journeyStepStatus } from "./journey-status";
import { valuationRoute } from "./valuation-scenarios";

declare const CATALOGUE_RETURN_URL: string;

export function JourneyHeader({
  route,
  scope = journeyScope(route),
}: {
  route: string;
  scope?: ReturnType<typeof journeyScope>;
}) {
  const canonical = valuationRoute(route)?.id ?? route;
  const journey = discoveryGroups.find((group) =>
    [...group.steps, ...(group.alternatives ?? [])].some(
      (step) => canonical === step.id || canonical.startsWith(step.id + "/"),
    ),
  );
  const status = journeyStepStatus(route);
  const target =
    status?.stage === "Shipped" && scope?.destination
      ? productDestination(scope.destination)
      : undefined;
  return (
    <div className="catalogue-journey-heading">
      <PageHeader title="Journeys" />
      {journey && (
        <div className="catalogue-journey-meta">
          <nav aria-label="Breadcrumb">
            <ol>
              <li>
                <TextLink href="#journeys">Journeys</TextLink>
              </li>
              <li aria-current="page">
                <span aria-hidden="true">›</span>
                {journey.title}
              </li>
            </ol>
          </nav>
          {target ? (
            <TextLink
              className="catalogue-pill-link"
              href={
                new URL(
                  target.path,
                  new URL(CATALOGUE_RETURN_URL, location.href),
                ).href
              }
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Shipped · Open ${target.label} in Keel (opens in a new tab)`}
              title={`Open ${target.label} in Keel (opens in a new tab)`}
            >
              <Badge>
                <span>Shipped</span>
                <span aria-hidden="true">↗</span>
              </Badge>
            </TextLink>
          ) : (
            status && <Badge title={status.detail}>{status.stage}</Badge>
          )}
        </div>
      )}
      {status?.proposalNote && (
        <p className="catalogue-note">{status.proposalNote}</p>
      )}
    </div>
  );
}

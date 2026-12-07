import { ActionGroup, TextLink } from "@keel/ui";

export function PositionCompanyGrouping({
  href,
  positionCount,
  linked,
}: {
  href: string;
  positionCount: number;
  linked: boolean;
}) {
  return (
    <ActionGroup
      className="holding-company-grouping"
      role="group"
      aria-label="Company grouping"
      wrap
    >
      <TextLink aria-describedby="holding-company-grouping-scope" href={href}>
        {linked ? "Review company link" : "Group with company"}
      </TextLink>
      <span className="holding-metadata" id="holding-company-grouping-scope">
        {positionCount > 1
          ? `Applies to all ${positionCount} positions in this security.`
          : "Applies to this security."}
      </span>
    </ActionGroup>
  );
}

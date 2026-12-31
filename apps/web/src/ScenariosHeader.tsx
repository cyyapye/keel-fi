import { ActionGroup, ButtonLink, PageHeader } from "@keel/ui";
import type { ReactNode } from "react";

export function ScenariosHeader({
  actions,
  runwayHref = "/scenarios?view=runway",
}: {
  actions?: ReactNode;
  runwayHref?: string;
}) {
  return (
    <>
      <PageHeader
        actions={actions}
        description="See how different assumptions affect your forecast."
        eyebrow="Forecast assumptions"
        title="Scenarios"
      />
      <ActionGroup>
        <ButtonLink href={runwayHref}>Plan long-term runway</ButtonLink>
      </ActionGroup>
    </>
  );
}

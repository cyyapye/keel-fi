import { PageHeader } from "@keel/ui";
import type { ReactNode } from "react";

export function ScenariosHeader({ actions }: { actions?: ReactNode }) {
  return (
    <PageHeader
      actions={actions}
      description="See how different assumptions affect your forecast."
      eyebrow="Forecast assumptions"
      title="Scenarios"
    />
  );
}

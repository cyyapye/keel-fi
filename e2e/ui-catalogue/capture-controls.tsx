import { FieldGroup } from "@keel/ui";
import type { ReactNode } from "react";

export function CaptureControls({ children }: { children: ReactNode }) {
  return (
    <FieldGroup label="Demo controls" className="catalogue-demo-controls">
      {children}
    </FieldGroup>
  );
}

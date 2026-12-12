import type { ReactNode } from "react";

export function CaptureControls({ children }: { children: ReactNode }) {
  return (
    <div
      role="group"
      aria-label="Walkthrough controls"
      className="catalogue-demo-controls"
    >
      {children}
    </div>
  );
}

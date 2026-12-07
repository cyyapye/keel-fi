import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DisclosureIndicator,
} from "@keel/ui";
import type { ReactNode, Ref } from "react";

export function CaptureControls({
  children,
  open,
  onOpenChange,
  triggerRef,
}: {
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  triggerRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <Collapsible
      className="catalogue-demo-controls"
      open={open}
      onOpenChange={onOpenChange}
    >
      <CollapsibleTrigger layout="inline" ref={triggerRef}>
        Demo controls <DisclosureIndicator />
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  );
}

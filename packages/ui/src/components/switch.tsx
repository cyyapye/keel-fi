import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { Button } from "./button";

/** Keel adaptation of https://ui.shadcn.com/docs/components/base/switch.
 * Keep the visible label inside the same keyboard and touch target. */
export function Switch({
  label,
  checked,
  onCheckedChange,
  disabled = false,
}: {
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <SwitchPrimitive.Root
      nativeButton
      render={<Button tone="plain" />}
      data-slot="switch"
      className="keel-switch"
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
    >
      {label}
      <span className="keel-switch__track" aria-hidden="true">
        <SwitchPrimitive.Thumb
          data-slot="switch-thumb"
          className="keel-switch__thumb"
        />
      </span>
    </SwitchPrimitive.Root>
  );
}

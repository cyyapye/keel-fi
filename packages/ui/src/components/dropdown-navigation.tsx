import type { Ref } from "react";
import { cn } from "../lib/utils";
import { Field } from "./field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select";

/** A labelled selector for switching between a short list of destinations. */
export function DropdownNavigation({
  label,
  items,
  value,
  onNavigate,
  className,
  triggerRef,
}: {
  label: string;
  items: readonly { value: string; label: string }[];
  value: string;
  onNavigate: (destination: string) => void;
  className?: string;
  triggerRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <Field label={label} className={cn("dropdown-navigation", className)}>
      {(control) => (
        <Select
          items={items}
          value={value}
          onValueChange={(destination) => {
            if (typeof destination === "string" && destination !== value)
              onNavigate(destination);
          }}
        >
          <SelectTrigger {...control} ref={triggerRef}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </Field>
  );
}

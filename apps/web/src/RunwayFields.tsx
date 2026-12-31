import { decimal } from "./runway-format";
import { useState, type ReactNode } from "react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DatePicker,
  DisclosureIndicator,
  Field,
  Input,
  InputGroup,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@keel/ui";
import type { Settings, RunwaySource } from "@keel/domain/runway";
import { formatMoney } from "./format";
export function Fold({
  label,
  children,
}: {
  label: ReactNode;
  children: ReactNode;
}) {
  return (
    <Collapsible>
      <CollapsibleTrigger layout="inline">
        {label}
        <DisclosureIndicator />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="runway-stack">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}
export function Choice<T extends string>({
  label,
  items,
  value,
  set,
}: {
  label: string;
  items: Record<T, string>;
  value: T;
  set: (v: T) => void;
}) {
  const options = (Object.keys(items) as T[]).map((value) => ({
    value,
    label: items[value],
  }));
  return (
    <Field label={label}>
      {(control) => (
        <Select
          items={options}
          value={value}
          onValueChange={(v) => {
            const chosen = options.find((item) => item.value === v);
            if (chosen) set(chosen.value);
          }}
        >
          <SelectTrigger {...control} aria-label={label}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </Field>
  );
}
export function Day({
  label,
  value,
  set,
  required = false,
}: {
  label: string;
  value: string;
  set: (s: string) => void;
  required?: boolean;
}) {
  return (
    <Field label={label}>
      {(control) => (
        <DatePicker
          {...control}
          aria-label={label}
          required={required}
          value={value}
          onValueChange={set}
        />
      )}
    </Field>
  );
}
export type Unit = "%" | "$" | "";
function parse(text: string, digits: number) {
  if (text.length > 32) return NaN;
  if (/^\.\d/.test(text)) text = "0" + text;
  const [whole = "", fraction = ""] = text.replaceAll(",", "").split(".");
  if (
    !/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?$/.test(text) ||
    fraction.length > digits
  )
    return NaN;
  const n =
    Number(BigInt(whole.replace("-", "") + fraction.padEnd(digits, "0"))) *
    (text.startsWith("-") ? -1 : 1);
  return Number.isSafeInteger(n) ? n : NaN;
}
export function Amount({
  label,
  value,
  set,
  unit = "$",
  optional = false,
  precision,
  suffix,
  error,
}: {
  label: string;
  value: number | null;
  set: (n: number) => void;
  unit?: Unit;
  optional?: boolean;
  precision?: number;
  suffix?: string;
  error?: string | undefined;
}) {
  const digits = precision ?? (unit === "%" ? 4 : unit === "$" ? 2 : 0);
  const [text, edit] = useState<string | null>(null);
  const display =
    value === null || !Number.isFinite(value)
      ? ""
      : unit === "$"
        ? formatMoney(value).replaceAll("$", "").replace(/\.00$/, "")
        : precision !== undefined
          ? decimal(value, digits)
          : String(value / 10 ** digits);
  const invalid = value !== null && !Number.isSafeInteger(value);
  return (
    <Field
      label={label}
      error={
        invalid
          ? "Enter " +
            (digits
              ? "up to " + digits + " decimal places."
              : "a whole number.")
          : error
      }
    >
      {(control) => (
        <InputGroup
          prefix={unit === "$" ? "$" : undefined}
          suffix={suffix ?? (unit === "%" ? "%" : undefined)}
        >
          <Input
            {...control}
            inputMode={digits ? "decimal" : "numeric"}
            aria-label={label}
            value={text ?? display}
            onBlur={() => {
              if (!invalid) edit(null);
            }}
            onChange={(e) => {
              const raw = e.target.value;
              edit(raw);
              set(!raw && optional ? Infinity : parse(raw, digits));
            }}
          />
        </InputGroup>
      )}
    </Field>
  );
}
export type Edit = {
  source: RunwaySource;
  p: Settings;
  change: (v: Partial<Settings>) => void;
};

import { useState, type ReactNode } from "react";
import {
  ActionGroup,
  Button,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DatePicker,
  DisclosureIndicator,
  Field,
  Input,
  InputGroup,
  Panel,
  RecordGroup,
  RecordRow,
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue,
  TextLink,
} from "@keel/ui";
import {
  cashAsset,
  dateAt,
  defaultRule,
  PPM,
  type Settings,
  type RunwaySource,
  type Rule,
  type Asset,
} from "@keel/domain/runway";
import { holdingPositionPath } from "./holding-position-route";
import { formatDate, formatMoney } from "./format";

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
      <Select
        items={options}
        value={value}
        onValueChange={(v) => {
          const chosen = options.find((item) => item.value === v);
          if (chosen) set(chosen.value);
        }}
      >
        <SelectTrigger aria-label={label}>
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
    </Field>
  );
}
function Day({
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
      <DatePicker
        aria-label={label}
        required={required}
        value={value}
        onValueChange={set}
      />
    </Field>
  );
}
function delayedDate(day: string) {
  const next = dateAt(day, 1);
  const last = new Date(Date.parse(dateAt(day, 2)) - 86400000)
    .toISOString()
    .slice(0, 10);
  const proposed = next.slice(0, 8) + day.slice(-2);
  return proposed > last ? last : proposed;
}
type Unit = "%" | "$" | "";
function parse(text: string, digits: number) {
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
}: {
  label: string;
  value: number | null;
  set: (n: number) => void;
  unit?: Unit;
  optional?: boolean;
}) {
  const digits = unit === "%" ? 4 : unit === "$" ? 2 : 0;
  const [text, edit] = useState<string | null>(null);
  const display =
    value === null || !Number.isFinite(value)
      ? ""
      : unit === "$"
        ? formatMoney(value).replaceAll("$", "").replace(/\.00$/, "")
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
          : undefined
      }
    >
      <InputGroup
        prefix={unit === "$" ? "$" : undefined}
        suffix={unit === "%" ? "%" : undefined}
      >
        <Input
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
    </Field>
  );
}
type Edit = {
  source: RunwaySource;
  p: Settings;
  change: (v: Partial<Settings>) => void;
};
const kinds = {
  cash: "Cash",
  treasury: "Short Treasury",
  taxable: "Taxable security",
  private: "Private investment",
  restricted: "Restricted account",
};
function AssetEditor({
  a,
  r,
  update,
  p,
  change,
}: Edit & { a: Asset; r: Rule; update: (q: Partial<Rule>) => void }) {
  const t = r.terms;
  const amend = (patch: Partial<Asset>) =>
    change({
      additions: p.additions.map((x) =>
        x.id === a.id ? { ...x, ...patch } : x,
      ),
    });
  const privateAsset = a.kind === "private";
  const optional = (v: number) => (v === Infinity ? null : v);
  return (
    <div className="runway-stack">
      {a.positionId && (
        <TextLink
          href={holdingPositionPath(a.positionId)}
          target="_blank"
          rel="noopener noreferrer"
        >
          View holding in a new tab
        </TextLink>
      )}
      {a.id.startsWith("draft-") && (
        <>
          <div className="plan-inputs__fields">
            <Field label="Asset name">
              <Input
                value={a.name}
                onChange={(e) =>
                  amend({ name: e.target.value, account: e.target.value })
                }
              />
            </Field>
            <Amount
              label="Opening value"
              value={a.value}
              set={(value) => amend({ value })}
            />
            <Choice
              label="Asset type"
              value={a.kind}
              items={kinds}
              set={(kind) =>
                change({
                  additions: p.additions.map((x) =>
                    x.id === a.id ? { ...x, kind } : x,
                  ),
                  rules: p.rules.filter((x) => x.id !== a.id),
                })
              }
            />
            {privateAsset && (
              <Choice
                label="Mark treatment"
                value={a.mark}
                items={{
                  gross: "Before carry",
                  net: "After carry",
                  unknown: "Unknown",
                }}
                set={(mark) => amend({ mark })}
              />
            )}
          </div>
          <ActionGroup>
            <Button
              tone="quiet"
              onClick={() =>
                change({
                  additions: p.additions.filter((x) => x.id !== a.id),
                  rules: p.rules.filter((x) => x.id !== a.id),
                })
              }
            >
              Remove asset
            </Button>
          </ActionGroup>
        </>
      )}
      {a.excluded || a.value === null ? (
        <p>{a.excluded ?? "Missing value"} · excluded</p>
      ) : (
        <>
          <div className="plan-inputs__fields">
            <Amount
              label="Sale priority"
              unit=""
              value={r.priority}
              set={(priority) => update({ priority })}
            />
            <Day
              label={privateAsset ? "Shares sellable from" : "Available from"}
              value={r.access === "1900-01-01" ? p.start : (r.access ?? "")}
              set={(access) => update({ access: access || null })}
            />
            <Choice
              label="Net proceeds"
              items={{
                unknown: "Unknown · exclude",
                net: "All-in retention",
                itemized: "Itemized costs",
              }}
              value={t.method}
              set={(method) =>
                update({
                  terms:
                    method === "unknown"
                      ? { method }
                      : method === "net"
                        ? { method, retention: privateAsset ? 700000 : PPM }
                        : {
                            method,
                            basis: a.basis,
                            carry: privateAsset ? null : 0,
                            fee: 0,
                            tax: 0,
                          },
                })
              }
            />
            {t.method === "net" && (
              <Amount
                label="Retained after all costs"
                unit="%"
                value={t.retention}
                set={(retention) => update({ terms: { ...t, retention } })}
              />
            )}
            {t.method === "itemized" && (
              <>
                <Amount
                  label="Basis"
                  optional
                  value={t.basis}
                  set={(basis) =>
                    update({ terms: { ...t, basis: optional(basis) } })
                  }
                />
                {a.mark === "gross" && (
                  <Amount
                    label="Carry on profit"
                    optional
                    value={t.carry}
                    unit="%"
                    set={(carry) =>
                      update({ terms: { ...t, carry: optional(carry) } })
                    }
                  />
                )}
                <Amount
                  label="Exit fee on value"
                  unit="%"
                  value={t.fee}
                  set={(fee) => update({ terms: { ...t, fee } })}
                />
                <Amount
                  label="Tax on remaining gain"
                  unit="%"
                  value={t.tax}
                  set={(tax) => update({ terms: { ...t, tax } })}
                />
              </>
            )}
            <Amount
              label="Company cumulative change"
              unit="%"
              optional
              value={r.override}
              set={(override) => update({ override: optional(override) })}
            />
          </div>
          <p className="plan-inputs__copy">
            Lowest number sells first. A blank access date keeps{" "}
            {privateAsset ? "distributed shares" : "this asset"} locked.{" "}
            {privateAsset ? "Date each payout. Costs apply once." : ""}{" "}
            {a.mark === "net"
              ? "Carry already deducted."
              : a.mark === "unknown"
                ? "Unknown carry treatment requires all-in retention."
                : ""}{" "}
            Blank change uses the group or annual rate.
          </p>
          {privateAsset && (
            <>
              {r.distributions.map((d, i) => {
                const amendExit = (patch: Partial<typeof d>) =>
                  update({
                    distributions: r.distributions.map((x, k) =>
                      k === i ? { ...x, ...patch } : x,
                    ),
                  });
                return (
                  <div className="runway-stack" key={i}>
                    <strong>
                      {a.name} · Distribution {i + 1}
                    </strong>
                    <div className="plan-inputs__fields">
                      <Day
                        label="Distribution date"
                        required
                        value={d.date}
                        set={(date) => amendExit({ date })}
                      />
                      <Amount
                        label="Original stake"
                        unit="%"
                        value={d.portion}
                        set={(portion) => amendExit({ portion })}
                      />
                      <Choice
                        label="Receive"
                        items={{ cash: "Cash", shares: "Shares" }}
                        value={d.type}
                        set={(type) => amendExit({ type })}
                      />
                      <Button
                        onClick={() => amendExit({ date: delayedDate(d.date) })}
                      >
                        Delay a month
                      </Button>
                      <Button
                        tone="quiet"
                        onClick={() =>
                          update({
                            distributions: r.distributions.filter(
                              (_, n) => n !== i,
                            ),
                          })
                        }
                      >
                        Remove distribution
                      </Button>
                    </div>
                  </div>
                );
              })}
              <ActionGroup>
                <Button
                  disabled={
                    !Number.isInteger(p.bridge) ||
                    p.bridge < 0 ||
                    p.bridge > 600 ||
                    !p.start ||
                    r.distributions.reduce((n, d) => n + d.portion, 0) >= PPM
                  }
                  onClick={() =>
                    update({
                      distributions: [
                        ...r.distributions,
                        {
                          date: dateAt(p.start, p.bridge),
                          type: "cash",
                          portion:
                            PPM -
                            r.distributions.reduce((v, d) => v + d.portion, 0),
                        },
                      ],
                    })
                  }
                >
                  Add distribution
                </Button>
              </ActionGroup>
            </>
          )}
        </>
      )}
    </div>
  );
}
function Assets(props: Edit) {
  const { source, p, change } = props;
  const [page, setPage] = useState(0),
    [selected, select] = useState("");
  const assets = [...p.additions, ...source.assets];
  const rules = new Map(p.rules.map((r) => [r.id, r]));
  const offset = Math.min(page, Math.max(0, Math.ceil(assets.length / 8) - 1));
  const grouped = assets.filter(
    (x) => rules.get(x.id)?.shock || rules.get(x.id)?.override != null,
  );
  const matched = new Set(grouped.map((a) => a.company ?? a.id));
  return (
    <Panel
      title="Funding order & exits"
      eyebrow={
        source.observed
          ? "Accepted through " + source.observed
          : "No accepted portfolio baseline"
      }
    >
      <div className="runway-stack">
        <p className="plan-inputs__copy">
          Sales need a date and net proceeds. Linked positions share company
          returns and keep individual sale rules.
        </p>
        {grouped.length > 0 && (
          <p>
            {matched.size} companies · {grouped.length} positions ·{" "}
            {formatMoney(
              grouped.reduce(
                (n, a) =>
                  n +
                  (a.excluded || !Number.isSafeInteger(a.value)
                    ? 0
                    : (a.value ?? 0)),
                0,
              ),
            )}{" "}
            known marked value
          </p>
        )}
        <ActionGroup wrap>
          <Button
            onClick={() => {
              const a = cashAsset(
                "draft-" + crypto.randomUUID(),
                "New asset",
                0,
              );
              change({ additions: [a, ...p.additions] });
              select(a.id);
              setPage(0);
            }}
          >
            Add hypothetical asset
          </Button>
          {assets.length > 8 && (
            <>
              <Button disabled={!offset} onClick={() => setPage(offset - 1)}>
                Previous
              </Button>
              <span>
                {offset + 1} / {Math.ceil(assets.length / 8)}
              </span>
              <Button
                disabled={(offset + 1) * 8 >= assets.length}
                onClick={() => setPage(offset + 1)}
              >
                Next
              </Button>
            </>
          )}
        </ActionGroup>
        <RecordGroup>
          {assets.slice(offset * 8, offset * 8 + 8).map((a) => {
            const r = rules.get(a.id) ?? defaultRule(a);
            function update(patch: Partial<Rule>) {
              const targets = assets.filter(
                (x) =>
                  x.id === a.id ||
                  ((patch.shock !== undefined ||
                    patch.override !== undefined) &&
                    a.company &&
                    x.company === a.company),
              );
              for (const x of targets)
                rules.set(x.id, {
                  ...(rules.get(x.id) ?? defaultRule(x)),
                  ...patch,
                });
              change({ rules: [...rules.values()] });
            }
            const open = selected === a.id;
            return (
              <div role="listitem" key={a.id} className="runway-stack">
                <RecordRow
                  title={a.name || "New asset"}
                  detail={
                    a.id.startsWith("draft-")
                      ? "Hypothetical · " + kinds[a.kind]
                      : a.account + " · " + kinds[a.kind]
                  }
                  value={
                    a.value === null || !Number.isFinite(a.value)
                      ? "Unknown"
                      : formatMoney(a.value)
                  }
                  metadata={
                    a.excluded ??
                    (a.valuation ? a.valuation + " · " : "") +
                      (a.observed
                        ? formatDate(a.observed) +
                          (Date.parse(p.start) - Date.parse(a.observed) >
                          90 * 86400000
                            ? " · over 90 days old"
                            : "")
                        : "Date unknown")
                  }
                  action={
                    <Button
                      aria-expanded={open}
                      onClick={() => select(open ? "" : a.id)}
                    >
                      {open ? "Close" : "Edit access"}
                    </Button>
                  }
                />
                {open && (
                  <>
                    <Checkbox
                      label="Include company in common shock"
                      checked={r.shock}
                      onCheckedChange={(shock) => update({ shock })}
                    />
                    <AssetEditor {...props} a={a} r={r} update={update} />
                  </>
                )}
              </div>
            );
          })}
        </RecordGroup>
      </div>
    </Panel>
  );
}

export function RunwayInputs(props: Edit) {
  const { source, p, change } = props;
  function field(
    key: {
      [K in keyof Settings]: Settings[K] extends number ? K : never;
    }[keyof Settings],
    label: string,
    unit: Unit = "$",
  ) {
    return (
      <Amount
        value={p[key]}
        label={label}
        unit={unit}
        set={(v) => change({ [key]: v })}
      />
    );
  }
  return (
    <>
      <Panel title="Spending" eyebrow="Monthly plan · USD">
        <div className="runway-stack">
          <div className="plan-inputs__fields">
            {field("budget", "First-year budget")}
            {field("rent", "Rent within budget")}
            {field("setup", "One-time setup")}
            <Day
              label="Start month"
              value={p.start}
              required
              set={(s) => change({ start: s.slice(0, 7) + "-01" })}
            />
            {field("months", "Duration in months", "")}
            {field("bridge", "Months to diversify", "")}
          </div>
          <p className="plan-inputs__copy">
            Rent starts on the first of the month and repeats annually. Include
            ordinary taxes in spending. Setup and exit costs are extra.
          </p>
          {!source.debts.length && (
            <Checkbox
              label="Assume no additional debt payments"
              description="No reviewed obligations are available."
              checked={p.assumeNoDebt}
              onCheckedChange={(assumeNoDebt) => change({ assumeNoDebt })}
            />
          )}
          {source.debts.map((d) => (
            <Checkbox
              key={d.id}
              disabled={d.treatment === "already_in_plan"}
              label={d.name + " included in budget"}
              description={
                d.date +
                " · " +
                (d.treatment === "already_in_plan"
                  ? "Already included"
                  : d.treatment === "reserve_from_liquidity"
                    ? "Upfront " +
                      (d.balance === null ? "unknown" : formatMoney(d.balance))
                    : "Monthly " +
                      (d.payment === null ? "unknown" : formatMoney(d.payment)))
              }
              checked={
                d.treatment === "already_in_plan" ||
                p.includedDebts.includes(d.id)
              }
              onCheckedChange={(on) =>
                change({
                  includedDebts: on
                    ? [...p.includedDebts, d.id]
                    : p.includedDebts.filter((id) => id !== d.id),
                })
              }
            />
          ))}
          <Fold label="Inflation, reserve & dated cash flows">
            <div className="plan-inputs__fields">
              {field("inflation", "Other spending growth", "%")}
              {field("rentInflation", "Annual rent growth", "%")}
              {field("reserve", "Cash reserve floor")}
              {field("terminal", "Required end balance")}
            </div>
            <p>
              Add only payments outside the budget, on their actual dates. No
              growth before the start.
            </p>
            {p.events.map((e, i) => {
              const set = (patch: Partial<typeof e>) =>
                change({
                  events: p.events.map((v, j) =>
                    i === j ? { ...v, ...patch } : v,
                  ),
                });
              return (
                <div className="plan-inputs__fields" key={i}>
                  <Field label="Purpose">
                    <Input
                      value={e.name}
                      onChange={(ev) => set({ name: ev.target.value })}
                    />
                  </Field>
                  <Choice
                    label="Direction"
                    value={e.type}
                    set={(type) => set({ type })}
                    items={{ income: "Inflow", expense: "Outflow" }}
                  />
                  <Amount
                    label="Amount"
                    value={e.amount}
                    set={(amount) => set({ amount })}
                  />
                  <Day
                    label="Payment date"
                    required
                    value={e.date}
                    set={(date) => set({ date })}
                  />
                  <Button
                    onClick={() =>
                      change({ events: p.events.filter((_, j) => i !== j) })
                    }
                  >
                    Remove payment
                  </Button>
                </div>
              );
            })}
            <ActionGroup>
              <Button
                onClick={() =>
                  change({
                    events: [
                      ...p.events,
                      {
                        name: "Contribution",
                        date: p.start,
                        amount: 0,
                        type: "income",
                      },
                    ],
                  })
                }
              >
                Add dated payment
              </Button>
            </ActionGroup>
          </Fold>
        </div>
      </Panel>
      <Assets {...props} />
      <Panel title="Investment assumptions">
        <div className="runway-stack">
          <div className="plan-inputs__fields">
            {field("shock", "Cumulative group change", "%")}
            <Choice
              label="Bridge path"
              items={{
                smooth: "Linear change",
                early: "Change in month one",
                late: "Change in last month",
                recovery: "Early 50% fall, then recovery",
              }}
              value={p.path}
              set={(path) => change({ path })}
            />
            {field("confidence", "Target success", "%")}
            {field("cashRate", "Annual cash return", "%")}
            {field("equityRate", "Annual equity return", "%")}
          </div>
          <Fold label="Diversified returns & simulation">
            <p>
              Set return and risk separately from weights. The remaining
              allocation goes to cash.
            </p>
            <div className="plan-inputs__fields">
              {field("stocks", "Stocks", "%")}
              {field("bonds", "Bonds", "%")}
              {field("mean", "Annual arithmetic mean", "%")}
              {field("volatility", "Annual volatility", "%")}
              {field("fee", "Annual fee", "%")}
              {field("paths", "Paths (100–4,096)", "")}
              {field("seed", "Random seed", "")}
            </div>
          </Fold>
        </div>
      </Panel>
    </>
  );
}

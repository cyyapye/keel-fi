import { decimal } from "./runway-format";
import {
  Amount,
  Day,
  Choice,
  Fold,
  type Unit,
  type Edit,
} from "./RunwayFields";
export { Amount, Fold, Choice } from "./RunwayFields";
import { Spending } from "./RunwaySpending";
import { Cash, Remaining } from "./RunwayProjection";
import { useState } from "react";
import {
  ActionGroup,
  Button,
  Checkbox,
  Field,
  Input,
  Panel,
  RecordGroup,
  RecordRow,
  TextLink,
  Tabs,
  TabsContent,
  SectionNavigation,
} from "@keel/ui";
import {
  cashAsset,
  dateAt,
  defaultRule,
  PPM,
  type Settings,
  type Report,
  type Rule,
  type Asset,
} from "@keel/domain/runway";
import { holdingPositionPath } from "./holding-position-route";
import { formatDate, formatMoney } from "./format";

function delayedDate(day: string) {
  const next = dateAt(day, 1);
  const last = new Date(Date.parse(dateAt(day, 2)) - 86400000)
    .toISOString()
    .slice(0, 10);
  const proposed = next.slice(0, 8) + day.slice(-2);
  return proposed > last ? last : proposed;
}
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
          Open holding
        </TextLink>
      )}
      {a.id.startsWith("draft-") && (
        <>
          <div className="plan-inputs__fields">
            <Field label="Asset name">
              {(control) => (
                <Input
                  {...control}
                  value={a.name}
                  onChange={(e) =>
                    amend({ name: e.target.value, account: e.target.value })
                  }
                />
              )}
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
            {a.kind !== "cash" && a.kind !== "treasury" && (
              <Amount
                label="Opening shares"
                unit=""
                precision={6}
                optional
                value={a.quantityMicros ?? null}
                set={(q) => amend({ quantityMicros: optional(q) })}
              />
            )}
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
        <p>
          {a.excluded ?? "Missing value"} · Excluded. Review in Holdings, then
          compare baselines.
        </p>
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
            {!p.publicPool &&
              a.kind !== "cash" &&
              a.kind !== "treasury" &&
              !a.treasuryEligible &&
              !a.retirementCash &&
              r.annualRate == null && (
                <Amount
                  label="Company cumulative change"
                  unit="%"
                  optional
                  value={r.override}
                  set={(override) => update({ override: optional(override) })}
                />
              )}
          </div>
          <p className="plan-inputs__copy">
            Lowest sells first. No date means locked.{" "}
            {a.mark === "net"
              ? "Carry already deducted."
              : a.mark === "unknown"
                ? "Unknown carry. Use all-in retention."
                : ""}{" "}
            {r.annualRate == null &&
              "Blank change uses the group or annual rate."}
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
    (x) =>
      rules.get(x.id)?.shock ||
      rules.get(x.id)?.override != null ||
      rules.get(x.id)?.annualRate != null,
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
          One growth path per company. Access varies by account. Blank rates use
          the equity return.
        </p>
        {p.publicPool && (
          <p>
            Public benchmark · {p.publicPool.length} positions plus eligible
            cash. Company paths off.{" "}
            <Button tone="quiet" onClick={() => change({ publicPool: null })}>
              Leave benchmark
            </Button>
          </p>
        )}
        {!p.publicPool && grouped.length > 0 && (
          <p>
            <strong>With a growth rate or cumulative change</strong> ·{" "}
            {matched.size} {matched.size === 1 ? "company" : "companies"} ·{" "}
            {grouped.length} {grouped.length === 1 ? "position" : "positions"} ·{" "}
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
                    patch.override !== undefined ||
                    patch.annualRate !== undefined ||
                    "recovery" in patch) &&
                    !x.treasuryEligible &&
                    !x.retirementCash &&
                    x.kind !== "treasury" &&
                    x.kind !== "cash" &&
                    a.company &&
                    x.company === a.company),
              );
              for (const x of targets) {
                const current = rules.get(x.id) ?? defaultRule(x);
                const next = { ...current, ...patch };
                if (current.cashDefaults)
                  next.cashDefaults = {
                    access:
                      current.cashDefaults.access && patch.access === undefined,
                    terms:
                      current.cashDefaults.terms && patch.terms === undefined,
                  };
                rules.set(x.id, next);
              }
              change({ rules: [...rules.values()] });
            }
            const open = selected === a.id;
            const growth =
              a.kind !== "cash" &&
              a.kind !== "treasury" &&
              !a.treasuryEligible &&
              !a.retirementCash &&
              !a.excluded &&
              a.value !== null;
            const hypothetical = a.id.startsWith("draft-");
            const dated = a.observed
              ? formatDate(a.observed) +
                (Date.parse(p.start) - Date.parse(a.observed) > 90 * 86400000
                  ? " · over 90 days old"
                  : "")
              : hypothetical
                ? ""
                : "Date unknown";
            const access =
              a.kind === "private" && !r.distributions.length
                ? "Locked"
                : !r.access
                  ? r.distributions.length
                    ? "Dated payouts"
                    : "Locked"
                  : r.terms.method === "unknown"
                    ? "Net proceeds unknown"
                    : "Priority " +
                      r.priority +
                      " · " +
                      (r.access <= p.start
                        ? "available at start"
                        : formatDate(r.access));
            const quantity =
              a.quantityMicros != null && Number.isSafeInteger(a.quantityMicros)
                ? (a.estimatedShares ? "≈ " : "") +
                  decimal(a.quantityMicros, 6) +
                  " shares"
                : null;
            return (
              <div role="listitem" key={a.id} className="runway-stack">
                <div
                  className={
                    growth && !p.publicPool ? "runway-company" : undefined
                  }
                >
                  <RecordRow
                    title={
                      (a.name || "New asset") +
                      " · " +
                      (a.value == null || !Number.isFinite(a.value)
                        ? "Unknown"
                        : formatMoney(a.value).replace(/\.00$/, ""))
                    }
                    detail={
                      <>
                        {[
                          hypothetical ? "Hypothetical" : a.account,
                          kinds[a.kind],
                          quantity,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                        <br />
                        {[
                          a.excluded
                            ? "Excluded · " + a.excluded
                            : a.value === null
                              ? "Excluded · missing value"
                              : a.kind === "restricted"
                                ? r.access
                                  ? "Simulated access · " + access
                                  : "Retirement access locked"
                                : access,
                          a.valuation,
                          dated,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                        {a.latestMark && (
                          <>
                            <br />
                            Latest report · {formatDate(
                              a.latestMark.date,
                            )} ·{" "}
                            {a.latestMark.value === null
                              ? "Value unknown"
                              : formatMoney(a.latestMark.value)}
                          </>
                        )}
                      </>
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
                  {growth &&
                    !p.publicPool &&
                    (r.override != null || r.shock ? (
                      <p>
                        {r.override != null
                          ? "Company cumulative change"
                          : "Common shock"}{" "}
                        · {(r.override ?? p.shock) / 10000}%{" "}
                        <Button
                          tone="quiet"
                          onClick={() =>
                            update({
                              override: null,
                              shock: false,
                              annualRate: p.equityRate,
                            })
                          }
                        >
                          Use annual growth
                        </Button>
                      </p>
                    ) : (
                      <Amount
                        label={(a.name || "Asset") + " annual growth"}
                        unit="%"
                        optional
                        value={r.annualRate ?? null}
                        set={(v) =>
                          update({
                            annualRate: v === Infinity ? null : v,
                            ...(v === Infinity ? { recovery: undefined } : {}),
                            shock: false,
                            override: null,
                          })
                        }
                      />
                    ))}
                </div>
                {open && (
                  <>
                    {growth && !hypothetical && a.kind !== "private" && (
                      <Checkbox
                        label="Include in public benchmark"
                        checked={!!p.publicPool?.includes(a.id)}
                        description="Uses the equity return. Set access and proceeds separately."
                        onCheckedChange={(on) => {
                          const ids = (p.publicPool ?? []).filter(
                            (id) => id !== a.id,
                          );
                          if (on) ids.push(a.id);
                          change({ publicPool: ids.length ? ids : null });
                        }}
                      />
                    )}
                    {!p.publicPool &&
                      a.kind !== "cash" &&
                      a.kind !== "treasury" &&
                      !a.treasuryEligible &&
                      !a.retirementCash && (
                        <Checkbox
                          label="Include company in common shock"
                          checked={r.shock}
                          onCheckedChange={(shock) =>
                            update({
                              shock,
                              annualRate: null,
                              recovery: undefined,
                            })
                          }
                        />
                      )}
                    {!p.publicPool && growth && r.annualRate != null && (
                      <>
                        <Checkbox
                          label="Decline and recover"
                          description="Rejoins the steady path at recovery."
                          checked={!!r.recovery}
                          onCheckedChange={(on) =>
                            update({
                              recovery: on
                                ? {
                                    decline: 200000,
                                    troughMonth: 12,
                                    recoveryMonth: 60,
                                  }
                                : undefined,
                            })
                          }
                        />
                        {r.recovery && (
                          <div className="plan-inputs__fields">
                            <Amount
                              label="Decline from opening price"
                              unit="%"
                              value={r.recovery.decline}
                              set={(decline) =>
                                update({
                                  recovery: { ...r.recovery!, decline },
                                })
                              }
                            />
                            <Amount
                              label="Low point in months"
                              unit=""
                              value={r.recovery.troughMonth}
                              set={(troughMonth) =>
                                update({
                                  recovery: { ...r.recovery!, troughMonth },
                                })
                              }
                            />
                            <Amount
                              label="Recovery in months"
                              unit=""
                              value={r.recovery.recoveryMonth}
                              set={(recoveryMonth) =>
                                update({
                                  recovery: { ...r.recovery!, recoveryMonth },
                                })
                              }
                            />
                          </div>
                        )}
                      </>
                    )}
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

const sections = [
  { value: "cash", label: "Cash policy", status: "When to sell" },
  { value: "spending", label: "Spending", status: "Recurring costs" },
  { value: "growth", label: "Companies", status: "Growth & access" },
  { value: "left", label: "Holdings left", status: "Years 3, 5, 7 & 10" },
];

export type RunwayNavigation = {
  value: string;
  onValueChange: (tab: string) => void;
};

export function RunwayInputs(
  props: Edit & {
    result: Report | null;
    busy: boolean;
    navigation?: RunwayNavigation | undefined;
  },
) {
  const [localTab, setLocalTab] = useState("cash");
  const tab = props.navigation?.value ?? localTab;
  const select = props.navigation?.onValueChange ?? setLocalTab;
  const { source, p, change } = props;
  function field(
    key: {
      [K in keyof Settings]-?: Settings[K] extends number ? K : never;
    }[keyof Settings],
    label: string,
    unit: Unit = "$",
  ) {
    return (
      <Amount
        value={p[key]}
        label={label}
        unit={unit}
        set={(v) =>
          change({
            [key]: v,
            ...(key === "months" && p.holdToEnd ? { bridge: v } : {}),
          })
        }
      />
    );
  }
  return (
    <>
      <Tabs value={tab} onValueChange={select}>
        <SectionNavigation
          items={sections}
          label="Runway section"
          value={tab}
          onValueChange={select}
        />
        <TabsContent value="cash">
          <Cash {...props} />
        </TabsContent>
        <TabsContent value="spending" keepMounted>
          <div className="runway-stack">
            <Spending {...props} />
            <div className="plan-inputs__fields">
              {field("setup", "One-time setup")}
              <Day
                label="Start month"
                value={p.start}
                required
                set={(s) => change({ start: s.slice(0, 7) + "-01" })}
              />
              {field("months", "Duration in months", "")}
              {!p.holdToEnd && field("bridge", "Months to diversify", "")}
              {source.observed && (
                <Choice
                  label="Equity growth begins"
                  value={p.growthFrom ?? "start"}
                  items={{
                    start: "Projection start",
                    valuation:
                      "Valuation month end · " + source.observed.slice(0, 7),
                  }}
                  set={(growthFrom) => change({ growthFrom })}
                />
              )}
            </div>
            <Checkbox
              label="Hold to end without diversification"
              checked={!!p.holdToEnd}
              onCheckedChange={(holdToEnd) =>
                change({
                  holdToEnd,
                  ...(holdToEnd ? { bridge: p.months } : {}),
                })
              }
            />
            <p className="plan-inputs__copy">
              Prepay rent yearly. Include taxes. Setup and exits cost extra.
            </p>
            {!source.debts.length && (
              <Checkbox
                label="Assume no additional debt payments"
                description="No reviewed debts."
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
                        (d.balance === null
                          ? "unknown"
                          : formatMoney(d.balance))
                      : "Monthly " +
                        (d.payment === null
                          ? "unknown"
                          : formatMoney(d.payment)))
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
            <Fold label="End balance & dated cash flows">
              <div className="plan-inputs__fields">
                {field("terminal", "Required end balance")}
              </div>
              <p>
                Outside the budget only. Cash earns interest from the start.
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
                      {(control) => (
                        <Input
                          {...control}
                          value={e.name}
                          onChange={(ev) => set({ name: ev.target.value })}
                        />
                      )}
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
        </TabsContent>
        <TabsContent value="growth" keepMounted>
          <Assets {...props} />
          <Panel title="Investment assumptions">
            <div className="runway-stack">
              <div className="plan-inputs__fields">
                {!p.publicPool && (
                  <>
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
                  </>
                )}
                {field("confidence", "Target success", "%")}
                {field("cashRate", "Annual cash return", "%")}
                {field("equityRate", "Annual equity return", "%")}
              </div>
              <Fold label="Diversified returns & simulation">
                <p>
                  Return and risk are independent of weights. Remainder in cash.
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
        </TabsContent>
        <TabsContent value="left" keepMounted>
          {props.result ? (
            <Remaining {...props} report={props.result} />
          ) : (
            <p>Preview to see holdings.</p>
          )}
        </TabsContent>
      </Tabs>
    </>
  );
}

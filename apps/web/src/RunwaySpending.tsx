import { decimal } from "./runway-format";
import { useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import {
  ActionGroup,
  Button,
  Field,
  FormMessage,
  Input,
  RecordGroup,
  RecordRow,
  SearchSelect,
} from "@keel/ui";
import { currencyFractionDigits, formatHoldingsAmount } from "@keel/ui/money";
import {
  annualCost,
  budgetProblem,
  type runwayRates,
  spending,
  usdCents,
  type Budget,
  type Expense,
} from "@keel/domain/runway";
import { Amount, Choice, Day, type Edit } from "./RunwayFields";
import { formatMoney, formatDate } from "./format";
import { RunwayRequests } from "./runway-request";
import type { z } from "zod";

const money = (v: number) => formatMoney(v).replace(/\.00$/, "");
const names = new Intl.DisplayNames("en", { type: "currency" });
const currencies = Intl.supportedValuesOf("currency").map((value) => ({
  value,
  label: value + " · " + names.of(value),
}));

type Rates = z.infer<typeof runwayRates>;

type Editor = {
  start: string;
  p: Budget;
  change: (patch: Partial<Budget>) => void;
  valid: boolean;
};

function Exchange({
  start,
  currency,
  p,
  change,
  valid,
  tableRef,
}: Editor & {
  currency: string;
  tableRef: React.RefObject<Promise<Rates> | null>;
}) {
  const { loadRates, rateLabel } = useContext(RunwayRequests);
  const saved = p.quotes[currency];
  const [pending, wait] = useState(!saved);
  const [revision, reset] = useState(0);
  const quote = saved?.rate ?? NaN;
  const [suggestion, suggest] = useState<{ date: string; rate: number }>();
  const initial = saved?.reference ?? suggestion;
  const setRate = (value: number) =>
    change({
      quotes: {
        ...p.quotes,
        [currency]: { rate: value, ...(initial ? { reference: initial } : {}) },
      },
    });
  // Use the current draft when an observation arrives. Never overwrite a
  // manual edit (including an intentionally cleared rate) or a saved quote.
  const receive = useEffectEvent((data: Rates) => {
    const rate = data.rates[currency];
    if (!rate || saved?.reference) return;
    const reference = { date: data.date, rate };
    if (saved) {
      // A late suggestion is display-only. Editing the draft invalidates
      // the preview and its save retry key.
      suggest(reference);
      return;
    }
    change({
      quotes: {
        ...p.quotes,
        [currency]: { rate, reference },
      },
    });
  });
  useEffect(() => {
    if (!pending) return;
    let live = true;
    tableRef.current ??= loadRates();
    void tableRef.current
      .then(
        (data) => {
          if (live) receive(data);
        },
        () => {
          tableRef.current = null;
        },
      )
      .finally(() => {
        if (live) wait(false);
      });
    return () => {
      live = false;
    };
  }, [currency, pending, tableRef, loadRates]);
  const weaker = valid ? Number((BigInt(quote) * 9n + 5n) / 10n) : 0;
  let cost: number | undefined;
  if (valid && weaker > 0 && weaker < quote) {
    try {
      cost = spending(
        {
          ...p,
          quotes: { ...p.quotes, [currency]: { rate: weaker } },
        },
        start,
      );
    } catch {
      /* The sensitivity exceeds the supported amount. */
    }
  }
  return (
    <div className="runway-fx">
      <Amount
        key={revision}
        label={currency + " per US dollar"}
        unit=""
        precision={6}
        value={saved ? quote : null}
        set={setRate}
      />
      <div>
        {initial ? (
          <ActionGroup wrap className="runway-rate-source">
            <span className="plan-inputs__copy">
              {initial.rate !== quote && quote > 0 && (
                <strong>Custom rate · </strong>
              )}
              {rateLabel} · {formatDate(initial.date)}
            </span>
            {initial.rate !== quote && (
              <Button
                tone="quiet"
                onClick={() => {
                  setRate(initial.rate);
                  reset(revision + 1);
                }}
              >
                Use {decimal(initial.rate, 6)} {currency} per USD
              </Button>
            )}
          </ActionGroup>
        ) : (
          <p className="plan-inputs__copy">
            {pending
              ? "Checking the " + rateLabel + "…"
              : quote > 0
                ? "Custom rate"
                : "Enter a rate."}
          </p>
        )}
        <p className="plan-inputs__copy">
          Fixed across {currency} expenses.{" "}
          {cost !== undefined && (
            <>
              If $1 buys about 10% less ({decimal(weaker, 6)} {currency}), year
              one costs <strong>{money(cost)}</strong>.
            </>
          )}
        </p>
      </div>
    </div>
  );
}
function paymentLabel(
  e: Expense,
  quotes: Budget["quotes"],
  projected: boolean,
) {
  if (e.currency === "USD") return money(e.amount);
  const digits = currencyFractionDigits(e.currency);
  const original =
    BigInt(e.amount) >= 1000n * 10n ** BigInt(digits)
      ? formatHoldingsAmount(e.amount, e.currency)
      : e.currency + " " + decimal(e.amount, digits);
  if (!projected) return original;
  const cents = usdCents(e, quotes);
  const equivalent =
    cents >= 1_000_000 ? formatHoldingsAmount(cents) : money(cents);
  return original + " ≈ " + equivalent;
}

function Items({ p, change, valid, month, start }: Editor & { month: string }) {
  const tableRef = useRef<Promise<Rates> | null>(null);
  const [open, edit] = useState("");
  const priorAmounts = useRef(new Map<string, number>());
  return (
    <div className="runway-stack">
      <p className="plan-inputs__copy">
        Inflation starts after 12 months per expense.
      </p>
      <RecordGroup>
        {p.expenses.map((e) => {
          const rent = e.id === "rent";
          const update = (patch: Partial<Expense>) =>
            change({
              expenses: p.expenses.map((x) =>
                x === e ? { ...e, ...patch } : x,
              ),
            });
          const expanded = open === e.id;
          const filled =
            Number.isSafeInteger(e.amount) &&
            e.amount >= 0 &&
            Number.isSafeInteger(e.inflation);
          return (
            <div key={e.id} className="runway-cost">
              <RecordRow
                title={e.name || "New expense"}
                detail={
                  filled
                    ? paymentLabel(e, p.quotes, valid) +
                      (rent
                        ? " each " + month
                        : e.cadence === "spread"
                          ? " per year, paid monthly"
                          : e.cadence === "prepay"
                            ? " every " + (e.everyYears ?? 1) + " yr"
                            : " monthly") +
                      (e.start ? " from " + e.start.slice(0, 7) : "") +
                      " · " +
                      e.inflation / 10000 +
                      "%\u00a0inflation"
                    : "Check amount and inflation"
                }
                value={
                  valid && !e.everyYears
                    ? money(annualCost(e, p.quotes)) + " / yr"
                    : undefined
                }
                action={
                  <Button
                    aria-expanded={expanded}
                    aria-label={
                      (expanded ? "Close " : "Edit ") + (e.name || "expense")
                    }
                    onClick={() => edit(expanded ? "" : e.id)}
                  >
                    {expanded ? "Close" : "Edit"}
                  </Button>
                }
              />
              {expanded && (
                <div className="runway-editor">
                  <div className="runway-expense">
                    {!rent && (
                      <Field label="Expense name">
                        {(control) => (
                          <Input
                            {...control}
                            value={e.name}
                            maxLength={60}
                            onChange={(ev) => update({ name: ev.target.value })}
                          />
                        )}
                      </Field>
                    )}
                    <Field label="Currency">
                      <SearchSelect
                        label="Currency"
                        searchLabel="Find a currency"
                        placeholder="Choose a currency"
                        items={currencies}
                        value={e.currency}
                        onChange={(currency) => {
                          if (!currency || currency === e.currency) return;
                          priorAmounts.current.set(e.id + e.currency, e.amount);
                          update({
                            currency,
                            amount:
                              priorAmounts.current.get(e.id + currency) ?? NaN,
                          });
                        }}
                      />
                    </Field>
                    <Amount
                      unit=""
                      key={e.currency}
                      label={
                        (rent
                          ? "Annual rent"
                          : e.cadence === "prepay"
                            ? "Payment"
                            : e.cadence === "spread"
                              ? "Annual amount"
                              : "Monthly amount") +
                        " (" +
                        e.currency +
                        ")"
                      }
                      suffix={e.currency}
                      precision={currencyFractionDigits(e.currency)}
                      value={e.amount}
                      set={(amount) => update({ amount })}
                    />
                    <Amount
                      label="Annual inflation"
                      unit="%"
                      value={e.inflation}
                      set={(inflation) => update({ inflation })}
                    />
                    {!rent && (
                      <>
                        <Day
                          label="First payment month"
                          value={e.start ?? ""}
                          set={(v) =>
                            update({
                              start: v ? v.slice(0, 7) + "-01" : undefined,
                            })
                          }
                        />
                        <Choice
                          label="Payment timing"
                          value={e.cadence ?? "monthly"}
                          items={{
                            monthly: "Monthly amount",
                            spread: "Annual total split monthly",
                            prepay: "Pay upfront",
                          }}
                          set={(cadence) =>
                            update({
                              cadence,
                              everyYears: undefined,
                              replacement: undefined,
                            })
                          }
                        />
                        {e.cadence === "prepay" && (
                          <Amount
                            unit=""
                            label="Repeat every (years)"
                            value={e.everyYears ?? 1}
                            set={(everyYears) => update({ everyYears })}
                          />
                        )}
                        <Choice
                          label="Replacement costs"
                          value={e.replacement ?? "none"}
                          items={{
                            none: "Ordinary expense",
                            saving: "Replacement savings",
                            purchase: "Replacement purchase",
                          }}
                          set={(mode) =>
                            update({
                              replacement: mode === "none" ? undefined : mode,
                              ...(mode === "purchase"
                                ? { cadence: "prepay" as const }
                                : {}),
                            })
                          }
                        />
                      </>
                    )}
                  </div>
                  {e.currency !== "USD" && (
                    <Exchange
                      start={start}
                      key={e.currency}
                      p={p}
                      valid={valid}
                      tableRef={tableRef}
                      change={change}
                      currency={e.currency}
                    />
                  )}
                  {!rent && (
                    <ActionGroup>
                      <Button
                        tone="quiet"
                        onClick={() => {
                          change({
                            expenses: p.expenses.filter((x) => x !== e),
                          });
                          edit("");
                        }}
                      >
                        Remove expense
                      </Button>
                    </ActionGroup>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </RecordGroup>
      <ActionGroup wrap>
        <Button
          disabled={p.expenses.length >= 12}
          onClick={() => {
            const id = crypto.randomUUID();
            change({
              expenses: [
                ...p.expenses,
                { id, name: "", currency: "USD", amount: 0, inflation: 0 },
              ],
            });
            edit(id);
          }}
        >
          Add monthly expense
        </Button>
      </ActionGroup>
    </div>
  );
}

export function Spending({ p, change }: Edit) {
  const prior = useRef<Budget | null>(null);
  const quotes = useRef<Budget["quotes"]>({});
  const b = p.itemized;
  const issue = b ? budgetProblem(b) : null;
  const month = Number(p.start.slice(5, 7));
  const remainder = p.budget - p.rent;
  const canSplit = Number.isSafeInteger(remainder) && remainder >= 0;
  function update(patch: Partial<Budget>) {
    if (!b) return;
    const expenses = patch.expenses ?? b.expenses;
    Object.assign(quotes.current, b.quotes, patch.quotes);
    const used = new Set(expenses.map((e) => e.currency));
    change({
      itemized: {
        expenses,
        quotes: Object.fromEntries(
          Object.entries(quotes.current).filter(([code]) => used.has(code)),
        ),
      },
    });
  }
  return (
    <>
      <div className="plan-inputs__fields">
        <Choice
          label="Recurring spending"
          items={{ total: "Annual budget", items: "Itemized expenses" }}
          value={b ? "items" : "total"}
          set={(mode) => {
            if (mode === "total") {
              prior.current = b ?? null;
              change({ itemized: null });
              return;
            }
            change({
              itemized: prior.current ?? {
                expenses: [
                  {
                    id: "rent",
                    name: "Rent",
                    currency: "USD",
                    amount: p.rent,
                    inflation: p.rentInflation,
                  },
                  {
                    id: crypto.randomUUID(),
                    name: "Other spending",
                    currency: "USD",
                    amount: canSplit
                      ? Number((BigInt(remainder) + 6n) / 12n)
                      : NaN,
                    inflation: p.inflation,
                  },
                ],
                quotes: {},
              },
            });
          }}
        />
        {b ? (
          issue ? (
            <FormMessage tone="error">{issue}</FormMessage>
          ) : (
            <p>
              Year 1 spending · <strong>{money(spending(b, p.start))}</strong>
            </p>
          )
        ) : (
          <>
            <Amount
              label="First-year budget"
              value={p.budget}
              set={(budget) => change({ budget })}
            />
            <Amount
              label="Rent within budget"
              value={p.rent}
              set={(rent) => change({ rent })}
            />
            <Amount
              label="Other spending growth"
              unit="%"
              value={p.inflation}
              set={(inflation) => change({ inflation })}
            />
            <Amount
              label="Annual rent growth"
              unit="%"
              value={p.rentInflation}
              set={(rentInflation) => change({ rentInflation })}
            />
          </>
        )}
      </div>
      {b ? (
        <Items
          start={p.start}
          p={b}
          change={update}
          valid={!issue}
          month={
            month >= 1 && month <= 12
              ? new Date(Date.UTC(2000, month - 1, 1)).toLocaleString("en-US", {
                  month: "long",
                  timeZone: "UTC",
                })
              : "plan anniversary"
          }
        />
      ) : (
        <p className="plan-inputs__copy">
          Itemizing rounds monthly spending to cents. Only the selected budget
          applies.
        </p>
      )}
    </>
  );
}

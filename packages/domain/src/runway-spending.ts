import { z } from "zod";

const currency = z.string().regex(/^[A-Z]{3}$/);
const rate = z.int().min(1).max(1_000_000_000_000);
export const runwayRates = z.strictObject({
  date: z.iso.date(),
  rates: z.record(currency, rate),
});
export const itemizedBudget = z.strictObject({
  expenses: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(64),
        name: z.string().trim().min(1).max(60),
        currency,
        start: z.iso.date().regex(/-01$/).optional(),
        cadence: z.enum(["monthly", "spread", "prepay"]).optional(),
        everyYears: z.int().min(1).max(50).optional(),
        replacement: z.enum(["saving", "purchase"]).optional(),
        amount: z.int().min(0).max(10_000_000_000_000),
        inflation: z.int().min(-500_000).max(500_000),
      }),
    )
    .min(1)
    .max(12),
  quotes: z.record(
    currency,
    z.strictObject({
      rate,
      reference: z.strictObject({ date: z.iso.date(), rate }).optional(),
    }),
  ),
});
export type Budget = z.infer<typeof itemizedBudget>;
export type Expense = Budget["expenses"][number];
const units = new Map<string, bigint>();
// A quote is native units per dollar in millionths. Round each payment only once.
export function usdCents(e: Expense, quotes: Budget["quotes"]) {
  if (e.currency === "USD") return e.amount;
  const quote = quotes[e.currency]?.rate;
  if (!quote || !rate.safeParse(quote).success)
    throw new RangeError(
      "Edit " +
        e.name +
        " to set a positive " +
        e.currency +
        " rate per US dollar.",
    );
  let unit = units.get(e.currency);
  if (!unit) {
    const digits = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: e.currency,
    }).resolvedOptions().maximumFractionDigits;
    unit = 10n ** BigInt(digits ?? 2);
    units.set(e.currency, unit);
  }
  const divisor = unit * BigInt(quote);
  const cents = Number(
    (BigInt(e.amount) * 100_000_000n + divisor / 2n) / divisor,
  );
  if (!Number.isSafeInteger(cents))
    throw new RangeError("Check the converted payment for " + e.name + ".");
  return cents;
}
export function annualCost(e: Expense, quotes: Budget["quotes"]) {
  const total = Number(
    BigInt(usdCents(e, quotes)) *
      (e.id === "rent" || (e.cadence && e.cadence !== "monthly") ? 1n : 12n),
  );
  if (!Number.isSafeInteger(total))
    throw new RangeError("Check the annual cost of " + e.name + ".");
  return total;
}
export function spending({ expenses, quotes }: Budget, start?: string) {
  const total = expenses.reduce((sum, e) => {
    if (!start || !e.start || e.start <= start)
      return sum + annualCost(e, quotes);
    const offset =
      (Number(e.start.slice(0, 4)) - Number(start.slice(0, 4))) * 12 +
      Number(e.start.slice(5, 7)) -
      Number(start.slice(5, 7));
    if (offset >= 12) return sum;
    const amount = usdCents(e, quotes);
    if (e.id === "rent" || e.cadence === "prepay") return sum + amount;
    const months = 12 - offset;
    return (
      sum +
      (e.cadence === "spread"
        ? Number(BigInt(amount) / 12n) * months + Math.min(months, amount % 12)
        : amount * months)
    );
  }, 0);
  if (!Number.isSafeInteger(total) || total > 10_000_000_000_000)
    throw new RangeError("Reduce the annual spending total.");
  return total;
}
export function budgetProblem(b: Budget) {
  if (
    b.expenses.filter((e) => e.id === "rent").length !== 1 ||
    new Set(b.expenses.map((e) => e.id)).size !== b.expenses.length
  )
    return "Include one annual rent and unique monthly expenses.";
  if (
    b.expenses.some((e) => e.replacement === "saving") &&
    b.expenses.some((e) => e.replacement === "purchase")
  )
    return "Choose replacement savings or purchases, not both.";
  for (const e of b.expenses) {
    if (e.id === "rent" && (e.cadence || e.everyYears || e.replacement))
      return "Keep rent as an annual payment.";
    if (
      (e.everyYears || e.replacement === "purchase") &&
      e.cadence !== "prepay"
    )
      return "Use annual prepayment for scheduled purchases.";
    const name = e.name.trim();
    if (!name) return "Name each expense.";
    if (
      !Number.isSafeInteger(e.amount) ||
      e.amount < 0 ||
      e.amount > 10_000_000_000_000
    )
      return "Enter a valid amount in " + e.currency + " for " + name + ".";
    if (!Number.isSafeInteger(e.inflation) || Math.abs(e.inflation) > 500000)
      return "Use −50% to 50% annual inflation for " + name + ".";
    if (
      e.currency !== "USD" &&
      !rate.safeParse(b.quotes[e.currency]?.rate).success
    )
      return (
        "Edit " +
        name +
        " to set a positive rate up to 1,000,000 " +
        e.currency +
        " per US dollar."
      );
  }
  try {
    spending(b);
  } catch (e) {
    return e instanceof RangeError ? e.message : "Check the expense amounts.";
  }
  return null;
}

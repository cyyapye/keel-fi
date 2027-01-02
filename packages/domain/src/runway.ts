import { spending } from "./runway-spending";
export * from "./runway-spending";
import { z } from "zod";
import {
  checkPlan,
  defaultRule,
  ENGINE,
  PPM,
  runwaySource,
  settings,
  type Settings,
  type RunwaySource,
} from "./runway-model";
import { calendar, market } from "./runway-market";
import { ledger, proceeds } from "./runway-ledger";
export * from "./runway-model";
export { calendar, market, ledger, proceeds };

// Return the first passing integer, including replay of the winning boundary.
function first(pass: (value: number) => boolean, max: number) {
  if (pass(0)) return 0;
  let lo = 1,
    hi = Math.min(max, 100000);
  while (!pass(hi)) {
    if (hi === max) return null;
    lo = hi + 1;
    hi = Math.min(hi * 2, max);
  }
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (pass(mid)) hi = mid;
    else lo = mid + 1;
  }
  return pass(lo) ? lo : null;
}
export function solveShock(source: RunwaySource, p: Settings, target: number) {
  const flows = calendar(source, p);
  const funded = (shock: number) => {
    const r = ledger(source, { ...p, shock }, flows, target, false);
    return !r.bridgeFailed && r.available >= target;
  };
  if (
    p.publicPool ||
    p.refill ||
    !p.bridge ||
    !p.rules.some((r) => r.shock && r.override === null)
  )
    return null;
  return first(funded, 20 * PPM);
}
const movement = z.object({
  company: z.string().nullable().optional(),
  date: z.string(),
  name: z.string(),
  account: z.string(),
  kind: z.string(),
  gross: z.int(),
  net: z.int(),
  tax: z.int(),
  carry: z.int(),
  fee: z.int(),
  withheld: z.int(),
});
const gap = z.object({ date: z.string(), amount: z.int() }).nullable();
const comparison = z.object({
  name: z.string(),
  available: z.int(),
  required: z.int(),
  gap,
  bridge: z.int(),
  retained: z.int().nullable(),
});
export const runwayReport = z.object({
  engine: z.literal(ENGINE),
  transition: z.string(),
  bridgeFailed: z.boolean(),
  available: z.int(),
  required: z.int(),
  at90: z.int(),
  at95: z.int(),
  inception: z.int(),
  gap,
  breach: z.string().nullable(),
  warnings: z.array(z.string()),
  incomplete: z.boolean(),
  retainable: z.int().nullable(),
  requiredFromGroup: z.int(),
  terminal: z.int(),
  extra: z.int().nullable(),
  success: z.int().nullable(),
  sustainable: z.int().nullable(),
  breakEven: z.int().nullable(),
  alternatives: z.array(comparison),
  firstSale: movement.nullable(),
  firstSales: z.array(movement),
  external: gap,
  openingCapital: z.array(
    z.object({ id: z.string(), value: z.int(), net: z.int().nullable() }),
  ),
  yearOne: z.int(),
  checkpoints: z.array(
    z.object({
      year: z.int(),
      date: z.iso.date(),
      positions: z.array(
        z.object({
          id: z.string(),
          value: z.int(),
          shares: z.int().nullable(),
        }),
      ),
    }),
  ),
  lines: z.array(
    z.object({
      start: z.string(),
      opening: z.int(),
      openingLocked: z.int(),
      openingRetained: z.int(),
      growth: z.int(),
      income: z.int(),
      expenses: z.int(),
      sales: z.int(),
      refills: z.int(),
      closingCash: z.int().nullable(),
      reserveChecks: z.array(
        z.object({
          date: z.iso.date(),
          afterBills: z.int(),
          raised: z.int(),
          remaining: z.int(),
        }),
      ),
      distributions: z.int(),
      costs: z.int(),
      shortfall: z.int(),
      accessible: z.int(),
      locked: z.int(),
      retained: z.int(),
      events: z.array(movement),
    }),
  ),
});
export type Report = z.infer<typeof runwayReport>;
function coverage(source: RunwaySource, p: Settings) {
  const missing = source.problems.slice(),
    warnings: string[] = [];
  if (!source.baseline && !p.additions.length && !source.assets.length)
    missing.push("No opening balances. Review Holdings.");
  if (!(p.itemized ? spending(p.itemized, p.start) : p.budget))
    warnings.push("Zero recurring spending.");
  if (source.observed && source.observed > p.start)
    warnings.push("Baseline after start. Opening balances are hypothetical.");
  if (!source.debts.length && !p.assumeNoDebt)
    missing.push("Confirm debt under Spending.");
  const byId = new Map(p.rules.map((r) => [r.id, r]));
  for (const a of [...source.assets, ...p.additions]) {
    const r = byId.get(a.id) ?? defaultRule(a);
    if (a.excluded || a.value === null)
      warnings.push(
        a.name +
          " excluded · " +
          (a.excluded ?? "missing value") +
          " · " +
          a.account,
      );
    else if (
      (r.access || r.distributions.length) &&
      !proceeds(
        a.mark,
        a.value,
        r.terms,
        r.terms.method === "itemized" ? r.terms.basis : null,
      )
    )
      warnings.push(a.name + " has unknown net proceeds.");
  }
  for (const d of source.debts) {
    if (p.includedDebts.includes(d.id)) continue;
    if (
      !d.treatment ||
      d.balance === null ||
      (d.treatment === "add_to_household_burn" && d.payment === null)
    )
      missing.push(d.name + " needs a payment assumption.");
  }
  return {
    incomplete: missing.length > 0,
    warnings: [...missing, ...warnings],
  };
}
export function previewRunway(input: RunwaySource, plan: Settings): Report {
  const source = runwaySource.parse(input),
    p = settings.parse(plan);
  checkPlan(source, p);
  const flows = calendar(source, p),
    m = market(p, flows.months);
  const r = ledger(source, p, flows, m.required),
    c = coverage(source, p);
  const qualified = !c.incomplete && !r.bridgeFailed;
  const alternatives: Report["alternatives"] = [];
  function compare(
    name: string,
    q: Parameters<typeof ledger>[1],
    required = m.required,
  ) {
    const trial = ledger(source, q, flows, required, false);
    alternatives.push({
      name,
      bridge: q.bridge,
      available: trial.available,
      required,
      gap: trial.gap,
      retained:
        !c.incomplete && !trial.bridgeFailed && trial.available >= required
          ? trial.retainable
          : null,
    });
  }
  compare("Diversify now", { ...p, bridge: 0 }, m.start);
  compare("At transition", p);
  if (p.months >= 36 && p.bridge !== 36) {
    const longer = { ...p, bridge: 36 };
    compare(
      "36-month bridge",
      longer,
      market(longer, flows.months, p.paths, false).required,
    );
  }
  compare(
    "Hold to end",
    { ...p, bridge: p.months, holdToEnd: true },
    p.terminal,
  );
  compare("No distributions", {
    ...p,
    rules: p.rules.map((a) => ({ ...a, distributions: [] })),
  });
  // Replace the return path, preserving which holdings may stay concentrated.
  const neutral = { ...p, bridgeGrowth: "annual" as const };
  compare("Zero growth", { ...neutral, cashRate: 0, equityRate: 0 });
  for (const rate of [0, 5, 7])
    compare("Cash 3.5% · equity " + rate + "%", {
      ...neutral,
      cashRate: 35000,
      equityRate: rate * 10000,
    });
  if (!p.publicPool && p.rules.some((a) => a.shock && a.override === null)) {
    for (const shock of [-50, -30, 0, 25, 50, 100, 200])
      compare("Group " + (shock > 0 ? "+" : "") + shock + "%", {
        ...p,
        shock: shock * 10000,
      });
  }
  // A one-cent change can advance a refill by months. Binary searches
  // cannot certify a minimum or maximum across those discontinuities.
  const extra =
    c.incomplete || p.refill
      ? null
      : first((value) => {
          const trial = ledger(source, p, flows, m.required, false, value);
          return !trial.bridgeFailed && trial.available >= m.required;
        }, 10_000_000_000_000);
  // Fixed rent and one-time expenses do not scale with discretionary spending.
  function affordable(variable: number) {
    const changed = calendar(source, { ...p, budget: p.rent + variable });
    const bridge = ledger(source, p, changed, 0, false);
    return (
      !bridge.bridgeFailed && bridge.available >= m.threshold(changed.months)
    );
  }
  let sustainable = null;
  if (!c.incomplete && !p.refill && !p.itemized && affordable(0)) {
    let low = 0,
      high = Math.max(1, p.budget - p.rent);
    const cap = 10_000_000_000_000 - p.rent;
    while (high < cap && affordable(high)) {
      low = high;
      high = Math.min(high * 2, cap);
    }
    while (low < high) {
      const mid = low + Math.ceil((high - low) / 2);
      if (affordable(mid)) low = mid;
      else high = mid - 1;
    }
    if (affordable(low)) sustainable = p.rent + low;
  }
  const firstSales = new Map<
    string,
    (typeof r.lines)[number]["events"][number]
  >();
  for (const row of r.lines)
    for (const e of row.events) {
      if (
        e.company &&
        (e.kind === "Sale" || e.kind === "Refill") &&
        !firstSales.has(e.company)
      )
        firstSales.set(e.company, e);
    }
  return runwayReport.parse({
    firstSales: [...firstSales.values()],
    ...r,
    engine: ENGINE,
    yearOne: p.itemized ? spending(p.itemized, p.start) : p.budget,
    alternatives,
    required: m.required,
    at90: m.at90,
    at95: m.at95,
    inception: m.start,
    warnings: [
      ...c.warnings,
      ...r.warnings.filter((w) => !c.warnings.includes(w)),
    ],
    incomplete: c.incomplete,
    firstSale:
      r.lines
        .flatMap((l) => l.events)
        .find((e) => e.kind === "Sale" || e.kind === "Refill") ?? null,
    success:
      qualified && p.bridge < p.months
        ? m.success(r.available - r.retainable)
        : null,
    retainable: qualified && r.available >= m.required ? r.retainable : null,
    extra,
    sustainable,
    breakEven: c.incomplete ? null : solveShock(source, p, m.required),
  });
}

import { usdCents } from "./runway-spending";
import {
  dateAt,
  PPM,
  safe,
  scale,
  type RunwaySource,
  type Settings,
} from "./runway-model";

export type Payment = {
  date: string;
  name: string;
  amount: number;
  type: "income" | "expense";
};
export function monthDistance(from: string, to: string) {
  return (
    (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 +
    Number(to.slice(5, 7)) -
    Number(from.slice(5, 7))
  );
}
export function calendar(source: RunwaySource, p: Settings) {
  let variable = p.budget - p.rent,
    rent = p.rent;
  const items = p.itemized?.expenses.map((e) => ({ ...e }));
  if (items) variable = rent = 0;
  const payments = p.events.slice();
  let monthlyDebt = 0;
  for (const d of source.debts) {
    if (p.includedDebts.includes(d.id)) continue;
    if (d.treatment === "reserve_from_liquidity" && d.balance)
      payments.push({
        date: p.start,
        name: d.name,
        amount: d.balance,
        type: "expense",
      });
    if (d.treatment === "add_to_household_burn" && d.payment)
      monthlyDebt = safe(monthlyDebt + d.payment);
  }
  const pre = payments
    .filter((e) => e.date < p.start)
    .sort((a, b) => a.date.localeCompare(b.date));
  const byMonth = new Map<string, Payment[]>();
  for (const e of payments) {
    const key = e.date.slice(0, 7);
    if (!byMonth.has(key)) byMonth.set(key, []);
    byMonth.get(key)!.push(e);
  }
  const months = Array.from({ length: p.months }, (_, i) => {
    const start = dateAt(p.start, i),
      last = new Date(Date.parse(dateAt(p.start, i + 1)) - 86400000)
        .toISOString()
        .slice(0, 10);
    const days = Number(last.slice(-2)),
      index = i % 12;
    if (i && index === 0) {
      variable = scale(variable, PPM + p.inflation);
      rent = scale(rent, PPM + p.rentInflation);
    }
    const monthly: Payment[] = [];
    const rows = byMonth.get(start.slice(0, 7)) ?? [];
    if (items && p.itemized) {
      for (const e of items) {
        const first = e.start ?? p.start;
        if (start < first) continue;
        const elapsed = monthDistance(first, start);
        const offset = elapsed % 12;
        if (elapsed && !offset) e.amount = scale(e.amount, PPM + e.inflation);
        const total = usdCents(e, p.itemized.quotes);
        if (e.id === "rent" || e.cadence === "prepay") {
          if (elapsed % (12 * (e.everyYears ?? 1)) === 0 && total)
            rows.push({
              date: start,
              name: e.name,
              type: "expense",
              amount: total,
            });
        } else {
          const amount =
            e.cadence === "spread"
              ? Number(BigInt(total) / 12n) +
                (offset < Number(BigInt(total) % 12n) ? 1 : 0)
              : total;
          monthly.push({ date: last, name: e.name, type: "expense", amount });
        }
      }
    }
    const end = items
      ? safe(monthly.reduce((n, e) => n + e.amount, 0))
      : Number(BigInt(variable) / 12n) +
        (index < Number(BigInt(variable) % 12n) ? 1 : 0);
    // Same-day payments share a ledger entry. The pinned debts retain the breakdown.
    if (monthlyDebt)
      rows.push({
        date: start,
        name: "Debt payments",
        amount: monthlyDebt,
        type: "expense",
      });
    if (!i && p.setup)
      rows.push({
        date: start,
        name: "Setup",
        type: "expense",
        amount: p.setup,
      });
    if (!index && rent)
      rows.push({ date: start, name: "Rent", type: "expense", amount: rent });
    const opening = new Map<string, { income: number; expense: number }>();
    opening.set(start, { income: 0, expense: 0 });
    // Split the compounded rate at the same instants as the account ledger,
    // including post-transition distributions held outside the funded pool.
    for (const rule of p.rules)
      for (const d of rule.distributions) {
        if (d.date.startsWith(start.slice(0, 7)))
          opening.set(d.date, { income: 0, expense: 0 });
      }
    for (const row of rows) {
      const batch = opening.get(row.date) ?? { income: 0, expense: 0 };
      batch[row.type] = safe(batch[row.type] + row.amount);
      opening.set(row.date, batch);
    }
    return {
      start,
      last,
      days,
      end,
      monthly,
      rows,
      opening: [...opening]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, v]) => ({ date, ...v })),
    };
  });
  return { pre, months };
}
export type Month = ReturnType<typeof calendar>["months"][number];
const DEN = 1_000_000_000n;
export const factor = (x: number) => BigInt(Math.round(x * Number(DEN)));
export function grow(value: number, rate: bigint) {
  return safe((BigInt(value) * rate + DEN / 2n) / DEN);
}
// Mulberry32 and Box-Muller. Only dimensionless return factors use real arithmetic.
function sampler(p: Settings) {
  let s = p.seed;
  function uniform() {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) + 0.5;
  }
  const gross = 1 + p.mean / PPM,
    v = Math.log1p((p.volatility / PPM / gross) ** 2);
  const mu = (Math.log(gross) - v / 2 + Math.log1p(-p.fee / PPM)) / 12,
    sd = Math.sqrt(v / 12);
  return () =>
    mu +
    sd *
      Math.sqrt(-2 * Math.log(uniform() / 4294967296)) *
      Math.cos((2 * Math.PI * uniform()) / 4294967296);
}
export function meanRate(p: Settings) {
  return ((1 + p.mean / PPM) * (1 - p.fee / PPM)) ** (1 / 12);
}
function steps(months: Month[]) {
  return months.flatMap((m, i) =>
    m.opening.map((flow, j) => {
      const next = m.opening[j + 1];
      return {
        i,
        fraction:
          ((next ? Number(next.date.slice(-2)) : m.days + 1) -
            Number(flow.date.slice(-2))) /
          m.days,
        before: BigInt(flow.expense) - BigInt(flow.income),
        after: next ? 0n : BigInt(m.end),
      };
    }),
  );
}
type Step = ReturnType<typeof steps>[number];
// Invert nearest-cent growth exactly. A future deposit cannot cover a past bill.
function backwards(
  schedule: Step[],
  rates: bigint[],
  target: number,
  from: number,
) {
  let need = BigInt(target);
  for (let j = schedule.length - 1; j >= from; j--) {
    const f = schedule[j]!,
      r = rates[j]!;
    need = ((need + f.after) * DEN + r - 1n - DEN / 2n) / r + f.before;
    if (need < 0n) need = 0n;
  }
  return safe(need);
}
export function quantile(values: number[], confidence: number) {
  return values[Math.ceil((values.length * confidence) / PPM) - 1]!;
}
export function market(
  p: Settings,
  months: Month[],
  count = p.paths,
  retain = true,
) {
  const schedule = steps(months),
    random = sampler(p);
  let cut = schedule.findIndex((f) => f.i === p.bridge);
  if (cut < 0) cut = schedule.length;
  const runs = p.volatility ? count : 1;
  const paths: bigint[][] = [],
    start: number[] = [],
    remaining: number[] = [];
  for (let n = 0; n < runs; n++) {
    let last = -1,
      log = 0;
    const rates = schedule.map((f) => {
      if (f.i !== last) {
        last = f.i;
        log = random();
      }
      return factor(Math.exp(log * f.fraction));
    });
    start.push(backwards(schedule, rates, p.terminal, 0));
    remaining.push(backwards(schedule, rates, p.terminal, cut));
    if (retain) paths.push(rates);
  }
  const order = (a: number, b: number) => a - b;
  start.sort(order);
  remaining.sort(order);
  const required = quantile(remaining, p.confidence);
  const threshold = (updated: Month[]) => {
    const next = steps(updated);
    return quantile(
      paths.map((r) => backwards(next, r, p.terminal, cut)).sort(order),
      p.confidence,
    );
  };
  return {
    start: quantile(start, p.confidence),
    required,
    // Three binomial standard errors in rank for the offline quantile check.
    rankInterval: (values: "start" | "remaining") => {
      const q = p.confidence / PPM,
        distance = 3 * Math.sqrt(runs * q * (1 - q)),
        sorted = values === "start" ? start : remaining;
      return [
        sorted[Math.max(0, Math.floor(runs * q - distance) - 1)]!,
        sorted[Math.min(runs - 1, Math.ceil(runs * q + distance) - 1)]!,
      ];
    },
    threshold,
    at90: quantile(remaining, 900000),
    at95: quantile(remaining, 950000),
    success: (available: number) =>
      scale(remaining.filter((n) => n <= available).length, PPM, runs),
  };
}

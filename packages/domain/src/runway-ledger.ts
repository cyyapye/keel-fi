import {
  type Asset,
  type Rule,
  type Settings,
  type RunwaySource,
  PPM,
  safe,
  scale,
  defaultRule,
  dateAt,
} from "./runway-model";
import { factor, grow, meanRate, type calendar } from "./runway-market";

export function proceeds(
  mark: Asset["mark"],
  gross: number,
  t: Rule["terms"],
  basis: number | null,
) {
  if (t.method === "unknown") return null;
  if (t.method === "net") {
    const net = scale(gross, t.retention);
    return { gross, net, tax: 0, carry: 0, fee: 0, withheld: gross - net };
  }
  if (
    basis === null ||
    mark === "unknown" ||
    (mark === "gross" && t.carry === null)
  )
    return null;
  const fee = scale(gross, t.fee);
  const profit = Math.max(0, gross - basis - fee);
  const carry = mark === "net" ? 0 : scale(profit, t.carry!);
  const tax = scale(profit - carry, t.tax);
  return {
    gross,
    net: gross - fee - tax - carry,
    tax,
    carry,
    fee,
    withheld: 0,
  };
}
const movement = {
  date: "",
  name: "",
  account: "",
  kind: "",
  gross: 0,
  net: 0,
  tax: 0,
  carry: 0,
  fee: 0,
  withheld: 0,
};
export type Movement = typeof movement;
function line(start: string) {
  return {
    start,
    opening: 0,
    openingLocked: 0,
    openingRetained: 0,
    growth: 0,
    income: 0,
    expenses: 0,
    sales: 0,
    distributions: 0,
    costs: 0,
    shortfall: 0,
    accessible: 0,
    locked: 0,
    retained: 0,
    events: [] as Movement[],
  };
}
export type LedgerLine = ReturnType<typeof line>;
type Book = {
  a: Asset;
  r: Rule;
  value: number;
  basis: number | null;
  remaining: number;
  anchor: number;
  current: number;
  at: number;
  shares: boolean;
};
function book(a: Asset, r: Rule): Book {
  return {
    a,
    r,
    value: a.value ?? 0,
    basis: r.terms.method === "itemized" ? r.terms.basis : null,
    remaining: PPM,
    anchor: a.value ?? 0,
    current: PPM,
    at: PPM,
    shares: false,
  };
}
function slice(b: Book, value: number) {
  const basis =
    b.basis === null ? null : b.value ? scale(b.basis, value, b.value) : 0;
  return { basis, result: proceeds(b.a.mark, value, b.r.terms, basis) };
}
function fractionOfPath(path: Settings["path"], t: number, shock: number) {
  if (path === "early") return PPM + shock;
  if (path === "late") return t >= 1 ? PPM + shock : PPM;
  if (path === "recovery") return Math.round(500000 + (500000 + shock) * t);
  return Math.round(PPM + shock * t);
}
export function ledger(
  source: RunwaySource,
  p: Settings & { bridgeGrowth?: "annual" },
  flows: ReturnType<typeof calendar>,
  target: number,
  detail = true,
  extra = 0,
) {
  const rules = new Map(p.rules.map((r) => [r.id, r]));
  const accounts = [...source.assets, ...p.additions]
    .filter((a) => !a.excluded && a.value !== null)
    .map((a) => book(a, rules.get(a.id) ?? defaultRule(a)))
    .sort((a, b) => a.r.priority - b.r.priority);
  const warnings = new Set<string>();
  const lines: LedgerLine[] = [];
  const transition = dateAt(p.start, p.bridge);
  let unpledged = 0,
    cash = extra,
    pool = 0,
    available = 0,
    retainable = 0,
    requiredFromGroup = 0;
  let row = line(p.start),
    switched = false,
    bridgeFailed = false;
  let gap: { date: string; amount: number } | null = null,
    breach: string | null = null;
  const cashLike = (b: Book) =>
    !b.shares && (b.a.kind === "cash" || b.a.kind === "treasury");
  const group = (b: Book) => b.r.shock || b.r.override !== null;
  const eligible = (b: Book, date: string) =>
    (b.a.kind !== "private" || b.shares) &&
    b.r.access !== null &&
    b.r.access <= date;
  const released = new Map<
    string,
    { b: Book; d: Rule["distributions"][number] }[]
  >();
  for (const b of accounts) {
    for (const d of b.r.distributions) {
      if (b.a.kind !== "private")
        throw new RangeError("Only private holdings can distribute.");
      if (!released.has(d.date)) released.set(d.date, []);
      released.get(d.date)!.push({ b, d });
    }
  }
  function quote(b: Book, date: string) {
    if (!eligible(b, date)) return null;
    return slice(b, b.value).result;
  }
  function balances(date: string) {
    let accessible = cash + pool,
      locked = 0,
      retained = unpledged;
    for (const b of accounts) {
      if (!b.value) continue;
      if (!quote(b, date)?.net) locked += b.value;
      else if (switched) retained += b.value;
      else accessible += b.value;
    }
    return {
      accessible: safe(accessible),
      locked: safe(locked),
      retained: safe(retained),
    };
  }
  function move(b: Book, date: string, value: number, kind: string) {
    const { basis, result } = slice(b, value);
    if (!result) {
      warnings.add(b.a.name + " has unknown net proceeds.");
      return;
    }
    b.value -= value;
    b.anchor = b.value;
    b.at = b.current;
    if (b.basis !== null) b.basis -= basis!;
    if (kind === "Shares") {
      const shares = book(
        { ...b.a, kind: "taxable", value: result.net, mark: "net" },
        { ...b.r, terms: { method: "net", retention: PPM }, distributions: [] },
      );
      shares.shares = true;
      shares.current = shares.at = b.at;
      accounts.push(shares);
      accounts.sort((a, c) => a.r.priority - c.r.priority);
    } else if (switched && kind === "Distribution")
      unpledged = safe(unpledged + result.net);
    else cash = safe(cash + result.net);
    if (detail) {
      if (kind === "Distribution" || kind === "Shares")
        row.distributions += result.net;
      if (kind === "Sale") row.sales += result.net;
      row.costs += result.gross - result.net;
      row.events.push({
        date,
        name: b.a.name,
        account: b.a.account,
        kind,
        ...result,
      });
    }
  }
  function draw(b: Book, date: string, want: number) {
    const full = quote(b, date);
    if (!full?.net || want <= 0) return;
    let gross = b.value;
    if (full.net > want) {
      let low = 0;
      while (low < gross) {
        const mid = low + Math.floor((gross - low) / 2);
        if (slice(b, mid).result!.net >= want) gross = mid;
        else low = mid + 1;
      }
    }
    move(b, date, gross, cashLike(b) ? "Cash" : "Sale");
  }
  function checkReserve(date: string) {
    if (breach || switched || !p.reserve) return;
    const liquid = accounts.reduce(
      (n, b) => n + (cashLike(b) ? (quote(b, date)?.net ?? 0) : 0),
      cash,
    );
    if (liquid < p.reserve) breach = date;
  }
  function pay(date: string, amount: number) {
    if (!amount) return;
    row.expenses = safe(row.expenses + amount);
    if (!switched) {
      for (const b of accounts) {
        if (cash >= amount) break;
        draw(b, date, amount - cash);
      }
    }
    const due = Math.max(0, amount - cash - pool);
    pool = Math.max(0, pool - Math.max(0, amount - cash));
    cash = Math.max(0, cash - amount);
    if (due) {
      if (!gap) gap = { date, amount: due };
      else if (gap.date === date) gap.amount += due;
      if (!switched) bridgeFailed = true;
      row.shortfall += due;
    }
    checkReserve(date);
  }
  function receipts(date: string) {
    for (const { b, d } of released.get(date) ?? []) {
      const gross = scale(b.value, d.portion, b.remaining);
      b.remaining -= d.portion;
      move(b, date, gross, d.type === "cash" ? "Distribution" : "Shares");
    }
  }
  function diversify() {
    let base = cash,
      concentrated = 0;
    for (const b of accounts) {
      const net = quote(b, transition)?.net ?? 0;
      if (group(b)) concentrated += net;
      else base += net;
    }
    available = safe(base + concentrated);
    requiredFromGroup = Math.max(0, target - base);
    retainable = Math.max(0, concentrated - requiredFromGroup);
    switched = true;
    if (!detail) return;
    for (const b of accounts)
      if (!group(b)) draw(b, transition, Number.MAX_SAFE_INTEGER);
    for (const b of accounts) if (group(b)) draw(b, transition, target - cash);
    pool = cash;
    cash = 0;
  }
  // Pre-start flows are dated, with no implicit earnings between observation and start.
  const opening = balances(flows.pre[0]?.date ?? p.start);
  for (const date of new Set(flows.pre.map((e) => e.date))) {
    let due = 0;
    for (const e of flows.pre.filter((e) => e.date === date)) {
      if (e.type === "income") {
        cash = safe(cash + e.amount);
        row.income += e.amount;
      } else due += e.amount;
      if (detail)
        row.events.push({
          ...movement,
          date,
          name: e.name,
          kind: e.type,
          net: e.amount,
        });
    }
    pay(date, safe(due));
  }
  const cashFactor = (1 + p.cashRate / PPM) ** (1 / 12),
    equityFactor = (1 + p.equityRate / PPM) ** (1 / 12);
  for (let i = 0; i < flows.months.length; i++) {
    const m = flows.months[i]!;
    if (i) row = line(m.start);
    if (detail) {
      const initial = i ? balances(m.start) : opening;
      row.opening = initial.accessible;
      row.openingLocked = initial.locked;
      row.openingRetained = initial.retained;
    }
    const dates = [
      ...new Set([
        ...m.opening.map((e) => e.date),
        ...[...released.keys()].filter(
          (d) => d.slice(0, 7) === m.start.slice(0, 7),
        ),
      ]),
    ].sort();
    for (let j = 0; j < dates.length; j++) {
      const date = dates[j]!,
        batch = m.opening.find((e) => e.date === date);
      receipts(date);
      if (date === transition) {
        diversify();
        if (!detail) break;
      }
      if (batch) {
        row.income += batch.income;
        if (switched) pool = safe(pool + batch.income);
        else cash = safe(cash + batch.income);
        checkReserve(date);
        pay(date, batch.expense);
      }
      const until = dates[j + 1] ? Number(dates[j + 1]!.slice(-2)) - 1 : m.days;
      const part = (until - Number(date.slice(-2)) + 1) / m.days;
      const c = factor(cashFactor ** part),
        e = factor(equityFactor ** part);
      const prior = cash + pool;
      cash = grow(cash, c);
      pool = grow(pool, factor(meanRate(p) ** part));
      row.growth += cash + pool - prior;
      for (const b of accounts) {
        if (!b.value) continue;
        const before = b.value;
        if (group(b) && !switched && p.bridgeGrowth !== "annual") {
          const current = fractionOfPath(
            p.path,
            (i + until / m.days) / p.bridge,
            b.r.override ?? p.shock,
          );
          b.value = scale(b.anchor, current, b.at);
          b.current = current;
        } else if (
          (!switched && p.bridgeGrowth === "annual") ||
          !group(b) ||
          b.a.kind !== "private"
        )
          b.value = grow(b.value, cashLike(b) ? c : e);
        row.growth += b.value - before;
      }
    }
    if (switched && !detail) break;
    pay(m.last, m.end);
    if (detail) {
      row.events.push(
        ...m.rows.map((e) => ({
          ...movement,
          date: e.date,
          name: e.name,
          kind: e.type,
          net: e.amount,
        })),
        {
          ...movement,
          date: m.last,
          name: "Other spending",
          kind: "expense",
          net: m.end,
        },
      );
      Object.assign(row, balances(m.last));
      lines.push(row);
    }
  }
  if (!switched) {
    receipts(transition);
    diversify();
    if (detail) Object.assign(row, balances(transition));
  }
  return {
    lines,
    transition,
    bridgeFailed,
    available,
    retainable,
    requiredFromGroup,
    gap: gap as { date: string; amount: number } | null,
    breach: breach as string | null,
    warnings: [...warnings],
    terminal: pool,
  };
}

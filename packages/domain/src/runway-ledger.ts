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
import {
  factor,
  grow,
  meanRate,
  monthDistance,
  type calendar,
} from "./runway-market";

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
  company: null as string | null,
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
    refills: 0,
    closingCash: null as number | null,
    reserveChecks: [] as {
      date: string;
      afterBills: number;
      raised: number;
      remaining: number;
    }[],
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
  quantity: number | null;
  relativePrice: number;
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
    quantity: a.quantityMicros ?? null,
    relativePrice: 1,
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
// Dimensionless price relative to the valuation mark. The last segment
// rejoins the paired steady path exactly, including after partial sales.
export function priceFactor(
  rate: number,
  path: Rule["recovery"],
  months: number,
) {
  const steady = 1 + rate / PPM;
  if (!path || months >= path.recoveryMonth) return steady ** (months / 12);
  const low = 1 - path.decline / PPM;
  if (months <= path.troughMonth) return low ** (months / path.troughMonth);
  const end = steady ** (path.recoveryMonth / 12);
  return (
    low *
    (end / low) **
      ((months - path.troughMonth) / (path.recoveryMonth - path.troughMonth))
  );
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
  const selected = p.publicPool ? new Set(p.publicPool) : null;
  const accounts = [...source.assets, ...p.additions]
    .filter((a) => !a.excluded && a.value !== null)
    .filter(
      (a) =>
        !selected ||
        selected.has(a.id) ||
        a.kind === "cash" ||
        a.kind === "treasury" ||
        rules.get(a.id)?.cashEquivalent,
    )
    .map((a) => {
      const r = rules.get(a.id) ?? defaultRule(a);
      if (!selected?.has(a.id)) return book(a, r);
      return book(a, {
        ...r,
        recovery: undefined,
        annualRate: null,
        override: null,
        shock: false,
      });
    })
    .sort((a, b) => a.r.priority - b.r.priority);
  const warnings = new Set<string>();
  const lines: LedgerLine[] = [];
  const checkpoints: {
    year: number;
    date: string;
    positions: { id: string; value: number; shares: number | null }[];
  }[] = [];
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
    breach: string | null = null,
    external: { date: string; amount: number } | null = null;
  const cashLike = (b: Book) =>
    !b.shares &&
    (b.a.kind === "cash" ||
      b.a.kind === "treasury" ||
      b.r.cashEquivalent === true);
  // A locked retirement cash balance earns cash returns without becoming
  // available to pay bills. Access is controlled separately by the rule.
  const cashRate = (b: Book) => cashLike(b) || b.a.retirementCash === true;
  const group = (b: Book) =>
    b.r.shock || b.r.override !== null || b.r.annualRate != null;
  const eligible = (b: Book, date: string) =>
    (b.a.kind !== "private" || b.shares) &&
    b.r.access !== null &&
    // The fund's automatic settlement follows the plan start. Existing
    // bank cash and explicitly settled holdings can pay earlier bills.
    (b.r.cashEquivalent &&
    b.r.cashDefaults?.access &&
    b.r.access === "1900-01-01"
      ? p.start
      : b.r.access) <= date;
  const released = new Map<
    string,
    { b: Book; d: Rule["distributions"][number] }[]
  >();
  for (const b of accounts) {
    if (b.r.cashEquivalent && !slice(b, b.value).result?.net)
      throw new RangeError(
        "Check the net proceeds for " +
          b.a.name +
          " before counting it as cash.",
      );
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
  function move(
    b: Book,
    date: string,
    value: number,
    kind: string,
    releasedQuantity?: number | null,
  ) {
    const { basis, result } = slice(b, value);
    if (!result) {
      warnings.add(b.a.name + " has unknown net proceeds.");
      return;
    }
    // A sale retires gross exposure. A payout retires its original-stake
    // fraction, even if its rounded monetary value is zero.
    const quantity =
      releasedQuantity !== undefined
        ? releasedQuantity
        : b.quantity === null
          ? null
          : b.value
            ? scale(b.quantity, value, b.value)
            : 0;
    if (quantity !== null && b.quantity !== null) b.quantity -= quantity;
    const soldOut =
      b.value > 0 &&
      value === b.value &&
      kind !== "Distribution" &&
      kind !== "Shares";
    b.value -= value;
    if (
      soldOut ||
      ((kind === "Distribution" || kind === "Shares") && b.remaining === 0)
    )
      b.quantity = 0;
    b.anchor = b.value;
    b.at = b.current;
    if (b.basis !== null) b.basis -= basis!;
    if (kind === "Shares") {
      const shares = book(
        { ...b.a, kind: "taxable", value: result.net, mark: "net" },
        { ...b.r, terms: { method: "net", retention: PPM }, distributions: [] },
      );
      shares.shares = true;
      shares.relativePrice = b.relativePrice;
      // Fees on a delivery are withheld in kind, never charged on resale.
      shares.quantity =
        quantity === null
          ? null
          : result.gross
            ? scale(quantity, result.net, result.gross)
            : quantity;
      shares.current = shares.at = b.at;
      accounts.push(shares);
      accounts.sort((a, c) => a.r.priority - c.r.priority);
    } else if (switched && kind === "Distribution")
      unpledged = safe(unpledged + result.net);
    else cash = safe(cash + result.net);
    if (detail) {
      if (kind === "Distribution" || kind === "Shares")
        row.distributions += result.net;
      if (kind === "Sale" || kind === "Refill") row.sales += result.net;
      if (kind === "Refill") row.refills += result.net;
      row.costs += result.gross - result.net;
      row.events.push({
        date,
        name: b.a.name,
        company: b.a.company ?? b.a.id,
        account: b.a.account,
        kind,
        ...result,
      });
    }
  }
  function draw(b: Book, date: string, want: number, refill = false) {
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
    move(b, date, gross, cashLike(b) ? "Cash" : refill ? "Refill" : "Sale");
  }
  function liquid(date: string) {
    return safe(
      accounts.reduce(
        (n, b) => n + (cashLike(b) ? (quote(b, date)?.net ?? 0) : 0),
        cash,
      ),
    );
  }
  function warn(date: string) {
    if (switched || !p.reserve || (breach && breach !== date)) return;
    const balance = liquid(date);
    if (balance < p.reserve) {
      breach = date;
      // Refresh an opening warning after every bill on the same date.
      if (!external || external.date === date)
        external = {
          date,
          amount: safe(
            p.reserve - balance + (gap?.date === date ? gap.amount : 0),
          ),
        };
    }
  }
  function replenish(date: string) {
    if (switched || !p.refill) return;
    const afterBills = liquid(date);
    if (afterBills >= p.reserve) return;
    const before = cash;
    let aim = p.refill.target;
    for (const b of accounts) {
      if (afterBills + cash - before >= aim) break;
      if (cashLike(b) || (p.refill.policy === "pause" && b.relativePrice < 1))
        continue;
      if (
        p.refill.policy === "minimum" &&
        b.relativePrice < 1 &&
        quote(b, date)?.net
      )
        aim = p.reserve;
      draw(b, date, aim - afterBills - (cash - before), true);
    }
    const raised = cash - before;
    const remaining = Math.max(0, aim - afterBills - raised);
    if (afterBills + raised < p.reserve) {
      breach ??= date;
      const amount = p.reserve - afterBills - raised;
      if (!external) external = { date, amount };
      else if (external.date === date)
        external.amount = safe(amount + (gap?.date === date ? gap.amount : 0));
    }
    if (detail) row.reserveChecks.push({ date, afterBills, raised, remaining });
  }
  function pay(date: string, amount: number) {
    row.expenses = safe(row.expenses + amount);
    if (!switched && amount) {
      // Active policies draw cash equivalents before stock. An unchanged
      // warning-only scenario retains the original priority order.
      if (p.refill)
        for (const b of accounts) {
          if (cash >= amount) break;
          if (cashLike(b)) draw(b, date, amount - cash);
        }
      for (const b of accounts) {
        if (cash >= amount) break;
        if (!p.refill || !cashLike(b)) draw(b, date, amount - cash);
      }
    }
    const due = Math.max(0, amount - cash - pool);
    pool = Math.max(0, pool - Math.max(0, amount - cash));
    cash = Math.max(0, cash - amount);
    if (due) {
      if (!gap) gap = { date, amount: due };
      else if (gap.date === date) gap.amount += due;
      if (!switched) bridgeFailed = true;
      if (!external) external = { date, amount: due };
      else if (external.date === date)
        external.amount = safe(external.amount + due);
      row.shortfall += due;
    }
    if (p.refill) {
      if (!p.refill.monthEnd && (amount || date === p.start)) replenish(date);
    } else if (amount) warn(date);
  }
  function receipts(date: string) {
    for (const { b, d } of released.get(date) ?? []) {
      const gross = scale(b.value, d.portion, b.remaining);
      const quantity =
        b.quantity === null ? null : scale(b.quantity, d.portion, b.remaining);
      b.remaining -= d.portion;
      move(
        b,
        date,
        gross,
        d.type === "cash" ? "Distribution" : "Shares",
        quantity,
      );
    }
  }
  function measureCapital(date: string) {
    let base = cash,
      concentrated = 0;
    for (const b of accounts) {
      const net = quote(b, date)?.net ?? 0;
      if (group(b)) concentrated += net;
      else base += net;
    }
    available = safe(base + concentrated);
    requiredFromGroup = Math.max(0, target - base);
    retainable = Math.max(0, concentrated - requiredFromGroup);
  }
  function diversify() {
    measureCapital(transition);
    switched = true;
    if (!detail) return;
    for (const b of accounts)
      if (!group(b)) draw(b, transition, Number.MAX_SAFE_INTEGER);
    for (const b of accounts) if (group(b)) draw(b, transition, target - cash);
    pool = cash;
    cash = 0;
  }
  // Equity marks are month-end observations. The month before the first
  // spending month is the last pre-start close. Cash has its own return clock.
  const offset =
    p.growthFrom === "valuation" && source.observed
      ? Math.max(0, monthDistance(source.observed, p.start) - 1)
      : 0;
  function priceAt(b: Book, month: number) {
    return priceFactor(
      p.bridgeGrowth === "annual"
        ? p.equityRate
        : (b.r.annualRate ?? p.equityRate),
      p.bridgeGrowth === "annual" ? undefined : b.r.recovery,
      month,
    );
  }
  function reprice(b: Book, month: number) {
    const relative = priceAt(b, month);
    b.value = grow(b.value, factor(relative / b.relativePrice));
    b.relativePrice = relative;
  }
  const opening = balances(flows.pre[0]?.date ?? p.start);
  let elapsed = 0;
  function beforeStart(through: number) {
    if (through <= elapsed) return;
    for (const b of accounts) {
      if (
        !b.value ||
        cashRate(b) ||
        (p.bridgeGrowth !== "annual" && (b.r.shock || b.r.override !== null))
      )
        continue;
      const previous = b.value;
      reprice(b, through);
      row.growth += b.value - previous;
    }
    elapsed = through;
  }
  for (const date of new Set(flows.pre.map((e) => e.date))) {
    if (offset && source.observed)
      beforeStart(monthDistance(source.observed, date) - 1);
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
  beforeStart(offset);
  const openingCapital = detail
    ? accounts.map((b) => ({
        id: b.a.id,
        value: b.value,
        net: quote(b, p.start)?.net ?? null,
      }))
    : [];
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
        if (!p.refill) warn(date);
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
        if (b.r.recovery && p.bridgeGrowth !== "annual") {
          reprice(b, offset + i + until / m.days);
        } else if (b.r.annualRate != null && p.bridgeGrowth !== "annual") {
          const growth = (1 + b.r.annualRate / PPM) ** (part / 12);
          b.value = grow(b.value, factor(growth));
          b.relativePrice *= growth;
        } else if (group(b) && !switched && p.bridgeGrowth !== "annual") {
          const current = fractionOfPath(
            p.path,
            (i + until / m.days) / p.bridge,
            b.r.override ?? p.shock,
          );
          b.value = scale(b.anchor, current, b.at);
          b.current = current;
          b.relativePrice = current / PPM;
        } else if (
          (!switched && p.bridgeGrowth === "annual") ||
          !group(b) ||
          b.a.kind !== "private"
        ) {
          b.value = grow(b.value, cashRate(b) ? c : e);
          b.relativePrice *= equityFactor ** part;
        }
        row.growth += b.value - before;
      }
    }
    if (switched && !detail) break;
    pay(m.last, m.end);
    if (!m.end || p.refill?.monthEnd) replenish(m.last);
    if (detail) {
      row.events.push(
        ...[...m.rows, ...m.monthly].map((e) => ({
          ...movement,
          date: e.date,
          name: e.name,
          kind: e.type,
          net: e.amount,
        })),
        ...(p.itemized
          ? []
          : [
              {
                ...movement,
                date: m.last,
                name: "Other spending",
                kind: "expense",
                net: m.end,
              },
            ]),
      );
      if (!switched) row.closingCash = liquid(m.last);
      // Checkpoints are the actual month close, before any next-day
      // diversification. Combine unsold deliveries with the remaining wrapper.
      const year = (i + 1) / 12;
      if ([3, 5, 7, 10].includes(year)) {
        const positions = new Map<
          string,
          { id: string; value: number; shares: number | null }
        >();
        for (const b of accounts) {
          if (cashRate(b) || b.a.treasuryEligible) continue;
          const id = b.a.id;
          const pos = positions.get(id) ?? { id, value: 0, shares: 0 };
          pos.value = safe(pos.value + b.value);
          pos.shares =
            pos.shares === null || b.quantity === null
              ? null
              : safe(pos.shares + b.quantity);
          positions.set(id, pos);
        }
        checkpoints.push({
          year,
          date: m.last,
          positions: [...positions.values()],
        });
      }
      Object.assign(row, balances(m.last));
      lines.push(row);
    }
  }
  if (!switched && p.holdToEnd && p.bridge === p.months) {
    measureCapital(flows.months.at(-1)!.last);
  } else if (!switched) {
    receipts(transition);
    diversify();
    if (detail) Object.assign(row, balances(transition));
  }
  return {
    lines,
    openingCapital,
    external: external as { date: string; amount: number } | null,
    checkpoints,
    transition,
    bridgeFailed,
    available,
    retainable,
    requiredFromGroup,
    gap: gap as { date: string; amount: number } | null,
    breach: breach as string | null,
    warnings: [...warnings],
    terminal: p.holdToEnd && !switched ? available : pool,
  };
}

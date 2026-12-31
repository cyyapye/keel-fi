import { describe, it, expect } from "vitest";
import { prove } from "../../../scripts/test-support/prove";
import {
  examplePlan,
  cashAsset,
  defaultRule,
  calendar,
  market,
  ledger,
  previewRunway,
  solveShock,
  proceeds,
  settings,
  type Rule,
  type RunwaySource,
  type Asset,
} from "./runway";

const empty: RunwaySource = {
  baseline: null,
  recorded: null,
  observed: null,
  revision: null,
  annual: null,
  planId: null,
  reserve: null,
  problems: [],
  assets: [],
  debts: [],
};
const p = {
  ...examplePlan(empty),
  assumeNoDebt: true,
  volatility: 0,
  mean: 0,
  fee: 0,
};
function holding(id: string, kind: Asset["kind"], value: number) {
  return {
    ...cashAsset(id, id, value),
    positionId: id,
    kind,
    company: "shared",
  };
}
const source = {
  ...empty,
  assets: [
    cashAsset("cash", "Reserve", 30000000),
    holding("fund", "taxable", 15000000),
    holding("stock", "taxable", 40000000),
    holding("first", "private", 180000000),
    holding("second", "private", 150000000),
  ],
};
const rules = source.assets.slice(1).map((a): Rule => ({
  ...defaultRule(a),
  access: p.start,
  shock: a.id !== "fund",
  terms: {
    method: "net",
    retention: a.kind === "private" ? 700000 : 1000000,
  },
  distributions:
    a.kind === "private"
      ? [{ date: "2029-03-01", portion: 1000000, type: "cash" }]
      : [],
}));
const group = { ...p, rules };
describe("Runway", () => {
  it("allocates residual cents and inverts escalating rent before growth", ({
    task,
  }) => {
    const { lines, inception } = previewRunway(empty, p);
    const need = (n: number) =>
      lines.slice(0, n).reduce((v, l) => v + l.expenses, 0);
    prove(
      { task },
      "Counts the first rent twice",
      "The monthly calendar owns the upfront cash call",
      [need(12), need(24), need(36)],
      [17976000, 30871000, 44173850],
      (a) => {
        expect(a).toEqual([16976000, 29871000, 43173850]);
      },
    );
    expect(
      lines[0]!.events
        .filter((e) => e.date === p.start)
        .reduce((v, e) => v + e.net, 0),
    ).toBe(5476000);
    expect(need(36) - need(24)).toBe(13302850);
    expect(inception).toBe(need(300));
    expect(inception).toBe(471484714);
    expect(lines[24]?.events.find((e) => e.name === "Rent")?.net).toBe(1102500);
    const debts: RunwaySource["debts"] = Array.from(
      { length: 512 },
      (_, i) => ({
        name: "Payment",
        id: String(i),
        date: p.start,
        payment: 2,
        balance: 1500,
        treatment: "add_to_household_burn",
      }),
    );
    const schedule = calendar(
      { ...empty, debts },
      { ...p, months: 600, includedDebts: ["1"] },
    );
    expect(schedule.months[599]?.rows.map((row) => row.amount)).toEqual([1022]);
    const flat = { ...p, rent: 0, inflation: 0, setup: 0 };
    expect(
      previewRunway(
        { ...empty, assets: [cashAsset("cash", "Cash", 312500000)] },
        flat,
      ),
    ).toMatchObject({ inception: 312500000, extra: 0, sustainable: 12500000 });
  });
  it("preserves a missed bill even when the next distribution covers the target", ({
    task,
  }) => {
    const s = {
      ...source,
      assets: [cashAsset("cash", "Cash", 29000000), ...source.assets.slice(3)],
    };
    const r = previewRunway(s, { ...p, mean: 68000, rules: rules.slice(2) });
    prove(
      { task },
      "A late exit erases a missed payment",
      "Exact event order is visible in the ledger",
      r.gap?.amount,
      0,
      (a) => {
        expect(a).toBe(871000);
      },
    );
    expect(r).toMatchObject({
      gap: { date: "2029-02-28" },
      available: 231000000,
      success: null,
      breakEven: null,
      retainable: null,
      extra: 871000,
    });
    const resolved = previewRunway(s, {
      ...p,
      mean: 68000,
      reserve: 900000,
      rules: rules.slice(2),
      events: [
        {
          date: "2029-02-28",
          name: "Contribution",
          type: "income",
          amount: 871000,
        },
      ],
    });
    expect(resolved.breach).toBeTruthy();
    expect(resolved.gap).toBeNull();
  });
  it("reconciles separate wrappers and sells only the necessary exposure", ({
    task,
  }) => {
    const flows = calendar(source, group);
    const run = (shock: number) =>
      ledger(source, { ...group, shock }, flows, 299000000);
    prove(
      { task },
      "The first locked exit is counted both gross and net",
      "The bridge is priced before year three rent",
      run(0).available,
      466129000,
      (n) => {
        expect(n).toBe(286129000);
      },
    );
    expect(run(500000)).toMatchObject({
      available: 421629000,
      retainable: 60000000,
      requiredFromGroup: 0,
    });
    const solved = solveShock(source, group, 299000000)!;
    expect(solved).toBe(47495);
    expect(run(solved - 1).available).toBeLessThan(299000000);
    const delayed = rules.map((r) =>
      r.id !== "second"
        ? r
        : {
            ...r,
            distributions: r.distributions.map((d) => ({
              ...d,
              date: "2029-04-01",
            })),
          },
    );
    const later = ledger(source, { ...p, rules: delayed }, flows, 299000000);
    expect(later.available).toBe(181129000);
    for (const line of later.lines)
      expect(
        line.opening +
          line.openingLocked +
          line.openingRetained +
          line.growth +
          line.income -
          line.expenses +
          line.shortfall -
          line.costs,
      ).toBe(line.accessible + line.locked + line.retained);
    expect(run(100000).lines[24]?.sales).toBe(44771000);
    // All the private proceeds are cash. The $400k stock can remain invested
    // with only one month to fund, even when replacing shocks with flat rates.
    const short = previewRunway(source, {
      ...group,
      months: 25,
      shock: 500000,
    });
    expect(short.retainable).toBe(60000000);
    expect(
      short.alternatives.find((a) => a.name === "Zero growth"),
    ).toMatchObject({ available: 286129000, retained: 40000000 });
  });
  it("isolates inaccessible shares and resolves carry only with supported terms", ({
    task,
  }) => {
    const t = {
      method: "itemized" as const,
      basis: 10000,
      carry: 200000,
      fee: 0,
      tax: 250000,
    };
    prove(
      { task },
      "Already paid carry is deducted a second time",
      "Net valuation treatment is owned by the exit waterfall",
      proceeds("net", 20000, t, 10000)?.net,
      16000,
      (n) => {
        expect(n).toBe(17500);
      },
    );
    expect(proceeds("gross", 20000, t, 10000)).toMatchObject({
      carry: 2000,
      tax: 2000,
      net: 16000,
    });
    expect(proceeds("unknown", 20000, t, 10000)).toBeNull();
    expect(proceeds("gross", 20000, { ...t, carry: null }, 10000)).toBeNull();
    const stock = { ...source.assets[1]!, basis: 10000 };
    const opening = (terms: Rule["terms"]) => {
      const result = previewRunway(
        { ...empty, assets: [stock] },
        {
          ...p,
          months: 2,
          bridge: 1,
          paths: 100,
          setup: 1,
          rent: 0,
          budget: 0,
          rules: [{ ...rules[0]!, terms }],
        },
      );
      return [
        result.lines[0]?.opening,
        result.lines[0]?.openingLocked,
        result.gap?.amount,
        result.warnings.some((w) => w.includes("unknown net proceeds")),
      ];
    };
    expect
      .soft(opening({ ...t, basis: null }))
      .toEqual([0, stock.value, 1, true]);
    expect
      .soft(opening({ method: "net", retention: 0 }).slice(0, 3))
      .toEqual([0, stock.value, 1]);
    const asset = source.assets[3]!;
    const q = {
      ...p,
      rules: [
        {
          ...rules[2]!,
          access: null,
          distributions: [
            { date: p.start, type: "shares" as const, portion: 500000 },
            { date: "2029-03-01", type: "cash" as const, portion: 500000 },
          ],
        },
      ],
    };
    const r = previewRunway(
      { ...empty, assets: [asset, holding("ira", "restricted", 80000000)] },
      q,
    );
    expect(r.available).toBe(63000000);
    expect(r.gap?.date).toBe(p.start);
    expect(() =>
      previewRunway(
        { ...empty, assets: [asset, { ...asset, id: "alias" }] },
        p,
      ),
    ).toThrow("Duplicate");
    expect(
      settings.safeParse({
        ...q,
        rules: [{ ...q.rules[0], terms: { ...t, retention: 800000 } }],
      }).success,
    ).toBe(false);
    expect(previewRunway(empty, { ...p, assumeNoDebt: false }).incomplete).toBe(
      true,
    );
  });
  it("replays common paths and distinguishes early losses from late ones", ({
    task,
  }) => {
    const q = {
      ...examplePlan(source),
      assumeNoDebt: true,
      rules,
      shock: -500000,
      paths: 200,
    };
    const early = ledger(
      source,
      { ...q, path: "early" },
      calendar(source, q),
      0,
    );
    const late = ledger(source, { ...q, path: "late" }, calendar(source, q), 0);
    prove(
      { task },
      "A late loss changes the first month",
      "The common shock must reach each wrapper on its selected date",
      late.lines[0]!.locked,
      early.lines[0]!.locked,
      (n) => {
        expect(n).toBe(330000000);
      },
    );
    const run = market(q, calendar(source, q).months);
    expect(run.required).toBe(market(q, calendar(source, q).months).required);
    expect(run.success(run.required)).toBeGreaterThanOrEqual(950000);
    expect(run.success(run.required - 1)).toBeLessThan(950000);
    expect(
      run.threshold(calendar(source, { ...q, budget: 13000000 }).months),
    ).toBeGreaterThan(run.required);
  });
});

const stock = {
  ...holding("public", "taxable", 60_000_000),
  company: "alpha",
  quantityMicros: 6_000_000_000,
};
const treasury = {
  ...holding("bills", "taxable", 4_000_000),
  company: null,
  treasuryEligible: true,
};
const assets = [cashAsset("bank", "Cash", 5_400_000), treasury, stock];
const active = {
  ...p,
  start: "2027-01-01",
  months: 120,
  bridge: 120,
  setup: 0,
  reserve: 6_000_000,
  refill: { policy: "refill" as const, target: 10_000_000 },
  itemized: {
    expenses: [
      {
        id: "rent",
        name: "Rent",
        currency: "USD",
        amount: 1_200_000,
        inflation: 50_000,
      },
      {
        id: "food",
        name: "Groceries",
        currency: "USD",
        amount: 100_000,
        inflation: 40_000,
      },
      {
        id: "bus",
        name: "Transport",
        currency: "USD",
        amount: 50_000,
        inflation: 30_000,
      },
      {
        id: "other",
        name: "Other",
        currency: "USD",
        amount: 550_000,
        inflation: 30_000,
      },
    ],
    quotes: {},
  },
  rules: [
    {
      ...defaultRule(treasury),
      cashEquivalent: true,
      access: "2027-01-01",
      terms: { method: "net" as const, retention: 1_000_000 },
    },
    {
      ...defaultRule(stock),
      annualRate: 40_000,
      access: "2027-01-01",
      terms: { method: "net" as const, retention: 1_000_000 },
    },
  ],
};
it("refills spendable cash after bills without counting Treasury proceeds twice", async ({
  task,
}) => {
  const { treasuryCashRule: toggle } = await import("./runway");
  const later = { ...active.rules[0]!, access: "2027-05-01" };
  const restored = toggle(toggle(later, false), true);
  expect.soft(restored.access).toBe(later.access);
  const implicit = toggle(defaultRule(treasury), true);
  expect
    .soft(toggle(implicit, false))
    .toMatchObject({ access: null, terms: { method: "unknown" } });
  const edited = {
    ...implicit,
    access: later.access,
    terms: { method: "net" as const, retention: 950000 },
  };
  expect(toggle(toggle(edited, false), true)).toMatchObject({
    access: later.access,
    terms: edited.terms,
  });
  const bill = {
    name: "Deposit",
    date: "2026-12-20",
    type: "expense" as const,
    amount: 100_000,
  };
  const opening = { ...empty, observed: "2026-12-01", assets: [treasury] };
  const early = (rule: Rule) => {
    const plan = { ...active, rules: [rule], events: [bill] };
    return ledger(opening, plan, calendar(opening, plan), 0).gap?.date;
  };
  expect(early(implicit)).toBe(bill.date);
  expect(early({ ...implicit, access: "2026-12-10" })).not.toBe(bill.date);
  const s = { ...empty, assets };
  const r = previewRunway(s, active);
  const warning = previewRunway(s, { ...active, refill: null });
  prove(
    { task },
    "The minimum changes a warning but never the modeled sale",
    "Only a dated ledger can distinguish a refill from a withdrawal",
    r.firstSale?.net,
    warning.firstSale?.net,
    (n) => {
      expect(n).toBe(4_600_000);
    },
  );
  expect(warning.firstSale).toMatchObject({ date: "2027-12-31", net: 200_000 });
  expect(r.firstSale).toMatchObject({ date: "2027-04-30", kind: "Refill" });
  expect(r.lines.slice(0, 5).map((l) => l.closingCash)).toEqual([
    7_500_000, 6_800_000, 6_100_000, 10_000_000, 9_300_000,
  ]);
  expect(r.checkpoints[0]?.positions).toEqual([
    { id: "public", value: 35_433_299, shares: 3_150_007_510 },
  ]);
  expect(r.checkpoints[3]?.positions[0]).toMatchObject({ value: 0, shares: 0 });
  expect([r.extra, r.sustainable, r.breakEven]).toEqual([null, null, null]);
  expect(
    previewRunway(s, { ...active, reserve: 6_100_000 }).firstSale?.date,
  ).toBe("2027-04-30");
  expect(
    previewRunway(s, { ...active, reserve: 6_100_001 }).firstSale?.date,
  ).toBe("2027-03-31");
  expect(() => previewRunway(s, { ...active, reserve: 10_000_001 })).toThrow(
    /minimum/,
  );
  expect(() =>
    previewRunway(
      {
        ...s,
        assets: [assets[0]!, { ...treasury, kind: "restricted" }, stock],
      },
      active,
    ),
  ).toThrow(/Treasury/);
});
it("respects access and downturns without skipping necessary sales or costs", ({
  task,
}) => {
  const s = { ...empty, assets };
  const down = {
    ...active,
    rules: [
      active.rules[0]!,
      {
        ...active.rules[1]!,
        annualRate: -200_000,
        terms: { method: "net" as const, retention: 800_000 },
      },
    ],
  };
  const r = previewRunway(s, down);
  const paused = previewRunway(s, {
    ...down,
    refill: { ...down.refill, policy: "pause" },
  });
  prove(
    { task },
    "A downturn bans bill sales as well as refills",
    "A falling stock must still settle December bills under the optional pause",
    paused.firstSale?.net,
    0,
    (n) => {
      expect(n).toBe(200000);
    },
  );
  expect(paused.firstSale?.kind).toBe("Sale");
  expect(paused.lines[3]?.reserveChecks[0]?.remaining).toBe(4600000);
  expect(r.lines[3]).toMatchObject({
    refills: 4600000,
    costs: 1150000,
    shortfall: 0,
  });
  const small = previewRunway(
    { ...s, assets: [assets[0]!, treasury, { ...stock, value: 1000000 }] },
    {
      ...active,
      rules: [active.rules[0]!, { ...active.rules[1]!, annualRate: 0 }],
    },
  );
  expect(small.lines[3]).toMatchObject({
    closingCash: 6400000,
    shortfall: 0,
    reserveChecks: [{ remaining: 3600000 }],
  });
  const locked = previewRunway(s, { ...active, rules: [active.rules[0]!] });
  expect(locked.gap).toEqual({ date: "2027-12-31", amount: 200000 });
  expect(locked.checkpoints[0]?.positions[0]?.shares).toBe(6000000000);
});
it("compounds independent holdings through two deliveries and withholds shares once", ({
  task,
}) => {
  const fund = {
    ...holding("private", "private", 100_000),
    quantityMicros: 100_000_000,
  };
  const s = { ...empty, assets: [fund, { ...stock, quantityMicros: null }] };
  const q = {
    ...active,
    itemized: null,
    rent: 0,
    budget: 0,
    reserve: 0,
    refill: null,
    rules: [
      {
        ...defaultRule(fund),
        annualRate: 0,
        terms: { method: "net" as const, retention: 800000 },
        distributions: [
          { date: "2027-03-14", type: "shares" as const, portion: 500000 },
          { date: "2030-01-01", type: "cash" as const, portion: 500000 },
        ],
      },
      { ...defaultRule(stock), annualRate: 100000 },
    ],
  };
  const r = previewRunway(s, q);
  const [third, fifth] = r.checkpoints;
  prove(
    { task },
    "In-kind proceeds are added to an unchanged wrapper",
    "Only the simulated wrapper plus net delivered shares remain at the third close",
    third!.positions.find((a) => a.id === "private")!.shares,
    140000000,
    (n) => {
      expect(n).toBe(90000000);
    },
  );
  expect(fifth?.positions.find((a) => a.id === "private")).toMatchObject({
    shares: 40000000,
    value: 40000,
  });
  expect(third?.positions.find((a) => a.id === "public")?.shares).toBeNull();
  expect(
    Math.abs(third!.positions.find((a) => a.id === "public")!.value - 79860000),
  ).toBeLessThan(10);
  expect(() =>
    previewRunway(
      { ...s, assets: [fund, { ...stock, company: fund.company }] },
      q,
    ),
  ).toThrow(/linked positions/);
});
it("converts each native payment after anniversary inflation across the transition", ({
  task,
}) => {
  const s = { ...empty, assets: [assets[0]!] };
  const itemized = {
    expenses: [
      {
        id: "rent",
        name: "Rent",
        currency: "JPY",
        amount: 120000,
        inflation: 50000,
      },
      {
        id: "a",
        name: "Food",
        currency: "EUR",
        amount: 100,
        inflation: -100000,
      },
      { id: "b", name: "Other", currency: "EUR", amount: 100, inflation: 0 },
    ],
    quotes: { JPY: { rate: 120000000 }, EUR: { rate: 750000 } },
  };
  const q = {
    ...active,
    start: "2027-05-01",
    months: 24,
    bridge: 12,
    refill: null,
    itemized,
    rules: [],
  };
  const r = previewRunway(s, q);
  prove(
    { task },
    "Converted amounts are rounded once per year rather than per payment",
    "The constant path must fund twelve separately rounded pairs of withdrawals and the next annual rent",
    r.required,
    108040,
    (n) => {
      expect(n).toBe(108036);
    },
  );
  expect(r.yearOne).toBe(103192);
  expect(r.lines[12]?.expenses).toBe(105253);
  expect(r.inception).toBe(211228);
  expect(r.success).toBe(1000000);
  expect(r.sustainable).toBeNull();
  expect(() =>
    previewRunway(s, {
      ...q,
      itemized: { ...itemized, quotes: { JPY: itemized.quotes.JPY } },
    }),
  ).toThrow(/Food/);
  expect(
    previewRunway(s, {
      ...q,
      itemized: {
        ...itemized,
        quotes: { ...itemized.quotes, EUR: { rate: 600000 } },
      },
    }).yearOne,
  ).toBe(104008);
});

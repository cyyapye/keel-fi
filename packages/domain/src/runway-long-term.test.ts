import { it, expect } from "vitest";
import { prove } from "../../../scripts/test-support/prove";
import {
  cashAsset,
  planDefaults,
  defaultRule,
  previewRunway,
  calendar,
  rebaseSettings,
  type RunwaySource,
  type Asset,
  type Settings,
  type Rule,
} from "./runway";
import { priceFactor } from "./runway-ledger";

const start = "2030-04-01";
function asset(
  id: string,
  value: number,
  kind: Asset["kind"],
  company = id,
): Asset {
  return {
    ...cashAsset(id, id, value),
    kind,
    company,
    positionId: id,
    revision: "first",
  };
}
const bank = asset("bank", 12000, "cash"),
  stock = asset("stock", 100000, "taxable"),
  pension = asset("pension", 200000, "restricted", "stock");
const source: RunwaySource = {
  assets: [bank, stock, pension],
  debts: [],
  problems: [],
  baseline: "opening",
  revision: null,
  planId: null,
  annual: null,
  reserve: null,
  observed: "2030-01-25",
  recorded: null,
};
const sale: Rule = {
  ...defaultRule(stock),
  access: start,
  terms: { method: "net", retention: 800000 },
};
const base: Settings = {
  ...planDefaults(source, start),
  months: 120,
  bridge: 120,
  holdToEnd: true,
  assumeNoDebt: true,
  reserve: 10000,
  refill: { policy: "minimum", monthEnd: true, target: 20000 },
  budget: 48000,
  rules: [sale],
};
it("withdraws to the floor on a losing sale, reports the distinct gap, and never sells a locked wrapper", ({
  task,
}) => {
  const steady = previewRunway(source, base);
  const loss = previewRunway(source, { ...base, equityRate: -100000 });
  prove(
    { task },
    "A loss triggers a full target refill",
    "The monthly ledger prices each actual sale after paying bills",
    loss.firstSale?.net,
    12000,
    (n) => {
      expect(n).toBe(2000);
    },
  );
  expect(loss.firstSale).toMatchObject({ date: "2030-04-30", gross: 2500 });
  expect(loss.lines[0]?.closingCash).toBe(10000);
  expect(steady.firstSale?.net).toBe(12000);
  expect(steady.firstSales.map((s) => s.account)).toEqual(["stock"]);
  expect(steady.external).toEqual({ date: "2031-12-31", amount: 2000 });
  expect(steady.breach).toBe(steady.external!.date);
  expect(steady.gap).toEqual({ date: "2032-03-31", amount: 4000 });
  expect(steady.lines.at(-1)?.locked).toBe(200000);
  expect(steady.lines.at(-1)?.closingCash).toBe(0);
  const warning = previewRunway(
    {
      ...source,
      assets: [
        { ...bank, value: 100 },
        { ...pension, retirementCash: true },
      ],
    },
    {
      ...base,
      rules: [],
      refill: null,
      reserve: 1000,
      setup: 200,
      equityRate: 120000,
    },
  );
  expect.soft(warning.external).toEqual({ date: start, amount: 1100 });
  expect.soft(warning.lines.at(-1)?.locked).toBe(200000);
  const held = previewRunway(
    { ...source, assets: [bank, stock] },
    {
      ...base,
      budget: 0,
      refill: null,
      rules: [{ ...sale, annualRate: 0 }],
    },
  );
  expect(held.available).toBe(92000);
  expect(held.retainable).toBe(80000);
  const late = asset("late", 40000, "private");
  const payout = previewRunway(
    { ...source, assets: [late] },
    {
      ...base,
      bridge: 1,
      months: 1,
      holdToEnd: false,
      budget: 0,
      reserve: 0,
      refill: null,
      rules: [
        {
          ...sale,
          id: late.id,
          distributions: [
            { date: "2030-05-01", portion: 1000000, type: "cash" },
          ],
        },
      ],
    },
  );
  expect(
    payout.alternatives.find((a) => a.name === "Hold to end")?.available,
  ).toBe(0);
});
it("rejoins the paired path at year ten without sharing an account's sale permission", ({
  task,
}) => {
  const recovery = { decline: 350000, troughMonth: 24, recoveryMonth: 120 };
  const rate = 80000;
  const rateRules = [sale, defaultRule(pension)].map((r) => ({
    ...r,
    annualRate: rate,
    recovery,
  }));
  const output = previewRunway(source, {
    ...base,
    growthFrom: "valuation",
    rules: rateRules,
  });
  prove(
    { task },
    "The decline restarts on the move date",
    "The January mark has two complete months of pre-start equity growth",
    output.openingCapital.find((a) => a.id === stock.id)?.value,
    100000,
    (n) => {
      expect(n).toBe(96474);
    },
  );
  const zero = previewRunway(
    { ...source, assets: [stock] },
    {
      ...base,
      growthFrom: "valuation",
      bridge: 1,
      holdToEnd: false,
      reserve: 0,
      refill: null,
      budget: 2400,
      rules: [
        { ...rateRules[0]!, terms: { method: "net", retention: 1000000 } },
      ],
    },
  );
  expect(
    zero.alternatives.find((a) => a.name === "Zero growth")?.available,
  ).toBe(99800);
  expect(priceFactor(rate, recovery, 24)).toBeCloseTo(0.65, 10);
  expect(priceFactor(rate, recovery, 72)).toBeCloseTo(
    Math.sqrt(0.65 * 1.08 ** 10),
    10,
  );
  expect(priceFactor(rate, recovery, 120)).toEqual(1.08 ** 10);
  expect(priceFactor(rate, recovery, 132)).toEqual(1.08 ** 11);
  expect(output.firstSales.map((e) => e.account)).toEqual(["stock"]);
  expect(() =>
    previewRunway(source, {
      ...base,
      rules: [rateRules[0]!, { ...defaultRule(pension), annualRate: rate }],
    }),
  ).toThrow(/linked positions/);
});
it("spreads a year's cents exactly, escalates from first payment and schedules replacement only once", ({
  task,
}) => {
  const e = {
    name: "Budget",
    currency: "USD",
    inflation: 100000,
    amount: 12001,
  };
  const expenses = [
    { ...e, id: "rent", amount: 1200 },
    { ...e, id: "base", cadence: "spread" as const },
    {
      ...e,
      id: "care",
      amount: 2400,
      cadence: "spread" as const,
      start: "2031-04-01",
    },
    {
      ...e,
      id: "car",
      start: "2032-04-01",
      cadence: "prepay" as const,
      replacement: "purchase" as const,
      everyYears: 3,
      amount: 3000,
    },
  ];
  const plan = { ...base, itemized: { expenses, quotes: {} } };
  const output = previewRunway(source, plan);
  const m = calendar(source, plan).months;
  prove(
    { task },
    "A later expense leaks into year one",
    "Monthly payments must preserve the remainder cent and rent timing",
    output.yearOne,
    15601,
    (n) => {
      expect(n).toBe(13201);
    },
  );
  expect([m[0]?.end, m[1]?.end, m[12]?.end, m[24]?.end]).toEqual([
    1001, 1000, 1301, 1431,
  ]);
  expect(m[24]?.opening[0]?.expense).toBe(4452);
  expect(m[60]?.opening[0]?.expense).toBe(1933 + 3993);
  expect(() =>
    previewRunway(source, {
      ...base,
      itemized: {
        expenses: [...expenses, { ...e, id: "saving", replacement: "saving" }],
        quotes: {},
      },
    }),
  ).toThrow(/replacement savings/);
});
it("limits a benchmark to explicit public holdings and keeps changed cash locked on rebase", ({
  task,
}) => {
  const original = structuredClone(base);
  const unknown = {
    ...stock,
    id: "unknown",
    positionId: "unknown",
    excluded: "snapshot changed",
  };
  const bank2 = { ...bank, revision: "second", value: 15000 };
  const revised = { ...source, assets: [bank2, stock, pension, unknown] };
  const plan = rebaseSettings(source, revised, base);
  const replay = previewRunway(revised, plan);
  prove(
    { task },
    "A changed cash mark silently reopens access",
    "Refresh must supply a locked rule even for auto-access cash",
    replay.openingCapital.find((a) => a.id === bank.id)?.net,
    15000,
    (n) => {
      expect(n).toBeNull();
    },
  );
  expect(replay.openingCapital.some((a) => a.id === unknown.id)).toBe(false);
  expect(base).toEqual(original);
  const pooled = {
    ...base,
    publicPool: ["stock", "pension"],
    rules: [sale, { ...sale, id: "pension", access: "2031-01-01" }],
  };
  expect(() =>
    previewRunway(source, { ...base, publicPool: ["pension"] }),
  ).toThrow(/Review access/);
  expect(() =>
    previewRunway(revised, { ...pooled, publicPool: ["unknown"] }),
  ).toThrow(/Review access/);
  expect(() =>
    previewRunway(source, { ...pooled, publicPool: ["stock", "stock"] }),
  ).toThrow(/once/);
  expect(
    previewRunway(source, pooled).firstSales.map((s) => s.company),
  ).toEqual(["stock"]);
  const neutral = previewRunway(source, {
    ...pooled,
    growthFrom: "valuation",
    refill: null,
    rules: pooled.rules.map((r) => ({ ...r, shock: true })),
  });
  expect
    .soft(neutral.alternatives.some((a) => a.name.startsWith("Group ")))
    .toBe(false);
  expect.soft(neutral.breakEven).toBeNull();
  expect(previewRunway(source, pooled).breach).toBe("2035-04-30");
});

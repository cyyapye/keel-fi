import { itemizedBudget, budgetProblem } from "./runway-spending";
import { z } from "zod";

export const ENGINE = "runway-1" as const;
export const PPM = 1_000_000;
const amount = z.int().min(0).max(10_000_000_000_000);
const fraction = z.int().min(0).max(PPM);
const annual = z.int().min(-500_000).max(500_000);
const change = z
  .int()
  .min(-999_999)
  .max(20 * PPM);
const id = z.string().min(1).max(640);
const day = z.iso.date();
const asset = z.strictObject({
  id,
  name: id,
  account: id,
  company: id.nullable(),
  positionId: id.nullable(),
  revision: id.nullable(),
  observed: day.nullable(),
  valuation: id.optional(),
  distributionScope: z
    .enum(["remaining_only", "includes_distributions", "unknown"])
    .optional(),
  value: amount.nullable(),
  quantityMicros: z.int().nonnegative().nullable().optional(),
  shareBasis: z.string().min(1).max(8192).optional(),
  estimatedShares: z.boolean().optional(),
  treasuryEligible: z.boolean().optional(),
  retirementCash: z.boolean().optional(),
  latestMark: z
    .strictObject({ date: day, value: amount.nullable() })
    .optional(),
  basis: amount.nullable(),
  mark: z.enum(["gross", "net", "unknown"]),
  kind: z.enum(["cash", "treasury", "taxable", "restricted", "private"]),
  excluded: z.string().nullable(),
});
export type Asset = z.infer<typeof asset>;
export const runwaySource = z.strictObject({
  baseline: id.nullable(),
  revision: id.nullable(),
  observed: day.nullable(),
  recorded: id.nullable(),
  planId: id.nullable(),
  annual: amount.nullable(),
  reserve: amount.nullable(),
  assets: z.array(asset).max(600),
  debts: z
    .array(
      z.strictObject({
        id,
        name: id,
        date: day,
        balance: amount.nullable(),
        payment: amount.nullable(),
        treatment: z
          .enum([
            "reserve_from_liquidity",
            "already_in_plan",
            "add_to_household_burn",
          ])
          .nullable(),
      }),
    )
    .max(512),
  problems: z.array(z.string()),
});
export type RunwaySource = z.infer<typeof runwaySource>;
export const terms = z.discriminatedUnion("method", [
  z.strictObject({ method: z.literal("unknown") }),
  z.strictObject({ method: z.literal("net"), retention: fraction }),
  z.strictObject({
    method: z.literal("itemized"),
    basis: amount.nullable(),
    carry: fraction.nullable(),
    fee: fraction,
    tax: fraction,
  }),
]);
export const rule = z.strictObject({
  id,
  priority: z.int().min(0).max(9999),
  access: day.nullable(),
  shock: z.boolean(),
  override: change.nullable(),
  annualRate: annual.nullable().optional(),
  recovery: z
    .strictObject({
      decline: fraction.positive().max(PPM - 1),
      troughMonth: z.int().min(1).max(599),
      recoveryMonth: z.int().min(2).max(600),
    })
    .optional(),
  cashEquivalent: z.boolean().optional(),
  cashDefaults: z
    .strictObject({ access: z.boolean(), terms: z.boolean() })
    .optional(),
  terms,
  distributions: z
    .array(
      z.strictObject({
        date: day,
        portion: fraction.positive(),
        type: z.enum(["cash", "shares"]),
      }),
    )
    .max(12),
});
export type Rule = z.infer<typeof rule>;
const event = z.strictObject({
  name: id,
  date: day,
  amount: amount.positive(),
  type: z.enum(["income", "expense"]),
});
export const settings = z.strictObject({
  start: day.regex(/-01$/),
  months: z.int().min(1).max(600),
  bridge: z.int().min(0).max(600),
  growthFrom: z.enum(["valuation", "start"]).optional(),
  holdToEnd: z.boolean().optional(),
  publicPool: z.array(id).min(1).max(600).nullable().optional(),
  budget: amount,
  rent: amount,
  setup: amount,
  inflation: annual,
  rentInflation: annual,
  terminal: amount,
  reserve: amount,
  refill: z
    .strictObject({
      policy: z.enum(["refill", "pause", "minimum"]),
      target: amount,
      monthEnd: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  itemized: itemizedBudget.nullable().optional(),
  cashRate: annual,
  equityRate: annual,
  shock: change,
  path: z.enum(["smooth", "early", "late", "recovery"]),
  mean: annual,
  volatility: fraction.max(500_000),
  fee: fraction.max(100_000),
  stocks: fraction,
  bonds: fraction,
  confidence: fraction.min(500_000),
  seed: z.int().min(1).max(4294967295),
  paths: z.int().min(100).max(4096),
  events: z.array(event).max(100),
  rules: z.array(rule).max(600),
  additions: z.array(asset).max(40),
  assumeNoDebt: z.boolean(),
  includedDebts: z.array(id).max(512),
});
export type Settings = z.infer<typeof settings>;
export const runwayPreview = z.strictObject({
  savedId: z.uuid().optional(),
  baselineId: z.uuid().optional(),
  revision: z.string().optional(),
  changes: settings.partial().optional(),
});
export const runwayPreference = z.strictObject({
  id: z.uuid().nullable(),
  expected: z.uuid().nullable(),
});
export const runwaySave = z.strictObject({
  previousId: z.uuid().optional(),
  id: z.uuid(),
  name: z.string().trim().min(1).max(100),
  revision: z.string(),
  savedId: z.uuid().optional(),
  baselineId: z.uuid().optional(),
  settings,
});
export const runwayHeader = z.object({
  id: z.uuid(),
  name: id,
  createdAt: z.string(),
});
export const baselineLabel = z.object({
  id: z.uuid(),
  observed: z.string(),
  recorded: z.string(),
});
export const runwayList = z.object({
  preferred: runwayHeader.nullable().optional(),
  baselines: z.array(baselineLabel).optional(),
  olderBaseline: z.uuid().nullable().optional(),
  source: runwaySource,
  revision: z.string(),
  saved: z.array(runwayHeader),
  next: z.string().nullable(),
});
export const runwaySnapshot = z.strictObject({
  previousId: z.uuid().optional(),
  version: z.int().positive().optional(),
  engine: z.literal(ENGINE),
  source: runwaySource,
  revision: z.string(),
  settings,
});
export const runwayDetail = runwayHeader.extend({ snapshot: runwaySnapshot });
export type Snapshot = z.infer<typeof runwaySnapshot>;
export type RunwayList = z.infer<typeof runwayList>;
export type RunwayDetail = z.infer<typeof runwayDetail>;

export function safe(n: number | bigint) {
  const value = Number(n);
  if (!Number.isSafeInteger(value))
    throw new RangeError("The projection exceeds the supported amount.");
  return value;
}
export function scale(value: number, numerator: number, denominator = PPM) {
  const d = BigInt(denominator);
  return safe((BigInt(value) * BigInt(numerator) + d / 2n) / d);
}
export function dateAt(start: string, index: number) {
  return new Date(
    Date.UTC(
      Number(start.slice(0, 4)),
      Number(start.slice(5, 7)) - 1 + index,
      1,
    ),
  )
    .toISOString()
    .slice(0, 10);
}
export function defaultRule(a: Asset): Rule {
  const cash = a.kind === "cash" || a.kind === "treasury";
  return {
    id: a.id,
    priority: cash ? 1 : a.kind === "taxable" ? 2 : 3,
    access: cash ? "1900-01-01" : null,
    shock: false,
    override: null,
    terms: cash ? { method: "net", retention: PPM } : { method: "unknown" },
    distributions: [],
  };
}
// Only undo terms supplied by this switch, including after save and reopen.
export function treasuryCashRule(rule: Rule, on: boolean): Rule {
  if (!!rule.cashEquivalent === on) return rule;
  const next: Rule = { ...rule, cashEquivalent: on };
  if (on) {
    next.cashDefaults = {
      access: rule.access === null,
      terms: rule.terms.method === "unknown",
    };
    next.access ??= "1900-01-01";
    if (next.cashDefaults.terms) next.terms = { method: "net", retention: PPM };
  } else {
    if (rule.cashDefaults?.access && rule.access === "1900-01-01")
      next.access = null;
    if (
      rule.cashDefaults?.terms &&
      rule.terms.method === "net" &&
      rule.terms.retention === PPM
    )
      next.terms = { method: "unknown" };
    delete next.cashDefaults;
  }
  return next;
}

export function cashAsset(id: string, name: string, value: number): Asset {
  return {
    id,
    name,
    account: name,
    kind: "cash",
    value,
    positionId: null,
    revision: null,
    basis: null,
    observed: null,
    company: null,
    mark: "gross",
    excluded: null,
  };
}
export function planDefaults(source: RunwaySource, start: string): Settings {
  return {
    start,
    months: 300,
    bridge: 24,
    budget: source.annual ?? 0,
    rent: 0,
    setup: 0,
    inflation: 0,
    rentInflation: 0,
    terminal: 0,
    reserve: source.reserve ?? 0,
    cashRate: 0,
    equityRate: 0,
    shock: 0,
    path: "smooth",
    mean: 0,
    volatility: 0,
    fee: 0,
    stocks: 400000,
    bonds: 500000,
    confidence: 950000,
    seed: 1729,
    paths: 1000,
    events: [],
    rules: [],
    additions: [],
    assumeNoDebt: false,
    includedDebts: [],
  };
}
// Opt-in spending and market assumptions only. Never substitute sample holdings.
export function examplePlan(source: RunwaySource): Settings {
  return {
    ...planDefaults(source, "2027-01-01"),
    budget: 12000000,
    rent: 1200000,
    setup: 4800000,
    inflation: 30000,
    rentInflation: 50000,
    reserve: 0,
    mean: 68000,
    volatility: 79000,
    fee: 1000,
  };
}
export function checkPlan(source: RunwaySource, p: Settings) {
  const assets = [...source.assets, ...p.additions];
  const ids = new Set(assets.map((a) => a.id));
  if (p.start < "1900-01-01" || p.start > "9900-01-01")
    throw new RangeError("Use a start from 1900 through 9900.");
  if (p.holdToEnd && p.bridge !== p.months)
    throw new RangeError("Hold to end requires the full plan term.");
  if (
    p.growthFrom === "valuation" &&
    (!source.observed ||
      source.observed > p.start ||
      source.observed < dateAt(p.start, -600))
  )
    throw new RangeError(
      "Use a valuation date up to 50 years before the start.",
    );
  if (p.bridge > p.months)
    throw new RangeError(
      "The bridge is " +
        p.bridge +
        " months. Reduce months to diversify to " +
        p.months +
        " or less, or extend the plan.",
    );
  if (p.refill && (!p.reserve || p.refill.target < p.reserve))
    throw new RangeError(
      "Set a positive minimum cash balance and a refill target at least as high.",
    );
  if (p.itemized) {
    if (
      p.itemized.expenses.some(
        (e) =>
          e.start &&
          (e.start < p.start || e.start >= dateAt(p.start, p.months)),
      )
    )
      throw new RangeError("Expense start dates must fall within the plan.");
    const issue = budgetProblem(p.itemized);
    if (issue) throw new RangeError(issue);
    if (
      Object.keys(p.itemized.quotes).some(
        (code) =>
          code === "USD" ||
          !p.itemized!.expenses.some((e) => e.currency === code),
      )
    )
      throw new RangeError("Keep one rate per foreign currency in use.");
  }
  if (!p.itemized && p.budget < p.rent)
    throw new RangeError("The annual budget must include rent.");
  if (p.stocks + p.bonds > PPM)
    throw new RangeError("Stocks and bonds together cannot exceed 100%.");
  if (
    ids.size !== assets.length ||
    p.additions.some(
      (a) =>
        !a.id.startsWith("draft-") || a.positionId || a.revision || a.excluded,
    ) ||
    new Set(p.rules.map((r) => r.id)).size !== p.rules.length ||
    p.rules.some((r) => !ids.has(r.id))
  )
    throw new RangeError(
      "Each source must appear once. Review the asset list.",
    );
  const rules = new Map(p.rules.map((r) => [r.id, r]));
  const rates = new Map<string, string>();
  if (p.publicPool?.length === 0)
    throw new RangeError(
      "Select holdings or leave the public benchmark under Companies.",
    );
  const pool = new Set(p.publicPool);
  if (
    p.publicPool &&
    (pool.size !== p.publicPool.length ||
      p.additions.length ||
      p.publicPool.some((id) => !ids.has(id)))
  )
    throw new RangeError(
      "Select each accepted pool holding once and remove hypothetical assets first.",
    );
  for (const a of assets) {
    const r = rules.get(a.id);
    if (
      pool.has(a.id) &&
      (a.excluded ||
        a.value === null ||
        !a.positionId ||
        (a.kind !== "taxable" && a.kind !== "restricted") ||
        r?.cashEquivalent ||
        a.treasuryEligible ||
        a.retirementCash ||
        !r?.access ||
        r.terms.method === "unknown")
    )
      throw new RangeError(
        "Review access and net proceeds for each public equity in the pool.",
      );
    if (
      !p.publicPool &&
      p.growthFrom === "valuation" &&
      (r?.override != null || r?.shock)
    )
      throw new RangeError("Use annual growth for a valuation-based path.");
    if (
      r?.recovery &&
      (r.annualRate == null ||
        r.recovery.troughMonth >= r.recovery.recoveryMonth)
    )
      throw new RangeError(
        "Set annual growth and a recovery month after the low point.",
      );
    if (
      r?.cashEquivalent &&
      (!(
        (a.kind === "taxable" && a.treasuryEligible) ||
        (a.kind === "restricted" && a.retirementCash)
      ) ||
        !a.positionId ||
        a.excluded ||
        a.value === null ||
        !r.access ||
        r.terms.method === "unknown" ||
        r.shock ||
        r.override !== null ||
        r.annualRate != null)
    )
      throw new RangeError(
        "Count only an eligible short Treasury with a settlement date and known proceeds as cash.",
      );
    if (
      r?.annualRate != null &&
      (r.shock ||
        r.override !== null ||
        a.kind === "cash" ||
        a.kind === "treasury" ||
        a.treasuryEligible ||
        a.retirementCash)
    )
      throw new RangeError(
        "Choose annual growth or a cumulative change for " + a.name + ".",
      );
    if (
      !a.company ||
      a.excluded ||
      a.value === null ||
      a.kind === "cash" ||
      a.kind === "treasury" ||
      a.treasuryEligible ||
      a.retirementCash
    )
      continue;
    const rate = JSON.stringify([r?.annualRate ?? null, r?.recovery ?? null]);
    if (rates.has(a.company) && rates.get(a.company) !== rate)
      throw new RangeError(
        "Use the same annual growth rate for linked positions in " +
          a.name +
          ".",
      );
    rates.set(a.company, rate);
  }
  const identities = source.assets.flatMap((a) =>
    a.positionId ? [a.positionId] : [],
  );
  if (new Set(identities).size !== identities.length)
    throw new RangeError("Duplicate holding identity.");
  if (
    new Set(
      p.events.map((e) =>
        JSON.stringify([e.name.trim().toLowerCase(), e.date, e.type, e.amount]),
      ),
    ).size !== p.events.length
  )
    throw new RangeError("Remove the duplicate dated payment.");
  if (
    p.events.some(
      (e) =>
        e.date >= dateAt(p.start, p.months) ||
        (source.observed && e.date <= source.observed && e.date < p.start),
    )
  )
    throw new RangeError(
      "Keep dated flows after the opening snapshot and before plan end.",
    );
  if (
    p.rules.some(
      (r) =>
        r.distributions.reduce((n, d) => n + d.portion, 0) > PPM ||
        r.distributions.some((d) => d.date < p.start),
    )
  )
    throw new RangeError(
      "Use plan dates and distribute at most 100% of each position.",
    );
  if (p.rules.reduce((n, r) => n + r.distributions.length, 0) > 120)
    throw new RangeError("Use at most 120 distributions.");
}

// Rebase only a draft. Missing rules normally grant cash access, so dropping
// the old rules alone could silently unlock a changed or newly imported account.
export function rebaseSettings(
  before: RunwaySource,
  after: RunwaySource,
  p: Settings,
): Settings {
  const prior = new Map(before.assets.map((a) => [a.id, JSON.stringify(a)]));
  const unchanged = new Set([
    ...p.additions.map((a) => a.id),
    ...after.assets
      .filter((a) => prior.get(a.id) === JSON.stringify(a))
      .map((a) => a.id),
  ]);
  const groups = new Set(
    after.assets
      .filter((a) => !unchanged.has(a.id) && a.company)
      .map((a) => a.company),
  );
  const assets = new Map(
    [...after.assets, ...p.additions].map((a) => [a.id, a]),
  );
  const rules = p.rules
    .filter((r) => unchanged.has(r.id))
    .map((r) => {
      if (!groups.has(assets.get(r.id)?.company ?? null)) return r;
      return {
        ...r,
        shock: false,
        override: null,
        annualRate: null,
        recovery: undefined,
      };
    });
  for (const a of after.assets)
    if (!unchanged.has(a.id) && (a.kind === "cash" || a.kind === "treasury"))
      rules.push({
        ...defaultRule(a),
        access: null,
        terms: { method: "unknown" },
      });
  return {
    ...p,
    rules,
    assumeNoDebt: false,
    includedDebts: [],
    ...(p.publicPool
      ? { publicPool: p.publicPool.filter((id) => unchanged.has(id)) }
      : {}),
  };
}

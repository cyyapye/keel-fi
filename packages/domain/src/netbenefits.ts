import { z } from "zod";

// These are independently checked against the plan statement and the dated
// activity view. The CSV itself cannot establish its date convention or basis.
export const NetBenefitsStatement = z.strictObject({
  planNumber: z.string().trim().min(1).max(64),
  fund: z.string().trim().min(1).max(256),
  ticker: z.string().regex(/^[A-Z0-9.-]{1,32}$/u),
  asOf: z.iso.date(),
  firstPurchaseOn: z.iso.date(),
  lastActivityOn: z.iso.date(),
  dateOffsetDays: z.union([z.literal(0), z.literal(1)]),
  activityCount: z.int().min(1).max(500),
  quantityMicros: z.int().positive(),
  costBasisMinor: z.int().positive(),
});
const controls = NetBenefitsStatement.omit({
  planNumber: true,
  fund: true,
}).strip();
export const NetBenefitsSummary = controls.extend({
  source: z.literal("fidelity_netbenefits"),
  evidenceId: z.string().min(1).max(512),
  importedAt: z.iso.datetime(),
  estimatedLotCount: z.int().min(1).max(500),
  method: z.literal("proportional_fee_sales_v1"),
  feeSales: z.int().nonnegative(),
});
// Keep the immutable statement separate even when a price change is the
// only difference between accepted snapshots.
export const NetBenefitsRefresh = z.strictObject({
  source: z.literal("plaid_activity"),
  policy: z.literal("single_fund_plan_v1"),
  evidenceId: z.string().min(1).max(512),
  asOf: z.iso.date(),
  quantityMicros: z.int().positive(),
  costBasisMinor: z.int().positive(),
  estimatedLotCount: z.int().positive().max(500),
  feeSales: z.int().nonnegative(),
  additionalActivityCount: z.int().nonnegative().max(500),
  matchesStatementSnapshot: z.boolean(),
});
export const NetBenefitsEstimate = z.strictObject({
  refresh: NetBenefitsRefresh.optional(),
  summary: NetBenefitsSummary,
  lots: z
    .array(
      z.strictObject({
        origin: z.literal("estimated"),
        acquiredOn: z.iso.date(),
        acquisition: z.enum(["Exchange In", "Contribution", "Dividend"]),
        quantityMicros: z.int().positive(),
        costBasisMinor: z.int().nonnegative(),
      }),
    )
    .min(1)
    .max(500),
});
export type NetBenefitsEstimate = z.infer<typeof NetBenefitsEstimate>;

const NetBenefitsActivity = z.strictObject({
  on: z.iso.date(),
  type: z.enum([
    "Exchange In",
    "Contribution",
    "Dividend",
    "Fees",
    "Realized Gain/Loss",
  ]),
  quantityMicros: z.int(),
  amountMinor: z.int(),
});
type Activity = z.infer<typeof NetBenefitsActivity>;
type Estimate = NetBenefitsEstimate["lots"][number];

// Round cumulative shares of the remaining total, then difference adjacent
// boundaries. No residual unit is discarded or charged to a future purchase.
function retain(
  lots: Estimate[],
  field: "quantityMicros" | "costBasisMinor",
  deduction: bigint,
) {
  const total = lots.reduce((n, l) => n + BigInt(l[field]), 0n);
  const remaining = total - deduction;
  if (deduction < 0n || remaining <= 0n)
    throw new Error("Unsupported fee disposition.");
  let cumulative = 0n,
    allocated = 0n;
  for (const lot of lots) {
    cumulative += BigInt(lot[field]);
    const boundary = (cumulative * remaining + total / 2n) / total;
    lot[field] = Number(boundary - allocated);
    allocated = boundary;
  }
}

export function estimateNetBenefits(
  statement: z.infer<typeof NetBenefitsStatement>,
  rows: unknown,
  evidenceId: string,
  importedAt: string,
): NetBenefitsEstimate {
  return verifyStatement(
    controls.parse(statement),
    rows,
    evidenceId,
    importedAt,
  );
}

function ordered(rows: unknown) {
  const activity = z.array(NetBenefitsActivity).max(500).parse(rows);
  activity.sort(
    (a, b) =>
      a.on.localeCompare(b.on) ||
      a.type.localeCompare(b.type) ||
      a.quantityMicros - b.quantityMicros ||
      (a.amountMinor < b.amountMinor
        ? -1
        : a.amountMinor > b.amountMinor
          ? 1
          : 0),
  );
  if (new Set(activity.map((r) => JSON.stringify(r))).size !== activity.length)
    throw new Error("Duplicate plan activity.");
  return activity;
}

function verifyStatement(
  summary: z.infer<typeof controls>,
  rows: unknown,
  evidenceId: string,
  importedAt: string,
) {
  const activity = ordered(rows);
  if (
    activity.length !== summary.activityCount ||
    activity[0]!.on !== summary.firstPurchaseOn ||
    activity.at(-1)!.on !== summary.lastActivityOn ||
    summary.lastActivityOn > summary.asOf
  )
    throw new Error("Check plan activity, date offset and duplicates.");
  const { lots, feeSales } = allocate([], activity);
  if (
    lots.reduce((n, l) => n + BigInt(l.quantityMicros), 0n) !==
      BigInt(summary.quantityMicros) ||
    lots.reduce((n, l) => n + BigInt(l.costBasisMinor), 0n) !==
      BigInt(summary.costBasisMinor)
  )
    throw new Error("Statement and reconstructed totals differ.");
  return NetBenefitsEstimate.parse({
    summary: {
      ...summary,
      source: "fidelity_netbenefits",
      method: "proportional_fee_sales_v1",
      feeSales,
      estimatedLotCount: lots.length,
      evidenceId,
      importedAt,
    },
    lots,
  });
}

function allocate(lots: Estimate[], activity: Activity[]) {
  let feeSales = 0;
  const byDate = new Map<string, Activity[]>();
  for (const row of activity) {
    const day = byDate.get(row.on) ?? [];
    day.push(row);
    byDate.set(row.on, day);
  }
  for (const day of byDate.values()) {
    const fees = day.filter((r) => r.type === "Fees");
    const gains = day.filter((r) => r.type === "Realized Gain/Loss");
    if (fees.length !== gains.length || fees.length > 1)
      throw new Error("Ambiguous fee and gain pairing.");
    for (const r of day) {
      if (r.type === "Fees" || r.type === "Realized Gain/Loss") continue;
      if (r.quantityMicros <= 0 || r.amountMinor <= 0 || lots.length >= 500)
        throw new Error("Unsupported acquisition or report size.");
      lots.push({
        origin: "estimated",
        acquiredOn: r.on,
        acquisition: r.type,
        quantityMicros: r.quantityMicros,
        costBasisMinor: r.amountMinor,
      });
    }
    const fee = fees[0],
      gain = gains[0];
    if (fee && gain) {
      if (
        fee.quantityMicros >= 0 ||
        fee.amountMinor >= 0 ||
        gain.quantityMicros !== 0
      )
        throw new Error("Invalid fee disposition.");
      retain(lots, "quantityMicros", -BigInt(fee.quantityMicros));
      retain(
        lots,
        "costBasisMinor",
        -BigInt(fee.amountMinor) - BigInt(gain.amountMinor),
      );
      feeSales++;
    }
  }
  return { lots, feeSales };
}

// Private capture metadata. Fingerprints bind the original account activity,
// including transaction identity, without copying the ledger into a read API.
export const PlanContinuity = z.strictObject({
  statementId: z.string().min(1).max(512),
  checked: z
    .array(z.tuple([z.iso.date(), z.string().regex(/^[a-f0-9]{64}$/u)]))
    .max(500)
    .optional(),
});
export type PlanContinuity = z.infer<typeof PlanContinuity>;

const planTransaction = z.object({
  postedOn: z.iso.date(),
  type: z.string(),
  subtype: z.string(),
  quantityMicros: z.int(),
  quantityPrecision: z.literal("exact_millionths"),
  feesMinor: z.literal(0).nullable(),
  cashDeltaMinor: z.int(),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  currency: z.literal("USD"),
  securityId: z.string().nullable(),
  positionId: z.string().nullable(),
});

function planEvent(
  t: z.infer<typeof planTransaction>,
  opening: boolean,
): Activity {
  const { postedOn: on, quantityMicros: q, cashDeltaMinor: c } = t;
  const event = (type: Activity["type"], amountMinor = c) => ({
    type,
    on,
    quantityMicros: q,
    amountMinor,
  });
  if (t.type === "buy" && c < 0 && q > 0) {
    if (t.subtype === "buy" && opening) return event("Exchange In", -c);
    if (t.subtype === "contribution") return event("Contribution", -c);
  }
  if (t.type === "cash") {
    if (t.subtype === "contribution" && q > 0 && c > 0)
      return event("Contribution");
    if (t.subtype === "dividend" && q > 0 && c > 0) return event("Dividend");
    if (
      q === 0 &&
      ((t.subtype === "deposit" && c > 0) ||
        (t.subtype === "withdrawal" && c < 0))
    )
      return event("Realized Gain/Loss");
  }
  if (t.type === "fee" && t.subtype === "miscellaneous fee" && q < 0 && c < 0)
    return event("Fees");
  throw new Error("Unrecognized plan activity.");
}

// The caller supplies one accepted single-fund retirement account and its
// complete current report. Always replay from the statement, never compound
// an earlier estimate or assign account transactions to the position ledger.
export function refreshPlan(input: {
  statement: NetBenefitsEstimate;
  prior: PlanContinuity;
  transactions: unknown[];
  from: string;
  asOf: string;
  evidenceId: string;
  quantityMicros: number;
  sameSnapshot: boolean;
}) {
  const { statement, prior, asOf, from } = input;
  const { summary } = statement;
  if (
    statement.refresh ||
    prior.statementId !== summary.evidenceId ||
    from > summary.asOf ||
    asOf < summary.asOf ||
    (!prior.checked && from > summary.firstPurchaseOn)
  )
    throw new Error("Statement outside the verified window.");

  const rows = z.array(planTransaction).max(500).parse(input.transactions);
  const prefix: Activity[] = [],
    later: Activity[] = [];
  const checked: NonNullable<PlanContinuity["checked"]> = [];
  const seen = new Set<string>();
  for (const t of rows) {
    if (t.postedOn > asOf || t.postedOn < from)
      throw new Error("Unsettled plan report.");
    // Identified activity in the predecessor investment can coexist with
    // the opening exchange. Never ignore other securities after the statement.
    if (
      t.securityId !== null &&
      t.positionId === null &&
      t.postedOn <= summary.firstPurchaseOn
    )
      continue;
    if (
      t.securityId !== null ||
      t.positionId !== null ||
      t.postedOn < summary.firstPurchaseOn ||
      seen.has(t.fingerprint)
    )
      throw new Error("Ambiguous plan activity.");
    const opening = t.postedOn <= summary.asOf;
    const row = planEvent(t, opening);
    (opening ? prefix : later).push(row);
    checked.push([t.postedOn, t.fingerprint]);
    seen.add(t.fingerprint);
  }

  // Every previously used observation still in the window must be unchanged.
  // A missing fee pair or a correction with unchanged units can change basis.
  const previous = new Set<string>();
  for (const [date, hash] of prior.checked ?? []) {
    if (date >= from && !seen.has(hash))
      throw new Error("Plan observation changed.");
    previous.add(hash);
  }
  if (from <= summary.firstPurchaseOn) {
    const replay = verifyStatement(
      controls.parse(summary),
      prefix,
      summary.evidenceId,
      summary.importedAt,
    );
    if (
      replay.summary.feeSales !== summary.feeSales ||
      JSON.stringify(replay.lots) !== JSON.stringify(statement.lots)
    )
      throw new Error("Statement replay mismatch.");
  } else if (
    checked.some(([day, hash]) => day <= summary.asOf && !previous.has(hash))
  ) {
    throw new Error("Unverified change before statement.");
  }
  // Only reuse the fee cash convention after a complete replay has proved
  // it against a disposition in this plan's original statement.
  if (!summary.feeSales && later.some((r) => r.type === "Realized Gain/Loss"))
    throw new Error("No statement precedent for fee cash.");
  const { lots, feeSales } = allocate(
    statement.lots.map((l) => ({ ...l })),
    ordered(later),
  );
  if (
    lots.reduce((n, l) => n + BigInt(l.quantityMicros), 0n) !==
    BigInt(input.quantityMicros)
  )
    throw new Error("Plan units differ from accepted holding.");
  const estimate = NetBenefitsEstimate.parse({
    lots,
    summary,
    refresh: {
      policy: "single_fund_plan_v1",
      source: "plaid_activity",
      asOf,
      evidenceId: input.evidenceId,
      quantityMicros: input.quantityMicros,
      costBasisMinor: Number(
        lots.reduce((n, l) => n + BigInt(l.costBasisMinor), 0n),
      ),
      additionalActivityCount: later.length,
      estimatedLotCount: lots.length,
      feeSales: summary.feeSales + feeSales,
      matchesStatementSnapshot: input.sameSnapshot && later.length === 0,
    },
  });
  return {
    estimate,
    plan: PlanContinuity.parse({ statementId: prior.statementId, checked }),
  };
}

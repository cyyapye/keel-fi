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
  estimatedLotCount: z.int().min(1).max(50),
  method: z.literal("proportional_fee_sales_v1"),
  feeSales: z.int().nonnegative(),
});
export const NetBenefitsEstimate = z.strictObject({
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
    .max(50),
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
  const summary = controls.parse(statement);
  const activity = z.array(NetBenefitsActivity).min(1).max(500).parse(rows);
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
  if (
    activity.length !== summary.activityCount ||
    activity[0]!.on !== summary.firstPurchaseOn ||
    activity.at(-1)!.on !== summary.lastActivityOn ||
    summary.lastActivityOn > summary.asOf ||
    new Set(activity.map((r) => JSON.stringify(r))).size !== activity.length
  )
    throw new Error("Check plan activity, date offset and duplicates.");
  const lots: Estimate[] = [];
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
      if (r.quantityMicros <= 0 || r.amountMinor <= 0 || lots.length >= 50)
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

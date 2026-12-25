import { z } from "zod";
import {
  InvestmentTaxLotsPageSchema,
  type InvestmentTaxLot,
} from "./investment-history";

const id = z.string().min(1).max(512);
const units = z.int().positive();
export const saleInput = z.strictObject({
  positionId: id,
  snapshotId: id.describe("Use latestSnapshotId from a recorded position."),
  readContextId: id.describe(
    "Pin the same position’s lotReport.readContextId. Restart on 409.",
  ),
  quantityMicros: units.describe("Millionths of a unit."),
  priceMicros: units.describe(
    "Assumed USD per unit in millionths of a dollar.",
  ),
  saleDate: z.iso.date(),
  sort: z.enum(["oldest", "highest_basis"]),
});
const totals = z.object({
  quantityMicros: z.int().nonnegative(),
  proceedsMinor: z.int().nonnegative(),
  basisMinor: z.int().nonnegative(),
  gainMinor: z.int(),
});
const selection = totals.extend({
  lotId: id,
  acquiredOn: z.iso.date(),
  term: z.enum(["short", "long"]),
});
const result = totals.extend({
  shortTerm: totals,
  longTerm: totals,
  selectedLotCount: z.int().positive(),
  selections: z.array(selection).max(50),
  selectionsTruncated: z.boolean(),
});
export const saleOutput = z.object({
  scenario: saleInput,
  currency: z.literal("USD"),
  saved: z.literal(false),
  taxTreatment: z
    .enum(["taxable", "tax_deferred", "tax_exempt", "unknown"])
    .nullable(),
  capturedAt: z.string().nullable(),
  providerUpdatedAt: z.string().nullable(),
  coverage: InvestmentTaxLotsPageSchema.shape.coverage,
  reason: z
    .enum([
      "incomplete_lots",
      "unknown_basis",
      "basis_mismatch",
      "invalid_quantity",
      "missing_date",
      "invalid_date",
      "unsupported_lot",
      "amount_out_of_range",
    ])
    .nullable(),
  estimate: result.nullable(),
  assumptions: z.literal(
    "Gross USD cents before fees and taxes. Holding periods compare reported acquisition dates to the sale date, without special tax adjustments. No trade or lot election.",
  ),
});
type Scenario = z.infer<typeof saleInput>;
type Report = z.infer<typeof InvestmentTaxLotsPageSchema>;
const round = (n: bigint, d: bigint) => (n + d / 2n) / d;
const amounts = (q: bigint, p: bigint, b: bigint) => ({
  quantityMicros: Number(q),
  proceedsMinor: Number(p),
  basisMinor: Number(b),
  gainMinor: Number(p - b),
});
function term(date: string, sale: string) {
  const year = Number(date.slice(0, 4)) + 1;
  // A leap-day acquisition reaches its first anniversary at February month end.
  const anniversary =
    String(year).padStart(4, "0") +
    (date.endsWith("-02-29") ? "-02-28" : date.slice(4));
  return sale > anniversary ? ("long" as const) : ("short" as const);
}
/** Input lots are already in the repository's deterministic rank order. */
export function previewSale(
  scenario: Scenario,
  report: Report,
  position: {
    quantityMicros: number | null;
    costBasisMinor: number | null;
    accountId: string | null;
    taxTreatment: z.infer<typeof saleOutput>["taxTreatment"];
  },
) {
  const { context, coverage, items } = report;
  const respond = (
    reason: z.infer<typeof saleOutput>["reason"],
    estimate: z.infer<typeof result> | null = null,
  ) =>
    saleOutput.parse({
      scenario,
      taxTreatment: position.taxTreatment,
      coverage,
      reason,
      estimate,
      currency: "USD",
      saved: false,
      capturedAt: context.capturedAt,
      providerUpdatedAt: context.providerUpdatedAt,
      assumptions: saleOutput.shape.assumptions.value,
    });
  if (
    coverage.status !== "complete" ||
    !items.length ||
    coverage.reportedQuantityMicros !== position.quantityMicros ||
    coverage.coveredQuantityMicros !== position.quantityMicros ||
    (coverage.lotCount !== undefined && coverage.lotCount !== items.length)
  )
    return respond("incomplete_lots");
  if (
    position.quantityMicros === null ||
    scenario.quantityMicros > position.quantityMicros
  )
    return respond("invalid_quantity");
  if (!coverage.allBasisKnown || position.costBasisMinor === null)
    return respond("unknown_basis");
  let basis = 0n,
    quantity = 0n;
  const ids = new Set<string>();
  type DatedLot = InvestmentTaxLot & {
    quantityMicros: number;
    costBasisMinor: number;
    acquiredAt: string;
  };
  const verified: DatedLot[] = [];
  for (const lot of items) {
    if (
      ids.has(lot.id) ||
      lot.evidenceId !== scenario.readContextId ||
      lot.positionId !== scenario.positionId ||
      lot.accountId !== position.accountId ||
      lot.positionType !== "LONG" ||
      lot.quantityPrecision !== "exact_millionths" ||
      !lot.quantityMicros
    )
      return respond("unsupported_lot");
    ids.add(lot.id);
    if (lot.costBasisMinor === null) return respond("unknown_basis");
    if (!lot.acquiredAt) return respond("missing_date");
    if (lot.acquiredAt.slice(0, 10) > scenario.saleDate)
      return respond("invalid_date");
    quantity += BigInt(lot.quantityMicros);
    basis += BigInt(lot.costBasisMinor);
    verified.push({
      ...lot,
      quantityMicros: lot.quantityMicros,
      costBasisMinor: lot.costBasisMinor,
      acquiredAt: lot.acquiredAt,
    });
  }
  if (quantity !== BigInt(position.quantityMicros))
    return respond("incomplete_lots");
  if (
    basis !== BigInt(position.costBasisMinor) ||
    coverage.knownBasisMinor !== position.costBasisMinor
  )
    return respond("basis_mismatch");
  const wanted = BigInt(scenario.quantityMicros);
  const proceeds = (units: bigint) =>
    round(units * BigInt(scenario.priceMicros), 10_000_000_000n);
  if (proceeds(wanted) > BigInt(Number.MAX_SAFE_INTEGER))
    return respond("amount_out_of_range");
  const selections: z.infer<typeof selection>[] = [];
  let sold = 0n,
    used = 0n,
    shortQ = 0n,
    shortP = 0n,
    shortB = 0n,
    count = 0;
  for (const lot of verified) {
    const available = BigInt(lot.quantityMicros);
    const take = available < wanted - sold ? available : wanted - sold;
    const cost = round(BigInt(lot.costBasisMinor) * take, available);
    // Allocate rounding differences cumulatively so every subtotal reconciles.
    const gross = proceeds(sold + take) - proceeds(sold);
    const acquiredOn = lot.acquiredAt.slice(0, 10);
    const period = term(acquiredOn, scenario.saleDate);
    if (period === "short") {
      shortQ += take;
      shortP += gross;
      shortB += cost;
    }
    if (count < 50)
      selections.push({
        ...amounts(take, gross, cost),
        lotId: lot.id,
        acquiredOn,
        term: period,
      });
    sold += take;
    used += cost;
    count++;
    if (sold === wanted) break;
  }
  return respond(null, {
    ...amounts(sold, proceeds(sold), used),
    shortTerm: amounts(shortQ, shortP, shortB),
    longTerm: amounts(sold - shortQ, proceeds(sold) - shortP, used - shortB),
    selectedLotCount: count,
    selections,
    selectionsTruncated: count > selections.length,
  });
}

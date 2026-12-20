import { z } from "zod";

export const wealthReason = z.enum([
  "no_accepted_baseline",
  "ambiguous_baseline_date",
  "incomplete_asset_values",
  "overlapping_positions",
  "no_reviewed_debt",
  "unknown_debt_balance",
  "debt_history_limit",
]);

export const wealthRange = z.enum(["1D", "1W", "1M", "3M", "YTD", "All"]);
export type WealthRange = z.infer<typeof wealthRange>;
export const historyQuery = z.strictObject({ range: wealthRange });
export const HISTORY_INTERVALS = 180;
export const wealthHistory = z.strictObject({
  range: wealthRange,
  through: z.iso.datetime(),
  start: z.iso.datetime().nullable(),
  points: z
    .array(
      z.strictObject({
        recordedAt: z.iso.datetime(),
        assetsRecordedAt: z.iso.datetime(),
        assetsMinor: z.int().nonnegative().nullable(),
        netMinor: z.int().nullable(),
        reasons: z.array(wealthReason),
      }),
    )
    .max(HISTORY_INTERVALS + 1),
});
export type WealthHistory = z.infer<typeof wealthHistory>;

// UTC elapsed days, calendar months clamped to month end, and UTC year start.
export function historyStart(range: WealthRange, through: Date, first: Date) {
  const date = new Date(through);
  switch (range) {
    case "All":
      return first;
    case "1D":
    case "1W":
      date.setUTCDate(date.getUTCDate() - (range === "1D" ? 1 : 7));
      break;
    case "YTD":
      date.setUTCMonth(0, 1);
      date.setUTCHours(0, 0, 0, 0);
      break;
    case "1M":
    case "3M": {
      const day = date.getUTCDate();
      date.setUTCMonth(date.getUTCMonth() - (range === "1M" ? 1 : 3) + 1, 0);
      date.setUTCDate(Math.min(day, date.getUTCDate()));
    }
  }
  return date < first ? first : date;
}

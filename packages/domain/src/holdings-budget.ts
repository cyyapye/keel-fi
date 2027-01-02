import * as z from "zod/mini";

const count = z.int().check(z.nonnegative());
export const HoldingsBudgetSchema = z.strictObject({
  day: count,
  page: count,
  position: count,
  visibility: count,
});

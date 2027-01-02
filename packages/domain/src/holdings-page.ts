import { z } from "zod";

import {
  AcceptedCashAccountSchema,
  HoldingImportSummariesSchema,
  HoldingSchema,
  PortfolioBaselineStateSchema,
} from "./index";
import { MarketCloseReadSchema } from "./market-close";
import { InvestmentHoldingsViewSchema } from "./investment-holdings-view";

export const HoldingsReadModeSchema = z.enum(["overview", "current"]);
export type HoldingsReadMode = z.infer<typeof HoldingsReadModeSchema>;

export const HoldingsPageSchema = z
  .object({
    version: z.literal(1),
    shell: z
      .object({
        householdName: z.string().trim().min(1).max(500),
        pendingEvidenceCount: z.number().int().nonnegative(),
      })
      .strict(),
    holdings: z.array(HoldingSchema),
    investmentHoldings: InvestmentHoldingsViewSchema,
    acceptedCashAccounts: z.array(AcceptedCashAccountSchema).max(100),
    pendingImports: HoldingImportSummariesSchema,
    // Only the overview requests these projections. Null is an unavailable
    // section, never a synthetic empty portfolio or successful refresh.
    overview: z
      .strictObject({
        baseline: PortfolioBaselineStateSchema.nullable(),
        market: MarketCloseReadSchema.nullable(),
        brokerageCheckDue: z.boolean().nullable(),
      })
      .optional(),
  })
  .strict();

export type HoldingsPage = z.infer<typeof HoldingsPageSchema>;

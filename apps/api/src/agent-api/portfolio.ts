import {
  D1InvestmentPositionViewRepository,
  D1InvestmentExposureViewRepository,
  D1InvestmentHistoryRepository,
  InvestmentHistoryReadError,
} from "@keel/database";
import { InvestmentSyncErrorCodeSchema } from "@keel/domain";
import { calculatePortfolioPerformance } from "@keel/domain/portfolio-performance";
import { saleInput, previewSale } from "@keel/domain/sale-preview";
import { historyQuery } from "@keel/domain/wealth-history";
import { bodyLimit } from "hono/body-limit";
import type { Hono } from "hono";
import { z } from "zod";
import type { AppEnvironment } from "../app";
import { readWealthHistory } from "../wealth-history";
import { GoalConflict } from "./goals";
import { parameters } from "./resource-routes";
import { collectionArgs, currentPosition, unpack } from "./resources";

const count = z.int().nonnegative();
const basis = z.object({
  eligibleCount: count,
  estimatedCount: count,
  basisMinor: z.int(),
});
const values = {
  totalCount: count,
  valueMinor: z.int(),
  distributionsMinor: z.int(),
};
const returns = basis.extend({
  ...values,
  gainMinor: z.int(),
  returnPpm: z.int().nullable(),
});
const multiple = z.object({
  ...values,
  estimatedCount: count,
  eligibleCount: count,
  paidInMinor: z.int(),
  multiplePpm: z.int().nullable(),
});
export const portfolioPerformance = z.object({
  currency: z.literal("USD"),
  evaluatedAt: z.iso.datetime(),
  costBasis: basis.describe(
    "Supported investment capital including estimates. Not tax basis.",
  ),
  holdingReturn: returns,
  strictReturn: returns,
  privateAfterCarryReturn: returns,
  privateTvpi: multiple.extend({
    atCostCount: count,
    fundedAmountCount: count,
    unknownCarryCount: count,
  }),
  privateDpi: multiple,
  comparableDpi: multiple.describe(
    "DPI for the exact TVPI holdings, using the same paid-in and historical distributions.",
  ),
});
export async function readPerformance(db: D1Database, household: string) {
  const evaluatedAt = new Date().toISOString();
  const positionView = await new D1InvestmentPositionViewRepository(
    db,
  ).listForHousehold(household, evaluatedAt, false, "current");
  const exposureView = await new D1InvestmentExposureViewRepository(
    db,
  ).listForHousehold(household, evaluatedAt, positionView);
  return portfolioPerformance.parse({
    currency: "USD",
    evaluatedAt,
    ...calculatePortfolioPerformance({ positionView, exposureView }, "USD"),
  });
}
const source = z.object({
  connectionId: z.string(),
  adapter: z.string(),
  label: z.string().nullable(),
  lifecycle: z.string().nullable(),
  lastImportAt: z.string().nullable(),
  latestLinkedAttemptAt: z.string().nullable(),
  syncStatus: z.enum(["queued", "running", "succeeded", "failed"]).nullable(),
  finishedAt: z.string().nullable(),
  failureCode: z.string().nullable(),
  historyCapturedAt: z.string().nullable(),
  activityAttemptStatus: z
    .enum(["succeeded", "failed", "not_synced"])
    .nullable(),
  activityWindowStatus: z
    .enum(["complete", "partial", "unavailable", "failed", "not_synced"])
    .nullable(),
  historyProviderUpdatedAt: z.string().nullable(),
  historyForLatestAttempt: z
    .enum(["captured", "admitted_without_capture", "not_admitted"])
    .nullable(),
});
export const sourcePage = z.object({
  items: z.array(source),
  nextAfter: z.string().nullable(),
});
const storedSource = source.extend({ created: z.string(), cursor: z.int() });
export async function readSources(
  db: D1Database,
  household: string,
  after?: string,
) {
  const key = unpack(after, z.tuple([z.string(), z.int().nonnegative()]), [
    "",
    0,
  ]);
  const result = await db
    .prepare(
      `SELECT c.id connectionId,c.adapter_type adapter,c.created_at created,c.rowid cursor,
 v.institution_label label,v.lifecycle_state lifecycle,
 (SELECT created_at FROM holding_import_connections WHERE household_id=c.household_id AND connection_id=c.id ORDER BY created_at DESC,rowid DESC LIMIT 1) lastImportAt,
 run.started_at latestLinkedAttemptAt,run.status syncStatus,run.finished_at finishedAt,run.error_code failureCode,
 capture.captured_at historyCapturedAt,capture.provider_updated_at historyProviderUpdatedAt,
 json_extract(activity.context_json,'$.lastAttemptStatus') activityAttemptStatus,
 CASE WHEN json_extract(activity.context_json,'$.lastAttemptStatus')='succeeded'
 THEN json_extract(activity.context_json,'$.coverage.status') END activityWindowStatus,
 CASE WHEN c.adapter_type='plaid-investments' AND run.id IS NOT NULL THEN
   CASE WHEN admission.run_id IS NULL THEN 'not_admitted' WHEN recorded.id IS NULL THEN 'admitted_without_capture' ELSE 'captured' END END historyForLatestAttempt
 FROM investment_connections c
 LEFT JOIN investment_connection_versions v ON v.id=(SELECT id FROM investment_connection_versions WHERE connection_id=c.id ORDER BY version DESC LIMIT 1) AND v.household_id=c.household_id
 LEFT JOIN connector_sync_runs run ON run.id=(SELECT sync_run_id FROM connector_sync_investment_connections
 WHERE connection_id=c.id AND created_at=(SELECT MAX(created_at) FROM connector_sync_investment_connections WHERE connection_id=c.id)
 ORDER BY sync_run_id DESC LIMIT 1) AND run.household_id=c.household_id
 LEFT JOIN investment_history_admissions admission ON admission.run_id=run.id AND admission.connection_id=c.id
 LEFT JOIN investment_history_captures recorded ON recorded.admission_run_id=admission.run_id
 LEFT JOIN investment_history_captures capture ON capture.id=(SELECT id FROM investment_history_captures WHERE connection_id=c.id ORDER BY captured_at DESC,id DESC LIMIT 1) AND capture.household_id=c.household_id
 LEFT JOIN investment_history_accounts activity ON activity.capture_id=capture.id AND activity.container_id=(
 SELECT container_id FROM investment_history_accounts WHERE capture_id=capture.id ORDER BY container_id LIMIT 1)
 WHERE c.household_id=? AND (c.created_at,c.rowid)>(?,?) ORDER BY c.created_at,c.rowid LIMIT 51`,
    )
    .bind(household, ...key)
    .all();
  const rows = z.array(storedSource).parse(result.results);
  const items = rows.slice(0, 50).map((r) => ({
    ...r,
    failureCode:
      r.failureCode === null
        ? null
        : (InvestmentSyncErrorCodeSchema.safeParse(r.failureCode).data ??
          "unexpected_failure"),
  }));
  return sourcePage.parse({
    items,
    nextAfter:
      rows.length > 50
        ? encodeURIComponent(
            JSON.stringify([rows[49]!.created, rows[49]!.cursor]),
          )
        : null,
  });
}
export function registerPortfolio(app: Hono<AppEnvironment>) {
  const empty = z.strictObject({});
  app.get("/api/v1/portfolio-performance", async (c) => {
    parameters(c, empty);
    return c.json(await readPerformance(c.env.DB, c.get("agentReadHousehold")));
  });
  app.get("/api/v1/wealth-history", async (c) => {
    const query = parameters(c, historyQuery);
    return c.json(
      await readWealthHistory(
        c.env.DB,
        { householdId: c.get("agentReadHousehold") },
        query.range,
        new Date(),
      ),
    );
  });
  app.get("/api/v1/investment-sources", async (c) => {
    const query = parameters(c, collectionArgs);
    return c.json(
      await readSources(c.env.DB, c.get("agentReadHousehold"), query.after),
    );
  });
  app.post(
    "/api/v1/sales/preview",
    bodyLimit({
      maxSize: 8192,
      onError: (c) =>
        c.json(
          { code: "invalid_request", error: "Preview exceeds 8 KiB." },
          413,
        ),
    }),
    async (c) => {
      parameters(c, empty);
      const parsed = saleInput.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success)
        throw new GoalConflict(
          400,
          "invalid_request",
          "Supply a pinned lot report, sale date, order, quantity and price.",
        );
      const scenario = parsed.data;
      const household = c.get("agentReadHousehold");
      const db = c.env.DB;
      const { positionId, readContextId, sort } = scenario;
      const row = await currentPosition(db, household, positionId);
      if (!row) throw new GoalConflict(404, "not_found", "Position not found.");
      if (
        row.latestSnapshotId !== scenario.snapshotId ||
        row.lotReport?.readContextId !== readContextId
      )
        throw new GoalConflict(
          409,
          "stale_revision",
          "Reread the active position and its lot report.",
        );
      if (
        row.currency !== "USD" ||
        (row.observedAt && scenario.saleDate < row.observedAt.slice(0, 10)) ||
        (row.lotReport.providerUpdatedAt &&
          scenario.saleDate < row.lotReport.providerUpdatedAt.slice(0, 10))
      )
        throw new GoalConflict(
          400,
          "invalid_request",
          "Use a USD holding and a date on or after the observation.",
        );
      try {
        const report = await new D1InvestmentHistoryRepository(
          db,
        ).lotsForPreview(household, { positionId, readContextId, sort });
        if (
          !report ||
          report.context.holdingsSnapshotId !== scenario.snapshotId
        )
          throw new GoalConflict(
            409,
            "stale_revision",
            "Restart from a current position.",
          );
        return c.json(previewSale(scenario, report, row));
      } catch (e) {
        if (e instanceof InvestmentHistoryReadError)
          throw new GoalConflict(
            e.status,
            e.status === 409 ? "stale_revision" : "invalid_request",
            e.message,
          );
        throw e;
      }
    },
  );
}

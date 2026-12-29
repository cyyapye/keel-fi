import { PLAID_INVESTMENTS_DAILY_SYNC_CRON } from "@keel/connectors";
import {
  easternClock,
  easternTradingDate,
  massiveEveningCron,
  PriceDeploymentSha,
} from "@keel/domain/market-close";
import { z } from "zod";
import type { Env } from "./types";
import { isUsEquitySession } from "./us-equity-sessions";

export const jobsPath = "/api/operations/preview-jobs";
export const dayMs = 86_400_000;
const grant = z.object({
  ENVIRONMENT: z.literal("preview"),
  JOBS_SERVICE_SUBJECT: z.string().regex(/^[a-f0-9]{32}\.access$/),
  JOBS_HOUSEHOLD_ID: z.string().trim().min(1).max(256),
  DEPLOYED_GIT_SHA: PriceDeploymentSha,
});
export function jobGrant(env: Env) {
  if (!env.JOBS_SERVICE_SUBJECT) return null;
  const parsed = grant.safeParse(env);
  if (
    !parsed.success ||
    [env.AGENT_READ_SERVICE_SUBJECT, env.AGENT_GOAL_WRITE_SERVICE_SUBJECT].some(
      (id) => id?.toLowerCase() === env.JOBS_SERVICE_SUBJECT?.toLowerCase(),
    )
  )
    return null;
  return parsed.data;
}

export function receiptSlot(date: Date, evening: boolean) {
  return (Math.floor(date.getTime() / dayMs) % 8) + (evening ? 8 : 0);
}

// Never turn a telemetry failure into another provider call or queue retry.
async function record(statement: () => Promise<D1Result>) {
  try {
    return (await statement()).meta.changes === 1;
  } catch {
    console.warn("Preview job evidence unavailable");
    return null;
  }
}

export async function startJobReceipt(
  controller: ScheduledController,
  env: Env,
) {
  const config = jobGrant(env);
  if (!config) return null;
  const due = new Date(controller.scheduledTime);
  const evening = controller.cron === massiveEveningCron;
  const invoked = new Date();
  if (
    !Number.isFinite(+due) ||
    +due > +invoked ||
    +invoked - +due >= dayMs ||
    due.getUTCSeconds() ||
    due.getUTCMilliseconds() ||
    (evening
      ? easternClock(due) !== "20:30" ||
        isUsEquitySession(easternTradingDate(due)) !== true
      : controller.cron !== PLAID_INVESTMENTS_DAILY_SYNC_CRON ||
        due.getUTCHours() !== 13 ||
        due.getUTCMinutes() !== 0)
  )
    return null;
  const slot = receiptSlot(due, evening);
  const at = due.toISOString();
  const claimed = await record(() =>
    env.DB.prepare(
      `INSERT INTO preview_job_receipts(slot,due_at,invoked_at,git_sha) VALUES(?,?,?,?)
     ON CONFLICT(slot) DO UPDATE SET due_at=excluded.due_at,invoked_at=excluded.invoked_at,
       git_sha=excluded.git_sha,finished_at=NULL,duplicate=0,price=NULL,plaid=NULL,watch=NULL,deliveries='{}'
     WHERE due_at<excluded.due_at`,
    )
      .bind(slot, at, invoked.toISOString(), config.DEPLOYED_GIT_SHA)
      .run(),
  );
  if (claimed === null) return null;
  if (!claimed) {
    await record(() =>
      env.DB.prepare(
        `UPDATE preview_job_receipts SET duplicate=1
      WHERE slot=? AND due_at=? AND duplicate=0`,
      )
        .bind(slot, at)
        .run(),
    );
    return null;
  }
  return {
    // Register only the opaque queue envelope IDs before sendBatch can deliver.
    async manifest(ids: string[]) {
      if (!ids.length || ids.length > 100 || new Set(ids).size !== ids.length)
        return;
      await record(() =>
        env.DB.prepare(
          `UPDATE preview_job_receipts SET deliveries=?
        WHERE slot=? AND due_at=? AND deliveries='{}' AND finished_at IS NULL`,
        )
          .bind(
            JSON.stringify(Object.fromEntries(ids.map((id) => [id, null]))),
            slot,
            at,
          )
          .run(),
      );
    },
    async finish(
      price: PromiseSettledResult<string | undefined>,
      plaid: PromiseSettledResult<number | undefined>,
      watch: PromiseSettledResult<number>,
    ) {
      await record(() =>
        env.DB.prepare(
          `UPDATE preview_job_receipts
        SET finished_at=?,price=?,plaid=?,watch=? WHERE slot=? AND due_at=? AND finished_at IS NULL`,
        )
          .bind(
            new Date().toISOString(),
            price.status === "rejected" ? "failed" : (price.value ?? "blocked"),
            evening
              ? null
              : plaid.status === "rejected"
                ? -1
                : (plaid.value ?? -2),
            evening ? null : watch.status === "rejected" ? -1 : watch.value,
            slot,
            at,
          )
          .run(),
      );
    },
  };
}

export async function recordPlaidDelivery(
  env: Env,
  message: { requestedAt: string; messageId: string },
  outcome: "processed" | "skipped" | "retry" | "failed",
  attempt: number,
  startedAt = new Date().toISOString(),
) {
  const config = jobGrant(env);
  if (!config || !Number.isInteger(attempt) || attempt < 1 || attempt > 4)
    return;
  const path = '$."' + message.messageId + '"';
  const at = new Date();
  if (
    message.requestedAt > startedAt ||
    startedAt > at.toISOString() ||
    +at - Date.parse(message.requestedAt) >= dayMs
  )
    return;
  // An old delivery, another manifest or a retry cannot replace terminal proof.
  await record(() =>
    env.DB.prepare(
      `UPDATE preview_job_receipts SET deliveries=json_set(deliveries,?,json(?))
    WHERE slot=? AND due_at=? AND (json_type(deliveries,?)='null'
    OR (json_extract(deliveries,?)='retry' AND json_extract(deliveries,?)<?))`,
    )
      .bind(
        path,
        JSON.stringify({
          outcome,
          attempt,
          startedAt,
          at: at.toISOString(),
          gitSha: config.DEPLOYED_GIT_SHA,
        }),
        receiptSlot(new Date(message.requestedAt), false),
        message.requestedAt,
        path,
        path + ".outcome",
        path + ".attempt",
        attempt,
      )
      .run(),
  );
}

export async function recordQueueCanary(
  env: Env,
  message: { gitSha: string; requestedAt: string },
) {
  const config = jobGrant(env);
  const at = new Date().toISOString();
  if (
    !config ||
    config.DEPLOYED_GIT_SHA !== message.gitSha ||
    message.requestedAt > at
  )
    return;
  await record(() =>
    env.DB.prepare(
      `INSERT INTO preview_job_receipts(slot,due_at,invoked_at,finished_at,git_sha)
    VALUES(16,?,?,?,?) ON CONFLICT(slot) DO UPDATE SET due_at=excluded.due_at,
    invoked_at=excluded.invoked_at,finished_at=excluded.finished_at,git_sha=excluded.git_sha
    WHERE due_at<excluded.due_at`,
    )
      .bind(message.requestedAt, at, at, message.gitSha)
      .run(),
  );
}

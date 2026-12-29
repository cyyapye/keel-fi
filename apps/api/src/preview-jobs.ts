import { z } from "zod";
import {
  easternClock,
  easternTradingDate,
  PriceDeploymentSha,
} from "@keel/domain/market-close";
import { isUsEquitySession } from "./us-equity-sessions";
import { dayMs, receiptSlot } from "./preview-job-receipts";

const timestamp = z.iso.datetime({ precision: 3 });
const delivery = z.strictObject({
  outcome: z.enum(["processed", "skipped", "retry", "failed"]),
  attempt: z.int().min(1).max(4),
  at: timestamp,
  startedAt: timestamp,
  gitSha: PriceDeploymentSha,
});
const receipt = z.strictObject({
  slot: z.int().min(0).max(16),
  due_at: timestamp,
  invoked_at: timestamp,
  finished_at: timestamp.nullable(),
  git_sha: PriceDeploymentSha,
  duplicate: z.union([z.literal(0), z.literal(1)]),
  price: z
    .enum(["current", "updated", "partial", "blocked", "disabled", "failed"])
    .nullable(),
  plaid: z.int().min(-2).max(100).nullable(),
  watch: z.int().min(-1).max(30).nullable(),
  deliveries: z
    .string()
    .max(24576)
    .transform((raw) =>
      z.record(z.uuid(), delivery.nullable()).parse(JSON.parse(raw)),
    ),
});
const check = z.strictObject({
  requestedAt: timestamp,
  deadlineAt: timestamp,
  startedAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
  outcome: z.enum(["queued", "running", "succeeded", "failed", "skipped"]),
  attempt: z.int().min(0).max(4),
});
const providers = ["angellist", "sydecar", "tokenfolio"] as const;
const provider = z.enum(providers);
const schedule = z.strictObject({
  provider,
  interval: z.enum(["daily", "weekly", "off"]),
  nextDueAt: timestamp.nullable(),
});
const capture = z.strictObject({
  provider,
  kind: z.enum(["manual", "schedule"]),
  status: z.enum(["queued", "leased", "failed", "completed"]),
  requestedAt: timestamp,
  startedAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
});
type Receipt = z.infer<typeof receipt>;
type Check = z.infer<typeof check>;

function workload(
  expected: number | null,
  results: {
    outcome: string;
    startedAt: string | null;
    at: string | null;
    attempt: number;
  }[],
) {
  const counts = { successful: 0, skipped: 0, failed: 0, pending: 0 };
  let latestAt: string | null = null;
  let firstStartedAt: string | null = null;
  let retried = false;
  for (const item of results) {
    if (item.startedAt && (!firstStartedAt || item.startedAt < firstStartedAt))
      firstStartedAt = item.startedAt;
    if (item.at && (!latestAt || item.at > latestAt)) latestAt = item.at;
    if (item.at && ["succeeded", "processed"].includes(item.outcome))
      counts.successful++;
    else if (item.outcome === "failed") counts.failed++;
    else if (item.outcome === "skipped") counts.skipped++;
    else counts.pending++;
    if (item.attempt > 1) retried = true;
  }
  if (expected !== null && expected > results.length)
    counts.pending += expected - results.length;
  const state =
    expected === -2
      ? "disabled"
      : expected === -1
        ? "dispatch_failed"
        : expected === null || results.length !== expected
          ? "incomplete"
          : expected === 0
            ? "idle"
            : counts.failed
              ? "failed"
              : counts.pending
                ? "incomplete"
                : counts.skipped
                  ? "skipped"
                  : "completed";
  return {
    state,
    queued: expected !== null && expected >= 0 ? expected : null,
    ...counts,
    retried,
    firstStartedAt,
    latestAt,
  };
}

function slotReport(
  row: Receipt | undefined,
  dueAt: string,
  now: string,
  evening: boolean,
  checks: Check[],
) {
  if (!row) return { dueAt, state: "missing" };
  if (row.due_at !== dueAt) return { dueAt, state: "stale" };
  if (
    row.invoked_at < dueAt ||
    row.invoked_at > now ||
    (row.finished_at &&
      (row.finished_at < row.invoked_at || row.finished_at > now))
  )
    return { dueAt, state: "invalid" };
  const times = {
    dueAt,
    invokedAt: row.invoked_at,
    finishedAt: row.finished_at,
    gitSha: row.git_sha,
    duplicate: !!row.duplicate,
  };
  if (!row.finished_at) return { ...times, state: "invoked" };
  const price = row.price ?? "incomplete";
  if (evening) return { ...times, state: "settled", price };
  const messages = Object.values(row.deliveries);
  const confirmed = messages
    .filter((m) => m !== null)
    .filter(
      (m) =>
        m.startedAt >= row.invoked_at && m.at >= m.startedAt && m.at <= now,
    );
  const matching = checks.filter((c) => c.requestedAt === dueAt);
  const plaid = workload(row.plaid, confirmed);
  if (row.plaid !== null && row.plaid >= 0 && messages.length !== row.plaid)
    plaid.state = "incomplete";
  const watch = workload(
    row.watch,
    matching
      .filter(
        (c) =>
          (!c.startedAt ||
            (c.startedAt >= row.invoked_at && c.startedAt <= now)) &&
          (!c.finishedAt ||
            ((c.startedAt || c.outcome === "failed") &&
              c.finishedAt >= (c.startedAt ?? dueAt) &&
              c.finishedAt <= now)),
      )
      .map((c) => ({
        outcome: c.outcome,
        startedAt: c.startedAt,
        at: c.finishedAt,
        attempt: c.attempt,
      })),
  );
  return {
    ...times,
    state: "settled",
    price,
    plaid: {
      ...plaid,
      changedRevision: confirmed.some((m) => m.gitSha !== row.git_sha),
    },
    watch: {
      ...watch,
      timedOut: matching.filter((c) => !c.finishedAt && c.deadlineAt <= now)
        .length,
    },
  };
}

function captures(
  agent: z.infer<typeof schedule> | undefined,
  events: z.infer<typeof capture>[],
  now: string,
) {
  if (!agent) return { state: "missing" };
  const runs = events.filter(
    (e) => e.provider === agent.provider && e.kind === "schedule",
  );
  const latest = runs[0];
  const invalid = runs.some(
    (r) =>
      r.requestedAt > now ||
      (r.startedAt && (r.startedAt < r.requestedAt || r.startedAt > now)) ||
      (r.finishedAt &&
        (!r.startedAt || r.finishedAt < r.startedAt || r.finishedAt > now)) ||
      ["completed", "failed"].includes(r.status) !== !!r.finishedAt,
  );
  const interval = agent.interval === "daily" ? dayMs : 7 * dayMs;
  const state =
    invalid || (latest && runs[1]?.requestedAt === latest.requestedAt)
      ? "invalid"
      : agent.interval === "off"
        ? "disabled"
        : !agent.nextDueAt
          ? "missing"
          : latest?.status === "leased" || latest?.status === "queued"
            ? "pending"
            : agent.nextDueAt <= now
              ? "overdue"
              : !latest
                ? "missing"
                : !latest.finishedAt ||
                    Date.parse(now) - Date.parse(latest.finishedAt) > interval
                  ? "stale"
                  : latest.status;
  return { state, interval: agent.interval, nextDueAt: agent.nextDueAt, runs };
}

// Inspect at most eight UTC dates plus eight days of provider history. Bound
// manual activity before filtering for scheduled runs. Never project identities.
export async function previewJobs(
  db: D1Database,
  household: string,
  gitSha: string,
  clock = new Date(),
) {
  const now = clock.toISOString();
  const midnight = Date.parse(now.slice(0, 10) + "T00:00:00Z");
  const since = new Date(midnight - 7 * dayMs).toISOString();
  const from = new Date(+clock - 8 * dayMs).toISOString();
  const result = await db.batch([
    db.prepare(`SELECT slot,due_at,invoked_at,finished_at,git_sha,duplicate,price,plaid,watch,deliveries
      FROM preview_job_receipts WHERE slot BETWEEN 0 AND 16`),
    db
      .prepare(
        `SELECT c.requested_at requestedAt,r.deadline_at deadlineAt,c.started_at startedAt,c.completed_at finishedAt,c.state outcome,c.attempts attempt
      FROM portfolio_watch_checks c INDEXED BY portfolio_watch_checks_day_idx
      JOIN portfolio_watch_runs r ON r.id=c.run_id WHERE c.requested_at>=? AND c.requested_at<=?
      AND r.trigger_kind='scheduled' AND c.requested_at=r.requested_at LIMIT 241`,
      )
      .bind(since, now),
    db
      .prepare(
        `SELECT 'angellist' provider,interval,next_run_at nextDueAt FROM angellist_mac_agents WHERE household_id=?
      UNION ALL SELECT provider,interval,next_run_at FROM provider_portfolio_agents WHERE household_id=?`,
      )
      .bind(household, household),
    db
      .prepare(
        `SELECT 'angellist' provider,request_kind kind,status,requested_at requestedAt,started_at startedAt,finished_at finishedAt
      FROM angellist_mac_runs WHERE household_id=? AND requested_at>=? ORDER BY requested_at DESC LIMIT 121`,
      )
      .bind(household, from),
    db
      .prepare(
        `SELECT a.provider,r.request_kind kind,r.status,r.requested_at requestedAt,r.started_at startedAt,r.finished_at finishedAt
      FROM provider_portfolio_runs r INDEXED BY provider_portfolio_runs_household_requested_idx
      CROSS JOIN provider_portfolio_agents a ON a.id=r.agent_id AND a.household_id=r.household_id
      WHERE r.household_id=? AND r.requested_at>=? ORDER BY r.requested_at DESC LIMIT 121`,
      )
      .bind(household, from),
  ]);
  const rows = receipt.array().max(17).parse(result[0]!.results);
  const checks = check.array().max(240).parse(result[1]!.results);
  const agents = schedule.array().max(3).parse(result[2]!.results);
  const angel = capture.array().max(121).parse(result[3]!.results);
  const others = capture.array().max(121).parse(result[4]!.results);
  function report(date: Date, evening: boolean) {
    const dueAt = date.toISOString();
    if (evening) {
      const open = isUsEquitySession(easternTradingDate(date));
      if (open !== true)
        return { dueAt, state: open === false ? "closed" : "unknown_calendar" };
    }
    if (dueAt > now) return { dueAt, state: "not_due" };
    return slotReport(
      rows.find((r) => r.slot === receiptSlot(date, evening)),
      dueAt,
      now,
      evening,
      checks,
    );
  }
  const days = Array.from({ length: 8 }, (_, index) => {
    const day = midnight - index * dayMs;
    const first = new Date(day + 30 * 60_000);
    const evening =
      easternClock(first) === "20:30" ? first : new Date(day + 90 * 60_000);
    return {
      daily: report(new Date(day + 13 * 3600_000), false),
      evening: report(evening, true),
    };
  });
  const canary = rows.find((r) => r.slot === 16);
  return {
    version: 1,
    asOf: now,
    since,
    gitSha,
    days,
    queueCanary:
      canary &&
      canary.due_at <= canary.invoked_at &&
      canary.finished_at === canary.invoked_at &&
      canary.invoked_at <= now
        ? {
            state:
              canary.git_sha === gitSha && canary.due_at >= since
                ? "consumed"
                : "stale",
            gitSha: canary.git_sha,
            sentAt: canary.due_at,
            consumedAt: canary.finished_at,
          }
        : { state: "missing" },
    captureSince: from,
    captures: providers.map((name) => {
      const events = name === "angellist" ? angel : others;
      return {
        provider: name,
        ...(events.length > 120
          ? { state: "truncated" }
          : captures(
              agents.find((a) => a.provider === name),
              events,
              now,
            )),
      };
    }),
  };
}

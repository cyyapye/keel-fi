import { z } from "zod";
import { expect, it, vi } from "vitest";
import { D1InvestmentConnectionsRepository } from "../packages/database/src/investment-connections";
import { handleRequest } from "../apps/web/src/worker";
import { createApp } from "../apps/api/src/app";
import worker from "../apps/api/src/index";
import type { Env } from "../apps/api/src/types";
import { previewJobs } from "../apps/api/src/preview-jobs";
import {
  recordPlaidDelivery,
  startJobReceipt,
} from "../apps/api/src/preview-job-receipts";
import { createCostDatabase, measureD1 } from "./test-support/d1-cost";
import { prove } from "./test-support/prove";

const sha = "b".repeat(40);
const subject = "a".repeat(32) + ".access";
const path = "/api/operations/preview-jobs";
const daily = "2026-12-15T13:00:00.000Z";
function tick(time: string, cron = "0 13 * * *") {
  vi.setSystemTime(new Date(time));
  return { scheduledTime: Date.now(), cron, noRetry: vi.fn() };
}
const configured = (DB: D1Database) =>
  ({
    DB,
    ENVIRONMENT: "preview",
    DEPLOYED_GIT_SHA: sha,
    JOBS_SERVICE_SUBJECT: subject,
    JOBS_HOUSEHOLD_ID: "hh_demo",
    PLAID_CLIENT_ID: "synthetic",
    PLAID_SECRET: "synthetic",
    PLAID_ENVIRONMENT: "sandbox",
    CONNECTOR_CREDENTIAL_KEY: "a".repeat(43),
    PLAID_REDIRECT_URI: "https://synthetic.invalid/",
    PLAID_WEBHOOK_URL: "https://synthetic.invalid/webhooks/plaid",
    INGESTION_QUEUE: { sendBatch: vi.fn() },
  }) as unknown as Env;
const ok = <T>(value: T) => ({ status: "fulfilled" as const, value });

it("isolates the read grant and distinguishes missing, gated, interrupted and settled Preview work", async ({
  task,
}) => {
  const fixture = await createCostDatabase();
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const meter = measureD1(fixture.database);
    const env = configured(meter.database);
    const api = createApp({
      verifyAccess: (token) =>
        Promise.resolve({
          kind: token === "browser" ? "user" : "service",
          subject: token,
          email: null,
        }),
    });
    const request = (
      token = subject,
      route = path,
      bindings = env,
      method = "GET",
      origin = "https://preview.example",
    ) =>
      handleRequest(
        new Request(origin + route, {
          method,
          headers: { "Cf-Access-Jwt-Assertion": token },
        }),
        {
          API: { fetch: async (req) => api.fetch(req, bindings) },
          ASSETS: {
            fetch: () => {
              throw new Error("Unexpected asset read");
            },
          },
          MAC_AGENT_API_HOST: "agents.example",
          PLAID_WEBHOOK_HOST: "hooks.example",
        },
      );
    const read = async () => {
      meter.reset();
      const response = await request();
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(meter.cost).toMatchObject({
        roundTrips: 1,
        statements: 5,
        rowsWritten: 0,
      });
      const body = await response.text();
      expect(body).not.toMatch(
        /hh_demo|\.access|messageId|agent_id|import_id|source_id|synthetic|error_code|\b[0-9a-f]{8}-[0-9a-f]{4}-/,
      );
      const slot = z.looseObject({ state: z.string() });
      return z
        .object({
          days: z.array(z.object({ daily: slot, evening: slot })).length(8),
          queueCanary: slot,
        })
        .parse(JSON.parse(body));
    };
    tick(daily);
    for (const host of ["https://agents.example", "https://hooks.example"]) {
      expect((await request(subject, path, env, "GET", host)).status).toBe(404);
    }
    const disabled = { ...env };
    delete disabled.JOBS_SERVICE_SUBJECT;
    delete disabled.JOBS_HOUSEHOLD_ID;
    expect(await startJobReceipt(tick(daily), disabled)).toBeNull();
    expect((await request("browser")).status).toBe(403);
    expect((await request("different")).status).toBe(403);
    expect(
      (await request(subject, path, { ...env, ENVIRONMENT: "production" }))
        .status,
    ).toBe(403);
    expect(
      (
        await request(subject, path, {
          ...env,
          AGENT_READ_SERVICE_SUBJECT: subject,
        })
      ).status,
    ).toBe(403);
    expect((await request(subject, path + "?household=another")).status).toBe(
      403,
    );
    expect((await request(subject, "/api/v1/accounts")).status).toBe(403);
    expect(
      (await request(subject, "/api/deployment-smoke", env, "POST")).status,
    ).toBe(403);
    expect(meter.cost.roundTrips).toBe(0);
    expect((await read()).days[0]!.daily.state).toBe("missing");
    meter.reset();
    expect((await request(subject, path, disabled)).status).toBe(403);
    expect(meter.cost.roundTrips).toBe(0);
    const evening = "30 0,1 * * 2-6";
    meter.reset();
    await worker.scheduled(tick("2026-07-08T01:30Z", evening), env);
    await worker.scheduled(tick("2026-12-15T00:30Z", evening), env);
    await worker.scheduled(tick("2026-12-26T01:30Z", evening), env);
    expect(meter.cost.roundTrips).toBe(0);
    expect((await read()).days[0]!.evening.state).toBe("closed");
    for (const due of [
      "2026-07-08T00:30:00.000Z",
      "2026-12-15T01:30:00.000Z",
    ]) {
      await worker.scheduled(tick(due, evening), env);
      expect((await read()).days[0]!.evening).toMatchObject({
        dueAt: due,
        state: "settled",
        price: "disabled",
      });
    }
    const started = await startJobReceipt(tick(daily), env);
    const invoked = (await read()).days[0]!.daily;
    prove(
      { task },
      "An invocation passes without terminal outcomes",
      "Only a persisted completion can cover the due slot",
      invoked.state,
      "settled",
      (v) => {
        expect(v).toBe("invoked");
      },
    );
    expect(invoked).not.toHaveProperty("plaid");
    await worker.scheduled(tick(daily), env);
    expect((await read()).days[0]!.daily).toMatchObject({
      state: "invoked",
      duplicate: true,
    });
    await started!.finish(ok("partial"), ok(0), ok(0));
    expect((await read()).days[0]!.daily).toMatchObject({
      price: "partial",
      plaid: { state: "idle" },
      watch: { state: "idle" },
    });
    const tomorrow = tick("2026-12-16T13:00Z");
    await expect(
      worker.scheduled(tomorrow, {
        ...env,
        PERSONAL_DAILY_PRICES_ENABLED: "true",
        MASSIVE_PERSONAL_FEED: "bad",
      }),
    ).rejects.toThrow();
    expect((await read()).days[0]!.daily).toMatchObject({
      price: "failed",
      plaid: { state: "idle" },
      watch: { state: "idle" },
    });
    const ack = vi.fn();
    const canary = {
      type: "deployment_smoke",
      gitSha: sha,
      messageId: crypto.randomUUID(),
      requestedAt: new Date().toISOString(),
    };
    const batch = {
      messages: [{ body: canary, ack }],
    } as unknown as MessageBatch;
    expect((await read()).queueCanary.state).toBe("missing");
    await worker.queue(batch, env);
    expect(ack).toHaveBeenCalledOnce();
    expect((await read()).queueCanary.state).toBe("consumed");
    expect(
      (await previewJobs(env.DB, "hh_demo", "c".repeat(40))).queueCanary.state,
    ).toBe("stale");
    tick("2026-12-23T13:00Z");
    expect((await read()).days[0]!.daily.state).toBe("stale");
    const current = await startJobReceipt(tick("2026-12-23T13:00Z"), env);
    await started!.finish(ok("updated"), ok(0), ok(0));
    expect((await read()).days[0]!.daily.state).toBe("invoked");
    await current!.finish(ok("current"), ok(0), ok(0));
    const outage = { ...env, DB: {} as D1Database };
    expect((await request(subject, path, outage)).status).toBe(503);
    await worker.queue(batch, outage);
    expect(ack).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    await fixture.close();
  }
}, 30000);

it("binds daily deliveries to their admitted queue messages and rejects partial or duplicate success", async ({
  task,
}) => {
  const fixture = await createCostDatabase();
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const meter = measureD1(fixture.database);
    const env = configured(meter.database);
    const controller = tick(daily);
    const claims = (
      await Promise.all([
        startJobReceipt(controller, env),
        startJobReceipt(controller, env),
      ])
    ).filter((c) => !!c);
    expect(claims).toHaveLength(1);
    const messages = Array.from({ length: 100 }, () => ({
      messageId: crypto.randomUUID(),
      requestedAt: daily,
    }));
    await claims[0]!.manifest(messages.map((m) => m.messageId));
    await claims[0]!.finish(ok("current"), ok(100), ok(1));
    const summary = z.object({
      state: z.string(),
      successful: z.number(),
      pending: z.number(),
      failed: z.number(),
      retried: z.boolean(),
    });
    const read = async () =>
      z
        .object({ plaid: summary, watch: summary })
        .parse((await previewJobs(env.DB, "hh_demo", sha)).days[0]!.daily);
    const run = async (attempt: number, success: boolean) => {
      for (let i = 0; i < 100; i += 10) {
        await Promise.all(
          messages
            .slice(i, i + 10)
            .map((m) =>
              recordPlaidDelivery(
                env,
                m,
                success ? "processed" : "retry",
                attempt,
              ),
            ),
        );
      }
    };
    await run(1, false);
    await run(2, false);
    await run(3, false);
    const first = messages[0]!;
    await recordPlaidDelivery(
      env,
      { ...first, messageId: crypto.randomUUID() },
      "processed",
      4,
    );
    await recordPlaidDelivery(env, first, "processed", 4);
    await recordPlaidDelivery(env, first, "failed", 4);
    const report = await read();
    prove(
      { task },
      "One delivered job hides unfinished peers",
      "Distinct admitted messages must reach terminal outcomes",
      report.plaid?.state,
      "completed",
      (v) => {
        expect(v).toBe("incomplete");
      },
    );
    expect(report).toMatchObject({
      plaid: { successful: 1, pending: 99, failed: 0, retried: true },
      watch: { state: "incomplete" },
    });
    await run(4, true);
    const cost = { ...meter.cost };
    console.info(JSON.stringify({ previewDeliveryCost: cost }));
    expect(cost.rowsRead).toBeLessThanOrEqual(450);
    expect(cost.rowsWritten).toBeLessThanOrEqual(404);
    expect((await read()).plaid).toMatchObject({
      state: "completed",
      successful: 100,
    });
    await fixture.execute(`INSERT INTO portfolio_watch_sources
    (id, household_id, watch_target_id, company_id, source_kind, source_class, canonical_url, allowed_origin,
    allowed_path_prefix, status, authority_ppm, identity_confidence_ppm, operational_health_ppm, coverage_json, created_at, updated_at)
    VALUES('job-source','hh_demo','watch_northstar','co_northstar','official_company_web','official_company',
    'https://synthetic.invalid/','https://synthetic.invalid','/','active',1000000,1000000,1000000,'{}','${daily}','${daily}');
    INSERT INTO portfolio_watch_runs VALUES('job-run','hh_demo','scheduled','${daily}','2026-12-15T13:15:00.000Z');
    INSERT INTO portfolio_watch_checks(id,run_id,source_id,state,requested_at,started_at,completed_at,attempts)
    VALUES('job-check','job-run','job-source','queued','${daily}',NULL,NULL,0);`);
    tick("2026-12-15T13:16Z");
    expect(
      (await previewJobs(env.DB, "hh_demo", sha)).days[0]!.daily,
    ).toMatchObject({
      watch: { state: "incomplete", timedOut: 1 },
    });
    await fixture.execute(
      "UPDATE portfolio_watch_checks SET state='failed',completed_at='2026-12-15T13:16:00.000Z' WHERE id='job-check';",
    );
    expect((await read()).watch).toMatchObject({ state: "failed", failed: 1 });
    const next = "2026-12-16T13:00:00.000Z";
    // Only discovery is synthetic. Dispatch must record the actual envelope,
    // and the consumer must recheck access after the connection disappears.
    const discovery = vi
      .spyOn(
        D1InvestmentConnectionsRepository.prototype,
        "listDueAutomaticSyncConnectionIds",
      )
      .mockResolvedValueOnce([crypto.randomUUID()]);
    const send = vi.spyOn(env.INGESTION_QUEUE, "sendBatch");
    try {
      await worker.scheduled(tick(next), env);
    } finally {
      discovery.mockRestore();
    }
    const jobs = send.mock.calls
      .flatMap(([entries]) => Array.from(entries))
      .filter(
        ({ body }) =>
          z
            .object({ type: z.literal("plaid_investments_scheduled_sync") })
            .safeParse(body).success,
      );
    expect(jobs).toHaveLength(1);
    expect((await read()).plaid.state).toBe("incomplete");
    const ack = vi.fn();
    const retry = vi.fn();
    const batch = {
      messages: [
        {
          body: jobs[0]!.body,
          attempts: 1,
          ack,
          retry,
        },
      ],
    } as unknown as MessageBatch;
    await worker.queue(batch, env);
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
    expect((await read()).plaid).toMatchObject({
      state: "skipped",
      successful: 0,
    });
    // Fill the previous eight days, then double older history at the same
    // density. Retain tied request timestamps, including a manual run.
    const previous = await startJobReceipt(tick("2026-12-14T13:00Z"), env);
    await previous!.finish(ok("current"), ok(0), ok(30));
    const queryCosts = [];
    for (const offset of [0, 8]) {
      await fixture.execute(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<8)
        INSERT INTO portfolio_watch_runs
        SELECT 'older-'||(i+${offset}),'hh_demo',CASE WHEN i=7 THEN 'manual' ELSE 'scheduled' END,
        strftime('%Y-%m-%dT13:00:00.000Z','${daily}','-'||(i+${offset})||' days'),
        strftime('%Y-%m-%dT13:15:00.000Z','${daily}','-'||(i+${offset})||' days') FROM n;
        WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<30)
        INSERT INTO portfolio_watch_sources
        (id,household_id,watch_target_id,company_id,source_kind,source_class,canonical_url,allowed_origin,
        allowed_path_prefix,status,authority_ppm,identity_confidence_ppm,operational_health_ppm,coverage_json,created_at,updated_at)
        SELECT 'past-source-${offset}-'||i,'hh_demo','watch_northstar','co_northstar','official_company_web','official_company',
        'https://synthetic.invalid/${offset}/'||i,'https://synthetic.invalid','/','active',1000000,1000000,1000000,'{}','${daily}','${daily}' FROM n;
        INSERT INTO portfolio_watch_checks(id,run_id,source_id,state,requested_at,started_at,completed_at,attempts)
        SELECT r.id||s.id,r.id,s.id,'succeeded',r.requested_at,r.requested_at,r.requested_at,1
        FROM portfolio_watch_runs r CROSS JOIN portfolio_watch_sources s
        WHERE r.id LIKE 'older-%' AND CAST(substr(r.id,7) AS INTEGER)>${offset} AND s.id LIKE 'past-source-${offset}-%';`);
      meter.reset();
      const result = await previewJobs(
        env.DB,
        "hh_demo",
        sha,
        new Date("2026-12-15T14:00Z"),
      );
      expect(result.days[1]!.daily).toMatchObject({
        watch: { state: "completed", successful: 30 },
      });
      expect(meter.cost).toMatchObject({
        roundTrips: 1,
        statements: 5,
        rowsWritten: 0,
      });
      expect(meter.cost.rowsRead).toBeLessThanOrEqual(1000);
      queryCosts.push(meter.cost.rowsRead);
    }
    expect(queryCosts[1]!).toBeLessThanOrEqual(queryCosts[0]! + 1);
  } finally {
    vi.useRealTimers();
    await fixture.close();
  }
}, 30000);

it("reads bounded scheduled capture history without mistaking manual, foreign or stale work for success", async ({
  task,
}) => {
  const fixture = await createCostDatabase();
  try {
    const meter = measureD1(fixture.database);
    const read = async (at = daily) => {
      meter.reset();
      const report = await previewJobs(
        meter.database,
        "hh_demo",
        sha,
        new Date(at),
      );
      expect(meter.cost).toMatchObject({
        roundTrips: 1,
        statements: 5,
        rowsWritten: 0,
      });
      expect(meter.cost.rowsRead).toBeLessThanOrEqual(600);
      return report.captures;
    };
    expect((await read()).map((agent) => agent.state)).toEqual([
      "missing",
      "missing",
      "missing",
    ]);
    const prior = "2026-12-15T12:00:00.000Z";
    const next = "2026-12-16T12:00:00.000Z";
    const earlier = "2026-12-13T10:00:00.000Z";
    await fixture.execute(`INSERT INTO users VALUES('other','other-subject','other@example.invalid','Other','${daily}');
 INSERT INTO households VALUES('hh_other','other','Other household','USD','${daily}');
 INSERT INTO angellist_mac_agents(id,household_id,registered_by_user_id,interval,last_seen_at,next_run_at,created_at,updated_at)
 VALUES('agent-angel','hh_demo','usr_demo','daily','${daily}','${next}','${prior}','${prior}');
 INSERT INTO provider_portfolio_agents(id,household_id,provider,registered_by_user_id,interval,last_seen_at,next_run_at,created_at,updated_at)
 SELECT provider||id,id,provider,owner_user_id,'daily','${daily}','${next}','${earlier}','${prior}'
 FROM households CROSS JOIN (SELECT 'sydecar' provider UNION ALL SELECT 'tokenfolio');
 INSERT INTO source_documents(id,household_id,object_key,file_name,content_type,byte_size,sha256,effective_date,retrieved_at,source_label,review_status,created_at)
 VALUES('doc','hh_demo','synthetic/capture.csv','capture.csv','text/csv',100,'${sha.padEnd(64, "7")}','2026-12-15','${prior}','Synthetic capture','pending_review','${prior}');
 INSERT INTO holding_imports(id,household_id,source_document_id,provider,parser_schema,row_count,created_by,created_at)
 VALUES('private-import','hh_demo','doc','sydecar','sydecar_keel_template_v1',1,'usr_demo','${prior}');
 INSERT INTO angellist_mac_runs(id,household_id,agent_id,requested_by_user_id,request_kind,status,error_code,requested_at,started_at,finished_at)
 VALUES('capture','hh_demo','agent-angel','usr_demo','schedule','failed','unexpected_failure','${prior}','${prior}','${prior}');
 INSERT INTO provider_portfolio_runs(id,household_id,agent_id,requested_by_user_id,request_kind,status,import_id,error_code,requested_at,started_at,finished_at)
 VALUES('scheduled','hh_demo','sydecarhh_demo','usr_demo','schedule','completed','private-import',NULL,'${prior}','${prior}','${prior}'),
 ('old','hh_demo','tokenfoliohh_demo','usr_demo','schedule','failed',NULL,'unexpected_failure','${earlier}','${earlier}','${earlier}'),
 ('newer','hh_demo','sydecarhh_demo','usr_demo','manual','failed',NULL,'unexpected_failure','${daily}','${daily}','${daily}');`);
    const clean = await read();
    prove(
      { task },
      "A live agent or manual run masks a missing scheduled capture",
      "Real provider run histories retain the scheduled request kind and terminal timestamp",
      clean.map((a) => a.state),
      ["completed", "completed", "completed"],
      (v) => {
        expect(v).toEqual(["failed", "completed", "stale"]);
      },
    );
    expect(JSON.stringify(clean)).not.toMatch(
      /private-import|agent-angel|hh_demo|unexpected_failure|manual/,
    );
    expect((await read(next)).map((agent) => agent.state)).toEqual([
      "overdue",
      "overdue",
      "overdue",
    ]);
    const costs = [];
    for (const n of [120, 240]) {
      await fixture.execute(`WITH RECURSIVE history(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM history WHERE i<120)
   INSERT INTO provider_portfolio_runs(id,household_id,agent_id,requested_by_user_id,request_kind,status,error_code,requested_at,started_at,finished_at)
   SELECT '${n}-'||id||'-'||i,household_id,id,registered_by_user_id,'schedule','failed','unexpected_failure',ts,ts,ts FROM
   (SELECT *,CASE WHEN household_id='hh_demo' THEN '2026-10-01T00:00:00.000Z' ELSE '${daily}' END ts FROM provider_portfolio_agents)
   CROSS JOIN history;`);
      expect(await read()).toEqual(clean);
      costs.push({ ...meter.cost });
    }
    expect(costs[1]!.rowsRead).toBeLessThanOrEqual(costs[0]!.rowsRead + 1);
    for (const sql of meter.queries) {
      const bindings = sql.includes("preview_job_receipts")
        ? []
        : sql.includes("watch_checks")
          ? [earlier, daily]
          : sql.includes("nextDueAt")
            ? ["hh_demo", "hh_demo"]
            : ["hh_demo", earlier];
      const plan = await fixture.database
        .prepare("EXPLAIN QUERY PLAN " + sql)
        .bind(...bindings)
        .all<{ detail: string }>();
      expect(plan.results.map((row) => row.detail).join(" ")).not.toMatch(
        /SCAN |CORRELATED|TEMP B-TREE/,
      );
    }
    await fixture.execute(`WITH RECURSIVE more(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM more WHERE i<119)
 INSERT INTO provider_portfolio_runs(id,household_id,agent_id,requested_by_user_id,request_kind,status,error_code,requested_at,started_at,finished_at)
 SELECT 'tied-'||i,'hh_demo','tokenfoliohh_demo','usr_demo','manual','failed','unexpected_failure','${daily}','${daily}','${daily}' FROM more;`);
    expect((await read()).map((agent) => agent.state)).toEqual([
      "failed",
      "truncated",
      "truncated",
    ]);
    console.info(JSON.stringify({ captureCosts: costs, overflow: meter.cost }));
  } finally {
    await fixture.close();
  }
}, 30000);

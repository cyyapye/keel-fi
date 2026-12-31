import { fetchRunwayRates } from "./runway-fx";
import { z } from "zod";
import type { Hono, Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { runwayBaselineStatements, runwayHoldings } from "@keel/database";
import {
  cashAsset,
  dateAt,
  ENGINE,
  planDefaults,
  previewRunway,
  runwayDetail,
  runwayList,
  runwayPreview,
  runwaySave,
  runwaySnapshot,
  runwaySource,
  settings,
  type Snapshot,
} from "@keel/domain/runway";
import type { AppEnvironment } from "../app";
import { currentDebts, DEBT_WINDOW } from "./outlook";
import { debtRow } from "./contract";
import { debtStatement } from "./read";
import { parameters } from "./resource-routes";
import { unpack } from "./resources";

export async function readRunway(db: D1Database, hh: string, after?: string) {
  const cursor = unpack(after, z.tuple([z.string(), z.uuid()]), ["", ""]);
  const [base, investments, cash, expenses, decisions, history] =
    await db.batch([
      ...runwayBaselineStatements(db, hh),
      db
        .prepare(
          `SELECT p.id,12*(p.household_burn_monthly_minor+p.business_burn_monthly_minor) annual,p.protected_cash_floor_minor reserve
 FROM scenarios s JOIN cash_flow_plans p ON p.scenario_id=s.id AND p.household_id=s.household_id
 WHERE s.household_id=? AND s.name='FI Underwriting' AND s.archived_at IS NULL ORDER BY p.effective_date DESC LIMIT 1`,
        )
        .bind(hh),
      debtStatement(db, hh),
      db
        .prepare(
          `SELECT id,name,created_at createdAt FROM runway_scenarios WHERE household_id=? ${after === undefined ? "" : "AND (created_at,id)<(?,?)"} ORDER BY created_at DESC,id DESC LIMIT 31`,
        )
        .bind(hh, ...(after === undefined ? [] : cursor)),
    ]);
  const [head, prior] = z
    .array(
      z.object({
        id: z.string(),
        recorded: z.string(),
        revision: z.string(),
        observed: z.string(),
      }),
    )
    .parse(base!.results);
  const [plan] = z
    .array(z.object({ id: z.string(), annual: z.int(), reserve: z.int() }))
    .parse(expenses!.results);
  const debts = currentDebts(
    z.array(debtRow.extend({ name: z.string() })).parse(decisions!.results),
  );
  const problems: string[] = [];
  if (head && head.recorded === prior?.recorded)
    problems.push("Two baselines have the same recording time.");
  if (decisions!.results.length > DEBT_WINDOW)
    problems.push("Debt history exceeds the review limit.");
  if (investments!.results.length > 500 || cash!.results.length > 100)
    problems.push("The baseline exceeds 500 positions or 100 cash accounts.");
  const assets = problems.length
    ? []
    : [
        ...z
          .array(
            z.object({
              id: z.string(),
              name: z.string(),
              account: z.string(),
              revision: z.string(),
              value: z.int().nullable(),
              observed: z.string(),
            }),
          )
          .parse(cash!.results)
          .map((a) => ({ ...cashAsset(a.id, a.name, 0), ...a })),
        ...(await runwayHoldings(db, hh, investments!.results)),
      ];
  const source = runwaySource.parse({
    baseline: head?.id ?? null,
    observed: head?.observed ?? null,
    revision: head?.revision ?? null,
    recorded: head?.recorded ?? null,
    annual: plan?.annual ?? null,
    reserve: plan?.reserve ?? null,
    planId: plan?.id ?? null,
    assets,
    problems,
    debts: debts.slice(0, 512).map((d) => ({
      id: d.id,
      name: d.name,
      date: d.effectiveDate,
      payment: d.paymentMinor,
      balance: d.balanceMinor,
      treatment: d.treatment,
    })),
  });
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(source)),
  );
  const revision = Array.from(new Uint8Array(digest), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
  const last = runwayList.shape.saved.parse(history!.results)[29];
  return runwayList.parse({
    source,
    revision,
    saved: history!.results.slice(0, 30),
    next:
      history!.results.length > 30 && last
        ? encodeURIComponent(JSON.stringify([last.createdAt, last.id]))
        : null,
  });
}
export async function getRunway(db: D1Database, hh: string, id: string) {
  const row = await db
    .prepare(
      "SELECT id,name,created_at createdAt,snapshot_json snapshot FROM runway_scenarios WHERE id=? AND household_id=?",
    )
    .bind(id, hh)
    .first();
  return row
    ? runwayDetail.parse({
        ...row,
        snapshot: JSON.parse(z.string().parse(row.snapshot)) as unknown,
      })
    : null;
}
export async function saveRunway(
  db: D1Database,
  hh: string,
  id: string,
  name: string,
  snapshot: Snapshot,
) {
  const json = JSON.stringify(runwaySnapshot.parse(snapshot));
  if (new TextEncoder().encode(json).length > 900000)
    throw new RangeError("Snapshot too large. Reduce hypothetical entries.");
  await db
    .prepare(
      "INSERT INTO runway_scenarios (id,household_id,name,created_at,snapshot_json) VALUES (?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
    )
    .bind(id, hh, name, new Date().toISOString(), json)
    .run();
  const saved = await getRunway(db, hh, id);
  return saved && saved.name === name && JSON.stringify(saved.snapshot) === json
    ? saved
    : null;
}
export function registerRunway(app: Hono<AppEnvironment>) {
  const path = "/api/v1/runway",
    empty = z.strictObject({});
  app.post(path + "/rates", async (c) => {
    if (c.get("identity").kind !== "user" || c.get("appAccess"))
      return c.json(
        { code: "forbidden", error: "Owner session required." },
        403,
      );
    parameters(c, empty);
    try {
      return c.json(await fetchRunwayRates());
    } catch {
      return c.json(
        { code: "unavailable", error: "Reference unavailable. Enter a rate." },
        503,
      );
    }
  });
  app.get(path, async (c) => {
    const q = parameters(
      c,
      z.strictObject({ after: z.string().min(1).max(512).optional() }),
    );
    return c.json(
      await readRunway(c.env.DB, c.get("agentReadHousehold"), q.after),
    );
  });
  app.get(path + "/:id", async (c) => {
    parameters(c, empty);
    const id = z.uuid().safeParse(c.req.param("id"));
    const found =
      id.success &&
      (await getRunway(c.env.DB, c.get("agentReadHousehold"), id.data));
    return found
      ? c.json(found)
      : c.json({ code: "not_found", error: "Scenario unavailable." }, 404);
  });
  app.on(
    "POST",
    [path + "/preview", path],
    bodyLimit({
      maxSize: 256 * 1024,
      onError: (c) =>
        c.json(
          { code: "invalid_request", error: "Runway input exceeds 256 KiB." },
          413,
        ),
    }),
    async (c: Context<AppEnvironment>) => {
      parameters(c, empty);
      const save = c.req.path === path;
      if (save && (c.get("identity").kind !== "user" || c.get("appAccess")))
        return c.json(
          { code: "forbidden", error: "Owner session required." },
          403,
        );
      const raw: unknown = await c.req.json().catch(() => null);
      const input = save
        ? runwaySave.safeParse(raw)
        : runwayPreview.safeParse(raw);
      if (!input.success)
        return c.json(
          { code: "invalid_request", error: "Invalid Runway assumptions." },
          400,
        );
      const hh = c.get("agentReadHousehold"),
        db = c.env.DB,
        v = input.data;
      const original = v.savedId ? await getRunway(db, hh, v.savedId) : null;
      if (v.savedId && !original)
        return c.json(
          { code: "not_found", error: "Scenario unavailable." },
          404,
        );
      const { source, revision } =
        original?.snapshot ?? (await readRunway(db, hh));
      if (v.revision !== undefined && v.revision !== revision)
        return c.json(
          {
            code: "conflict",
            error: "Baseline changed. Review the refreshed amounts.",
          },
          409,
        );
      try {
        const p =
          "settings" in v
            ? v.settings
            : settings.parse({
                ...(original?.snapshot.settings ??
                  planDefaults(source, dateAt(new Date().toISOString(), 1))),
                ...v.changes,
              });
        const report = previewRunway(source, p);
        if (!("settings" in v))
          return c.json({
            saved: false,
            revision,
            baseline: source.baseline,
            settings: p,
            report,
          });
        const saved = await saveRunway(db, hh, v.id, v.name, {
          engine: ENGINE,
          source,
          revision,
          settings: p,
        });
        return saved
          ? c.json(saved)
          : c.json(
              {
                code: "conflict",
                error: "That save belongs to a different draft.",
              },
              409,
            );
      } catch (e) {
        if (e instanceof RangeError || e instanceof z.ZodError)
          return c.json(
            {
              code: "invalid_request",
              error:
                e instanceof RangeError
                  ? e.message
                  : "Check the scenario inputs.",
            },
            400,
          );
        throw e;
      }
    },
  );
}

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
  runwayPreference,
  runwayHeader,
  baselineLabel,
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

export async function readRunway(
  db: D1Database,
  hh: string,
  after?: string,
  baselineId?: string,
  beforeBaseline?: string,
) {
  const cursor = unpack(after, z.tuple([z.string(), z.uuid()]), ["", ""]);
  const [
    base,
    investments,
    cash,
    expenses,
    decisions,
    history,
    preferred,
    baselines,
  ] = await db.batch([
    ...runwayBaselineStatements(db, hh, baselineId),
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
    db
      .prepare(
        `SELECT s.id,s.name,s.created_at createdAt FROM runway_defaults d
       LEFT JOIN runway_scenarios s ON s.id=d.scenario_id AND s.household_id=d.household_id
       WHERE d.household_id=? ORDER BY d.sequence DESC LIMIT 1`,
      )
      .bind(hh),
    db
      .prepare(
        `SELECT id,created_at recorded,substr(source_observed_at,1,10) observed
         FROM portfolio_baselines WHERE household_id=? ${beforeBaseline === undefined ? "" : "AND (created_at,rowid)<(SELECT created_at,rowid FROM portfolio_baselines WHERE household_id=? AND id=?)"}
         ORDER BY created_at DESC,rowid DESC LIMIT 31`,
      )
      .bind(hh, ...(beforeBaseline === undefined ? [] : [hh, beforeBaseline])),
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
  const choices = z.array(baselineLabel).parse(baselines!.results);
  return runwayList.parse({
    preferred: z
      .union([
        runwayHeader,
        z.object({ id: z.null() }).transform(() => null),
        z.null(),
      ])
      .parse(preferred!.results[0] ?? null),
    baselines: choices.slice(0, 30),
    olderBaseline: choices.length > 30 ? choices[29]!.id : null,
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
// A stale tab cannot overwrite a newer preference. Scenario rows never change.
export async function chooseRunway(
  db: D1Database,
  hh: string,
  choice: z.infer<typeof runwayPreference>,
) {
  const result = await db
    .prepare(
      `INSERT INTO runway_defaults(household_id,scenario_id,created_at)
    SELECT ?,?,? WHERE (? IS NULL OR EXISTS (SELECT 1 FROM runway_scenarios WHERE household_id=? AND id=?))
    AND (SELECT scenario_id FROM runway_defaults WHERE household_id=? ORDER BY sequence DESC LIMIT 1) IS ?`,
    )
    .bind(
      hh,
      choice.id,
      new Date().toISOString(),
      choice.id,
      hh,
      choice.id,
      hh,
      choice.expected,
    )
    .run();
  return result.meta.changes === 1;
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
  app.post(path + "/default", bodyLimit({ maxSize: 1024 }), async (c) => {
    if (c.get("identity").kind !== "user" || c.get("appAccess"))
      return c.json(
        { code: "forbidden", error: "Owner session required." },
        403,
      );
    parameters(c, empty);
    const input = runwayPreference.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!input.success)
      return c.json(
        { code: "invalid_request", error: "Choose a saved scenario." },
        400,
      );
    if (
      !(await chooseRunway(c.env.DB, c.get("agentReadHousehold"), input.data))
    )
      return c.json(
        {
          code: "conflict",
          error: "Default unavailable or changed. Reload Runway.",
        },
        409,
      );
    return c.json({ id: input.data.id });
  });
  app.get(path, async (c) => {
    const q = parameters(
      c,
      z.strictObject({
        after: z.string().min(1).max(512).optional(),
        baselineId: z.uuid().optional(),
        beforeBaseline: z.uuid().optional(),
      }),
    );
    const result = await readRunway(
      c.env.DB,
      c.get("agentReadHousehold"),
      q.after,
      q.baselineId,
      q.beforeBaseline,
    );
    if (q.baselineId && !result.source.baseline)
      return c.json({ code: "not_found", error: "Baseline unavailable." }, 404);
    return c.json(result);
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
      if (v.savedId && v.baselineId)
        return c.json(
          {
            code: "invalid_request",
            error: "Choose a saved version or a historical baseline.",
          },
          400,
        );
      const original = v.savedId ? await getRunway(db, hh, v.savedId) : null;
      if (v.savedId && !original)
        return c.json(
          { code: "not_found", error: "Scenario unavailable." },
          404,
        );
      const { source, revision } =
        original?.snapshot ??
        (await readRunway(db, hh, undefined, v.baselineId));
      if (v.baselineId && !source.baseline)
        return c.json(
          { code: "not_found", error: "Baseline unavailable." },
          404,
        );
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
        const previous = v.previousId
          ? original?.id === v.previousId
            ? original
            : await getRunway(db, hh, v.previousId)
          : null;
        if (
          v.previousId &&
          (!previous || (original && previous.id !== original.id))
        )
          return c.json(
            { code: "invalid_request", error: "Previous version unavailable." },
            400,
          );
        const saved = await saveRunway(db, hh, v.id, v.name, {
          ...(previous
            ? {
                previousId: previous.id,
                version: (previous.snapshot.version ?? 1) + 1,
              }
            : {}),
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

import { expect, it, vi } from "vitest";
import { readWealthHistory } from "../apps/api/src/wealth-history";
import {
  historyStart,
  wealthRange,
} from "../packages/domain/src/wealth-history";
import { createCostDatabase, measureD1 } from "./test-support/d1-cost";
import { COST_SUBJECT } from "./test-support/cost-fixtures";
import { reviewEvalDebt } from "./test-support/owner-eval-portfolio";

it("clamps rolling months and preserves the first available date", () => {
  const now = new Date("2028-03-31T12:00:00.000Z");
  const starts = wealthRange.options.map((range) =>
    historyStart(range, now, new Date("2027-04-15T00:00:00Z")).toISOString(),
  );
  expect(starts).toEqual([
    "2028-03-30T12:00:00.000Z",
    "2028-03-24T12:00:00.000Z",
    "2028-02-29T12:00:00.000Z",
    "2027-12-31T12:00:00.000Z",
    "2028-01-01T00:00:00.000Z",
    "2027-04-15T00:00:00.000Z",
  ]);
  expect(
    historyStart("3M", now, new Date("2028-03-20T12:00:00Z")).toISOString(),
  ).toBe("2028-03-20T12:00:00.000Z");
});

// Grow accepted history without disabling the forecast, ownership or immutability triggers.
function historySeries(
  prefix: string,
  household: string,
  user: string,
  count: number,
  timestamp: string,
) {
  return `
    INSERT INTO scenarios VALUES ('${prefix}','${household}','${prefix}','',1,NULL,'2026-01-01');
    WITH RECURSIVE series(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM series WHERE n<=${count})
    INSERT INTO forecast_snapshots(id,household_id,scenario_id,version,input_hash,created_at,created_by,trigger,attributed_change,immutable)
      SELECT '${prefix}'||n,'${household}','${prefix}',n,'${prefix}'||n,${timestamp},'Synthetic','Portfolio baseline','History',1 FROM series;
    INSERT INTO cash_flow_plans(id,household_id,scenario_id,household_burn_monthly_minor,business_burn_monthly_minor,fi_eligible_liquid_minor,protected_cash_floor_minor,fi_target_minor,effective_date,provenance,created_at)
      SELECT id,household_id,scenario_id,0,0,80000,0,0,date('2026-01-01','+'||version||' days'),'Synthetic',created_at
      FROM forecast_snapshots WHERE scenario_id='${prefix}' AND version>1;
    INSERT INTO portfolio_baselines(id,household_id,source_revision,source_observed_at,position_count,public_market_value_minor,private_paper_value_minor,unknown_value_count,potential_duplicate_count,prior_fi_eligible_liquid_minor,fi_eligible_liquid_minor,base_forecast_snapshot_id,cash_flow_plan_id,forecast_snapshot_id,change_note,created_by_user_id,created_at,immutable)
      SELECT id,household_id,printf('%064d',version),created_at,1,0,20000+version,0,0,80000,80000,'${prefix}'||(version-1),id,id,'Synthetic','${user}',created_at,1
      FROM forecast_snapshots WHERE scenario_id='${prefix}' AND version>1;
  `;
}

it("projects dated household wealth with fixed indexed reads across tied and unrelated histories", async () => {
  const fixture = await createCostDatabase();
  try {
    const now = new Date("2026-06-01T12:00:00.000Z");
    const read = async () => {
      const meter = measureD1(fixture.database);
      const result = await readWealthHistory(
        meter.database,
        COST_SUBJECT,
        "All",
        now,
      );
      expect(meter.cost.rowsWritten).toBe(0);
      expect(meter.cost.roundTrips).toBeLessThanOrEqual(2);
      expect(meter.cost.statements).toBeLessThanOrEqual(3);
      expect(meter.cost.rowsRead).toBeLessThan(2000);
      return { result, cost: meter.cost, queries: [...meter.queries] };
    };
    const empty = await read();
    expect(empty.result.points).toEqual([]);
    expect(empty.cost.rowsRead).toBeLessThan(10);
    await fixture.execute(
      historySeries(
        "base",
        "hh_demo",
        "usr_demo",
        150,
        "strftime('%Y-%m-%dT00:00:00.000Z','2025-12-30','+'||n||' days')",
      ),
    );
    vi.setSystemTime(new Date("2026-03-01T12:00:00.000Z"));
    await reviewEvalDebt(fixture.database);
    vi.useRealTimers();
    const before = await read();
    expect(before.result.points.length).toBeGreaterThanOrEqual(150);
    expect(before.result.points[0]).toMatchObject({
      recordedAt: "2026-01-01T00:00:00.000Z",
      netMinor: null,
      assetsMinor: 100002,
      reasons: ["no_reviewed_debt"],
    });
    expect(before.result.points.at(-1)).toMatchObject({
      netMinor: 151,
      assetsMinor: 100151,
      reasons: [],
    });
    const plan = await fixture.database
      .prepare(
        "EXPLAIN QUERY PLAN " +
          before.queries.find((q) => q.includes("json_each"))!,
      )
      .bind("[]", "hh_demo")
      .all<{ detail: string }>();
    const detail = plan.results.map((item) => item.detail).join(" ");
    expect(detail).not.toMatch(/SCAN (?:b|latest|other)\b/);
    expect(detail).toContain("portfolio_baselines_household_created_idx");
    await fixture.execute(
      `
      INSERT INTO users VALUES('other-user','other-subject','other@example.invalid','Other','2026-01-01');
      INSERT INTO households VALUES('other','other-user','Synthetic','USD','2026-01-01');` +
        historySeries(
          "other-series",
          "other",
          "other-user",
          240,
          "'2026-05-31T12:00:00.000Z'",
        ),
    );
    const unrelated = await read();
    expect(unrelated.result).toEqual(before.result);
    expect(unrelated.cost).toEqual(before.cost);
    await fixture.execute(
      historySeries(
        "tied",
        "hh_demo",
        "usr_demo",
        360,
        "'2026-06-01T00:00:00.000Z'",
      ),
    );
    const tied = await read();
    expect(tied.result.points.at(-1)).toMatchObject({
      netMinor: null,
      assetsMinor: null,
      reasons: ["ambiguous_baseline_date"],
    });
    expect(tied.cost.rowsRead).toBeLessThanOrEqual(before.cost.rowsRead + 5);
    const day = await readWealthHistory(
      fixture.database,
      COST_SUBJECT,
      "1D",
      now,
    );
    expect(day.points.map((point) => point.netMinor)).toEqual([151, null]);
    expect(
      (await fixture.database.prepare("PRAGMA foreign_key_check").all())
        .results,
    ).toEqual([]);
  } finally {
    vi.useRealTimers();
    await fixture.close();
  }
}, 30_000);

// A primary goal can measure months or a purchase. Only the active FI
// template supplies this threshold. Look at its latest version *before*
// checking the unit so we never resurrect an older target.
const fiGoalJoin = `LEFT JOIN goal_versions fi ON fi.household_id = scenario.household_id
  AND fi.id = (
    SELECT v.id FROM goals g
    JOIN goal_versions v ON v.household_id=g.household_id AND v.id=(
      SELECT id FROM goal_versions WHERE goal_id=g.id ORDER BY version DESC LIMIT 1
    )
    WHERE g.household_id=scenario.household_id
      AND g.template_key='financial_independence' AND g.archived_at IS NULL
    ORDER BY g.is_primary DESC, g.created_at, g.id LIMIT 1
  ) AND fi.target_unit='minor_units' AND fi.metric_key='fi_eligible_liquid'`;

// Legacy households without a usable FI goal keep a labelled plan assumption.
const fiTarget = "COALESCE(fi.target_value_integer,plan.fi_target_minor)";

// Keep all four reads on the same plan and goal, even on days when
// multiple plans were recorded. Never rewrite the triggering snapshot.
const currentPlan = `FROM scenarios scenario
         ${fiGoalJoin}
         JOIN cash_flow_plans plan
           ON plan.id = (
             SELECT latest.id FROM cash_flow_plans latest
             WHERE latest.scenario_id = scenario.id
             ORDER BY latest.effective_date DESC, latest.created_at DESC, latest.id DESC
             LIMIT 1
           ) AND plan.household_id=scenario.household_id`;
const activeHousehold = `WHERE scenario.household_id = ?
           AND scenario.name = 'FI Underwriting' AND scenario.archived_at IS NULL`;
const forecast = `JOIN forecast_snapshots snapshot
           ON snapshot.scenario_id = scenario.id
           AND snapshot.version = (
             SELECT MAX(latest.version) FROM forecast_snapshots latest
             WHERE latest.scenario_id = scenario.id
           )
         JOIN forecast_outputs p50
           ON p50.forecast_snapshot_id = snapshot.id
           AND p50.metric_key = 'cumulative_liquidity'
           AND p50.percentile = 50`;
const quartiles = `JOIN forecast_outputs p25
           ON p25.forecast_snapshot_id = snapshot.id
           AND p25.metric_key = 'cumulative_liquidity' AND p25.percentile = 25
         JOIN forecast_outputs p75
           ON p75.forecast_snapshot_id = snapshot.id
           AND p75.metric_key = 'cumulative_liquidity' AND p75.percentile = 75`;

export function dashboardPlan(db: D1Database, householdId: string) {
  return db
    .prepare(
      `SELECT
          substr(plan.effective_date, 1, 10) AS as_of_date,
          p50.horizon_date AS forecast_horizon_date,
          household.name AS household_name,
          plan.fi_eligible_liquid_minor,
          CASE
            WHEN plan.household_burn_monthly_minor
                   + plan.business_burn_monthly_minor = 0
              THEN 0
            ELSE CAST(
              MAX(
                plan.fi_eligible_liquid_minor
                  - plan.protected_cash_floor_minor,
                0
              ) / (
                plan.household_burn_monthly_minor
                  + plan.business_burn_monthly_minor
              ) AS INTEGER
            )
          END AS protected_runway_months,
          plan.protected_cash_floor_minor,
          plan.household_burn_monthly_minor,
          plan.business_burn_monthly_minor,
          ${fiTarget} AS fi_target_minor,
          plan.fi_target_minor AS prior_target,
          MAX(${fiTarget} - plan.fi_eligible_liquid_minor, 0) AS fi_gap_minor,
          p25.value_minor AS p25_five_year_liquidity_minor,
          p50.value_minor AS p50_five_year_liquidity_minor,
          p75.value_minor AS p75_five_year_liquidity_minor,
          crossing.probability_ppm AS probability_crossing_fi_ppm
         ${currentPlan}
         JOIN households household ON household.id=scenario.household_id
         ${forecast}
         ${quartiles}
         JOIN forecast_outputs crossing
           ON crossing.forecast_snapshot_id = snapshot.id
           AND crossing.metric_key = 'probability_crossing_fi'
         ${activeHousehold}`,
    )
    .bind(householdId);
}

export function baselinePlan(db: D1Database, householdId: string) {
  return db
    .prepare(
      `SELECT
           scenario.id AS scenario_id,
           snapshot.id AS forecast_snapshot_id,
           snapshot.version AS forecast_snapshot_version,
           plan.id AS cash_flow_plan_id,
           plan.household_burn_monthly_minor,
           plan.business_burn_monthly_minor,
           plan.fi_eligible_liquid_minor,
           plan.protected_cash_floor_minor,
           ${fiTarget} AS fi_target_minor,
           p50.horizon_date AS forecast_horizon_date,
           p25.value_minor AS p25_five_year_liquidity_minor,
           p50.value_minor AS p50_five_year_liquidity_minor,
           p75.value_minor AS p75_five_year_liquidity_minor
         ${currentPlan}
         ${forecast}
         ${quartiles}
         ${activeHousehold}`,
    )
    .bind(householdId);
}

export function inputPlan(db: D1Database, householdId: string) {
  return db
    .prepare(
      `SELECT scenario.id AS scenario_id,
                plan.id AS cash_flow_plan_id,
                snapshot.id AS forecast_snapshot_id,
                snapshot.version AS forecast_snapshot_version,
                plan.household_burn_monthly_minor,
                plan.business_burn_monthly_minor,
                plan.fi_eligible_liquid_minor,
                plan.protected_cash_floor_minor,
                ${fiTarget} AS fi_target_minor,
                plan.fi_target_minor AS prior_target, fi.target_value_integer AS goal_target,
                p50.horizon_date AS forecast_horizon_date
         ${currentPlan}
         ${forecast}
         ${activeHousehold}`,
    )
    .bind(householdId);
}

export function liabilityPlan(db: D1Database, householdId: string) {
  return db
    .prepare(
      `SELECT plan.fi_eligible_liquid_minor,
                plan.protected_cash_floor_minor,
                plan.household_burn_monthly_minor,
                plan.business_burn_monthly_minor,
                ${fiTarget} AS fi_target_minor
         ${currentPlan}
         ${activeHousehold}`,
    )
    .bind(householdId);
}

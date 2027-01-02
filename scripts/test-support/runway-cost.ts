import { expect } from "vitest";
import { measureD1 } from "./d1-cost";
import {
  readRunway,
  chooseRunway,
  getRunway,
  saveRunway,
} from "../../apps/api/src/agent-api/runway";
import {
  ENGINE,
  examplePlan,
  previewRunway,
} from "../../packages/domain/src/runway";
import { prove } from "./prove";

// Use the actual current and revised Portfolio Baselines from the Outlook
// acceptance flow. Keep this meter separate from Outlook request budgets.
export async function pinRunway(
  db: D1Database,
  owner: Parameters<typeof prove>[0],
) {
  const m = measureD1(db);
  const live = await readRunway(m.database, "hh_demo");
  expect(live.source.assets.length).toBe(120);
  expect(live.source.assets[0]!.value).toBe(100001);
  const cost = { ...m.cost };
  console.info("Runway initial", cost);
  expect(cost).toMatchObject({
    statements: 8,
    roundTrips: 1,
    rowsWritten: 0,
  });
  expect(cost.rowsRead).toBeLessThan(4500);
  for (const sql of m.queries) {
    if (!sql.includes("holding_position_ownerships")) continue;
    const plan = await db
      .prepare("EXPLAIN QUERY PLAN " + sql)
      .bind("hh_demo", "hh_demo")
      .all<{ detail: string }>();
    expect(
      plan.results
        .map((r) => r.detail)
        .filter((d) =>
          /SCAN (?:holding_|portfolio_|public_|i\b|p\b|s\b)/.test(d),
        ),
    ).toEqual([]);
  }
  const id = crypto.randomUUID(),
    snapshot = {
      source: live.source,
      revision: live.revision,
      engine: ENGINE,
      // A two-month ledger exercises both phases without repeating the
      // long-horizon benchmark in a D1 persistence and cost test.
      settings: {
        ...examplePlan(live.source),
        months: 2,
        bridge: 1,
        paths: 100,
      },
    };
  m.reset();
  expect(
    await saveRunway(m.database, "hh_demo", id, "Test", snapshot),
  ).not.toBeNull();
  console.info("Runway save", m.cost);
  expect(m.cost.rowsWritten).toBeLessThanOrEqual(4);
  expect(await getRunway(db, "other", id)).toBeNull();
  for (const op of [
    "DELETE FROM runway_scenarios",
    "UPDATE runway_scenarios SET name='Changed'",
  ])
    await expect(
      db
        .prepare(op + " WHERE id=?")
        .bind(id)
        .run(),
    ).rejects.toThrow("immutable");
  for (const [hh, choice, accepted] of [
    ["api-other", { id, expected: null }, false],
    ["hh_demo", { id, expected: null }, true],
    ["hh_demo", { id: null, expected: null }, false],
  ] as const) {
    m.reset();
    expect(await chooseRunway(m.database, hh, choice)).toBe(accepted);
    console.info("Runway preference", m.cost);
    expect(m.cost).toMatchObject({ roundTrips: 1, statements: 1 });
    expect(m.cost.rowsRead).toBeLessThanOrEqual(8);
    expect(m.cost.rowsWritten).toBeLessThanOrEqual(accepted ? 4 : 0);
  }
  const before = previewRunway(snapshot.source, snapshot.settings);

  return {
    id,
    revision: live.revision,
    async verifyRefresh() {
      const saved = await getRunway(db, "hh_demo", id);
      prove(
        owner,
        "Replay switches to the latest accepted holding",
        "The stored snapshot must survive a real baseline revision",
        saved?.snapshot.source.assets[0]?.value,
        100002,
        (n) => {
          expect(n).toBe(100001);
        },
      );
      expect(
        previewRunway(saved!.snapshot.source, saved!.snapshot.settings),
      ).toEqual(before);
      m.reset();
      const newer = await readRunway(m.database, "hh_demo");
      expect(newer.source.assets[0]?.value).toBe(100002);
      expect(newer.revision).not.toBe(live.revision);
      console.info("Runway refreshed", m.cost);
      expect(m.cost.rowsRead).toBeLessThanOrEqual(cost.rowsRead + 12);
      m.reset();
      const earlier = await readRunway(
        m.database,
        "hh_demo",
        undefined,
        live.source.baseline!,
      );
      const mark = earlier.source.assets[0]!;
      expect([mark.value, mark.excluded, mark.latestMark?.value]).toEqual([
        100001,
        "snapshot changed",
        100002,
      ]);
      expect(m.cost).toMatchObject({
        roundTrips: 1,
        statements: 8,
        rowsWritten: 0,
      });
      console.info("Runway historical", m.cost);
      expect(m.cost.rowsRead).toBeLessThan(5200);
      m.reset();
      const older = await readRunway(
        m.database,
        "hh_demo",
        undefined,
        undefined,
        newer.source.baseline!,
      );
      expect(older.baselines?.[0]?.id).toBe(live.source.baseline);
      expect(older.source.baseline).toBe(newer.source.baseline);
      expect(older.preferred?.id).toBe(id);
      console.info("Runway older page", m.cost);
      expect(m.cost).toMatchObject({
        roundTrips: 1,
        statements: 8,
        rowsWritten: 0,
      });
      expect(m.cost.rowsRead).toBeLessThanOrEqual(cost.rowsRead + 20);
      m.reset();
      const other = await readRunway(
        m.database,
        "api-other",
        undefined,
        live.source.baseline!,
      );
      expect(other.source.baseline).toBeNull();
      expect(other.source.assets).toEqual([]);
      expect(other.saved).toEqual([]);
      expect(other.preferred).toBeNull();
      expect(m.cost.rowsRead).toBeLessThan(20);
    },
  };
}

import { expect, it } from "vitest";
import { D1InvestmentConnectionsRepository } from "../packages/database/src/investment-connections";
import { createCostDatabase, measureD1 } from "./test-support/d1-cost";
import { prove } from "./test-support/prove";

it("atomically budgets webhook dispatch by connection and rolling day on D1", async ({
  task,
  onTestFinished,
}) => {
  const fixture = await createCostDatabase();
  onTestFinished(() => fixture.close());
  const meter = measureD1(fixture.database);
  const repo = new D1InvestmentConnectionsRepository(meter.database);
  const key = "b".repeat(64);
  const other = "a".repeat(64);
  const connection = await repo.upsertConnection(
    "synthetic-access-subject",
    "connector-secrets/synthetic-fidelity.enc",
    key,
    "ins_fidelity",
    "Fidelity",
  );
  await repo.upsertConnection(
    "synthetic-access-subject",
    "connector-secrets/synthetic-robinhood.enc",
    other,
    "ins_robinhood",
    "Robinhood",
  );
  await fixture.execute(
    "INSERT INTO users VALUES ('other-user','other-subject','other@example.invalid','Synthetic Other','2026-07-01'); INSERT INTO households VALUES ('other-house','other-user','Synthetic Other','USD','2026-07-01')",
  );
  const unrelated = await repo.upsertConnection(
    "other-subject",
    "connector-secrets/synthetic-other.enc",
    "e".repeat(64),
    "ins_fidelity",
    "Fidelity",
  );
  // The window starts empty despite expired history and another household's
  // recent deliveries. Both have tied dates and exercise the real link trigger.
  const history = await fixture.database.batch([
    fixture.database
      .prepare(
        `WITH RECURSIVE series(n) AS (
           VALUES(1) UNION ALL SELECT n+1 FROM series WHERE n<1200
         ), scope(connection_id,stamp,offset_id) AS (
           VALUES (?, '2026-08-13T12:00:00.000Z', 1000),
                  (?, '2026-08-14T11:59:00.000Z', 3000)
         )
         INSERT INTO plaid_webhook_deliveries
           (id,household_id,connector_account_id,signature_sha256,body_sha256,
            issued_at,received_at,status,updated_at)
         SELECT 'history-' || (n+offset_id),link.household_id,link.connector_account_id,
                printf('%064x',n+offset_id),printf('%064x',n),stamp,stamp,'processed',stamp
         FROM scope JOIN connector_investment_connection_versions link
           ON link.connection_id=scope.connection_id CROSS JOIN series`,
      )
      .bind(connection.id, unrelated.id),
    fixture.database.prepare(
      `INSERT INTO plaid_webhook_investment_connections
         (id,household_id,delivery_id,connection_id,created_at,immutable)
       SELECT 'scope-' || d.id,d.household_id,d.id,link.connection_id,d.received_at,1
       FROM plaid_webhook_deliveries d JOIN connector_investment_connection_versions link
         ON link.connector_account_id=d.connector_account_id WHERE d.id LIKE 'history-%'`,
    ),
  ]);
  expect(history[1]?.meta.changes).toBe(2400);
  // Grow real, tied-date lifecycle history for a single returned connection.
  await fixture.database
    .prepare(
      `WITH RECURSIVE versions(n) AS (
    VALUES (2) UNION ALL SELECT n+1 FROM versions WHERE n < 121
  )
  INSERT INTO investment_connection_versions
    (id,household_id,connection_id,version,institution_key,institution_label,
     lifecycle_state,credential_reference,supersedes_version_id,recorded_by_user_id,recorded_at,immutable)
  SELECT 'synthetic-lifecycle-' || n, root.household_id, root.connection_id,n,
         root.institution_key,root.institution_label,
         CASE WHEN n%2=0 THEN 'paused' ELSE 'active' END,root.credential_reference,
         CASE WHEN n=2 THEN root.id ELSE 'synthetic-lifecycle-' || (n-1) END,
         root.recorded_by_user_id,root.recorded_at,1
  FROM investment_connection_versions root CROSS JOIN versions
  WHERE root.connection_id=? AND root.version=1 ORDER BY n`,
    )
    .bind(connection.id)
    .run();
  const start = Date.parse("2026-08-14T12:00:00.000Z");
  const claim = (i: number, offset = 0, providerAccountKey = key) => {
    const receivedAt = new Date(start + offset).toISOString();
    return repo.claimPlaidWebhookDelivery({
      providerAccountKey,
      signatureSha256: i.toString(16).padStart(64, "0"),
      bodySha256: "d".repeat(64),
      issuedAt: receivedAt,
      receivedAt,
    });
  };
  meter.reset();
  const race = await Promise.all([claim(1), claim(2), claim(3), claim(4)]);
  expect(meter.cost.rowsRead).toBeLessThanOrEqual(61);
  expect(meter.cost.rowsWritten).toBeLessThanOrEqual(27);
  prove(
    { task },
    "Concurrent signed updates overrun one connection's daily admission",
    "Real D1 must reserve capacity in the same transaction that inserts each scoped delivery",
    race.map((x) => x.status).sort(),
    Array(4).fill("claimed"),
    (value) => {
      expect(value).toEqual(["claimed", "claimed", "claimed", "limited"]);
    },
  );
  expect(meter.cost.roundTrips).toBeLessThanOrEqual(9);
  const first = race.findIndex((x) => x.status === "claimed");
  const admitted = race[first]!;
  if (admitted.status !== "claimed") throw new Error("missing delivery");
  await repo.markPlaidWebhookDelivery(admitted.deliveryId, "queued");
  meter.reset();
  expect((await claim(first + 1)).status).toBe("duplicate");
  expect((await claim(5, 86_399_999)).status).toBe("limited");
  expect(meter.cost.rowsRead).toBeLessThanOrEqual(28);
  expect(meter.cost.roundTrips).toBeLessThanOrEqual(6);
  expect(meter.cost.rowsWritten).toBe(0);
  expect((await claim(6, 1, other)).status).toBe("claimed");
  meter.reset();
  const pending = await claim(7, 86_400_000);
  expect(pending.status).toBe("claimed");
  expect(meter.cost.rowsRead).toBeLessThanOrEqual(15);
  expect(meter.cost.rowsWritten).toBeLessThanOrEqual(9);
  expect(meter.cost.roundTrips).toBe(2);
  await expect(claim(7, 86_459_999)).rejects.toThrow(
    "Webhook dispatch pending",
  );
  const attempts = await Promise.allSettled([
    claim(7, 86_460_000),
    claim(7, 86_460_000),
  ]);
  expect(attempts).toEqual(
    expect.arrayContaining([
      { status: "fulfilled", value: pending },
      { status: "rejected", reason: new Error("Webhook dispatch pending.") },
    ]),
  );
  meter.reset();
  expect((await claim(8, 86_460_000, "c".repeat(64))).status).toBe("unknown");
  expect(meter.cost.rowsRead).toBeLessThanOrEqual(2);
  expect(meter.cost.roundTrips).toBe(1);
  expect(meter.cost.rowsWritten).toBe(0);
});

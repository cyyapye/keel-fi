import { z } from "zod";
import {
  HISTORY_INTERVALS,
  historyStart,
  wealthHistory,
  type WealthRange,
} from "@keel/domain/wealth-history";
import { debtRow } from "./agent-api/contract";
import { DEBT_WINDOW, trackedWealth } from "./agent-api/outlook";
import { debtStatement } from "./agent-api/read";

const sample = z.object({
  cutoff: z.iso.datetime(),
  recordedAt: z.iso.datetime(),
  ambiguous: z.union([z.literal(0), z.literal(1)]),
  liquidMinor: z.int().nonnegative(),
  privatePaperMinor: z.int().nonnegative(),
  unknownPositions: z.int().nonnegative(),
  unknownCashAccounts: z.int().nonnegative(),
  potentialDuplicates: z.int().nonnegative(),
});

// One indexed predecessor and tie check per fixed time slot. Neither lookup
// traverses the intervening history or joins individual baseline items.
const samplesSql = `
  SELECT tick.value cutoff,b.created_at recordedAt,
    EXISTS (SELECT 1 FROM portfolio_baselines other
      WHERE other.household_id=b.household_id AND other.created_at=b.created_at
        AND other.rowid<b.rowid) ambiguous,
    b.fi_eligible_liquid_minor liquidMinor, b.private_paper_value_minor privatePaperMinor,
    b.unknown_value_count unknownPositions, b.unknown_cash_account_count unknownCashAccounts,
    b.potential_duplicate_count potentialDuplicates
  FROM json_each(?) tick CROSS JOIN portfolio_baselines b
  WHERE b.rowid=(SELECT rowid FROM portfolio_baselines latest
    WHERE latest.household_id=? AND latest.created_at<=tick.value
    ORDER BY latest.created_at DESC,latest.rowid DESC LIMIT 1)
  ORDER BY tick.key`;

const ownerSql = `
    SELECT h.id household,h.base_currency currency,
      (SELECT b.created_at FROM portfolio_baselines b WHERE b.household_id=h.id
       AND b.created_at<=? ORDER BY b.created_at,b.rowid LIMIT 1) first
    FROM users u JOIN households h ON h.owner_user_id=u.id`;

export async function readWealthHistory(
  db: D1Database,
  subject: string | { householdId: string },
  range: WealthRange,
  now: Date,
) {
  const through = now.toISOString();
  const owner = z
    .object({
      household: z.string(),
      currency: z.literal("USD"),
      first: z.iso.datetime().nullable(),
    })
    .parse(
      await (
        typeof subject === "string"
          ? db
              .prepare(
                ownerSql +
                  " WHERE u.access_subject=? ORDER BY h.created_at LIMIT 1",
              )
              .bind(through, subject)
          : db
              .prepare(ownerSql + " WHERE h.id=?")
              .bind(through, subject.householdId)
      ).first(),
    );
  if (!owner.first)
    return wealthHistory.parse({ range, through, start: null, points: [] });
  const start = historyStart(range, now, new Date(owner.first));
  const span = now.valueOf() - start.valueOf();
  const ticks = Array.from({ length: HISTORY_INTERVALS + 1 }, (_, i) =>
    new Date(
      start.valueOf() + Math.floor((span * i) / HISTORY_INTERVALS),
    ).toISOString(),
  );
  const [assets, decisions] = await db.batch([
    db.prepare(samplesSql).bind(JSON.stringify(ticks), owner.household),
    debtStatement(db, owner.household),
  ]);
  const samples = z.array(sample).parse(assets!.results);
  const rows = z
    .array(debtRow.extend({ decidedAt: z.iso.datetime() }))
    .parse(decisions!.results);
  const exceeded = rows.length > DEBT_WINDOW;
  // Replay accepted balances in decision order, including updates between
  // asset snapshots. Never apply a later balance to earlier portfolio values.
  const changes = exceeded
    ? []
    : rows
        .filter((row) => row.decision === "accepted")
        .sort((a, b) =>
          a.decidedAt === b.decidedAt
            ? a.id < b.id
              ? -1
              : 1
            : a.decidedAt < b.decidedAt
              ? -1
              : 1,
        );
  const debts = new Map<string, (typeof changes)[number]>();
  let next = 0;
  const points: z.infer<typeof wealthHistory>["points"] = [];
  for (const row of samples) {
    while (next < changes.length && changes[next]!.decidedAt <= row.cutoff) {
      const change = changes[next++]!;
      debts.set(change.key, change);
    }
    const debtDate = changes[next - 1]?.decidedAt;
    const recordedAt =
      debtDate && debtDate > row.recordedAt ? debtDate : row.recordedAt;
    if (points.at(-1)?.recordedAt === recordedAt) continue;
    const { net, reasons } = trackedWealth(
      row.ambiguous ? null : row,
      Boolean(row.ambiguous),
      [...debts.values()],
      exceeded,
    );
    points.push({
      recordedAt,
      assetsRecordedAt: row.recordedAt,
      assetsMinor:
        row.ambiguous || row.potentialDuplicates
          ? null
          : Number(BigInt(row.liquidMinor) + BigInt(row.privatePaperMinor)),
      netMinor: net,
      reasons,
    });
  }
  return wealthHistory.parse({
    range,
    through,
    start: start.toISOString(),
    points,
  });
}

import {
  personalInstrument,
  personalDailyInstrumentPrefix,
  recordPersonalDailyCloses,
  recordObservedDailyClose,
  latestPersonalDailyCloses,
} from "../packages/database/src/personal-daily-closes";
import { expect, it } from "vitest";
import { createCostFixtureDatabase } from "./test-support/cost-database";
import { measureD1 } from "./test-support/d1-cost";
import { COST_SUBJECT } from "./test-support/cost-fixtures";
import {
  PurchaseLotSchema,
  PurchaseReceiptSchema,
  valuationSharesKey,
} from "../packages/domain/src/position-purchases";
import {
  decideMarketSource,
  listMarketReviews,
  marketReviewDetail,
  recordOfficialClose,
} from "../packages/database/src/market-close";
import { firstCedarClose } from "./seed-closing-price";

it("bounds the close review projection for 120 exposures across same-session revisions and an empty household", async () => {
  const fixture = await createCostFixtureDatabase();
  try {
    const db = fixture.database;
    await fixture.setup({
      operation: "holdings",
      fixedTime: "2026-09-15T12:00:00.000Z",
    });
    await fixture.setup({ operation: "watch-targets" });
    const q = firstCedarClose;
    const lot = PurchaseLotSchema.parse({
      id: "allocation",
      purchasedOn: "2025-01-01",
      shareClass: "Class A",
      priceMicros: null,
      referencePriceMicros: null,
      grossCashMinor: null,
      netCapitalMinor: null,
      feePpm: null,
      feeBasis: null,
      feeLabel: null,
      remainingSharesMicros: 100_000_000,
      sharesAsOf: "2026-01-01",
      sourceLabel: "Synthetic allocation",
      sourceUrl: null,
      mark: null,
      quantityDetails: {
        status: "confirmed",
        derivation: "Synthetic allocation",
        evidence: "Synthetic shares",
        shareBasis: q.shareBasis,
      },
    });
    await db
      .prepare(
        `INSERT INTO holding_purchase_reviews(id,household_id,position_id,snapshot_id,prior_id,receipt_json,reviewer_user_id,accepted_at)
 SELECT 'close-test-'||p.id,p.household_id,p.id,a.snapshot_id,NULL,json_object('id','close-test-'||p.id,'positionId',p.id,'snapshotId',a.snapshot_id,'currency','USD','details',json(?),'acceptedAt',?), 'usr_demo',?
 FROM holding_positions p JOIN holding_import_application_heads a ON a.position_id=p.id WHERE p.household_id='hh_demo'`,
      )
      .bind(
        JSON.stringify({ coversPosition: true, lots: [lot] }),
        q.observedAt,
        q.observedAt,
      )
      .run();
    await db
      .prepare(
        `INSERT INTO exposure_market_listings SELECT id,?,'CDR','Demo Exchange','Class A',?,?,?,'USD' FROM canonical_exposures WHERE id LIKE 'cost-exposure-%'`,
      )
      .bind(q.instrumentId, q.shareBasis.key, q.date, q.sourceUrl)
      .run();
    const measured = measureD1(db);
    for (const count of [1, 5, 15]) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO exposure_market_closes SELECT l.exposure_id||'-'||r.value,l.exposure_id,?,r.value,50000000,1,?,? FROM exposure_market_listings l CROSS JOIN json_each(?) r`,
        )
        .bind(
          q.date,
          q.sourceUrl,
          q.observedAt,
          JSON.stringify(Array.from({ length: count }, (_, i) => i + 1)),
        )
        .run();
      measured.reset();
      expect(
        await listMarketReviews(measured.database, COST_SUBJECT),
      ).toHaveLength(120);
      expect(measured.cost.roundTrips).toBe(1);
      expect(measured.cost.rowsRead).toBeLessThan(7500);
      expect(measured.cost.rowsWritten).toBe(0);
    }
    const sql = [...measured.queries][0]!;
    const plan = await db
      .prepare("EXPLAIN QUERY PLAN " + sql)
      .bind(COST_SUBJECT)
      .all<{ detail: string }>();
    expect(
      plan.results.filter((n) =>
        /SCAN (f|first|q|other|review)\b/.test(n.detail),
      ),
    ).toEqual([]);
    measured.reset();
    expect(
      await listMarketReviews(measured.database, "unrelated-subject"),
    ).toEqual([]);
    expect(measured.cost.rowsRead).toBeLessThan(15);
    measured.reset();
    await recordOfficialClose(measured.database, {
      ...q,
      revision: 16,
      exposureId: "cost-exposure-0",
    });
    expect(measured.cost.roundTrips).toBe(2);
    expect(measured.cost.rowsRead).toBeLessThan(40);
    expect(measured.cost.rowsWritten).toBeLessThan(20);
    const revised = (await marketReviewDetail(
      db,
      COST_SUBJECT,
      "cost-exposure-0",
    ))!;
    const approval = {
      choice: "follow" as const,
      token: revised.token,
      requestId: crypto.randomUUID(),
    };
    // D1 counts writes from the member and read-state triggers in changes.
    expect(
      await decideMarketSource(db, COST_SUBJECT, revised.exposureId, approval),
    ).toBe(true);
    expect(
      await decideMarketSource(db, COST_SUBJECT, revised.exposureId, approval),
    ).toBe(true);
    const saved = (await listMarketReviews(db, COST_SUBJECT)).find(
      (review) => review.exposureId === revised.exposureId,
    )!;
    expect([
      saved.version,
      saved.choice,
      saved.positions.every((p) => p.enrolled),
    ]).toEqual([1, "follow", true]);

    // Active policy lookups must stay bounded even when every issuer has a reviewed proxy.
    const { receipt_json } = (await db
      .prepare("SELECT receipt_json FROM exposure_market_candidates LIMIT 1")
      .first<{ receipt_json: string }>())!;
    const sharesKey = valuationSharesKey(
      PurchaseReceiptSchema.parse(JSON.parse(receipt_json)).details,
    );
    await db
      .prepare(
        `INSERT INTO exposure_market_decisions(id, exposure_id, version, quote_id, user_id, choice, input_token, scope_json, decided_at)
      SELECT 'cost-proxy-'||c.exposure_id,c.exposure_id,2,h.quote_id,'usr_demo','follow','cost-proxy',
             json_group_array(json_object('id',c.position_id,'mappingId',c.mapping_id,'receiptId',c.receipt_id,'snapshotId',c.snapshot_id,'proxyBasis',json(?))),?
      FROM exposure_market_candidates c JOIN exposure_market_heads h ON h.exposure_id=c.exposure_id
      WHERE c.household_id='hh_demo' GROUP BY c.exposure_id`,
      )
      .bind(
        JSON.stringify({ method: "indicative_shares", sharesKey }),
        q.observedAt,
      )
      .run();
    measured.reset();
    const enrolled = await listMarketReviews(measured.database, COST_SUBJECT);
    expect(enrolled).toHaveLength(120);
    expect(
      enrolled.every((r) =>
        r.positions.every(
          (p) => p.enrolled && p.proxyBasis?.method === "indicative_shares",
        ),
      ),
    ).toBe(true);
    expect(measured.cost.roundTrips).toBe(1);
    expect(measured.cost.rowsRead).toBeLessThan(10000);
    expect(measured.cost.rowsWritten).toBe(0);

    // Two real tenant scopes grow independent same-session histories. Official listings
    // in the first household also exercise the personal-feed boundary.
    await db.batch([
      db
        .prepare(
          "INSERT INTO users VALUES ('quote-owner','other-quotes','quotes@example.test','Other owner',?)",
        )
        .bind(q.observedAt),
      db
        .prepare(
          "INSERT INTO households VALUES ('quote-household','quote-owner','Other household','USD',?)",
        )
        .bind(q.observedAt),
      db
        .prepare(
          `INSERT INTO canonical_exposures(id,household_id,exposure_kind,canonical_name,resolution_method,evidence_sha256,created_by_user_id,created_at,immutable)
        SELECT 'daily-'||id,household_id,'unresolved',canonical_name||' daily','unresolved',evidence_sha256,'usr_demo',?,1 FROM canonical_exposures WHERE id LIKE 'cost-exposure-%'
        UNION ALL SELECT 'daily-other','quote-household','unresolved','Other issuer','unresolved',lower(hex(randomblob(32))),'quote-owner',?,1`,
        )
        .bind(q.observedAt, q.observedAt),
      db
        .prepare(
          `INSERT INTO exposure_market_listings
        SELECT id,?||id,'CDR','Demo Exchange','Common','common',?,'https://example.test/listing','USD' FROM canonical_exposures WHERE id LIKE 'daily-%'`,
        )
        .bind(personalDailyInstrumentPrefix, q.date),
    ]);
    expect(await latestPersonalDailyCloses(db, "other-quotes")).toEqual([]);
    for (const count of [2, 24]) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO exposure_market_observations(exposure_id,session_date,observed_at,price_micros)
        SELECT l.exposure_id,'2026-11-20',strftime('%Y-%m-%dT%H:%M:%fZ','2026-11-21', '+'||r.value||' minutes'),50000000+r.value
        FROM exposure_market_listings l CROSS JOIN json_each(?) r WHERE l.exposure_id LIKE 'daily-%'`,
        )
        .bind(JSON.stringify(Array.from({ length: count }, (_, i) => i + 1)))
        .run();
      measured.reset();
      const observed = await latestPersonalDailyCloses(
        measured.database,
        COST_SUBJECT,
      );
      expect(observed).toHaveLength(120);
      expect(
        observed.every(
          (row) =>
            row.exposureId !== "daily-other" &&
            row.priceMicros === 50000000 + count &&
            row.verification === "pending",
        ),
      ).toBe(true);
      expect(measured.cost.roundTrips).toBe(1);
      expect(measured.cost.rowsRead).toBeLessThan(1600);
      expect(measured.cost.rowsWritten).toBe(0);
      const [projection] = measured.byQuery.keys();
      const plan = await db
        .prepare("EXPLAIN QUERY PLAN " + projection)
        .bind(COST_SUBJECT, personalDailyInstrumentPrefix + "*")
        .all<{ detail: string }>();
      expect(
        plan.results.filter((r) =>
          /SCAN (?:o|latest)\b|USE TEMP B-TREE/u.test(r.detail),
        ),
      ).toEqual([]);
      measured.reset();
      expect(
        await latestPersonalDailyCloses(measured.database, "other-quotes"),
      ).toMatchObject([
        { exposureId: "daily-other", priceMicros: 50000000 + count },
      ]);
      expect(measured.cost.rowsRead).toBeLessThan(15);
      measured.reset();
      expect(
        await latestPersonalDailyCloses(
          measured.database,
          "other-quotes",
          "daily-cost-exposure-0",
        ),
      ).toEqual([]);
      expect(measured.cost.rowsRead).toBeLessThan(15);
    }

    // Personal daily observations must stay isolated from official-close enrollment.
    const listing = {
      company: "Test company",
      issuerId: "0000000001",
      ticker: "CDR",
      venue: "Nasdaq" as const,
      shareClass: "Class A",
      firstSession: "2025-01-01",
      identitySourceUrl: "https://example.test/filing",
    };
    const instrument = personalInstrument(listing);
    const exposure = "personal-price-test";
    await db
      .prepare(
        `INSERT INTO canonical_exposures(id,household_id,exposure_kind,canonical_name,resolution_method,evidence_sha256,created_by_user_id,created_at,immutable)
      SELECT ?,'hh_demo','unresolved','Test company','unresolved',lower(hex(randomblob(32))),'usr_demo',?,1`,
      )
      .bind(exposure, q.observedAt)
      .run();
    await db
      .prepare("INSERT INTO exposure_market_listings VALUES(?,?,?,?,?,?,?,?,?)")
      .bind(
        exposure,
        instrument,
        listing.ticker,
        listing.venue,
        listing.shareClass,
        instrument,
        listing.firstSession,
        listing.identitySourceUrl,
        "USD",
      )
      .run();
    const days = Array.from({ length: 100 }, (_, i) => ({
      date: new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10),
      priceMicros: 45_000_000 + i,
    }));
    const importPrices = (prices: typeof days, at: string, id = exposure) =>
      recordPersonalDailyCloses(measured.database, id, listing, prices, at);
    await expect(
      importPrices(days, "2025-06-01T13:00:00Z", revised.exposureId),
    ).rejects.toThrow("matching confirmed listing");
    await expect(
      recordOfficialClose(db, {
        ...q,
        exposureId: exposure,
        instrumentId: instrument,
      }),
    ).rejects.toThrow();
    await expect(
      recordOfficialClose(db, {
        ...q,
        exposureId: revised.exposureId,
        sourceUrl:
          "https://api.massive.com/v1/open-close/CDR/2025-01-02?adjusted=false",
      }),
    ).rejects.toThrow("cannot supply an official close");
    for (const repeat of [false, true]) {
      measured.reset();
      expect(await importPrices(days, "2025-05-01T13:00:00Z")).toBe(!repeat);
      expect(measured.cost.roundTrips).toBe(2);
      expect(measured.cost.rowsRead).toBeLessThan(2500);
      expect(measured.cost.rowsWritten).toBeLessThan(1200);
      if (repeat) expect(measured.cost.rowsWritten).toBe(0);
    }
    const last = days.at(-1)!;
    const corrected = [{ ...last, priceMicros: 51_000_000 }];
    const at = "2025-05-03T13:00:00.000Z";
    for (const repeat of [false, true]) {
      measured.reset();
      await recordObservedDailyClose(
        measured.database,
        exposure,
        listing,
        instrument,
        corrected[0]!,
        at,
      );
      expect(measured.cost.roundTrips).toBe(1);
      expect(measured.cost.rowsRead).toBeLessThan(8);
      expect(measured.cost.rowsWritten).toBe(repeat ? 0 : 1);
    }
    expect(
      await latestPersonalDailyCloses(db, COST_SUBJECT, exposure),
    ).toMatchObject([{ date: last.date, priceMicros: 51_000_000 }]);
    await expect(
      db
        .prepare(
          "UPDATE exposure_market_observations SET price_micros=1 WHERE exposure_id=?",
        )
        .bind(exposure)
        .run(),
    ).rejects.toThrow(/Immutable/);
    await expect(
      db
        .prepare("DELETE FROM exposure_market_observations WHERE exposure_id=?")
        .bind(exposure)
        .run(),
    ).rejects.toThrow(/Immutable/);
    expect(await importPrices(corrected, "2025-05-03T13:00:00Z")).toBe(true);
    expect(await importPrices([last], "2025-05-02T13:00:00Z")).toBe(false);
    expect(
      await db
        .prepare(
          "SELECT price_micros FROM exposure_market_closes WHERE exposure_id=? AND session_date=? ORDER BY revision",
        )
        .bind(exposure, last.date)
        .all()
        .then((r) => r.results.map((d) => d.price_micros)),
    ).toEqual([last.priceMicros, corrected[0]!.priceMicros]);
  } finally {
    await fixture.close();
  }
}, 120_000);

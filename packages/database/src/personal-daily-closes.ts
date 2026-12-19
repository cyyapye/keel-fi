import { z } from "zod";
import {
  alphaVantageDailyUrl,
  massiveDailyUrl,
  massiveBarsUrl,
  CapturedPriceSchema,
  dailyCloseProvider,
  DailyPriceSchema,
  ObservedDailyCloseSchema,
  completedPriceDate,
  type PersonalListing,
  type DailyPrice,
} from "@keel/domain/market-close";

// Preserve the original enrollment identifier across price-provider changes.
// Official-close enrollment and personal daily-close enrollment never share a listing.
export const personalDailyInstrumentPrefix = "personal-daily:alpha-vantage:";
export function personalInstrument(listing: PersonalListing) {
  return (
    personalDailyInstrumentPrefix +
    [listing.issuerId, listing.venue, listing.ticker, listing.shareClass].join(
      "/",
    )
  );
}

export async function recordPersonalDailyCloses(
  db: D1Database,
  exposureId: string,
  listing: PersonalListing,
  prices: readonly DailyPrice[],
  observedAt: string,
  basisKey = personalInstrument(listing),
  onlyIfEmpty = false,
  provider: "Alpha Vantage" | "Massive" = "Alpha Vantage",
) {
  const rows = CapturedPriceSchema.array().min(1).max(100).parse(prices);
  const history = rows.map((row) => ({
    ...row,
    source:
      provider === "Massive"
        ? row.massiveBar
          ? massiveBarsUrl(listing.ticker, row.date)
          : massiveDailyUrl(listing.ticker, row.date)
        : alphaVantageDailyUrl(listing.ticker),
  }));
  const instrument = personalInstrument(listing);
  const timestamp = new Date(z.iso.datetime().parse(observedAt)).toISOString();
  const completed = completedPriceDate(new Date(timestamp), provider);
  if (
    Date.parse(timestamp) > Date.now() ||
    rows.some((r) => !completed(r.date)) ||
    new Set(rows.map((r) => r.date)).size !== rows.length
  )
    throw new Error("Expected unique completed daily prices.");
  const match = await db
    .prepare(
      "SELECT first_session FROM exposure_market_listings WHERE exposure_id=? AND instrument_id=? AND ticker=? AND venue=? AND currency='USD' AND share_class=? AND basis_key=? AND first_session=? AND identity_source_url=?",
    )
    .bind(
      exposureId,
      instrument,
      listing.ticker,
      listing.venue,
      listing.shareClass,
      basisKey,
      listing.firstSession,
      listing.identitySourceUrl,
    )
    .first();
  if (!match)
    throw new Error("Daily prices require the matching confirmed listing.");
  // Materialize the last revision per supplied session before appending any corrections.
  const result = await db
    .prepare(
      `WITH history AS MATERIALIZED (
    SELECT json_extract(value,'$.date') AS day,json_extract(value,'$.priceMicros') AS price,json_extract(value,'$.source') AS source,coalesce(json_extract(value,'$.massiveBar'),0) AS historical_bar
    FROM json_each(?) WHERE json_extract(value,'$.date')>=?
  ), compared AS MATERIALIZED (
    SELECT h.*,q.price_micros previous,q.source_url prior_source,q.observed_at last_seen,coalesce(q.revision,0)+1 revision FROM history h
    LEFT JOIN exposure_market_closes q ON q.exposure_id=? AND q.session_date=h.day AND q.revision=(
      SELECT max(p.revision) FROM exposure_market_closes p WHERE p.exposure_id=? AND p.session_date=h.day)
  )
  INSERT INTO exposure_market_closes(id,exposure_id,session_date,revision,price_micros,units_per_original,source_url,observed_at)
  SELECT json_array(?,day,revision),?,day,revision,price,1,source,? FROM compared WHERE (previous IS NULL OR ((previous<>price OR (historical_bar=0 AND source<>prior_source)) AND last_seen<?))
    ${onlyIfEmpty ? "AND NOT EXISTS (SELECT 1 FROM exposure_market_heads WHERE exposure_id=?)" : ""} ORDER BY day`,
    )
    .bind(
      JSON.stringify(history),
      listing.firstSession,
      exposureId,
      exposureId,
      exposureId,
      exposureId,
      timestamp,
      timestamp,
      ...(onlyIfEmpty ? [exposureId] : []),
    )
    .run();
  return result.meta.changes > 0;
}

// The immutable listing supplies currency and share class. Each quote retains its source.
// Only the newest completed session in a capture needs a display observation.
export async function recordObservedDailyClose(
  db: D1Database,
  exposureId: string,
  listing: PersonalListing,
  basisKey: string,
  observation: DailyPrice,
  observedAt: string,
  provider: "Alpha Vantage" | "Massive" = "Alpha Vantage",
) {
  const { date, priceMicros } = DailyPriceSchema.parse(observation);
  const timestamp = new Date(z.iso.datetime().parse(observedAt)).toISOString();
  if (
    Date.parse(timestamp) > Date.now() ||
    !completedPriceDate(new Date(timestamp), provider)(date)
  )
    throw new Error("Expected a completed price observation.");
  await db
    .prepare(
      `INSERT INTO exposure_market_observations(exposure_id,session_date,observed_at,price_micros,source_url)
    SELECT l.exposure_id,?,?,?,? FROM exposure_market_listings l
    WHERE l.exposure_id=? AND l.instrument_id=? AND l.first_session=? AND l.first_session<=?
      AND l.basis_key=? AND l.identity_source_url=? AND l.currency='USD'
    ON CONFLICT DO NOTHING`,
    )
    .bind(
      date,
      timestamp,
      priceMicros,
      provider === "Massive"
        ? massiveDailyUrl(listing.ticker, date)
        : alphaVantageDailyUrl(listing.ticker),
      exposureId,
      personalInstrument(listing),
      listing.firstSession,
      date,
      basisKey,
      listing.identitySourceUrl,
    )
    .run();
}

// Read the newest usable evidence for display independently of any enrollment.
export async function latestPersonalDailyCloses(
  db: D1Database,
  subject: string,
  exposure?: string,
) {
  const sql = `WITH quotes AS (
    SELECT e.id exposureId,l.ticker,o.session_date rawDay,o.price_micros rawPrice,o.source_url rawSource,q.source_url verifiedSource,
      h.session_date verifiedDay,q.price_micros verifiedPrice,
      o.session_date IS NOT NULL AND (h.session_date IS NULL OR o.session_date>h.session_date OR
        (o.session_date=h.session_date AND (o.price_micros<>q.price_micros OR o.source_url<>q.source_url) AND o.observed_at>=q.observed_at)) AS pending
    FROM users u JOIN households hh ON hh.owner_user_id=u.id
    JOIN canonical_exposures e ON e.household_id=hh.id
    CROSS JOIN exposure_market_listings l ON l.exposure_id=e.id
    LEFT JOIN exposure_market_observations o ON o.exposure_id=l.exposure_id AND (o.session_date,o.observed_at)=(
      SELECT latest.session_date,latest.observed_at FROM exposure_market_observations latest
      WHERE latest.exposure_id=l.exposure_id ORDER BY latest.session_date DESC,latest.observed_at DESC LIMIT 1)
    LEFT JOIN exposure_market_heads h ON h.exposure_id=l.exposure_id LEFT JOIN exposure_market_closes q ON q.id=h.quote_id
    WHERE u.access_subject=? AND l.instrument_id GLOB ?
    ${exposure === undefined ? "" : "AND e.id=?"}
  ) SELECT exposureId,ticker,CASE WHEN pending THEN rawDay ELSE verifiedDay END date,
    CASE WHEN pending THEN rawSource ELSE verifiedSource END sourceUrl,
    CASE WHEN pending THEN rawPrice ELSE verifiedPrice END priceMicros,
    CASE WHEN pending THEN 'pending' ELSE 'verified' END verification
    FROM quotes WHERE rawDay IS NOT NULL OR verifiedDay IS NOT NULL`;
  const query = db
    .prepare(sql)
    .bind(
      subject,
      personalDailyInstrumentPrefix + "*",
      ...(exposure === undefined ? [] : [exposure]),
    );
  const { results } = await query.all<{
    ticker: string;
    date: string;
    sourceUrl: string | null;
  }>();
  return ObservedDailyCloseSchema.array().parse(
    results.map((row) => {
      // A null URL is a pre-migration Alpha Vantage observation. A different
      // recorded URL must match a supported source before it is displayed.
      const provider = dailyCloseProvider({
        ...row,
        sourceUrl: row.sourceUrl ?? alphaVantageDailyUrl(row.ticker),
      });
      if (!provider)
        throw new Error("Unrecognized personal daily close source.");
      return { ...row, provider };
    }),
  );
}

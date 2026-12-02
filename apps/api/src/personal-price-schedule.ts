import { PLAID_INVESTMENTS_DAILY_SYNC_CRON } from "@keel/connectors";
import {
  DailyPriceFailure,
  fetchDailyPrices,
} from "@keel/connectors/alpha-vantage-daily";
import { PreviewPersonalFeedSchema } from "@keel/domain/market-close";
import {
  personalInstrument,
  recordPersonalDailyCloses,
} from "@keel/database/personal-daily-closes";
import type { Env } from "./types";
import { z } from "zod";

const windowKey = "personal-market/daily-window";
export const PersonalPriceRefreshMessage = z
  .object({
    type: z.literal("personal_daily_price_refresh"),
    messageId: z.uuid(),
    requestedAt: z.iso.datetime(),
    gitSha: z.string().regex(/^[a-f0-9]{40}$/u),
  })
  .strict();

export async function refreshPreviewDailyPrices(
  controller: Pick<ScheduledController, "cron" | "scheduledTime">,
  env: Env,
) {
  if (controller.cron !== PLAID_INVESTMENTS_DAILY_SYNC_CRON) return;
  await runPreviewDailyPrices(env, controller.scheduledTime);
}

export async function runPreviewDailyPrices(env: Env, requestedTime: number) {
  if (
    env.ENVIRONMENT !== "preview" ||
    env.PERSONAL_DAILY_PRICES_ENABLED !== "true" ||
    !env.ALPHA_VANTAGE_PERSONAL_FEED
  )
    return;
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  if (
    new Date(requestedTime).toISOString().slice(0, 10) !== day ||
    requestedTime > now.getTime()
  )
    return;
  let stage = "configuration";
  let admittedEtag: string | undefined;
  let status: "unavailable" | "updated" | "current" = "unavailable";
  let providerFailure:
    | { operation: string; reason: string; httpStatus?: number | undefined }
    | undefined;
  try {
    const { listing, apiKey, householdId, exposureId, basisKey } =
      PreviewPersonalFeedSchema.parse(
        JSON.parse(env.ALPHA_VANTAGE_PERSONAL_FEED),
      );
    // One rolling, strongly consistent slot for the single configured personal exposure.
    // A lost response spends the slot. Concurrent or redelivered ticks cannot retry the feed.
    stage = "admission";
    const prior = await env.DOCUMENTS.head(windowKey);
    if (
      prior &&
      (!prior.customMetadata?.day || prior.customMetadata.day >= day)
    )
      return;
    const admitted = await env.DOCUMENTS.put(windowKey, day, {
      onlyIf: prior ? { etagMatches: prior.etag } : { etagDoesNotMatch: "*" },
      customMetadata: { day },
    });
    if (!admitted) return;
    admittedEtag = admitted.etag;
    stage = "target_lookup";
    const instrument = personalInstrument(listing);
    const current = await env.DB.prepare(
      `SELECT l.exposure_id AS registered,h.session_date AS latest
       FROM canonical_exposures e LEFT JOIN exposure_market_listings l ON l.exposure_id=e.id
       LEFT JOIN exposure_market_heads h ON h.exposure_id=e.id
       WHERE e.id=? AND e.household_id=? AND e.canonical_name=? AND e.exposure_kind='private_company'
       AND (l.exposure_id IS NULL OR (l.instrument_id=? AND l.basis_key=? AND l.first_session=?
         AND l.ticker=? AND l.venue=? AND l.share_class=? AND l.identity_source_url=? AND l.currency='USD'))`,
    )
      .bind(
        exposureId,
        householdId,
        listing.company,
        instrument,
        basisKey,
        listing.firstSession,
        listing.ticker,
        listing.venue,
        listing.shareClass,
        listing.identitySourceUrl,
      )
      .first<{ registered: string | null; latest: string | null }>();
    if (!current) {
      stage = "target_mismatch";
      throw new Error("Unconfirmed exposure");
    }
    stage = "provider_history";
    const prices = await fetchDailyPrices(
      listing.ticker,
      apiKey,
      now,
      listing.firstSession,
      "preview",
    );
    if (
      !current.latest &&
      !prices.some((price) => price.date === listing.firstSession)
    ) {
      stage = "first_session_missing";
      throw new Error("First session unavailable");
    }
    if (!current.registered) {
      stage = "listing_registration";
      await env.DB.prepare(
        `INSERT INTO exposure_market_listings SELECT id,?,?,?,?,?,?,?,'USD' FROM canonical_exposures WHERE id=? AND household_id=? AND canonical_name=? AND exposure_kind='private_company' ON CONFLICT(exposure_id) DO NOTHING`,
      )
        .bind(
          instrument,
          listing.ticker,
          listing.venue,
          listing.shareClass,
          basisKey,
          listing.firstSession,
          listing.identitySourceUrl,
          exposureId,
          householdId,
          listing.company,
        )
        .run();
    }
    stage = "record_closes";
    const changed = await recordPersonalDailyCloses(
      env.DB,
      exposureId,
      listing,
      prices,
      now.toISOString(),
      basisKey,
    );
    stage = "complete";
    status = changed ? "updated" : "current";
  } catch (error) {
    if (error instanceof DailyPriceFailure) {
      providerFailure = {
        operation: error.operation,
        reason: error.reason,
        httpStatus: error.httpStatus,
      };
    }
  }
  // Only fixed stage codes and a numeric HTTP status leave the connector.
  const receipt = JSON.stringify({
    event: "personal_daily_prices",
    day,
    stage,
    status,
    ...providerFailure,
  });
  if (status === "unavailable") console.error(receipt);
  else console.info(receipt);
  if (admittedEtag) {
    await env.DOCUMENTS.put(windowKey, receipt, {
      onlyIf: { etagMatches: admittedEtag },
      customMetadata: { day },
    });
  }
}

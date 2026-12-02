import type { z } from "zod";
import {
  type PersonalPriceMessage,
  priceWindowKey,
  personalPriceTargetKey,
  PriceDeploymentSha,
  PreviewPersonalFeedSchema,
} from "@keel/domain/market-close";
import {
  personalInstrument,
  recordPersonalDailyCloses,
} from "@keel/database/personal-daily-closes";
import type { Env } from "./types";

type Message = z.infer<typeof PersonalPriceMessage>;

export async function handlePersonalPriceMessage(env: Env, message: Message) {
  if (
    env.ENVIRONMENT !== "preview" ||
    env.PERSONAL_DAILY_PRICES_ENABLED !== "true" ||
    !env.ALPHA_VANTAGE_PERSONAL_FEED ||
    !PriceDeploymentSha.safeParse(env.DEPLOYED_GIT_SHA).success
  )
    return;
  const requested = Date.parse(message.requestedAt);
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  if (requested > now.getTime() || message.requestedAt.slice(0, 10) !== day)
    return;
  const config = PreviewPersonalFeedSchema.parse(
    JSON.parse(env.ALPHA_VANTAGE_PERSONAL_FEED),
  );
  const { listing, exposureId, householdId, basisKey } = config;
  const instrument = personalInstrument(listing);
  if (
    message.instrument !== instrument ||
    message.targetKey !== (await personalPriceTargetKey(config))
  )
    return;

  const key = priceWindowKey(message.mode);
  const prior = await env.DOCUMENTS.head(key);
  const { messageId, targetKey } = message;
  const gitSha =
    message.type === "personal_daily_price_claim"
      ? env.DEPLOYED_GIT_SHA!
      : message.gitSha;
  const metadata = prior?.customMetadata;
  const receipt = (status: string, stage: string, extra?: object) =>
    JSON.stringify({
      event: "personal_daily_prices",
      gitSha,
      day,
      messageId,
      status,
      stage,
      ...extra,
    });
  const write = (body: string, state: string) =>
    env.DOCUMENTS.put(key, body, {
      onlyIf: prior ? { etagMatches: prior.etag } : { etagDoesNotMatch: "*" },
      customMetadata: { day, messageId, state, targetKey, gitSha },
    });

  if (message.type === "personal_daily_price_claim") {
    // A lost acknowledgement spends this window. Redelivery never reopens it.
    if (prior && (!metadata?.day || metadata.day >= day)) return;
  } else if (
    !prior ||
    metadata?.day !== day ||
    metadata.messageId !== messageId ||
    metadata.targetKey !== targetKey ||
    metadata.gitSha !== gitSha ||
    metadata.state !== "ready"
  )
    return;

  if (message.type === "personal_daily_price_failure") {
    await write(
      receipt("unavailable", "provider_history", {
        operation: message.operation,
        reason: message.reason,
        httpStatus: message.httpStatus,
      }),
      "complete",
    );
    return;
  }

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
    await write(receipt("unavailable", "target_mismatch"), "complete");
    return;
  }
  if (message.mode === "replay" && current.latest) {
    await write(receipt("current", "complete"), "complete");
    return;
  }
  if (message.type === "personal_daily_price_claim") {
    await write(receipt("ready", "admission"), "ready");
    return;
  }
  const { capture } = message;
  if (
    capture.instrument !== instrument ||
    Date.parse(capture.observedAt) > now.getTime() ||
    (message.mode === "collect" &&
      Date.parse(capture.observedAt) < requested) ||
    (!current.latest &&
      !capture.prices.some((price) => price.date === listing.firstSession))
  ) {
    await write(receipt("unavailable", "capture_validation"), "complete");
    return;
  }
  if (!current.registered) {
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
  const changed = await recordPersonalDailyCloses(
    env.DB,
    exposureId,
    listing,
    capture.prices,
    capture.observedAt,
    basisKey,
    message.mode === "replay",
  );
  await write(receipt(changed ? "updated" : "current", "complete"), "complete");
}

import { PLAID_INVESTMENTS_DAILY_SYNC_CRON } from "@keel/connectors";
import {
  DailyPriceFailure,
  fetchDailyPrices,
} from "@keel/connectors/alpha-vantage-daily";
import type { z } from "zod";
import {
  type PersonalPriceMessage,
  DailyPriceCaptureSchema,
  DailyPriceReceiptSchema,
  easternTradingDate,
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
import { previousUsEquitySession } from "./us-equity-sessions";

type Message = z.infer<typeof PersonalPriceMessage>;
type Recovery = Extract<Message, { type: "personal_daily_price_recovery" }>;

type Feed = z.infer<typeof PreviewPersonalFeedSchema>;
type Target = { registered: string | null; latest: string | null };

function previewFeed(env: Env) {
  if (
    env.ENVIRONMENT !== "preview" ||
    env.PERSONAL_DAILY_PRICES_ENABLED !== "true" ||
    !env.ALPHA_VANTAGE_PERSONAL_FEED ||
    !PriceDeploymentSha.safeParse(env.DEPLOYED_GIT_SHA).success
  )
    return null;
  return PreviewPersonalFeedSchema.parse(
    JSON.parse(env.ALPHA_VANTAGE_PERSONAL_FEED),
  );
}

function readTarget(env: Env, config: Feed) {
  const { listing, exposureId, householdId, basisKey } = config;
  const instrument = personalInstrument(listing);
  return env.DB.prepare(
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
    .first<Target>();
}

async function storeCapture(
  env: Env,
  config: Feed,
  current: Target,
  capture: z.infer<typeof DailyPriceCaptureSchema>,
  onlyIfEmpty: boolean,
) {
  const { listing, exposureId, householdId, basisKey } = config;
  const instrument = personalInstrument(listing);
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
  return recordPersonalDailyCloses(
    env.DB,
    exposureId,
    listing,
    capture.prices,
    capture.observedAt,
    basisKey,
    onlyIfEmpty,
  );
}

export async function refreshPreviewDailyPrices(
  controller: Pick<ScheduledController, "cron" | "scheduledTime">,
  env: Env,
) {
  if (controller.cron !== PLAID_INVESTMENTS_DAILY_SYNC_CRON) return;
  const config = previewFeed(env);
  if (!config) return;
  const now = new Date(),
    day = now.toISOString().slice(0, 10);
  if (
    controller.scheduledTime > now.getTime() ||
    new Date(controller.scheduledTime).toISOString().slice(0, 10) !== day
  )
    return;
  await collectPreviewPrices(env, config, now);
}

async function collectPreviewPrices(
  env: Env,
  config: Feed,
  now: Date,
  recovery?: Recovery,
) {
  const day = now.toISOString().slice(0, 10);
  const key = priceWindowKey(recovery ? "recovery" : "collect");
  const prior = await env.DOCUMENTS.head(key);
  if (prior && (!prior.customMetadata?.day || prior.customMetadata.day >= day))
    return;
  if (recovery) {
    // A private operator can recover yesterday's failed run after the UTC
    // budget rolls over. Leave the next scheduled collection its own slot.
    const previousDay = new Date(now.getTime() - 86_400_000)
      .toISOString()
      .slice(0, 10);
    const scheduled = await env.DOCUMENTS.get(priceWindowKey("collect"));
    if (
      !scheduled ||
      scheduled.size > 4096 ||
      scheduled.customMetadata?.day !== previousDay ||
      scheduled.customMetadata?.messageId !== recovery.failedMessageId
    )
      return;
    const parsed = DailyPriceReceiptSchema.safeParse(await scheduled.json());
    if (
      !parsed.success ||
      parsed.data.day !== previousDay ||
      parsed.data.producer !== "cloudflare-cron" ||
      parsed.data.messageId !== recovery.failedMessageId ||
      parsed.data.status !== "unavailable" ||
      !["provider_history", "freshness"].includes(parsed.data.stage)
    )
      return;
  }
  const metadata = {
    day,
    gitSha: env.DEPLOYED_GIT_SHA!,
    producer: recovery ? "cloudflare-operator" : "cloudflare-cron",
    messageId: recovery?.messageId ?? crypto.randomUUID(),
    ...(recovery ? { failedMessageId: recovery.failedMessageId } : {}),
  };
  const receipt = (status: string, stage: string, detail?: object) =>
    JSON.stringify({
      event: "personal_daily_prices",
      ...metadata,
      startedAt: now.toISOString(),
      status,
      stage,
      ...detail,
    });
  // A spent or uncertain UTC slot is never reopened, including on deployment or scheduler redelivery.
  const claim = await env.DOCUMENTS.put(
    key,
    receipt("collecting", "admission"),
    {
      onlyIf: prior ? { etagMatches: prior.etag } : { etagDoesNotMatch: "*" },
      customMetadata: metadata,
    },
  );
  if (!claim) return;
  let stage = "target_lookup";
  let providerRequests = 0;
  let latestSession: string | null = null;
  const expectedSession = previousUsEquitySession(easternTradingDate(now));
  let failure: string | undefined;
  let body: string;
  try {
    const current = await readTarget(env, config);
    if (!current) {
      stage = "target_mismatch";
      throw new Error("Unconfirmed price target.");
    }
    latestSession = current.latest;
    stage = "provider_history";
    const { listing, apiKey } = config;
    const prices = await fetchDailyPrices(
      listing.ticker,
      apiKey,
      now,
      listing.firstSession,
      "preview",
      () => providerRequests++,
    );
    stage = "capture_validation";
    const capture = DailyPriceCaptureSchema.parse({
      instrument: personalInstrument(listing),
      observedAt: now.toISOString(),
      prices,
    });
    if (
      !current.latest &&
      !capture.prices.some((p) => p.date === listing.firstSession)
    )
      throw new Error("Missing first session.");
    stage = "record_closes";
    const changed = await storeCapture(env, config, current, capture, false);
    // The connector sorts these split-safe bars by session. D1 appends history
    // from firstSession onward and keeps the newest accepted head.
    const newest = capture.prices.at(-1)!.date;
    if (
      newest >= listing.firstSession &&
      (!latestSession || newest > latestSession)
    )
      latestSession = newest;
    stage = "freshness";
    if (
      !expectedSession ||
      newest !== expectedSession ||
      latestSession !== expectedSession
    ) {
      failure = expectedSession ? "missing_session" : "unknown_calendar";
      body = receipt("unavailable", stage, {
        reason: failure,
        expectedSession,
        providerSession: newest,
        latestSession,
        providerRequests,
      });
    } else {
      body = receipt(changed ? "updated" : "current", "complete", {
        expectedSession,
        latestSession,
        providerRequests,
      });
    }
  } catch (error) {
    failure =
      error instanceof DailyPriceFailure
        ? `${stage} ${error.operation} ${error.reason}`
        : stage;
    body = receipt("unavailable", stage, {
      expectedSession,
      latestSession,
      providerRequests,
      ...(error instanceof DailyPriceFailure
        ? {
            operation: error.operation,
            reason: error.reason,
            httpStatus: error.httpStatus,
            providerNotice: error.privateNotice,
          }
        : {}),
    });
  }
  const completed = await env.DOCUMENTS.put(key, body, {
    onlyIf: { etagMatches: claim.etag },
    customMetadata: metadata,
  });
  if (!completed) throw new Error("Daily price receipt lost its claim.");
  if (failure) {
    const message = `Daily price collection failed (${day}, ${failure}).`;
    if (!recovery) throw new Error(message);
    console.error(message);
  }
}

export async function handlePersonalPriceMessage(env: Env, message: Message) {
  // The deployment may still have a previously admitted delivery in flight. Only the
  // Worker cron can open a new collection. Saved captures use the separate replay slot.
  if (
    message.mode === "collect" &&
    message.type === "personal_daily_price_claim"
  )
    return;
  const config = previewFeed(env);
  if (!config) return;
  const requested = Date.parse(message.requestedAt);
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  if (requested > now.getTime() || message.requestedAt.slice(0, 10) !== day)
    return;
  const { listing } = config;
  const instrument = personalInstrument(listing);
  if (
    message.instrument !== instrument ||
    message.targetKey !== (await personalPriceTargetKey(config))
  )
    return;
  if (message.type === "personal_daily_price_recovery") {
    if (message.gitSha === env.DEPLOYED_GIT_SHA)
      await collectPreviewPrices(env, config, now, message);
    return;
  }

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

  const current = await readTarget(env, config);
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
  const changed = await storeCapture(
    env,
    config,
    current,
    capture,
    message.mode === "replay",
  );
  await write(receipt(changed ? "updated" : "current", "complete"), "complete");
}

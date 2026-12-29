import { PLAID_INVESTMENTS_DAILY_SYNC_CRON } from "@keel/connectors";
import {
  DailyPriceFailure,
  fetchMassiveDailyClose,
} from "@keel/connectors/massive-daily";
import type { z } from "zod";
import {
  type PersonalPriceMessage,
  ProviderDailyCaptureSchema,
  easternTradingDate,
  easternClock,
  massiveEveningCron,
  priceWindowKey,
  massiveRequestWindowMs,
  personalPriceTargetKey,
  PriceDeploymentSha,
  PreviewPersonalFeedSchema,
} from "@keel/domain/market-close";
import {
  personalInstrument,
  recordPersonalDailyCloses,
  recordObservedDailyClose,
} from "@keel/database/personal-daily-closes";
import type { Env } from "./types";
import {
  isUsEquitySession,
  previousUsEquitySession,
} from "./us-equity-sessions";

type Message = z.infer<typeof PersonalPriceMessage>;
type Recovery = Extract<Message, { type: "personal_daily_price_recovery" }>;

type Feed = z.infer<typeof PreviewPersonalFeedSchema>;
type Target = { registered: string | null; latest: string | null };

function previewFeed(env: Env) {
  if (
    env.ENVIRONMENT !== "preview" ||
    env.PERSONAL_DAILY_PRICES_ENABLED !== "true" ||
    !env.MASSIVE_PERSONAL_FEED ||
    !PriceDeploymentSha.safeParse(env.DEPLOYED_GIT_SHA).success
  )
    return null;
  return PreviewPersonalFeedSchema.parse(JSON.parse(env.MASSIVE_PERSONAL_FEED));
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

async function registerListing(env: Env, config: Feed, current: Target) {
  const { listing, exposureId, householdId, basisKey } = config;
  const instrument = personalInstrument(listing);
  if (!current.registered) {
    const inserted = await env.DB.prepare(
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
    if (!inserted.meta.changes && !(await readTarget(env, config))?.registered)
      throw new Error("Unconfirmed price target.");
    current.registered = exposureId;
  }
}
async function storeCapture(
  env: Env,
  config: Feed,
  current: Target,
  capture: z.infer<typeof ProviderDailyCaptureSchema>,
  onlyIfEmpty: boolean,
  provider: "Alpha Vantage" | "Massive",
) {
  const { listing, exposureId, basisKey } = config;
  const listed = capture.prices.filter(
    (row) => row.date >= listing.firstSession,
  );
  const prices = listed.filter((row) => isUsEquitySession(row.date) === true);
  const invalidSession = prices.length !== listed.length;
  if (
    !prices.length ||
    (!current.latest &&
      !prices.some((row) => row.date === listing.firstSession))
  )
    return { changed: false, latest: undefined, invalidSession: true };
  await registerListing(env, config, current);
  const changed = await recordPersonalDailyCloses(
    env.DB,
    exposureId,
    listing,
    prices,
    capture.observedAt,
    basisKey,
    onlyIfEmpty,
    provider,
  );
  return {
    changed,
    latest: prices.reduce(
      (date, row) => (row.date > date ? row.date : date),
      prices[0]!.date,
    ),
    invalidSession,
  };
}

export async function refreshPreviewDailyPrices(
  controller: Pick<ScheduledController, "cron" | "scheduledTime">,
  env: Env,
) {
  const evening = controller.cron === massiveEveningCron;
  if (!evening && controller.cron !== PLAID_INVESTMENTS_DAILY_SYNC_CRON) return;
  const config = previewFeed(env);
  if (!config) return "disabled";
  const now = new Date(),
    day = now.toISOString().slice(0, 10);
  if (
    controller.scheduledTime > now.getTime() ||
    new Date(controller.scheduledTime).toISOString().slice(0, 10) !== day
  )
    return;
  if (evening) {
    // Cloudflare schedules UTC. Only one of the two ticks is 20:30 Eastern.
    const scheduled = new Date(controller.scheduledTime);
    const session = easternTradingDate(scheduled);
    if (
      easternClock(scheduled) !== "20:30" ||
      easternTradingDate(now) !== session ||
      isUsEquitySession(session) === false
    )
      return;
    if (!isUsEquitySession(session))
      throw new Error("Unknown trading calendar.");
    return collectPreviewPrices(env, config, now, undefined, session);
  }
  return collectPreviewPrices(env, config, now);
}

async function collectPreviewPrices(
  env: Env,
  config: Feed,
  now: Date,
  recovery?: Recovery,
  eveningSession?: string,
) {
  const day = now.toISOString().slice(0, 10);
  const easternDay = easternTradingDate(now);
  const expectedSession = eveningSession ?? previousUsEquitySession(easternDay);
  if (recovery && recovery.expectedSession !== expectedSession) return;
  // Scheduled evening and operator recovery share one slot. Preserve morning catch-up.
  const eveningCatchUp =
    eveningSession ||
    (recovery && easternTradingDate(new Date(recovery.requestedAt)) !== day);
  const key = priceWindowKey(eveningCatchUp ? "recovery" : "collect");
  const prior = await env.DOCUMENTS.head(key);
  if (prior && (!prior.customMetadata?.day || prior.customMetadata.day >= day))
    return;
  // Daily and evening slots share the provider's rolling five-per-minute quota.
  // Compare-and-swap admits one request group. After the 60s dispatch deadline,
  // allow the last 12s HTTP request and a full idle minute before another group.
  const cooldownKey = "personal-market/massive-quota";
  const cooldown = await env.DOCUMENTS.head(cooldownKey);
  const next = Date.parse(cooldown?.customMetadata?.nextAllowed ?? "");
  if (cooldown && (!Number.isFinite(next) || now.getTime() < next)) return;
  const admitted = await env.DOCUMENTS.put(cooldownKey, crypto.randomUUID(), {
    onlyIf: cooldown
      ? { etagMatches: cooldown.etag }
      : { etagDoesNotMatch: "*" },
    customMetadata: {
      nextAllowed: new Date(
        now.getTime() + massiveRequestWindowMs + 12_000 + 60_000,
      ).toISOString(),
    },
  });
  if (!admitted) return;
  const metadata = {
    day,
    gitSha: env.DEPLOYED_GIT_SHA!,
    producer: recovery ? "cloudflare-operator" : "cloudflare-cron",
    messageId: recovery?.messageId ?? crypto.randomUUID(),
    targetKey: await personalPriceTargetKey(config),
  };
  const receipt = (status: string, stage: string, detail?: object) =>
    JSON.stringify({
      event: "personal_daily_prices",
      ...metadata,
      provider: "Massive",
      startedAt: now.toISOString(),
      expectedSession,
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
  let observedSession: string | undefined;
  let latestSession: string | null = null;
  let failure: string | undefined;
  let body: string;
  let outcome = "current";
  try {
    const current = await readTarget(env, config);
    if (!current) {
      stage = "target_mismatch";
      throw new Error("Unconfirmed price target.");
    }
    latestSession = current.latest;
    stage = "provider_history";
    const { listing, apiKey } = config;
    if (!expectedSession || expectedSession < listing.firstSession) {
      stage = "expected_session";
      throw new Error("No eligible session.");
    }
    if (!recovery && latestSession === expectedSession) {
      body = receipt("current", "complete", {
        latestSession,
        providerRequests,
      });
    } else {
      const { prices, backfillFailure } = await fetchMassiveDailyClose(
        listing,
        apiKey,
        expectedSession,
        current.latest,
        now,
        () => providerRequests++,
        async (newest) => {
          stage = "record_observation";
          await registerListing(env, config, current);
          await recordObservedDailyClose(
            env.DB,
            config.exposureId,
            listing,
            config.basisKey,
            newest,
            now.toISOString(),
            "Massive",
          );
          observedSession = newest.date;
          stage = "provider_history";
        },
      );
      stage = "capture_validation";
      const capture = ProviderDailyCaptureSchema.parse({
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
      const stored = await storeCapture(
        env,
        config,
        current,
        capture,
        false,
        "Massive",
      );
      // The connector sorts these split-safe bars by session. D1 appends history
      // from firstSession onward and keeps the newest accepted head.
      const newest = stored.latest;
      if (newest && (!latestSession || newest > latestSession))
        latestSession = newest;
      stage = "freshness";
      if (!expectedSession) failure = "unknown_calendar";
      else if (stored.invalidSession) failure = "invalid_session";
      else if (newest !== expectedSession || latestSession !== expectedSession)
        failure = "missing_session";
      if (failure) {
        body = receipt("unavailable", stage, {
          reason: failure,
          expectedSession,
          providerSession: newest,
          latestSession,
          observedSession,
          providerRequests,
        });
      } else {
        outcome = backfillFailure
          ? "partial"
          : stored.changed
            ? "updated"
            : "current";
        body = receipt(stored.changed ? "updated" : "current", "complete", {
          expectedSession,
          latestSession,
          observedSession,
          providerRequests,
          backfillFailure,
        });
      }
    }
  } catch (error) {
    failure =
      error instanceof DailyPriceFailure
        ? `${stage} ${error.operation} ${error.reason}`
        : stage;
    body = receipt("unavailable", stage, {
      expectedSession,
      latestSession,
      observedSession,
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
    return;
  }
  return outcome;
}

export async function handlePersonalPriceMessage(env: Env, message: Message) {
  // The deployment may still have a previously admitted delivery in flight. Only the
  // private Worker pull and the cron can start collection. Replay uses a separate slot.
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
  const stored = await storeCapture(
    env,
    config,
    current,
    capture,
    message.mode === "replay",
    "Alpha Vantage",
  );
  await write(
    stored.invalidSession
      ? receipt("unavailable", "capture_validation")
      : receipt(stored.changed ? "updated" : "current", "complete"),
    "complete",
  );
}

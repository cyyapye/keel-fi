import { fetchDailyPrices } from "@keel/connectors/alpha-vantage-daily";
import { expect, it, vi } from "vitest";
import {
  listMarketReviews,
  marketReviewDetail,
  decideMarketSource,
} from "@keel/database/market-close";
import { legalDocumentTestDatabase } from "../../../scripts/test-support/legal-documents";
import { seedSamplePricePositions } from "../../../scripts/seed-closing-price";
import { LINK_DEMO_SUBJECT } from "../../../scripts/seed-position-links";
import { replayDailyPrices } from "../../../scripts/replay-preview-daily-prices";
import worker from "./index";
import {
  personalInstrument,
  recordPersonalDailyCloses,
  latestPersonalDailyCloses,
} from "@keel/database/personal-daily-closes";
import {
  priceWindowKey,
  DailyPriceReceiptSchema,
  personalPriceTargetKey,
  type PersonalPriceMessage,
  type PersonalListing,
} from "@keel/domain/market-close";
import type { z } from "zod";
import { handlePortfolioWatchQueue } from "./portfolio-watch";
import type { Env } from "./types";

it("admits one preview price refresh per day and continues both approved positions across retries and a split", async () => {
  const fixture = legalDocumentTestDatabase();
  const db = fixture.asD1();
  const listing: PersonalListing = {
    company: "Cedar Robotics",
    issuerId: "0000000001",
    ticker: "CDR",
    venue: "Nasdaq",
    shareClass: "Class A",
    firstSession: "2026-11-19",
    identitySourceUrl: "https://example.test/cedar/filing",
  };
  const basisKey = "reviewed-cedar-common";
  const id = await seedSamplePricePositions(db, listing.company, {
    key: basisKey,
    unitsPerOriginal: 1,
  });
  const config = {
    listing,
    exposureId: id,
    householdId: "hh_demo",
    basisKey,
    apiKey: "synthetic",
  };
  const windows = new Map<
    string,
    { etag: string; body: string; customMetadata: Record<string, string> }
  >();
  const bucket = {
    head: vi.fn((key: string) => Promise.resolve(windows.get(key) ?? null)),
    put: vi.fn(
      (
        key: string,
        body: string,
        options: {
          onlyIf: { etagMatches?: string; etagDoesNotMatch?: string };
          customMetadata: Record<string, string>;
        },
      ) => {
        const current = windows.get(key);
        if (
          current
            ? options.onlyIf.etagMatches !== current.etag
            : options.onlyIf.etagDoesNotMatch !== "*"
        )
          return Promise.resolve(null);
        const stored = {
          body,
          etag: crypto.randomUUID(),
          customMetadata: options.customMetadata,
        };
        windows.set(key, stored);
        return Promise.resolve(stored);
      },
    ),
  };
  const env = {
    DEPLOYED_GIT_SHA: "a".repeat(40),
    ENVIRONMENT: "preview",
    PERSONAL_DAILY_PRICES_ENABLED: "true",
    DB: db,
    INGESTION_QUEUE: { sendBatch: () => Promise.resolve() },
    DOCUMENTS: bucket,
    ALPHA_VANTAGE_PERSONAL_FEED: JSON.stringify(config),
  } as unknown as Env;
  let quotes: Record<string, { "4. close": string }> = {
    "2026-11-19": { "4. close": "67.23" },
  };
  let split: string | null = null,
    outage = false;
  let refuseSplit = false;
  let lastRequestAt = -Infinity;
  let refuseNextClose = false;
  const requestTimes: number[] = [];
  const provider = vi.fn((url: URL, init: RequestInit) => {
    // Match workerd, which rejects redirect: "error" before making a request.
    if (init.redirect === "error") throw new TypeError("Invalid redirect");
    const now = Date.now();
    requestTimes.push(now);
    const rateLimited = now - lastRequestAt < 1_000;
    lastRequestAt = now;
    if (rateLimited)
      return Promise.resolve(Response.json({ Information: "Rate limited" }));
    if (
      refuseNextClose &&
      url.searchParams.get("function") === "TIME_SERIES_DAILY"
    ) {
      refuseNextClose = false;
      return Promise.resolve(
        Response.json({
          Information:
            "You exceeded the limit of 1 request per second (your daily quota is 25 requests).",
        }),
      );
    }
    if (
      outage ||
      (refuseSplit && url.searchParams.get("function") === "SPLITS")
    )
      return Promise.resolve(
        Response.json({
          Information:
            "Your daily quota of 25 requests per day has been reached.",
        }),
      );
    return Promise.resolve(
      Response.json(
        url.searchParams.get("function") === "SPLITS"
          ? {
              symbol: listing.ticker,
              data: split
                ? [{ effective_date: split, split_factor: "2.0" }]
                : [],
            }
          : {
              "Meta Data": {
                "2. Symbol": listing.ticker,
                "5. Time Zone": "US/Eastern",
              },
              "Time Series (Daily)": quotes,
            },
      ),
    );
  });
  vi.stubGlobal("fetch", provider);
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setTimerTickMode("nextTimerAsync");
  type Message = z.infer<typeof PersonalPriceMessage>;
  const instrument = personalInstrument(listing);
  const targetKey = await personalPriceTargetKey(config);
  const scope = (mode: Message["mode"] = "collect") => ({
    mode,
    instrument,
    targetKey,
    requestedAt: new Date().toISOString(),
    messageId: crypto.randomUUID(),
  });
  async function send(body: Message, configuration = env) {
    const ack = vi.fn();
    await handlePortfolioWatchQueue(
      { messages: [{ body, ack }] } as unknown as MessageBatch,
      configuration,
    );
    expect(ack).toHaveBeenCalledOnce();
  }
  function receipt(mode: Message["mode"] | "recovery") {
    const stored = windows.get(priceWindowKey(mode));
    return stored
      ? DailyPriceReceiptSchema.parse(JSON.parse(stored.body))
      : null;
  }
  const collect = (
    configuration = env,
    cron = "0 13 * * *",
    scheduledTime = Date.now(),
  ) =>
    worker.scheduled({ cron, scheduledTime, noRetry: vi.fn() }, configuration);
  const replay = () =>
    replayDailyPrices(
      scope("replay"),
      async (message) => {
        if (message.type === "personal_daily_price_delivery") {
          const successor = { ...env, DEPLOYED_GIT_SHA: "b".repeat(40) };
          await send(
            { ...message, gitSha: successor.DEPLOYED_GIT_SHA },
            successor,
          );
          expect(receipt("replay")?.status).toBe("ready");
          await send(message, successor);
        } else await send(message);
      },
      () => Promise.resolve(receipt("replay")),
      {
        instrument,
        observedAt: "2026-11-20T10:00:00.000Z",
        prices: [{ date: listing.firstSession, priceMicros: 67230000 }],
      },
      () => Promise.resolve(),
    );
  const day = (date: string) => vi.setSystemTime(new Date(date + "T13:00:00Z"));
  try {
    day("2026-11-19");
    const claim = { ...scope(), type: "personal_daily_price_claim" as const };
    await collect({ ...env, ENVIRONMENT: "production" });
    await collect({ ...env, PERSONAL_DAILY_PRICES_ENABLED: "false" });
    await collect(env, "0 * * * *");
    await collect(env, "0 13 * * *", Date.now() - 86400000);
    await send(claim);
    await send({ ...claim, mode: "replay", targetKey: "b".repeat(64) });
    await send({ ...claim, mode: "replay", instrument: "another listing" });
    expect(bucket.head).not.toHaveBeenCalled();
    await expect(
      collect({
        ...env,
        ALPHA_VANTAGE_PERSONAL_FEED: JSON.stringify({
          ...config,
          householdId: "unrelated",
        }),
      }),
    ).rejects.toThrow("target_mismatch");
    expect(receipt("collect")).toMatchObject({
      status: "unavailable",
      stage: "target_mismatch",
    });
    // A receipt written by the retiring collector, even one without a producer tag,
    // spends the same slot through deployment.
    day("2026-11-18");
    windows.set(priceWindowKey("collect"), {
      etag: "prior",
      body: "2026-11-18",
      customMetadata: { day: "2026-11-18" },
    });
    await collect();
    expect(provider).not.toHaveBeenCalled();
    day("2026-11-19");
    split = listing.firstSession;
    await expect(
      fetchDailyPrices(
        listing.ticker,
        "synthetic",
        new Date("2026-11-20T13:00:00Z"),
        listing.firstSession,
      ),
    ).rejects.toThrow("No completed trading date");
    split = null;
    provider.mockClear();
    requestTimes.length = 0;
    day("2026-11-20");
    outage = true;
    await expect(collect()).rejects.toThrow("provider_history");
    expect(receipt("collect")).toMatchObject({
      status: "unavailable",
      operation: "TIME_SERIES_DAILY",
      reason: "quota",
      providerNotice:
        "Your daily quota of 25 requests per day has been reached.",
      httpStatus: 200,
      providerRequests: 1,
      expectedSession: listing.firstSession,
      latestSession: null,
    });
    await collect();
    expect(await marketReviewDetail(db, LINK_DEMO_SUBJECT, id)).toBeNull();
    expect(await replay()).toBe("updated");
    await collect();
    expect(provider).toHaveBeenCalledTimes(1);
    expect(receipt("collect")?.reason).toBe("quota");
    const first = (await marketReviewDetail(db, LINK_DEMO_SUBJECT, id))!;
    expect(first.choice).toBe(null);
    expect(first.positions).toHaveLength(2);
    expect(first.positions.every((p) => !p.enrolled)).toBe(true);
    expect(first.quote.date).toBe(listing.firstSession);
    // An admitted replay can finish after a different job has initialized the target.
    expect(
      await recordPersonalDailyCloses(
        db,
        id,
        listing,
        [{ date: listing.firstSession, priceMicros: 90000000 }],
        new Date().toISOString(),
        basisKey,
        true,
      ),
    ).toBe(false);
    await decideMarketSource(db, LINK_DEMO_SUBJECT, id, {
      requestId: crypto.randomUUID(),
      choice: "follow",
      token: first.token,
    });
    quotes = { ...quotes, "2026-11-20": { "4. close": "62.91" } };
    day("2026-11-21");
    expect(await replay()).toBe("current");
    outage = false;
    refuseNextClose = true;
    await Promise.all([collect(), collect()]);
    expect(receipt("collect")).toMatchObject({
      status: "updated",
      stage: "complete",
      producer: "cloudflare-cron",
      providerRequests: 3,
      expectedSession: "2026-11-20",
      latestSession: "2026-11-20",
      gitSha: env.DEPLOYED_GIT_SHA,
    });
    expect(provider).toHaveBeenCalledTimes(4);
    expect(requestTimes[2]! - requestTimes[1]!).toBe(120_000);
    const [next] = await listMarketReviews(db, LINK_DEMO_SUBJECT);
    expect(next?.quote.date).toBe("2026-11-20");
    expect(next?.version).toBe(1);
    expect(
      next?.positions
        .filter((p) => p.enrolled)
        .map((p) => p.valueMinor)
        .sort((a, b) => a - b),
    ).toEqual([377460, 629100]);
    split = "2026-11-23";
    quotes["2026-11-23"] = { "4. close": "31.45" };
    day("2026-11-24");
    await expect(collect()).rejects.toThrow("missing_session");
    expect(receipt("collect")).toMatchObject({
      status: "unavailable",
      stage: "freshness",
      expectedSession: "2026-11-23",
      latestSession: "2026-11-20",
      providerRequests: 2,
    });
    expect(provider).toHaveBeenCalledTimes(6);
    expect(await latestPersonalDailyCloses(db, LINK_DEMO_SUBJECT, id)).toEqual([
      {
        exposureId: id,
        ticker: listing.ticker,
        date: "2026-11-23",
        priceMicros: 31_450_000,
        verification: "pending",
      },
    ]);
    expect(await latestPersonalDailyCloses(db, "other household")).toEqual([]);
    expect(
      (await listMarketReviews(db, LINK_DEMO_SUBJECT))[0]?.quote.date,
    ).toBe("2026-11-20");
    day("2026-11-25");
    refuseSplit = true;
    quotes["2026-11-24"] = { "4. close": "32.00" };
    await expect(collect()).rejects.toThrow("SPLITS quota");
    expect(receipt("collect")).toMatchObject({
      observedSession: "2026-11-24",
      latestSession: "2026-11-20",
      providerRequests: 2,
    });
    expect(await latestPersonalDailyCloses(db, LINK_DEMO_SUBJECT)).toEqual([
      {
        exposureId: id,
        ticker: listing.ticker,
        date: "2026-11-24",
        priceMicros: 32_000_000,
        verification: "pending",
      },
    ]);
    const frozen = (await marketReviewDetail(db, LINK_DEMO_SUBJECT, id))!;
    expect([
      frozen.quote.date,
      frozen.positions.map((p) => p.valueMinor).sort((a, b) => a - b),
      frozen.version,
    ]).toEqual(["2026-11-20", [377460, 629100], 1]);
    refuseSplit = false;
    // A complete response can lag without a split, too. Keep verified backfill
    // even when a later session is missing, including across a holiday.
    split = null;
    delete quotes["2026-11-23"];
    quotes["2026-11-24"] = { "4. close": "63.17" };
    day("2026-11-27");
    await expect(collect()).rejects.toThrow("missing_session");
    expect(receipt("collect")).toMatchObject({
      expectedSession: "2026-11-25",
      latestSession: "2026-11-24",
    });
    expect(
      (await listMarketReviews(db, LINK_DEMO_SUBJECT))[0]?.quote.date,
    ).toBe("2026-11-24");
    expect(
      await latestPersonalDailyCloses(db, LINK_DEMO_SUBJECT),
    ).toMatchObject([
      { date: "2026-11-24", priceMicros: 63_170_000, verification: "verified" },
    ]);
    const failedMessageId = receipt("collect")!.messageId!;
    const recover = () => ({
      ...scope(),
      mode: "collect" as const,
      type: "personal_daily_price_recovery" as const,
      expectedSession: "2026-11-25",
      gitSha: env.DEPLOYED_GIT_SHA!,
    });
    const before = provider.mock.calls.length;
    await send(recover());
    expect(receipt("recovery")).toBeNull();
    vi.setSystemTime(new Date("2026-11-28T02:00:00Z"));
    const request = recover();
    await send({ ...request, gitSha: "b".repeat(40) });
    await send({ ...request, expectedSession: "2026-11-24" });
    await send({ ...request, targetKey: "b".repeat(64) });
    expect(provider).toHaveBeenCalledTimes(before);
    quotes["2026-11-25"] = { "4. close": "63.55" };
    await Promise.all([
      send(request),
      send({ ...request, messageId: crypto.randomUUID() }),
    ]);
    await send(request);
    expect(provider).toHaveBeenCalledTimes(before + 2);
    expect(receipt("recovery")).toMatchObject({
      producer: "cloudflare-operator",
      status: "updated",
      targetKey,
      expectedSession: "2026-11-25",
      latestSession: "2026-11-25",
      providerRequests: 2,
    });
    expect(receipt("collect")?.messageId).toBe(failedMessageId);
    const recovered = (await listMarketReviews(db, LINK_DEMO_SUBJECT))[0];
    expect(recovered?.quote.date).toBe("2026-11-25");
    expect(recovered?.version).toBe(1);
    day("2026-11-30");
    quotes["2026-11-27"] = { "4. close": "64.09" };
    quotes["2026-11-29"] = { "4. close": "121.99" };
    quotes["2026-11-26"] = { "4. close": "117.18" };
    await expect(collect()).rejects.toThrow("invalid_session");
    expect(receipt("collect")).toMatchObject({
      status: "unavailable",
      expectedSession: "2026-11-27",
      latestSession: "2026-11-27",
    });
    const final = (await listMarketReviews(db, LINK_DEMO_SUBJECT))[0];
    expect(final?.quote.date).toBe("2026-11-27");
    expect(final?.quote.priceMicros).toBe(64090000);
    expect(
      await db
        .prepare(
          "SELECT count(*) AS matches FROM exposure_market_closes WHERE exposure_id=? AND session_date IN (?,?)",
        )
        .bind(id, "2026-11-26", "2026-11-29")
        .first<number>("matches"),
    ).toBe(0);
    // Friday is still the expected session on both sides of Eastern midnight.
    // A delayed duplicate must keep its original slot and leave the cron eligible.
    delete quotes["2026-11-26"];
    delete quotes["2026-11-29"];
    quotes["2026-12-04"] = { "4. close": "64.11" };
    vi.setSystemTime(new Date("2026-12-06T02:00:00Z"));
    const weekend = { ...recover(), expectedSession: "2026-12-04" };
    await send(weekend);
    const calls = provider.mock.calls.length;
    vi.setSystemTime(new Date("2026-12-06T12:00:00Z"));
    await send(weekend);
    expect(provider).toHaveBeenCalledTimes(calls);
    expect(receipt("collect")?.day).toBe("2026-11-30");
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    fixture.sqlite.close();
  }
});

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
  completedPriceDate,
  DailyPriceReceiptSchema,
  personalPriceTargetKey,
  DailyPriceCaptureSchema,
  type PersonalPriceMessage,
  type PersonalListing,
} from "@keel/domain/market-close";
import type { z } from "zod";
import { handlePortfolioWatchQueue } from "./portfolio-watch";
import type { Env } from "./types";

it("admits one preview price refresh per day and continues both approved positions across retries and a split", async ({
  task,
}) => {
  const { prove } = await import("../../../scripts/test-support/prove");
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
          etag: body,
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
    MASSIVE_PERSONAL_FEED: JSON.stringify(config),
  } as unknown as Env;
  let quotes: Record<string, { "4. close": string }> = {
    "2026-11-19": { "4. close": "67.23" },
  };
  let split: string | null = null,
    outage = false;
  let refuseSplit = false;
  let backfillOutage = false;
  let wrongIssuer = false;
  let overrideDate: string | undefined;
  const provider = vi.fn((url: URL, init: RequestInit) => {
    expect(url.origin).toBe("https://api.massive.com");
    expect(init.redirect).toBe("manual");
    expect(init.headers).toEqual({ Authorization: "Bearer synthetic" });
    expect(url.search).not.toContain(config.apiKey);
    if (url.pathname.startsWith("/v3/reference/tickers/"))
      return Promise.resolve(
        Response.json({
          status: "OK",
          results: {
            ticker: listing.ticker,
            primary_exchange: "XNAS",
            cik: wrongIssuer ? "655" : listing.issuerId,
            type: "CS",
            market: "stocks",
            currency_name: "usd",
            locale: "us",
          },
        }),
      );
    if (url.pathname === "/stocks/v1/splits") {
      if (refuseSplit)
        return Promise.resolve(new Response(null, { status: 429 }));
      return Promise.resolve(
        Response.json({
          status: "OK",
          results: split
            ? [{ ticker: listing.ticker, execution_date: split }]
            : [],
        }),
      );
    }
    if (url.pathname.startsWith("/v2/aggs/")) {
      if (backfillOutage)
        return Promise.resolve(new Response(null, { status: 503 }));
      const to = url.pathname.split("/").at(-1)!;
      const from = url.pathname.split("/").at(-2)!;
      expect(url.searchParams.get("adjusted")).toBe("false");
      const results = Object.entries(quotes)
        .filter(([date]) => date >= from && date <= to)
        .map(([date, q]) => ({
          t: Date.parse(date + "T05:00:00Z"),
          c: Number(q["4. close"]),
        }));
      return Promise.resolve(
        Response.json({
          status: "OK",
          ticker: listing.ticker,
          adjusted: false,
          resultsCount: results.length,
          results,
        }),
      );
    }
    expect(url.pathname.split("/").slice(0, 4)).toEqual([
      "",
      "v1",
      "open-close",
      listing.ticker,
    ]);
    expect(url.searchParams.get("adjusted")).toBe("false");
    const date = url.pathname.split("/").at(-1)!;
    if (outage || !quotes[date])
      return Promise.resolve(
        new Response(null, { status: outage ? 429 : 404 }),
      );
    return Promise.resolve(
      Response.json({
        status: "OK",
        symbol: listing.ticker,
        from: overrideDate ?? date,
        close: Number(quotes[date]["4. close"]),
        afterHours: 999,
      }),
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
        MASSIVE_PERSONAL_FEED: JSON.stringify({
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
    day("2026-11-20");
    outage = true;
    await expect(collect()).rejects.toThrow("provider_history");
    expect(receipt("collect")).toMatchObject({
      status: "unavailable",
      operation: "DAILY_CLOSE",
      reason: "http",
      httpStatus: 429,
      provider: "Massive",
      providerRequests: 2,
      expectedSession: listing.firstSession,
      latestSession: null,
    });
    await collect();
    expect(await marketReviewDetail(db, LINK_DEMO_SUBJECT, id)).toBeNull();
    expect(await replay()).toBe("updated");
    await collect();
    expect(provider).toHaveBeenCalledTimes(2);
    expect(receipt("collect")?.httpStatus).toBe(429);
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

    await Promise.all([collect(), collect()]);
    expect(receipt("collect")).toMatchObject({
      status: "updated",
      stage: "complete",
      producer: "cloudflare-cron",
      providerRequests: 4,
      expectedSession: "2026-11-20",
      latestSession: "2026-11-20",
      gitSha: env.DEPLOYED_GIT_SHA,
    });
    expect(provider).toHaveBeenCalledTimes(6);
    const [next] = await listMarketReviews(db, LINK_DEMO_SUBJECT);
    expect(next?.quote.date).toBe("2026-11-20");
    expect(next?.quote.sourceUrl).toContain(
      "api.massive.com/v1/open-close/CDR/2026-11-20",
    );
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
      providerRequests: 4,
    });
    expect(provider).toHaveBeenCalledTimes(10);
    expect(await latestPersonalDailyCloses(db, LINK_DEMO_SUBJECT, id)).toEqual([
      {
        exposureId: id,
        ticker: listing.ticker,
        date: "2026-11-23",
        priceMicros: 31_450_000,
        verification: "pending",
        provider: "Massive",
      },
    ]);
    expect(await latestPersonalDailyCloses(db, "other household")).toEqual([]);
    expect(
      (await listMarketReviews(db, LINK_DEMO_SUBJECT))[0]?.quote.date,
    ).toBe("2026-11-20");
    day("2026-11-25");
    refuseSplit = true;
    quotes["2026-11-24"] = { "4. close": "32.00" };
    await expect(collect()).rejects.toThrow("SPLITS http");
    expect(receipt("collect")).toMatchObject({
      observedSession: "2026-11-24",
      latestSession: "2026-11-20",
      providerRequests: 3,
    });
    expect(await latestPersonalDailyCloses(db, LINK_DEMO_SUBJECT)).toEqual([
      {
        exposureId: id,
        ticker: listing.ticker,
        date: "2026-11-24",
        priceMicros: 32_000_000,
        verification: "pending",
        provider: "Massive",
      },
    ]);
    const frozen = (await marketReviewDetail(db, LINK_DEMO_SUBJECT, id))!;
    expect([
      frozen.quote.date,
      frozen.positions.map((p) => p.valueMinor).sort((a, b) => a - b),
      frozen.version,
    ]).toEqual(["2026-11-20", [377460, 629100], 1]);
    refuseSplit = false;
    split = null;
    // A ticker can be reassigned. A matching symbol with another issuer must
    // never reach either the observed quote or the existing valuation.
    wrongIssuer = true;
    day("2026-11-27");
    await expect(collect()).rejects.toThrow("TICKER_IDENTITY invalid_data");
    expect(receipt("collect")).toMatchObject({
      expectedSession: "2026-11-25",
      latestSession: "2026-11-20",
      providerRequests: 1,
    });
    expect(
      (await listMarketReviews(db, LINK_DEMO_SUBJECT))[0]?.quote.date,
    ).toBe("2026-11-20");
    wrongIssuer = false;
    quotes["2026-11-20"] = { "4. close": "62.92" };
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
    expect(provider).toHaveBeenCalledTimes(before + 4);
    expect(receipt("recovery")).toMatchObject({
      producer: "cloudflare-operator",
      status: "updated",
      targetKey,
      expectedSession: "2026-11-25",
      latestSession: "2026-11-25",
      providerRequests: 4,
    });
    expect(receipt("collect")?.messageId).toBe(failedMessageId);
    const historical = await db
      .prepare(
        "SELECT price_micros,source_url FROM exposure_market_closes WHERE exposure_id=? AND session_date=? ORDER BY revision DESC LIMIT 1",
      )
      .bind(id, "2026-11-24")
      .first();
    expect(historical).toMatchObject({
      price_micros: 32000000,
      source_url:
        "https://api.massive.com/v2/aggs/ticker/CDR/range/1/day/2026-11-24/2026-11-24?adjusted=false",
    });
    expect(
      await db
        .prepare(
          "SELECT price_micros FROM exposure_market_closes WHERE exposure_id=? AND session_date='2026-11-20' ORDER BY revision DESC LIMIT 1",
        )
        .bind(id)
        .first<number>("price_micros"),
    ).toBe(62920000);
    const recovered = (await listMarketReviews(db, LINK_DEMO_SUBJECT))[0];
    expect(recovered?.quote.date).toBe("2026-11-25");
    expect(recovered?.version).toBe(1);
    day("2026-11-30");
    quotes["2026-11-27"] = { "4. close": "64.09" };
    overrideDate = "2026-11-26";
    await expect(collect()).rejects.toThrow("DAILY_CLOSE invalid_data");
    expect(receipt("collect")).toMatchObject({
      status: "unavailable",
      expectedSession: "2026-11-27",
      latestSession: "2026-11-25",
    });
    const final = (await listMarketReviews(db, LINK_DEMO_SUBJECT))[0];
    expect(final?.quote.date).toBe("2026-11-25");
    expect(final?.quote.priceMicros).toBe(63550000);
    overrideDate = undefined;
    backfillOutage = true;
    day("2026-12-01");
    env.JOBS_SERVICE_SUBJECT = "d".repeat(32) + ".access";
    env.JOBS_HOUSEHOLD_ID = "hh_demo";
    quotes["2026-11-30"] = { "4. close": "62.32" };
    await collect();
    expect(receipt("collect")).toMatchObject({
      latestSession: "2026-11-30",
      status: "updated",
      backfillFailure: { reason: "http", httpStatus: 503 },
    });
    expect((await listMarketReviews(db, LINK_DEMO_SUBJECT))[0]).toMatchObject({
      version: 1,
      choice: "follow",
      quote: { date: "2026-11-30", priceMicros: 62320000 },
    });
    backfillOutage = false;
    quotes["2026-12-04"] = { "4. close": "64.11" };
    vi.setSystemTime(new Date("2026-12-06T02:00:00Z"));
    vi.setSystemTime(new Date("2026-12-06T04:59:45Z"));
    const weekend = { ...recover(), expectedSession: "2026-12-04" };
    await send(weekend);
    const calls = provider.mock.calls.length;
    vi.setSystemTime(new Date("2026-12-06T05:00:05Z"));
    await send({ ...recover(), expectedSession: "2026-12-04" });
    expect(provider).toHaveBeenCalledTimes(calls);
    vi.setSystemTime(new Date("2026-12-06T12:00:00Z"));
    await send(weekend);
    expect(provider).toHaveBeenCalledTimes(calls);
    expect(receipt("collect")?.day).toBe("2026-12-01");
    // Both previously empty daily windows try to reserve the same expired
    // provider guard, using a delayed evening delivery and a morning request.
    quotes["2026-12-11"] = { "4. close": "65.30" };
    vi.setSystemTime(new Date("2026-12-13T04:59:50Z"));
    const evening = { ...recover(), expectedSession: "2026-12-11" };
    vi.setSystemTime(new Date("2026-12-13T05:00:10Z"));
    const morning = { ...recover(), expectedSession: "2026-12-11" };
    const previousCalls = provider.mock.calls.length;
    await Promise.all([send(evening), send(morning)]);
    expect(provider).toHaveBeenCalledTimes(previousCalls + 4);
    expect(
      [receipt("collect")?.messageId, receipt("recovery")?.messageId].filter(
        (id) => id === evening.messageId || id === morning.messageId,
      ),
    ).toHaveLength(1);
    expect(
      DailyPriceCaptureSchema.safeParse({
        instrument,
        observedAt: new Date().toISOString(),
        prices: [
          { date: "2026-12-11", priceMicros: 65300000, massiveBar: true },
        ],
      }).success,
    ).toBe(false);
    const tick = (at: string) => {
      vi.setSystemTime(new Date(at));
      return collect(env, "30 0,1 * * 2-6");
    };
    const baseline = provider.mock.calls.length;
    quotes["2026-12-14"] = { "4. close": "66.30" };
    await tick("2026-12-15T00:30:00Z");
    expect(provider).toHaveBeenCalledTimes(baseline);
    await Promise.all([
      tick("2026-12-15T01:30:00Z"),
      tick("2026-12-15T01:30:00Z"),
    ]);
    expect(receipt("recovery")).toMatchObject({
      status: "updated",
      latestSession: "2026-12-14",
      providerRequests: 4,
    });
    day("2026-12-15");
    await collect();
    expect(receipt("collect")).toMatchObject({
      status: "current",
      providerRequests: 0,
    });
    expect(provider).toHaveBeenCalledTimes(baseline + 4);
    quotes["2026-12-15"] = { "4. close": "67.30" };
    outage = true;
    await expect(tick("2026-12-16T01:30:00Z")).rejects.toThrow(
      "provider_history",
    );
    await tick("2026-12-16T01:30:00Z");
    outage = false;
    day("2026-12-16");
    await collect();
    expect(receipt("collect")).toMatchObject({
      status: "updated",
      latestSession: "2026-12-15",
    });
    expect(provider).toHaveBeenCalledTimes(baseline + 10);
    const outcomes = fixture.sqlite
      .prepare(
        "SELECT due_at,price,duplicate FROM preview_job_receipts ORDER BY due_at",
      )
      .all();
    prove(
      { task },
      "A failed close is hidden by the next morning catch-up",
      "Observe the two scheduled slots through actual price ingestion",
      outcomes.map((row) => row.price),
      ["partial", "updated", "current", "current", "updated"],
      (v) => {
        expect(v).toEqual([
          "partial",
          "updated",
          "current",
          "failed",
          "updated",
        ]);
      },
    );
    expect(
      outcomes.filter((row) => row.duplicate).map((row) => row.due_at),
    ).toEqual(["2026-12-15T01:30:00.000Z", "2026-12-16T01:30:00.000Z"]);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    fixture.sqlite.close();
  }
});

it("admits same-day Massive prices only from 20:15 Eastern, leaving replay closed", () => {
  for (const time of ["2026-07-08T00:15:00Z", "2026-12-08T01:15:00Z"]) {
    const at = new Date(time);
    const date = time.slice(0, 8) + "07";
    expect(completedPriceDate(new Date(+at - 1), "Massive")(date)).toBe(false);
    expect(completedPriceDate(at, "Massive")(date)).toBe(true);
    expect(completedPriceDate(at, "Alpha Vantage")(date)).toBe(false);
  }
});

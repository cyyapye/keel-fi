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
import { refreshPreviewDailyPrices } from "./personal-price-schedule";
import { handlePortfolioWatchQueue } from "./portfolio-watch";
import type { Env } from "./types";

it("admits one preview price refresh per day and continues both approved positions across retries and a split", async () => {
  const fixture = legalDocumentTestDatabase();
  const db = fixture.asD1();
  const listing = {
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
  let window: string | null = null;
  let windowDay: string | undefined;
  const bucket = {
    head: vi.fn(() =>
      Promise.resolve(
        window ? { etag: window, customMetadata: { day: windowDay } } : null,
      ),
    ),
    put: vi.fn(
      (
        _key: string,
        body: string,
        options: {
          onlyIf: { etagMatches?: string; etagDoesNotMatch?: string };
          customMetadata: { day: string };
        },
      ) => {
        if (
          window
            ? options.onlyIf.etagMatches !== window
            : options.onlyIf.etagDoesNotMatch !== "*"
        )
          return Promise.resolve(null);
        window = body;
        windowDay = options.customMetadata.day;
        return Promise.resolve({ etag: body });
      },
    ),
  };
  const env = {
    DEPLOYED_GIT_SHA: "a".repeat(40),
    ENVIRONMENT: "preview",
    PERSONAL_DAILY_PRICES_ENABLED: "true",
    DB: db,
    DOCUMENTS: bucket,
    ALPHA_VANTAGE_PERSONAL_FEED: JSON.stringify(config),
  } as unknown as Env;
  let quotes: Record<string, { "4. close": string }> = {
    "2026-11-19": { "4. close": "67.23" },
  };
  let split: string | null = null,
    outage = false;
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
    if (outage)
      return Promise.resolve(
        Response.json({ Information: "Provider unavailable" }),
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
  const tick = (day: string, configuration = env) => {
    const scheduledTime = Date.parse(day + "T13:00:00Z");
    vi.setSystemTime(scheduledTime);
    return refreshPreviewDailyPrices(
      { cron: "0 13 * * *", scheduledTime },
      configuration,
    );
  };
  try {
    await tick("2026-11-19", { ...env, ENVIRONMENT: "production" });
    await tick("2026-11-19", {
      ...env,
      PERSONAL_DAILY_PRICES_ENABLED: "false",
    });
    expect(bucket.head).not.toHaveBeenCalled();
    await tick("2026-11-19", {
      ...env,
      ALPHA_VANTAGE_PERSONAL_FEED: JSON.stringify({
        ...config,
        householdId: "unrelated",
      }),
    });
    expect(provider).not.toHaveBeenCalled();
    expect(JSON.parse(window!)).toMatchObject({
      status: "unavailable",
      stage: "target_mismatch",
    });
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
    refuseNextClose = true;
    const requestedAt = "2026-11-20T13:00:00.000Z";
    vi.setSystemTime(new Date(requestedAt));
    const ack = vi.fn();
    const requestRefresh = (gitSha: string) =>
      handlePortfolioWatchQueue(
        {
          messages: [
            {
              body: {
                type: "personal_daily_price_refresh",
                gitSha,
                requestedAt,
                messageId: crypto.randomUUID(),
              },
              ack,
            },
          ],
        } as unknown as MessageBatch,
        env,
      );
    await requestRefresh("b".repeat(40));
    expect(provider).not.toHaveBeenCalled();
    await Promise.all([
      requestRefresh(env.DEPLOYED_GIT_SHA!),
      tick("2026-11-20"),
    ]);
    expect(ack).toHaveBeenCalledTimes(2);
    expect(JSON.parse(window!)).toMatchObject({
      status: "updated",
      stage: "complete",
    });
    expect(provider).toHaveBeenCalledTimes(3);
    expect(requestTimes[2]! - requestTimes[1]!).toBe(120_000);
    const first = (await marketReviewDetail(db, LINK_DEMO_SUBJECT, id))!;
    expect(first.choice).toBe(null);
    expect(first.positions).toHaveLength(2);
    await decideMarketSource(db, LINK_DEMO_SUBJECT, id, {
      requestId: crypto.randomUUID(),
      choice: "follow",
      token: first.token,
    });
    quotes = { ...quotes, "2026-11-20": { "4. close": "62.91" } };
    await tick("2026-11-21");
    const [next] = await listMarketReviews(db, LINK_DEMO_SUBJECT);
    expect(next?.quote.date).toBe("2026-11-20");
    expect(next?.version).toBe(1);
    expect(
      next?.positions
        .filter((p) => p.enrolled)
        .map((p) => p.valueMinor)
        .sort((a, b) => a - b),
    ).toEqual([377460, 629100]);
    outage = true;
    await tick("2026-11-22");
    expect(JSON.parse(window!)).toMatchObject({
      status: "unavailable",
      operation: "SPLITS",
      reason: "notice",
    });
    await tick("2026-11-22");
    expect(provider).toHaveBeenCalledTimes(6);
    outage = false;
    split = "2026-11-23";
    quotes["2026-11-23"] = { "4. close": "31.45" };
    await tick("2026-11-24");
    expect(provider).toHaveBeenCalledTimes(8);
    expect(
      (await listMarketReviews(db, LINK_DEMO_SUBJECT))[0]?.quote.date,
    ).toBe("2026-11-20");
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    fixture.sqlite.close();
  }
});

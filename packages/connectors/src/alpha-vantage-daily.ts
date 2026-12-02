import { z } from "zod";

import {
  DailyPriceSchema,
  easternTradingDate,
  type DailyPrice,
} from "@keel/domain/market-close";

const responseSchema = z.object({
  "Meta Data": z.object({
    "2. Symbol": z.string(),
    "5. Time Zone": z.enum(["US/Eastern", "America/New_York"]),
  }),
  "Time Series (Daily)": z.record(
    z.iso.date(),
    z.object({ "4. close": z.string().regex(/^\d{1,7}(?:\.\d{1,6})?$/u) }),
  ),
});

export function parseDailyPrices(
  raw: unknown,
  symbol: string,
  todayEastern: string,
) {
  const result = responseSchema.safeParse(raw);
  if (!result.success || result.data["Meta Data"]["2. Symbol"] !== symbol)
    throw new DailyPriceFailure("TIME_SERIES_DAILY", "invalid_data");
  const prices: DailyPrice[] = [];
  const entries = Object.entries(result.data["Time Series (Daily)"]);
  if (entries.length > 100)
    throw new DailyPriceFailure("TIME_SERIES_DAILY", "history_limit");
  for (const [date, bar] of entries) {
    if (date >= todayEastern) continue;
    const [dollars, fraction = ""] = bar["4. close"].split(".");
    const micros =
      BigInt(dollars!) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
    prices.push(DailyPriceSchema.parse({ date, priceMicros: Number(micros) }));
  }
  if (!prices.length)
    throw new DailyPriceFailure("TIME_SERIES_DAILY", "no_completed_session");
  return prices.sort((a, b) => a.date.localeCompare(b.date));
}

type DailyOperation = "TIME_SERIES_DAILY" | "SPLITS";
export class DailyPriceFailure extends Error {
  constructor(
    readonly operation: DailyOperation,
    readonly reason:
      | "transport"
      | "http"
      | "body"
      | "notice"
      | "burst"
      | "quota"
      | "key"
      | "subscription"
      | "invalid_data"
      | "history_limit"
      | "no_completed_session",
    readonly httpStatus?: number,
  ) {
    super(
      reason === "no_completed_session"
        ? "No completed trading date is available."
        : `Daily price request failed (${operation}, ${reason}).`,
    );
  }
}

async function alphaVantageResponse(
  operation: DailyOperation,
  symbol: string,
  apiKey: string,
): Promise<unknown> {
  const url = new URL("https://www.alphavantage.co/query");
  url.search = new URLSearchParams({
    function: operation,
    symbol,
    ...(operation === "TIME_SERIES_DAILY" ? { outputsize: "compact" } : {}),
    apikey: apiKey,
  }).toString();
  const response = await fetch(url, {
    // Workers support manual redirect handling. The status check below rejects 3xx.
    redirect: "manual",
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok)
    throw new DailyPriceFailure(operation, "http", response.status);
  // Compact history contains at most 100 bars. Bound the actual transferred body as well.
  const reader = response.body?.getReader();
  if (!reader) throw new DailyPriceFailure(operation, "body");
  let bytes = 0;
  const decoder = new TextDecoder();
  let body = "";
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    bytes += part.value.byteLength;
    if (bytes > 96 * 1024) {
      await reader.cancel();
      throw new DailyPriceFailure(operation, "body");
    }
    body += decoder.decode(part.value, { stream: true });
  }
  try {
    return JSON.parse(body + decoder.decode()) as unknown;
  } catch {
    throw new DailyPriceFailure(operation, "body");
  }
}

const providerNotice = z.object({
  Information: z.string().optional(),
  Note: z.string().optional(),
});
const providerGreeting = /^Thank you for using Alpha Vantage!\s*/iu;
const upgradeFooter =
  /\s*You may subscribe to any of the premium plans at https:\/\/(?:www\.)?alphavantage\.co\/premium\/? to lift the free key rate limit \(\d+ requests per day\), raise the per-second burst limit, and instantly unlock all premium endpoints\.?\s*$/iu;
const providerBurst =
  /Please consider spreading out your free API requests more sparingly \(1 request per second\)/giu;
const statedAllowance =
  /^(?:(?:your|the|our) )?daily (?:API )?(?:rate |request )?(?:quota|limit|allowance) is \d+ (?:API )?(?:requests?|calls?)(?: per day)?$/iu;

const statedBurst =
  /^(?:you (?:have )?(?:exceeded|reached) (?:the|your) (?:API |rate )?limit of|please limit (?:requests )?to) (?:1|one) (?:API )?(?:request|call) per second$/iu;

function canRetryBurst(response: unknown) {
  const notice = providerNotice.safeParse(response);
  if (!notice.success) return false;
  const messages = [notice.data.Information ?? "", notice.data.Note ?? ""];
  // Mixed notices are safe only when every clause is accounted for. Even a
  // separate sentence without the word "daily" can report an exhausted quota.
  const clauses = messages.flatMap((message) =>
    message
      .replace(providerGreeting, "")
      .replace(upgradeFooter, "")
      .replace(providerBurst, "Please limit to 1 request per second")
      .split(/[.!?;(),\n]+/u)
      .map((clause) => clause.trim())
      .filter(Boolean),
  );
  return (
    clauses.some((clause) => statedBurst.test(clause)) &&
    clauses.every(
      (clause) => statedBurst.test(clause) || statedAllowance.test(clause),
    )
  );
}

export async function fetchDailyPrices(
  symbol: string,
  apiKey: string,
  now: Date,
  firstSession: string,
  feed: "local" | "preview" = "local",
) {
  const endOfDay = new Date(now);
  endOfDay.setUTCHours(24, 0, 0, 0);
  let recovered = false;

  async function request(
    operation: DailyOperation,
    delayMs = 0,
  ): Promise<unknown> {
    if (Date.now() + delayMs >= endOfDay.getTime())
      throw new Error("The daily price window has ended.");
    if (delayMs > 0)
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    if (Date.now() >= endOfDay.getTime())
      throw new Error("The daily price window has ended.");
    let response: unknown;
    try {
      response = await alphaVantageResponse(operation, symbol, apiKey);
    } catch (error) {
      if (error instanceof DailyPriceFailure) throw error;
      throw new DailyPriceFailure(operation, "transport");
    }
    const burst = canRetryBurst(response);
    if (!recovered && burst) {
      // Two 12-second HTTP deadlines and the normal pause fit in 30s.
      // Preview also gives a throttled local pair time to finish its recovery.
      recovered = true;
      // Randomize local recovery so independent profiles avoid retrying in lockstep.
      const backoffMs =
        feed === "preview"
          ? 120_000
          : 30_000 + Math.floor(Math.random() * 20_000);
      return request(operation, backoffMs);
    }
    if (burst) throw new DailyPriceFailure(operation, "burst");
    const notice = providerNotice.safeParse(response).data;
    const message = [notice?.Information, notice?.Note]
      .filter(Boolean)
      .join(" ");
    if (message) {
      const reason =
        /invalid.{0,30}(?:key|token)|(?:key|token).{0,30}invalid/iu.test(
          message,
        )
          ? "key"
          : /premium endpoint|premium api function/iu.test(message)
            ? "subscription"
            : /per day|daily.*limit|daily.*quota/iu.test(message)
              ? "quota"
              : "notice";
      throw new DailyPriceFailure(operation, reason);
    }
    return response;
  }
  const splitResponse = z
    .object({
      symbol: z.literal(symbol),
      data: z.array(z.object({ effective_date: z.iso.date() })).max(500),
    })
    .safeParse(await request("SPLITS"));
  if (!splitResponse.success)
    throw new DailyPriceFailure("SPLITS", "invalid_data");
  const split = splitResponse.data.data
    .map((s) => s.effective_date)
    .filter((d) => d >= firstSession)
    .sort()[0];
  // After a split, raw prices and the original share allocation use different units.
  const cutoff = easternTradingDate(now);
  return parseDailyPrices(
    await request("TIME_SERIES_DAILY", 1_200),
    symbol,
    split && split < cutoff ? split : cutoff,
  );
}

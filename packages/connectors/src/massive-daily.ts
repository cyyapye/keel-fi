import { z } from "zod";
import {
  DailyPriceSchema,
  massiveDailyUrl,
  massiveRequestWindowMs,
  massiveBarsUrl,
  easternTradingDate,
  type DailyPrice,
  type PersonalListing,
} from "@keel/domain/market-close";
import {
  DailyPriceFailure,
  readDailyPriceResponse,
} from "./daily-price-response";
export { DailyPriceFailure } from "./daily-price-response";

function priceFromDecimal(
  date: string,
  close: number,
  operation: "DAILY_CLOSE" | "DAILY_BARS",
) {
  const decimal = /^(\d{1,7})(?:\.(\d{1,6}))?$/u.exec(String(close));
  if (!decimal) throw new DailyPriceFailure(operation, "invalid_data");
  const micros =
    BigInt(decimal[1]!) * 1_000_000n +
    BigInt((decimal[2] ?? "").padEnd(6, "0"));
  const price = DailyPriceSchema.safeParse({
    date,
    priceMicros: Number(micros),
  });
  if (!price.success) throw new DailyPriceFailure(operation, "invalid_data");
  return price.data;
}

// Preserve the exchange's regular-session close. Extended-hours fields and
// split-adjusted prices use different valuation bases.
export async function fetchMassiveDailyClose(
  listing: PersonalListing,
  apiKey: string,
  session: string,
  latestVerified: string | null,
  now: Date,
  onRequest: () => void,
  observe: (price: DailyPrice) => Promise<void>,
) {
  const ticker = listing.ticker;
  async function request(operation: DailyPriceFailure["operation"], url: URL) {
    if (
      Date.now() >= now.getTime() + massiveRequestWindowMs ||
      new Date().toISOString().slice(0, 10) !== now.toISOString().slice(0, 10)
    )
      throw new DailyPriceFailure(operation, "no_completed_session");
    try {
      onRequest();
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${apiKey}` },
        redirect: "manual",
        signal: AbortSignal.timeout(12_000),
      });
      return (await readDailyPriceResponse(response, operation)).data;
    } catch (error) {
      if (error instanceof DailyPriceFailure) throw error;
      throw new DailyPriceFailure(operation, "transport");
    }
  }
  async function close(date: string) {
    const raw = await request(
      "DAILY_CLOSE",
      new URL(massiveDailyUrl(ticker, date)),
    );
    const result = z
      .object({
        status: z.literal("OK"),
        symbol: z.literal(ticker),
        from: z.literal(date),
        otc: z.literal(false).optional(),
        close: z.number().positive(),
      })
      .safeParse(raw);
    if (!result.success)
      throw new DailyPriceFailure("DAILY_CLOSE", "invalid_data");
    return priceFromDecimal(date, result.data.close, "DAILY_CLOSE");
  }

  const details = new URL(
    `https://api.massive.com/v3/reference/tickers/${encodeURIComponent(ticker)}`,
  );
  details.searchParams.set("date", session);
  const identity = z
    .object({
      status: z.literal("OK"),
      results: z.object({
        ticker: z.literal(ticker),
        cik: z.string().regex(/^\d{1,10}$/u),
        primary_exchange: z.literal(
          listing.venue === "Nasdaq" ? "XNAS" : "XNYS",
        ),
        currency_name: z.string().toLowerCase().pipe(z.literal("usd")),
        market: z.literal("stocks"),
        locale: z.literal("us"),
        type: z.literal("CS"),
        list_date: z.iso.date().optional(),
      }),
    })
    .safeParse(await request("TICKER_IDENTITY", details));
  if (
    !identity.success ||
    identity.data.results.cik.padStart(10, "0") !== listing.issuerId ||
    (identity.data.results.list_date &&
      identity.data.results.list_date > listing.firstSession)
  )
    throw new DailyPriceFailure("TICKER_IDENTITY", "invalid_data");
  let latest: DailyPrice | undefined;
  try {
    latest = await close(session);
  } catch (error) {
    if (!(error instanceof DailyPriceFailure) || error.httpStatus !== 404)
      throw error;
  }
  if (latest) await observe(latest);
  const splits = new URL("https://api.massive.com/stocks/v1/splits");
  const floor = new Date(now);
  floor.setUTCFullYear(floor.getUTCFullYear() - 2);
  const coverageStart = floor.toISOString().slice(0, 10);
  if ((latestVerified ?? listing.firstSession) < coverageStart)
    throw new DailyPriceFailure("SPLITS", "history_limit");
  splits.search = new URLSearchParams({
    ticker,
    "execution_date.gte":
      listing.firstSession > coverageStart
        ? listing.firstSession
        : coverageStart,
    "execution_date.lte": session,
    sort: "execution_date.asc",
    limit: "1",
  }).toString();
  const history = z
    .object({
      status: z.literal("OK"),
      results: z
        .array(
          z.object({ ticker: z.literal(ticker), execution_date: z.iso.date() }),
        )
        .max(1),
      next_url: z.string().optional(),
    })
    .safeParse(await request("SPLITS", splits));
  if (
    !history.success ||
    (history.data.next_url && !history.data.results.length)
  )
    throw new DailyPriceFailure("SPLITS", "invalid_data");
  const split = history.data.results[0]?.execution_date;
  if (
    split &&
    (split < splits.searchParams.get("execution_date.gte")! || split > session)
  )
    throw new DailyPriceFailure("SPLITS", "invalid_data");
  const from =
    listing.firstSession > coverageStart ? listing.firstSession : coverageStart;
  const yesterday = new Date(session + "T00:00:00Z");
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const to = yesterday.toISOString().slice(0, 10);
  const prices: (DailyPrice & { massiveBar?: true })[] = [];
  async function priorBars() {
    const collected: (DailyPrice & { massiveBar?: true })[] = [];
    const bars = new URL(massiveBarsUrl(ticker, from, to));
    bars.searchParams.set("sort", "desc");
    bars.searchParams.set("limit", "98");
    const response = z
      .object({
        ticker: z.literal(ticker),
        status: z.literal("OK"),
        adjusted: z.literal(false),
        resultsCount: z.number().int().min(0).max(98),
        results: z
          .array(
            z.object({
              t: z.number().int().min(0).max(8640000000000000),
              c: z.number().positive(),
            }),
          )
          .max(98)
          .default([]),
      })
      .safeParse(await request("DAILY_BARS", bars));
    if (
      !response.success ||
      response.data.resultsCount !== response.data.results.length
    )
      throw new DailyPriceFailure("DAILY_BARS", "invalid_data");
    const seen = new Set<string>();
    for (const bar of response.data.results) {
      const date = easternTradingDate(new Date(bar.t));
      if (date < from || date > to || seen.has(date))
        throw new DailyPriceFailure("DAILY_BARS", "invalid_data");
      seen.add(date);
      if (!split || date < split)
        collected.push({
          ...priceFromDecimal(date, bar.c, "DAILY_BARS"),
          massiveBar: true,
        });
    }
    return collected;
  }
  let backfillFailure: { reason: string; httpStatus?: number } | undefined;
  if (from <= to) {
    try {
      prices.push(...(await priorBars()));
    } catch (error) {
      // When today's summary and its basis are verified, an optional history
      // failure cannot block the price used by the existing enrollment.
      if (
        !(error instanceof DailyPriceFailure) ||
        !latestVerified ||
        !latest ||
        split
      )
        throw error;
      backfillFailure = {
        reason: error.reason,
        ...(error.httpStatus ? { httpStatus: error.httpStatus } : {}),
      };
    }
  }
  if (latest && (!split || session < split)) prices.push(latest);
  if (
    !latestVerified &&
    session !== listing.firstSession &&
    (!split || listing.firstSession < split) &&
    !prices.some((p) => p.date === listing.firstSession)
  )
    prices.push(await close(listing.firstSession));
  if (!prices.length)
    throw new DailyPriceFailure(
      split ? "SPLITS" : "DAILY_CLOSE",
      split ? "split_basis" : "no_completed_session",
    );
  return {
    prices: prices.sort((a, b) => a.date.localeCompare(b.date)),
    backfillFailure,
  };
}

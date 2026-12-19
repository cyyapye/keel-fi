import { z } from "zod";
import { ShareBasisSchema } from "./valuation-record";
import { HttpsSourceUrlSchema } from "./source-url";

export const MarketQuoteSchema = z.object({
  id: z.string().min(1),
  ticker: z.string().min(1),
  venue: z.string().min(1),
  shareClass: z.string().min(1),
  shareBasis: ShareBasisSchema,
  date: z.iso.date(),
  priceMicros: z.number().int().positive().max(1_000_000_000_000),
  sourceUrl: HttpsSourceUrlSchema,
});
export const GpMarkPriceSchema = z.object({
  priceMicros: MarketQuoteSchema.shape.priceMicros,
  priceDate: z.iso.date().nullable(),
  sourceLabel: z.string().trim().min(1).max(500),
});

export const DailyPriceSchema = MarketQuoteSchema.pick({
  date: true,
  priceMicros: true,
});
export const ObservedDailyCloseSchema = DailyPriceSchema.extend({
  provider: z.enum(["Alpha Vantage", "Massive"]).default("Alpha Vantage"),
  verification: z.enum(["pending", "verified"]),
  exposureId: z.string().min(1),
  ticker: z.string().min(1),
});
export type ObservedDailyClose = z.infer<typeof ObservedDailyCloseSchema>;
export const CapturedPriceSchema = DailyPriceSchema.extend({
  massiveBar: z.literal(true).optional(),
});
const captureShape = z
  .object({
    instrument: z.string().min(1).max(200),
    observedAt: z.iso.datetime(),
    prices: CapturedPriceSchema.array().min(1).max(100),
  })
  .strict();
export const massiveEveningCron = "30 0,1 * * 2-6";
export function easternClock(now: Date) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/New_York",
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).format(now);
}
export function completedPriceDate(
  now: Date,
  provider: "Massive" | "Alpha Vantage",
) {
  const today = easternTradingDate(now);
  const published = provider === "Massive" && easternClock(now) >= "20:15";
  return (date: string) => date < today || (published && date === today);
}
function completedSessions(
  capture: z.infer<typeof captureShape>,
  provider: "Massive" | "Alpha Vantage",
) {
  if (!Number.isFinite(Date.parse(capture.observedAt))) return false;
  const completed = completedPriceDate(new Date(capture.observedAt), provider);
  return (
    capture.prices.every((row) => completed(row.date)) &&
    new Set(capture.prices.map((row) => row.date)).size ===
      capture.prices.length
  );
}
export const ProviderDailyCaptureSchema = captureShape.refine(
  (capture) => completedSessions(capture, "Massive"),
  "Expected unique completed sessions.",
);
// Cached replay is solely the original Alpha Vantage format. Reject all provider markers.
export const DailyPriceCaptureSchema = captureShape
  .extend({ prices: DailyPriceSchema.strict().array().min(1).max(100) })
  .refine(
    (capture) => completedSessions(capture, "Alpha Vantage"),
    "Expected unique completed sessions.",
  );
export const PriceDeploymentSha = z.string().regex(/^[a-f0-9]{40}$/u);
export const DailyPriceReceiptSchema = z.object({
  day: z.iso.date(),
  gitSha: PriceDeploymentSha.optional(),
  producer: z.enum(["cloudflare-cron", "cloudflare-operator"]).optional(),
  targetKey: z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .optional(),
  startedAt: z.iso.datetime().optional(),
  messageId: z.uuid().optional(),
  status: z.enum(["ready", "collecting", "current", "updated", "unavailable"]),
  reason: z.string().max(64).optional(),
  operation: z.string().max(32).optional(),
  httpStatus: z.number().int().min(100).max(599).optional(),
  providerNotice: z.string().max(512).optional(),
  provider: z.literal("Massive").optional(),
  backfillFailure: z
    .object({
      reason: z.string().max(64),
      httpStatus: z.number().int().min(100).max(599).optional(),
    })
    .optional(),
  providerRequests: z.number().int().min(0).max(5).optional(),
  expectedSession: z.iso.date().optional(),
  providerSession: z.iso.date().optional(),
  observedSession: z.iso.date().optional(),
  latestSession: z.iso.date().nullable().optional(),
  stage: z.string().max(80),
});

const personalPriceEnvelope = z.object({
  messageId: z.uuid(),
  requestedAt: z.iso.datetime(),
  targetKey: z.string().regex(/^[a-f0-9]{64}$/u),
  mode: z.enum(["collect", "replay"]),
  instrument: z.string().min(1).max(200),
});
export const PersonalPriceMessage = z.discriminatedUnion("type", [
  personalPriceEnvelope
    .extend({
      type: z.literal("personal_daily_price_recovery"),
      mode: z.literal("collect"),
      gitSha: PriceDeploymentSha,
      expectedSession: z.iso.date(),
    })
    .strict(),
  personalPriceEnvelope
    .extend({ type: z.literal("personal_daily_price_claim") })
    .strict(),
  personalPriceEnvelope
    .extend({
      type: z.literal("personal_daily_price_delivery"),
      gitSha: PriceDeploymentSha,
      capture: DailyPriceCaptureSchema,
    })
    .strict(),
  personalPriceEnvelope
    .extend({
      type: z.literal("personal_daily_price_failure"),
      gitSha: PriceDeploymentSha,
      operation: z.enum(["SPLITS", "TIME_SERIES_DAILY", "capture"]),
      reason: z.enum([
        "transport",
        "http",
        "body",
        "notice",
        "burst",
        "quota",
        "rate_limit_notice",
        "key",
        "subscription",
        "invalid_data",
        "history_limit",
        "no_completed_session",
        "unavailable",
      ]),
      httpStatus: z.number().int().min(100).max(599).optional(),
    })
    .strict(),
]);
export const massiveRequestWindowMs = 60_000;
export const priceWindowKey = (mode: "collect" | "replay" | "recovery") =>
  mode === "collect"
    ? "personal-market/massive-daily-window"
    : mode === "recovery"
      ? "personal-market/massive-daily-recovery"
      : "personal-market/daily-replay";

export type DailyPrice = z.infer<typeof DailyPriceSchema>;

export function easternTradingDate(now: Date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export type MarketQuote = z.infer<typeof MarketQuoteSchema>;
export const CloseProxyBasisSchema = z.discriminatedUnion("method", [
  z.object({
    method: z.literal("indicative_shares"),
    sharesKey: z.string().min(1),
  }),
  z.object({
    method: z.literal("price_change"),
    startMinor: z.number().int().safe().positive(),
    valueDate: z.iso.date().nullable(),
    sourceLabel: z.string().min(1),
    startDate: z.iso.date(),
    startPriceMicros: MarketQuoteSchema.shape.priceMicros,
    shareBasis: ShareBasisSchema,
    sharesKey: z.string().min(1),
  }),
]);
export type CloseProxyBasis = z.infer<typeof CloseProxyBasisSchema>;
export const MarketReviewSchema = z.object({
  exposureId: z.string(),
  name: z.string(),
  quote: MarketQuoteSchema,
  firstDate: z.iso.date(),
  firstPriceMicros: MarketQuoteSchema.shape.priceMicros,
  read: z.boolean(),
  readVersion: z.number().int().nonnegative(),
  version: z.number().int(),
  choice: z.enum(["follow", "keep"]).nullable(),
  token: z.string(),
  renewalCount: z.number().int().positive().optional(),
  positions: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      valueMinor: z.number().int().safe(),
      quantityMicros: z.number().int().safe().nullable(),
      proxyBasis: CloseProxyBasisSchema.optional(),
      privateClasses: z.array(z.string().min(1)).optional(),
      previousSource: z.string().optional(),
      latestGpPrice: GpMarkPriceSchema.optional(),
      previousMinor: z.number().int().safe().nullable(),
      enrolled: z.boolean(),
    }),
  ),
});
export const MarketCloseReadSchema = z.object({
  reviews: MarketReviewSchema.array(),
  observations: ObservedDailyCloseSchema.array(),
});
export type MarketReview = z.infer<typeof MarketReviewSchema>;
export const MarketDecisionInput = z
  .object({
    requestId: z.uuid(),
    token: z.string().min(1).max(128),
    choice: z.enum(["follow", "keep"]),
    acceptProxyBasis: z.literal(true).optional(),
    scope: z.literal("active").optional(),
  })
  .strict();

export const PersonalListingSchema = z
  .object({
    company: z.string().trim().min(1).max(120),
    ticker: z.string().regex(/^[A-Z][A-Z0-9.-]{0,11}$/u),
    issuerId: z.string().regex(/^\d{10}$/u),
    venue: z.enum(["Nasdaq", "NYSE"]),
    shareClass: z.string().trim().min(1).max(80),
    firstSession: z.iso.date(),
    identitySourceUrl: HttpsSourceUrlSchema,
  })
  .strict();
export type PersonalListing = z.infer<typeof PersonalListingSchema>;

export const PreviewPersonalFeedSchema = z
  .object({
    apiKey: z.string().trim().min(1).max(256),
    exposureId: z.uuid(),
    householdId: z.string().min(1).max(256),
    basisKey: ShareBasisSchema.shape.key,
    listing: PersonalListingSchema,
  })
  .strict();

// Bind a queue admission to the reviewed target across secret rotations and deployments.
export async function personalPriceTargetKey(
  config: Omit<z.infer<typeof PreviewPersonalFeedSchema>, "apiKey">,
) {
  const { householdId, exposureId, basisKey, listing } = config;
  const bytes = new TextEncoder().encode(
    JSON.stringify([
      householdId,
      exposureId,
      basisKey,
      listing.company,
      listing.issuerId,
      listing.venue,
      listing.ticker,
      listing.shareClass,
      listing.firstSession,
      listing.identitySourceUrl,
    ]),
  );
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
}

export function alphaVantageDailyUrl(ticker: string): string {
  const url = new URL("https://www.alphavantage.co/query");
  url.search = new URLSearchParams({
    function: "TIME_SERIES_DAILY",
    symbol: ticker,
  }).toString();
  return url.toString();
}

export function massiveDailyUrl(ticker: string, date: string) {
  return `https://api.massive.com/v1/open-close/${encodeURIComponent(ticker)}/${date}?adjusted=false`;
}

export function massiveBarsUrl(ticker: string, from: string, to = from) {
  return `https://api.massive.com/v2/aggs/ticker/${encodeURIComponent(ticker)}/range/1/day/${from}/${to}?adjusted=false`;
}

export function dailyCloseProvider(
  quote: Pick<MarketQuote, "ticker" | "date" | "sourceUrl">,
) {
  return quote.sourceUrl === alphaVantageDailyUrl(quote.ticker)
    ? "Alpha Vantage"
    : quote.sourceUrl === massiveDailyUrl(quote.ticker, quote.date) ||
        quote.sourceUrl === massiveBarsUrl(quote.ticker, quote.date)
      ? "Massive"
      : undefined;
}

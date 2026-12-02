import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import {
  DailyPriceCaptureSchema,
  PreviewPersonalFeedSchema,
  PersonalPriceMessage,
  priceWindowKey,
} from "../packages/domain/src/market-close";
import {
  DailyPriceFailure,
  fetchDailyPrices,
} from "../packages/connectors/src/alpha-vantage-daily";
import { personalInstrument } from "../packages/database/src/personal-daily-closes";
import { createCloudflareQueueRecoveryClient } from "./ingestion-dlq-redrive";

const configSchema = z.object({
  GITHUB_REF: z.literal("refs/heads/main"),
  GITHUB_SHA: z.string().regex(/^[a-f0-9]{40}$/u),
  CLOUDFLARE_ACCOUNT_ID: z.string().regex(/^[a-f0-9]{32}$/u),
  CLOUDFLARE_API_TOKEN: z.string().min(1),
  KEEL_PREVIEW_QUEUE: z.string().min(1),
  KEEL_PREVIEW_R2_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u),
  KEEL_PRICE_MODE: z.enum(["collect", "replay"]).default("collect"),
  KEEL_PREVIEW_ALPHA_VANTAGE_PERSONAL_FEED: z.string().min(1),
  KEEL_PREVIEW_DAILY_PRICE_CAPTURE: z.string().max(16000).optional(),
});
const receiptSchema = z.object({
  day: z.iso.date(),
  messageId: z.uuid().optional(),
  status: z.enum(["ready", "current", "updated", "unavailable"]),
  stage: z.string().max(80),
});
type Message = z.infer<typeof PersonalPriceMessage>;
type Receipt = z.infer<typeof receiptSchema>;
type ReadReceipt = () => Promise<Receipt | null>;
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function publishDailyPrices(
  scope: Pick<
    Message,
    "messageId" | "requestedAt" | "gitSha" | "mode" | "instrument"
  >,
  send: (message: Message) => Promise<void>,
  read: ReadReceipt,
  capture: () => Promise<z.infer<typeof DailyPriceCaptureSchema>>,
  delay = sleep,
) {
  const day = scope.requestedAt.slice(0, 10);
  async function waitFor(delivered: boolean) {
    // Queue delivery and cold starts can lag the successful send.
    for (let index = 0; index < 8; index++) {
      if (index) await delay(8000);
      const state = await read();
      if (!state || state.day < day) continue;
      if (state.day !== day || state.messageId !== scope.messageId) {
        if (delivered) throw new Error("Price delivery lost its admission.");
        return "spent";
      }
      if (state.status === "unavailable")
        throw new Error("The Worker could not complete this price import.");
      if (!delivered || state.status !== "ready") return state.status;
    }
    throw new Error(
      "The price import was not acknowledged within its time budget.",
    );
  }
  await send({ ...scope, type: "personal_daily_price_claim" });
  const admitted = await waitFor(false);
  if (admitted !== "ready") return admitted;
  let observation: z.infer<typeof DailyPriceCaptureSchema>;
  try {
    if (new Date().toISOString().slice(0, 10) !== day)
      throw new Error("Price admission expired.");
    observation = DailyPriceCaptureSchema.parse(await capture());
    if (observation.instrument !== scope.instrument)
      throw new Error("Capture instrument mismatch.");
  } catch (error) {
    await send({
      ...scope,
      type: "personal_daily_price_failure",
      operation:
        error instanceof DailyPriceFailure ? error.operation : "capture",
      reason: error instanceof DailyPriceFailure ? error.reason : "unavailable",
      ...(error instanceof DailyPriceFailure &&
        error.httpStatus !== undefined && { httpStatus: error.httpStatus }),
    });
    throw new Error("The price source did not produce a verified capture.");
  }
  await send({
    ...scope,
    type: "personal_daily_price_delivery",
    capture: observation,
  });
  return waitFor(true);
}

async function main() {
  if (!process.env.KEEL_PREVIEW_ALPHA_VANTAGE_PERSONAL_FEED) {
    if (process.env.GITHUB_EVENT_NAME === "schedule") return;
    throw new Error("Daily prices are not configured.");
  }
  const config = configSchema.parse(process.env);
  const { listing, apiKey } = PreviewPersonalFeedSchema.parse(
    JSON.parse(config.KEEL_PREVIEW_ALPHA_VANTAGE_PERSONAL_FEED),
  );
  const mode = config.KEEL_PRICE_MODE,
    instrument = personalInstrument(listing);
  const client = createCloudflareQueueRecoveryClient({
    accountId: config.CLOUDFLARE_ACCOUNT_ID,
    apiToken: config.CLOUDFLARE_API_TOKEN,
  });
  const queueId = await client.resolveQueueId(config.KEEL_PREVIEW_QUEUE);
  const url = `https://api.cloudflare.com/client/v4/accounts/${config.CLOUDFLARE_ACCOUNT_ID}/r2/buckets/${config.KEEL_PREVIEW_R2_BUCKET}/objects/${priceWindowKey(mode)}`;
  const result = await publishDailyPrices(
    {
      mode,
      instrument,
      gitSha: config.GITHUB_SHA,
      messageId: crypto.randomUUID(),
      requestedAt: new Date().toISOString(),
    },
    (message) => client.push(queueId, message),
    async () => {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${config.CLOUDFLARE_API_TOKEN}` },
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("Private price receipt read failed.");
      const body = await response.text();
      if (body.length > 2048) throw new Error("Invalid price receipt.");
      // The original producer wrote a plain UTC date when it spent its slot.
      const legacy = z.iso.date().safeParse(body);
      if (legacy.success)
        return { day: legacy.data, status: "unavailable", stage: "admission" };
      return receiptSchema.parse(JSON.parse(body));
    },
    async () => {
      if (mode === "replay")
        return DailyPriceCaptureSchema.parse(
          JSON.parse(config.KEEL_PREVIEW_DAILY_PRICE_CAPTURE ?? "null"),
        );
      const observed = new Date();
      return {
        instrument,
        observedAt: observed.toISOString(),
        prices: await fetchDailyPrices(
          listing.ticker,
          apiKey,
          observed,
          listing.firstSession,
          "preview",
        ),
      };
    },
  );
  console.log(
    result === "spent"
      ? "The daily slot was already used."
      : "The Worker acknowledged the price import.",
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch(() => {
    console.error(
      "Preview daily prices failed. Inspect the private price receipt.",
    );
    process.exitCode = 1;
  });
}

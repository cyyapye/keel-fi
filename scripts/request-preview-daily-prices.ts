import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import {
  DailyPriceCaptureSchema,
  PreviewPersonalFeedSchema,
  type PersonalPriceMessage,
  DailyPriceReceiptSchema,
  priceWindowKey,
  personalPriceTargetKey,
} from "../packages/domain/src/market-close";
import {
  DailyPriceFailure,
  fetchDailyPrices,
} from "../packages/connectors/src/alpha-vantage-daily";
import { personalInstrument } from "../packages/database/src/personal-daily-closes";
import { createCloudflareQueueRecoveryClient } from "./ingestion-dlq-redrive";

const configSchema = z.object({
  GITHUB_REF: z.literal("refs/heads/main"),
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
type Message = z.infer<typeof PersonalPriceMessage>;
type Receipt = z.infer<typeof DailyPriceReceiptSchema>;
type ReadReceipt = () => Promise<Receipt | null>;
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function publishDailyPrices(
  scope: Pick<
    Message,
    "messageId" | "requestedAt" | "targetKey" | "mode" | "instrument"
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
      if (!delivered || state.status !== "ready") return state;
    }
    throw new Error(
      "The price import was not acknowledged within its time budget.",
    );
  }
  await send({ ...scope, type: "personal_daily_price_claim" });
  const admitted = await waitFor(false);
  if (admitted === "spent") return admitted;
  if (admitted.status !== "ready") return admitted.status;
  if (!admitted.gitSha)
    throw new Error("Missing admitted deployment revision.");
  const gitSha = admitted.gitSha;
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
      gitSha,
      operation:
        error instanceof DailyPriceFailure ? error.operation : "capture",
      reason: error instanceof DailyPriceFailure ? error.reason : "unavailable",
      ...(error instanceof DailyPriceFailure &&
        error.httpStatus !== undefined && { httpStatus: error.httpStatus }),
    });
    throw new Error("The price source did not produce a verified capture.", {
      cause: error,
    });
  }
  await send({
    ...scope,
    type: "personal_daily_price_delivery",
    gitSha,
    capture: observation,
  });
  const completed = await waitFor(true);
  if (completed === "spent")
    throw new Error("Price delivery lost its admission.");
  return completed.status;
}

async function main() {
  if (!process.env.KEEL_PREVIEW_ALPHA_VANTAGE_PERSONAL_FEED) {
    if (process.env.GITHUB_EVENT_NAME === "schedule") return;
    throw new Error("Daily prices are not configured.");
  }
  const config = configSchema.parse(process.env);
  const feed = PreviewPersonalFeedSchema.parse(
    JSON.parse(config.KEEL_PREVIEW_ALPHA_VANTAGE_PERSONAL_FEED),
  );
  const { listing, apiKey } = feed;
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
      targetKey: await personalPriceTargetKey(feed),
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
      return DailyPriceReceiptSchema.parse(JSON.parse(body));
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

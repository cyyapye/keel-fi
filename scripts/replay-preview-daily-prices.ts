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
import { personalInstrument } from "../packages/database/src/personal-daily-closes";
import { createCloudflareQueueRecoveryClient } from "./ingestion-dlq-redrive";

const configSchema = z.object({
  CLOUDFLARE_ACCOUNT_ID: z.string().regex(/^[a-f0-9]{32}$/u),
  CLOUDFLARE_API_TOKEN: z.string().min(1),
  KEEL_PREVIEW_QUEUE: z.string().min(1),
  KEEL_PREVIEW_R2_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u),
  KEEL_PREVIEW_PRICE_TARGET: z.string().min(1),
  KEEL_PREVIEW_DAILY_PRICE_CAPTURE: z.string().min(1).max(16000),
});
type Message = z.infer<typeof PersonalPriceMessage>;
type Receipt = z.infer<typeof DailyPriceReceiptSchema>;
type ReadReceipt = () => Promise<Receipt | null>;
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function replayDailyPrices(
  scope: Pick<
    Message,
    "messageId" | "requestedAt" | "targetKey" | "instrument"
  >,
  send: (message: Message) => Promise<void>,
  read: ReadReceipt,
  capture: z.infer<typeof DailyPriceCaptureSchema>,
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
      if (state.status === "current" || state.status === "updated")
        return state;
      if (state.status !== "ready") throw new Error("Invalid replay receipt.");
      if (!delivered) return state;
    }
    throw new Error(
      "The price import was not acknowledged within its time budget.",
    );
  }
  const observation = DailyPriceCaptureSchema.parse(capture);
  if (observation.instrument !== scope.instrument)
    throw new Error("Capture instrument mismatch.");
  await send({ ...scope, mode: "replay", type: "personal_daily_price_claim" });
  const admitted = await waitFor(false);
  if (admitted === "spent") return admitted;
  if (admitted.status !== "ready") return admitted.status;
  if (!admitted.gitSha)
    throw new Error("Missing admitted deployment revision.");
  const gitSha = admitted.gitSha;
  await send({
    ...scope,
    type: "personal_daily_price_delivery",
    mode: "replay",
    gitSha,
    capture: observation,
  });
  const completed = await waitFor(true);
  if (completed === "spent")
    throw new Error("Price delivery lost its admission.");
  return completed.status;
}

async function main() {
  const config = configSchema.parse(process.env);
  const feed = PreviewPersonalFeedSchema.omit({ apiKey: true }).parse(
    JSON.parse(config.KEEL_PREVIEW_PRICE_TARGET),
  );
  const instrument = personalInstrument(feed.listing);
  const client = createCloudflareQueueRecoveryClient({
    accountId: config.CLOUDFLARE_ACCOUNT_ID,
    apiToken: config.CLOUDFLARE_API_TOKEN,
  });
  const queueId = await client.resolveQueueId(config.KEEL_PREVIEW_QUEUE);
  const url = `https://api.cloudflare.com/client/v4/accounts/${config.CLOUDFLARE_ACCOUNT_ID}/r2/buckets/${config.KEEL_PREVIEW_R2_BUCKET}/objects/${priceWindowKey("replay")}`;
  const result = await replayDailyPrices(
    {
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
      return DailyPriceReceiptSchema.parse(JSON.parse(body));
    },
    DailyPriceCaptureSchema.parse(
      JSON.parse(config.KEEL_PREVIEW_DAILY_PRICE_CAPTURE),
    ),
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

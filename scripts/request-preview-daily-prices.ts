import { z } from "zod";
import { createCloudflareQueueRecoveryClient } from "./ingestion-dlq-redrive";
import { PersonalPriceRefreshMessage } from "../apps/api/src/personal-price-schedule";

const config = z
  .object({
    GITHUB_REF: z.literal("refs/heads/main"),
    GITHUB_SHA: PersonalPriceRefreshMessage.shape.gitSha,
    CLOUDFLARE_ACCOUNT_ID: z.string().min(1),
    CLOUDFLARE_API_TOKEN: z.string().min(1),
    KEEL_PREVIEW_QUEUE: z.string().min(1),
  })
  .parse(process.env);
const client = createCloudflareQueueRecoveryClient({
  accountId: config.CLOUDFLARE_ACCOUNT_ID,
  apiToken: config.CLOUDFLARE_API_TOKEN,
});
await client.push(await client.resolveQueueId(config.KEEL_PREVIEW_QUEUE), {
  type: "personal_daily_price_refresh",
  gitSha: config.GITHUB_SHA,
  messageId: crypto.randomUUID(),
  requestedAt: new Date().toISOString(),
});
console.log("Requested the current UTC day's Preview price refresh.");

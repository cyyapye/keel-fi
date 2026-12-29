import { refreshPreviewDailyPrices } from "./personal-price-schedule";
import { startJobReceipt } from "./preview-job-receipts";
import { createApp } from "./app";
import { handleInvestmentSyncScheduled } from "./plaid-investments-schedule";
import { handlePortfolioWatchQueue } from "./portfolio-watch";
import { handlePortfolioWatchScheduled } from "./portfolio-watch-schedule";
import type { Env } from "./types";
import { hasRateLimits } from "./rate-limits";

const app = createApp();

async function handleScheduled(
  controller: ScheduledController,
  env: Env,
): Promise<void> {
  const receipt = startJobReceipt(controller, env);
  const workloads = await Promise.allSettled([
    refreshPreviewDailyPrices(controller, env),
    handleInvestmentSyncScheduled(controller, env, async (ids) =>
      (await receipt)?.manifest(ids),
    ),
    handlePortfolioWatchScheduled(controller, env),
  ]);
  await (await receipt)?.finish(...workloads);
  for (const workload of workloads) {
    if (workload.status === "rejected") throw workload.reason;
  }
}

export default {
  fetch(request: Request, env, ctx) {
    // Check at the actual Worker boundary, including the release health check.
    // Scheduled and queue deliveries are not public HTTP requests.
    if (env.ENVIRONMENT !== "local" && !hasRateLimits(env))
      return Response.json(
        {
          code: "data_unavailable",
          error: "Request admission is unavailable.",
        },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    return app.fetch(request, env, ctx);
  },
  queue: handlePortfolioWatchQueue,
  scheduled: handleScheduled,
} satisfies ExportedHandler<Env, unknown>;

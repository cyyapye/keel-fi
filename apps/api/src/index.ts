import { refreshPreviewDailyPrices } from "./personal-price-schedule";
import { createApp } from "./app";
import { handleInvestmentSyncScheduled } from "./plaid-investments-schedule";
import { handlePortfolioWatchQueue } from "./portfolio-watch";
import { handlePortfolioWatchScheduled } from "./portfolio-watch-schedule";
import type { Env } from "./types";

const app = createApp();

async function handleScheduled(
  controller: ScheduledController,
  env: Env,
): Promise<void> {
  const workloads = await Promise.allSettled([
    refreshPreviewDailyPrices(controller, env),
    handleInvestmentSyncScheduled(controller, env),
    handlePortfolioWatchScheduled(controller, env),
  ]);
  for (const workload of workloads) {
    if (workload.status === "rejected") throw workload.reason;
  }
}

export default {
  fetch: app.fetch,
  queue: handlePortfolioWatchQueue,
  scheduled: handleScheduled,
} satisfies ExportedHandler<Env, unknown>;

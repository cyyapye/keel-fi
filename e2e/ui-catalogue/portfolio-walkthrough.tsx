import { SectionHeader } from "@keel/ui";
import { PerformanceSummary } from "../../apps/web/src/PortfolioSnapshot";
import { WealthChart } from "../../apps/web/src/WealthChart";
import { exampleHistory, performanceSnapshot } from "./portfolio-example";

export function PortfolioWalkthrough({ stepId }: { stepId: string }) {
  if (stepId === "portfolio-performance")
    return (
      /* @journey-screen portfolio-performance | Compare returns and inspect Performance basis */
      <section className="portfolio-snapshot" aria-label="Portfolio snapshot">
        <SectionHeader eyebrow="Current portfolio" title="Portfolio snapshot" />
        <PerformanceSummary snapshot={performanceSnapshot} />
      </section>
    );
  return (
    /* @journey-screen net-worth | Change timeframe and inspect a balance | ActionGroup Button ChartContainer Panel */
    <WealthChart loadHistory={exampleHistory} />
  );
}

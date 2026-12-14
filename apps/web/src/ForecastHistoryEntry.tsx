import { Stat, StatGroup } from "@keel/ui";
import type { ReactNode } from "react";
import { formatMoney } from "./format";

function amount(minor: number | bigint) {
  return formatMoney(minor).replace(/\.00$/u, "");
}

function forecastChange(current: number, prior: number | null) {
  if (prior === null) return "Baseline";
  if (prior === current) return "Unchanged";
  const delta = BigInt(current) - BigInt(prior);
  return `${delta > 0n ? "+" : ""}${amount(delta)} from ${amount(prior)}`;
}

export function ForecastHistoryEntry({
  version,
  name,
  change,
  p50Minor,
  priorP50Minor,
  metadata,
  children,
}: {
  version: number;
  name: string;
  change: string;
  p50Minor: number;
  priorP50Minor: number | null;
  metadata?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <article>
      <div className="history-rail" aria-hidden="true">
        <span>v{version}</span>
      </div>
      <div className="history-content">
        <header>
          <h2>
            {name}
            <span className="visually-hidden"> · Version {version}</span>
          </h2>
          <p>{change}</p>
        </header>
        <StatGroup className="history-metrics">
          <Stat
            as="div"
            variant="financial"
            label="Median forecast"
            value={amount(p50Minor)}
            detail={forecastChange(p50Minor, priorP50Minor)}
          />
          {children}
        </StatGroup>
        {metadata && <footer>{metadata}</footer>}
      </div>
    </article>
  );
}

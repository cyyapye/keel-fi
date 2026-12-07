import { DataItem, DataList, PageHeader } from "@keel/ui";
import { formatDate, formatMoney } from "../../apps/web/src/format";

export const statement = {
  id: "anthropic-alder-spv-i-quarterly-statement",
  issuer: "Anthropic",
  position: "Alder Access SPV I",
  source: "Fund administrator",
  title: "Quarterly administrator statement",
  effective: "2026-06-30",
  retrieved: "2026-07-08",
  current: formatMoney(1_800_000),
  document: {
    periodStart: "2026-04-01",
    currency: "USD",
    valueMinor: 2_000_000,
  },
};
export { alderWatchRoute as statementPath } from "./journey-status";
export const statementDocumentSuffix = "/statement";
export const reportedValue = formatMoney(statement.document.valueMinor);

export function DiscoveryStatement() {
  return (
    <article
      className="discovery-statement"
      aria-labelledby="statement-position"
    >
      <PageHeader
        title={statement.title}
        description="Fictional sample report"
      />
      <h2 id="statement-position">
        {statement.issuer} · {statement.position}
      </h2>
      <DataList layout="rows">
        <DataItem label="Prepared by" value={statement.source} />
        <DataItem
          label="Reporting period"
          value={
            formatDate(statement.document.periodStart) +
            " – " +
            formatDate(statement.effective)
          }
        />
        <DataItem
          label="Effective date"
          value={formatDate(statement.effective)}
        />
        <DataItem
          label="Reporting currency"
          value={statement.document.currency}
        />
        <DataItem label="Reported position value" value={reportedValue} />
      </DataList>
    </article>
  );
}

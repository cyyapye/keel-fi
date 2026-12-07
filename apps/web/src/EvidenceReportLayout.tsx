import type {
  EvidenceInboxItem,
  SignalReconciliationGroup,
} from "@keel/domain";
import { Badge, PageHeader, TextLink, ValueChange } from "@keel/ui";
import type { ReactNode } from "react";
import { StatementCitation } from "./StatementCitation";
import { formatDate, formatProbability } from "./format";

export type MappedStatement = {
  position: string;
  title: string;
  href?: string;
};

export function EvidenceInboxHeader({
  pendingCount,
  description = "External signals become proposals. You decide what enters the accepted record or a scenario.",
}: {
  pendingCount: number;
  description?: string;
}) {
  return (
    <PageHeader
      eyebrow="Review before change"
      title="Evidence Inbox"
      description={description}
      actions={
        <Badge tone="accent">
          {pendingCount} {"pending"}
        </Badge>
      }
    />
  );
}

export function EvidenceReportLayout({
  id,
  item,
  statusLabel,
  pending,
  reconciliation,
  position,
  children,
}: {
  id: string;
  item: EvidenceInboxItem;
  statusLabel: string;
  pending: boolean;
  position?: string | undefined;
  children: ReactNode;
  reconciliation?:
    | {
        relationship: SignalReconciliationGroup["reports"][number]["relationship"];
        reviewOrder: number;
      }
    | undefined;
}) {
  return (
    <article className="evidence-card" id={id} tabIndex={-1}>
      <header>
        <div className="evidence-icon">E</div>
        <div>
          {reconciliation !== undefined && (
            <p className="evidence-reconciliation-order">
              Report {reconciliation.reviewOrder} ·{" "}
              {
                {
                  corroborating: "Corroborates",
                  conflicting: "Conflicts",
                  superseded: "Superseded",
                  unconfirmed: "Unconfirmed",
                }[reconciliation.relationship]
              }
            </p>
          )}
          <p className="eyebrow">
            {!position && item.companyName + " · "}
            {item.eventType.replaceAll("_", " ")}
          </p>
          <h2>{position ?? item.headline}</h2>
        </div>
        <Badge tone={pending ? "accent" : "neutral"}>{statusLabel}</Badge>
      </header>
      {children}
    </article>
  );
}

export function EvidenceReportBody({
  item,
  sourceHref,
  statement,
  impact,
  children,
}: {
  item: EvidenceInboxItem;
  sourceHref?: string | undefined;
  statement?: MappedStatement | undefined;
  impact?: ReactNode;
  children: ReactNode;
}) {
  if (statement) {
    return (
      <div className="mapped-position-facts">
        {children}
        <StatementCitation
          title={statement.title}
          href={statement.href}
          effectiveDate={item.effectiveDate}
          retrievedAt={item.detectedAt}
        />
        {impact}
      </div>
    );
  }
  return (
    <div className="evidence-body">
      <div className="evidence-sources">
        <span>Supporting source</span>
        {item.sources.map((source) => (
          <strong key={source}>▣ {source}</strong>
        ))}
        {item.sourceUrl !== null && (
          <TextLink
            className="evidence-source-link"
            href={sourceHref ?? item.sourceUrl}
            rel="noreferrer"
            target="_blank"
          >
            Open official source
          </TextLink>
        )}
        <small>
          Effective {formatDate(item.effectiveDate)} · Retrieved{" "}
          {formatDate(item.detectedAt)}
        </small>
        {item.financingFacts !== null && (
          <small>
            {formatProbability(item.confidencePpm)} source reliability
            {item.modelConfidencePpm === null
              ? ""
              : ` · ${formatProbability(item.modelConfidencePpm)} classification confidence`}
          </small>
        )}
      </div>
      {children}
      {impact}
    </div>
  );
}

export function EvidenceValueChange({
  before,
  reported,
  label = "Proposed change",
  comparison,
  detail,
}: {
  before: string;
  reported: string;
  label?: string;
  comparison?: "proposed" | "applied" | undefined;
  detail?: string;
}) {
  return (
    <div className="proposed-change">
      <span>{label}</span>
      {comparison ? (
        <ValueChange
          before={before}
          after={reported}
          beforeLabel={
            comparison === "applied" ? "Previous value" : "Current value"
          }
          afterLabel={
            comparison === "applied" ? "Applied value" : "Reported value"
          }
        />
      ) : (
        <div>
          <del>{before}</del>
          <i>→</i>
          <ins>{reported}</ins>
        </div>
      )}
      {detail && <small>{detail}</small>}
    </div>
  );
}

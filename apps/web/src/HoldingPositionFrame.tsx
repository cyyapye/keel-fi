import type { ComponentProps, ReactNode, Ref } from "react";
import { Stat, InfoTip, TextLink } from "@keel/ui";

import { formatDate } from "./format";

export function HoldingPositionBack({
  children,
  ...props
}: ComponentProps<typeof TextLink>) {
  return (
    <div className="holding-detail-back">
      <TextLink {...props}>{children}</TextLink>
    </div>
  );
}

export function HoldingPositionFrame({
  title,
  metadata,
  link,
  kind = "spv",
  headingRef,
  headerDetails,
  children,
}: {
  title: string;
  metadata: ReactNode;
  link: ReactNode;
  kind?: "spv" | "brokerage";
  headingRef?: Ref<HTMLHeadingElement>;
  headerDetails?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      className={`holding-detail-workspace ${kind}-holding`}
      aria-labelledby="holding-detail-title"
    >
      <header className="holding-detail-heading">
        <div className="holding-detail-title">
          <h2 id="holding-detail-title" ref={headingRef} tabIndex={-1}>
            {title}
          </h2>
          {link}
        </div>
        <p className="holding-metadata">{metadata}</p>
        {headerDetails}
      </header>
      {children}
    </section>
  );
}

export function HoldingPositionSummary({ children }: { children: ReactNode }) {
  return (
    <section aria-label="Position summary" className="holding-value-summary">
      {children}
    </section>
  );
}

export function HoldingValueMetric({
  label,
  amount,
  approximate,
  action,
  info,
  children,
}: {
  label: string;
  amount: ReactNode;
  approximate?: boolean;
  action?: ReactNode;
  info?: string | undefined;
  children?: ReactNode;
}) {
  return (
    <div className="holding-value-metric" role="group" aria-label={label}>
      <div className="holding-metric-heading">
        {info ? (
          <div className="holding-metric-label">
            <p>{label}</p>
            <InfoTip label={info}>{info}</InfoTip>
          </div>
        ) : (
          <p>{label}</p>
        )}
        {action}
      </div>
      <strong className="holding-value-amount">
        {approximate && "≈"}
        {amount}
      </strong>
      {children}
    </div>
  );
}

export function HoldingPriceSource({
  label,
  value,
  date,
  source,
  perShare,
  live,
}: {
  label: string;
  value: string;
  date: string | null;
  source: string;
  perShare?: boolean;
  live?: boolean;
}) {
  return (
    <Stat
      variant="financial"
      aria-label={label}
      label={label}
      value={
        perShare ? (
          <>
            {value}
            <wbr />
            /share
          </>
        ) : (
          value
        )
      }
      aria-live={live ? "polite" : undefined}
      aria-atomic={live || undefined}
      detail={
        date || source ? (
          <>
            {date ? (
              <time dateTime={date}>{formatDate(date)}</time>
            ) : (
              "Date unavailable"
            )}
            {source && " · "}
            {source}
          </>
        ) : undefined
      }
    />
  );
}

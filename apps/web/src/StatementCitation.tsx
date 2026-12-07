import { Text, TextLink } from "@keel/ui";
import { formatDate } from "./format";
import "./statement-citation.css";

export function StatementCitation({
  title,
  href,
  effectiveDate,
  retrievedAt,
}: {
  title: string;
  href?: string | null | undefined;
  effectiveDate: string;
  retrievedAt?: string | null | undefined;
}) {
  return (
    <div className="statement-citation">
      <div className="statement-citation__source">
        {href ? (
          <TextLink href={href} target="_blank" rel="noreferrer">
            {title}
            <span className="visually-hidden"> (opens in a new tab)</span>
          </TextLink>
        ) : (
          <Text variant="primary">{title}</Text>
        )}
        <Text>
          Effective{" "}
          <time dateTime={effectiveDate}>{formatDate(effectiveDate)}</time>
        </Text>
      </div>
      {retrievedAt && (
        <Text variant="supporting">
          Retrieved{" "}
          <time dateTime={retrievedAt}>{formatDate(retrievedAt)}</time>
        </Text>
      )}
    </div>
  );
}

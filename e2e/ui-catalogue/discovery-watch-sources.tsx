import { PageHeader, Text } from "@keel/ui";
import { formatDate } from "../../apps/web/src/format";
import { statement, statementDocumentSuffix } from "./discovery-statement";

const notices = [
  {
    id: "harbor-clinic",
    issuer: "Harbor Health Systems",
    source: "Company bulletin",
    headline: "Eastside clinic opens for appointments",
    published: "2026-06-26",
    body: "The new Eastside clinic is accepting appointments for primary care. Patients can request a first visit beginning June 29.",
  },
  {
    id: "birch-meeting",
    issuer: "Birch Grove Fund II",
    source: "Investor notice",
    headline: "Annual investor meeting moves to September",
    published: "2026-06-23",
    body: "The annual investor meeting has moved to September 17. The fund administrator will circulate the agenda ahead of the meeting.",
  },
];

type DiscoveryWatchItem = {
  id: string;
  issuer: string;
  source: string;
  headline: string;
  date: string;
  documentSuffix?: string;
  review: boolean;
};

export const discoveryWatchFeed: readonly DiscoveryWatchItem[] = [
  {
    id: statement.id,
    issuer: statement.issuer,
    source: statement.source,
    headline: statement.position + " · Quarterly statement",
    date: "Effective " + formatDate(statement.effective),
    documentSuffix: statementDocumentSuffix,
    review: true,
  },
  ...notices.map((notice) => ({
    ...notice,
    date: "Published " + formatDate(notice.published),
    documentSuffix: "/source/" + notice.id,
    review: false,
  })),
];

export function findDiscoveryWatchNotice(suffix: string) {
  return notices.find((notice) => suffix === "/source/" + notice.id);
}

export function DiscoveryWatchNotice({
  notice,
}: {
  notice: NonNullable<ReturnType<typeof findDiscoveryWatchNotice>>;
}) {
  return (
    <article className="discovery-statement">
      <PageHeader
        title={notice.headline}
        description="Fictional sample update"
      />
      <h2>{notice.issuer}</h2>
      <Text variant="supporting">
        {notice.source} · Published {formatDate(notice.published)}
      </Text>
      <Text variant="body">{notice.body}</Text>
    </article>
  );
}

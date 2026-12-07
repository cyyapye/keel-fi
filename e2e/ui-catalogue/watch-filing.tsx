import type { ReactNode } from "react";
import { WatchReportRow } from "../../apps/web/src/WatchReportRow";

export function SampleWatchFiling({
  company = "Cedar Robotics",
  action,
}: {
  company?: string;
  action: ReactNode;
}) {
  return (
    <WatchReportRow
      company="Cedar Robotics"
      source="SEC filing"
      headline={
        company === "Cedar Robotics"
          ? "Cedar Robotics files for an IPO"
          : "Sample IPO filing · Cedar Robotics"
      }
      link={{
        href: "/ui/sources/cedar-robotics-s1.html",
        kind: "document",
      }}
      summary="Class A shares"
      dates={
        <>
          Filed <time dateTime="2026-05-12">May 12, 2026</time>
        </>
      }
      actions={action}
    />
  );
}

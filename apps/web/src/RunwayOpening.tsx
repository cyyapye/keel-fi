import { useState } from "react";
import { ActionGroup, Button, RecordGroup, RecordRow } from "@keel/ui";
import type { Report, Settings, RunwaySource } from "@keel/domain/runway";
import { formatDate, formatMoney } from "./format";

export function RunwayOpening({
  source,
  p,
  result,
}: {
  source: RunwaySource;
  p: Settings;
  result: Pick<Report, "openingCapital">;
}) {
  const [page, setPage] = useState(0);
  const all = [...source.assets, ...p.additions];
  const capital = new Map(result.openingCapital.map((a) => [a.id, a]));
  const start = Math.min(page, Math.max(0, Math.ceil(all.length / 8) - 1));
  const pre = p.events.filter((e) => e.date < p.start);
  const total = (type: "income" | "expense") =>
    formatMoney(
      pre.filter((e) => e.type === type).reduce((sum, e) => sum + e.amount, 0),
    );
  return (
    <>
      <p>
        {p.growthFrom === "valuation" && source.observed
          ? "Equity growth from " +
            source.observed.slice(0, 7) +
            " close · Cash and spending from " +
            formatDate(p.start)
          : "Start and growth · " + formatDate(p.start)}
      </p>
      {pre.length > 0 && (
        <p>
          Before start · {total("income")} in · {total("expense")} out
        </p>
      )}
      <p>Opening assets before setup and rent</p>
      {all.length > 8 && (
        <ActionGroup>
          <Button onClick={() => setPage(start - 1)} disabled={!start}>
            Previous assets
          </Button>
          <span>
            {start + 1} / {Math.ceil(all.length / 8)}
          </span>
          <Button
            disabled={(start + 1) * 8 >= all.length}
            onClick={() => setPage(start + 1)}
          >
            Next assets
          </Button>
        </ActionGroup>
      )}
      {!!all.length && (
        <RecordGroup>
          {all.slice(start * 8, start * 8 + 8).map((a) => {
            const opening = capital.get(a.id);
            const reason =
              a.excluded ??
              (a.value === null ? "Missing value" : "Outside benchmark");
            return (
              <RecordRow
                key={a.id}
                title={a.name}
                detail={[
                  a.account === a.name ? null : a.account,
                  a.observed,
                  opening
                    ? opening.net === null
                      ? "Locked at start"
                      : opening.net === opening.value
                        ? "Available"
                        : formatMoney(opening.net) + " net"
                    : reason,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                value={opening ? formatMoney(opening.value) : "Excluded"}
              />
            );
          })}
        </RecordGroup>
      )}
    </>
  );
}

export function RunwayChanges({
  before,
  after,
}: {
  before: RunwaySource;
  after: RunwaySource;
}) {
  const [page, setPage] = useState(0);
  const old = new Map(before.assets.map((a) => [a.id, a]));
  const next = new Map(after.assets.map((a) => [a.id, a]));
  const changed = [...new Set([...old.keys(), ...next.keys()])].filter(
    (id) => JSON.stringify(old.get(id)) !== JSON.stringify(next.get(id)),
  );
  if (!changed.length) return null;
  const offset = Math.min(page, Math.ceil(changed.length / 8) - 1);
  const label = (a: RunwaySource["assets"][number] | undefined) =>
    !a
      ? "Absent"
      : (a.value === null ? "Value unknown" : formatMoney(a.value)) +
        (a.excluded ? " · " + a.excluded : "");
  return (
    <>
      {changed.length > 8 && (
        <ActionGroup>
          <Button disabled={!offset} onClick={() => setPage(offset - 1)}>
            Previous changes
          </Button>
          <span>
            {offset + 1} / {Math.ceil(changed.length / 8)}
          </span>
          <Button
            disabled={(offset + 1) * 8 >= changed.length}
            onClick={() => setPage(offset + 1)}
          >
            Next changes
          </Button>
        </ActionGroup>
      )}
      <RecordGroup>
        {changed.slice(offset * 8, offset * 8 + 8).map((id) => {
          const a = old.get(id),
            b = next.get(id);
          const asset = (b ?? a)!;
          return (
            <RecordRow
              key={id}
              title={asset.name}
              detail={asset.account + " · " + label(a) + " → " + label(b)}
            />
          );
        })}
      </RecordGroup>
    </>
  );
}

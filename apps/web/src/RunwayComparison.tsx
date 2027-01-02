import { useMemo, useState } from "react";
import { Button, RecordGroup, RecordRow } from "@keel/ui";
import {
  calendar,
  checkPlan,
  ledger,
  market,
  rebaseSettings,
  type RunwayList,
  type RunwaySource,
  type Report,
  type Settings,
} from "@keel/domain/runway";
import { formatDate } from "./format";
import { Choice } from "./RunwayFields";
import { RunwayChanges, RunwayOpening } from "./RunwayOpening";

type Comparison = {
  source: RunwaySource;
  other: RunwayList;
  p: Settings;
  result: Report;
};
function compare({ source, other, p, result }: Comparison) {
  const next = other.source;
  const draft = rebaseSettings(source, next, p);
  const trial = (s: RunwaySource, plan: Settings) => {
    if (s.problems.length) return null;
    try {
      checkPlan(s, plan);
      // Keep the full horizon, including unpaid bills after diversification.
      const flows = calendar(s, plan);
      const reprice =
        plan === draft &&
        (p.includedDebts.length > 0 ||
          JSON.stringify(s.debts) !== JSON.stringify(source.debts));
      const required = reprice
        ? market(plan, flows.months, plan.paths, false).required
        : result.required;
      return ledger(s, plan, flows, required);
    } catch (e) {
      if (e instanceof RangeError) return null;
      throw e;
    }
  };
  const dated = { ...source, observed: next.observed };
  const byId = new Map(next.assets.map((a) => [a.id, a]));
  // Isolate price changes on the original simulated inventory. Never
  // assign access to the replacement, or use an excluded mark.
  let changes = 0;
  const assets = source.assets.map((a) => {
    const b = byId.get(a.id);
    if (
      !b ||
      a.excluded ||
      b.excluded ||
      a.value === null ||
      b.value === null ||
      a.value === b.value ||
      a.kind !== b.kind ||
      a.account !== b.account ||
      a.company !== b.company
    )
      return a;
    changes++;
    return { ...a, value: b.value };
  });
  return {
    draft,
    clock: trial(dated, p),
    marks: changes ? trial({ ...dated, assets }, p) : undefined,
    checked: trial(next, draft),
  };
}

export function RunwayComparison(
  props: Comparison & { rebase: (p: Settings) => void },
) {
  const { source, other, p, result } = props;
  const { draft, clock, marks, checked } = useMemo(
    () => compare({ source, other, p, result }),
    [source, other, p, result],
  );
  const next = other.source;
  function row(
    label: string,
    output: Pick<Report, "breach" | "gap"> | null,
    detail: string,
  ) {
    return (
      <RecordRow
        title={label}
        detail={detail}
        value={
          output ? (
            <>
              {output.breach ? formatDate(output.breach) : "None"}
              <br />
              {output.gap ? formatDate(output.gap.date) : "None"}
            </>
          ) : (
            "Review required"
          )
        }
      />
    );
  }
  return (
    <>
      <p>Reserve breach / unpaid bill</p>
      <RecordGroup>
        {row("Original", result, source.observed ?? "Undated")}
        {source.observed !== next.observed &&
          row("Valuation date", clock, next.observed ?? "Undated")}
        {marks !== undefined &&
          row("Updated marks", marks, "Original access, simulated")}
        {row("Rebased draft", checked, "Changes locked · Recheck debt")}
      </RecordGroup>
      <RunwayChanges before={source} after={next} />
      {checked && <RunwayOpening source={next} result={checked} p={draft} />}
      {next.problems.map((issue) => (
        <p key={issue}>{issue}</p>
      ))}
      <Button
        disabled={!!next.problems.length}
        onClick={() => props.rebase(draft)}
      >
        Rebase as draft
      </Button>
    </>
  );
}

export function BaselinePicker({
  initial,
  load,
  select,
  value,
}: {
  initial: RunwayList;
  load: (id: string, done: (v: RunwayList) => void) => void;
  select: (id: string) => void;
  value: string;
}) {
  const [pages, setPages] = useState<
    Pick<RunwayList, "baselines" | "olderBaseline">[]
  >([]);
  const current = pages.at(-1) ?? initial;
  return (
    <>
      <Choice
        label="Compare with"
        value={value}
        set={select}
        items={Object.fromEntries([
          ["", "Select a valuation"] as const,
          ...(current.baselines ?? []).map(
            (b) =>
              [
                b.id,
                b.observed +
                  " · saved " +
                  new Date(b.recorded).toLocaleString(),
              ] as const,
          ),
        ])}
      />
      {pages.length > 0 && (
        <Button
          onClick={() => {
            select("");
            setPages(pages.slice(0, -1));
          }}
        >
          Newer baselines
        </Button>
      )}
      {current.olderBaseline && (
        <Button
          onClick={() =>
            load(current.olderBaseline!, (page) => {
              select("");
              setPages([
                ...pages,
                {
                  baselines: page.baselines,
                  olderBaseline: page.olderBaseline,
                },
              ]);
            })
          }
        >
          Older baselines
        </Button>
      )}
    </>
  );
}

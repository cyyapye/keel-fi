import type { BrokerageDuplicate } from "@keel/domain/position-read-model";
import { ActionGroup, Button, FormMessage, Spinner, TextLink } from "@keel/ui";
import { useState } from "react";
import { refreshPortfolioBaseline, reviewBrokerageDuplicate } from "./api";
import { formatDate, formatMoney, formatQuantityMicros } from "./format";

function report(item: BrokerageDuplicate["older"], label: string) {
  return (
    <div>
      <h4>{label}</h4>
      <strong>{item.account}</strong>
      <p>
        {formatQuantityMicros(item.quantityMicros)} {item.ticker} ·{" "}
        {formatMoney(item.valueMinor)}
      </p>
      <small>Reported {formatDate(item.reportedAt)}</small>
    </div>
  );
}

export function BrokerageDuplicateReview({
  comparison,
  onRefresh,
  onOpen,
  standalone = false,
}: {
  comparison: BrokerageDuplicate;
  onRefresh: () => Promise<void>;
  onOpen: (id: string) => void;
  standalone?: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { older, retained, excluded } = comparison;
  const title = excluded ? "Duplicate excluded" : "Possible duplicate";
  const amount = formatMoney(older.valueMinor);
  const cost = formatMoney(older.costBasisMinor);
  const finish = async () => {
    await refreshPortfolioBaseline();
    await onRefresh();
  };
  const save = async () => {
    setBusy(true);
    try {
      const accepted = await reviewBrokerageDuplicate({
        comparison,
        decision: excluded ? "restore" : "exclude",
      });
      if (!accepted) {
        setError("The account comparison changed. Reload before deciding.");
        return;
      }
      setNeedsRefresh(true);
      await finish().catch(() =>
        setError("Decision saved. Reload to refresh planning and holdings."),
      );
    } catch {
      setNeedsRefresh(true);
      setError(
        "Keel couldn’t confirm the decision. Reload to check the accounts.",
      );
    } finally {
      setBusy(false);
    }
  };
  const reload = async () => {
    setBusy(true);
    try {
      if (needsRefresh) await finish();
      else await onRefresh();
      setNeedsRefresh(false);
      setConfirm(false);
      setError(null);
    } catch {
      setError("Keel couldn’t reload the accounts. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      className="public-source-update public-source-decision"
      aria-label={title}
    >
      {standalone ? <h2>{title}</h2> : <h3>{title}</h3>}
      {!confirm ? (
        <>
          <p>
            {excluded ? (
              <>
                The {formatDate(older.reportedAt)} report from {older.account}{" "}
                for {formatQuantityMicros(older.quantityMicros)} {older.ticker}{" "}
                no longer counts toward current totals.
                {retained && (
                  <>
                    {" "}
                    {standalone ? (
                      <TextLink onClick={() => onOpen(retained.positionId)}>
                        {retained.account}
                      </TextLink>
                    ) : (
                      retained.account
                    )}{" "}
                    remains in the portfolio.
                  </>
                )}
              </>
            ) : (
              <>
                The newer report from {retained?.account} shows the same{" "}
                {formatQuantityMicros(older.quantityMicros)} {older.ticker} and{" "}
                {cost} cost basis.
              </>
            )}
          </p>
          <ActionGroup wrap>
            <Button onClick={() => setConfirm(true)}>
              {excluded ? "Restore holding" : "Exclude duplicate"}
            </Button>
          </ActionGroup>
        </>
      ) : (
        <>
          <div
            className="public-source-decision__compare"
            data-has-prior={!!retained}
          >
            {report(
              older,
              excluded ? "Restore to totals" : "Exclude from totals",
            )}
            {retained && report(retained, "Keep in totals")}
          </div>
          <p>
            {excluded ? "Restoring adds" : "Excluding removes"} {amount}{" "}
            {excluded ? "to" : "from"} portfolio value and {cost}{" "}
            {excluded ? "to" : "from"} cost basis. Keel keeps the report
            history. No sale is recorded.
          </p>
          {error && <FormMessage tone="error">{error}</FormMessage>}
          <ActionGroup wrap>
            <Button
              tone="primary"
              disabled={busy}
              onClick={() => void (error ? reload() : save())}
            >
              {busy ? (
                <>
                  <Spinner />
                  {error ? "Reloading…" : "Saving…"}
                </>
              ) : error ? (
                needsRefresh ? (
                  "Refresh holdings"
                ) : (
                  "Reload comparison"
                )
              ) : excluded ? (
                "Confirm restore"
              ) : (
                "Confirm exclusion"
              )}
            </Button>
            <Button
              tone="quiet"
              disabled={busy || needsRefresh}
              onClick={() => {
                setConfirm(false);
                setError(null);
              }}
            >
              Cancel
            </Button>
          </ActionGroup>
        </>
      )}
    </section>
  );
}

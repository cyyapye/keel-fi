import { useEffect, useRef, useState } from "react";
import { ActionGroup, Button, FormMessage, Notice, Text } from "@keel/ui";
import {
  EvidenceInboxHeader,
  EvidenceReportBody,
  EvidenceReportLayout,
  EvidenceValueChange,
} from "../../apps/web/src/EvidenceReportLayout";
import { CaptureControls } from "./capture-controls";
import { markReport, northstarStatement } from "./watch-evidence-reports";

type Decision = "pending" | "applied" | "ignored";
let exampleDecision: Decision = "pending";
const report = {
  ...markReport,
  id: "northstar-brokerage-a-statement",
  companyName: "Northstar Robotics",
  sources: [northstarStatement.title],
  headline: "Revised position value · Brokerage A",
};

export function EvidenceWalkthrough() {
  const [decision, setDecision] = useState<Decision>(exampleDecision);
  const [saving, setSaving] = useState<"applied" | "ignored" | null>(null);
  const [failed, setFailed] = useState<"applied" | "ignored" | null>(null);
  const apply = useRef<HTMLButtonElement>(null);
  const ignore = useRef<HTMLButtonElement>(null);
  const [failNext, setFailNext] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const result = useRef<HTMLDivElement>(null);
  const pending = decision === "pending";
  const busy = saving !== null;
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  useEffect(() => {
    if (!pending) result.current?.focus();
  }, [pending]);

  useEffect(() => {
    if (failed === "applied") apply.current?.focus();
    if (failed === "ignored") ignore.current?.focus();
  }, [failed]);

  function decide(outcome: "applied" | "ignored") {
    if (!pending || timer.current !== null) return;
    setSaving(outcome);
    setFailed(null);
    timer.current = setTimeout(() => {
      timer.current = null;
      setSaving(null);
      if (failNext) {
        setFailNext(false);
        setFailed(outcome);
        return;
      }
      exampleDecision = outcome;
      setDecision(outcome);
    }, 350);
  }

  return (
    <div className="catalogue-stack">
      <CaptureControls>
        <ActionGroup wrap>
          <Button
            disabled={busy || !pending}
            aria-pressed={failNext}
            onClick={() => setFailNext(!failNext)}
          >
            Fail next decision
          </Button>
          <Button
            tone="quiet"
            disabled={busy}
            onClick={() => {
              exampleDecision = "pending";
              setDecision("pending");
              setFailNext(false);
              setFailed(null);
            }}
          >
            Reset example
          </Button>
        </ActionGroup>
      </CaptureControls>
      {/* @journey-screen evidence-review/proposals/apply-ignore | Mapped report */}
      <section className="evidence-screen" aria-label="Proposed report review">
        <EvidenceInboxHeader
          pendingCount={pending ? 1 : 0}
          description="Apply updates the position to the reported value. Ignore keeps its current value."
        />
        <div className="evidence-list evidence-list--review">
          <EvidenceReportLayout
            id={"proposal-" + report.id}
            item={report}
            position={northstarStatement.position}
            pending={pending}
            statusLabel={
              pending
                ? "Pending review"
                : decision === "applied"
                  ? "Applied"
                  : "Ignored"
            }
          >
            <EvidenceReportBody item={report} statement={northstarStatement}>
              {decision === "ignored" ? (
                <div
                  className="proposed-change"
                  ref={result}
                  tabIndex={-1}
                  role="status"
                  aria-label={`Ignored report for ${northstarStatement.position}`}
                >
                  <span>Current position value</span>
                  <strong className="evidence-current-value">
                    {report.priorValue}
                  </strong>
                  <Text variant="supporting">
                    Ignored reported value · {report.replacementValue}
                  </Text>
                </div>
              ) : (
                /* @journey evidence-review/proposals/apply-ignore | Pending or applied position value */
                <EvidenceValueChange
                  comparison={pending ? "proposed" : "applied"}
                  before={report.priorValue}
                  reported={report.replacementValue}
                  label={pending ? "Proposed change" : "Applied change"}
                />
              )}
            </EvidenceReportBody>
            {pending ? (
              <>
                {failed && (
                  /* @journey evidence-review/proposals/apply-ignore | Save failure */
                  <Notice tone="error">
                    Couldn’t save the decision. Try again.
                  </Notice>
                )}
                <footer className="evidence-decision-footer">
                  <ActionGroup
                    align="end"
                    aria-label="Report decisions"
                    aria-busy={busy}
                  >
                    <Button
                      ref={apply}
                      tone="primary"
                      disabled={busy}
                      onClick={() => decide("applied")}
                    >
                      {saving === "applied" ? "Applying…" : "Apply"}
                    </Button>
                    <Button
                      ref={ignore}
                      disabled={busy}
                      onClick={() => decide("ignored")}
                    >
                      {saving === "ignored" ? "Ignoring…" : "Ignore"}
                    </Button>
                  </ActionGroup>
                </footer>
              </>
            ) : decision === "applied" ? (
              <div ref={result} tabIndex={-1}>
                <FormMessage tone="success">
                  Applied. {northstarStatement.position} is now{" "}
                  {report.replacementValue}.
                </FormMessage>
              </div>
            ) : null}
          </EvidenceReportLayout>
        </div>
      </section>
    </div>
  );
}

import {
  HoldingsExposureSection,
  ExposureTabs,
  ExposureValueSort,
  type ExposureTab,
} from "../../apps/web/src/HoldingsExposureSection";
import { HoldingValuationEditor } from "../../apps/web/src/HoldingValuation";
import { HoldingReturn } from "../../apps/web/src/HoldingSummaryDetails";
import {
  holdingValueSummary,
  signedReturn,
} from "../../apps/web/src/holding-value";
import {
  harborHolding,
  harborValuationRequest,
  initialReceipt,
  paidIn,
  upfrontFees,
  receivedRefund,
} from "./harbor-valuation";
import { HoldingLinkButton } from "../../apps/web/src/HoldingLinkButton";
import {
  HoldingPositionBack,
  HoldingPositionFrame,
  HoldingPositionSummary,
  HoldingValueMetric,
} from "../../apps/web/src/HoldingPositionFrame";
import { CaptureControls } from "./capture-controls";
import { formatHoldingsAmount } from "@keel/ui/money";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActionGroup,
  Button,
  ButtonLink,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  DisclosureIndicator,
  EmptyState,
  Field,
  RecordGroup,
  RecordRow,
  Screen,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  TextLink,
} from "@keel/ui";
import { formatDate, formatMoney } from "../../apps/web/src/format";
import { multiInstitutionInvestmentHoldingsView } from "../investment-holdings-fixtures";

const statements = {
  initial: "Fund value only",
  partial: "40% Cloud disclosed",
  complete: "40% Cloud · 60% Infrastructure",
} as const;
type Row = { title: string; detail: string; minor: bigint };
type Exposure = {
  name: string;
  detail: string;
  minor: bigint | null;
  rows: Row[];
  note?: string;
};

const holdingsHref = "#journeys/holdings-total";
const positionHref = "#journeys/holdings-total-position";
const valuationHref = "#journeys/holdings-total-valuation";

export function HoldingsTotalJourney({
  view,
}: {
  view: "holdings" | "position" | "valuation";
}) {
  const [positions] = useState(() =>
    multiInstitutionInvestmentHoldingsView().exposureView.positions.filter(
      (p) => p.instrumentType !== "cash",
    ),
  );
  const [statement, setStatement] =
    useState<keyof typeof statements>("initial");
  const [receipt, setReceipt] = useState(initialReceipt);
  const holding = harborHolding(receipt);
  const { record, reviewed, beforeReturn, afterReturn } =
    holdingValueSummary(holding);
  const [failNext, setFailNext] = useState(false);
  const visit = useRef<AbortController | null>(null);
  const request = useMemo(
    () =>
      harborValuationRequest(receipt, () => {
        setFailNext(false);
        return { fail: failNext, signal: visit.current!.signal };
      }),
    [receipt, failNext],
  );
  const [tab, setTab] = useState<ExposureTab>("all");
  const [ascending, setAscending] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const listAction = useRef<HTMLAnchorElement>(null);
  const previousView = useRef(view);

  const publicRows = positions
    .filter((p) => p.ticker === "NVDA")
    .map((p) => ({
      title: p.containerLabel,
      detail: "Brokerage balance",
      minor: BigInt(p.valueMinor!),
    }));
  const beacon = "Beacon Robotics";
  const beaconRows = positions
    .filter((p) => p.reportedExposureName === beacon)
    .map((p) => ({
      title: p.legalVehicleName,
      detail:
        p.valueSource === "portfolio_watch_estimate"
          ? "Portfolio Watch estimate"
          : "GP mark",
      minor: BigInt(p.valueMinor!),
    }));
  const fund = positions.find((p) => p.ticker === "SYNF")!;
  const fundValue = BigInt(fund.valueMinor!);
  const cloud = statement === "initial" ? 0n : (fundValue * 40n) / 100n;
  const infrastructure = statement === "complete" ? fundValue - cloud : 0n;
  const fundRemainder = fundValue - cloud - infrastructure;
  const sum = (rows: Row[]) => rows.reduce((sum, row) => sum + row.minor, 0n);
  const exposures: Exposure[] = [
    {
      name: "NVDA",
      detail: "3 positions",
      rows: publicRows,
      minor: sum(publicRows),
    },
    {
      name: beacon,
      detail: "2 positions · 1 estimate",
      rows: beaconRows,
      minor: sum(beaconRows),
    },
  ];
  function fundExposure(
    name: string,
    detail: string,
    minor: bigint,
    evidence: string,
  ) {
    if (minor > 0n)
      exposures.push({
        name,
        detail,
        minor,
        rows: [{ title: fund.legalVehicleName, detail: evidence, minor }],
        note: "Fidelity brokerage reports $90K for the whole SYNF position.",
      });
  }
  fundExposure(
    "SYNF",
    fundRemainder === fundValue
      ? "Synthetic Growth Fund"
      : "Remaining fund value",
    fundRemainder,
    statement === "initial" ? "Full fund value" : "60% held at fund level",
  );
  fundExposure(
    "Cloud Basket",
    "Through SYNF · 40%",
    cloud,
    "40% of fund value",
  );
  fundExposure(
    "Infrastructure Basket",
    "Through SYNF · 60%",
    infrastructure,
    "60% of fund value",
  );
  const atCost = record?.origin === "at_cost";
  const estimate = record?.origin === "judgment";
  const saved = record && {
    label: atCost ? record.sourceLabel : estimate ? "My estimate" : "GP mark",
    name: atCost ? "Reconciled capital statement" : record.sourceLabel,
    minor: BigInt(record.valueMinor),
  };
  exposures.push(
    saved
      ? {
          name: "Harbor Health Systems",
          detail: saved.label,
          minor: saved.minor,
          rows: [
            { title: "Horizon SPV", detail: saved.name, minor: saved.minor },
          ],
          ...(atCost && {
            note: `${formatHoldingsAmount(paidIn)} paid in · ${formatHoldingsAmount(upfrontFees)} upfront fees · ${formatHoldingsAmount(receivedRefund)} refund`,
          }),
        }
      : {
          name: "Harbor Health Systems",
          detail: "1 position · Outside total",
          minor: null,
          rows: [],
        },
  );
  function byValue(
    left: { minor: bigint | null },
    right: { minor: bigint | null },
  ) {
    if (left.minor === null) return right.minor === null ? 0 : 1;
    if (right.minor === null) return -1;
    if (left.minor === right.minor) return 0;
    const ascendingOrder = left.minor < right.minor ? -1 : 1;
    return ascending ? ascendingOrder : -ascendingOrder;
  }
  exposures.sort(byValue);
  const total = positions.reduce<bigint>(
    (sum, position) => sum + BigInt(position.valueMinor ?? 0),
    saved?.minor ?? 0n,
  );
  useEffect(() => {
    if (view === "position") edit.current?.focus();
    if (view === "holdings" && previousView.current !== view)
      listAction.current?.focus();
    previousView.current = view;
    if (view === "valuation") {
      const controller = new AbortController();
      visit.current = controller;
      // The catalogue introduction can leave the focused source at the fold.
      const current = document.activeElement;
      if (current?.closest(".holding-valuation-editor"))
        current.scrollIntoView({ block: "center" });
      return () => controller.abort();
    }
    setFailNext(false);
    return undefined;
  }, [view]);

  const valuationAction = (label: string) => (
    <ButtonLink ref={listAction} href={valuationHref} tone="quiet">
      {label}
    </ButtonLink>
  );

  if (view !== "holdings") {
    const editing = view === "valuation";
    const editButton = !editing && (
      /* @journey holdings-total-position | Add or edit valuation */
      <Button
        ref={edit}
        tone="quiet"
        aria-label={record ? "Edit valuation" : undefined}
        onClick={() => {
          window.location.hash = valuationHref;
        }}
      >
        {record ? "Edit" : "Add valuation"}
      </Button>
    );
    const editor = editing && (
      /* @journey holdings-total-valuation | Edit valuation | ActionGroup Button Collapsible CollapsibleContent CollapsibleTrigger DatePicker DisclosureIndicator Field Input Notice Select SelectContent SelectItem SelectTrigger SelectValue Spinner */
      <HoldingValuationEditor
        holding={holding}
        request={request}
        onSaved={setReceipt}
        onAccepted={async () => {}}
        onClose={(accepted) => {
          if (accepted) {
            setExpanded("Harbor Health Systems");
            setTab("all");
          }
          window.location.replace(positionHref);
        }}
      />
    );
    const valueLabel = atCost
      ? "Remaining value at cost"
      : estimate
        ? "My estimate of remaining value"
        : "Reported remaining value";
    const carry =
      record?.carryStatus === "before_carry"
        ? "Before carry"
        : record?.carryStatus === "after_carry"
          ? "After carry"
          : "Carry unspecified";
    const performance = beforeReturn ?? afterReturn;
    const sourceDate =
      performance?.totalReturnPpm == null ? record?.effectiveDate : null;
    const sourceName =
      record && (!estimate || record.sourceUrl) ? record.sourceLabel : null;
    return (
      <>
        {editing && (
          <CaptureControls>
            <p>
              Try a GP total of $25,000 or a $0 write-off. Choose At cost to use
              net invested.
            </p>
            <Button
              aria-pressed={failNext}
              onClick={() => setFailNext(!failNext)}
            >
              Fail next save
            </Button>
          </CaptureControls>
        )}
        {/* @journey-screen holdings-total-position holdings-total-valuation | Position and valuation */}
        <Screen
          className="holdings-screen"
          role="region"
          aria-label="Holdings total journey"
        >
          <HoldingPositionBack href={holdingsHref}>
            Back to holdings
          </HoldingPositionBack>
          <HoldingPositionFrame
            title={holding.exposureName!}
            metadata={holding.positionName + " · " + holding.ownerLabel}
            link={
              <HoldingLinkButton
                kind="position"
                id={holding.id}
                href={positionHref}
                icon
              />
            }
          >
            <HoldingPositionSummary>
              {record && (
                <HoldingValueMetric
                  label={valueLabel + " · " + carry}
                  amount={formatMoney(record.valueMinor)}
                  action={editButton}
                >
                  {performance?.totalReturnPpm != null && (
                    <HoldingReturn
                      percent={signedReturn(performance.totalReturnPpm)}
                      performance={performance}
                      estimated={estimate}
                      date={record.effectiveDate}
                      formatAmount={formatMoney}
                    />
                  )}
                  {(sourceName || sourceDate) && (
                    <p className="holding-metadata">
                      {sourceDate && (
                        <time dateTime={sourceDate}>
                          {formatDate(sourceDate)}
                        </time>
                      )}
                      {sourceDate && sourceName && " · "}
                      {record.sourceUrl ? (
                        <TextLink
                          className="holding-source-link"
                          href={record.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {sourceName}
                        </TextLink>
                      ) : (
                        sourceName
                      )}
                    </p>
                  )}
                </HoldingValueMetric>
              )}
              <div
                role="group"
                aria-label="Invested capital"
                className="holding-value-metric"
              >
                <p>Net invested</p>
                <strong className="holding-value-amount">
                  {formatMoney(reviewed!.netCapitalMinor!)}
                </strong>
              </div>
            </HoldingPositionSummary>
            {record ? (
              editor
            ) : (
              <section
                className="holding-valuation-section"
                aria-labelledby="harbor-valuation"
              >
                <div className="holding-section-heading">
                  <h3 id="harbor-valuation">Valuation</h3>
                  {editButton}
                </div>
                {editor}
              </section>
            )}
          </HoldingPositionFrame>
        </Screen>
      </>
    );
  }
  return (
    <>
      <Screen
        className="catalogue-stack"
        role="region"
        aria-label="Holdings total journey"
      >
        <TextLink href="#journeys">All journeys</TextLink>

        <CaptureControls>
          <Field
            label="Simulated fund statement"
            className="catalogue-valuation-field"
          >
            {(control) => (
              <Select
                value={statement}
                onValueChange={(v: unknown) => {
                  if (typeof v === "string" && Object.hasOwn(statements, v))
                    setStatement(v as keyof typeof statements);
                }}
              >
                <SelectTrigger {...control}>
                  <SelectValue>{statements[statement]}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(statements).map(([id, text]) => (
                    <SelectItem key={id} value={id}>
                      {text}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
        </CaptureControls>
        {/* @journey-screen holdings-total | Exposure and resolution views */}
        <Screen
          aria-label="Holdings reconciliation"
          role="region"
          className="holdings-screen"
        >
          <HoldingsExposureSection
            value={formatHoldingsAmount(total)}
            incomplete={saved === null}
            exposureCount={exposures.length}
            positionCount={positions.length}
          >
            <ExposureTabs
              value={tab}
              onChange={setTab}
              resolutionCount={saved === null ? 1 : 0}
              resolution={
                saved ? (
                  <EmptyState
                    className="investment-views__empty"
                    compact
                    headingAs="h3"
                    title="All positions valued"
                    icon={null}
                  />
                ) : (
                  <RecordGroup aria-label="Positions needing a valuation">
                    <RecordRow
                      title="Harbor Health Systems"
                      detail="Horizon SPV · No dollar value on file"
                      action={valuationAction("Add valuation")}
                    />
                  </RecordGroup>
                )
              }
            >
              <div className="exposure-groups">
                <ExposureValueSort
                  direction={ascending ? "ascending" : "descending"}
                  onChange={() => setAscending((previous) => !previous)}
                />
                <RecordGroup
                  layout="disclosures"
                  aria-label="Company and fund exposures"
                >
                  {exposures.map((group) => (
                    <Collapsible
                      key={group.name}
                      role="listitem"
                      className="exposure-group"
                      open={expanded === group.name}
                      onOpenChange={(open) =>
                        setExpanded(open ? group.name : null)
                      }
                    >
                      <CollapsibleTrigger className="exposure-row exposure-group__summary">
                        <span className="exposure-group__identity">
                          <strong>{group.name}</strong>
                          <small>{group.detail}</small>
                        </span>
                        <span
                          className={
                            group.minor === null
                              ? "exposure-group__value exposure-group__value--excluded"
                              : "exposure-group__value"
                          }
                        >
                          {group.minor === null
                            ? "Awaiting valuation"
                            : formatHoldingsAmount(group.minor)}
                        </span>
                        <DisclosureIndicator className="exposure-group__indicator" />
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <div className="exposure-group__positions catalogue-stack">
                          {group.note && (
                            <p className="catalogue-note">{group.note}</p>
                          )}
                          <RecordGroup aria-label={`${group.name} positions`}>
                            {group.minor === null && (
                              <RecordRow
                                title="Horizon SPV"
                                detail="No dollar value on file"
                                action={valuationAction("Add valuation")}
                              />
                            )}
                            {group.rows.toSorted(byValue).map((row) => (
                              <RecordRow
                                key={row.title}
                                title={row.title}
                                detail={row.detail}
                                value={formatHoldingsAmount(row.minor)}
                              />
                            ))}
                          </RecordGroup>
                          {saved && group.name === "Harbor Health Systems" && (
                            <ActionGroup>
                              {valuationAction("Change valuation")}
                            </ActionGroup>
                          )}
                          {group.name === beacon && (
                            <TextLink href="#journeys/closing-price">
                              Explore using an official closing price
                            </TextLink>
                          )}
                        </div>
                      </CollapsibleContent>
                    </Collapsible>
                  ))}
                </RecordGroup>
              </div>
            </ExposureTabs>
          </HoldingsExposureSection>
        </Screen>
      </Screen>
    </>
  );
}

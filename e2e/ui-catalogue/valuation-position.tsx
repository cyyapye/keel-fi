import { useEffect, useRef } from "react";
import { StatGroup, TextLink } from "@keel/ui";
import { HoldingLinkButton } from "../../apps/web/src/HoldingLinkButton";
import {
  HoldingPositionBack,
  HoldingPositionFrame,
  HoldingPositionSummary,
  HoldingPriceSource,
  HoldingValueMetric,
} from "../../apps/web/src/HoldingPositionFrame";
import { formatDate, formatMoney } from "../../apps/web/src/format";
import {
  href,
  names,
  quantities,
  money,
  closingDate,
  close,
  ipoGpMark,
  mark,
  type GpSource,
  type PositionRow,
  type Scenario,
} from "./valuation-scenarios";

export function ValuationPosition({
  row,
  scenario,
  company,
  ticker,
  followsClose,
  hasClose,
  next,
  anchorAtNextClose,
  updated,
  editHref,
}: {
  row: PositionRow;
  scenario: Scenario;
  company: string;
  ticker: string;
  followsClose: boolean;
  hasClose: boolean;
  next: boolean;
  anchorAtNextClose: boolean;
  updated: GpSource | null;
  editHref: string | null;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [scenario, row.id]);
  const ipo = scenario === "closing-price";
  const knownShares = !ipo || row.id === "grove";
  const shares = knownShares
    ? quantities[row.id].toString() + " Class A shares"
    : null;
  const title = names[row.id];
  const proxy = row.proxy;
  const gp =
    row.id === "vale"
      ? null
      : ipo
        ? ipoGpMark(row.id, updated === "grove")
        : {
            amount: mark(row.id, updated === row.id),
            date: updated === row.id ? "2026-06-02" : "2026-05-29",
          };
  let basis: string;
  if (followsClose) {
    basis = shares
      ? `${shares} at ${ticker}’s closing price`
      : `Tracks ${ticker}’s percentage change from ${money(close(anchorAtNextClose))}/share on ${formatDate(closingDate(anchorAtNextClose))}.`;
  } else if (proxy) {
    basis = `${proxy.follows ? "Follows" : "One-time proxy from"} ${names[proxy.source]} · ${shares} at ${money(proxy.price)}/share · ${formatDate(proxy.date)}`;
  } else {
    basis = `${title} ${row.estimated ? "GP estimate" : "report"} · ${formatDate("2026-05-29")}`;
  }
  return (
    <>
      <HoldingPositionBack href={href(scenario)}>
        Back to Holdings
      </HoldingPositionBack>
      <HoldingPositionFrame
        title={title}
        metadata={company}
        link={
          <HoldingLinkButton
            kind="position"
            id={row.id}
            href={href(scenario, row.id)}
            icon
          />
        }
      >
        <section
          className="holding-valuation-section"
          aria-labelledby="position-valuation"
        >
          <div className="holding-section-heading">
            <h3 id="position-valuation" tabIndex={-1} ref={heading}>
              Valuation
            </h3>
            {editHref && <TextLink href={editHref}>Edit valuation</TextLink>}
          </div>
          {row.value === null ? (
            <>
              <p>Value unavailable</p>
              <p className="holding-metadata">{row.evidence}</p>
            </>
          ) : (
            <HoldingPositionSummary>
              <HoldingValueMetric
                label={`${row.estimated ? "Estimated" : "Reported"} remaining value · Before carry`}
                approximate={Boolean(proxy) || (followsClose && !knownShares)}
                amount={formatMoney(row.value)}
              >
                <p className="holding-metadata">{basis}</p>
                {!followsClose && !proxy && shares && (
                  <p className="holding-metadata">{shares}</p>
                )}
              </HoldingValueMetric>
            </HoldingPositionSummary>
          )}
          {(gp || (ipo && hasClose) || proxy) && (
            <StatGroup
              as="section"
              className="holding-price-sources"
              aria-label="Valuation sources"
            >
              {ipo && hasClose && (
                <HoldingPriceSource
                  label={`${ticker} closing price${followsClose ? "" : " (reference)"}`}
                  value={money(close(next))}
                  perShare
                  date={closingDate(next)}
                  source="Demo Exchange"
                />
              )}
              {gp && (
                <HoldingPriceSource
                  label={
                    ipo && !knownShares
                      ? "Latest GP estimate"
                      : "Latest GP mark"
                  }
                  value={money(gp.amount)}
                  perShare={knownShares}
                  date={gp.date}
                  source={title}
                  live
                />
              )}
              {proxy && proxy.source !== row.id && (
                <HoldingPriceSource
                  label="Latest source GP mark"
                  value={money(mark(proxy.source, updated === proxy.source))}
                  perShare
                  date={updated === proxy.source ? "2026-06-02" : "2026-05-29"}
                  source={names[proxy.source]}
                />
              )}
            </StatGroup>
          )}
        </section>
      </HoldingPositionFrame>
    </>
  );
}

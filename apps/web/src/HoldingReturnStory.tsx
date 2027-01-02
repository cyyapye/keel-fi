import type { ReactNode } from "react";
import type { DistributionReview } from "@keel/domain/investment-details";
import type { PositionPerformance } from "@keel/domain/position-economics";
import { SectionHeader, Stat, StatGroup } from "@keel/ui";
import { formatMoney } from "./format";
import { signedReturn } from "./holding-value";

export function HoldingValueSplit({
  remaining,
  carry,
}: {
  remaining: number;
  carry: number;
}) {
  // Use the assessed amounts as relative weights. The effective split can
  // differ from the contract rate after the hurdle and prior charges.
  return (
    <div className="holding-split">
      {(remaining > 0 || carry > 0) && (
        <div className="holding-split-bar" aria-hidden="true">
          <span style={{ flexGrow: remaining }} />
          <span style={{ flexGrow: carry }} />
        </div>
      )}
      <div className="holding-split-key">
        <div>
          Remaining after carry<strong>{formatMoney(remaining)}</strong>
        </div>
        <div>
          Remaining carry estimate<strong>{formatMoney(carry)}</strong>
        </div>
      </div>
    </div>
  );
}

function receiptLabel(review: DistributionReview | undefined) {
  if (!review?.events.length) return "Provider distributions";
  const cash = review.events.some((event) => event.kind === "cash");
  const stock = review.events.some((event) => event.kind === "in_kind");
  if (!stock) return "Net cash";
  return cash ? "Net cash and stock at receipt" : "Net stock value at receipt";
}

export function HoldingReturnStory({
  capital,
  paidOut,
  review,
  performance,
  basisLabel,
  afterCarry,
}: {
  capital: ReactNode;
  paidOut: number | null;
  review: DistributionReview | undefined;
  performance: PositionPerformance | null;
  basisLabel: string;
  afterCarry: boolean;
}) {
  const pending = review?.events.some(
    (e) => e.kind === "in_kind" && e.transfer?.delivery === "pending",
  );
  const total = performance?.totalValueMinor;
  const gain = performance?.totalGainMinor;
  const rate = performance?.totalReturnPpm;
  if (paidOut === null || (!paidOut && !review?.events.length && total == null))
    return capital;
  return (
    <section className="holding-story" aria-label="Return Story">
      <SectionHeader headingAs="h3" title="Return Story" />
      <StatGroup className="holding-story-facts">
        {capital}
        <Stat
          variant="financial"
          label={pending ? "Distributed" : "Received"}
          value={formatMoney(paidOut)}
          detail={
            pending
              ? "Includes stock at release value"
              : paidOut || review?.events.length
                ? receiptLabel(review)
                : undefined
          }
        />
        {total != null && (
          <Stat
            variant="financial"
            label={
              afterCarry
                ? "Total value after carry"
                : "Total value before carry"
            }
            value={formatMoney(total)}
            detail={
              pending ? "Remaining + distributed" : "Remaining + received"
            }
          />
        )}
      </StatGroup>
      {total != null && gain != null && rate != null && (
        <p className="holding-story-equation">
          <span>Total value − {basisLabel}</span>
          <span>=</span>
          <strong>
            {gain > 0 ? "+" : ""}
            {formatMoney(gain)} {gain < 0 ? "loss" : "gain"}
          </strong>
          <span>({signedReturn(rate)} return)</span>
        </p>
      )}
    </section>
  );
}

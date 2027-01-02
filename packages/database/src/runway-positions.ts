import { z } from "zod";
import { publicPositionCompanies } from "./exposure-read-model";
import { publicPositionPageState } from "./public-source-state";
import { needsRemainingValue } from "@keel/domain/valuation-record";
import type { Asset } from "@keel/domain/runway";
import {
  currentDistributionScope,
  currentReportedValueReview,
  effectivePositionValuation,
  estimatePurchaseValue,
  hasDistributions,
  reviewedInvestmentFromReceipt,
  PurchaseReceiptSchema,
  purchaseShares,
} from "@keel/domain/position-purchases";
const baselineQuery = `SELECT id,created_at recorded,source_revision revision,substr(source_observed_at,1,10) observed
 FROM portfolio_baselines WHERE household_id=? ORDER BY created_at DESC,rowid DESC`;
const specificBaseline = `SELECT id,created_at recorded,source_revision revision,substr(source_observed_at,1,10) observed
 FROM portfolio_baselines WHERE household_id=? AND id=?`;
export function runwayBaselineStatements(
  db: D1Database,
  hh: string,
  baselineId?: string,
) {
  const latestRunwayBaseline =
    baselineId === undefined ? baselineQuery + " LIMIT 1" : specificBaseline;
  const args = baselineId === undefined ? [hh] : [hh, baselineId];
  // All items come from the same accepted financing baseline. Newer source heads
  // can disqualify an item, but cannot silently change its pinned amount.
  const runwayPositions = `WITH b AS MATERIALIZED (${latestRunwayBaseline})
 SELECT p.id,p.legal_vehicle_name name,i.value_minor value,substr(i.observed_at,1,10) observed,i.snapshot_id revision,
 COALESCE(cv.display_label,p.owner_label) account,s.cost_basis_minor basis,pr.receipt_json receipt,
 CASE WHEN (cv.container_kind IN ('retirement','ira') OR cv.tax_treatment IN ('tax_deferred','tax_exempt'))
 AND (upper(s.ticker)='SGOV' OR lower(s.instrument_type) IN ('cash','money market')) THEN 1 ELSE 0 END retirementCash,
 substr(latest.observed_at,1,10) latestDate,latest.unrealized_value_minor latestValue,
 CASE WHEN cv.tax_treatment='taxable' AND upper(s.ticker)='SGOV' THEN 1 ELSE 0 END treasury,
 p.provider='plaid_investments' brokerage, s.realized_value_minor realized,s.invested_minor invested,
 s.unrealized_value_minor reported,s.unrealized_value_state reportState,
 (SELECT la.snapshot_id FROM holding_position_link_heads l CROSS JOIN holding_import_application_heads la ON la.position_id=l.source_position_id
 WHERE l.household_id=p.household_id AND l.target_position_id=p.id AND l.state='linked' AND l.use_source_value=1 LIMIT 1) linked,
 (SELECT json_patch(json_set(price.quote_json,'$.exposureId',member.exposure_id),json_object('proxyBasis',json(member.proxy_basis_json)))
 FROM exposure_market_members member JOIN exposure_market_candidates candidate ON candidate.position_id=member.position_id AND candidate.mapping_id=member.mapping_id AND candidate.exposure_id=member.exposure_id
 JOIN exposure_market_prices price ON price.exposure_id=member.exposure_id WHERE member.position_id=p.id) marketQuote,
 (SELECT CASE WHEN count(*)=1 AND min(allocation_ppm)=1000000 THEN min(company_id) END FROM
 (SELECT e.company_id,mapping.allocation_ppm FROM holding_position_exposure_heads m
 CROSS JOIN holding_position_exposure_mappings mapping ON mapping.id=m.mapping_id AND mapping.household_id=i.household_id
 CROSS JOIN canonical_exposures e
 WHERE m.position_id=i.position_id AND m.household_id=i.household_id AND m.status='active'
 AND e.id=m.exposure_id AND e.household_id=i.household_id LIMIT 2)) company,
 CASE WHEN i.classification='private_paper' THEN 'private'
 WHEN cv.container_kind IN ('retirement','ira') OR cv.tax_treatment IN ('tax_deferred','tax_exempt') THEN 'restricted'
 WHEN lower(s.instrument_type)='cash' AND cv.tax_treatment='taxable' THEN 'cash'
 ELSE 'taxable' END kind,
 CASE WHEN p.currency<>'USD' THEN 'currency'
 WHEN i.duplicate_key IS NOT NULL THEN 'possible overlap'
 WHEN h.snapshot_id IS NOT i.snapshot_id THEN 'snapshot changed'
 WHEN EXISTS(SELECT 1 FROM holding_position_continuities WHERE predecessor_position_id=p.id)
 OR EXISTS(SELECT 1 FROM holding_position_link_heads WHERE source_position_id=p.id AND state='linked')
 THEN 'superseded'
 WHEN COALESCE(json_extract(review.state_json,'$.participationStatus'),CASE WHEN s.provider_status='realized' THEN 'historical' ELSE 'current' END) IN ('historical','cancelled') THEN 'inactive'
 WHEN p.provider='plaid_investments' AND (a.position_id IS NULL OR k.container_id IS NOT o.container_id OR cv.id IS NULL OR cv.container_kind='unresolved') THEN 'ownership unresolved'
 ELSE NULL END excluded
 FROM b CROSS JOIN portfolio_baseline_items i CROSS JOIN holding_positions p CROSS JOIN holding_position_snapshots s
 LEFT JOIN holding_import_application_heads h ON h.position_id=p.id
 LEFT JOIN holding_position_snapshots latest ON latest.id=h.snapshot_id AND h.snapshot_id<>i.snapshot_id
 AND latest.household_id=i.household_id AND latest.position_id=i.position_id
 LEFT JOIN public_holding_security_heads k ON k.position_id=p.id AND k.household_id=i.household_id
 LEFT JOIN public_holding_active_positions a ON a.position_id=p.id AND a.household_id=i.household_id
 LEFT JOIN holding_position_ownerships o ON o.id=(SELECT id FROM holding_position_ownerships WHERE position_id=p.id ORDER BY version DESC LIMIT 1)
 LEFT JOIN ownership_container_versions cv ON cv.id=(SELECT id FROM ownership_container_versions WHERE container_id=o.container_id ORDER BY version DESC LIMIT 1) AND cv.household_id=i.household_id
 LEFT JOIN holding_investment_reviews review ON review.id=(SELECT id FROM holding_investment_reviews WHERE household_id=p.household_id AND position_id=p.id ORDER BY version DESC LIMIT 1)
 LEFT JOIN holding_purchase_heads ph ON ph.position_id=p.id AND ph.household_id=i.household_id
 LEFT JOIN holding_purchase_reviews pr ON pr.id=ph.review_id AND pr.household_id=i.household_id
 WHERE i.baseline_id=b.id AND i.household_id=? AND p.id=i.position_id AND p.household_id=i.household_id
 AND s.id=i.snapshot_id AND s.household_id=i.household_id ORDER BY i.position_id LIMIT 501`;
  return [
    db
      .prepare(
        baselineId === undefined
          ? baselineQuery + " LIMIT 2"
          : specificBaseline,
      )
      .bind(...args),
    db.prepare(runwayPositions).bind(...args, hh),
    db
      .prepare(
        `WITH b AS MATERIALIZED (${latestRunwayBaseline}) SELECT i.natural_key_sha256 id,i.review_decision_id revision,i.value_minor value,
 substr(i.observed_at,1,10) observed,r.institution_label account,r.account_label name
 FROM b CROSS JOIN portfolio_baseline_cash_items i CROSS JOIN cash_balance_proposal_rows r
 WHERE i.baseline_id=b.id AND i.household_id=? AND r.id=i.proposal_row_id ORDER BY i.natural_key_sha256 LIMIT 101`,
      )
      .bind(...args, hh),
  ] as const;
}
const val = z.string().nullable();
const position = z.object({
  id: z.string(),
  name: z.string(),
  account: z.string(),
  kind: z.enum(["cash", "taxable", "private", "restricted"]),
  company: val,
  receipt: val,
  marketQuote: val,
  retirementCash: z.literal([0, 1]).optional(),
  latestDate: z.iso.date().nullable().optional(),
  latestValue: z.int().nullable().optional(),
  treasury: z.literal([0, 1]).optional(),
  brokerage: z.union([z.literal(0), z.literal(1)]),
  realized: z.int().nullable(),
  invested: z.int().nullable(),
  reported: z.int().nullable(),
  reportState: z.string(),
  linked: val,
  value: z.int().nullable(),
  observed: val,
  revision: z.string(),
  basis: z.int().nullable(),
  excluded: val,
});
function holding({
  receipt: json,
  marketQuote,
  brokerage,
  treasury,
  retirementCash,
  latestDate,
  latestValue,
  realized,
  invested,
  reported,
  reportState,
  linked,
  ...a
}: z.infer<typeof position>): Asset {
  const asset: Asset = { ...a, positionId: a.id, mark: "gross" };
  if (a.excluded === "snapshot changed" && latestDate)
    asset.latestMark = { date: latestDate, value: latestValue ?? null };
  if (
    brokerage &&
    retirementCash &&
    a.kind === "restricted" &&
    !a.excluded &&
    a.value !== null
  )
    asset.retirementCash = true;
  if (brokerage || a.kind !== "private") {
    if (
      brokerage &&
      treasury &&
      a.kind === "taxable" &&
      !a.excluded &&
      a.value !== null
    )
      asset.treasuryEligible = true;
    return asset;
  }
  // The approved closing-price basis debits shares already delivered to the
  // brokerage. A stale or unapproved quote cannot establish remaining shares.
  const receipt = json
    ? PurchaseReceiptSchema.parse({
        ...z.record(z.string(), z.unknown()).parse(JSON.parse(json)),
        publicClose: marketQuote
          ? (JSON.parse(marketQuote) as unknown)
          : undefined,
      })
    : null;
  const selection = effectivePositionValuation(receipt, a.revision);
  const mark = selection?.valueMinor === a.value ? selection : null;
  const review = reviewedInvestmentFromReceipt(receipt);
  const distributed = hasDistributions(
    receipt?.details.distributionReview,
    realized,
    review?.includedReturnedCapitalMinor,
  );
  const sourceId = linked ?? a.revision;
  const scope = distributed
    ? mark
      ? currentDistributionScope(receipt, a.revision, sourceId, mark)
      : "unknown"
    : undefined;
  const lastDistribution = receipt?.details.distributionReview?.events
    .map((e) => e.receivedOn)
    .sort()
    .at(-1);
  // Never reissue a cumulative mark, even under an explicit net haircut.
  if (
    needsRemainingValue(scope) ||
    (distributed &&
      (!mark ||
        mark.origin === "at_cost" ||
        (lastDistribution &&
          (!mark.effectiveDate || mark.effectiveDate < lastDistribution))))
  )
    asset.excluded ??=
      scope === "includes_distributions"
        ? "includes past distributions"
        : "remaining value unknown";
  if (scope) asset.distributionScope = scope;
  asset.mark =
    mark?.carryStatus === "before_carry"
      ? "gross"
      : mark?.carryStatus === "after_carry"
        ? "net"
        : "unknown";
  if (mark) {
    // A proxy can price a different class from the shares owned.
    const lots = receipt?.details.lots ?? [];
    const shareClass = lots[0]?.shareClass;
    if (
      mark.quantityMicros !== null &&
      shareClass &&
      lots.every((l) => l.shareClass === shareClass)
    ) {
      asset.quantityMicros = mark.quantityMicros;
      asset.estimatedShares = "estimatedShares" in mark && mark.estimatedShares;
      if (mark.shareBasis)
        asset.shareBasis = JSON.stringify([
          shareClass,
          mark.shareBasis.key,
          mark.shareBasis.unitsPerOriginal,
        ]);
    }
    asset.observed = mark.effectiveDate;
    asset.valuation =
      mark.origin === "proxy"
        ? "Proxy estimate"
        : mark.origin === "at_cost"
          ? "At cost"
          : mark.origin === "judgment"
            ? "Owner estimate"
            : mark.sourceLabel;
  } else {
    const shares = estimatePurchaseValue(receipt, a.revision);
    const provider = currentReportedValueReview(
      receipt,
      a.revision,
      a.value,
      sourceId,
    );
    if (shares && shares.valueMinor === a.value) {
      asset.valuation = shares.proxy ? "Proxy estimate" : "Share estimate";
      asset.observed = shares.effectiveDate;
    } else if (provider) {
      asset.observed = provider.effectiveDate;
    } else if (
      !linked &&
      reportState === "not_reported" &&
      a.value !== null &&
      (a.value === invested ||
        a.value === review?.netCapitalMinor ||
        a.value === review?.estimatedNetCapitalMinor)
    ) {
      asset.valuation = "At cost";
    } else if (linked || reported !== a.value) {
      asset.valuation = "Baseline estimate";
      asset.observed = null;
    }
  }
  // A reviewed total can have independently supported economic shares.
  // Keep partial, undated, stale and unreconciled quantities unavailable.
  const details = receipt?.details;
  if (
    asset.quantityMicros == null &&
    details?.coversPosition &&
    !distributed &&
    !asset.excluded &&
    (details.investmentSnapshotId ?? receipt?.snapshotId) === a.revision &&
    details.lots.length &&
    asset.observed &&
    mark?.method !== "price_change"
  ) {
    const first = details.lots[0]!;
    const basis = first.quantityDetails?.shareBasis;
    const lots = details.lots.map((l) => purchaseShares(l));
    if (
      first.shareClass &&
      details.lots.every(
        (l, i) =>
          lots[i] &&
          l.sharesAsOf &&
          l.sharesAsOf <= asset.observed! &&
          l.shareClass === first.shareClass &&
          l.quantityDetails?.shareBasis.key === basis?.key &&
          l.quantityDetails?.shareBasis.unitsPerOriginal ===
            basis?.unitsPerOriginal,
      )
    ) {
      asset.quantityMicros = lots.reduce((n, l) => n + l!.quantityMicros, 0);
      asset.estimatedShares =
        lots.some((l) => l!.derived) ||
        details.lots.some((l) => l.quantityDetails?.status === "estimated");
      if (basis)
        asset.shareBasis = JSON.stringify([
          first.shareClass,
          basis.key,
          basis.unitsPerOriginal,
        ]);
    }
  }
  return asset;
}
export async function runwayHoldings(
  db: D1Database,
  hh: string,
  rows: unknown,
) {
  const items = z.array(position).parse(rows);
  const ids = items.filter((a) => a.brokerage).map((a) => a.id);
  if (!ids.length) return items.map(holding);
  const state = await publicPositionPageState(db, hh, ids);
  const companies = await publicPositionCompanies(db, hh, state);
  return items.map((item) => {
    const asset = holding(item);
    if (item.brokerage) {
      if (
        state.visibleById.get(item.id) !== item.id ||
        state.byId.get(item.id)?.snapshot_id !== item.revision
      )
        asset.excluded ??= "superseded";
      const current = state.byId.get(item.id);
      if (!asset.excluded && current && asset.kind !== "cash") {
        asset.quantityMicros = z
          .int()
          .nonnegative()
          .nullable()
          .catch(null)
          .parse(current.quantity_micros);
        if (current.identity_kind && current.identity_key)
          asset.shareBasis = JSON.stringify([
            current.identity_kind,
            current.identity_key,
          ]);
      }
      asset.company = companies.get(item.id) ?? null;
    }
    return asset;
  });
}

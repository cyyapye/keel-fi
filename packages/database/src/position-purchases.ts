import {
  AcceptPurchasesSchema,
  AcceptDistributionsSchema,
  type AcceptDistributions,
  InvestmentHistorySchema,
  SharePriceEvidenceListSchema,
  SharePriceEvidenceSchema,
  PositionValuationEvidenceSchema,
  PurchaseReceiptSchema,
  type AcceptPurchases,
  type PurchaseReceipt,
  distributionHistoryChanged,
  deliverySelection,
  reviewedInvestmentFromReceipt,
  calculateValuationFromShares,
  assessValuationFromShares,
  valuationSharesKey,
  purchaseFeeSummary,
  netInvestedValuation,
} from "@keel/domain/position-purchases";
import {
  AcceptValuationSchema,
  ValuationRecordSchema,
  type AcceptValuation,
} from "@keel/domain/valuation-record";
import type { D1InvestmentReviewRepository } from "./investment-review";
import { D1PriceProxyRepository } from "./price-proxies";
import { unknownInvestmentTerms } from "@keel/domain/investment-details";

export class PositionPurchaseError extends Error {
  constructor(
    public readonly code: "not_found" | "stale" | "unsupported",
    message: string,
  ) {
    super(message);
    this.name = "PositionPurchaseError";
  }
}
export interface PositionPurchaseRepository {
  acceptDistributions?(
    subject: string,
    positionId: string,
    input: AcceptDistributions,
  ): Promise<PurchaseReceipt>;
  accept(
    subject: string,
    positionId: string,
    input: AcceptPurchases,
  ): Promise<PurchaseReceipt>;
}
export class D1PositionPurchaseRepository implements PositionPurchaseRepository {
  constructor(
    private readonly db: D1Database,
    private readonly review?: Pick<
      D1InvestmentReviewRepository,
      "retireTransitEstimate"
    >,
  ) {}
  private async current(subject: string, positionId: string) {
    const row = await this.db
      .prepare(
        `SELECT r.receipt_json FROM holding_positions p
      JOIN households h ON h.id=p.household_id
      JOIN users u ON u.id=h.owner_user_id
      LEFT JOIN holding_purchase_heads head ON head.household_id=p.household_id AND head.position_id=p.id
      LEFT JOIN holding_purchase_reviews r ON r.id=head.review_id
      WHERE p.id=? AND u.access_subject=?`,
      )
      .bind(positionId, subject)
      .first<{ receipt_json: string | null }>();
    if (!row)
      throw new PositionPurchaseError("not_found", "Position was not found.");
    return row.receipt_json
      ? PurchaseReceiptSchema.parse(JSON.parse(row.receipt_json))
      : null;
  }

  private historyQuery(hasCursor: boolean) {
    const range = hasCursor ? "AND (r.accepted_at,r.id,?) < (?,?,?)" : "";
    const identityRange = hasCursor
      ? "AND (r.recorded_at,r.id,?) < (?,?,?)"
      : "";
    const priorCompanies = `(SELECT json_group_array(json_object('id',company_id,'name',canonical_name)) FROM (
      SELECT e.company_id,e.canonical_name FROM json_each(identity_version.prior_company_mapping_ids_json) ids
      JOIN holding_position_exposure_mappings mapping ON mapping.id=ids.value
      JOIN canonical_exposures e ON e.id=mapping.exposure_id WHERE e.company_id IS NOT NULL ORDER BY e.company_id))`;
    const currentCompanies = `CASE json_extract(identity_submission.declaration_json,'$.company.mode')
      WHEN 'existing' THEN (SELECT json_group_array(json_object('id',company_id,'name',canonical_name)) FROM canonical_exposures
        WHERE household_id=identity_version.household_id AND company_id=json_extract(identity_submission.declaration_json,'$.company.companyId'))
      WHEN 'unassigned' THEN '[]' ELSE ${priorCompanies} END`;
    return this.db.prepare(`
      WITH owned AS MATERIALIZED (SELECT p.household_id,p.id AS position_id FROM holding_positions p
        JOIN households h ON h.id=p.household_id
        JOIN users u ON u.id=h.owner_user_id WHERE p.id=? AND u.access_subject=?),
      candidates AS (
        SELECT * FROM (SELECT r.id,r.accepted_at,'investment' AS kind
        FROM holding_purchase_reviews r
        WHERE r.household_id=(SELECT household_id FROM owned) AND r.position_id=? ${range} AND r.id IS NOT (
          SELECT first_submission.purchase_review_id FROM manual_holding_identity_versions first_identity
          JOIN manual_holding_submissions first_submission ON first_submission.identity_version_id=first_identity.id
          WHERE first_identity.position_id=(SELECT position_id FROM owned) AND first_identity.version=1)
        ORDER BY r.accepted_at DESC,r.id DESC LIMIT 31)
        UNION ALL SELECT * FROM (SELECT r.id,r.accepted_at,'link' AS kind
        FROM holding_position_link_reviews r
        WHERE r.household_id=(SELECT household_id FROM owned) AND r.source_position_id=? ${range}
        ORDER BY r.accepted_at DESC,r.id DESC LIMIT 31)
        UNION ALL SELECT * FROM (SELECT r.id,r.accepted_at,'link' AS kind
        FROM holding_position_link_reviews r
        WHERE r.household_id=(SELECT household_id FROM owned) AND r.target_position_id=? ${range}
        ORDER BY r.accepted_at DESC,r.id DESC LIMIT 31)
        UNION ALL SELECT * FROM (SELECT r.id,r.recorded_at AS accepted_at,'identity' AS kind
        FROM manual_holding_identity_versions r
        WHERE r.household_id=(SELECT household_id FROM owned) AND r.position_id=(SELECT position_id FROM owned) ${identityRange}
        ORDER BY r.recorded_at DESC,r.id DESC LIMIT 31)
      ), page AS (SELECT * FROM candidates ORDER BY accepted_at DESC,id DESC,kind DESC LIMIT 31)
      SELECT page.kind,page.id,page.accepted_at,r.receipt_json,
        prior.receipt_json AS previous_json,
        s.legal_vehicle_name AS source_label,t.legal_vehicle_name AS target_label,
        json_object('id',l.id,'sourcePositionId',l.source_position_id,
          'targetPositionId',l.target_position_id,'relationship',l.relationship,
          'state',l.state,'useSourceValue',json(CASE l.use_source_value WHEN 1 THEN 'true' ELSE 'false' END),
          'companyRenamed',json(CASE l.company_renamed WHEN 1 THEN 'true' ELSE 'false' END),
          'companyName',l.company_name,'formerCompanyName',l.former_company_name,
          'note',l.note,'acceptedAt',l.accepted_at) AS link_json,
        CASE WHEN page.kind='identity' THEN json_object('id',identity_version.id,'acceptedAt',identity_version.recorded_at,'initialInvestment',json(initial_purchase.receipt_json),'value',json_object(
          'name',identity_version.legal_vehicle_name,'kind',identity_version.position_kind,'ownerLabel',identity_version.owner_label,'companies',json(${currentCompanies}))) ELSE NULL END AS identity_json,
        CASE WHEN identity_prior.id IS NULL THEN NULL ELSE json_object('name',identity_prior.legal_vehicle_name,'kind',identity_prior.position_kind,
          'ownerLabel',identity_prior.owner_label,'companies',json(${priorCompanies})) END AS identity_previous_json
      FROM page
      LEFT JOIN holding_purchase_reviews r ON page.kind='investment' AND r.id=page.id
      LEFT JOIN holding_purchase_reviews prior ON prior.id=r.prior_id
        AND prior.household_id=r.household_id AND prior.position_id=r.position_id
      LEFT JOIN holding_position_link_reviews l ON page.kind='link' AND l.id=page.id
      LEFT JOIN holding_positions s ON s.id=l.source_position_id
      LEFT JOIN holding_positions t ON t.id=l.target_position_id
      LEFT JOIN manual_holding_identity_versions identity_version ON page.kind='identity' AND identity_version.id=page.id
      LEFT JOIN manual_holding_identity_versions identity_prior ON identity_prior.id=identity_version.prior_id
      LEFT JOIN manual_holding_submissions identity_submission ON identity_submission.identity_version_id=identity_version.id
      LEFT JOIN holding_purchase_reviews initial_purchase ON identity_version.version=1 AND initial_purchase.id=identity_submission.purchase_review_id
      WHERE EXISTS (SELECT 1 FROM owned)
      ORDER BY page.accepted_at DESC,page.id DESC,page.kind DESC
    `);
  }

  async history(
    subject: string,
    positionId: string,
    cursor?: {
      date: string;
      id: string;
      kind: "investment" | "link" | "identity";
    },
  ) {
    // Each indexed branch reads at most one page plus lookahead. Predecessors
    // follow saved identities, including tied timestamps and page boundaries.
    const bindBranch = (kind: string) => [
      positionId,
      ...(cursor ? [kind, cursor.date, cursor.id, cursor.kind] : []),
    ];
    const result = await this.historyQuery(Boolean(cursor))
      .bind(
        positionId,
        subject,
        ...bindBranch("investment"),
        ...bindBranch("link"),
        ...bindBranch("link"),
        ...(cursor ? ["identity", cursor.date, cursor.id, cursor.kind] : []),
      )
      .all<{
        kind: "investment" | "link" | "identity";
        id: string;
        accepted_at: string;
        receipt_json: string | null;
        previous_json: string | null;
        source_label: string | null;
        target_label: string | null;
        link_json: string;
        identity_json: string;
        identity_previous_json: string | null;
      }>();
    const rows = result.results.slice(0, 30);
    const last = rows.at(-1);
    return InvestmentHistorySchema.parse({
      entries: rows.map((row) =>
        row.kind === "investment"
          ? {
              kind: row.kind,
              receipt: PurchaseReceiptSchema.parse(
                JSON.parse(row.receipt_json!),
              ),
              previous: row.previous_json
                ? PurchaseReceiptSchema.parse(JSON.parse(row.previous_json))
                : null,
            }
          : row.kind === "identity"
            ? {
                kind: row.kind,
                receipt: JSON.parse(row.identity_json) as unknown,
                previous: row.identity_previous_json
                  ? (JSON.parse(row.identity_previous_json) as unknown)
                  : null,
              }
            : {
                kind: row.kind,
                receipt: JSON.parse(row.link_json) as unknown,
                sourceLabel: row.source_label,
                targetLabel: row.target_label,
              },
      ),
      next:
        result.results.length > 30 && last
          ? { date: last.accepted_at, id: last.id, kind: last.kind }
          : null,
    });
  }

  async acceptDistributions(
    subject: string,
    positionId: string,
    raw: AcceptDistributions,
  ): Promise<PurchaseReceipt> {
    const input = AcceptDistributionsSchema.parse(raw);
    const prior = await this.current(subject, positionId);
    if ((prior?.id ?? null) !== input.expectedReceiptId)
      throw new PositionPurchaseError(
        "stale",
        "The investment changed. Reload before saving.",
      );
    if (
      input.distributionReview.coverage.throughDate >
      new Date().toISOString().slice(0, 10)
    )
      throw new PositionPurchaseError(
        "unsupported",
        "Distribution history cannot be dated in the future.",
      );
    const details = prior?.details ?? { coversPosition: false, lots: [] };
    const priorEvents = new Map(
      details.distributionReview?.events.map((e) => [e.id, e]),
    );
    const transfers = input.distributionReview.events.flatMap((e) => {
      if (e.kind !== "in_kind" || !e.transfer) return [];
      const previous = priorEvents.get(e.id);
      // A closed account can disappear from the active list. Only a previously
      // received, unchanged lot may be closed without a new destination lookup.
      if (
        e.transfer.delivery === "received" &&
        e.transfer.soldMicros === e.quantityMicros &&
        previous?.kind === "in_kind" &&
        previous.transfer?.delivery === "received" &&
        previous.transfer.positionId === e.transfer.positionId &&
        previous.transfer.ticker === e.transfer.ticker &&
        previous.transfer.basisMinor === e.transfer.basisMinor &&
        previous.quantityMicros === e.quantityMicros &&
        previous.receivedOn === e.receivedOn
      )
        return [{ ...e.transfer, closed: true, unchanged: true }];
      return [
        {
          ...e.transfer,
          closed: false,
          unchanged:
            previous?.kind === "in_kind" &&
            previous.quantityMicros === e.quantityMicros &&
            JSON.stringify(previous.transfer) === JSON.stringify(e.transfer),
        },
      ];
    });
    const extra: D1PreparedStatement[] = [];
    const pending = transfers.filter(
      (t) => t.tracking && t.delivery === "pending",
    );
    if (pending.length) {
      if (
        pending.some(
          (t) => t.tracking!.remainingSelection !== deliverySelection(prior),
        ) ||
        details.valuation?.distributionScope?.treatment ===
          "includes_distributions"
      )
        throw new PositionPurchaseError(
          "unsupported",
          "Review the remaining investment value before counting shares separately.",
        );
      extra.push(
        this.db
          .prepare(
            `SELECT CASE WHEN NOT EXISTS (
        SELECT 1 FROM holding_positions src
        CROSS JOIN holding_import_application_heads h ON h.position_id=src.id
        LEFT JOIN holding_position_link_heads link ON link.target_position_id=src.id AND link.state='linked' AND link.use_source_value=1 AND link.household_id=src.household_id
        LEFT JOIN holding_import_application_heads other ON other.position_id=link.source_position_id
        WHERE src.id=? AND src.position_kind='spv_interest' AND src.currency='USD' AND h.snapshot_id=?
        AND NOT EXISTS (SELECT 1 FROM json_each(?) WHERE value<>COALESCE(other.snapshot_id,h.snapshot_id))
      ) THEN json('stale remaining value') ELSE 1 END`,
          )
          .bind(
            positionId,
            input.expectedSnapshotId,
            JSON.stringify(pending.map((t) => t.tracking!.remainingSnapshotId)),
          ),
      );
    }
    if (input.replaceEstimate) {
      const priced = input.distributionReview.events.flatMap((event) => {
        if (
          event.kind !== "in_kind" ||
          !event.quantityMicros ||
          !event.transfer?.positionId ||
          event.transfer.delivery !== "pending" ||
          !event.transfer.tracking?.mark
        )
          return [];
        const { mark, receivedMicros } = event.transfer.tracking;
        return [
          {
            date: mark.date,
            value:
              (BigInt(event.quantityMicros - receivedMicros) *
                BigInt(mark.priceMicros) +
                5_000_000_000n) /
              10_000_000_000n,
          },
        ];
      });
      if (
        priced.length !== 1 ||
        pending.length !== 1 ||
        pending[0]!.unchanged ||
        !pending[0]!.positionId
      )
        throw new PositionPurchaseError(
          "unsupported",
          "A replacement needs a priced pending release to a verified destination.",
        );
      extra.push(
        this.db
          .prepare(
            `SELECT CASE WHEN EXISTS (
        SELECT 1 FROM holding_purchase_heads h INDEXED BY holding_purchase_heads_household
        CROSS JOIN holding_purchase_reviews r ON r.id=h.review_id
        CROSS JOIN json_each(r.receipt_json,'$.details.distributionReview.events') e
        WHERE h.household_id=(SELECT household_id FROM holding_positions WHERE id=?) AND h.position_id<>?
        AND json_extract(e.value,'$.transfer.positionId')=? AND json_extract(e.value,'$.transfer.delivery')='pending'
      ) THEN json('competing receipt') ELSE 1 END`,
          )
          .bind(positionId, positionId, pending[0]!.positionId),
      );
      if (!this.review)
        throw new PositionPurchaseError(
          "unsupported",
          "Manual replacement requires the investment review service.",
        );
      try {
        extra.push(
          ...(await this.review.retireTransitEstimate(
            subject,
            positionId,
            input.replaceEstimate,
            priced[0]!,
          )),
        );
      } catch {
        throw new PositionPurchaseError(
          "stale",
          "Check that the pending value and price date match the original manual estimate, then reload if it changed.",
        );
      }
    }
    if (transfers.length) {
      const capital = reviewedInvestmentFromReceipt(prior);
      const net = capital?.netCapitalMinor ?? capital?.estimatedNetCapitalMinor;
      if (
        transfers.some(
          (t) =>
            t.tracking?.mark &&
            t.tracking.mark.date > new Date().toISOString().slice(0, 10),
        ) ||
        transfers.reduce((sum, t) => sum + BigInt(t.basisMinor ?? 0), 0n) >
          BigInt(net ?? 0)
      )
        throw new PositionPurchaseError(
          "unsupported",
          "Transferred cost cannot exceed the reviewed net investment.",
        );
      const linked = transfers.filter((t) => !t.closed && t.positionId);
      const valid = await this.db
        .prepare(
          `SELECT COUNT(*) matches FROM json_each(?) t
        CROSS JOIN holding_positions src ON src.id=?
        CROSS JOIN public_holding_active_positions a ON a.position_id=json_extract(t.value,'$.positionId') AND a.household_id=src.household_id
        CROSS JOIN holding_import_application_heads h ON h.position_id=a.position_id
        CROSS JOIN holding_position_snapshots s ON s.id=h.snapshot_id AND s.position_id=a.position_id
        WHERE s.currency='USD' AND s.ticker=json_extract(t.value,'$.ticker') AND lower(trim(s.instrument_type))<>'cash'
        AND NOT EXISTS (SELECT 1 FROM public_holding_source_heads r WHERE r.position_id=a.position_id AND r.decision='ignore')`,
        )
        .bind(JSON.stringify(linked), positionId)
        .first<number>("matches");
      if (valid !== linked.length)
        throw new PositionPurchaseError(
          "unsupported",
          "Choose a current brokerage holding for each release.",
        );
      const guarded = linked.filter((t) => t.tracking?.anchor && !t.unchanged);
      if (guarded.length) {
        // Reject stale ownership and quantities inside the source decision batch.
        extra.unshift(
          this.db
            .prepare(
              `SELECT CASE WHEN COUNT(*)<>? THEN json('stale inventory') ELSE 1 END
        FROM json_each(?) t CROSS JOIN holding_positions src ON src.id=? AND src.position_kind='spv_interest'
        CROSS JOIN public_holding_active_positions a ON a.position_id=json_extract(t.value,'$.positionId') AND a.household_id=src.household_id
        CROSS JOIN public_holding_security_heads k ON k.position_id=a.position_id AND k.household_id=src.household_id
        CROSS JOIN holding_import_application_heads h ON h.position_id=a.position_id
        CROSS JOIN holding_position_snapshots s ON s.id=h.snapshot_id AND s.position_id=a.position_id
        WHERE s.id=json_extract(t.value,'$.tracking.anchor.snapshotId') AND s.quantity_micros=json_extract(t.value,'$.tracking.anchor.quantityMicros')
        AND k.container_id=json_extract(t.value,'$.tracking.anchor.containerId')
        AND s.ticker=json_extract(t.value,'$.ticker') AND s.currency='USD'
        AND NOT EXISTS (SELECT 1 FROM public_holding_source_heads r WHERE r.position_id=a.position_id AND r.decision='ignore')`,
            )
            .bind(guarded.length, JSON.stringify(guarded), positionId),
        );
      }
    }
    // Expire only the dependent answer. The previous append-only receipt
    // retains both the original valuation and the payouts it was reviewed with.
    const valuation = details.valuation && { ...details.valuation };
    if (
      valuation?.distributionScope &&
      distributionHistoryChanged(
        details.distributionReview,
        input.distributionReview,
      )
    )
      delete valuation.distributionScope;
    return this.append(
      subject,
      positionId,
      {
        expectedSnapshotId: input.expectedSnapshotId,
        expectedReceiptId: input.expectedReceiptId,
        expectedTermsId: prior?.supersedesEconomicsTermsId,
        details: {
          ...details,
          investmentSnapshotId:
            details.investmentSnapshotId ??
            prior?.snapshotId ??
            input.expectedSnapshotId,
          ...(valuation ? { valuation } : {}),
          distributionReview: input.distributionReview,
        },
      },
      prior,
      false,
      extra,
    );
  }

  async acceptValuation(
    subject: string,
    positionId: string,
    raw: AcceptValuation,
  ) {
    const input = AcceptValuationSchema.parse(raw);
    const prior = await this.current(subject, positionId);
    if ((prior?.id ?? null) !== input.expectedReceiptId)
      throw new PositionPurchaseError(
        "stale",
        "The investment changed. Reload before saving.",
      );
    const record = input.record;
    if (record.origin === "at_cost" || record.id === "at-cost") {
      const supported = netInvestedValuation(prior, input.expectedSnapshotId);
      if (
        !supported ||
        input.method !== "total" ||
        JSON.stringify(record) !==
          JSON.stringify(ValuationRecordSchema.parse(supported))
      )
        throw new PositionPurchaseError(
          "stale",
          "The verified net investment changed. Reload before saving at cost.",
        );
    }
    if (
      [record.effectiveDate, record.priceDate].some(
        (date) => date && date > new Date().toISOString().slice(0, 10),
      )
    )
      throw new PositionPurchaseError(
        "unsupported",
        "A valuation cannot be dated in the future.",
      );
    if (record.sourceEvidenceId || record.watchEvidenceId) {
      const evidence = await this.valuationEvidence(subject, positionId);
      if (record.sourceEvidenceId) {
        const source = evidence.prices.find(
          (p) =>
            p.id === record.sourceEvidenceId ||
            p.id === `import:${record.sourceEvidenceId}`,
        );
        const linkedGpSource =
          source && record.origin === "gp" && source.positionId !== positionId
            ? await this.db
                .prepare(
                  `SELECT 1 FROM holding_position_link_heads
                WHERE target_position_id=? AND source_position_id=? AND state='linked' AND use_source_value=1`,
                )
                .bind(positionId, source.positionId)
                .first()
            : null;
        if (
          !source ||
          source.positionId !== record.sourcePositionId ||
          source.capturedAt !== record.sourceCapturedAt ||
          source.markMicros !== record.priceMicros ||
          source.markDate !== record.priceDate ||
          source.shareClass !== record.shareClass ||
          JSON.stringify(source.shareBasis ?? null) !==
            JSON.stringify(record.shareBasis ?? null) ||
          (source.positionId !== positionId &&
            !linkedGpSource &&
            (record.origin !== "proxy" || record.totalMinor !== null))
        )
          throw new PositionPurchaseError(
            "stale",
            "This source price changed. Reload the available sources.",
          );
      }
      if (
        record.watchEvidenceId &&
        !evidence.watch.some((w) => w.id === record.watchEvidenceId)
      )
        throw new PositionPurchaseError(
          "stale",
          "This evidence is no longer available for the holding.",
        );
    }
    const details: PurchaseReceipt["details"] = prior?.details ?? {
      investmentTerms: unknownInvestmentTerms(),
      coversPosition: false,
      lots: [],
    };
    const investmentSnapshotId =
      details.investmentSnapshotId ??
      prior?.snapshotId ??
      input.expectedSnapshotId;
    const calculation =
      record.followSource || investmentSnapshotId === input.expectedSnapshotId
        ? calculateValuationFromShares(details, record)
        : null;
    if (
      (input.method === "total" && record.totalMinor === null) ||
      (input.method === "shares" && calculation === null)
    )
      throw new PositionPurchaseError(
        "unsupported",
        (() => {
          const result = assessValuationFromShares(details, record);
          return result.ok
            ? "The investment source changed. Review its share coverage in Investment."
            : result.message;
        })(),
      );
    const preserved = [...(details.valuation?.records ?? [])];
    const reported = details.investmentTerms?.reportedValueReview;
    if (
      record.id !== "gp" &&
      reported?.effectiveDate &&
      !preserved.some((r) => r.id === "gp")
    )
      preserved.push({
        id: "gp",
        origin: "gp",
        totalMinor: reported.valueMinor,
        priceMicros: null,
        priceDate: null,
        effectiveDate: reported.effectiveDate,
        shareClass: null,
        carryStatus: reported.carryStatus,
        sourceLabel: reported.sourceLabel,
        sourceUrl: null,
        sourceEvidenceId: null,
        sourcePositionId: null,
        sourceCapturedAt: null,
        watchEvidenceId: null,
      });
    const records = preserved.filter((r) => r.id !== record.id);
    // Source identifiers are bounded; append-only receipts preserve earlier versions.
    if (records.length >= 30)
      throw new PositionPurchaseError(
        "unsupported",
        "Edit an existing valuation source.",
      );
    const receipt = await this.append(
      subject,
      positionId,
      {
        expectedSnapshotId: input.expectedSnapshotId,
        expectedReceiptId: input.expectedReceiptId,
        expectedTermsId: input.expectedTermsId,
        details: {
          ...details,
          investmentSnapshotId,
          investmentTerms: {
            ...(details.investmentTerms ?? unknownInvestmentTerms()),
            reportedValueReview: null,
          },
          lots: details.lots.map((lot) => ({ ...lot, mark: null })),
          valuation: {
            snapshotId: input.expectedSnapshotId,
            ...(input.distributionScope && {
              distributionScope: input.distributionScope,
            }),
            records: [...records, record],
            selected: {
              recordId: record.id,
              method: input.method,
              sharesKey:
                input.method === "shares" ? valuationSharesKey(details) : null,
            },
            ...(record.followSource && calculation
              ? {
                  calculation: {
                    policy: "linked-price-proxy-v1" as const,
                    quoteId: record.sourceEvidenceId!,
                    quantityReceiptId: prior!.id,
                    ...calculation,
                  },
                }
              : {}),
          },
        },
      },
      prior,
    );
    if (record.origin === "gp" && record.priceMicros !== null)
      await new D1PriceProxyRepository(this.db).refresh(subject);
    return receipt;
  }
  async valuationEvidence(subject: string, positionId: string) {
    const prices = await this.evidence(subject, positionId);
    const watch = await this.db
      .prepare(
        `
      SELECT DISTINCT o.id,o.source_title title,o.source_url url,o.published_at publishedAt,o.observed_fact fact
      FROM users u JOIN households h ON h.owner_user_id=u.id
      JOIN holding_position_exposure_heads m ON m.household_id=h.id AND m.position_id=? AND m.status='active'
      JOIN canonical_exposures e ON e.id=m.exposure_id AND e.household_id=h.id
      JOIN public_source_observations o ON o.company_id=e.company_id AND o.household_id=h.id
      WHERE u.access_subject=? ORDER BY o.published_at DESC,o.id DESC LIMIT 10
    `,
      )
      .bind(positionId, subject)
      .all();
    return PositionValuationEvidenceSchema.parse({
      prices,
      watch: watch.results,
    });
  }
  async evidence(subject: string, positionId: string) {
    // Only accepted source heads: history growth cannot multiply this read.
    // Related IDs require reviewed issuer mappings, never name matching.
    const result = await this.db
      .prepare(
        `
      WITH target AS MATERIALIZED (
        SELECT p.id,p.household_id FROM users u JOIN households h ON h.owner_user_id=u.id
        JOIN holding_positions p ON p.household_id=h.id WHERE u.access_subject=? AND p.id=?
      ), target_exposures AS MATERIALIZED (
        SELECT e.id,e.company_id,e.household_id FROM target t
        CROSS JOIN holding_position_exposure_heads m ON m.position_id=t.id AND m.household_id=t.household_id AND m.status='active'
        JOIN canonical_exposures e ON e.id=m.exposure_id AND e.household_id=t.household_id
      ), related_exposures AS MATERIALIZED (
        SELECT id,household_id FROM target_exposures
        UNION
        SELECT e.id,e.household_id FROM target_exposures t
        CROSS JOIN canonical_exposures e ON e.company_id=t.company_id AND e.household_id=t.household_id
      ), related_ids AS MATERIALIZED (
        SELECT id,household_id FROM target
        UNION
        SELECT l.source_position_id,l.household_id FROM target t
        CROSS JOIN holding_position_link_heads l ON l.target_position_id=t.id AND l.household_id=t.household_id
          AND l.state='linked' AND l.use_source_value=1
        UNION
        SELECT m.position_id,m.household_id FROM related_exposures related_exposure
        CROSS JOIN holding_position_exposure_heads m ON m.household_id=related_exposure.household_id AND m.exposure_id=related_exposure.id AND m.status='active'
      ), related AS MATERIALIZED (
        SELECT p.id,p.household_id,p.legal_vehicle_name,p.provider FROM related_ids related_id
        CROSS JOIN holding_positions p ON p.id=related_id.id AND p.household_id=related_id.household_id
      )
      SELECT q.id,priced_position.id positionId,priced_position.legal_vehicle_name positionLabel,
        CASE priced_position.provider WHEN 'tokenfolio' THEN 'Tokenfolio' ELSE q.source_label END sourceLabel,q.observed_at observedAt,q.observed_at capturedAt,
        json_object('costMicros',json_extract(e.evidence_json,'$.costMicros'),
          'markMicros',q.price_micros,'markDate',q.price_date,'shareClass',q.share_class,
          'shareBasis',json(q.basis_json),'priceSourcePositionId',q.source_position_id,
          'sourceMetadata',json(CASE WHEN class_quote.id IS NOT NULL OR basis_quote.id IS NOT NULL THEN json_object(
            'policy','accepted-source-continuation-v1','quoteId',class_quote.id,'shareBasisQuoteId',metadata_head.share_basis_quote_id,
            'shareClass',class_quote.share_class,'shareBasis',json(CASE WHEN metadata_head.share_basis_quote_id IS metadata_head.share_class_quote_id THEN class_quote.basis_json ELSE basis_quote.basis_json END)) END)) evidence_json
      FROM related priced_position
      CROSS JOIN holding_price_current_quotes head ON head.source_position_id=priced_position.id AND head.household_id=priced_position.household_id
      CROSS JOIN holding_price_quotes q ON q.id=head.quote_id
      LEFT JOIN holding_price_metadata_heads metadata_head ON metadata_head.source_position_id=priced_position.id AND metadata_head.household_id=priced_position.household_id
      LEFT JOIN holding_price_quotes class_quote ON class_quote.id=metadata_head.share_class_quote_id
      LEFT JOIN holding_price_quotes basis_quote ON basis_quote.id=(CASE WHEN metadata_head.share_basis_quote_id IS NOT metadata_head.share_class_quote_id THEN metadata_head.share_basis_quote_id END)
      LEFT JOIN holding_import_share_prices e ON e.import_row_id=q.import_row_id
      WHERE NOT EXISTS(SELECT 1 FROM holding_position_continuities c WHERE c.predecessor_position_id=priced_position.id)
      ORDER BY q.price_date DESC,q.accepted_at DESC,q.id LIMIT 120
    `,
      )
      .bind(subject, positionId)
      .all<{
        id: string;
        positionId: string;
        positionLabel: string;
        sourceLabel: string;
        observedAt: string;
        capturedAt: string;
        evidence_json: string;
      }>();
    return SharePriceEvidenceListSchema.parse(
      result.results.map(({ evidence_json, ...row }) =>
        SharePriceEvidenceSchema.parse({
          ...row,
          ...(JSON.parse(evidence_json) as Record<string, unknown>),
        }),
      ),
    );
  }
  async accept(
    subject: string,
    positionId: string,
    raw: AcceptPurchases,
  ): Promise<PurchaseReceipt> {
    const input = AcceptPurchasesSchema.parse(raw);
    const prior = await this.current(subject, positionId);
    if ((prior?.id ?? null) !== input.expectedReceiptId)
      throw new PositionPurchaseError(
        "stale",
        "The investment changed. Reload before saving.",
      );
    if (
      input.details.distributionReview !== undefined &&
      JSON.stringify(input.details.distributionReview) !==
        JSON.stringify(prior?.details.distributionReview)
    )
      throw new PositionPurchaseError(
        "unsupported",
        "Save distribution changes through the distribution review.",
      );
    if (prior?.details.distributionReview)
      input.details.distributionReview = prior.details.distributionReview;
    // A purchase editor cannot overwrite the valuation partition.
    delete input.details.valuation;
    input.details.investmentSnapshotId = input.expectedSnapshotId;
    if (prior?.details.valuation) {
      input.details.valuation = prior.details.valuation;
      input.details.lots = input.details.lots.map((lot) => ({
        ...lot,
        mark: null,
      }));
      if (input.details.investmentTerms)
        input.details.investmentTerms.reportedValueReview = null;
    }
    const feeIds = new Set<string>();
    const lotIds = new Set(input.details.lots.map((l) => l.id));
    for (const lot of input.details.lots) {
      if (!lot.fees) continue;
      for (const fee of lot.fees) {
        if (fee.paymentStatus === "unpaid") fee.treatment = "separate";
        if (
          feeIds.has(fee.id) ||
          fee.coveredLotIds.some((id) => !lotIds.has(id))
        )
          throw new PositionPurchaseError(
            "unsupported",
            "Record each fee once and link it only to this investment's acquisitions.",
          );
        feeIds.add(fee.id);
      }
      if (new Set(lot.fees.map((f) => f.id)).size !== lot.fees.length)
        throw new PositionPurchaseError(
          "unsupported",
          "Fee identifiers must be unique within an acquisition.",
        );
      const fees = purchaseFeeSummary(lot);
      if (lot.feesComplete && !fees)
        throw new PositionPurchaseError(
          "unsupported",
          "Complete the fee basis and prepaid duration.",
        );
      if (fees) {
        const retained =
          lot.grossCashMinor === null
            ? null
            : BigInt(lot.grossCashMinor) -
              BigInt(
                lot.capitalReturn?.status === "received"
                  ? lot.capitalReturn.amountMinor
                  : 0,
              );
        if (retained !== null && BigInt(fees.amountMinor) > retained)
          throw new PositionPurchaseError(
            "unsupported",
            "Upfront fees exceed cash after refunds.",
          );
        // Explicit net-capital bases remain evidence even when the fee is estimated.
        for (const fee of lot.fees)
          if (
            fee.method === "percentage" &&
            fee.basis === "net_capital" &&
            fee.basisMinor === null
          )
            fee.basisMinor = lot.netCapitalMinor;
        lot.upfrontDeductionsMinor = fees.estimated ? null : fees.amountMinor;
        lot.netCapitalMinor =
          fees.estimated || lot.grossCashMinor === null
            ? null
            : Number(
                BigInt(lot.grossCashMinor) -
                  BigInt(
                    lot.capitalReturn?.status === "received"
                      ? lot.capitalReturn.amountMinor
                      : 0,
                  ) -
                  BigInt(fees.amountMinor),
              );
      }
    }
    const selectedRecord = prior?.details.valuation?.records.find(
      (r) => r.id === prior.details.valuation?.selected?.recordId,
    );
    if (
      prior?.details.valuation?.selected?.method === "shares" &&
      valuationSharesKey(input.details) !== valuationSharesKey(prior.details)
    )
      if (selectedRecord?.followSource) {
        const result = assessValuationFromShares(input.details, selectedRecord);
        if (!result.ok)
          throw new PositionPurchaseError("unsupported", result.message);
        input.details.valuation = {
          ...prior.details.valuation,
          selected: {
            ...prior.details.valuation.selected,
            sharesKey: valuationSharesKey(input.details),
          },
          calculation: {
            policy: "linked-price-proxy-v1",
            quoteId: selectedRecord.sourceEvidenceId!,
            quantityReceiptId: prior.id,
            ...result.calculation,
          },
        };
      } else
        input.details.valuation = {
          ...prior.details.valuation,
          selected: null,
        };
    return this.append(
      subject,
      positionId,
      input,
      prior,
      Boolean(
        prior &&
        valuationSharesKey(input.details) !== valuationSharesKey(prior.details),
      ),
    );
  }

  private async append(
    subject: string,
    positionId: string,
    raw: AcceptPurchases,
    prior: PurchaseReceipt | null,
    ownsQuantity = false,
    extra: D1PreparedStatement[] = [],
  ): Promise<PurchaseReceipt> {
    const input = AcceptPurchasesSchema.parse(raw);
    const position = await this.db
      .prepare(
        `SELECT p.household_id,p.position_kind,p.provider,p.currency,u.id user_id
      FROM users u JOIN households h ON h.owner_user_id=u.id JOIN holding_positions p ON p.household_id=h.id
      WHERE u.access_subject=? AND p.id=?`,
      )
      .bind(subject, positionId)
      .first<{
        household_id: string;
        position_kind: string;
        provider: string;
        currency: string;
        user_id: string;
      }>();
    if (!position)
      throw new PositionPurchaseError("not_found", "Position was not found.");
    if (
      (position.position_kind !== "spv_interest" &&
        position.provider !== "manual") ||
      position.currency !== "USD"
    )
      throw new PositionPurchaseError(
        "unsupported",
        "Investment details support USD SPVs and manual investments.",
      );
    const referenced = input.details.lots.filter(
      (lot) =>
        lot.mark?.sourceEvidenceId &&
        (input.details.investmentSnapshotId !==
          (prior?.details.investmentSnapshotId ?? prior?.snapshotId) ||
          JSON.stringify(lot) !==
            JSON.stringify(
              prior?.details.lots.find((old) => old.id === lot.id),
            )),
    );
    if (referenced.length) {
      const evidence = await this.evidence(subject, positionId);
      for (const lot of referenced) {
        const mark = lot.mark!;
        const source = evidence.find(
          (item) =>
            item.id === mark.sourceEvidenceId ||
            item.id === `import:${mark.sourceEvidenceId}`,
        );
        if (
          !source ||
          source.markMicros !== mark.priceMicros ||
          (source.markDate !== null &&
            source.markDate !== mark.effectiveDate) ||
          (mark.proxy
            ? mark.proxy.capturedAt !== source.capturedAt
            : mark.comparableConfirmed !== true) ||
          (source.shareClass !== null &&
            (mark.proxy
              ? source.shareClass.toLowerCase() !==
                mark.shareClass?.toLowerCase()
              : source.shareClass.toLowerCase() !==
                lot.shareClass?.toLowerCase()))
        )
          throw new PositionPurchaseError(
            "stale",
            "The selected price changed or its valuation choice needs review. Reload its evidence.",
          );
      }
    }
    const receipt = PurchaseReceiptSchema.parse({
      supersedesEconomicsTermsId: input.expectedTermsId,
      id: crypto.randomUUID(),
      positionId,
      snapshotId: input.expectedSnapshotId,
      currency: position.currency,
      details: input.details,
      acceptedAt: new Date().toISOString(),
    });
    if (
      ownsQuantity &&
      receipt.details.valuation?.calculation &&
      input.details.investmentSnapshotId === input.expectedSnapshotId
    ) {
      receipt.details.valuation.calculation.quantityReceiptId = receipt.id;
    }
    try {
      const decision = this.db
        .prepare(
          `INSERT INTO holding_purchase_reviews(id,household_id,position_id,snapshot_id,prior_id,receipt_json,reviewer_user_id,accepted_at) VALUES(?,?,?,?,?,?,?,?)`,
        )
        .bind(
          receipt.id,
          position.household_id,
          positionId,
          receipt.snapshotId,
          input.expectedReceiptId,
          JSON.stringify(receipt),
          position.user_id,
          receipt.acceptedAt,
        );
      if (extra.length) await this.db.batch([...extra, decision]);
      else await decision.run();
    } catch (error) {
      if (
        error instanceof Error &&
        /malformed JSON|investment review stale|purchase (?:review stale|snapshot stale|provenance mismatch|price evidence stale|value evidence stale|unified terms downgrade|economics review stale|capital does not reconcile|capital refund invalid|distribution invalid)/u.test(
          error.message,
        )
      )
        throw new PositionPurchaseError(
          "stale",
          "The position or purchase details changed. Reload and review again.",
        );
      throw error;
    }
    return receipt;
  }
}

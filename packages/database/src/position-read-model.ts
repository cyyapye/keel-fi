import { brokerageDuplicates } from "./brokerage-duplicates";
import { currentIssuerEvidence } from "./legal-issuer-scans";
import {
  PriceProxyStatusSchema,
  PurchaseReceiptSchema,
} from "@keel/domain/position-purchases";
import {
  LinkedReportedValueSchema,
  investmentSourceFreshness,
  InvestmentPositionViewSchema,
  InvestmentPositionRecordSchema,
  MappedCompanySchema,
  LegalEntityNameEvidenceSchema,
  importedLegalEntityNameEvidence,
  reviewedInvestmentNameEvidence,
  InvestmentCoverageCompletenessSchema,
  type InvestmentPositionConnection,
  type InvestmentPositionContainer,
  type InvestmentPositionRecord,
  type InvestmentPositionView,
} from "@keel/domain/position-read-model";
import {
  PositionEconomicsTermsSchema,
  PurchaseFeeSchema,
  ReportedPositionEconomicsTermsSchema,
} from "@keel/domain/position-economics";
import { PositionValueAdjustmentSchema } from "@keel/domain/position-value";
import {
  InvestmentCompanyReceiptSchema,
  InvestmentReviewStateSchema,
  sourceInvestmentAmount,
} from "@keel/domain/investment-review";
import { LegalNameDocumentReferenceSchema } from "@keel/domain/provider-legal-documents";
import { z } from "zod";
import {
  NetBenefitsSummary,
  NetBenefitsRefresh,
  InvestmentTaxLotsPageSchema,
} from "@keel/domain/investment-history";
import {
  publicSourceState,
  bindPublicSourceState,
} from "./public-source-state";
import { AutomaticInvestmentReviewSchema } from "@keel/domain/automatic-investment-review";

type HouseholdIdentity = {
  household_id: string;
};

type InvestmentConnectionRow = {
  connection_id: string;
  adapter_type: "plaid-investments" | "angellist-import" | "manual";
  institution_key: string;
  institution_label: string;
  lifecycle_state: "pending" | "active" | "paused" | "disconnected";
};

type InvestmentContainerRow = {
  connection_id: string;
  container_id: string;
  container_label: string;
  container_kind:
    | "brokerage"
    | "ira"
    | "retirement"
    | "trust"
    | "entity"
    | "unresolved"
    | "other";
  tax_treatment: "taxable" | "tax_deferred" | "tax_exempt" | "unknown";
  coverage_json: string | null;
};

type InvestmentPositionRow = {
  basis_history: string | null;
  basis_capture: string | null;
  basis_date: string | null;
  manual_context_json: string | null;
  latest_gp_json?: string | null;
  tokenfolio_history?: string | null;
  market_quote_json?: string | null;
  purchase_receipt_json?: string | null;
  price_proxy_status_json?: string | null;
  has_linked_records: number;
  linked_value_json: string | null;
  renamed_company_json: string | null;
  container_id: string;
  position_id: string;
  legal_vehicle_name: string;
  accepted_legal_name: string | null;
  imported_legal_vehicle_name: string;
  owner_label: string;
  reported_exposure_name: string | null;
  mapped_company_json: string | null;
  position_kind: "direct" | "spv_interest" | "fund_interest";
  opened_on: string | null;
  ownership_version: number;
  association_basis: "provider_provenance" | "reviewed_import" | "manual";
  snapshot_id: string;
  snapshot_fingerprint: string;
  snapshot_observed_at: string;
  provider_status: "live" | "realized";
  invested_minor: number | null;
  allocation_minor: number | null;
  unrealized_value_minor: number | null;
  unrealized_value_state: "reported" | "locked" | "not_reported";
  realized_value_minor: number | null;
  net_value_minor: number | null;
  net_value_state: "reported" | "locked" | "not_reported";
  instrument_type: string;
  currency: string;
  quantity_micros: number | null;
  ticker: string | null;
  cost_basis_minor: number | null;
  prior_snapshot_id: string | null;
  prior_snapshot_observed_at: string | null;
  prior_snapshot_unrealized_value_minor: number | null;
  prior_snapshot_unrealized_value_state:
    "reported" | "locked" | "not_reported" | null;
  accepted_at: string;
  source_label: string;
  effective_date: string;
  retrieved_at: string;
  import_provider: string;
  legal_name_evidence_json: string | null;
  agreement_scans_json: string;
  investment_review_json?: string | null;
  company_review_json?: string | null;
  automatic_review_json?: string | null;
  economics_decision_source?: string | null;
  incoming_document_json?: string | null;
  adjustment_id: string | null;
  adjustment_supersedes_proposal_id: string | null;
  adjustment_snapshot_id: string | null;
  adjustment_prior_value_state: "reported" | "locked" | "not_reported" | null;
  adjustment_prior_value_minor: number | null;
  adjustment_value_minor: number | null;
  adjustment_currency: string | null;
  adjustment_effective_date: string | null;
  adjustment_source_kind: "gp_update" | "news_article" | "other" | null;
  adjustment_source_label: string | null;
  adjustment_source_url: string | null;
  adjustment_commentary: string | null;
  adjustment_accepted_at: string | null;
  prior_adjustment_effective_date: string | null;
  economics_id: string | null;
  economics_snapshot_id: string | null;
  economics_commitment_minor: number | null;
  economics_funded_minor: number | null;
  economics_capital_basis: "gross_commitment" | "net_invested" | null;
  economics_gross_commitment_minor: number | null;
  economics_setup_fee_ppm: number | null;
  economics_purchase_fee_json: string | null;
  economics_annual_admin_fee_ppm: number | null;
  economics_admin_fee_years: number | null;
  economics_carry_ppm: number | null;
  economics_note: string | null;
  economics_accepted_at: string | null;
  reported_management_fee_ppm: number | null;
  reported_carry_ppm: number | null;
};

type ConnectionBuilder = {
  readonly value: InvestmentPositionConnection;
  readonly containers: Map<string, InvestmentPositionContainer>;
};

const RECONCILED_HISTORY_CONNECTION_PREFIX =
  "reconciled-holding-connection-v1:";

async function all<T>(statement: D1PreparedStatement): Promise<readonly T[]> {
  const result = await statement.all<T>();
  return result.results;
}

const IncomingDocumentsSchema = z
  .array(LegalNameDocumentReferenceSchema)
  .max(6);

const basisHistory = InvestmentTaxLotsPageSchema.shape.coverage.extend({
  lotsCapture: z.string().optional(),
  lotsAsOf: z.string().optional(),
  reviewedBasis: z
    .object({
      decision: z.literal("accept_investment_basis"),
      ticker: z.string(),
      asOf: z.iso.date(),
      quantityMicros: z.int().positive(),
      amountMinor: z.int().positive(),
      evidenceId: z.string().min(1),
    })
    .optional(),
  estimate: z
    .object({
      summary: NetBenefitsSummary,
      refresh: NetBenefitsRefresh.optional(),
    })
    .optional(),
});

function currentBasis(
  row: InvestmentPositionRow,
): InvestmentPositionRecord["basisEvidence"] {
  if (
    !row.basis_history ||
    !row.basis_capture ||
    !row.basis_date ||
    !row.quantity_micros ||
    row.currency !== "USD"
  )
    return;
  const history = basisHistory.parse(JSON.parse(row.basis_history));
  const scope = {
    snapshotId: row.snapshot_id,
    quantityMicros: row.quantity_micros,
  };
  const { summary, refresh } = history.estimate ?? {};
  if (
    summary &&
    summary.ticker === row.ticker &&
    (!refresh || !history.estimateStatus)
  ) {
    const selected =
      refresh && !refresh.matchesStatementSnapshot ? refresh : summary;
    if (selected.quantityMicros === row.quantity_micros)
      return {
        ...scope,
        source: selected === summary ? "statement" : "activity",
        amountMinor: selected.costBasisMinor,
        evidenceId: selected.evidenceId,
        asOf: selected.asOf,
      };
  }
  // The undated, zero-dollar transfer placeholder some brokers send is
  // neither a purchase nor evidence that the transferred shares cost zero.
  if (
    history.status === "complete" &&
    history.allDatesKnown &&
    history.allBasisKnown &&
    history.knownBasisMinor &&
    history.reportedQuantityMicros === row.quantity_micros &&
    history.coveredQuantityMicros === row.quantity_micros
  )
    return {
      ...scope,
      source: "lots",
      amountMinor: history.knownBasisMinor,
      evidenceId: history.lotsCapture ?? row.basis_capture,
      asOf: (history.lotsAsOf ?? row.basis_date).slice(0, 10),
    };
  const reviewed = history.reviewedBasis;
  if (
    reviewed &&
    reviewed.ticker === row.ticker &&
    reviewed.quantityMicros === row.quantity_micros
  )
    return {
      ...scope,
      source: "review",
      amountMinor: reviewed.amountMinor,
      evidenceId: reviewed.evidenceId,
      asOf: reviewed.asOf,
    };
  return undefined;
}

function positionFromRow(
  row: InvestmentPositionRow,
  asOf: string,
): InvestmentPositionRecord {
  const acceptedValueAdjustment =
    row.adjustment_id === null
      ? null
      : PositionValueAdjustmentSchema.parse({
          id: row.adjustment_id,
          positionId: row.position_id,
          snapshotId: row.adjustment_snapshot_id,
          priorValueState: row.adjustment_prior_value_state,
          priorValueMinor: row.adjustment_prior_value_minor,
          valueMinor: row.adjustment_value_minor,
          currency: row.adjustment_currency,
          effectiveDate: row.adjustment_effective_date,
          sourceKind: row.adjustment_source_kind,
          sourceLabel: row.adjustment_source_label,
          sourceUrl: row.adjustment_source_url,
          commentary: row.adjustment_commentary,
          acceptedAt: row.adjustment_accepted_at,
        });
  const priorValue =
    acceptedValueAdjustment !== null
      ? {
          state: acceptedValueAdjustment.priorValueState,
          minor: acceptedValueAdjustment.priorValueMinor,
          observedAt:
            row.adjustment_supersedes_proposal_id === null
              ? row.snapshot_observed_at
              : `${row.prior_adjustment_effective_date}T00:00:00.000Z`,
        }
      : row.prior_snapshot_id === null ||
          row.prior_snapshot_observed_at === null ||
          row.prior_snapshot_unrealized_value_state === null
        ? null
        : {
            state: row.prior_snapshot_unrealized_value_state,
            minor: row.prior_snapshot_unrealized_value_minor,
            observedAt: row.prior_snapshot_observed_at,
          };
  const acceptedEconomicsTerms =
    row.economics_id === null
      ? null
      : PositionEconomicsTermsSchema.parse({
          id: row.economics_id,
          positionId: row.position_id,
          acceptedAgainstSnapshotId: row.economics_snapshot_id,
          commitmentMinorAtAcceptance: row.economics_commitment_minor,
          fundedMinorAtAcceptance: row.economics_funded_minor,
          capitalBasis: row.economics_capital_basis,
          grossCommitmentMinor: row.economics_gross_commitment_minor,
          setupFeePpm: row.economics_setup_fee_ppm,
          purchaseFee:
            row.economics_purchase_fee_json == null
              ? null
              : PurchaseFeeSchema.parse(
                  JSON.parse(row.economics_purchase_fee_json),
                ),
          annualAdminFeePpm: row.economics_annual_admin_fee_ppm,
          adminFeeYears: row.economics_admin_fee_years,
          carryPpm: row.economics_carry_ppm,
          note: row.economics_note,
          acceptedAt: row.economics_accepted_at,
          decisionSource: row.economics_decision_source ?? undefined,
        });
  const reportedEconomicsTerms =
    row.reported_management_fee_ppm === null && row.reported_carry_ppm === null
      ? null
      : ReportedPositionEconomicsTermsSchema.parse({
          managementFeePpm: row.reported_management_fee_ppm,
          carryPpm: row.reported_carry_ppm,
          sourceLabel: row.source_label,
          observedAt: row.retrieved_at,
        });
  return {
    ...(row.tokenfolio_history
      ? {
          tokenfolioHistory:
            InvestmentPositionRecordSchema.shape.tokenfolioHistory.parse(
              JSON.parse(row.tokenfolio_history),
            ),
        }
      : {}),
    basisEvidence: currentBasis(row),
    manualContext:
      row.manual_context_json == null
        ? null
        : InvestmentPositionRecordSchema.shape.manualContext.parse(
            JSON.parse(row.manual_context_json),
          ),
    hasLinkedRecords: row.has_linked_records === 1,
    linkedReportedValue:
      row.linked_value_json == null
        ? null
        : LinkedReportedValueSchema.parse(JSON.parse(row.linked_value_json)),
    id: row.position_id,
    legalVehicleName: row.legal_vehicle_name,
    ...(row.accepted_legal_name === null
      ? {}
      : { acceptedLegalName: row.accepted_legal_name }),
    ...(row.automatic_review_json == null
      ? {}
      : {
          automaticReview: AutomaticInvestmentReviewSchema.parse(
            JSON.parse(row.automatic_review_json),
          ),
        }),
    ...(row.investment_review_json == null
      ? {}
      : {
          investmentReview: InvestmentReviewStateSchema.parse(
            JSON.parse(row.investment_review_json),
          ),
        }),
    ...(row.company_review_json == null
      ? {}
      : {
          companyReview: InvestmentCompanyReceiptSchema.parse(
            JSON.parse(row.company_review_json),
          ),
        }),
    legalEntityNameEvidence: currentIssuerEvidence(
      reviewedInvestmentNameEvidence(
        row.import_provider !== "angellist" &&
          row.legal_name_evidence_json != null
          ? LegalEntityNameEvidenceSchema.parse(
              JSON.parse(row.legal_name_evidence_json),
            )
          : importedLegalEntityNameEvidence(
              row.import_provider,
              row.import_provider === "wefunder"
                ? row.imported_legal_vehicle_name
                : row.legal_vehicle_name,
            ),
        row.investment_review_json == null
          ? null
          : InvestmentReviewStateSchema.parse(
              JSON.parse(row.investment_review_json),
            ),
        IncomingDocumentsSchema.parse(
          JSON.parse(row.incoming_document_json ?? "[]"),
        ),
      ),
      row.agreement_scans_json,
    ),
    ownerLabel: row.owner_label,
    reportedExposureName: row.reported_exposure_name,
    mappedCompany:
      row.mapped_company_json == null
        ? null
        : MappedCompanySchema.parse(JSON.parse(row.mapped_company_json)),
    renamedCompany:
      row.renamed_company_json == null
        ? null
        : InvestmentPositionRecordSchema.shape.renamedCompany.parse(
            JSON.parse(row.renamed_company_json),
          ),
    kind: row.position_kind,
    openedOn: row.opened_on,
    reviewStatus: "accepted",
    acceptedAt: row.accepted_at,
    ownershipVersion: row.ownership_version,
    ownershipBasis: row.association_basis,
    source: {
      label: row.source_label,
      effectiveDate: row.effective_date,
      retrievedAt: row.retrieved_at,
      freshness: investmentSourceFreshness(row.retrieved_at, asOf),
    },
    snapshot: {
      id: row.snapshot_id,
      fingerprint: row.snapshot_fingerprint,
      observedAt: row.snapshot_observed_at,
      providerStatus: row.provider_status,
      investedMinor: row.invested_minor,
      allocationMinor: row.allocation_minor,
      investmentAmountMinor: sourceInvestmentAmount(
        row.import_provider,
        row.invested_minor,
        row.allocation_minor,
      ),
      unrealizedValue: {
        state: row.unrealized_value_state,
        minor: row.unrealized_value_minor,
      },
      realizedValueMinor: row.realized_value_minor,
      netValue: {
        state: row.net_value_state,
        minor: row.net_value_minor,
      },
      instrumentType: row.instrument_type,
      currency: row.currency,
      quantityMicros: row.quantity_micros,
      ticker: row.ticker,
      costBasisMinor: row.cost_basis_minor,
    },
    priceProxyStatus: row.price_proxy_status_json
      ? PriceProxyStatusSchema.parse(JSON.parse(row.price_proxy_status_json))
      : null,
    purchaseReceipt:
      row.purchase_receipt_json == null
        ? null
        : PurchaseReceiptSchema.parse({
            ...(JSON.parse(row.purchase_receipt_json) as Record<
              string,
              unknown
            >),
            latestGpPrice: row.latest_gp_json
              ? (JSON.parse(row.latest_gp_json) as unknown)
              : undefined,
            publicClose: row.market_quote_json
              ? (JSON.parse(row.market_quote_json) as unknown)
              : undefined,
          }),
    acceptedValueAdjustment,
    acceptedEconomicsTerms,
    reportedEconomicsTerms,
    priorValue,
  };
}

function groupRows(
  connectionRows: readonly InvestmentConnectionRow[],
  containerRows: readonly InvestmentContainerRow[],
  positionRows: readonly InvestmentPositionRow[],
  asOf: string,
): InvestmentPositionView {
  const connections = new Map<string, ConnectionBuilder>();
  const containers = new Map<string, InvestmentPositionContainer>();

  for (const row of connectionRows) {
    const value: InvestmentPositionConnection = {
      id: row.connection_id,
      purpose: row.connection_id.startsWith(
        RECONCILED_HISTORY_CONNECTION_PREFIX,
      )
        ? "reviewed_history"
        : "source",
      adapterType: row.adapter_type,
      institutionKey: row.institution_key,
      institutionLabel: row.institution_label,
      lifecycleState: row.lifecycle_state,
      containers: [],
    };
    connections.set(row.connection_id, { value, containers: new Map() });
  }

  for (const row of containerRows) {
    const connection = connections.get(row.connection_id);
    if (connection === undefined) {
      throw new Error("Investment container is missing its connection.");
    }
    const coverage =
      row.coverage_json === null
        ? null
        : z
            .object({
              completeness: InvestmentCoverageCompletenessSchema,
              observedAt: z.string(),
            })
            .parse(JSON.parse(row.coverage_json));
    const container: InvestmentPositionContainer = {
      id: row.container_id,
      label: row.container_label,
      kind: row.container_kind,
      taxTreatment: row.tax_treatment,
      coverage: coverage && {
        ...coverage,
        freshness: investmentSourceFreshness(coverage.observedAt, asOf),
      },
      positions: [],
    };
    connection.containers.set(row.container_id, container);
    connection.value.containers.push(container);
    containers.set(row.container_id, container);
  }

  for (const row of positionRows) {
    const container = containers.get(row.container_id);
    if (container === undefined) {
      throw new Error("Investment position is missing its current container.");
    }
    container.positions.push(positionFromRow(row, asOf));
  }

  return InvestmentPositionViewSchema.parse({
    asOf,
    connections: [...connections.values()].map(({ value }) => value),
  });
}

export interface InvestmentPositionViewRepository {
  list(
    accessSubject: string,
    asOf?: string,
    includeLinked?: boolean,
  ): Promise<InvestmentPositionView>;
}

export class D1InvestmentPositionViewRepository implements InvestmentPositionViewRepository {
  public constructor(private readonly db: D1Database) {}

  public async list(
    accessSubject: string,
    asOf = new Date().toISOString(),
    includeLinked = false,
  ): Promise<InvestmentPositionView> {
    InvestmentPositionViewSchema.shape.asOf.parse(asOf);
    const identity = await this.findIdentity(accessSubject);
    return this.listForHousehold(identity.household_id, asOf, includeLinked);
  }

  public async listForHousehold(
    householdId: string,
    asOf = new Date().toISOString(),
    includeLinked = false,
    history: "current" | "withPrior" = "withPrior",
    privatePositionId?: string,
  ): Promise<InvestmentPositionView> {
    InvestmentPositionViewSchema.shape.asOf.parse(asOf);
    // A private valuation can depend on another position in the same
    // company. Include those anchors without loading unrelated investments.
    const scope =
      privatePositionId === undefined
        ? undefined
        : await all<{
            position_id: string;
            container_id: string;
            connection_id: string;
          }>(
            this.db
              .prepare(
                `
      WITH selected(position_id) AS (
        SELECT id FROM holding_positions WHERE id=? AND household_id=?
          AND provider IN ('angellist','sydecar','tokenfolio','wefunder','manual')
        UNION
        SELECT peer.position_id FROM holding_position_exposure_heads target
        CROSS JOIN canonical_exposures exposure ON exposure.id=target.exposure_id
          AND exposure.household_id=target.household_id AND exposure.exposure_kind='private_company'
        CROSS JOIN holding_position_exposure_heads peer
          ON peer.household_id=target.household_id AND peer.exposure_id=target.exposure_id AND peer.status='active'
        WHERE target.position_id=? AND target.household_id=? AND target.status='active'
      )
      SELECT p.id position_id, o.container_id, c.connection_id
      FROM selected s CROSS JOIN holding_positions p ON p.id=s.position_id AND p.household_id=?
      CROSS JOIN holding_position_ownerships o ON o.id=(
        SELECT id FROM holding_position_ownerships latest
        WHERE latest.position_id=p.id ORDER BY version DESC LIMIT 1)
      CROSS JOIN ownership_containers c ON c.id=o.container_id AND c.household_id=p.household_id
      WHERE p.provider IN ('angellist','sydecar','tokenfolio','wefunder','manual')
    `,
              )
              .bind(
                privatePositionId,
                householdId,
                privatePositionId,
                householdId,
                householdId,
              ),
          );
    if (scope?.length === 0) return { asOf, connections: [] };
    const selected = (
      field: "position_id" | "connection_id" | "container_id",
    ) =>
      scope === undefined
        ? []
        : [JSON.stringify([...new Set(scope.map((row) => row[field]))])];
    const [connectionRows, containerRows, positionRows] = await Promise.all([
      all<InvestmentConnectionRow>(
        this.db
          .prepare(
            `SELECT
             connection.id AS connection_id,
             connection.adapter_type,
             connection_version.institution_key,
             connection_version.institution_label,
             connection_version.lifecycle_state
           FROM ${privatePositionId === undefined ? "investment_connections connection" : "json_each(?) chosen CROSS JOIN investment_connections connection ON connection.id=chosen.value"}
           JOIN investment_connection_versions connection_version
             ON connection_version.id = (
               SELECT id FROM investment_connection_versions latest
               WHERE latest.connection_id = connection.id
               ORDER BY version DESC LIMIT 1
             )
           WHERE connection.household_id = ?
           ORDER BY lower(connection_version.institution_label), connection.id`,
          )
          .bind(...selected("connection_id"), householdId),
      ),
      all<InvestmentContainerRow>(
        this.db
          .prepare(
            `SELECT
             container.connection_id,
             container.id AS container_id,
             container_version.display_label AS container_label,
             container_version.container_kind,
             container_version.tax_treatment,
             (SELECT json_object('completeness',latest_coverage.completeness,'observedAt',latest_coverage.observed_at)
               FROM holding_import_coverages latest_coverage
               WHERE latest_coverage.container_id = container.id
                 AND latest_coverage.household_id = container.household_id
               ORDER BY latest_coverage.observed_at DESC,
                        latest_coverage.created_at DESC,
                        latest_coverage.id DESC
               LIMIT 1
             ) AS coverage_json
           FROM ${privatePositionId === undefined ? "ownership_containers container" : "json_each(?) chosen CROSS JOIN ownership_containers container ON container.id=chosen.value"}
           JOIN ownership_container_versions container_version
             ON container_version.id = (
               SELECT id FROM ownership_container_versions latest
               WHERE latest.container_id = container.id
               ORDER BY version DESC LIMIT 1
             )
           WHERE container.household_id = ?
           ORDER BY container.connection_id,
                    lower(container_version.display_label),
                    container.id`,
          )
          .bind(...selected("container_id"), householdId),
      ),
      all<InvestmentPositionRow>(
        this.db
          .prepare(
            `WITH scope AS (SELECT ? household_id), current_positions AS (
               ${
                 privatePositionId === undefined
                   ? `SELECT * FROM holding_positions WHERE household_id=(SELECT household_id FROM scope) AND provider IN('angellist','sydecar','tokenfolio','wefunder','manual')
               UNION ALL SELECT p.* FROM public_holding_active_positions active CROSS JOIN holding_positions p ON p.id=active.position_id WHERE active.household_id=(SELECT household_id FROM scope)`
                   : `SELECT p.* FROM json_each(?) chosen CROSS JOIN holding_positions p ON p.id=chosen.value
                  WHERE p.household_id=(SELECT household_id FROM scope) AND p.provider IN ('angellist','sydecar','tokenfolio','wefunder','manual')`
               }
             ) SELECT
             (SELECT json_object('priceMicros',gp.price_micros,'priceDate',gp.price_date,'sourceLabel',gp.source_label)
               FROM exposure_market_members member JOIN holding_price_current_quotes gp_head ON gp_head.source_position_id=member.position_id
               JOIN holding_price_quotes gp ON gp.id=gp_head.quote_id WHERE member.position_id=position.id) latest_gp_json,
             (SELECT json_patch(json_set(price.quote_json,'$.exposureId',member.exposure_id),json_object('proxyBasis',json(member.proxy_basis_json))) FROM exposure_market_members member
               JOIN exposure_market_candidates candidate ON candidate.position_id=member.position_id AND candidate.mapping_id=member.mapping_id AND candidate.exposure_id=member.exposure_id
               JOIN exposure_market_prices price ON price.exposure_id=member.exposure_id
               WHERE member.position_id=position.id) AS market_quote_json,
             CASE WHEN position.provider='tokenfolio' THEN
               (SELECT json_extract(q.evidence_json,'$.exitHistory') FROM holding_import_share_prices q WHERE q.import_row_id=application.import_row_id AND q.household_id=position.household_id)
             WHEN position.position_kind='spv_interest' THEN
               (SELECT json_extract(q.evidence_json,'$.exitHistory') FROM holding_position_link_heads link
                CROSS JOIN holding_positions target ON target.id=link.source_position_id AND target.provider='tokenfolio'
                CROSS JOIN holding_import_application_heads head ON head.position_id=target.id
                CROSS JOIN holding_import_applications app ON app.id=head.application_id
                CROSS JOIN holding_import_share_prices q ON q.import_row_id=app.import_row_id AND q.household_id=position.household_id
                WHERE link.household_id=position.household_id AND link.target_position_id=position.id AND link.state='linked' AND link.use_source_value=1)
             END AS tokenfolio_history,
             purchase_review.receipt_json AS purchase_receipt_json,
             CASE WHEN proxy_link.position_id IS NOT NULL THEN json_object(
               'lastObservationAt',proxy_observation.observed_at,
               'lastSuccessfulSyncAt',proxy_agent.last_completed_at,
               'stale',json(CASE WHEN proxy_agent.last_error_code IS NOT NULL
                 OR proxy_head.quote_id IS NOT json_extract(purchase_review.receipt_json,'$.details.valuation.calculation.quoteId')
                 OR EXISTS(SELECT 1 FROM json_each(purchase_review.receipt_json,'$.details.valuation.records') chosen
                   WHERE json_extract(chosen.value,'$.id')=json_extract(purchase_review.receipt_json,'$.details.valuation.selected.recordId') AND (
                     (proxy_quote.share_class IS NULL AND proxy_metadata.share_class_quote_id IS NOT NULL AND proxy_metadata.share_class_quote_id IS NOT json_extract(chosen.value,'$.sourceContinuation.quoteId'))
                     OR (proxy_quote.basis_json IS NULL AND proxy_metadata.share_basis_quote_id IS NOT NULL AND proxy_metadata.share_basis_quote_id IS NOT COALESCE(json_extract(chosen.value,'$.sourceContinuation.shareBasisQuoteId'),json_extract(chosen.value,'$.sourceContinuation.quoteId')))))
                 OR (proxy_observation.id IS NOT proxy_head.quote_id AND (proxy_observation.accepted_at,proxy_observation.id)>(proxy_quote.accepted_at,proxy_quote.id) AND proxy_observation.price_micros IS NOT proxy_quote.price_micros AND (proxy_observation.price_date IS NULL OR proxy_observation.price_date>=proxy_quote.price_date))
                 THEN 'true' ELSE 'false' END)) END AS price_proxy_status_json,
             ownership.container_id,
             position.id AS position_id,
             COALESCE(manual_identity.legal_vehicle_name,position.legal_vehicle_name) AS legal_vehicle_name,
             entity_name.legal_name AS accepted_legal_name,
             COALESCE(manual_identity.owner_label,position.owner_label) AS owner_label,
             accepted_row.exposure_label AS reported_exposure_name,
             -- Use the same active canonical exposure as Holdings. Count all
             -- active heads before identifying a single whole-position link.
             CASE WHEN position.provider IN ('angellist','sydecar','tokenfolio','wefunder','manual') THEN (
               SELECT CASE WHEN count(*) = 1 AND mapping.allocation_ppm = 1000000
                   AND exposure.exposure_kind = 'private_company' AND exposure.company_id IS NOT NULL
                 THEN json_object('mappingId', head.mapping_id, 'companyId', exposure.company_id,
                                  'companyName', exposure.canonical_name) END
               FROM holding_position_exposure_heads head
               CROSS JOIN holding_position_exposure_mappings mapping ON mapping.id = head.mapping_id
               CROSS JOIN canonical_exposures exposure ON exposure.id = head.exposure_id
               WHERE head.household_id = position.household_id AND head.position_id = position.id
                 AND head.status = 'active' AND exposure.household_id = position.household_id
             ) END AS mapped_company_json,
             EXISTS (
               SELECT 1 FROM holding_position_link_heads link_presence
               WHERE link_presence.household_id=position.household_id
                 AND link_presence.target_position_id=position.id
                 AND link_presence.state='linked'
             ) AS has_linked_records,
             (SELECT json_object('reviewId',link.review_id,'sourcePositionId',link.source_position_id,
               'snapshotId',ls.id,'sourceLabel',CASE lp.provider WHEN 'tokenfolio' THEN 'Tokenfolio' WHEN 'sydecar' THEN 'Sydecar' WHEN 'wefunder' THEN 'Wefunder' ELSE 'AngelList' END,'observedAt',ls.observed_at,
               'state',CASE WHEN ls.provider_status='live' AND COALESCE(json_extract(lr.state_json,'$.participationStatus'),'current') NOT IN ('historical','cancelled') THEN ls.unrealized_value_state ELSE 'not_reported' END,
               'minor',CASE WHEN ls.provider_status='live' AND COALESCE(json_extract(lr.state_json,'$.participationStatus'),'current') NOT IN ('historical','cancelled') THEN ls.unrealized_value_minor ELSE NULL END)
               FROM holding_position_link_heads link
               JOIN holding_positions lp ON lp.id=link.source_position_id
               JOIN holding_import_application_heads la ON la.position_id=lp.id
               JOIN holding_position_snapshots ls ON ls.id=la.snapshot_id
               LEFT JOIN holding_investment_reviews lr ON lr.id=(SELECT id FROM holding_investment_reviews WHERE household_id=lp.household_id AND position_id=lp.id ORDER BY version DESC LIMIT 1)
               WHERE link.household_id=position.household_id AND link.target_position_id=position.id AND link.state='linked' AND link.use_source_value=1
             ) AS linked_value_json,
             (SELECT json_object('name',r.company_name,'formerName',r.former_company_name,'reviewId',r.id)
              FROM holding_position_link_heads link JOIN holding_position_link_reviews r ON r.id=link.review_id
              WHERE link.household_id=position.household_id AND link.target_position_id=position.id AND link.state='linked' AND r.company_renamed=1
              ORDER BY r.accepted_at DESC,r.id DESC LIMIT 1) AS renamed_company_json,
             COALESCE(manual_identity.position_kind,position.position_kind) AS position_kind,
             CASE WHEN manual_identity.id IS NULL THEN position.opened_on ELSE manual_identity.opened_on END AS opened_on,
             CASE WHEN manual_identity.id IS NOT NULL THEN json_object('version',manual_identity.version,'containerId',manual_identity.container_id,'containerVersion',(SELECT version FROM ownership_container_versions mv WHERE mv.container_id=manual_identity.container_id ORDER BY version DESC LIMIT 1),'classification',manual_identity.classification,'companyMappingIds',json((SELECT json_group_array(mapping_id) FROM (SELECT mapping_id FROM holding_position_exposure_heads WHERE position_id=position.id AND household_id=position.household_id AND status='active' ORDER BY mapping_id)))) ELSE NULL END AS manual_context_json,
             ownership.version AS ownership_version,
             ownership.association_basis,
             snapshot.id AS snapshot_id,
             basis.capture_id AS basis_capture,
             basis_capture.provider_updated_at AS basis_date,
             json_remove(basis.lot_coverage_json, '$.estimate.lots', '$.plan') AS basis_history,
             snapshot.snapshot_fingerprint,
             snapshot.observed_at AS snapshot_observed_at,
             snapshot.provider_status,
             snapshot.invested_minor,
             snapshot.allocation_minor,
             snapshot.unrealized_value_minor,
             snapshot.unrealized_value_state,
             snapshot.realized_value_minor,
             snapshot.net_value_minor,
             snapshot.net_value_state,
             snapshot.instrument_type,
             snapshot.currency,
             snapshot.quantity_micros,
             snapshot.ticker,
             snapshot.cost_basis_minor,
             prior_snapshot.id AS prior_snapshot_id,
             prior_snapshot.observed_at AS prior_snapshot_observed_at,
             prior_snapshot.unrealized_value_minor
               AS prior_snapshot_unrealized_value_minor,
             prior_snapshot.unrealized_value_state
               AS prior_snapshot_unrealized_value_state,
             application.applied_at AS accepted_at,
             document.source_label,
             COALESCE(
               document.effective_date,
               substr(document.retrieved_at, 1, 10)
             ) AS effective_date,
             document.retrieved_at,
             accepted_import.provider AS import_provider,
             accepted_row.legal_vehicle_name AS imported_legal_vehicle_name,
             legal_observation.evidence_json AS legal_name_evidence_json,
             (SELECT json_group_object(scan.document_id, json(scan.scan_json))
                FROM (
                  SELECT json_extract(value, '$.id') AS id FROM json_each(legal_observation.evidence_json, '$.documents')
                  UNION ALL
                  SELECT document_id FROM investment_document_assignments
                  WHERE household_id = position.household_id AND target_position_id = position.id
                ) ref
                CROSS JOIN private_document_scans scan
                  ON scan.document_id = ref.id AND scan.household_id = position.household_id) AS agreement_scans_json,
             investment_review.state_json AS investment_review_json,
             COALESCE(alias_receipt.receipt_json, company_review.receipt_json, json_extract(automatic.details_json, '$.company.receipt')) AS company_review_json,
             CASE WHEN automatic.snapshot_id = snapshot.id
               AND (position.position_kind <> 'spv_interest'
                 OR json_extract(automatic.result_guard_json, '$.entityDecisionId') IS entity_decision.id)
               AND json_extract(automatic.result_guard_json, '$.observationId') IS legal_observation.id
               AND json_extract(automatic.result_guard_json, '$.reviewId') IS investment_review.id
               AND json_extract(automatic.result_guard_json, '$.companyReviewId') IS company_review.id
               AND json_extract(automatic.result_guard_json, '$.termsId') IS economics.id
               THEN automatic.summary_json ELSE NULL END automatic_review_json,
             (SELECT json_group_array(json(assignment.document_json)) FROM investment_document_assignments assignment
               WHERE assignment.household_id = position.household_id AND assignment.target_position_id = position.id) AS incoming_document_json,
             adjustment.id AS adjustment_id,
             adjustment.supersedes_proposal_id
               AS adjustment_supersedes_proposal_id,
             adjustment.snapshot_id AS adjustment_snapshot_id,
             adjustment.prior_value_state AS adjustment_prior_value_state,
             adjustment.prior_value_minor AS adjustment_prior_value_minor,
             adjustment.value_minor AS adjustment_value_minor,
             adjustment.currency AS adjustment_currency,
             adjustment.effective_date AS adjustment_effective_date,
             adjustment.source_kind AS adjustment_source_kind,
             adjustment.source_label AS adjustment_source_label,
             adjustment.source_url AS adjustment_source_url,
             adjustment.commentary AS adjustment_commentary,
             adjustment_review.decided_at AS adjustment_accepted_at,
             prior_adjustment.effective_date
               AS prior_adjustment_effective_date,
             economics.id AS economics_id,
             economics.snapshot_id AS economics_snapshot_id,
             economics.commitment_minor AS economics_commitment_minor,
             economics.funded_minor AS economics_funded_minor,
             economics.capital_basis AS economics_capital_basis,
             economics.gross_commitment_minor AS economics_gross_commitment_minor,
             economics.setup_fee_ppm AS economics_setup_fee_ppm,
             economics.purchase_fee_json AS economics_purchase_fee_json,
             economics.annual_admin_fee_ppm
               AS economics_annual_admin_fee_ppm,
             economics.admin_fee_years AS economics_admin_fee_years,
             economics.carry_ppm AS economics_carry_ppm,
             economics.note AS economics_note,
             economics.decision_source AS economics_decision_source,
             economics_review.decided_at AS economics_accepted_at,
             economics_evidence.management_fee_ppm
               AS reported_management_fee_ppm,
             economics_evidence.carry_ppm AS reported_carry_ppm
           FROM current_positions position
           LEFT JOIN manual_holding_identity_heads manual_head ON manual_head.position_id=position.id AND manual_head.household_id=position.household_id
           LEFT JOIN manual_holding_identity_versions manual_identity ON manual_identity.id=manual_head.version_id
           LEFT JOIN legal_entity_source_decisions entity_decision ON entity_decision.id = (
             SELECT latest.id FROM legal_entity_source_decisions latest
             WHERE position.position_kind = 'spv_interest'
               AND latest.household_id = position.household_id
               AND latest.source_kind = 'holding_position'
               AND latest.source_reference = position.id
             ORDER BY latest.version DESC LIMIT 1
           )
           LEFT JOIN legal_entity_name_heads entity_name ON entity_name.legal_entity_id = entity_decision.legal_entity_id
             AND entity_name.household_id = position.household_id
             AND entity_decision.decision = 'linked'
           LEFT JOIN holding_purchase_heads purchase_head ON purchase_head.position_id=position.id AND purchase_head.household_id=position.household_id
           LEFT JOIN holding_purchase_reviews purchase_review ON purchase_review.id=purchase_head.review_id
           LEFT JOIN holding_price_proxy_links proxy_link ON proxy_link.position_id=position.id
           LEFT JOIN holding_price_current_quotes proxy_head ON proxy_head.source_position_id=proxy_link.source_position_id AND proxy_head.household_id=position.household_id
           LEFT JOIN holding_price_metadata_heads proxy_metadata ON proxy_metadata.source_position_id=proxy_link.source_position_id AND proxy_metadata.household_id=position.household_id
           LEFT JOIN holding_price_quotes proxy_quote ON proxy_quote.id=proxy_head.quote_id
           LEFT JOIN holding_price_quotes proxy_observation ON proxy_observation.id=proxy_head.observation_id
           LEFT JOIN holding_positions proxy_position ON proxy_position.id=proxy_link.source_position_id
           LEFT JOIN provider_portfolio_agents proxy_agent ON proxy_agent.household_id=position.household_id AND proxy_agent.provider=proxy_position.provider
           CROSS JOIN holding_position_ownerships ownership
             -- Ownership corrections form a single immutable version chain.
             -- Seek its tip without probing the successor of every prior row.
             ON ownership.id = (
               SELECT latest.id FROM holding_position_ownerships latest
               WHERE latest.position_id = position.id
               ORDER BY latest.version DESC LIMIT 1
             )
           ${
             history === "current"
               ? `CROSS JOIN holding_import_application_heads accepted ON accepted.position_id=position.id
             CROSS JOIN holding_import_applications application ON application.id=accepted.application_id
             CROSS JOIN holding_position_snapshots snapshot ON snapshot.id=accepted.snapshot_id
             LEFT JOIN holding_position_snapshots prior_snapshot ON prior_snapshot.id=NULL`
               : `CROSS JOIN holding_import_applications application
             ON application.id = (
               SELECT candidate.id
               FROM holding_import_applications candidate
               JOIN holding_position_snapshots candidate_snapshot
                 ON candidate_snapshot.id = candidate.snapshot_id
               WHERE candidate.position_id = position.id
               ORDER BY candidate.applied_at DESC,
                        candidate_snapshot.observed_at DESC,
                        candidate.id DESC
               LIMIT 1
             )
           CROSS JOIN holding_position_snapshots snapshot
             ON snapshot.id = application.snapshot_id
           LEFT JOIN holding_import_applications prior_application
             ON prior_application.id = (
               SELECT candidate.id
               FROM holding_import_applications candidate
               JOIN holding_position_snapshots candidate_snapshot
                 ON candidate_snapshot.id = candidate.snapshot_id
               WHERE candidate.position_id = position.id
                 AND candidate.id <> application.id
               ORDER BY candidate.applied_at DESC,
                        candidate_snapshot.observed_at DESC,
                        candidate.id DESC
               LIMIT 1
             )
           LEFT JOIN holding_position_snapshots prior_snapshot
             ON prior_snapshot.id = prior_application.snapshot_id`
           }
           LEFT JOIN investment_history_account_heads basis_head ON basis_head.container_id=ownership.container_id AND position.provider='plaid_investments'
           LEFT JOIN investment_history_positions basis ON basis.capture_id=basis_head.capture_id AND basis.position_id=position.id
             AND basis.container_id=ownership.container_id AND basis.snapshot_id=snapshot.id
           LEFT JOIN investment_history_captures basis_capture ON basis_capture.id=basis.capture_id AND basis_capture.household_id=position.household_id
           CROSS JOIN holding_import_rows accepted_row
             ON accepted_row.id = application.import_row_id
           LEFT JOIN holding_import_row_provider_investments provider_identity ON provider_identity.import_row_id = accepted_row.id
           LEFT JOIN holding_import_row_reported_economics_evidence
             economics_evidence
             ON economics_evidence.import_row_id = accepted_row.id
           CROSS JOIN holding_imports accepted_import
             ON accepted_import.id = accepted_row.import_id
           LEFT JOIN provider_legal_document_latest legal_latest
             ON legal_latest.household_id = position.household_id
            AND legal_latest.provider = accepted_import.provider
            AND legal_latest.position_fingerprint = accepted_row.position_fingerprint
           LEFT JOIN provider_legal_document_observations legal_observation
             ON legal_observation.id = legal_latest.observation_id
             AND (provider_identity.provider_investment_id IS NULL OR json_extract(legal_observation.capture_json, '$.sourceInvestment.id') = provider_identity.provider_investment_id)
           LEFT JOIN holding_investment_reviews investment_review ON investment_review.id = (
             SELECT id FROM holding_investment_reviews WHERE household_id = position.household_id AND position_id = position.id ORDER BY version DESC LIMIT 1
           )
           LEFT JOIN company_alias_current_receipts alias_receipt ON alias_receipt.position_id = position.id
  LEFT JOIN investment_company_reviews company_review ON company_review.id = (
             SELECT id FROM investment_company_reviews WHERE household_id = position.household_id AND position_id = position.id ORDER BY version DESC LIMIT 1
           )
           CROSS JOIN source_documents document
             ON document.id = accepted_import.source_document_id
           LEFT JOIN holding_position_value_proposals adjustment
             ON adjustment.id = (
               SELECT proposal.id
               FROM holding_position_value_proposals proposal
               JOIN holding_position_value_reviews review
                 ON review.proposal_id = proposal.id
                AND review.decision = 'accepted'
               WHERE proposal.position_id = position.id
                 AND proposal.household_id = position.household_id
                 AND NOT EXISTS (
                   SELECT 1
                   FROM holding_position_value_proposals later
                   JOIN holding_position_value_reviews later_review
                     ON later_review.proposal_id = later.id
                    AND later_review.decision = 'accepted'
                   WHERE later.supersedes_proposal_id = proposal.id
                 )
               ORDER BY review.decided_at DESC, proposal.id DESC
               LIMIT 1
             )
           LEFT JOIN holding_position_value_reviews adjustment_review
             ON adjustment_review.proposal_id = adjustment.id
            AND adjustment_review.decision = 'accepted'
           LEFT JOIN holding_position_value_proposals prior_adjustment
             ON prior_adjustment.id = adjustment.supersedes_proposal_id
           LEFT JOIN holding_position_economics_proposals economics
             ON economics.id = (
               SELECT proposal.id
               FROM holding_position_economics_proposals proposal
               JOIN holding_position_economics_reviews review
                 ON review.proposal_id = proposal.id
                AND review.decision = 'accepted'
               WHERE proposal.position_id = position.id
                 AND proposal.household_id = position.household_id
                 AND NOT EXISTS (
                   SELECT 1
                   FROM holding_position_economics_proposals later
                   JOIN holding_position_economics_reviews later_review
                     ON later_review.proposal_id = later.id
                    AND later_review.decision = 'accepted'
                   WHERE later.supersedes_proposal_id = proposal.id
                 )
               ORDER BY review.decided_at DESC, proposal.id DESC
               LIMIT 1
             )
           LEFT JOIN holding_position_economics_reviews economics_review
             ON economics_review.proposal_id = economics.id
            AND economics_review.decision = 'accepted'
           LEFT JOIN automatic_investment_reviews automatic ON automatic.id = (
             SELECT id FROM automatic_investment_reviews WHERE household_id = position.household_id AND position_id = position.id ORDER BY version DESC LIMIT 1
           )
           WHERE position.household_id = (SELECT household_id FROM scope)
             ${includeLinked ? "" : `AND NOT EXISTS (SELECT 1 FROM holding_position_link_heads link WHERE link.source_position_id=position.id AND link.state='linked')`}
             AND NOT EXISTS (
               SELECT 1
               FROM holding_position_continuities continuity
               WHERE continuity.predecessor_position_id = position.id
             )
           ORDER BY ownership.container_id,
                    lower(position.legal_vehicle_name),
                    position.id`,
          )
          .bind(householdId, ...selected("position_id")),
      ),
    ]);
    const publicConnections = new Set(
      connectionRows
        .filter((row) => row.adapter_type === "plaid-investments")
        .map((row) => row.connection_id),
    );
    const publicContainers = new Set(
      containerRows
        .filter((row) => publicConnections.has(row.connection_id))
        .map((row) => row.container_id),
    );
    const sourceState =
      !includeLinked &&
      positionRows.some((row) => publicContainers.has(row.container_id))
        ? await publicSourceState(this.db, householdId)
        : null;
    if (sourceState) {
      const rowsById = new Map(
        positionRows.map((row) => [row.position_id, row]),
      );
      for (const position of sourceState.positions) {
        if (
          !publicContainers.has(position.container_id) ||
          sourceState.hiddenIds.has(position.id)
        )
          continue;
        if (rowsById.get(position.id)?.snapshot_id !== position.snapshot_id)
          throw new Error(
            "Public source read changed. Reload the latest holdings.",
          );
      }
    }
    const view = groupRows(
      connectionRows,
      containerRows,
      sourceState
        ? positionRows.filter(
            (row) => !sourceState.hiddenIds.has(row.position_id),
          )
        : positionRows,
      asOf,
    );
    if (sourceState)
      for (const connection of view.connections)
        for (const account of connection.containers)
          for (const record of account.positions)
            if (sourceState.byId.get(record.id)?.review_decision === "separate")
              record.separateSource = true;
    if (sourceState && privatePositionId === undefined) {
      const eligible = new Set(
        positionRows
          .filter(
            (row) =>
              row.position_kind === "direct" &&
              row.provider_status === "live" &&
              !row.has_linked_records &&
              !row.adjustment_id &&
              !row.purchase_receipt_json &&
              sourceState.byId.get(row.position_id)?.snapshot_id ===
                row.snapshot_id,
          )
          .map((row) => row.position_id),
      );
      const duplicates = brokerageDuplicates(view, sourceState, eligible);
      if (duplicates.length) view.duplicates = duplicates;
    }
    return bindPublicSourceState(view, sourceState);
  }

  public async findIdentity(accessSubject: string): Promise<HouseholdIdentity> {
    const identity = await this.db
      .prepare(
        `SELECT household.id AS household_id
         FROM users user
         JOIN households household ON household.owner_user_id = user.id
         WHERE user.access_subject = ?
         ORDER BY household.created_at
         LIMIT 1`,
      )
      .bind(accessSubject)
      .first<HouseholdIdentity>();
    if (identity === null) {
      throw new Error("Household not found for the authenticated user.");
    }
    return identity;
  }
}

import { describe, expect, it } from "vitest";
import { prove } from "../../../scripts/test-support/prove";
import { companyOnlyHoldingSources } from "../../../e2e/legal-entity-profile-fixtures";

import {
  isHistoricalLegalEntity,
  type LegalEntityInventory,
  type LegalEntitySourceSummary,
} from "@keel/domain/legal-entities";

import {
  legalEntityExportCsv,
  legalEntityExportRows,
  legalEntityExportTable,
} from "./legal-entity-export";
import { extractLegalNameFromPages } from "../../../scripts/legal-document-extraction";

const source = {
  source: { kind: "holding_position", id: "position-synthetic" },
  sourceDisplayName: "Synthetic Robotics",
  legalEntityNameEvidence: {
    state: "provider_reported",
    legalName: "Synthetic SPV, LLC",
    sourceField: "Fund Name",
  },
  suggestedEntityType: "llc",
  sourceLabel: 'Reviewed export "Alpha"',
  sourceAsOf: "2026-08-31",
  relationship: "investment_vehicle",
  currentOwner: null,
  interestStatus: "current",
  openedOn: "2024-01-15",
  financials: {
    currency: "USD",
    commitmentMinor: 12_345,
    fundedMinor: null,
    currentValue: { state: "locked", minor: null },
  },
  currentDecisionId: "decision-synthetic",
} satisfies LegalEntitySourceSummary;

const inventory = {
  version: 3,
  asOf: "2026-09-01T12:00:00.000Z",
  entities: [
    {
      id: "entity-synthetic",
      versionId: "version-synthetic",
      version: 1,
      recordedAt: "2026-09-01T12:00:00.000Z",
      legalName: "=Synthetic Holdings LLC",
      entityType: "llc",
      relationship: "ownership_entity",
      currentOwner: null,
      jurisdiction: "Delaware",
      formedOn: null,
      einLastFour: null,
      ownershipInterestPpm: 500_000,
      interestStatus: "current",
      taxClassification: null,
      notes: "Counsel, review",
      sources: [source],
    },
    {
      id: "entity-historical",
      versionId: "version-historical",
      version: 1,
      recordedAt: "2026-08-01T12:00:00.000Z",
      legalName: "Former Synthetic LLC",
      entityType: "llc",
      relationship: "direct_interest",
      currentOwner: "Demo Household",
      jurisdiction: "California",
      formedOn: null,
      einLastFour: null,
      ownershipInterestPpm: null,
      interestStatus: "historical",
      taxClassification: null,
      notes: null,
      sources: [],
    },
    {
      id: "entity-corporation",
      versionId: "version-corporation",
      version: 1,
      recordedAt: "2026-08-01T12:00:00.000Z",
      legalName: "Synthetic Corporation",
      entityType: "corporation",
      relationship: "operating_entity",
      currentOwner: null,
      jurisdiction: null,
      formedOn: null,
      einLastFour: null,
      ownershipInterestPpm: null,
      interestStatus: "current",
      taxClassification: null,
      notes: null,
      sources: [],
    },
  ],
  candidates: [
    {
      ...source,
      source: { kind: "ownership_container", id: "container-synthetic" },
      sourceDisplayName: "Possible Synthetic LLC",
      legalEntityNameEvidence: {
        state: "unavailable",
        legalName: null,
        sourceField: null,
      },
      suggestedEntityType: null,
      currentDecisionId: null,
    },
  ],
  excludedCandidates: [],
  exactBatch: {
    revision: "a".repeat(64),
    sourceCount: 1,
    entityCount: 1,
    existingEntityCount: 0,
    newEntityCount: 1,
    llcEntityCount: 1,
    limitedPartnershipEntityCount: 0,
    remainingCandidateCount: 0,
  },
} satisfies LegalEntityInventory;

describe("legal entity CSV export", () => {
  it("exports a missing extraction as reviewable evidence, without requiring an excerpt", () => {
    const candidate = {
      ...source,
      legalEntityNameEvidence: {
        state: "unavailable" as const,
        legalName: null,
        sourceField: null,
        problem: "name_not_found" as const,
        documents: [],
      },
    };
    const csv = legalEntityExportCsv(
      { ...inventory, entities: [], candidates: [candidate] },
      {
        fields: ["legal_name", "name_evidence"],
        includeHistorical: false,
        includeOtherEntityTypes: false,
        includeNeedsReview: true,
      },
    );
    expect(csv).toContain("Keel did not extract an exact vehicle name");
    expect(csv).toContain("enter its exact name and page");
    expect(csv).not.toMatch(/page and excerpt|No agreement was available/u);
    expect(csv).not.toContain("Synthetic SPV, LLC");
  });

  it.for([
    { kind: "document_structure", entityType: "other", label: "Other" },
    { kind: "document_structure", entityType: "llc", label: "LLC" },
    { kind: "document_entry", entityType: "corporation", label: "Corporation" },
  ] as const)(
    "exports '$kind' with the user-reviewed '$entityType' and separate structure evidence",
    ({ kind, entityType, label }, { task }) => {
      const quote =
        "Synthetic Series I, as a compartment of and duly represented by Synthetic Representative LLC, as Issuer.";
      const structure = extractLegalNameFromPages([
        `${quote}\nEQUITY CERTIFICATES SUBSCRIPTION AGREEMENT`,
      ]).structure;
      if (structure === undefined)
        throw new Error("Missing synthetic structure");
      const document = {
        id: "11111111-1111-4111-8111-111111111111",
        fileName: "synthetic-compartment.pdf",
        sha256: "a".repeat(64),
        page: null,
        quote: null,
        structure,
      };
      const candidate: LegalEntitySourceSummary = {
        ...source,
        legalEntityNameEvidence: {
          state: "unavailable",
          legalName: null,
          sourceField: null,
          problem: "other_structure",
          documents: [document],
        },
      };
      const original = inventory.entities[0]!;
      const rows = legalEntityExportRows(
        {
          ...inventory,
          candidates: [candidate],
          entities: [
            {
              ...original,
              legalName: "Synthetic Series I",
              entityType,
              sources: [
                {
                  ...candidate,
                  nameResolution: {
                    kind,
                    documentId: document.id,
                    fileName: document.fileName,
                    sha256: document.sha256,
                    legalName: "Synthetic Series I",
                    page: 1,
                    quote,
                    reason: null,
                    reviewedEntityType: entityType,
                    evidence: candidate.legalEntityNameEvidence,
                  },
                },
              ],
            },
          ],
        },
        {
          fields: ["legal_name", "entity_type", "name_evidence"],
          includeNeedsReview: true,
          includeOtherEntityTypes: true,
          includeHistorical: false,
        },
      );
      expect(rows).toHaveLength(2);
      const reviewed = rows.find(
        (row) => row.legal_name === "Synthetic Series I",
      )!;
      prove(
        { task },
        "An export substitutes the representative's classification for the reviewed entity",
        "The export row must retain the human classification alongside the source evidence",
        reviewed.entity_type,
        label === "LLC" ? "Other" : "LLC",
        (type) => {
          expect(type).toBe(label);
        },
      );
      expect(reviewed.name_evidence).toContain(
        "direct ownership is not confirmed",
      );
      expect(reviewed.name_evidence).toContain(
        `Entity type at review: ${label} (user classification)`,
      );
      for (const row of rows) {
        expect(row.legal_name).not.toBe("Synthetic Representative LLC");
        expect(row.name_evidence).toContain("compartment: Synthetic Series I");
        expect(row.name_evidence).toContain(
          "representative: Synthetic Representative LLC",
        );
        expect(row.name_evidence).toContain(
          "Reported interest: Equity certificates",
        );
        expect(row.name_evidence).toContain(quote);
        expect(row.name_evidence).toContain("page 1");
      }
    },
  );
  it("exports the specific security reason without guessing a legal name or calling a scan limit malware", () => {
    const blocked: LegalEntitySourceSummary = {
      ...source,
      suggestedEntityType: null,
      legalEntityNameEvidence: {
        state: "unavailable",
        legalName: null,
        sourceField: null,
        problem: "security_blocked",
        documents: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            fileName: "synthetic-agreement.pdf",
            sha256: "a".repeat(64),
            page: null,
            quote: null,
            scan: {
              version: 2,
              engineVersion: "1.5.3",
              databaseVersion: 28000,
              databaseUpdatedAt: inventory.asOf,
              scannedAt: inventory.asOf,
              sha256: "a".repeat(64),
              outcome: "blocked",
              findings: [
                {
                  reason: "scan_limit",
                  signature: "Heuristics.Limits.Exceeded.MaxFileSize",
                },
              ],
            },
          },
        ],
      },
    };
    const rows = legalEntityExportRows(
      { ...inventory, entities: [], candidates: [blocked] },
      {
        fields: ["legal_name", "name_evidence"],
        includeNeedsReview: true,
        includeHistorical: false,
        includeOtherEntityTypes: false,
      },
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.legal_name).toBe("");
    expect(rows[0]?.name_evidence).toContain(
      "Scan limit reached (Heuristics.Limits.Exceeded.MaxFileSize)",
    );
    expect(rows[0]?.name_evidence).toContain(`checked ${inventory.asOf}`);
    expect(rows[0]?.name_evidence).not.toContain("malware");
  });
  it.each([
    "document_choice",
    "document_correction",
    "document_entry",
  ] as const)(
    "exports a %s distinctly from unresolved alternatives",
    (kind) => {
      const candidate: LegalEntitySourceSummary = {
        ...source,
        suggestedEntityType: null,
        legalEntityNameEvidence: {
          state: "unavailable",
          legalName: null,
          sourceField: null,
          problem: "conflicting",
          documents: [
            {
              id: "11111111-1111-4111-8111-111111111111",
              fileName: "synthetic-agreement.pdf",
              sha256: "a".repeat(64),
              page: 1,
              quote: "Issuer: Synthetic Choice LLC",
              citations: [
                {
                  legalName: "Synthetic Choice LLC",
                  page: 1,
                  quote: "Issuer: Synthetic Choice LLC",
                  role: "issuer",
                },
                {
                  legalName: "Synthetic Choice, LLC",
                  page: 2,
                  quote: "Fund: Synthetic Choice, LLC",
                  role: "fund",
                },
              ],
            },
          ],
        },
      };
      const document = candidate.legalEntityNameEvidence.documents?.[0];
      if (document === undefined) throw new Error("Missing synthetic document");
      const reviewedSource: LegalEntitySourceSummary = {
        ...candidate,
        nameResolution: {
          kind,
          documentId: document.id,
          fileName: document.fileName,
          sha256: document.sha256,
          legalName: "Synthetic Choice LLC",
          page: 1,
          quote:
            kind === "document_entry" ? null : "Issuer: Synthetic Choice LLC",
          reason:
            kind === "document_correction"
              ? "Checked the executed agreement."
              : null,
          evidence: candidate.legalEntityNameEvidence,
        },
      };
      const originalEntity = inventory.entities[0];
      if (originalEntity === undefined)
        throw new Error("Missing synthetic entity");
      const rows = legalEntityExportRows(
        {
          ...inventory,
          entities: [
            {
              ...originalEntity,
              legalName: "Synthetic Choice LLC",
              sources: [reviewedSource],
            },
          ],
          candidates: [candidate],
        },
        {
          fields: ["legal_name", "name_evidence"],
          includeNeedsReview: true,
          includeHistorical: false,
          includeOtherEntityTypes: false,
        },
      );
      const confirmed = rows.find(
        (row) => row.legal_name === "Synthetic Choice LLC",
      );
      expect(confirmed?.name_evidence).toContain(
        kind === "document_choice"
          ? "Reviewed name choice"
          : kind === "document_entry"
            ? "User-entered name from agreement"
            : "User document-backed correction",
      );
      expect(confirmed?.name_evidence).not.toContain("; null");
      expect(confirmed?.name_evidence).toContain(
        "synthetic-agreement.pdf, page 1; SHA-256",
      );
      expect(confirmed?.name_evidence).toContain(
        "Original reported alternatives: Synthetic Choice LLC; Synthetic Choice, LLC",
      );
      expect(confirmed?.name_evidence).toContain(
        "synthetic-agreement.pdf, page 1; SHA-256",
      );
      const unresolved = rows.find((row) => row.legal_name === "");
      expect(unresolved?.record_status).toBe("Names disagree");
      expect(unresolved?.name_evidence).toContain(
        "Fund: Synthetic Choice, LLC",
      );
      expect(unresolved?.name_evidence).toContain("page 2");
    },
  );
  it("includes exact document/page evidence and explicit unresolved structure without a guessed name", () => {
    const documentSource: LegalEntitySourceSummary = {
      ...source,
      legalEntityNameEvidence: {
        state: "document_reported",
        legalName: "Synthetic SPV, LLC",
        sourceField: "Agreement, page 2",
        documents: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            fileName: "synthetic-agreement.pdf",
            sha256: "a".repeat(64),
            page: 2,
            quote: "Issuer: Synthetic SPV, LLC",
          },
        ],
      },
    };
    const unresolved: LegalEntitySourceSummary = {
      ...source,
      legalEntityNameEvidence: {
        state: "unavailable",
        legalName: null,
        sourceField: null,
        problem: "other_structure",
      },
      suggestedEntityType: null,
    };
    const rows = legalEntityExportRows(
      { ...inventory, entities: [], candidates: [documentSource, unresolved] },
      {
        fields: ["legal_name", "name_evidence"],
        includeNeedsReview: true,
        includeHistorical: false,
        includeOtherEntityTypes: false,
      },
    );
    expect(
      rows.find((row) => row.legal_name === "Synthetic SPV, LLC")
        ?.name_evidence,
    ).toContain("synthetic-agreement.pdf, page 2");
    expect(
      rows.find((row) => row.legal_name === "Synthetic SPV, LLC")
        ?.name_evidence,
    ).toContain("Issuer: Synthetic SPV, LLC");
    expect(rows.find((row) => row.legal_name === "")?.name_evidence).toContain(
      "compartment structure",
    );
    expect(JSON.stringify(rows)).not.toContain("https:");
  });
  it("uses selected field order, quotes cells, and neutralizes formulas", () => {
    const csv = legalEntityExportCsv(inventory, {
      fields: ["legal_name", "source", "notes"],
      includeNeedsReview: false,
      includeHistorical: false,
      includeOtherEntityTypes: false,
    });

    expect(csv.startsWith('\uFEFF"Legal name","Source","Notes"\r\n')).toBe(
      true,
    );
    expect(csv).toContain('"\'=Synthetic Holdings LLC"');
    expect(csv).toContain('"Reviewed export ""Alpha"""');
    expect(csv).toContain('"Counsel, review"');
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  it("keeps missing, locked, and unreported values explicit", () => {
    const [row] = legalEntityExportRows(inventory, {
      fields: ["legal_name"],
      includeNeedsReview: false,
      includeHistorical: false,
      includeOtherEntityTypes: false,
    });

    expect(row).toMatchObject({
      commitment: "Synthetic Robotics: USD 123.45",
      current_owner: "Not recorded",
      current_value: "Synthetic Robotics: Locked",
      funded: "Synthetic Robotics: Not recorded",
      ownership_interest:
        "Synthetic Robotics (Owner not recorded): Not reported; Earlier entity-level entry: 50% (not assigned to an investment)",
    });
    expect(row?.missing_information).toBe(
      "Current titled owner; Formation date; EIN last four; Tax classification",
    );
  });

  it("applies historical, type, and needs-review scope independently", () => {
    const defaultRows = legalEntityExportRows(inventory, {
      fields: ["legal_name"],
      includeNeedsReview: true,
      includeHistorical: false,
      includeOtherEntityTypes: false,
    });
    expect(defaultRows.map((row) => row.legal_name)).toEqual([
      "=Synthetic Holdings LLC",
      "",
    ]);
    const unresolved = defaultRows.find((row) => row.legal_name === "");
    expect(unresolved).toMatchObject({
      source_record: "Possible Synthetic LLC",
      record_status: "Legal name unavailable",
      entity_type: "Not reported",
    });
    expect(unresolved?.missing_information).toContain("Legal name");

    const companies = companyOnlyHoldingSources(source);
    companies[0]!.financials = { ...source.financials, fundedMinor: 0 };
    const table = legalEntityExportTable(
      { ...inventory, entities: [], candidates: companies },
      {
        fields: ["source_record", "legal_name", "funded"],
        includeNeedsReview: true,
        includeHistorical: false,
        includeOtherEntityTypes: true,
      },
    );
    expect(table.rows).toEqual([
      ["Demo Circuit", "", "Demo Circuit: Not recorded"],
      ["Demo Harbor", "", "Demo Harbor: Not recorded"],
      ["Demo Orchard", "", "Demo Orchard: USD 0.00"],
    ]);

    const expandedRows = legalEntityExportRows(inventory, {
      fields: ["legal_name"],
      includeNeedsReview: false,
      includeHistorical: true,
      includeOtherEntityTypes: true,
    });
    expect(expandedRows.map((row) => row.legal_name)).toEqual([
      "=Synthetic Holdings LLC",
      "Former Synthetic LLC",
      "Synthetic Corporation",
    ]);
  });
});

it("uses position participation for mixed-entity filters without changing legal-entity status", () => {
  const historical: LegalEntitySourceSummary = {
    ...source,
    sourceDisplayName: "Synthetic Old Interest",
    investmentReview: {
      id: crypto.randomUUID(),
      positionId: source.source.id,
      version: 1,
      participationStatus: "historical",
      ownershipObservations: [],
      documentAssignments: [],
      recordedAt: inventory.asOf,
    },
  };
  const current: LegalEntitySourceSummary = {
    ...source,
    source: { kind: "holding_position", id: "synthetic-replacement" },
    sourceDisplayName: "Synthetic Replacement Interest",
  };
  const entity = { ...inventory.entities[0]!, sources: [historical, current] };
  const data: LegalEntityInventory = {
    ...inventory,
    entities: [entity],
    candidates: [],
  };
  const options = {
    fields: ["legal_name"] as ["legal_name"],
    includeNeedsReview: false,
    includeHistorical: false,
    includeOtherEntityTypes: true,
  };
  expect(isHistoricalLegalEntity(entity)).toBe(false);
  const active = legalEntityExportRows(data, options);
  expect(active).toHaveLength(1);
  expect(active[0]!.source_record).toContain(current.sourceDisplayName);
  expect(active[0]!.source_record).not.toContain(historical.sourceDisplayName);
  expect(
    legalEntityExportRows(data, { ...options, includeHistorical: true })[0]!
      .source_record,
  ).toContain(historical.sourceDisplayName);
  entity.sources = [
    historical,
    {
      ...current,
      source: { kind: "ownership_container", id: "synthetic-active-owner" },
      relationship: "ownership_entity",
      financials: null,
    },
  ];
  expect(isHistoricalLegalEntity(entity)).toBe(false);
  expect(legalEntityExportRows(data, options)).toHaveLength(1);
  entity.sources = [historical];
  expect(isHistoricalLegalEntity(entity)).toBe(true);
  expect(legalEntityExportRows(data, options)).toEqual([]);
  expect(entity.interestStatus).toBe("current");
});

import type { LegalEntityNameEvidence } from "@keel/domain/position-read-model";
import {
  LegalDocumentScanSchema,
  requiresIssuerReview,
} from "@keel/domain/provider-legal-documents";
import { z } from "zod";

// Observation and assignment receipts are immutable. A later capture of the
// same bytes may have changed their release status since those receipts.
export function agreementScansSql(source: "position" | "origin") {
  const positionId =
    source === "position" ? "position.id" : "origin.position_id";
  const documents =
    source === "position"
      ? "legal_observation.evidence_json, '$.documents'"
      : "origin.source_json, '$.legalEntityNameEvidence.documents'";
  return `(SELECT json_group_object(scan.document_id, json(scan.scan_json))
      FROM (
        SELECT json_extract(value, '$.id') AS id FROM json_each(${documents})
        UNION ALL
        SELECT document_id FROM investment_document_assignments
        WHERE household_id = ${source}.household_id AND target_position_id = ${positionId}
      ) ref
      CROSS JOIN private_document_scans scan
        ON scan.document_id = ref.id AND scan.household_id = ${source}.household_id)`;
}

const ScansSchema = z.record(z.string(), LegalDocumentScanSchema);

export function currentIssuerEvidence(
  evidence: LegalEntityNameEvidence,
  scansJson: string,
): LegalEntityNameEvidence {
  if (!evidence.documents || !requiresIssuerReview(evidence.documents))
    return evidence;
  const scans = ScansSchema.parse(JSON.parse(scansJson));
  const documents = evidence.documents.map((document) => {
    const scan = scans[document.id];
    return {
      ...document,
      scan: scan?.sha256 === document.sha256 ? scan : undefined,
    };
  });
  if (documents.every((doc) => doc.scan?.outcome === "clean"))
    return { ...evidence, documents };
  return {
    state: "unavailable",
    legalName: null,
    sourceField: null,
    problem: documents.some((doc) => doc.scan?.outcome === "blocked")
      ? "security_blocked"
      : "scanner_unavailable",
    documents,
  };
}

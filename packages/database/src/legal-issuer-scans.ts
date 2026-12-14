import type { LegalEntityNameEvidence } from "@keel/domain/position-read-model";
import {
  LegalDocumentScanSchema,
  requiresIssuerReview,
} from "@keel/domain/provider-legal-documents";
import { z } from "zod";

// Observation and assignment receipts are immutable. A later capture of the
// same bytes may have changed their release status since those receipts.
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

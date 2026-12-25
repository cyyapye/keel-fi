import { IsoTimestampSchema } from "@keel/domain";
import { z } from "zod";

export * from "./official-company-web";
export * from "./financing-announcement";
export * from "./angellist-investments-csv";
export * from "./provider-holdings-template-csv";
export * from "./plaid-investments-holdings";
export * from "./plaid-investment-history";
export * from "./plaid-investments-schedule";
export * from "./plaid-cash-accounts";
export * from "./plaid-cash-flow";
export * from "./plaid-liabilities";

export const ConnectorTypeSchema = z.enum([
  "sec-edgar",
  "company-rss",
  "official-company-web",
  "email-import",
  "manual-document",
  "plaid-investments",
  "plaid-cash",
]);

export const IngestionMessageSchema = z.object({
  messageId: z.uuid(),
  connectorAccountId: z.string().min(1),
  householdId: z.string().min(1),
  connectorType: ConnectorTypeSchema,
  requestedAt: IsoTimestampSchema,
  cursor: z.string().max(2_048).nullable(),
});

/**
 * Portfolio Watch scan jobs are deliberately source-ID-only. The worker must
 * load the approved URL and its policy from the canonical source registry;
 * queue payloads can never introduce an arbitrary fetch target.
 */
const PortfolioWatchSourceJobFields = {
  messageId: z.uuid(),
  runId: z.uuid().optional(),
  sourceId: z.string().min(1),
  requestedAt: IsoTimestampSchema,
} as const;

export const PortfolioWatchSourceScanMessageSchema = z
  .object({
    ...PortfolioWatchSourceJobFields,
    type: z.literal("portfolio_watch_source_scan"),
  })
  .strict();

export const PortfolioWatchSourceVerifyMessageSchema = z
  .object({
    ...PortfolioWatchSourceJobFields,
    type: z.literal("portfolio_watch_source_verify"),
  })
  .strict();

export const PortfolioWatchSourceJobMessageSchema = z.discriminatedUnion(
  "type",
  [
    PortfolioWatchSourceScanMessageSchema,
    PortfolioWatchSourceVerifyMessageSchema,
  ],
);

export const PlaidHoldingsWebhookJobMessageSchema = z
  .object({
    type: z.literal("plaid_holdings_webhook"),
    messageId: z.uuid(),
    deliveryId: z.uuid(),
    requestedAt: IsoTimestampSchema,
  })
  .strict();

export const PlaidInvestmentsScheduledSyncJobMessageSchema = z
  .object({
    type: z.literal("plaid_investments_scheduled_sync"),
    messageId: z.uuid(),
    connectionId: z.uuid(),
    requestedAt: IsoTimestampSchema,
  })
  .strict();

export const SourceDocumentMetadataSchema = z.object({
  householdId: z.string().min(1),
  sourceLabel: z.string().min(1),
  fileName: z.string().min(1).max(255),
  contentType: z.enum([
    "application/pdf",
    "text/csv",
    "text/plain",
    "text/html",
    "text/markdown",
    "application/json",
    "application/xml",
    "application/rss+xml",
  ]),
  byteSize: z
    .number()
    .int()
    .positive()
    .max(20 * 1024 * 1024),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  retrievedAt: IsoTimestampSchema,
  effectiveDate: z.iso.date().nullable(),
});

export const EvidenceProposalSchema = z.object({
  eventType: z.string().min(1),
  companyId: z.string().min(1).nullable(),
  headline: z.string().min(1).max(500),
  effectiveDate: z.iso.date(),
  retrievedAt: IsoTimestampSchema,
  confidencePpm: z.number().int().min(0).max(1_000_000),
  priorValueJson: z.string(),
  replacementValueJson: z.string(),
  provenance: z.string().min(1),
});

export type IngestionMessage = z.infer<typeof IngestionMessageSchema>;
export type PortfolioWatchSourceScanMessage = z.infer<
  typeof PortfolioWatchSourceScanMessageSchema
>;
export type PortfolioWatchSourceJobMessage = z.infer<
  typeof PortfolioWatchSourceJobMessageSchema
>;
export type PlaidHoldingsWebhookJobMessage = z.infer<
  typeof PlaidHoldingsWebhookJobMessageSchema
>;
export type PlaidInvestmentsScheduledSyncJobMessage = z.infer<
  typeof PlaidInvestmentsScheduledSyncJobMessageSchema
>;
export type EvidenceProposal = z.infer<typeof EvidenceProposalSchema>;
export type SourceDocumentMetadata = z.infer<
  typeof SourceDocumentMetadataSchema
>;

export interface ConnectorContext {
  readonly signal: AbortSignal;
  putPrivateDocument(
    metadata: SourceDocumentMetadata,
    contents: ReadableStream,
  ): Promise<{ sourceDocumentId: string }>;
}

export interface Connector {
  readonly type: z.infer<typeof ConnectorTypeSchema>;
  sync(
    message: IngestionMessage,
    context: ConnectorContext,
  ): Promise<readonly EvidenceProposal[]>;
}

export interface PrivateDocumentStore {
  put(
    metadata: SourceDocumentMetadata,
    contents: ReadableStream,
  ): Promise<{ objectKey: string }>;
  createReadUrl(objectKey: string, expiresInSeconds: number): Promise<URL>;
}

export function assertShortLivedDocumentUrl(expiresInSeconds: number): void {
  if (
    !Number.isInteger(expiresInSeconds) ||
    expiresInSeconds < 1 ||
    expiresInSeconds > 300
  ) {
    throw new Error("Document URLs must expire within five minutes.");
  }
}

export * from "./brokerage-history";

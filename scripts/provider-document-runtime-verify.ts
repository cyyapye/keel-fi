import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { rename } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { ProviderLegalDocumentCaptureSchema } from "../packages/domain/src/provider-legal-documents";
import {
  assertPdfHost,
  pending,
  verified,
  candidateConfig,
} from "./test-support/ci-pdf-images";
import { syntheticAgreementPdf } from "./test-support/legal-documents";
import { syntheticManyStreamPdf } from "./test-support/scanner-documents";

const args = z
  .union([z.tuple([]), z.tuple([z.literal("--streams")])])
  .parse(process.argv.slice(2));
if (args.length) assertPdfHost("pdf");
const expected = args.length
  ? syntheticManyStreamPdf(512)
  : syntheticAgreementPdf();
const digest = createHash("sha256").update(expected).digest("hex");

// The same real Chromium/tsx/scanner/reader boundary formerly wrapped by the
// application browser suite. Preserve its child deadline and output bound.
const { stdout } = await promisify(execFile)(
  process.execPath,
  [
    resolve("node_modules/tsx/dist/cli.mjs"),
    resolve("scripts/test-support/provider-documents-runtime-smoke.ts"),
    ...args,
  ],
  {
    timeout: 50_000,
    maxBuffer: 128 * 1024,
    env: args.length
      ? { ...process.env, KEEL_PDF_SANDBOX_CONFIG: candidateConfig }
      : process.env,
  },
);
const report = z
  .object({
    requests: z.literal(1),
    downloads: z.literal(1),
    captures: z.array(ProviderLegalDocumentCaptureSchema).length(1),
  })
  .strict()
  .parse(JSON.parse(stdout));
const capture = report.captures[0]!;
assert.equal(capture.problem, null);
assert.equal(capture.documents.length, 1);
// Generate the expected bytes independently of the child. A fixture mix-up
// must not count as proof that the scanner handled every compressed stream.
const { scan, extraction, sha256, byteSize } = capture.documents[0]!;
assert.equal(sha256, digest);
assert.equal(byteSize, expected.byteLength);
assert.equal(
  scan?.version,
  2,
  "PDF scanner unavailable. Run make pdf-sandbox-check for setup diagnostics.",
);
assert.equal(scan.outcome, "clean");
assert.equal(scan.sha256, digest);
assert.deepEqual(scan.findings, []);
assert.equal(extraction.problem, null);
assert.equal(extraction.pageCount, 1);
assert.deepEqual(
  extraction.citations.map(({ legalName, page }) => ({ legalName, page })),
  [{ legalName: "Synthetic Atlas SPV LLC", page: 1 }],
);
// Only this exact capture can promote all three candidate digests together.
if (args.length) await rename(pending, verified);
console.log(
  `PASS: production tsx/Chromium capture scans and reads the exact ${args.length ? "512-stream" : "plain"} synthetic agreement (${expected.byteLength.toString()} input bytes)`,
);

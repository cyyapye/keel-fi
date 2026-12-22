import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { ProviderLegalDocumentCaptureSchema } from "../packages/domain/src/provider-legal-documents";
import { dockerCommand, loadSandboxConfig } from "./pdf-sandbox";
import {
  assertPdfHost,
  pending,
  verified,
  candidateConfig,
  prepareProofImage,
  proofSocket,
} from "./test-support/ci-pdf-images";
import { syntheticAgreementPdf } from "./test-support/legal-documents";
import { syntheticManyStreamPdf } from "./test-support/scanner-documents";

const args = z
  .union([z.tuple([]), z.tuple([z.literal("--streams")])])
  .parse(process.argv.slice(2));
if (args.length) {
  assertPdfHost("pdf");
  process.env.KEEL_PDF_SANDBOX_CONFIG = candidateConfig;
}
const expected = args.length
  ? syntheticManyStreamPdf(512)
  : syntheticAgreementPdf();
const digest = createHash("sha256").update(expected).digest("hex");

// Copy only an image, never any document or verdict. The proof daemon
// remains idle until the clean result has promoted this candidate.
async function stageProofScanner() {
  const config = await loadSandboxConfig("scanner");
  assert.equal(config.socket, process.env.KEEL_PDF_SANDBOX_SOCKET);
  const directory = await mkdtemp(join(tmpdir(), "keel-ci-proof-"));
  try {
    await prepareProofImage(
      config,
      dockerCommand(config.socket, directory),
      dockerCommand(proofSocket(), directory),
      "transfer",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// The same real Chromium/tsx/scanner/reader boundary formerly wrapped by the
// application browser suite. Preserve its child deadline and output bound.
const captureProcess = promisify(execFile)(
  process.execPath,
  [
    resolve("node_modules/tsx/dist/cli.mjs"),
    resolve("scripts/test-support/provider-documents-runtime-smoke.ts"),
    ...args,
  ],
  {
    timeout: 50_000,
    maxBuffer: 128 * 1024,
    env: process.env,
  },
);
// Always join both children, even on failure. No promotion on a partial
// transfer, failed capture, digest mismatch or incomplete clean scan.
const [captured, staged] = await Promise.allSettled([
  captureProcess,
  args.length ? stageProofScanner() : Promise.resolve(),
]);
if (captured.status === "rejected") throw captured.reason;
if (staged.status === "rejected") throw staged.reason;
const { stdout } = captured.value;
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

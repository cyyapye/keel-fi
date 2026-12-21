import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { z } from "zod";
import { extractLegalNameFromPdf } from "./legal-document-extraction";
import { acquireSandboxOwner } from "./pdf-sandbox-owner";
import { checkPdfProbe } from "./pdf-sandbox-setup";
import {
  dockerCommand,
  assertSandboxContainer,
  assertSandboxEngine,
  loadSandboxConfig,
  PdfSandboxConfigSchema,
  runDocumentScan,
  runSandbox,
  sandboxCreateArgs,
  type SandboxCommand,
  type PdfSandboxConfig,
  sandboxConfigPath,
  scanDocumentInSandbox,
} from "./pdf-sandbox";
import { syntheticAgreementPdf } from "./test-support/legal-documents";
import {
  assertPdfHost,
  prepareImages,
  verified,
} from "./test-support/ci-pdf-images";
import { startOrphanProbe } from "./test-support/pdf-orphan-client";
import { describeSandboxProofFailure } from "./test-support/sandbox-proof-diagnostics";
import {
  abandonRunningProbe,
  observeWatchdogLifecycle,
} from "./test-support/watchdog-removal";
import { syntheticManyStreamPdf } from "./test-support/scanner-documents";

// Import the immutable local image into an independent, bridge-free daemon.
// Each engine keeps the normal capacity owner, kernel checks and cleanup.
async function verifyOnSecondEngine(
  config: PdfSandboxConfig,
  directory: string,
  source: SandboxCommand,
  verify: (copy: PdfSandboxConfig, engine: SandboxCommand) => Promise<void>,
) {
  const socket = `/run/user/${process.getuid!()}/keel-proof/docker.sock`;
  assert.notEqual(config.socket, socket);
  const destination = dockerCommand(socket, directory);
  const identity = async (engine: SandboxCommand) => {
    const info = await engine(["info", "--format", "{{json .}}"]);
    assert.equal(info.code, 0);
    const parsed: unknown = JSON.parse(info.output);
    assertSandboxEngine(parsed);
    return z
      .object({
        ID: z.string().min(1),
        DockerRootDir: z.string().min(1),
      })
      .parse(parsed);
  };
  const original = await identity(source);
  const separate = await identity(destination);
  assert.notEqual(original.ID, separate.ID);
  assert.notEqual(original.DockerRootDir, separate.DockerRootDir);
  const archive = join(directory, "proof.tar");
  const limit = { timeoutMs: 30_000 };
  console.log(
    "Transferring a verified local image to the independent proof engine",
  );
  try {
    assert.equal(
      (await source(["image", "save", "-o", archive, config.image], limit))
        .code,
      0,
    );
    assert.equal(
      (await destination(["image", "load", "-q", "-i", archive], limit)).code,
      0,
    );
  } finally {
    await rm(archive, { force: true });
  }
  // --pull=never and container inspection must prove the exact image ID.
  await verify({ ...config, socket }, destination);
  const remaining = await destination([
    "ps",
    "--all",
    "--filter",
    "label=keel.pdf-sandbox=1",
    "--format",
    "{{.ID}}",
  ]);
  assert.equal(remaining.code, 0);
  assert.equal(remaining.output.trim(), "");
}

// Mandatory real-runtime proof, separate from mocked unit tests. Never skip or
// substitute a host Poppler when the runtime has not been provisioned.
async function main() {
  const args = process.argv.slice(2);
  const layoutDraft = args.length === 1 && args[0] === "--layout-draft";
  const deadlines = args.length === 1 && args[0] === "--ci-deadlines";
  const documents = args.length === 1 && args[0] === "--ci-documents";
  // Local verification uses the registered images and a single daemon. It
  // cannot substitute for the hosted candidate build or supply a receipt.
  const localDocuments = args.length === 1 && args[0] === "--local-documents";
  const localWatchdog = args.length === 1 && args[0] === "--local-watchdog";
  const checkDocuments = !deadlines && !localWatchdog;
  const checkDeadlines = !documents && !localDocuments;
  if (deadlines || documents) {
    assertPdfHost(deadlines ? "deadlines" : "pdf");
    if (documents)
      process.env.KEEL_PDF_SANDBOX_CONFIG = join(verified, "pdf-sandbox.json");
  } else if (
    args.length > 0 &&
    !layoutDraft &&
    !localDocuments &&
    !localWatchdog
  ) {
    console.error(
      "Usage: pdf-sandbox-verify.ts [--layout-draft|--local-documents|--local-watchdog]",
    );
    process.exitCode = 1;
    return;
  }
  const config = deadlines
    ? await prepareImages("deadlines")
    : localWatchdog
      ? await checkPdfProbe()
      : await loadSandboxConfig();
  const probe =
    deadlines || localWatchdog
      ? config
      : PdfSandboxConfigSchema.parse(
          JSON.parse(await readFile(`${sandboxConfigPath()}.probe`, "utf8")),
        );
  assert.equal(probe.socket, config.socket);
  const temporary = await mkdtemp(join(tmpdir(), "keel-pdf-proof-"));
  const canary = join(temporary, "synthetic-credential");
  await writeFile(canary, "SYNTHETIC-ONLY-NOT-A-CREDENTIAL", { mode: 0o600 });
  const transport = dockerCommand(config.socket, temporary);
  const ownedNames = new Set<string>();
  const command: SandboxCommand = (args, options) => {
    if (args[0] === "create") ownedNames.add(args[2]!);
    return transport(args, options);
  };
  command.ownership = transport.ownership;
  const priorCanary = process.env.KEEL_SYNTHETIC_SECRET;
  process.env.KEEL_SYNTHETIC_SECRET = "SYNTHETIC-ONLY-NOT-A-CREDENTIAL";
  const invoke = (mode: string) =>
    runSandbox(probe, Buffer.from(JSON.stringify({ mode, canary })), command);
  async function verifyReaders() {
    // A real caller process owns a live probe. SIGKILL bypasses all caller
    // finally blocks. Competing requests must finish without retries, retain
    // one-container capacity, and leave no caller-owned container behind.
    const abandonedName = `keel-pdf-${randomUUID()}`;
    ownedNames.add(abandonedName);
    const caller = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        fileURLToPath(
          new URL("./test-support/pdf-sandbox-caller.ts", import.meta.url),
        ),
        JSON.stringify(probe),
        abandonedName,
      ],
      {
        env: {
          PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
          LANG: "C.UTF-8",
        },
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const callerClosed = new Promise<void>((resolve) => {
      caller.once("close", () => resolve());
    });
    const callerReady = new Promise<void>((resolve, reject) => {
      let output = "";
      caller.once("error", reject);
      caller.once("close", () =>
        reject(new Error("synthetic caller exited before readiness")),
      );
      caller.stdout.on("data", (data: Buffer) => {
        output += data.toString("utf8");
        if (output === "KEEL_PDF_CALLER_RUNNING_V1\n") resolve();
        else if (output.length > 1024)
          reject(new Error("synthetic caller protocol"));
      });
    });
    const contending: Promise<unknown>[] = [];
    try {
      await callerReady;
      const checked: SandboxCommand = async (args, options) => {
        const result = await command(args, options);
        if (args[0] === "create" && result.code === 0) {
          const active = await command([
            "ps",
            "--all",
            "--filter",
            "label=keel.pdf-sandbox=1",
            "--format",
            "{{.ID}}",
          ]);
          assert.equal(active.code, 0);
          assert.equal(
            active.output.trim().split("\n").filter(Boolean).length,
            1,
          );
        }
        return result;
      };
      checked.ownership = command.ownership;
      for (let index = 0; index < 4; index += 1)
        contending.push(
          runSandbox(config, syntheticAgreementPdf(), checked).then(
            (result) => {
              assert.equal(result.problem, null);
              assert.equal(result.pageCount, 1);
              assert.match(result.text, /Synthetic Atlas SPV LLC/u);
            },
          ),
        );
      caller.kill("SIGKILL");
      await callerClosed;
      const completed = await Promise.allSettled(contending);
      const rejected = completed.filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );
      if (rejected.length)
        throw new AggregateError(
          rejected.map((result) => result.reason as unknown),
        );
      const gone = await command([
        "ps",
        "--all",
        "--filter",
        `name=^/${abandonedName}$`,
        "--format",
        "{{.ID}}",
      ]);
      assert.equal(gone.code, 0);
      assert.equal(gone.output.trim(), "");
      console.log(
        "PASS: SIGKILL caller cleanup and four racing real readers keep one-container capacity without retries",
      );
    } finally {
      if (caller.exitCode === null && caller.signalCode === null)
        caller.kill("SIGTERM");
      await callerClosed;
      await Promise.allSettled(contending);
    }
  }

  // Standard inert antivirus test string, never a live malware sample. It
  // exists only in memory in this synthetic proof and never reaches R2.
  const eicar = Buffer.from(
    "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*",
  );
  async function verifyEmbeddedSignature(
    scan: (input: Uint8Array) => ReturnType<typeof scanDocumentInSandbox>,
  ) {
    const embedded = syntheticManyStreamPdf(512, eicar);
    assert.equal(Buffer.from(embedded).includes(eicar), false);
    const result = await scan(embedded);
    assert.equal(result.outcome, "blocked");
    assert.equal(result.findings[0]?.reason, "malware_signature");
    assert.match(result.findings[0]?.signature ?? "", /EICAR/iu);
    console.log("PASS: inert antivirus marker in stream 512 is detected");
  }
  try {
    // The contention proof requires the primary engine to itself. The second
    // engine can work independently once the clean capture has passed.
    const readers = checkDocuments ? verifyReaders() : Promise.resolve();
    const verification = await Promise.allSettled([
      (async () => {
        if (!documents) return;
        const scanner = await loadSandboxConfig("scanner");
        assert.equal(scanner.socket, config.socket);
        await verifyOnSecondEngine(
          scanner,
          temporary,
          command,
          (copy, engine) =>
            verifyEmbeddedSignature((input) =>
              runDocumentScan(copy, input, engine),
            ),
        );
      })(),
      (async () => {
        await readers;
        if (deadlines) {
          await verifyOnSecondEngine(
            probe,
            temporary,
            command,
            (copy, engine) =>
              assert.rejects(
                runSandbox(copy, Buffer.from('{"mode":"timeout"}'), engine),
                {
                  message: "limit_reached",
                  diagnostic: { stage: "execute", reason: "execution_timeout" },
                },
              ),
          );
          console.log(
            "PASS: timeout limit terminates the sandbox and cleans up",
          );
          return;
        }
        if (!checkDocuments) return;
        // On the document host the final compressed stream must produce
        // this same verdict. Layout drafts lack that probe and keep the raw one.
        if (!documents) {
          const threat = await scanDocumentInSandbox(eicar);
          assert.equal(threat.outcome, "blocked");
          assert.equal(threat.findings[0]?.reason, "malware_signature");
          assert.match(threat.findings[0]?.signature ?? "", /EICAR/iu);
          console.log(
            "PASS: isolated scanner blocks the inert antivirus test sample",
          );
        }
        // Benign compressed data crosses the scanner's fixed expanded-file limit,
        // while remaining well below the input cap. No real documents or malware.
        const limited = await scanDocumentInSandbox(
          gzipSync(Buffer.alloc(9 * 1024 * 1024, 0x61)),
        );
        assert.equal(limited.outcome, "blocked");
        assert.equal(limited.findings[0]?.reason, "scan_limit");
        console.log(
          "PASS: a real scan-limit alert is blocked and distinguished from a threat match",
        );
        if (documents) {
          // The 512-stream capture proved a clean scan. Also exercise the
          // plain Poppler path without another signature database startup.
          const plain = await extractLegalNameFromPdf(syntheticAgreementPdf());
          assert.equal(plain.problem, null);
          assert.equal(plain.pageCount, 1);
          assert.deepEqual(
            plain.citations.map(({ legalName, page }) => ({ legalName, page })),
            [{ legalName: "Synthetic Atlas SPV LLC", page: 1 }],
          );
          console.log(
            "PASS: plain agreement reader matches the original issuer and page",
          );
        } else {
          // Reproduce the old 100-item false block with actual compressed PDF
          // streams, not a mocked verdict or a renamed archive. Measure the same
          // fixture under the fixed container CPU/memory/deadline budget.
          const manyStreams = syntheticManyStreamPdf(512);
          const started = Date.now();
          const complex = await scanDocumentInSandbox(manyStreams);
          assert.equal(complex.outcome, "clean");
          assert.equal(complex.version, 2);
          assert.deepEqual(complex.findings, []);
          const complexName = await extractLegalNameFromPdf(manyStreams);
          assert.equal(complexName.problem, null);
          assert.equal(complexName.pageCount, 1);
          assert.equal(
            complexName.citations[0]?.legalName,
            "Synthetic Atlas SPV LLC",
          );
          assert.equal(complexName.citations[0]?.page, 1);
          console.log(
            `PASS: 512-stream synthetic PDF scanned and exact name extracted (${(Date.now() - started).toString()} ms, ${manyStreams.length.toString()} input bytes)`,
          );
        }
        const quote = "Accepted by: Synthetic Atlas SPV LLC, Class B";
        const subscription = [
          quote,
          "Management fee: 2%",
          "Underlying Company: Synthetic Orchard Inc.",
        ];
        const long = await extractLegalNameFromPdf(
          syntheticAgreementPdf(
            ["Subscription Agreement"],
            [
              subscription,
              ...Array.from({ length: 148 }, () => ["Attachment"]),
              ["Accepted by: Synthetic Other LLC"],
            ],
          ),
        );
        const dense = await extractLegalNameFromPdf(
          syntheticAgreementPdf(
            ["Subscription Agreement"],
            [
              subscription,
              ...Array.from({ length: 100 }, () =>
                Array.from({ length: 86 }, () =>
                  "Synthetic agreement dense page. ".repeat(8),
                ),
              ),
            ],
          ),
        );
        assert.equal(long.pageCount, 150);
        assert.ok(dense.pageCount >= 2 && dense.pageCount < 102);
        for (const prefix of [long, dense]) {
          assert.equal(prefix.partial, true);
          assert.equal(prefix.companyCitations, undefined);
          assert.equal(prefix.economicsCitations, undefined);
          assert.deepEqual(prefix.citations, [
            {
              role: "subscription_issuer",
              legalName: "Synthetic Atlas SPV LLC",
              interestClass: "Class B",
              page: 2,
              quote,
            },
          ]);
        }
        console.log(
          "PASS: page and text limits retain only complete, reviewable issuer evidence",
        );
        if (layoutDraft) {
          console.log(
            "LAYOUT DRAFT: the late embedded signature probe runs in full verification",
          );
        } else if (!documents) {
          await verifyEmbeddedSignature(scanDocumentInSandbox);
        }
      })(),
      (async () => {
        await readers;
        if (checkDocuments) {
          const access = await invoke("access");
          const checks = z
            .object({
              hostReadBlocked: z.literal(true),
              hostWriteBlocked: z.literal(true),
              rootWriteBlocked: z.literal(true),
              networkBlocked: z.literal(true),
              credentialMissing: z.literal(true),
              socketMissing: z.literal(true),
            })
            .strict()
            .parse(JSON.parse(access.text));
          assert.equal(Object.values(checks).length, 6);
          assert.equal(
            await readFile(canary, "utf8"),
            "SYNTHETIC-ONLY-NOT-A-CREDENTIAL",
          );
          console.log(
            "PASS: host reads/writes, root writes, network, credentials and Docker socket blocked",
          );
          assert.equal(
            (await invoke("processes")).text,
            "process-limit-enforced",
          );
          console.log("PASS: process limit enforced by the kernel");
        }
        const limits = checkDocuments ? ["memory", "output"] : [];
        // Hosted timeouts run in parallel on the independent daemon above.
        if (checkDeadlines && !deadlines) limits.push("timeout");
        for (const mode of limits) {
          await assert.rejects(invoke(mode), { message: "limit_reached" });
          console.log(
            `PASS: ${mode} limit terminates the sandbox and cleans up`,
          );
        }
        if (checkDocuments) {
          // Independent worker-side negative control: bypass the launcher's inspect
          // guard with a synthetic test only. The kernel handshake must still refuse
          // an incorrectly configured CPU limit, before consuming any input.
          const unsafeName = `keel-pdf-${randomUUID()}`;
          const unsafeOwner = await acquireSandboxOwner(
            config.socket,
            temporary,
            unsafeName,
          );
          try {
            const args = sandboxCreateArgs(probe, unsafeName).map((arg) =>
              arg === "--cpus=1" ? "--cpus=2" : arg,
            );
            assert.equal((await command(args)).code, 0);
            await unsafeOwner.creationSettled();
            const refused = await command(
              ["start", "--attach", "--interactive", unsafeName],
              {
                handshake: true,
                input: Buffer.from('{"mode":"access"}'),
              },
            );
            assert.equal(refused.ready, false);
            assert.notEqual(refused.code, 0);
            console.log(
              "PASS: kernel preflight refuses a misconfigured sandbox before reading bytes",
            );
          } finally {
            await unsafeOwner.release();
          }
        }
        if (!checkDeadlines) return;
        // Killing only the attached CLI simulates a lost caller. Deliberately leave
        // the worker running: the attested 32s PID-1 watchdog must terminate it.
        const orphan = `keel-pdf-${randomUUID()}`;
        const orphanOwner = await acquireSandboxOwner(
          config.socket,
          temporary,
          orphan,
        );
        try {
          console.log("CHECK: orphan watchdog container creation");
          assert.equal(
            (await command(sandboxCreateArgs(probe, orphan))).code,
            0,
            "orphan-created",
          );
          await orphanOwner.creationSettled();
          const inspection = await command(["inspect", orphan]);
          assert.equal(inspection.code, 0, "orphan-inspection-query");
          const [created] = z
            .tuple([z.unknown()])
            .parse(JSON.parse(inspection.output));
          assertSandboxContainer(created, probe.image);
          const { Id } = z
            .object({ Id: z.string().regex(/^[a-f0-9]{64}$/u) })
            .parse(created);
          const orphanStarted = performance.now();
          const lifecycle = await observeWatchdogLifecycle(
            config.socket,
            orphan,
            async () => {
              const attached = await startOrphanProbe(
                config.socket,
                temporary,
                orphan,
              );
              await abandonRunningProbe(command, orphan, Id, attached);
            },
          );
          console.log(
            JSON.stringify({
              probe: "orphan-watchdog",
              elapsedMs: Math.round(performance.now() - orphanStarted),
              ...lifecycle,
            }),
          );
          console.log(
            "PASS: independent watchdog kills orphaned work after the caller disappears",
          );
        } finally {
          await orphanOwner.release();
        }
      })(),
    ]);
    const failures = verification.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failures.length > 0) {
      throw new AggregateError(
        failures.map((result) => result.reason as unknown),
        "PDF sandbox runtime proof failed",
      );
    }
    const remaining = await command([
      "ps",
      "--all",
      "--filter",
      "label=keel.pdf-sandbox=1",
      "--format",
      "{{.Names}}",
    ]);
    assert.equal(remaining.code, 0);
    assert.equal(
      remaining.output
        .trim()
        .split("\n")
        .some((name) => ownedNames.has(name)),
      false,
      "No owned probe containers may survive verification",
    );
    console.log(
      "PASS: no retained probe containers (other runs are untouched)",
    );
  } finally {
    if (priorCanary === undefined) delete process.env.KEEL_SYNTHETIC_SECRET;
    else process.env.KEEL_SYNTHETIC_SECRET = priorCanary;
    await rm(temporary, { recursive: true, force: true });
  }
}
main().catch((error: unknown) => {
  console.error(describeSandboxProofFailure(error));
  process.exitCode = 1;
});

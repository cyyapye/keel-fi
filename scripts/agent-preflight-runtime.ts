import { access, lstat, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { LegalDocumentScanSchema } from "../packages/domain/src/provider-legal-documents";
import {
  bootstrapPdfSandbox,
  checkPdfProbe,
  checkPdfSandbox,
} from "./pdf-sandbox-setup";
import {
  readPdfInSandbox,
  sandboxConfigPath,
  scanDocumentInSandbox,
} from "./pdf-sandbox";
import { readScannerReceipt } from "./pdf-scanner-receipt";
import { syntheticAgreementPdf } from "./test-support/legal-documents";

async function browser(shellOnly: boolean) {
  const { chromium } = await import("@playwright/test");
  if (!shellOnly) {
    const executable = chromium.executablePath();
    try {
      if (!(await stat(executable)).isFile()) throw new Error();
      await access(executable, constants.X_OK);
    } catch {
      throw new Error(
        "Chromium missing or not executable. Check the pinned Playwright installation.",
      );
    }
  }
  // The headed executable alone does not establish that the shell can launch.
  const instance = await chromium.launch({ timeout: 8000 }).catch(() => {
    throw new Error(
      "Chromium headless shell launch failed. Check installation and host permissions.",
    );
  });
  await instance.close();
  console.log(
    shellOnly
      ? "Chromium headless shell launched."
      : "Chromium executable available and headless shell launched.",
  );
}

export async function bindings(
  options: Parameters<typeof checkPdfSandbox>[0] = {},
) {
  const path = options.configPath ?? sandboxConfigPath();
  if (process.env.KEEL_PDF_SANDBOX_CONFIG === undefined && !process.env.CI) {
    const parent = await lstat(dirname(path)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return null;
      },
    );
    if (
      parent &&
      (!parent.isDirectory() ||
        parent.uid !== process.getuid?.() ||
        parent.mode & 0o022)
    ) {
      throw new Error(
        "Unsafe worktree PDF directory. Check ownership and permissions.",
      );
    }
    const absent = await Promise.all(
      ["", ".scanner", ".probe", ".scanner.receipt"].map(async (suffix) =>
        lstat(path + suffix).then(
          () => false,
          (error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
            return true;
          },
        ),
      ),
    );
    if (absent.every(Boolean)) {
      await bootstrapPdfSandbox({ ...options, bindOnly: true });
      const verified = await checkPdfSandbox(options);
      console.log(
        "Repaired and rechecked missing worktree PDF bindings from the registered runtime.",
      );
      return verified;
    }
    if (absent.slice(0, 3).some(Boolean))
      throw new Error(
        "Existing PDF files preserved. Inspect incomplete bindings before any repair.",
      );
  }
  return checkPdfSandbox(options);
}

export async function documents(
  config: Awaited<ReturnType<typeof checkPdfSandbox>>,
  scan = scanDocumentInSandbox,
  read = readPdfInSandbox,
) {
  let ok = true;
  try {
    const result = await scan(syntheticAgreementPdf());
    if (result.outcome !== "clean") throw new Error();
    console.log(
      "Scanner accepted the synthetic agreement with fresh signatures.",
    );
  } catch {
    ok = false;
    const file = sandboxConfigPath() + ".scanner.receipt";
    // Do not block reading a named pipe while diagnosing a failed scan.
    const metadata = await lstat(file).catch(() => null);
    const receipt = metadata?.isFile()
      ? await readScannerReceipt(config.scanner, file).catch(() => null)
      : null;
    const stale =
      receipt &&
      !LegalDocumentScanSchema.safeParse({
        ...receipt.scan,
        scannedAt: new Date().toISOString(),
      }).success;
    console.error(
      stale
        ? "Scanner signatures stale per matching receipt. Authorized maintenance required."
        : "Scanner failed. Freshness unverified. Check scanner availability and signature age before maintenance.",
    );
  }
  // An older image can read one page but cannot return the bounded prefix.
  try {
    const result = await read(
      syntheticAgreementPdf(
        undefined,
        Array.from({ length: 150 }, () => ["Attachment"]),
      ),
    );
    if (
      result.problem !== "limit_reached" ||
      result.pageCount !== 150 ||
      !result.text.includes("Synthetic Atlas SPV LLC")
    )
      throw new Error();
    console.log("Reader returned the expected bounded synthetic prefix.");
  } catch {
    ok = false;
    console.error(
      "Reader unavailable or incompatible with bounded extraction. Check the selected reader image.",
    );
  }
  return ok;
}

async function main() {
  if (process.cwd() !== resolve(dirname(fileURLToPath(import.meta.url)), ".."))
    throw new Error("Run from the Keel worktree root.");
  const args = z
    .array(z.enum(["browser", "shell", "documents", "probe"]))
    .min(1)
    .parse(process.argv.slice(2));
  if (args.includes("browser") || args.includes("shell"))
    await browser(!args.includes("browser"));
  if (args.includes("documents")) {
    const config = await bindings();
    console.log("PDF bindings, rootless daemon and images available.");
    if (!(await documents(config))) process.exitCode = 1;
  } else if (args.includes("probe")) {
    await checkPdfProbe();
    console.log(
      "PDF watchdog daemon and probe image available. Scanner and reader outside scope.",
    );
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    if (
      error instanceof Error &&
      error.message.startsWith("PDF runtime images are missing")
    ) {
      console.error(
        "PDF runtime images are missing. Check the selected bindings. Image changes require separate authorization.",
      );
      process.exitCode = 1;
      return;
    }
    console.error(
      error instanceof Error &&
        /^(?:Run from the Keel |Chromium |Missing PDF |Invalid PDF |PDF |The (?:configured PDF|PDF daemon|worktree PDF)|Existing PDF |Unsafe worktree PDF )/u.test(
          error.message,
        )
        ? error.message
        : "Runtime probe unavailable. Inspect the browser setup or run make pdf-sandbox-check.",
    );
    process.exitCode = 1;
  });
}

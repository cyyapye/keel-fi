import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import {
  assertSandboxEngine,
  dockerCommand,
  PdfSandboxConfigSchema,
  type SandboxCommand,
} from "../pdf-sandbox";

// These paths are private to one checkout on a disposable host. Neither path
// can become the active configuration used by captures on an operator machine.
export const pending = resolve(".keel-local/ci-pdf-pending");
export const verified = resolve(".keel-local/ci-pdf-verified");
export const candidateConfig = join(pending, "pdf-sandbox.json");

export function assertPdfHost(group: "pdf" | "deadlines") {
  assert.equal(process.platform, "linux");
  assert.equal(process.env.CI, "true");
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
  assert.equal(process.env.GROUP, group);
  assert.equal(process.env.KEEL_PDF_SANDBOX_CONFIG, undefined);
  assert.equal(
    process.env.KEEL_PDF_SANDBOX_SOCKET,
    `/run/user/${process.getuid!().toString()}/docker.sock`,
  );
}

// Only ci-pdf-images.py can supply a verified archive on the hosted path.
// The caller has already attested the rootless engine. Load by ID, never tag.
async function restorePdfImages(command: SandboxCommand) {
  if (!process.env.KEEL_CI_PDF_IMAGES) return;
  const image = PdfSandboxConfigSchema.shape.image;
  const images = z
    .object({ day: z.iso.date(), reader: image, probe: image, scanner: image })
    .strict()
    .parse(JSON.parse(process.env.KEEL_CI_PDF_IMAGES));
  if (images.day !== new Date().toISOString().slice(0, 10)) return;
  const ids = [images.reader, images.probe, images.scanner];
  assert.equal(new Set(ids).size, 3);
  const archive = resolve(".keel-local/ci-pdf-images.tar");
  const result = await command(["image", "load", "-q", "-i", archive], {
    timeoutMs: 45_000,
  });
  assert.equal(result.code, 0, "Failed to load verified PDF archive");
  const inspect = await command([
    "image",
    "inspect",
    "--format",
    "{{.Id}}",
    ...ids,
  ]);
  assert.equal(inspect.code, 0);
  assert.deepEqual(inspect.output.trim().split("\n"), ids);
  console.log("Verified daily PDF image IDs against the exact cache key");
  return images;
}

// On a cold runner build only the targets needed by its proof. The deadline
// host never builds a scanner or writes configuration. The document host
// leaves staged files exclusively for the digest-bound Chromium preflight.
export async function prepareImages(group: "pdf" | "deadlines") {
  assertPdfHost(group);
  const socket = process.env.KEEL_PDF_SANDBOX_SOCKET!;
  const directory = await mkdtemp(join(tmpdir(), "keel-ci-pdf-"));
  try {
    const command = dockerCommand(socket, directory);
    const info = await command(["info", "--format", "{{json .}}"]);
    assert.equal(info.code, 0);
    assertSandboxEngine(JSON.parse(info.output));
    const restored = await restorePdfImages(command);
    const day = new Date().toISOString().slice(0, 10);
    // A restore can straddle midnight UTC. Discard the stale IDs instead
    // of publishing them as today's candidates.
    const images = restored?.day === day ? restored : undefined;
    async function prepare(target: "reader" | "probe" | "scanner") {
      let image = images?.[target];
      if (!image) {
        const iid = join(directory, target + ".id");
        console.log(`Building PDF sandbox ${target}`);
        const build = await command(
          [
            "build",
            "--target",
            target,
            "--iidfile",
            iid,
            "--build-arg",
            `SECURITY_REFRESH_DATE=${day}`,
            resolve("scripts/pdf-sandbox"),
          ],
          { timeoutMs: 300_000, maxBytes: 1024 * 1024 },
        );
        assert.equal(build.code, 0, `PDF ${target} build failed`);
        image = (await readFile(iid, "utf8")).trim();
      }
      const config = PdfSandboxConfigSchema.parse({
        version: 1,
        socket,
        image,
      });
      if (group === "pdf") {
        const file =
          target === "reader"
            ? candidateConfig
            : candidateConfig + "." + target;
        await writeFile(file, JSON.stringify(config), {
          mode: 0o600,
          flag: "wx",
        });
      }
      console.log(`PDF sandbox ${target}: ${config.image}`);
      return config;
    }
    if (group === "pdf") {
      await mkdir(dirname(pending), { recursive: true });
      await mkdir(pending, { mode: 0o700 });
      // Pay for signed indexes and the upgraded Python base once. Poppler
      // and ClamAV install independently from those same indexes. Join
      // both before cleanup, including on failure.
      const probe = await prepare("probe");
      const [scanner, reader] = await Promise.allSettled([
        prepare("scanner"),
        prepare("reader"),
      ]);
      if (scanner.status === "rejected") throw scanner.reason;
      if (reader.status === "rejected") throw reader.reason;
      return probe;
    }
    return await prepare("probe");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  assert.deepEqual(process.argv.slice(2), ["--ci-candidate"]);
  await prepareImages("pdf");
}

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import {
  assertSandboxEngine,
  dockerCommand,
  PdfSandboxConfigSchema,
  type SandboxCommand,
  type PdfSandboxConfig,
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
    .object({
      day: z.iso.date(),
      checksum: z.string().regex(/^[a-f0-9]{64}$/u),
      reader: image,
      probe: image,
      scanner: image,
    })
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

// Transferring a digest is independent of running it. The document host
// can preload the scanner on its idle daemon during the clean capture.
// Recheck both daemons and the promoted digest before any negative probe.
export async function prepareProofImage(
  config: PdfSandboxConfig,
  source: SandboxCommand,
  destination: SandboxCommand,
  action: "transfer" | "check",
) {
  assert.equal(source.ownership?.socket, config.socket);
  assert.ok(destination.ownership);
  assert.equal(destination.ownership.socket, proofSocket());
  assert.notEqual(config.socket, proofSocket());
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
  if (action === "transfer") {
    const started = performance.now();
    assert.equal(config.socket, `/run/user/${process.getuid!()}/docker.sock`);
    console.log(
      "Transferring an immutable local image to the independent proof engine",
    );
    await promisify(execFile)(
      "/usr/bin/python3",
      ["-I", "scripts/ci-pdf-images.py", "transfer", config.image],
      {
        timeout: 35_000,
        maxBuffer: 16 * 1024,
        env: {
          GROUP: process.env.GROUP,
          GITHUB_ACTIONS: process.env.GITHUB_ACTIONS,
          RUNNER_ENVIRONMENT: process.env.RUNNER_ENVIRONMENT,
          KEEL_CI_PDF_IMAGES: process.env.KEEL_CI_PDF_IMAGES,
          KEEL_CI_PDF_EXPORT_DAY: process.env.KEEL_CI_PDF_EXPORT_DAY,
        },
      },
    );
    console.log(
      JSON.stringify({
        proofImageTransferMs: Math.round(performance.now() - started),
      }),
    );
  }
  const inspect = await destination([
    "image",
    "inspect",
    "--format",
    "{{.Id}}",
    config.image,
  ]);
  assert.equal(inspect.code, 0);
  assert.equal(inspect.output.trim(), config.image);
}

export function proofSocket() {
  return `/run/user/${process.getuid!()}/keel-proof/docker.sock`;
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
      // Give BuildKit all three targets together. They share the signed
      // packages stage. Neither installer needs the probe export to finish.
      // Wait for all writers before discarding the private staging area.
      const [scanner, reader, probe] = await Promise.allSettled([
        prepare("scanner"),
        prepare("reader"),
        prepare("probe"),
      ]);
      if (scanner.status === "rejected") throw scanner.reason;
      if (reader.status === "rejected") throw reader.reason;
      if (probe.status === "rejected") throw probe.reason;
      assert.equal(
        new Set([scanner.value.image, reader.value.image, probe.value.image])
          .size,
        3,
      );
      return probe.value;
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

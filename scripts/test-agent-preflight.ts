// Standalone local checks: node --import tsx --test scripts/test-agent-preflight.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  lstat,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { bindings, documents } from "./agent-preflight-runtime";
import { bootstrapPdfSandbox } from "./pdf-sandbox-setup";
import {
  createScannerReceipt,
  writeScannerReceipt,
} from "./pdf-scanner-receipt";
import { syntheticDocumentScan } from "./test-support/legal-documents";

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "keel-ap-"));
  const socket = join(root, "d.sock");
  const server = createServer().listen(socket);
  t.after(async () => {
    server.close();
    await rm(root, { recursive: true, force: true });
  });
  await once(server, "listening");
  const profile = (id: string) => ({
    version: 1 as const,
    socket,
    image: "sha256:" + id.repeat(64),
  });
  const config = {
    version: 1 as const,
    reader: profile("a"),
    scanner: profile("b"),
    probe: profile("c"),
  };
  const sharedPath = join(root, "registered.json");
  const configPath = join(root, "local", "runtime.json");
  await writeFile(sharedPath, JSON.stringify(config), { mode: 0o600 });
  const engine = {
    OSType: "linux",
    CgroupVersion: "2",
    CgroupDriver: "systemd",
    SecurityOptions: ["name=rootless", "name=seccomp,profile=builtin"],
    MemoryLimit: true,
    SwapLimit: true,
    PidsLimit: true,
    CpuCfsQuota: true,
    CpuCfsPeriod: true,
  };
  const calls: string[] = [];
  const transport = () => (args: string[]) => {
    const cmd = args[0]!;
    assert.ok(cmd === "info" || (cmd === "image" && args[1] === "inspect"));
    calls.push(cmd);
    return Promise.resolve({
      code: 0,
      ready: true,
      output: JSON.stringify(
        cmd === "info" ? engine : args.slice(2).map((Id) => ({ Id })),
      ),
    });
  };
  const saved = process.env;
  process.env = { ...saved };
  delete process.env.CI;
  delete process.env.KEEL_PDF_SANDBOX_CONFIG;
  t.after(() => {
    process.env = saved;
  });
  return {
    options: { configPath, sharedPath, transport },
    config,
    root,
    calls,
  };
}

await test("the runtime entry point refuses to bind in another checkout", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "keel-other-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      fileURLToPath(new URL("./agent-preflight-runtime.ts", import.meta.url)),
      "documents",
    ],
    {
      cwd: root,
      timeout: 10000,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: root },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Run from the Keel worktree root/u);
  await assert.rejects(lstat(join(root, ".keel-local")), { code: "ENOENT" });
});

await test("worktree binding repair rechecks all images, preserves the registry and is idempotent", async (t) => {
  const { options, config, calls } = await fixture(t);
  const { configPath, sharedPath } = options;
  const original = await lstat(sharedPath);
  assert.deepEqual(await bindings(options), config);
  assert.deepEqual(calls, ["info", "image", "info", "image"]);
  const file = await lstat(configPath);
  assert.equal(file.mode & 0o777, 0o600);
  await bindings(options);
  assert.equal((await lstat(configPath)).ino, file.ino);
  await assert.rejects(
    bootstrapPdfSandbox({ ...options, bindOnly: true }),
    /preserved/u,
  );
  assert.equal((await lstat(sharedPath)).ino, original.ino);
  assert.equal(await readFile(sharedPath, "utf8"), JSON.stringify(config));
});

await test("overrides, partial files and symlinked directories cannot trigger automatic binding", async (t) => {
  const { options, root, calls } = await fixture(t);
  process.env.KEEL_PDF_SANDBOX_CONFIG = options.configPath;
  await assert.rejects(bindings(options), /Missing PDF/u);
  delete process.env.KEEL_PDF_SANDBOX_CONFIG;
  const partial = join(root, "partial");
  await writeFile(partial, "preserve");
  await assert.rejects(bindings({ ...options, configPath: partial }));
  assert.equal(await readFile(partial, "utf8"), "preserve");
  await symlink(root, join(root, "local"));
  await assert.rejects(bindings(options), /Unsafe/u);
  assert.deepEqual(calls, []);
  await assert.rejects(lstat(options.configPath), { code: "ENOENT" });
});

await test("stale signatures and an obsolete reader are separate blockers, even with a valid receipt", async (t) => {
  const { options, config, root } = await fixture(t);
  process.env.KEEL_PDF_SANDBOX_CONFIG = join(root, "runtime");
  const errors: string[] = [];
  t.mock.method(console, "error", (message: string) => errors.push(message));
  const scan = () =>
    Promise.resolve({
      ...syntheticDocumentScan(undefined, new Date().toISOString()),
      version: 2 as const,
      findings: [],
    });
  const prefix = () =>
    Promise.resolve({
      problem: "limit_reached" as const,
      pageCount: 150,
      text: "Synthetic Atlas SPV LLC\f".repeat(150),
    });
  const unavailable = () => Promise.reject(new Error("unavailable"));
  const old = new Date(Date.now() - 73 * 3600000).toISOString();
  const receipt = await createScannerReceipt(config.scanner, {
    ...(await scan()),
    scannedAt: old,
    databaseUpdatedAt: old,
  });
  await writeScannerReceipt(
    process.env.KEEL_PDF_SANDBOX_CONFIG + ".scanner.receipt",
    receipt,
  );
  assert.equal(await documents(config, unavailable, prefix), false);
  assert.match(errors.pop()!, /stale/u);
  assert.equal(
    await documents({ ...config, scanner: config.reader }, unavailable, prefix),
    false,
  );
  assert.match(errors.pop()!, /unverified/u);
  assert.equal(
    await documents(config, scan, () =>
      Promise.resolve({
        problem: null,
        pageCount: 1,
        text: "Synthetic Atlas SPV LLC",
      }),
    ),
    false,
  );
  assert.match(errors.pop()!, /Reader/u);
  assert.equal(await documents(config, scan, prefix), true);
  await assert.rejects(lstat(options.configPath), { code: "ENOENT" });
});

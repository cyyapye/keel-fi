import { spawn } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { beforeAll } from "vitest";

/** Only fixtures share this lease. Real publication still fails immediately on contention. */
export function coordinatePdfPublicationFixture() {
  if (process.platform !== "darwin" || process.env.CI) return;
  beforeAll(async () => {
    const file = await open(
      `/tmp/keel-pdf-publication-test-${process.getuid!()}.lock`,
      constants.O_RDWR |
        constants.O_CREAT |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK,
      0o600,
    );
    try {
      const helper = fileURLToPath(
        new URL("./pdf-publication-fixture.py", import.meta.url),
      );
      const processLock = spawn("python3", ["-I", helper, "3"], {
        stdio: ["ignore", "ignore", "inherit", file.fd],
        env: { PATH: process.env.PATH },
        timeout: 10_000,
        killSignal: "SIGKILL",
      });
      await once(processLock, "close");
      if (processLock.exitCode !== 0)
        throw new Error("Publication fixture lock unavailable");
      return () => file.close();
    } catch (error) {
      await file.close();
      throw error;
    }
  });
}

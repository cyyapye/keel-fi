import { closeSync, fstatSync, readSync } from "node:fs";
import { z } from "zod";

// Playwright starts its web servers before global setup. Each launcher
// consumes exactly one byte from the parent after dependency verification.
export default function requireProvisionedBrowser(): void {
  const fd = z.coerce
    .number()
    .int()
    .min(3)
    .parse(process.env.KEEL_BROWSER_PROVISION_FD);
  delete process.env.KEEL_BROWSER_PROVISION_FD;
  if (!fstatSync(fd).isFIFO()) throw new Error("Expected browser setup pipe");
  try {
    const token = Buffer.alloc(1);
    if (readSync(fd, token) !== 1 || token.toString() !== "1") {
      throw new Error("Browser provisioning did not complete");
    }
  } finally {
    closeSync(fd);
  }
}

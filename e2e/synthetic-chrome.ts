import type { ChildProcess } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { z } from "zod";
import { controlledChromeArguments } from "../scripts/browser-agent-runtime";

export function syntheticChromeArguments(profile: string, headed = false) {
  return [
    ...controlledChromeArguments(profile, "linux").filter(
      (argument) => !headed || argument !== "--headless=new",
    ),
    // Match Playwright's test launches. Disposable macOS profiles must
    // never need access to the user's Keychain to store synthetic cookies.
    ...(process.platform === "darwin" ? ["--use-mock-keychain"] : []),
    "--no-sandbox",
  ];
}

const endpointSchema = z
  .string()
  .regex(
    /^[1-9]\d{0,4}\r?\n\/devtools\/browser\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\s*$/iu,
  );

export async function clearSyntheticEndpoint(profile: string) {
  await rm(join(profile, "DevToolsActivePort"), { force: true });
}

// The profile survives a restart. Wait for Chrome to publish both lines, then
// attach to this browser's exact socket, even if the old port was recycled.
export async function syntheticChromeEndpoint(
  profile: string,
  child?: ChildProcess,
) {
  const file = join(profile, "DevToolsActivePort");
  let address = "";
  await expect
    .poll(
      async () => {
        if (child && (child.exitCode !== null || child.signalCode !== null))
          throw new Error("Synthetic Chrome exited before DevTools was ready.");
        try {
          address = await readFile(file, "utf8");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          return false;
        }
        return endpointSchema.safeParse(address).success;
      },
      // This reads only a local file in a fresh synthetic profile. Check
      // promptly during startup, then back off for a slow launch.
      {
        timeout: 20_000,
        intervals: [50, 50, 50, 50, 100, 100, 100, 500, 1000],
      },
    )
    .toBe(true);
  const [port, socket] = address.trim().split(/\r?\n/u);
  if (Number(port) > 65535) throw new Error("Invalid synthetic Chrome port");
  return {
    endpoint: `http://127.0.0.1:${port}`,
    socket: `ws://127.0.0.1:${port}${socket}`,
  };
}

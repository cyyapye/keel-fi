import { spawn, spawnSync } from "node:child_process";
import { z } from "zod";

export const reconnectTunnelEnvironment = {
  TUNNEL_POST_QUANTUM: "true",
  TUNNEL_TRANSPORT_PROTOCOL: "quic",
} as const;

// Pin both options on every launch, including workers upgraded in place.
// Keep the reviewed QUIC transport and require PQ endpoint authentication.
function tunnelArguments(tokenFile: string) {
  return [
    "tunnel",
    "--no-autoupdate",
    "--protocol",
    "quic",
    "run",
    "--post-quantum",
    "--token-file",
    tokenFile,
  ];
}

export function supportsReconnectTunnel(executable = "cloudflared"): boolean {
  // Older builds accept --post-quantum but only protect key agreement.
  const version = spawnSync(executable, ["--version"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH },
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 3000,
    killSignal: "SIGKILL",
    maxBuffer: 1024,
  });
  const release = z
    .string()
    .regex(
      /^cloudflared version [0-9]{4}\.(?:[1-9]|1[0-2])\.[0-9]{1,5}(?: \(built [^)]+\))?$/u,
    )
    .safeParse(version.stdout?.trim());
  if (version.status !== 0 || !release.success) return false;
  const [year = 0, month = 0, patch = 0] = release.data
    .split(" ")[2]!
    .split(".")
    .map(Number);
  if (year < 2026 || (year === 2026 && (month < 12 || patch < 2))) return false;

  // Exercise the real parser without a tunnel credential or a connection.
  // Some versions print "Incorrect Usage" followed by help and exit zero
  // for an unknown flag. The protocol flag can also be hidden in help.
  const result = spawnSync(
    executable,
    [...tunnelArguments("/dev/null"), "--help"],
    {
      encoding: "utf8",
      env: { PATH: process.env.PATH },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 3_000,
      killSignal: "SIGKILL",
      maxBuffer: 256 * 1024,
    },
  );
  return (
    result.status === 0 &&
    /^NAME:\s+cloudflared tunnel run\b/u.test(result.stdout.trimStart()) &&
    result.stdout.includes("--post-quantum") &&
    result.stdout.includes("--token-file") &&
    !/incorrect usage|flag provided but not defined/iu.test(
      result.stdout + "\n" + result.stderr,
    )
  );
}

export function startReconnectTunnel(executable: string, tokenFile: string) {
  if (!supportsReconnectTunnel(executable))
    throw new Error("Unsupported tunnel client");
  return spawn(executable, tunnelArguments(tokenFile), {
    env: { ...process.env, ...reconnectTunnelEnvironment },
    stdio: "ignore",
  });
}

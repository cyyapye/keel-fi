import { spawn, spawnSync } from "node:child_process";

export const reconnectTunnelEnvironment = {
  TUNNEL_POST_QUANTUM: "true",
  TUNNEL_TRANSPORT_PROTOCOL: "quic",
} as const;

// Pin both options on every launch, including workers upgraded in place.
// "auto" can fall back to HTTP/2, which has no PQ key agreement.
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
  return spawn(executable, tunnelArguments(tokenFile), {
    env: { ...process.env, ...reconnectTunnelEnvironment },
    stdio: "ignore",
  });
}

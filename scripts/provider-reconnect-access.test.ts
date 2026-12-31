import { prove } from "./test-support/prove";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, writeFile, chmod, rm, symlink } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import type { Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWTPayload,
} from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  MacAgentTargetSchema,
  providerBrowserOrigin,
} from "../packages/domain/src/index";
import { storeMacAgentAuthorization } from "./mac-agent-auth";
import {
  loadReconnectAccess,
  startReconnectAccessGateway,
  type ReconnectAccessConfig,
  type ReconnectAccessGateway,
} from "./provider-reconnect-access";
import {
  checkProviderReconnectConfigs,
  providerReconnectCheckExitCode,
} from "./provider-reconnect-check";
import {
  startReconnectTunnel,
  supportsReconnectTunnel,
} from "./provider-reconnect-tunnel";

const config: ReconnectAccessConfig = {
  version: 1,
  apiOrigin: "https://keel-agents.example.com",
  provider: "tokenfolio",
  publicOrigin: "https://keel-tokenfolio-reconnect.example.com",
  teamDomain: "synthetic.cloudflareaccess.com",
  audience: "a".repeat(64),
  listenPort: 0, // Ephemeral test listener; production configuration rejects zero.
  tunnelTokenFile: "/synthetic/tunnel-token",
  probeCredentialsFile: "/synthetic/probe.json",
};
const accessToken = "c".repeat(43);
const nonce = "d".repeat(43);
const probeClientId = "e".repeat(32) + ".access";
let keys: Awaited<ReturnType<typeof generateKeyPair>>;
let jwks: ReturnType<typeof createLocalJWKSet>;
let gateway: ReconnectAccessGateway | undefined;
let backend: Server | undefined;
let backendStream: Socket;
let temporary: string | undefined;
const connections = new Set<Socket>();
const delivered = vi.fn();

beforeAll(async () => {
  keys = await generateKeyPair("RS256");
  jwks = createLocalJWKSet({
    keys: [
      { ...(await exportJWK(keys.publicKey)), kid: "synthetic", alg: "RS256" },
    ],
  });
});
afterEach(async () => {
  await gateway?.close();
  gateway = undefined;
  for (const socket of connections) socket.destroy();
  connections.clear();
  if (backend?.listening)
    await new Promise<void>((resolve) => backend!.close(() => resolve()));
  backend = undefined;
  if (temporary !== undefined)
    await rm(temporary, { recursive: true, force: true });
  temporary = undefined;
  delivered.mockClear();
  vi.unstubAllEnvs();
});
async function token(
  claims: JWTPayload = {},
  options: {
    issuer?: string;
    audience?: string;
    expires?: number;
    issued?: number;
  } = {},
) {
  return new SignJWT({ type: "app", sub: "synthetic-viewer", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "synthetic" })
    .setIssuer(options.issuer ?? `https://${config.teamDomain}`)
    .setAudience(options.audience ?? config.audience)
    .setIssuedAt(options.issued ?? Math.floor(Date.now() / 1000))
    .setExpirationTime(options.expires ?? Math.floor(Date.now() / 1000) + 3600)
    .sign(keys.privateKey);
}
async function start(expiresAt = new Date(Date.now() + 600000).toISOString()) {
  backend = createServer((incoming, response) => {
    delivered(incoming.url);
    response.end("synthetic viewer");
  });
  backend.on("connection", (socket) => {
    connections.add(socket);
    socket.once("close", () => connections.delete(socket));
  });
  backend.on("upgrade", (incoming, socket) => {
    backendStream = socket as Socket;
    backendStream.resume();
    delivered(incoming.url);
    const accept = createHash("sha1")
      .update(
        String(incoming.headers["sec-websocket-key"]) +
          "258EAFA5-E914-47DA-95CA-C5AB0DC85B11",
      )
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
  });
  await new Promise<void>((resolve) =>
    backend!.listen(0, "127.0.0.1", resolve),
  );
  const address = backend.address();
  if (!address || typeof address === "string")
    throw new Error("Synthetic listener unavailable");
  gateway = await startReconnectAccessGateway({
    config,
    probeClientId,
    probeNonce: nonce,
    viewerSubject: "synthetic-viewer",
    expiresAt,
    accessToken,
    scriptNonce: "f".repeat(43),
    backendPort: address.port,
    keys: jwks,
  });
}
async function get(
  assertion?: string,
  route = `/${accessToken}.html`,
  host = new URL(config.publicOrigin).host,
) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const outgoing = request(
      {
        host: "127.0.0.1",
        port: gateway!.port,
        path: route,
        headers: {
          Host: host,
          ...(assertion ? { "Cf-Access-Jwt-Assertion": assertion } : {}),
        },
      },
      (response) => {
        let body = "";
        response.on("data", (chunk) => {
          body += String(chunk);
        });
        response.once("end", () =>
          resolve({ status: response.statusCode ?? 0, body }),
        );
      },
    );
    outgoing.once("error", reject);
    outgoing.end();
  });
}
async function upgrade(
  assertion: string,
  route = `/${accessToken}/websockify`,
  origin = config.publicOrigin,
  protocols = "binary",
) {
  return new Promise<{ status: number; socket?: Socket }>((resolve, reject) => {
    const outgoing = request({
      host: "127.0.0.1",
      port: gateway!.port,
      path: route,
      headers: {
        Host: new URL(config.publicOrigin).host,
        Origin: origin,
        "Cf-Access-Jwt-Assertion": assertion,
        Upgrade: "websocket",
        Connection: "Upgrade",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
        "Sec-WebSocket-Protocol": protocols,
      },
    });
    outgoing.once("upgrade", (response, socket) => {
      connections.add(socket);
      resolve({ status: response.statusCode ?? 0, socket });
    });
    outgoing.once("response", (response) => {
      response.resume();
      resolve({ status: response.statusCode ?? 0 });
    });
    outgoing.once("error", reject);
    outgoing.end();
  });
}

function digest(key: string) {
  return createHash("sha256").update(key, "hex").digest("hex");
}

function phoneUpgrade(
  assertion: string,
  key: string,
  kind: "bind" | "resume" = "resume",
) {
  const protocols = `binary, keel-v1.${kind}.${key}`;
  return upgrade(assertion, undefined, undefined, protocols);
}

async function dropViewer(socket: Socket) {
  const closed = once(backendStream, "end");
  socket.destroy();
  await closed;
  expect(gateway!.attachment()).toBeUndefined();
}

describe("authenticated reconnect admission", () => {
  it("requires the exact signed user, application audience, issuer and unexpired JWT on HTTP", async () => {
    await start();
    const rejected = [
      undefined,
      "invalid",
      await token({ sub: "other-user", email: "synthetic@example.com" }),
      await token({ sub: "", common_name: probeClientId }),
      await token({}, { issuer: "https://other.cloudflareaccess.com" }),
      await token({}, { audience: "b".repeat(64) }),
      await token({}, { expires: Math.floor(Date.now() / 1000) - 1 }),
      await token({ type: "org" }),
      await token({}, { issued: Math.floor(Date.now() / 1000) + 60 }),
    ];
    for (const assertion of rejected)
      expect((await get(assertion)).status).toBe(403);
    expect(delivered).not.toHaveBeenCalled();
    expect(await get(await token())).toEqual({
      status: 200,
      body: "synthetic viewer",
    });
  });

  it("limits the service token to a lease-specific readiness response", async () => {
    await start();
    const service = await token({ sub: "", common_name: probeClientId });
    expect(await get(service, `/_keel/ready/${nonce}`)).toEqual({
      status: 200,
      body: nonce,
    });
    expect((await get(service)).status).toBe(403);
    expect((await get(await token(), `/_keel/ready/${nonce}`)).status).toBe(
      403,
    );
    expect((await upgrade(service)).status).toBe(403);
    expect((await get(service, `/_keel/ready/${"f".repeat(43)}`)).status).toBe(
      403,
    );
    expect(delivered).not.toHaveBeenCalled();
  });

  it("denies wrong host, traversal, queries and a previous lease's entry path", async () => {
    await start();
    const assertion = await token();
    for (const route of [
      "/",
      "/index.html",
      "/core/../private.json",
      "/core//rfb.js",
      `/${accessToken}.html?next=/`,
      `/${"f".repeat(43)}.html`,
    ])
      expect((await get(assertion, route)).status).toBe(403);
    expect(
      (await get(assertion, `/${accessToken}.html`, "other.example.com"))
        .status,
    ).toBe(403);
    expect((await get(assertion, "/core/rfb.js")).status).toBe(200);
    expect(delivered).toHaveBeenCalledExactlyOnceWith("/core/rfb.js");
  });

  it("authorizes the upgrade separately and admits exactly one viewer even concurrently", async () => {
    await start();
    const assertion = await token();
    expect((await upgrade(await token({ sub: "other-user" }))).status).toBe(
      403,
    );
    expect(
      (
        await upgrade(
          assertion,
          `/${accessToken}/websockify`,
          "https://other.example.com",
        )
      ).status,
    ).toBe(403);
    expect((await upgrade(assertion, "/websockify")).status).toBe(403);
    expect(
      (await upgrade(assertion, `/${"f".repeat(43)}/websockify`)).status,
    ).toBe(403);
    const viewers = await Promise.all([upgrade(assertion), upgrade(assertion)]);
    expect(viewers.map((viewer) => viewer.status).sort()).toEqual([101, 403]);
    expect(delivered).toHaveBeenCalledExactlyOnceWith("/websockify");
    expect((await get(assertion)).status).toBe(403);
    viewers.find((viewer) => viewer.socket)?.socket?.destroy();
    expect((await upgrade(assertion)).status).toBe(403);
  });

  it("requires a fresh authorized upgrade and rotates the one-use tab key even under races", async () => {
    await start();
    const assertion = await token();
    const third = randomBytes(32).toString("hex");
    const second = digest(third);
    const first = digest(second);
    const root = digest(first);
    expect((await phoneUpgrade(assertion, first)).status).toBe(403);
    const viewer = await phoneUpgrade(assertion, root, "bind");
    expect(viewer.status).toBe(101);
    expect((await phoneUpgrade(assertion, first)).status).toBe(403);
    await dropViewer(viewer.socket!);
    expect(gateway!.failed()).toBe(false);
    expect((await get(assertion)).status).toBe(403);
    expect((await upgrade(assertion)).status).toBe(403);
    expect((await phoneUpgrade(assertion, first, "bind")).status).toBe(403);
    expect(
      (await phoneUpgrade(assertion, randomBytes(32).toString("hex"))).status,
    ).toBe(403);
    expect((await phoneUpgrade(assertion, root)).status).toBe(403);
    for (const denied of [
      await token({ sub: "other-user" }),
      await token({ sub: "", common_name: probeClientId }),
      await token({}, { expires: 1 }),
      await token({}, { audience: "other" }),
    ]) {
      expect((await phoneUpgrade(denied, first)).status).toBe(403);
    }
    const fresh = await token({ jti: "new-assertion" });
    const race = await Promise.all([
      phoneUpgrade(fresh, first),
      phoneUpgrade(fresh, first),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([101, 403]);
    await dropViewer(race.find((r) => r.socket)!.socket!);
    expect((await phoneUpgrade(fresh, first)).status).toBe(403);
    // A handoff that never reached the gateway still spent the second key in the tab.
    expect((await phoneUpgrade(fresh, third)).status).toBe(101);
    expect(delivered).toHaveBeenCalledTimes(3);
  });

  it("bounds a disconnected tab by sixty seconds and its original access and lease deadlines", async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers({
      now: new Date("2026-09-04T12:00:00Z"),
      toFake: ["Date", "setTimeout", "clearTimeout"],
    });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    for (const limit of ["recovery", "access", "lease"]) {
      const cap = limit === "recovery" ? 60000 : 20000;
      await start(
        new Date(Date.now() + (limit === "lease" ? cap : 600000)).toISOString(),
      );
      const assertion = await token(
        {},
        {
          expires:
            Math.floor(Date.now() / 1000) + (limit === "access" ? 20 : 600),
        },
      );
      const first = randomBytes(32).toString("hex");
      const viewer = await phoneUpgrade(assertion, digest(first), "bind");
      await dropViewer(viewer.socket!);
      vi.advanceTimersByTime(cap - 1);
      expect(gateway!.failed()).toBe(false);
      vi.advanceTimersByTime(1);
      expect(gateway!.failed()).toBe(true);
      if (limit !== "lease")
        expect((await phoneUpgrade(await token(), first)).status).toBe(403);
      await gateway!.close();
      for (const socket of connections) socket.destroy();
      await new Promise<void>((resolve) => backend!.close(() => resolve()));
    }
  });

  it("closes an established viewer when its JWT expires before the lease", async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers({
      now: new Date("2026-09-04T12:00:00Z"),
      toFake: ["Date", "setTimeout", "clearTimeout"],
    });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await start();
    const viewer = await upgrade(
      await token({}, { expires: Math.floor(Date.now() / 1000) + 1 }),
    );
    expect(viewer.status).toBe(101);
    expect(delivered).toHaveBeenCalledExactlyOnceWith("/websockify");
    const ended = new Promise<void>((resolve) =>
      viewer.socket!.once("close", () => resolve()),
    );
    vi.advanceTimersByTime(999);
    expect(gateway!.failed()).toBe(false);
    vi.advanceTimersByTime(1);
    await ended;
    expect(gateway!.failed()).toBe(true);
  });

  it("tears down sockets on cancellation and never admits a replay", async () => {
    await start();
    const viewer = await upgrade(await token());
    const ended = new Promise<void>((resolve) =>
      viewer.socket!.once("close", () => resolve()),
    );
    await gateway!.close();
    await ended;
    expect(gateway!.failed()).toBe(true);
  });

  it("caps cryptographic authentication work at 256 requests per lease", async () => {
    await start();
    const service = await token({ sub: "", common_name: probeClientId });
    for (let index = 0; index < 256; index++)
      expect((await get(service, `/_keel/ready/${nonce}`)).status).toBe(200);
    expect((await get(service, `/_keel/ready/${nonce}`)).status).toBe(403);
    expect(delivered).not.toHaveBeenCalled();
  });

  it("refuses an expired or overlong lease before listening", async () => {
    for (const duration of [-1, 960000]) {
      await expect(
        startReconnectAccessGateway({
          config,
          probeClientId,
          probeNonce: nonce,
          viewerSubject: "synthetic-viewer",
          expiresAt: new Date(Date.now() + duration).toISOString(),
          accessToken,
          scriptNonce: "f".repeat(43),
          backendPort: 1234,
          keys: jwks,
        }),
      ).rejects.toThrow("lease");
    }
  });
});

describe("private named reconnect configuration", () => {
  it("requires post-quantum QUIC on upgrade and rejects unsupported clients that exit zero", async ({
    task,
  }) => {
    temporary = await mkdtemp(path.join(os.tmpdir(), "keel-tunnel-synthetic-"));
    const executable = path.join(temporary, "cloudflared");
    vi.stubEnv("TUNNEL_POST_QUANTUM", "false");
    vi.stubEnv("TUNNEL_TRANSPORT_PROTOCOL", "http2");
    await writeFile(
      executable,
      `#!/bin/sh
set -eu
if [ "$1" = --version ]; then echo 'cloudflared version 2026.12.2'; exit; fi
if [ "$8" = /dev/null ]; then echo 'NAME: cloudflared tunnel run - options --post-quantum --token-file'; exit; fi
test "$1 $2 $3 $4 $5 $6 $7" = "tunnel --no-autoupdate --protocol quic run --post-quantum --token-file"
test "$8" = "/synthetic/private token-file"
test "$#" = 8
test "$TUNNEL_POST_QUANTUM" = true
test "$TUNNEL_TRANSPORT_PROTOCOL" = quic
`,
      { mode: 0o700 },
    );
    const child = startReconnectTunnel(
      executable,
      "/synthetic/private token-file",
    );
    expect(await once(child, "close")).toEqual([0, null]);

    // The real CLI can follow an error with the complete help text.
    await writeFile(
      executable,
      `#!/bin/sh
if [ "$1" = --version ]; then echo 'cloudflared version 2026.12.2'; exit; fi
echo 'Incorrect Usage. flag provided but not defined: -protocol'
echo 'NAME: cloudflared tunnel run - options --post-quantum --token-file'
`,
    );
    expect(supportsReconnectTunnel(executable)).toBe(false);
    const supported = [];
    for (const version of [
      "2026.12.1",
      "2026.12.2",
      "2027.1.0",
      "2026.12.2-beta",
    ]) {
      await writeFile(
        executable,
        `#!/bin/sh
if [ "$1" = --version ]; then echo 'cloudflared version ${version} (built 2026-12-17-17:19 UTC)'; exit; fi
echo 'NAME: cloudflared tunnel run - options --post-quantum --token-file'
`,
      );
      supported.push(supportsReconnectTunnel(executable));
    }
    prove(
      { task },
      "An old tunnel supports only key agreement",
      "Probe the actual CLI parser and installed release before starting a private session",
      supported,
      [true, true, true, false],
      (v) => {
        expect(v).toEqual([false, true, true, false]);
      },
    );
  });

  it("reports every provider and fails on deployed API origin drift", async ({
    task,
  }) => {
    temporary = await mkdtemp(path.join(os.tmpdir(), "keel-access-synthetic-"));
    vi.stubEnv("XDG_CONFIG_HOME", temporary);
    vi.stubEnv("PATH", temporary);
    vi.stubEnv("TUNNEL_POST_QUANTUM", "true");
    vi.stubEnv("TUNNEL_TRANSPORT_PROTOCOL", "quic");
    await writeFile(
      path.join(temporary, "cloudflared"),
      `#!/bin/sh
set -eu
if [ "$1" = --version ]; then echo 'cloudflared version 2026.12.2'; exit; fi
test "$*" = "tunnel --no-autoupdate --protocol quic run --post-quantum --token-file /dev/null --help"
test -z "\${KEEL_RECONNECT_CONFIG_FILE:-}"
echo 'NAME: cloudflared tunnel run - options --post-quantum --token-file'
`,
      { mode: 0o700 },
    );
    const webOrigin = new URL("https://keel.example.com");
    const tunnelTokenFile = path.join(temporary, "token");
    const probeCredentialsFile = path.join(temporary, "probe.json");
    const configFile = path.join(temporary, "access.json");
    await writeFile(tunnelTokenFile, "synthetic-token-".repeat(4), {
      mode: 0o600,
    });
    await writeFile(
      probeCredentialsFile,
      JSON.stringify({
        clientId: probeClientId,
        clientSecret: "synthetic-secret-".repeat(4),
      }),
      { mode: 0o600 },
    );
    vi.stubEnv("KEEL_RECONNECT_CONFIG_FILE", configFile);
    for (const target of MacAgentTargetSchema.options) {
      storeMacAgentAuthorization(
        webOrigin,
        {
          version: 1,
          apiOrigin: config.apiOrigin,
          target,
          token: "keel_agent_v1_" + "s".repeat(43),
        },
        { platform: "linux" },
      );
    }

    async function runCheck(includeDrift: boolean) {
      const report = vi.fn();
      const result = await checkProviderReconnectConfigs(
        webOrigin,
        async (origin, provider) => {
          await writeFile(
            configFile,
            JSON.stringify({
              ...config,
              provider,
              apiOrigin:
                includeDrift && provider === "angellist"
                  ? webOrigin.origin
                  : config.apiOrigin,
              publicOrigin: providerBrowserOrigin(config.apiOrigin, provider),
              listenPort: 16001,
              tunnelTokenFile,
              probeCredentialsFile,
            }),
            { mode: 0o600 },
          );
          return (await providerReconnectCheckExitCode(origin, provider)) === 0;
        },
        report,
      );
      return { result, lines: report.mock.calls.flat() };
    }

    const drift = await runCheck(true);
    prove(
      { task },
      "Matching web hosts conceal a wrong agent API origin",
      "The per-provider check must return a nonzero process status on partial failure",
      drift.result,
      0,
      (v) => {
        expect(v).toEqual(1);
      },
    );
    expect(drift).toEqual({
      result: 1,
      lines: ["angellist: FAIL", "tokenfolio: PASS", "sydecar: PASS"],
    });
    await expect(runCheck(false)).resolves.toEqual({
      result: 0,
      lines: ["angellist: PASS", "tokenfolio: PASS", "sydecar: PASS"],
    });
    const unsafe = {
      result: 1,
      lines: ["angellist: FAIL", "tokenfolio: FAIL", "sydecar: FAIL"],
    };
    vi.stubEnv("TUNNEL_TRANSPORT_PROTOCOL", "auto");
    await expect(runCheck(false)).resolves.toEqual(unsafe);
    vi.stubEnv("TUNNEL_TRANSPORT_PROTOCOL", "quic");
    vi.stubEnv("TUNNEL_POST_QUANTUM", undefined);
    await expect(runCheck(false)).resolves.toEqual(unsafe);
  });

  it("fails closed without configuration and rejects permissive files or symlinks", async () => {
    vi.stubEnv("KEEL_RECONNECT_CONFIG_FILE", undefined);
    await expect(
      loadReconnectAccess(config.apiOrigin, config.provider),
    ).rejects.toThrow("not configured");
    temporary = await mkdtemp(path.join(os.tmpdir(), "keel-access-synthetic-"));
    const tokenFile = path.join(temporary, "token");
    const probeFile = path.join(temporary, "probe.json");
    const configuration = path.join(temporary, "config.json");
    await writeFile(tokenFile, "synthetic-token-".repeat(4), { mode: 0o600 });
    await writeFile(
      probeFile,
      JSON.stringify({
        clientId: probeClientId,
        clientSecret: "synthetic-secret-".repeat(4),
      }),
      { mode: 0o600 },
    );
    const privateConfig = {
      ...config,
      listenPort: 16002,
      tunnelTokenFile: tokenFile,
      probeCredentialsFile: probeFile,
    };
    await writeFile(configuration, JSON.stringify(privateConfig), {
      mode: 0o600,
    });
    vi.stubEnv("KEEL_RECONNECT_CONFIG_FILE", configuration);
    expect(
      (await loadReconnectAccess(config.apiOrigin, config.provider)).config,
    ).toEqual(privateConfig);
    await expect(
      loadReconnectAccess(config.apiOrigin, "sydecar"),
    ).rejects.toThrow("scope");
    // A matching reconnect hostname does not authorize another API origin.
    await expect(
      loadReconnectAccess("https://keel.example.com", config.provider),
    ).rejects.toThrow("scope");
    await chmod(tokenFile, 0o640);
    await expect(
      loadReconnectAccess(config.apiOrigin, config.provider),
    ).rejects.toThrow("0600");
    await chmod(tokenFile, 0o400);
    await expect(
      loadReconnectAccess(config.apiOrigin, config.provider),
    ).resolves.toMatchObject({ config: privateConfig });
    const link = path.join(temporary, "linked-config.json");
    await symlink(configuration, link);
    vi.stubEnv("KEEL_RECONNECT_CONFIG_FILE", link);
    await expect(
      loadReconnectAccess(config.apiOrigin, config.provider),
    ).rejects.toThrow();
  });
});

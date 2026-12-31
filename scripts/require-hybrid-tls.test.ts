import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:https";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { prove } from "./test-support/prove";

it("sends no HTTP bytes to a classical-only peer, including from a release child process", async ({
  task,
}) => {
  // No private material on disk. Trust just this loopback certificate in the child.
  const pem = execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-nodes",
      "-newkey",
      "rsa:2048",
      "-keyout",
      "-",
      "-out",
      "-",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  const cert = pem.match(
    /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/u,
  )![0];
  const requests: string[] = [];
  for (const group of ["X25519MLKEM768", "X25519"]) {
    const server = createServer(
      { cert, key: pem, ecdhCurve: group },
      (_request, response) => {
        requests.push(group);
        response.end();
      },
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("No loopback port");
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
        import tls from "node:tls";
        tls.setDefaultCACertificates([${JSON.stringify(cert)}]);
        try {
          const response=await fetch("https://127.0.0.1:${address.port}/",{signal:AbortSignal.timeout(3000)});
          console.log(response.status);
        } catch(error) {console.log(error.cause?.code);}
      `,
        ],
        {
          env: { NODE_OPTIONS: "--import=./scripts/require-hybrid-tls.ts" },
          timeout: 5000,
        },
      );
      if (group === "X25519MLKEM768") expect(stdout.trim()).toBe("200");
      else expect(stdout.trim()).toMatch(/^ERR_SSL_/u);
    } finally {
      server.close();
    }
  }
  prove(
    { task },
    "A release or agent sends credentials before checking the key exchange",
    "Real TLS handshakes must fail before a classical server receives a request",
    requests,
    ["X25519MLKEM768", "X25519"],
    (value) => {
      expect(value).toEqual(["X25519MLKEM768"]);
    },
  );
});

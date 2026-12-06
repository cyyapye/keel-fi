import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { createConnection, type Socket } from "node:net";
import path from "node:path";

import { expect, test } from "@playwright/test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";

import { __providerBrowserReconnectTest } from "../scripts/provider-browser-reconnect";
import { startReconnectAccessGateway } from "../scripts/provider-reconnect-access";

const openPath =
  "/api/automation/provider-browser/sessions/11111111-1111-4111-8111-111111111111/open";

test(
  "opens the reconnect interstitial through one explicit same-origin POST",
  { tag: "@mobile-only" },
  async ({ page }) => {
    const methods: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === openPath) {
        methods.push(request.method());
        if (request.method() === "POST")
          expect(request.headers()["x-keel-reconnect-open"]).toBe("1");
      }
    });
    await page.goto(openPath);
    await expect(page.getByRole("status")).toHaveText(
      "The secure browser is not ready or was already opened. Return to Keel to check the reconnect.",
    );
    expect(methods).toEqual(["GET", "POST"]);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    const viewerUrl = `https://keel-tokenfolio-reconnect.example.com/${"c".repeat(43)}.html`;
    await page.route(`**${openPath}`, async (route) => {
      if (route.request().method() === "POST")
        await route.fulfill({ json: { liveUrl: viewerUrl } });
      else await route.continue();
    });
    await page.route(viewerUrl, async (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<p>Synthetic authenticated viewer</p>",
      }),
    );
    await page.reload();
    await expect(page).toHaveURL(viewerUrl);
    await expect(
      page.getByText("Synthetic authenticated viewer"),
    ).toBeVisible();
    expect(methods).toEqual(["GET", "POST", "GET", "POST"]);
  },
);

test(
  "connects and paints the generated viewer through the authenticated gateway",
  { tag: "@mobile-only" },
  async ({ page }, testInfo) => {
    const sockets = new Set<Socket>();
    const requestedProtocols: Array<string | undefined> = [];
    const requestedModules: string[] = [];
    const sdk = testInfo.outputPath("synthetic-novnc");
    await mkdir(path.join(sdk, "core"), { recursive: true });
    // Match the installed SDK's wide module graph. Its browser transport must
    // remain one module request within the gateway's existing connection cap.
    const modules = Array.from({ length: 32 }, (_, index) => index);
    await Promise.all(
      modules.map((index) =>
        writeFile(
          path.join(sdk, "core", `part-${index}.js`),
          `export const ready${index} = globalThis.WebSocket !== undefined;`,
        ),
      ),
    );
    await writeFile(
      path.join(sdk, "core", "rfb.js"),
      modules
        .map((index) => `import { ready${index} } from "./part-${index}.js";`)
        .join("\n") +
        `export default class SyntheticRFB extends EventTarget {
        sendKey(keysym) {
          document.querySelector("#synthetic-keys").textContent += keysym.toString(16) + " ";
        }
        disconnect() { this.stream.close(); }
        constructor(target, url, options) {
          super();
          if (![${modules.map((index) => `ready${index}`).join(",")}].every(Boolean))
            throw new Error("Synthetic viewer dependency did not load");
          const stream = this.stream = new WebSocket(url, options.wsProtocols);
          stream.addEventListener("open", () => {
            target.textContent = "Synthetic authenticated viewer";
            const keys = document.createElement("output");
            keys.id = "synthetic-keys";
            target.append(keys);
            this.dispatchEvent(new Event("connect"));
            // noVNC decodes compressed frames and cursors through data images.
            const frame = new Image();
            frame.addEventListener("load", () => {
              const canvas = document.createElement("canvas");
              canvas.width = canvas.height = 1;
              canvas.style.cssText = "width: 100px; height: 100px";
              canvas.setAttribute("role", "img");
              canvas.setAttribute("aria-label", "Synthetic browser frame");
              canvas.getContext("2d").drawImage(frame, 0, 0);
              target.append(canvas);
            });
            frame.src = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
          });
          stream.addEventListener("close", () => this.dispatchEvent(new Event("disconnect")));
        }
      }`,
    );
    const web = await __providerBrowserReconnectTest.prepareWebRoot(
      testInfo.outputPath(),
      sdk,
      "Tokenfolio",
      "synthetic-viewer-password",
    );
    const viewerModule = await readFile(
      path.join(web.webRoot, "core", "rfb.js"),
      "utf8",
    );
    // Use an ordinary same-origin loopback server for the synthetic transport.
    const html = (
      await readFile(path.join(web.webRoot, `${web.accessToken}.html`), "utf8")
    ).replace('"wss://"', '"ws://"');
    const stream = createServer((request, response) => {
      if (request.url?.endsWith(".js")) requestedModules.push(request.url);
      if (request.url === "/core/rfb.js") {
        response.writeHead(200, { "Content-Type": "text/javascript" });
        response.end(viewerModule);
      } else {
        response.writeHead(200, { "Content-Type": "text/html" });
        response.end(html);
      }
    });
    const viewer = createServer();
    for (const server of [stream, viewer])
      server.on("connection", (socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
      });
    stream.on("upgrade", (request, socket) => {
      requestedProtocols.push(request.headers["sec-websocket-protocol"]);
      const accept = createHash("sha1")
        .update(
          String(request.headers["sec-websocket-key"]) +
            "258EAFA5-E914-47DA-95CA-C5AB0DC85B11",
        )
        .digest("base64");
      // Only the binary protocol may reach the desktop backend.
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: binary\r\n\r\n`,
      );
    });
    await new Promise<void>((resolve) =>
      stream.listen(0, "127.0.0.1", resolve),
    );
    await new Promise<void>((resolve) =>
      viewer.listen(0, "127.0.0.1", resolve),
    );
    const address = stream.address();
    const viewerAddress = viewer.address();
    if (
      address === null ||
      typeof address === "string" ||
      viewerAddress === null ||
      typeof viewerAddress === "string"
    )
      throw new Error("Synthetic viewer stream is unavailable.");
    let gateway:
      Awaited<ReturnType<typeof startReconnectAccessGateway>> | undefined;
    try {
      const origin = `http://127.0.0.1:${viewerAddress.port}`;
      const keys = await generateKeyPair("RS256");
      const assertion = await new SignJWT({
        type: "app",
        sub: "synthetic-viewer",
      })
        .setProtectedHeader({ alg: "RS256" })
        .setIssuer("https://synthetic.cloudflareaccess.com")
        .setAudience("a".repeat(64))
        .setIssuedAt()
        .setExpirationTime("10m")
        .sign(keys.privateKey);
      gateway = await startReconnectAccessGateway({
        config: {
          version: 1,
          provider: "tokenfolio",
          apiOrigin: "https://keel-agents.example.com",
          // Ordinary loopback HTTP is used only for this synthetic transport.
          publicOrigin: origin,
          teamDomain: "synthetic.cloudflareaccess.com",
          audience: "a".repeat(64),
          listenPort: 0,
          tunnelTokenFile: "/synthetic/tunnel-token",
          probeCredentialsFile: "/synthetic/probe.json",
        },
        probeClientId: "e".repeat(32) + ".access",
        probeNonce: "d".repeat(43),
        viewerSubject: "synthetic-viewer",
        expiresAt: new Date(Date.now() + 600000).toISOString(),
        accessToken: web.accessToken,
        scriptNonce: web.scriptNonce,
        backendPort: address.port,
        keys: createLocalJWKSet({ keys: [await exportJWK(keys.publicKey)] }),
      });
      // Simulate the authenticated edge for upgrades too. Both the initial
      // viewer and the resumed tab must pass the real gateway.
      let dropConnection: () => void;
      let loseUpgradeResponse = false;
      viewer.on("upgrade", (incoming, client, head) => {
        const upstream = createConnection(gateway!.port, "127.0.0.1");
        dropConnection = () => client.destroy();
        client.once("close", () => upstream.destroy());
        client.once("error", () => upstream.destroy());
        upstream.once("close", () => client.destroy());
        upstream.once("error", () => client.destroy());
        upstream.write(
          [
            `GET ${incoming.url} HTTP/1.1`,
            `Host: ${new URL(origin).host}`,
            `Origin: ${incoming.headers.origin}`,
            `Cf-Access-Jwt-Assertion: ${assertion}`,
            "Upgrade: websocket",
            "Connection: Upgrade",
            "Sec-WebSocket-Version: 13",
            `Sec-WebSocket-Key: ${incoming.headers["sec-websocket-key"]}`,
            `Sec-WebSocket-Protocol: ${incoming.headers["sec-websocket-protocol"]}`,
            "",
            "",
          ].join("\r\n"),
        );
        upstream.write(head);
        if (loseUpgradeResponse) {
          // The server has spent this key, but the phone never sees the 101.
          loseUpgradeResponse = false;
          upstream.once("data", () => client.destroy());
        } else upstream.pipe(client);
        client.pipe(upstream);
      });
      viewer.on("request", (incoming, response) => {
        const outgoing = request(
          {
            hostname: "127.0.0.1",
            port: gateway!.port,
            path: incoming.url,
            headers: {
              Host: new URL(origin).host,
              "Cf-Access-Jwt-Assertion": assertion,
            },
          },
          (result) => {
            // Match the viewer's loopback ws transport; retain every other directive
            // from the real authenticated gateway, including its image policy.
            const policy = String(
              result.headers["content-security-policy"],
            ).replace(
              `connect-src 'self' ${origin}`,
              `connect-src 'self' ${origin.replace("http:", "ws:")}`,
            );
            response.writeHead(result.statusCode ?? 502, {
              ...result.headers,
              "content-security-policy": policy,
            });
            result.pipe(response);
          },
        );
        outgoing.once("error", () => response.destroy());
        outgoing.end();
      });
      await page.clock.install();
      await page.goto(`${origin}/${web.accessToken}.html`);
      await expect(page.getByText("Opening Tokenfolio…")).toBeHidden();
      await expect(
        page.getByText("Synthetic authenticated viewer"),
      ).toBeVisible();
      const frame = page.getByRole("img", { name: "Synthetic browser frame" });
      await expect(frame).toBeVisible({ timeout: 5000 });
      expect(
        await frame.evaluate((canvas: HTMLCanvasElement) =>
          Array.from(canvas.getContext("2d")!.getImageData(0, 0, 1, 1).data),
        ),
      ).toEqual([255, 0, 0, 255]);
      expect(requestedProtocols).toEqual(["binary"]);
      expect(requestedModules).toEqual(["/core/rfb.js"]);
      const showKeyboard = page.getByRole("button", { name: "Show keyboard" });
      const input = page.getByLabel("Type into the selected remote field");
      const selectFirst = page.getByPlaceholder("Tap a field first");
      await expect(selectFirst).toBeDisabled();
      // Dragging across the canvas can leave a previously focused remote field selected.
      const frameBox = (await frame.boundingBox())!;
      await page.mouse.move(frameBox.x + 5, frameBox.y + 5);
      await page.mouse.down();
      await page.mouse.move(frameBox.x + 55, frameBox.y + 55);
      await page.mouse.up();
      await expect(selectFirst).toBeDisabled();
      await frame.tap();
      await showKeyboard.tap();
      await expect(input).toBeFocused();
      // Mobile IMEs and password-manager paste can commit text without keydown.
      await page.keyboard.insertText("a@💡");
      await page.keyboard.press("Backspace");
      await page.keyboard.press("Enter");
      await expect(selectFirst).toBeDisabled();
      const sentKeys = page.locator("#synthetic-keys");
      await expect(sentKeys).toHaveText("61 40 101f4a1 ff08 ff0d");
      await expect(input).toHaveValue(" ");
      await page.getByRole("button", { name: "Hide keyboard" }).tap();
      await expect(input).toBeHidden();
      await expect(input).toHaveValue("");
      await showKeyboard.tap();
      await expect(input).toBeFocused();
      // Phone keyboards can express deletion solely as an editing operation.
      await input.evaluate((field) =>
        field.dispatchEvent(
          new InputEvent("beforeinput", {
            inputType: "deleteContentBackward",
            cancelable: true,
          }),
        ),
      );
      await expect(sentKeys).toHaveText("61 40 101f4a1 ff08 ff0d ff08");
      for (const exitKey of ["Escape", "Shift+Tab"]) {
        await page.keyboard.press(exitKey);
        await expect(showKeyboard).toBeFocused();
        await expect(input).toBeHidden();
        await page.keyboard.press("Enter");
        await expect(input).toBeFocused();
      }
      await expect(sentKeys).toHaveText("61 40 101f4a1 ff08 ff0d ff08");
      await frame.tap();
      const pasteField = page.getByLabel(
        "Hold to paste into the selected remote field",
      );
      const pasteBox = await pasteField.boundingBox();
      expect(pasteBox?.height).toBeGreaterThanOrEqual(44);
      expect(pasteBox?.width).toBeGreaterThanOrEqual(44);
      await pasteField.tap();
      await expect(pasteField).toBeFocused();
      await expect(input).toBeHidden();
      // Exercise the paste menu without touching the operator's system clipboard.
      await pasteField.evaluate((field) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", " £💡!\n");
        field.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, cancelable: true }),
        );
      });
      await expect(sentKeys).toHaveText(
        "61 40 101f4a1 ff08 ff0d ff08 20 a3 101f4a1 21",
      );
      await expect(selectFirst).toHaveValue("");
      await expect(selectFirst).toBeDisabled();
      await frame.tap();
      await pasteField.tap();
      // Cover a browser that inserts the pasted text directly into the masked field.
      await pasteField.evaluate((element) => {
        const field = element as HTMLInputElement;
        field.value = "@x ";
        field.dispatchEvent(
          new InputEvent("input", { inputType: "insertFromPaste" }),
        );
      });
      await expect(sentKeys).toHaveText(
        "61 40 101f4a1 ff08 ff0d ff08 20 a3 101f4a1 21 40 78 20",
      );
      await expect(selectFirst).toHaveValue("");
      await expect(selectFirst).toBeDisabled();
      await frame.tap();
      await pasteField.tap();
      loseUpgradeResponse = true;
      dropConnection!();
      await expect(page.getByRole("status")).toContainText("Reconnecting");
      await expect(input).toBeHidden();
      await expect(selectFirst).toBeDisabled();
      await expect(selectFirst).toHaveValue("");
      await expect.poll(() => requestedProtocols.length).toBe(3);
      await expect(showKeyboard).toBeVisible();
      await expect(selectFirst).toBeDisabled();
      await expect(sentKeys).toBeEmpty();
      await frame.tap();
      await pasteField.tap();
      await pasteField.evaluate((element) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "A+");
        element.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, cancelable: true }),
        );
      });
      await expect(sentKeys).toHaveText("41 2b");
      expect(requestedProtocols).toEqual(["binary", "binary", "binary"]);
      expect(requestedModules).toEqual(["/core/rfb.js"]);
      dropConnection!();
      await expect(page.getByRole("status")).toContainText("Reconnecting");
      await page.clock.fastForward(61000);
      await expect(
        page.getByText(/This reconnect session has ended/),
      ).toBeVisible();
      await expect(frame).toBeHidden();
      await expect(input).toBeHidden();
      await expect(selectFirst).toBeHidden();
      await expect(input).toHaveValue("");
    } finally {
      await gateway?.close();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        viewer.close((error) => (error ? reject(error) : resolve())),
      );
      await new Promise<void>((resolve, reject) =>
        stream.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
);

test(
  "a passive reconnect GET does not consume a link when scripts are disabled",
  { tag: "@desktop-only" },
  async ({ browser, baseURL, isMobile }) => {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      ...(baseURL === undefined ? {} : { baseURL }),
      viewport: isMobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 1000 },
    });
    const page = await context.newPage();
    const methods: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === openPath)
        methods.push(request.method());
    });
    try {
      await page.goto(openPath);
      await expect(page.getByRole("status")).toHaveText(
        "Opening your secure browser…",
      );
      expect(methods).toEqual(["GET"]);
    } finally {
      await context.close();
    }
  },
);

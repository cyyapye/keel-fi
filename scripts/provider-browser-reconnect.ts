import {
  execFile,
  spawn,
  spawnSync,
  type ChildProcess,
} from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import {
  createConnection,
  createServer,
  type Server,
  type Socket,
} from "node:net";
import path from "node:path";
import { createRequire } from "node:module";
import { z } from "zod";

import {
  MacAgentAuthorizationSchema,
  ProviderBrowserSessionLeaseSchema,
  ProviderBrowserSessionSchema,
  type MacAgentAuthorization,
  type MacAgentTarget,
  type ProviderBrowserSession,
  type ProviderBrowserSessionErrorCode,
  type ProviderBrowserSessionLease,
} from "../packages/domain/src/index";
import { macAgentApi } from "./mac-agent-auth";
import {
  loadReconnectAccess,
  startReconnectAccessGateway,
  MAX_GATEWAY_REQUESTS,
  MAX_VIEWER_ATTEMPTS,
  VIEWER_RECOVERY_MS,
  type ReconnectAccessGateway,
} from "./provider-reconnect-access";
import {
  startReconnectTunnel,
  supportsReconnectTunnel,
} from "./provider-reconnect-tunnel";

const DISPLAY_CANDIDATES = Array.from(
  { length: 40 },
  (_, index) => 120 + index,
);
const SESSION_POLL_INTERVAL_MS = 5_000;
const PROCESS_STOP_TIMEOUT_MS = 5_000;
const START_TIMEOUT_MS = 30_000;
const PUBLIC_TUNNEL_REQUEST_TIMEOUT_MS = 3_000;
const PUBLIC_TUNNEL_RETRY_INTERVAL_MS = 250;
const REMOTE_BROWSER_READY_MARKER =
  '<meta name="keel-provider-browser" content="ready">';

type ReconnectLease = NonNullable<ProviderBrowserSessionLease["session"]>;

type ViewerProxy = {
  close: () => Promise<void>;
  connected: () => boolean;
  failed: () => boolean;
  port: number;
};

type ViewerProxyNetwork = {
  createConnection: (options: { host: string; port: number }) => Socket;
  createServer: (listener: (socket: Socket) => void) => Server;
};

export type ProviderBrowserRuntimeOptions = {
  appDirectory: string;
  authorization: MacAgentAuthorization;
  chromePath: string;
  isProviderReady: (endpointUrl: string) => Promise<boolean>;
  label: string;
  lease: ReconnectLease;
  profileDirectory: string;
  startUrl: string;
} & (
  | { provider: "angellist"; verifySavedSession?: never }
  | {
      provider: "tokenfolio" | "sydecar";
      verifySavedSession: () => Promise<void>;
    }
);

type ProviderBrowserRuntimeStage =
  | "private_storage"
  | "private_display"
  | "private_vnc"
  | "browser_stream"
  | "secure_tunnel"
  | "public_tunnel"
  | "provider_browser"
  | "session_ready"
  | "provider_sign_in"
  | "session_verification";

export class ProviderBrowserRuntimeError extends Error {
  public constructor(
    public readonly code: ProviderBrowserSessionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ProviderBrowserRuntimeError";
  }
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function requiredExecutable(name: string): string {
  const result = spawnSync("/usr/bin/env", ["which", name], {
    encoding: "utf8",
  });
  const executable = result.stdout.trim();
  if (result.status !== 0 || !path.isAbsolute(executable)) {
    throw new ProviderBrowserRuntimeError(
      "browser_unavailable",
      `${name} is required for managed provider reconnects.`,
    );
  }
  return executable;
}

async function noVncRoot(): Promise<string> {
  const configured = process.env.KEEL_NOVNC_WEB_ROOT?.trim();
  const candidates = [
    ...(configured === undefined || configured.length === 0
      ? []
      : [configured]),
    "/usr/share/novnc",
    "/usr/share/noVNC",
  ];
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate)) {
      continue;
    }
    const valid = await stat(path.join(candidate, "core", "rfb.js"))
      .then((metadata) => metadata.isFile())
      .catch(() => false);
    if (valid) {
      return candidate;
    }
  }
  throw new ProviderBrowserRuntimeError(
    "browser_unavailable",
    "noVNC is required for managed provider reconnects.",
  );
}

async function availableDisplay(): Promise<number> {
  for (const display of DISPLAY_CANDIDATES) {
    const socket = `/tmp/.X11-unix/X${display.toString()}`;
    const used = await access(socket)
      .then(() => true)
      .catch(() => false);
    if (!used) {
      return display;
    }
  }
  throw new ProviderBrowserRuntimeError(
    "browser_unavailable",
    "No private display is available for provider reconnects.",
  );
}

async function availableLoopbackPorts(): Promise<
  readonly [number, number, number]
> {
  const servers = [createServer(), createServer(), createServer()];
  try {
    const ports: number[] = [];
    for (const server of servers) {
      server.unref();
      const port = await new Promise<number>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          if (address === null || typeof address === "string") {
            reject(new Error("Loopback port is unavailable."));
            return;
          }
          resolve(address.port);
        });
      });
      ports.push(port);
    }
    return [ports[0]!, ports[1]!, ports[2]!];
  } finally {
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => {
            if (!server.listening) {
              resolve();
              return;
            }
            server.close(() => resolve());
          }),
      ),
    );
  }
}

async function waitForFile(file: string, process: ChildProcess): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (process.exitCode !== null) {
      throw new Error("Private display stopped during startup.");
    }
    const exists = await access(file)
      .then(() => true)
      .catch(() => false);
    if (exists) {
      return;
    }
    await sleep(100);
  }
  throw new Error("Private display did not start.");
}

async function waitForPort(port: number, process: ChildProcess): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (process.exitCode !== null) {
      throw new Error("Remote browser service stopped during startup.");
    }
    const connected = await new Promise<boolean>((resolve) => {
      const socket = createConnection({ host: "127.0.0.1", port });
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("error", () => resolve(false));
    });
    if (connected) {
      return;
    }
    await sleep(100);
  }
  throw new Error("Remote browser service did not start.");
}

async function startViewerProxy(
  vncPort: number,
  currentAttachment: ReconnectAccessGateway["attachment"],
  network: ViewerProxyNetwork = {
    createConnection: (options) => createConnection(options),
    createServer: (listener) => createServer(listener),
  },
): Promise<ViewerProxy> {
  let connected:
    { attachment: symbol; viewer: Socket; vnc: Socket } | undefined;
  let failed = false;
  const sockets = new Set<Socket>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };
  const server: Server = network.createServer((viewer) => {
    const attachment = currentAttachment();
    if (!attachment) {
      viewer.destroy();
      return;
    }
    const vnc = network.createConnection({
      host: "127.0.0.1",
      port: vncPort,
    });
    track(viewer);
    track(vnc);
    vnc.once("connect", () => {
      if (
        attachment === currentAttachment() &&
        !viewer.destroyed &&
        !vnc.destroyed
      )
        connected = { attachment, viewer, vnc };
    });
    const detach = () => {
      if (connected?.vnc === vnc) connected = undefined;
    };
    viewer.once("close", detach);
    vnc.once("close", detach);
    viewer.once("error", () => vnc.destroy());
    vnc.once("error", () => viewer.destroy());
    viewer.pipe(vnc);
    vnc.pipe(viewer);
  });
  server.unref();
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });
  server.on("error", () => {
    failed = true;
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("Private browser viewer proxy did not start.");
  }
  return {
    close: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      if (!server.listening) {
        return;
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
    connected: () =>
      !!connected &&
      connected.attachment === currentAttachment() &&
      !connected.viewer.destroyed &&
      !connected.vnc.destroyed,
    failed: () => failed,
    port: address.port,
  };
}

async function waitForDevTools(
  port: number,
  process: ChildProcess,
): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (process.exitCode !== null) {
      throw new Error("Provider Chrome stopped during startup.");
    }
    const ready = await fetch(
      `http://127.0.0.1:${port.toString()}/json/version`,
    )
      .then((response) => response.ok)
      .catch(() => false);
    if (ready) {
      return;
    }
    await sleep(100);
  }
  throw new Error("Provider Chrome did not start.");
}

function childExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode != null;
}

function waitForChildExit(child: ChildProcess): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (exited: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      child.off("exit", onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(
      () => finish(childExited(child)),
      PROCESS_STOP_TIMEOUT_MS,
    );
    child.once("exit", onExit);
    if (childExited(child)) {
      finish(true);
    }
  });
}

async function stopChild(child: ChildProcess | null): Promise<void> {
  if (child === null || childExited(child)) {
    return;
  }
  const terminated = waitForChildExit(child);
  child.kill("SIGTERM");
  if (!(await terminated) && !childExited(child)) {
    const killed = waitForChildExit(child);
    child.kill("SIGKILL");
    await killed;
  }
}

async function closeChromeGracefully(
  child: ChildProcess,
  endpointUrl: string,
): Promise<void> {
  const unavailable = () =>
    new ProviderBrowserRuntimeError(
      "browser_unavailable",
      "The provider browser could not finish saving its session.",
    );
  const controller = new AbortController();
  const deadline = performance.now() + PROCESS_STOP_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), PROCESS_STOP_TIMEOUT_MS);
  let socket: WebSocket | undefined;
  try {
    const endpoint = new URL(endpointUrl);
    if (
      childExited(child) ||
      endpoint.protocol !== "http:" ||
      endpoint.hostname !== "127.0.0.1" ||
      !endpoint.port ||
      endpoint.pathname !== "/" ||
      endpoint.search ||
      endpoint.hash ||
      endpoint.username ||
      endpoint.password
    )
      throw unavailable();
    const response = await fetch(new URL("/json/version", endpoint), {
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok || !response.body) throw unavailable();
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text = "";
    let bytes = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        if (!(chunk.value instanceof Uint8Array)) {
          throw unavailable();
        }
        const value = chunk.value;
        bytes += value.byteLength;
        if (bytes > 4096) throw unavailable();
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } finally {
      void reader.cancel().catch(() => undefined);
    }
    const version = z
      .object({ webSocketDebuggerUrl: z.url().max(2048) })
      .parse(JSON.parse(text));
    const browserEndpoint = new URL(version.webSocketDebuggerUrl);
    if (
      browserEndpoint.protocol !== "ws:" ||
      browserEndpoint.hostname !== endpoint.hostname ||
      browserEndpoint.port !== endpoint.port ||
      !/^\/devtools\/browser\/[A-Za-z0-9-]+$/u.test(browserEndpoint.pathname) ||
      browserEndpoint.search ||
      browserEndpoint.hash ||
      browserEndpoint.username ||
      browserEndpoint.password
    )
      throw unavailable();
    if (
      controller.signal.aborted ||
      performance.now() >= deadline ||
      childExited(child)
    )
      throw unavailable();
    const connection = new WebSocket(browserEndpoint);
    socket = connection;
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        connection.removeEventListener("open", opened);
        connection.removeEventListener("error", failed);
        connection.removeEventListener("close", failed);
        controller.signal.removeEventListener("abort", failed);
        if (error) reject(error);
        else resolve();
      };
      const opened = () => finish();
      const failed = () => finish(unavailable());
      connection.addEventListener("open", opened, { once: true });
      connection.addEventListener("error", failed, { once: true });
      connection.addEventListener("close", failed, { once: true });
      controller.signal.addEventListener("abort", failed, { once: true });
      if (controller.signal.aborted) failed();
    });
    if (performance.now() >= deadline || childExited(child))
      throw unavailable();
    const exited = waitForChildExit(child);
    // Browser.close lets Chrome flush its profile. A signal/timeout is cleanup,
    // not proof that a sign-in was saved, so it must never lead to success.
    connection.send(JSON.stringify({ id: 1, method: "Browser.close" }));
    clearTimeout(timer);
    if (!(await exited) || child.exitCode !== 0 || child.signalCode !== null)
      throw unavailable();
  } catch {
    throw unavailable();
  } finally {
    clearTimeout(timer);
    controller.abort();
    socket?.close();
  }
}

async function pollActiveBrowserSession(options: {
  expiresAt: string;
  isAlive: () => boolean;
  readStatus: () => Promise<ProviderBrowserSession["status"]>;
  onOpened: () => Promise<boolean>;
  complete: () => Promise<"connected" | "terminated">;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}): Promise<"connected" | "terminated"> {
  const now = options.now ?? Date.now;
  const wait = options.sleep ?? sleep;
  const deadline = new Date(options.expiresAt).getTime();
  while (now() < deadline) {
    if (!options.isAlive()) {
      throw new ProviderBrowserRuntimeError(
        "browser_unavailable",
        "The private provider browser stopped unexpectedly.",
      );
    }
    const status = await options.readStatus();
    if (
      now() >= deadline ||
      ["cancelled", "expired", "failed", "connected"].includes(status)
    ) {
      return "terminated";
    }
    if (status === "opened" && (await options.onOpened())) {
      if (now() >= deadline || !options.isAlive()) return "terminated";
      return options.complete();
    }
    await wait(
      Math.max(0, Math.min(SESSION_POLL_INTERVAL_MS, deadline - now())),
    );
  }
  return "terminated";
}

async function completeBrowserSession(
  options: ProviderBrowserRuntimeOptions,
  closeBrowser: () => Promise<void>,
  complete: () => Promise<ProviderBrowserSession["status"]> = async () =>
    (
      await sessionApi(
        options.authorization,
        options.provider,
        options.lease.id,
        "complete",
        { leaseToken: options.lease.leaseToken },
      )
    ).status,
): Promise<"connected" | "terminated"> {
  if (options.verifySavedSession !== undefined) {
    await closeBrowser();
    await options.verifySavedSession();
  }
  // The server still owns cancellation, expiry and the scoped lease. A stale
  // completion must not rotate credentials or queue an update locally.
  return (await complete()) === "connected" ? "connected" : "terminated";
}

function x11VncArguments(
  display: number,
  xauthority: string,
  passwordFile: string,
  port: number,
): string[] {
  return [
    "-display",
    `:${display.toString()}`,
    "-auth",
    xauthority,
    "-rfbport",
    port.toString(),
    "-localhost",
    "-forever",
    "-shared",
    "-passwdfile",
    passwordFile,
    "-noxrecord",
    "-noxfixes",
    "-noxdamage",
  ];
}

function remoteChromeArguments(
  profileDirectory: string,
  debuggingPort: number,
  startUrl: string,
): string[] {
  return [
    `--user-data-dir=${profileDirectory}`,
    "--disable-background-mode",
    "--disable-dev-shm-usage",
    "--no-first-run",
    "--no-default-browser-check",
    "--new-window",
    "--window-size=1440,1000",
    "--remote-debugging-address=127.0.0.1",
    `--remote-debugging-port=${debuggingPort.toString()}`,
    startUrl,
  ];
}

function remoteBrowserHtml(
  label: string,
  password: string,
  accessToken: string,
  scriptNonce: string,
  expiresAt?: string,
): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">
    <meta name="referrer" content="no-referrer">
    ${REMOTE_BROWSER_READY_MARKER}
    <title>Reconnect ${label}</title>
    <style>
      html, body { width: 100%; height: 100%; margin: 0; overflow: hidden; background: #f7f4ee; }
      body { display: flex; flex-direction: column; font: 16px system-ui, sans-serif; color: #262139; }
      #screen { flex: 1; min-height: 0; }
      #keyboard-tools { position: relative; display: flex; align-items: center; gap: 8px; padding: 4px 8px; border-bottom: 1px solid #d3cfc8; }
      #keyboard-toggle, #paste-field { box-sizing: border-box; min-height: 44px; padding: 0 12px; border: 1px solid #706b78; border-radius: 6px; background: white; color: inherit; font: inherit; }
      #keyboard-toggle { flex: none; }
      #paste-field { flex: 1; min-width: 0; max-width: 16rem; }
      #paste-field::placeholder { color: #514c59; opacity: 1; }
      #paste-field:disabled { background: #efede8; border-color: #c4bfc6; opacity: 1; }
      #keyboard-toggle:focus-visible, #keyboard-tools:has(#keyboard-input:focus) #keyboard-toggle, #paste-field:focus { outline: 2px solid #54446d; outline-offset: 1px; }
      #keyboard-input { position: absolute; top: 6px; left: 8px; width: 1px; height: 1px; opacity: 0; pointer-events: none; font-size: 16px; }
      #status { position: fixed; inset: 0; display: grid; place-items: center; padding: 20px; text-align: center; background: #f7f4ee; color: #262139; font: 600 16px system-ui, sans-serif; }
      [hidden] { display: none !important; }
    </style>
  </head>
  <body>
    <div id="keyboard-tools" hidden>
      <button type="button" id="keyboard-toggle" aria-controls="keyboard-input" aria-expanded="false">Show keyboard</button>
      <input id="keyboard-input" type="password" inputmode="text" enterkeyhint="enter" aria-label="Type into the selected remote field" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" tabindex="-1" hidden>
      <input id="paste-field" type="password" inputmode="none" aria-label="Tap a remote field first to enable paste" placeholder="Tap a field first" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" disabled>
    </div>
    <div id="screen"></div>
    <div id="status" role="status">Opening ${label}…</div>
    <script type="module" nonce="${scriptNonce}">
      import RFB from "./core/rfb.js";
      const screen = document.querySelector("#screen");
      const status = document.querySelector("#status");
      const mobile = navigator.maxTouchPoints > 0 || matchMedia("(any-pointer: coarse)").matches;
      let rfb;
      const keys = [];
      const leaseDeadline = ${expiresAt ? Date.parse(expiresAt) : "Infinity"};
      let wasConnected = false;
      let resumeUntil = 0;
      let retryTimer;
      let expiryTimer;
      let attempts = 0;
      let connecting = false;
      let ended = false;
      const tools = document.querySelector("#keyboard-tools");
      const toggle = document.querySelector("#keyboard-toggle");
      const input = document.querySelector("#keyboard-input");
      const pasteField = document.querySelector("#paste-field");
      function selectPasteTarget(selected) {
        pasteField.disabled = !selected;
        pasteField.placeholder = selected ? "Hold to paste" : "Tap a field first";
        pasteField.setAttribute("aria-label", selected ? "Hold to paste into the selected remote field" : "Tap a remote field first to enable paste");
      }
      function fitKeyboardViewport() {
        document.body.style.height = !input.hidden && window.visualViewport
          ? window.visualViewport.height + "px" : "";
      }
      window.visualViewport?.addEventListener("resize", fitKeyboardViewport);
      // One disposable space lets phone IMEs delete backwards even after a
      // committed edit has been sent and cleared from the local field.
      const pad = " ";
      const special = { Backspace: 0xff08, Tab: 0xff09, Enter: 0xff0d, Delete: 0xffff };
      function sendEditKey(key) {
        if (key === "Tab" || key === "Enter") selectPasteTarget(false);
        rfb.sendKey(special[key], key);
      }
      function closeKeyboard() {
        input.hidden = true;
        input.value = "";
        pasteField.value = "";
        toggle.textContent = "Show keyboard";
        toggle.setAttribute("aria-expanded", "false");
        fitKeyboardViewport();
      }
      toggle.addEventListener("click", () => {
        if (!input.hidden) {
          closeKeyboard();
          toggle.focus();
          return;
        }
        input.hidden = false;
        input.value = pad;
        toggle.textContent = "Hide keyboard";
        toggle.setAttribute("aria-expanded", "true");
        input.focus({ preventScroll: true });
        input.setSelectionRange(1, 1);
        fitKeyboardViewport();
      });
      // Safari can blur the input before the toggle's click. Only an explicit
      // toggle or a tap back into the desktop changes its expanded state.
      input.addEventListener("blur", () => { input.value = ""; });
      // A swipe or pinch can leave the remote browser's old field focused.
      // Arm paste only after one short, stationary tap on the remote canvas.
      let tap = null;
      function withinTap(event) {
        return tap && event.pointerId === tap.id && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) <= 10;
      }
      screen.addEventListener("pointerdown", event => {
        closeKeyboard();
        selectPasteTarget(false);
        tap = event.isTrusted && event.isPrimary && event.button === 0 && event.target instanceof HTMLCanvasElement
          ? { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp } : null;
      }, true);
      screen.addEventListener("pointermove", event => { if (!withinTap(event)) tap = null; }, true);
      screen.addEventListener("pointercancel", () => { tap = null; }, true);
      screen.addEventListener("contextmenu", () => { tap = null; selectPasteTarget(false); }, true);
      screen.addEventListener("pointerup", event => {
        if (event.isTrusted && withinTap(event) && event.timeStamp - tap.time < 1000 && event.target instanceof HTMLCanvasElement) selectPasteTarget(true);
        tap = null;
      }, true);
      function clearInputs() {
        tap = null;
        closeKeyboard();
        selectPasteTarget(false);
      }
      window.addEventListener("pagehide", endSession);
      input.addEventListener("keydown", event => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape" || (event.key === "Tab" && event.shiftKey)) {
          event.preventDefault();
          closeKeyboard();
          toggle.focus();
        } else if (Object.hasOwn(special, event.key)) {
          event.preventDefault();
          sendEditKey(event.key);
        }
      });
      const editKeys = {
        deleteContentBackward: "Backspace", deleteContentForward: "Delete",
        insertParagraph: "Enter", insertLineBreak: "Enter",
      };
      input.addEventListener("beforeinput", event => {
        if (!event.cancelable || event.isComposing || !Object.hasOwn(editKeys, event.inputType)) return;
        event.preventDefault();
        const key = editKeys[event.inputType];
        sendEditKey(key);
      });
      function flushInput(event) {
        if (input.hidden) return;
        const value = input.value;
        input.value = pad;
        input.setSelectionRange(1, 1);
        if (event && Object.hasOwn(editKeys, event.inputType)) {
          const key = editKeys[event.inputType];
          sendEditKey(key);
          return;
        }
        const text = event?.data ?? (value.startsWith(pad) ? value.slice(1) : value);
        sendText(text);
      }
      function sendText(text) {
        for (const character of text) {
          const point = character.codePointAt(0);
          if (point >= 32) rfb.sendKey(point <= 255 ? point : 0x01000000 + point);
        }
      }
      // Only a paste into this focused control can forward clipboard text.
      pasteField.addEventListener("focus", closeKeyboard);
      pasteField.addEventListener("blur", () => { pasteField.value = ""; });
      function pasteIntoTarget(text) {
        if (tools.hidden || pasteField.disabled || document.activeElement !== pasteField || !text) return;
        sendText(text);
        selectPasteTarget(false);
      }
      pasteField.addEventListener("paste", event => {
        const text = event.clipboardData?.getData("text/plain");
        if (!text) return;
        event.preventDefault();
        pasteIntoTarget(text);
      });
      pasteField.addEventListener("input", event => {
        // Some browsers deliver the native paste as an edit instead.
        const text = pasteField.value;
        pasteField.value = "";
        if (event.inputType === "insertFromPaste") pasteIntoTarget(text);
      });
      input.addEventListener("input", event => { if (!event.isComposing) flushInput(event); });
      input.addEventListener("compositionend", () => setTimeout(flushInput, 0));
      function endSession() {
        if (ended) return;
        ended = true;
        keys.length = 0;
        clearTimeout(retryTimer);
        clearTimeout(expiryTimer);
        clearInputs();
        tools.hidden = true;
        screen.hidden = true;
        status.textContent = "This reconnect session has ended. You can close this window.";
        status.hidden = false;
        rfb?.disconnect();
      }
      function pause() {
        clearTimeout(retryTimer);
        retryTimer = undefined;
        clearInputs();
      }
      function scheduleResume() {
        if (ended || connecting || !resumeUntil) return;
        if (Date.now() >= resumeUntil || attempts >= ${MAX_VIEWER_ATTEMPTS} || !keys.length) return endSession();
        if (document.hidden || !navigator.onLine || retryTimer !== undefined) return;
        retryTimer = setTimeout(connect, Math.min(500 * 2 ** attempts, 10000));
      }
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) pause();
        else scheduleResume();
      });
      window.addEventListener("offline", pause);
      window.addEventListener("online", scheduleResume);
      function disconnected() {
        if (ended) return;
        connecting = false;
        rfb = undefined;
        clearInputs();
        tools.hidden = true;
        screen.hidden = true;
        if (!wasConnected || !keys.length) return endSession();
        if (!resumeUntil) {
          resumeUntil = Math.min(leaseDeadline, Date.now() + ${VIEWER_RECOVERY_MS});
          expiryTimer = setTimeout(endSession, Math.max(0, resumeUntil - Date.now()));
        }
        status.textContent = "Reconnecting to ${label}… Keep this tab open. If you finished signing in, return to Keel.";
        status.hidden = false;
        scheduleResume();
      }
      // Prepare once in this page's memory. Spend one preimage per upgrade,
      // including attempts where the upgrade response is lost.
      async function prepareKeys() {
        let bytes = crypto.getRandomValues(new Uint8Array(32));
        for (let i = 0; i < ${MAX_GATEWAY_REQUESTS} && !ended; i++) {
          if (i) bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
          if (!ended) keys.push(Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join(""));
        }
      }
      async function connect() {
        retryTimer = undefined;
        if (ended || connecting) return;
        if (resumeUntil && Date.now() >= resumeUntil) return endSession();
        if (resumeUntil && (document.hidden || !navigator.onLine)) return;
        connecting = true;
        try {
          const protocols = ["binary"];
          if (mobile) {
            if (!resumeUntil) await prepareKeys();
            if (ended || !keys.length) return endSession();
            if (resumeUntil) attempts++;
            protocols.push("keel-v1." + (resumeUntil ? "resume." : "bind.") + keys.pop());
          }
          screen.hidden = false;
          const viewer = new RFB(screen, "wss://" + location.host + "/${accessToken}/websockify", {
            wsProtocols: protocols, credentials: { password: ${JSON.stringify(password)} }
          });
          rfb = viewer;
          viewer.scaleViewport = true;
          viewer.resizeSession = true;
          viewer.viewOnly = false;
          viewer.addEventListener("connect", () => {
            if (ended || viewer !== rfb) return;
            if (resumeUntil && Date.now() >= resumeUntil) return endSession();
            connecting = false;
            wasConnected = true;
            clearTimeout(expiryTimer);
            resumeUntil = 0;
            attempts = 0;
            status.hidden = true;
            tools.hidden = !mobile;
          });
          viewer.addEventListener("credentialsrequired", () => {
            viewer.sendCredentials({ password: ${JSON.stringify(password)} });
          });
          viewer.addEventListener("disconnect", () => {
            if (viewer === rfb) disconnected();
          }, { once: true });
        } catch {
          endSession();
        }
      }
      void connect();
    </script>
  </body>
</html>
`;
}

async function prepareWebRoot(
  temporaryDirectory: string,
  noVncDirectory: string,
  label: string,
  password: string,
  expiresAt?: string,
): Promise<{ accessToken: string; webRoot: string; scriptNonce: string }> {
  const webRoot = path.join(temporaryDirectory, "web");
  await mkdir(webRoot, { mode: 0o700 });
  await mkdir(path.join(webRoot, "core"), { mode: 0o700 });
  await writeFile(
    path.join(webRoot, "core", "rfb.js"),
    await bundleRemoteBrowserModule(noVncDirectory),
    { mode: 0o600 },
  );
  await writeFile(
    path.join(webRoot, "index.html"),
    "<!doctype html><meta name=robots content=noindex><title>Not found</title>",
    { mode: 0o600 },
  );
  const accessToken = randomBytes(32).toString("base64url");
  const scriptNonce = randomBytes(32).toString("base64url");
  await writeFile(
    path.join(webRoot, `${accessToken}.html`),
    remoteBrowserHtml(label, password, accessToken, scriptNonce, expiresAt),
    { mode: 0o600 },
  );
  return { accessToken, webRoot, scriptNonce };
}

async function bundleRemoteBrowserModule(directory: string): Promise<string> {
  // noVNC's module graph otherwise fans out through the Tunnel into more
  // concurrent connections than the deliberately small admission gateway owns.
  // Package the installed SDK locally; keep every gateway limit unchanged.
  return new Promise((resolve, reject) => {
    execFile(
      createRequire(import.meta.url).resolve("esbuild/bin/esbuild"),
      [
        path.join(directory, "core", "rfb.js"),
        "--bundle",
        "--platform=browser",
        "--format=esm",
        "--target=es2022",
        "--legal-comments=inline",
        "--log-level=silent",
      ],
      { encoding: "utf8", timeout: 5_000, maxBuffer: 2_097_152 },
      (error, output) => {
        if (error || output.length === 0)
          reject(new Error("Private browser viewer could not be packaged."));
        else resolve(output);
      },
    );
  });
}

async function publicTunnelResponds(
  liveUrl: URL,
  probe: { clientId: string; clientSecret: string; nonce: string },
  request: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const response = await request(liveUrl, {
      headers: {
        Accept: "text/plain",
        "CF-Access-Client-Id": probe.clientId,
        "CF-Access-Client-Secret": probe.clientSecret,
      },
      redirect: "manual",
      signal: AbortSignal.timeout(PUBLIC_TUNNEL_REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return false;
    }
    return (await response.text()) === probe.nonce;
  } catch {
    return false;
  }
}

async function waitForPublicTunnel(
  liveUrl: URL,
  child: ChildProcess,
  probe: { clientId: string; clientSecret: string; nonce: string },
): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error("Secure browser tunnel stopped during startup.");
    }
    if (await publicTunnelResponds(liveUrl, probe)) {
      return;
    }
    await sleep(PUBLIC_TUNNEL_RETRY_INTERVAL_MS);
  }
  throw new Error("Secure browser tunnel was not reachable.");
}

function browserSessionPath(provider: MacAgentTarget, suffix: string): string {
  return `/api/automation/provider-browser/${provider}/mac-agent${suffix}`;
}

export async function leaseProviderBrowserSession(
  authorization: MacAgentAuthorization,
  provider: MacAgentTarget,
): Promise<ProviderBrowserSessionLease> {
  const response = await macAgentApi(
    authorization,
    browserSessionPath(provider, "/lease"),
    { method: "POST" },
  );
  if (response.status !== 200) {
    throw new ProviderBrowserRuntimeError(
      "agent_unavailable",
      "Keel could not check for provider reconnect work.",
    );
  }
  return ProviderBrowserSessionLeaseSchema.parse(response.body);
}

export async function rotateProviderAgentAuthorization(
  authorization: MacAgentAuthorization,
  provider: MacAgentTarget,
): Promise<MacAgentAuthorization> {
  const response = await macAgentApi(
    authorization,
    browserSessionPath(provider, "/rotate"),
    { method: "POST" },
  );
  if (response.status !== 200) {
    throw new ProviderBrowserRuntimeError(
      "agent_unavailable",
      "Keel could not rotate provider-agent access.",
    );
  }
  const replacement = MacAgentAuthorizationSchema.parse(response.body);
  if (replacement.target !== provider) {
    throw new ProviderBrowserRuntimeError(
      "agent_unavailable",
      "Keel returned the wrong provider-agent scope.",
    );
  }
  return replacement;
}

export async function validateProviderBrowserRuntime(): Promise<void> {
  if (process.platform !== "linux") {
    throw new ProviderBrowserRuntimeError(
      "browser_unavailable",
      "Managed provider reconnects require the Linux worker.",
    );
  }
  requiredExecutable("Xvfb");
  requiredExecutable("x11vnc");
  requiredExecutable("xauth");
  requiredExecutable("websockify");
  if (!supportsReconnectTunnel(requiredExecutable("cloudflared"))) {
    throw new ProviderBrowserRuntimeError(
      "browser_unavailable",
      "Install cloudflared 2026.12.2 or newer with support for --protocol quic, --post-quantum and --token-file.",
    );
  }
  await noVncRoot();
}

async function sessionApi(
  authorization: MacAgentAuthorization,
  provider: MacAgentTarget,
  sessionId: string,
  action: "status" | "ready" | "complete" | "fail",
  body?: unknown,
): Promise<ProviderBrowserSession> {
  const response = await macAgentApi(
    authorization,
    browserSessionPath(provider, `/sessions/${sessionId}/${action}`),
    {
      method: "POST",
      ...(body === undefined
        ? {}
        : {
            body: JSON.stringify(body),
            headers: { "Content-Type": "application/json" },
          }),
    },
  );
  if (response.status !== 200) {
    throw new ProviderBrowserRuntimeError(
      "agent_unavailable",
      "The provider reconnect session is no longer available.",
    );
  }
  return ProviderBrowserSessionSchema.parse(response.body);
}

async function reportFailure(
  options: ProviderBrowserRuntimeOptions,
  errorCode: ProviderBrowserSessionErrorCode,
): Promise<void> {
  await sessionApi(
    options.authorization,
    options.provider,
    options.lease.id,
    "fail",
    { leaseToken: options.lease.leaseToken, errorCode },
  ).catch(() => undefined);
}

export async function runProviderBrowserSession(
  options: ProviderBrowserRuntimeOptions,
): Promise<"connected" | "terminated"> {
  if (process.platform !== "linux") {
    await reportFailure(options, "browser_unavailable");
    return "terminated";
  }

  let temporaryDirectory: string | null = null;
  let xvfb: ChildProcess | null = null;
  let x11vnc: ChildProcess | null = null;
  let viewerProxy: ViewerProxy | null = null;
  let websockify: ChildProcess | null = null;
  let cloudflared: ChildProcess | null = null;
  let chrome: ChildProcess | null = null;
  let gateway: ReconnectAccessGateway | null = null;
  let stage: ProviderBrowserRuntimeStage = "private_storage";
  try {
    const access = await loadReconnectAccess(
      options.authorization.apiOrigin,
      options.provider,
    );
    await mkdir(options.appDirectory, { mode: 0o700, recursive: true });
    await chmod(options.appDirectory, 0o700);
    temporaryDirectory = await mkdtemp(
      path.join(options.appDirectory, ".reconnect-"),
    );
    await chmod(temporaryDirectory, 0o700);
    const [
      xvfbPath,
      x11vncPath,
      xauthPath,
      websockifyPath,
      cloudflaredPath,
      noVncDirectory,
      display,
      loopbackPorts,
    ] = await Promise.all([
      Promise.resolve(requiredExecutable("Xvfb")),
      Promise.resolve(requiredExecutable("x11vnc")),
      Promise.resolve(requiredExecutable("xauth")),
      Promise.resolve(requiredExecutable("websockify")),
      Promise.resolve(requiredExecutable("cloudflared")),
      noVncRoot(),
      availableDisplay(),
      availableLoopbackPorts(),
    ]);
    const [vncPort, webPort, debuggingPort] = loopbackPorts;
    const xauthority = path.join(temporaryDirectory, "Xauthority");
    const passwordFile = path.join(temporaryDirectory, "vnc-password");
    const vncPassword = randomBytes(18).toString("base64url");
    const xCookie = randomBytes(16).toString("hex");
    await writeFile(passwordFile, `${vncPassword}\n`, { mode: 0o600 });
    const xauth = spawnSync(xauthPath, [
      "-f",
      xauthority,
      "add",
      `:${display.toString()}`,
      ".",
      xCookie,
    ]);
    if (xauth.status !== 0) {
      throw new Error("Private browser display could not be secured.");
    }
    await chmod(xauthority, 0o600);

    stage = "private_display";
    xvfb = spawn(
      xvfbPath,
      [
        `:${display.toString()}`,
        "-screen",
        "0",
        "1440x1000x24",
        "-nolisten",
        "tcp",
        "-auth",
        xauthority,
      ],
      { stdio: "ignore" },
    );
    await waitForFile(`/tmp/.X11-unix/X${display.toString()}`, xvfb);

    stage = "private_vnc";
    x11vnc = spawn(
      x11vncPath,
      x11VncArguments(display, xauthority, passwordFile, vncPort),
      { stdio: "ignore" },
    );
    await waitForPort(vncPort, x11vnc);
    viewerProxy = await startViewerProxy(vncPort, () => gateway?.attachment());

    stage = "browser_stream";
    const web = await prepareWebRoot(
      temporaryDirectory,
      noVncDirectory,
      options.label,
      vncPassword,
      options.lease.expiresAt,
    );
    websockify = spawn(
      websockifyPath,
      [
        "--web",
        web.webRoot,
        `127.0.0.1:${webPort.toString()}`,
        `127.0.0.1:${viewerProxy.port.toString()}`,
      ],
      { stdio: "ignore" },
    );
    await waitForPort(webPort, websockify);

    stage = "secure_tunnel";
    const nonce = randomBytes(32).toString("base64url");
    gateway = await startReconnectAccessGateway({
      config: access.config,
      probeClientId: access.probe.clientId,
      probeNonce: nonce,
      viewerSubject: options.lease.viewerSubject,
      expiresAt: options.lease.expiresAt,
      accessToken: web.accessToken,
      scriptNonce: web.scriptNonce,
      backendPort: webPort,
    });
    cloudflared = startReconnectTunnel(
      cloudflaredPath,
      access.config.tunnelTokenFile,
    );
    const liveUrl = new URL(
      `${web.accessToken}.html`,
      access.config.publicOrigin,
    );
    stage = "public_tunnel";
    await waitForPublicTunnel(
      new URL(`/_keel/ready/${nonce}`, access.config.publicOrigin),
      cloudflared,
      { ...access.probe, nonce },
    );

    stage = "provider_browser";
    chrome = spawn(
      options.chromePath,
      remoteChromeArguments(
        options.profileDirectory,
        debuggingPort,
        options.startUrl,
      ),
      {
        env: {
          ...process.env,
          DISPLAY: `:${display.toString()}`,
          XAUTHORITY: xauthority,
        },
        stdio: "ignore",
      },
    );
    await waitForDevTools(debuggingPort, chrome);

    stage = "session_ready";
    await sessionApi(
      options.authorization,
      options.provider,
      options.lease.id,
      "ready",
      { leaseToken: options.lease.leaseToken, liveUrl: liveUrl.toString() },
    );

    let entryPageRemoved = false;
    const activeViewer = viewerProxy;
    const activeGateway = gateway;
    return await pollActiveBrowserSession({
      expiresAt: options.lease.expiresAt,
      isAlive: () =>
        [xvfb, x11vnc, websockify, cloudflared, chrome].every(
          (child) => child !== null && child.exitCode === null,
        ) &&
        !activeViewer.failed() &&
        !activeGateway.failed(),
      readStatus: async () =>
        (
          await sessionApi(
            options.authorization,
            options.provider,
            options.lease.id,
            "status",
          )
        ).status,
      onOpened: async () => {
        const attachment = activeGateway.attachment();
        if (!attachment || !activeViewer.connected()) return false;
        stage = "provider_sign_in";
        if (!entryPageRemoved) {
          await unlink(path.join(web.webRoot, `${web.accessToken}.html`)).catch(
            () => undefined,
          );
          entryPageRemoved = true;
        }
        const ready = await options.isProviderReady(
          `http://127.0.0.1:${debuggingPort.toString()}`,
        );
        return (
          ready &&
          attachment === activeGateway.attachment() &&
          activeViewer.connected()
        );
      },
      complete: () => {
        stage = "session_verification";
        return completeBrowserSession(options, () =>
          closeChromeGracefully(
            chrome!,
            `http://127.0.0.1:${debuggingPort.toString()}`,
          ),
        );
      },
    });
  } catch (error) {
    const errorCode =
      error instanceof ProviderBrowserRuntimeError
        ? error.code
        : "browser_unavailable";
    console.error(
      JSON.stringify({
        event: "provider_browser_reconnect_failed",
        provider: options.provider,
        stage,
        code: errorCode,
      }),
    );
    await reportFailure(options, errorCode);
    throw error instanceof ProviderBrowserRuntimeError
      ? error
      : new ProviderBrowserRuntimeError(
          errorCode,
          "Managed provider reconnect could not start.",
        );
  } finally {
    await gateway?.close();
    await stopChild(chrome);
    await stopChild(cloudflared);
    await stopChild(websockify);
    await viewerProxy?.close();
    await stopChild(x11vnc);
    await stopChild(xvfb);
    if (temporaryDirectory !== null) {
      await rm(temporaryDirectory, { force: true, recursive: true });
    }
  }
}

export const __providerBrowserReconnectTest = {
  pollActiveBrowserSession,
  closeChromeGracefully,
  completeBrowserSession,
  publicTunnelResponds,
  prepareWebRoot,
  remoteBrowserHtml,
  remoteChromeArguments,
  startViewerProxy,
  stopChild,
  x11VncArguments,
};

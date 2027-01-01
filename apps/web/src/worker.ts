import { z } from "zod";
import { ownerOperationScopes } from "@keel/domain/app-access";
import { dashboardHeaders } from "./dashboard-security";

function protectAsset(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(dashboardHeaders)) {
    // Browsers enforce multiple policies independently. Keep stricter asset rules.
    if (name === "Content-Security-Policy") headers.append(name, value);
    else headers.set(name, value);
  }
  if (/^text\/html(?:\s*;|$)/iu.test(headers.get("Content-Type") ?? ""))
    headers.set("Cache-Control", "private, no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

type FetchBinding = {
  fetch(request: Request): Promise<Response>;
};

type VersionMetadata = {
  id: string;
  tag: string;
};

export type WebWorkerBindings = {
  API: FetchBinding;
  ASSETS: FetchBinding;
  CF_VERSION_METADATA?: VersionMetadata;
  DEPLOYED_GIT_SHA?: string;
  MAC_AGENT_API_HOST?: string;
  PLAID_WEBHOOK_HOST?: string;
};

function isMacAgentRequest(method: string, pathname: string): boolean {
  if (method !== "POST") {
    return false;
  }
  return (
    /^\/api\/automation\/angellist\/mac-agent\/(?:lease|run)$/u.test(
      pathname,
    ) ||
    /^\/api\/automation\/angellist\/mac-agent\/runs\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/(?:fail|complete)$/iu.test(
      pathname,
    ) ||
    /^\/api\/automation\/provider-browser\/(?:angellist|tokenfolio|sydecar)\/mac-agent\/(?:lease|rotate|sessions\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/(?:status|ready|complete|fail))$/iu.test(
      pathname,
    ) ||
    /^\/api\/automation\/provider-holdings\/sydecar\/mac-agent\/session-renewal\/(?:lease|complete|fail)$/u.test(
      pathname,
    ) ||
    /^\/api\/automation\/provider-holdings\/(?:tokenfolio|sydecar)\/mac-agent\/(?:lease|run)$/u.test(
      pathname,
    ) ||
    /^\/api\/automation\/provider-holdings\/(?:tokenfolio|sydecar)\/mac-agent\/runs\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/(?:fail|complete|document-manifest|documents)$/iu.test(
      pathname,
    )
  );
}
function isAppAccessRequest(method: string, path: string): boolean {
  if (path === "/mcp") return ["GET", "POST", "OPTIONS"].includes(method);
  if (
    [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-authorization-server",
      "/api/v1/openapi.json",
    ].includes(path)
  )
    return method === "GET" || method === "OPTIONS";
  if (path === "/oauth/token" || path === "/oauth/register")
    return method === "POST" || method === "OPTIONS";
  return (
    ownerOperationScopes(method, path) !== null ||
    (method === "OPTIONS" &&
      ["GET", "POST", "PATCH"].some(
        (m) => ownerOperationScopes(m, path) !== null,
      ))
  );
}

export async function handleRequest(
  request: Request,
  bindings: WebWorkerBindings,
): Promise<Response> {
  const { hostname, pathname } = new URL(request.url);

  if (
    bindings.MAC_AGENT_API_HOST !== undefined &&
    hostname === bindings.MAC_AGENT_API_HOST
  ) {
    return isMacAgentRequest(request.method, pathname) ||
      isAppAccessRequest(request.method, pathname)
      ? bindings.API.fetch(request)
      : new Response(null, { status: 404 });
  }

  if (
    bindings.PLAID_WEBHOOK_HOST !== undefined &&
    hostname === bindings.PLAID_WEBHOOK_HOST
  ) {
    if (request.method === "POST" && pathname === "/webhooks/plaid") {
      return bindings.API.fetch(request);
    }
    return new Response(null, { status: 404 });
  }

  if (
    pathname === "/webhooks/plaid" ||
    pathname === "/mcp" ||
    pathname.startsWith("/.well-known/oauth-") ||
    pathname === "/oauth/token" ||
    pathname === "/oauth/register"
  ) {
    return new Response(null, { status: 404 });
  }

  if (
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname === "/health"
  ) {
    const response = await bindings.API.fetch(request);
    if (pathname !== "/health") {
      return response;
    }

    const headers = new Headers(response.headers);
    if (bindings.DEPLOYED_GIT_SHA !== undefined) {
      headers.set("X-Keel-Web-Git-Sha", bindings.DEPLOYED_GIT_SHA);
    }
    if (bindings.CF_VERSION_METADATA !== undefined) {
      headers.set("X-Keel-Web-Version-Id", bindings.CF_VERSION_METADATA.id);
      headers.set("X-Keel-Web-Version-Tag", bindings.CF_VERSION_METADATA.tag);
    }
    return new Response(response.body, {
      headers,
      status: response.status,
      statusText: response.statusText,
    });
  }

  return protectAsset(await bindings.ASSETS.fetch(request));
}

// Only Cloudflare's connection metadata is authoritative. Never trust a
// client-supplied header, including when an edge request lacks TLS metadata.
const hybridConnection = z.object({
  tlsClientKeyExchangeGroup: z.literal("X25519MLKEM768"),
});

export default {
  fetch(request: Request & { cf?: unknown }, bindings: WebWorkerBindings) {
    if (!hybridConnection.safeParse(request.cf).success) {
      return new Response(null, {
        status: 403,
        headers: { "Cache-Control": "no-store" },
      });
    }
    return handleRequest(request, bindings);
  },
};

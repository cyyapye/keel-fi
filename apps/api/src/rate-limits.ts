import type { Context } from "hono";
import { z } from "zod";
import type { AppEnvironment } from "./app";
import type { Env } from "./types";

type C = Context<AppEnvironment>;
const outcome = z.object({ success: z.boolean() });

export function hasRateLimits(env: Env) {
  return [
    env.APP_ACCESS_LIMITER,
    env.MACHINE_LIMITER,
    env.READ_LIMITER,
    env.WRITE_LIMITER,
    env.SENSITIVE_LIMITER,
    env.TOKEN_LIMITER,
  ].every((binding) => typeof binding?.limit === "function");
}

async function admit(
  c: C,
  limiter: RateLimit | undefined,
  bucket: string,
  identity: string,
) {
  // The deployed fetch handler requires all bindings. Local routing and
  // standalone domain callers can supply only the policies they exercise.
  if (!limiter) return null;
  try {
    // Isolate environments and traffic classes even when a namespace is shared.
    const key = `keel:${c.env.ENVIRONMENT}:${bucket}:${identity}`;
    if (outcome.parse(await limiter.limit({ key })).success) return null;
    return c.json(
      {
        code: "rate_limited",
        error: "Too many requests. Try again in a minute.",
      },
      429,
      {
        "Cache-Control": "no-store",
        "Retry-After": "60",
      },
    );
  } catch {
    // Never include a limiter key or provider error in the response or logs.
  }
  return c.json(
    { code: "data_unavailable", error: "Request admission is unavailable." },
    503,
    { "Cache-Control": "no-store" },
  );
}

export function admitSource(
  c: C,
  limiter: RateLimit | undefined,
  bucket: string,
) {
  return admit(
    c,
    limiter,
    bucket,
    c.req.header("CF-Connecting-IP") || "unknown",
  );
}

// An MCP call is authorized again on the internal REST route. Charge the
// original request only. An HTTP header must never confer this exemption.
const internal = new WeakSet<Request>();
export function mcpDispatch(url: string, init: RequestInit) {
  const request = new Request(url, init);
  internal.add(request);
  return request;
}

export function admitMachine(c: C, kind: "agent" | "app") {
  if (internal.has(c.req.raw)) return null;
  return admitSource(c, c.env.MACHINE_LIMITER, kind);
}

export function admitGrant(c: C, grant: string) {
  if (internal.has(c.req.raw)) return null;
  return admit(c, c.env.MACHINE_LIMITER, "grant", grant);
}

function expensiveOperation(path: string) {
  if (path === "/api/legal-entity-export") return "export";
  if (path === "/api/watch/scan") return "scan";
  if (/\/(?:website-search|recommendation)$/.test(path)) return "search";
  // The baseline and import readback after a saved decision use the write
  // budget. Restrict the narrower allowance to provider and pricing work.
  if (
    path === "/api/portfolio-baseline/refresh" ||
    /^\/api\/holding-imports\/[^/]+\/exposures\/refresh$/.test(path)
  )
    return null;
  if (/\/(?:auto-)?(?:refresh|sync)$/.test(path)) return "refresh";
  if (path.endsWith("/link-token")) return "link";
  if (path.endsWith("/exchange")) return "exchange";
  if (/^\/api\/automation\/.+\/run$/.test(path) || path.endsWith("/recheck"))
    return "run";
  return null;
}

export async function admitAuthenticated(c: C) {
  const app = c.get("appAccess");
  if (app) return admitGrant(c, app.grantId);
  const { subject, kind } = c.get("identity");
  const target = c.get("macAgentTarget");
  if (target)
    return admit(c, c.env.APP_ACCESS_LIMITER, "device:" + target, subject);
  const read = c.req.method === "GET" || c.req.method === "HEAD";
  if (read) return admit(c, c.env.READ_LIMITER, "read:" + kind, subject);
  const denied = await admit(c, c.env.WRITE_LIMITER, "write:" + kind, subject);
  const operation = expensiveOperation(c.req.path);
  if (denied || !operation) return denied;
  return admit(c, c.env.SENSITIVE_LIMITER, operation + ":" + kind, subject);
}

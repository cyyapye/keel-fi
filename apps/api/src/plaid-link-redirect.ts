import {
  InvestmentLinkTokenSchema,
  PlaidRedirectTicketSchema,
  type InvestmentLinkToken,
} from "@keel/domain";
import type { Context } from "hono";
import { base64url, EncryptJWT, jwtDecrypt } from "jose";
import { z } from "zod";
import type { AppEnvironment } from "./app";

const encoder = new TextEncoder();
const credentialKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
const lifetime = 30 * 60;

async function redirectKey(secret: string | undefined) {
  const material = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(base64url.decode(credentialKey.parse(secret))),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("keel-plaid-link-v1"),
      info: encoder.encode("oauth-redirect"),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

// Plaid requires the original Link token after the bank redirects back. The
// browser persists only a time-limited envelope, never the server's key.
// The authenticated route binds the product and, for updates, connection ID.
export async function plaidLinkResponse(
  context: Context<AppEnvironment>,
  issue: () => Promise<InvestmentLinkToken>,
) {
  const redirect = context.req.header("X-Keel-Link-Redirect");
  context.header("Cache-Control", "private, no-store");
  if (redirect === undefined) return context.json(await issue());
  const identity = context.get("identity");
  if (identity.kind !== "user")
    return context.json({ error: "Sign in to connect." }, 403);
  const audience = context.req.path;
  const issuer = "keel-plaid-link-" + context.env.ENVIRONMENT;
  const key = await redirectKey(context.env.CONNECTOR_CREDENTIAL_KEY);
  if (redirect !== "prepare") {
    try {
      const redirectTicket = PlaidRedirectTicketSchema.parse(redirect);
      const { payload } = await jwtDecrypt(redirectTicket, key, {
        keyManagementAlgorithms: ["dir"],
        contentEncryptionAlgorithms: ["A256GCM"],
        subject: identity.subject,
        audience,
        issuer,
        requiredClaims: ["exp", "iat"],
        maxTokenAge: lifetime,
      });
      const token = InvestmentLinkTokenSchema.parse(payload.token);
      if (Date.parse(token.expiration) <= Date.now())
        throw new Error("Expired");
      return context.json({ ...token, redirectTicket });
    } catch {
      return context.json(
        { error: "Reconnect the institution to finish signing in." },
        400,
      );
    }
  }
  const token = InvestmentLinkTokenSchema.parse(await issue());
  const now = Math.floor(Date.now() / 1000);
  const expiry = Math.min(
    now + lifetime,
    Math.floor(Date.parse(token.expiration) / 1000),
  );
  if (expiry <= now) throw new Error("Expired Link token");
  const redirectTicket = await new EncryptJWT({ token })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setSubject(identity.subject)
    .setAudience(audience)
    .setIssuer(issuer)
    .setIssuedAt(now)
    .setExpirationTime(expiry)
    .encrypt(key);
  return context.json({
    ...token,
    redirectTicket: PlaidRedirectTicketSchema.parse(redirectTicket),
  });
}

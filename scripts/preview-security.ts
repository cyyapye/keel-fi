import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { runSecurity } from "./cloudflare-security";
import { CloudflareId, Token } from "./cloudflare-security-policy";

const base = "https://api.cloudflare.com/client/v4/accounts/";
const account = (raw: NodeJS.ProcessEnv) =>
  base + CloudflareId.parse(raw.KEEL_PREVIEW_ACCOUNT_ID);
const services = ["keel-preview-web", "keel-preview-api"] as const;
const domainUrl = (root: string, service: string) =>
  root + "/workers/domains?service=" + service;
const inventory = z.object({
  account: CloudflareId,
  responses: z
    .array(
      z.looseObject({ success: z.literal(true), result: z.array(z.unknown()) }),
    )
    .length(2),
});

async function get(
  url: string,
  token: string,
  fetchImplementation: typeof fetch,
): Promise<unknown> {
  const response = await fetchImplementation(url, {
    headers: { Authorization: "Bearer " + token },
    method: "GET",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("Cloudflare read failed");
  return response.json();
}

// This process receives the deployment credential solely for these fixed GETs.
// Keep the original pagination metadata for the operator's completeness check.
export async function readDomains(raw: NodeJS.ProcessEnv, send = fetch) {
  const root = account(raw);
  const token = Token.parse(raw.CLOUDFLARE_API_TOKEN);
  const responses = await Promise.all(
    services.map((service) => get(domainUrl(root, service), token, send)),
  );
  return inventory.parse({ account: raw.KEEL_PREVIEW_ACCOUNT_ID, responses });
}

export async function comparePreview(
  raw: NodeJS.ProcessEnv,
  input: unknown,
  fetchImplementation = fetch,
) {
  const root = account(raw);
  const data = inventory.parse(input);
  if (
    data.account !== raw.KEEL_PREVIEW_ACCOUNT_ID ||
    raw.CLOUDFLARE_API_TOKEN ||
    !raw.KEEL_PREVIEW_ACCESS_POLICY_SHA256
  )
    throw new Error("Invalid verifier inputs");
  const cached = new Map(
    services.map((service, i) => [domainUrl(root, service), data.responses[i]]),
  );
  const getOnly: typeof fetch = async (url, init) => {
    if (
      typeof url !== "string" ||
      init?.method !== "GET" ||
      init.redirect !== "error" ||
      init.body !== undefined
    )
      throw new Error("Expected a protected GET");
    if (cached.has(url)) return Response.json(cached.get(url));
    return fetchImplementation(url, init);
  };
  await runSecurity("verify", { ...raw, ENV: "preview" }, getOnly);
}

const active = z.object({
  success: z.literal(true),
  result: z.object({
    status: z.literal("active"),
    expires_on: z.iso.datetime({ offset: true }),
  }),
});
export async function renewalDue(
  raw: NodeJS.ProcessEnv,
  now: number,
  send = fetch,
) {
  const live = active.parse(
    await get(
      account(raw) + "/tokens/verify",
      Token.parse(raw.KEEL_PREVIEW_SECURITY_READ_TOKEN),
      send,
    ),
  );
  const expiry = Date.parse(live.result.expires_on);
  if (expiry <= now) throw new Error("Expired reader");
  // Keep the alert active until renewal, even if a scheduled run was missed.
  const day = 86_400_000;
  return Math.floor(expiry / day) - Math.floor(now / day) <= 14;
}

async function main(mode: unknown, raw: NodeJS.ProcessEnv) {
  const operation = z.enum(["domains", "verify", "expiry"]).parse(mode);
  const file = join(
    z.string().min(1).parse(raw.RUNNER_TEMP),
    "preview-domains.json",
  );
  if (operation === "domains") {
    await writeFile(file, JSON.stringify(await readDomains(raw)), {
      flag: "wx",
      mode: 0o600,
    });
  } else if (operation === "verify") {
    await comparePreview(raw, JSON.parse(await readFile(file, "utf8")));
    console.log("Keel Preview security settings verified.");
  } else if (await renewalDue(raw, Date.now())) {
    console.error(
      "::error::Renew the Keel Preview security reader in 14 days or less.",
    );
    process.exitCode = 1;
  } else {
    console.log("Preview reader active. No renewal alert today.");
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main(process.argv[2], process.env).catch(() => {
    console.error(
      "::error::Preview security check failed. Review the failed step and private configuration.",
    );
    process.exitCode = 1;
  });
}

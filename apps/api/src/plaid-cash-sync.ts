import {
  normalizePlaidCashAccounts,
  PlaidCashAccountsResponseSchema,
  type PlaidCashAccountsResponse,
} from "@keel/connectors";
import type {
  CashAccountRefreshRun,
  CashAccountsRepository,
  CashRefreshUsagePlan,
} from "@keel/database";
import {
  CashAccountLinkTokenSchema,
  type CashAccountLinkToken,
  type CashAccountsErrorCode,
  type CashAccountsState,
} from "@keel/domain";
import { z } from "zod";

import type { Env } from "./types";

const MAX_PLAID_RESPONSE_BYTES = 5 * 1_048_576;
const PLAID_REQUEST_TIMEOUT_MS = 15_000;
const FREE_AUTOMATIC_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1_000;
const PAID_AUTOMATIC_REFRESH_INTERVAL_MS = 7 * 24 * 60 * 60 * 1_000;

export function cashRefreshUsagePlan(env: Env): CashRefreshUsagePlan {
  return z
    .enum(["free", "paid"])
    .catch("paid")
    .parse(env.PLAID_CASH_USAGE_PLAN);
}

const PlaidCashConfigurationSchema = z
  .object({
    clientId: z.string().min(1).max(512),
    secret: z.string().min(1).max(512),
    environment: z.enum(["sandbox", "production"]),
    credentialKey: z.string().min(1).max(256),
    redirectUri: z.url().max(2_048),
  })
  .strict();

const PlaidBalanceRateLimitSchema = z
  .object({
    error_type: z.literal("RATE_LIMIT_EXCEEDED"),
    error_code: z.string().min(1).max(128),
  })
  .passthrough();

export type PlaidCashConfiguration = z.infer<
  typeof PlaidCashConfigurationSchema
>;

const PlaidLinkTokenResponseSchema = z
  .object({
    link_token: z.string().min(1).max(4_096),
    expiration: z.iso.datetime({ offset: true }),
    request_id: z.string().min(1).max(512),
  })
  .passthrough();

const PlaidExchangeResponseSchema = z
  .object({
    access_token: z.string().min(1).max(4_096),
    item_id: z.string().min(1).max(512),
    request_id: z.string().min(1).max(512),
  })
  .passthrough();

const PlaidItemResponseSchema = z
  .object({
    item: z
      .object({
        institution_id: z.string().min(1).max(512).nullable(),
        item_id: z.string().min(1).max(512),
      })
      .passthrough(),
    request_id: z.string().min(1).max(512),
  })
  .passthrough();

const PlaidInstitutionResponseSchema = z
  .object({
    institution: z
      .object({
        institution_id: z.string().min(1).max(512),
        name: z.string().trim().min(1).max(512),
        products: z.array(z.string().min(1).max(128)).max(100),
      })
      .passthrough(),
    request_id: z.string().min(1).max(512),
  })
  .passthrough();

const CashCredentialSchema = z
  .object({
    version: z.literal(1),
    accessToken: z.string().min(1).max(4_096),
    itemId: z.string().min(1).max(512),
    institutionId: z.string().min(1).max(512),
  })
  .strict();

const EncryptedCredentialSchema = z
  .object({
    version: z.literal(1),
    iv: z.string().regex(/^[A-Za-z0-9_-]+$/u),
    ciphertext: z.string().regex(/^[A-Za-z0-9_-]+$/u),
  })
  .strict();

export type CashCredential = z.infer<typeof CashCredentialSchema>;

export class PlaidCashClientError extends Error {
  public constructor(
    public readonly code:
      | "configuration_required"
      | "connection_invalid"
      | "provider_unavailable"
      | "provider_rate_limited"
      | "free_usage_exhausted"
      | "response_invalid"
      | "staging_failed",
    message: string,
  ) {
    super(message);
    this.name = "PlaidCashClientError";
  }
}

export interface PlaidCashClient {
  createLinkToken(clientUserId: string): Promise<CashAccountLinkToken>;
  exchangeToken(publicToken: string): Promise<{
    credential: CashCredential;
    institutionLabel: string;
  }>;
  getAccounts(
    accessToken: string,
    refreshKind: "initial" | "live",
  ): Promise<{ bytes: Uint8Array; parsed: PlaidCashAccountsResponse }>;
  removeItem(accessToken: string): Promise<void>;
}

export function plaidCashConfiguration(env: Env): PlaidCashConfiguration {
  const parsed = PlaidCashConfigurationSchema.safeParse({
    clientId: env.PLAID_CLIENT_ID,
    secret: env.PLAID_SECRET,
    environment: env.PLAID_ENVIRONMENT,
    credentialKey: env.CONNECTOR_CREDENTIAL_KEY,
    redirectUri: env.PLAID_REDIRECT_URI,
  });
  if (!parsed.success) {
    throw new PlaidCashClientError(
      "configuration_required",
      "Cash accounts are not configured.",
    );
  }
  try {
    if (base64UrlDecode(parsed.data.credentialKey).byteLength !== 32) {
      throw new Error("invalid key");
    }
  } catch {
    throw new PlaidCashClientError(
      "configuration_required",
      "Cash accounts are not configured.",
    );
  }
  return parsed.data;
}

export function cashAccountsConfigured(env: Env): boolean {
  try {
    plaidCashConfiguration(env);
    return true;
  } catch {
    return false;
  }
}

function ownedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

function base64UrlDecode(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) {
    throw new Error("Invalid base64url value.");
  }
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(
    value.replaceAll("-", "+").replaceAll("_", "/") + padding,
  );
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function credentialKey(env: Env): Promise<CryptoKey> {
  const key = base64UrlDecode(plaidCashConfiguration(env).credentialKey);
  return crypto.subtle.importKey(
    "raw",
    ownedArrayBuffer(key),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
}

async function cashHmacKey(env: Env, info: string): Promise<CryptoKey> {
  const key = base64UrlDecode(plaidCashConfiguration(env).credentialKey);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    ownedArrayBuffer(key),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: ownedArrayBuffer(
        new TextEncoder().encode("keel-cash-provider-key-v1"),
      ),
      info: ownedArrayBuffer(new TextEncoder().encode(info)),
    },
    keyMaterial,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign"],
  );
}

async function signCashProviderKey(
  env: Env,
  kind: "item" | "account" | "transaction",
  value: string,
): Promise<string> {
  const signature = await crypto.subtle.sign(
    "HMAC",
    await cashHmacKey(env, `plaid-${kind}-id`),
    ownedArrayBuffer(new TextEncoder().encode(value)),
  );
  return [...new Uint8Array(signature)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function cashProviderKey(
  env: Env,
  kind: "item" | "account" | "transaction",
  rawValue: string,
): Promise<string> {
  return signCashProviderKey(
    env,
    kind,
    z.string().min(1).max(512).parse(rawValue),
  );
}

export async function cashProviderScopedKey(
  env: Env,
  kind: "account" | "transaction",
  rawItemKeySha256: string,
  rawValue: string,
): Promise<string> {
  const itemKeySha256 = z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .parse(rawItemKeySha256);
  const value = z.string().min(1).max(512).parse(rawValue);
  return signCashProviderKey(env, kind, JSON.stringify([itemKeySha256, value]));
}

async function encryptCredential(
  env: Env,
  rawCredential: CashCredential,
  accessSubject: string,
  objectKey: string,
): Promise<Uint8Array> {
  const credential = CashCredentialSchema.parse(rawCredential);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(credential));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: ownedArrayBuffer(iv),
      additionalData: ownedArrayBuffer(
        new TextEncoder().encode(
          JSON.stringify(["cash-credential-v1", accessSubject, objectKey]),
        ),
      ),
    },
    await credentialKey(env),
    ownedArrayBuffer(plaintext),
  );
  return new TextEncoder().encode(
    JSON.stringify({
      version: 1,
      iv: base64UrlEncode(iv),
      ciphertext: base64UrlEncode(new Uint8Array(ciphertext)),
    }),
  );
}

async function decryptCredential(
  env: Env,
  encrypted: Uint8Array,
  accessSubject: string,
  objectKey: string,
): Promise<CashCredential> {
  try {
    const envelope = EncryptedCredentialSchema.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(encrypted)),
    );
    const plaintext = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: ownedArrayBuffer(base64UrlDecode(envelope.iv)),
        additionalData: ownedArrayBuffer(
          new TextEncoder().encode(
            JSON.stringify(["cash-credential-v1", accessSubject, objectKey]),
          ),
        ),
      },
      await credentialKey(env),
      ownedArrayBuffer(base64UrlDecode(envelope.ciphertext)),
    );
    return CashCredentialSchema.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext)),
    );
  } catch (error) {
    if (
      error instanceof PlaidCashClientError &&
      error.code === "configuration_required"
    ) {
      throw error;
    }
    throw new PlaidCashClientError(
      "connection_invalid",
      "Reconnect this institution to continue.",
    );
  }
}

async function readCredentialObject(object: R2ObjectBody): Promise<Uint8Array> {
  const buffer = await object.arrayBuffer();
  if (buffer.byteLength === 0 || buffer.byteLength > 16_384) {
    throw new PlaidCashClientError(
      "connection_invalid",
      "Reconnect this institution to continue.",
    );
  }
  return new Uint8Array(buffer);
}

export async function loadCashCredential(
  env: Env,
  accessSubject: string,
  secretReference: string,
): Promise<CashCredential> {
  const encrypted = await env.DOCUMENTS.get(secretReference);
  if (encrypted === null) {
    throw new PlaidCashClientError(
      "connection_invalid",
      "Reconnect this institution to continue.",
    );
  }
  return decryptCredential(
    env,
    await readCredentialObject(encrypted),
    accessSubject,
    secretReference,
  );
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256Bytes(value: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", ownedArrayBuffer(value));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function readBoundedResponse(response: Response): Promise<Uint8Array> {
  if (response.body === null) {
    throw new PlaidCashClientError(
      "response_invalid",
      "Plaid returned an empty response.",
    );
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (!(chunk.value instanceof Uint8Array)) {
        await reader.cancel().catch(() => undefined);
        throw new TypeError("Invalid response chunk");
      }
      const value = chunk.value;
      byteLength += value.byteLength;
      if (byteLength > MAX_PLAID_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new PlaidCashClientError(
          "response_invalid",
          "Plaid returned an oversized response.",
        );
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof PlaidCashClientError) {
      throw error;
    }
    throw new PlaidCashClientError(
      "provider_unavailable",
      "Cash balances are temporarily unavailable.",
    );
  } finally {
    reader.releaseLock();
  }
  if (byteLength === 0) {
    throw new PlaidCashClientError(
      "response_invalid",
      "Plaid returned an invalid response size.",
    );
  }
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export class FetchPlaidCashClient implements PlaidCashClient {
  public constructor(
    private readonly config: PlaidCashConfiguration,
    private readonly fetcher: typeof fetch = (input, init) =>
      fetch(input, init),
  ) {}

  public async createLinkToken(
    clientUserId: string,
  ): Promise<CashAccountLinkToken> {
    const response = await this.post(
      "/link/token/create",
      {
        client_name: "Keel",
        country_codes: ["US"],
        language: "en",
        products: ["auth"],
        additional_consented_products: ["transactions"],
        redirect_uri: this.config.redirectUri,
        account_filters: {
          depository: {
            account_subtypes: [
              "checking",
              "savings",
              "money market",
              "cash management",
            ],
          },
        },
        user: { client_user_id: await sha256(clientUserId) },
      },
      PlaidLinkTokenResponseSchema,
    );
    return CashAccountLinkTokenSchema.parse({
      linkToken: response.link_token,
      expiration: response.expiration,
    });
  }

  public async exchangeToken(publicToken: string): Promise<{
    credential: CashCredential;
    institutionLabel: string;
  }> {
    const token = z.string().min(1).max(4_096).parse(publicToken);
    const exchange = await this.post(
      "/item/public_token/exchange",
      { public_token: token },
      PlaidExchangeResponseSchema,
    );
    try {
      const item = await this.post(
        "/item/get",
        { access_token: exchange.access_token },
        PlaidItemResponseSchema,
      );
      if (item.item.institution_id === null) {
        throw new PlaidCashClientError(
          "connection_invalid",
          "Choose a supported bank or cash institution.",
        );
      }
      const institution = await this.post(
        "/institutions/get_by_id",
        {
          institution_id: item.item.institution_id,
          country_codes: ["US"],
        },
        PlaidInstitutionResponseSchema,
      );
      if (!institution.institution.products.includes("auth")) {
        throw new PlaidCashClientError(
          "connection_invalid",
          "Choose a supported bank or cash institution.",
        );
      }
      return {
        credential: CashCredentialSchema.parse({
          version: 1,
          accessToken: exchange.access_token,
          itemId: exchange.item_id,
          institutionId: institution.institution.institution_id,
        }),
        institutionLabel: institution.institution.name,
      };
    } catch (error) {
      await this.removeItem(exchange.access_token);
      throw error;
    }
  }

  public async getAccounts(
    accessToken: string,
    refreshKind: "initial" | "live",
  ): Promise<{ bytes: Uint8Array; parsed: PlaidCashAccountsResponse }> {
    const token = z.string().min(1).max(4_096).parse(accessToken);
    const response = await this.request(
      refreshKind === "initial" ? "/accounts/get" : "/accounts/balance/get",
      { access_token: token },
    );
    let decoded: unknown;
    try {
      decoded = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(response),
      );
    } catch {
      throw new PlaidCashClientError(
        "response_invalid",
        "Plaid returned an unreadable balance response.",
      );
    }
    const parsed = PlaidCashAccountsResponseSchema.safeParse(decoded);
    if (!parsed.success) {
      throw new PlaidCashClientError(
        "response_invalid",
        "Plaid returned an unsupported balance response.",
      );
    }
    return { bytes: response, parsed: parsed.data };
  }

  public async removeItem(accessToken: string): Promise<void> {
    await this.request("/item/remove", { access_token: accessToken }).catch(
      () => undefined,
    );
  }

  private async post<T>(
    path: string,
    body: unknown,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const bytes = await this.request(path, body);
    let decoded: unknown;
    try {
      decoded = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
    } catch {
      throw new PlaidCashClientError(
        "response_invalid",
        "Plaid returned an unreadable response.",
      );
    }
    const parsed = schema.safeParse(decoded);
    if (!parsed.success) {
      throw new PlaidCashClientError(
        "response_invalid",
        "Plaid returned an unsupported response.",
      );
    }
    return parsed.data;
  }

  private async request(path: string, body: unknown): Promise<Uint8Array> {
    let response: Response;
    try {
      response = await this.fetcher(
        `https://${this.config.environment}.plaid.com${path}`,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "PLAID-CLIENT-ID": this.config.clientId,
            "PLAID-SECRET": this.config.secret,
            "Plaid-Version": "2020-09-14",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(PLAID_REQUEST_TIMEOUT_MS),
        },
      );
    } catch {
      throw new PlaidCashClientError(
        "provider_unavailable",
        "Cash balances are temporarily unavailable.",
      );
    }
    const contentLength = response.headers.get("Content-Length");
    if (
      contentLength !== null &&
      (!/^\d+$/u.test(contentLength) ||
        BigInt(contentLength) > BigInt(MAX_PLAID_RESPONSE_BYTES))
    ) {
      throw new PlaidCashClientError(
        "response_invalid",
        "Plaid returned an oversized response.",
      );
    }
    const bytes = await readBoundedResponse(response);
    if (!response.ok) {
      if (path === "/accounts/balance/get" && response.status === 429) {
        let decoded: unknown;
        try {
          decoded = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(bytes),
          );
        } catch {
          decoded = null;
        }
        const limit = PlaidBalanceRateLimitSchema.safeParse(decoded);
        if (limit.success) {
          throw new PlaidCashClientError(
            limit.data.error_code === "CREDITS_EXHAUSTED"
              ? "free_usage_exhausted"
              : "provider_rate_limited",
            limit.data.error_code === "CREDITS_EXHAUSTED"
              ? "Plaid's free Balance usage is exhausted. Check your Plaid plan before trying again."
              : "Plaid has limited balance checks. Keel will pause this institution for seven days.",
          );
        }
      }
      throw new PlaidCashClientError(
        response.status === 400 || response.status === 401
          ? "connection_invalid"
          : "provider_unavailable",
        response.status === 400 || response.status === 401
          ? "Reconnect this institution to continue."
          : "Cash balances are temporarily unavailable.",
      );
    }
    return bytes;
  }
}

export function createPlaidCashClient(env: Env): PlaidCashClient {
  return new FetchPlaidCashClient(plaidCashConfiguration(env));
}

function errorCode(error: unknown): CashAccountsErrorCode {
  if (error instanceof PlaidCashClientError) {
    return error.code;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    const parsed = z
      .enum([
        "configuration_required",
        "connection_invalid",
        "cooldown_active",
        "free_usage_exhausted",
        "monthly_limit_reached",
        "provider_rate_limited",
        "review_required",
        "provider_unavailable",
        "response_invalid",
        "staging_failed",
        "unexpected_failure",
      ])
      .safeParse(error.code);
    if (parsed.success) {
      return parsed.data;
    }
  }
  return "unexpected_failure";
}

export async function connectCashAccount(input: {
  env: Env;
  repository: CashAccountsRepository;
  client: PlaidCashClient;
  accessSubject: string;
  publicToken: string;
}): Promise<CashAccountsState> {
  const exchanged = await input.client.exchangeToken(input.publicToken);
  const objectKey = `connector-secrets/${crypto.randomUUID()}.json.enc`;
  let connectionId: string;
  try {
    const encrypted = await encryptCredential(
      input.env,
      exchanged.credential,
      input.accessSubject,
      objectKey,
    );
    await input.env.DOCUMENTS.put(objectKey, encrypted, {
      httpMetadata: { contentType: "application/octet-stream" },
    });
    const connection = await input.repository.upsertConnection(
      input.accessSubject,
      exchanged.institutionLabel,
      objectKey,
      await cashProviderKey(input.env, "item", exchanged.credential.itemId),
    );
    connectionId = connection.id;
    if (
      connection.previousSecretReference !== null &&
      connection.previousSecretReference !== objectKey
    ) {
      await input.env.DOCUMENTS.delete(
        connection.previousSecretReference,
      ).catch(() => undefined);
    }
  } catch (error) {
    await input.env.DOCUMENTS.delete(objectKey).catch(() => undefined);
    await input.client
      .removeItem(exchanged.credential.accessToken)
      .catch(() => undefined);
    throw error;
  }
  await refreshCashAccount({
    ...input,
    connectionId,
    refreshKind: "initial",
  });
  return input.repository.getState(input.accessSubject, true);
}

export async function disconnectCashAccount(input: {
  env: Env;
  repository: CashAccountsRepository;
  client: PlaidCashClient;
  accessSubject: string;
  connectionId: string;
}): Promise<CashAccountsState> {
  const connection = await input.repository.beginDisconnect(
    input.accessSubject,
    input.connectionId,
  );
  let providerRemoved = false;
  try {
    const object = await input.env.DOCUMENTS.get(connection.secretReference);
    if (object === null) {
      throw new PlaidCashClientError(
        "connection_invalid",
        "Reconnect this institution before removing access.",
      );
    }
    const credential = await decryptCredential(
      input.env,
      await readCredentialObject(object),
      input.accessSubject,
      connection.secretReference,
    );
    await input.client.removeItem(credential.accessToken);
    providerRemoved = true;
    let credentialDeleteError: unknown = null;
    try {
      await input.env.DOCUMENTS.delete(connection.secretReference);
    } catch (error) {
      credentialDeleteError = error;
    }
    await input.repository.completeDisconnect(
      input.accessSubject,
      connection.id,
    );
    if (credentialDeleteError !== null) {
      throw new Error("Encrypted credential removal failed.", {
        cause: credentialDeleteError,
      });
    }
    return input.repository.getState(input.accessSubject, true);
  } catch (error) {
    if (!providerRemoved) {
      await input.repository
        .cancelDisconnect(input.accessSubject, connection.id)
        .catch(() => undefined);
    }
    throw error;
  }
}

export async function refreshCashAccount(input: {
  env: Env;
  repository: CashAccountsRepository;
  client: PlaidCashClient;
  accessSubject: string;
  connectionId: string;
  refreshKind: "initial" | "live";
}): Promise<CashAccountsState> {
  const run = await input.repository.beginRefresh(
    input.accessSubject,
    input.connectionId,
    input.refreshKind,
  );
  await executeCashAccountRefresh({ ...input, run });
  return input.repository.getState(input.accessSubject, true);
}

async function executeCashAccountRefresh(input: {
  env: Env;
  repository: CashAccountsRepository;
  client: PlaidCashClient;
  accessSubject: string;
  run: CashAccountRefreshRun;
}): Promise<void> {
  const { run } = input;
  let observationObjectKey: string | null = null;
  try {
    const encrypted = await input.env.DOCUMENTS.get(
      run.connection.secretReference,
    );
    if (encrypted === null) {
      throw new PlaidCashClientError(
        "connection_invalid",
        "Reconnect this institution to continue.",
      );
    }
    const credential = await decryptCredential(
      input.env,
      await readCredentialObject(encrypted),
      input.accessSubject,
      run.connection.secretReference,
    );
    const retrievedAt = new Date().toISOString();
    const accounts = await input.client.getAccounts(
      credential.accessToken,
      run.refreshKind,
    );
    let normalized: Awaited<ReturnType<typeof normalizePlaidCashAccounts>>;
    try {
      normalized = await normalizePlaidCashAccounts(accounts.parsed, {
        institutionLabel: run.connection.institutionLabel,
        retrievedAt,
        accountKeyFor: (providerAccountId) =>
          cashProviderScopedKey(
            input.env,
            "account",
            run.connection.providerAccountKey,
            providerAccountId,
          ),
      });
    } catch {
      throw new PlaidCashClientError(
        "response_invalid",
        "Plaid returned an unsupported balance response.",
      );
    }
    observationObjectKey = `cash-observations/${crypto.randomUUID()}.json`;
    await input.env.DOCUMENTS.put(observationObjectKey, accounts.bytes, {
      httpMetadata: { contentType: "application/json" },
    });
    let staged: Awaited<ReturnType<CashAccountsRepository["stageProposal"]>>;
    try {
      staged = await input.repository.stageProposal(
        input.accessSubject,
        run.id,
        {
          objectKey: observationObjectKey,
          sourceSha256: await sha256Bytes(accounts.bytes),
          normalized,
        },
      );
    } catch {
      throw new PlaidCashClientError(
        "staging_failed",
        "Keel could not process the cash balances.",
      );
    }
    if (staged.proposal === null) {
      await input.env.DOCUMENTS.delete(observationObjectKey).catch(
        () => undefined,
      );
    }
    observationObjectKey = null;
    await input.repository.completeRefresh(
      input.accessSubject,
      run.id,
      staged.proposal?.id ?? null,
      normalized.rows.length,
    );
    await input.repository.applyAutomaticUpdates(input.accessSubject);
  } catch (error) {
    if (observationObjectKey !== null) {
      await input.env.DOCUMENTS.delete(observationObjectKey).catch(
        () => undefined,
      );
    }
    await input.repository.failRefresh(
      input.accessSubject,
      run.id,
      errorCode(error),
    );
    throw error;
  }
}

export async function refreshDueCashAccounts(input: {
  env: Env;
  repository: CashAccountsRepository;
  client: PlaidCashClient;
  accessSubject: string;
  now?: Date;
}): Promise<CashAccountsState> {
  // Recover existing proposals from retained D1 observations before considering a paid fetch.
  await input.repository.applyAutomaticUpdates(input.accessSubject);
  const state = await input.repository.getState(input.accessSubject, true);
  const now = input.now ?? new Date();
  const interval =
    cashRefreshUsagePlan(input.env) === "free"
      ? FREE_AUTOMATIC_REFRESH_INTERVAL_MS
      : PAID_AUTOMATIC_REFRESH_INTERVAL_MS;
  const refreshedAfter = new Date(now.getTime() - interval).toISOString();
  let attempted = false;
  for (const connection of state.connections) {
    if (
      connection.liveRefreshesRemaining === 0 ||
      (connection.lastLiveAttemptAt != null &&
        connection.lastLiveAttemptAt >= refreshedAfter) ||
      (connection.lastCheckedAt !== null &&
        connection.lastCheckedAt >= refreshedAfter)
    )
      continue;
    const run = await input.repository.beginAutomaticRefresh(
      input.accessSubject,
      connection.id,
      refreshedAfter,
    );
    if (run === null) {
      continue;
    }
    attempted = true;
    await executeCashAccountRefresh({ ...input, run }).catch(() => undefined);
  }
  return attempted
    ? input.repository.getState(input.accessSubject, true)
    : state;
}

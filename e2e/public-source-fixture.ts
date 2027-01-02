import { resolve } from "node:path";
import { test as base } from "@playwright/test";
import {
  Miniflare,
  convertV4MiniflareOptions,
  resolveDevRegistryPath,
} from "miniflare";
import { unstable_readConfig } from "wrangler";
import { z } from "zod";
import { isolatedClientRegistry } from "../scripts/dev-ports";
import type { createPublicSourceFixture } from "./public-source-fixture-worker";

const localConfig = z.object({
  name: z.literal("keel-api-local"),
  compatibility_date: z.string(),
  compatibility_flags: z.array(z.string()),
  vars: z.object({
    ENVIRONMENT: z.literal("local"),
    CONNECTOR_CREDENTIAL_KEY: z.string().min(1),
  }),
  d1_databases: z.tuple([
    z.object({
      binding: z.literal("DB"),
      database_id: z.literal("00000000-0000-0000-0000-000000000000"),
    }),
  ]),
  r2_buckets: z.tuple([
    z.object({
      binding: z.literal("DOCUMENTS"),
      bucket_name: z.literal("keel-local-private-documents"),
    }),
  ]),
});
const identifier = z.string().min(1).max(256);
const createdFixture = z
  .object({
    connectionId: identifier,
    importId: identifier,
    nonce: z.uuid(),
    hasNext: z.boolean(),
  })
  .strict();
const nextReport = z.object({ importId: identifier }).strict();

// Run the existing production fixture operations beside the isolated D1/R2
// state. Browser reads, reconciliation and every assertion still use the API.
export const test = base.extend<
  Record<never, never>,
  {
    publicSourceFixture: (
      label: string,
      verified?: boolean,
      addition?: boolean,
      inventory?: boolean,
      duplicate?: "older" | "current",
    ) => ReturnType<typeof createPublicSourceFixture>;
  }
>({
  publicSourceFixture: [
    // Playwright requires dependency destructuring even with no dependencies.
    // oxlint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const persist = process.env.KEEL_LOCAL_PERSIST_TO;
      if (
        process.env.KEEL_E2E_ISOLATED !== "1" ||
        !persist ||
        (resolve(persist) !== resolve(".keel-local/e2e") &&
          resolve(persist) !== resolve(".keel-local/e2e-lanes/stateful-source"))
      )
        throw new Error(
          "Public source fixtures require an isolated E2E profile.",
        );
      const config = localConfig.parse(
        unstable_readConfig({
          config: resolve("apps/api/wrangler.jsonc"),
          env: "local",
        }),
      );
      // This client can only call the lane's private service. Never open the
      // server's SQLite files in a competing fixture runtime.
      const registry = isolatedClientRegistry(persist, resolveDevRegistryPath);
      const runtime = new Miniflare(
        convertV4MiniflareOptions({
          name: "keel-source-client",
          script: "export default {};",
          modules: true,
          compatibilityDate: config.compatibility_date,
          compatibilityFlags: config.compatibility_flags,
          unsafeDevRegistryPath: registry,
          serviceBindings: {
            FIXTURE: { name: config.name, entrypoint: "PublicSourceFixture" },
          },
        }),
      );
      try {
        const { FIXTURE } = await runtime.getBindings<{ FIXTURE: Fetcher }>();
        const dispatch = async (body: object) => {
          const response = await FIXTURE.fetch(
            "https://synthetic-source-fixture.invalid/",
            {
              method: "POST",
              body: JSON.stringify(body),
            },
          );
          if (!response.ok) throw new Error("Synthetic source setup failed.");
          return response.json();
        };
        await use(
          async (
            label,
            verified = false,
            addition = false,
            inventory = false,
            duplicate,
          ) => {
            const result = createdFixture.parse(
              await dispatch({
                operation: "create",
                label,
                verified,
                addition,
                inventory,
                duplicate,
              }),
            );
            return {
              connectionId: result.connectionId,
              importId: result.importId,
              nonce: result.nonce,
              ...(result.hasNext
                ? {
                    next: async (
                      mode:
                        | "returned"
                        | "empty"
                        | "partial"
                        | "cash-missing"
                        | "prior-value",
                    ) =>
                      nextReport.parse(
                        await dispatch({
                          operation: "next",
                          nonce: result.nonce,
                          mode,
                        }),
                      ).importId,
                  }
                : {}),
            };
          },
        );
      } finally {
        await runtime.dispose();
      }
    },
    { scope: "worker" },
  ],
});

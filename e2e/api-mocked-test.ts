import { expect, test as base } from "@playwright/test";

export { expect };
export type { Page, Request } from "@playwright/test";

const blocked = base.extend({
  serviceWorkers: "block",
  context: async ({ context }, use) => {
    await context.route("**/api/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      await route.abort("blockedbyclient");
      throw new Error(
        `Mocked browser test made an unhandled application API request: ${request.method()} ${url.pathname}${url.search}`,
      );
    });
    await use(context);
  },
});

// The standalone catalogue has no application shell. Reject even reads
// that the app tests answer below. Observe the whole context, including
// popups and requests a page route might answer before the context guard.
export const catalogueTest = blocked.extend({
  context: async ({ context }, use) => {
    const unexpected: string[] = [];
    context.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (request.method() !== "GET" || pathname.startsWith("/api/"))
        unexpected.push(request.method() + " " + pathname);
    });
    await use(context);
    expect(unexpected).toEqual([]);
  },
});

export const test = blocked.extend({
  context: async ({ context }, use) => {
    // These reads are global shell/background concerns for the isolated visual
    // files. Individual tests register later routes when the response is part
    // of the behavior under review; Playwright gives those routes precedence.
    await context.route("**/api/wealth-history?range=All", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({
            json: {
              range: "All",
              through: "2026-09-01T12:00:00.000Z",
              start: null,
              points: [],
            },
          })
        : route.fallback(),
    );
    await context.route("**/api/exposure-closes?observations=1", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ json: { reviews: [], observations: [] } })
        : route.fallback(),
    );
    await context.route("**/api/exposure-closes", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ json: [] })
        : route.fallback(),
    );
    await context.route("**/api/legal-entities", (route) =>
      route.request().method() !== "GET"
        ? route.fallback()
        : route.fulfill({
            json: {
              version: 3,
              asOf: "2026-09-01T12:00:00.000Z",
              entities: [],
              candidates: [],
              excludedCandidates: [],
              exactBatch: {
                revision: "a".repeat(64),
                sourceCount: 0,
                entityCount: 0,
                existingEntityCount: 0,
                newEntityCount: 0,
                llcEntityCount: 0,
                limitedPartnershipEntityCount: 0,
                remainingCandidateCount: 0,
              },
            },
          }),
    );
    await context.route("**/api/v1/investment-reconciliation?*", (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const positionId = new URL(route.request().url()).searchParams.get(
        "positionId",
      );
      return route.fulfill({
        json: {
          context: {
            readContextId: null,
            accountId: "container:synthetic-browser-account",
            positionId,
            capturedAt: null,
            providerUpdatedAt: null,
            quantityEffectiveOn: null,
            priceAsOf: null,
            holdingsSnapshotId: null,
            coverage: {
              status: "not_synced",
              requestedFrom: null,
              requestedThrough: null,
              lastSuccessfulSyncAt: null,
              missingPeriods: [],
              scope: "provider_reported_window",
            },
            lastAttemptStatus: "not_synced",
          },
          status: "not_synced",
          reason: "Investment history has not been captured for this account.",
          openingSnapshotId: null,
          closingSnapshotId: null,
          openingQuantityMicros: null,
          activityQuantityMicros: null,
          expectedQuantityMicros: null,
          reportedQuantityMicros: null,
          unexplainedQuantityMicros: null,
          cashStatus: "not_established",
          basisStatus: "broker_reported_not_reconstructed",
        },
      });
    });
    await context.route("**/api/automation/angellist/status", (route) =>
      route.request().method() !== "GET"
        ? route.fallback()
        : route.fulfill({
            json: {
              version: 1,
              status: "setup_required",
              interval: "daily",
              runStatus: null,
              lastSeenAt: null,
              lastCompletedAt: null,
              nextRunAt: null,
              latestImportId: null,
              errorCode: null,
            },
          }),
    );
    await context.route("**/api/plan-actual-monitoring", (route) =>
      route.request().method() !== "GET"
        ? route.fallback()
        : route.fulfill({
            json: {
              version: 1,
              policyVersion: "plan-actual-v1",
              evaluatedAt: "2026-09-01T12:00:00.000Z",
              sourceRevision: "a".repeat(64),
              planId: "synthetic-browser-plan",
              status: "limited",
              coverage: {
                cash: "not_configured",
                debt: "not_configured",
                burn: "not_configured",
                runway: "limited",
              },
              actionItems: [],
              deferredItems: [],
            },
          }),
    );
    await use(context);
  },
});

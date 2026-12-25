import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createApp } from "../apps/api/src/app";
import type { Env } from "../apps/api/src/types";
import { handleRequest } from "../apps/web/src/worker";
import { D1AngelListMacAgentRepository } from "../packages/database/src/angellist-mac-agent";
import { D1MacAgentCredentialRepository } from "../packages/database/src/mac-agent-credentials";
import { D1ProviderBrowserSessionRepository } from "../packages/database/src/provider-browser-sessions";
import { D1ProviderPortfolioAgentRepository } from "../packages/database/src/provider-portfolio-agent";
import { recordProviderSessionVerification } from "../packages/database/src/provider-session-renewals";
import type {
  MacAgentAuthorization,
  MacAgentTarget,
} from "../packages/domain/src/index";
import { __angellistMacAgentTest } from "./angellist-mac-agent";
import { MacAgentAccessError } from "./mac-agent-auth";
import { runProviderAgentPolling } from "./provider-agent-polling";
import { leaseProviderBrowserSession } from "./provider-browser-reconnect";
import { __providerPortfolioMacAgentTest } from "./provider-portfolio-mac-agent";
import { createSqliteFixture } from "./test-support/sqlite-fixture";

const DAY_MS = 24 * 60 * 60_000;
const START = Date.parse("2026-09-01T00:00:00.000Z");
const SUBJECT = "synthetic-access-subject";
const ORIGIN = "https://agents.keel.example.com";
const PROVIDERS = ["angellist", "tokenfolio", "sydecar"] as const;

class MeasuredStatement {
  private bindings: SQLInputValue[] = [];
  public constructor(
    private readonly owner: MeasuredDatabase,
    private readonly sql: string,
  ) {}
  public bind(...bindings: SQLInputValue[]): MeasuredStatement {
    this.bindings = bindings;
    return this;
  }
  public first<T>(columnName?: string): Promise<T | null> {
    this.owner.roundTrips++;
    const row = this.owner.statement(this.sql).get(...this.bindings);
    return Promise.resolve(
      row === undefined
        ? null
        : ((columnName === undefined ? row : row[columnName]) as T),
    );
  }
  public all<T>(): Promise<{ results: T[] }> {
    this.owner.roundTrips++;
    return Promise.resolve({
      results: this.owner.statement(this.sql).all(...this.bindings) as T[],
    });
  }
  public execute() {
    const result = this.owner.statement(this.sql).run(...this.bindings);
    return { success: true, meta: { changes: Number(result.changes) } };
  }
}

class MeasuredDatabase {
  private readonly statements = new Map<string, StatementSync>();
  public roundTrips = 0;
  public constructor(public readonly sqlite: DatabaseSync) {}
  // Reuse compilation only within this owned database. Every call still binds,
  // executes and counts; no result, authorization or mutable state is cached.
  public statement(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.sqlite.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }
  public prepare(sql: string): MeasuredStatement {
    return new MeasuredStatement(this, sql);
  }
  public batch(statements: MeasuredStatement[]) {
    this.roundTrips++;
    this.sqlite.exec("BEGIN");
    try {
      const result = statements.map((statement) => statement.execute());
      this.sqlite.exec("COMMIT");
      return Promise.resolve(result);
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
  public changes(): number {
    return Number(
      this.statement("SELECT total_changes() AS count").get()!.count,
    );
  }
}

let database: DatabaseSync | undefined;
afterEach(() => {
  database?.close();
  database = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function fixture() {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  const migrations = resolve("packages/database/migrations");
  database = createSqliteFixture([
    ...readdirSync(migrations)
      .filter((file) => file.endsWith(".sql"))
      .sort()
      .map((file) => resolve(migrations, file)),
    resolve("packages/database/seed/synthetic.sql"),
  ]);
  const measured = new MeasuredDatabase(database);
  const d1 = measured as unknown as D1Database;
  const clock = { now: START };
  const now = () => new Date(clock.now);
  const credentials = new D1MacAgentCredentialRepository(d1, now);
  const angellist = new D1AngelListMacAgentRepository(d1, now);
  const portfolios = new D1ProviderPortfolioAgentRepository(d1, now);
  const reconnects = new D1ProviderBrowserSessionRepository(d1, now);
  const authorizations = new Map<MacAgentTarget, MacAgentAuthorization>();
  for (const provider of PROVIDERS) {
    if (provider === "angellist") {
      await angellist.register(SUBJECT);
      await angellist.configure(SUBJECT, { interval: "off" });
    } else {
      await portfolios.register(SUBJECT, provider);
      await portfolios.configure(SUBJECT, provider, { interval: "off" });
    }
    // Historical credentials must not turn a hot authentication lookup into
    // a full scan as an installation ages. No real credential enters this case.
    for (let index = 0; index < 40; index++) {
      await credentials.issueToken(SUBJECT, provider);
    }
    authorizations.set(provider, {
      version: 1,
      target: provider,
      apiOrigin: ORIGIN,
      token: await credentials.issueToken(SUBJECT, provider),
    });
  }
  const app = createApp({
    macAgentCredentialRepository: credentials,
    angelListMacAgentRepository: angellist,
    providerPortfolioAgentRepository: portfolios,
    providerBrowserSessionRepository: reconnects,
  });
  const env: Env = {
    DB: d1,
    ENVIRONMENT: "preview",
    MAC_AGENT_API_ORIGIN: ORIGIN,
    DOCUMENTS: {} as R2Bucket,
    INGESTION_QUEUE: {} as Queue,
  };
  const traffic = { http: 0, workerInvocations: 0, maxRoundTrips: 0 };
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      traffic.http++;
      // Fail promptly if a regression brings back a runaway loop.
      expect(traffic.http).toBeLessThanOrEqual(10_000);
      const before = measured.roundTrips;
      traffic.workerInvocations++;
      const response = await handleRequest(new Request(input, init), {
        MAC_AGENT_API_HOST: new URL(ORIGIN).hostname,
        API: {
          fetch: async (request) => {
            traffic.workerInvocations++;
            return app.fetch(request, env);
          },
        },
        ASSETS: {
          fetch: () => {
            throw new Error("Agent must not fetch page assets");
          },
        },
      });
      traffic.maxRoundTrips = Math.max(
        traffic.maxRoundTrips,
        measured.roundTrips - before,
      );
      return response;
    },
  );
  return {
    d1,
    measured,
    clock,
    credentials,
    reconnects,
    portfolios,
    authorizations,
    traffic,
  };
}

async function leaseUpdate(authorization: MacAgentAuthorization) {
  return authorization.target === "angellist"
    ? __angellistMacAgentTest.lease(authorization)
    : __providerPortfolioMacAgentTest.lease(
        authorization,
        authorization.target,
      );
}

describe("provider agent operating budget", () => {
  async function renewalFixture() {
    const { d1, clock, portfolios, authorizations, traffic, measured } =
      await fixture();
    await portfolios.configure(SUBJECT, "sydecar", { interval: "daily" });
    const authorization = authorizations.get("sydecar")!;
    const renew = vi.fn(() => Promise.resolve());
    const useBrowser: Parameters<
      typeof __providerPortfolioMacAgentTest.checkSessionRenewal
    >[2] = (_provider, _origin, operation) => operation({} as never);
    const check = () =>
      __providerPortfolioMacAgentTest.checkSessionRenewal(
        new URL(ORIGIN),
        authorization,
        useBrowser,
        renew,
      );
    // Use the production completion statements between authenticated checks.
    // Repository tests exercise the full capture completion separately.
    const capture = () =>
      d1.batch(
        recordProviderSessionVerification(
          d1,
          "hh_demo",
          "sydecar",
          new Date(clock.now),
        ),
      );
    return {
      clock,
      portfolios,
      authorization,
      traffic,
      measured,
      renew,
      check,
      capture,
    };
  }

  it("keeps a rejected renewal stopped when a later capture fails", async () => {
    const { clock, portfolios, authorization, renew, check, capture } =
      await renewalFixture();
    await capture();
    clock.now += 6 * 3_600_000;
    renew.mockRejectedValueOnce(
      new __providerPortfolioMacAgentTest.SessionRenewalFailure({
        errorCode: "provider_sign_in_required",
        reason: "authorization",
      }),
    );
    await expect(check()).rejects.toThrow("provider_sign_in_required");

    clock.now += 10 * 60_000;
    await portfolios.requestRun(SUBJECT, "sydecar");
    await expect(
      __providerPortfolioMacAgentTest.pollOnce(
        new URL(ORIGIN),
        "sydecar",
        authorization,
        () => Promise.reject(new Error("Synthetic browser startup failure")),
      ),
    ).rejects.toThrow("unexpected_failure");
    expect((await portfolios.getOverview(SUBJECT, "sydecar")).errorCode).toBe(
      "unexpected_failure",
    );
    clock.now = START + 7 * 3_600_000;
    await check();
    expect(renew).toHaveBeenCalledOnce();

    await capture();
    clock.now += 6 * 3_600_000;
    await check();
    expect(renew).toHaveBeenCalledTimes(2);
  });

  it("rechecks expiry after a fourth transport failure before starting another renewal", async () => {
    const { clock, renew, check, capture } = await renewalFixture();
    await capture();
    clock.now += 6 * 3_600_000;
    for (let attempt = 0; attempt < 4; attempt++) {
      // Both offsets mean 10:00 UTC. Allow the fourth attempt at 09:00,
      // then stop at exactly 10:00 regardless of the timestamp's spelling.
      renew.mockRejectedValueOnce(
        new __providerPortfolioMacAgentTest.SessionRenewalFailure({
          errorCode: "unexpected_failure",
          reason: "transport",
          refreshExpiresAt:
            attempt === 3
              ? "2026-09-01T11:00:00+01:00"
              : "2026-09-01T08:00:00-02:00",
        }),
      );
      await expect(check()).rejects.toThrow("unexpected_failure");
      clock.now += 3_600_000;
    }
    await check();
    clock.now += 3_600_000;
    await check();
    expect(renew).toHaveBeenCalledTimes(4);
  });

  it("keeps recovery captures inside the renewal retry budget through the authenticated client path", async () => {
    const { clock, traffic, measured, renew, check, capture } =
      await renewalFixture();
    renew.mockRejectedValueOnce(new Error("Synthetic renewal failure"));
    const before = measured.changes();
    await capture();
    clock.now = START + 6 * 3_600_000;
    await expect(check()).rejects.toThrow("unexpected_failure");
    clock.now += 10 * 60_000;
    await capture();
    for (const hours of [7, 12]) {
      clock.now = START + hours * 3_600_000;
      await check();
      expect(renew).toHaveBeenCalledOnce();
    }
    clock.now = START + 13 * 3_600_000;
    await check();
    expect(renew).toHaveBeenCalledTimes(2);
    expect(traffic.http).toBe(6);
    expect(traffic.workerInvocations).toBe(12);
    expect(traffic.maxRoundTrips).toBeLessThanOrEqual(10);
    expect(measured.changes() - before).toBeLessThanOrEqual(20);
  });

  it("keeps renewal due after intervening captures through the authenticated client path", async () => {
    const { clock, traffic, measured, renew, check, capture } =
      await renewalFixture();
    const before = measured.changes();
    for (const hours of [0, 4, 5]) {
      clock.now = START + hours * 3_600_000;
      await capture();
      await check();
      expect(renew).not.toHaveBeenCalled();
    }
    clock.now = START + 6 * 3_600_000;
    await check();
    expect(renew).toHaveBeenCalledOnce();
    clock.now += 3_600_000;
    await check();
    expect(renew).toHaveBeenCalledOnce();
    expect(traffic.http).toBe(6);
    expect(traffic.workerInvocations).toBe(12);
    expect(traffic.maxRoundTrips).toBeLessThanOrEqual(10);
    expect(measured.changes() - before).toBeLessThanOrEqual(20);
  });

  it("requires current Sydecar authorization before any session maintenance", async () => {
    const { measured, authorizations } = await fixture();
    const otherAuthorization = authorizations.get("tokenfolio");
    const sydecarAuthorization = authorizations.get("sydecar");
    if (!otherAuthorization || !sydecarAuthorization)
      throw new Error("Missing synthetic test authorization");
    const useBrowser = vi.fn(() =>
      Promise.reject(new Error("No unauthorized browser work")),
    );
    await expect(
      __providerPortfolioMacAgentTest.checkSessionRenewal(
        new URL(ORIGIN),
        otherAuthorization,
        useBrowser,
      ),
    ).rejects.toBeInstanceOf(MacAgentAccessError);
    measured.sqlite
      .prepare(
        "UPDATE mac_agent_credentials SET revoked_at = ? WHERE target = 'sydecar' AND revoked_at IS NULL",
      )
      .run(new Date(START).toISOString());
    await expect(
      __providerPortfolioMacAgentTest.checkSessionRenewal(
        new URL(ORIGIN),
        sydecarAuthorization,
        useBrowser,
      ),
    ).rejects.toBeInstanceOf(MacAgentAccessError);
    expect(useBrowser).not.toHaveBeenCalled();
  });

  it("releases a Sydecar lease when browser startup fails and stays closed on the next empty check", async () => {
    const { measured, authorizations, portfolios } = await fixture();
    const authorization = authorizations.get("sydecar")!;
    await portfolios.requestRun(SUBJECT, "sydecar");
    const failure = new Error("synthetic browser startup failure");
    const useBrowser = vi.fn(() => Promise.reject(failure));
    await expect(
      __providerPortfolioMacAgentTest.pollOnce(
        new URL(ORIGIN),
        "sydecar",
        authorization,
        useBrowser,
      ),
    ).rejects.toThrow("unexpected_failure");
    expect(await portfolios.getOverview(SUBJECT, "sydecar")).toMatchObject({
      status: "needs_attention",
      errorCode: "unexpected_failure",
    });
    expect(
      measured.sqlite
        .prepare(
          "SELECT status, lease_token_sha256 FROM provider_portfolio_runs",
        )
        .all(),
    ).toEqual([{ status: "failed", lease_token_sha256: null }]);
    await expect(
      __providerPortfolioMacAgentTest.pollOnce(
        new URL(ORIGIN),
        "sydecar",
        authorization,
        useBrowser,
      ),
    ).resolves.toBe(false);
    expect(useBrowser).toHaveBeenCalledOnce();
  });

  it("keeps the Sydecar lease until failed browser work has finished cleanup", async () => {
    const { authorizations, portfolios } = await fixture();
    const authorization = authorizations.get("sydecar")!;
    await portfolios.requestRun(SUBJECT, "sydecar");
    let finishCleanup!: () => void;
    const cleanup = new Promise<void>((resolve) => {
      finishCleanup = resolve;
    });
    const useBrowser = vi.fn(async () => {
      await cleanup;
      throw new Error("synthetic capture failure after cleanup");
    });
    const result = __providerPortfolioMacAgentTest.pollOnce(
      new URL(ORIGIN),
      "sydecar",
      authorization,
      useBrowser,
    );
    await vi.waitFor(() => expect(useBrowser).toHaveBeenCalledOnce());
    expect(await portfolios.requestRun(SUBJECT, "sydecar")).toMatchObject({
      status: "running",
    });
    expect((await leaseUpdate(authorization)).run).toBeNull();
    finishCleanup();
    await expect(result).rejects.toThrow("unexpected_failure");
    expect(await portfolios.getOverview(SUBJECT, "sydecar")).toMatchObject({
      status: "needs_attention",
      errorCode: "unexpected_failure",
    });
  });

  it("discovers a queued reconnect within a minute without writing on every check", async () => {
    const { measured, clock, authorizations, reconnects } = await fixture();
    const authorization = authorizations.get("tokenfolio")!;
    await leaseProviderBrowserSession(authorization, "tokenfolio");
    const before = measured.changes();
    clock.now += 1_000;
    await leaseProviderBrowserSession(authorization, "tokenfolio");
    expect(measured.changes()).toBe(before);
    const controller = new AbortController();
    let requestedAt = 0;
    let foundAt = 0;
    await runProviderAgentPolling({
      checkReconnect: async () => {
        const result = await leaseProviderBrowserSession(
          authorization,
          "tokenfolio",
        );
        if (result.session !== null) {
          foundAt = clock.now;
          controller.abort();
          return "handled";
        }
        return "idle";
      },
      checkUpdates: async () => {
        await leaseUpdate(authorization);
      },
      updateIntervalMs:
        __providerPortfolioMacAgentTest.queuedUpdatePollIntervalMs,
      onError: (error) => {
        throw error;
      },
      now: () => clock.now,
      sleep: async (milliseconds) => {
        requestedAt = ++clock.now;
        await reconnects.create(SUBJECT, "tokenfolio");
        clock.now += milliseconds - 1;
      },
      signal: controller.signal,
    });
    expect(foundAt - requestedAt).toBeGreaterThan(0);
    expect(foundAt - requestedAt).toBeLessThanOrEqual(60_000);
  });

  it.each([401, 503])(
    "bounds an entire day of HTTP %s failures and recovers on the next successful check",
    async (status) => {
      let now = START;
      let requests = 0;
      let recovered = false;
      const controller = new AbortController();
      const authorization: MacAgentAuthorization = {
        version: 1,
        target: "angellist",
        apiOrigin: ORIGIN,
        token: `keel_agent_v1_${"a".repeat(43)}`,
      };
      vi.stubGlobal("fetch", () => {
        requests++;
        return Promise.resolve(
          Response.json(
            now < START + DAY_MS
              ? { error: "synthetic outage" }
              : {
                  version: 1,
                  provider: "angellist",
                  serverTime: new Date(now).toISOString(),
                  session: null,
                },
            { status: now < START + DAY_MS ? status : 200 },
          ),
        );
      });
      await runProviderAgentPolling({
        checkReconnect: async () => {
          await leaseProviderBrowserSession(authorization, "angellist");
          return "idle";
        },
        checkUpdates: () => {
          recovered = true;
          controller.abort();
          return Promise.resolve();
        },
        updateIntervalMs: DAY_MS,
        onError: (error) =>
          error instanceof MacAgentAccessError ? "authorization" : "retryable",
        now: () => now,
        sleep: (milliseconds) => {
          now += milliseconds;
          return Promise.resolve();
        },
        signal: controller.signal,
      });
      expect(requests).toBeLessThanOrEqual(105);
      expect(now - START - DAY_MS).toBeLessThanOrEqual(15 * 60_000);
      expect(recovered).toBe(true);
    },
  );

  it.each(["tokenfolio", "sydecar"] as const)(
    "discovers a manual %s update within its existing one-minute target",
    async (provider) => {
      const { clock, authorizations, portfolios } = await fixture();
      const authorization = authorizations.get(provider)!;
      const controller = new AbortController();
      let requestedAt = 0;
      let foundAt = 0;
      await runProviderAgentPolling({
        checkReconnect: () => Promise.resolve("idle"),
        checkUpdates: async () => {
          if ((await leaseUpdate(authorization)).run !== null) {
            foundAt = clock.now;
            controller.abort();
          }
        },
        updateIntervalMs:
          __providerPortfolioMacAgentTest.queuedUpdatePollIntervalMs,
        onError: (error) => {
          throw error;
        },
        now: () => clock.now,
        sleep: async (milliseconds) => {
          if (requestedAt === 0) {
            requestedAt = clock.now + 1;
            await portfolios.requestRun(SUBJECT, provider);
          }
          clock.now += milliseconds;
        },
        signal: controller.signal,
      });
      expect(foundAt - requestedAt).toBeGreaterThan(0);
      expect(foundAt - requestedAt).toBeLessThanOrEqual(60_000);
    },
  );

  it.each(["forward", "backward"] as const)(
    "keeps update and renewal deadlines when the host clock moves %s",
    async (direction) => {
      const { clock, authorizations } = await fixture();
      const authorization = authorizations.get("sydecar")!;
      const rejected = {
        ...authorization,
        token: authorizations.get("tokenfolio")!.token,
      };
      const controller = new AbortController();
      const updates: number[] = [];
      const renewals: number[] = [];
      const minute = 60_000;
      const hour = 60 * minute;
      // Only the client wall clock jumps. The repository clock tracks elapsed time.
      vi.useFakeTimers({ toFake: ["Date", "performance"], now: START });
      try {
        await runProviderAgentPolling({
          checkReconnect: () => Promise.resolve("idle"),
          checkUpdates: async () => {
            updates.push(clock.now - START);
            await leaseUpdate(
              direction === "forward" ? rejected : authorization,
            );
          },
          updateIntervalMs:
            __providerPortfolioMacAgentTest.queuedUpdatePollIntervalMs,
          checkSessionRenewal: async () => {
            renewals.push(clock.now - START);
            await __providerPortfolioMacAgentTest.checkSessionRenewal(
              new URL(ORIGIN),
              authorization,
            );
          },
          onError: (error) => {
            if (error instanceof MacAgentAccessError && direction === "forward")
              return "authorization";
            throw error;
          },
          sleep: (ms) => {
            if (clock.now === START) {
              vi.setSystemTime(
                START + (direction === "forward" ? hour : -hour),
              );
            }
            vi.advanceTimersByTime(ms);
            clock.now += ms;
            if (clock.now > START + hour) controller.abort();
            return Promise.resolve();
          },
          signal: controller.signal,
        });
      } finally {
        vi.useRealTimers();
      }
      expect(updates[1]).toBe(direction === "forward" ? 15 * minute : minute);
      expect(renewals).toEqual([0, hour]);
    },
  );

  it("keeps recovery responsive when only update checks fail all day", async () => {
    let now = START;
    let reconnects = 0;
    let updates = 0;
    const controller = new AbortController();
    await runProviderAgentPolling({
      checkReconnect: () => {
        reconnects++;
        return Promise.resolve("idle");
      },
      checkUpdates: () => {
        updates++;
        return Promise.reject(new Error("synthetic provider browser failure"));
      },
      updateIntervalMs: 60_000,
      onError: () => "retryable",
      now: () => now,
      sleep: (milliseconds) => {
        expect(milliseconds).toBeLessThanOrEqual(60_000);
        now += milliseconds;
        if (now >= START + DAY_MS) controller.abort();
        return Promise.resolve();
      },
      signal: controller.signal,
    });
    expect(reconnects).toBeLessThanOrEqual(1_440);
    expect(updates).toBeLessThanOrEqual(105);
    expect(reconnects + updates).toBeLessThanOrEqual(1_545);
  });

  it("resets failure backoff after success and checks updates immediately after reconnect", async () => {
    let now = START;
    const events: string[] = [];
    const delays: number[] = [];
    const controller = new AbortController();
    let tick = 0;
    await runProviderAgentPolling({
      checkReconnect: () => {
        tick++;
        events.push(`reconnect:${tick}`);
        if ([1, 2, 4, 6].includes(tick)) {
          return Promise.reject(new Error("synthetic outage"));
        }
        return Promise.resolve(tick === 5 ? "connected" : "idle");
      },
      checkUpdates: () => {
        events.push(`update:${tick}`);
        return Promise.resolve();
      },
      updateIntervalMs: DAY_MS,
      onError: () => "retryable",
      now: () => now,
      sleep: (milliseconds) => {
        delays.push(milliseconds);
        now += milliseconds;
        if (tick === 6) controller.abort();
        return Promise.resolve();
      },
      signal: controller.signal,
    });
    expect(delays).toEqual([60_000, 120_000, 60_000, 60_000, 60_000, 60_000]);
    expect(events).toEqual([
      "reconnect:1",
      "reconnect:2",
      "reconnect:3",
      "update:3",
      "reconnect:4",
      "reconnect:5",
      "update:5",
      "reconnect:6",
    ]);
  });
});

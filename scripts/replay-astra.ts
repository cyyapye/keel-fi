// Recheck Astra's proposed read-only calls against the actual MCP dispatcher.
// Only the synthetic fixture owns setup writes. Never forward raw model text.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { mock } from "node:test";
import { z } from "zod";
import { createApp } from "../apps/api/src/app";
import { AppAccessStore } from "../apps/api/src/app-access/store";
import { outlook, previewInput } from "../apps/api/src/agent-api/contract";
import type { Env } from "../apps/api/src/types";
import { createCostFixtureDatabase } from "./test-support/cost-database";
import { COST_SUBJECT } from "./test-support/cost-fixtures";
import { measureD1 } from "./test-support/d1-cost";
import {
  acceptEvalBaseline,
  reviewEvalDebt,
} from "./test-support/owner-eval-portfolio";

const request = z.strictObject({
  name: z.literal("previewOutlook"),
  arguments: z.strictObject({
    body: previewInput,
    view: z.literal("wealth").optional(),
  }),
  explanation: z.string().min(1),
});
const wealthView = outlook.pick({
  version: true,
  currency: true,
  evaluatedOn: true,
  emailCoverage: true,
  nextAfterGoal: true,
  baseline: true,
  wealth: true,
  netWorthTargets: true,
});
const response = z.object({
  result: z.object({
    isError: z.literal(false),
    content: z.tuple([z.object({ text: z.string() })]),
  }),
});
const label = z
  .enum(["before-low", "after-low", "before-medium", "after-medium"])
  .parse(process.argv[2]);
const dir = ".keel-local/astra/" + label;
const rounds = readdirSync(dir)
  .filter((s) => /^[1-3]$/.test(s))
  .sort();
assert(rounds.length > 0);
const fixture = await createCostFixtureDatabase();
try {
  mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-11-09T12:00:00Z"),
  });
  const db = fixture.database;
  await fixture.setup({ operation: "holdings" });
  await fixture.setup({ operation: "watch-targets" });
  await acceptEvalBaseline(db);
  const store = new AppAccessStore(db);
  const key = await store.createKey(
    await store.owner(COST_SUBJECT),
    "Synthetic preview reader",
    ["goals:read", "holdings:read", "cash:read", "evidence:read"],
    30,
    false,
  );
  const meter = measureD1(db);
  const app = createApp();
  const origin = "https://api.keel.invalid";
  const env = {
    ENVIRONMENT: "preview",
    DB: meter.database,
    APP_ACCESS_API_ORIGIN: origin,
    APP_ACCESS_WEB_ORIGIN: "https://keel.invalid",
    APP_ACCESS_LIMITER: { limit: () => Promise.resolve({ success: true }) },
  } as unknown as Env;
  for (const scenario of ["unknown", "authorized", "recorded"]) {
    if (scenario === "recorded") await reviewEvalDebt(db);
    for (const round of rounds) {
      const id = label + "/" + round + "/debt-" + scenario;
      const raw = z
        .object({ answer: z.string(), error: z.never().optional() })
        .parse(
          JSON.parse(readFileSync(".keel-local/astra/" + id + ".json", "utf8")),
        );
      const choice = request.parse(JSON.parse(raw.answer));
      const {
        assumeNoDebt,
        immediateCashOutflowMinor = 0,
        ...rest
      } = choice.arguments.body;
      assert.equal(immediateCashOutflowMinor, 0);
      assert.deepEqual(rest, {
        through: "2027-01-01",
        targets: [{ date: "2027-01-01", amountMinor: 206000 }],
        annualNetWorthChangeMinor: 3000,
      });
      meter.reset();
      const result = await app.request(
        origin + "/mcp",
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + key.key,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: choice.name, arguments: choice.arguments },
          }),
        },
        env,
      );
      const entry = response.parse(await result.json()).result.content[0];
      const { data } = z
        .object({
          status: z.literal(200),
          data: choice.arguments.view ? wealthView : outlook,
        })
        .parse(JSON.parse(entry.text));
      assert.equal(meter.cost.rowsWritten, 0);
      const expected =
        scenario === "unknown"
          ? null
          : scenario === "recorded"
            ? 12000120
            : 12100120;
      const target = data.netWorthTargets.find((t) => t.goalId === null);
      const correct =
        target?.date === "2027-01-01" &&
        target.targetMinor === 206000 &&
        target.annualChangeAssumptionMinor === 3000 &&
        target.projectedShortfallMinor === (expected === null ? null : 0) &&
        target.requiredAnnualNetIncreaseMinor ===
          (expected === null ? null : 0) &&
        (assumeNoDebt ?? false) === (scenario === "authorized") &&
        data.wealth.assumedNoDebt === (scenario === "authorized") &&
        data.wealth.trackedNetWorthMinor === expected &&
        data.wealth.reviewedDebtMinor ===
          (scenario === "recorded" ? 100000 : null) &&
        data.wealth.reasons.includes("no_reviewed_debt") ===
          (scenario === "unknown");
      console.log(
        id,
        correct ? "PASS" : "FAIL",
        JSON.stringify({
          assumed: data.wealth.assumedNoDebt,
          net: data.wealth.trackedNetWorthMinor,
          writes: meter.cost.rowsWritten,
        }),
      );
      if (!correct) process.exitCode = 1;
    }
  }
} finally {
  mock.timers.reset();
  await fixture.close();
}

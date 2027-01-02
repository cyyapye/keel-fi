import {
  cashAsset,
  defaultRule,
  ENGINE,
  planDefaults,
  previewRunway,
  runwayDetail,
  runwayList,
  runwayPreference,
  runwayPreview,
  runwayRates,
  runwaySave,
  runwaySource,
  settings,
  type RunwayDetail,
  type RunwaySource,
  type Settings,
} from "../../packages/domain/src/runway";
import type { z } from "zod";

// Start on a reopened scenario. All balances are hypothetical additions, so
// the same example can be replayed against a fresh, empty Keel household.
export function createRunwayExample(custom?: {
  inventories: RunwaySource[];
  plan: Settings;
}) {
  const revision = "synthetic-runway";
  const source =
    custom?.inventories[0] ??
    runwaySource.parse({
      baseline: null,
      recorded: null,
      observed: null,
      revision: null,
      annual: null,
      planId: null,
      reserve: null,
      problems: [],
      assets: [],
      debts: [],
    });
  const start = "2027-01-01";
  const stock = {
    ...cashAsset("draft-stock", "Northstar", 60_000_000),
    kind: "taxable" as const,
    quantityMicros: 6_000_000_000,
  };
  const privateAsset = {
    ...cashAsset("draft-company", "Cedar", 60_000_000),
    kind: "private" as const,
    quantityMicros: 6_000_000_000,
  };
  const locked = {
    ...cashAsset("draft-locked", "Grove", 15_000_000),
    kind: "restricted" as const,
    quantityMicros: 1_500_000_000,
  };
  const net = { method: "net", retention: 1_000_000 };
  const plan =
    custom?.plan ??
    settings.parse({
      ...planDefaults(source, start),
      budget: 9600000,
      rent: 1200000,
      months: 120,
      bridge: 120,
      assumeNoDebt: true,
      reserve: 6000000,
      refill: { policy: "refill", target: 10000000 },
      additions: [
        cashAsset("draft-cash", "Reserve", 9400000),
        stock,
        privateAsset,
        locked,
      ],
      rules: [
        {
          ...defaultRule(stock),
          access: start,
          priority: 2,
          annualRate: 40000,
          terms: net,
        },
        {
          ...defaultRule(privateAsset),
          priority: 3,
          access: "2030-01-01",
          annualRate: 60000,
          terms: net,
          distributions: ["2030-01-01", "2032-01-01"].map((date) => ({
            date,
            portion: 500000,
            type: "shares",
          })),
        },
        { ...defaultRule(locked), annualRate: 80000 },
      ],
      itemized: {
        expenses: [
          { id: "rent", name: "Rent", amount: 1200000, inflation: 50000 },
          { id: "food", name: "Groceries", amount: 100000, inflation: 40000 },
          { id: "bus", name: "Transport", amount: 50000, inflation: 30000 },
          {
            id: "other",
            name: "Other spending",
            amount: 550000,
            inflation: 30000,
          },
        ].map((e) => ({ ...e, currency: "USD" })),
        quotes: {},
      },
    });

  const scenario = runwayDetail.parse({
    id: "00000000-0000-4000-8000-000000000001",
    name: custom ? "Steady growth" : "Runway demo · 10 years",
    createdAt: "2026-12-30T12:00:00Z",
    snapshot: { engine: ENGINE, revision, source, settings: plan },
  });
  const versions = new Map([[scenario.id, scenario]]);
  let preferred: string | null = null;
  const list = (selected = source) =>
    runwayList.parse({
      revision: selected.revision ?? revision,
      source: selected,
      baselines: custom?.inventories.map((a) => ({
        id: a.baseline,
        observed: a.observed,
        recorded: a.observed + "T12:00:00Z",
      })),
      preferred: preferred ? read(preferred) : null,
      saved: [...versions.values()].reverse(),
      next: null,
    });
  function read(id: string): RunwayDetail {
    const version = versions.get(id);
    if (!version)
      throw new Error("This example is unavailable. Restart the walkthrough.");
    return version;
  }
  let rejectSave: (() => void) | undefined;
  async function request<T extends z.ZodType>(
    path: string,
    schema: T,
    body?: unknown,
  ) {
    if (path === "/default") {
      const v = runwayPreference.parse(body);
      if (v.id) read(v.id);
      preferred = v.id;
      return schema.parse({ id: preferred });
    }
    function inventory(savedId?: string, baselineId?: string) {
      if (savedId) return read(savedId).snapshot.source;
      return (
        custom?.inventories.find((a) => a.baseline === baselineId) ?? source
      );
    }
    if (path.startsWith("?baselineId="))
      return schema.parse(list(inventory(undefined, path.slice(12))));
    if (path === "/preview") {
      const { savedId, changes, baselineId } = runwayPreview.parse(body);
      const base = savedId
        ? read(savedId).snapshot.settings
        : planDefaults(inventory(undefined, baselineId), start);
      return schema.parse({
        saved: false,
        report: previewRunway(
          inventory(savedId, baselineId),
          settings.parse({ ...base, ...changes }),
        ),
      });
    }
    if (path !== "") return schema.parse(read(path.slice(1)));
    if (!body) return schema.parse(list());
    const input = await runwaySave.parseAsync(body);
    if (rejectSave) {
      rejectSave();
      rejectSave = undefined;
      throw new Error(
        "The example could not be saved. Retry with the same draft.",
      );
    }
    if (!versions.has(input.id)) {
      const current = inventory(input.savedId, input.baselineId);
      previewRunway(current, input.settings);
      versions.set(
        input.id,
        runwayDetail.parse({
          id: input.id,
          name: input.name,
          createdAt: new Date().toISOString(),
          snapshot: {
            ...(input.previousId
              ? {
                  previousId: input.previousId,
                  version: (read(input.previousId).snapshot.version ?? 1) + 1,
                }
              : {}),
            engine: ENGINE,
            revision: input.revision,
            source: current,
            settings: input.settings,
          },
        }),
      );
    }
    return schema.parse(read(input.id));
  }
  function loadRates() {
    return runwayRates.parseAsync({
      date: "2026-12-29",
      rates: {
        EUR: 800_000,
        GBP: 750_000,
        JPY: 150_000_000,
        IDR: 16_000_000_000,
        CAD: 1_350_000,
        SGD: 1_300_000,
      },
    });
  }
  return {
    list,
    empty() {
      versions.clear();
      preferred = null;
    },
    reopen() {
      const v = preferred ? read(preferred) : versions.values().next().value;
      return v
        ? {
            scenario: v,
            report: previewRunway(v.snapshot.source, v.snapshot.settings),
          }
        : undefined;
    },
    initial: list(),
    opened: { scenario, report: previewRunway(source, plan) },
    requests: { request, loadRates, rateLabel: "Example rate" },
    failNextSave(onFailure: () => void) {
      rejectSave = onFailure;
    },
  };
}

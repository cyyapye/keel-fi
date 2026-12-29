import { expect, it } from "vitest";
import { prioritizeCostFiles } from "./ci-test-sequencer";
import { prove } from "./test-support/prove";

it("starts costly fixtures early without dropping, duplicating or mutating discovered specifications", ({
  task,
}) => {
  const files = [
    { moduleId: "/synthetic/scripts/new.test.ts", project: "one" },
    { moduleId: "/synthetic/scripts/purchase-details-d1-cost.test.ts" },
    { moduleId: "/synthetic/scripts/provider-agent-d1-cost.test.ts" },
    { moduleId: "/synthetic/scripts/new.test.ts", project: "two" },
    { moduleId: "/synthetic/scripts/renamed-investments-d1-cost.test.ts" },
    { moduleId: "/synthetic/scripts/new-d1-cost.test.ts" },
    { moduleId: "/synthetic/scripts/provider-agent-usage.test.ts" },
    { moduleId: "/synthetic/scripts/runtime-work-inventory.test.ts" },
    { moduleId: "/synthetic/scripts/cash-request-d1-cost.test.ts" },
    { moduleId: "/synthetic/packages/database/src/cash-accounts.test.ts" },
    {
      moduleId:
        "/synthetic/scripts/automatic-investment-review-d1-cost.test.ts",
    },
    { moduleId: "/synthetic/apps/api/src/position-routes.test.ts" },
    { moduleId: "/synthetic/packages/database/src/position-purchases.test.ts" },
    { moduleId: "/synthetic/scripts/cash-balance-history-cost.test.ts" },
    { moduleId: "/synthetic/scripts/new-cost.test.ts" },
  ];
  const original = [...files];
  const ordered = prioritizeCostFiles(files);
  expect(ordered).toEqual([
    files[7],
    files[10],
    files[9],
    files[8],
    files[11],
    files[6],
    files[5],
    files[14],
    files[2],
    files[4],
    files[1],
    files[13],
    files[0],
    files[3],
    files[12],
  ]);
  expect(files).toEqual(original);
  expect(new Set(ordered)).toEqual(new Set(files));

  // Start the long sync fixture in the first three slots even when
  // discovery returns the small SQLite and API files first.
  const sync = {
    moduleId: "/synthetic/scripts/investment-history-sync.test.ts",
  };
  const history = { moduleId: "/synthetic/scripts/investment-history.test.ts" };
  const small = { moduleId: "/synthetic/apps/api/src/portfolio-watch.test.ts" };
  const activity = prioritizeCostFiles([
    small,
    { moduleId: "/synthetic/scripts/manual-holdings-d1-cost.test.ts" },
    { moduleId: "/synthetic/scripts/portfolio-watch-activity.test.ts" },
    { moduleId: "/synthetic/scripts/purchase-details-d1-cost.test.ts" },
    history,
    sync,
  ]);
  prove(
    { task },
    "History sync waits behind the short activity suites",
    "The file sequencer controls admission before Vitest assigns its three workers",
    activity.indexOf(sync),
    4,
    (slot) => {
      expect(slot).toBeGreaterThanOrEqual(0);
      expect(slot).toBeLessThan(3);
    },
  );
  expect(activity).toContain(history);
  expect(activity.indexOf(history)).toBeLessThan(activity.indexOf(small));
});

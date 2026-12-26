import assert from "node:assert/strict";
import { prove } from "../scripts/test-support/prove";
import { waitForView } from "./stateful-view";
import type { Locator } from "@playwright/test";
import { test, expect, type Page } from "./api-mocked-test";
import {
  alphaFixture,
  emptyPrivateExposureReviews,
  emptyPortfolioBaseline,
} from "./holdings-detail-fixtures";
import { investmentHoldingsViewFor } from "./investment-holdings-fixtures";
import { routeHoldingsPage } from "./holdings-page-fixtures";
import { expectStableCapture, saveReviewImage } from "./stable-capture";
import {
  historyPositionId,
  historyReconciliation,
  historyActivity,
  historyLots,
} from "./investment-history-fixtures";

async function mobileGeometry(
  page: Page,
  feature: ReturnType<Page["getByRole"]>,
  mobile: boolean,
) {
  if (!mobile) return;
  const controls = await feature
    .locator("button:visible")
    .evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          height: rect.height,
          width: rect.width,
          left: rect.left,
          right: rect.right,
        };
      }),
    );
  const width = page.viewportSize()!.width;
  expect(controls.every((rect) => rect.height >= 44 && rect.width >= 44)).toBe(
    true,
  );
  expect(controls.every((rect) => rect.left >= 0 && rect.right <= width)).toBe(
    true,
  );
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
}

async function openHolding(page: Page, plan = false) {
  await page.clock.setFixedTime(new Date("2026-11-12T12:00:00Z"));
  const original = alphaFixture.holdings.find(
    (h) => h.id === historyPositionId,
  )!;
  const holdings = [
    {
      ...original,
      administratorNavMinor: 1980000,
      realizedValueMinor: 90000,
      reportedValueObservedOn: "2026-11-09",
      quantityMicros: 110_000_000,
      costBasisMinor: plan ? null : 1300000,
      ownerLabel: plan ? "Demo retirement plan" : original.ownerLabel,
      effectiveDate: "2026-11-10",
      retrievedAt: "2026-11-11T06:00:00Z",
    },
  ];
  await page.route("**/api/alpha", (route) =>
    route.fulfill({ json: { ...alphaFixture, holdings } }),
  );
  await routeHoldingsPage(page, {
    householdName: alphaFixture.dashboard.householdName,
    holdings,
    investmentHoldings: investmentHoldingsViewFor(holdings),
    acceptedCashAccounts: [],
    pendingImports: [],
  });
  await page.route("**/api/investment-holdings", (route) =>
    route.fulfill({ json: investmentHoldingsViewFor(holdings) }),
  );
  await page.route("**/api/investment-connections", (route) =>
    route.fulfill({
      json: { version: 1, configured: true, connections: [], errorCode: null },
    }),
  );
  await page.route("**/api/private-exposure-reviews", (route) =>
    route.fulfill({ json: emptyPrivateExposureReviews }),
  );
  await page.route("**/api/holding-imports", (route) =>
    route.fulfill({ json: [] }),
  );
  await page.route("**/api/portfolio-baseline", (route) =>
    route.fulfill({ json: emptyPortfolioBaseline }),
  );
  await page.goto("/holdings");
  await waitForView(page, ".exposure-group");
  const group = page.locator(".exposure-group").first();
  await group.locator(".exposure-group__summary").click();
  await group
    .getByRole("link", { name: /holding details(?: in .+)?$/u })
    .click();
  const feature = page.getByRole("region", {
    name: "Investment activity and tax lots",
  });
  await expect(
    feature.getByText(
      "Keel can’t verify which trades are included in the reported shares.",
    ),
  ).toBeVisible();
  await expect(
    feature.getByRole("button", { name: "Reconciliation unknown" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Position summary" }),
  ).toContainText("110");
  return feature;
}

async function expectAlternatingSummaries(group: Locator) {
  const buttons = group.locator(".investment-history__record-trigger");
  const shade = await buttons
    .first()
    .evaluate((button) => getComputedStyle(button).backgroundColor);
  await expect(buttons.nth(1)).not.toHaveCSS("background-color", shade);
}

function sourceAnchor(control: Locator) {
  return control.evaluate((button) => {
    const rect = button.getBoundingClientRect();
    const row = button.closest('[role="listitem"]')!.getBoundingClientRect();
    return [Math.round(rect.left), Math.round(rect.top - row.top)];
  });
}

test("inspects source-backed activity, remaining lots and account-only events without changing holdings", async ({
  page,
}, testInfo) => {
  const calls: string[] = [];
  await page.route("**/api/v1/investment-reconciliation?*", (route) =>
    route.fulfill({ json: historyReconciliation }),
  );
  await page.route("**/api/v1/investment-transactions?*", (route) => {
    const q = new URL(route.request().url()).searchParams;
    calls.push(q.toString());
    expect(q.get("readContextId")).toBe(historyActivity.context.readContextId);
    const accountFee = {
      ...historyActivity.items[0]!,
      id: "synthetic-account-fee",
      providerTransactionId: "synthetic-fee",
      positionId: null,
      securityId: null,
      securityName: null,
      ticker: null,
      type: "fee",
      subtype: "account fee",
      quantityMicros: 0,
      unitPriceMicros: 0,
      feesMinor: null,
      cashDeltaMinor: -500,
      revision: 1,
      previous: null,
    };
    let items = q.has("accountId")
      ? [...historyActivity.items, accountFee]
      : historyActivity.items;
    if (q.get("type")) items = items.filter((t) => t.type === q.get("type"));
    if (q.get("from"))
      items = items.filter((t) => t.postedOn >= q.get("from")!);
    return route.fulfill({ json: { ...historyActivity, items } });
  });
  await page.route("**/api/v1/tax-lots?*", (route) => {
    const q = new URL(route.request().url()).searchParams;
    expect(q.get("readContextId")).toBe(historyLots.context.readContextId);
    return route.fulfill({
      json: {
        ...historyLots,
        items:
          q.get("sort") === "oldest"
            ? [...historyLots.items].reverse()
            : historyLots.items,
      },
    });
  });
  const feature = await openHolding(page);
  await page
    .getByRole("button", { name: "Sources & history", exact: true })
    .click();
  await expect(page.locator(".holding-brokerage-report time")).toHaveAttribute(
    "datetime",
    "2026-11-10",
  );
  const market = page.getByRole("region", { name: "Position summary" });
  await expect(
    market.getByLabel("Unrealized return +52.3%", { exact: true }),
  ).toBeVisible();
  await expect(market.locator("time")).toHaveAttribute(
    "datetime",
    "2026-11-09",
  );
  const calculation = page.getByRole("button", {
    name: "Calculation",
    exact: true,
  });
  const expectCalculationBelowMetrics = async () => {
    const summaryBox = await market.boundingBox();
    const controlBox = await calculation.boundingBox();
    expect(controlBox!.y).toBeGreaterThanOrEqual(
      summaryBox!.y + summaryBox!.height - 1,
    );
  };
  await expectCalculationBelowMetrics();
  await calculation.click();
  await expect(
    page.getByText("Unrealized return", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("$6,800.00 gain ÷ $13,000.00 cost basis = +52.3%", {
      exact: true,
    }),
  ).toBeVisible();
  await expectCalculationBelowMetrics();
  await calculation.click();
  await expect(
    page.getByRole("button", { name: "Add value evidence" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Other valuations" }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Sources & history", exact: true })
    .click();
  await expect(
    page.getByText("Unrealized return", { exact: true }),
  ).toHaveCount(0);
  const initialSummary = await page.locator(".holding-summary").textContent();
  await expect(
    feature.getByText("Buy 40 shares", { exact: true }),
  ).toBeVisible();
  await expect(
    feature.getByRole("combobox", { name: "Activity type" }),
  ).not.toBeVisible();
  await expectAlternatingSummaries(
    feature.getByRole("list", { name: "Transactions" }),
  );
  const purchase = feature.getByRole("listitem", {
    name: "Buy 40 shares",
    exact: true,
  });
  await expect(purchase).toContainText("−$6,000.00");
  const beside = await purchase
    .locator(".investment-history__record-trigger")
    .evaluate((element) => {
      const identity = element
        .querySelector(".investment-history__record-identity")!
        .getBoundingClientRect();
      const value = element
        .querySelector(".investment-history__record-value")!
        .getBoundingClientRect();
      return value.left >= identity.right - 1;
    });
  expect(beside).toBe(true);
  await purchase.locator('[data-slot="collapsible-trigger"]').click();
  await expect(purchase).toContainText("Previously reported");
  await expect(purchase).toContainText("38 shares");
  await expect(purchase.getByText("Fees", { exact: true })).not.toBeVisible();
  await expect(
    purchase.getByText("synthetic-provider-buy", { exact: true }),
  ).not.toBeVisible();
  await expect(
    purchase.getByText("Execution time", { exact: true }),
  ).not.toBeVisible();
  await mobileGeometry(
    page,
    feature,
    testInfo.project.name === "mobile-chromium",
  );
  await expect(feature).toHaveScreenshot("investment-history-activity.png", {
    stylePath: "e2e/purchase-details.capture.css",
  });
  const readsBeforeSource = calls.length;
  const source = purchase.getByRole("button", { name: "Source", exact: true });
  const back = purchase.getByRole("button", {
    name: "Trade details",
    exact: true,
  });
  const anchor = await sourceAnchor(source);
  await source.click();
  await expect(back).toBeFocused();
  expect(await sourceAnchor(back)).toEqual(anchor);
  await expect(
    purchase.getByText("synthetic-provider-buy", { exact: true }),
  ).toBeVisible();
  await expect(purchase.getByText("$0.00", { exact: true })).toBeVisible();
  await expect(
    purchase.getByText("Execution time", { exact: true }),
  ).toBeVisible();
  await expect(
    purchase.getByText("Not provided", { exact: true }),
  ).toBeVisible();
  await mobileGeometry(
    page,
    feature,
    testInfo.project.name === "mobile-chromium",
  );
  await expect(feature).toHaveScreenshot("investment-history-source.png", {
    stylePath: "e2e/purchase-details.capture.css",
  });
  await back.click();
  await expect(source).toBeFocused();
  expect(await sourceAnchor(source)).toEqual(anchor);
  expect(calls.length).toBe(readsBeforeSource);
  prove(
    testInfo,
    "Returning from Source reloads transactions for the same holding",
    "The browser observes all requests during disclosure navigation",
    calls.length - readsBeforeSource,
    1,
    (extraReads) => {
      assert.equal(extraReads, 0);
    },
  );
  await feature.getByRole("button", { name: "Filter", exact: true }).click();
  await feature.getByRole("combobox", { name: "Activity type" }).click();
  await page.getByRole("option", { name: "Purchases", exact: true }).click();
  await feature.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(
    feature.getByRole("button", { name: "Filter · 1", exact: true }),
  ).toBeFocused();
  await expect(
    feature.locator(".investment-history__record:visible"),
  ).toHaveCount(1);
  await expect(page).toHaveScreenshot("investment-history-holding-detail.png", {
    fullPage: true,
    stylePath: "e2e/purchase-details.capture.css",
  });
  const lots = feature.getByRole("tab", { name: "Tax lots", exact: true });
  const activityTab = feature.getByRole("tab", {
    name: "Activity",
    exact: true,
  });
  for (
    let step = 0;
    step < 60 &&
    !(await activityTab.evaluate(
      (element) => element === document.activeElement,
    ));
    step++
  )
    await page.keyboard.press("Tab");
  await expect(activityTab).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(lots).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    feature.getByText("110 of 110 reported shares covered by lots.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    feature.locator(".investment-history__record:visible").first(),
  ).toContainText("Nov 6");
  await expect(
    feature.getByRole("combobox", { name: "Sort tax lots" }),
  ).toContainText("Highest basis per share");
  await mobileGeometry(
    page,
    feature,
    testInfo.project.name === "mobile-chromium",
  );
  await expectAlternatingSummaries(
    feature.getByRole("list", { name: "Remaining lots" }),
  );
  await expect(feature).toHaveScreenshot("investment-history-lots.png", {
    stylePath: "e2e/purchase-details.capture.css",
  });
  await feature.getByRole("combobox", { name: "Sort tax lots" }).click();
  await page
    .getByRole("option", { name: "Oldest acquisition", exact: true })
    .click();
  await expect(
    feature.locator(".investment-history__record:visible").first(),
  ).toContainText("Jun 10");
  await feature
    .getByRole("button", { name: "Account activity", exact: true })
    .click();
  await expect(
    feature.getByRole("tab", {
      name: "Account activity",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    feature.getByRole("tab", { name: "Tax lots", exact: true }),
  ).toHaveCount(0);
  await expect(feature.getByText("Fee", { exact: true })).toBeVisible();
  await mobileGeometry(
    page,
    feature,
    testInfo.project.name === "mobile-chromium",
  );
  await page.mouse.move(0, 0);
  await expect(feature).toHaveScreenshot("investment-history-account.png", {
    stylePath: "e2e/purchase-details.capture.css",
  });
  await feature.getByRole("button", { name: "Filter", exact: true }).click();
  await feature.getByRole("button", { name: "From", exact: true }).click();
  await page
    .getByRole("button", { name: "Tuesday, November 10, 2026", exact: true })
    .click();
  await feature.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(
    feature.getByText("Buy 40 shares · SYN", { exact: true }),
  ).toHaveCount(0);
  expect(calls.some((q) => q.includes("accountId="))).toBe(true);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
  await expect(page.locator(".holding-summary")).toHaveText(initialSummary!);
});

test("separates dated plan estimates from broker lots and rejects a different snapshot", async ({
  page,
}, testInfo) => {
  const context = {
    ...historyLots.context,
    holdingsSnapshotId: "synthetic-plan-snapshot",
  };
  await page.route("**/api/v1/investment-reconciliation?*", (route) =>
    route.fulfill({ json: { ...historyReconciliation, context } }),
  );
  await page.route("**/api/v1/investment-transactions?*", (route) =>
    route.fulfill({ json: { ...historyActivity, context, items: [] } }),
  );
  let reads = 0;
  await page.route("**/api/v1/tax-lots?*", (route) => {
    expect(
      new URL(route.request().url()).searchParams.get("readContextId"),
    ).toBe(context.readContextId);
    reads++;
    const refreshed = reads === 3 || reads === 6;
    const extra = reads === 6 ? 120 : 1;
    const blocked = reads === 4 || reads === 5;
    return route.fulfill({
      json: {
        context:
          reads !== 2
            ? context
            : { ...context, holdingsSnapshotId: "earlier-snapshot" },
        nextAfter: null,
        items: [],
        coverage: {
          status: "unavailable",
          reason: "not_provided",
          reportedQuantityMicros: refreshed
            ? 110_000_000 + extra * 1_000_000
            : 110_000_000,
          estimateStatus:
            blocked || reads === 7
              ? reads === 4
                ? "needs_review"
                : "incomplete_activity"
              : undefined,
          coveredQuantityMicros: null,
          knownBasisMinor: null,
          allBasisKnown: false,
        },
        estimate: blocked
          ? undefined
          : {
              refresh: refreshed
                ? {
                    source: "plaid_activity",
                    policy: "single_fund_plan_v1",
                    asOf: "2026-11-16",
                    evidenceId: "synthetic-plaid-activity",
                    quantityMicros: 110_000_000 + extra * 1_000_000,
                    costBasisMinor: Number(
                      1_295_617n +
                        10_000n * BigInt(extra) +
                        (BigInt(extra) * BigInt(extra - 1)) / 2n,
                    ),
                    estimatedLotCount: 3 + extra,
                    feeSales: 1,
                    additionalActivityCount: extra,
                    matchesStatementSnapshot: false,
                  }
                : undefined,
              summary: {
                source: "fidelity_netbenefits",
                ticker: "SYN",
                asOf: "2026-11-10",
                firstPurchaseOn: "2026-02-01",
                lastActivityOn: "2026-11-06",
                dateOffsetDays: 1,
                activityCount: 5,
                feeSales: 1,
                estimatedLotCount: 3,
                quantityMicros: 110_000_000,
                costBasisMinor: 1_295_617,
                evidenceId: "synthetic-plan-statement",
                importedAt: "2026-11-12T05:00:00Z",
                method: "proportional_fee_sales_v1",
              },
              lots: [
                {
                  origin: "estimated",
                  acquisition: "Exchange In",
                  acquiredOn: "2026-02-01",
                  quantityMicros: 60_000_000,
                  costBasisMinor: 599_999,
                },
                {
                  origin: "estimated",
                  acquisition: "Contribution",
                  acquiredOn: "2026-05-01",
                  quantityMicros: 39_123_456,
                  costBasisMinor: 586_852,
                },
                {
                  origin: "estimated",
                  acquisition: "Dividend",
                  acquiredOn: "2026-10-11",
                  quantityMicros: 10_876_544,
                  costBasisMinor: 108_766,
                },
                ...(refreshed
                  ? Array.from({ length: extra }, (_, index) => ({
                      origin: "estimated",
                      acquisition: "Contribution",
                      acquiredOn: "2026-11-15",
                      quantityMicros: 1_000_000,
                      costBasisMinor: Number(10_000n + BigInt(index)),
                    }))
                  : []),
              ],
            },
      },
    });
  });
  const feature = await openHolding(page, true);
  const summary = page.getByRole("region", { name: "Position summary" });
  await expect(summary).toContainText("Not in broker feed");
  const tab = feature.getByRole("tab", { name: "Tax lots", exact: true });
  await tab.click();
  const list = feature.getByRole("list", { name: "Estimated tax lots" });
  const rows = list.getByRole("listitem", { name: "Estimated tax lot" });
  await expect(rows).toHaveCount(3);
  await expect(feature).toContainText("3 estimated lots");
  await expect(feature).toContainText(
    "Fidelity NetBenefits reported 110 shares and $12,956.17 in total cost basis as of Nov 10, 2026.",
  );
  await expect(feature).toContainText("Sale previews exclude these estimates.");
  await expect(feature).not.toContainText("Reported basis");
  await expect(feature).not.toContainText("covered by lots");
  await expectAlternatingSummaries(list);
  await expect(rows.first()).toContainText("≈39.123456 shares");
  await expect(rows.first()).toContainText("Acquired May 1, 2026");
  await expect(rows.first()).toContainText("≈$150.00/share");
  // Both remaining rows display the same price. Order by the exact ratio.
  prove(
    testInfo,
    "Rounding basis before sorting leaves the older lower-basis lot ahead",
    "The rendered acquisition dates distinguish equal displayed prices",
    await rows.getByText(/^Acquired /).allTextContents(),
    ["Acquired May 1, 2026", "Acquired Feb 1, 2026", "Acquired Oct 11, 2026"],
    (dates) => {
      assert.deepEqual(dates, [
        "Acquired May 1, 2026",
        "Acquired Oct 11, 2026",
        "Acquired Feb 1, 2026",
      ]);
    },
  );
  await expect(rows.nth(1)).toContainText("Oct 11, 2026");
  const capture = async (state: string, target = feature) => {
    await mobileGeometry(
      page,
      feature,
      testInfo.project.name === "mobile-chromium",
    );
    await expectStableCapture(target);
    await saveReviewImage(target, {
      path: testInfo.outputPath(`plan-${state}.png`),
      style: ".topbar, .mobile-nav { visibility: hidden !important; }",
      animations: "disabled",
      scale: "css",
    });
  };
  await capture("summary", summary);
  await capture("lots");
  const first = rows.first().getByRole("button", { name: /39.123456 shares/ });
  for (
    let i = 0;
    i < 5 && !(await first.evaluate((e) => e === document.activeElement));
    i++
  )
    await page.keyboard.press("Tab");
  await expect(first).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(rows.first()).toContainText("Estimated basis");
  await expect(rows.first()).toContainText("$5,868.52");
  await expect(rows.first()).toContainText("Contribution");
  await capture("details");
  const source = rows.first().getByRole("button", { name: "Source" });
  await source.click();
  await expect(
    rows.first().getByText(/Keel allocated shares sold for fees/),
  ).toBeVisible();
  await expect(
    rows.first().getByText("synthetic-plan-statement"),
  ).toBeVisible();
  await capture("source");
  await rows.first().getByRole("button", { name: "Lot details" }).click();
  await expect(rows.first().getByText("$5,868.52")).toBeVisible();
  await feature.getByRole("combobox", { name: "Sort tax lots" }).click();
  await page.getByRole("option", { name: "Oldest acquisition" }).click();
  await expect(rows.first()).toContainText("Feb 1, 2026");
  await expect(rows.nth(1).getByText("$5,868.52")).toBeVisible();
  expect(reads).toBe(1);
  await feature.getByRole("tab", { name: "Activity", exact: true }).click();
  await tab.click();
  await expect(
    feature.getByText("The broker did not provide tax lots."),
  ).toBeVisible();
  await expect(list).toHaveCount(0);
  await expect(feature).not.toContainText("$12,956.17");
  const reopen = async () => {
    await feature.getByRole("tab", { name: "Activity", exact: true }).click();
    await tab.click();
  };
  await reopen();
  await expect(rows).toHaveCount(4);
  await expect(feature).toContainText(
    "Estimated cost basis $13,056.17 for 111 shares",
  );
  await expect(feature).toContainText(
    "Fidelity NetBenefits reported 110 shares",
  );
  await expect(feature).toContainText("Plaid activity through Nov 16, 2026");
  await capture("refresh");
  await rows.last().getByRole("button").click();
  await rows.last().getByRole("button", { name: "Source" }).click();
  await expect(rows.last().getByText("synthetic-plaid-activity")).toBeVisible();
  await expect(rows.last().getByText("synthetic-plan-statement")).toBeVisible();
  await capture("updated-source");
  await reopen();
  await expect(feature).toContainText(
    "Check the latest NetBenefits statement.",
  );
  await expect(list).toHaveCount(0);
  await expect(feature).not.toContainText("$13,056.17");
  await capture("review");
  await reopen();
  await expect(feature).toContainText("Plaid activity is incomplete");
  await capture("incomplete");
  await reopen();
  await expect(feature).toContainText("123 estimated lots");
  await expect(rows).toHaveCount(50);
  const more = feature.getByRole("button", {
    name: "Show more estimated lots",
  });
  await more.click();
  await expect(rows).toHaveCount(100);
  await more.click();
  await expect(rows).toHaveCount(123);
  await expect(more).toHaveCount(0);
  await reopen();
  await expect(feature).toContainText(
    "Showing the statement estimate only. Plaid activity is incomplete",
  );
  await expect(feature).toContainText(
    "Fidelity NetBenefits reported 110 shares",
  );
  await expect(feature).not.toContainText("Plaid activity through");
  await expect(rows).toHaveCount(3);
  await capture("retained");
  expect(reads).toBe(7);
});

test("shows incomplete lot coverage and recovers an expired read without retry loops", async ({
  page,
}, testInfo) => {
  let expired = true,
    partial = false,
    unknownActivity = false,
    emptyActivity = false;
  const activityRequests: URLSearchParams[] = [];
  let releaseInitial!: () => void;
  const initialResponse = new Promise<void>((resolve) => {
    releaseInitial = resolve;
  });
  const context = {
    ...historyActivity.context,
    coverage: {
      ...historyActivity.context.coverage,
      status: "partial" as const,
    },
  };
  await page.route("**/api/v1/investment-reconciliation?*", (route) =>
    route.fulfill({
      json: {
        ...historyReconciliation,
        context,
        status: "insufficient_coverage",
        reason:
          "Captured activity is incomplete and there is no comparable quantity date.",
      },
    }),
  );
  await page.route("**/api/v1/investment-transactions?*", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    activityRequests.push(query);
    if (activityRequests.length === 1) await initialResponse;
    return expired
      ? route.fulfill({
          status: 409,
          json: { code: "stale_revision", error: "History changed" },
        })
      : route.fulfill({
          json: {
            ...historyActivity,
            context,
            items: emptyActivity
              ? []
              : unknownActivity
                ? [
                    {
                      ...historyActivity.items[0]!,
                      quantityMicros: null,
                      feesMinor: null,
                      cashDeltaMinor: null,
                      presence: "not_in_latest_complete_report",
                      revision: 1,
                      previous: null,
                    },
                  ]
                : historyActivity.items.filter(
                    (record) =>
                      (!query.has("type") ||
                        record.type === query.get("type")) &&
                      (!query.has("from") ||
                        record.postedOn >= query.get("from")!) &&
                      (!query.has("through") ||
                        record.postedOn <= query.get("through")!),
                  ),
          },
        });
  });
  await page.route("**/api/v1/tax-lots?*", (route) =>
    route.fulfill({
      json: partial
        ? {
            ...historyLots,
            context,
            coverage: {
              ...historyLots.coverage,
              status: "partial",
              coveredQuantityMicros: 70_000_000,
            },
            items: [historyLots.items[1]],
          }
        : {
            ...historyLots,
            context,
            coverage: {
              status: "unavailable",
              reportedQuantityMicros: 110_000_000,
              coveredQuantityMicros: null,
              knownBasisMinor: null,
              allBasisKnown: false,
            },
            items: [],
          },
    }),
  );
  await page.clock.install();
  const feature = await openHolding(page);
  await expect(
    feature.getByText("Loading activity…", { exact: true }),
  ).toBeVisible();
  await expect(feature).toHaveScreenshot("investment-history-loading.png", {
    stylePath: "e2e/purchase-details.capture.css",
  });
  releaseInitial();
  await expect(feature.getByRole("alert")).toContainText("History changed");
  // Exercise delayed retries too. Draft filters must stay local until Apply.
  await page.clock.runFor(1_000);
  expect(activityRequests).toHaveLength(1);
  prove(
    testInfo,
    "An expired history read silently retries before user recovery",
    "The browser clock exposes delayed requests after the conflict",
    activityRequests.length,
    2,
    (attempts) => {
      assert.equal(attempts, 1);
    },
  );
  await feature.getByRole("button", { name: "Filter", exact: true }).click();
  await feature.getByRole("combobox", { name: "Activity type" }).click();
  await page.getByRole("option", { name: "Purchases", exact: true }).click();
  await feature.getByRole("button", { name: "From", exact: true }).click();
  await page
    .getByRole("button", { name: "Monday, November 9, 2026", exact: true })
    .click();
  await feature.getByRole("button", { name: "Through", exact: true }).click();
  await page
    .getByRole("button", { name: "Wednesday, November 11, 2026", exact: true })
    .click();
  await mobileGeometry(
    page,
    feature,
    testInfo.project.name === "mobile-chromium",
  );
  await expect(feature).toHaveScreenshot("investment-history-filters.png", {
    stylePath: "e2e/purchase-details.capture.css",
  });
  expect(activityRequests).toHaveLength(1);
  const conflict = page.waitForResponse("**/api/v1/investment-transactions?*");
  await feature.getByRole("button", { name: "Apply", exact: true }).click();
  expect((await conflict).status()).toBe(409);
  expect(activityRequests).toHaveLength(2);
  await expect(feature.getByRole("alert")).toContainText("History changed");
  await expect(feature).toHaveScreenshot("investment-history-conflict.png", {
    stylePath: "e2e/purchase-details.capture.css",
  });
  expired = false;
  await feature
    .getByRole("button", { name: "Reload history", exact: true })
    .click();
  await expect(
    feature.getByText("Buy 40 shares", { exact: true }),
  ).toBeVisible();
  expect(activityRequests).toHaveLength(3);
  for (const query of activityRequests.slice(1)) {
    expect(query.get("type")).toBe("buy");
    expect(query.get("from")).toBe("2026-11-09");
    expect(query.get("through")).toBe("2026-11-11");
  }
  await feature
    .getByRole("button", { name: "Filter · 2", exact: true })
    .click();
  await expect(
    feature.getByRole("combobox", { name: "Activity type" }),
  ).toContainText("Purchases");
  await expect(
    feature.getByRole("button", { name: "From", exact: true }),
  ).toContainText("Nov 9, 2026");
  await expect(
    feature.getByRole("button", { name: "Through", exact: true }),
  ).toContainText("Nov 11, 2026");
  await feature
    .getByRole("button", { name: "Filter · 2", exact: true })
    .click();
  await expect(
    feature.getByRole("button", { name: "Partial history", exact: true }),
  ).toBeVisible();
  await feature.getByRole("tab", { name: "Tax lots", exact: true }).click();
  await expect(
    feature.getByText("The broker did not provide tax lots.", { exact: true }),
  ).toBeVisible();
  await expect(
    feature.getByRole("combobox", { name: "Sort tax lots" }),
  ).not.toBeVisible();
  await expect(feature.getByText("0 shares", { exact: false })).toHaveCount(0);
  await expect(feature).toHaveScreenshot(
    "investment-history-unavailable-lots.png",
  );
  partial = true;
  await feature.getByRole("tab", { name: "Activity", exact: true }).click();
  await feature.getByRole("tab", { name: "Tax lots", exact: true }).click();
  await expect(
    feature.getByText("Higher-cost lots may be missing.", { exact: false }),
  ).toBeVisible();
  await expect(feature).toHaveScreenshot(
    "investment-history-partial-lots.png",
    { stylePath: "e2e/purchase-details.capture.css" },
  );
  unknownActivity = true;
  await feature.getByRole("tab", { name: "Activity", exact: true }).click();
  const unknown = feature.getByRole("listitem", { name: "Buy", exact: true });
  await expect(unknown).toContainText("Cash unavailable");
  await expect(unknown).toContainText("$150/share");
  await expect(unknown).toContainText("Unconfirmed in latest report");
  await unknown.locator('[data-slot="collapsible-trigger"]').click();
  await expect(unknown).toContainText("Cancellation is unconfirmed");
  await expect(unknown.getByText("$0.00", { exact: true })).not.toBeVisible();
  await mobileGeometry(
    page,
    feature,
    testInfo.project.name === "mobile-chromium",
  );
  await expect(feature).toHaveScreenshot("investment-history-unknown.png", {
    stylePath: "e2e/purchase-details.capture.css",
  });
  emptyActivity = true;
  await feature.getByRole("tab", { name: "Tax lots", exact: true }).click();
  await feature.getByRole("tab", { name: "Activity", exact: true }).click();
  await expect(
    feature.getByText("No captured activity.", {
      exact: true,
    }),
  ).toBeVisible();
  await feature.scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  await expect(feature).toHaveScreenshot("investment-history-empty.png", {
    stylePath: "e2e/purchase-details.capture.css",
  });
  const targets = await feature
    .locator("button:visible")
    .evaluateAll((buttons) =>
      buttons.map((b) => b.getBoundingClientRect().height),
    );
  if (testInfo.project.name === "mobile-chromium")
    expect(targets.every((height) => height >= 44)).toBe(true);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
});

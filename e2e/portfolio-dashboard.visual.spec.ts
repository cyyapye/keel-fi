import { prove } from "../scripts/test-support/prove";
import { waitForView } from "./stateful-view";
import {
  wealthRange,
  historyStart,
} from "../packages/domain/src/wealth-history";
import { expect, test, type Page } from "@playwright/test";
import type {
  Holding,
  PortfolioBaselineState,
} from "../packages/domain/src/index";

import { investmentHoldingsViewFor } from "./investment-holdings-fixtures";
import { routeHoldingsPage } from "./holdings-page-fixtures";
import { expectStableCapture } from "./stable-capture";
import { InvestmentHoldingsViewSchema } from "../packages/domain/src/investment-holdings-view";
import { unknownInvestmentTerms } from "../packages/domain/src/investment-details";

const asOf = "2026-08-16T12:00:00.000Z";

function dashboardHolding(input: {
  id: string;
  name: string;
  valueMinor: number | null;
  ticker?: string;
}): Holding {
  const publicPosition = input.ticker !== undefined;
  return {
    id: input.id,
    companyId: publicPosition ? null : `company_${input.id}_synthetic`,
    positionName: publicPosition
      ? `${input.ticker} · ${input.name}`
      : `${input.name} Demo SPV`,
    exposureName: input.name,
    ownerLabel: publicPosition ? "Demo Brokerage" : "Demo Family LLC",
    positionKind: publicPosition ? "direct" : "spv_interest",
    administratorNavMinor: input.valueMinor,
    administratorNavState: input.valueMinor === null ? "locked" : "reported",
    externalMarkMinor: null,
    underwritingValueMinor: null,
    scenarioValueMinor: null,
    usableLiquidityMinor: null,
    sourceStatus: "verified",
    sourceLabel: publicPosition ? "Plaid Investments" : "AngelList export",
    effectiveDate: "2026-08-16",
    retrievedAt: asOf,
    confidencePpm: null,
    ticker: input.ticker ?? null,
    quantityMicros: publicPosition ? 2_000_000_000 : null,
    costBasisMinor: null,
  };
}

const holdings = [
  dashboardHolding({
    id: "position_orion_synthetic",
    name: "Orion Compute",
    valueMinor: 48_000_000,
    ticker: "ORN",
  }),
  dashboardHolding({
    id: "position_meridian_synthetic",
    name: "Meridian Bio",
    valueMinor: 40_000_000,
  }),
  dashboardHolding({
    id: "position_northstar_synthetic",
    name: "Northstar Grid",
    valueMinor: 32_000_000,
    ticker: "NST",
  }),
  dashboardHolding({
    id: "position_aster_synthetic",
    name: "Aster Labs",
    valueMinor: 26_000_000,
  }),
  dashboardHolding({
    id: "position_harbor_synthetic",
    name: "Harbor Systems",
    valueMinor: 22_000_000,
  }),
  dashboardHolding({
    id: "position_juniper_synthetic",
    name: "Juniper Mobility",
    valueMinor: 38_000_000,
    ticker: "JNP",
  }),
  dashboardHolding({
    id: "position_lattice_synthetic",
    name: "Lattice Energy",
    valueMinor: 30_000_000,
  }),
  dashboardHolding({
    id: "position_beacon_synthetic",
    name: "Beacon Health",
    valueMinor: 24_000_000,
  }),
  dashboardHolding({
    id: "position_cedar_synthetic",
    name: "Cedar Networks",
    valueMinor: 18_000_000,
    ticker: "CDR",
  }),
  dashboardHolding({
    id: "position_summit_synthetic",
    name: "Summit Robotics",
    valueMinor: 14_000_000,
  }),
  dashboardHolding({
    id: "position_vale_synthetic",
    name: "Vale Software",
    valueMinor: 12_000_000,
    ticker: "VLE",
  }),
  dashboardHolding({
    id: "position_locked_synthetic",
    name: "Horizon Materials",
    valueMinor: null,
  }),
] as const;

const priorValuesByPosition = {
  position_orion_synthetic: 40_000_000,
  position_meridian_synthetic: 35_000_000,
  position_northstar_synthetic: 29_000_000,
  position_aster_synthetic: 24_000_000,
  position_harbor_synthetic: 21_000_000,
  position_juniper_synthetic: 44_000_000,
  position_lattice_synthetic: 34_000_000,
  position_beacon_synthetic: 27_000_000,
  position_cedar_synthetic: 20_000_000,
  position_summit_synthetic: 15_000_000,
  position_vale_synthetic: 12_000_000,
} as const;

const holdingsView = investmentHoldingsViewFor(holdings, priorValuesByPosition);
const unchangedHoldingsView = investmentHoldingsViewFor(holdings);

function performanceHoldingsView(source = holdingsView) {
  const view = structuredClone(source);
  for (const position of view.exposureView.positions) {
    if (position.valueMinor === null) continue;
    const value = BigInt(position.valueMinor);
    if (position.positionKind === "direct") {
      position.providerCostBasisMinor = Number((value * 4n) / 5n);
      continue;
    }
    position.realizedValueMinor = Number(value / 10n);
    position.reviewedInvestment = {
      snapshotId: position.snapshotId,
      receiptId: `receipt_${position.id}`,
      cashPaidMinor: Number(value / 2n),
      upfrontDeductionsMinor: Number(value / 10n),
      netCapitalMinor: Number((value * 4n) / 10n),
      terms: {
        ...unknownInvestmentTerms(),
        reportedValueReview: {
          sourceSnapshotId: position.snapshotId,
          valueMinor: position.valueMinor,
          sourceLabel: "Synthetic after-carry value",
          effectiveDate: "2026-08-16",
          carryStatus: "after_carry",
        },
      },
    };
  }
  return InvestmentHoldingsViewSchema.parse(view);
}

let holdingsRequestCount = 0;
let baselineRequestCount = 0;

const baseline: PortfolioBaselineState = {
  status: "ready",
  sourceRevision: "a".repeat(64),
  observedAt: asOf,
  baseForecastSnapshotId: "forecast_dashboard_synthetic",
  baseForecastSnapshotVersion: 1,
  summary: {
    positionCount: holdings.length + 1,
    publicMarketValueMinor: 168_000_000,
    privatePaperValueMinor: 156_000_000,
    cashAccountCount: 1,
    cashAccountValueMinor: 30_000_000,
    unknownCashAccountCount: 0,
    unknownValueCount: 1,
    potentialDuplicateCount: 0,
  },
  positions: [
    ...holdings.map((holding) => ({
      id: holding.id,
      positionName: holding.exposureName ?? holding.positionName,
      ownerLabel: holding.ownerLabel,
      sourceLabel: holding.sourceLabel,
      provider:
        holding.ticker === null
          ? ("angellist" as const)
          : ("plaid_investments" as const),
      classification:
        holding.ticker === null
          ? ("private_paper" as const)
          : ("public_market" as const),
      valueMinor: holding.administratorNavMinor,
      valueState:
        holding.administratorNavState === "not_set"
          ? ("not_reported" as const)
          : holding.administratorNavState,
      observedAt: holding.retrievedAt,
      ticker: holding.ticker,
      isCashPosition: false,
      potentialDuplicate: false,
      duplicateWith: [],
    })),
    {
      id: "position_brokerage_cash_synthetic",
      positionName: "US Dollar",
      ownerLabel: "Demo Brokerage",
      sourceLabel: "Plaid Investments",
      provider: "plaid_investments",
      classification: "public_market",
      valueMinor: 20_000_000,
      valueState: "reported",
      observedAt: asOf,
      ticker: null,
      isCashPosition: true,
      potentialDuplicate: false,
      duplicateWith: [],
    },
  ],
  cashAccounts: [
    {
      id: "cash_reserve_synthetic",
      institutionLabel: "Northstar Demo Bank",
      accountLabel: "Reserve savings",
      subtype: "savings",
      valueMinor: 30_000_000,
      valueState: "reported",
      refreshKind: "live",
      observedAt: asOf,
    },
  ],
  changes: { positions: [], cashAccounts: [] },
  planning: {
    currentFiEligibleLiquidMinor: 364_000_000,
    protectedCashFloorMinor: 10_000_000,
    householdBurnMonthlyMinor: 2_800_000,
    businessBurnMonthlyMinor: 1_200_000,
    fiTargetMinor: 500_000_000,
    p25FiveYearLiquidityMinor: 80_000_000,
    p50FiveYearLiquidityMinor: 180_000_000,
    p75FiveYearLiquidityMinor: 320_000_000,
    forecastHorizonDate: "2031-12-31",
  },
  suggestedOtherFiEligibleLiquidMinor: 10_000_000,
  currentImpact: {
    fiEligibleLiquidMinor: 364_000_000,
    fiEligibleChangeMinor: 0,
    protectedRunwayMonths: 88,
    fiGapMinor: 136_000_000,
    lowerTotalAvailableMinor: 444_000_000,
    middleTotalAvailableMinor: 544_000_000,
    higherTotalAvailableMinor: 684_000_000,
    probabilityCrossingFiPpm: 540_000,
  },
  latestBaseline: null,
  hasSourceChanges: true,
  hasCashAccountChanges: true,
  requiresDuplicateReview: false,
  requiresCashOverlapReview: false,
  canConfirm: true,
};

async function expectNoHorizontalOverflow(page: Page) {
  const widths = await page.evaluate(() => ({
    client: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
  }));
  expect(widths.scroll).toBe(widths.client);
}

const through = "2026-08-23T12:00:00.000Z";
function recordedHistory(range: string) {
  const window = wealthRange.parse(range);
  const start = historyStart(
    window,
    new Date(through),
    new Date("2025-10-02T12:00:00.000Z"),
  );
  // Every window ends at the same balance but starts at a different one.
  const offsets = { "1D": 11, "1W": 9, "1M": 7, "3M": 4, YTD: 2, All: 0 };
  const samples = [
    234000000, 240000000, 253000000, 245000000, 264000000, 272000000, 268000000,
    291000000, 312000000, 309000000, 318000000, 321000000, 329000000,
  ].slice(offsets[window]);
  const points = samples.map((netMinor, index) => ({
    recordedAt: new Date(
      start.valueOf() +
        Math.floor(
          ((Date.parse(through) - start.valueOf()) * index) /
            (samples.length - 1),
        ),
    ).toISOString(),
    assetsMinor: Number(BigInt(netMinor) + 31000000n),
    netMinor,
    reasons: [] as string[],
  }));
  return {
    range,
    start: start.toISOString(),
    through,
    points: points.map((point) => ({
      ...point,
      assetsRecordedAt: point.recordedAt,
    })),
  };
}

test.beforeEach(async ({ page }) => {
  holdingsRequestCount = 0;
  baselineRequestCount = 0;
  await page.clock.setFixedTime(new Date("2026-08-23T12:00:00.000Z"));
  await page.route("**/api/wealth-history?range=All", (route) =>
    route.fulfill({ json: recordedHistory("All") }),
  );
  await page.route("**/api/investment-holdings", async (route) => {
    holdingsRequestCount += 1;
    await route.fulfill({ json: holdingsView });
  });
  await routeHoldingsPage(page, {
    householdName: "Demo Household",
    holdings,
    investmentHoldings: holdingsView,
    acceptedCashAccounts: [],
    pendingImports: [],
  });
  await page.route("**/api/portfolio-baseline", async (route) => {
    baselineRequestCount += 1;
    await route.fulfill({ json: baseline });
  });
});

test(
  "shows a two-color portfolio snapshot on Overview",
  { tag: "@desktop-only" },
  async ({ page }, testInfo) => {
    await page.route("**/api/investment-holdings", async (route) => {
      holdingsRequestCount += 1;
      await route.fulfill({ json: performanceHoldingsView() });
    });
    await page.goto("/");
    await waitForView(page, ".portfolio-snapshot");

    const snapshot = page.getByRole("region", { name: "Portfolio snapshot" });
    await expect(
      snapshot.getByRole("heading", { name: "Portfolio snapshot" }),
    ).toBeVisible();
    await expect(snapshot).toContainText("Portfolio value");
    await expect(snapshot).not.toContainText("Reviewed total");
    await expect(snapshot).not.toContainText("Known portfolio");
    const headline = snapshot.locator(".portfolio-snapshot__metrics");
    await expect(headline).not.toContainText("Mapped");
    await expect(headline).not.toContainText("concentration");
    // Public cost of $1,184,000 plus $780,000 paid in, with $1,232,000 gain.
    await expect(headline).toContainText("+62.7%");
    await expect(headline).not.toContainText("+76.8%");
    await expect(
      headline.getByText("Cost basis", { exact: false }),
    ).toContainText("Cost basis $1.8M for 11 of 12 holdings");
    await expect(headline).toContainText("Open holdings return");
    await expect(headline).toContainText("2.20×");
    await expect(headline).toContainText("0.20×");
    await expect(snapshot).toContainText("Cash counts toward portfolio value");
    await expect(snapshot).toContainText("$3.6M");
    await expect(snapshot).toContainText("$3.0M");
    await expect(snapshot).toContainText("61.8%");
    const { strict: assert } = await import("node:assert");
    prove(
      testInfo,
      "An unpriced holding adds a separate exclusion notice to Overview",
      "Only the rendered snapshot shows whether the notice appears alongside metric coverage",
      await snapshot.innerText(),
      "2 values are unavailable and excluded.",
      (text) => assert.doesNotMatch(text, /unavailable and excluded/u),
    );
    await expect(snapshot).not.toContainText("Reviewed values as of");
    await expect(
      snapshot.getByRole("heading", { name: "Top 10 holdings" }),
    ).toBeVisible();
    const portfolioHeader = snapshot.locator(":scope > .section-heading");
    const topHoldings = snapshot.locator(".portfolio-snapshot__top");
    const viewHoldings = topHoldings.getByRole("button", {
      name: "View holdings",
    });
    await expect(portfolioHeader.getByRole("button")).toHaveCount(0);
    await expect(viewHoldings).toBeVisible();
    const [topHeaderBox, viewHoldingsBox] = await Promise.all([
      topHoldings.locator(".panel__header").boundingBox(),
      viewHoldings.boundingBox(),
    ]);
    expect(topHeaderBox).not.toBeNull();
    expect(viewHoldingsBox).not.toBeNull();
    expect(viewHoldingsBox!.x).toBeGreaterThanOrEqual(topHeaderBox!.x);
    expect(viewHoldingsBox!.x + viewHoldingsBox!.width).toBeLessThanOrEqual(
      topHeaderBox!.x + topHeaderBox!.width + 1,
    );
    await expect(
      snapshot.getByRole("heading", { name: "Portfolio by access" }),
    ).toBeVisible();
    await expect(
      snapshot.getByRole("heading", { name: "Largest value changes" }),
    ).toBeVisible();
    await expect(snapshot.getByRole("heading", { name: "Up" })).toBeVisible();
    await expect(snapshot.getByRole("heading", { name: "Down" })).toBeVisible();
    await expect(
      snapshot
        .locator("ol.visually-hidden li")
        .filter({ hasText: "Orion Compute: $480k" }),
    ).toHaveCount(1);
    await expect(
      snapshot
        .locator("ol.visually-hidden li")
        .filter({ hasText: "Juniper Mobility: −$60k" }),
    ).toHaveCount(1);
    await expect(
      snapshot.locator(".portfolio-snapshot__grid .recharts-wrapper"),
    ).toHaveCount(4);
    await expect(
      snapshot.locator(".wealth-history .recharts-wrapper"),
    ).toBeVisible();
    expect(holdingsRequestCount).toBe(1);
    expect(baselineRequestCount).toBe(1);
    await expectNoHorizontalOverflow(page);

    await page.addStyleTag({
      content:
        ".topbar { position: absolute !important; visibility: hidden !important; }",
    });
    await expect(snapshot).toHaveScreenshot("portfolio-snapshot.png", {
      animations: "disabled",
    });
    const basis = snapshot.getByRole("button", { name: "Performance basis" });
    await basis.press("Enter");
    await expect(basis).toHaveAttribute("aria-expanded", "true");
    await expect(snapshot).toContainText("$780,000 paid in");
    const calculationDetail = snapshot.locator(
      ".portfolio-snapshot__basis-content",
    );
    await expect(calculationDetail).toContainText("$1,964,000 invested");
    await expect(calculationDetail).toContainText("+76.8% · 11 of 12 holdings");
    await expect(calculationDetail).toContainText("$1,808,000 basis");
    await expect(calculationDetail).not.toContainText(
      /Headline .* amounts are rounded|Returns exclude closed positions/u,
    );
    // The calculation detail should be scannable, not the former prose manual.
    expect(
      (await calculationDetail.innerText()).trim().split(/\s+/).length,
    ).toBeLessThan(110);
    await expectNoHorizontalOverflow(page);
    await expect(
      snapshot.locator(".portfolio-snapshot__basis"),
    ).toHaveScreenshot("portfolio-performance-basis.png", {
      animations: "disabled",
    });
  },
);

test(
  "keeps empty performance unavailable and recovers from a snapshot failure",
  { tag: "@mobile-only" },
  async ({ page }, testInfo) => {
    const recovered = performanceHoldingsView(unchangedHoldingsView);
    for (const position of recovered.exposureView.positions) {
      const review = position.reviewedInvestment?.terms.reportedValueReview;
      if (review) review.carryStatus = "unknown";
    }
    const atCost = recovered.exposureView.positions.find(
      (position) => position.reviewedInvestment?.netCapitalMinor != null,
    )!;
    atCost.valueMinor = atCost.reviewedInvestment!.netCapitalMinor;
    atCost.allocatedValueMinor = atCost.valueMinor;
    atCost.unallocatedValueMinor = 0;
    atCost.valueSource = "invested_amount";
    atCost.investedMinor = atCost.reviewedInvestment!.cashPaidMinor;
    atCost.reviewedInvestment!.cashPaidMinor = null;
    let fail = true;
    await page.route("**/api/investment-holdings", async (route) => {
      holdingsRequestCount += 1;
      await route.fulfill(
        fail
          ? { status: 503, json: { error: "unavailable" } }
          : { json: recovered },
      );
    });
    await page.goto("/");
    await waitForView(page, ".portfolio-snapshot");
    const snapshot = page.getByRole("region", { name: "Portfolio snapshot" });
    await expect(snapshot).toContainText("Portfolio snapshot unavailable.");
    await expect(snapshot.locator(".portfolio-snapshot__metrics")).toHaveCount(
      0,
    );
    await expect(snapshot).toHaveScreenshot(
      "portfolio-performance-failed.png",
      {
        animations: "disabled",
      },
    );
    fail = false;
    await snapshot.getByRole("button", { name: "Try again" }).click();
    const recoveredMetrics = snapshot.locator(".portfolio-snapshot__metrics");
    const openReturn = recoveredMetrics
      .locator("[data-slot='data-item']")
      .filter({ hasText: "Open holdings return" });
    await expect(openReturn).toContainText("+50.5%");
    await expect(openReturn).toContainText("Estimated · 11 of 12");
    await expect(recoveredMetrics).not.toContainText("+25.0%");
    await expect(
      recoveredMetrics
        .locator("[data-slot='data-item']")
        .filter({ hasText: "Private TVPI" }),
    ).toContainText("1.89×");
    await expect(recoveredMetrics).not.toContainText("at cost");
    await expect(recoveredMetrics).not.toContainText("Carry unknown");
    await expect(recoveredMetrics).toContainText("Estimated · 6 of 7");
    await expect(recoveredMetrics).toContainText("0.20×");
    await expect(recoveredMetrics).not.toContainText("0.00×");
    await snapshot.getByRole("button", { name: "Performance basis" }).click();
    await expect(
      snapshot
        .locator("[data-slot='data-item']")
        .filter({ hasText: "Strict return" }),
    ).toContainText("+25.0% · 5 of 12 holdings");
    await expect(snapshot).toContainText("1 at cost");
    await expect(snapshot).toContainText("Carry unknown for 5");
    await expect(snapshot).toContainText("Cost basis covers 11 of 12 holdings");
    await expect(snapshot).toContainText(
      "TVPI and DPI both use reported funding",
    );
    await snapshot
      .getByRole("button", { name: /Private DPI coverage/u })
      .click();
    const detail = snapshot.getByRole("region", {
      name: "Private DPI holdings",
    });
    await expect(detail).toBeVisible();
    const { strict: assert } = await import("node:assert");
    prove(
      testInfo,
      "A private coverage count opens the wrong group",
      "The rendered count must disclose only eligible and excluded private rows",
      await detail.getByRole("listitem").count(),
      12,
      (n) => assert.equal(n, 7),
    );
    await expect(detail).toContainText("Excluded");
    await snapshot
      .getByRole("button", { name: /Private DPI coverage/u })
      .click();
    await expect(snapshot).toContainText("Missing inputs limit coverage.");
    await expect(snapshot).toContainText(
      "reported funded amount for 1 holding",
    );

    expect(holdingsRequestCount).toBe(2);
    expect(baselineRequestCount).toBe(2);
    const movers = snapshot.locator(".portfolio-movers");
    await expect(
      movers.getByRole("heading", { level: 4, name: "No comparable changes." }),
    ).toHaveCount(2);
    await expect(
      movers.locator('[data-slot="empty-state"] > span'),
    ).toHaveCount(0);
    await expectNoHorizontalOverflow(page);

    const empty = InvestmentHoldingsViewSchema.parse({
      version: 1,
      authorizationStatus: "available",
      positionView: { asOf, connections: [] },
      exposureView: { asOf, positions: [], exposures: [] },
    });
    await page.route("**/api/investment-holdings", (route) =>
      route.fulfill({ json: empty }),
    );
    await page.route("**/api/portfolio-baseline", (route) =>
      route.fulfill({
        json: {
          ...baseline,
          positions: [],
          cashAccounts: [],
          suggestedOtherFiEligibleLiquidMinor: 0,
        },
      }),
    );
    await page.route("**/api/wealth-history?range=All", (route) =>
      route.fulfill({
        json: { range: "All", through, start: null, points: [] },
      }),
    );
    await page.reload();
    await waitForView(page, ".portfolio-snapshot");
    const metrics = snapshot.locator(".portfolio-snapshot__metrics");
    await expect(snapshot).toContainText("History starts with the first saved");
    await expect(metrics).toContainText("No investment holdings");
    await expect(
      metrics.getByText("No private holdings", { exact: true }),
    ).toHaveCount(2);
    await expect(metrics).not.toContainText("0.0%");
    await expect(metrics).not.toContainText("0.00×");
    await expectNoHorizontalOverflow(page);
    await page.addStyleTag({
      content: ".topbar { visibility: hidden !important; }",
    });
    await expect(snapshot).toHaveScreenshot("portfolio-performance-empty.png", {
      animations: "disabled",
    });
  },
);

test(
  "drills each portfolio chart into its corresponding Holdings detail without arrows",
  { tag: "@mobile-only" },
  async ({ page }, testInfo) => {
    const exposureIdFor = (name: string) => {
      const exposure = holdingsView.exposureView.exposures.find(
        (item) => item.exposure.canonicalName === name,
      );
      expect(exposure, `${name} exposure fixture`).toBeDefined();
      return exposure!.exposure.id;
    };
    const expectExposureOpen = async (exposureId: string) => {
      await expect(page).toHaveURL(/\/holdings\?exposure=/u);
      expect(new URL(page.url()).searchParams.get("exposure")).toBe(exposureId);
      const exposure = page.locator(`[data-exposure-id="${exposureId}"]`);
      await expect(exposure).toHaveAttribute("data-open", "");
      await expect(exposure.locator(".exposure-group__summary")).toBeFocused();
      await expectNoHorizontalOverflow(page);
      return exposure;
    };
    const snapshot = page.getByRole("region", { name: "Portfolio snapshot" });
    const expectSnapshot = async () => {
      await expect(
        snapshot.getByRole("heading", { name: "Portfolio snapshot" }),
      ).toBeVisible();
      await expect(snapshot).not.toContainText("→");
    };

    await page.goto("/");
    await waitForView(page, ".portfolio-snapshot");
    await expectSnapshot();
    const topExposureLink = snapshot
      .getByLabel(/Top 10 holdings grouped by economic exposure/u)
      .getByRole("link", { name: /View Orion Compute holdings detail/u });
    await expect(topExposureLink).toBeVisible();
    const topExposureTarget = await topExposureLink.boundingBox();
    const { strict: assert } = await import("node:assert");
    prove(
      testInfo,
      "The top holding link shrinks to a single line of text",
      "Only the rendered mobile layout establishes the size of the tap target",
      (topExposureTarget?.height ?? 0) >= 44,
      false,
      (meetsMinimum) => assert.equal(meetsMinimum, true),
    );
    await topExposureLink.press("Enter");
    const opened = await expectExposureOpen(exposureIdFor("Orion Compute"));
    const unknownCapitalSummary = page.locator(
      `[data-exposure-id="${exposureIdFor("Meridian Bio")}"] .exposure-group__summary`,
    );
    await expect(unknownCapitalSummary).toContainText("$400K");
    await expect(unknownCapitalSummary).not.toContainText("%");
    await page.addStyleTag({
      content: ".topbar { visibility: hidden !important; }",
    });
    const views = page.locator(".investment-views");
    await expect(opened.locator(".exposure-group__positions")).toBeVisible();
    await expect
      .poll(() =>
        views.evaluate((list) =>
          list
            .getAnimations({ subtree: true })
            .some(
              (animation) =>
                animation.pending || animation.playState === "running",
            ),
        ),
      )
      .toBe(false);
    // The list is taller than the mobile viewport. Align its bottom after
    // expansion so repeated captures don't nudge a fractional top edge.
    await views.evaluate((list) =>
      list.scrollIntoView({ block: "end", behavior: "instant" }),
    );
    await expectStableCapture(views);
    await expect(opened.locator(".exposure-group__summary")).toBeFocused();
    await expect(views).toHaveScreenshot("portfolio-exposure-drilldown.png", {
      animations: "disabled",
    });

    await page.goBack();
    await expectSnapshot();
    await snapshot
      .getByLabel("Largest decreases in USD")
      .getByRole("link", { name: /View Juniper Mobility holdings detail/u })
      .click();
    await expectExposureOpen(exposureIdFor("Juniper Mobility"));

    const accessCases = [
      { key: "cash", label: "Cash", row: "Reserve savings" },
      { key: "private_paper", label: "Private paper", row: "Meridian Bio" },
      {
        key: "other_liquid",
        label: "Other liquid",
        row: "Assets held elsewhere",
      },
      { key: "public_market", label: "Public market", row: "Orion Compute" },
    ];
    for (const [index, access] of accessCases.entries()) {
      await page.goBack();
      await expectSnapshot();
      const accessButton = snapshot.getByRole("button", {
        name: new RegExp(`View ${access.label} holdings detail`, "u"),
      });
      await expect(accessButton).toBeVisible();
      await expect(accessButton).toHaveAttribute("data-slot", "button");
      if (index === 0) {
        await accessButton.press("Enter");
      } else {
        await accessButton.click();
      }
      await expect(page).toHaveURL(/\/holdings\?access=/u);
      expect(new URL(page.url()).searchParams.get("access")).toBe(access.key);
      const detail = page
        .getByRole("region", { name: access.label, exact: true })
        .filter({ has: page.locator("#portfolio-access-detail-title") });
      await expect(
        detail.getByRole("heading", { name: access.label }),
      ).toBeFocused();
      await expect(detail).toContainText(access.row);
      await expectNoHorizontalOverflow(page);
      if (access.key === "cash") {
        await expect(detail).toHaveScreenshot(
          "portfolio-access-drilldown.png",
          {
            animations: "disabled",
          },
        );
      }
    }
  },
);

test("filters recorded wealth and keeps incomplete history distinct from returns", async ({
  page,
  isMobile,
}, testInfo) => {
  const requests: string[] = [];
  let fail = true;
  await page.route("**/api/wealth-history?*", async (route) => {
    const range = new URL(route.request().url()).searchParams.get("range")!;
    requests.push(range);
    if (range === "3M" && fail) {
      fail = false;
      await route.fulfill({ status: 503, json: { error: "Unavailable" } });
      return;
    }
    const history = recordedHistory(range);
    if (range === "1D") history.points = history.points.slice(-1);
    if (range === "3M") history.points[0]!.netMinor = 0;
    if (range === "1W") {
      history.points[0]!.assetsMinor = 365000000;
      await route.fulfill({
        json: {
          ...history,
          points: history.points.map((point) => ({
            ...point,
            netMinor: null,
            reasons: ["no_reviewed_debt"],
          })),
        },
      });
      return;
    }
    await route.fulfill({ json: history });
  });
  await page.goto("/");
  await waitForView(page, ".portfolio-snapshot");
  const chart = page.getByRole("region", { name: "Portfolio history" });
  const filters = chart.getByRole("group", { name: "History range" });
  await expect(filters.getByRole("button", { name: "All" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  for (const button of await filters.getByRole("button").all()) {
    await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(button).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  }
  await expect(filters.getByRole("button", { name: "All" })).toHaveCSS(
    "text-decoration-line",
    "underline",
  );
  const readout = chart.getByRole("status");
  const total = readout.locator("strong");
  await expect(total).toHaveText("$3,290,000.00");
  await expect(chart).not.toContainText("Recorded history · USD");
  await expect(readout).toHaveText("$3,290,000.00 +$950,000.00 (+40.60%)", {
    useInnerText: true,
  });
  const plotted = chart.locator(".recharts-surface").first();
  await expect(plotted).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.getByRole("button", { name: "Performance basis" }).press("Tab");
  await expect(filters.getByRole("button", { name: "1D" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(chart).toContainText("Only one recorded value");
  await expect(total).toHaveText("$3,290,000.00");
  const { strict: assert } = await import("node:assert");
  prove(
    testInfo,
    "A single recorded balance is shown as a zero percent return",
    "The interactive range must remove the previous percentage from the visible readout",
    await readout.innerText(),
    "$3,290,000.00 (0.00%)",
    (value) => assert.doesNotMatch(value, /%/u),
  );
  await expect(chart.locator("[data-slot='chart']")).toHaveCount(0);
  for (const [range, change] of [
    ["1W", "−$50,000.00 (−1.37%)"],
    ["1M", "+$380,000.00 (+13.06%)"],
    ["3M", "+$3,290,000.00"],
    ["YTD", "+$760,000.00 (+30.04%)"],
    ["All", "+$950,000.00 (+40.60%)"],
  ] as const) {
    const button = filters.getByRole("button", { name: range, exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(button).toHaveCSS("text-decoration-line", "underline");
    if (range === "3M") {
      await expect(chart).toContainText("Portfolio history unavailable");
      await expect(page.locator(".portfolio-snapshot__metrics")).toBeVisible();
      await chart.getByRole("button", { name: "Retry history" }).click();
    }
    const balance = range === "1W" ? "$3,600,000.00" : "$3,290,000.00";
    await expect(total).toHaveText(balance);
    await expect(readout).toHaveText(`${balance} ${change}`, {
      useInnerText: true,
    });
    const changeLine = readout.getByText(change, { exact: true });
    const headline = await total.boundingBox();
    expect((await changeLine.boundingBox())!.y).toBeGreaterThanOrEqual(
      headline!.y + headline!.height,
    );
    if (range === "1W") {
      await expect(chart).toContainText("Known assets");
      await expect(chart).not.toContainText(
        /Before debt|Net worth unavailable|No reviewed debt balance/u,
      );
    } else {
      await expect(chart).toContainText("Net worth");
    }
    await expect(plotted).toBeVisible();
    await expectNoHorizontalOverflow(page);
  }
  // Tabbing scrolls the graph under the previous click on a phone. Park the
  // pointer outside the graph so a hover cannot replace keyboard selection.
  await page.mouse.move(0, 0);
  await page.keyboard.press("Tab");
  await expect(chart.getByRole("application")).toBeFocused();
  const timestamp = chart.locator("time");
  const points = recordedHistory("All").points;
  await expect(timestamp).toHaveAttribute("datetime", points[0]!.recordedAt);
  await expect(readout).toHaveText("$2,340,000.00 $0.00 (0.00%)", {
    useInnerText: true,
  });
  await page.keyboard.press("ArrowRight");
  await expect(timestamp).toHaveAttribute("datetime", points[1]!.recordedAt);
  await expect(readout).toHaveText("$2,400,000.00 +$60,000.00 (+2.56%)", {
    useInnerText: true,
  });
  await page.keyboard.press("Tab");
  await expect(timestamp).toBeHidden();
  await expect(total).toHaveText("$3,290,000.00");

  // The middle record sits halfway across the time axis, excluding its labels.
  await chart.scrollIntoViewIfNeeded();
  const graph = chart.getByRole("application");
  const position = await graph.evaluate((svg) => {
    const plot = svg
      .querySelector(".recharts-cartesian-grid-horizontal")!
      .getBoundingClientRect();
    const bounds = svg.getBoundingClientRect();
    return {
      x: plot.left - bounds.left + plot.width / 2,
      y: plot.top - bounds.top + plot.height / 2,
    };
  });
  if (isMobile) await graph.tap({ position });
  else await graph.hover({ position });
  await expect(timestamp).toBeVisible();
  await expect(timestamp).toHaveAttribute("datetime", points[6]!.recordedAt);
  await expect(readout).toHaveText("$2,680,000.00 +$340,000.00 (+14.53%)", {
    useInnerText: true,
  });
  if (isMobile) await total.tap();
  else await page.mouse.move(0, 0);
  await expect(timestamp).toBeHidden();
  await expect(readout).toHaveText("$3,290,000.00 +$950,000.00 (+40.60%)", {
    useInnerText: true,
  });
  expect(requests).toEqual(["All", "1D", "1W", "1M", "3M", "3M", "YTD", "All"]);
});

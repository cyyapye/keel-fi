import { saveReviewImage } from "./stable-capture";
import { waitForView } from "./stateful-view";
import { expect, test, type Page } from "./api-mocked-test";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { prove } from "../scripts/test-support/prove";

import { routeHoldingsPage } from "./holdings-page-fixtures";
import { emptyInvestmentHoldingsView } from "./investment-holdings-fixtures";

const investmentConnectionId = "11111111-1111-4111-8111-111111111111";

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
}

function investmentStatus(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    connectionId: investmentConnectionId,
    institutionKey: "ins_robinhood",
    institutionLabel: "Robinhood",
    status: "ready",
    lastSyncedAt: "2026-08-10T16:00:00.000Z",
    automaticUpdatesEnabled: true,
    latestImportId: null,
    latestRunStatus: "succeeded",
    errorCode: null,
    latestAdjudication: null,
    ...overrides,
  };
}

function investmentState(
  connections: readonly ReturnType<typeof investmentStatus>[],
) {
  return {
    version: 1,
    configured: true,
    connections,
    errorCode: null,
  };
}

const baselineState = {
  status: "waiting_for_reviewed_holdings",
  sourceRevision: null,
  observedAt: null,
  baseForecastSnapshotId: null,
  baseForecastSnapshotVersion: null,
  summary: null,
  positions: [],
  cashAccounts: [],
  changes: { positions: [], cashAccounts: [] },
  planning: {
    currentFiEligibleLiquidMinor: 182_500_000,
    protectedCashFloorMinor: 10_300_000,
    householdBurnMonthlyMinor: 2_850_000,
    businessBurnMonthlyMinor: 1_250_000,
    fiTargetMinor: 325_000_000,
    p25FiveYearLiquidityMinor: 94_000_000,
    p50FiveYearLiquidityMinor: 210_000_000,
    p75FiveYearLiquidityMinor: 354_000_000,
    forecastHorizonDate: "2031-12-31",
  },
  suggestedOtherFiEligibleLiquidMinor: 0,
  currentImpact: {
    fiEligibleLiquidMinor: 182_500_000,
    fiEligibleChangeMinor: 0,
    protectedRunwayMonths: 42,
    fiGapMinor: 142_500_000,
    lowerTotalAvailableMinor: 276_500_000,
    middleTotalAvailableMinor: 392_500_000,
    higherTotalAvailableMinor: 536_500_000,
    probabilityCrossingFiPpm: 640_000,
  },
  latestBaseline: null,
  hasSourceChanges: false,
  hasCashAccountChanges: false,
  requiresDuplicateReview: false,
  requiresCashOverlapReview: false,
  canConfirm: false,
};

test.beforeEach(async ({ page }) => {
  await routeHoldingsPage(page, {
    householdName: alphaFixture.dashboard.householdName,
    holdings: alphaFixture.holdings,
    investmentHoldings: emptyInvestmentHoldingsView,
    acceptedCashAccounts: [],
    pendingImports: [],
  });
  await page.route("**/api/investment-holdings", async (route) => {
    await route.fulfill({ json: emptyInvestmentHoldingsView });
  });
  await page.route("**/api/private-exposure-reviews", async (route) => {
    await route.fulfill({
      json: {
        version: 2,
        positions: [],
        companies: [],
        exactBatch: {
          revision: "a".repeat(64),
          positionCount: 0,
          companyCount: 0,
          existingCompanyCount: 0,
          newCompanyCount: 0,
          excludedPositionCount: 0,
        },
      },
    });
  });
  await page.route("**/api/cash-accounts", async (route) => {
    await route.fulfill({
      json: {
        version: 1,
        configured: true,
        status: "disconnected",
        connections: [],
        acceptedAccounts: [],
        pendingProposals: [],
        errorCode: null,
      },
    });
  });
  await page.route("**/api/portfolio-baseline", (route) =>
    route.fulfill({ json: baselineState }),
  );
  await page.route("**/api/investment-connections", async (route) => {
    await route.fulfill({
      json: {
        version: 1,
        configured: false,
        connections: [],
        errorCode: "configuration_required",
      },
    });
  });
  await page.route(
    "**/api/automation/provider-holdings/*/status",
    async (route) => {
      const provider = new URL(route.request().url()).pathname
        .split("/")
        .at(-2);
      await route.fulfill({
        json: {
          version: 1,
          provider,
          status: "setup_required",
          interval: "daily",
          runStatus: null,
          lastSeenAt: null,
          lastCompletedAt: null,
          nextRunAt: null,
          latestImportId: null,
          errorCode: null,
        },
      });
    },
  );
});

const alphaFixture = {
  dashboard: {
    asOfDate: "2026-07-01",
    forecastHorizonDate: "2031-12-31",
    householdName: "Demo Household",
    fiEligibleLiquidMinor: 182_500_000,
    protectedRunwayMonths: 42,
    protectedCashFloorMinor: 10_300_000,
    householdBurnMonthlyMinor: 2_850_000,
    businessBurnMonthlyMinor: 1_250_000,
    fiTargetMinor: 325_000_000,
    fiGapMinor: 142_500_000,
    p25FiveYearLiquidityMinor: 94_000_000,
    p50FiveYearLiquidityMinor: 210_000_000,
    p75FiveYearLiquidityMinor: 354_000_000,
    probabilityCrossingFiPpm: 640_000,
  },
  goals: [
    {
      id: "goal_fi",
      templateKey: "financial_independence",
      isPrimary: true,
      archivedAt: null,
      createdAt: "2026-07-01T09:00:00-07:00",
      versions: [
        {
          id: "goalv_fi_1",
          version: 1,
          name: "Financial independence",
          metricKey: "fi_eligible_liquid",
          metricLabel: "FI-eligible liquid assets",
          targetValueInteger: 325_000_000,
          targetUnit: "minor_units",
          targetDate: null,
          currentValueInteger: 182_500_000,
          currentValueSource: "Synthetic FI planning inputs",
          changeNote: "Initial synthetic FI goal",
          createdAt: "2026-07-01T09:00:00-07:00",
          createdBy: "Demo Operator",
          forecast: {
            id: "goalsnap_fi_1",
            version: 1,
            modelStatus: "modeled",
            lowerValueInteger: 276_500_000,
            middleValueInteger: 392_500_000,
            higherValueInteger: 536_500_000,
            successProbabilityPpm: 640_000,
            unit: "minor_units",
            horizonDate: "2031-12-31",
            methodology: "Synthetic method",
            createdAt: "2026-07-01T09:00:00-07:00",
            createdBy: "Demo Operator",
          },
        },
      ],
    },
  ],
  holdings: [],
  evidenceInbox: [],
  portfolioWatch: { targets: [], observations: [] },
  scenarios: [],
  signalReconciliations: [],
  signalUpdateProposals: [],
  forecastHistory: [],
};

const lockedIndexes = new Set([
  1,
  ...Array.from({ length: 21 }, (_, index) => index + 51),
]);

function exactMinorUnits(multiplier: number, minorUnits: number): number {
  return Number(BigInt(multiplier) * BigInt(minorUnits));
}

const previewRows = Array.from({ length: 72 }, (_, index) => {
  const locked = lockedIndexes.has(index);
  const action =
    index === 1
      ? "append_snapshot"
      : index === 2
        ? "no_change"
        : index === 3
          ? "needs_attention"
          : "create_position";
  const positionNames = [
    "Beacon Demo SPV",
    "Ridge Demo SPV",
    "Northstar Demo Fund",
    "Unclear Demo SPV",
  ];
  const exposureNames = [
    "Harbor Health Systems",
    "Lattice Grove Energy",
    "Northstar Robotics",
    "Delta Systems",
  ];

  return {
    id: `import_row_${index + 1}`,
    sourceRowNumber: index + 3,
    positionName: positionNames[index] ?? `Demo Syndicate ${index + 1}`,
    exposureName: exposureNames[index] ?? `Synthetic Company ${index + 1}`,
    ownerLabel: index % 2 === 0 ? "Demo Family LLC" : "Demo Operator",
    providerStatus: index % 5 === 0 ? "Realized" : "Live",
    investedOn: "2024-06-15",
    investedMinor: exactMinorUnits(index + 2, 5_000_000),
    administratorNavMinor: locked
      ? null
      : exactMinorUnits(index + 3, 6_000_000),
    administratorNavState: locked ? "locked" : "reported",
    realizedValueMinor:
      index % 5 === 0 ? exactMinorUnits(index + 1, 1_000_000) : 0,
    reportedManagementFeePpm: null,
    reportedCarryPpm: index === 0 ? 200_000 : null,
    action,
    issues:
      action === "needs_attention"
        ? ["A deterministic holding match is not available."]
        : [],
  };
});

const importPreview = {
  id: "holding_import_synthetic_angellist",
  provider: "angellist",
  status: "pending_review",
  observedAt: "2026-06-14T12:00:00.000Z",
  summary: {
    rowCount: 72,
    administratorValueCount: 50,
    lockedValueCount: 22,
    createCount: 69,
    updateCount: 1,
    unchangedCount: 1,
    needsAttentionCount: 1,
  },
  rows: previewRows,
};

const tokenfolioImportPreview = {
  id: "holding_import_synthetic_tokenfolio",
  provider: "tokenfolio",
  status: "pending_review",
  observedAt: "2026-08-20T00:00:00.000Z",
  summary: {
    rowCount: 2,
    administratorValueCount: 1,
    lockedValueCount: 0,
    createCount: 2,
    updateCount: 0,
    unchangedCount: 0,
    needsAttentionCount: 0,
    autoAppliedCount: 0,
    quarantinedCount: 0,
    preservedPositionCount: 0,
  },
  rows: [
    {
      id: "tokenfolio_row_1",
      sourceRowNumber: 3,
      positionName: "Synthetic Robotics direct shares",
      exposureName: "Synthetic Robotics",
      ownerLabel: "Synthetic Family Trust",
      providerStatus: "Live",
      investedOn: "2025-02-01",
      investedMinor: 125_000,
      administratorNavMinor: 180_025,
      administratorNavState: "reported",
      realizedValueMinor: 0,
      action: "create_position",
      issues: [],
    },
    {
      id: "tokenfolio_row_2",
      sourceRowNumber: 4,
      positionName: "Example Climate Fund SPV I",
      exposureName: "Example Climate Fund",
      ownerLabel: "Synthetic Investment Profile",
      providerStatus: "Live",
      investedOn: "2025-04-12",
      investedMinor: 500_000,
      administratorNavMinor: null,
      administratorNavState: "not_reported",
      realizedValueMinor: 0,
      action: "create_position",
      issues: [],
    },
  ],
};

const robinhoodImportPreview = {
  id: "holding_import_synthetic_robinhood",
  provider: "plaid_investments",
  status: "quarantined",
  observedAt: "2026-08-10T16:00:00.000Z",
  summary: {
    rowCount: 3,
    administratorValueCount: 2,
    lockedValueCount: 0,
    createCount: 2,
    updateCount: 0,
    unchangedCount: 0,
    needsAttentionCount: 1,
    autoAppliedCount: 2,
    quarantinedCount: 1,
    preservedPositionCount: 1,
  },
  rows: [
    {
      id: "robinhood_row_1",
      sourceRowNumber: 1,
      positionName: "SYN · Synthetic Public Company",
      exposureName: "Synthetic Public Company",
      ownerLabel: "Robinhood individual account",
      providerStatus: "Live",
      investedOn: "2026-08-10",
      investedMinor: 18_250_000,
      administratorNavMinor: 23_800_000,
      administratorNavState: "reported",
      realizedValueMinor: 0,
      ticker: "SYN",
      quantityMicros: 12_345_678,
      costBasisMinor: 18_250_000,
      action: "create_position",
      issues: [],
      adjudicationStatus: "auto_applied",
      decisionSource: "policy",
      reasonCodes: [
        "supported_usd_long_position",
        "new_position_identity_clear",
      ],
    },
    {
      id: "robinhood_row_2",
      sourceRowNumber: 2,
      positionName: "DEMO · Demo Index ETF",
      exposureName: "Demo Index ETF",
      ownerLabel: "Robinhood individual account",
      providerStatus: "Live",
      investedOn: "2026-08-10",
      investedMinor: 9_500_000,
      administratorNavMinor: 10_120_000,
      administratorNavState: "reported",
      realizedValueMinor: 0,
      ticker: "DEMO",
      quantityMicros: 8_000_000,
      costBasisMinor: 9_500_000,
      action: "create_position",
      issues: [],
      adjudicationStatus: "auto_applied",
      decisionSource: "policy",
      reasonCodes: [
        "supported_usd_long_position",
        "new_position_identity_clear",
      ],
    },
    {
      id: "robinhood_row_3",
      acceptanceBlocked: true,
      sourceRowNumber: 3,
      positionName: "CASH · Cash",
      exposureName: "Cash",
      ownerLabel: "Robinhood individual account",
      providerStatus: "Live",
      investedOn: "2026-08-10",
      investedMinor: 0,
      administratorNavMinor: null,
      administratorNavState: "not_reported",
      realizedValueMinor: 0,
      ticker: null,
      quantityMicros: 2_000_000,
      costBasisMinor: null,
      action: "needs_attention",
      issues: ["The position identity conflicts with the prior snapshot."],
      adjudicationStatus: "quarantined",
      decisionSource: null,
      reasonCodes: [],
    },
  ],
};

test("imports provider templates without asking to approve clear positions", async ({
  isMobile,
  page,
}) => {
  await page.route("**/api/alpha", (route) =>
    route.fulfill({ json: alphaFixture }),
  );
  const provider = isMobile ? "wefunder" : "tokenfolio";
  const fixture = isMobile
    ? {
        ...tokenfolioImportPreview,
        id: "holding_import_synthetic_wefunder",
        provider,
      }
    : tokenfolioImportPreview;
  let uploads = 0;
  await page.route(`**/api/holding-imports/${provider}`, (route) => {
    uploads += 1;
    expect(route.request().method()).toBe("POST");
    const body = route.request().postData();
    expect(body).toContain(`filename="${provider}-holdings.csv"`);
    expect(body).toContain("synthetic template");
    return route.fulfill({
      status: 201,
      json: {
        ...fixture,
        status: "applied",
        summary: {
          ...fixture.summary,
          autoAppliedCount: fixture.rows.length,
        },
        rows: fixture.rows.map((row) => ({
          ...row,
          decisionSource: "policy",
          adjudicationStatus: "auto_applied",
        })),
      },
    });
  });
  await page.goto("/holdings/sources");
  await waitForView(page, ".investment-institutions");
  await page.getByRole("button", { name: "Import holdings" }).click();
  await page.getByLabel("Source").click();
  const label = isMobile ? "Wefunder" : "Tokenfolio";
  await page.getByRole("option", { name: label, exact: true }).click();
  await expect(
    page.getByRole("link", { name: `Download ${label} template` }),
  ).toHaveAttribute("href", `/api/holding-import-templates/${provider}`);
  await expect(page.locator(".holding-import-workspace")).toHaveScreenshot(
    `holdings-import-${provider}-template.png`,
    { animations: "disabled", maxDiffPixelRatio: 0.025 },
  );
  await expect(
    page.getByRole("button", { name: "Import file", exact: true }),
  ).toBeDisabled();
  expect(uploads).toBe(0);
  prove<number>(
    test.info(),
    "Selecting an import template uploads a file before confirmation",
    "The browser intercept records the boundary before submission",
    uploads,
    1,
    (count) => {
      assert.equal(count, 0);
    },
  );
  const fileTarget = await page.locator('input[type="file"]').boundingBox();
  expect(fileTarget).not.toBeNull();
  if (isMobile) {
    expect(fileTarget!.height).toBeGreaterThanOrEqual(44);
  }
  await expectNoHorizontalOverflow(page);
  await page.locator('input[type="file"]').setInputFiles({
    name: `${provider}-holdings.csv`,
    mimeType: "text/csv",
    buffer: Buffer.from("synthetic template"),
  });
  await expect(
    page.getByRole("button", { name: "Import file", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Import file", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Update complete" }),
  ).toBeVisible();
  expect(uploads).toBe(1);
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByText("No further review is needed.")).toBeVisible();
  await expect(page.locator(".holding-import-workspace")).toHaveScreenshot(
    `holdings-import-${provider}-complete.png`,
    { animations: "disabled", maxDiffPixelRatio: 0.025 },
  );
  await expectNoHorizontalOverflow(page);
});

test(
  "orders sources by liquidity and groups private investment setup",
  { tag: "@desktop-only" },
  async ({ page }) => {
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.route("**/api/alpha", async (route) => {
      await route.fulfill({ json: alphaFixture });
    });
    await page.route("**/api/holding-imports", async (route) => {
      await route.fulfill({ json: [] });
    });
    await page.route("**/api/automation/angellist/status", async (route) => {
      await route.fulfill({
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
      });
    });

    await page.goto("/holdings/sources");
    await waitForView(page, ".investment-institutions");
    const keelOrigin = new URL(page.url()).origin;

    await expect(
      page.getByRole("button", { name: "Copy setup command" }),
    ).toHaveCount(3);
    await expect(page.getByText("Set up on this Mac")).toHaveCount(0);
    await expect(page.locator("code")).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 2 })).toHaveText([
      "Add a bank",
      "Brokerages",
      "Private investments",
    ]);
    const privateInvestments = page.getByRole("region", {
      name: "Private investments",
    });
    const providerRows = privateInvestments.getByRole("article");
    await expect(providerRows).toHaveCount(3);
    await expect(providerRows.nth(0)).toHaveAccessibleName("AngelList");
    await expect(providerRows.nth(1)).toHaveAccessibleName("Tokenfolio");
    await expect(providerRows.nth(2)).toHaveAccessibleName("Sydecar");

    const viewportWidths = await page.evaluate(() => ({
      client: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    expect(viewportWidths.scroll).toBe(viewportWidths.client);
    prove(
      test.info(),
      "Provider setup overflows the available browser width",
      "Only rendered layout measures the full provider row",
      viewportWidths.scroll - viewportWidths.client,
      16,
      (overflow) => {
        assert.equal(overflow, 0);
      },
    );

    await page.addStyleTag({
      content: `
      .topbar,
      .mobile-nav {
        visibility: hidden !important;
      }
    `,
    });
    await expect(page.locator(".screen-stack")).toHaveScreenshot(
      "holdings-provider-agent-setup.png",
      {
        animations: "disabled",
        caret: "hide",
        maxDiffPixelRatio: 0.025,
        threshold: 0.25,
      },
    );

    const setup = privateInvestments.getByRole("article", {
      name: "Tokenfolio",
    });
    await setup.getByRole("button", { name: "Copy setup command" }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      `make provider-agent-setup PROVIDER=tokenfolio KEEL_URL=${keelOrigin}`,
    );
    await expect(setup.getByText("Copied. Paste in Terminal.")).toBeVisible();
  },
);

test("adds a new security without preselecting an unrelated prior holding", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-08-10T16:00:00.000Z") });
  const prior = {
    positionId: "position_synthetic_orbital",
    containerId: "container_synthetic_brokerage",
    name: "Orbital Systems",
    accountLabel: "Synthetic brokerage",
    ticker: "ORBT",
    instrumentType: "equity",
    snapshotId: "snapshot_synthetic_orbital",
    observedAt: "2026-08-01T12:00:00.000Z",
    quantityMicros: 40_000_000,
    valueMinor: 650_000,
  };
  const row = {
    ...robinhoodImportPreview.rows[0]!,
    id: "row_synthetic_photon",
    positionName: "PHOT · Photon Components",
    exposureName: "Photon Components",
    ownerLabel: "Synthetic brokerage",
    ticker: "PHOT",
    quantityMicros: 15_000_000,
    investedMinor: 225_000,
    administratorNavMinor: 225_000,
    costBasisMinor: null,
    action: "needs_attention",
    adjudicationStatus: "quarantined",
    decisionSource: null,
    reasonCodes: [],
    containerId: prior.containerId,
    instrumentType: "equity",
    positionId: null,
    currentSnapshotId: null,
    identityReviewId: null,
    acceptanceBlocked: false,
  };
  let added = false;
  const bodies: unknown[] = [];
  let releaseSave: () => void = () => undefined;
  const saveGate = new Promise<void>((complete) => {
    releaseSave = complete;
  });
  const comparisons: Array<string | null> = [];
  const preview = () => ({
    ...robinhoodImportPreview,
    id: "import_synthetic_new_security",
    status: added ? "applied" : "quarantined",
    summary: {
      ...robinhoodImportPreview.summary,
      rowCount: 1,
      createCount: 1,
      administratorValueCount: 1,
      autoAppliedCount: 0,
      quarantinedCount: added ? 0 : 1,
      needsAttentionCount: added ? 0 : 1,
    },
    rows: [
      {
        ...row,
        ...(added
          ? {
              adjudicationStatus: "manually_resolved",
              decisionSource: "manual",
              identityReviewId: "review_synthetic_photon",
              sourceReview: {
                id: "review_synthetic_photon",
                decision: "separate",
                priorPositionId: null,
                decisionSource: "manual",
                createdAt: "2026-08-10T16:00:00.000Z",
                appliesToThisReport: true,
                importId: "import_synthetic_new_security",
                rowId: row.id,
              },
            }
          : {}),
      },
    ],
    priorPositions: [prior],
    preservedPositions: [prior],
  });
  await page.route(/\/api\/investment-connections(?:\/auto-sync)?$/u, (route) =>
    route.fulfill({
      json: investmentState([
        investmentStatus({
          institutionLabel: "Synthetic brokerage",
          latestImportId: preview().id,
          latestAdjudication: {
            importId: preview().id,
            policyVersion: "plaid-investments-holdings-auto-v4",
            autoAppliedCount: 0,
            quarantinedCount: added ? 0 : 1,
            preservedPositionCount: 1,
            preservedObservedAt: prior.observedAt,
            baselineRefreshStatus: "not_needed",
          },
        }),
      ]),
    }),
  );
  await page.route(`**/api/holding-imports/${preview().id}`, (route) =>
    route.fulfill({ json: preview() }),
  );
  await page.route(
    `**/api/holding-imports/${preview().id}/exposures/refresh`,
    (route) => route.fulfill({ json: preview() }),
  );
  await page.route(
    `**/api/holding-imports/${preview().id}/rows/${row.id}/review*`,
    async (route) => {
      if (route.request().method() === "POST") {
        bodies.push(route.request().postDataJSON());
        if (bodies.length === 1) {
          await saveGate;
          return route.fulfill({
            status: 503,
            json: { error: "Synthetic save failure." },
          });
        }
        added = true;
        return route.fulfill({ json: preview() });
      }
      const id = new URL(route.request().url()).searchParams.get(
        "priorPositionId",
      );
      comparisons.push(id);
      return route.fulfill({
        json: {
          rowId: row.id,
          priorPositionId: id,
          currentTotalMinor: 650_000,
          sameTotalMinor: id ? 225_000 : null,
          separateTotalMinor: 875_000,
          ignoreTotalMinor: 650_000,
        },
      });
    },
  );
  await page.route("**/api/portfolio-baseline/refresh", (route) =>
    route.fulfill({ json: baselineState }),
  );
  await page.goto("/holdings/sources");
  await waitForView(page, ".investment-institutions");
  await page.getByRole("button", { name: "Resolve 1 decision" }).click();
  const form = page.locator(".public-source-decision");
  const capture = async (state: string) => {
    const root = process.env.KEEL_SOURCE_REVIEW_DIR;
    if (root)
      await page.locator(".public-source-update").screenshot({
        path: resolve(
          root,
          `new-security-${state}-${test.info().project.name}.png`,
        ),
        animations: "disabled",
        scale: "css",
        style: ".topbar,.mobile-nav{visibility:hidden!important}",
      });
  };
  await expect(form).toBeVisible();
  await expect(form.getByText(prior.name, { exact: true })).toHaveCount(0);
  await expect(
    form.getByRole("button", { name: "Confirm same holding", exact: true }),
  ).toHaveCount(0);
  await expect(
    form.getByText("Your existing holdings stay unchanged."),
  ).toBeVisible();
  const add = form.getByRole("button", { name: "Add PHOT", exact: true });
  await expect(add).toBeEnabled();
  expect(comparisons.length).toBeGreaterThan(0);
  expect(comparisons.every((id) => id === null)).toBe(true);
  prove(
    test.info(),
    "An unrelated holding is preselected for the new security",
    "The browser records the actual comparison selection",
    comparisons.filter((id) => id !== null).length,
    1,
    (selected) => {
      assert.equal(selected, 0);
    },
  );
  for (let step = 0; step < 80; step++) {
    if (await add.evaluate((element) => element === document.activeElement))
      break;
    await page.keyboard.press("Tab");
  }
  await expect(add).toBeFocused();
  const box = await add.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.width).toBeGreaterThanOrEqual(44);
  await expectNoHorizontalOverflow(page);
  await capture("initial");
  await expect(form).toHaveScreenshot("brokerage-new-holding.png", {
    animations: "disabled",
    stylePath: resolve("e2e/purchase-details.capture.css"),
  });
  await form
    .getByRole("button", { name: "Match to an existing holding" })
    .click();
  await form
    .getByRole("combobox", { name: "Prior holding", exact: true })
    .click();
  await page.getByRole("option", { name: /Orbital Systems/u }).click();
  await expect(form.getByText(prior.name, { exact: true })).toBeVisible();
  await expect(
    form.getByText(
      "You chose Orbital Systems to compare with PHOT. Confirm a match only if they are the same holding.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    form.getByRole("button", { name: "Confirm same holding", exact: true }),
  ).toBeEnabled();
  await expectNoHorizontalOverflow(page);
  expect(bodies).toEqual([]);
  await capture("explicit-comparison");
  await form
    .getByRole("button", { name: "Add as a new holding instead" })
    .click();
  await expect(form.getByText(prior.name, { exact: true })).toHaveCount(0);
  await expect(add).toBeEnabled();
  await add.click();
  await expect(
    form.getByRole("button", { name: "Saving…", exact: true }),
  ).toBeDisabled();
  await capture("saving");
  releaseSave();
  await expect(
    form.getByText(
      "Keel could not confirm whether this decision was saved. Check its status before saving again.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(add).toBeDisabled();
  expect(bodies).toHaveLength(1);
  await capture("failure");
  await form
    .getByRole("button", { name: "Check decision status", exact: true })
    .click();
  await expect(add).toBeEnabled();
  expect(bodies).toHaveLength(1);
  await add.click();
  await expect(
    page.getByText("Added as a separate holding. Your decision is saved.", {
      exact: true,
    }),
  ).toBeVisible();
  expect(bodies).toEqual([
    {
      decision: "separate",
      expectedReviewId: null,
      expectedSourceSnapshotId: null,
      priorPositionId: null,
      expectedPriorSnapshotId: null,
    },
    {
      decision: "separate",
      expectedReviewId: null,
      expectedSourceSnapshotId: null,
      priorPositionId: null,
      expectedPriorSnapshotId: null,
    },
  ]);
  await capture("saved");
});

function exceptionPreview() {
  return {
    ...importPreview,
    status: "quarantined",
    summary: {
      ...importPreview.summary,
      autoAppliedCount: 70,
      quarantinedCount: 2,
      preservedPositionCount: 0,
    },
    rows: importPreview.rows.map((row, index) => ({
      ...row,
      decisionSource: index === 0 || index === 3 ? null : "policy",
      adjudicationStatus:
        index === 0 || index === 3 ? "quarantined" : "auto_applied",
      issues:
        index === 0
          ? [
              "Check the legal position and owner. This may overlap a previously recorded position.",
            ]
          : row.issues,
    })),
  };
}

test(
  "shows only unresolved private positions and safely retries their decisions",
  { tag: "@mobile-only" },
  async ({ page }) => {
    const preview = exceptionPreview();
    const bodies: Array<{
      decisions: Array<{ rowId: string; decision: string }>;
    }> = [];
    await page.route("**/api/alpha", (route) =>
      route.fulfill({ json: alphaFixture }),
    );
    await page.route(`**/api/holding-imports/${preview.id}`, (route) =>
      route.fulfill({ json: preview }),
    );
    await page.route(
      `**/api/holding-imports/${preview.id}/reconcile`,
      (route) => route.fulfill({ json: preview }),
    );
    await page.route(`**/api/holding-imports/${preview.id}/apply`, (route) => {
      bodies.push(route.request().postDataJSON());
      return bodies.length === 1
        ? route.fulfill({
            status: 409,
            json: { error: "The update changed. Try again." },
          })
        : route.fulfill({
            json: {
              importId: preview.id,
              createdCount: 69,
              updatedCount: 1,
              unchangedCount: 1,
              rejectedCount: 1,
              lockedValueCount: 22,
            },
          });
    });
    await page.goto(`/holdings/imports/${preview.id}`);
    await expect(
      page.getByRole("heading", { name: "2 positions need attention" }),
    ).toBeVisible();
    await expect(page.locator(".import-table tbody tr")).toHaveCount(2);
    await expect(
      page.getByText("70 positions recorded automatically", { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByText(preview.rows[1]!.positionName, { exact: true }),
    ).toHaveCount(0);
    // Capture the tall component without the viewport navigation overlay.
    const snapshotStyle = await page.addStyleTag({
      content: ".topbar, .mobile-nav { visibility: hidden !important; }",
    });
    await expect(page.locator(".holding-import-workspace")).toHaveScreenshot(
      "holdings-import-exceptions.png",
      { animations: "disabled", maxDiffPixelRatio: 0.025 },
    );
    await snapshotStyle.evaluate((style) => {
      style.textContent = "";
    });
    await page
      .getByRole("checkbox", {
        name: `Accept update for ${preview.rows[0]!.positionName}`,
      })
      .check();
    await page
      .getByRole("button", { name: "Apply 1 and dismiss the rest" })
      .click();
    await expect(
      page.getByText("The update changed. Try again."),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Apply 1 and dismiss the rest" })
      .click();
    await expect(
      page.getByRole("heading", { name: "Exceptions resolved" }),
    ).toBeVisible();
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toEqual(bodies[1]);
    prove(
      test.info(),
      "Retry silently accepts a previously rejected exception",
      "The outgoing retry body shows both decisions after a conflict",
      bodies[1]!.decisions.map(({ decision }) => decision),
      ["accepted", "accepted"],
      (decisions) => {
        assert.deepEqual(decisions, ["accepted", "rejected"]);
      },
    );
    expect(
      bodies[1]?.decisions.map(({ rowId, decision }) => ({ rowId, decision })),
    ).toEqual([
      { rowId: preview.rows[0]!.id, decision: "accepted" },
      { rowId: preview.rows[3]!.id, decision: "rejected" },
    ]);
    await expectNoHorizontalOverflow(page);
  },
);

test(
  "keeps an expired cash redirect visible after the account view loads",
  { tag: "@mobile-only" },
  async ({ page }) => {
    await page.addInitScript(() => {
      sessionStorage.setItem("keel.plaidOauthFlow", "cash");
      sessionStorage.setItem(
        "keel.cashLinkRedirect",
        "synthetic..expired.bank.ticket",
      );
      sessionStorage.setItem("keel.investmentLinkMode", "add");
      sessionStorage.setItem(
        "keel.investmentLinkRedirect",
        "synthetic..stale.broker.ticket",
      );
    });
    const requests: string[] = [];
    await page.route("**/api/*/link-token", async (route) => {
      requests.push(new URL(route.request().url()).pathname);
      await route.fulfill({ status: 400, json: { error: "Expired" } });
    });
    const message = page.getByText(
      "The cash account connection could not be reopened.",
    );
    await page.route("**/api/cash-accounts", async (route) => {
      await message.waitFor({ timeout: 5000 });
      await route.fallback();
    });
    await page.route("**/api/automation/angellist/status", (route) =>
      route.fulfill({
        json: {
          version: 1,
          status: "setup_required",
          interval: "weekly",
          runStatus: null,
          lastSeenAt: null,
          lastCompletedAt: null,
          nextRunAt: null,
          latestImportId: null,
          errorCode: null,
        },
      }),
    );
    await page.goto("/holdings?oauth_state_id=synthetic");
    await expect(
      page.getByRole("heading", { name: "Add a bank" }),
    ).toBeVisible();
    await expect(message).toBeVisible();
    prove(
      test.info(),
      "A bank callback also reopens a stale brokerage flow",
      "Both products share a redirect path in a real tab",
      requests,
      [
        "/api/cash-accounts/link-token",
        "/api/investment-connections/link-token",
      ],
      (paths) => {
        assert.deepEqual(paths, ["/api/cash-accounts/link-token"]);
      },
    );
    expect(
      await page.evaluate(() =>
        sessionStorage.getItem("keel.cashLinkRedirect"),
      ),
    ).toBeNull();
  },
);

test(
  "connects Robinhood through Investments and isolates exceptions",
  { tag: "@mobile-only" },
  async ({ page }) => {
    const exchangeBodies: unknown[] = [];
    const redirects: (string | undefined)[] = [];
    const ticket = "synthetic..nonce.encrypted.tag";
    let markResuming!: () => void;
    const resuming = new Promise<void>((resolve) => {
      markResuming = resolve;
    });
    await page.unroute("**/api/investment-connections");
    await page.unroute("**/api/investment-holdings");
    await routeHoldingsPage(page, {
      householdName: alphaFixture.dashboard.householdName,
      holdings: alphaFixture.holdings,
      investmentHoldings: {
        ...emptyInvestmentHoldingsView,
        authorizationStatus: "available",
      },
      acceptedCashAccounts: [],
      pendingImports: [],
    });
    await page.addInitScript(() => {
      (
        window as unknown as {
          Plaid: {
            create: (input: {
              token: string;
              receivedRedirectUri?: string;
              onSuccess: (token: string) => void;
            }) => {
              destroy: () => void;
              open: () => void;
            };
          };
        }
      ).Plaid = {
        create: ({ token, receivedRedirectUri, onSuccess }) => ({
          destroy: () => undefined,
          open: () => {
            if (
              token !== "link-synthetic" ||
              JSON.stringify(sessionStorage).includes(token)
            ) {
              throw new Error("Unexpected or persisted Link token");
            }
            if (receivedRedirectUri === undefined) {
              window.location.search = "?oauth_state_id=synthetic";
              return;
            }
            if (receivedRedirectUri === window.location.href)
              window.setTimeout(() => onSuccess("public-synthetic"), 0);
          },
        }),
      };
    });
    await page.route("**/api/alpha", async (route) => {
      await route.fulfill({ json: alphaFixture });
    });
    await page.route("**/api/holding-imports", async (route) => {
      await route.fulfill({ json: [] });
    });
    await page.route("**/api/automation/angellist/status", async (route) => {
      await route.fulfill({
        json: {
          version: 1,
          status: "ready",
          interval: "weekly",
          runStatus: null,
          lastSeenAt: "2026-08-09T16:00:00.000Z",
          lastCompletedAt: "2026-08-03T16:00:00.000Z",
          nextRunAt: "2026-08-16T16:00:00.000Z",
          latestImportId: null,
          errorCode: null,
        },
      });
    });
    await page.route("**/api/investment-connections", async (route) => {
      const returning = page.url().includes("oauth_state_id");
      if (returning) await resuming;
      await route.fulfill({
        json: investmentState(
          returning ? [investmentStatus({ lastSyncedAt: null })] : [],
        ),
      });
    });
    await page.route("**/api/investment-connections/auto-sync", (route) =>
      route.fulfill({ json: investmentState([]) }),
    );
    await page.route("**/api/investment-holdings", async (route) => {
      await route.fulfill({
        json: {
          ...emptyInvestmentHoldingsView,
          authorizationStatus: "available",
        },
      });
    });
    await page.route(
      "**/api/investment-connections/link-token",
      async (route) => {
        redirects.push(route.request().headers()["x-keel-link-redirect"]);
        if (redirects.length === 2) {
          // Let a due brokerage refresh rerender the parent while Link waits.
          const fresh = page.waitForResponse("**/api/holdings-page", {
            timeout: 5000,
          });
          markResuming();
          await (await fresh).finished();
          await page.evaluate(
            () =>
              new Promise<void>((resolve) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => resolve()),
                ),
              ),
          );
        }
        await route.fulfill({
          json: {
            linkToken: "link-synthetic",
            redirectTicket: ticket,
            expiration: "2026-08-10T16:30:00.000Z",
          },
        });
      },
    );
    await page.route(
      "**/api/investment-connections/exchange",
      async (route) => {
        exchangeBodies.push(route.request().postDataJSON());
        await route.fulfill({
          json: investmentStatus({
            lastSyncedAt: "2026-08-10T16:00:00.000Z",
            latestImportId: robinhoodImportPreview.id,
            latestAdjudication: {
              importId: robinhoodImportPreview.id,
              policyVersion: "plaid-investments-holdings-auto-v4",
              autoAppliedCount: 2,
              quarantinedCount: 1,
              preservedPositionCount: 1,
              baselineRefreshStatus: "refreshed",
            },
          }),
        });
      },
    );
    await page.route(
      /\/api\/holding-imports\/holding_import_synthetic_robinhood$/,
      async (route) => {
        await route.fulfill({ json: robinhoodImportPreview });
      },
    );

    await page.route(
      "**/api/holding-imports/holding_import_synthetic_robinhood/rows/*/review*",
      (route) =>
        route.fulfill({
          json: {
            rowId: "robinhood_row_3",
            priorPositionId: null,
            currentTotalMinor: null,
            sameTotalMinor: null,
            separateTotalMinor: null,
            ignoreTotalMinor: null,
          },
        }),
    );
    await page.goto("/holdings/sources");
    await waitForView(page, ".investment-institutions");
    await expect(
      page.getByRole("heading", { name: "Brokerages" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Add brokerage" }).click();

    await expect(page).toHaveURL(/\/holdings\/sources$/u);
    await expect(
      page.getByText(
        "2 positions updated automatically. 1 decision needs you.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      page.getByText(
        "1 unreported holding is still counted at its last accepted value.",
        {
          exact: true,
        },
      ),
    ).toBeVisible();
    await expect(
      page.getByText("The position identity conflicts", { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Confirm same holding", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Add as a new holding", exact: true }),
    ).toBeDisabled();
    const viewportWidths = await page.evaluate(() => ({
      client: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    expect(viewportWidths.scroll).toBe(viewportWidths.client);
    await page.addStyleTag({
      content: `
      .topbar,
      .mobile-nav {
        visibility: hidden !important;
      }
    `,
    });
    const reviewRoot = process.env.KEEL_SOURCE_REVIEW_DIR;
    if (reviewRoot)
      await page.locator(".public-source-update").screenshot({
        path: resolve(
          reviewRoot,
          `invalid-source-${test.info().project.name}.png`,
        ),
        animations: "disabled",
        scale: "css",
      });
    await expect(page.locator(".screen-stack")).toHaveScreenshot(
      "holdings-robinhood-exceptions.png",
      {
        animations: "disabled",
        caret: "hide",
        maxDiffPixelRatio: 0.025,
        threshold: 0.25,
      },
    );

    await expect(page.getByRole("button", { name: "Check now" })).toBeVisible();
    prove(
      test.info(),
      "A returning tab sends an unprotected token or issues another Link session",
      "Only the browser reload runs the redirect and storage lifecycle",
      redirects,
      ["prepare", "link-synthetic"],
      (values) => {
        assert.deepEqual(values, ["prepare", ticket]);
      },
    );
    expect(
      await page.evaluate(() =>
        sessionStorage.getItem("keel.investmentLinkRedirect"),
      ),
    ).toBeNull();
    expect(exchangeBodies).toEqual([{ publicToken: "public-synthetic" }]);
  },
);

test(
  "requests an AngelList update from the phone-safe Holdings flow",
  { tag: "@mobile-only" },
  async ({ page }) => {
    const intervalUpdates: unknown[] = [];
    let interval = "weekly";
    let running = false;

    const overview = () => ({
      version: 1,
      status: running ? "running" : "ready",
      interval,
      runStatus: running ? "queued" : null,
      lastSeenAt: "2026-08-09T16:00:00.000Z",
      lastCompletedAt: "2026-08-08T16:00:00.000Z",
      nextRunAt:
        interval === "off"
          ? null
          : interval === "daily"
            ? "2026-08-10T16:00:00.000Z"
            : "2026-08-16T16:00:00.000Z",
      latestImportId: null,
      errorCode: null,
    });

    await page.route("**/api/alpha", async (route) => {
      await route.fulfill({ json: alphaFixture });
    });
    await page.route("**/api/holding-imports", async (route) => {
      await route.fulfill({ json: [] });
    });
    await page.route("**/api/automation/angellist/status", async (route) => {
      await route.fulfill({ json: overview() });
    });
    await page.route(
      "**/api/automation/angellist/mac-agent/config",
      async (route) => {
        const body = route.request().postDataJSON() as { interval: string };
        intervalUpdates.push(body);
        interval = body.interval;
        await route.fulfill({ json: overview() });
      },
    );
    await page.route("**/api/automation/angellist/run", async (route) => {
      running = true;
      await route.fulfill({
        json: {
          version: 1,
          runId: "11111111-1111-4111-8111-111111111111",
          status: "queued",
        },
        status: 202,
      });
    });
    await page.route(
      "**/api/automation/provider-holdings/*/status",
      async (route) => {
        const provider = new URL(route.request().url()).pathname
          .split("/")
          .at(-2);
        await route.fulfill({
          json: { ...overview(), provider, interval: "daily" },
        });
      },
    );

    await page.goto("/holdings/sources");
    await waitForView(page, ".investment-institutions");
    const privateInvestments = page.getByRole("region", {
      name: "Private investments",
    });
    await expect(
      privateInvestments.getByRole("heading", { level: 3 }),
    ).toHaveCount(3);
    const angelList = privateInvestments.getByRole("article", {
      name: "AngelList",
      exact: true,
    });
    const intervalSelect = angelList.getByRole("combobox", {
      name: "Automatic updates",
    });
    await expect(intervalSelect).toHaveText("Weekly");
    await expect(
      privateInvestments.getByText(
        "Clear positions update automatically. Only uncertain positions need review.",
      ),
    ).toBeVisible();

    const viewportWidths = await page.evaluate(() => ({
      client: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    expect(viewportWidths.scroll).toBe(viewportWidths.client);

    await page.addStyleTag({
      content: `
      .topbar,
      .mobile-nav {
        visibility: hidden !important;
      }
    `,
    });
    await expect(page.locator(".screen-stack")).toHaveScreenshot(
      "holdings-angellist-mac-agent.png",
      {
        animations: "disabled",
        caret: "hide",
        maxDiffPixelRatio: 0.025,
        threshold: 0.25,
      },
    );

    await intervalSelect.click();
    await page.getByRole("option", { name: "Daily" }).click();
    await expect(page.getByText("AngelList will update daily.")).toBeVisible();
    expect(intervalUpdates).toEqual([{ interval: "daily" }]);
    prove(
      test.info(),
      "A daily interval choice sends a weekly schedule",
      "The phone control must serialize the chosen interval into the update",
      intervalUpdates,
      [{ interval: "weekly" }],
      (intervals) => {
        assert.deepEqual(intervals, [{ interval: "daily" }]);
      },
    );

    await privateInvestments
      .getByRole("article", { name: "AngelList", exact: true })
      .getByRole("button", { name: "Queue update" })
      .click();
    await expect(
      privateInvestments
        .getByRole("article", { name: "AngelList", exact: true })
        .getByText("Update queued", { exact: true })
        .first(),
    ).toBeVisible();
    await expect(
      page.getByText(
        "AngelList update queued for the agent’s next daily check.",
      ),
    ).toBeVisible();
    await expect(
      privateInvestments
        .getByRole("article", { name: "AngelList", exact: true })
        .getByRole("button", { name: "Queue update" }),
    ).toHaveCount(0);
  },
);

test(
  "starts a provider-scoped browser reconnect without terminal handoff",
  { tag: "@desktop-only" },
  async ({ page }) => {
    await page.clock.install({ time: new Date("2026-08-26T11:00:00.000Z") });
    let reconnectChecks = 0;
    let reconnectStarts = 0;
    let readbackAttempts = 0;
    let alphaChecks = 0;
    const sessionId = "22222222-2222-4222-8222-222222222222";
    let sessionStatus: "ready" | "opened" | "connected" = "ready";
    let agentStatus: "needs_attention" | "running" = "needs_attention";
    let releaseReadback: () => void = () => undefined;
    const readback = new Promise<void>((complete) => {
      releaseReadback = complete;
    });
    await page.addInitScript(() => {
      window.open = () => null;
      const attempts: number[] = [];
      Object.defineProperty(window, "__syntheticReconnectAttempts", {
        value: attempts,
      });
      const request = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = input instanceof Request ? input.url : input.toString();
        if (url.includes("/api/automation/provider-browser/sessions/"))
          attempts.push(Date.now());
        return request(input, init);
      };
    });
    await page.route("**/api/alpha", async (route) => {
      alphaChecks++;
      await route.fulfill({ json: alphaFixture });
    });
    await page.route("**/api/holding-imports", async (route) => {
      await route.fulfill({ json: [] });
    });
    await page.route("**/api/automation/angellist/status", async (route) => {
      if (sessionStatus === "connected") {
        await readback;
        readbackAttempts++;
        if (readbackAttempts === 1) {
          await route.fulfill({ status: 503 });
          return;
        }
      }
      await route.fulfill({
        json: {
          version: 1,
          status: agentStatus,
          interval: "daily",
          runStatus: agentStatus === "running" ? "queued" : null,
          lastSeenAt: "2026-08-26T12:00:00.000Z",
          lastCompletedAt: "2026-08-25T12:00:00.000Z",
          nextRunAt: "2026-08-27T12:00:00.000Z",
          latestImportId: "import_synthetic_angellist",
          errorCode:
            agentStatus === "needs_attention"
              ? "angellist_sign_in_required"
              : null,
        },
      });
    });
    await page.route(
      "**/api/automation/provider-holdings/*/status",
      async (route) => {
        const provider = new URL(route.request().url()).pathname
          .split("/")
          .at(-2);
        await route.fulfill({
          json: {
            version: 1,
            provider,
            status: "ready",
            interval: "daily",
            runStatus: null,
            lastSeenAt: "2026-08-26T12:00:00.000Z",
            lastCompletedAt: "2026-08-25T12:00:00.000Z",
            nextRunAt: "2026-08-27T12:00:00.000Z",
            latestImportId: null,
            errorCode: null,
          },
        });
      },
    );
    await page.route(
      "**/api/automation/provider-browser/angellist/reconnect",
      async (route) => {
        expect(route.request().method()).toBe("POST");
        reconnectStarts++;
        // Start the session clock only after its initiating request reaches Keel.
        await page.clock.pauseAt(new Date("2026-08-26T12:00:00.000Z"));
        await route.fulfill({
          status: 202,
          json: {
            version: 1,
            id: sessionId,
            provider: "angellist",
            status: "requested",
            requestedAt: "2026-08-26T12:00:00.000Z",
            expiresAt: "2026-08-26T12:15:00.000Z",
            openedAt: null,
            connectedAt: null,
            errorCode: null,
          },
        });
      },
    );
    await page.route(
      `**/api/automation/provider-browser/sessions/${sessionId}`,
      async (route) => {
        reconnectChecks++;
        await route.fulfill({
          json: {
            version: 1,
            id: sessionId,
            provider: "angellist",
            status: sessionStatus,
            requestedAt: "2026-08-26T12:00:00.000Z",
            expiresAt: "2026-08-26T12:15:00.000Z",
            openedAt:
              sessionStatus === "ready" ? null : "2026-08-26T12:01:00.000Z",
            connectedAt:
              sessionStatus === "connected" ? "2026-08-26T12:02:00.000Z" : null,
            errorCode: null,
          },
        });
      },
    );

    await page.goto("/holdings/sources");
    await waitForView(page, ".investment-institutions");
    await page.getByRole("button", { name: "Reconnect AngelList" }).click();
    await expect(
      page.getByRole("button", { name: "Preparing browser…" }),
    ).toBeVisible();
    await page.clock.runFor(5_100);
    const openLink = page.getByRole("link", { name: "Open AngelList" });
    await expect(openLink).toHaveAttribute(
      "href",
      `/api/automation/provider-browser/sessions/${sessionId}/open`,
    );
    await expect(openLink).toHaveAttribute("data-slot", "button-link");
    await expect(page.locator("body")).not.toContainText("SSH");
    await expect(page.locator("body")).not.toContainText("VNC");
    await expect(page.locator("body")).not.toContainText("Paste in Terminal");

    const firstAttempts = await page.evaluate(
      () =>
        (Reflect.get(window, "__syntheticReconnectAttempts") as number[])
          .length,
    );
    await page.clock.runFor(1_000);
    expect(
      await page.evaluate(
        () =>
          (Reflect.get(window, "__syntheticReconnectAttempts") as number[])
            .length,
      ),
      "Reconnect checks must wait five seconds",
    ).toBe(firstAttempts);

    // Returned status objects and focus events must not restart the effect or
    // bypass the shared five-second clock. Hidden tabs do no background work.
    const firstCount = reconnectChecks;
    for (let index = 0; index < 10; index++) {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.clock.runFor(100);
    }
    expect(reconnectChecks - firstCount).toBeLessThanOrEqual(1);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const hiddenCount = reconnectChecks;
    await page.clock.runFor(60_000);
    expect(reconnectChecks).toBe(hiddenCount);
    sessionStatus = "opened";
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "visible",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.clock.runFor(1);
    expect(alphaChecks).toBe(0);
    await expect(
      page.getByText(
        "Finish signing in to AngelList. When the private screen closes, return to Keel.",
        { exact: true },
      ),
    ).toBeVisible();

    sessionStatus = "connected";
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.clock.runFor(5_100);
    const angelList = page.getByRole("article", {
      name: "AngelList",
      exact: true,
    });
    const successNotice = angelList.getByText("AngelList sign-in confirmed.", {
      exact: true,
    });
    const signInRequired = angelList.getByText(
      "Sign in again to resume updates",
      {
        exact: true,
      },
    );
    const reconnect = angelList.getByRole("button", {
      name: "Reconnect AngelList",
    });
    await expect(
      angelList.getByRole("status").getByText("Checking AngelList connection…"),
    ).toBeVisible();
    await expect(successNotice).toHaveCount(0);
    await expect(signInRequired).toHaveCount(0);
    await expect(reconnect).toHaveCount(0);

    agentStatus = "running";
    releaseReadback();
    const retryStatus = angelList.getByRole("button", {
      name: "Check AngelList status again",
    });
    await expect(retryStatus).toBeVisible();
    await expect(successNotice).toHaveCount(0);
    await expect(signInRequired).toHaveCount(0);
    await expect(reconnect).toHaveCount(0);

    await retryStatus.press("Enter");
    await expect(successNotice).toBeVisible();
    const heading = angelList.getByRole("heading", { name: "AngelList" });
    await expect(heading).toBeFocused();
    await expect(heading).toHaveCSS("outline-style", "solid");
    await expect(retryStatus).toHaveCount(0);
    expect(reconnectStarts).toBe(1);
    prove<number>(
      test.info(),
      "A readback retry starts a second provider browser session",
      "The browser route separates session creation from status checks",
      reconnectStarts,
      2,
      (count) => {
        assert.equal(count, 1);
      },
    );
    expect(readbackAttempts).toBe(2);
    await expect(angelList.getByText(/^Holdings updated /u)).toBeVisible();
    await expect(
      angelList.getByText("Update queued", { exact: true }),
    ).toHaveCount(1);
    await expect(
      angelList.getByRole("status").getByText("Update queued"),
    ).toBeVisible();
    await expect(
      angelList.getByRole("button", { name: "Queue update" }),
    ).toHaveCount(0);
    await expect(signInRequired).toHaveCount(0);

    agentStatus = "needs_attention";
    await page.clock.runFor(10_100);
    await expect(signInRequired).toBeVisible();
    await expect(angelList.getByText(/^Holdings updated /u)).toBeVisible();
    await expect(successNotice).toHaveCount(0);
    await expect(reconnect).toBeVisible();

    const completedCount = reconnectChecks;
    await page.clock.runFor(60_000);
    expect(reconnectChecks).toBe(completedCount);
    await page.getByText("Troubleshooting", { exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Copy AngelList repair command" }),
    ).toBeVisible();
  },
);

test("recovers a failed Sydecar browser start with one explicit retry", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-08-26T12:00:00.000Z") });
  await page.addInitScript(() => {
    window.open = () => null;
  });
  let sessionId = "33333333-3333-4333-8333-333333333333";
  let starts = 0;
  let cancelled = 0;
  let sessionStatus = "requested";
  const session = () => ({
    version: 1,
    id: sessionId,
    provider: "sydecar",
    status: sessionStatus,
    requestedAt: "2026-08-26T12:00:00.000Z",
    expiresAt: "2026-08-26T12:15:00.000Z",
    openedAt: null,
    connectedAt: null,
    errorCode: sessionStatus === "failed" ? "browser_unavailable" : null,
  });
  const overview = {
    version: 1,
    status: "ready",
    interval: "daily",
    runStatus: null,
    lastSeenAt: "2026-08-26T12:00:00.000Z",
    lastCompletedAt: "2026-08-25T12:00:00.000Z",
    nextRunAt: "2026-08-27T12:00:00.000Z",
    latestImportId: null,
    errorCode: null,
  };
  await page.route("**/api/automation/angellist/status", (route) =>
    route.fulfill({ json: overview }),
  );
  await page.route("**/api/automation/provider-holdings/*/status", (route) => {
    const provider = new URL(route.request().url()).pathname.split("/").at(-2);
    return route.fulfill({
      json: {
        ...overview,
        provider,
        ...(provider === "sydecar"
          ? {
              status: "needs_attention",
              errorCode: "provider_sign_in_required",
            }
          : {}),
      },
    });
  });
  await page.route(
    "**/api/automation/provider-browser/sydecar/reconnect",
    async (route) => {
      expect(route.request().method()).toBe("POST");
      starts++;
      sessionId = `33333333-3333-4333-8333-${String(starts).padStart(12, "0")}`;
      sessionStatus = "requested";
      await route.fulfill({ status: 202, json: session() });
    },
  );
  await page.route("**/api/automation/provider-browser/sessions/*", (route) => {
    if (route.request().method() === "DELETE") {
      cancelled++;
      sessionStatus = "cancelled";
    } else {
      expect(route.request().method()).toBe("GET");
    }
    return route.fulfill({ json: session() });
  });
  await page.goto("/holdings/sources");
  await waitForView(page, ".investment-institutions");
  const sources = page.getByRole("region", { name: "Private investments" });
  const sydecar = sources.getByRole("article", {
    name: "Sydecar",
    exact: true,
  });
  const reconnect = sydecar.getByRole("button", { name: "Reconnect Sydecar" });
  await expect(reconnect).toBeVisible();
  await expect(sources.getByText("Working", { exact: true })).toHaveCount(0);
  await expect(sources.getByText("Last agent check")).toHaveCount(0);
  await expect(sources.getByRole("heading", { level: 3 })).toHaveText([
    "AngelList",
    "Tokenfolio",
    "Sydecar",
  ]);
  await expect(sydecar).toContainText("Updated Aug 25, 2026");
  await expect(sydecar).not.toContainText("Next Aug 27, 2026");
  await expectNoHorizontalOverflow(page);
  // Use the real navigation for keyboard focus before any capture.
  await page.keyboard.press("Tab");
  for (
    let index = 0;
    index < 30 &&
    !(await reconnect.evaluate((el) => el === document.activeElement));
    index++
  ) {
    await page.keyboard.press("Tab");
  }
  await expect(reconnect).toBeFocused();
  await expect(reconnect).toBeInViewport();
  const box = await reconnect.boundingBox();
  if (test.info().project.name === "mobile-chromium") {
    expect(box?.height).toBeGreaterThanOrEqual(44);
  }
  const capture = {
    animations: "disabled" as const,
    scale: "css" as const,
    style: ".topbar, .mobile-nav { visibility: hidden !important; }",
  };
  await expect(sources).toHaveScreenshot(
    "private-investment-updates.png",
    capture,
  );
  await page.keyboard.press("Enter");
  await expect(
    sydecar.getByRole("button", { name: "Preparing browser…" }),
  ).toBeDisabled();
  await expect(sydecar.getByText("Preparing a private browser…")).toHaveCount(
    0,
  );
  await saveReviewImage(sources, {
    path: test.info().outputPath("private-updates-preparing.png"),
    ...capture,
  });
  sessionStatus = "failed";
  await page.clock.runFor(5_100);
  const failure = sydecar.getByText(
    "The secure browser could not start. Try again, or open Troubleshooting if it keeps failing.",
  );
  await expect(failure).toBeVisible();
  const bodySize = await page
    .locator("body")
    .evaluate((element) =>
      getComputedStyle(element).getPropertyValue("--text-body").trim(),
    );
  await expect(failure).toHaveCSS("font-size", bodySize);
  await expect(failure).toHaveCSS("font-weight", "500");
  await expect(reconnect).toBeEnabled();
  expect(starts).toBe(1);
  await saveReviewImage(sources, {
    path: test.info().outputPath("private-updates-failed.png"),
    ...capture,
  });
  // Let the disclosure animation settle in real time before capturing it.
  await page.clock.resume();
  await sydecar.getByRole("button", { name: "Troubleshooting" }).click();
  await sydecar
    .getByRole("button", { name: "Copy Sydecar repair command" })
    .scrollIntoViewIfNeeded();
  await expect(
    sydecar.getByRole("button", { name: "Copy Sydecar repair command" }),
  ).toBeInViewport();
  await expect(sydecar).toContainText(
    "Update computer last checked Aug 26, 2026.",
  );
  await saveReviewImage(sources, {
    path: test.info().outputPath("private-updates-details.png"),
    ...capture,
  });
  await reconnect.click();
  expect(starts).toBe(2);
  await expect(
    sydecar.getByRole("button", { name: "Preparing browser…" }),
  ).toBeDisabled();
  sessionStatus = "ready";
  await page.clock.runFor(5_100);
  const open = sydecar.getByRole("link", { name: "Open Sydecar" });
  await expect(open).toBeVisible();
  await expect(open).toHaveAttribute(
    "href",
    `/api/automation/provider-browser/sessions/${sessionId}/open`,
  );
  await page.reload();
  await waitForView(page, ".investment-institutions");
  await expect(
    sydecar.getByRole("link", { name: "Open Sydecar" }),
  ).toBeVisible();
  expect(starts).toBe(2);
  await sydecar.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(reconnect).toBeEnabled();
  expect(cancelled).toBe(1);
  prove<number>(
    test.info(),
    "Cancelling the recovered browser leaves its provider session open",
    "The browser observes cancellation separately from closing the dialog",
    cancelled,
    0,
    (count) => {
      assert.equal(count, 1);
    },
  );
  await expectNoHorizontalOverflow(page);
});

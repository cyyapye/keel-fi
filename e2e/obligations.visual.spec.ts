import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";
import { prove } from "../scripts/test-support/prove";
import {
  createLiabilityImpact,
  LiabilitiesStateSchema,
} from "../packages/domain/src/index";
import { expect, test, type Page } from "@playwright/test";

const captureDesignReview = process.env.KEEL_CAPTURE_DESIGN_VARIANTS === "1";
const observedAt = "2026-08-14T16:00:00.000Z";
const connectionId = "liability_connection_demo_bank";
const proposalId = "liability_proposal_demo_bank";

const planning = {
  currentFiEligibleLiquidMinor: 182_500_000,
  protectedCashFloorMinor: 10_300_000,
  householdBurnMonthlyMinor: 2_850_000,
  businessBurnMonthlyMinor: 1_250_000,
  fiTargetMinor: 325_000_000,
} as const;

const proposal = {
  id: proposalId,
  connectionId,
  institutionLabel: "Northstar Demo Bank",
  source: "plaid",
  status: "pending_review",
  refreshKind: "live",
  observedAt,
  retrievedAt: observedAt,
  summary: {
    rowCount: 3,
    reportedCount: 2,
    needsAttentionCount: 1,
    notReportedCount: 0,
    totalReportedMinor: 5_040_000,
  },
  rows: [
    {
      id: "liability_row_card",
      naturalKeySha256: "1".repeat(64),
      source: "plaid",
      institutionLabel: "Northstar Demo Bank",
      accountLabel: "Everyday card",
      kind: "credit_card",
      classification: "revolving",
      balanceMinor: 240_000,
      valueState: "reported",
      paymentMinor: 12_500,
      interestRatePpm: 219_900,
      nextPaymentDueDate: "2026-09-01",
      isOverdue: false,
      effectiveDate: "2026-08-01",
      observedAt,
      priorBalanceMinor: 255_000,
      priorValueState: "reported",
      action: "update_obligation",
      issues: [],
    },
    {
      id: "liability_row_student",
      naturalKeySha256: "2".repeat(64),
      source: "plaid",
      institutionLabel: "Northstar Demo Bank",
      accountLabel: "Graduate loan",
      kind: "student_loan",
      classification: "scheduled",
      balanceMinor: 4_800_000,
      valueState: "reported",
      paymentMinor: 45_000,
      interestRatePpm: 62_500,
      nextPaymentDueDate: "2026-09-12",
      isOverdue: false,
      effectiveDate: "2026-08-01",
      observedAt,
      priorBalanceMinor: null,
      priorValueState: null,
      action: "new_obligation",
      issues: [],
    },
    {
      id: "liability_row_unsupported",
      naturalKeySha256: "3".repeat(64),
      source: "plaid",
      institutionLabel: "Northstar Demo Bank",
      accountLabel: "Foreign revolving line",
      kind: "credit_card",
      classification: "revolving",
      balanceMinor: null,
      valueState: "unsupported",
      paymentMinor: null,
      interestRatePpm: null,
      nextPaymentDueDate: null,
      isOverdue: null,
      effectiveDate: "2026-08-14",
      observedAt,
      priorBalanceMinor: null,
      priorValueState: null,
      action: "needs_attention",
      issues: ["Only USD liabilities are supported."],
    },
  ],
} as const;

const acceptedCard = {
  id: "liability_fact_card",
  naturalKeySha256: "1".repeat(64),
  connectionId,
  source: "plaid",
  institutionLabel: "Northstar Demo Bank",
  accountLabel: "Everyday card",
  kind: "credit_card",
  classification: "revolving",
  balanceMinor: 255_000,
  valueState: "reported",
  paymentMinor: 12_500,
  paymentTreatment: "reserve_from_liquidity",
  interestRatePpm: 219_900,
  nextPaymentDueDate: "2026-08-10",
  isOverdue: true,
  effectiveDate: "2026-07-01",
  observedAt: "2026-07-14T16:00:00.000Z",
  retrievedAt: "2026-07-14T16:00:00.000Z",
  acceptedAt: "2026-07-14T16:05:00.000Z",
  freshness: "current",
} as const;

const staleUnknownMortgage = {
  id: "liability_fact_mortgage",
  naturalKeySha256: "4".repeat(64),
  connectionId: null,
  source: "manual",
  institutionLabel: "Manual entry",
  accountLabel: "Family mortgage",
  kind: "mortgage",
  classification: "scheduled",
  balanceMinor: null,
  valueState: "unavailable",
  paymentMinor: null,
  paymentTreatment: "already_in_plan",
  interestRatePpm: null,
  nextPaymentDueDate: null,
  isOverdue: null,
  effectiveDate: "2026-05-01",
  observedAt: "2026-05-01T16:00:00.000Z",
  retrievedAt: "2026-05-01T16:00:00.000Z",
  acceptedAt: "2026-05-01T16:05:00.000Z",
  freshness: "stale",
} as const;

const pendingState = {
  version: 1,
  configured: true,
  status: "ready",
  connections: [
    {
      id: connectionId,
      institutionLabel: "Northstar Demo Bank",
      status: "ready",
      lastCheckedAt: observedAt,
      liveRefreshLimit: 4,
      liveRefreshesUsed: 1,
      liveRefreshesRemaining: 3,
    },
  ],
  acceptedLiabilities: [acceptedCard, staleUnknownMortgage],
  pendingProposals: [proposal],
  planning,
  impact: {
    liabilityCount: 2,
    totalOutstandingMinor: 255_000,
    unknownBalanceCount: 1,
    unknownPaymentCount: 1,
    overdueCount: 1,
    reservedPaymentMinor: 12_500,
    addedHouseholdBurnMinor: 0,
    netLiquidityMinor: 182_487_500,
    adjustedHouseholdBurnMonthlyMinor: 2_850_000,
    adjustedTotalBurnMonthlyMinor: 4_100_000,
    protectedRunwayMonths: 41,
    obligationAdjustedFiGapMinor: 142_512_500,
  },
  errorCode: null,
} as const;

const appliedState = {
  ...pendingState,
  recentReviews: [
    {
      proposalId,
      decidedAt: observedAt,
      changeNote: "Checked both payments.",
      rows: proposal.rows.map((r, i) => ({
        ...r,
        paymentTreatment: [
          "reserve_from_liquidity",
          "add_to_household_burn",
          null,
        ][i],
      })),
    },
  ],
  acceptedLiabilities: [
    { ...acceptedCard, balanceMinor: 240_000, isOverdue: false },
    staleUnknownMortgage,
    {
      id: "liability_fact_student",
      naturalKeySha256: "2".repeat(64),
      connectionId,
      source: "plaid",
      institutionLabel: "Northstar Demo Bank",
      accountLabel: "Graduate loan",
      kind: "student_loan",
      classification: "scheduled",
      balanceMinor: 4_800_000,
      valueState: "reported",
      paymentMinor: 45_000,
      paymentTreatment: "add_to_household_burn",
      interestRatePpm: 62_500,
      nextPaymentDueDate: "2026-09-12",
      isOverdue: false,
      effectiveDate: "2026-08-01",
      observedAt,
      retrievedAt: observedAt,
      acceptedAt: "2026-08-14T16:05:00.000Z",
      freshness: "current",
    },
  ],
  pendingProposals: [],
  impact: {
    liabilityCount: 3,
    totalOutstandingMinor: 5_040_000,
    unknownBalanceCount: 1,
    unknownPaymentCount: 1,
    overdueCount: 0,
    reservedPaymentMinor: 12_500,
    addedHouseholdBurnMinor: 45_000,
    netLiquidityMinor: 182_487_500,
    adjustedHouseholdBurnMonthlyMinor: 2_895_000,
    adjustedTotalBurnMonthlyMinor: 4_145_000,
    protectedRunwayMonths: 41,
    obligationAdjustedFiGapMinor: 142_512_500,
  },
} as const;

const manualProposal = {
  id: "liability_proposal_manual",
  connectionId: null,
  institutionLabel: "Manual entry",
  source: "manual",
  status: "pending_review",
  refreshKind: "manual",
  observedAt,
  retrievedAt: observedAt,
  summary: {
    rowCount: 1,
    reportedCount: 0,
    needsAttentionCount: 0,
    notReportedCount: 0,
    totalReportedMinor: 0,
  },
  rows: [
    {
      id: "liability_row_manual",
      naturalKeySha256: "5".repeat(64),
      source: "manual",
      institutionLabel: "Manual entry",
      accountLabel: "Synthetic mortgage",
      kind: "mortgage",
      classification: "scheduled",
      balanceMinor: null,
      valueState: "unavailable",
      paymentMinor: 220_000,
      interestRatePpm: 51_250,
      nextPaymentDueDate: "2026-09-01",
      isOverdue: false,
      effectiveDate: "2026-08-14",
      observedAt,
      priorBalanceMinor: null,
      priorValueState: null,
      action: "new_obligation",
      issues: ["No outstanding balance was entered; the amount stays unknown."],
    },
  ],
} as const;

async function expectNoHorizontalOverflow(page: Page) {
  const widths = await page.evaluate(() => ({
    client: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
  }));
  expect(widths.scroll).toBe(widths.client);
}

test(
  "reviews obligations and preserves unknown and stale states",
  { tag: captureDesignReview ? [] : "@mobile-only" },
  async ({ page, isMobile }, testInfo) => {
    const alphaResponse = await page.request.get("/api/alpha");
    expect(alphaResponse.ok()).toBe(true);
    const alphaFixture = await alphaResponse.json();
    let state: Record<string, unknown> = pendingState;
    let attempts = 0;
    let rejectRead = false;
    let applyBody: Record<string, unknown> | null = null;
    let manualBody: Record<string, unknown> | null = null;

    await page.route("**/api/alpha", async (route) => {
      await route.fulfill({ json: alphaFixture });
    });
    await page.route("**/api/liabilities", async (route) => {
      if (rejectRead) {
        rejectRead = false;
        await route.fulfill({ status: 503, json: { error: "Read failed." } });
        return;
      }
      await route.fulfill({ json: state });
    });
    await page.route(
      `**/api/liability-proposals/${proposalId}/apply`,
      async (route) => {
        applyBody = (await route.request().postDataJSON()) as Record<
          string,
          unknown
        >;
        attempts++;
        if (attempts === 1) {
          await route.fulfill({ status: 503, json: { error: "Save failed." } });
          return;
        }
        rejectRead = true;
        // A concurrent floor edit need not move rounded runway. The draft
        // cannot stand in for the impact of that different plan.
        const changedPlan = {
          ...planning,
          protectedCashFloorMinor: 10_300_100,
        };
        state = { ...appliedState, planning: changedPlan };
        await route.fulfill({
          json: {
            proposalId,
            acceptedCount: 2,
            excludedCount: 1,
            planning: changedPlan,
            impact: appliedState.impact,
          },
          status: 201,
        });
      },
    );
    await page.route("**/api/liability-proposals/manual", async (route) => {
      manualBody = (await route.request().postDataJSON()) as Record<
        string,
        unknown
      >;
      state = { ...appliedState, pendingProposals: [manualProposal] };
      await route.fulfill({ json: manualProposal, status: 201 });
    });

    await page.goto("/obligations");
    const pageContent = page.locator(".obligations-page");
    const review = page.getByRole("region", { name: "Pending review" });
    await expect(review).toBeVisible();
    const tabs = page.getByRole("tablist", { name: "Obligations" });
    await tabs.getByRole("tab", { name: /Reviewed/ }).click();
    await expect(
      page.getByRole("heading", { name: "Accepted obligations" }),
    ).toBeVisible();
    const accepted = page.getByRole("region", { name: "Accepted obligations" });
    const nextPayment = (account: string) =>
      accepted
        .getByRole("article")
        .filter({ hasText: account })
        .getByText("Next payment", { exact: true })
        .locator("..");
    const cardPayment = nextPayment("Everyday card");
    await expect(
      cardPayment.getByText("$125.00", { exact: true }),
    ).toBeVisible();
    await expect(cardPayment.getByText("Due Aug 10, 2026")).toBeVisible();
    await expect(nextPayment("Family mortgage")).toHaveText(
      "Next paymentUnknown",
    );
    await expect(page.getByText("Stale", { exact: true })).toBeVisible();
    await expect(page.getByText("Overdue", { exact: true })).toBeVisible();
    await expect(pageContent).toContainText("3 checks left this month");
    const snapshot = {
      animations: "disabled",
      caret: "hide",
      maxDiffPixelRatio: 0.025,
      threshold: 0.25,
      stylePath: fileURLToPath(
        new URL("./obligations.capture.css", import.meta.url),
      ),
    } as const;
    if (isMobile)
      await expect(pageContent).toHaveScreenshot(
        "obligations-ready.png",
        snapshot,
      );
    await expectNoHorizontalOverflow(page);
    await tabs.getByRole("tab", { name: /To review/ }).click();
    await expect(review).toContainText("Only USD liabilities are supported.");
    const loan = review.getByRole("article", { name: "Graduate loan" });
    const monthly = loan.getByRole("radio", {
      name: "Add $450 to monthly burn",
    });
    const planned = loan.getByRole("radio", {
      name: "Already included in my plan",
    });
    await expect(monthly).toBeChecked();
    await expect(review).toContainText("$450 more per month");
    if (isMobile)
      await expect(review).toHaveScreenshot("obligations-review.png", snapshot);
    await expectNoHorizontalOverflow(page);
    await planned.click();
    await expect(review).toContainText("No change to cash or spending");
    const note = review.getByLabel("Review note");
    const apply = review.getByRole("button", { name: "Apply review" });
    await note.fill(" ");
    await expect(apply).toBeDisabled();
    await expect(review).toContainText("Enter a review note");
    await note.fill("Checked both payments.");
    await review.getByRole("button", { name: "Review later" }).click();
    await expect(pageContent).toContainText("Nothing was applied");
    expect(attempts).toBe(0);
    await page.getByRole("button", { name: "Resume review" }).click();
    await expect(planned).toBeChecked();
    prove(
      testInfo,
      "Pausing discards the reviewer's note",
      "Only the mounted form can prove draft resumption",
      await note.inputValue(),
      "Reviewed the statement.",
      (value) => {
        assert.equal(value, "Checked both payments.");
      },
    );
    await monthly.click();
    await apply.click();
    await expect(review).toContainText("Couldn’t save the review");
    await expect(monthly).toBeChecked();
    await expect(note).toHaveValue("Checked both payments.");
    await review.getByRole("button", { name: "Try again" }).click();
    await expect(pageContent).toContainText("Review saved.");
    await expect(apply).toHaveCount(0);
    await page.getByRole("button", { name: "Reload plan" }).click();
    const receipt = page.getByRole("region", { name: "Saved review" });
    await expect(receipt).toContainText("Graduate loan");
    await expect(receipt).toContainText("Checked both payments.");
    await expect(receipt).toContainText("$450 added to monthly burn");
    await expect(receipt.getByRole("table")).toHaveCount(0);
    expect(attempts).toBe(2);
    expect(applyBody).toEqual({
      changeNote: "Checked both payments.",
      decisions: [
        {
          rowId: "liability_row_card",
          decision: "accepted",
          paymentTreatment: "reserve_from_liquidity",
        },
        {
          rowId: "liability_row_student",
          decision: "accepted",
          paymentTreatment: "add_to_household_burn",
        },
        {
          rowId: "liability_row_unsupported",
          decision: "excluded",
          paymentTreatment: null,
        },
      ],
    });

    await page.clock.setFixedTime(new Date(observedAt));
    await page.getByRole("button", { name: "Add manually" }).click();
    const manual = page.locator(".manual-obligation");
    await manual.getByLabel("Institution").fill("Manual entry");
    await manual.getByLabel("Account label").fill("Synthetic mortgage");
    await manual.getByRole("combobox", { name: "Type" }).click();
    await page.getByRole("option", { name: "Mortgage" }).click();
    await manual.getByLabel("Next required payment").fill("2200");
    await manual.getByLabel("APR").fill("5.125");
    const dueDate = manual.getByRole("button", {
      name: "Next payment due",
      exact: true,
    });
    await dueDate.click();
    await page.getByRole("button", { name: "Next month", exact: true }).click();
    await page
      .getByRole("button", { name: "Tuesday, September 1, 2026", exact: true })
      .click();
    await dueDate.click();
    await page.getByRole("button", { name: "Clear date", exact: true }).click();
    await expect(dueDate).toHaveText("Choose date");
    await dueDate.click();
    await page.getByRole("button", { name: "Next month", exact: true }).click();
    await page
      .getByRole("button", { name: "Tuesday, September 1, 2026", exact: true })
      .click();
    await manual.getByRole("combobox", { name: "Payment status" }).click();
    await page.getByRole("option", { name: "Current" }).click();
    const effectiveDate = manual.getByRole("button", {
      name: "Values effective",
      exact: true,
    });
    await expect(effectiveDate).toHaveAttribute("aria-required", "true");
    await effectiveDate.click();
    await expect(
      page.getByRole("button", { name: "Clear date", exact: true }),
    ).toHaveCount(0);
    await page
      .getByRole("button", { name: "Thursday, August 13, 2026", exact: true })
      .click();
    await effectiveDate.click();
    await page
      .getByRole("button", { name: "Friday, August 14, 2026", exact: true })
      .click();
    if (captureDesignReview)
      await manual.screenshot({
        path: testInfo.outputPath("manual-obligation-dates.png"),
        animations: "disabled",
      });
    await manual.getByRole("button", { name: "Continue to review" }).click();
    await expect(
      page.getByRole("heading", { name: "Synthetic mortgage" }),
    ).toBeVisible();
    await expect(
      page.locator(".obligation-workspace > [tabindex]"),
    ).toBeFocused();
    expect(manualBody).toEqual({
      institutionLabel: "Manual entry",
      accountLabel: "Synthetic mortgage",
      kind: "mortgage",
      balanceMinor: null,
      paymentMinor: 220_000,
      interestRatePpm: 51_250,
      nextPaymentDueDate: "2026-09-01",
      isOverdue: false,
      effectiveDate: "2026-08-14",
    });

    // With $100 liquid, a $125 card payment, $50 floor and $20 monthly
    // burn, another $95 is needed to cover a full month.
    const lowCash = {
      ...planning,
      currentFiEligibleLiquidMinor: 10_000,
      protectedCashFloorMinor: 5_000,
      householdBurnMonthlyMinor: 2_000,
      businessBurnMonthlyMinor: 0,
    };
    state = {
      ...pendingState,
      planning: lowCash,
      acceptedLiabilities: [],
      impact: createLiabilityImpact(lowCash, []),
    };
    await page.reload();
    await planned.click();
    await expect(review).toContainText("exceed available cash by $25.");
    await expect(review).toContainText("$95 short of one full month.");
  },
);

test("keeps reviewed payments and their predecessors through reload", async ({
  page,
  isMobile,
}, testInfo) => {
  const account = isMobile ? "Mobile demo card" : "Desktop demo card";
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  async function stage(amount: string) {
    await button("Add manually").click();
    const form = page.getByRole("region", { name: "Add an obligation" });
    await form.getByLabel("Institution").fill("Synthetic cards");
    await form.getByLabel("Account label").fill(account);
    await form.getByLabel("Outstanding balance").fill("2400");
    await form.getByLabel("Next required payment").fill(amount);
    await button("Continue to review").click();
    await expect(
      page.getByRole("region", { name: "Pending review" }),
    ).toContainText(account);
  }
  const load = async () =>
    LiabilitiesStateSchema.parse(
      await (await page.request.get("/api/liabilities")).json(),
    );
  await page.goto("/obligations");
  await stage("120");
  await page.reload();
  const reserve = page.getByRole("radio", { name: "Reserve $120 from cash" });
  await expect(reserve).toBeChecked();
  await expect(button("Apply review")).toBeInViewport({ ratio: 1 });
  await button("How this adds up").click();
  const calculation = page.getByRole("dialog", { name: "How this adds up" });
  await expect(calculation).toBeVisible();
  const color = await calculation.evaluate(
    (node) => getComputedStyle(node).color,
  );
  await expect(calculation.getByText("FI gap after review")).toHaveCSS(
    "color",
    color,
  );
  await expect(calculation.getByRole("definition").first()).toHaveCSS(
    "color",
    color,
  );
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("table", { name: "Planning comparison" }),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await button("Apply review").click();
  const receipt = page.getByRole("region", { name: "Saved review" });
  await expect(receipt).toContainText("$120 reserved from cash");
  await expect(receipt).toContainText("Saved impact");
  await expect(receipt).toContainText("No payment was made");
  const first = await load();
  expect(
    first.acceptedLiabilities.find((f) => f.accountLabel === account),
  ).toMatchObject({
    balanceMinor: 240000,
    paymentMinor: 12000,
    paymentTreatment: "reserve_from_liquidity",
  });
  await stage("95");
  await page
    .getByRole("radio", { name: "Already included in my plan" })
    .click();
  await expect(page.getByText("$120 more cash available")).toBeVisible();
  await button("Apply review").click();
  await expect(receipt).toContainText("Already in plan");
  await page.reload();
  await expect(receipt).toContainText("Already in plan");
  await expect(receipt).toContainText("Reviewed the updated payment.");
  await expect(receipt.getByRole("table")).toHaveCount(0);
  const current = await load();
  expect(current.impact.reservedPaymentMinor).toBe(
    first.impact.reservedPaymentMinor - 12000,
  );
  const decisions = current.recentReviews.flatMap((r) =>
    r.rows
      .filter((f) => f.accountLabel === account)
      .map((f) => f.paymentTreatment),
  );
  prove(
    testInfo,
    "A changed payment replaces the previous receipt",
    "Local API and D1 own the reviewed statement history",
    decisions,
    ["already_in_plan"],
    (values) => {
      assert.deepEqual(values, ["already_in_plan", "reserve_from_liquidity"]);
    },
  );
  await page.getByRole("radio", { name: new RegExp("2.*" + account) }).click();
  await expect(receipt).toContainText("$120 reserved from cash");
  await expectNoHorizontalOverflow(page);
});

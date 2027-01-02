import { PortfolioBaselineStateSchema } from "../packages/domain/src/index";
import assert from "node:assert/strict";
import { expect, test, type Page } from "@playwright/test";
import { prove } from "../scripts/test-support/prove";
import { providerHoldingsTemplateCsv } from "../packages/connectors/src/provider-holdings-template-csv";
import { runwayDetail, runwayList } from "../packages/domain/src/runway";
import { savingReviewImages } from "./stable-capture";
import { waitForView } from "./stateful-view";

async function choose(page: Page, name: string, option: string) {
  await page.getByRole("combobox", { name, exact: true }).click();
  await page.getByRole("option", { name: new RegExp("^" + option) }).click();
}
async function section(page: Page, label: string) {
  const tab = page.getByRole("tab", { name: label, exact: true });
  if (await tab.isVisible()) await tab.click();
  else await choose(page, "Runway section", label);
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
}
test("delays an exit, reconciles a missed bill and reopens the isolated scenario", async ({
  page,
  request,
  baseURL,
}, info) => {
  const origin = new URL(baseURL!).origin;
  const title = "Northwind Fund";
  const csv =
    providerHoldingsTemplateCsv("wefunder") +
    [
      "Northwind Robotics",
      title,
      "SPV",
      "Synthetic trust",
      "Live",
      "2025-06-10",
      "2026-10-01",
      "$30000.00",
      "$30000.00",
      "$5000000.00",
      "$0.00",
      "Preferred",
    ].join(",") +
    "\n";
  const imported = await request.post("/api/holding-imports/wefunder", {
    headers: { Origin: origin },
    multipart: {
      file: {
        name: "synthetic-runway.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(csv),
      },
    },
  });
  expect(imported.ok(), await imported.text()).toBe(true);
  expect(await imported.json()).toMatchObject({ status: "applied" });
  const refresh = await request.post("/api/portfolio-baseline/refresh", {
    headers: { Origin: origin },
  });
  expect(refresh.ok()).toBe(true);
  const baseline = PortfolioBaselineStateSchema.parse(await refresh.json());
  if (baseline.canConfirm) {
    const confirmation = await request.post("/api/portfolio-baselines", {
      headers: { Origin: origin },
      data: {
        sourceRevision: baseline.sourceRevision,
        baseForecastSnapshotId: baseline.baseForecastSnapshotId,
        baseForecastSnapshotVersion: baseline.baseForecastSnapshotVersion,
        otherFiEligibleLiquidMinor: 0,
        duplicateReviewConfirmed: baseline.requiresDuplicateReview,
        cashOverlapReviewConfirmed: baseline.requiresCashOverlapReview,
        reviewedExceptionKeys: baseline.exceptions?.map((e) => e.key) ?? [],
        changeNote: "Synthetic Runway acceptance",
      },
    });
    expect(confirmation.ok(), await confirmation.text()).toBe(true);
  }
  const live = runwayList.parse(
    await (await request.get("/api/v1/runway")).json(),
  );
  const asset = live.source.assets.find((a) => a.name === title);
  expect(asset, JSON.stringify(live.source)).toMatchObject({
    value: 500000000,
    excluded: null,
  });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const input = (name: string) =>
    page.getByRole("textbox", { name, exact: true });
  async function capture(state: string) {
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      )
      .toBe(true);
    if (!savingReviewImages()) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: info.outputPath(state + ".png"),
      scale: "css",
      animations: "disabled",
    });
  }
  await page.goto("/");
  await expect(
    page.getByRole("link", { name: "Plan long-term runway" }),
  ).toHaveAttribute("href", "/scenarios?view=runway");
  await page.goto("/scenarios");
  await waitForView(page, ".plan-inputs");
  const alphaRequests: string[] = [];
  page.on("request", (req) => {
    if (new URL(req.url()).pathname === "/api/alpha")
      alphaRequests.push(req.method());
  });
  await page.getByRole("link", { name: "Plan long-term runway" }).click();
  await button("Use $120k example").click();
  await section(page, "Spending");
  if (!live.source.debts.length)
    await page
      .getByRole("checkbox", { name: "Assume no additional debt payments" })
      .click();
  await input("Duration in months").fill("6");
  await button("Preview runway").click();
  await expect(page.getByRole("alert").first()).toContainText("bridge");
  await page.getByRole("alert").first().scrollIntoViewIfNeeded();
  await capture("invalid");
  await input("Duration in months").fill("300");
  await expect(input("First-year budget")).toHaveValue("120,000");
  await section(page, "Companies");
  await button("Add hypothetical asset").click();
  await input("Asset name").fill("Bridge reserve");
  await input("Opening value").fill("300000");
  await button("Close").click();
  const row = page.locator(".record-row").filter({ hasText: title });
  await row.getByRole("button", { name: "Edit access" }).click();
  const link = page.getByRole("link", { name: "Open holding" });
  const [holding] = await Promise.all([
    page.waitForEvent("popup"),
    link.click(),
  ]);
  await expect(
    holding.getByText(title + " · Synthetic trust").first(),
  ).toBeVisible();
  await holding.close();
  await page.getByRole("combobox", { name: "Net proceeds" }).click();
  await page.getByRole("option", { name: "All-in retention" }).click();
  await button("Add distribution").click();
  await button("Preview runway").click();
  await expect(
    page.getByRole("heading", { name: "25 years covered" }),
  ).toBeVisible();
  const unsold = page
    .locator(".stat")
    .filter({ hasText: "Year 10 holdings left" });
  // Northwind pays out in full. All other investments in this baseline
  // remain locked at their opening marks under the example's zero growth.
  const remaining = live.source.assets
    .filter(
      (a) =>
        a.id !== asset!.id &&
        !a.excluded &&
        a.kind !== "cash" &&
        a.kind !== "treasury" &&
        !a.treasuryEligible &&
        !a.retirementCash,
    )
    .reduce((sum, a) => sum + BigInt(a.value ?? 0), 0n);
  const cents = remaining % 100n;
  await expect(unsold.locator(".stat__value")).toHaveText(
    "$" +
      (remaining / 100n).toLocaleString("en-US") +
      (cents ? "." + String(cents).padStart(2, "0") : ""),
  );
  await expect(unsold).toContainText(
    "Excludes cash, Treasuries and diversified funds.",
  );
  const funding = page.getByRole("meter", {
    name: "Capital at diversification",
  });
  await expect(funding).toBeVisible();
  prove(
    info,
    "A preview enables saving without the required scenario name",
    "The user-facing action must reject an incomplete name before submission",
    { disabled: await button("Save scenario").isDisabled() },
    { disabled: false },
    (value) => assert.deepEqual(value, { disabled: true }),
  );
  prove(
    info,
    "A capped meter hides the capital above target",
    "The accessible comparison must retain both exact dollar amounts",
    await funding.getAttribute("aria-valuetext"),
    "$2,882,637.10 available against a $2,882,637.10 target",
    (value) => {
      assert.equal(
        value,
        "$3,508,160.00 available against a $2,882,637.10 target",
      );
    },
  );
  await expect(page.getByText("$625,522.90 surplus")).toBeInViewport();
  await expect(
    page.getByText("95% success target", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("23 years remaining", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Diversified success")).toHaveCount(0);
  await capture("funded");
  await input("Scenario name").fill("   ");
  await expect(button("Save scenario")).toBeDisabled();
  await capture("unnamed");
  await input("Scenario name").fill("");
  await button("Simulation details").click();
  await expect(page.getByText("99.4%", { exact: true })).toBeVisible();
  await expect(
    page.getByText(/Assumes bridge returns and on-time access/),
  ).toBeVisible();
  await page
    .getByText("Diversified success")
    .evaluate((el) => el.scrollIntoView({ block: "center" }));
  await capture("simulation");
  await button("Simulation details").click();
  await button("Compare paths").click();
  await button("Pin this result").click();
  await button("Delay a month").scrollIntoViewIfNeeded();
  await capture("exit");
  await button("Delay a month").click();
  await expect(
    page.getByRole("heading", { name: "25 years covered" }),
  ).toHaveCount(0);
  await button("Preview runway").click();
  await expect(
    page.getByText("$8,160.00", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "$5,070.00 unpaid on Jan 1, 2029" }),
  ).toBeVisible();
  await expect(funding).toHaveAttribute(
    "aria-valuetext",
    "$8,160.00 available against a $2,882,637.10 target",
  );
  await expect(page.getByText(/First cash payout.*Feb 1, 2029/)).toBeVisible();
  await capture("delayed");
  await button("Compare paths").click();
  await expect(page.getByRole("row", { name: /Pinned draft/ })).toContainText(
    "$3,508,160.00",
  );
  await expect(
    page.getByRole("columnheader", { name: "Keep concentrated" }),
  ).toHaveCount(0);
  await page
    .getByRole("row", { name: /Diversify now/ })
    .evaluate((row) => row.scrollIntoView({ block: "center" }));
  await capture("compare");
  await section(page, "Spending");
  await input("Months to diversify").fill("25");
  await button("Preview runway").click();
  await expect(
    page.getByRole("heading", { name: /unpaid on Jan 1, 2029/ }),
  ).toBeVisible();
  await button("Timeline & monthly ledger").click();
  await button("Year 3").click();
  await button("2029-01").click();
  await expect(
    page.getByRole("heading", { name: /monthly reconciliation/ }),
  ).toBeVisible();
  await page
    .getByRole("heading", { name: /monthly reconciliation/ })
    .scrollIntoViewIfNeeded();
  await expect(
    page.getByText("$14,618.10", { exact: true }).first(),
  ).toBeVisible();
  await capture("ledger");
  await input("Months to diversify").fill("24");
  await section(page, "Companies");
  await page
    .getByRole("button", { name: "Edit access" })
    .filter({ visible: true })
    .first()
    .scrollIntoViewIfNeeded();
  await button("Remove distribution").click();
  await button("Add distribution").click();
  await input("Scenario name").fill(title);
  await button("Preview runway").click();
  await expect(button("Save scenario")).toBeEnabled();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/api/v1/runway",
    async (route) => {
      await pending;
      await route.fulfill({
        status: 503,
        json: { error: "Could not save. Retry." },
      });
    },
    { times: 1 },
  );
  await input("Scenario name").click();
  await page.keyboard.press("Tab");
  await expect(button("Save scenario")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(button("Save scenario")).toBeDisabled();
  await expect(page.getByText("Saving…").last()).toBeVisible();
  await page.getByText("Saving…").last().scrollIntoViewIfNeeded();
  await capture("saving");
  release();
  await expect(page.getByRole("alert").last()).toHaveText(
    "Could not save. Retry.",
  );
  await expect(input("Scenario name")).toHaveValue(title);
  await expect(page.getByRole("button", { name: /^Preview/ })).toHaveCount(0);
  await page.getByRole("alert").last().scrollIntoViewIfNeeded();
  await capture("rejected");
  const response = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/v1/runway") && r.request().method() === "POST",
  );
  await button("Retry save").click();
  const saved = runwayDetail.parse(await (await response).json());
  await expect(
    page.getByText(/Scenario saved and reopened/).first(),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: /Saved scenarios/ }).click();
  await page
    .locator(".record-row")
    .filter({ hasText: title })
    .getByRole("button", { name: "Open" })
    .first()
    .click();
  await expect(
    page.getByText(title + " · baseline " + live.source.observed),
  ).toBeVisible();
  await expect(
    page.getByText("$3,508,160.00", { exact: true }).first(),
  ).toBeVisible();
  await capture("readback");
  await page.getByRole("button", { name: /Pinned baseline/ }).click();
  await button("Check for newer baseline").click();
  await expect(page.getByText("This baseline is current.")).toBeVisible();
  await button("Duplicate").click();
  await expect(input("Scenario name")).toHaveValue(title + " copy");
  const after = runwayList.parse(
    await (await request.get("/api/v1/runway")).json(),
  );
  expect(after.source).toEqual(live.source);
  expect.soft(alphaRequests).toEqual([]);
  if (info.project.name === "mobile-chromium")
    await button("Open navigation menu").click();
  await page
    .getByRole("navigation", { name: /^(Mobile|Primary) navigation$/ })
    .getByRole("button", { name: /Scenarios/ })
    .click();
  await expect(page.locator(".plan-inputs")).toBeVisible();
  await page.goBack();
  await expect(button("Use $120k example")).toBeVisible();
  prove(
    info,
    "A saved exit uses the delayed draft",
    "The actual owner API persists only the recovered date",
    saved.snapshot.settings.rules.find((a) => a.id === asset?.id)
      ?.distributions[0]?.date,
    "2029-02-01",
    (v) => {
      assert.equal(v, "2029-01-01");
    },
  );
});

test("pins refills, annual growth and itemized payments independently of display precision", async ({
  page,
  request,
  baseURL,
}, info) => {
  const { cashAsset, planDefaults, defaultRule } =
    await import("../packages/domain/src/runway");
  const live = runwayList.parse(
    await (await request.get("/api/v1/runway")).json(),
  );
  const cash = cashAsset("draft-cash", "Reserve", 9_400_000);
  const stock = {
    ...cashAsset("draft-stock", "Northstar", 60_000_000),
    kind: "taxable" as const,
    quantityMicros: 6_000_000_000,
  };
  const locked = {
    ...cashAsset("draft-locked", "Grove", 15_000_000),
    kind: "restricted" as const,
    quantityMicros: 1_500_000_000,
  };
  const seed = {
    ...planDefaults(live.source, "2027-01-01"),
    budget: 9600000,
    rent: 1200000,
    months: 120,
    bridge: 120,
    additions: [cash, stock, locked],
    assumeNoDebt: true,
    includedDebts: live.source.debts.map((d) => d.id),
    rules: [
      ...live.source.assets.map((a) => ({ ...defaultRule(a), access: null })),
      {
        ...defaultRule(stock),
        access: "2027-01-01",
        terms: { method: "net", retention: 1000000 },
      },
    ],
  };
  const title = "Spending trial";
  const id = crypto.randomUUID();
  const start = await request.post("/api/v1/runway", {
    headers: { Origin: new URL(baseURL!).origin },
    data: { id, name: title, revision: live.revision, settings: seed },
  });
  expect(start.ok(), await start.text()).toBeTruthy();
  const mobile = info.project.name === "mobile-chromium";
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const input = (name: string) =>
    page.getByRole("textbox", { name, exact: true });
  async function open(name: string) {
    await page.getByRole("button", { name: /Saved scenarios/ }).click();
    await page
      .locator(".record-row")
      .filter({ hasText: name })
      .getByRole("button", { name: "Open" })
      .first()
      .click();
    await expect(
      page.getByText(name + " · baseline ", { exact: false }).first(),
    ).toBeVisible();
    await expect(button("Duplicate")).toBeEnabled();
  }
  async function capture(state: string) {
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBe(true);
    if (savingReviewImages()) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        path: info.outputPath(state + ".png"),
        scale: "css",
        animations: "disabled",
      });
    }
  }
  async function currency(code: string) {
    await page.getByLabel("Currency", { exact: true }).click();
    await page.getByLabel("Find a currency", { exact: true }).fill(code);
    await page
      .getByRole("option", { name: new RegExp("^" + code + " ") })
      .click();
  }
  let reads = 0;
  await page.route("**/api/v1/runway/rates", async (route) => {
    reads++;
    expect(route.request().method()).toBe("POST");
    expect(route.request().postData()).toBeNull();
    await route.fulfill({
      json: { date: "2026-12-29", rates: { EUR: 833333, JPY: 150000000 } },
    });
  });
  await page.goto("/scenarios?view=runway");
  await open(title);
  await expect(
    page.getByRole("combobox", { name: "Sale policy" }),
  ).toContainText("Warn only");
  await input("Minimum cash").fill("60000");
  await choose(page, "Sale policy", "Sell even in downturns");
  await input("Refill to").fill("50000");
  await expect(input("Refill to")).toHaveAttribute("aria-invalid", "true");
  await input("Refill to").evaluate((el) =>
    el.scrollIntoView({ block: "center" }),
  );
  await capture("reserve");
  await button("Preview runway").click();
  await expect(page.getByRole("alert").last()).toContainText(/minimum/);
  await input("Refill to").fill("100000");
  await section(page, "Companies");
  await input("Northstar annual growth").fill("4");
  await input("Grove annual growth").fill("8");
  await expect(
    page.getByText("With a growth rate or cumulative change").locator(".."),
  ).toContainText("2 companies · 2 positions · $750,000.00 known marked value");
  await input("Northstar annual growth").evaluate((e) =>
    e.scrollIntoView({ block: "center" }),
  );
  await capture("growth");
  await section(page, "Spending");
  await choose(page, "Recurring spending", "Itemized expenses");
  await button("Edit Rent").click();
  await expect(
    page.getByRole("textbox", { name: /per US dollar/ }),
  ).toHaveCount(0);
  await input("Annual inflation").fill("5");
  expect(reads).toBe(0);
  await currency("EUR");
  await expect(input("EUR per US dollar")).toHaveValue("0.833333");
  await input("Annual rent (EUR)").fill("9600");
  await input("EUR per US dollar").fill("");
  await expect(button("Preview runway")).toBeDisabled();
  await button("Close Rent").click();
  await expect(page.getByText(/Edit Rent to set/).last()).toBeVisible();
  await button("Edit Rent").click();
  await expect(input("EUR per US dollar")).toHaveValue("");
  await button("Use 0.833333 EUR per USD").click();
  await input("EUR per US dollar").fill("0.8");
  await expect(page.getByText(/EUR 9.6K ≈ \$12K each January/)).toBeVisible();
  await input("Annual rent (EUR)").evaluate((e) =>
    e.scrollIntoView({ block: "center" }),
  );
  await capture("conversion");
  await button("Close Rent").click();
  await expect(input("EUR per US dollar")).toHaveCount(0);
  await button("Add monthly expense").click();
  await input("Expense name").fill("Food");
  await currency("EUR");
  await expect(input("EUR per US dollar")).toHaveValue("0.8");
  await input("Monthly amount (EUR)").fill("800");
  await input("Annual inflation").fill("4");
  await button("Close Food").click();
  await button("Edit Other spending").click();
  await input("Monthly amount (USD)").fill("6000");
  await input("Annual inflation").fill("3");
  await button("Close Other spending").click();
  await expect(page.getByText(/EUR 800 ≈ \$1,000 monthly/)).toBeVisible();
  await button("Edit Other spending").evaluate((e) =>
    e.scrollIntoView({ block: "center" }),
  );
  await capture("expenses");
  await section(page, "Cash policy");
  await button("Preview runway").click();
  const sale = page.locator(".stat").filter({ hasText: "First stock sale" });
  await expect(sale).toContainText("Northstar · Apr 30, 2027");
  prove(
    info,
    "The reserve changes only the warning date",
    "The real owner projection must replace bill-only liquidation",
    await sale.locator(".stat__value").innerText(),
    "$2,000",
    (v) => assert.equal(v, "$46,000"),
  );
  const graph = page.getByRole("application", { name: "2027 month-end cash" });
  await graph.evaluate((e) => e.scrollIntoView({ block: "center" }));
  await capture("cash");
  const tooltip = page.locator(".keel-chart-tooltip");
  await input("Refill to").click();
  await page.mouse.move(1, 1);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("combobox", { name: "Check reserve" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("combobox", { name: "Ledger year" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(graph).toBeFocused();
  await expect(tooltip).toContainText("Jan 2027");
  await page.keyboard.press("ArrowRight");
  await expect(tooltip).toContainText("Feb 2027");
  await page.keyboard.press("Escape");
  await expect(tooltip).toBeHidden();
  const bar = graph.locator(".recharts-bar-rectangle").nth(3);
  if (mobile) await bar.tap();
  else await bar.hover();

  await expect(tooltip).toContainText("Apr 2027");
  await expect(tooltip).toContainText("Closing cash$100,000");
  await expect(tooltip).toContainText("Stock sales$46,000");
  await expect(graph.locator(".recharts-tooltip-cursor")).toHaveCSS(
    "stroke",
    "none",
  );
  await capture("inspect");
  await page.mouse.move(1, 1);
  await choose(page, "Ledger year", "2028");
  await expect(
    page.getByRole("application", { name: "2028 month-end cash" }),
  ).toBeVisible();
  await section(page, "Holdings left");
  const exact = page.getByRole("switch", { name: "Exact figures" });
  const grove = mobile
    ? page.getByRole("table", { name: /Grove/ })
    : page.getByRole("row", { name: /Grove/ });
  await expect(grove).toContainText("1.5K");
  await expect(grove).toContainText("$323.8K");
  await exact.evaluate((e) => e.scrollIntoView({ block: "start" }));
  await page.evaluate(() => window.scrollBy(0, -195));
  await capture("retention");
  await exact.click();
  await expect(grove).toContainText("1,500");
  await expect(grove).toContainText("$323,838.68");
  await capture("precise");
  await input("Scenario name").fill("Edited payments");
  await button("Save scenario").click();
  await expect(page.getByText(/Scenario saved and reopened/)).toBeVisible();
  await exact.click();
  await expect(button("Save scenario")).toBeDisabled();
  await page.reload();
  await open("Edited payments");
  await expect(sale).toContainText("$46,000");
  await section(page, "Spending");
  await button("Edit Food").click();
  await expect(input("EUR per US dollar")).toHaveValue("0.8");
  expect(reads).toBe(1);
  await input("Monthly amount (EUR)").evaluate((e) =>
    e.scrollIntoView({ block: "center" }),
  );
  await capture("pinned");
  await input("Monthly amount (EUR)").fill("820");
  await expect(button("Save scenario")).toBeDisabled();
  await expect(sale).toHaveCount(0);
  const before = runwayDetail.parse(
    await (await request.get("/api/v1/runway/" + id)).json(),
  );
  expect(before.snapshot.settings.itemized).toBeUndefined();
  expect(before.snapshot.settings.reserve).toBe(seed.reserve);

  // A quote that arrives after an uncertain save must not replace a manual
  // assumption, dismiss the retry or rotate the idempotency key.
  let release!: () => void;
  const pendingRate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/api/v1/runway/rates",
    async (route) => {
      await pendingRate;
      await route.fulfill({
        json: { date: "2026-12-29", rates: { JPY: 150000000 } },
      });
    },
    { times: 1 },
  );
  await currency("JPY");
  await input("Monthly amount (JPY)").fill("140000");
  await input("JPY per US dollar").fill("140");
  await button("Preview runway").click();
  await expect(sale).toContainText("$46,000");
  let originalSave = "";
  await page.route(
    "**/api/v1/runway",
    async (route) => {
      const committed = await route.fetch();
      originalSave = runwayDetail.parse(await committed.json()).id;
      await route.fulfill({
        status: 503,
        json: { error: "Save unconfirmed. Retry." },
      });
    },
    { times: 1 },
  );
  await button("Save scenario").click();
  await expect(button("Retry save")).toBeEnabled();
  release();
  await expect(button("Use 150 JPY per USD")).toBeVisible();
  await expect(input("JPY per US dollar")).toHaveValue("140");
  await expect(button("Retry save")).toBeEnabled({ timeout: 2500 });
  const retried = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/v1/runway") && r.request().method() === "POST",
  );
  await button("Retry save").click();
  expect(runwayDetail.parse(await (await retried).json()).id).toBe(
    originalSave,
  );
  await expect(
    page.getByText(/Scenario saved and reopened/).first(),
  ).toBeVisible();
  await section(page, "Spending");
  await page
    .getByRole("checkbox", { name: "Hold to end without diversification" })
    .check();
  if (!(await input("Monthly amount (JPY)").isVisible()))
    await button("Edit Food").click();
  await choose(page, "Payment timing", "Annual total split monthly");
  await input("Annual amount (JPY)").fill("1680000");
  await capture("timing");
  await section(page, "Companies");
  await page
    .locator(".record-row")
    .filter({ hasText: "Northstar" })
    .getByRole("button", { name: "Edit access" })
    .click();
  await page.getByRole("checkbox", { name: "Decline and recover" }).check();
  await input("Decline from opening price").fill("35");
  await input("Low point in months").fill("24");
  await input("Recovery in months").fill("120");
  await input("Low point in months").evaluate((el) =>
    el.scrollIntoView({ block: "center" }),
  );
  await capture("recovery");
  await section(page, "Cash policy");
  await choose(
    page,
    "Sale policy",
    "Refill only to minimum below opening price",
  );
  await choose(page, "Check reserve", "Month-end only");
  await capture("policy");
  await input("Scenario name").fill("Cycle test");
  await button("Preview runway").click();
  await expect(sale).toContainText("$6,000");
  const commit = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/v1/runway") && r.request().method() === "POST",
  );
  await button("Save scenario").click();
  const next = runwayDetail.parse(await (await commit).json());
  const read = async (key: string) =>
    runwayDetail.parse(
      await (await request.get("/api/v1/runway/" + key)).json(),
    ).snapshot.settings;
  const saved = await read(next.id);
  expect(saved.refill).toMatchObject({ policy: "minimum", monthEnd: true });
  expect(saved.holdToEnd).toBe(true);
  expect(saved.itemized?.expenses.find((e) => e.name === "Food")?.cadence).toBe(
    "spread",
  );
  expect(saved.rules.find((r) => r.id === stock.id)?.recovery).toEqual({
    decline: 350000,
    troughMonth: 24,
    recoveryMonth: 120,
  });
  expect((await read(originalSave)).refill?.policy).toBe("refill");
  await page.reload();
  await open("Cycle test");
  await expect(sale).toContainText("$6,000");
  await button("First sales by company").click();
  const firstCompany = page
    .locator(".runway-summary .record-row")
    .filter({ hasText: "Northstar" });
  await expect(firstCompany).toContainText("$6,000 net");
  await firstCompany.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await capture("first-sales");
  await button("Set as default").click();
  await expect(button("Clear default")).toBeEnabled();
  await page.reload();
  await expect(
    page.getByText("Default scenario", { exact: true }),
  ).toBeVisible();
  await expect(sale).toContainText("$6,000");
  await capture("default");
  await button("Edit scenario").click();
  await expect(button("Save updated version")).toBeDisabled();
  await input("Scenario name").fill("Cycle revision");
  await button("Save updated version").evaluate((el) =>
    el.scrollIntoView({ block: "center" }),
  );
  await capture("edit-version");
  const updated = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/v1/runway") && r.request().method() === "POST",
  );
  await button("Save updated version").click();
  const revision = runwayDetail.parse(await (await updated).json());
  expect(revision.id).not.toBe(next.id);
  expect(revision.snapshot).toMatchObject({
    previousId: next.id,
    version: 2,
    source: next.snapshot.source,
  });
  await expect(button("Set as default")).toBeEnabled();
  await capture("updated");
  await page.reload();
  await expect(input("Scenario name")).toHaveValue("Cycle test");
  await expect(button("Clear default")).toBeEnabled();
  const restored = runwayList.parse(
    await (await request.get("/api/v1/runway")).json(),
  );
  prove(
    info,
    "An update advances the default without a choice",
    "Reloading reads the explicit household pin",
    restored.preferred?.id,
    revision.id,
    (actual) => {
      assert.equal(actual, next.id);
    },
  );
  await button("Compare baselines").click();
  await page.getByRole("combobox", { name: "Compare with" }).click();
  const options = page.getByRole("option").filter({ hasText: /saved/ });
  await options.last().click();
  const checks = page.getByText("Rebased draft", { exact: true });
  await checks.scrollIntoViewIfNeeded();
  await capture("baseline-comparison");
  await button("Rebase as draft").click();
  await expect(page.getByText("Unsaved draft", { exact: true })).toBeVisible();
  await capture("rebase-draft");
  await button("Preview runway").click();
  await expect(button("Save updated version")).toBeEnabled();
  const rebase = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/v1/runway") && r.request().method() === "POST",
  );
  await button("Save updated version").click();
  const rebased = runwayDetail.parse(await (await rebase).json());
  expect(rebased.snapshot.source.baseline).toBe(restored.baselines!.at(-1)!.id);
  expect(rebased.snapshot.settings.assumeNoDebt).toBe(false);
  expect((await read(next.id)).assumeNoDebt).toBe(true);
  await page.reload();
  await button("Clear default").click();
  await expect(button("Set as default")).toBeEnabled();
  await button("New scenario").click();
  await expect(input("Scenario name")).toHaveValue("");
  await expect(page.getByText("Unsaved draft", { exact: true })).toBeVisible();
  await page
    .getByRole("heading", { name: "Runway", exact: true })
    .evaluate((el) => el.scrollIntoView({ block: "center" }));
  await capture("new-scenario");
  await button("Discard draft").click();
  await expect(input("Scenario name")).toHaveValue("Cycle test");
  expect(
    runwayList.parse(await (await request.get("/api/v1/runway")).json())
      .preferred,
  ).toBeNull();
});

test("keeps the default pin through a failed update and a simulated rebase", async ({
  page,
}, info) => {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const image = async (state: string) => {
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBe(true);
    if (savingReviewImages()) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        path: info.outputPath("versions-" + state + ".png"),
        scale: "css",
        animations: "disabled",
      });
    }
  };
  await page.goto("/ui/#journeys/runway/versions");
  await expect(button("Set as default")).toBeEnabled();
  await image("initial");
  await button("Set as default").click();
  await expect(
    page.getByText("Default scenario", { exact: true }),
  ).toBeVisible();
  await button("Compare baselines").click();
  await choose(page, "Compare with", "2031-01-28");
  await expect(page.getByText("Updated marks")).toBeVisible();
  await page
    .getByText("Updated marks")
    .evaluate((el) => el.scrollIntoView({ block: "center" }));
  await image("marks");
  await choose(page, "Compare with", "2031-02-28");
  await expect(page.getByText("Updated marks")).toHaveCount(0);
  await page
    .getByText("Rebased draft")
    .evaluate((el) => el.scrollIntoView({ block: "center" }));
  await expect(page.getByText(/snapshot changed/).first()).toBeVisible();
  await image("compare");
  await button("Rebase as draft").click();
  await expect(page.getByText("Unsaved draft", { exact: true })).toBeVisible();
  await expect(page.getByText(/Valuation 2031-02-28/)).toBeVisible();
  await nameDraftIntoView();
  await image("rebase");
  async function nameDraftIntoView() {
    await page
      .getByRole("textbox", { name: "Scenario name" })
      .evaluate((el) => el.scrollIntoView({ block: "center" }));
  }
  await button("Discard draft").click();
  await button("Edit scenario").click();
  const name = page.getByRole("textbox", { name: "Scenario name" });
  await name.fill("Revised growth");
  await choose(page, "Simulate save", "Connection failure");
  await button("Save updated version").click();
  await expect(page.getByText(/Save failed/)).toBeVisible();
  await expect(name).toHaveValue("Revised growth");
  await nameDraftIntoView();
  await image("failure");
  await choose(page, "Simulate save", "Pause while saving");
  await button("Retry save").click();
  await expect(name).toBeDisabled();
  await expect(page.getByText(/Save failed/)).toHaveCount(0);
  await nameDraftIntoView();
  await image("pending");
  await button("Finish simulated save").click();
  await expect(page.getByText(/Revised growth · baseline/)).toBeVisible();
  await image("updated");
  await button("Reopen Runway").click();
  const heading = page.getByText(/Steady growth · baseline/);
  await expect(heading).toBeVisible();
  prove(
    info,
    "A draft replaces the pinned default",
    "The user-facing walkthrough must reopen the selected version",
    await name.inputValue(),
    "Revised growth",
    (text) => {
      assert.equal(text, "Steady growth");
    },
  );
  await button("Duplicate").click();
  await expect(name).toHaveValue("Steady growth copy");
  await section(page, "Spending");
  await page
    .getByRole("checkbox", { name: "Hold to end without diversification" })
    .click();
  await page.getByRole("textbox", { name: "Months to diversify" }).fill("0");
  await button("Preview runway").click();
  await button("Compare baselines").click();
  await choose(page, "Compare with", "2031-01-28");
  // Savings plus net proceeds cover 63 full payments, then fall short in July.
  await expect(
    page.locator(".record-row").filter({ hasText: "Valuation date" }),
  ).toContainText("Jul 31, 2036");
  await button("Rebase as draft").click();
  await expect(button("Save scenario")).toBeVisible();
  await expect(button("Save updated version")).toHaveCount(0);
  await button("Discard draft").click();
  await button("Empty example").click();
  await expect(name).toHaveValue("");
  await expect(
    page.getByRole("button", { name: "Saved scenarios (0)" }),
  ).toBeEnabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await image("empty");
  await section(page, "Spending");
  await page.getByRole("textbox", { name: "Duration in months" }).fill("0");
  await button("Preview runway").click();
  await expect(
    page.getByText("Enter at least one month under Spending."),
  ).toBeVisible();
  await page
    .getByText("Enter at least one month under Spending.")
    .scrollIntoViewIfNeeded();
  await page
    .getByRole("heading", { name: "Runway", exact: true })
    .evaluate((el) => el.scrollIntoView({ block: "center" }));
  await image("invalid");
});

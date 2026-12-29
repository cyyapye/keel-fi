import { PortfolioBaselineStateSchema } from "../packages/domain/src/index";
import assert from "node:assert/strict";
import { expect, test } from "@playwright/test";
import { prove } from "../scripts/test-support/prove";
import { providerHoldingsTemplateCsv } from "../packages/connectors/src/provider-holdings-template-csv";
import { runwayDetail, runwayList } from "../packages/domain/src/runway";
import { savingReviewImages } from "./stable-capture";
import { waitForView } from "./stateful-view";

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
  await button("Use $125k example").click();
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
  await button("Add hypothetical asset").click();
  await input("Asset name").fill("Bridge reserve");
  await input("Opening value").fill("300000");
  await button("Close").click();
  const row = page.locator(".record-row").filter({ hasText: title });
  await row.getByRole("button", { name: "Edit access" }).click();
  const link = page.getByRole("link", { name: "View holding in a new tab" });
  const [holding] = await Promise.all([
    page.waitForEvent("popup"),
    link.click(),
  ]);
  await expect(
    holding.getByText(title + " · Synthetic trust").first(),
  ).toBeVisible();
  await holding.close();
  await expect(input("First-year budget")).toHaveValue("125,000");
  await page.getByRole("combobox", { name: "Net proceeds" }).click();
  await page.getByRole("option", { name: "All-in retention" }).click();
  await button("Add distribution").click();
  await button("Preview changes").click();
  await expect(
    page.getByRole("heading", { name: "25 years covered" }),
  ).toBeVisible();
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
    "$2,985,007.98 available against a $2,985,007.98 target",
    (value) => {
      assert.equal(
        value,
        "$3,501,290.00 available against a $2,985,007.98 target",
      );
    },
  );
  await expect(page.getByText("$516,282.02 surplus")).toBeInViewport();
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
  await expect(page.getByText("99.1%", { exact: true })).toBeVisible();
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
  await button("Preview changes").click();
  await expect(
    page.getByText("$1,290.00", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "$9,735.00 unpaid on Mar 1, 2029" }),
  ).toBeVisible();
  await expect(funding).toHaveAttribute(
    "aria-valuetext",
    "$1,290.00 available against a $2,985,007.98 target",
  );
  await expect(page.getByText(/First cash payout.*Apr 1, 2029/)).toBeVisible();
  await capture("delayed");
  await button("Compare paths").click();
  await expect(page.getByRole("row", { name: /Pinned draft/ })).toContainText(
    "$3,501,290.00",
  );
  await expect(
    page.getByRole("columnheader", { name: "Keep concentrated" }),
  ).toHaveCount(0);
  await page
    .getByRole("row", { name: /Diversify now/ })
    .evaluate((row) => row.scrollIntoView({ block: "center" }));
  await capture("compare");
  await input("Months to diversify").fill("25");
  await button("Preview changes").click();
  await expect(
    page.getByRole("heading", { name: /unpaid on Mar 1, 2029/ }),
  ).toBeVisible();
  await button("Timeline & monthly ledger").click();
  await button("Year 3").click();
  await button("2029-03").click();
  await expect(
    page.getByRole("heading", { name: /monthly reconciliation/ }),
  ).toBeVisible();
  await page
    .getByRole("heading", { name: /monthly reconciliation/ })
    .scrollIntoViewIfNeeded();
  await expect(
    page.getByText("$19,901.96", { exact: true }).first(),
  ).toBeVisible();
  await capture("ledger");
  await input("Months to diversify").fill("24");
  await page
    .getByRole("button", { name: "Edit access" })
    .filter({ visible: true })
    .first()
    .scrollIntoViewIfNeeded();
  await button("Remove distribution").click();
  await button("Add distribution").click();
  await input("Scenario name").fill(title);
  await button("Preview changes").click();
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
  await expect(button("Preview changes")).toBeFocused();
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
  await page.getByRole("alert").last().scrollIntoViewIfNeeded();
  await capture("rejected");
  const response = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/v1/runway") && r.request().method() === "POST",
  );
  await button("Save scenario").click();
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
    page.getByText("$3,501,290.00", { exact: true }).first(),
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
  await expect(button("Use $125k example")).toBeVisible();
  prove(
    info,
    "A saved exit uses the delayed draft",
    "The actual owner API persists only the recovered date",
    saved.snapshot.settings.rules.find((a) => a.id === asset?.id)
      ?.distributions[0]?.date,
    "2029-04-01",
    (v) => {
      assert.equal(v, "2029-03-01");
    },
  );
});

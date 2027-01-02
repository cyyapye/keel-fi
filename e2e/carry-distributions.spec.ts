import assert from "node:assert/strict";
import { prove } from "../scripts/test-support/prove";
import { savingReviewImages } from "./stable-capture";
import { pressVisible, waitForView } from "./stateful-view";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { HoldingsPageSchema } from "../packages/domain/src/holdings-page";
import {
  AcceptDistributionsSchema,
  InvestmentHistorySchema,
  PurchaseReceiptSchema,
  type PurchaseReceipt,
} from "../packages/domain/src/position-purchases";
import { carryOrigin, prepareCarryPosition } from "./carry-fixtures";

test.use({
  timezoneId: "UTC",
  // Playwright requires fixture dependency destructuring.
  // oxlint-disable-next-line no-empty-pattern
  baseURL: async ({}, use) => {
    await use(carryOrigin());
  },
});
test.setTimeout(90_000);

const workspace = (page: Page) => page.locator(".spv-holding");
const endpoint = (id: string) =>
  `/api/investment-positions/${encodeURIComponent(id)}/distributions`;

type Input = "keyboard" | "pointer";
function activate(control: Locator, input: Input) {
  return input === "keyboard" ? pressVisible(control) : control.click();
}

async function select(
  page: Page,
  label: string,
  value: string,
  input: Input = "pointer",
) {
  const trigger = page.getByRole("combobox", { name: label, exact: true });
  await activate(trigger, input);
  await activate(page.getByRole("option", { name: value, exact: true }), input);
  await expect(trigger).toHaveText(value);
}

async function chooseDate(
  page: Page,
  label: string,
  iso: string,
  input: Input,
) {
  await activate(page.getByRole("button", { name: label, exact: true }), input);
  const calendar = page.getByRole("dialog", {
    name: `${label} calendar`,
    exact: true,
  });
  const heading = await calendar
    .locator(".date-picker__header strong")
    .innerText();
  const match = /^(\w+) (\d{4})$/.exec(heading);
  if (!match) throw new Error(`Unexpected calendar month ${heading}`);
  const months = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];
  const parts = iso.split("-").map(Number);
  const delta =
    (parts[0]! - Number(match[2])) * 12 +
    parts[1]! -
    1 -
    months.indexOf(match[1]!);
  const changeMonth = calendar.getByRole("button", {
    name: delta < 0 ? "Previous month" : "Next month",
    exact: true,
  });
  // The pointer path clicks the first month. The final accessible day must
  // still match after keyboard navigation through any remaining months.
  for (let index = 0; index < Math.abs(delta); index++) {
    if (index === 0) await activate(changeMonth, input);
    else await changeMonth.press("Enter");
  }
  const day = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${iso}T12:00:00Z`));
  await activate(
    calendar.getByRole("button", { name: day, exact: true }),
    input,
  );
  await expect(calendar).toBeHidden();
}

async function openHolding(page: Page, id: string) {
  await page.clock.setFixedTime(new Date("2026-10-02T12:00:00Z"));
  await page.goto(`/holdings?position=${encodeURIComponent(id)}`);
  await waitForView(page, ".spv-holding");
  await expect(workspace(page)).toBeVisible();
}

async function readOverview(page: Page, fresh = false) {
  const menu = page.getByRole("button", { name: "Open navigation menu" });
  if (await menu.isVisible()) await menu.click();
  const response = fresh
    ? page.waitForResponse(
        (result) => new URL(result.url()).pathname === "/api/alpha",
        { timeout: 5_000 },
      )
    : null;
  await page.getByRole("button", { name: /\bOverview$/u }).click();
  if (response) {
    const result = await response;
    expect(result.status(), await result.text()).toBe(200);
  }
  await waitForView(page, ".portfolio-snapshot");
  await expect(
    page.getByRole("region", { name: "Portfolio snapshot" }),
  ).toBeVisible();
}

async function fillReview(
  page: Page,
  options: {
    input?: Input;
    kind?: "Stock" | "Cash";
    amount?: string;
    priorCarry?: string;
    inclusion?: string;
  } = {},
) {
  await page
    .getByRole("button", { name: "Add distributions", exact: true })
    .click();
  if (
    (await page
      .getByRole("combobox", { name: "Received as", exact: true })
      .count()) === 0
  )
    await page
      .getByRole("button", { name: "Add distribution", exact: true })
      .click();
  // The stock and cash receipt cases exercise the full pointer path on
  // both platforms. Repeat the same setup with real keyboard events.
  const input = options.input ?? "keyboard";
  await select(page, "Received as", options.kind ?? "Stock", input);
  await chooseDate(page, "Received on", "2026-06-01", input);
  if ((options.kind ?? "Stock") === "Stock") {
    await page
      .getByRole("textbox", { name: "Security received", exact: true })
      .fill("Synthetic common stock");
    await page
      .getByRole("textbox", { name: "Shares received", exact: true })
      .fill("60");
  }
  await page
    .getByRole("textbox", {
      name:
        options.kind === "Cash" ? "Cash received · $" : "Historical value · $",
      exact: true,
    })
    .fill(options.amount ?? "9000");
  await page
    .getByRole("textbox", { name: "Evidence", exact: true })
    .fill("Synthetic distribution notice");
  await select(
    page,
    "Distribution history",
    "All received distributions recorded",
    input,
  );
  await chooseDate(page, "History through", "2026-10-01", input);
  await page
    .getByRole("textbox", { name: "Carry already charged · $", exact: true })
    .fill(options.priorCarry ?? "0");
  await select(
    page,
    "Recorded distributions in provider total",
    options.inclusion ?? "Already included",
    input,
  );
}

async function saveReview(page: Page, id: string) {
  const pending = page.waitForResponse(
    (response) =>
      response.url().endsWith(endpoint(id)) &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "Save distributions", exact: true })
    .click();
  const response = await pending;
  expect(response.status(), await response.text()).toBe(201);
  const receipt = PurchaseReceiptSchema.parse(await response.json());
  await expect(
    page.getByRole("button", { name: "Edit distributions", exact: true }),
  ).toBeVisible();
  return receipt;
}

async function current(page: Page, id: string) {
  const response = await page.request.get("/api/holdings-page");
  expect(response.status(), await response.text()).toBe(200);
  const holding = HoldingsPageSchema.parse(await response.json()).holdings.find(
    (item) => item.id === id,
  );
  if (!holding?.purchaseContext?.receipt)
    throw new Error("Accepted holding receipt missing");
  return holding;
}

async function history(page: Page, id: string): Promise<PurchaseReceipt[]> {
  const response = await page.request.get(
    `/api/investment-positions/${encodeURIComponent(id)}/history`,
  );
  expect(response.status(), await response.text()).toBe(200);
  return InvestmentHistorySchema.parse(await response.json()).entries.flatMap(
    (entry) => (entry.kind === "investment" ? [entry.receipt] : []),
  );
}

async function expectGroupBreak(above: Locator, below: Locator) {
  await expect
    .poll(
      async () => {
        const [first, second] = await Promise.all([
          above.boundingBox(),
          below.boundingBox(),
        ]);
        return first && second ? second.y - (first.y + first.height) : 0;
      },
      { message: "Separate the next disclosure from the preceding group" },
    )
    .toBeGreaterThanOrEqual(16);
}

async function capture(page: Page, name: string) {
  await expect(workspace(page)).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  for (const target of await workspace(page)
    .locator(
      ".holding-detail-title h2, .holding-investment > .holding-section-heading, .distribution-amount",
    )
    .all()) {
    await target.evaluate((element) =>
      element.scrollIntoView({ block: "center", behavior: "instant" }),
    );
    await expect
      .poll(() =>
        target.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          return (
            bounds.top >= 0 &&
            bounds.left >= 0 &&
            bounds.right <= innerWidth &&
            bounds.bottom <= innerHeight &&
            [...document.querySelectorAll(".topbar,.mobile-nav")].every(
              (node) => {
                const nav = node.getBoundingClientRect();
                return (
                  bounds.right <= nav.left ||
                  bounds.left >= nav.right ||
                  bounds.bottom <= nav.top ||
                  bounds.top >= nav.bottom
                );
              },
            )
          );
        }),
      )
      .toBe(true);
  }
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  // These PNG attachments have no reference image. Native verification
  // discards them, while UI evidence and direct Playwright runs use them.
  // Keep every geometry check above and Playwright's failure screenshots.
  if (!savingReviewImages()) return;
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({
    path,
    fullPage: true,
    animations: "disabled",
    scale: "css",
  });
  await test.info().attach(name, { path, contentType: "image/png" });
}

async function focusedControlUsable(control: Locator, name: string) {
  try {
    await expect(control).toBeFocused();
    await expect
      .poll(
        () =>
          control.evaluate((element) => {
            const bounds = element.getBoundingClientRect();
            const label = element
              .closest("label")
              ?.querySelector('[data-slot="field-label"]');
            const labelBounds = label?.getBoundingClientRect();
            const inside = (box: DOMRect) =>
              box.top >= 0 &&
              box.left >= 0 &&
              box.right <= innerWidth &&
              box.bottom <= innerHeight;
            const overlaps = (left: DOMRect, right: DOMRect) =>
              left.left < right.right &&
              left.right > right.left &&
              left.top < right.bottom &&
              left.bottom > right.top;
            const navigation = [
              ...document.querySelectorAll(".topbar,.mobile-nav"),
            ].filter((node) => {
              const style = getComputedStyle(node);
              return style.display !== "none" && style.visibility !== "hidden";
            });
            const style = getComputedStyle(element);
            return {
              focused: element === document.activeElement,
              inside: inside(bounds),
              labelInside: !labelBounds || inside(labelBounds),
              clear: navigation.every(
                (node) =>
                  !overlaps(bounds, node.getBoundingClientRect()) &&
                  (!labelBounds ||
                    !overlaps(labelBounds, node.getBoundingClientRect())),
              ),
              focusVisible:
                element.matches(":focus-visible") &&
                style.outlineStyle !== "none" &&
                parseFloat(style.outlineWidth) > 0,
              hitTarget: element.contains(
                document.elementFromPoint(
                  bounds.left + bounds.width / 2,
                  bounds.top + bounds.height / 2,
                ),
              ),
              targetSize: bounds.height >= (innerWidth < 768 ? 44 : 40),
            };
          }),
        { message: `${name} stays focused, visible and unobscured` },
      )
      .toEqual({
        focused: true,
        inside: true,
        labelInside: true,
        clear: true,
        focusVisible: true,
        hitTarget: true,
        targetSize: true,
      });
  } catch (error) {
    const geometry = await control.evaluate((element) => ({
      bounds: element.getBoundingClientRect().toJSON(),
      viewport: { width: innerWidth, height: innerHeight },
      scrollY,
      focused: element === document.activeElement,
      scrollMargin: getComputedStyle(element).scrollMarginBlock,
    }));
    await test.info().attach("focus-geometry", {
      body: Buffer.from(JSON.stringify({ name, geometry }, null, 2)),
      contentType: "application/json",
    });
    throw error;
  }
}

async function checkStockKeyboard(page: Page) {
  const first = page.getByRole("combobox", {
    name: "Received as",
    exact: true,
  });
  await first.click();
  await expect(first).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(first).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("listbox")).toBeHidden();
  await expect(first).toBeFocused();
  for (const [role, name] of [
    ["button", "Received on"],
    ["textbox", "Security received"],
    ["textbox", "Shares received"],
    ["textbox", "Historical value · $"],
    ["combobox", "Brokerage holding"],
    ["textbox", "Evidence"],
    ["button", "Add distribution"],
    ["combobox", "Distribution history"],
    ["button", "History through"],
    ["textbox", "Carry already charged · $"],
    ["combobox", "Recorded distributions in provider total"],
    ["button", "Save distributions"],
    ["button", "Cancel"],
  ] as const) {
    await page.keyboard.press("Tab");
    await focusedControlUsable(
      page.getByRole(role, { name, exact: true }),
      name,
    );
  }
}

function expectPreserved(receipt: PurchaseReceipt, previous: PurchaseReceipt) {
  expect(receipt.details.lots).toEqual(previous.details.lots);
  const expected = structuredClone(previous.details.valuation);
  if (expected) delete expected.distributionScope;
  expect(receipt.details.valuation).toEqual(expected);
  expect(receipt.details.investmentTerms).toEqual(
    previous.details.investmentTerms,
  );
  expect(receipt.details.coversPosition).toBe(previous.details.coversPosition);
  expect(receipt.details.cashCoversPosition).toBe(
    previous.details.cashCoversPosition,
  );
}

const coverageLabel = "Does the total cover only what remains?";
const remainingOnly = "Yes · Remaining investment only";
const scopePrompt =
  "Edit the valuation to confirm whether the total excludes earlier distributions.";

async function saveValuation(page: Page) {
  const response = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/valuation"),
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const result = await response;
  expect(result.status(), await result.text()).toBe(201);
  await expect(
    page.getByRole("button", { name: "Edit valuation", exact: true }),
  ).toBeVisible();
  return PurchaseReceiptSchema.parse(await result.json());
}

async function confirmRemaining(page: Page) {
  await expect(workspace(page)).toContainText(scopePrompt);
  await page
    .getByRole("button", { name: "Edit valuation", exact: true })
    .click();
  await expect(
    page.getByRole("combobox", { name: coverageLabel }),
  ).toContainText("Unknown");
  await select(page, coverageLabel, remainingOnly);
  return saveValuation(page);
}

async function afterValue(page: Page, value: string) {
  await expect(
    workspace(page).getByRole("group", {
      name: /remaining value.*after carry/i,
    }),
  ).toContainText(value);
}

test("source links tolerate unfinished typing and persist only valid URLs", async ({
  page,
}) => {
  const prepared = await prepareCarryPosition(page.request, {
    providerRealizedValueMinor: 0,
    carryStatus: "before_carry",
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let writes = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request
        .url()
        .endsWith(`/api/investment-positions/${prepared.positionId}/valuation`)
    )
      writes++;
  });
  await openHolding(page, prepared.positionId);
  await expect(
    workspace(page).getByRole("link", {
      name: "Synthetic carry GP statement",
      exact: true,
    }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Edit valuation", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Source details", exact: true })
    .click();
  await expect(page.getByRole("combobox", { name: coverageLabel })).toHaveCount(
    0,
  );
  const source = page.getByRole("textbox", {
    name: "Source link",
    exact: true,
  });
  const save = page.getByRole("button", { name: "Save", exact: true });
  for (const character of "https://") {
    await source.pressSequentially(character);
    await expect(source).toBeVisible();
    await expect(save).toBeDisabled();
  }
  await expect(source).toHaveValue("https://");
  await expect(
    page.getByRole("textbox", { name: "Position total · $", exact: true }),
  ).toHaveValue("40000");
  expect(errors).toEqual([]);
  prove<number>(
    test.info(),
    "An incomplete source link posts a valuation",
    "The browser observes writes during each unfinished keystroke",
    writes,
    1,
    (value) => {
      assert.equal(value, 0);
    },
  );
  expect(
    (await current(page, prepared.positionId)).purchaseContext!.receipt,
  ).toEqual(prepared.receipt);
  await capture(page, "source-link-incomplete");

  for (const invalid of [
    "http://example.com/source",
    "https://demo:invalid@example.com/source",
  ]) {
    await source.fill(invalid);
    await expect(source).toHaveValue(invalid);
    await expect(save).toBeDisabled();
  }
  const url = "https://example.com/synthetic-statement?document=1#page-2";
  await source.fill("");
  await source.pressSequentially(url);
  await expect(save).toBeEnabled();
  const acceptedResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response
        .url()
        .endsWith(`/api/investment-positions/${prepared.positionId}/valuation`),
  );
  await save.click();
  const response = await acceptedResponse;
  expect(response.status(), await response.text()).toBe(201);
  const accepted = PurchaseReceiptSchema.parse(await response.json());
  expect(accepted.details.lots).toEqual(prepared.receipt.details.lots);
  expect(accepted.details.investmentTerms).toEqual(
    prepared.receipt.details.investmentTerms,
  );
  expect(accepted.details.distributionReview).toEqual(
    prepared.receipt.details.distributionReview,
  );
  expect(
    accepted.details.valuation!.records.find((record) => record.id === "gp")
      ?.sourceUrl,
  ).toBe(url);
  await page.reload();
  await waitForView(page, ".spv-holding");
  await expect(
    workspace(page).getByRole("group", {
      name: "Reported remaining value · Before carry",
      exact: true,
    }),
  ).toContainText("$40,000");
  const sourceLink = workspace(page).getByRole("link", {
    name: "Synthetic carry GP statement",
    exact: true,
  });
  await expect(sourceLink).toHaveAttribute("href", url);
  await expect(sourceLink).toHaveAttribute("target", "_blank");
  await expect(sourceLink).toHaveAttribute("rel", "noreferrer");
  await expect(sourceLink).toHaveCSS("text-decoration-line", "underline");
  await expect(
    workspace(page).getByRole("heading", { level: 2 }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "Copy position link", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "Edit valuation", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await focusedControlUsable(sourceLink, "Valuation source link");
  await page
    .context()
    .route("https://example.com/synthetic-statement**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<title>Synthetic source</title><p>Synthetic source evidence</p>",
      }),
    );
  const popupOpened = page.waitForEvent("popup");
  await sourceLink.press("Enter");
  const popup = await popupOpened;
  await popup.waitForLoadState("domcontentloaded");
  expect(popup.url()).toBe(url);
  expect(await popup.evaluate(() => window.opener === null)).toBe(true);
  await popup.close();
  await capture(page, "source-link-gp");
  await page
    .getByRole("button", { name: "Edit valuation", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Source details", exact: true })
    .click();
  await expect(source).toHaveValue(url);
  await expect(save).toBeDisabled();
  await source.fill("");
  await expect(save).toBeEnabled();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(
    (await current(page, prepared.positionId)).purchaseContext!.receipt,
  ).toEqual(accepted);
  expect(errors).toEqual([]);
  expect(writes).toBe(1);
  await capture(page, "source-link-saved");

  await page
    .getByRole("button", { name: "Edit valuation", exact: true })
    .click();
  await select(page, "Source", "My estimate");
  await page
    .getByRole("textbox", { name: "Position total · $", exact: true })
    .fill("18000");
  await page
    .getByRole("button", { name: "Source details", exact: true })
    .click();
  const estimateUrl = "https://example.com/synthetic-estimate";
  await source.fill(estimateUrl);
  const estimateSaved = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response
        .url()
        .endsWith(`/api/investment-positions/${prepared.positionId}/valuation`),
  );
  await save.click();
  expect((await estimateSaved).status()).toBe(201);
  await page.reload();
  await waitForView(page, ".spv-holding");
  const estimateLink = workspace(page).getByRole("link", {
    name: "My estimate",
    exact: true,
  });
  await expect(estimateLink).toHaveAttribute("href", estimateUrl);
  await expect(estimateLink).toHaveAttribute("target", "_blank");
  await expect(sourceLink).toHaveCount(0);
  const estimateReceipt = (await current(page, prepared.positionId))
    .purchaseContext!.receipt!;
  expect(
    estimateReceipt.details.valuation!.records.find(
      (record) => record.id === "gp",
    )?.sourceUrl,
  ).toBe(url);
  await capture(page, "source-link-estimate");

  await page
    .getByRole("button", { name: "Edit valuation", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Source details", exact: true })
    .click();
  await source.fill("");
  const cleared = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response
        .url()
        .endsWith(`/api/investment-positions/${prepared.positionId}/valuation`),
  );
  await save.click();
  expect((await cleared).status()).toBe(201);
  await page.reload();
  await waitForView(page, ".spv-holding");
  await expect(
    workspace(page).getByRole("group", {
      name: "My estimate of remaining value · Before carry",
      exact: true,
    }),
  ).toContainText("$18,000");
  await expect(estimateLink).toHaveCount(0);
  await expect(sourceLink).toHaveCount(0);
  const clearedReceipt = (await current(page, prepared.positionId))
    .purchaseContext!.receipt!;
  expect(
    clearedReceipt.details.valuation!.records.find(
      (record) => record.id === "mine",
    )?.sourceUrl,
  ).toBeNull();
  expect(
    clearedReceipt.details.valuation!.records.find(
      (record) => record.id === "gp",
    )?.sourceUrl,
  ).toBe(url);
  expect(errors).toEqual([]);
  expect(writes).toBe(3);
  await capture(page, "source-link-cleared");
});

async function checkHistoryControls(page: Page) {
  await workspace(page)
    .getByRole("button", { name: "Sources & history", exact: true })
    .click();
  const buttons = workspace(page).locator(
    ".holding-receipt-history [data-slot='collapsible-trigger']",
  );
  await expect(buttons.first()).toBeVisible();
  for (const button of await buttons.all()) {
    const geometry = await button.evaluate((element) => {
      const indicator = element.querySelector("svg")!.getBoundingClientRect();
      const title = element.querySelector("span")!.getBoundingClientRect();
      return {
        beside:
          indicator.left >= title.right &&
          indicator.top < title.bottom &&
          indicator.bottom > title.top,
        contained: indicator.right <= element.getBoundingClientRect().right,
      };
    });
    expect(geometry).toEqual({ beside: true, contained: true });
    const describedBy = await button.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const time = page.locator(`[id=${JSON.stringify(describedBy)}]`);
    await expect(button).toHaveAccessibleDescription(await time.innerText());
  }
  await buttons.first().press("Enter");
  await expect(buttons.first()).toHaveAttribute("aria-expanded", "true");
}

test("tracks released shares at a dated price separately from SPV proceeds", async ({
  page,
}, info) => {
  const prepared = await prepareCarryPosition(page.request, {
    providerRealizedValueMinor: 0,
    carryStatus: "after_carry",
  });
  await openHolding(page, prepared.positionId);
  await fillReview(page, { input: "pointer", inclusion: "Not included" });
  await select(page, "Brokerage holding", "In transit · destination unknown");
  await page
    .getByRole("textbox", { name: "Security released", exact: true })
    .fill("DEMO");
  await page
    .getByRole("textbox", { name: "Current share price · $", exact: true })
    .fill("151.25");
  await page
    .getByRole("button", { name: "Share price date", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Share price date calendar" }),
  ).toBeVisible();
  const calendar = page.getByRole("dialog", {
    name: "Share price date calendar",
  });
  await expect(calendar).toBeInViewport({ ratio: 1 });
  const priceLabel = page.getByText("Share price date", { exact: true });
  await expect(priceLabel).toBeInViewport({ ratio: 1 });
  await expect
    .poll(async () => {
      const label = await priceLabel.boundingBox();
      const popup = await calendar.boundingBox();
      return (
        !!label &&
        !!popup &&
        (label.y + label.height <= popup.y ||
          popup.y + popup.height <= label.y ||
          label.x + label.width <= popup.x ||
          popup.x + popup.width <= label.x)
      );
    })
    .toBe(true);
  if (savingReviewImages())
    await page.screenshot({
      path: info.outputPath("stock-release-calendar.png"),
      animations: "disabled",
      scale: "css",
    });
  await page.keyboard.press("Escape");
  await chooseDate(page, "Share price date", "2026-09-01", "pointer");
  await expect(
    page.getByRole("button", { name: "Save distributions" }),
  ).toBeDisabled();
  await capture(page, "stock-release-incomplete");
  await select(page, "SPV value after release", "Excludes these shares");
  await capture(page, "stock-release-draft");
  await saveReview(page, prepared.positionId);
  await page.reload();
  await waitForView(page, ".spv-holding");
  await expect(workspace(page)).toContainText("60 pending");
  await capture(page, "stock-release-saved");
  const saved = await current(page, prepared.positionId);
  prove<number | null | undefined>(
    info,
    "A distribution remains a static historical amount",
    "Browser readback must persist ownership through D1",
    saved.inTransit?.[0]?.valueMinor,
    900000,
    (v) => {
      assert.equal(v, 907500);
    },
  );
  expect(
    saved.purchaseContext?.receipt?.details.distributionReview?.events[0]
      ?.investorValueMinor,
  ).toBe(900000);
  await page.getByRole("button", { name: "Edit distributions" }).click();
  await expect(
    page.getByRole("textbox", { name: "Current share price · $", exact: true }),
  ).toHaveValue("151.25");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.goto("/holdings");
  await page
    .getByRole("searchbox", { name: "Search holdings" })
    .fill(prepared.holding.positionName);
  const group = page.getByRole("button", {
    name: /Includes shares in transit/i,
  });
  const pending = page.getByText("DEMO in transit", { exact: true });
  await expect(group).toHaveAttribute("aria-expanded", "true");
  await group.click();
  await expect(pending).toBeHidden();
  await expect(group).toContainText("1 estimate");
  if (savingReviewImages()) {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await page.screenshot({
      path: info.outputPath("stock-release-summary.png"),
      fullPage: true,
      animations: "disabled",
      scale: "css",
    });
  }
  await group.click();
  await expect(group).toHaveAttribute("aria-expanded", "true");
  await expect(pending).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Change SPV valuation", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  if (savingReviewImages()) {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await page.screenshot({
      path: info.outputPath("stock-release-exposure.png"),
      fullPage: true,
      animations: "disabled",
      scale: "css",
    });
  }
});

test("stock distribution recalculates carry and persists correction, other edits and removal", async ({
  page,
}) => {
  const prepared = await prepareCarryPosition(page.request, {
    providerRealizedValueMinor: 900_000,
    carryStatus: "before_carry",
  });
  const beforeHistory = await history(page, prepared.positionId);
  await openHolding(page, prepared.positionId);
  await fillReview(page, { input: "pointer" });
  await checkStockKeyboard(page);
  const calculation = workspace(page).getByRole("button", {
    name: "Calculation",
    exact: true,
  });
  await calculation.click();
  await expect(
    workspace(page).getByRole("region", { name: "Carry", exact: true }),
  ).toContainText("Awaiting a value that excludes distributions.");
  await calculation.click();
  await expect(
    page.getByRole("combobox", { name: "Historical value", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("combobox", { name: "Carry already charged", exact: true }),
  ).toHaveCount(0);
  await capture(page, "distribution-proposed");
  const first = await saveReview(page, prepared.positionId);
  expectPreserved(first, prepared.receipt);
  const review = first.details.distributionReview!;
  expect(review).toMatchObject({
    method: "capital_return_first_v1",
    events: [
      {
        kind: "in_kind",
        investorValueMinor: 900_000,
        quantityMicros: 60_000_000,
      },
    ],
    priorCarry: { status: "known", amountMinor: 0 },
    provider: {
      inclusion: "all",
      sourceSnapshotId: prepared.snapshotId,
      realizedValueMinor: 900_000,
    },
  });
  expect(
    (await current(page, prepared.positionId)).purchaseContext!.receipt,
  ).toEqual(first);
  await page.reload();
  await waitForView(page, ".spv-holding");
  await expect(workspace(page).locator(".holding-return")).toHaveCount(0);
  const confirmed = await confirmRemaining(page);
  expect(confirmed.details.distributionReview).toEqual(review);
  await page.reload();
  await waitForView(page, ".spv-holding");
  await afterValue(page, "$36,200");
  await expect(
    workspace(page).getByLabel(/^Return before remaining carry /u),
  ).toBeVisible();

  await expect(
    workspace(page).getByLabel(/^Return after carry /u),
  ).toContainText(/\+67\.4/);
  const carry = workspace(page)
    .getByRole("region", { name: "Position summary" })
    .getByRole("region", {
      name: "Carry",
      exact: true,
    });
  await expect(carry).toContainText(
    "20% above $30,000.00 (cash after refunds)",
  );
  const carryHistory = workspace(page).getByRole("group", {
    name: "Carry history",
  });
  await expect(carryHistory).toContainText("Capital still to return$21,000");
  await expect(carryHistory).toContainText("Carry already charged$0.00");
  const story = workspace(page).getByRole("region", { name: "Return Story" });
  await expect(story).toContainText(
    "Received$9,000.00Net stock value at receipt",
  );
  await expect(story).not.toContainText("Net cash");
  // The outstanding hurdle means carry takes 9.5% of this mark, not the full 20%.
  const split = carry.locator(".holding-split-bar");
  const bar = await split.boundingBox();
  const carried = await split.locator("span").last().boundingBox();
  expect(Math.abs(carried!.width - bar!.width * 0.095)).toBeLessThan(1);
  await expect(carry).toContainText("Remaining carry estimate$3,800");
  await expect(carry).not.toContainText("Provider distributions");
  await expect(workspace(page)).not.toContainText(scopePrompt);
  await capture(page, "distribution-readback");
  await page.getByRole("button", { name: "Calculation", exact: true }).click();
  await expect(workspace(page).locator(".holding-calculation")).toContainText(
    "Provider distributions reconciled",
  );
  await expect(workspace(page).locator(".holding-calculation")).toContainText(
    "Returns use $27,000.00 net invested and include $9,000.00 in distributions.",
  );
  await expect(workspace(page).locator(".distribution-amount")).toContainText(
    "Net value at receipt",
  );
  await capture(page, "distribution-stock-calculation");
  await page
    .getByRole("button", { name: "Edit distributions", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Save distributions", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("textbox", { name: "Historical value · $", exact: true })
    .fill("10000");
  const corrected = await saveReview(page, prepared.positionId);
  expect(corrected.details.distributionReview!.events[0]!.id).toBe(
    review.events[0]!.id,
  );
  expectPreserved(corrected, confirmed);
  await expect(workspace(page).locator(".holding-return")).toHaveCount(0);
  await confirmRemaining(page);
  await afterValue(page, "$36,000");
  await page
    .getByRole("button", { name: "Edit investment", exact: true })
    .click();
  const fees = page.getByRole("combobox", {
    name: "Upfront fees",
    exact: true,
  });
  const source = page.getByRole("button", {
    name: "Source details",
    exact: true,
  });
  await fees.press("Tab");
  await focusedControlUsable(source, "Source details");
  await expectGroupBreak(fees, source);
  await capture(page, "investment-source");
  await source.press("Enter");
  await expect(source).toHaveAttribute("aria-expanded", "true");
  await capture(page, "investment-source-open");
  await page
    .getByRole("textbox", { name: "Purchase source", exact: true })
    .fill("Synthetic clarified subscription evidence");
  await page
    .getByRole("textbox", { name: "Quantity share basis", exact: true })
    .fill("5");
  let purchasePosts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/purchases"))
      purchasePosts++;
  });
  await page.route(
    "**/api/holdings-page*",
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: "Synthetic investment readback failure" },
      }),
    { times: 1 },
  );
  const purchaseResponse = page.waitForResponse(
    (response) =>
      response
        .url()
        .endsWith(
          `/api/investment-positions/${encodeURIComponent(prepared.positionId)}/purchases`,
        ) && response.request().method() === "POST",
  );
  await workspace(page)
    .getByRole("button", { name: "Save", exact: true })
    .click();
  const changedPurchase = await purchaseResponse;
  expect(changedPurchase.status(), await changedPurchase.text()).toBe(201);
  const preserved = PurchaseReceiptSchema.parse(await changedPurchase.json());
  const retry = page.getByRole("button", {
    name: "Reload saved investment",
    exact: true,
  });
  await expect(retry).toBeVisible();
  await expect(workspace(page)).toContainText(
    "Investment was saved. Reload to see the latest available figures.",
  );
  await expect(workspace(page)).toContainText(
    "The updated holding couldn’t be loaded.",
  );
  await expect(workspace(page)).not.toContainText(
    "Synthetic investment readback failure",
  );
  await expect(
    workspace(page).getByRole("button", { name: "Save", exact: true }),
  ).toHaveCount(0);
  await capture(page, "investment-refresh-failed");
  await retry.click();
  await expect(
    page.getByRole("button", { name: "Edit investment", exact: true }),
  ).toBeVisible();
  expect(purchasePosts).toBe(1);
  await capture(page, "investment-readback");
  expect(preserved.details.distributionReview).toEqual(
    corrected.details.distributionReview,
  );
  expect(
    preserved.details.lots[0]!.quantityDetails?.shareBasis.unitsPerOriginal,
  ).toBe(5);
  await page.reload();
  await waitForView(page, ".spv-holding");
  await afterValue(page, "$36,000");
  await page
    .getByRole("button", { name: "Edit distributions", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Remove distribution 1", exact: true })
    .click();
  const removed = await saveReview(page, prepared.positionId);
  expectPreserved(removed, preserved);
  expect(removed.details.distributionReview!.events).toEqual([]);
  const receipts = await history(page, prepared.positionId);
  prove<number>(
    test.info(),
    "A stock distribution correction overwrites a previous receipt",
    "The history read after removal covers the complete sequence of edits",
    receipts.length - beforeHistory.length,
    5,
    (value) => {
      assert.equal(value, 6);
    },
  );
  expect(receipts.find((receipt) => receipt.id === first.id)).toEqual(first);
  expect(receipts.find((receipt) => receipt.id === corrected.id)).toEqual(
    corrected,
  );
  expect(receipts.find((receipt) => receipt.id === removed.id)).toEqual(
    removed,
  );
  await page.reload();
  await waitForView(page, ".spv-holding");
  await expect(workspace(page)).toContainText("No distributions recorded");
  await checkHistoryControls(page);
  await expect(
    workspace(page).locator(".holding-receipt-history"),
  ).toContainText(/distribution/i);
  await capture(page, "distribution-history");
});

test("pending writes lock controls and real receipt conflicts retain drafts without another effect", async ({
  page,
}) => {
  const prepared = await prepareCarryPosition(page.request, {
    providerRealizedValueMinor: 900_000,
    carryStatus: "before_carry",
  });
  const originalHistory = await history(page, prepared.positionId);
  await openHolding(page, prepared.positionId);
  await fillReview(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let posts = 0;
  const routePattern = `**${endpoint(prepared.positionId)}`;
  await page.route(routePattern, async (route) => {
    posts++;
    await held;
    await route.continue();
  });
  const pending = page.waitForResponse(
    (response) =>
      response.url().endsWith(endpoint(prepared.positionId)) &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "Save distributions", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Saving…", exact: true }),
  ).toBeDisabled();
  for (const control of await workspace(page)
    .locator("fieldset")
    .getByRole("textbox")
    .all())
    await expect(control).toBeDisabled();
  for (const label of [
    "Received as",
    "Distribution history",
    "Recorded distributions in provider total",
  ])
    await expect(
      page.getByRole("combobox", { name: label, exact: true }),
    ).toBeDisabled();
  for (const label of [
    "Received on",
    "History through",
    "Add distribution",
    "Remove distribution 1",
    "Cancel",
  ])
    await expect(
      page.getByRole("button", { name: label, exact: true }),
    ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Edit investment", exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Edit valuation", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  expect(posts).toBe(1);
  expect(await history(page, prepared.positionId)).toEqual(originalHistory);
  const historyAction = workspace(page).getByRole("button", {
    name: "Sources & history",
    exact: true,
  });
  const linkedRecords = page.getByRole("button", {
    name: "Add linked investment record",
    exact: true,
  });
  await expect(historyAction).toHaveAttribute("aria-expanded", "false");
  await expect(linkedRecords).toBeVisible();
  await expect(linkedRecords).toBeDisabled();
  await expect(historyAction).toBeEnabled();
  await historyAction.click();
  await expect(
    workspace(page)
      .locator(".holding-receipt-history [data-slot='collapsible-trigger']")
      .first(),
  ).toBeEnabled();
  await capture(page, "distribution-saving");
  release();
  const response = await pending;
  expect(response.status(), await response.text()).toBe(201);
  const accepted = PurchaseReceiptSchema.parse(await response.json());
  await page.unroute(routePattern);
  await expect(
    page.getByRole("button", { name: "Edit distributions", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Edit distributions", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Historical value · $", exact: true })
    .fill("9500");
  const concurrentInput = AcceptDistributionsSchema.parse({
    expectedSnapshotId: prepared.snapshotId,
    expectedReceiptId: accepted.id,
    distributionReview: {
      ...accepted.details.distributionReview!,
      sourceUrl: "https://example.com/synthetic-review",
      note: "Synthetic retained review note",
      events: accepted.details.distributionReview!.events.map((event) => ({
        ...event,
        sourceUrl: "https://example.com/synthetic-distribution",
        note: "Synthetic retained event note",
      })),
    },
  });
  const concurrentResponse = await page.request.post(
    endpoint(prepared.positionId),
    {
      headers: { Origin: carryOrigin() },
      data: concurrentInput,
    },
  );
  expect(concurrentResponse.status(), await concurrentResponse.text()).toBe(
    201,
  );
  const concurrent = PurchaseReceiptSchema.parse(
    await concurrentResponse.json(),
  );
  const rejected = page.waitForResponse(
    (result) =>
      result.url().endsWith(endpoint(prepared.positionId)) &&
      result.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "Save distributions", exact: true })
    .click();
  prove<number>(
    test.info(),
    "A stale distribution write succeeds after a concurrent receipt",
    "Only the actual form response demonstrates conflict rejection",
    (await rejected).status(),
    201,
    (value) => {
      assert.equal(value, 409);
    },
  );
  await expect(workspace(page)).toContainText("reload this page");
  await expect(
    page.getByRole("textbox", { name: "Historical value · $", exact: true }),
  ).toHaveValue("9500");
  await expect(workspace(page)).toContainText(/changed|stale|reload|conflict/i);
  expect(
    (await current(page, prepared.positionId)).purchaseContext!.receipt,
  ).toEqual(concurrent);
  expect(await history(page, prepared.positionId)).toHaveLength(
    originalHistory.length + 2,
  );
  await capture(page, "distribution-conflict");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.reload();
  await waitForView(page, ".spv-holding");
  await page
    .getByRole("button", { name: "Edit distributions", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Historical value · $", exact: true })
    .fill("9500");
  const retried = await saveReview(page, prepared.positionId);
  expect(retried.details.distributionReview).toMatchObject({
    sourceUrl: concurrentInput.distributionReview.sourceUrl,
    note: concurrentInput.distributionReview.note,
    events: [
      {
        id: concurrentInput.distributionReview.events[0]!.id,
        investorValueMinor: 950_000,
        sourceUrl: concurrentInput.distributionReview.events[0]!.sourceUrl,
        note: concurrentInput.distributionReview.events[0]!.note,
      },
    ],
  });
  await confirmRemaining(page);
  await afterValue(page, "$36,100");
});

test("cash receipts preserve unknown amounts and keep mixed-inclusion returns unavailable", async ({
  page,
}) => {
  const prepared = await prepareCarryPosition(page.request, {
    providerRealizedValueMinor: 0,
    carryStatus: "before_carry",
  });
  await openHolding(page, prepared.positionId);
  await fillReview(page, {
    input: "pointer",
    kind: "Cash",
    priorCarry: "",
    inclusion: "Not included",
  });
  const unknown = await saveReview(page, prepared.positionId);
  expect(unknown.details.distributionReview!.priorCarry).toEqual({
    status: "unknown",
  });
  expectPreserved(unknown, prepared.receipt);
  await expect(
    workspace(page).getByRole("group", { name: /value.*after carry/i }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Calculation", exact: true }).click();
  await expect(workspace(page)).toContainText("$21,000");
  await capture(page, "distribution-unknown-carry");
  await workspace(page)
    .getByRole("button", { name: "Calculation", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Edit distributions", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Cash received · $", exact: true })
    .fill("");
  const unknownValue = await saveReview(page, prepared.positionId);
  expect(
    unknownValue.details.distributionReview!.events[0]!.investorValueMinor,
  ).toBeNull();
  await page.reload();
  await waitForView(page, ".spv-holding");
  await page
    .getByRole("button", { name: "Edit distributions", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Cash received · $", exact: true }),
  ).toHaveValue("");
  await page
    .getByRole("textbox", { name: "Cash received · $", exact: true })
    .fill("-1");
  await expect(
    page.getByRole("button", { name: "Save distributions", exact: true }),
  ).toBeDisabled();
  await expect(workspace(page)).toContainText(
    "Correct the highlighted amount to preview and save.",
  );
  await expect(workspace(page)).not.toContainText("required inputs");
  await capture(page, "distribution-invalid");
  await page
    .getByRole("textbox", { name: "Cash received · $", exact: true })
    .fill("9000");
  await page
    .getByRole("textbox", { name: "Carry already charged · $", exact: true })
    .fill("0");
  await select(
    page,
    "Recorded distributions in provider total",
    "Mixed · only some included",
  );
  const mixed = await saveReview(page, prepared.positionId);
  prove<string>(
    test.info(),
    "A mixed distribution total is saved as having no recorded distributions included",
    "The browser choice must survive the saved receipt boundary",
    mixed.details.distributionReview!.provider.inclusion,
    "none",
    (value) => {
      assert.equal(value, "unsupported_mixed");
    },
  );
  await confirmRemaining(page);
  await afterValue(page, "$36,200");
  await expect(workspace(page).locator(".holding-return")).toHaveCount(0);
  await workspace(page)
    .getByRole("button", { name: "Calculation", exact: true })
    .click();
  await expect(workspace(page).locator(".holding-calculation")).toContainText(
    "Provider-reported distributions include only some recorded distributions.",
  );
  await capture(page, "distribution-mixed");
  await page
    .getByRole("button", { name: "Edit distributions", exact: true })
    .click();
  await select(
    page,
    "Recorded distributions in provider total",
    "Not included",
  );
  await saveReview(page, prepared.positionId);
  await afterValue(page, "$36,200");
  await expect(
    workspace(page).getByRole("group", { name: /value.*after carry/i }),
  ).toContainText(/\+67\.4/);
  expect((await current(page, prepared.positionId)).realizedValueMinor).toBe(0);
});

test("an accepted write retries only readback when the holding refresh fails", async ({
  page,
}) => {
  const prepared = await prepareCarryPosition(page.request, {
    providerRealizedValueMinor: 900_000,
    carryStatus: "before_carry",
  });
  const before = await history(page, prepared.positionId);
  await openHolding(page, prepared.positionId);
  await fillReview(page);
  let posts = 0;
  page.on("request", (request) => {
    if (
      request.url().endsWith(endpoint(prepared.positionId)) &&
      request.method() === "POST"
    )
      posts++;
  });
  let failReadback = true;
  const readbacks: Array<string | null> = [];
  await page.route("**/api/holdings-page*", async (route) => {
    readbacks.push(new URL(route.request().url()).searchParams.get("position"));
    if (failReadback) {
      failReadback = false;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Synthetic readback failure" }),
      });
    } else await route.continue();
  });
  const acceptedResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(endpoint(prepared.positionId)) &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "Save distributions", exact: true })
    .click();
  const response = await acceptedResponse;
  expect(response.status(), await response.text()).toBe(201);
  const accepted = PurchaseReceiptSchema.parse(await response.json());
  await expect(
    page.getByRole("button", {
      name: "Reload saved distributions",
      exact: true,
    }),
  ).toBeVisible();
  await expect(workspace(page)).toContainText("Distributions were saved");
  await expect(
    workspace(page).getByRole("region", {
      name: "Position summary",
      exact: true,
    }),
  ).toBeHidden();
  await expect(
    workspace(page).getByRole("button", { name: "Calculation", exact: true }),
  ).toBeHidden();
  await expect(workspace(page)).toContainText(
    "Reload to see the latest available figures.",
  );
  expect(
    (await current(page, prepared.positionId)).purchaseContext!.receipt,
  ).toEqual(accepted);
  await capture(page, "distribution-refresh-failed");
  await page
    .getByRole("button", { name: "Reload saved distributions", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Edit distributions", exact: true }),
  ).toBeVisible();
  await expect(workspace(page)).toContainText(scopePrompt);
  await expect(workspace(page)).toContainText("Capital still to return$21,000");
  prove<number>(
    test.info(),
    "Retrying the holding refresh repeats an accepted write",
    "The page request observer counts submissions through the failed reload and retry",
    posts,
    2,
    (value) => {
      assert.equal(value, 1);
    },
  );
  expect(readbacks).toEqual([prepared.positionId, prepared.positionId]);
  expect(await history(page, prepared.positionId)).toHaveLength(
    before.length + 1,
  );
});

test("an explicitly undated provider review stays undated in detail and collection", async ({
  page,
}) => {
  const prepared = await prepareCarryPosition(page.request, {
    providerRealizedValueMinor: 0,
    carryStatus: "before_carry",
    undatedProviderReview: true,
  });
  expect(prepared.receipt.details.valuation).toBeUndefined();
  expect(
    prepared.receipt.details.investmentTerms!.reportedValueReview!
      .effectiveDate,
  ).toBeNull();
  await openHolding(page, prepared.positionId);
  await expect(workspace(page)).toContainText("Synthetic undated GP review");
  await expect(workspace(page)).not.toContainText("Value date unknown");
  await fillReview(page, { inclusion: "Not included" });
  const accepted = await saveReview(page, prepared.positionId);
  expectPreserved(accepted, prepared.receipt);
  await page.reload();
  await waitForView(page, ".spv-holding");
  await expect(
    workspace(page).getByRole("group", { name: /value.*after carry/i }),
  ).toHaveCount(0);
  await expect(workspace(page).locator(".holding-return")).toHaveCount(0);
  const response = await page.request.get("/api/holdings-page");
  expect(response.status(), await response.text()).toBe(200);
  const model = HoldingsPageSchema.parse(await response.json());
  const projected = model.investmentHoldings.exposureView.positions.find(
    (position) => position.id === prepared.positionId,
  );
  prove<string | null | undefined>(
    test.info(),
    "A distribution edit invents a valuation date for an undated provider review",
    "The collection projection after reload can diverge from the saved receipt",
    projected?.valueEffectiveDate,
    "2026-10-01",
    (value) => {
      assert.equal(value, null);
    },
  );
  expect(projected).toMatchObject({
    valueMinor: 4_000_000,
    valueSource: "provider",
    valueEffectiveDate: null,
    reviewedInvestment: {
      distributionReview: accepted.details.distributionReview,
      terms: { reportedValueReview: { effectiveDate: null } },
    },
  });
  await capture(page, "distribution-unknown-date");
});

for (const carryStatus of ["unknown", "after_carry"] as const)
  test(`distribution edits preserve ${carryStatus} source treatment`, async ({
    page,
  }) => {
    const prepared = await prepareCarryPosition(page.request, {
      providerRealizedValueMinor: 0,
      carryStatus,
      carryBasis: carryStatus === "unknown" ? "unknown" : "gross_cash",
    });
    await openHolding(page, prepared.positionId);
    let unrelatedReads = 0;
    if (carryStatus === "after_carry") {
      await readOverview(page);
      await page.goBack();
      await expect(workspace(page)).toBeVisible();
      await page.route("**/api/alpha", async (route) => {
        unrelatedReads++;
        await route.abort("failed");
      });
    }
    await fillReview(page, {
      kind: "Cash",
      amount: "",
      priorCarry: carryStatus === "unknown" ? "125.50" : "",
      inclusion: "Not included",
    });
    const accepted = await saveReview(page, prepared.positionId);
    expectPreserved(accepted, prepared.receipt);
    prove<string | undefined>(
      test.info(),
      `A distribution edit replaces the provider's ${carryStatus} carry classification`,
      "Inspecting the accepted receipt distinguishes the original classification from a display fallback",
      accepted.details.valuation?.records.find((record) => record.id === "gp")
        ?.carryStatus,
      "before_carry",
      (value) => {
        assert.equal(value, carryStatus);
      },
    );
    if (carryStatus === "after_carry") {
      expect(unrelatedReads).toBe(0);
      await page.unroute("**/api/alpha");
      await readOverview(page, true);
      await page.goBack();
      await expect(workspace(page)).toBeVisible();
    }
    await page.reload();
    await waitForView(page, ".spv-holding");
    const carry = workspace(page)
      .getByRole("region", { name: "Position summary" })
      .getByRole("region", {
        name: "Carry",
        exact: true,
      });
    await expect(
      workspace(page).getByRole("group", { name: /^Reported value ·/ }),
    ).toContainText(scopePrompt);
    const carryHistory = workspace(page).getByRole("group", {
      name: "Carry history",
    });
    await expect(carryHistory).toContainText(
      carryStatus === "unknown"
        ? "Carry already charged$125.50"
        : "Carry already chargedUnknown",
    );
    await expect(carry).toContainText(
      carryStatus === "unknown"
        ? "Awaiting valuation classification"
        : "Valuation already reflects carry",
    );
    if (carryStatus === "unknown") {
      await expect(carry).toContainText("20% · Carry basis unknown");
      await expect(carryHistory).toContainText(
        "Capital still to returnUnknown",
      );
      await expect(
        workspace(page).getByRole("group", {
          name: /Valuation before\/after carry unknown/i,
        }),
      ).toContainText("$40,000");
      await expect(
        workspace(page).getByRole("group", { name: /value · After carry/i }),
      ).toHaveCount(0);
    } else {
      await expect(
        workspace(page).getByRole("group", {
          name: "Reported value · After carry",
        }),
      ).toContainText("$40,000");
      await expect(
        workspace(page).getByRole("group", { name: /before carry/i }),
      ).toHaveCount(0);
    }
    await expect(workspace(page).locator(".holding-return")).toHaveCount(0);
    await workspace(page)
      .getByRole("button", { name: "Calculation", exact: true })
      .click();
    await expect(workspace(page).locator(".holding-calculation")).toContainText(
      "A historical distribution value is unknown.",
    );
    await capture(page, `distribution-source-${carryStatus}`);
  });

test("a reviewed remaining total is independent of carry classification and expires on a new amount", async ({
  page,
}) => {
  const prepared = await prepareCarryPosition(page.request, {
    providerRealizedValueMinor: 0,
    carryStatus: "unknown",
  });
  await openHolding(page, prepared.positionId);
  await fillReview(page, {
    kind: "Cash",
    amount: "30502",
    priorCarry: "125.50",
    inclusion: "Not included",
  });
  const paid = await saveReview(page, prepared.positionId);
  const summary = workspace(page).getByRole("region", {
    name: "Position summary",
  });
  const edit = page.getByRole("button", {
    name: "Edit valuation",
    exact: true,
  });
  const scope = page.getByRole("combobox", { name: coverageLabel });
  const classification = page.getByRole("combobox", {
    name: "Valuation before or after carry",
  });
  await expect(summary).toContainText(scopePrompt);
  await capture(page, "coverage-pending");
  await edit.click();
  await expect(classification).toContainText("Unknown");
  await classification.press("Tab");
  await focusedControlUsable(scope, coverageLabel);
  await select(page, coverageLabel, remainingOnly);
  await capture(page, "coverage-editor");
  const accepted = await saveValuation(page);
  expect(accepted.details.distributionReview).toEqual(
    paid.details.distributionReview,
  );
  prove<string | undefined>(
    test.info(),
    "Saving remaining value coverage loses its independent review",
    "The browser must persist coverage separately from the unknown carry classification",
    accepted.details.valuation?.distributionScope?.treatment,
    "includes_distributions",
    (value) => {
      assert.equal(value, "remaining_only");
    },
  );
  await page.reload();
  await waitForView(page, ".spv-holding");
  await expect(summary).toContainText(
    "20% above $30,000.00 (cash after refunds)",
  );
  await expect(summary).toContainText("Capital still to return$0.00");
  await expect(summary).toContainText("Carry already charged$125.50");
  await expect(summary).toContainText("Awaiting valuation classification");
  await expect(summary).not.toContainText(scopePrompt);
  await expect(summary.locator(".holding-split-bar")).toHaveCount(0);
  await expect(summary).not.toContainText("Total value after carry");
  await capture(page, "coverage-confirmed");
  await page.getByRole("button", { name: "Calculation", exact: true }).click();
  await expect(workspace(page).locator(".holding-calculation")).toContainText(
    "Remaining investment only",
  );
  await expect(
    workspace(page).locator(".holding-calculation"),
  ).not.toContainText(
    /Capital still to return|Carry already charged|Contributed-capital hurdle/,
  );
  await capture(page, "coverage-calculation");
  await edit.click();
  await expect(scope).toContainText(remainingOnly);
  await select(page, "Valuation before or after carry", "Before carry");
  await saveValuation(page);
  await page.reload();
  await waitForView(page, ".spv-holding");
  await expect(summary).toContainText("Remaining carry estimate$8,000.00");
  await expect(summary).toContainText("Carry already charged$125.50");
  await expect(summary).not.toContainText("Synthetic carry GP statement");
  const distributions = workspace(page).locator(".holding-distributions");
  await expect(distributions).toContainText("Complete through Oct 1, 2026");
  await expect(distributions).toContainText("Net cash");
  await expect(distributions).toContainText("$30,502.00");
  const calculation = page.getByRole("button", {
    name: "Calculation",
    exact: true,
  });
  const primary = summary.getByRole("group", {
    name: "Estimated remaining value · After carry",
  });
  const reported = summary.getByRole("group", {
    name: "Reported remaining value · Before carry",
  });
  await expect(primary).toContainText("$32,000.00Total return+131.48%");
  await expect(reported).toContainText("$40,000.00");
  await expectGroupBreak(primary, reported);
  await expectGroupBreak(summary.locator(".holding-split-key"), calculation);
  const story = summary.getByRole("region", { name: "Return Story" });
  await expect(story).toContainText("Net invested$27,000.00");
  await expect(story).toContainText("Received$30,502.00Net cash");
  await expect(story).toContainText("Total value after carry$62,502.00");
  await expect(story).toContainText("+$35,502.00 gain");
  await capture(page, "coverage-priced");
  const toggle = distributions.getByRole("button", {
    name: "Received distributions",
  });
  await toggle.click();
  await expect(distributions.getByText("Net cash")).toBeHidden();
  await expect(
    distributions.getByText("Complete through Oct 1, 2026"),
  ).toBeVisible();
  await expect(
    distributions.getByRole("button", { name: "Edit distributions" }),
  ).toBeEnabled();
  await capture(page, "distribution-collapsed");
  await toggle.click();
  await expect(distributions.getByText("Jun 1, 2026")).toBeVisible();
  await expect(distributions.getByText("$30,502.00")).toBeVisible();
  await calculation.click();
  const details = workspace(page).locator(".holding-calculation");
  await expect(details).toContainText("Synthetic carry GP statement");
  await expect(details).toContainText(
    "Returns use $27,000.00 net invested and include $30,502.00 in distributions.",
  );
  await expect(details).toContainText("Provider distributions reconciled");
  await expect(details.getByText("$30,502.00", { exact: true })).toHaveCount(1);
  await capture(page, "coverage-priced-calculation");
  await distributions
    .getByRole("button", { name: "Edit distributions" })
    .click();
  const preview = distributions.locator(".distribution-preview");
  const proceeds = preview.getByText("$32,000.00", { exact: true });
  const charge = preview.getByText("$8,000.00", { exact: true });
  await expect(proceeds).toBeVisible();
  await expect(charge).toHaveCSS(
    "font-size",
    await proceeds.evaluate((el) => getComputedStyle(el).fontSize),
  );
  await expect(preview).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await capture(page, "distribution-priced-preview");
  await distributions
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await edit.click();
  await expect(scope).toContainText(remainingOnly);
  await page
    .getByRole("textbox", { name: "Position total · $", exact: true })
    .fill("41000");
  await expect(scope).toContainText("Unknown");
  await select(page, "Valuation before or after carry", "Before carry");
  await select(page, coverageLabel, "No · Includes distributions");
  await saveValuation(page);
  await page.reload();
  await waitForView(page, ".spv-holding");
  const inclusive = summary.getByRole("group", {
    name: "Reported value including distributions · Before carry",
    exact: true,
  });
  await expect(inclusive).toContainText("$41,000.00");
  await expect(inclusive).toContainText(
    "Edit the valuation to enter only what remains.",
  );
  await expect(summary.locator(".holding-return")).toHaveCount(0);
  await expect(summary).not.toContainText("Estimated remaining value");
  await expect(summary).not.toContainText("Remaining + received");
  const projected = await (await page.request.get("/api/holdings-page")).json();
  expect(
    HoldingsPageSchema.parse(
      projected,
    ).investmentHoldings.exposureView.positions.find(
      (p) => p.id === prepared.positionId,
    )?.distributionScope,
  ).toBe("includes_distributions");
  await capture(page, "coverage-included");
  await edit.click();
  await expect(scope).toContainText("No · Includes distributions");
  await select(page, coverageLabel, "Unknown");
  const unconfirmed = await saveValuation(page);
  await expect(summary).toContainText(scopePrompt);
  await expect(summary).toContainText("Before carry");

  // A concurrent correction must never accept a confirmation for an older list.
  await edit.click();
  await select(page, coverageLabel, remainingOnly);
  const review = unconfirmed.details.distributionReview!;
  const correction = await page.request.post(endpoint(prepared.positionId), {
    headers: { Origin: carryOrigin() },
    data: AcceptDistributionsSchema.parse({
      expectedSnapshotId: prepared.snapshotId,
      expectedReceiptId: unconfirmed.id,
      distributionReview: {
        ...review,
        events: [{ ...review.events[0]!, investorValueMinor: 3_060_000 }],
      },
    }),
  });
  expect(correction.status(), await correction.text()).toBe(201);
  const corrected = PurchaseReceiptSchema.parse(await correction.json());
  const rejected = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/valuation"),
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  expect((await rejected).status()).toBe(409);
  await expect(scope).toContainText(remainingOnly);
  await expect(workspace(page)).toContainText(/changed|stale|reload|conflict/i);
  expect(
    (await current(page, prepared.positionId)).purchaseContext!.receipt,
  ).toEqual(corrected);
  await page.reload();
  await waitForView(page, ".spv-holding");
  await expect(summary).toContainText(scopePrompt);
  await edit.click();
  await page
    .getByRole("textbox", { name: "Position total · $", exact: true })
    .fill("41500");
  await expect(classification).toContainText("Unknown");
});

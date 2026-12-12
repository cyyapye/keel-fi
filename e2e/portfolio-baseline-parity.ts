import { expect, type Page } from "@playwright/test";

/** Use the same overlap adjustment in the shipped Holdings UI and its capture. */
export async function adjustOverlappingCash(page: Page) {
  await page.getByRole("button", { name: "Review Everyday Savings" }).click();
  await expect(
    page.getByRole("heading", { name: "Everyday Savings" }),
  ).toBeFocused();
  await page
    .getByLabel("Cash held elsewhere", { exact: true })
    .fill("20,000.00");
  await expect(
    page.getByText("$263,000.00 → $263,000.00", { exact: true }),
  ).toBeVisible();
}

/** A real revision conflict requires reading and reviewing the new source. */
export async function reviewUpdatedCash(page: Page) {
  await page.getByRole("button", { name: "Reload latest values" }).click();
  await page.getByRole("button", { name: "Review Everyday Savings" }).click();
  const amount = page.getByLabel("Cash held elsewhere", { exact: true });
  await expect(amount).toHaveValue("25,000.00");
  await amount.fill("20,000.00");
  await expect(
    page.getByText("$264,000.00 → $264,000.00", { exact: true }),
  ).toBeVisible();
}

import type { Locator, Page } from "@playwright/test";
import { expect } from "./api-mocked-test";

export async function openCaptureControls(page: Page) {
  const toggle = page.getByRole("button", {
    name: "Demo controls",
    exact: true,
  });
  if ((await toggle.getAttribute("aria-expanded")) !== "true")
    await toggle.click();
}

export async function expectWatchUnreadEmpty(watch: Locator) {
  await expect(
    watch.getByRole("heading", { name: "No unread updates", level: 2 }),
  ).toBeVisible();
  await expect(
    watch.getByText("Read news is available in All updates.", { exact: true }),
  ).toBeVisible();
}

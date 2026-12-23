import { expect, type Locator, type Page } from "@playwright/test";

// A full navigation can finish while the application is still waiting on its
// projection. Observe the first frame with the requested view instead of
// letting a click or assertion sleep through the render on a long retry.
// Keep each Playwright action, visibility check and pixel comparison intact.
export async function waitForView(page: Page, selector: string) {
  const ready = await page.waitForFunction(
    (target) => document.querySelector(target) !== null,
    selector,
    { polling: "raf", timeout: 5_000 },
  );
  await ready.dispose();
}

// Let an expanding disclosure settle before Playwright picks a click point.
// Otherwise a retry can align the target under the sticky header. Preserve
// normal pointer hit testing, including rejection of an obstructed control.
export async function clickInView(control: Locator) {
  await control.scrollIntoViewIfNeeded();
  await control.click();
}

// Repeated setup may use the keyboard after the same control has a pointer
// case. Pressing a locator alone would not check visibility or enabled state.
export async function pressVisible(control: Locator) {
  await expect(control).toBeVisible();
  await expect(control).toBeEnabled();
  await control.press("Enter");
}

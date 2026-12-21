import type { Page } from "@playwright/test";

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

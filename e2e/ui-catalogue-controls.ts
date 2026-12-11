import type { Locator } from "@playwright/test";
import { expect } from "./api-mocked-test";

export async function expectWatchUnreadEmpty(watch: Locator) {
  await expect(
    watch.getByRole("heading", { name: "No unread updates", level: 2 }),
  ).toBeVisible();
  await expect(
    watch.getByText("Read news is available in All updates.", { exact: true }),
  ).toBeVisible();
}

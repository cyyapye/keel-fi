import { expect, type Locator } from "@playwright/test";

// These review images have no reference. Keep direct runs, material evidence
// and explicit design captures. The native gate still checks the target's
// visibility and scrolling. Reference comparisons never use this helper.
export function savingReviewImages() {
  return (
    !process.env.KEEL_BROWSER_LANE ||
    Boolean(process.env.KEEL_UI_REPORTS) ||
    process.env.KEEL_CAPTURE_DESIGN_VARIANTS === "1"
  );
}

export async function saveReviewImage(
  target: Locator,
  options: Parameters<Locator["screenshot"]>[0],
) {
  if (savingReviewImages()) {
    await target.screenshot(options);
    return;
  }
  await expect(target).toBeVisible();
  await target.scrollIntoViewIfNeeded();
}

// A visible locator can move when a sibling resolves or a web font replaces
// fallback glyphs. Include the scroll position because capture rounds the
// viewport and document coordinates separately on fractional device scales.
export async function expectStableCapture(target: Locator) {
  await expect(target).toBeVisible();
  await expect
    .poll(() =>
      target.evaluate(async (element) => {
        await document.fonts.ready;
        let previous = "";
        for (let i = 0; i < 3; i++) {
          await new Promise<void>((done) =>
            requestAnimationFrame(() => done()),
          );
          const { x, y, width, height } = element.getBoundingClientRect();
          const frame = [
            x,
            y,
            width,
            height,
            window.scrollX,
            window.scrollY,
          ].join(",");
          if (
            !element.isConnected ||
            !width ||
            !height ||
            (previous && frame !== previous)
          )
            return false;
          previous = frame;
        }
        return document.fonts.status === "loaded";
      }),
    )
    .toBe(true);
}

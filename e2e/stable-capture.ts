import { expect, type Locator } from "@playwright/test";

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

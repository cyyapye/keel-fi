import { waitForView } from "./stateful-view";
import { expectStableCapture } from "./stable-capture";
import { expect, test, type Page } from "@playwright/test";
import type { AlphaData } from "../packages/domain/src/index";
import { formatCompactMoney, formatProbability } from "../apps/web/src/format";

import { withStableOverviewValues } from "./overview-alpha-fixture";
import assert from "node:assert/strict";
import { prove } from "../scripts/test-support/prove";

test("liquidity points retain a 44px touch target in Overview and Scenarios", async ({
  page,
  isMobile,
}, testInfo) => {
  for (const path of ["/", "/scenarios"]) {
    await page.goto(path);
    await expect(page.locator(".chart-point").first()).toBeVisible();
    // These separately loaded sections precede the Overview chart and can move
    // it after the first visible frame. Reuse the existing capture readiness.
    if (path === "/") {
      await expect(
        page.getByRole("region", { name: "Portfolio snapshot" }),
      ).toContainText("Portfolio value");
      await expect(page.locator(".wealth-history__note")).toBeVisible();
    }
    await page.evaluate(() => document.fonts.ready);
    const chartReadable = () =>
      page.locator(".liquidity-chart").evaluate((svg) => {
        const frame = svg.getBoundingClientRect();
        return [...svg.querySelectorAll("text")].every((text) => {
          const matrix = text.getScreenCTM();
          const box = text.getBoundingClientRect();
          const pixels =
            parseFloat(getComputedStyle(text).fontSize) *
            Math.hypot(matrix?.a ?? 0, matrix?.b ?? 0);
          return (
            pixels >= 11.9 &&
            box.x >= frame.x - 1 &&
            box.right <= frame.right + 1 &&
            box.y >= frame.y - 1 &&
            box.bottom <= frame.bottom + 1
          );
        });
      });
    const viewport = page.viewportSize()!;
    for (const width of isMobile ? [320, viewport.width] : [viewport.width]) {
      await page.setViewportSize({ ...viewport, width });
      const chart = page.locator(".liquidity-chart");
      // ResizeObserver must adopt this viewport before we position the chart.
      await expect
        .poll(() =>
          chart.evaluate((svg) =>
            Math.abs(
              (svg as SVGSVGElement).viewBox.baseVal.width -
                svg.getBoundingClientRect().width,
            ),
          ),
        )
        .toBeLessThan(1);
      const points = page.locator(".chart-point");
      for (let index = 0; index < (await points.count()); index++) {
        const point = points.nth(index);
        const year = (await point.getAttribute("aria-label"))!.split(" ")[0]!;
        for (const [dx, dy] of [
          [-21, 0],
          [21, 0],
          [0, -21],
          [0, 21],
        ]) {
          await test.step(`${path} ${width}px year ${year} offset ${dx},${dy}`, async () => {
            // Point-only scrolling can leave the 44px target under sticky chrome.
            // Settle the whole chart before selecting; never retry a failed hit.
            await chart.evaluate((svg) =>
              svg.scrollIntoView({
                block: "center",
                inline: "nearest",
                behavior: "instant",
              }),
            );
            await expectStableCapture(chart);
            // Select a different year first so a missed tap cannot inherit success.
            await points.nth((index + 1) % (await points.count())).click();
            const target = await point.evaluate(
              (element, offset) => {
                const box = element.getBoundingClientRect();
                const frame = element.closest("svg")!.getBoundingClientRect();
                const cx = box.x + box.width / 2;
                const cy = box.y + box.height / 2;
                const x = cx + offset[0]!;
                const y = cy + offset[1]!;
                const hit = document.elementFromPoint(x, y);
                const topbar = document.querySelector(".topbar");
                const topbarBox = topbar?.getBoundingClientRect();
                const chromeBottom =
                  topbar &&
                  ["sticky", "fixed"].includes(
                    getComputedStyle(topbar).position,
                  )
                    ? Math.max(0, topbarBox?.bottom ?? 0)
                    : 0;
                return {
                  x,
                  y,
                  point: box.toJSON(),
                  chart: frame.toJSON(),
                  viewBox: element.closest("svg")!.getAttribute("viewBox"),
                  viewport: { width: innerWidth, height: innerHeight },
                  topbar: topbarBox?.toJSON(),
                  hit: hit && {
                    tag: hit.tagName,
                    class: hit.getAttribute("class"),
                    label: hit.getAttribute("aria-label"),
                  },
                  viewportContained:
                    cx - 22 >= 0 &&
                    cx + 22 <= innerWidth &&
                    cy - 22 >= chromeBottom &&
                    cy + 22 <= innerHeight,
                  acceptsTarget: hit === element,
                  contained:
                    cx - 22 >= frame.x &&
                    cx + 22 <= frame.right &&
                    cy - 22 >= frame.y &&
                    cy + 22 <= frame.bottom,
                };
              },
              [dx!, dy!],
            );
            if (isMobile) await page.touchscreen.tap(target.x, target.y);
            else await page.mouse.click(target.x, target.y);
            const selectedYear = (await page
              .locator('.chart-point[aria-pressed="true"]')
              .getAttribute("aria-label"))!.split(" ")[0]!;
            prove(
              testInfo,
              `The ${year} target selects another year at ${width}px with offset ${dx},${dy}`,
              "Browser hit testing and actual off-centre input verify every year's independent 44px target",
              {
                acceptsTarget: target.acceptsTarget,
                contained: target.contained,
                viewportContained: target.viewportContained,
                selectedYear,
              },
              {
                acceptsTarget: false,
                contained: false,
                viewportContained: false,
                selectedYear: "wrong year",
              },
              (value) =>
                assert.deepEqual(
                  value,
                  {
                    acceptsTarget: true,
                    contained: true,
                    viewportContained: true,
                    selectedYear: year,
                  },
                  JSON.stringify({
                    route: path,
                    width,
                    year,
                    offset: [dx, dy],
                    ...target,
                  }),
                ),
            );
            await expect(page.locator(".chart-tooltip__year")).toHaveText(year);
            prove(
              testInfo,
              "Chart text shrinks below the compact type role or escapes the chart",
              "Rendered SVG transforms determine readable text size and containment",
              { readable: await chartReadable() },
              { readable: false },
              (value) => assert.deepEqual(value, { readable: true }),
            );
          });
        }
      }
      await expectNoHorizontalOverflow(page);
      await page.locator(".chart-wrap").screenshot({
        path: testInfo.outputPath(
          `${path === "/" ? "overview" : "scenarios"}-${width}-target.png`,
        ),
        scale: "css",
        animations: "disabled",
      });
    }
    await page.setViewportSize(viewport);
  }
});

async function expectNoHorizontalOverflow(page: Page) {
  const widths = await page.evaluate(() => ({
    client: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
  }));
  expect(widths.scroll).toBe(widths.client);
}

function latestGoalName(goal: AlphaData["goals"][number] | undefined) {
  const version = goal?.versions[0];
  if (version === undefined) {
    throw new Error("Expected a saved goal version in the Overview fixture.");
  }
  return version.name;
}

function formatExpectedGoalValue(
  value: number,
  unit: AlphaData["goals"][number]["versions"][number]["targetUnit"],
) {
  if (unit === "minor_units") return formatCompactMoney(value);
  if (unit === "ppm") return formatProbability(value);
  return `${new Intl.NumberFormat("en-US").format(value)} ${
    unit === "months" ? "months" : ""
  }`.trim();
}

function expectedGoalProgress(
  version: AlphaData["goals"][number]["versions"][number],
) {
  if (version.currentValueInteger === null)
    throw new Error("This seeded goal must have measured progress.");
  const target = version.targetValueInteger;
  if (target === null) return 0;
  if (target === 0) return 1_000_000;
  return Math.min(
    Number((BigInt(version.currentValueInteger) * 1_000_000n) / BigInt(target)),
    1_000_000,
  );
}

function expectedGoalPosition(
  version: AlphaData["goals"][number]["versions"][number],
) {
  if (version.currentValueInteger === null)
    throw new Error("This seeded goal must have measured progress.");
  const target = version.targetValueInteger;
  if (target === null) return "Not available";
  const difference = version.currentValueInteger - target;
  if (difference === 0) return "Met";
  return formatExpectedGoalValue(Math.abs(difference), version.targetUnit);
}

test("keeps the Overview masthead swipeable without a duplicate goals section", async ({
  page,
}, testInfo) => {
  const alphaResponse = await page.request.get("/api/alpha");
  expect(alphaResponse.ok()).toBe(true);
  const alphaFixture = withStableOverviewValues(
    (await alphaResponse.json()) as AlphaData,
  );
  let visibleGoals = alphaFixture.goals;
  await page.route("**/api/alpha", async (route) => {
    await route.fulfill({ json: { ...alphaFixture, goals: visibleGoals } });
  });

  await page.goto("/");
  await waitForView(page, ".hero");

  const goalHero = page.getByRole("region", { name: "Goal overview" });
  const goalSlides = goalHero.locator("[data-slot='carousel-item']");
  const goalDots = goalHero.locator("[data-slot='carousel-dot']");
  await expect(goalHero).toBeVisible();
  await expect(goalSlides).toHaveCount(alphaFixture.goals.length);
  await expect(goalDots).toHaveCount(alphaFixture.goals.length);
  await expect(goalDots.first()).toHaveAttribute("aria-current", "true");
  await expect(
    goalHero.getByRole("group", { name: "Choose a goal" }),
  ).toBeVisible();
  await expect(
    goalHero.getByRole("button", { name: "Previous goal" }),
  ).toHaveCount(0);
  await expect(goalHero.getByRole("button", { name: "Next goal" })).toHaveCount(
    0,
  );
  await expect(goalSlides.first().getByText(/Primary goal/u)).toBeVisible();
  await expect(page.locator(".overview-goals")).toHaveCount(0);
  prove(
    testInfo,
    "Overview duplicates its masthead goals in a second section",
    "The rendered route must keep goals in the existing swipeable masthead",
    { duplicateSections: await page.locator(".overview-goals").count() },
    { duplicateSections: 1 },
    (value) => assert.deepEqual(value, { duplicateSections: 0 }),
  );

  const goalOverview = page.locator(".goal-overview");
  const goalSignal = goalOverview.locator(".goal-signal");
  const goalStats = goalSignal.locator(
    ".goal-signal__stats [data-slot='stat']",
  );
  const portfolioOutlook = page.locator(".liquidity-panel");
  const portfolioBase = portfolioOutlook.locator(".portfolio-outlook__base");
  const initialGoal = alphaFixture.goals[0];
  await expect(goalOverview).toHaveAttribute("data-goal-id", initialGoal!.id);
  await expect(goalSignal.getByRole("heading", { level: 2 })).toHaveText(
    latestGoalName(initialGoal),
  );
  const [goalSignalHeaderBox, goalSignalBodyBox] = await Promise.all([
    goalSignal.locator(".panel__header").boundingBox(),
    goalSignal.locator(".goal-signal__body").boundingBox(),
  ]);
  expect(goalSignalHeaderBox).not.toBeNull();
  expect(goalSignalBodyBox).not.toBeNull();
  expect(
    Math.abs(
      goalSignalHeaderBox!.x +
        goalSignalHeaderBox!.width -
        (goalSignalBodyBox!.x + goalSignalBodyBox!.width),
    ),
  ).toBeLessThanOrEqual(1);
  if ((page.viewportSize()?.width ?? 0) > 620) {
    const [goalRingBox, firstGoalStatBox, secondGoalStatBox] =
      await Promise.all([
        goalSignal.locator(".probability-ring").boundingBox(),
        goalStats.nth(0).boundingBox(),
        goalStats.nth(1).boundingBox(),
      ]);
    expect(goalRingBox).not.toBeNull();
    expect(firstGoalStatBox).not.toBeNull();
    expect(secondGoalStatBox).not.toBeNull();
    expect(
      Math.abs(
        firstGoalStatBox!.x -
          goalRingBox!.x -
          (secondGoalStatBox!.x - firstGoalStatBox!.x),
      ),
    ).toBeLessThanOrEqual(1);
  }

  const heroAction = page
    .locator(".hero")
    .getByRole("button", { name: "Edit this goal" });
  await heroAction.focus();
  await expect(heroAction).toBeFocused();
  expect(
    await heroAction.evaluate((link) => {
      const styles = window.getComputedStyle(link);
      return {
        boxShadow: styles.boxShadow,
        outlineStyle: styles.outlineStyle,
      };
    }),
  ).toEqual({ boxShadow: "none", outlineStyle: "solid" });
  await heroAction.evaluate((link) => (link as HTMLElement).blur());

  await expect(page.locator(".hero")).toHaveScreenshot(
    "overview-hero-links.png",
    {
      animations: "disabled",
      caret: "hide",
      maxDiffPixelRatio: 0.025,
      threshold: 0.25,
    },
  );
  await expect(goalOverview).toHaveScreenshot("overview-goal-overview.png", {
    animations: "disabled",
    caret: "hide",
    maxDiffPixelRatio: 0.025,
    threshold: 0.25,
  });
  await expect(goalOverview).not.toContainText("Protected runway");
  await expect(goalOverview).not.toContainText("FI-eligible liquid");
  await expect(portfolioBase).toContainText("Current base");
  await expect(portfolioBase).toContainText("FI-eligible liquid");
  await expect(portfolioBase).toContainText("Protected runway");
  await expect(portfolioBase).toContainText(
    "$41k/month after a $103k cash floor",
  );
  // The snapshot and its separately loaded history both affect the chart's
  // document position. Wait for both before measuring the screenshot crop.
  await expect(
    page.getByRole("region", { name: "Portfolio snapshot" }),
  ).toContainText("Portfolio value");
  await expect(page.locator(".wealth-history__note")).toBeVisible();
  const [chartBox, portfolioBaseBox] = await Promise.all([
    portfolioOutlook.locator(".liquidity-chart").boundingBox(),
    portfolioBase.boundingBox(),
  ]);
  expect(chartBox).not.toBeNull();
  expect(portfolioBaseBox).not.toBeNull();
  expect(portfolioBaseBox!.y).toBeGreaterThan(chartBox!.y + chartBox!.height);
  if ((page.viewportSize()?.width ?? 0) > 620) {
    const portfolioMetrics = portfolioBase.locator(
      ".portfolio-outlook__metrics",
    );
    const portfolioMetricItems = portfolioMetrics.locator(
      ".portfolio-outlook__metric",
    );
    const [
      portfolioMetricsBox,
      firstPortfolioMetricBox,
      secondPortfolioMetricBox,
    ] = await Promise.all([
      portfolioMetrics.boundingBox(),
      portfolioMetricItems.nth(0).boundingBox(),
      portfolioMetricItems.nth(1).boundingBox(),
    ]);
    expect(portfolioMetricsBox).not.toBeNull();
    expect(firstPortfolioMetricBox).not.toBeNull();
    expect(secondPortfolioMetricBox).not.toBeNull();
    expect(
      Math.abs(portfolioMetricsBox!.width - portfolioBaseBox!.width),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(
        firstPortfolioMetricBox!.width - secondPortfolioMetricBox!.width,
      ),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(
        secondPortfolioMetricBox!.x -
          firstPortfolioMetricBox!.x -
          portfolioMetricsBox!.width / 2,
      ),
    ).toBeLessThanOrEqual(1);
  }
  // Measure the whole element in document coordinates. Locator screenshots
  // scroll again and round both edges independently, which can add a row on
  // fractional device scales. Keep the origin and size in one CSS pixel grid.
  await portfolioBase.scrollIntoViewIfNeeded();
  await expectStableCapture(portfolioBase);
  const captureStyle = await portfolioBase.evaluateHandle((base) => {
    const top = base.getBoundingClientRect().top + window.scrollY;
    const style = document.createElement("style");
    style.textContent = `.portfolio-outlook__base { transform: translateY(${Math.ceil(top) - top}px); }`;
    document.head.appendChild(style);
    return style;
  });
  try {
    const measureCrop = () =>
      portfolioBase.evaluate((base) => {
        const rect = base.getBoundingClientRect();
        return {
          x: Math.round(rect.left + window.scrollX),
          y: Math.round(rect.top + window.scrollY),
          width: Math.ceil(rect.width),
          height: Math.ceil(rect.height),
        };
      });
    await expectStableCapture(portfolioBase);
    const clip = await measureCrop();
    await expect(page).toHaveScreenshot("overview-portfolio-base.png", {
      fullPage: true,
      clip,
      animations: "disabled",
      caret: "hide",
      maxDiffPixelRatio: 0.025,
      threshold: 0.25,
    });
    expect(await measureCrop()).toEqual(clip);
  } finally {
    await captureStyle.evaluate((element) => {
      element.parentNode?.removeChild(element);
    });
  }

  await page.evaluate(() => window.scrollTo(0, 0));
  await goalDots.first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(goalDots.nth(1)).toHaveAttribute("aria-current", "true");
  if (testInfo.project.name === "chromium") {
    await expect(goalOverview).toHaveAttribute(
      "data-goal-id",
      alphaFixture.goals[1]!.id,
    );
    await expectNoHorizontalOverflow(page);
    return;
  }
  await goalDots.first().click();
  await expect(goalDots.first()).toHaveAttribute("aria-current", "true");

  const viewport = goalHero.locator("[data-slot='carousel-content']");
  await expect
    .poll(async () => {
      const [firstSlideBox, currentViewportBox] = await Promise.all([
        goalSlides.first().locator(".hero__slide").boundingBox(),
        viewport.boundingBox(),
      ]);
      if (firstSlideBox === null || currentViewportBox === null) return null;
      return Math.abs(Math.round(firstSlideBox.x - currentViewportBox.x));
    })
    .toBe(0);
  const viewportBox = await viewport.boundingBox();
  expect(viewportBox).not.toBeNull();
  await page.mouse.move(
    viewportBox!.x + viewportBox!.width * 0.9,
    viewportBox!.y + viewportBox!.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    viewportBox!.x - viewportBox!.width * 0.2,
    viewportBox!.y + viewportBox!.height / 2,
    { steps: 20 },
  );
  await page.mouse.up();
  await expect(goalDots.nth(1)).toHaveAttribute("aria-current", "true");
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
  await expect
    .poll(async () => {
      const [secondSlideBox, currentViewportBox] = await Promise.all([
        goalSlides.nth(1).locator(".hero__slide").boundingBox(),
        viewport.boundingBox(),
      ]);
      if (secondSlideBox === null || currentViewportBox === null) return null;
      return Math.abs(Math.round(secondSlideBox.x - currentViewportBox.x));
    })
    .toBe(0);
  await expect(
    goalSlides.first().locator("[data-slot='text-link']"),
  ).toHaveAttribute("tabindex", "-1");
  await expect(
    goalSlides.nth(1).locator("[data-slot='text-link']"),
  ).toHaveAttribute("tabindex", "0");

  const selectedGoal = alphaFixture.goals[1];
  const selectedVersion = selectedGoal?.versions[0];
  if (selectedGoal === undefined || selectedVersion === undefined) {
    throw new Error("Expected a second saved goal in the Overview fixture.");
  }
  await expect(goalOverview).toHaveAttribute("data-goal-id", selectedGoal.id);
  await expect(goalStats.first().locator("strong")).toHaveText(
    selectedVersion.targetValueInteger === null
      ? "Not set"
      : formatExpectedGoalValue(
          selectedVersion.targetValueInteger,
          selectedVersion.targetUnit,
        ),
  );
  await expect(goalStats.nth(1).locator("strong")).toHaveText(
    expectedGoalPosition(selectedVersion),
  );
  await expect(goalSignal.getByRole("heading", { level: 2 })).toHaveText(
    selectedVersion.name,
  );
  await expect(goalSignal.locator(".probability-ring strong")).toHaveText(
    formatProbability(expectedGoalProgress(selectedVersion)),
  );
  await expect(portfolioBase).toContainText("42 months");

  const dotHeights = await goalDots.evaluateAll((dots) =>
    dots.map((dot) => dot.getBoundingClientRect().height),
  );
  expect(dotHeights.every((height) => height >= 44)).toBe(true);

  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.locator(".hero")).toHaveScreenshot(
    "overview-hero-carousel-swiped.png",
    {
      animations: "disabled",
      caret: "hide",
      maxDiffPixelRatio: 0.025,
      threshold: 0.25,
    },
  );
  await expect(goalOverview).toHaveScreenshot(
    "overview-goal-overview-swiped.png",
    {
      animations: "disabled",
      caret: "hide",
      maxDiffPixelRatio: 0.025,
      threshold: 0.25,
    },
  );

  const textLinks = page.locator('[data-slot="text-link"]');
  expect(
    (await textLinks.allTextContents()).every((label) => !label.includes("→")),
  ).toBe(true);

  const linkStyles = await textLinks.evaluateAll((links) =>
    links.map((link) => {
      const styles = window.getComputedStyle(link);
      const bounds = link.getBoundingClientRect();
      return {
        height: bounds.height,
        textDecorationLine: styles.textDecorationLine,
      };
    }),
  );
  expect(
    linkStyles.every(
      ({ height, textDecorationLine }) =>
        height >= 44 && textDecorationLine === "none",
    ),
  ).toBe(true);
  await expect(goalOverview).not.toContainText("→");
  await expectNoHorizontalOverflow(page);

  const selectedGoalName = latestGoalName(selectedGoal);
  await goalHero.getByRole("button", { name: "Edit this goal" }).click();
  await expect(page).toHaveURL(/\/goals$/u);
  await expect(
    page.getByRole("combobox", { name: "Saved goal" }).locator("strong"),
  ).toHaveText(selectedGoalName);
  visibleGoals = alphaFixture.goals.slice(0, 1);
  await page.goto("/");
  await waitForView(page, ".hero");
  await expect(
    page
      .locator(".hero")
      .getByRole("heading", { name: "Financial independence", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Goal overview" })).toHaveCount(
    0,
  );
  await expect(page.getByRole("group", { name: "Choose a goal" })).toHaveCount(
    0,
  );
  await expect(page.locator(".overview-goals")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  const runway = alphaFixture.goals.find(
    (goal) => goal.templateKey === "cash_runway",
  );
  const saved = runway?.versions[0];
  if (!runway || !saved) throw new Error("Expected a saved runway goal");
  visibleGoals = [
    {
      ...runway,
      isPrimary: true,
      versions: [
        {
          ...saved,
          currentValueInteger: 42,
          targetValueInteger: 36,
          targetDate: "2030-06-30",
        },
      ],
    },
  ];
  await page.goto("/");
  await waitForView(page, ".hero");
  const hero = page.locator(".hero");
  await expect(hero.getByText("6 months above target")).toBeVisible();
  await expect(hero).toContainText("Jun 30, 2030");
  await expect(hero.getByRole("meter")).toHaveAttribute("aria-valuenow", "100");
  await expectNoHorizontalOverflow(page);
});

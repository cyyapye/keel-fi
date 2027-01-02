import { strictEqual as checkName } from "node:assert";
import { clickInView, pressVisible } from "./stateful-view";
import { prove } from "../scripts/test-support/prove";
import { saveReviewImage } from "./stable-capture";
import {
  adjustOverlappingCash,
  reviewUpdatedCash,
} from "./portfolio-baseline-parity";
import { join } from "node:path";
import thumbnails from "./ui-catalogue/journey-thumbnails/routes.json" with { type: "json" };
import {
  clinicReport,
  financingReport,
  harborStatement,
  markReport,
} from "./ui-catalogue/watch-evidence-reports";
import {
  expectBurnPlanFollowUp,
  expectEditedBurnDraftKeepsItsOwnVersion,
} from "./observed-burn-journey";
import { expectSelectedFinancingReport } from "./watch-evidence-parity";
import { taskJourneys } from "./ui-catalogue/task-journey-spec";
import { fileURLToPath } from "node:url";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, catalogueTest as test } from "./api-mocked-test";
import { expectWatchUnreadEmpty } from "./ui-catalogue-controls";

// Only advance the isolated walkthroughs' simulated responses. Keep the
// controls, pending states, callbacks and subsequent assertions in Chromium.
const importStepMs = 650;
const goalSaveMs = 350;
const reportDecisionMs = 350;
const watchDecisionMs = 250;
const cashHistoryMs = 250;
const valuationSaveMs = 600;
const baselineRefreshMs = 350;

// Each scenario picker gets its own pointer check. Use real keyboard input
// for subsequent examples, retaining the state assertions after each choice.
function examplePicker(page: Page, trigger: Locator) {
  let first = true;
  return async (name: string) => {
    const option = page.getByRole("option", { name, exact: true });
    if (first) {
      await trigger.click();
      await option.click();
      first = false;
    } else {
      await pressVisible(trigger);
      await pressVisible(option);
    }
    await expect(trigger).toHaveText(name);
  };
}

test("financial summaries keep their primary amount and supporting facts distinct", async ({
  page,
}) => {
  async function hierarchy(
    route: string,
    label: string,
    detail: RegExp,
    scope = "main",
  ) {
    await page.goto("/ui/#journeys/" + route);
    const metric = page
      .locator(scope)
      .locator(".stat")
      .filter({ has: page.getByText(label, { exact: true }) });
    await expect(metric.locator(".stat__detail")).toHaveText(detail);
    return metric.evaluate((node) => {
      const [label, value, detail] = Array.from(node.children);
      const fields = [label!, value!, detail!];
      return {
        sizes: fields.map((field) =>
          parseFloat(getComputedStyle(field).fontSize),
        ),
        weight: getComputedStyle(value!).fontWeight,
        lineHeights: fields.map((field) => getComputedStyle(field).lineHeight),
        gaps: fields
          .slice(1)
          .map(
            (field, i) =>
              field.getBoundingClientRect().top -
              fields[i]!.getBoundingClientRect().bottom,
          ),
      };
    });
  }
  const payment = await hierarchy(
    "obligations-proposal",
    "Next payment",
    /Due Dec 1, 2026/,
  );
  const mark = await hierarchy(
    "closing-price-grove",
    "Latest GP mark",
    /May 29, 2026 · Grove SPV/,
  );
  const draft = await hierarchy(
    "observed-burn",
    "Total monthly burn",
    /Household plus business/,
  );
  const impact = await hierarchy(
    "evidence-review/synthetic-news-event",
    "Estimated middle-outcome impact",
    /new snapshot/,
    "#evidence-synthetic-news-event",
  );
  expect(impact).toEqual(payment);
  expect(draft).toEqual(payment);
  expect(mark).toEqual(payment);
  expect(payment.sizes[0]).toBe(12);
  expect(payment.sizes[1]).toBeGreaterThanOrEqual(20);
  const strictEqual: (actual: unknown, expected: unknown) => void = (
    await import("node:assert")
  ).strictEqual;
  prove(
    test.info(),
    "Payment detail loses its supporting type size",
    "Only the browser resolves catalogue CSS",
    payment.sizes[2]!,
    10,
    (value) => {
      strictEqual(value, 13);
    },
  );
  expect(Number(payment.weight)).toBeGreaterThanOrEqual(700);
  expect(payment.gaps).toEqual([8, 8]);
});

if (process.env.KEEL_CAPTURE_DESIGN_VARIANTS === "1") {
  test(
    "captures blinded design-review variants and semantic holdouts",
    captureDesignVariants,
  );
}

async function captureDesignVariants(
  { page }: { page: Page },
  testInfo: TestInfo,
) {
  await page.goto("/ui/#forms");
  const actions = page.locator(".catalogue-example").filter({
    has: page.getByRole("heading", { name: "Buttons & links", exact: true }),
  });
  const disabled = actions.getByRole("button", {
    name: "Disabled",
    exact: true,
  });
  await expect(disabled).toBeDisabled();
  await expect(disabled).toHaveCSS("opacity", "0.4");
  await actions.screenshot({
    path: testInfo.outputPath("controls-reference.png"),
    ...screenshotOptions,
  });
  const mutation = await page.addStyleTag({
    content: ".button:disabled { opacity: 1 !important; }",
  });
  await expect(disabled).toBeDisabled();
  await expect(disabled).toHaveCSS("opacity", "1");
  await actions.screenshot({
    path: testInfo.outputPath("controls-variant.png"),
    ...screenshotOptions,
  });
  await mutation.evaluate((element) => {
    element.parentNode?.removeChild(element);
  });

  await page.goto("/ui/#display");
  const facts = page.locator(".catalogue-example").filter({
    has: page.getByRole("heading", {
      name: "Facts when labels add meaning",
      exact: true,
    }),
  });
  await facts.locator("dd").evaluateAll((values) => {
    for (const value of values) value.textContent = "Demo Cedar LLC";
  });
  await facts.locator(".catalogue-note").evaluate((element) => {
    element.textContent =
      "The accepted version confirms the existing legal name.";
  });
  await expect(facts.getByText("Demo Cedar LLC", { exact: true })).toHaveCount(
    2,
  );
  await facts.screenshot({
    path: testInfo.outputPath("equal-values-holdout.png"),
    ...screenshotOptions,
  });

  const reading = page.locator(".catalogue-example").filter({
    has: page.getByRole("heading", { name: "Reading view", exact: true }),
  });
  await reading.locator(".catalogue-reading-view").evaluate((element) => {
    element.innerHTML =
      '<h3>Demo Cedar investment</h3><p class="text-role text-role--primary">$24,000</p><p class="text-role text-role--body">Proxy estimate · before carry</p><p class="text-role text-role--supporting">Based on another vehicle’s reported share price, using this holding’s reviewed shares.</p>';
  });
  await reading.screenshot({
    path: testInfo.outputPath("estimate-holdout.png"),
    ...screenshotOptions,
  });
}
const screenshotOptions = {
  animations: "disabled" as const,
  caret: "hide" as const,
  stylePath: fileURLToPath(
    new URL("./ui-catalogue/component-screenshot.css", import.meta.url),
  ),
};

// Ancillary reference links above a component shift its fractional crop origin.
// Their visible navigation remains covered by the separate Journey round trips.
async function isolateComponentReference(page: Page) {
  await page.addStyleTag({
    content:
      ".catalogue-example > .catalogue-journey-usage { display: none !important; }",
  });
}

test(
  "foundations distinguish selection from keyboard focus",
  { tag: "@desktop-only" },
  async ({ page }) => {
    await page.goto("/ui/#foundations");
    const tabs = page.getByRole("tablist", { name: "Foundation tabs" });
    const profile = tabs.getByRole("tab", { name: "Profile", exact: true });
    const history = tabs.getByRole("tab", { name: "History", exact: true });
    await profile.focus();
    await profile.press("ArrowRight");
    await expect(history).toBeFocused();
    await expect(history).toHaveAttribute("aria-selected", "false");
    await expect(profile).toHaveAttribute("aria-selected", "true");
    await expect(
      page.getByRole("button", { name: /New components/, includeHidden: true }),
    ).toHaveCount(0);
    await expect(history).toHaveCSS("outline-style", "solid");
    await expect(history).toHaveCSS("box-shadow", "none");
    await expect(
      tabs.getByRole("tab", { name: "Unavailable", exact: true }),
    ).toBeDisabled();
    const example = page
      .locator(".catalogue-foundations > section")
      .filter({ has: tabs });
    await expect(example).toHaveScreenshot(
      "foundation-tab-states.png",
      screenshotOptions,
    );
    await history.press("Enter");
    await expect(history).toHaveAttribute("aria-selected", "true");
    await expect(
      example.getByRole("tabpanel", { name: "History", exact: true }),
    ).toContainText("Legal name updated");
  },
);

test(
  "choices preserve mixed selection, keyboard semantics and label targets",
  { tag: "@mobile-only" },
  async ({ page }) => {
    await page.goto("/ui/#forms");
    await isolateComponentReference(page);
    const checkbox = page.getByRole("region", {
      name: "Checkbox",
      exact: true,
    });
    const all = checkbox.getByRole("checkbox", {
      name: "All available columns",
      exact: true,
    });
    await expect(all).toHaveAttribute("aria-checked", "mixed");
    await all.press("Space");
    await expect(checkbox.getByRole("status")).toHaveText("3 columns selected");
    await all.press("Space");
    await expect(checkbox.getByRole("alert")).toHaveText(
      "Choose at least one column.",
    );
    await expect(
      checkbox.getByRole("checkbox", { name: "Tax identifier", exact: true }),
    ).toBeDisabled();
    const target = checkbox.locator('[data-slot="checkbox-field"]').first();
    expect(
      await target.evaluate((el) => el.getBoundingClientRect().height),
    ).toBeGreaterThanOrEqual(44);
    const radio = page.getByRole("radio", {
      name: "Formation certificate",
      exact: true,
    });
    await radio.focus();
    await radio.press("ArrowDown");
    await expect(
      page.getByRole("radio", { name: "Subscription agreement", exact: true }),
    ).toBeChecked();
    await checkbox.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await expect(checkbox).toHaveScreenshot(
      "shared-checkbox-validation.png",
      screenshotOptions,
    );
  },
);

test(
  "form failures are borderless, concise and preserve the editable draft",
  { tag: "@mobile-only" },
  async ({ page }) => {
    await page.clock.install();
    await page.goto("/ui/#forms");
    await isolateComponentReference(page);
    const refresh = page.getByRole("region", {
      name: "LoadingStatus & Spinner",
      exact: true,
    });
    await refresh.getByRole("button", { name: "Failed", exact: true }).click();
    await expect(refresh.getByRole("alert")).toHaveText(
      "Sources could not be refreshed.",
    );
    await expect(refresh.getByRole("alert")).toHaveCSS(
      "border-top-width",
      "0px",
    );
    await expect(refresh.locator(".record-item__heading p").first()).toHaveCSS(
      "margin-top",
      "8px",
    );
    await expect(refresh).toHaveScreenshot(
      "shared-soft-failure.png",
      screenshotOptions,
    );
    const form = page.getByRole("region", {
      name: "Field, validation & pending actions",
      exact: true,
    });
    const input = form.getByRole("textbox", {
      name: "Source name",
      exact: true,
    });
    await expect(input).toHaveAccessibleDescription(
      "Use the name printed on the document.",
    );
    await input.fill("Demo revised certificate");
    await form
      .getByRole("button", { name: "Save source name", exact: true })
      .click();
    await page.clock.fastForward(1000);
    await expect(form.getByRole("alert")).toHaveText(
      "The source name could not be saved.",
    );
    await expect(input).toHaveValue("Demo revised certificate");
    await expect(form).toHaveScreenshot(
      "shared-form-failure.png",
      screenshotOptions,
    );
    await form.getByRole("button", { name: "Retry save", exact: true }).click();
    await page.clock.fastForward(1000);
    await expect(form.getByRole("status")).toHaveText(
      "Source name saved in this preview.",
    );
    await expect(
      form.getByRole("button", { name: "Save source name", exact: true }),
    ).toBeDisabled();
    await input.fill("");
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(input).toHaveAccessibleDescription(
      "Use the name printed on the document. Enter a source name.",
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
    await refresh.getByRole("button", { name: "Loading", exact: true }).click();
    await expect(refresh.getByRole("status")).toHaveText("Refreshing sources…");
    await expect(refresh.locator('[data-slot="spinner"]')).toHaveCSS(
      "animation-name",
      "none",
    );
  },
);

test(
  "manual collections retain rows on failure and expose a terminal state",
  { tag: "@desktop-only" },
  async ({ page }) => {
    await page.clock.install();
    await page.goto("/ui/#collection-loading");
    const collection = page.getByRole("region", {
      name: "CollectionFooter",
      exact: true,
    });
    await collection
      .getByRole("button", { name: "Load more records", exact: true })
      .click();
    await page.clock.fastForward(1000);
    await expect(collection.getByRole("alert")).toHaveText(
      "More records could not be loaded.",
    );
    await expect(collection.getByRole("listitem")).toHaveCount(3);
    await collection
      .getByRole("button", { name: "Try loading again", exact: true })
      .press("Enter");
    await page.clock.fastForward(1000);
    await expect(collection.getByRole("listitem")).toHaveCount(5);
    await expect(collection.locator('[data-record-index="3"]')).toBeFocused();
    await collection
      .getByRole("checkbox", { name: "Unknown total", exact: true })
      .check();
    await expect(collection.getByRole("status")).toHaveText(
      "Showing 5 records",
    );
    await collection
      .getByRole("button", { name: "Load more records", exact: true })
      .click();
    await page.clock.fastForward(1000);
    await expect(collection.getByRole("status")).toHaveText(
      "All 7 records shown",
    );
    await expect(
      collection.getByRole("button", {
        name: "Load more records",
        exact: true,
      }),
    ).toHaveCount(0);
  },
);

test(
  "automatic collections stop after failure and keep automatic appends from stealing focus",
  { tag: "@mobile-only" },
  async ({ page }) => {
    await page.clock.install();
    await page.goto("/ui/#collection-loading");
    const collection = page.getByRole("region", {
      name: "Automatically loaded records",
      exact: true,
    });
    const loading = collection.getByRole("button", {
      name: "Loading…",
      exact: true,
    });
    // IntersectionObserver starts this timer after the scroll.
    // A busy worker may already have rendered the result by the next frame.
    async function loadNextPage(result: Locator) {
      await collection
        .locator('[data-slot="collection-footer"]')
        .scrollIntoViewIfNeeded();
      await loading.or(result).first().waitFor({ timeout: 5_000 });
      await page.clock.runFor(700);
    }
    await loadNextPage(collection.getByRole("alert"));
    await expect(collection.getByRole("alert")).toHaveText(
      "More records could not be loaded.",
    );
    await page.clock.runFor(2000);
    await expect(collection.getByRole("listitem")).toHaveCount(5);
    await expect(
      collection.getByRole("button", {
        name: "Try loading again",
        exact: true,
      }),
    ).toBeEnabled();
    await collection
      .getByRole("button", { name: "Try loading again", exact: true })
      .press("Enter");
    await expect(loading).toBeDisabled();
    await page.clock.runFor(700);
    await expect(collection.getByRole("listitem")).toHaveCount(10);
    await expect(collection.locator('[data-record-index="5"]')).toBeFocused();
    await loadNextPage(collection.getByText("All 15 records shown"));
    await expect(collection.getByRole("status")).toHaveText(
      "All 15 records shown",
    );
    await expect(collection.locator('[data-record-index="5"]')).toBeFocused();
    expect(
      await collection.evaluate((el) => el.nextElementSibling === null),
    ).toBe(true);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    ).toBe(true);
  },
);

test(
  "chart points expose values by pointer and keyboard",
  { tag: "@desktop-only" },
  async ({ page }) => {
    await page.goto("/ui/#display");
    await isolateComponentReference(page);
    const chart = page.getByLabel(
      "Synthetic reviewed document counts: July 3, August 5, September 8, October 10.",
    );
    const dots = chart.locator(".recharts-area-dot");
    await expect(dots).toHaveCount(4);
    await dots.nth(1).hover();
    const tooltip = chart.locator(".keel-chart-tooltip");
    await expect(tooltip).toContainText("Aug");
    await expect(tooltip).toContainText("Documents reviewed");
    await expect(tooltip).toContainText("5");
    await expect(chart).toHaveScreenshot(
      "shared-chart-point-tooltip.png",
      screenshotOptions,
    );
    await page.mouse.move(0, 0);
    const surface = chart.getByRole("application");
    await surface.focus();
    await surface.press("ArrowRight");
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText("Documents reviewed");
  },
);

test("Journeys compares portfolio returns and inspects net worth without live reads", async ({
  page,
  isMobile,
}, testInfo) => {
  await page.goto("/ui/#journeys");
  await page.getByRole("searchbox", { name: "Search journeys" }).fill("TVPI");
  await page.getByRole("link", { name: "Review performance" }).click();
  const snapshot = page.getByRole("region", { name: "Portfolio snapshot" });
  await expect(snapshot).toContainText("Cost basis $248k");
  await expect(snapshot).toContainText("+44.0%");
  await expect(snapshot).toContainText("Estimated · 3 of 3");
  await expect(snapshot).toContainText("1.50×");
  const { strict: assert } = await import("node:assert");
  prove(
    testInfo,
    "The walkthrough keeps the old paid-in denominator",
    "The synthetic journey must use both private holdings when computing DPI",
    await snapshot.innerText(),
    "0.10×",
    (s) => assert.match(s, /0\.08×/u),
  );
  await snapshot
    .getByRole("button", { name: "Performance basis" })
    .press("Enter");
  await expect(snapshot).toContainText("+49.6% · 2 of 3 holdings");
  await expect(snapshot).toContainText("1 at cost for missing valuations");
  await expect(snapshot).toContainText(
    "TVPI and DPI both use reported funding",
  );

  await page
    .getByRole("navigation", { name: "Journey steps" })
    .getByRole("link", { name: "Explore net worth" })
    .click();
  const chart = page.getByRole("region", { name: "Portfolio history" });
  const readout = chart.getByRole("status");
  await expect(readout).toContainText("+$155,180.55");
  await chart.getByRole("button", { name: "1W" }).click();
  await expect(readout).toContainText("−$6,319.45");
  await chart.getByRole("button", { name: "1D" }).click();
  await expect(readout).toContainText("+$6,680.55 (+1.36%)");
  const graph = chart.getByRole("application");
  if (isMobile) await graph.tap();
  else await graph.hover();
  await expect(chart.locator("time")).toBeVisible();
  await expect(readout).toHaveText("$494,100.00 +$3,100.00 (+0.63%)", {
    useInnerText: true,
  });
  if (isMobile) await readout.tap();
  else await readout.hover();
  await expect(chart.locator("time")).toBeHidden();
  await expect(readout).toHaveText("$497,680.55 +$6,680.55 (+1.36%)", {
    useInnerText: true,
  });
});

test("Journeys preserves company scope, lot uncertainty and component round trips", async ({
  page,
}) => {
  await page.goto("/ui/#journeys/portfolio");
  const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(
    breadcrumb.getByRole("link", { name: "Journeys" }),
  ).toHaveAttribute("href", "#journeys");
  await expect(breadcrumb.locator('[aria-current="page"]')).toHaveText(
    /What do I own in this company/,
  );
  const shipped = page.getByRole("link", {
    name: /Shipped.*Open Overview in Keel/,
  });
  await shipped.hover();
  await expect(shipped).toHaveCSS("text-decoration-line", "none");
  await expect(shipped).toHaveCSS("opacity", "1");
  // Only the destination and new browsing context are under test. Keep the
  // opened document from booting a second application against the mock lane.
  const overviewUrl = new URL("/", page.url()).href;
  await page.context().route(
    overviewUrl,
    (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<title>Overview</title>",
      }),
    { times: 1 },
  );
  const [overview] = await Promise.all([
    page.waitForEvent("popup"),
    shipped.click(),
  ]);
  await expect(overview).toHaveURL(overviewUrl);
  await overview.close();
  await expect(
    page
      .getByRole("region", { name: "Components used" })
      .getByRole("link", { name: "ChartContainer", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("link", { name: /View Northstar Robotics holdings detail/u })
    .click();
  await page
    .getByRole("link", {
      name: "View NSTR holding details in Brokerage A",
      exact: true,
    })
    .click();
  const position = page.getByRole("region", {
    name: "Northstar Robotics",
    exact: true,
  });
  const summary = position.getByRole("region", { name: "Position summary" });
  await expect(summary).toContainText("$20,000.00");
  await expect(summary).toContainText("$15,000.00");
  await expect(summary).toContainText("100 shares");
  await expect(summary.locator("time")).toHaveAttribute(
    "datetime",
    "2026-11-14",
  );
  await position.getByRole("button", { name: "Sources & history" }).click();
  await expect(
    position.getByText("Synthetic brokerage observation", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Back to holdings" }),
  ).toHaveAttribute("href", "#journeys/company");
  const history = position.getByRole("region", {
    name: "Investment activity and tax lots",
  });
  const activity = history.getByRole("tab", { name: "Activity", exact: true });
  await expect(history).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await expect(activity).toHaveAttribute("aria-selected", "true");
  await activity.click();
  await expect(page).toHaveURL(/#journeys\/activity$/);
  await history
    .getByRole("button", { name: "Account activity", exact: true })
    .click();
  await expect(
    history.getByRole("listitem", { name: "Fee", exact: true }),
  ).toBeVisible();
  await expect(
    history.getByRole("tab", { name: "Tax lots", exact: true }),
  ).toHaveCount(0);
  await history
    .getByRole("button", { name: "Holding activity", exact: true })
    .click();
  await expect(
    history.getByRole("listitem", { name: "Fee", exact: true }),
  ).toHaveCount(0);
  await history.getByRole("tab", { name: "Tax lots", exact: true }).click();
  await expect(page).toHaveURL(/#journeys\/lots$/);
  await expect(
    history.getByText("100 of 100 reported shares covered by lots."),
  ).toBeVisible();
  await history.getByRole("combobox", { name: "Sort tax lots" }).click();
  await page
    .getByRole("option", { name: "Oldest acquisition", exact: true })
    .click();
  await expect(history.getByRole("listitem").first()).toContainText(
    "60 shares",
  );
  await page.getByRole("combobox", { name: "Scenario", exact: true }).click();
  await page
    .getByRole("option", { name: "No reported lots", exact: true })
    .click();
  await expect(
    history.getByText("The broker did not provide tax lots."),
  ).toBeVisible();
  await expect(
    history.getByText(/Aggregate cost basis cannot establish/),
  ).toBeVisible();
  await expect(summary).toContainText("100 shares");
  await page
    .getByRole("link", { name: "Back to holdings", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: /NSTR 2 positions.*\$30K/u }),
  ).toBeVisible();
  await page.getByRole("link", { name: "RecordGroup", exact: true }).click();
  await expect(page).toHaveURL(/#compositions\?component=RecordGroup/);
  await page
    .getByRole("link", { name: "Company exposure", exact: true })
    .first()
    .click();
  await expect(page).toHaveURL(/#journeys\/company/);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("Walkthrough controls precede their capture and keep product actions in place", async ({
  page,
}) => {
  for (const [route, screen, action] of [
    ["evidence-watch", ".watch-news-list", "Reset reports"],
    [
      "holdings-total-valuation",
      '[aria-label="Holdings total journey"]',
      "Fail next save",
    ],
    ["lots", '[aria-label="Synthetic screen preview"]', "Scenario"],
  ] as const) {
    await page.goto("/ui/#journeys/" + route);
    const controls = page.getByRole("group", {
      name: "Walkthrough controls",
      exact: true,
    });
    await expect(controls).toBeVisible();
    const capture = page.locator(screen);
    const position = await capture.evaluate((el) => {
      const controls = document.querySelector(".catalogue-demo-controls")!;
      return {
        before: Boolean(
          controls.compareDocumentPosition(el) &
          Node.DOCUMENT_POSITION_FOLLOWING,
        ),
        outside: !el.contains(controls) && !controls.contains(el),
        above:
          controls.getBoundingClientRect().bottom <=
          el.getBoundingClientRect().top + 1,
      };
    });
    expect(position).toEqual({ before: true, outside: true, above: true });
    await expect(
      controls.getByRole(route === "lots" ? "combobox" : "button", {
        name: action,
        exact: true,
      }),
    ).toBeVisible();
    if (route === "evidence-watch") {
      await expect(
        capture
          .getByRole("article", { name: financingReport.headline })
          .getByRole("button", { name: "Review decision" }),
      ).toBeVisible();
      await expect(
        capture.getByText("Decision needed", { exact: true }),
      ).toHaveCount(0);
    }
  }
  for (const route of ["company", "observed-burn", "source-updates-entities"]) {
    await page.goto("/ui/#journeys/" + route);
    await expect(
      page.getByRole("navigation", { name: "Breadcrumb" }),
    ).toBeVisible();
    await expect(
      page.getByRole("group", { name: "Walkthrough controls" }),
    ).toHaveCount(0);
  }
});

test(
  "Journeys component references resolve to real examples and recover safely",
  { tag: "@mobile-only" },
  async ({ page }) => {
    const { componentPage } = await import("./ui-catalogue/journey-spec");
    await page.goto("/ui/#forms");
    const encoded = await page
      .locator('meta[name="journey-components"]')
      .getAttribute("content");
    if (!encoded) throw new Error("Missing compiled journey components.");
    const components = decodeURIComponent(encoded).split(" ");
    const targets = new Map<string, string[]>();
    for (const name of components) {
      const destination = componentPage(name);
      if (!destination) throw new Error("No live example page for " + name);
      const names = targets.get(destination) ?? [];
      names.push(name);
      targets.set(destination, names);
    }
    for (const [destination, names] of targets) {
      await page.goto(`/ui/#${destination}`);
      await page.locator(".catalogue-example").first().waitFor();
      const live = await page
        .locator(".catalogue-example[data-components]")
        .evaluateAll((cards) =>
          cards.flatMap((card) =>
            (card.getAttribute("data-components") ?? "").split(" "),
          ),
        );
      expect(
        names.filter((name) => !live.includes(name)),
        `Every journey component on ${destination} has a live target`,
      ).toEqual([]);
    }
    await page.goto("/ui/#journeys/gp-choice-review");
    const source = page.getByRole("combobox", { name: "Source", exact: true });
    await expect(source).toBeVisible();
    const references = page.getByRole("region", { name: "Components used" });
    await expect(
      references.getByRole("link", { name: "TextLink", exact: true }),
    ).toHaveCount(1);
    await expect(references.getByRole("link", { name: /^Select/ })).toHaveCount(
      1,
    );
    await references.getByRole("link", { name: "Select", exact: true }).click();
    await expect(page).toHaveURL(/#interactions\?component=Select$/);
    const card = page
      .locator('.catalogue-example[data-components~="Select"]')
      .first();
    await expect(card).toBeFocused();
    const reverse = card.locator('a[href="#journeys/gp-choice-review"]');
    await expect(reverse.locator("..")).toContainText("Choose a source");
    await reverse.click();
    await expect(source).toBeVisible();
    await page.goto("/ui/#journeys/unknown");
    await expect(
      page.getByRole("heading", { name: "Step not found" }),
    ).toBeVisible();
    await page.getByRole("link", { name: "Return to Journeys" }).click();
    await expect(
      page.getByRole("searchbox", { name: "Search journeys" }),
    ).toBeVisible();
    await page.goto("/ui/#inventory");
    await expect(
      page.getByRole("heading", { name: "Component index", exact: true }),
    ).toBeVisible();
  },
);

// Use Chromium's live focus selector without retrieving the element and
// evaluating a script on every Tab. Preserve the traversal bound, real key
// events and final focused locator check, including after a React remount.
async function tabToControl(page: Page, control: Locator, limit: number) {
  await control.waitFor({ state: "attached" });
  const focused = control.and(page.locator(":focus"));
  for (let i = 0; i < limit && !(await focused.count()); i++)
    await page.keyboard.press("Tab");
  await expect(control).toBeFocused();
}

// ExposureView places focus on the requested group in an animation frame.
// Starting Tab traversal earlier lets that arrival steal focus from the link.
async function expectCompanyArrival(page: Page, link: Locator) {
  await expect(
    page.locator(".exposure-group").filter({ has: link }),
  ).toBeFocused();
}

test("Journeys company position uses an accessible chevron", async ({
  page,
}) => {
  await page.goto("/ui/#journeys/company");
  const link = page.getByRole("link", {
    name: "View NSTR holding details in Brokerage A",
    exact: true,
  });
  await expect(link).toBeVisible();
  await expect(link).toHaveText("");
  await expect(link.locator('svg[aria-hidden="true"]')).toBeVisible();
  const target = await link.boundingBox();
  expect(target!.width).toBeGreaterThanOrEqual(44);
  expect(target!.height).toBeGreaterThanOrEqual(44);
  await expect(link).toBeVisible();
  await expectCompanyArrival(page, link);
  await tabToControl(page, link, 50);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#journeys\/position/);
  await expect(
    page.getByText("NSTR · Northstar Robotics · Brokerage A", { exact: true }),
  ).toBeVisible();
});

test("Journeys Overview chart opens the matching Holdings group from the keyboard", async ({
  page,
}) => {
  await page.goto("/ui/#journeys/portfolio");
  const link = page.getByRole("link", {
    name: /View Northstar Robotics holdings detail/u,
    exact: true,
  });
  await expect(link).toBeVisible();
  const target = await link.boundingBox();
  expect(target!.width).toBeGreaterThanOrEqual(44);
  expect(target!.height).toBeGreaterThanOrEqual(44);
  await tabToControl(page, link, 50);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#journeys\/company/);
  await expect(
    page.getByRole("button", { name: /NSTR 2 positions.*\$30K/u }),
  ).toBeVisible();

  await page.goBack();
  await page
    .getByRole("link", { name: /View Cedar Systems holdings detail/u })
    .click();
  await expect(
    page.getByRole("button", { name: /CEDR 1 position/u }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(
    page.getByRole("button", { name: /NSTR 2 positions/u }),
  ).toHaveAttribute("aria-expanded", "false");
  await page.goBack();
  await page
    .getByRole("button", { name: "View holdings", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: /NSTR 2 positions/u }),
  ).toHaveAttribute("aria-expanded", "false");
});

test(
  "Journeys drill-in composition is an accessible navigation example",
  { tag: "@desktop-only" },
  async ({ page }) => {
    await page.goto("/ui/#compositions");
    const card = page.getByRole("region", {
      name: "Drill into details",
      exact: true,
    });
    const link = card.getByRole("link", {
      name: "Open Northstar Robotics position details",
      exact: true,
    });
    await expect(link).toBeVisible();
    await expect(link).toHaveText("");
    await tabToControl(page, link, 50);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#journeys\/position/);
    await expect(
      page.getByText("NSTR · Northstar Robotics · Brokerage A", {
        exact: true,
      }),
    ).toBeVisible();
    expect(await page.getByRole("link").allTextContents()).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/→\s*$/)]),
    );
  },
);

test("Journeys company amounts share a value column without a fake action", async ({
  page,
  isMobile,
}) => {
  for (const width of isMobile ? [393] : [1053, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/ui/#journeys/company");
    const rows = page.locator(".holding-position-rows > .record-row");
    const first = rows.nth(0).locator(".record-row__value");
    const second = rows.nth(1).locator(".record-row__value");
    await expect(first).toHaveText("$20K");
    await expect(second).toHaveText("$10K");
    const a = (await first.boundingBox())!;
    const b = (await second.boundingBox())!;
    expect(Math.abs(a.x + a.width - b.x - b.width)).toBeLessThanOrEqual(1);
    await expect(rows.nth(1).getByText("Brokerage B")).toBeVisible();
    await expect(rows.nth(1).locator("a,button,[tabindex]")).toHaveCount(0);
    await expect(
      rows.nth(0).getByRole("link", {
        name: "View NSTR holding details in Brokerage A",
        exact: true,
      }),
    ).toBeVisible();
  }
});

test("Journeys navigation and reverse links remain legible at narrow widths", async ({
  page,
  isMobile,
}) => {
  for (const width of isMobile ? [390, 320] : [1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/ui/#journeys/company");
    const nav = page.getByRole("navigation", { name: "Journey steps" });
    await expect(nav.locator('[aria-current="step"]')).toHaveCount(1);
    await expect(nav.locator('[aria-current="step"]')).toContainText(
      "Company exposure",
    );
    for (const link of await nav.getByRole("link").all())
      await expect(link).toBeVisible();
    for (const route of ["interactions", "forms", "compositions"]) {
      await page.goto(`/ui/#${route}`);
      const groups = page.locator(".catalogue-journey-usage");
      await groups
        .getByRole("button", { name: /Used in Journeys/ })
        .evaluateAll((buttons) =>
          buttons.forEach((button) => (button as HTMLButtonElement).click()),
        );
      await expect(groups.first().getByRole("link").first()).toBeVisible();
      const fits = await groups.evaluateAll((items) =>
        items.every((group) => {
          const bounds = [...group.querySelectorAll("a")].map((link) =>
            link.getBoundingClientRect(),
          );
          return bounds.every(
            (a, i) =>
              a.height >= 44 &&
              a.left >= 0 &&
              a.right <= innerWidth + 1 &&
              (i === 0 ||
                a.y >= bounds[i - 1]!.bottom - 1 ||
                a.x >= bounds[i - 1]!.right + 4),
          );
        }),
      );
      expect(
        fits,
        `Reachable non-overlapping component links on ${route} at ${width}px`,
      ).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
  }
});

test("catalogue import keeps native choice, validation and failed-save selection", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/ui/#compositions");
  const card = page.getByRole("region", {
    name: "Import table & file selection",
    exact: true,
  });
  const cases = card.getByRole("button", { name: "Try other cases" });
  await expect(cases).toBeVisible();
  const strictEqual: (actual: unknown, expected: unknown) => void = (
    await import("node:assert")
  ).strictEqual;
  prove(
    test.info(),
    "The import example has an undersized disclosure target",
    "Rendered geometry includes the actual catalogue styles",
    (await cases.boundingBox())!.height >= 44,
    false,
    (reachable) => {
      strictEqual(reachable, true);
    },
  );
  await cases.click();
  await card
    .getByRole("button", { name: "Known failure", exact: true })
    .click();
  const input = card.locator('input[type="file"]');
  const chooser = page.waitForEvent("filechooser");
  await tabToControl(page, input, 180);
  await page.keyboard.press("Enter");
  await (
    await chooser
  ).setFiles({
    name: "wrong.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("demo"),
  });
  await expect(
    card.getByText("Choose a CSV file no larger than 1 MB."),
  ).toBeVisible();
  await expect(input).toHaveAttribute("aria-invalid", "true");
  const name =
    "a-very-long-synthetic-brokerage-export-name-that-needs-to-wrap-on-mobile.csv";
  await input.setInputFiles({
    name,
    mimeType: "text/csv",
    buffer: Buffer.from("synthetic"),
  });
  await expect(card.getByRole("status")).toContainText(name);
  await card.getByRole("button", { name: "Preview file", exact: true }).click();
  await page.clock.runFor(importStepMs);
  const selection = card.getByRole("checkbox", {
    name: "Include Northstar SPV I, LLC",
  });
  await expect(selection).toBeChecked();
  await card
    .getByRole("checkbox", { name: "Include Meridian SPV I, LLC", exact: true })
    .uncheck();
  await card
    .getByRole("button", { name: "Apply 1 update", exact: true })
    .click();
  await page.clock.runFor(importStepMs);
  await expect(
    card.getByText("Updates were not saved. Selections kept."),
  ).toBeVisible();
  await expect(selection).toBeChecked();
  await expect(card.getByRole("status")).toContainText(name);
  await expect(
    card.getByRole("checkbox", {
      name: "Include Meridian SPV I, LLC",
      exact: true,
    }),
  ).not.toBeChecked();
  await card
    .getByRole("button", { name: "Retry 1 update", exact: true })
    .click();
  await page.clock.runFor(importStepMs);
  await expect(
    card.getByText("Applied in preview", { exact: true }),
  ).toHaveCount(1);
  await expect(card.getByText("Left unchanged", { exact: true })).toHaveCount(
    1,
  );
  await input.setInputFiles({
    name: "large.csv",
    mimeType: "text/csv",
    buffer: Buffer.alloc(1000001),
  });
  await expect(
    card.getByText("Choose a CSV file no larger than 1 MB."),
  ).toBeVisible();
  await card
    .getByRole("button", { name: "Use sample CSV", exact: true })
    .click();
  await expect(card.getByRole("status")).toContainText(
    "keel-demo-entities.csv",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test(
  "catalogue record detail chevrons retain button behavior and return meaning",
  { tag: "@mobile-only" },
  async ({ page }) => {
    await page.goto("/ui/#compositions");
    const card = page.getByRole("region", {
      name: "Alternating record rows",
      exact: true,
    });
    const button = card.getByRole("button", {
      name: "Details for Fidelity brokerage",
      exact: true,
    });
    await expect(button).toHaveText("");
    await expect(button.locator("svg")).toBeVisible();
    await expect(
      card.getByText("Percentages show total return.", { exact: false }),
    ).toBeVisible();
    const row = card
      .getByRole("listitem")
      .filter({ hasText: "Fidelity brokerage" });
    await expect(row.locator(".candidate-basis-return")).toContainText(
      "Basis $3.6K",
    );
    await expect(
      row.locator(".candidate-basis-return .visually-hidden"),
    ).toHaveText("+33% total return");
    await expect(
      row.locator('.candidate-basis-return [aria-hidden="true"]'),
    ).toHaveText("· +33%");
    await tabToControl(page, button, 100);
    await page.keyboard.press("Enter");
    await expect(card.getByRole("status")).toHaveText(
      "Fidelity brokerage selected",
    );
    await expect(button).toBeFocused();
    await card
      .getByRole("button", { name: "Unavailable", exact: true })
      .click();
    await expect(card.locator(".candidate-basis-return")).toHaveCount(2);
    expect(
      await card.locator(".candidate-basis-return").allTextContents(),
    ).toEqual(["Basis $20K", "Basis $15K"]);
  },
);

test("catalogue history exposes source inline with its outer change", async ({
  page,
}) => {
  await page.goto("/ui/#compositions");
  const card = page.getByRole("region", {
    name: "History, changes & source citations",
    exact: true,
  });
  const trigger = card.getByRole("button", { name: /Legal name corrected/ });
  await expect(
    card.getByText("Demo formation certificate · page 1", { exact: false }),
  ).not.toBeVisible();
  await tabToControl(page, trigger, 160);
  await page.keyboard.press("Enter");
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(card.getByText("Previous", { exact: true })).toBeVisible();
  await expect(card.getByText("Accepted", { exact: true })).toBeVisible();
  await expect(card.locator("blockquote")).toContainText(
    "Northstar SPV I, LLC",
  );
  await expect(
    card.getByText("Demo formation certificate · page 1", { exact: false }),
  ).toBeVisible();
  await expect(
    card.getByRole("button", { name: /Source excerpt/ }),
  ).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await card
    .getByRole("button", { name: "Source unavailable", exact: true })
    .click();
  await expect(
    card.getByText(
      "The source excerpt is unavailable. The recorded change is retained.",
    ),
  ).toBeVisible();
  await expect(card.getByText("Accepted", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("catalogue exposure aggregate stays visible collapsed without averaging returns", async ({
  page,
}) => {
  await page.goto("/ui/#compositions");
  const card = page.getByRole("region", {
    name: "Alternating record rows",
    exact: true,
  });
  const parent = card.locator(".catalogue-record-summary");
  await expect(parent).toContainText("Basis $7.6K");
  await expect(
    parent.locator('.candidate-parent-return [aria-hidden="true"]'),
  ).toHaveText("+32%");
  await parent.click();
  await expect(parent).toHaveAttribute("aria-expanded", "false");
  await expect(parent.getByText("Basis $7.6K", { exact: false })).toBeVisible();
  await expect(
    card.getByText("Fidelity brokerage", { exact: true }),
  ).not.toBeVisible();
  await page.keyboard.press("Enter");
  await expect(parent).toHaveAttribute("aria-expanded", "true");
  await card.getByRole("button", { name: "Single", exact: true }).click();
  await expect(parent).toContainText("Basis $3.6K");
  await expect(
    parent.locator('.candidate-parent-return [aria-hidden="true"]'),
  ).toHaveText("+33%");
  await card.getByRole("button", { name: "Unavailable", exact: true }).click();
  await expect(parent).toContainText("Known value");
  await expect(parent).toContainText("Total basis $35K. Return unavailable.");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("catalogue missing-value summary stays compact and explicit when collapsed", async ({
  page,
}) => {
  await page.goto("/ui/#compositions");
  const card = page.getByRole("region", {
    name: "Alternating record rows",
    exact: true,
  });
  await card.getByRole("button", { name: "Unavailable", exact: true }).click();
  const parent = card.locator(".catalogue-record-summary");
  await expect(
    parent.locator('.candidate-parent-return [aria-hidden="true"]'),
  ).toHaveText("1 value missing · Basis $35K");
  await expect(parent).toContainText("Known value");
  await expect(parent).toContainText("Return unavailable.");
  await parent.click();
  await expect(parent).toHaveAttribute("aria-expanded", "false");
  await expect(parent.locator(".candidate-parent-return")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(parent).toHaveAttribute("aria-expanded", "true");
  await expect(card.getByText("Unavailable", { exact: true })).toHaveCount(2);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("catalogue inline details, source hierarchy and table alignment preserve behavior", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/ui/#compositions");
  const records = page.getByRole("region", {
    name: "Record rows",
    exact: true,
  });
  const detail = records.getByRole("button", {
    name: "Details for Northstar SPV I, LLC",
    exact: true,
  });
  await expect(detail).toHaveText("");
  await expect(detail).toHaveAttribute("aria-expanded", "false");
  await detail.click();
  await expect(detail).toHaveAttribute("aria-expanded", "true");
  await expect(records.getByText("Formed May 14, 2024")).toBeVisible();
  const ein = records.locator(".catalogue-fact-values p").last();
  await expect(ein).toHaveText("EIN ending ••-•••4821");
  await expect(ein.locator('[aria-hidden="true"]')).toHaveText("••-•••");
  await expect(ein.locator(".visually-hidden")).toHaveText("EIN ending ");
  await expect(ein.getByRole("button")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(detail).toHaveAttribute("aria-expanded", "false");
  await expect(detail).toBeFocused();
  const history = page.getByRole("region", {
    name: "History, changes & source citations",
    exact: true,
  });
  await history.getByRole("button", { name: /Legal name corrected/ }).click();
  await expect(
    history.getByRole("heading", { name: "Source", exact: true }),
  ).toBeVisible();
  await history
    .getByRole("button", { name: "Source unavailable", exact: true })
    .click();
  await expect(
    history.getByRole("heading", { name: "Source", exact: true }),
  ).toBeVisible();
  await expect(
    history.getByText(
      "The source excerpt is unavailable. The recorded change is retained.",
    ),
  ).toBeVisible();
  const card = page.getByRole("region", {
    name: "Import table & file selection",
    exact: true,
  });
  await clickInView(
    card.getByRole("button", { name: "Use sample CSV", exact: true }),
  );
  await card.getByRole("button", { name: "Preview file", exact: true }).click();
  await page.clock.runFor(importStepMs);
  await expect(card.locator('td[data-label="Jurisdiction"]').first()).toHaveCSS(
    "vertical-align",
    "middle",
  );
  await card
    .getByRole("checkbox", { name: "Include Meridian SPV I, LLC", exact: true })
    .uncheck();
  await card
    .getByRole("checkbox", {
      name: "Include Northstar SPV I, LLC",
      exact: true,
    })
    .check();
  await card
    .getByRole("button", { name: "Apply 1 update", exact: true })
    .click();
  await page.clock.runFor(importStepMs);
  await expect(
    card.getByText("Applied in preview", { exact: true }),
  ).toBeVisible();
  await expect(card.locator('td[data-label="Decision"]').first()).toHaveCSS(
    "vertical-align",
    "middle",
  );
});

test("catalogue manual import defaults eligible only and resolves unknown attempts before reset", async ({
  page,
}) => {
  await page.clock.install();
  await page.addInitScript(() => {
    File.prototype.text = () =>
      Promise.reject(new Error("File contents must not be read"));
    File.prototype.arrayBuffer = () =>
      Promise.reject(new Error("File contents must not be read"));
  });
  await page.goto("/ui/#compositions");
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  const card = page.getByRole("region", {
    name: "Import table & file selection",
    exact: true,
  });
  const sample = card.getByRole("button", {
    name: "Use sample CSV",
    exact: true,
  });
  const preview = card.getByRole("button", {
    name: "Preview file",
    exact: true,
  });
  const reset = card.getByRole("button", { name: "Reset import", exact: true });
  const northstar = card.getByRole("checkbox", {
    name: "Include Northstar SPV I, LLC",
    exact: true,
  });
  const meridian = card.getByRole("checkbox", {
    name: "Include Meridian SPV I, LLC",
    exact: true,
  });
  await sample.click();
  await preview.click();
  await page.clock.runFor(importStepMs);
  await expect(northstar).toBeChecked();
  await expect(meridian).toBeChecked();
  const apply = card.getByRole("button", {
    name: "Apply 2 updates",
    exact: true,
  });
  await expect(apply).toBeFocused();
  await page.keyboard.press("Enter");
  await page.clock.runFor(importStepMs);
  await expect(
    card.getByText("Applied in preview", { exact: true }),
  ).toHaveCount(2);
  await expect(card.getByRole("button", { name: /^Apply / })).toHaveCount(0);
  await expect(reset).toBeFocused();
  await card
    .getByRole("button", { name: "Try other cases", exact: true })
    .click();
  await card.getByRole("button", { name: "Mixed", exact: true }).click();
  await sample.click();
  await preview.click();
  await page.clock.runFor(importStepMs);
  await expect(northstar).toBeChecked();
  await expect(meridian).not.toBeChecked();
  await expect(meridian).toBeDisabled();
  await expect(
    card.getByText("Invalid · unchanged", { exact: true }),
  ).toBeVisible();
  await expect(card.getByText("No change", { exact: true })).toBeVisible();
  await expect(
    card.getByRole("button", { name: "Apply 1 update", exact: true }),
  ).toBeEnabled();
  await card
    .getByRole("button", { name: "Resolve identity", exact: true })
    .click();
  await expect(
    card.getByRole("button", { name: "Use confirmed DEMO-B", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(meridian).toBeChecked();
  await expect(apply).toBeFocused();
  await saveReviewImage(card, {
    path:
      ".keel-local/journeys/import-mixed-" +
      page.viewportSize()!.width +
      ".png",
  });
  await card
    .getByRole("button", { name: "Unknown outcome", exact: true })
    .click();
  await sample.click();
  await preview.click();
  await page.clock.runFor(importStepMs);
  await apply.click();
  await page.clock.runFor(importStepMs);
  const status = card.getByRole("button", {
    name: "Check status",
    exact: true,
  });
  await expect(status).toBeFocused();
  for (const control of [
    sample,
    preview,
    reset,
    card.locator('input[type="file"]'),
    northstar,
    meridian,
    card.getByRole("button", { name: "Ordinary", exact: true }),
  ])
    await expect(control).toBeDisabled();
  await expect(
    card.getByRole("button", { name: /^(Apply|Retry) / }),
  ).toHaveCount(0);
  await saveReviewImage(card, {
    path:
      ".keel-local/journeys/import-unknown-" +
      page.viewportSize()!.width +
      ".png",
  });
  await page.keyboard.press("Enter");
  await expect(
    card.getByText("Applied in preview", { exact: true }),
  ).toHaveCount(2);
  await expect(reset).toBeFocused();
  await expect(reset).toBeEnabled();
  expect(requests).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("Journey step hover stays unadorned and a brokerage trade opens its source", async ({
  page,
}) => {
  await page.goto("/ui/#journeys/portfolio");
  const step = page.locator(".catalogue-journey-navigation a").first();
  const initial = await step.evaluate((e) => ({
    padding: getComputedStyle(e).paddingInlineStart,
    x: e.firstElementChild!.getBoundingClientRect().x,
  }));
  expect(Number.parseFloat(initial.padding)).toBeGreaterThanOrEqual(8);
  await step.hover();
  expect(
    await step.evaluate((e) => e.firstElementChild!.getBoundingClientRect().x),
  ).toBe(initial.x);
  await expect(step).toHaveCSS("padding-inline-start", initial.padding);
  await expect(step).toHaveCSS("text-decoration-line", "none");
  await expect(step).toHaveAttribute("aria-current", "step");
  expect((await step.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await step.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(step).toBeFocused();
  expect(await step.evaluate((e) => getComputedStyle(e).outlineStyle)).not.toBe(
    "none",
  );
  await page.goto("/ui/#journeys/activity");
  const region = page.getByRole("region", {
    name: "Investment activity and tax lots",
  });
  const record = region.getByRole("listitem", {
    name: "Buy 40 shares",
    exact: true,
  });
  await record.getByRole("button").first().click();
  await expect(
    record.getByText("Previously reported", { exact: true }),
  ).toBeVisible();
  await record.getByRole("button", { name: "Source", exact: true }).click();
  await expect(
    record.getByText("synthetic-provider-buy", { exact: true }),
  ).toBeVisible();
  await record
    .getByRole("button", { name: "Trade details", exact: true })
    .click();
  await expect(
    record.getByText("Previously reported", { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("App Access keeps scope, lifetime and failures distinct without authorizing", async ({
  page,
}) => {
  await page.goto("/ui/#journeys/app-access-settings");
  const requests: string[] = [];
  const indexImages = new Set<string>();
  page.on("request", (request) => {
    if (
      request.method() === "GET" &&
      request.resourceType() === "image" &&
      indexImages.has(request.url())
    )
      return;
    requests.push(request.method() + " " + request.url());
  });
  const demo = page.getByRole("region", { name: "App access walkthrough" });
  const choose = examplePicker(
    page,
    page.getByRole("combobox", { name: "Access example", exact: true }),
  );
  const view = () =>
    demo.getByRole("button", { name: "View access", exact: true });
  await expect(
    demo.getByText("Demo analysis app", { exact: true }),
  ).toBeVisible();
  await expect(
    demo.getByText("Until disconnected", { exact: true }),
  ).toBeVisible();
  // Natural traversal must reach the native tab and scope disclosure.
  await tabToControl(page, view(), 30);
  await expect(view()).toBeInViewport();
  expect(
    await view().evaluate((e) => getComputedStyle(e).outlineStyle),
  ).not.toBe("none");
  await page.keyboard.press("Enter");
  await expect(demo.getByText("Read only", { exact: true })).toHaveCount(4);
  await expect(
    demo.getByText("Full portfolio outlook and what-if previews are included."),
  ).toBeVisible();
  await choose("Limited scope");
  await view().click();
  await expect(demo.getByText("No access", { exact: true })).toHaveCount(2);
  await expect(
    demo.getByText(/Selected areas remain accessible/),
  ).toBeVisible();
  for (const [state, text] of [
    ["Loading", "Loading access…"],
    [
      "List unavailable",
      "Access could not be loaded. Existing connections may still have access.",
    ],
    ["Empty list", "No apps connected"],
  ] as const) {
    await choose(state);
    await expect(demo.getByText(text, { exact: true })).toBeVisible();
    await expect(view()).toHaveCount(0);
  }
  for (const state of ["Expired", "Disconnected"]) {
    await choose(state);
    await expect(demo.getByText(/No current access/)).toBeVisible();
    await view().click();
    await expect(
      demo.getByText(
        "Saved permissions below are inactive, not usable access.",
      ),
    ).toBeVisible();
    await expect(
      demo.getByText(
        "Full portfolio outlook and what-if previews are included.",
      ),
    ).toHaveCount(0);
  }
  await choose("Active");
  await demo.getByRole("tab", { name: "API keys", exact: true }).click();
  await expect(
    demo.getByText("Demo planning script", { exact: true }),
  ).toBeVisible();
  await expect(
    demo.getByText("Expires 16 February 2027", { exact: true }),
  ).toBeVisible();
  await view().click();
  await expect(demo.getByText("Manage goals", { exact: true })).toBeVisible();
  await expect(
    demo.getByText(/Financial records cannot be changed/),
  ).toBeVisible();
  await demo
    .getByRole("link", { name: "Access lifetime and key rotation" })
    .click();
  await expect(demo.getByRole("tab", { name: "API keys" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    demo.getByText(
      /Replacing a key keeps its permissions and original access expiry/,
    ),
  ).toBeVisible();
  await demo.getByRole("link", { name: "Back to app access" }).click();
  await demo.getByRole("tab", { name: "Connected apps" }).click();
  await demo
    .getByRole("link", { name: "Inspect a connection request" })
    .click();
  await expect(
    demo.getByText("Incoming request · Not connected"),
  ).toBeVisible();
  await expect(
    demo.getByText("Read only selected · Manage goals requested"),
  ).toBeVisible();
  await expect(demo.getByText("90 days", { exact: true })).toBeVisible();
  const chooseRequest = examplePicker(
    page,
    page.getByRole("combobox", { name: "Request example", exact: true }),
  );
  for (const [state, notice] of [
    ["Invalid request", "This connection request is invalid."],
    ["Request unavailable", "The connection request could not be loaded."],
  ] as const) {
    await chooseRequest(state);
    await expect(
      demo.getByText(notice + " No access has been granted.", { exact: true }),
    ).toBeVisible();
    await expect(demo.getByText("90 days", { exact: true })).toHaveCount(0);
  }
  await demo.getByRole("link", { name: "Back to app access" }).click();
  await expect(
    demo.getByText("Demo analysis app", { exact: true }),
  ).toBeVisible();
  await expect(demo.locator("form, input, textarea, select")).toHaveCount(0);
  await expect(
    demo.getByRole("button", {
      name: /^(Allow access|Disconnect|Create key|Replace key|Copy|Cancel)$/,
    }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  // The walkthrough itself must be offline. Only the index that follows
  // may fetch its registered thumbnails, including delayed lazy loads.
  expect(requests).toEqual([]);
  for (const file of Object.values(thumbnails))
    indexImages.add(new URL("/ui/journey-thumbnails/" + file, page.url()).href);
  await page
    .getByRole("navigation", { name: "Breadcrumb" })
    .getByRole("link", { name: "Journeys", exact: true })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "What can a connected app access?",
      exact: true,
    }),
  ).toBeVisible();
  await page.goto("/ui/#journeys/unknown-task");
  await expect(page.getByText("Step not found", { exact: true })).toBeVisible();
  await page
    .getByRole("link", { name: "Return to Journeys", exact: true })
    .click();
  await expect(
    page.getByRole("searchbox", { name: "Search journeys" }),
  ).toBeVisible();
  const preview = page.locator(".discovery-step img").first();
  await preview.scrollIntoViewIfNeeded();
  await expect(preview).toHaveJSProperty("complete", true);
  expect(
    await preview.evaluate((image: HTMLImageElement) => image.naturalWidth),
  ).toBeGreaterThan(0);
  expect(requests).toEqual([]);
});

test("step strips indicate current location without redundant status copy", async ({
  page,
}) => {
  for (const id of ["company", "planning-goal"]) {
    await page.goto(`/ui/#journeys/${id}`);
    const nav = page.getByRole("navigation", {
      name: "Journey steps",
      exact: true,
    });
    const current = nav.locator('[aria-current="step"]');
    await expect(current).toHaveCount(1);
    await expect(current).toHaveCSS("font-weight", "600");
    await expect(nav.getByText("Current step", { exact: true })).toHaveCount(0);
    await current.hover();
    await expect(current).toHaveCSS("text-decoration-line", "none");
    expect((await current.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(
      parseFloat(
        await current.evaluate((e) => getComputedStyle(e).paddingInlineStart),
      ),
    ).toBeGreaterThanOrEqual(8);
    await current.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(current).toBeFocused();
    expect(
      await current.evaluate((e) => getComputedStyle(e).outlineStyle),
    ).not.toBe("none");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
});

test("Dropdown navigation commits a destination and Back restores the catalogue example", async ({
  page,
}) => {
  await page.goto("/ui/#interactions?component=DropdownNavigation");
  const example = page.locator(
    '.catalogue-example[data-components="DropdownNavigation"]',
  );
  await expect(example).toBeFocused();
  const title = example.getByRole("heading", { name: "Dropdown navigation" });
  await expect
    .poll(() =>
      title.evaluate((el) => {
        const bounds = el.getBoundingClientRect();
        return el.contains(
          document.elementFromPoint(
            bounds.left + 1,
            bounds.top + bounds.height / 2,
          ),
        );
      }),
    )
    .toBe(true);
  const picker = page.getByRole("combobox", { name: "Catalogue section" });
  await expect(picker).toHaveText("Interactions");
  await picker.press("ArrowDown");
  await expect(
    page.getByRole("option", { name: "Interactions", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("option", { name: "Forms & actions", exact: true }),
  ).toBeFocused();
  await expect(page).toHaveURL(/#interactions\?component=DropdownNavigation$/);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#forms$/);
  await expect(
    page.getByRole("heading", { name: "Forms & actions", exact: true }).first(),
  ).toBeVisible();
  await page.goBack();
  await expect(picker).toHaveText("Interactions");
});

test(
  "Collapsible reference keeps source inline and disabled state intact",
  { tag: "@desktop-only" },
  async ({ page }) => {
    await page.goto("/ui/#interactions");
    const card = page.locator("section.catalogue-example").filter({
      has: page.getByRole("heading", { name: "Collapsible", exact: true }),
    });
    const outer = card.getByRole("button", {
      name: "Sources & history",
      exact: true,
    });
    await outer.focus();
    await page.keyboard.press("Enter");
    await expect(
      card.getByRole("heading", { name: "Source", exact: true }),
    ).toBeVisible();
    await expect(
      card.getByText("Demo formation certificate · May 14, 2024", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      card.getByRole("button", { name: "Source details", exact: true }),
    ).toHaveCount(0);
    await page.keyboard.press("Space");
    await expect(outer).toHaveAttribute("aria-expanded", "false");
    await expect(outer).toBeFocused();
    await expect(
      card.getByRole("button", {
        name: "Unavailable while saving",
        exact: true,
      }),
    ).toBeDisabled();
  },
);

test("actionable position row has one native full-row detail target", async ({
  page,
}) => {
  await page.goto("/ui/#compositions");
  const card = page.getByRole("region", {
    name: "Alternating record rows",
    exact: true,
  });
  const row = card.locator("article.record-row").first();
  const button = row.getByRole("button", {
    name: "Details for Fidelity brokerage",
    exact: true,
  });
  await expect(row.locator("button, a, input, [tabindex]")).toHaveCount(1);
  await button.evaluate((e) => {
    e.dataset.activationCount = "0";
    e.addEventListener("click", () => {
      e.dataset.activationCount = String(Number(e.dataset.activationCount) + 1);
    });
  });
  await row.scrollIntoViewIfNeeded();
  for (const [x, y] of [
    [0.1, 0.2],
    [0.5, 0.5],
    [0.8, 0.3],
    [0.95, 0.5],
  ]) {
    const box = (await row.boundingBox())!;
    await page.mouse.click(box.x + box.width * x!, box.y + box.height * y!);
  }
  await button.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await expect(button).toHaveAttribute("data-activation-count", "6");
  await expect(card.getByRole("status")).toHaveText(
    "Fidelity brokerage selected",
  );
  await expect(button).toBeFocused();
  await expect(button.locator("svg")).toHaveAttribute("aria-hidden", "true");
  await expect(row.getByText("Basis $3.6K", { exact: true })).toBeVisible();
  const parent = card.locator(".catalogue-record-summary");
  await parent.click();
  await expect(parent).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(parent).toHaveAttribute("aria-expanded", "true");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("equivalent single-destination rows retain native links and context-only exclusions", async ({
  page,
}) => {
  const cases = [
    {
      route: "company",
      selector: ".holding-position-rows .record-row:first-child",
      target: "position",
    },
    {
      route: "composition",
      selector: ".catalogue-drill-in-row",
      target: "position",
    },
  ];
  for (const item of cases) {
    const url =
      item.route === "composition"
        ? "/ui/#compositions"
        : `/ui/#journeys/${item.route}`;
    for (const [x, y] of [
      [0.1, 0.2],
      [0.5, 0.5],
      [0.8, 0.7],
      [0.95, 0.5],
    ]) {
      await page.goto(url);
      const row = page.locator(item.selector);
      await expect(row.locator("a,button,input,[tabindex]")).toHaveCount(1);
      await row.scrollIntoViewIfNeeded();
      const box = (await row.boundingBox())!;
      await page.mouse.click(box.x + box.width * x!, box.y + box.height * y!);
      await expect(page).toHaveURL(new RegExp(`#journeys/${item.target}$`));
      // Hash navigation finishes before React replaces the previous row.
      // Never target an outgoing link on the next visit.
      await expect(row).toHaveCount(0);
    }
    await page.goto(url);
    const link = page.locator(item.selector).getByRole("link");
    await expect(link).toBeVisible();
    if (item.route === "company") await expectCompanyArrival(page, link);
    await tabToControl(page, link, 50);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`#journeys/${item.target}$`));
  }
  await page.goto("/ui/#journeys/company");
  const context = page.locator(".holding-position-rows .record-row").last();
  await expect(context).toContainText("Brokerage B");
  await expect(context.locator("a,button,[tabindex]")).toHaveCount(0);
  await expect(
    page.locator('.catalogue-journey-navigation [aria-current="step"]'),
  ).toContainText("Company exposure");
});

test("planning simulation requires a note, preserves retry and receipt, and never auto-navigates or writes", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/ui/#journeys/planning-history");
  await expect(
    page.getByRole("heading", {
      name: "Demo reserve goal · Version 1",
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole("navigation", { name: "Journey steps", exact: true })
    .getByRole("link", { name: "Overview", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Edit this goal", exact: true })
    .click();
  const save = page.getByRole("button", {
    name: "Save new version",
    exact: true,
  });
  await expect(save).toBeDisabled();
  await expect(
    page.getByLabel("What changed", { exact: true }),
  ).toHaveAccessibleDescription("Required to save this version.");
  await page.getByLabel("Goal name", { exact: true }).fill("Demo updated goal");
  await page
    .getByLabel("What changed", { exact: true })
    .fill("Synthetic rename");
  const target = page.getByLabel("Target · optional", { exact: true });
  await target.fill("1.5");
  await expect(save).toBeDisabled();
  await expect(target).toHaveAccessibleDescription(
    "Enter 0 or more whole months.",
  );
  await target.fill("12");
  await expect(save).toBeEnabled();
  await page.getByRole("button", { name: "Fail next goal save: off" }).click();
  await save.click();
  await page.clock.runFor(goalSaveMs);
  await expect(
    page.getByText("Couldn’t save this goal. Try again.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByLabel("What changed", { exact: true })).toHaveValue(
    "Synthetic rename",
  );
  await save.focus();
  await page.keyboard.press("Enter");
  await page.clock.runFor(goalSaveMs);
  await expect(
    page.getByText("Saved in this walkthrough. Forecast unchanged.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page).toHaveURL(/planning-goal$/);
  await expect(page.getByText("Version 2", { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
  await page.getByLabel("What changed", { exact: true }).fill("Unsaved draft");
  const navigation = page.getByRole("navigation", {
    name: "Journey steps",
    exact: true,
  });
  await navigation
    .getByRole("link", { name: "Scenarios", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Scenarios", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Base case", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Forecast History", exact: true }),
  ).toHaveCount(1);
  await navigation
    .getByRole("link", { name: "Forecast History", exact: true })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "Demo updated goal · Version 2",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText("Synthetic rename", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Unsaved draft", { exact: true })).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/planning-scenario$/);
  await navigation.getByRole("link", { name: "Goals", exact: true }).click();
  await target.fill("8");
  await page
    .getByLabel("What changed", { exact: true })
    .fill("Shorter reserve");
  await save.click();
  await page.clock.runFor(goalSaveMs);
  await expect(page.getByText("Version 3", { exact: true })).toBeVisible();
  await navigation
    .getByRole("link", { name: "Forecast History", exact: true })
    .click();
  await expect(
    page.getByRole("article").getByRole("heading", { level: 2 }),
  ).toHaveText([
    /Demo updated goal.*Version 3/,
    /Demo updated goal.*Version 2/,
    /Demo reserve goal.*Version 1/,
  ]);
  await expect(
    page.getByText("Synthetic rename", { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("journey search finds former area entries and keeps consistent return links", async ({
  page,
  isMobile,
}) => {
  await page.goto("/ui/#journeys");
  const search = page.getByRole("searchbox", { name: "Search journeys" });
  await search.fill("full history");
  const full = page.locator(".discovery-step");
  await expect(full).toHaveCount(1);
  await expect(full).toHaveAttribute("href", "#journeys/cash-history/full");
  await full.click();
  await expect(
    page.getByRole("button", { name: /Back to cash/ }),
  ).toBeVisible();
  await page.goBack();
  await expect(search).toHaveValue("full history");
  await search.fill("absent-xzy");
  await expect(
    page.getByRole("heading", { name: "No matching journeys" }),
  ).toBeVisible();
  await search.fill("");
  await expect(
    page.getByRole("heading", { name: "Browse by area", exact: true }),
  ).toHaveCount(0);
  await search.fill("Holdings");
  await page
    .locator('.discovery-step[href="#journeys/portfolio"]')
    .press("Enter");
  await expect(page).toHaveURL(/#journeys\/portfolio$/);
  await expect(
    page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("link", { name: "Journeys", exact: true }),
  ).toBeVisible();
  await page.goBack();
  await expect(search).toHaveValue("Holdings");
  for (const route of ["company", "planning-overview"]) {
    await page.goto(`/ui/#journeys/${route}`);
    // Let each destination finish moving focus before navigating back by keyboard.
    const arrival =
      route === "company"
        ? page.getByRole("listitem", { name: "NSTR", exact: true })
        : page.getByRole("region", { name: "Overview", exact: true });
    await expect(arrival).toBeFocused();
    const back = page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("link", { name: "Journeys", exact: true });
    await back.focus();
    await expect(back).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#journeys$/);
    await expect(
      page.getByRole("searchbox", { name: "Search journeys" }),
    ).toBeVisible();
  }
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);

  // The breadcrumb just returned to the complete journey index.
  const proposal = (region: Locator) =>
    region.getByText("Proposal", { exact: true });
  const thumbnail = (step: string) =>
    page.locator(`.discovery-step[href="#journeys/${step}"]`);

  const obligations = page.getByRole("region", {
    name: "How should this obligation affect my runway?",
  });
  if (isMobile) {
    await search.fill("Review treatment");
  } else {
    await expect(thumbnail("obligations-proposal")).toHaveAccessibleName(
      "Next payment",
    );
    await expect(thumbnail("obligations-impact")).toHaveAccessibleName(
      "Saved review",
    );
  }
  await expect(
    obligations.getByRole("link", { name: "Review treatment", exact: true }),
  ).toBeVisible();
  await expect(proposal(obligations)).toHaveCount(0);

  const strictEqual: (actual: unknown, expected: unknown) => void = (
    await import("node:assert")
  ).strictEqual;
  prove(
    test.info(),
    "A shipped review retains the old proposal badge",
    isMobile
      ? "The filtered index must preserve the original status"
      : "The full desktop journey groups all three decisions",
    await proposal(obligations).count(),
    1,
    (value) => {
      strictEqual(value, 0);
    },
  );
  if (!isMobile) {
    await thumbnail("obligations-impact").press("Enter");
    await expect(
      page.getByRole("region", { name: "Saved review" }),
    ).toContainText("No payment was made.");
    return;
  }
  await search.fill("Holding sources");
  const sources = page.getByRole("region", {
    name: "What needs attention after a source update?",
  });
  const source = thumbnail("source-updates-sources");
  // The hidden Legal entities branch is shipped, so this result stays mixed.
  await expect(proposal(sources)).toHaveCount(1);
  await expect(proposal(source)).toBeVisible();
  await expect(source).toHaveAccessibleName("Holding sources Proposal");

  await search.fill("Legal entities");
  const legal = thumbnail("source-updates-entities");
  await expect(legal).toHaveAccessibleName("Legal entity context");
  await expect(proposal(page.locator(".journey-discovery"))).toHaveCount(0);

  await search.fill("Approved for implementation");
  const report = thumbnail("evidence-review/proposals/apply-ignore");
  await expect(report).toHaveAccessibleName(/Approved for implementation$/);
  await expect(proposal(page.locator(".journey-discovery"))).toHaveCount(0);
  await report.press("Enter");
  await expect(page).toHaveURL(/\/proposals\/apply-ignore$/);
  await expect(
    page
      .locator(".catalogue-journey-heading")
      .getByText("Approved for implementation", { exact: true }),
  ).toBeVisible();
  await page.goBack();
  await expect(search).toHaveValue("Approved for implementation");
});

test("Planning target meter preserves measured runway, saved readback and scenario spacing", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/ui/#journeys/planning-goal");
  const target = page.getByLabel("Target · optional", { exact: true });
  const meter = page.getByRole("meter");
  await expect(meter).toHaveAttribute("aria-valuenow", "75");
  await target.fill("15");
  await expect(meter).toHaveAttribute("aria-valuenow", "60");
  await expect(meter).toHaveAttribute("aria-valuetext", "9 of 15 months");
  // Exercise absent, zero and invalid states in the browser. The catalogue
  // contract checks the full parsing matrix, including the safe-integer boundary.
  for (const value of ["", "0", "1.5"]) {
    await target.fill(value);
    await expect(meter).toHaveCount(0);
  }
  await target.fill("9");
  await expect(page.getByText("Target met", { exact: true })).toBeVisible();
  const surplus = meter.locator(".runway-meter__surplus");
  await expect(surplus).toHaveCount(0);
  await target.fill("3");
  await expect(
    page.getByText("6 months above target", { exact: true }),
  ).toBeVisible();
  await expect(meter).toHaveAttribute("aria-valuenow", "100");
  await expect(meter).toHaveAttribute("aria-valuetext", "9 of 3 months");
  await expect(surplus).toHaveCSS(
    "background-image",
    /repeating-linear-gradient/,
  );
  await expect
    .poll(() =>
      surplus.evaluate((segment) => {
        const track = segment.parentElement!.getBoundingClientRect();
        return (
          (segment.getBoundingClientRect().left - track.left) / track.width
        );
      }),
    )
    .toBeCloseTo(3 / 9, 2);
  await target.fill("15");
  await expect(surplus).toHaveCount(0);
  await page
    .getByLabel("How success is measured", { exact: true })
    .fill("Demo runway");
  await page.getByLabel("What changed", { exact: true }).fill("Raise target");
  await page.getByRole("button", { name: "Save new version" }).click();
  await page.clock.runFor(goalSaveMs);
  await expect(
    page.getByText("Saved in this walkthrough. Forecast unchanged.", {
      exact: true,
    }),
  ).toBeVisible();
  await target.fill("20");
  const nav = page.getByRole("navigation", {
    name: "Journey steps",
    exact: true,
  });
  await nav.getByRole("link", { name: "Overview", exact: true }).click();
  await expect(meter).toHaveAttribute("aria-valuenow", "60");
  await expect(
    page.getByText("6 months below target", { exact: true }),
  ).toBeVisible();
  await nav
    .getByRole("link", { name: "Forecast History", exact: true })
    .click();
  const savedEntry = page.getByRole("article").filter({
    has: page.getByRole("heading", {
      name: "Demo reserve goal · Version 2",
      exact: true,
    }),
  });
  for (const value of [
    "Demo runway",
    "9 months",
    "60% of 15-month target",
    "$50,000",
    "Unchanged",
  ]) {
    await expect(savedEntry.getByText(value, { exact: true })).toBeVisible();
  }
  await nav.getByRole("link", { name: "Scenarios", exact: true }).click();
  await expect(
    page.getByText("Timing-adjusted liquidity", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Current saved forecast output", { exact: true }),
  ).toHaveCount(0);
  const heading = await page
    .getByRole("heading", { name: "Base case", exact: true })
    .boundingBox();
  const metrics = await page
    .locator(".planning-scenario-metrics")
    .boundingBox();
  expect(metrics!.y - (heading!.y + heading!.height)).toBeGreaterThanOrEqual(
    24,
  );
});

test("accepted source journey explains value reuse and preserves a selected alternative", async ({
  page,
}) => {
  await page.goto("/ui/#journeys/source-updates-sources");
  const open = page.getByRole("link", {
    name: "View value outcome for Demo Cedar Fund",
    exact: true,
  });
  const sourceRow = page.locator(
    ".source-update-outcome .catalogue-drill-in-row",
  );
  const rowBox = (await sourceRow.boundingBox())!;
  const linkBox = (await open.boundingBox())!;
  const indicatorBox = (await open
    .locator('[data-slot="disclosure-indicator"]')
    .boundingBox())!;
  expect(indicatorBox.x).toBeGreaterThan(rowBox.x + rowBox.width / 2);
  expect(Math.abs(linkBox.x - rowBox.x)).toBeLessThanOrEqual(1);
  expect(linkBox.width).toBeGreaterThanOrEqual(rowBox.width - 1);
  expect(linkBox.height).toBeGreaterThanOrEqual(44);
  await open.focus();
  await page.keyboard.press("Enter");
  const outcome = page.getByRole("region", {
    name: "Accepted source value outcome",
  });
  await expect(outcome).toBeFocused();
  await expect(outcome.getByText("$26,000", { exact: true })).toBeVisible();
  await expect(
    outcome.getByText("Updated automatically", { exact: true }),
  ).toBeVisible();
  await expect(
    outcome.getByText("GP-reported total · As of 15 November 2026", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(outcome.getByRole("button", { name: /^Apply/ })).toHaveCount(0);
  const details = outcome.getByRole("button", {
    name: "Report details",
    exact: true,
  });
  await details.focus();
  await page.keyboard.press("Enter");
  await expect(
    outcome.getByText("Latest source report", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(
    outcome.getByText("Latest source report", { exact: true }),
  ).not.toBeVisible();
  for (const [label, value, title, asOf] of [
    [
      "Selected estimate",
      "$21,000",
      "Selected value unchanged",
      "10 November 2026",
    ],
    ["Missing amount", "$24,000", "Previous value retained", "1 November 2026"],
    ["Missing date", "$24,000", "Previous value retained", "1 November 2026"],
    ["Next report", "$28,000", "Updated automatically", "16 November 2026"],
  ] as const) {
    await page.getByRole("combobox", { name: "Source update" }).click();
    await page.getByRole("option", { name: label, exact: true }).click();
    await expect(outcome.getByText(value, { exact: true })).toBeVisible();
    await expect(outcome.getByText(title, { exact: true })).toBeVisible();
    await expect(outcome.getByText(new RegExp(`As of ${asOf}$`))).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await outcome
    .getByRole("link", { name: "Back to sources", exact: true })
    .click();
  await open.click();
  await expect(outcome.getByText("$28,000", { exact: true })).toBeVisible();
  await expect(
    outcome.getByText("Latest source report", { exact: true }),
  ).not.toBeVisible();
  await page
    .getByRole("navigation", { name: "Breadcrumb" })
    .getByRole("link", { name: "Journeys", exact: true })
    .click();
  await expect(
    page.getByRole("searchbox", { name: "Search journeys" }),
  ).toBeVisible();
});

async function expectProminentEvidenceFacts(report: Locator) {
  const source = report.locator(".statement-citation");
  const size = (node: Locator) =>
    node.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
  const sourceSize = await size(source.getByRole("link"));
  const dateSize = await size(source.locator("time").first());
  const values = report.getByRole("definition");
  await expect(report.getByRole("term")).toHaveText([
    "Current value",
    "Reported value",
  ]);
  await expect(values).toHaveText(["$18,000.00", "$20,000.00"]);
  const priorSize = await size(values.first());
  const reportedSize = await size(values.last());
  expect(dateSize).toBeGreaterThanOrEqual(14);
  expect(sourceSize).toBeGreaterThanOrEqual(dateSize);
  expect(priorSize).toBeGreaterThan(sourceSize);
  expect(reportedSize).toBe(priorSize);
  const [current, reported] = await Promise.all([
    values.first().boundingBox(),
    values.last().boundingBox(),
  ]);
  if (!current || !reported)
    throw new Error("Both comparison amounts must be visible");
  expect(reported.x).toBeGreaterThanOrEqual(current.x + current.width);
  expect(reported.y).toBeLessThan(current.y + current.height);
  const citation = await source.boundingBox();
  expect(citation!.y).toBeGreaterThanOrEqual(reported.y + reported.height - 1);
  await expect
    .poll(() =>
      report.evaluate((article) => {
        const bounds = article.getBoundingClientRect();
        return Array.from(
          article.querySelectorAll(".statement-citation, dd"),
        ).every((element) => {
          const rect = element.getBoundingClientRect();
          return rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1;
        });
      }),
    )
    .toBe(true);
}

async function openMappedStatement(
  page: Page,
  card: Locator,
  position: string,
  source: string,
) {
  const link = card.getByRole("link", { name: /administrator statement/ });
  const originalUrl = page.url();
  await link.focus();
  const [document] = await Promise.all([
    page.waitForEvent("popup"),
    link.press("Enter"),
  ]);
  await expect(document).toHaveURL(
    new RegExp("/ui/sources/" + source + "[.]html$"),
  );
  const title = await document.title();
  await expect(document.getByRole("heading", { level: 1 })).toHaveText(title);
  await expect(link).toHaveAccessibleName(title + " (opens in a new tab)");
  await expect(document.getByRole("definition")).toHaveText([
    position,
    "July 31, 2026",
    "$20,000.00",
  ]);
  await expect(document.getByRole("main")).not.toContainText("$18,000.00");
  await document.close();
  await expect(page).toHaveURL(originalUrl);
  await expect(link).toBeFocused();
}

test("Watch opens the selected report and offers decisions for its claim", async ({
  page,
}, testInfo) => {
  await page.clock.install();
  await page.goto("/ui/#journeys/evidence-watch");
  await expect(page.getByText("Shipped", { exact: true })).toBeVisible();
  const watch = page.getByRole("region", { name: "Watch updates" });
  const row = watch.getByRole("article", {
    name: financingReport.headline,
    exact: true,
  });
  const clinic = watch.getByRole("article", {
    name: clinicReport.headline,
    exact: true,
  });
  const capture = async (name: string, area: typeof row) => {
    if (process.env.KEEL_CAPTURE_DESIGN_VARIANTS !== "1") return;
    await page.evaluate(() => document.fonts.ready);
    await area.screenshot({
      path: testInfo.outputPath("watch-" + name + ".png"),
      scale: "css",
      animations: "disabled",
      style: ".topbar, .mobile-nav { visibility: hidden !important; }",
    });
  };
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  if (process.env.KEEL_CAPTURE_DESIGN_VARIANTS === "1") {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: testInfo.outputPath("watch-entry.png"),
      scale: "css",
      animations: "disabled",
    });
  }
  await capture("updates", watch);
  await expect(
    clinic.getByRole("button", { name: "Review decision" }),
  ).toHaveCount(0);
  await clinic.getByRole("button", { name: "Details", exact: true }).click();
  await clinic.getByRole("button", { name: "View evidence" }).click();
  const clinicCard = page.locator('[id="evidence-' + clinicReport.id + '"]');
  await expect(clinicCard).toBeFocused();
  const scenario = page.getByRole("region", {
    name: "Scenario workspace excerpt",
  });
  await clinicCard.getByRole("button", { name: "Scenario only" }).click();
  await page.clock.runFor(watchDecisionMs);
  await expect(scenario.getByRole("status")).toContainText(
    "no valuation or forecast estimate",
  );
  await expect(scenario.getByRole("status")).not.toContainText("$0");
  await scenario.getByRole("button", { name: "Dismiss" }).click();
  await expect(scenario.getByRole("status")).toHaveCount(0);
  await page.goBack();
  await expect(clinicCard).toBeVisible();
  await page.goBack();
  // Existing tab-local read receipts can predate a still-pending decision.
  await page.evaluate(() =>
    sessionStorage.setItem(
      "keel-catalogue-watch-evidence-v1",
      JSON.stringify({ read: ["obs_watch_harbor_series_c"], decisions: {} }),
    ),
  );
  await page.reload();
  const unreadFilter = watch.getByRole("button", { name: /^Unread \(/ });
  const decisionFilter = watch.getByRole("button", { name: /^Decisions \(/ });
  const allFilter = watch.getByRole("button", {
    name: "All updates",
    exact: true,
  });
  const bulk = watch.getByRole("button", {
    name: "Mark 2 updates read",
    exact: true,
  });
  const mapped = watch.getByRole("article", { name: harborStatement.title });
  const readAction = { name: /^Mark (?:un)?read$/ };
  await expect(unreadFilter).toHaveText("Unread (4)");
  await expect(decisionFilter).toHaveText("Decisions (2)");
  for (const filter of [allFilter, decisionFilter, unreadFilter]) {
    await filter.click();
    for (const protectedRow of [row, mapped]) {
      await expect(
        protectedRow.getByRole("button", { name: "Review decision" }),
      ).toBeVisible();
      await expect(protectedRow.getByRole("button", readAction)).toHaveCount(0);
    }
  }
  const statementLink = mapped.getByRole("link", {
    name: harborStatement.title,
  });
  const statementHref = await statementLink.getAttribute("href");
  for (const [sourceLink, expected] of [
    [statementLink, harborStatement.position],
    [
      clinic.getByRole("link", { name: clinicReport.headline }),
      clinicReport.headline,
    ],
    [
      row.getByRole("link", { name: financingReport.headline }),
      financingReport.sourceExcerpt,
    ],
  ] as const) {
    const [document] = await Promise.all([
      page.waitForEvent("popup"),
      sourceLink.press("Enter"),
    ]);
    await expect(document.locator("body")).toContainText(expected);
    await document.close();
    await expect(sourceLink).toBeFocused();
  }
  await expect(unreadFilter).toHaveText("Unread (4)");
  await expect(decisionFilter).toHaveText("Decisions (2)");
  await clinic.getByRole("button", { name: "Mark read" }).click();
  await expect(bulk).toHaveCount(0);
  await allFilter.click();
  await clinic.getByRole("button", { name: "Mark unread" }).click();
  await unreadFilter.click();
  const unreadHeader = watch.locator("header").filter({
    has: page.getByRole("heading", { name: "Unread news", exact: true }),
  });
  const filters = unreadHeader.getByRole("group", { name: "Filter updates" });
  await expect(filters.getByRole("button")).toHaveText([
    "Unread (4)",
    "Decisions (2)",
    "All updates",
  ]);
  await expect(
    unreadHeader.getByRole("button", { name: "Mark 2 updates read" }),
  ).toBeVisible();
  await allFilter.focus();
  await page.keyboard.press("Tab");
  await expect(bulk).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(unreadFilter).toBeFocused();
  await expect(unreadFilter).toHaveText("Unread (2)");
  await expect(watch.getByRole("article")).toHaveCount(2);
  await expect(bulk).toHaveCount(0);
  await allFilter.click();
  await page.reload();
  await expect(allFilter).toHaveAttribute("aria-pressed", "true");
  await expect(
    clinic.getByRole("button", { name: "Mark unread" }),
  ).toBeVisible();
  await expect(
    watch
      .getByRole("article", { name: "Cedar Robotics files for an IPO" })
      .getByRole("button", { name: "Mark unread" }),
  ).toBeVisible();
  await decisionFilter.click();
  await expect(decisionFilter).toHaveText("Decisions (2)");
  await row
    .getByRole("button", { name: "Review decision", exact: true })
    .press("Enter");
  await expect(page).toHaveURL(
    new RegExp("#journeys/evidence-review/" + financingReport.id + "$"),
  );
  const selected = await expectSelectedFinancingReport(page);
  await page.reload();
  await expect(selected).toBeFocused();
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  if (testInfo.project.name === "mobile-chromium") {
    await expect
      .poll(() =>
        selected.evaluate((card) => {
          const bar = document.querySelector(".topbar");
          return (
            !!bar &&
            card.getBoundingClientRect().top >=
              bar.getBoundingClientRect().bottom
          );
        }),
      )
      .toBe(true);
  }
  await capture("financing", selected);
  await page.getByRole("button", { name: "Fail next review" }).click();
  await selected.getByRole("button", { name: "Scenario only" }).click();
  await page.clock.runFor(watchDecisionMs);
  await expect(page.getByText("Evidence review returned 503.")).toBeVisible();
  await expect(
    selected.getByText("pending review", { exact: true }),
  ).toBeVisible();
  await selected.getByRole("button", { name: "Scenario only" }).click();
  await page.clock.runFor(watchDecisionMs);
  await expect(
    scenario.getByRole("heading", { name: "Scenarios", exact: true }),
  ).toBeVisible();
  await expect(scenario.getByRole("status")).toContainText(
    financingReport.headline,
  );
  await expect(scenario.getByRole("status")).toContainText(
    "Holding impact not calculated.",
  );
  await capture("scenario", scenario);
  await page.reload();
  await expect(scenario.getByRole("status")).toHaveCount(0);
  await page.getByRole("link", { name: "Evidence Inbox", exact: true }).click();
  await expect(
    selected.getByText("scenario only", { exact: true }),
  ).toBeVisible();
  const mark = page.locator('[id="evidence-' + markReport.id + '"]');
  await expectProminentEvidenceFacts(mark);
  await expect(
    mark.getByRole("link", { name: /administrator statement/ }),
  ).toHaveAttribute("href", statementHref!);
  await expect(
    mark.getByRole("heading", { name: "Harbor Health Systems · Horizon SPV" }),
  ).toBeVisible();
  await openMappedStatement(
    page,
    mark,
    "Harbor Health Systems · Horizon SPV",
    "harbor-horizon-statement",
  );
  await expect(clinicCard.getByRole("link")).toHaveCount(0);
  await mark.getByRole("button", { name: "Accept evidence" }).click();
  await expect(
    mark.getByText("Update External mark: $18,000.00 → $20,000.00"),
  ).toBeVisible();
  await capture("mapped-preview", mark);
  await mark.getByRole("button", { name: "Accept without applying" }).click();
  await page.clock.runFor(watchDecisionMs);
  await mark.getByRole("button", { name: "Apply accepted evidence" }).click();
  await mark.getByRole("button", { name: "Confirm & apply" }).click();
  await page.clock.runFor(watchDecisionMs);
  await expect(
    mark.getByText("Accepted and applied to External mark."),
  ).toBeVisible();
  await clinicCard.getByRole("button", { name: "Reject" }).click();
  await page.clock.runFor(watchDecisionMs);
  await expect(clinicCard.getByText("rejected", { exact: true })).toBeVisible();
  await expect(
    selected.getByText("scenario only", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("link", { name: "Portfolio Watch", exact: true })
    .click();
  await expect(decisionFilter).toHaveText("Decisions (0)");
  await allFilter.click();
  await expect(row.getByRole("button", { name: "Mark unread" })).toBeVisible();
  await expect(mapped.getByRole("button", { name: "Mark read" })).toBeVisible();
  await unreadFilter.click();
  await mapped.getByRole("button", { name: "Mark read" }).click();
  await expectWatchUnreadEmpty(watch);
  await page.getByRole("link", { name: "Evidence Inbox", exact: true }).click();
  await page.getByRole("button", { name: "Open unavailable report" }).click();
  await expect(
    page.getByText("This update is no longer available in the inbox."),
  ).toBeVisible();
  await expect(
    clinicCard.getByRole("heading", { name: clinicReport.headline }),
  ).toBeVisible();
  await page
    .getByRole("link", { name: "Explore the Apply / Ignore proposal" })
    .click();
  await expect(
    page
      .locator(".catalogue-journey-heading")
      .getByText("Approved for implementation", { exact: true }),
  ).toBeVisible();
  const proposal = page.getByRole("region", { name: "Proposed report review" });
  const report = proposal.getByRole("article");
  const viewport = page.viewportSize();
  if (viewport && testInfo.project.name === "mobile-chromium") {
    await page.setViewportSize({ ...viewport, width: 320 });
    await expectProminentEvidenceFacts(report);
    await page.setViewportSize(viewport);
  } else {
    await expectProminentEvidenceFacts(report);
  }
  const apply = report.getByRole("button", { name: "Apply", exact: true });
  const ignore = report.getByRole("button", { name: "Ignore", exact: true });
  const decisions = report.getByRole("button");
  await expect(
    proposal.getByRole("heading", { name: "Evidence Inbox" }),
  ).toBeVisible();
  await expect(proposal.getByText("1 pending", { exact: true })).toBeVisible();
  await expect(report).toContainText("Northstar Robotics");
  await expect(
    report.getByRole("heading", { name: /Brokerage A/ }),
  ).toBeVisible();
  await expect(report).toContainText("Effective Jul 31, 2026");
  await expect(report).toContainText("Retrieved Aug 2, 2026");
  const inspectStatement = () =>
    openMappedStatement(
      page,
      report,
      "Northstar Robotics · Brokerage A",
      "northstar-brokerage-a-statement",
    );
  await inspectStatement();
  await expect(proposal.getByText("1 pending", { exact: true })).toBeVisible();
  await expect(report).not.toContainText(
    /confidence|estimated middle-outcome impact|snapshot|a review preserves both values/i,
  );
  await expect(decisions).toHaveCount(2);
  const failDecision = page.getByRole("button", { name: "Fail next decision" });
  await failDecision.scrollIntoViewIfNeeded();
  await failDecision.click();
  await expect(failDecision).toHaveAttribute("aria-pressed", "true");
  await ignore.click();
  await expect(
    report.getByRole("button", { name: "Ignoring…" }),
  ).toBeDisabled();
  await expect(apply).toBeDisabled();
  await page.clock.runFor(reportDecisionMs);
  await expect(report.getByRole("alert")).toContainText("Couldn’t save");
  await expect(ignore).toBeFocused();
  await expect(proposal.getByText("1 pending", { exact: true })).toBeVisible();
  await ignore.click();
  await page.clock.runFor(reportDecisionMs);
  const retained = report.getByRole("status", {
    name: "Ignored report for Northstar Robotics · Brokerage A",
  });
  await expect(retained).toBeFocused();
  await inspectStatement();
  await expect(retained.getByText("Current position value")).toBeVisible();
  await expect(retained.getByText("$18,000.00", { exact: true })).toBeVisible();
  await expect(retained).toContainText("Ignored reported value · $20,000.00");
  await expect(report.getByRole("definition")).toHaveCount(0);
  await expect(proposal.getByText("0 pending", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Back to Watch capture" }).click();
  await page
    .getByRole("link", { name: "Explore the Apply / Ignore proposal" })
    .click();
  await expect(retained.getByText("$18,000.00", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Reset example" }).click();
  await apply.click();
  await expect(
    report.getByRole("button", { name: "Applying…" }),
  ).toBeDisabled();
  await expect(ignore).toBeDisabled();
  await page.clock.runFor(reportDecisionMs);
  await expect(report.getByRole("status")).toContainText(
    "Applied. Northstar Robotics · Brokerage A is now $20,000.00.",
  );
  await expect(report.getByRole("term")).toHaveText([
    "Previous value",
    "Applied value",
  ]);
  await inspectStatement();
  await expect(report.getByText("Applied", { exact: true })).toBeVisible();
  await expect(decisions).toHaveCount(0);
});

test("specialized task routes preserve their native context and separate legal-entity reference", async ({
  page,
}) => {
  for (const journey of taskJourneys.filter(
    (item) => item.id === "obligations",
  )) {
    for (const step of journey.steps) {
      await page.goto(`/ui/#journeys/${step.id}`);
      await expect(
        page
          .getByRole("navigation", { name: "Breadcrumb" })
          .locator('[aria-current="page"]'),
      ).toContainText(journey.title);
      await expect(
        page.getByRole("heading", {
          name: "Obligations",
          exact: true,
        }),
      ).toBeVisible();
      await expect(page.getByRole("tab", { name: /^To review/ })).toBeVisible();
      await expect(page.getByRole("tab", { name: /^Reviewed/ })).toBeVisible();
      const screen = page.getByRole("region", {
        name: "Synthetic application",
      });
      if (step.id === "obligations-proposal") {
        await expect(screen).toContainText("$120 short of 42 full months.");
        await screen
          .getByRole("radio", { name: "Already included in my plan" })
          .click();
        await expect(screen).toContainText("No change to cash or spending");
        await screen.getByRole("button", { name: "Review later" }).click();
        await screen.getByRole("button", { name: "Resume review" }).click();
        await screen.getByRole("button", { name: "Apply review" }).click();
        await expect(screen).toContainText("Already in plan");
      } else if (step.id === "obligations-review") {
        await expect(screen).toContainText("2 included · 1 excluded");
        await expect(
          screen.getByRole("radio", { name: "Add $450 to monthly burn" }),
        ).toBeChecked();
      } else {
        await expect(screen).toContainText("No payment was made");
        const strictEqual: (actual: unknown, expected: unknown) => void = (
          await import("node:assert")
        ).strictEqual;
        prove(
          test.info(),
          "Direct entry to Reviewed opens empty history",
          "The hash route must mount the saved example",
          await screen.getByRole("region", { name: "Saved review" }).count(),
          0,
          (value) => {
            strictEqual(value, 1);
          },
        );
      }
      await expect(
        page.getByText("Step not found", { exact: true }),
      ).toHaveCount(0);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page
        .getByRole("navigation", { name: "Breadcrumb" })
        .getByRole("link", { name: "Journeys", exact: true })
        .click();
      await expect(
        page.getByRole("searchbox", { name: "Search journeys" }),
      ).toBeVisible();
    }
  }
  await page.goto("/ui/#journeys/source-updates-sources");
  await page
    .getByRole("link", { name: "Legal entity context", exact: true })
    .click();
  const legal = taskJourneys
    .find((journey) => journey.id === "source-updates")!
    .steps.find((step) => step.id === "source-updates-entities")!;
  await expect(
    page.getByText(`Product route: ${legal.route}`, { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(legal.context, { exact: true })).toBeVisible();
  await expect(page.getByText(legal.alternate, { exact: true })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Journey steps" })
    .getByRole("link", { name: /Policy outcome & exceptions/ })
    .click();
  await expect(
    page.getByRole("region", { name: "Accepted source value outcome" }),
  ).toBeVisible();
});

test("SPV journey reconciles carry, keeps edits local and resets the reviewed position", async ({
  page,
}) => {
  await page.goto("/ui/#journeys");
  await page.getByRole("searchbox", { name: "Search journeys" }).fill("carry");
  const entry = page.getByRole("link", { name: /^SPV holding detail/ });
  await expect(entry).toHaveAccessibleName("SPV holding detail");
  await entry.press("Enter");
  await expect(page).toHaveURL(/#journeys\/holding-detail$/u);
  const shipped = page.getByRole("link", {
    name: /Shipped.*Open Holdings in Keel/,
  });
  await expect(shipped).toHaveAttribute("target", "_blank");
  const strictEqual: (actual: unknown, expected: unknown) => void = (
    await import("node:assert")
  ).strictEqual;
  prove(
    test.info(),
    "The shipped SPV journey cannot take the reader to Holdings",
    "Only the rendered link resolves the catalogue return URL",
    await shipped.getAttribute("href"),
    null,
    (href) => {
      strictEqual(href, new URL("/holdings", page.url()).href);
    },
  );
  const detail = page.getByRole("region", { name: "SPV holding detail" });
  const button = (name: string) =>
    detail.getByRole("button", { name, exact: true });
  const summary = detail.getByRole("region", { name: "Position summary" });
  const after = summary.getByRole("group", {
    name: /Estimated remaining value/,
  });
  const story = summary.getByRole("region", { name: "Return Story" });
  await expect(after).toContainText("$32,000.00");
  await expect(after).toContainText("+131.48%");
  await expect(summary).toContainText(
    "20% above $30,000.00 (cash after refunds)",
  );
  await expect(summary).toContainText("Remaining carry estimate$8,000.00");
  await expect(story).toContainText("$27,000.00");
  await expect(story).toContainText("$30,502.00");
  await expect(story).toContainText("$62,502.00");
  await expect(story).toContainText("+$35,502.00 gain");
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
  await button("Calculation").press("Enter");
  await expect(summary).toContainText("Remaining investment only");
  await expect(summary).toContainText("Provider distributions reconciled");
  await button("Calculation").press("Space");
  const received = button("Received distributions");
  await expect(detail.getByText("Jun 1, 2026", { exact: true })).toBeVisible();
  await received.click();
  await expect(detail.getByText("Jun 1, 2026", { exact: true })).toBeHidden();
  await expect(detail.getByText(/Complete through/)).toContainText(
    "Oct 1, 2026",
  );
  await received.click();
  await button("Edit investment").click();
  await expect(
    detail.getByRole("combobox", { name: "Carry gains above" }),
  ).toHaveText("Cash after refunds");
  await button("Cancel").click();
  await button("Add linked investment record").click();
  await expect(detail).toContainText(
    "No other private investment records are available.",
  );
  await button("Cancel").click();
  await button("Edit valuation").click();
  await detail
    .getByRole("combobox", { name: "Valuation before or after carry" })
    .click();
  await page.getByRole("option", { name: "Unknown", exact: true }).click();
  await button("Save").click();
  await expect(summary).toContainText("Awaiting valuation classification");
  await expect(after).toHaveCount(0);
  await expect(summary).toContainText("Carry already charged$125.50");
  await expect(summary).toContainText("Capital still to return$0.00");
  await button("Edit distributions").click();
  await detail.getByLabel("Cash received · $", { exact: true }).fill("31000");
  await button("Save distributions").click();
  await expect(summary).toContainText(
    "confirm whether the total excludes earlier distributions",
  );
  await expect(
    detail.getByText("$31,000.00", { exact: true }).last(),
  ).toBeVisible();
  await button("Sources & history").click();
  await expect(
    detail.getByRole("list", { name: "Holding history" }).getByRole("listitem"),
  ).toHaveCount(3);
  await page.reload();
  await expect(after).toContainText("$32,000.00");
  await expect(story).toContainText("$30,502.00");
});

test("reconciles fund attribution and a missing position value independently", async ({
  page,
}, testInfo) => {
  await page.clock.install();
  await page.goto("/ui/#journeys");
  await page
    .getByRole("link", { name: /^Exposure and resolution views/ })
    .click();
  const journey = page.getByRole("region", { name: "Holdings total journey" });
  const total = journey.locator(".stat");
  const summary = (name: string) =>
    journey.getByRole("button", { name: new RegExp("^" + name + "\\b") });
  async function capture(state: string) {
    if (process.env.KEEL_CAPTURE_DESIGN_VARIANTS !== "1") return;
    await page.evaluate(() => document.fonts.ready);
    await expect(
      journey.locator("[data-starting-style], [data-ending-style]"),
    ).toHaveCount(0);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await page.screenshot({
      fullPage: true,
      path: testInfo.outputPath(state + ".png"),
      animations: "disabled",
      scale: "css",
    });
  }
  const statement = examplePicker(
    page,
    page.getByRole("combobox", { name: "Simulated fund statement" }),
  );
  await expect(total).toContainText("Known total");
  await expect(total).toContainText("$950K");
  await expect(total).toContainText("4 exposures · 7 positions");
  await expect(summary("SYNF")).toContainText("$90K");
  await expect(summary("Harbor Health Systems")).toContainText("Outside total");
  await capture("initial");
  const disclosureRows = journey.getByRole("list", {
    name: "Company and fund exposures",
  });
  const sort = journey.getByRole("button", {
    name: /^Sort exposures and positions by value/,
  });
  await expect(sort).toHaveAccessibleName(
    /highest first\. Switch to lowest first/,
  );
  await sort.click();
  await expect(disclosureRows.getByRole("button").first()).toContainText(
    "SYNF",
  );
  await expect(sort).toHaveAccessibleName(
    /lowest first\. Switch to highest first/,
  );
  await summary("NVDA").click();
  const accounts = journey
    .getByRole("list", { name: "NVDA positions" })
    .getByRole("listitem");
  await expect(accounts.first()).toContainText("$185K");
  await sort.click();
  await expect(accounts.first()).toContainText("$315K");
  await expect(disclosureRows.getByRole("button").first()).toContainText(
    "NVDA",
  );
  await summary("NVDA").click();
  // The position list stays mounted while its height animates. Clicking the
  // next row during collapse can hit a different target on a narrow screen.
  await expect(accounts).toHaveCount(0);
  await summary("Beacon Robotics").click();
  const beaconPositions = journey.getByRole("list", {
    name: "Beacon Robotics positions",
  });
  await expect(beaconPositions).toContainText("Portfolio Watch estimate");
  await expect(summary("Beacon Robotics")).toContainText("$120K");
  await capture("single-company");
  await summary("Beacon Robotics").click();
  await expect(beaconPositions).toHaveCount(0);
  await statement("40% Cloud disclosed");
  await expect(summary("Cloud Basket")).toContainText("$36K");
  await expect(summary("SYNF")).toContainText("$54K");
  await expect(total).toContainText("$950K");
  await capture("partial");
  await statement("40% Cloud · 60% Infrastructure");
  await expect(summary("SYNF")).toHaveCount(0);
  await expect(summary("Infrastructure Basket")).toContainText("$54K");
  await expect(total).toContainText("$950K");
  await journey.getByRole("tab", { name: "Needs resolution (1)" }).click();
  const add = journey.getByRole("link", { name: "Add valuation" });
  await capture("resolution");
  await add.click();
  const position = journey.getByRole("region", {
    name: "Harbor Health Systems",
    exact: true,
  });
  const editor = position.getByRole("form", { name: "Edit valuation" });
  const source = editor.getByRole("combobox", { name: "Source", exact: true });
  const amount = editor.getByLabel("Position total · $", { exact: true });
  const save = editor.getByRole("button", { name: "Save", exact: true });
  const cancel = editor.getByRole("button", { name: "Cancel" });
  const back = journey.getByRole("link", { name: "Back to holdings" });
  const edit = position.getByRole("button", { name: "Edit valuation" });
  const change = journey.getByRole("link", { name: "Change valuation" });
  await expect(page).toHaveURL(/#journeys\/holdings-total-valuation$/u);
  await expect(source).toBeFocused();
  await expect(source).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() =>
      source.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(
          document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2),
        );
      }),
    )
    .toBe(true);
  await expect(
    position.getByRole("group", { name: "Invested capital" }),
  ).toContainText("$18,000.00");
  await expect(amount).toHaveValue("");
  await expect(save).toBeDisabled();
  await capture("missing");
  await cancel.click();
  const addHere = position.getByRole("button", { name: "Add valuation" });
  await expect(addHere).toBeFocused();
  await back.click();
  await expect(add).toBeFocused();
  await expect(total).toContainText("Known total");
  await add.press("Enter");
  await expect(source).toBeFocused();
  await source.click();
  await page.getByRole("option", { name: "At cost · Net invested" }).click();
  await expect(editor).toContainText("$18,000.00");
  await expect(editor).toContainText(
    "$20,000.00 paid in · $500.00 upfront deductions · $1,500.00 received refund",
  );
  await expect(amount).toHaveCount(0);
  await capture("cost-evidence");
  const useCost = editor.getByRole("button", { name: "Use at cost" });
  await useCost.click();
  await page.clock.runFor(valuationSaveMs);
  await expect(edit).toBeFocused();
  const cost = position.getByRole("group", { name: /Remaining value at cost/ });
  await expect(cost).toContainText("$18,000.00");
  await back.click();
  await expect(change).toBeFocused();
  await expect(total).toContainText("$968K");
  await expect(summary("Harbor Health Systems")).toContainText(
    "At cost · Net invested",
  );
  await expect(summary("Infrastructure Basket")).toContainText("$54K");
  await capture("cost-accepted");
  await change.click();
  await expect(source).toHaveText("At cost · Net invested");
  await expect(useCost).toBeDisabled();
  await source.click();
  await page.getByRole("option", { name: "AngelList export" }).click();
  await amount.fill("-1");
  await expect(save).toBeDisabled();
  await amount.fill("25000");
  await page.getByRole("button", { name: "Fail next save" }).click();
  await save.click();
  await expect(editor.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await page.clock.runFor(valuationSaveMs);
  await expect(editor).toContainText("Valuation could not be saved.");
  await expect(amount).toHaveValue("25000");
  await expect(cost).toContainText("$18,000.00");
  await capture("failed");
  await save.click();
  await page.clock.runFor(valuationSaveMs);
  await expect(edit).toBeFocused();
  const reported = position.getByRole("group", {
    name: /Reported remaining value/,
  });
  await expect(reported).toContainText("$25,000.00");
  await expect(reported).toContainText("AngelList export");
  await back.click();
  await expect(total).toContainText("$975K");
  await expect(summary("Infrastructure Basket")).toContainText("$54K");
  await change.click();
  await expect(amount).toHaveValue("25000");
  await expect(save).toBeDisabled();
  await amount.fill("0");
  await cancel.click();
  await expect(edit).toBeFocused();
  await expect(reported).toContainText("$25,000.00");
  await edit.click();
  await expect(amount).toHaveValue("25000");
  await amount.fill("0");
  await save.click();
  await page.clock.runFor(valuationSaveMs);
  await expect(edit).toBeFocused();
  await expect(reported).toContainText("$0.00");
  await back.click();
  await expect(total.locator(".stat__label")).toHaveText("Total");
  await expect(total).toContainText("$950K");
  await expect(summary("Harbor Health Systems")).toContainText("$0");
  await capture("zero");
  await journey
    .getByRole("tab", { name: "Needs resolution", exact: true })
    .click();
  await expect(journey.getByText("All positions valued")).toBeVisible();
});

test("Cash history keeps the account and visible page through a failed read", async ({
  page,
}, testInfo) => {
  await page.clock.install();
  await page.goto("/ui/#journeys/cash-history");
  await expect(page.getByText("Shipped", { exact: true })).toBeVisible();
  const cash = page.locator(".cash-holdings");
  const savings = cash.getByRole("button", { name: /Robinhood.*Savings/ });
  const full = cash.getByRole("button", { name: "View full history" });
  const back = cash.getByRole("button", { name: "← Back to cash" });
  const retry = cash.getByRole("button", { name: "Try again" });
  const picker = page.getByRole("combobox", { name: "History example" });
  const choose = examplePicker(page, picker);
  const capture = async (state: string, area = cash) => {
    const out = process.env.KEEL_CASH_JOURNEY_REVIEW_DIR;
    if (!out) return;
    await page.evaluate(() => document.fonts.ready);
    if (state === "accounts")
      await page.screenshot({
        path: join(out, "entry-" + testInfo.project.name + ".png"),
        scale: "css",
        animations: "disabled",
      });
    await area.screenshot({
      style: ".topbar, .mobile-nav { visibility: hidden !important; }",
      path: join(out, state + "-" + testInfo.project.name + ".png"),
      animations: "disabled",
      scale: "css",
    });
  };
  await expect(savings).toBeVisible();
  await capture("accounts");
  await capture("controls", picker);
  await choose("Older page fails once");
  await savings.press("Enter");
  await page.clock.runFor(cashHistoryMs);
  await expect(cash.getByText("Latest 5 of 12 entries")).toBeVisible();
  await capture("recent");
  await full.press("Enter");
  await expect(back).toBeFocused();
  await page.clock.runFor(cashHistoryMs);
  await expect(cash.getByText("1–10 of 12 entries")).toBeVisible();
  const latestChange = cash
    .getByRole("list", { name: "Recorded balance history" })
    .getByRole("listitem")
    .first();
  await expect(latestChange.getByRole("definition")).toHaveText([
    "$81,000.00",
    "$82,400.00",
  ]);
  await capture("full");
  const older = cash.getByRole("button", { name: "Older", exact: true });
  await older.click();
  await page.clock.runFor(cashHistoryMs);
  await expect(cash).toContainText(
    "Older entries could not be loaded. Showing 1–10 of 12 entries.",
  );
  await capture("failure");
  await retry.press("Enter");
  await page.clock.runFor(cashHistoryMs);
  await expect(cash.getByText("11–12 of 12 entries")).toBeVisible();
  await expect(cash.getByText("First recorded balance")).toBeVisible();
  await expect(older).toBeDisabled();
  await back.press("Enter");
  await expect(full).toBeFocused();
  await savings.click();
  await cash.getByRole("button", { name: /Capital One.*Checking/ }).click();
  await page.clock.runFor(cashHistoryMs);
  await expect(cash.getByText("First recorded balance")).toBeVisible();
  await expect(cash.getByText("Latest 5 of 12 entries")).toHaveCount(0);
  await choose("Recent history fails once");
  await savings.click();
  await page.clock.runFor(cashHistoryMs);
  await expect(cash).toContainText("Balance history could not be loaded.");
  await retry.click();
  await page.clock.runFor(cashHistoryMs);
  await expect(full).toBeFocused();
  await expect(cash.getByText("Latest 5 of 12 entries")).toBeVisible();
  await choose("No recorded history");
  await savings.click();
  await page.clock.runFor(cashHistoryMs);
  await expect(cash.getByText("No recorded balance history.")).toBeVisible();
  await capture("empty");
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
});

test("Planning baseline refreshes routine changes and preserves the selected overlap decision on retry", async ({
  page,
}, testInfo) => {
  await page.clock.install();
  const capture = async (state: string, area?: Locator) => {
    const out = process.env.KEEL_BASELINE_JOURNEY_REVIEW_DIR;
    if (!out) return;
    await page.evaluate(() => document.fonts.ready);
    await (area ?? page).screenshot({
      path: join(out, state + "-" + testInfo.project.name + ".png"),
      scale: "css",
      animations: "disabled",
    });
  };
  const choose = async (name: string) => {
    await page.getByRole("combobox", { name: "Example scenario" }).click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  const finished = page.getByText(
    /Your financial independence plan now counts/,
  );
  await page.goto("/ui/#journeys/baseline-refresh");
  await expect(page.getByText("Shipped", { exact: true })).toBeVisible();
  await page.clock.runFor(baselineRefreshMs);
  await expect(finished).toContainText("$263,000.00");
  await expect(page.locator(".portfolio-baseline-review")).toHaveCount(0);
  await capture("routine");
  await choose("Interrupted price update");
  await page.clock.runFor(baselineRefreshMs);
  const retry = page.getByRole("button", { name: "Retry automatic update" });
  await expect(retry).toBeVisible();
  await capture("refresh-error", page.locator(".portfolio-baseline--error"));
  await retry.press("Enter");
  await page.clock.runFor(baselineRefreshMs);
  await expect(finished).toContainText("$263,000.00");

  const inspect = page.getByRole("link", {
    name: "Inspect a source that needs review",
  });
  await inspect.click();
  await expect(page).toHaveURL(/#journeys\/baseline-exceptions$/);
  // The hash changes before React mounts the next example and its timer.
  await expect(inspect).toBeHidden();
  await page.clock.runFor(baselineRefreshMs);
  const queue = page.getByRole("region", {
    name: /sources? needs? your decision/,
  });
  await expect(
    queue.getByRole("heading", { name: "1 source needs your decision" }),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Example scenario" }),
  ).toHaveText("New savings account");
  await expect(queue).toContainText("$3,250,000.00");
  await capture("queue", queue);
  await queue.getByRole("button", { name: "Review Everyday Savings" }).click();
  await page
    .getByLabel("Cash held elsewhere", { exact: true })
    .fill("23,000.00");
  await expect(
    page.getByText("$262,000.00 → $265,000.00", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Include account balance" }).click();
  await expect(finished).toContainText("$265,000.00");
  await choose("New report during review");
  await page.clock.runFor(baselineRefreshMs);
  await adjustOverlappingCash(page);
  const selected = page.getByRole("region", { name: "Everyday Savings" });
  await capture("cash", selected);
  const save = selected.getByRole("button", {
    name: "Include account balance",
  });
  await save.click();
  await expect(selected).toContainText(
    "Your decision wasn’t saved. The portfolio or forecast changed.",
  );
  await expect(
    selected.getByLabel("Cash held elsewhere", { exact: true }),
  ).toHaveValue("20,000.00");
  await capture("save-error", selected);
  await expect(save).toHaveCount(0);
  await expect(
    selected.getByRole("button", { name: "Reload latest values" }),
  ).toBeVisible();
  // The conflict control reloads the document. Wait for the new example
  // to mount before advancing its independent synthetic refresh.
  await Promise.all([
    page.waitForEvent("load").then(async () => {
      await page.getByRole("combobox", { name: "Example scenario" }).waitFor();
      await page.clock.runFor(baselineRefreshMs);
    }),
    reviewUpdatedCash(page),
  ]);
  await save.click();
  await page.reload();
  await expect(
    queue.getByRole("heading", { name: "1 source needs your decision" }),
  ).toBeVisible();
  await expect(
    queue.getByRole("button", { name: "Review Everyday Savings" }),
  ).toHaveCount(0);
  await queue.getByRole("button", { name: "Review NVIDIA (NVDA)" }).click();
  await expect(
    page.getByText("$264,000.00 → $263,000.00", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Decide later" }).click();
  await expect(
    queue.getByRole("button", { name: "Review NVIDIA (NVDA)" }),
  ).toBeVisible();

  await choose("Two NVIDIA (NVDA) records");
  await page.clock.runFor(baselineRefreshMs);
  await queue
    .getByRole("button", { name: "Review NVIDIA common stock (NVDA)" })
    .click();
  const holding = page.getByRole("region", {
    name: "NVIDIA common stock (NVDA)",
  });
  await expect(holding).toContainText("same account or ownership scope");
  await expect(
    holding.getByText("$263,000.00 → $263,750.00", { exact: true }),
  ).toBeVisible();
  await capture("holding", holding);
  await holding
    .getByRole("button", { name: "Include as separate source" })
    .click();
  await queue.getByRole("button", { name: "Review NVIDIA (NVDA)" }).click();
  await expect(
    page.getByText("$263,750.00 → $262,750.00", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Remove from plan" }).click();
  await expect(finished).toContainText("$262,750.00");
  await expect(
    page.getByRole("heading", { name: "NVIDIA records reviewed" }),
  ).toBeVisible();
  await expect(page.getByText(/Decide whether the two records/)).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    )
    .toBe(true);
});

test("Observed burn capture keeps draft, save and later reviewed drift distinct", async ({
  page,
}) => {
  await page.goto("/ui/#journeys/observed-burn");
  await expect(page.getByText("Shipped", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Scenarios", exact: true, level: 1 }),
  ).toBeVisible();
  await expectBurnPlanFollowUp(page, async () => {
    await page
      .getByRole("button", { name: "Compare spending in Overview" })
      .click();
    await expect(
      page.getByRole("region", { name: "Overview capture" }),
    ).toBeFocused();
  });
  await expect(
    page.getByRole("region", { name: "Scenarios capture" }),
  ).toBeFocused();
  await page.reload();
  await expectEditedBurnDraftKeepsItsOwnVersion(page);
});

test("Switch changes display precision with touch and keyboard", async ({
  page,
}, info) => {
  const { savingReviewImages } = await import("./stable-capture");
  const { strictEqual } = await import("node:assert");
  await page.goto("/ui/#forms?component=Switch");
  const example = page
    .locator('.catalogue-example[data-components~="Switch"]')
    .first();
  const exact = example.getByRole("switch", { name: "Exact figures" });
  const off = example.getByRole("switch", { name: "Show history" });
  const on = example.getByRole("switch", { name: "Show totals" });
  await expect(off).toBeDisabled();
  await expect(off).not.toBeChecked();
  await expect(on).toBeDisabled();
  await expect(on).toBeChecked();
  const track = exact.locator(".keel-switch__track");
  const thumbSide = () =>
    track.evaluate((el) => {
      const bounds = el.getBoundingClientRect();
      const thumb = el.firstElementChild!.getBoundingClientRect();
      return thumb.left + thumb.width / 2 < bounds.left + bounds.width / 2
        ? "left"
        : "right";
    });
  await expect(exact).not.toBeChecked();
  prove(
    info,
    "The compact precision switch has a permanent outline",
    "Only the browser can resolve the switch track's visible outline",
    await track.evaluate((el) => getComputedStyle(el).outlineStyle),
    "solid",
    (outline) => strictEqual(outline, "none"),
  );
  await expect(track).toHaveCSS("border-top-style", "none");
  expect(await thumbSide()).toBe("left");
  expect(
    await exact.evaluate((el) => el.getBoundingClientRect().height),
  ).toBeGreaterThanOrEqual(44);

  await tabToControl(page, exact, 50);
  await expect(exact).toBeInViewport();
  await expect(exact).not.toHaveCSS("outline-style", "none");
  await example.evaluate((el) => el.scrollIntoView({ block: "center" }));
  if (savingReviewImages())
    await page.screenshot({
      path: info.outputPath("switch.png"),
      scale: "css",
      animations: "disabled",
    });
  await page.keyboard.press("Space");
  await expect(exact).toBeChecked();
  await expect.poll(thumbSide).toBe("right");
  await expect(example).toContainText("$31,215.47");
  await page.emulateMedia({ reducedMotion: "reduce", forcedColors: "active" });
  await expect(track.locator("span")).toHaveCSS("transition-duration", "0s");
  if (info.project.name === "mobile-chromium") await track.tap();
  else await exact.click({ position: { x: 8, y: 20 } });
  await expect(exact).not.toBeChecked();
  await expect.poll(thumbSide).toBe("left");
  await expect(example).toContainText("$31.2K");
});

test("Runway journey carries a draft across sections and reopens isolated copies", async ({
  page,
}, info) => {
  const { savingReviewImages } = await import("./stable-capture");
  const { strictEqual } = await import("node:assert");
  const app = page.getByRole("region", { name: "Runway capture" });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const input = (name: string) =>
    app.getByRole("textbox", { name, exact: true });
  const stats = app.locator(".runway-stats");
  async function section(label: string, id: string) {
    const tab = app.getByRole("tab", { name: label, exact: true });
    if (await tab.isVisible()) await tab.click();
    else {
      await app.getByRole("combobox", { name: "Runway section" }).click();
      await page.getByRole("option", { name: new RegExp("^" + label) }).click();
    }
    await expect(page).toHaveURL(new RegExp("#journeys/" + id + "$"));
  }
  async function capture(state: string, focus?: Locator) {
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBe(true);
    if (!savingReviewImages()) return;
    await page.evaluate(() => document.fonts.ready);
    if (focus)
      await focus.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.screenshot({
      path: info.outputPath("j-" + state + ".png"),
      scale: "css",
      animations: "disabled",
    });
  }
  await page.goto("/ui/#journeys");
  await page
    .getByRole("searchbox", { name: "Search journeys" })
    .fill("How long is my runway");
  const route = page.locator(
    '.discovery-step[href="#journeys/runway-holdings"]',
  );
  await expect(route).toBeVisible();
  const covers = page.locator('.discovery-step[href^="#journeys/runway"] img');
  await expect(covers).toHaveCount(4);
  await covers.evaluateAll((images) =>
    Promise.all(images.map((image) => (image as HTMLImageElement).decode())),
  );
  await capture("discovery");
  await route.click();
  const exact = app.getByRole("switch", { name: "Exact figures" });
  await expect(exact).not.toBeChecked();
  const tables = app.locator("table.runway-values:visible");
  await expect(tables.first()).toContainText("3.2K");
  await capture("holdings", tables.first());
  await exact.click();
  await expect(tables.first()).toContainText("$354,332.99");
  await capture("precise", tables.first());
  await app.getByRole("link", { name: "Scenarios", exact: true }).click();
  const entry = page.getByRole("link", { name: "Plan long-term runway" });
  await capture("entry", entry);
  await entry.click();
  await expect(stats).toContainText("$930,511.95");
  // $94k in cash less $12k rent and four $7k monthly bills leaves $54k.
  // The first sale must refill to $100k, not merely cover the next bill.
  prove(
    info,
    "The journey opens with a different first sale from the saved example",
    "Only the browser checks which simulated result the linked journey displays",
    await stats.getByText("$46,000", { exact: true }).innerText(),
    "$6,000",
    (v) => strictEqual(v, "$46,000"),
  );
  await capture("summary");
  await capture("policy", input("Refill to"));
  const chart = app.getByRole("application", { name: "2027 month-end cash" });
  await expect(chart).toBeVisible();
  await capture("cash", chart);
  await input("Refill to").fill("50000");
  await expect(
    app.getByText(/Use at least the minimum cash balance/).first(),
  ).toBeVisible();
  await capture("invalid", input("Refill to"));
  await input("Refill to").fill("112000");
  await section("Spending", "runway-spending");
  await capture("spending", button("Edit Groceries"));
  await button("Edit Rent").click();
  await app.getByLabel("Currency", { exact: true }).click();
  await page.getByLabel("Find a currency", { exact: true }).fill("EUR");
  await page.getByRole("option", { name: /^EUR / }).click();
  await expect(input("EUR per US dollar")).toHaveValue("0.8");
  await expect(app.getByText(/Example rate ·/)).toBeVisible();
  await input("Annual rent (EUR)").fill("9600");
  await expect(app.getByText(/EUR 9.6K ≈ \$12K each January/)).toBeVisible();
  await capture("conversion", input("Annual rent (EUR)"));
  await button("Close Rent").click();
  await expect(input("EUR per US dollar")).toHaveCount(0);
  await section("Companies", "runway-companies");
  await input("Northstar annual growth").fill("7");
  await capture("growth", input("Northstar annual growth"));
  await button("Preview runway").click();
  await expect(stats).toContainText("$58,000");
  await capture("edited");
  await button("Fail next save").click();
  await input("Scenario name").fill("Alternate reserve");
  await button("Save scenario").click();
  await expect(button("Retry save")).toBeEnabled();
  await capture("failed", button("Retry save"));
  await button("Retry save").click();
  await expect(app.getByText(/Scenario saved and reopened/)).toBeVisible();
  await capture("saved");
  await button("Saved scenarios (2)").click();
  const open = async (name: string) => {
    await app
      .locator(".record-row")
      .filter({ hasText: name })
      .getByRole("button", { name: "Open" })
      .click();
  };
  await open("Runway demo");
  await expect(stats).toContainText("$46,000");
  await open("Alternate reserve");
  await expect(stats).toContainText("$58,000");
  await expect(input("Northstar annual growth")).toHaveValue("7");
  await section("Spending", "runway-spending");
  await expect(app.getByText(/EUR 9.6K ≈ \$12K each January/)).toBeVisible();
  await button("Restart walkthrough").click();
  await expect(button("Saved scenarios (1)")).toBeVisible();
  await expect(stats).toContainText("$46,000");
});

test("keeps the default pin through a failed update and a simulated rebase", async ({
  page,
}, info) => {
  const { savingReviewImages } = await import("./stable-capture");
  async function choose(name: string, option: string) {
    await page.getByRole("combobox", { name, exact: true }).click();
    await page.getByRole("option", { name: new RegExp("^" + option) }).click();
  }
  async function spending() {
    const tab = page.getByRole("tab", { name: "Spending", exact: true });
    if (await tab.isVisible()) await tab.click();
    else await choose("Runway section", "Spending");
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBe(true);
  }
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const image = async (state: string) => {
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBe(true);
    if (savingReviewImages()) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        path: info.outputPath("versions-" + state + ".png"),
        scale: "css",
        animations: "disabled",
      });
    }
  };
  await page.goto("/ui/#journeys/runway/versions");
  await expect(button("Set as default")).toBeEnabled();
  await image("initial");
  await button("Set as default").click();
  await expect(
    page.getByText("Default scenario", { exact: true }),
  ).toBeVisible();
  await button("Compare baselines").click();
  await choose("Compare with", "2031-01-28");
  await expect(page.getByText("Updated marks")).toBeVisible();
  await page
    .getByText("Updated marks")
    .evaluate((el) => el.scrollIntoView({ block: "center" }));
  await image("marks");
  await choose("Compare with", "2031-02-28");
  await expect(page.getByText("Updated marks")).toHaveCount(0);
  await page
    .getByText("Rebased draft")
    .evaluate((el) => el.scrollIntoView({ block: "center" }));
  await expect(page.getByText(/snapshot changed/).first()).toBeVisible();
  await image("compare");
  await button("Rebase as draft").click();
  await expect(page.getByText("Unsaved draft", { exact: true })).toBeVisible();
  await expect(page.getByText(/Valuation 2031-02-28/)).toBeVisible();
  await nameDraftIntoView();
  await image("rebase");
  async function nameDraftIntoView() {
    await page
      .getByRole("textbox", { name: "Scenario name" })
      .evaluate((el) => el.scrollIntoView({ block: "center" }));
  }
  await button("Discard draft").click();
  await button("Edit scenario").click();
  const name = page.getByRole("textbox", { name: "Scenario name" });
  await name.fill("Revised growth");
  await choose("Simulate save", "Connection failure");
  await button("Save updated version").click();
  await expect(page.getByText(/Save failed/)).toBeVisible();
  await expect(name).toHaveValue("Revised growth");
  await nameDraftIntoView();
  await image("failure");
  await choose("Simulate save", "Pause while saving");
  await button("Retry save").click();
  await expect(name).toBeDisabled();
  await expect(page.getByText(/Save failed/)).toHaveCount(0);
  await nameDraftIntoView();
  await image("pending");
  await button("Finish simulated save").click();
  await expect(page.getByText(/Revised growth · baseline/)).toBeVisible();
  await image("updated");
  await button("Reopen Runway").click();
  const heading = page.getByText(/Steady growth · baseline/);
  await expect(heading).toBeVisible();
  prove(
    info,
    "A draft replaces the pinned default",
    "The user-facing walkthrough must reopen the selected version",
    await name.inputValue(),
    "Revised growth",
    (text) => {
      checkName(text, "Steady growth");
    },
  );
  await button("Duplicate").click();
  await expect(name).toHaveValue("Steady growth copy");
  await spending();
  await page
    .getByRole("checkbox", { name: "Hold to end without diversification" })
    .click();
  await page.getByRole("textbox", { name: "Months to diversify" }).fill("0");
  await button("Preview runway").click();
  await button("Compare baselines").click();
  await choose("Compare with", "2031-01-28");
  // Savings plus net proceeds cover 63 full payments, then fall short in July.
  await expect(
    page.locator(".record-row").filter({ hasText: "Valuation date" }),
  ).toContainText("Jul 31, 2036");
  await button("Rebase as draft").click();
  await expect(button("Save scenario")).toBeVisible();
  await expect(button("Save updated version")).toHaveCount(0);
  await button("Discard draft").click();
  await button("Empty example").click();
  await expect(name).toHaveValue("");
  await expect(
    page.getByRole("button", { name: "Saved scenarios (0)" }),
  ).toBeEnabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await image("empty");
  await spending();
  await page.getByRole("textbox", { name: "Duration in months" }).fill("0");
  await button("Preview runway").click();
  await expect(
    page.getByText("Enter at least one month under Spending."),
  ).toBeVisible();
  await page
    .getByText("Enter at least one month under Spending.")
    .scrollIntoViewIfNeeded();
  await page
    .getByRole("heading", { name: "Runway", exact: true })
    .evaluate((el) => el.scrollIntoView({ block: "center" }));
  await image("invalid");
});

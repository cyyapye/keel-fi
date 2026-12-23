import { expect, catalogueTest as test } from "./api-mocked-test";
import { expectWatchUnreadEmpty } from "./ui-catalogue-controls";

// The catalogue simulates a save locally. Run its real callback in the
// browser, after any pending-state assertions, without waiting on wall time.
const priceSaveMs = 600;
test.beforeEach(async ({ page }) => {
  await page.clock.install();
});

test(
  "named IPO reviews start at the first close independently of Watch progress",
  { tag: "@mobile-only" },
  async ({ page }) => {
    const index = "/ui/#journeys?q=IPO";
    const review = page.getByRole("heading", { name: "Valuation source" });
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    const link = (name: RegExp) => page.getByRole("link", { name });
    await page.goto("/ui/#journeys");
    await link(/^Start from Portfolio Watch/).click();
    await expect(button("Decisions (0)")).toBeVisible();
    await page.goBack();
    await page.getByRole("searchbox", { name: "Search journeys" }).fill("IPO");
    await link(/^IPO listing · Review valuation/).press("Enter");
    await expect(review).toBeVisible();
    await expect(
      page.getByRole("table", { name: "Position values" }),
    ).toContainText("Grove SPV");
    await expect(
      page.getByText("$50/share", { exact: false }).first(),
    ).toBeVisible();
    await page.reload();
    await expect(review).toBeVisible();
    // Component references must also open the named example with an unfinished
    // Watch walkthrough. Return to the thumbnail before continuing its own path.
    await link(/^Select$/)
      .first()
      .click();
    const card = page
      .locator('.catalogue-example[data-components~="Select"]')
      .first();
    await card
      .getByRole("link", {
        name: "IPO listing · Review from Watch",
        exact: true,
      })
      .click();
    await expect(review).toBeVisible();
    await expect(
      page.getByText("$50/share", { exact: false }).first(),
    ).toBeVisible();
    await page.goBack();
    await page.goBack();
    await expect(review).toBeVisible();
    await button("Follow CDR for 2 positions").click();
    await page.clock.runFor(priceSaveMs);
    await expect(
      page.getByRole("heading", { name: "Holdings", exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByText("$7.7K", { exact: false }).first(),
    ).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/#journeys\?q=IPO$/);
    // The real in-journey link still requires a close.
    await page.goto("/ui/#journeys/closing-price-watch-review");
    await expect(page).toHaveURL(/#journeys\/closing-price-watch-decisions$/);
    await button("Preview first close").click();
    await link(/^Review valuation for Cedar Robotics$/).click();
    await button("Follow CDR for 2 positions").click();
    await page.clock.runFor(priceSaveMs);
    await expect(button("Decisions (0)")).toBeVisible();
    await link(/^View Holdings$/).click();
    await button("Preview next trading day").click();
    await expect(
      page.getByText("$52/share", { exact: false }).first(),
    ).toBeVisible();
    await page.goto(index);
    // A copied or modified-click URL must carry the same isolated entry.
    const named = link(/^IPO listing · Review from Watch/);
    const path = await named.getAttribute("href");
    expect(path).toBeTruthy();
    await page.goto("/ui/" + path);
    await expect(review).toBeVisible();
    await expect(
      page.getByText("$50/share", { exact: false }).first(),
    ).toBeVisible();
    await button("Follow CDR for 2 positions").click();
    await page.clock.runFor(priceSaveMs);
    await expect(button("Decisions (0)")).toBeVisible();
    await page.goto("/ui/#journeys/closing-price");
    await page.reload();
    await page
      .getByRole("button", { name: /Cedar Robotics.*2 positions/ })
      .click();
    await expect(
      page.getByText("$52/share", { exact: false }).first(),
    ).toBeVisible();
    await expect(
      link(/^Change source for both Cedar Robotics positions$/),
    ).toBeVisible();
  },
);

test("one exposure decision applies each close to both SPVs", async ({
  page,
}) => {
  await page.goto("/ui/#journeys/closing-price");
  const company = page.getByRole("button", {
    name: /Cedar Robotics.*2 positions/,
  });
  await expect(
    page.getByRole("heading", { name: "Holdings", exact: true }),
  ).toBeVisible();
  await expect(company).toHaveAttribute("aria-expanded", "false");
  const companyBox = await company.boundingBox();
  const indicator = await company
    .locator(".exposure-group__indicator")
    .boundingBox();
  expect(indicator!.y).toBeGreaterThanOrEqual(companyBox!.y);
  expect(indicator!.y + indicator!.height).toBeLessThanOrEqual(
    companyBox!.y + companyBox!.height,
  );
  const review = page.getByRole("link", {
    name: /^Review valuation\b/,
  });
  await expect(company).toContainText("1 estimate");
  const approve = page.getByRole("button", {
    name: "Follow CDR for 2 positions",
  });
  const pendingReview = page.getByRole("link", {
    name: "Review valuation for Cedar Robotics",
    exact: true,
  });
  await expect(pendingReview).toBeVisible();
  const holdingsBounds = (await company.boundingBox())!;
  await pendingReview.hover();
  await expect(pendingReview).toHaveCSS("text-decoration-line", "none");
  await company.focus();
  await page.keyboard.press("Tab");
  await expect(pendingReview).toBeFocused();
  await expect(pendingReview).toHaveCSS("outline-style", "solid");
  await page.keyboard.press("Enter");
  await expect(approve).toBeVisible();
  await page.getByRole("link", { name: "Back to Holdings" }).click();
  await expect(company).toHaveAttribute("aria-expanded", "false");
  await expect(pendingReview).toBeVisible();
  await company.focus();
  await page.keyboard.press("Enter");
  const exposure = page.getByRole("region", { name: "Exposure valuation" });
  const grove = exposure.getByRole("listitem").filter({ hasText: "Grove SPV" });
  const summit = exposure
    .getByRole("listitem")
    .filter({ hasText: "Summit SPV" });
  await expect(approve).toBeHidden();
  for (const name of ["Grove SPV", "Summit SPV"]) {
    const open = exposure.getByRole("link", { name: `Open ${name}` });
    await open.press("Enter");
    const position = page.getByRole("region", { name, exact: true });
    await expect(
      position.getByRole("heading", { name, exact: true }),
    ).toBeVisible();
    await expect(
      position.getByRole("heading", { name: "Valuation", exact: true }),
    ).toBeFocused();
    await expect(
      position.getByRole("region", { name: "Position summary" }),
    ).toContainText(name);
    await expect(
      position.getByText("CDR closing price (reference)", { exact: true }),
    ).toBeVisible();
    if (name === "Summit SPV")
      await expect(position.getByText(/Class A shares/)).toHaveCount(0);
    await expect(approve).toBeHidden();
    await page.goBack();
    await expect(company).toHaveAttribute("aria-expanded", "true");
    await expect(open).toBeFocused();
  }
  await review.click();
  await expect(
    page.getByRole("heading", { name: "Valuation source" }),
  ).toBeFocused();
  await expect(exposure).toBeHidden();
  const security = page.getByText("CDR · Class A", { exact: true });
  await expect(security).toBeVisible();
  const affected = page.getByRole("table", { name: "Position values" });
  const tableBounds = (await affected.boundingBox())!;
  expect(tableBounds.x).toBeCloseTo(holdingsBounds.x, 0);
  expect(tableBounds.width).toBeCloseTo(holdingsBounds.width, 0);
  await expect(affected.getByRole("columnheader").nth(1)).toHaveText(
    "Current sources",
  );
  await expect(affected.getByRole("columnheader").last()).toContainText(
    "Estimated at close",
  );
  for (const [position, close] of [
    ["Grove SPV", "$5,000"],
    ["Summit SPV", "$2,700"],
  ] as const) {
    await expect(
      affected
        .getByRole("row", { name: new RegExp(position) })
        .getByRole("cell")
        .last(),
    ).toContainText(close);
  }
  const select = page.getByRole("combobox", { name: "Source for 2 positions" });
  const choose = async (name: string) => {
    await select.click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  await expect(
    affected.getByRole("row", { name: /Summit SPV/u }),
  ).toContainText("Tracks the % change in CDR");
  await choose("Keep current sources");
  const keep = page.getByRole("button", {
    name: "Keep sources for 2 positions",
  });
  await keep.click();
  await page.clock.runFor(priceSaveMs);
  await expect(company).toBeFocused();
  await expect(pendingReview).toHaveCount(0);
  await company.click();
  await expect(review).toBeHidden();
  await company.click();
  await expect(grove).toContainText("$4K");
  await expect(summit).toContainText("$2.7K");
  const reopenReview = exposure.getByRole("link", {
    name: "Review valuation",
    exact: true,
  });
  await reopenReview.hover();
  await expect(reopenReview).toHaveCSS("text-decoration-line", "none");
  await reopenReview.click();
  await choose("Follow CDR closes");
  await approve.click();
  await page.clock.runFor(priceSaveMs);
  await expect(company).toHaveAttribute("aria-expanded", "true");
  await expect(grove).toContainText("$5K");
  await expect(summit).toContainText("$2.7K");
  await expect(company).toContainText("$7.7K");
  await expect(exposure.getByText("$50/share · Jun 2, 2026")).toBeVisible();
  await expect(review).toBeHidden();
  await grove.getByRole("link").click();
  const valuation = page.getByRole("region", {
    name: "Valuation",
    exact: true,
  });
  const gpMark = valuation
    .getByRole("article", { name: "Latest GP mark", exact: true })
    .filter({ hasText: "Grove SPV" });
  const closingPrice = valuation
    .getByRole("article", { name: "CDR closing price", exact: true })
    .filter({ hasText: "$50/share" });
  await expect(valuation).toContainText(
    "100 Class A shares at CDR’s closing price",
  );
  await expect(closingPrice).toContainText("Jun 2, 2026 · Demo Exchange");
  await expect(gpMark).toContainText("$40/share");
  await expect(gpMark).toContainText("May 29, 2026");
  await page.getByRole("button", { name: "Preview next GP mark" }).click();
  await expect(gpMark).toContainText("$42/share");
  await expect(gpMark).toContainText("Jun 3, 2026");
  await expect(closingPrice).toContainText("Jun 2, 2026");
  await expect(valuation).toContainText("$5,000");
  await page.getByRole("link", { name: "Back to Holdings" }).click();
  await expect(company).toContainText("$7.7K");
  await expect(review).toBeHidden();
  await summit.getByRole("link").click();
  const gpEstimate = valuation
    .getByRole("article", { name: "Latest GP estimate", exact: true })
    .filter({ hasText: "Summit SPV" });
  await expect(gpEstimate).toContainText("$2,700");
  await expect(gpEstimate).toContainText("May 29, 2026");
  await page.getByRole("link", { name: "Back to Holdings" }).click();
  await page.getByRole("button", { name: "Preview next trading day" }).click();
  await expect(grove).toContainText("$5.2K");
  await expect(summit).toContainText("$2.8K");
  await expect(company).toContainText("$8K");
  await summit.getByRole("link").click();
  await expect(valuation.locator(".holding-value-amount")).toHaveText(
    "≈$2,808.00",
  );
  await page.getByRole("link", { name: "Back to Holdings" }).click();
  await expect(exposure.getByText("$52/share · Jun 3, 2026")).toBeVisible();
  await expect(company).toContainText("2 estimates");
  await expect(approve).toBeHidden();
  await grove.getByRole("link").click();
  await expect(valuation).toContainText("$5,200");
  await expect(valuation).toContainText("$52/share");
  await expect(gpMark).toContainText("$42/share");
  await page.getByRole("link", { name: "Back to Holdings" }).click();
  const changeSource = exposure.getByRole("link", {
    name: "Change source for both Cedar Robotics positions",
    exact: true,
  });
  await changeSource.click();
  await expect(security).toBeVisible();
  await expect(affected.getByRole("columnheader").nth(1)).toContainText(
    "Estimated at close",
  );
  await expect(affected.getByRole("columnheader").last()).toHaveText(
    "Prior sources",
  );
  await expect(
    affected.getByRole("row", { name: /Total/ }).getByRole("cell"),
  ).toHaveText(["$8,008", "$6,700"]);
  await approve.click();
  await page.clock.runFor(priceSaveMs);
  await expect(company).toContainText("$8K");
  await expect(exposure.getByText("$52/share · Jun 3, 2026")).toBeVisible();
  await expect(review).toHaveCount(0);
  await changeSource.click();
  await choose("Restore prior sources");
  await page
    .getByRole("button", { name: "Restore sources for 2 positions" })
    .click();
  await page.clock.runFor(priceSaveMs);
  await expect(company).toContainText("$6.7K");
  await expect(company).toContainText("1 estimate");
  await expect(pendingReview).toHaveCount(0);
  await expect(
    exposure.getByRole("link", { name: "Review valuation", exact: true }),
  ).toBeVisible();
  await reopenReview.click();
  await choose("Follow CDR closes");
  await approve.click();
  await page.clock.runFor(priceSaveMs);
  await expect(summit).toContainText("$2.7K");
  await expect(company).toContainText("$7.9K");
});

test("an IPO filing is news and one Watch decision resolves both Holdings estimates", async ({
  page,
  isMobile,
}) => {
  const headlineSize = isMobile ? "18px" : "19px";
  await page.goto("/ui/#journeys");
  await page.getByRole("link", { name: "Start from Portfolio Watch" }).click();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const link = (name: string) => page.getByRole("link", { name, exact: true });
  const chip = link("Review valuation for Cedar Robotics");
  const company = page.getByRole("button", {
    name: /Cedar Robotics.*2 positions/,
  });
  const position = (name: string) =>
    page
      .getByRole("list", { name: "Positions in Cedar Robotics" })
      .getByRole("listitem")
      .filter({ hasText: name });
  const watch = page.getByRole("region", { name: "Watch updates" });
  const watchTitle = watch.getByRole("heading", {
    name: "Portfolio Watch",
    level: 1,
  });
  await expect(watchTitle).toBeVisible();
  await expect(
    watch.getByText("Public news and updates for your private holdings."),
  ).toBeVisible();
  await expect(
    watch.getByRole("heading", { name: "Unread news", level: 2 }),
  ).toBeVisible();
  await expect(button("Unread (1)")).toHaveAttribute("aria-pressed", "true");
  const filing = page.getByRole("article", {
    name: "Cedar Robotics files for an IPO",
  });
  const headline = filing.getByRole("link", {
    name: "Cedar Robotics files for an IPO",
  });
  await expect(
    filing.getByRole("heading", {
      name: "Cedar Robotics files for an IPO",
      level: 3,
    }),
  ).toBeVisible();
  await expect(headline).toHaveCSS("font-size", headlineSize);
  await expect(headline).toHaveCSS("text-decoration-line", "underline");
  await expect(filing).toContainText("Filed May 12, 2026");
  await expect(
    filing.getByRole("link", { name: /review valuation/i }),
  ).toHaveCount(0);
  const [source] = await Promise.all([
    page.waitForEvent("popup"),
    headline.click(),
  ]);
  await expect(source).toHaveTitle("Cedar Robotics · Sample Form S-1");
  await expect(
    source.getByText("Sample filing · Fictional company"),
  ).toBeVisible();
  await expect(
    source.getByRole("heading", { name: "Proposed offering" }),
  ).toBeVisible();
  await source.close();
  await expect(button("Unread (1)")).toHaveAttribute("aria-pressed", "true");
  await expect(button("Decisions (0)")).toBeVisible();
  await expect(link("View Holdings")).toHaveCount(0);
  await filing.getByRole("button", { name: "Mark read" }).click();
  await expect(button("Unread (0)")).toBeVisible();
  await expectWatchUnreadEmpty(watch);
  await button("All updates").click();
  await expect(
    watch.getByRole("heading", { name: "All updates", level: 2 }),
  ).toBeVisible();
  await expect(button("All updates")).toBeFocused();
  await expect(headline).toBeVisible();
  await expect(link("View Holdings")).toHaveCount(0);
  await page.goto("/ui/#journeys/closing-price");
  await expect(company).toContainText("$6.7K");
  await expect(chip).toHaveCount(0);
  await link("Portfolio Watch").click();
  await expect(watchTitle).toBeVisible();
  const captureControls = page.getByRole("group", {
    name: "Walkthrough controls",
  });
  await expect(
    captureControls.getByRole("button", { name: "Preview first close" }),
  ).toBeVisible();
  await expect(
    watch.getByRole("button", { name: "Preview first close" }),
  ).toHaveCount(0);
  await button("Preview first close").click();
  await expect(button("Decisions (1)")).toHaveAttribute("aria-pressed", "true");
  const firstClose = watch.getByRole("article", { name: "First public close" });
  await expect(
    firstClose.getByRole("heading", {
      name: "Cedar Robotics closes at $50/share",
      level: 3,
    }),
  ).toHaveCSS("font-size", headlineSize);
  await expect(firstClose).toContainText("Trading date Jun 2, 2026");
  await button("Unread (1)").click();
  await expect(
    firstClose.getByRole("button", { name: /Mark (un)?read/ }),
  ).toHaveCount(0);
  await button("All updates").click();
  await expect(
    firstClose.getByRole("button", { name: /Mark (un)?read/ }),
  ).toHaveCount(0);
  const [quote] = await Promise.all([
    page.waitForEvent("popup"),
    firstClose
      .getByRole("link", { name: "Cedar Robotics closes at $50/share" })
      .press("Enter"),
  ]);
  await expect(quote.getByRole("definition")).toHaveText([
    "Cedar Robotics · CDR · Class A shares",
    "June 2, 2026",
    "$50.00",
  ]);
  await quote.close();
  await expect(button("Decisions (1)")).toBeVisible();
  await button("Decisions (1)").click();
  const watchReview = firstClose.getByRole("link", {
    name: "Review valuation for Cedar Robotics",
  });
  await expect(watchReview).toBeVisible();
  await expect(watchReview).toHaveCSS("border-top-width", "1px");
  await expect(watchReview).toHaveCSS("text-decoration-line", "none");
  await expect(link("View Holdings")).toHaveCount(0);
  await page.goto("/ui/#journeys/closing-price");
  await expect(company).toContainText("$6.7K");
  await expect(chip).toBeVisible();
  await link("Portfolio Watch").click();
  await watchReview.press("Enter");
  await expect(page).toHaveURL(/#journeys\/closing-price-watch-review$/);
  await expect(link("Back to Decisions")).toBeVisible();
  await expect(
    page
      .getByRole("table", { name: "Position values" })
      .locator("tbody")
      .getByRole("row"),
  ).toHaveCount(2);
  await button("Follow CDR for 2 positions").click();
  await page.clock.runFor(priceSaveMs);
  await expect(button("Decisions (0)")).toHaveAttribute("aria-pressed", "true");
  await expect(
    watch.getByRole("heading", { name: "Decisions needed", level: 2 }),
  ).toBeVisible();
  await expect(watchTitle).toBeFocused();
  await expect(
    page.getByText("No decisions needed", { exact: true }),
  ).toBeVisible();
  await link("View Holdings").click();
  await expect(company).toContainText("$7.7K");
  await expect(chip).toHaveCount(0);
  await expect(position("Grove SPV")).toContainText("$5K");
  await expect(position("Summit SPV")).toContainText("$2.7K");
  await expect(position("Grove SPV")).toContainText("Closing-price estimate");
  await expect(position("Summit SPV")).toContainText("Closing-price proxy");
  await page.reload();
  await expect(company).toContainText("$7.7K");
  await expect(chip).toHaveCount(0);
  await button("Preview next trading day").click();
  await expect(position("Grove SPV")).toContainText("$5.2K");
  await expect(position("Summit SPV")).toContainText("$2.8K");
  await link("Portfolio Watch").click();
  await expect(button("Decisions (0)")).toBeVisible();
  await button("All updates").click();
  await expect(filing).toBeVisible();
  await expect(
    page.getByRole("article", { name: "First public close" }),
  ).toContainText("Both positions follow the close");
  await expect(
    firstClose.getByRole("button", { name: "Mark read", exact: true }),
  ).toBeVisible();
  await filing.getByRole("button", { name: "Mark unread" }).click();
  await button("Unread (2)").click();
  await button("Mark 2 updates read").press("Enter");
  await expect(button("Unread (0)")).toBeFocused();
  await page.reload();
  await expectWatchUnreadEmpty(watch);
  // An alternate synthetic issuer has no matching Cedar quote document.
  await page.goto(
    "/ui/?company=Ridge%20Robotics&ticker=RGE#journeys/closing-price-watch-all",
  );
  await expect(
    firstClose.getByRole("heading", {
      name: "Ridge Robotics closes at $50/share",
    }),
  ).toBeVisible();
  await expect(firstClose.getByRole("heading").getByRole("link")).toHaveCount(
    0,
  );
  await expect(
    watch.getByRole("link", { name: "Sample IPO filing · Cedar Robotics" }),
  ).toHaveAttribute("href", "/ui/sources/cedar-robotics-s1.html");
});

test(
  "GP marks respect the source selected for each position",
  { tag: "@desktop-only" },
  async ({ page }) => {
    const company = page.getByRole("button", {
      name: /Cedar Robotics.*positions/,
    });
    const pending = page.getByRole("link", {
      name: "Review valuation for Cedar Robotics",
    });
    const position = (name: string) =>
      page
        .getByRole("list", { name: "Positions in Cedar Robotics" })
        .getByRole("listitem")
        .filter({ has: page.getByRole("link", { name: "Open " + name }) });
    const next = page.getByRole("button", { name: "Preview next GP mark" });
    await page.goto("/ui/#journeys/gp-separate");
    await company.click();
    await expect(pending).toHaveCount(0);
    await expect(position("Grove SPV")).toContainText("GP report · $40/share");
    await expect(position("Summit SPV")).toContainText("GP report · $45/share");
    for (const [scenario, expected] of [
      ["Followed GP mark", "$2.5K"],
      ["One-time GP proxy", "$2.4K"],
    ]) {
      await page
        .getByRole("combobox", { name: "Walkthrough scenario" })
        .click();
      await page.getByRole("option", { name: scenario!, exact: true }).click();
      await expect(
        page.getByRole("combobox", { name: "Walkthrough scenario" }),
      ).toHaveText(scenario!);
      await next.press("Enter");
      const restart = page.getByRole("button", { name: "Restart walkthrough" });
      await expect(restart).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(next).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(pending).toHaveCount(0);
      await expect(position("Grove SPV")).toContainText("$4K");
      await expect(position("Summit SPV")).toContainText(expected!);
      const open = position("Summit SPV").getByRole("link");
      await open.click();
      const detail = page.getByRole("region", {
        name: "Summit SPV",
        exact: true,
      });
      await expect(
        detail.getByRole("heading", { name: "Valuation" }),
      ).toBeFocused();
      const summary = detail.getByRole("region", { name: "Position summary" });
      const follows = scenario === "Followed GP mark";
      await expect(summary).toContainText(
        follows ? "≈$2,520.00" : "≈$2,400.00",
      );
      await expect(summary).toContainText(
        follows ? "Follows Grove SPV" : "One-time proxy from Grove SPV",
      );
      await expect(summary).toContainText(
        follows
          ? "60 Class A shares at $42/share · Jun 2, 2026"
          : "60 Class A shares at $40/share · May 29, 2026",
      );
      await expect(
        detail
          .getByRole("article", { name: "Latest source GP mark" })
          .filter({ hasText: "Grove SPV" }),
      ).toContainText("$42/share");
      await page.getByRole("link", { name: "Back to Holdings" }).click();
      await expect(open).toBeFocused();
    }
    await position("Summit SPV").getByRole("link").click();
    await page.getByRole("link", { name: "Edit valuation" }).click();
    await page
      .getByRole("button", { name: "Save source for Summit SPV" })
      .click();
    await page.clock.runFor(priceSaveMs);
    await expect(position("Summit SPV")).toContainText("$2.5K");
  },
);

test("choosing a GP proxy through Holdings prices only the unvalued SPV", async ({
  page,
}) => {
  await page.goto("/ui/#journeys/gp-choice");
  const headerGaps = await page
    .getByRole("heading", { name: "Holdings", exact: true })
    .evaluate((heading) => {
      const titleBounds = heading.getBoundingClientRect();
      return [
        titleBounds.top -
          heading.previousElementSibling!.getBoundingClientRect().bottom,
        heading.nextElementSibling!.getBoundingClientRect().top -
          titleBounds.bottom,
      ];
    });
  // Preserve the shared PageHeader spacing around the embedded Holdings title.
  expect(headerGaps).toEqual([10, 14]);
  const review = page.getByRole("link", {
    name: "Review valuation for Cedar Robotics",
  });
  const company = page.getByRole("button", {
    name: /Cedar Robotics.*3 positions/,
  });
  await expect(company).toContainText("$6.7K");
  await expect(company).toContainText("2 of 3 positions valued");
  await expect(company).toContainText("Known value before carry");
  const exposures = page.getByRole("region", {
    name: "Exposures",
    exact: true,
  });
  const total = exposures.locator(".stat");
  await expect(total).toContainText("Known total");
  await expect(total).toContainText("$6.7K");
  await expect(total).toContainText("1 exposure · 3 positions");
  await exposures.getByRole("tab", { name: "Needs resolution (1)" }).click();
  await expect(
    exposures.getByRole("link", { name: "Open Vale SPV" }),
  ).toBeVisible();
  await exposures.getByRole("tab", { name: "All exposures" }).click();
  await review.click();
  const save = page.getByRole("button", { name: "Save source for Vale SPV" });
  await expect(save).toBeDisabled();
  await page.getByRole("link", { name: "Leave Vale unvalued" }).click();
  await expect(review).toHaveCount(0);
  const vale = page
    .getByRole("list", { name: "Positions in Cedar Robotics" })
    .getByRole("listitem")
    .filter({ hasText: "Vale SPV" })
    .filter({ has: page.getByRole("link", { name: "Open Vale SPV" }) });
  await expect(vale).toContainText("Value unavailable");
  await vale.getByRole("link").click();
  await page.getByRole("link", { name: "Edit valuation" }).click();
  const source = page.getByRole("combobox", { name: "Source", exact: true });
  await source.click();
  await page.getByRole("option", { name: /Summit SPV/ }).click();
  const preview = page
    .getByRole("status")
    .filter({ hasText: "Estimate before carry" });
  await expect(preview).toContainText("$900");
  await expect(preview).toContainText("20 shares × $45/share · May 29");
  await page.getByRole("button", { name: "Preview a failed save" }).click();
  await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await page.clock.runFor(priceSaveMs);
  await expect(page.getByRole("alert")).toContainText(
    "Couldn’t save the price source",
  );
  await expect(page.getByRole("alert")).toHaveCSS("font-weight", "500");
  await expect(source).toContainText("Summit SPV");
  await save.click();
  await page.clock.runFor(priceSaveMs);
  await expect(vale).toContainText("$900");
  await expect(total.locator(".stat__label")).toHaveText("Total");
  await expect(total).toContainText("$7.6K");
  await expect(company).not.toContainText("2 of 3");
  await expect(company).not.toContainText("Known value");
  await page.getByRole("button", { name: "Preview next GP mark" }).click();
  await expect(vale).toContainText("$940");
  await expect(company).toContainText("$7.6K");
  await expect(review).toHaveCount(0);
  await vale.getByRole("link").click();
  await page.getByRole("link", { name: "Edit valuation" }).click();
  await source.click();
  await page.getByRole("option", { name: /Grove SPV/ }).click();
  await expect(preview).toContainText("$800");
  await expect(preview).toContainText("20 shares × $40/share · May 29");
  await save.click();
  await page.clock.runFor(priceSaveMs);
  await expect(vale).toContainText("$800");
  await expect(company).toContainText("$7.5K");
});

test(
  "a bookmarked GP estimate review enters the same IPO decision and retries without losing its selection",
  { tag: "@desktop-only" },
  async ({ page }) => {
    await page.goto("/ui/#journeys/estimate-proxy-review");
    await expect(
      page.getByRole("navigation", { name: "Breadcrumb" }),
    ).toContainText("IPO listing");
    const selector = page.getByRole("combobox", {
      name: "Source for 2 positions",
    });
    await selector.focus();
    await page.keyboard.press("ArrowDown");
    await page.getByRole("option", { name: "Keep current sources" }).click();
    await page.getByRole("button", { name: "Preview a failed save" }).click();
    await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await page.clock.runFor(priceSaveMs);
    await expect(page.getByRole("alert")).toContainText("Couldn’t save");
    await expect(page.getByRole("alert")).toHaveCSS("font-weight", "500");
    await expect(selector).toContainText("Keep current sources");
    await page
      .getByRole("button", { name: "Keep sources for 2 positions" })
      .click();
    await page.clock.runFor(priceSaveMs);
    await expect(page).toHaveURL(/#journeys\/closing-price$/u);
    const scenario = page.getByRole("combobox", {
      name: "Walkthrough scenario",
    });
    await expect(scenario).toContainText("IPO listing");
    await scenario.click();
    await expect(page.getByRole("option", { name: /IPO/u })).toHaveCount(1);
    await page.getByRole("option", { name: "Different GP marks" }).click();
    await expect(scenario).toHaveText("Different GP marks");
  },
);

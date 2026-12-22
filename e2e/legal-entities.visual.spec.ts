import { waitForView } from "./stateful-view";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { routeCollectionSearchModule } from "./collection-search-module";
import type * as CollectionSearch from "../apps/web/src/collection-search";
import type {
  LegalEntityExportInput,
  LegalEntityInventory,
  LegalEntityProfileInput,
  LegalEntityRecord,
  LegalEntitySourceSummary,
} from "../packages/domain/src/legal-entities";
import { legalEntityExportTable } from "../apps/api/src/legal-entity-export";

import {
  companyOnlyHoldingSources,
  familyHoldingsProfile,
  historicalTrustProfile,
  studioProfile,
} from "./legal-entity-profile-fixtures";
import { emptyInvestmentHoldingsView } from "./investment-holdings-fixtures";
import { routeHoldingsPage } from "./holdings-page-fixtures";
import {
  routeInvestmentReview,
  selectReviewSection,
} from "./investment-review-fixtures";

const captureDesignReview = process.env.KEEL_CAPTURE_DESIGN_VARIANTS === "1";

// Keep the existing manual-review fixtures fixed; automatic transitions have
// their own browser suite and real D1 integration tests.
test.beforeEach(async ({ page }) => {
  await page.route("**/api/legal-entities/resolve", (route) =>
    route.fulfill({
      json: {
        processedCount: 0,
        changedCount: 0,
        resolvedCount: 0,
        exceptionCount: 0,
        nextPositionId: null,
      },
    }),
  );
});

const positionSource = {
  source: { kind: "holding_position" as const, id: "position_demo_venture" },
  sourceDisplayName: "Demo Robotics",
  legalEntityNameEvidence: {
    state: "document_reported" as const,
    legalName: "Demo Venture SPV LLC",
    sourceField: "Agreement, page 2",
    documents: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        fileName: "demo-subscription-agreement.pdf",
        sha256: "a".repeat(64),
        page: 2,
        quote: "Issuer: Demo Venture SPV LLC",
      },
    ],
  },
  suggestedEntityType: "llc" as const,
  sourceLabel: "Reviewed venture export",
  sourceAsOf: "2026-08-31",
  relationship: "investment_vehicle" as const,
  currentOwner: "Demo Family Holdings LLC",
  interestStatus: "current" as const,
  openedOn: "2024-06-14",
  financials: {
    currency: "USD",
    commitmentMinor: 2_500_000,
    fundedMinor: 1_750_000,
    currentValue: { state: "locked" as const, minor: null },
  },
  currentDecisionId: null,
};

const limitedPartnershipSources = [
  {
    source: {
      kind: "holding_position",
      id: "position_demo_seed_fund_a",
    },
    sourceDisplayName: "Demo Health",
    legalEntityNameEvidence: {
      state: "provider_reported",
      legalName: "Demo Seed Fund I, LP",
      sourceField: "Fund Name",
    },
    suggestedEntityType: "limited_partnership",
    sourceLabel: "Reviewed venture export",
    sourceAsOf: "2026-08-30",
    relationship: "investment_vehicle",
    currentOwner: "Demo Family Holdings LLC",
    interestStatus: "current",
    openedOn: "2023-04-10",
    financials: null,
    currentDecisionId: null,
  },
  {
    source: {
      kind: "holding_position",
      id: "position_demo_seed_fund_b",
    },
    sourceDisplayName: "Demo Energy",
    legalEntityNameEvidence: {
      state: "document_reported",
      legalName: "Demo Seed Fund I, LP",
      sourceField: "Schedule K-1",
    },
    suggestedEntityType: "limited_partnership",
    sourceLabel: "Reviewed tax export",
    sourceAsOf: "2026-08-29",
    relationship: "investment_vehicle",
    currentOwner: "Demo Family Holdings LLC",
    interestStatus: "current",
    openedOn: "2023-04-10",
    financials: null,
    currentDecisionId: null,
  },
] satisfies LegalEntitySourceSummary[];

const initialInventory = {
  version: 3,
  asOf: "2026-09-01T12:00:00.000Z",
  entities: [familyHoldingsProfile, studioProfile],
  candidates: [
    positionSource,
    ...limitedPartnershipSources,
    {
      source: { kind: "holding_position", id: "position_demo_sydecar" },
      sourceDisplayName: "Demo Climate",
      legalEntityNameEvidence: {
        state: "unavailable",
        legalName: null,
        sourceField: null,
        problem: "missing",
      },
      suggestedEntityType: null,
      sourceLabel: "Sydecar template",
      sourceAsOf: "2026-08-29",
      relationship: "investment_vehicle",
      currentOwner: "Demo Family Holdings LLC",
      interestStatus: "current",
      openedOn: null,
      financials: null,
      currentDecisionId: null,
    },
    {
      source: { kind: "holding_position", id: "position_demo_tokenfolio" },
      sourceDisplayName: "Demo Pharmacy",
      legalEntityNameEvidence: {
        state: "unavailable",
        legalName: null,
        sourceField: null,
        problem: "other_structure",
        documents: [
          {
            id: "22222222-2222-4222-8222-222222222222",
            fileName: "demo-certificate-subscription-agreement.pdf",
            sha256: "b".repeat(64),
            page: null,
            quote: null,
          },
        ],
      },
      suggestedEntityType: null,
      sourceLabel: "Tokenfolio template",
      sourceAsOf: "2026-08-28",
      relationship: "investment_vehicle",
      currentOwner: "Demo Family Holdings LLC",
      interestStatus: "current",
      openedOn: null,
      financials: null,
      currentDecisionId: null,
    },
  ],
  excludedCandidates: [
    {
      source: {
        kind: "holding_position",
        id: "position_demo_prior_vehicle",
      },
      sourceDisplayName: "Demo Prior Vehicle",
      legalEntityNameEvidence: {
        state: "provider_reported",
        legalName: "Demo Prior Vehicle LLC",
        sourceField: "Fund Name",
      },
      suggestedEntityType: "llc",
      sourceLabel: "Reviewed venture export",
      sourceAsOf: "2026-08-28",
      relationship: "ownership_entity",
      currentOwner: null,
      interestStatus: "current",
      openedOn: null,
      financials: null,
      currentDecisionId: "decision_demo_brokerage_not_llc",
    },
  ],
  exactBatch: {
    revision: "a".repeat(64),
    sourceCount: 3,
    entityCount: 2,
    existingEntityCount: 0,
    newEntityCount: 2,
    llcEntityCount: 1,
    limitedPartnershipEntityCount: 1,
    remainingCandidateCount: 2,
  },
} satisfies LegalEntityInventory;

async function expectNoHorizontalOverflow(page: Page) {
  const widths = await page.evaluate(() => ({
    client: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
  }));
  expect(widths.scroll).toBe(widths.client);
}

test(
  "keeps company-only holding labels out of legal triage",
  { tag: "@desktop-only" },
  async ({ page }) => {
    const companyOnly = companyOnlyHoldingSources(positionSource);
    const conflict: LegalEntitySourceSummary = {
      ...companyOnly[0]!,
      source: { kind: "holding_position", id: "synthetic_identity_conflict" },
      sourceDisplayName: "Demo Identity Conflict",
      legalEntityNameEvidence: {
        state: "unavailable",
        legalName: null,
        sourceField: null,
        problem: "conflicting",
      },
      automaticReview: {
        ...companyOnly[0]!.automaticReview!,
        issues: [
          {
            section: "identity",
            code: "conflicting",
            message: "Source identity evidence disagrees.",
          },
        ],
      },
    };
    let inventory: LegalEntityInventory = {
      ...initialInventory,
      candidates: [...companyOnly, positionSource, conflict],
      exactBatch: {
        ...initialInventory.exactBatch,
        sourceCount: 1,
        entityCount: 1,
        newEntityCount: 1,
        llcEntityCount: 1,
        limitedPartnershipEntityCount: 0,
        remainingCandidateCount: 4,
      },
    };
    const writes: string[] = [];
    await routeHoldingsPage(page, {
      householdName: "Demo Household",
      holdings: [],
      investmentHoldings: emptyInvestmentHoldingsView,
      acceptedCashAccounts: [],
      pendingImports: [],
    });
    await routeInvestmentReview(page, companyOnly[0]!);
    await routeInvestmentReview(page, positionSource);
    await routeInvestmentReview(page, conflict);
    await page.route("**/api/legal-entities", (route) => {
      if (route.request().method() !== "GET")
        writes.push(route.request().method());
      return route.fulfill({ json: inventory });
    });
    await page.route("**/api/legal-entity-export/options", (route) =>
      route.fulfill({ json: { googleSheetsClientId: null } }),
    );
    await page.goto("/holdings/entities");
    await waitForView(page, ".legal-entities");
    await page.getByRole("button", { name: "Needs your review · 2" }).click();
    const queue = page.locator(".legal-entities__candidate-list");
    await expect(queue.locator(".legal-entity-candidate")).toHaveCount(2);
    await expect(queue).toContainText("Demo Venture SPV LLC");
    await expect(queue).toContainText("Demo Identity Conflict");
    for (const source of companyOnly)
      await expect(queue).not.toContainText(source.sourceDisplayName);
    await expectNoHorizontalOverflow(page);
    await expect(queue).toHaveScreenshot("legal-entities-evidence-triage.png");

    // Search must not manufacture a task from the raw source inventory.
    await page
      .getByRole("searchbox", { name: "Search legal entities" })
      .fill("Demo Orchard");
    await expect(
      page.getByRole("button", { name: /^Needs your review/u }),
    ).toHaveCount(0);
    await page
      .getByRole("searchbox", { name: "Search legal entities" })
      .fill("");
    await page.getByRole("button", { name: "Needs your review · 2" }).click();
    await queue.getByRole("button", { name: "Review details" }).click();
    await expect(
      page.getByRole("heading", { name: "Demo Robotics", exact: true }),
    ).toBeVisible();
    // Both navigation controls stay within genuine legal tasks.
    await page.getByRole("button", { name: "Next needing review" }).click();
    await expect(
      page.getByRole("heading", {
        name: "Demo Identity Conflict",
        exact: true,
      }),
    ).toBeVisible();

    await page.goto(
      `/holdings/entities?review=holding_position%3A${companyOnly[0]!.source.id}&tab=documents`,
    );
    await expect(
      page.getByRole("heading", { level: 1, name: "Demo Orchard" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "No agreement was available for this investment. Request the subscription or operating agreement from the provider.",
      ),
    ).toBeVisible();
    inventory = { ...inventory, candidates: companyOnly };
    await page.goto("/holdings/entities");
    await waitForView(page, ".legal-entities");
    await expect(
      page.getByRole("tab", { name: "Current · 2", selected: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Needs your review/u }),
    ).toHaveCount(0);
    expect(writes).toEqual([]);
  },
);

test(
  "reads the complete saved entity profile and refreshes it after edits",
  { tag: "@desktop-only" },
  async ({ page }) => {
    let inventory: LegalEntityInventory = structuredClone(initialInventory);
    let rejectSave = false;
    const entityId = initialInventory.entities[0]!.id;
    await routeHoldingsPage(page, {
      householdName: "Demo Household",
      holdings: [],
      investmentHoldings: emptyInvestmentHoldingsView,
      acceptedCashAccounts: [],
      pendingImports: [],
    });
    await page.route("**/api/legal-entities", (route) =>
      route.fulfill({ json: inventory }),
    );
    await page.route("**/api/legal-entity-export/options", (route) =>
      route.fulfill({ json: { googleSheetsClientId: null } }),
    );
    await page.route(`**/api/legal-entities/${entityId}`, async (route) => {
      if (rejectSave) {
        await route.fulfill({
          status: 503,
          json: { error: "Synthetic save unavailable." },
        });
        return;
      }
      const { profile } = route.request().postDataJSON() as {
        profile: LegalEntityProfileInput;
      };
      const current = inventory.entities[0]!;
      const saved = {
        ...current,
        ...profile,
        version: current.version + 1,
        versionId: `synthetic_entity_version_${current.version + 1}`,
      };
      inventory = {
        ...inventory,
        entities: [saved, ...inventory.entities.slice(1)],
      };
      await route.fulfill({ json: saved });
    });
    await page.goto("/holdings/entities");
    await waitForView(page, ".legal-entities");
    await page
      .getByRole("link", { name: "Open Demo Family Holdings LLC details" })
      .click();
    const details = page.locator(".entity-review__identity");
    const ownership = details.locator(".entity-review__ownership");
    const facts = details.locator(".entity-review__profile-facts");
    const notes = details.locator(".entity-review__notes");
    await expect(page.locator(".legal-entity-editor")).toHaveCount(0);
    await expect(
      page
        .locator(".entity-review")
        .getByText("Demo Family Holdings LLC", { exact: true }),
    ).toHaveCount(1);
    // The reading view must preserve facts without reproducing the form grid.
    await expect(details.locator("dt")).toHaveCount(0);
    await expect(details.locator(".entity-review__kind")).toHaveText(
      "Ownership entity",
    );
    await expect(ownership).toHaveText("Demo Operator · 100%");
    await expect(facts.locator("p")).toHaveText([
      "Delaware, US · Mar 12, 2024",
      "Partnership",
      "EIN ending ••-•••4821",
    ]);
    await expect(
      page.getByRole("heading", { name: "Entity details", exact: true }),
    ).toHaveCount(0);
    await expect(details).not.toContainText("Tax classification");
    await expect(notes).toHaveText(
      "Synthetic entity prepared for counsel review.",
    );
    const hierarchy = await details.evaluate((section) => {
      const primary = section.querySelector(".entity-review__ownership")!;
      const supporting = section.querySelector(
        ".entity-review__profile-facts",
      )!;
      const summary = section.querySelector(
        ".entity-review__ownership-summary",
      )!;
      const note = section.querySelector(".entity-review__notes")!;
      return {
        primarySize: parseFloat(getComputedStyle(primary).fontSize),
        titleSize: parseFloat(
          getComputedStyle(document.querySelector(".entity-review h1")!)
            .fontSize,
        ),
        supportingSize: parseFloat(
          getComputedStyle(supporting.querySelector("p")!).fontSize,
        ),
        factsGap:
          supporting.getBoundingClientRect().top -
          summary.getBoundingClientRect().bottom,
        notesGap:
          note.getBoundingClientRect().top -
          supporting.getBoundingClientRect().bottom,
      };
    });
    expect(hierarchy.titleSize).toBeGreaterThan(hierarchy.primarySize);
    expect(hierarchy.primarySize).toBeGreaterThan(hierarchy.supportingSize);
    expect(hierarchy.factsGap).toBeGreaterThanOrEqual(24);
    expect(hierarchy.notesGap).toBeGreaterThanOrEqual(24);
    await expectNoHorizontalOverflow(page);
    await expect(page).toHaveScreenshot("legal-entity-saved-profile.png", {
      fullPage: true,
    });

    const editor = page.locator(".legal-entity-editor");
    const edit = async () => {
      await page
        .getByRole("button", { name: "Edit legal entity", exact: true })
        .click();
      await editor
        .getByRole("button", { name: "Additional details (optional)" })
        .click();
    };
    await edit();
    await editor.getByLabel("Current titled owner").fill("Demo Trustee");
    await editor.getByLabel("Ownership interest").fill("62.3456");
    const savedNotes =
      "Reviewed synthetic entity.\nCounsel reference: DEMO-2026.";
    await editor
      .getByRole("textbox", { name: "Notes", exact: true })
      .fill(savedNotes);
    await editor.getByRole("button", { name: "Save version" }).click();
    await expect(ownership).toHaveText("Demo Trustee · 62.3456%");
    await page.reload();
    await waitForView(page, ".entity-review__identity");
    await expect(ownership).toHaveText("Demo Trustee · 62.3456%");
    await expect(notes).toHaveText(savedNotes);
    await expect(notes).toHaveCSS("white-space", "pre-wrap");
    await edit();
    await expect(
      editor.getByRole("button", { name: "Save version" }),
    ).toBeDisabled();
    await editor
      .getByRole("textbox", { name: "Notes", exact: true })
      .fill("Second review.");
    rejectSave = true;
    await editor.getByRole("button", { name: "Save version" }).click();
    await expect(editor.getByText("Synthetic save unavailable.")).toBeVisible();
    await expect(
      editor.getByRole("textbox", { name: "Notes", exact: true }),
    ).toHaveValue("Second review.");
    rejectSave = false;
    await editor.getByRole("button", { name: "Save version" }).click();
    await expect(notes).toHaveText("Second review.");
    await page.reload();
    await waitForView(page, ".entity-review__identity");
    await expect(notes).toHaveText("Second review.");
    await expect(ownership).toHaveText("Demo Trustee · 62.3456%");
  },
);

test(
  "keeps historical ownership and an explicit structure clear with incomplete details",
  { tag: "@mobile-only" },
  async ({ page }) => {
    const entity: LegalEntityRecord = { ...historicalTrustProfile };
    await page.route("**/api/legal-entities", (route) =>
      route.fulfill({
        json: { ...initialInventory, entities: [entity] },
      }),
    );
    await page.route("**/api/legal-entity-export/options", (route) =>
      route.fulfill({ json: { googleSheetsClientId: null } }),
    );
    await page.goto(
      `/holdings/entities?review=entity%3A${entity.id}&tab=identity`,
    );
    const details = page.locator(".entity-review__identity");
    await expect(details.locator(".entity-review__kind")).toHaveText(
      "Ownership entity · Trust",
    );
    await expect(details.locator(".entity-review__ownership")).toHaveText(
      entity.currentOwner!,
    );
    await expect(
      details.getByText("Historical", { exact: true }),
    ).toBeVisible();
    await expect(details.locator(".entity-review__profile-facts p")).toHaveText(
      ["Mar 12, 2024"],
    );
    await expectNoHorizontalOverflow(page);
    await expect(page).toHaveScreenshot("legal-entity-historical-profile.png", {
      fullPage: true,
    });
    entity.currentOwner = null;
    await page.reload();
    await expect(
      details.getByText("Historical", { exact: true }),
    ).toBeVisible();
    await expect(details.locator(".entity-review__ownership")).toHaveCount(0);
    await expect(details).not.toContainText("0%");
    await expect(details).not.toContainText("Held by");
  },
);

test(
  "starts with compact triage and a visible entity inventory",
  { tag: captureDesignReview ? [] : "@mobile-only" },
  async ({ page, isMobile }, testInfo) => {
    if (isMobile) await page.setViewportSize({ width: 393, height: 680 });
    await page.clock.setFixedTime(new Date("2026-09-01T12:00:00.000Z"));
    await routeHoldingsPage(page, {
      householdName: "Demo Household",
      holdings: [],
      investmentHoldings: emptyInvestmentHoldingsView,
      acceptedCashAccounts: [],
      pendingImports: [],
    });
    await page.route("**/api/legal-entities", (route) =>
      route.fulfill({
        json: {
          ...initialInventory,
          entities: [
            familyHoldingsProfile,
            { ...studioProfile, interestStatus: "unknown" },
            { ...historicalTrustProfile, id: "demo-historical-interest" },
            {
              ...studioProfile,
              id: "demo-former-investment",
              legalName: "Demo Former Investment LLC",
              interestStatus: "historical",
              sources: [{ ...positionSource, interestStatus: "historical" }],
            },
          ],
        },
      }),
    );
    await page.route("**/api/legal-entity-export/options", (route) =>
      route.fulfill({ json: { googleSheetsClientId: null } }),
    );
    await page.goto("/holdings/entities");
    await waitForView(page, ".legal-entities");
    const batchAction = page.getByRole("button", {
      name: "Add or link 3 sources",
      exact: true,
    });
    const triage = page.getByRole("button", { name: /^Needs your review/u });
    await expect(triage).toHaveAttribute("aria-expanded", "false");
    await expect(
      page.getByRole("heading", {
        name: "Known legal entities",
        exact: true,
      }),
    ).toBeInViewport();
    await expect(batchAction).toBeHidden();
    await expectNoHorizontalOverflow(page);
    if (isMobile)
      await expect(page).toHaveScreenshot("legal-entities-initial.png");
    const current = page.getByRole("tab", { name: "Current · 2" });
    const historical = page.getByRole("tab", { name: "Historical · 2" });
    await expect(current).toHaveAttribute("aria-selected", "true");
    const currentRows = page
      .getByRole("tabpanel", { name: "Current · 2" })
      .getByRole("article");
    await expect(currentRows).toHaveCount(2);
    await expect(currentRows.first()).not.toContainText(
      /Demo Operator|Delaware|100%/u,
    );
    async function expectConsistentRows(rows: Locator) {
      await expect(rows).toHaveCount(2);
      const layout = await rows.evaluateAll((articles) =>
        articles.map((row) => {
          const bounds = row.getBoundingClientRect();
          const title = row.querySelector("h3")!.getBoundingClientRect();
          const lastLine =
            row.querySelector("p")?.getBoundingClientRect() ?? title;
          const link = row.querySelector("a")!.getBoundingClientRect();
          const chevron = row.querySelector("a svg")!.getBoundingClientRect();
          return {
            topInset: title.top - bounds.top,
            bottomInset: bounds.bottom - lastLine.bottom,
            textInset: title.left - bounds.left,
            chevronInset: bounds.right - chevron.right,
            centeredChevron:
              Math.abs(
                (chevron.top + chevron.bottom) / 2 -
                  (bounds.top + bounds.bottom) / 2,
              ) < 1,
            roomForText: Math.max(title.right, lastLine.right) < chevron.left,
            fullRowTarget:
              link.width >= 44 &&
              link.height >= 44 &&
              link.top === bounds.top &&
              link.bottom === bounds.bottom &&
              link.left === bounds.left &&
              link.right === bounds.right,
            background: getComputedStyle(row).backgroundColor,
          };
        }),
      );
      for (const row of layout) {
        // Match the UI catalogue's alternating records with a trailing drill-in.
        expect(row).toMatchObject({
          topInset: 16,
          bottomInset: 16,
          textInset: 16,
          chevronInset: 32,
          centeredChevron: true,
          roomForText: true,
          fullRowTarget: true,
        });
      }
      const backgrounds = layout.map((row) => row.background);
      expect(backgrounds[0]).not.toBe(backgrounds[1]);
      return backgrounds;
    }
    const currentBackgrounds = await expectConsistentRows(currentRows);
    await expect(
      page.getByRole("link", {
        name: `Open ${historicalTrustProfile.legalName} details`,
      }),
    ).toHaveCount(0);
    if (captureDesignReview)
      await page.screenshot({
        path: testInfo.outputPath("current.png"),
        animations: "disabled",
        fullPage: true,
        scale: "css",
      });
    await historical.click();
    await expect(historical).toHaveAttribute("aria-selected", "true");
    const historyPanel = page.getByRole("tabpanel", { name: "Historical · 2" });
    expect(
      await expectConsistentRows(historyPanel.getByRole("article")),
    ).toEqual(currentBackgrounds);
    await expect(historyPanel).toContainText(historicalTrustProfile.legalName);
    await expect(historyPanel).not.toContainText(
      historicalTrustProfile.currentOwner,
    );
    await expectNoHorizontalOverflow(page);
    if (captureDesignReview)
      await page.screenshot({
        path: testInfo.outputPath("historical.png"),
        animations: "disabled",
        fullPage: true,
        scale: "css",
      });
    const historicalRow = historyPanel.getByRole("link", {
      name: `Open ${historicalTrustProfile.legalName} details`,
    });
    await page.keyboard.press("Tab");
    if (
      await historyPanel.evaluate((panel) => panel === document.activeElement)
    )
      await page.keyboard.press("Tab");
    await expect(historicalRow).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator(".entity-review")).toContainText(
      historicalTrustProfile.currentOwner,
    );
    await page
      .getByRole("button", { name: "Back to legal entities" })
      .press("Enter");
    await expect(historical).toHaveAttribute("aria-selected", "true");
    await expect(historicalRow).toBeFocused();
    await expect(historicalRow).toBeInViewport();
    await expect(historicalRow).toHaveCSS("outline-style", "solid");
    await current.click();
    await triage.click();
    await expect(batchAction).toBeVisible();
    const summary = page.locator(".legal-entity-exact-batch__summary");
    await expect(summary.getByRole("heading")).toHaveText(
      "3 of 5 sources ready to add or link",
    );
    await expect(summary).toContainText("2 legal names");
    // Scope must be legible before optional detail is opened.
    await expect(summary).toContainText("2 sources remain outside this batch.");
    await expect(page.getByText("Needs review", { exact: true })).toHaveCount(
      0,
    );
    if (captureDesignReview) {
      await page.screenshot({
        path: testInfo.outputPath("initial-viewport.png"),
      });
    }
    await expect(batchAction).toBeInViewport({ ratio: 1 });
    const details = page.getByRole("button", { name: "Batch details" });
    expect((await details.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await expect(details).toHaveAttribute("aria-expanded", "false");
    await details.click();
    await expect(details).toHaveAttribute("aria-expanded", "true");
    await expect(
      page.getByText(
        "Sources with the same exact legal name use one legal-entity entry.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      summary.getByText(/2 sources remain outside this batch/u),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
    if (isMobile)
      await expect(page.locator(".legal-entity-exact-batch")).toHaveScreenshot(
        "legal-entities-batch-details.png",
      );
    if (captureDesignReview) {
      await page.screenshot({
        path: testInfo.outputPath("batch-details-viewport.png"),
      });
    }

    if (!isMobile) return;
    await details.click();
    await page.setViewportSize({ width: 320, height: 680 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(triage).toBeInViewport({ ratio: 1 });
    const currentRect = await current.boundingBox();
    const historicalRect = await historical.boundingBox();
    expect(currentRect?.height).toBeGreaterThanOrEqual(44);
    expect(historicalRect?.height).toBeGreaterThanOrEqual(44);
    expect(currentRect!.x + currentRect!.width).toBeLessThanOrEqual(
      historicalRect!.x,
    );
    await expectNoHorizontalOverflow(page);
  },
);

test(
  "searches the full legal inventory, reveals historical matches and refreshes after a saved rename",
  { tag: "@mobile-only" },
  async ({ page }, testInfo) => {
    await page.addInitScript(() =>
      Object.defineProperty(window, "IntersectionObserver", {
        configurable: true,
        value: undefined,
      }),
    );
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let holdingsReads = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/holdings-page")
        holdingsReads++;
    });
    let reads = 0;
    let writes = 0;
    const relatedSource = {
      ...positionSource,
      source: {
        kind: "holding_position" as const,
        id: "position_demo_related",
      },
      sourceDisplayName: "Demo Nebula Robotics",
      sourceNames: ["Demo Orbit Round", "Demo Portal"],
      mappedCompany: {
        mappingId: "mapping-related",
        companyId: "company-related",
        companyName: "Demo Constellation",
      },
    };
    let inventory: LegalEntityInventory = {
      ...initialInventory,
      companyAliases: [
        { companyId: "company-related", name: "Sky Instruments" },
        { companyId: "company-unrelated", name: "Unrelated Alias" },
      ],
      entities: [
        ...Array.from({ length: 140 }, (_, index) => ({
          ...initialInventory.entities[0]!,
          id: `search_entity_${index}`,
          legalName:
            index === 139
              ? "Café Horizon Holdings LLC"
              : `Synthetic ${String(index).padStart(3, "0")} LLC`,
          sources: index === 138 ? [relatedSource] : [],
        })),
        {
          ...initialInventory.entities[0]!,
          id: "search_entity_historical",
          legalName: "Demo Horizon Legacy LLC",
          interestStatus: "historical",
        },
      ],
      candidates: [
        { ...positionSource, sourceDisplayName: "Demo Horizon Robotics" },
      ],
      excludedCandidates: [
        {
          ...initialInventory.excludedCandidates[0]!,
          sourceDisplayName: "Demo Horizon Prior Vehicle",
        },
      ],
      exactBatch: {
        revision: "a".repeat(64),
        sourceCount: 0,
        entityCount: 0,
        existingEntityCount: 0,
        newEntityCount: 0,
        llcEntityCount: 0,
        limitedPartnershipEntityCount: 0,
        remainingCandidateCount: 1,
      },
    };
    await page.route("**/api/legal-entities", (route) => {
      reads += 1;
      return route.fulfill({ json: inventory });
    });
    await page.route("**/api/legal-entities/search_entity_139", (route) => {
      writes += 1;
      const input = route.request().postDataJSON() as {
        profile: LegalEntityRecord;
      };
      const current = inventory.entities.find(
        (entity) => entity.id === "search_entity_139",
      )!;
      const saved = {
        ...current,
        ...input.profile,
        version: current.version + 1,
        versionId: "search_entity_139_v2",
      };
      inventory = {
        ...inventory,
        entities: inventory.entities.map((entity) =>
          entity.id === saved.id ? saved : entity,
        ),
      };
      return route.fulfill({ json: saved });
    });
    await page.goto("/holdings/entities");
    await waitForView(page, ".legal-entities");
    const search = page.getByRole("searchbox", {
      name: "Search legal entities",
    });
    await expect(
      page.locator(".legal-entities__known .legal-entity-row"),
    ).toHaveCount(25);
    await expect(
      page.getByRole("heading", {
        name: "Café Horizon Holdings LLC",
        exact: true,
      }),
    ).toHaveCount(0);
    await search.fill(" CAFE,  horizon ");
    await expect(
      page.locator(".legal-entities__known .legal-entity-row"),
    ).toHaveCount(1);
    await expect(
      page.getByRole("heading", {
        name: "Café Horizon Holdings LLC",
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.locator(".legal-entity-row h3 mark").first()).toHaveText(
      "Café",
    );
    expect(reads).toBe(1);
    expect(writes).toBe(0);
    await search.fill("horizon");
    await expect(
      page.locator(".legal-entities__search [role=status]"),
    ).toHaveText("4 results");
    await expect(
      page.locator(".legal-entities__candidates .legal-entity-candidate"),
    ).toHaveCount(1);
    await expect(
      page.getByRole("tab", { name: "Current · 1", selected: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("tab", { name: "Historical · 1" }),
    ).toBeVisible();
    await search.fill("legacy");
    await expect(
      page.getByRole("tab", { name: "Current · 0", selected: true }),
    ).toBeVisible();
    await page.getByRole("tab", { name: "Historical · 1" }).click();
    const historyPanel = page.getByRole("tabpanel", { name: "Historical · 1" });
    await historyPanel
      .getByRole("link", { name: "Open Demo Horizon Legacy LLC details" })
      .click();
    await page.getByRole("button", { name: "Back to legal entities" }).click();
    await expect(historyPanel).toContainText("Demo Horizon Legacy LLC");
    await expect(search).toHaveValue("legacy");
    expect(reads).toBe(1);
    await search.fill("horizon");
    await page.getByRole("tab", { name: "Current · 1" }).click();
    await expect(
      page.locator(".legal-entities__excluded .legal-entity-candidate"),
    ).toHaveCount(1);
    await expect(
      page
        .locator(".legal-entities__excluded")
        .getByText("Excluded", { exact: true }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page).toHaveScreenshot("legal-entities-search.png", {
      animations: "disabled",
      caret: "hide",
      fullPage: true,
    });
    for (const term of [
      "Constellation",
      "Sky Instruments",
      "Orbit Round",
      "Demo Portal",
      "Nebula",
      "138 Instruments",
    ]) {
      await search.fill(term);
      const result = page.locator(".legal-entities__known .legal-entity-row");
      await expect(result).toHaveCount(1);
      await expect(result).toContainText("Synthetic 138 LLC");
      await expect(result).toContainText("Demo Constellation");
      await expect(result).not.toContainText("Nebula");
    }
    await search.fill("Unrelated Alias");
    await expect(
      page.locator(".legal-entities__known .legal-entity-row"),
    ).toHaveCount(0);
    await search.fill("no matching synthetic entity");
    await expect(
      page.locator(".legal-entities__search [role=status]"),
    ).toContainText("0 results");
    await expect(
      page.getByRole("heading", { name: "No matching current entities" }),
    ).toBeVisible();
    expect(reads).toBe(1);
    expect(writes).toBe(0);
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    await expect(
      page.locator(".legal-entities__known .legal-entity-row"),
    ).toHaveCount(25);
    await search.fill("cafe horizon");
    const foundEntity = page.getByRole("link", {
      name: "Open Café Horizon Holdings LLC details",
    });
    await foundEntity.click();
    await page
      .getByRole("button", { name: "Back to legal entities", exact: true })
      .click();
    await expect(search).toHaveValue("cafe horizon");
    await foundEntity.click();
    await page
      .getByRole("button", { name: "Edit legal entity", exact: true })
      .click();
    await page
      .getByRole("textbox", { name: "Legal name", exact: true })
      .fill("Demo Aurora Holdings LLC");
    await page
      .getByRole("button", { name: "Save version", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Edit legal entity", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Back to legal entities", exact: true })
      .click();
    await expect(search).toHaveValue("cafe horizon");
    await expect(
      page.locator(".legal-entities__known .legal-entity-row"),
    ).toHaveCount(0);
    await expect(
      page.getByRole("tab", { name: "Current · 0", selected: true }),
    ).toBeFocused();
    await search.fill("aurora");
    await expect(
      page.getByRole("heading", {
        name: "Demo Aurora Holdings LLC",
        exact: true,
      }),
    ).toBeVisible();
    expect(writes).toBe(1);
    expect(reads).toBe(2);
    const moduleUrl = await routeCollectionSearchModule(page);
    const timings = await page.evaluate(
      async ({ data, moduleUrl }) => {
        const { buildLegalEntitySearchIndex, searchLegalEntities } =
          (await import(moduleUrl)) as typeof CollectionSearch;
        return [120, 1_000].map((size) => {
          const scaled = {
            ...data,
            entities: Array.from({ length: size }, (_, index) => ({
              ...data.entities[0]!,
              id: `benchmark_${index}`,
              legalName: `Demo Benchmark ${index} LLC`,
            })),
          };
          const buildStart = performance.now();
          const index = buildLegalEntitySearchIndex(scaled);
          const buildMs = performance.now() - buildStart;
          const durations: number[] = [];
          for (let attempt = 0; attempt < 60; attempt += 1) {
            const started = performance.now();
            searchLegalEntities(
              index,
              ["benchmark 119", "demo", "no matching record"][attempt % 3]!,
            );
            durations.push(performance.now() - started);
          }
          durations.sort((left, right) => left - right);
          return {
            size,
            buildMs,
            p95SearchMs: durations[56],
            maxSearchMs: durations.at(-1),
          };
        });
      },
      { data: inventory, moduleUrl },
    );
    await testInfo.attach("legal-entity-search-timings.json", {
      body: JSON.stringify(timings),
      contentType: "application/json",
    });
    for (const timing of timings) expect(timing.p95SearchMs).toBeLessThan(50);
    expect(holdingsReads).toBe(0);
    const sections = page.getByRole("navigation", {
      name: "Holdings sections",
    });
    const entities = sections.getByRole("link", { name: "Legal entities" });
    const sources = sections.getByRole("link", { name: "Sources" });
    await expectHoldingsSectionTargets(page);
    await entities.click();
    await expect(entities).toHaveAttribute("aria-current", "page");
    expect(reads).toBe(2);
    await sources.press("Enter");
    await expect(
      page.getByRole("heading", { level: 1, name: "Sources" }),
    ).toBeVisible();
    await expect(sources).toHaveAttribute("aria-current", "page");
    await page.goBack();
    await expect(entities).toHaveAttribute("aria-current", "page");
    await expect(search).toBeVisible();
    expect(errors).toEqual([]);
  },
);

async function expectHoldingsSectionTargets(page: Page) {
  const links = page
    .getByRole("navigation", { name: "Holdings sections" })
    .getByRole("link");
  await expect(links).toHaveCount(3);
  for (const link of await links.all()) {
    await expect(link).toBeInViewport();
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
}

test(
  "reviews legal entities and exports selected counsel fields",
  { tag: "@desktop-only" },
  async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    let inventory: LegalEntityInventory = structuredClone(initialInventory);
    let createBody: Record<string, unknown> | null = null;
    let exactBatchBody: Record<string, unknown> | null = null;
    let exportBody: Record<string, unknown> | null = null;
    await page.route("**/api/legal-entity-export/options", (route) =>
      route.fulfill({ json: { googleSheetsClientId: null } }),
    );

    await page.clock.setFixedTime(new Date("2026-09-01T12:00:00.000Z"));
    await routeInvestmentReview(page, positionSource);
    await routeHoldingsPage(page, {
      householdName: "Demo Household",
      holdings: [],
      investmentHoldings: emptyInvestmentHoldingsView,
      acceptedCashAccounts: [],
      pendingImports: [],
    });
    await page.route("**/api/portfolio-baseline", async (route) => {
      await route.fulfill({
        json: {
          status: "waiting_for_reviewed_holdings",
          sourceRevision: null,
          observedAt: null,
          baseForecastSnapshotId: null,
          baseForecastSnapshotVersion: null,
          summary: null,
          positions: [],
          cashAccounts: [],
          changes: { positions: [], cashAccounts: [] },
          planning: {
            fiEligibleLiquidMinor: 0,
            protectedCashFloorMinor: 0,
            householdBurnMonthlyMinor: 0,
            businessBurnMonthlyMinor: 0,
            fiTargetMinor: 0,
          },
        },
      });
    });
    await page.route("**/api/legal-entities", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({ json: inventory });
        return;
      }
      createBody = (await route.request().postDataJSON()) as Record<
        string,
        unknown
      >;
      const input = createBody as {
        profile: Omit<
          LegalEntityRecord,
          "id" | "recordedAt" | "sources" | "version" | "versionId"
        >;
        source: {
          reference: typeof positionSource.source;
          expectedDecisionId: string | null;
        } | null;
      };
      const created: LegalEntityRecord = {
        id: "legal_entity_demo_venture",
        versionId: "legal_entity_version_demo_venture_v1",
        version: 1,
        recordedAt: "2026-09-01T12:00:00.000Z",
        ...input.profile,
        sources: [
          { ...positionSource, currentDecisionId: "decision_demo_venture" },
        ],
      };
      inventory = {
        ...inventory,
        entities: [...inventory.entities, created],
        candidates: inventory.candidates.filter(
          (candidate) => candidate.source.id !== input.source?.reference.id,
        ),
        exactBatch: {
          revision: "b".repeat(64),
          sourceCount: 2,
          entityCount: 1,
          existingEntityCount: 0,
          newEntityCount: 1,
          llcEntityCount: 0,
          limitedPartnershipEntityCount: 1,
          remainingCandidateCount: 2,
        },
      };
      await route.fulfill({ json: created, status: 201 });
    });
    await page.route(
      "**/api/legal-entity-sources/exact-batch",
      async (route) => {
        exactBatchBody = (await route.request().postDataJSON()) as Record<
          string,
          unknown
        >;
        const created: LegalEntityRecord = {
          id: "legal_entity_demo_seed_fund",
          versionId: "legal_entity_version_demo_seed_fund_v1",
          version: 1,
          recordedAt: "2026-09-01T12:00:00.000Z",
          legalName: "Demo Seed Fund I, LP",
          entityType: "limited_partnership",
          relationship: "investment_vehicle",
          currentOwner: "Demo Family Holdings LLC",
          jurisdiction: null,
          formedOn: null,
          einLastFour: null,
          ownershipInterestPpm: null,
          interestStatus: "current",
          taxClassification: null,
          notes: null,
          sources: limitedPartnershipSources.map((source, index) => ({
            ...source,
            currentDecisionId: `decision_demo_seed_fund_${index + 1}`,
          })),
        };
        const reviewedSourceIds = new Set(
          limitedPartnershipSources.map((source) => source.source.id),
        );
        inventory = {
          ...inventory,
          entities: [...inventory.entities, created],
          candidates: inventory.candidates.filter(
            (candidate) => !reviewedSourceIds.has(candidate.source.id),
          ),
          exactBatch: {
            revision: "c".repeat(64),
            sourceCount: 0,
            entityCount: 0,
            existingEntityCount: 0,
            newEntityCount: 0,
            llcEntityCount: 0,
            limitedPartnershipEntityCount: 0,
            remainingCandidateCount: 2,
          },
        };
        await route.fulfill({
          json: {
            version: 1,
            reviewedSourceCount: 2,
            entityCount: 1,
            existingEntityCount: 0,
            createdEntityCount: 1,
            remainingCandidateCount: 2,
          },
          status: 201,
        });
      },
    );
    await page.route("**/api/legal-entity-export", async (route) => {
      exportBody = (await route.request().postDataJSON()) as Record<
        string,
        unknown
      >;
      await route.fulfill({
        body: '\uFEFF"Legal name","Entity type"\r\n"Demo Family Holdings LLC","LLC"\r\n',
        headers: {
          "Cache-Control": "private, no-store",
          "Content-Disposition":
            'attachment; filename="keel-legal-entities-2026-09-01.csv"',
          "Content-Type": "text/csv; charset=utf-8",
        },
        status: 200,
      });
    });

    await page.goto("/holdings");
    await waitForView(page, ".holdings-search");
    await page
      .getByRole("link", { name: "Legal entities", exact: true })
      .click();
    await expect(page).toHaveURL(/\/holdings\/entities$/u);
    await expect(
      page.getByRole("heading", { level: 1, name: "Legal entities" }),
    ).toBeVisible();
    await expect(page.locator(".page-intro")).toContainText(
      "This inventory does not transfer interests to a trust.",
    );
    await expectHoldingsSectionTargets(page);
    const exportButton = page.getByRole("button", {
      name: "Export",
      exact: true,
    });
    await expect(exportButton).toBeInViewport();
    await expect(exportButton).toHaveAttribute("aria-expanded", "false");
    await expect(
      page.getByRole("heading", { name: "Export legal entities" }),
    ).toBeHidden();
    await exportButton.click();
    await expect(exportButton).toHaveAttribute("aria-expanded", "true");
    await expect(
      page.getByText("You can import the CSV into Google Sheets."),
    ).toBeVisible();
    await expect(
      page.locator(
        '.legal-entity-export__field-grid input[type="checkbox"]:checked',
      ),
    ).toHaveCount(16);
    await expect(
      page.getByRole("checkbox", { name: "Legal-name evidence", exact: true }),
    ).toBeChecked();
    await expect(
      page.getByRole("checkbox", { name: "Include unresolved source records" }),
    ).toBeChecked();
    const exportSnapshotStyle = await page.addStyleTag({
      content: ".topbar, .mobile-nav { visibility: hidden !important; }",
    });
    await page.mouse.move(0, 0);
    await expect(page.locator(".legal-entity-export")).toHaveScreenshot(
      "legal-entity-export.png",
      {
        animations: "disabled",
        caret: "hide",
      },
    );
    await exportSnapshotStyle.evaluate((style) => {
      style.textContent = "";
    });
    await expectNoHorizontalOverflow(page);
    await expect(
      page.getByText(
        "2 reviewed LLCs · 3 source names to review · 2 missing legal names",
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: /^Needs your review/u }).click();
    await expect(
      page.getByRole("button", { name: "Add or link 3 sources" }),
    ).toBeVisible();
    await expect(page.getByText("Needs review", { exact: true })).toHaveCount(
      0,
    );
    await expect(
      page.getByText("Name unavailable", { exact: true }),
    ).toHaveCount(1);
    const unresolvedSydecar = page
      .locator(".legal-entity-candidate")
      .filter({ hasText: "Demo Climate" });
    await expect(unresolvedSydecar).toHaveCount(0);
    await expect(
      unresolvedSydecar.getByRole("button", { name: "Review details" }),
    ).toHaveCount(0);
    await expect(
      page
        .locator(".legal-entity-candidate")
        .filter({ hasText: "Demo Pharmacy" }),
    ).toContainText("View source options");
    await page
      .locator(".legal-entity-candidate")
      .filter({ hasText: "Demo Venture SPV LLC" })
      .getByRole("button", { name: "Review details", exact: true })
      .click();
    await selectReviewSection(page, "Documents");
    const evidence = page.locator(".entity-review");
    await evidence
      .getByRole("button", { name: "Source evidence · page 2" })
      .click();
    await expect(evidence).toContainText("Issuer: Demo Venture SPV LLC");
    const agreement = evidence.getByRole("button", {
      name: "demo-subscription-agreement.pdf",
    });
    let agreementAvailable = false;
    let agreementBlocked = false;
    const downloadMethods: string[] = [];
    const downloadedNames: string[] = [];
    page.on("download", (download) => {
      downloadedNames.push(download.suggestedFilename());
    });
    await page.route("**/api/legal-entity-documents/*", (route) => {
      downloadMethods.push(route.request().method());
      return agreementBlocked
        ? route.fulfill({ status: 423, json: { error: "security check" } })
        : agreementAvailable
          ? route.fulfill({
              contentType: "application/pdf",
              headers: {
                "Content-Disposition": 'attachment; filename="agreement.pdf"',
              },
              body: "%PDF-1.4 synthetic test download",
            })
          : route.fulfill({ status: 404, json: { error: "not_found" } });
    });
    await agreement.click();
    await expect(evidence).toContainText(
      "The agreement could not be downloaded. Try again or check source access.",
    );
    expect(downloadedNames).toEqual([]);
    // Capture the settled error, not a hover left behind by the async button's
    // disable/re-enable cycle (mobile emulation can retain it after a click).
    await expect(agreement).toBeEnabled();
    await page.mouse.move(0, 0);
    await expect
      .poll(() => agreement.evaluate((element) => element.matches(":hover")))
      .toBe(false);
    const reviewSnapshotStyle = await page.addStyleTag({
      content: ".topbar, .mobile-nav { visibility: hidden !important; }",
    });
    await expect(evidence).toHaveScreenshot(
      "legal-agreement-download-error.png",
      {
        animations: "disabled",
        caret: "hide",
      },
    );
    await expectNoHorizontalOverflow(page);
    agreementBlocked = true;
    await agreement.click();
    await expect(evidence).toContainText(
      "Download blocked. Recheck this agreement for the current security result.",
    );
    expect(downloadedNames).toEqual([]);
    await expect(agreement).toHaveCount(0);
    await expect(
      evidence.getByRole("button", { name: "Recheck agreement" }),
    ).toBeEnabled();
    await page.mouse.move(0, 0);
    await expect(evidence).toHaveScreenshot(
      "legal-agreement-security-check.png",
      { animations: "disabled", caret: "hide" },
    );
    await reviewSnapshotStyle.evaluate((style) => {
      style.parentNode?.removeChild(style);
    });
    await expectNoHorizontalOverflow(page);
    agreementBlocked = false;
    agreementAvailable = true;
    await page.reload();

    expect(downloadMethods).toEqual(["POST", "POST"]);

    await page.addStyleTag({
      content: ".topbar, .mobile-nav { visibility: hidden !important; }",
    });
    await page
      .getByRole("button", { name: "Back to legal entities", exact: true })
      .click();
    await expect(page.locator(".content")).toHaveScreenshot(
      "legal-entities.png",
      {
        animations: "disabled",
        caret: "hide",
        maxDiffPixelRatio: 0.025,
        threshold: 0.25,
      },
    );

    await page.getByRole("button", { name: /^Needs your review/u }).click();
    const candidate = page
      .locator(".legal-entity-candidate")
      .filter({ hasText: "Demo Venture SPV LLC" });
    await candidate.getByRole("button", { name: "Review details" }).click();
    const editor = page.locator(".legal-entity-editor");
    await expect(
      editor.getByRole("heading", { name: "Add legal entity" }),
    ).toBeVisible();
    await expect(editor.getByLabel("Legal name")).toHaveValue(
      "Demo Venture SPV LLC",
    );
    await editor
      .getByRole("button", { name: "Additional details (optional)" })
      .click();
    await editor.getByLabel("Formation jurisdiction").fill("Delaware, US");
    if (test.info().project.name === "chromium") {
      // Read both controls in one frame: scrolling can move the page between
      // separate boundingBox calls even when the fields are exactly aligned.
      await expect
        .poll(() =>
          editor
            .getByLabel("EIN last four")
            .or(editor.getByLabel("Tax classification"))
            .evaluateAll((controls) => {
              if (controls.length !== 2) return false;
              const [ein, tax] = controls.map((control) =>
                control.getBoundingClientRect(),
              );
              return (
                ein !== undefined &&
                tax !== undefined &&
                ein.height > 0 &&
                tax.height > 0 &&
                ein.y === tax.y
              );
            }),
        )
        .toBe(true);
    }
    await expect(editor.getByLabel("Ownership interest")).toHaveCount(0);
    expect(pageErrors).toEqual([]);
    await editor.scrollIntoViewIfNeeded();
    await expect(editor).toHaveScreenshot("legal-entity-editor.png", {
      animations: "disabled",
      caret: "hide",
      maxDiffPixelRatio: 0.025,
      threshold: 0.25,
    });
    await expectNoHorizontalOverflow(page);

    await editor.getByRole("button", { name: "Add entity" }).click();
    await page
      .getByRole("button", { name: "Edit legal entity", exact: true })
      .click();
    await expect(
      editor.getByRole("heading", { name: "Edit legal entity" }),
    ).toBeVisible();
    await expect(
      editor.getByRole("button", { name: "Save version", exact: true }),
    ).toBeDisabled();
    await expect(page.getByText("Review saved.", { exact: true })).toHaveCount(
      0,
    );
    await page
      .getByRole("button", { name: "Back to legal entities", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { level: 3, name: "Demo Venture SPV LLC" }),
    ).toBeVisible();
    expect(createBody).toMatchObject({
      profile: {
        legalName: "Demo Venture SPV LLC",
        entityType: "llc",
        jurisdiction: "Delaware, US",
        ownershipInterestPpm: null,
      },
      source: {
        reference: positionSource.source,
        expectedDecisionId: null,
      },
    });

    await page.getByRole("button", { name: "Add or link 2 sources" }).click();
    await expect(
      page.getByText(
        "2 sources were reviewed into 1 legal entity. 2 source records remain unresolved.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 3, name: "Demo Seed Fund I, LP" }),
    ).toBeVisible();
    expect(exactBatchBody).toEqual({ expectedRevision: "b".repeat(64) });
    await expect(
      page
        .locator(".legal-entity-candidate")
        .filter({ hasText: "Demo Pharmacy" }),
    ).toBeVisible();

    const downloadPromise = page.waitForEvent("download");
    await exportButton.click();
    await page.getByRole("button", { name: /Download CSV/u }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(
      "keel-legal-entities-2026-09-01.csv",
    );
    expect(exportBody).toMatchObject({
      includeNeedsReview: true,
      includeHistorical: false,
      includeOtherEntityTypes: true,
    });
    expect(
      (exportBody as unknown as { fields: unknown[] }).fields,
    ).toHaveLength(16);
    expect((exportBody as unknown as { fields: unknown[] }).fields).toContain(
      "closure_details",
    );
    await expect(page).toHaveURL(/\/holdings\/entities$/u);
  },
);

for (const showExcluded of [false, true]) {
  test(
    `loads 140 current entities ${showExcluded ? "manually before excluded sources" : "automatically at the page end"} without extra reads`,
    { tag: showExcluded ? "@desktop-only" : "@mobile-only" },
    async ({ page }) => {
      let reads = 0;
      await page.route("**/api/legal-entities", (route) => {
        reads += 1;
        return route.fulfill({
          json: {
            ...initialInventory,
            candidates: [],
            excludedCandidates: showExcluded
              ? initialInventory.excludedCandidates
              : [],
            entities: [
              ...Array.from({ length: 140 }, (_, index) => ({
                ...initialInventory.entities[0]!,
                id: `synthetic-page-${index}`,
                legalName: `Synthetic ${String(index).padStart(3, "0")} LLC`,
              })),
              {
                ...initialInventory.entities[0]!,
                id: "synthetic-page-history",
                legalName: "Synthetic Historical LLC",
                interestStatus: "historical",
              },
            ],
          },
        });
      });
      await page.goto("/holdings/entities");
      await waitForView(page, ".legal-entities");
      const rows = page.locator(".legal-entity-row");
      await expect(rows).toHaveCount(25);
      const initialReads = reads;
      const current = page.getByRole("tab", { name: "Current · 140" });
      const historical = page.getByRole("tab", { name: "Historical · 1" });
      if (showExcluded) {
        await current.focus();
        await page.keyboard.press("ArrowRight");
        await expect(historical).toBeFocused();
        await page.keyboard.press("Enter");
      } else await historical.click();
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText("Synthetic Historical LLC");
      await current.click();
      await expect(rows).toHaveCount(25);
      const more = page.getByRole("button", {
        name: "Load more entities",
        exact: true,
      });
      await page.getByRole("button", { name: "Export", exact: true }).focus();
      await more.scrollIntoViewIfNeeded();
      if (showExcluded) {
        await more.click();
        await expect(rows).toHaveCount(50);
        await expect(rows.nth(25).getByRole("link")).toBeFocused();
      } else {
        await expect(rows).toHaveCount(50);
        await expect(
          page.getByRole("button", { name: "Export", exact: true }),
        ).toBeFocused();
      }
      const loadedRow = rows.nth(25).getByRole("link");
      await loadedRow.press("Enter");
      await expect(
        page.getByRole("button", { name: "Back to legal entities" }),
      ).toBeVisible();
      await page.goBack();
      await expect(loadedRow).toBeFocused();
      await expect(loadedRow).toBeInViewport();
      await expect(rows).toHaveCount(50);
      expect(reads).toBe(initialReads);
      await expectNoHorizontalOverflow(page);
    },
  );
}

async function routeGoogleExport(page: Page) {
  await page.route("**/api/legal-entities", (route) =>
    route.fulfill({ json: initialInventory }),
  );
  await page.route("**/api/legal-entity-export/options", (route) =>
    route.fulfill({
      json: {
        googleSheetsClientId: "synthetic-client.apps.googleusercontent.com",
      },
    }),
  );
  await page.route("https://accounts.google.com/gsi/client", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.google = { accounts: { oauth2: { initTokenClient: (config) => ({ requestAccessToken: () => {
      if (config.client_id !== 'synthetic-client.apps.googleusercontent.com' || config.scope !== 'https://www.googleapis.com/auth/drive.file' || config.include_granted_scopes !== false) throw new Error('Unexpected Google authorization scope');
      config.callback({ access_token: 'synthetic-oauth-token', expires_in: 3600, scope: config.scope });
    } }) } } };`,
    }),
  );
}

test(
  "creates a Google Sheet from selected records and columns and prevents unchanged resubmission",
  { tag: "@mobile-only" },
  async ({ page }) => {
    await routeGoogleExport(page);
    let tableInput: LegalEntityExportInput | null = null;
    let createCalls = 0;
    let googleBody: {
      sheets: Array<{
        data: Array<{
          rowData: Array<{
            values: Array<{ userEnteredValue: { stringValue: string } }>;
          }>;
        }>;
      }>;
    } | null = null;
    await page.route("**/api/legal-entity-export", async (route) => {
      expect(route.request().headers().authorization).toBeUndefined();
      tableInput = route.request().postDataJSON() as LegalEntityExportInput;
      await route.fulfill({
        json: legalEntityExportTable(initialInventory, tableInput),
      });
    });
    await page.route(
      "https://sheets.googleapis.com/v4/spreadsheets",
      async (route) => {
        if (route.request().method() === "OPTIONS") {
          await route.fulfill({
            headers: {
              "Access-Control-Allow-Origin": "*",
              "Access-Control-Allow-Headers": "Authorization,Content-Type",
            },
          });
          return;
        }
        createCalls += 1;
        expect(route.request().headers().authorization).toBe(
          "Bearer synthetic-oauth-token",
        );
        googleBody = route.request().postDataJSON() as typeof googleBody;
        await route.fulfill({
          json: { spreadsheetId: "synthetic_sheet_123" },
          headers: { "Access-Control-Allow-Origin": "*" },
        });
      },
    );
    await page.goto("/holdings/entities");
    await waitForView(page, ".legal-entities");
    await page.getByRole("button", { name: "Export", exact: true }).click();
    const create = page.getByRole("button", {
      name: "Create Google Sheet",
      exact: true,
    });
    await expect(create).toBeEnabled();
    const exportSnapshotStyle = await page.addStyleTag({
      content: ".topbar, .mobile-nav { visibility: hidden !important; }",
    });
    await page.mouse.move(0, 0);
    await expect(page.locator(".legal-entity-export")).toHaveScreenshot(
      "legal-entity-google-export.png",
      {
        animations: "disabled",
        caret: "hide",
      },
    );
    await exportSnapshotStyle.evaluate((style) => {
      style.textContent = "";
    });
    await page
      .getByRole("checkbox", { name: "Include unresolved source records" })
      .uncheck();
    await page.getByRole("checkbox", { name: "Notes", exact: true }).check();
    await create.click();
    await expect(
      page.getByRole("link", { name: "Open Google Sheet" }),
    ).toHaveAttribute(
      "href",
      "https://docs.google.com/spreadsheets/d/synthetic_sheet_123/edit",
    );
    await expect(
      page.getByRole("button", { name: "Google Sheet created", exact: true }),
    ).toBeDisabled();
    expect(createCalls).toBe(1);
    expect(tableInput).toMatchObject({
      includeNeedsReview: false,
      fields: expect.arrayContaining(["notes"]),
    });
    const rows = googleBody!.sheets[0]!.data[0]!.rowData;
    expect(rows).toHaveLength(3);
    expect(rows[0]!.values).toHaveLength(17);
    expect(rows[1]!.values[0]!.userEnteredValue).toEqual({
      stringValue: "Demo Family Holdings LLC",
    });
    await page
      .getByRole("checkbox", { name: "Include unresolved source records" })
      .check();
    await expect(create).toBeEnabled();
    await expectNoHorizontalOverflow(page);
  },
);

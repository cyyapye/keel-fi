import { waitForView } from "./stateful-view";
import type { TestInfo } from "@playwright/test";
import { expect, test, type Page } from "./api-mocked-test";
import {
  CreateLegalEntityInputSchema,
  ReviewLegalEntitySourceInputSchema,
  type CreateLegalEntityInput,
  type LegalEntityInventory,
  type LegalEntityRecord,
  type LegalEntitySourceSummary,
  type LegalNameResolutionInput,
} from "../packages/domain/src/legal-entities";
import { emptyInvestmentHoldingsView } from "./investment-holdings-fixtures";
import { routeHoldingsPage } from "./holdings-page-fixtures";
import {
  routeInvestmentReview,
  selectReviewSection,
} from "./investment-review-fixtures";

const source: LegalEntitySourceSummary = {
  source: { kind: "holding_position", id: "position_demo_conflict" },
  sourceDisplayName: "Demo Climate",
  sourceLabel: "Sydecar agreement",
  sourceAsOf: "2026-09-01",
  currentOwner: null,
  currentDecisionId: null,
  suggestedEntityType: null,
  relationship: "investment_vehicle",
  interestStatus: "current",
  financials: null,
  openedOn: null,
  legalEntityNameEvidence: {
    state: "unavailable",
    legalName: null,
    sourceField: null,
    problem: "conflicting",
    documents: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        fileName: "demo-subscription.pdf",
        sha256: "a".repeat(64),
        page: 2,
        quote: "Issuer: Demo Climate, LLC",
        citations: [
          {
            legalName: "Demo Climate, LLC",
            page: 2,
            quote: "Issuer: Demo Climate, LLC",
            role: "issuer",
          },
        ],
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        fileName: "demo-operating-agreement.pdf",
        sha256: "b".repeat(64),
        page: 1,
        quote: "Fund: Demo Climate LLC",
        citations: [
          {
            legalName: "Demo Climate LLC",
            page: 1,
            quote: "Fund: Demo Climate LLC",
            role: "fund",
          },
        ],
      },
    ],
  },
};
const existing: LegalEntityRecord = {
  id: "entity_demo_climate",
  versionId: "entity_demo_climate_v1",
  version: 1,
  legalName: "Demo Climate, LLC",
  entityType: "llc",
  relationship: "investment_vehicle",
  currentOwner: null,
  jurisdiction: null,
  formedOn: null,
  einLastFour: null,
  ownershipInterestPpm: null,
  interestStatus: "current",
  taxClassification: null,
  notes: null,
  recordedAt: "2026-09-01T12:00:00.000Z",
  sources: [],
};

async function setup(
  page: Page,
  evidence:
    | "conflicting"
    | "name_not_found"
    | "limit_reached"
    | "legacy_name_not_found"
    | "classes"
    | "issuer" = "conflicting",
) {
  const candidate = structuredClone(source);
  if (evidence !== "conflicting") {
    candidate.legalEntityNameEvidence = {
      state: "unavailable",
      legalName: null,
      sourceField: null,
      problem: evidence === "limit_reached" ? evidence : "name_not_found",
      documents: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          fileName: "demo-subscription.pdf",
          sha256: "a".repeat(64),
          page: null,
          quote: null,
          ...(evidence === "legacy_name_not_found" ? {} : { citations: [] }),
          scan: {
            version: 2,
            sha256: "a".repeat(64),
            outcome: "clean",
            findings: [],
            engineVersion: "1.4.3",
            databaseVersion: 100,
            databaseUpdatedAt: "2026-09-01T10:00:00.000Z",
            scannedAt: "2026-09-01T11:00:00.000Z",
          },
        },
      ],
    };
  }
  if (
    evidence === "name_not_found" ||
    evidence === "limit_reached" ||
    evidence === "issuer" ||
    evidence === "classes"
  ) {
    candidate.sourceLabel = "Tokenfolio agreement";
    const document = candidate.legalEntityNameEvidence.documents![0]!;
    document.provider = "tokenfolio";
    if (evidence === "name_not_found" || evidence === "limit_reached") {
      document.extractorVersion = 7;
      document.extractionProblem = evidence;
    }
  }
  if (evidence === "issuer" || evidence === "classes") {
    const legalName = "Demo Climate Investments VIII LLC";
    const quote = "Subscription accepted by: " + legalName + ", Class B";
    const subscription = candidate.legalEntityNameEvidence.documents![0]!;
    const title =
      "Operating Agreement of " +
      legalName +
      (evidence === "classes" ? ", Class A" : "");
    candidate.suggestedEntityType = "llc";
    candidate.mappedCompany = {
      companyId: "company-demo",
      mappingId: "mapping-demo",
      companyName: "Demo Climate Systems",
    };
    candidate.legalEntityNameEvidence = {
      state: "document_reported",
      legalName,
      sourceField: "Agreement, page 4",
      documents: [
        {
          ...subscription,
          page: 4,
          quote,
          extractorVersion: 9,
          ...(evidence === "issuer" ? { partialPageCount: 150 } : {}),
          citations: [
            {
              role: "subscription_issuer",
              legalName,
              page: 4,
              quote,
              interestClass: "Class B",
            },
          ],
        },
        {
          ...subscription,
          id: "22222222-2222-4222-8222-222222222222",
          sha256: "b".repeat(64),
          scan: { ...subscription.scan!, sha256: "b".repeat(64) },
          fileName: "demo-operating-agreement.pdf",
          extractorVersion: 8,
          page: 1,
          quote: title,
          citations: [
            evidence === "classes"
              ? {
                  role: "subscription_issuer",
                  interestClass: "Class A",
                  page: 1,
                  quote: title,
                  legalName,
                }
              : { role: "company_agreement", page: 1, quote: title, legalName },
          ],
        },
      ],
    };
  }
  const inventory: LegalEntityInventory = {
    version: 3,
    asOf: "2026-09-01T12:00:00.000Z",
    entities: [structuredClone(existing)],
    candidates: [
      candidate,
      {
        ...structuredClone(source),
        source: { kind: "holding_position", id: "position_demo_blocked" },
        sourceDisplayName: "Demo Blocked",
        legalEntityNameEvidence: {
          state: "unavailable",
          legalName: null,
          sourceField: null,
          problem: "security_blocked",
        },
      },
    ],
    excludedCandidates: [],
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
  const writes: unknown[] = [];
  let rejectWrite = false;
  const reviewedSource = (
    resolution: LegalNameResolutionInput | undefined,
  ): LegalEntitySourceSummary => {
    if (resolution === undefined) throw new Error("Missing review receipt");
    const document = candidate.legalEntityNameEvidence.documents?.find(
      (item) => item.id === resolution.documentId,
    );
    if (document === undefined) throw new Error("Missing supporting agreement");
    return {
      ...candidate,
      currentDecisionId: "decision_demo",
      nameResolution: {
        kind: resolution.kind,
        documentId: document.id,
        legalName: resolution.legalName,
        page: resolution.page,
        quote: resolution.quote,
        reason: resolution.reason,
        fileName: document.fileName,
        sha256: document.sha256,
        evidence: candidate.legalEntityNameEvidence,
      },
    };
  };
  await page.clock.setFixedTime(new Date("2026-09-01T12:00:00.000Z"));
  await routeHoldingsPage(page, {
    householdName: "Demo Household",
    holdings: [],
    investmentHoldings: emptyInvestmentHoldingsView,
    acceptedCashAccounts: [],
    pendingImports: [],
  });
  const company = candidate.mappedCompany;
  await routeInvestmentReview(
    page,
    candidate,
    company
      ? {
          mappings: [
            {
              id: company.mappingId,
              companyId: company.companyId,
              companyName: company.companyName,
              status: "active",
              decisionSource: "review",
            },
          ],
        }
      : {},
  );
  await page.route("**/api/legal-entities", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({ json: inventory });
    const input = CreateLegalEntityInputSchema.parse(
      route.request().postDataJSON(),
    );
    writes.push(input);
    if (rejectWrite)
      return route.fulfill({
        status: 409,
        json: {
          error:
            "The agreement evidence changed. Reload and compare the current names before saving.",
        },
      });
    const entity = {
      ...existing,
      ...input.profile,
      id: "new_demo_entity",
      sources: [reviewedSource(input.source?.nameResolution)],
    };
    inventory.entities.push(entity);
    inventory.candidates = inventory.candidates.filter(
      (item) => item.source.id !== candidate.source.id,
    );
    return route.fulfill({ status: 201, json: entity });
  });
  await page.route("**/api/legal-entity-sources/review", async (route) => {
    const input = ReviewLegalEntitySourceInputSchema.parse(
      route.request().postDataJSON(),
    );
    writes.push(input);
    if (rejectWrite)
      return route.fulfill({
        status: 409,
        json: {
          error:
            "The agreement evidence changed. Reload and compare the current names before saving.",
        },
      });
    const target = inventory.entities.find(
      (entity) =>
        input.decision.kind === "linked" &&
        entity.id === input.decision.legalEntityId,
    );
    if (target === undefined) throw new Error("Missing review target");
    target.sources.push(reviewedSource(input.nameResolution));
    inventory.candidates = inventory.candidates.filter(
      (item) => item.source.id !== candidate.source.id,
    );
    return route.fulfill({
      status: 201,
      json: { version: 1, decisionId: "decision_demo" },
    });
  });
  await page.goto("/holdings/entities");
  await waitForView(page, ".legal-entities");
  await page.getByRole("button", { name: /^Needs your review/u }).click();
  // Match the existing legal-entity screenshots: sticky navigation is not
  // part of a tall form's element capture. Functional tests keep its layout.
  if (
    evidence !== "issuer" &&
    evidence !== "classes" &&
    evidence !== "name_not_found" &&
    evidence !== "limit_reached"
  )
    await page.addStyleTag({
      content: ".topbar, .mobile-nav { visibility: hidden !important; }",
    });
  const row = page
    .locator(".legal-entity-candidate:visible, .entity-review")
    .filter({ hasText: "Demo Climate" });
  await expect(
    row
      .getByText(evidence === "conflicting" ? "Names disagree" : "Review PDF", {
        exact: true,
      })
      .first(),
  ).toBeVisible();
  await expect(
    page
      .locator(".legal-entity-candidate:visible, .entity-review")
      .filter({ hasText: "Demo Blocked" })
      .getByRole("button", { name: "Resolve name" }),
  ).toHaveCount(0);
  return {
    inventory,
    writes,
    row,
    reject: (value: boolean) => {
      rejectWrite = value;
    },
  };
}

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    await page.evaluate(() => document.documentElement.clientWidth),
  );
}

async function capture(page: Page, testInfo: TestInfo, state: string) {
  if (process.env.KEEL_CAPTURE_DESIGN_VARIANTS === "1") {
    await page.evaluate(async () => {
      await document.fonts.ready;
      window.scrollTo(0, 0);
    });
    await page.screenshot({
      path: testInfo.outputPath(state + ".png"),
      animations: "disabled",
      scale: "css",
      fullPage: true,
    });
  }
}

// Both layouts exercise the queued state and source link. The narrower view
// also covers the alternate explanation for the same recheck action.
for (const problem of ["name_not_found", "limit_reached"] as const) {
  test(
    problem === "limit_reached"
      ? "queues a targeted recheck after the previous reader reached its limit"
      : "queues a targeted recheck for an older clean agreement with no legal name",
    problem === "name_not_found" ? { tag: "@mobile-only" } : {},
    async ({ page }, testInfo) => {
      const { row, writes } = await setup(page, problem);
      await row
        .getByRole("button", { name: "Review PDF", exact: true })
        .click();
      await selectReviewSection(page, "Documents");
      const requests: unknown[] = [];
      await page.route(
        "**/api/legal-entity-documents/11111111-1111-4111-8111-111111111111/recheck",
        (route) => {
          requests.push(route.request().postDataJSON());
          return route.fulfill({
            status: 202,
            json: {
              version: 1,
              provider: "tokenfolio",
              runId: crypto.randomUUID(),
              status: "queued",
            },
          });
        },
      );
      await expect(row).toContainText(
        problem === "limit_reached"
          ? "The earlier check reached its reading limit."
          : "The earlier check found no exact vehicle name.",
      );
      if (problem === "limit_reached") await capture(page, testInfo, "missed");
      await row.getByRole("button", { name: "Recheck agreement" }).click();
      await expect(
        row.getByRole("button", { name: "Check queued" }),
      ).toBeDisabled();
      const progress = row.getByRole("link", { name: "View source progress" });
      await expect(progress).toBeVisible();
      await expect(progress).toHaveAttribute("href", "/holdings/sources");
      expect(requests).toEqual([{ provider: "tokenfolio" }]);
      expect(writes).toEqual([]);
      await noOverflow(page);
      if (problem === "limit_reached") await capture(page, testInfo, "recheck");
    },
  );
}

test(
  "requires a choice between different interest classes of the same LLC",
  { tag: "@mobile-only" },
  async ({ page }) => {
    const { row, writes } = await setup(page, "classes");
    await row.getByRole("button", { name: "Review PDF", exact: true }).click();
    const resolver = page.locator(".legal-name-resolver");
    await expect(resolver.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(
      resolver.getByRole("radio", { name: /Interest class: Class B/u }),
    ).toBeVisible();
    const proceed = resolver.getByRole("button", {
      name: "Continue with this name",
    });
    await expect(proceed).toBeDisabled();
    await resolver
      .getByRole("radio", { name: /Interest class: Class A/u })
      .check();
    await proceed.click();
    await page
      .locator(".legal-entity-editor")
      .getByRole("button", { name: "Add entity", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Edit legal entity", exact: true }),
    ).toBeVisible();
    expect(writes).toMatchObject([
      {
        source: {
          nameResolution: {
            legalName: "Demo Climate Investments VIII LLC",
            page: 1,
            documentId: "22222222-2222-4222-8222-222222222222",
            quote:
              "Operating Agreement of Demo Climate Investments VIII LLC, Class A",
          },
        },
      },
    ]);
  },
);

test("confirms the cited LLC without retyping its name or including the interest class", async ({
  page,
}, testInfo) => {
  const { row, writes } = await setup(page, "issuer");
  const legalName = "Demo Climate Investments VIII LLC";
  await row.getByRole("button", { name: "Review PDF", exact: true }).click();
  const resolver = page.locator(".legal-name-resolver");
  await expect(
    resolver.getByRole("radio", { name: /Demo Climate Investments/u }),
  ).toBeChecked();
  await expect(resolver).toContainText("Interest class: Class B");
  await expect(resolver).toContainText("demo-subscription.pdf · page 4");
  await expect(resolver).toContainText(
    "Keel read only the first 150 pages. Check the full PDF before confirming.",
  );
  await expect(resolver).toContainText(
    "Subscription accepted by: " + legalName + ", Class B",
  );
  await noOverflow(page);
  await capture(page, testInfo, "issuer");
  await resolver
    .getByRole("button", { name: "Continue with this name" })
    .click();
  const editor = page.locator(".legal-entity-editor");
  await expect(editor.getByLabel("Legal name", { exact: true })).toHaveValue(
    legalName,
  );
  await editor.getByRole("button", { name: "Add entity", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Edit legal entity", exact: true }),
  ).toBeVisible();
  expect(writes).toMatchObject([
    {
      profile: { legalName, entityType: "llc" },
      source: {
        nameResolution: {
          kind: "document_choice",
          legalName,
          page: 4,
          documentId: "11111111-1111-4111-8111-111111111111",
        },
      },
    },
  ]);
  await page.getByRole("button", { name: "Back to legal entities" }).click();
  await page.reload();
  await waitForView(page, ".legal-entities");
  await page
    .getByRole("searchbox", { name: "Search legal entities" })
    .fill("Systems");
  const result = page.locator(".legal-entity-row");
  await expect(result).toHaveCount(1);
  await expect(result).toContainText(legalName);
  await expect(result).toContainText("Demo Climate Systems");
  await expect(page.locator(".legal-entity-candidate:visible")).toHaveCount(0);
  await noOverflow(page);
  await capture(page, testInfo, "company");
});

test(
  "compares exact alternatives without preselecting and saves a reviewed entity",
  { tag: "@desktop-only" },
  async ({ page }) => {
    const { row, writes } = await setup(page);
    await row
      .getByRole("button", { name: "Resolve name", exact: true })
      .click();
    const resolver = row.getByRole("form", {
      name: "Resolve name for Demo Climate",
    });
    await expect(resolver.locator('input[type="radio"]:checked')).toHaveCount(
      0,
    );
    await expect(
      resolver.getByRole("button", { name: "Continue with this name" }),
    ).toBeDisabled();
    await expect(row).toHaveScreenshot("legal-name-resolution.png", {
      animations: "disabled",
      caret: "hide",
    });
    await noOverflow(page);
    await resolver.getByRole("button", { name: "Keep unresolved" }).click();
    expect(writes).toEqual([]);
    await row
      .getByRole("button", { name: "Resolve name", exact: true })
      .click();
    await resolver.getByRole("radio", { name: /^Demo Climate LLC /u }).check();
    await resolver
      .getByRole("button", { name: "Continue with this name" })
      .click();
    const editor = page.locator(".legal-entity-editor");
    await expect(editor.getByLabel("Legal name", { exact: true })).toHaveValue(
      "Demo Climate LLC",
    );
    await expect(
      editor.getByLabel("Legal name", { exact: true }),
    ).toHaveAttribute("readonly", "");
    await editor
      .getByRole("button", { name: "Add entity", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Edit legal entity", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Review saved.", { exact: true })).toHaveCount(
      0,
    );
    await page
      .getByRole("button", { name: "Back to legal entities", exact: true })
      .click();
    expect(
      (writes[0] as CreateLegalEntityInput).source?.nameResolution,
    ).toMatchObject({
      kind: "document_choice",
      legalName: "Demo Climate LLC",
      documentId: "22222222-2222-4222-8222-222222222222",
      page: 1,
      quote: "Fund: Demo Climate LLC",
      expectedEvidenceRevision: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });
    if (
      await page
        .getByRole("button", { name: "Back to legal entities", exact: true })
        .count()
    )
      await page
        .getByRole("button", { name: "Back to legal entities", exact: true })
        .click();
    await page.reload();
    await waitForView(page, ".legal-entities");
    await expect(
      page
        .locator(".legal-entity-candidate:visible, .entity-review")
        .filter({ hasText: "Demo Climate" }),
    ).toHaveCount(0);
    await page
      .getByRole("link", { name: "Open Demo Climate LLC details" })
      .click();
    await page.getByRole("button", { name: "Source history" }).click();
    await expect(page.locator(".entity-review")).toContainText(
      "Reviewed name: Demo Climate LLC",
    );
    await noOverflow(page);
  },
);

test(
  "validates manual name_not_found entry without requiring an excerpt or reason",
  { tag: "@desktop-only" },
  async ({ page }) => {
    const { row, writes } = await setup(page, "legacy_name_not_found");
    await row
      .getByRole("button", {
        name: "Review PDF",
        exact: true,
      })
      .click();

    await selectReviewSection(page, "Documents");
    await expect(row).toContainText(
      "Review the agreement and enter its exact name and page.",
    );
    await expect(row).not.toContainText("page and excerpt");
    await expect(row).toHaveScreenshot("legal-name-recovery-guidance.png", {
      animations: "disabled",
      caret: "hide",
    });
    await noOverflow(page);
    await selectReviewSection(page, "Identity");

    const resolver = row.getByRole("form");

    const submit = resolver.getByRole("button", {
      name: "Continue with this name",
    });
    const name = resolver.getByLabel("Exact legal name", { exact: true });
    const agreementPage = resolver.getByLabel("Agreement page", {
      exact: true,
    });
    await expect(resolver).toHaveAttribute("novalidate", "");
    await expect(submit).toBeDisabled();
    await expect(resolver.getByLabel("Reason for correction")).toHaveCount(0);
    await resolver.evaluate((form) => {
      form.dataset.invalidEvents = "0";
      form.addEventListener(
        "invalid",
        () => {
          form.dataset.invalidEvents = String(
            Number(form.dataset.invalidEvents) + 1,
          );
        },
        true,
      );
    });
    await name.press("Enter");
    await expect(resolver).toHaveAttribute("data-invalid-events", "0");
    await expect(row.locator(".legal-entity-editor")).toHaveCount(0);
    await name.fill("Demo Recognized LLC");
    await agreementPage.fill("4");
    // The only eligible supporting agreement is prefilled, not fabricated.
    await expect(
      resolver.getByRole("combobox", { name: "Supporting agreement" }),
    ).toContainText("demo-subscription.pdf");
    await expect(submit).toBeEnabled();
    await resolver
      .getByRole("combobox", { name: "Supporting agreement" })
      .click();
    await page
      .getByRole("option", { name: "demo-subscription.pdf", exact: true })
      .click();
    await expect(submit).toBeEnabled();
    const excerpt = resolver.getByLabel("Document excerpt");
    await agreementPage.fill("151");
    await expect(submit).toBeDisabled();
    await agreementPage.fill("4");
    await name.fill("   ");
    await expect(submit).toBeDisabled();
    await name.fill("Demo Recognized LLC");
    await excerpt.fill("Unrelated text");
    await expect(submit).toBeDisabled();
    await expect(excerpt).toHaveAttribute("aria-invalid", "true");
    await excerpt.fill("The issuer is Demo Recognized LLC.");
    await expect(submit).toBeEnabled();
    await excerpt.fill("");
    await expect(submit).toBeEnabled();
    // Do not capture a hover carried from a control that moved during editing.
    await page.mouse.move(0, 0);
    await expect(resolver).toHaveScreenshot("legal-name-entry.png", {
      animations: "disabled",
      caret: "hide",
    });
    await noOverflow(page);
    await submit.click();
    const editor = row.locator(".legal-entity-editor");
    await expect(editor).toBeVisible();
    const entityType = editor.getByRole("combobox", { name: "Entity type" });
    await expect(entityType).toBeEnabled();

    const add = editor.getByRole("button", {
      name: "Add entity",
      exact: true,
    });
    await expect(editor.locator("form")).toHaveAttribute("novalidate", "");
    await expect(add).toBeEnabled();
    await editor
      .getByRole("button", { name: "Additional details (optional)" })
      .click();
    await editor.getByLabel("EIN last four").fill("12");
    await expect(add).toBeDisabled();
    await expect(editor).toContainText("Enter exactly four digits");
    await editor.getByLabel("EIN last four").press("Enter");
    expect(writes).toHaveLength(0);
    await editor.getByLabel("EIN last four").fill("12345");
    await expect(add).toBeDisabled();
    await editor.getByLabel("EIN last four").fill("1234");
    await expect(editor.getByLabel("EIN last four")).toHaveValue("1234");
    await expect(add).toBeEnabled();
    // Participation and percentages now belong to the specific investment.
    // Their independent validation is covered in investment-review.visual.
    await expect(editor.getByLabel("Ownership interest")).toHaveCount(0);
    await expect(add).toBeEnabled();
    await add.click();
    await expect
      .poll(() => writes[0])
      .toMatchObject({
        profile: { entityType: "llc", relationship: "investment_vehicle" },
        source: {
          nameResolution: {
            kind: "document_entry",
            documentId: "11111111-1111-4111-8111-111111111111",
            legalName: "Demo Recognized LLC",
            page: 4,
            quote: null,
            reason: null,
          },
        },
      });
    if (
      await page
        .getByRole("button", { name: "Back to legal entities", exact: true })
        .count()
    )
      await page
        .getByRole("button", { name: "Back to legal entities", exact: true })
        .click();
    await page.reload();
    await waitForView(page, ".legal-entities");
    await page
      .getByRole("link", { name: "Open Demo Recognized LLC details" })
      .click();
    await page.getByRole("button", { name: "Source history" }).click();
    await expect(
      page.getByText(/Name entered by you: Demo Recognized LLC/),
    ).toBeVisible();

    await noOverflow(page);
  },
);

test(
  "keeps following content reachable in a 500-source queue with automatic observation",
  { tag: "@mobile-only" },
  async ({ page }) => {
    const requests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/"))
        requests.push(new URL(request.url()).pathname);
    });
    const { inventory } = await setup(page, "name_not_found");
    const document = structuredClone(inventory.candidates[0]!);
    inventory.candidates = Array.from({ length: 498 }, (_, index) => ({
      ...structuredClone(source),
      source: { kind: "holding_position" as const, id: `demo-scale-${index}` },
      sourceDisplayName: `Demo ${String(index).padStart(3, "0")}`,
      suggestedEntityType: "llc" as const,
      legalEntityNameEvidence: {
        state: "provider_reported" as const,
        legalName: `Demo ${String(index).padStart(3, "0")} LLC`,
        sourceField: "Fund Name",
      },
    }));
    inventory.candidates.push(
      {
        ...structuredClone(source),
        source: { kind: "holding_position", id: "demo-conflict-last" },
      },
      document,
    );
    if (
      await page
        .getByRole("button", { name: "Back to legal entities", exact: true })
        .count()
    )
      await page
        .getByRole("button", { name: "Back to legal entities", exact: true })
        .click();
    await page.reload();
    await waitForView(page, ".legal-entities");
    await page.getByRole("button", { name: /^Needs your review/u }).click();
    const rows = page.locator(
      ".legal-entity-candidate:visible, .entity-review",
    );
    await expect(rows).toHaveCount(25);
    await expect(rows.nth(0)).toContainText("Review PDF");
    await expect(rows.nth(1)).toContainText("Names disagree");
    await expect(rows.nth(2)).toContainText("Demo 000 LLC");
    await expect(page.getByText("Showing 25 of 500 sources")).toBeVisible();
    const loadMore = page.getByRole("button", {
      name: "Load more sources",
      exact: true,
    });
    // Known entities and Add entity follow this queue, so scrolling must leave
    // them reachable even when IntersectionObserver is available.
    await loadMore.scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(25);
    await page
      .getByRole("button", { name: "Add entity", exact: true })
      .scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(25);
    await loadMore.click();
    await expect(rows).toHaveCount(50);
    const scrollBefore = await page.evaluate(() => window.scrollY);
    // This synthetic queue has no corresponding saved position. Keep the
    // missing-review path explicit and fail on any other request.
    await expect(rows.nth(26)).toContainText("Demo 024 LLC");
    await page.route(
      "**/api/investment-positions/demo-scale-24/review",
      (route) =>
        route.request().method() === "GET"
          ? route.fulfill({
              status: 404,
              json: { error: "Investment not found." },
            })
          : route.fallback(),
    );
    await rows
      .nth(26)
      .getByRole("button", { name: "Review details", exact: true })
      .click();
    await expect(page.getByRole("alert")).toContainText(
      "Investment not found.",
    );
    const draft = page
      .getByRole("tabpanel", { name: "Identity", exact: true })
      .getByLabel("Legal name", { exact: true });
    await draft.fill("Demo Draft Still Here LLC");
    await selectReviewSection(page, "Ownership");
    await selectReviewSection(page, "Identity");
    await expect(draft).toHaveValue("Demo Draft Still Here LLC");
    await page
      .getByRole("button", { name: "Back to legal entities", exact: true })
      .click();
    await expect(rows).toHaveCount(50);
    await expect
      .poll(() => page.evaluate(() => window.scrollY))
      .toBeGreaterThanOrEqual(scrollBefore - 5);
    expect(
      requests.filter((path) => path === "/api/legal-entities"),
    ).toHaveLength(2);
    expect(
      requests.filter((path) =>
        [
          "/api/holdings-page",
          "/api/alpha",
          "/api/investment-holdings",
        ].includes(path),
      ),
    ).toEqual([]);
    await noOverflow(page);
  },
);

test(
  "keeps a stale resolution unsaved, reloads evidence, then links the exact existing entity",
  { tag: "@mobile-only" },
  async ({ page }) => {
    const { row, inventory, writes, reject } = await setup(page);
    reject(true);
    await row
      .getByRole("button", { name: "Resolve name", exact: true })
      .click();
    const resolver = row.getByRole("form");
    await resolver.getByRole("radio", { name: /^Demo Climate, LLC /u }).check();
    await resolver.getByRole("combobox", { name: "Save to" }).click();
    await page
      .getByRole("option", {
        name: "Link existing: Demo Climate, LLC",
        exact: true,
      })
      .click();
    await resolver
      .getByRole("button", { name: "Link entity", exact: true })
      .click();
    await expect(resolver).toContainText("The agreement evidence changed.");
    expect(inventory.entities[0]?.sources).toHaveLength(0);
    await resolver.getByRole("button", { name: "Reload evidence" }).click();
    await expect(resolver).toBeVisible();
    reject(false);
    await resolver.getByRole("radio", { name: /^Demo Climate, LLC /u }).check();
    await resolver.getByRole("combobox", { name: "Save to" }).click();
    await page
      .getByRole("option", {
        name: "Link existing: Demo Climate, LLC",
        exact: true,
      })
      .click();
    await resolver
      .getByRole("button", { name: "Link entity", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Edit legal entity", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Review saved.", { exact: true })).toHaveCount(
      0,
    );
    await page
      .getByRole("button", { name: "Back to legal entities", exact: true })
      .click();
    await expect(
      page
        .locator(".legal-entity-candidate:visible")
        .filter({ hasText: "Demo Climate" }),
    ).toHaveCount(0);
    expect(inventory.entities).toHaveLength(1);
    expect(writes).toHaveLength(2);
    expect(inventory.entities[0]?.sources[0]?.nameResolution).toMatchObject({
      legalName: "Demo Climate, LLC",
      kind: "document_choice",
    });
  },
);

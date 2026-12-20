import { describe, expect, it, vi } from "vitest";
import {
  extractLegalNameFromPages,
  extractLegalNameFromPdf,
} from "./legal-document-extraction";
import { syntheticAgreementPdf } from "./test-support/legal-documents";

describe("local legal document extraction", () => {
  it("separates a subscription issuer, class and portfolio company on each supported page", () => {
    const name = "Synthetic Coastal Investments VIII LLC";
    for (const excerpt of [
      "Subscription Agreement for Class B Membership Interests in " + name,
      "SUBSCRIPTION AGREEMENT\nClass B Interests of\n" + name,
      "Subscription Agreement\nFOR\n" + name + "\nClass B",
      name + ", Class B\nSUBSCRIPTION AGREEMENT",
      name + ", Class B Subscription Agreement",
      "ACCEPTED AND AGREED TO:\n" + name + ", Class B",
      "Execution Page\nCompany: " + name + " (Class B)",
      "Subscription Agreement\n" +
        name +
        ", Class B, a Delaware limited liability company (the “Company”).",
      "Operating Agreement\nOF\n" + name + " – Class B",
      "Issuer: " + name + ", Class B",
      "Issuer: " + name + "\nClass B",
      "Issuer: " + name + "\nClass B Membership Interests",
      "Issuer: Class B Units of " + name,
      "Acceptance of Subscription\nCompany:\n" + name + "\nClass B",
      "The undersigned hereby subscribes for Class B interests in " +
        name +
        ", a Delaware limited liability company (the “Company”).",
    ]) {
      const result = extractLegalNameFromPages([
        "Portfolio Company: Synthetic Coastal Storage LLC\nManager: Synthetic Advisory LLC",
        excerpt +
          "\nBy: Synthetic Advisory LLC, its Manager\nAdministrator: Synthetic Admin LLC\nPayment beneficiary: Synthetic Escrow LLC",
      ]);
      expect(result, excerpt).toMatchObject({
        problem: null,
        citations: [
          {
            legalName: name,
            interestClass: "Class B",
            page: 2,
            role: "subscription_issuer",
            quote: excerpt.replace(/\s+/gu, " "),
          },
        ],
        companyCitations: [
          { companyName: "Synthetic Coastal Storage LLC", page: 1 },
        ],
      });
    }
    expect(
      extractLegalNameFromPages(["Accepted by Fund Ridge LLC, Class B"]),
    ).toMatchObject({
      citations: [{ legalName: "Fund Ridge LLC", interestClass: "Class B" }],
    });
    const operating = "Operating Agreement of " + name + ", Class B";
    expect(
      extractLegalNameFromPages([
        "Issuer: " + name,
        "Operating Agreement of Synthetic Other LLC, Class A",
        operating,
      ]),
    ).toMatchObject({
      problem: null,
      citations: [
        {
          legalName: name,
          role: "subscription_issuer",
          page: 3,
          quote: operating,
          interestClass: "Class B",
        },
      ],
    });
    expect(
      extractLegalNameFromPages([
        "Issuer: " + name,
        "Accepted by: " + name + ", Class A",
        "Accepted by: " + name + ", Class B",
      ]),
    ).toMatchObject({
      problem: null,
      citations: [
        { legalName: name, page: 2, interestClass: "Class A" },
        { legalName: name, page: 3, interestClass: "Class B" },
      ],
    });
    for (const second of [
      "Issuer: Synthetic Second LLC, Class B",
      "Accepted by: Synthetic Second LLC, Class B",
      "Subscription Agreement for Class B units of Synthetic Second LLC",
    ]) {
      expect(
        extractLegalNameFromPages(["Issuer: Synthetic First LLC", second]),
        second,
      ).toMatchObject({
        problem: "conflicting",
        citations: [
          { legalName: "Synthetic First LLC", page: 1 },
          {
            legalName: "Synthetic Second LLC",
            page: 2,
            interestClass: "Class B",
            quote: second,
          },
        ],
      });
    }
    expect(
      extractLegalNameFromPages([
        "Subscription Agreement\nSynthetic First LLC",
        "Accepted by: Synthetic Second LLC",
      ]),
    ).toMatchObject({
      problem: "conflicting",
      citations: [
        { legalName: "Synthetic First LLC" },
        { legalName: "Synthetic Second LLC" },
      ],
    });
  });
  it("rejects unrelated parties and incomplete subscription names", () => {
    for (const text of [
      "Accepted by: Synthetic Advisors LLC, as Manager",
      "Accepted by: Synthetic Advisors LLC\nas Manager",
      "Issuer: Synthetic Advisors LLC\nas the Administrator",
      "Operating Agreement of Synthetic Storage LLC\nPortfolio Investment: The entity referred to as Synthetic Storage LLC.",
      "ACCEPTED BY:\nAdministrator: Synthetic Services LLC",
      "Wire instructions\nPayment Beneficiary: Synthetic Account LLC",
      "Wire instructions\nCompany: Synthetic Payee LLC",
      "Operating Agreement\nOF\nManager: Synthetic Advisory LLC",
      "Subscriber: Synthetic Member LLC\nClass B interests",
      "Operating Agreement of Synthetic Storage LLC\nPortfolio Company: Synthetic Storage LLC",
      "Accepted by: Synthetic Partners LLC\nManager: Synthetic Partners LLC",
      "Signature Page\nSynthetic Member LLC\nBy: Synthetic Director",
      "Operating Agreement of Synthetic Storage LLC\nUnderlying Company\nSynthetic Storage LLC",
      "Execution Page\nBy: Synthetic Partners LLC",
      "Subscription Agreement for Synthetic Split\nName LLC",
      "Accepted by: Synthetic First LLC or Synthetic Second LLC",
    ])
      expect(
        extractLegalNameFromPages(["Subscription Agreement", text]),
        text,
      ).toMatchObject({ problem: "name_not_found", citations: [] });
  });
  it.each([
    "“Portfolio Investment”: The entity referred to as Synthetic Orchard Global, LLC.",
    '"Portfolio Investment": The entity referred to as\nSynthetic Orchard Global, LLC.',
    "Portfolio Investment:\nThe entity referred to as Synthetic Orchard\nGlobal, LLC.",
  ])(
    "reads a defined portfolio investment and keeps its exact citation: %s",
    (definition) => {
      expect(
        extractLegalNameFromPages([
          "Subscription Agreement",
          `“Fund”: Synthetic Growth V, a Series of Synthetic Parent LLC\n\n${definition}\n\nPlease refer to the Platform for further information.`,
        ]),
      ).toMatchObject({
        companyCitations: [
          {
            companyName: "Synthetic Orchard Global, LLC",
            role: "portfolio_investment",
            page: 2,
            quote: definition.replace(/\s+/gu, " "),
          },
        ],
      });
    },
  );
  it.each([
    "Risk factors: “Portfolio Investment”: The entity referred to as Synthetic Orchard Global, LLC.",
    "“Portfolio Investment”: The entity referred to as Synthetic Orchard LLC or Synthetic Other LLC.",
    "“Portfolio Investment”: The entity referred to as\n“Manager”: Synthetic Manager LLC.",
    "“Portfolio Investment”: The entity referred to as Synthetic Orchard\fGlobal, LLC.",
    "“Portfolio Investment”: The entity referred to as the manager Synthetic Manager LLC.",
    "“Portfolio Investment”: The entity referred to as Synthetic Orchard LLC, subject to selection.",
  ])(
    "does not turn a mention, alternative, or incomplete definition into a company: %s",
    (text) => {
      expect(
        extractLegalNameFromPages(text.split("\f")).companyCitations,
      ).toEqual([]);
    },
  );
  it("keeps an explicitly reported underlying company separate from its vehicle", () => {
    expect(
      extractLegalNameFromPages([
        "Fund: Synthetic Growth IV LLC\nUnderlying Company: Synthetic Robotics Inc.",
        "Comparable companies: Synthetic Search Inc.\nManager: Synthetic Manager LLC",
      ]),
    ).toMatchObject({
      citations: [{ legalName: "Synthetic Growth IV LLC" }],
      companyCitations: [
        {
          companyName: "Synthetic Robotics Inc.",
          page: 1,
          role: "underlying_company",
          quote: "Underlying Company: Synthetic Robotics Inc.",
        },
      ],
    });
  });
  it("can read a linked memo's target company without inventing a vehicle name", () => {
    expect(
      extractLegalNameFromPages([
        "Investment memo\nTarget Company: Synthetic Robotics Inc.",
      ]),
    ).toMatchObject({
      problem: "name_not_found",
      citations: [],
      companyCitations: [{ companyName: "Synthetic Robotics Inc.", page: 1 }],
    });
    expect(
      extractLegalNameFromPages([
        "Synthetic Growth IV LLC invests in technology. Risks include competition from Synthetic Search Inc.\nCompany: Synthetic Manager LLC",
      ]),
    ).toMatchObject({ companyCitations: [] });
  });
  it("keeps disagreeing company claims for review instead of choosing one", () => {
    expect(
      extractLegalNameFromPages([
        "Target Company: Synthetic Robotics Inc.",
        "Underlying Company: Synthetic Tools Inc.",
      ]).companyCitations,
    ).toHaveLength(2);
  });
  it("preserves a complete exact vehicle name and page citation", () => {
    expect(
      extractLegalNameFromPages([
        "Investor: Synthetic Family LLC",
        "Issuer: Synthetic Atlas, a series of Synthetic Ventures LLC",
      ]),
    ).toMatchObject({
      problem: null,
      pageCount: 2,
      citations: [
        {
          legalName: "Synthetic Atlas, a series of Synthetic Ventures LLC",
          page: 2,
          quote: "Issuer: Synthetic Atlas, a series of Synthetic Ventures LLC",
          role: "issuer",
        },
      ],
    });
  });
  it("reads an explicit governing-agreement title without deriving names", () => {
    expect(
      extractLegalNameFromPages([
        "LIMITED LIABILITY COMPANY AGREEMENT\n\nOF\n\nSynthetic Atlas SPV LLC\nManager: Synthetic Administrator LLC",
      ]),
    ).toMatchObject({
      problem: null,
      citations: [
        { legalName: "Synthetic Atlas SPV LLC", role: "company_agreement" },
      ],
    });
  });
  it.each([
    "Investor: Synthetic Investor LLC\nManager: Synthetic Administrator LLC\nPortfolio Company: Synthetic Labs LLC",
    "Entity: Synthetic Investor LLC\nInvestment: Synthetic Atlas",
    "Subscription Agreement\nThe company Synthetic Atlas LLC is managed by Synthetic Manager LLC.",
    "LIMITED LIABILITY COMPANY AGREEMENT\nOF\nSynthetic Very Long\nVehicle LLC",
    "Filename: Synthetic Atlas LLC.pdf",
    "LIMITED LIABILITY COMPANY AGREEMENT\nOF\nSYNTHETIC PARENT LLC\n“Parent LLC”: Synthetic Parent LLC\nThe invested series is defined in a separate agreement.",
  ])(
    "does not treat labels, investor/manager names or truncated names as vehicle evidence: %s",
    (text) => {
      expect(extractLegalNameFromPages([text])).toMatchObject({
        problem: "name_not_found",
        citations: [],
      });
    },
  );
  it("does not silently normalize conflicting punctuation or case", () => {
    expect(
      extractLegalNameFromPages([
        "Issuer: Synthetic Atlas, LLC",
        "Issuer: Synthetic Atlas LLC",
      ]),
    ).toMatchObject({
      problem: "conflicting",
      citations: [
        {
          legalName: "Synthetic Atlas, LLC",
          page: 1,
          quote: "Issuer: Synthetic Atlas, LLC",
          role: "issuer",
        },
        {
          legalName: "Synthetic Atlas LLC",
          page: 2,
          quote: "Issuer: Synthetic Atlas LLC",
          role: "issuer",
        },
      ],
    });
  });

  it("reports a limit instead of dropping alternatives beyond the bounded choice list", () => {
    expect(
      extractLegalNameFromPages(
        Array.from(
          { length: 9 },
          (_, index) => `Issuer: Synthetic Vehicle ${index} LLC`,
        ),
      ),
    ).toMatchObject({ problem: "limit_reached", citations: [] });
  });
  it("uses the exact defined fund, not its uppercase cover, parent or administrator", () => {
    expect(
      extractLegalNameFromPages([
        "LIMITED LIABILITY COMPANY AGREEMENT\nOF\nSYNTHETIC FIRST, A SERIES OF SYNTHETIC PARENT LLC",
        "“Fund”: Synthetic First, a Series of Synthetic Parent LLC, established as a Series under the Parent LLC\nAgreement.\n“Administrator”: Synthetic Admin LLC\n“Parent LLC”: Synthetic Parent LLC.",
      ]),
    ).toMatchObject({
      problem: null,
      citations: [
        {
          legalName: "Synthetic First, a Series of Synthetic Parent LLC",
          page: 2,
          role: "fund",
        },
      ],
    });
  });
  it("keeps compartment/certificate structures distinct from their representative LLC", () => {
    expect(
      extractLegalNameFromPages([
        "Synthetic Series VII, as a compartment of and duly represented by Synthetic Representative LLC, as Issuer.\nEQUITY CERTIFICATES SUBSCRIPTION AGREEMENT",
      ]),
    ).toMatchObject({
      problem: "other_structure",
      citations: [],
      structure: {
        kind: "compartment",
        page: 1,
        parties: [
          { legalName: "Synthetic Series VII", role: "compartment", page: 1 },
          {
            legalName: "Synthetic Representative LLC",
            role: "representative",
            page: 1,
          },
        ],
        instrument: { label: "Equity certificates", page: 1 },
      },
    });
  });
  it.each([
    ["Parent", "LLC Agreement."],
    ["the", "Parent LLC Agreement."],
  ])(
    "reads a complete source name when only its parent qualification wraps after %s",
    (ending, nextLine) => {
      const name = "Synthetic Atlas, a Series of Synthetic Parent LLC";
      const prefix = ending === "Parent" ? "under the Parent" : "under the";
      const definition = `“Fund”: ${name}, established as a Series ${prefix}\n${nextLine}`;
      expect(extractLegalNameFromPages([definition])).toMatchObject({
        version: 9,
        problem: null,
        citations: [
          {
            legalName: name,
            page: 1,
            role: "fund",
            quote: definition.replace("\n", " "),
          },
        ],
      });
    },
  );

  it("keeps an unrecognized compartment clause reviewable without substituting another LLC", () => {
    const result = extractLegalNameFromPages([
      "Issuer: Synthetic Unrelated LLC\nThe arrangement operates as a compartment of and duly represented by an administrator.\nInvestor: Synthetic Investor LLC",
    ]);
    expect(result).toMatchObject({
      problem: "other_structure",
      citations: [],
      structure: { page: 1, parties: [], instrument: null },
    });
    expect(result.structure?.quote).toContain("compartment");
  });
  it("keeps oversized party clauses bounded without returning a truncated name", () => {
    const result = extractLegalNameFromPages([
      `${"Synthetic ".repeat(98)}Series I, as a compartment of and duly represented by ${"Synthetic ".repeat(98)}Holdings LLC, as Issuer.`,
    ]);
    expect(result).toMatchObject({
      problem: "other_structure",
      citations: [],
      structure: { parties: [] },
    });
    expect(result.structure?.quote.length).toBeLessThanOrEqual(2_000);
  });
  it.each([
    "“Fund”: Synthetic Atlas, a Series of\nSynthetic Parent LLC, established as a Series under the Parent LLC Agreement.",
    "“Fund”: Synthetic Atlas LLC, established as a Series under the\n“Manager”: Synthetic Manager LLC",
  ])(
    "does not join a split name or another role to complete a qualification: %s",
    (text) => {
      expect(extractLegalNameFromPages([text])).toMatchObject({
        problem: "name_not_found",
        citations: [],
      });
    },
  );
  it("keeps scans and safety limits explicit", async () => {
    // The live page and byte limit probes both deliver this complete page
    // before truncation. Exercise the issuer rule without starting Poppler.
    const quote = "Accepted by: Synthetic Atlas SPV LLC, Class B";
    const prefix = extractLegalNameFromPages(
      [
        "Subscription Agreement",
        [
          quote,
          "Management fee: 2%",
          "Underlying Company: Synthetic Orchard Inc.",
        ].join("\n"),
      ],
      true,
    );
    expect(prefix.partial).toBe(true);
    expect(prefix.companyCitations).toBeUndefined();
    expect(prefix.economicsCitations).toBeUndefined();
    expect(prefix.citations).toEqual([
      {
        role: "subscription_issuer",
        legalName: "Synthetic Atlas SPV LLC",
        interestClass: "Class B",
        page: 2,
        quote,
      },
    ]);
    for (const page of [
      "Issuer: Synthetic Atlas, a Series of Synthetic Parent LLC",
      "Management fee: 2%",
      "Administrator: Synthetic Other LLC",
      "Synthetic Manager LLC Subscription Agreement",
    ])
      expect(extractLegalNameFromPages([page], true)).toMatchObject({
        problem: "limit_reached",
        citations: [],
      });
    for (const page of [
      "Issuer: Synthetic Atlas SPV LLC",
      "Operating Agreement\nOF\nSynthetic Atlas SPV LLC",
    ])
      expect(extractLegalNameFromPages([page], true)).toMatchObject({
        partial: true,
        citations: [
          { role: "subscription_issuer", legalName: "Synthetic Atlas SPV LLC" },
        ],
      });
    expect(extractLegalNameFromPages([" "])).toMatchObject({
      problem: "unreadable",
    });
    expect(
      extractLegalNameFromPages(Array.from({ length: 151 }, () => "text")),
    ).toMatchObject({ problem: "limit_reached" });
    expect(
      await extractLegalNameFromPdf(
        new TextEncoder().encode("<html>Sign in</html>"),
      ),
    ).toMatchObject({ problem: "unreadable" });
    expect(
      await extractLegalNameFromPdf(new Uint8Array(8 * 1024 * 1024 + 1)),
    ).toMatchObject({ problem: "limit_reached" });
  });
  it("fails closed when sandbox configuration is missing, even if host Poppler exists", async () => {
    vi.stubEnv(
      "KEEL_PDF_SANDBOX_CONFIG",
      "/nonexistent/synthetic-pdf-sandbox.json",
    );
    try {
      expect(
        await extractLegalNameFromPdf(syntheticAgreementPdf()),
      ).toMatchObject({
        problem: "extractor_unavailable",
        citations: [],
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
  // Real Docker/Poppler proof lives in mandatory pdf-sandbox-verify, outside
  // Vitest's general 5-second unit-test pool. Its exact name/page assertions
  // remain release gates, alongside the adversarial runtime probes.
});

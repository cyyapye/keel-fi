import {
  runwayList,
  runwayDetail,
  runwayPreview,
  runwayReport,
  settings,
} from "@keel/domain/runway";
import {
  goalResource,
  goalVersions,
  goalList,
  goalReceipt,
  newGoal,
  goalPatch,
} from "./goals";
import {
  positionPage,
  positionDetail,
  accountPage,
  account,
  liabilityPage,
  liability,
  baselineDetail,
  citation,
} from "./resources";
import { z } from "zod";
import { wealthRange, wealthHistory } from "@keel/domain/wealth-history";
import { saleInput, saleOutput } from "@keel/domain/sale-preview";
import { portfolioPerformance, sourcePage } from "./portfolio";
import {
  InvestmentTransactionsPageSchema,
  InvestmentTaxLotsPageSchema,
  InvestmentReconciliationSchema,
} from "@keel/domain/investment-history";
import {
  debtAssumptionRule,
  errorBody,
  marksPage,
  outlook,
  previewInput,
} from "./contract";

const ref = (name: string) => ({ $ref: "#/components/schemas/" + name });
function response(name: string, description: string) {
  return {
    description,
    content: { "application/json": { schema: ref(name) } },
  };
}
const errors = {
  "400": response("Error", "Invalid arguments"),
  "401": response("Error", "Missing or invalid authentication at the Worker"),
  "403": response("Error", "No matching household grant"),
  "429": {
    ...response("Error", "Request limit reached"),
    headers: {
      "Retry-After": {
        description: "Seconds before sending another request",
        schema: { type: "integer" },
      },
    },
  },
  "503": response("Error", "Data or request admission unavailable"),
};
const cursor = {
  in: "query",
  name: "after",
  schema: { type: "string" },
  description:
    "Copy nextAfter from the previous response, including when a filtered page is empty.",
};
const historyParameters = (positionRequired: boolean) => [
  {
    in: "query",
    name: "positionId",
    required: positionRequired,
    schema: { type: "string" },
    description:
      "Canonical position ID. Transactions require exactly one positionId or accountId.",
  },
  ...(!positionRequired
    ? [
        {
          in: "query",
          name: "accountId",
          schema: { type: "string" },
          description:
            "Use the container: accountId from a position; includes security-less account activity.",
        },
      ]
    : []),
  {
    in: "query",
    name: "readContextId",
    schema: { type: "string" },
    description:
      "Reuse context.readContextId across tools and pages. A changed projection returns 409; restart all related reads.",
  },
];
const idParam = (name: string) => ({
  in: "path",
  name,
  required: true,
  schema: { type: "string" },
});
function readOperation(
  operationId: string,
  summary: string,
  schema: string,
  parameters: object[],
) {
  return {
    operationId,
    summary,
    parameters,
    responses: {
      "200": response(schema, summary),
      "409": response(
        "Error",
        "History changed; restart with a new readContextId",
      ),
      "404": response("Error", "Resource missing or outside the household"),
      ...errors,
    },
  };
}
function goalMutation(create: boolean) {
  const code = create ? "201" : "200";
  return {
    operationId: create ? "createGoal" : "reviseGoal",
    summary: create
      ? "Save an owner-directed dated goal"
      : "Revise or archive a goal",
    parameters: [
      ...(create
        ? []
        : [
            idParam("goalId"),
            {
              in: "header",
              name: "If-Match",
              required: true,
              schema: { type: "string" },
              description: "ETag from the last read",
            },
          ]),
      {
        in: "header",
        name: "Idempotency-Key",
        required: true,
        schema: { type: "string", minLength: 1, maxLength: 128 },
        description: "Reuse the same key and exact request on retry.",
      },
    ],
    requestBody: {
      required: true,
      content: {
        "application/json": { schema: ref(create ? "NewGoal" : "GoalPatch") },
      },
    },
    responses: {
      [code]: {
        ...response("GoalReceipt", "Committed goal revision and actor"),
        headers: {
          ETag: { schema: { type: "string" } },
          Location: { schema: { type: "string" } },
        },
      },
      "404": response("Error", "Goal not found"),
      "409": response(
        "Error",
        "Key reuse, archive, template or primary goal conflict",
      ),
      "412": response("Error", "Revision changed. Reread the goal."),
      "428": response("Error", "Missing revision precondition"),
      "413": response("Error", "Body exceeds 8 KiB"),
      ...errors,
    },
  };
}
const goalCursor = {
  in: "query",
  name: "afterGoal",
  required: false,
  schema: { type: "string", pattern: "^[1-9][0-9]{0,14}$" },
  description: "Copy nextAfterGoal to retrieve subsequent saved goals.",
};
const scenarios =
  "Uses the last recorded balances as starting values on evaluatedOn. USD integer cents. Constant net wealth change uses actual days / 365. Net change includes all gains, losses, income and spending. Liquidity uses constant household and business burn, reviewed debt payment treatments, no future inflows or private exits. An immediate outflow is a liquidity stress only. A missing measure is null.";
type OpenApiDocument = {
  openapi: string;
  info: object;
  servers: { url: string }[];
  security: object[];
  components: {
    securitySchemes: Record<string, object>;
    schemas: Record<string, unknown>;
  };
  paths: Record<string, Record<string, object>>;
};
let document: OpenApiDocument | undefined;
export function openApi() {
  if (document) return document;
  document = {
    openapi: "3.1.0",
    info: {
      title: "Keel owner outlook API",
      version: "1.0.0",
      description: scenarios,
    },
    servers: [{ url: "/api/v1" }],
    security: [{ accessClientId: [], accessClientSecret: [] }],
    components: {
      securitySchemes: {
        accessClientId: {
          type: "apiKey",
          in: "header",
          name: "CF-Access-Client-Id",
        },
        accessClientSecret: {
          type: "apiKey",
          in: "header",
          name: "CF-Access-Client-Secret",
        },
      },
      schemas: Object.fromEntries(
        Object.entries({
          Outlook: outlook,
          WealthHistory: wealthHistory,
          PortfolioPerformance: portfolioPerformance,
          InvestmentSources: sourcePage,
          RunwayList: runwayList,
          RunwayDetail: runwayDetail,
          RunwayInput: runwayPreview,
          RunwayResult: z.object({
            saved: z.literal(false),
            revision: z.string(),
            baseline: z.string().nullable(),
            settings,
            report: runwayReport,
          }),
          SaleInput: saleInput,
          SalePreview: saleOutput,
          Preview: previewInput,
          Marks: marksPage,
          Goal: goalResource,
          GoalPage: goalList,
          GoalVersions: goalVersions,
          GoalReceipt: goalReceipt,
          NewGoal: newGoal,
          GoalPatch: goalPatch,
          PositionPage: positionPage,
          Position: positionDetail,
          AccountPage: accountPage,
          Account: account,
          Liability: liability,
          LiabilityPage: liabilityPage,
          Baseline: baselineDetail,
          Evidence: citation,
          Error: errorBody,
          InvestmentTransactions: InvestmentTransactionsPageSchema,
          InvestmentTaxLots: InvestmentTaxLotsPageSchema,
          InvestmentReconciliation: InvestmentReconciliationSchema,
        }).map(([name, schema]) => [
          name,
          z.toJSONSchema(schema, { target: "draft-2020-12" }),
        ]),
      ),
    },
    paths: {
      "/wealth-history": {
        get: readOperation(
          "getWealthHistory",
          "Read sampled recorded assets and net worth in USD cents. Check dates and missing debt or asset reasons. Never infer investment returns from net worth.",
          "WealthHistory",
          [
            {
              in: "query",
              name: "range",
              required: true,
              schema: { type: "string", enum: wealthRange.options },
            },
          ],
        ),
      },
      "/portfolio-performance": {
        get: readOperation(
          "getPortfolioPerformance",
          "Read open holdings and strict returns, private after-carry return, TVPI and DPI. Use USD cents and ratios in ppm. Report eligible counts, estimates, at-cost values and unknown carry. Returns are cumulative. Investment capital is not tax basis.",
          "PortfolioPerformance",
          [],
        ),
      },
      "/investment-sources": {
        get: readOperation(
          "listInvestmentSources",
          "Read investment source freshness, latest linked sync failures and history capture gaps. Match connectionId to positions. A linked import need not be accepted. Null means unknown. Check lotReport on every positions page.",
          "InvestmentSources",
          [cursor],
        ),
      },
      "/runway": {
        get: readOperation(
          "listRunway",
          "Read accepted Runway assets, obligations and saved scenarios. Use next for after. Use olderBaseline for beforeBaseline. Select a historical inventory with baselineId. Current ownership, source exclusions and debt checks apply. Unknown access or proceeds cannot fund bills.",
          "RunwayList",
          [
            { in: "query", name: "after", schema: { type: "string" } },
            {
              in: "query",
              name: "baselineId",
              schema: { type: "string", format: "uuid" },
            },
            {
              in: "query",
              name: "beforeBaseline",
              schema: { type: "string", format: "uuid" },
            },
          ],
        ),
      },
      "/runway/{id}": {
        get: readOperation(
          "getRunway",
          "Read a frozen Runway scenario and its original sources. Pass savedId to previewRunway for replay.",
          "RunwayDetail",
          [idParam("id")],
        ),
      },
      "/runway/preview": {
        post: {
          ...readOperation(
            "previewRunway",
            "Unsaved Runway preview. Pass savedId or pin revision from listRunway. USD cents, rates in ppm. Report bridge gaps and missing coverage first. Success is conditional on diversification. No trades or changes to the plan.",
            "RunwayResult",
            [],
          ),
          requestBody: {
            required: true,
            content: { "application/json": { schema: ref("RunwayInput") } },
          },
        },
      },
      "/sales/preview": {
        post: {
          ...readOperation(
            "previewSale",
            "Preview an unsaved hypothetical USD sale from complete reported lots. Pin position snapshot and read context. Check reason, dates, truncated selections and assumptions. Gross gains by holding period exclude taxes and fees. No order, election or plan change.",
            "SalePreview",
            [],
          ),
          requestBody: {
            required: true,
            content: { "application/json": { schema: ref("SaleInput") } },
          },
          responses: {
            ...readOperation(
              "previewSale",
              "Hypothetical sale",
              "SalePreview",
              [],
            ).responses,
            "413": response("Error", "Preview exceeds 8 KiB"),
          },
        },
      },
      "/investment-transactions": {
        get: readOperation(
          "listInvestmentTransactions",
          "Read broker investment activity and corrections. Requires holdings and cash access. Coverage is provider-reported; posting and order-initiation dates are not execution times.",
          "InvestmentTransactions",
          [
            ...historyParameters(false),
            cursor,
            {
              in: "query",
              name: "from",
              schema: { type: "string", format: "date" },
            },
            {
              in: "query",
              name: "through",
              schema: { type: "string", format: "date" },
            },
            {
              in: "query",
              name: "type",
              schema: {
                type: "string",
                enum: ["buy", "sell", "cash", "fee", "transfer", "cancel"],
              },
            },
          ],
        ),
      },
      "/tax-lots": {
        get: readOperation(
          "listTaxLots",
          "Read remaining broker-reported lots. Missing lots are unavailable, not zero. Separate plan estimates carry an as-of date and cannot establish reported coverage or support sale previews. Highest-basis sorting covers reported comparable lots only.",
          "InvestmentTaxLots",
          [
            ...historyParameters(true),
            cursor,
            {
              in: "query",
              name: "sort",
              schema: { type: "string", enum: ["highest_basis", "oldest"] },
            },
          ],
        ),
      },
      "/investment-reconciliation": {
        get: readOperation(
          "getInvestmentReconciliation",
          "Read stored trade-inclusion evidence and reconciliation limits. Never infer a purchase from a position change, treat a price or refresh timestamp as quantity-effective time, or add transactions to snapshot asset values.",
          "InvestmentReconciliation",
          historyParameters(true),
        ),
      },
      "/goals": {
        get: readOperation("listGoals", "List saved goals", "GoalPage", [
          cursor,
          {
            in: "query",
            name: "status",
            schema: { type: "string", enum: ["active", "archived"] },
          },
        ]),
        post: goalMutation(true),
      },
      "/goals/{goalId}": {
        get: {
          ...readOperation(
            "getGoal",
            "Read current goal and revision",
            "Goal",
            [idParam("goalId")],
          ),
          responses: {
            "200": {
              ...response("Goal", "Saved goal"),
              headers: { ETag: { schema: { type: "string" } } },
            },
            "404": response("Error", "Unknown goal"),
            ...errors,
          },
        },
        patch: goalMutation(false),
      },
      "/goals/{goalId}/versions": {
        get: readOperation(
          "listGoalVersions",
          "Read goal revisions in order",
          "GoalVersions",
          [idParam("goalId"), cursor],
        ),
      },
      "/accounts": {
        get: readOperation(
          "listAccounts",
          "List account records and accepted cash balances",
          "AccountPage",
          [
            cursor,
            {
              in: "query",
              name: "baselineId",
              schema: { type: "string" },
              description: "Restrict to cash items in a pinned baseline.",
            },
          ],
        ),
      },
      "/accounts/{accountId}": {
        get: readOperation("getAccount", "Read an account", "Account", [
          idParam("accountId"),
        ]),
      },
      "/positions": {
        get: readOperation(
          "listPositions",
          "List positions, quantities, cost bases and portfolio-wide lot coverage, including excluded records",
          "PositionPage",
          [cursor],
        ),
      },
      "/positions/{positionId}": {
        get: readOperation(
          "getPosition",
          "Read position quantity, cost basis, terms, exposures and dated valuations",
          "Position",
          [
            idParam("positionId"),
            {
              in: "query",
              name: "afterExposure",
              schema: { type: "string" },
              description:
                "Copy nextAfterExposure to read the next page of underlying exposures.",
            },
          ],
        ),
      },
      "/liabilities": {
        get: readOperation(
          "listLiabilities",
          "List reviewed obligations",
          "LiabilityPage",
          [cursor],
        ),
      },
      "/liabilities/{liabilityId}": {
        get: readOperation(
          "getLiability",
          "Read a reviewed obligation",
          "Liability",
          [idParam("liabilityId")],
        ),
      },
      "/baselines/{baselineId}": {
        get: readOperation(
          "getBaseline",
          "Read accepted wealth components and supporting records",
          "Baseline",
          [idParam("baselineId")],
        ),
      },
      "/evidence/{evidenceId}": {
        get: readOperation(
          "getEvidence",
          "Read source metadata for an outlook citation",
          "Evidence",
          [idParam("evidenceId")],
        ),
      },
      "/openapi.json": {
        get: {
          operationId: "describeApi",
          summary: "Discover the owner API contract",
          responses: { "200": { description: "OpenAPI contract" }, ...errors },
        },
      },
      "/outlook": {
        get: {
          operationId: "getOutlook",
          summary:
            "Read saved goal gaps, tracked wealth and a 365-day liquidity scenario",
          description: scenarios,
          parameters: [goalCursor],
          responses: {
            "200": response(
              "Outlook",
              "Current accepted record and unsaved outlook",
            ),
            ...errors,
          },
        },
      },
      "/outlook/preview": {
        post: {
          operationId: "previewOutlook",
          summary: `Preview dated net-worth targets and reserves without saving. Amounts are integer USD cents. requiredAnnualNetIncreaseMinor is the break-even increase. It does not predict returns. ${debtAssumptionRule}`,
          description:
            scenarios +
            " Supply annualNetWorthChangeMinor to model a dated result. requiredAnnualNetIncreaseMinor is a break-even rate of change, not an expected return.",
          parameters: [goalCursor],
          requestBody: {
            required: true,
            content: { "application/json": { schema: ref("Preview") } },
          },
          responses: {
            "200": response("Outlook", "Unsaved scenario"),
            "413": response("Error", "Body exceeds 8 KiB"),
            ...errors,
          },
        },
      },
      "/marks": {
        get: {
          operationId: "listBaselineMarks",
          summary:
            "Inspect values in one accepted baseline, subsequent provider observations, reviewed marks and public evidence",
          description:
            "A source capture date is distinct from a mark date. Public signals are company observations. Membership and baseline values are immutable. Later evidence is current at each page read. Prices use millionths of USD per share. Email coverage is unavailable.",
          parameters: [
            {
              name: "baselineId",
              in: "query",
              required: true,
              schema: { type: "string" },
              description: "Use baseline.id from the outlook.",
            },
            {
              name: "after",
              in: "query",
              schema: { type: "string" },
              description:
                "Copy nextAfter. Each page contains up to 50 positions.",
            },
          ],
          responses: {
            "200": response("Marks", "Baseline positions and source evidence"),
            "404": response("Error", "Unknown or inaccessible baseline"),
            ...errors,
          },
        },
      },
    },
  };
  return document;
}

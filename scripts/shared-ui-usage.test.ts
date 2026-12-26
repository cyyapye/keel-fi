import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import * as ts from "../packages/config/compiler";
import { afterAll, describe, expect, it } from "vitest";
import { prove } from "./test-support/prove";

const webSourceDirectory = resolve(import.meta.dirname, "../apps/web/src");

function reactSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return reactSourceFiles(path);
    }
    return entry.isFile() && /\.tsx$/u.test(entry.name) ? [path] : [];
  });
}

const api = new ts.API();
afterAll(() => api.close());
function sourceFacts(source: string) {
  using lease = api.createSourceFile("screen.tsx", source);
  const file = lease.sourceFile;
  const inputs = new Set<string>();
  for (const statement of file.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== "@keel/ui"
    )
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const specifier of bindings.elements) {
        if ((specifier.propertyName ?? specifier.name).text === "Input")
          inputs.add(specifier.name.text);
      }
    } else if (bindings && ts.isNamespaceImport(bindings)) {
      inputs.add(`${bindings.name.text}.Input`);
    }
  }
  const elements: {
    component: string;
    attributes: Map<string, string>;
  }[] = [];
  const nativeDateInputs: { component: string; line: number }[] = [];
  let navigationIndicators = 0;
  const disclosureIndicatorCounts: number[] = [];
  function visit(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const component = node.tagName.getText(file);
      if (component === "CollapsibleTrigger") {
        const trigger = ts.isJsxOpeningElement(node) ? node.parent : node;
        disclosureIndicatorCounts.push(
          trigger.getText(file).match(/<DisclosureIndicator\b/gu)?.length ?? 0,
        );
      }
      const attributes = new Map<string, string>();
      let nativeDate = false;
      for (const attribute of node.attributes.properties) {
        if (!ts.isJsxAttribute(attribute)) continue;
        const name = attribute.name.getText(file);
        const value = attribute.initializer;
        const expression =
          value && ts.isJsxExpression(value) ? value.expression : value;
        const literal =
          expression &&
          (ts.isStringLiteral(expression) ||
            ts.isNoSubstitutionTemplateLiteral(expression));
        attributes.set(
          name,
          value === undefined
            ? "true"
            : literal
              ? expression.text
              : (expression?.getText(file) ?? ""),
        );
        if (name === "type" && literal && expression.text === "date")
          nativeDate = true;
      }
      elements.push({ component, attributes });
      if (component === "DisclosureIndicator") {
        let container = node.parent;
        while (container && !ts.isJsxElement(container))
          container = container.parent;
        if (container) {
          const parent = container.openingElement;
          if (
            parent.tagName.getText(file) === "TextLink" &&
            parent.attributes.properties.some(
              (attribute) =>
                ts.isJsxAttribute(attribute) &&
                ["href", "onClick"].includes(attribute.name.getText(file)),
            )
          )
            navigationIndicators++;
        }
      }
      if (inputs.has(component) && nativeDate)
        nativeDateInputs.push({
          component,
          line:
            file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
        });
    }
    node.forEachChild(visit);
  }
  visit(file);
  return {
    elements,
    nativeDateInputs,
    navigationIndicators,
    disclosureIndicatorCounts,
  };
}

const webSources = reactSourceFiles(webSourceDirectory).map((path) => {
  const source = readFileSync(path, "utf8");
  return {
    relativePath: relative(webSourceDirectory, path),
    source,
    ...sourceFacts(source),
  };
});

function verifyUsage(
  owner: Parameters<typeof prove>[0],
  failure: string,
  source: string,
  inspect: (entry: (typeof webSources)[number]) => string[],
) {
  const example = {
    relativePath: "InvestmentHoldings.tsx",
    source,
    ...sourceFacts(source),
  };
  const counterexample = inspect(example);
  expect(counterexample.length, failure).toBeGreaterThan(0);
  prove(
    owner,
    failure,
    "Apply the same source inspection to the app and a TSX regression",
    webSources.flatMap(inspect),
    counterexample,
    (value) => {
      expect(value).toEqual([]);
    },
  );
}

describe("shared UI usage", () => {
  it("recognizes native dates through shared inputs without rejecting other controls", ({
    task,
  }) => {
    for (const [source, component] of [
      ['import { Input } from "@keel/ui"; <Input type="date" />', "Input"],
      ['import { Input } from "@keel/ui"; <Input type={"date"} />', "Input"],
      [
        'import { Input as TextInput } from "@keel/ui"; <TextInput type="date" />',
        "TextInput",
      ],
      ['import * as Ui from "@keel/ui"; <Ui.Input type="date" />', "Ui.Input"],
      ['import { Input } from "@keel/ui"; <Input type={`date`} />', "Input"],
    ] as const) {
      prove(
        { task },
        "A shared input with a native date is missed",
        "Parse named, aliased and namespace imports with literal JSX attributes",
        sourceFacts(source).nativeDateInputs,
        [],
        (value) => {
          expect(value, source).toEqual([{ component, line: 1 }]);
        },
      );
    }
    for (const source of [
      'import { DatePicker } from "@keel/ui"; <DatePicker value="" />',
      'import { Input } from "@keel/ui"; <Input />',
      'import { Input } from "@keel/ui"; <Input type="text" />',
      'import { Input as TextInput } from "@keel/ui"; <TextInput type="email" />',
      'import * as Ui from "@keel/ui"; <Ui.Input type="search" />',
      'import { Input } from "other-library"; <Input type="date" />',
      'function Input() {} <Input type="date" />',
      'import { Input } from "@keel/ui"; <Input type={date} />',
    ]) {
      expect(sourceFacts(source).nativeDateInputs, source).toEqual([]);
    }
  });

  it("routes app date selection through DatePicker", ({ task }) => {
    verifyUsage(
      { task },
      "A date field bypasses DatePicker",
      'import { Input } from "@keel/ui"; <Input type="date"/>',
      ({ relativePath, nativeDateInputs }) =>
        nativeDateInputs.map(
          ({ component, line }) =>
            `${relativePath}:${line}: ${component} type=date must use DatePicker`,
        ),
    );
  });

  it("keeps the integrated catalogue controls in the shared library", ({
    task,
  }) => {
    for (const name of ["LegalEntities.tsx", "HoldingImportOutcome.tsx"]) {
      const rawChoices = webSources
        .find(({ relativePath }) => relativePath === name)
        ?.elements.filter(
          ({ component, attributes }) =>
            component === "Input" &&
            ["checkbox", "radio"].includes(attributes.get("type") ?? ""),
        );
      prove(
        { task },
        "A catalogue consumer falls back to raw choice inputs",
        "Inspect JSX input type literals in integrated screens",
        rawChoices,
        sourceFacts('<Input type="radio"/>').elements,
        (value) => {
          expect(value, name).toEqual([]);
        },
      );
    }
    const examples = readFileSync(
      resolve(
        import.meta.dirname,
        "../e2e/ui-catalogue/keel-ui-candidates.tsx",
      ),
      "utf8",
    );
    expect(examples).not.toMatch(
      /function (?:Checkbox|RadioGroup|CollectionFooter|RecordItem|RecordGroup|RecordRow|Spinner|LoadingStatus)\(/u,
    );
    expect(examples).not.toContain("@base-ui/react");
  });

  it("routes app disclosures through the shared Collapsible composition", ({
    task,
  }) => {
    expect(
      sourceFacts(
        '<><CollapsibleTrigger><DisclosureIndicator /></CollapsibleTrigger><TextLink href="/details"><DisclosureIndicator /></TextLink></>',
      ),
    ).toMatchObject({
      disclosureIndicatorCounts: [1],
      navigationIndicators: 1,
    });
    verifyUsage(
      { task },
      "A disclosure omits its indicator",
      "<Collapsible><CollapsibleTrigger/><CollapsibleContent/></Collapsible>",
      ({
        relativePath,
        source,
        navigationIndicators,
        disclosureIndicatorCounts,
      }) => {
        const disclosureCount = source.match(/<Collapsible\b/gu)?.length ?? 0;
        const triggerCount =
          source.match(/<CollapsibleTrigger\b/gu)?.length ?? 0;
        const contentCount =
          source.match(/<CollapsibleContent\b/gu)?.length ?? 0;
        const indicatorCount =
          (source.match(/<DisclosureIndicator\b/gu)?.length ?? 0) -
          navigationIndicators;
        const nativeDetailsCount = source.match(/<details\b/gu)?.length ?? 0;
        return disclosureCount === triggerCount &&
          triggerCount === contentCount &&
          indicatorCount === triggerCount &&
          disclosureIndicatorCounts.every((count) => count === 1) &&
          nativeDetailsCount === 0
          ? []
          : [
              `${relativePath}: ${disclosureCount} roots, ${triggerCount} triggers, ${contentCount} panels, indicators per trigger [${disclosureIndicatorCounts.join(", ")}], ${nativeDetailsCount} native details`,
            ];
      },
    );
  });

  it("routes reusable action rows through ActionGroup", ({ task }) => {
    verifyUsage(
      { task },
      "An action row bypasses ActionGroup",
      '<div className="card-actions"/>',
      ({ relativePath, source }) => {
        const elements = source.matchAll(
          /<([A-Za-z][\w.]*)\b[^>]*\bclassName="([^"]+)"/gsu,
        );
        return Array.from(elements).flatMap((match) => {
          const [, component = "", className = ""] = match;
          const isActionRow = className
            .split(/\s+/u)
            .some((token) => token.endsWith("actions"));
          return isActionRow && component !== "ActionGroup"
            ? [`${relativePath}: <${component} className="${className}">`]
            : [];
        });
      },
    );
  });

  it("keeps toggle filters from using link-styled buttons", ({ task }) => {
    verifyUsage(
      { task },
      "A toggle uses a quiet link style",
      '<Button aria-pressed={true} tone="quiet"/>',
      ({ relativePath, elements }) =>
        elements.flatMap(({ component, attributes }) =>
          component === "Button" &&
          attributes.has("aria-pressed") &&
          attributes.get("tone") === "quiet"
            ? [`${relativePath}: quiet toggle button`]
            : [],
        ),
    );
  });

  it("routes approved structural headings through SectionHeader", ({
    task,
  }) => {
    const structuralHeadingClassesByFile: Record<string, readonly string[]> = {
      "InvestmentHoldings.tsx": [
        "cash-holdings__heading",
        "investment-institutions__heading",
        "investment-views__heading",
      ],
      "Obligations.tsx": ["obligation-review__heading"],
      "PlanActualMonitoring.tsx": ["plan-monitoring__header"],
      "RouteShells.tsx": ["investment-views__heading"],
    };
    verifyUsage(
      { task },
      "A structural heading bypasses SectionHeader",
      '<div className="cash-holdings__heading"/>',
      ({ relativePath, source }) => {
        const structuralHeadingClasses =
          structuralHeadingClassesByFile[relativePath] ?? [];
        const elements = source.matchAll(
          /<([A-Za-z][\w.]*)\b[^>]*\bclassName="([^"]+)"/gsu,
        );
        return Array.from(elements).flatMap((match) => {
          const [, component = "", className = ""] = match;
          const isStructuralHeading = className
            .split(/\s+/u)
            .some((token) => structuralHeadingClasses.includes(token));
          return isStructuralHeading && component !== "SectionHeader"
            ? [`${relativePath}: <${component} className="${className}">`]
            : [];
        });
      },
    );
  });

  it("routes audited compact empty states through EmptyState", ({ task }) => {
    const emptyStateClassesByFile: Record<string, readonly string[]> = {
      "InvestmentHoldings.tsx": [
        "investment-institution__empty",
        "investment-views__empty",
      ],
      "Obligations.tsx": ["reviewed-obligations__empty"],
      "PortfolioSnapshot.tsx": ["portfolio-movers__empty"],
      "PortfolioWatchMonitor.tsx": ["watch-updates-empty"],
    };
    verifyUsage(
      { task },
      "A compact empty state displays an icon",
      '<EmptyState compact icon={icon} className="investment-views__empty"/>',
      ({ relativePath, elements }) => {
        const emptyStateClasses = emptyStateClassesByFile[relativePath] ?? [];
        return elements.flatMap(({ component, attributes }) => {
          const className = attributes.get("className") ?? "";
          const isAuditedEmptyState = className
            .split(/\s+/u)
            .some((token) => emptyStateClasses.includes(token));
          return isAuditedEmptyState &&
            (component !== "EmptyState" ||
              attributes.get("compact") !== "true" ||
              attributes.get("icon") !== "null")
            ? [
                `${relativePath}: ${className} requires compact EmptyState without an icon`,
              ]
            : [];
        });
      },
    );
  });

  it("routes alert feedback through shared components", ({ task }) => {
    verifyUsage(
      { task },
      "A raw alert bypasses the shared component",
      '<div role="alert"/>',
      ({ relativePath, source }) => {
        return source.includes('role="alert"') ? [relativePath] : [];
      },
    );
  });

  it("routes description lists through DataList", ({ task }) => {
    verifyUsage(
      { task },
      "A description list bypasses DataList",
      "<dl/>",
      ({ relativePath, source }) => {
        return source.includes("<dl") ? [relativePath] : [];
      },
    );
  });

  it("routes reusable metric groups through StatGroup", ({ task }) => {
    const reusableMetricGroups = [
      "cash-flow__comparison",
      "cash-flow__months",
      "cash-review__totals",
      "holding-detail-values",
      "holding-performance__values",
      "import-summary",
      "obligation-review__facts",
      "obligation-review__impact",
      "obligations-impact",
      "plan-inputs__context",
      "plan-inputs__preview",
      "position-economics__values",
      "scenario-summary",
    ];
    verifyUsage(
      { task },
      "A reusable metric group bypasses StatGroup",
      '<div className="cash-flow__months"/>',
      ({ relativePath, source }) => {
        const elements = source.matchAll(
          /<([A-Za-z][\w.]*)\b[^>]*\bclassName="([^"]+)"/gsu,
        );
        return Array.from(elements).flatMap((match) => {
          const [, component = "", className = ""] = match;
          const isReusableMetricGroup = className
            .split(/\s+/u)
            .some((token) => reusableMetricGroups.includes(token));
          return isReusableMetricGroup && component !== "StatGroup"
            ? [`${relativePath}: <${component} className="${className}">`]
            : [];
        });
      },
    );
  });
});

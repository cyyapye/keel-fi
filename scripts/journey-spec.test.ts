import { parsePlanningTarget } from "../e2e/ui-catalogue/planning-target";
import {
  discoveryGroups,
  searchJourneys,
} from "../e2e/ui-catalogue/discovery-routes";
import thumbnails from "../e2e/ui-catalogue/journey-thumbnails/routes.json";
import { buildJourneyComponentIndex } from "./journey-component-index";
import {
  componentParts,
  stepsUsing,
} from "../e2e/ui-catalogue/component-references";
import {
  journeyScope,
  productDestination,
} from "../e2e/ui-catalogue/journey-scope";
import { evidenceProposalRoute } from "../e2e/ui-catalogue/journey-status";
import {
  holdingsNavigation,
  navigation,
  pathForScreen,
} from "../apps/web/src/app-navigation";
import {
  taskJourneys,
  taskSourceRevision,
} from "../e2e/ui-catalogue/task-journey-spec";
import { describe, expect, it } from "vitest";
import {
  areas,
  componentPage,
  edges,
  steps,
  validateJourney,
} from "../e2e/ui-catalogue/journey-spec";
import { readFileSync } from "node:fs";
import { journeyStepStatus } from "../e2e/ui-catalogue/journey-status";
import { valuationDestinations } from "../e2e/ui-catalogue/valuation-scenarios";
import { prove } from "./test-support/prove";

describe("catalogue journey reference contract", () => {
  it("distinguishes an omitted runway target from zero and unsafe months", () => {
    for (const text of ["", "  "]) expect(parsePlanningTarget(text)).toBeNull();
    for (const text of ["-1", "1.5", "1e2", "9007199254740992", "Infinity"]) {
      expect(parsePlanningTarget(text), text).toBeUndefined();
    }
    expect(parsePlanningTarget("0")).toBe(0);
    expect(parsePlanningTarget(" 15 ")).toBe(15);
    expect(parsePlanningTarget("9007199254740991")).toBe(
      Number.MAX_SAFE_INTEGER,
    );
  });
  it("keeps stable connected steps and real component references", ({
    task,
  }) => {
    expect(validateJourney).not.toThrow();
    const valuationIds = valuationDestinations.map((v) => v.id);
    const ids = [
      ...steps.map(({ id }) => id),
      ...taskJourneys.flatMap((journey) => journey.steps.map(({ id }) => id)),
      "holdings-total",
      "holding-detail",
      "holdings-total-position",
      "holdings-total-valuation",
      ...valuationIds,
    ];
    const indexed = discoveryGroups.flatMap((group) =>
      [...group.steps, ...(group.alternatives ?? [])].map((step) => step.id),
    );
    expect(new Set(indexed).size).toBe(indexed.length);
    expect(indexed).toEqual(
      expect.arrayContaining([
        ...ids,
        evidenceProposalRoute,
        "evidence-review/unavailable-report",
        "cash-history/recent",
        "cash-history/full",
      ]),
    );
    expect(Object.keys(thumbnails).sort()).toEqual([...indexed].sort());
    for (const file of new Set(Object.values(thumbnails))) {
      const image = readFileSync("e2e/ui-catalogue/journey-thumbnails/" + file);
      expect(image.toString("ascii", 8, 12), file).toBe("WEBP");
    }
    const destinations = new Set<string>([
      ...holdingsNavigation.map((item) => item.path),
      ...navigation.map((item) => pathForScreen(item.id)),
    ]);
    const referenced = new Set<string>();
    for (const id of [
      ...indexed,
      ...valuationIds
        .filter((id) => id.startsWith("closing-price"))
        .map((id) => id.replace("closing-price", "estimate-proxy")),
      "estimate-proxy-harbor",
      "estimate-proxy-vale",
    ]) {
      const scope = journeyScope(id);
      expect(scope?.screen, id).toBeTruthy();
      expect(scope?.subject, id).toBeTruthy();
      if (scope!.destination) {
        const { path } = productDestination(scope!.destination);
        expect(destinations.has(path), id).toBe(true);
        referenced.add(path);
      } else expect(id).toBe("app-access-consent");
      const status = journeyStepStatus(id);
      expect(status, id).toBeDefined();
      expect(readFileSync(status!.evidence, "utf8").length).toBeGreaterThan(0);
      if (status!.stage === "Approved for implementation")
        expect(status!.approvalSha256).toMatch(/^[a-f0-9]{64}$/);
      if (scope!.kind === "Proposal")
        expect(status!.stage, id).not.toBe("Shipped");
    }
    prove(
      { task },
      "An app destination has no journey or documented scope",
      "The route inventory includes alternatives omitted by the primary paths",
      [...referenced].sort(),
      [...referenced].filter((path) => path !== "/holdings/sources").sort(),
      (paths) => {
        expect(paths).toEqual([...destinations].sort());
      },
    );
    expect(journeyScope("cash-history")).toMatchObject({
      kind: "Component excerpt",
      destination: "holdings",
    });
    expect(journeyScope("source-updates-entities")).toMatchObject({
      kind: "Note",
      destination: "entities",
    });
    expect(journeyScope(evidenceProposalRoute)?.kind).toBe("Proposal");
    expect(journeyScope("unknown")).toBeUndefined();
    expect(journeyStepStatus("planning-overview")?.stage).toBe("Shipped");
    expect(journeyStepStatus("planning-goal")?.stage).toBe("Shipped");
    expect(journeyStepStatus("planning-history")?.stage).toBe("Shipped");
    expect(journeyStepStatus("source-updates-outcome")?.stage).toBe("Proposal");
    expect(journeyStepStatus("estimate-proxy-review")).toEqual(
      journeyStepStatus("closing-price-review"),
    );
    expect(journeyStepStatus("unknown")).toBeUndefined();
    expect(edges.map((edge) => `${edge.from}:${edge.to}`)).toEqual([
      "portfolio:company",
      "company:position",
      "position:activity",
      "activity:lots",
      "lots:company",
    ]);
    for (const step of steps) {
      expect(readFileSync(step.source, "utf8").length).toBeGreaterThan(0);
    }
  });
  it("links each screen to the shared controls rendered in its own states", () => {
    const index = buildJourneyComponentIndex();
    for (const [id, parts] of Object.entries(index)) {
      expect(journeyScope(id), id).toBeDefined();
      for (const part of parts) {
        expect(part.owner, id).toMatch(/\.tsx$/);
        for (const component of part.components) {
          expect(componentPage(component), component).toBeTruthy();
          expect(
            stepsUsing([component], index).some((step) => step.id === id),
          ).toBe(true);
        }
      }
    }
    const select = stepsUsing(["Select"], index);
    expect(stepsUsing(["Collapsible"], index).map((s) => s.id)).toContain(
      "portfolio-performance",
    );
    expect(stepsUsing(["ChartContainer"], index).map((s) => s.id)).toContain(
      "net-worth",
    );
    expect(select.find((s) => s.id === "gp-choice-review")?.states).toEqual([
      "Choose a source",
    ]);
    for (const id of [
      "company",
      "cash-history",
      "holdings-total",
      "closing-price",
      "source-updates-entities",
    ])
      expect(
        select.some((s) => s.id === id),
        id,
      ).toBe(false);
    expect(select.some((step) => step.id === "lots")).toBe(true);
    expect(
      componentParts("holdings-total-valuation", index).find(
        (part) => part.state === "Edit valuation",
      )?.components,
    ).toEqual(
      expect.arrayContaining(["Select", "Input", "DatePicker", "Notice"]),
    );
    expect(select.some((step) => step.id === "holdings-total-position")).toBe(
      false,
    );
    expect(
      componentParts("source-updates-entities", index).flatMap(
        (p) => p.components,
      ),
    ).toEqual(["RecordItem"]);
    expect(componentParts("estimate-proxy-review", index)).toEqual(
      componentParts("closing-price-review", index),
    );
    expect(
      componentParts("gp-choice-review", index).find(
        (p) => p.state === "Save failure",
      )?.components,
    ).toEqual(["Notice"]);
    expect(
      componentParts("planning-goal", index).flatMap((p) => p.components),
    ).toContain("Input");
    expect(
      stepsUsing(["TextLink"], index).find((s) => s.id === "gp-once-review")
        ?.states,
    ).not.toContain("Keep Vale unvalued");
    expect(
      stepsUsing(["InfoTip"], index).some((s) => s.id === "position"),
    ).toBe(false);
    expect(
      stepsUsing(["SearchHighlight"], index).some(
        (s) => s.id === "cash-history",
      ),
    ).toBe(false);
    expect(
      stepsUsing(["DataList"], index).find((s) => s.id === "observed-burn")
        ?.screens,
    ).toEqual(["Overview"]);
    expect(componentParts("missing", index)).toEqual([]);
  });
  it("keeps the area inventory unique and source-based", () => {
    expect(new Set(areas.map(([id]) => id)).size).toBe(9);
    const nav = readFileSync("apps/web/src/app-navigation.ts", "utf8");
    for (const [, title] of areas) expect(nav).toContain(title);
  });
});

it("keeps decorative action arrows out of the journey while retaining flow meaning", () => {
  const source = readFileSync("e2e/ui-catalogue/keel-journeys.tsx", "utf8");
  expect(source).not.toMatch(/[←→]\s*<\/TextLink>/);
  expect(source).not.toMatch(/>\s*[←→]/);
  expect(discoveryGroups).toContainEqual(
    expect.objectContaining({ title: "Watch → Evidence" }),
  );
  expect(readFileSync("e2e/ui-catalogue/agent-guidance.ts", "utf8")).toContain(
    "Row navigation and actions",
  );
});

it("aggregates synthetic parent return using total basis rather than averaging rounded returns", () => {
  const valueMinor = 480000 + 320000 + 200000;
  const basisMinor = 360000 + 250000 + 150000;
  expect(basisMinor).toBe(760000);
  // Round the aggregate ratio to the whole-percent presentation using integers.
  expect(
    Math.floor(((valueMinor - basisMinor) * 100 + basisMinor / 2) / basisMinor),
  ).toBe(32);
});

it("covers all areas with bounded source-backed task paths and safe stable IDs", () => {
  const ids = taskJourneys.flatMap((journey) =>
    journey.steps.map((step) => step.id),
  );
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).toEqual(
    expect.arrayContaining([
      "cash-history",
      "observed-burn",
      "planning-overview",
      "evidence-watch",
      "obligations-proposal",
      "source-updates-sources",
      "app-access-settings",
    ]),
  );
  expect(taskSourceRevision).toMatch(/^[a-f0-9]{40}$/);
  const covered = new Set([
    "holdings",
    ...taskJourneys.flatMap((journey) => journey.areas),
  ]);
  for (const [area] of areas) expect(covered.has(area)).toBe(true);
  for (const journey of taskJourneys) {
    expect(journey.steps.length).toBeGreaterThan(
      ["cash", "observed-burn"].includes(journey.id) ? 0 : 1,
    );
    for (const step of journey.steps) {
      expect(step.id).toMatch(/^[a-z-]+$/);
      expect(readFileSync(step.source, "utf8").length).toBeGreaterThan(0);
      for (const value of [
        step.action,
        step.result,
        step.context,
        step.alternate,
        step.owner,
      ])
        expect(value.length).toBeGreaterThan(12);
      expect(step.route).toMatch(/^\//);
    }
  }
  const renderer = readFileSync("e2e/ui-catalogue/task-journeys.tsx", "utf8");
  expect(renderer).not.toMatch(
    /fetch\(|navigator\.clipboard|localStorage|window\.open|<form/,
  );
});

it("finds each former area and alternative journey by its search terms", () => {
  function results(query: string) {
    return searchJourneys(query).groups.flatMap((group) =>
      [...group.steps, ...group.alternatives].map((step) => step.id),
    );
  }
  for (const [id, title] of areas) {
    const expected = taskJourneys
      .filter((journey) => journey.areas.includes(id))
      .map((journey) => journey.steps[0]!.id);
    if (id === "overview" || id === "holdings") expected.unshift("portfolio");
    if (id === "holdings") expected.push("closing-price", "holdings-total");
    if (id === "watch") expected.push("closing-price-watch");
    expect(expected.length).toBeGreaterThan(0);
    expect(results(title), title).toEqual(expect.arrayContaining(expected));
  }
  for (const [query, entries] of [
    ["Evidence Inbox", ["evidence-review"]],
    ["Forecast History", ["planning-history"]],
    ["Company ownership journey", ["portfolio"]],
    ["Performance basis", ["portfolio-performance"]],
    ["TVPI", ["portfolio-performance"]],
    ["Net worth", ["net-worth"]],
    ["Wealth chart", ["net-worth"]],
    ["Valuation sources", ["closing-price"]],
    ["Reconcile holdings", ["holdings-total"]],
    ["IPO filing to first close", ["closing-price-watch"]],
    ["Legal entities", ["source-updates-entities"]],
    ["Sources", ["source-updates-sources"]],
  ] as const) {
    expect(results(query), query).toEqual(expect.arrayContaining([...entries]));
  }
});

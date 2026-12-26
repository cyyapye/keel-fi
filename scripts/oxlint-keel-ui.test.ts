import { prove } from "./test-support/prove";
import { lintFixtures } from "./test-support/oxlint";
import { expect, it } from "vitest";

function messages(source: string, file = "apps/web/src/Consumer.tsx") {
  const checks = lintFixtures([{ file, source }]).filter((d) =>
    d.code.startsWith("keel-ui("),
  );
  for (const diagnostic of checks) {
    expect(diagnostic.filename).toBe(file);
    expect(diagnostic.severity).toBe("error");
  }
  return checks.map((d) => d.code);
}

it("rejects native interactive controls in application consumers", ({
  task,
}) => {
  const result = messages(
    "export const view = <><a /><button /><input /><select /><textarea /><details /></>;",
  );
  prove(
    { task },
    "A native control escapes application checks",
    "A real TSX consumer shows which interactive elements the plugin visits",
    result,
    result.slice(1),
    (value) => {
      expect(value).toEqual(Array(6).fill("keel-ui(shared-controls)"));
    },
  );
  // Exercise the repository config on a real catalogue consumer. A rule-only
  // fixture cannot detect a regression in which paths Oxlint actually checks.
  const journey = messages(
    `import { Button } from "@keel/ui";
     export const preview = <details><summary>Source</summary><Button style={{ color: "red" }}>Reset</Button></details>;`,
    "e2e/ui-catalogue/evidence-walkthrough.tsx",
  );
  expect(journey).toEqual([
    "keel-ui(shared-controls)",
    "keel-ui(no-inline-control-restyle)",
  ]);
});

it("rejects appearance overrides through renamed and namespace UI imports", ({
  task,
}) => {
  for (const source of [
    'import { Button as Save } from "@keel/ui"; <Save style={{ color: "var(--ink)" }} />;',
    'import * as UI from "@keel/ui"; <UI.Input style={{ fontSize: 24 }} />;',
    'import { Button } from "@keel/ui"; <Button style={{ ["color"]: "red" }} />;',
    'import { Button } from "@keel/ui"; <Button style={{ ...appearance }} />;',
    'import { Button } from "@keel/ui"; <Button style={appearance} />;',
  ]) {
    prove(
      { task },
      "A renamed shared control bypasses inline styling restrictions",
      "Parsing the import and JSX together is required for binding identity",
      messages(source),
      [],
      (value) => {
        expect(value, source).toEqual(["keel-ui(no-inline-control-restyle)"]);
      },
    );
  }
});

it("preserves documented variants, consumer placement and chart dimensions", ({
  task,
}) => {
  prove(
    { task },
    "Valid chart placement is rejected",
    "The real rule must distinguish layout from appearance",
    messages(`
      import { Button, ChartContainer } from "@keel/ui";
      <><Button tone="primary" className="page-action" style={{ gridColumn: "1 / -1", marginInlineStart: 8, width: "100%" }} />
      <ChartContainer style={{ height: height, width: "100%" }} />
      <div style={{ color: "var(--ink)", "--ratio": ratio }} /></>;
    `),
    messages(
      'import { Button } from "@keel/ui"; <Button style={{color:"red"}}/>;',
    ),
    (value) => {
      expect(value).toEqual([]);
    },
  );
});

it("does not claim styling ownership of unrelated or shadowed local components", ({
  task,
}) => {
  prove(
    { task },
    "An unrelated component is mistaken for a shared control",
    "Only local scope resolution distinguishes an imported component from a shadowed binding",
    messages(`
      import { Button } from "other-library";
      <Button style={{ color: "red" }} />;
    `),
    messages(
      'import { Button } from "@keel/ui"; <Button style={{color:"red"}}/>;',
    ),
    (value) => {
      expect(value).toEqual([]);
    },
  );
  expect(
    messages(`
      import { Button } from "@keel/ui";
      function local(Button) { return <Button style={{ color: "red" }} />; }
    `),
  ).toEqual([]);
});

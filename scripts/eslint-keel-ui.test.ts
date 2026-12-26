import { ESLint, type Linter } from "eslint";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { prove } from "./test-support/prove";
import { expect, it } from "vitest";

type Plugin = NonNullable<Linter.Config["plugins"]>[string];
const { default: plugin } = (await import(
  pathToFileURL(resolve(import.meta.dirname, "eslint-keel-ui.mjs")).href
)) as { default: Plugin };
const repoLint = new ESLint();
const config = (await repoLint.calculateConfigForFile(
  "apps/web/src/App.tsx",
)) as Linter.Config | undefined;
if (!config?.languageOptions?.parser) throw new Error("Missing TSX parser");
const lint = new ESLint({
  overrideConfigFile: true,
  overrideConfig: [
    {
      files: ["**/*.tsx"],
      languageOptions: { parser: config.languageOptions.parser },
      plugins: { "keel-ui": plugin },
      rules: {
        "keel-ui/shared-controls": "error",
        "keel-ui/no-inline-control-restyle": "error",
      },
    },
  ],
});
async function messages(source: string) {
  const [result] = await lint.lintText(source, { filePath: "consumer.tsx" });
  return result!.messages;
}

it("rejects native interactive controls in application consumers", async ({
  task,
}) => {
  const result = await messages(
    "export const view = <><a /><button /><input /><select /><textarea /><details /></>;",
  );
  prove(
    { task },
    "A native control escapes application checks",
    "A real TSX consumer shows which interactive elements the plugin visits",
    result.map((m) => m.ruleId),
    result.slice(1).map((m) => m.ruleId),
    (value) => {
      expect(value).toEqual(Array(6).fill("keel-ui/shared-controls"));
    },
  );
  // Exercise the repository config on a real catalogue consumer. A rule-only
  // fixture cannot detect a regression in which paths ESLint actually checks.
  const [journey] = await repoLint.lintText(
    `import { Button } from "@keel/ui";
     export const preview = <details><summary>Source</summary><Button style={{ color: "red" }}>Reset</Button></details>;`,
    { filePath: "e2e/ui-catalogue/evidence-walkthrough.tsx" },
  );
  expect(journey!.messages.map((message) => message.ruleId)).toEqual([
    "keel-ui/shared-controls",
    "keel-ui/no-inline-control-restyle",
  ]);
});

it("rejects appearance overrides through renamed and namespace UI imports", async ({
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
      (await messages(source)).map((m) => m.ruleId),
      [],
      (value) => {
        expect(value, source).toEqual(["keel-ui/no-inline-control-restyle"]);
      },
    );
  }
});

it("preserves documented variants, consumer placement and chart dimensions", async ({
  task,
}) => {
  prove(
    { task },
    "Valid chart placement is rejected",
    "The real rule must distinguish layout from appearance",
    await messages(`
      import { Button, ChartContainer } from "@keel/ui";
      <><Button tone="primary" className="page-action" style={{ gridColumn: "1 / -1", marginInlineStart: 8, width: "100%" }} />
      <ChartContainer style={{ height: height, width: "100%" }} />
      <div style={{ color: "var(--ink)", "--ratio": ratio }} /></>;
    `),
    await messages(
      'import { Button } from "@keel/ui"; <Button style={{color:"red"}}/>;',
    ),
    (value) => {
      expect(value).toEqual([]);
    },
  );
});

it("does not claim styling ownership of unrelated or shadowed local components", async ({
  task,
}) => {
  prove(
    { task },
    "An unrelated component is mistaken for a shared control",
    "Only local scope resolution distinguishes an imported component from a shadowed binding",
    await messages(`
      import { Button } from "other-library";
      <Button style={{ color: "red" }} />;
    `),
    await messages(
      'import { Button } from "@keel/ui"; <Button style={{color:"red"}}/>;',
    ),
    (value) => {
      expect(value).toEqual([]);
    },
  );
  expect(
    await messages(`
      import { Button } from "@keel/ui";
      function local(Button) { return <Button style={{ color: "red" }} />; }
    `),
  ).toEqual([]);
});

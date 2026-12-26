import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { relative } from "node:path";
import type { Reporter, Suite } from "@playwright/test/reporter";
import type * as ts from "../packages/config/compiler";
import { z } from "zod";

const line = z.number().int().nonnegative();
const planSchema = z.strictObject({
  sha: z.string(),
  files: z.record(z.string(), z.array(z.tuple([line, line]))),
  cases: z.array(z.string().regex(/^[a-f0-9]{64}$/u)),
  replacements: z.array(z.string().regex(/^[a-f0-9]{64}$/u)).optional(),
});
const claim = z.tuple([z.string().trim().min(12), z.string().trim().min(12)]);
export type Case = {
  name: string;
  line: number | undefined;
  control: unknown;
  duration?: number | undefined;
};

function plan() {
  const raw = process.env.KEEL_TEST_CHANGES;
  if (!raw) {
    if (
      process.env.GITHUB_ACTIONS === "true" &&
      ["pull_request", "merge_group", "push"].includes(
        process.env.GITHUB_EVENT_NAME ?? "",
      )
    )
      throw new Error("Missing test change plan");
    return;
  }
  const data = planSchema.parse(JSON.parse(raw));
  if (data.sha !== (process.env.GITHUB_SHA ?? "local"))
    throw new Error("Wrong test change plan");
  return data;
}

// Use the runner's actual registration locations. Never guess the test
// from the closest title or assume one registration per parameterized call.
function affected(
  file: string,
  cases: Case[],
  edits: [number, number][],
  replacements: Set<string>,
) {
  const ambiguous = !edits.length || cases.some((c) => !c.line);
  if (ambiguous && !replacements.size) return new Set(cases);
  const compiler = createRequire(import.meta.url)(
    "../packages/config/compiler.ts",
  ) as typeof ts;
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n");
  using api = new compiler.API();
  using lease = api.createSourceFile(file, text);
  const source = lease.sourceFile;
  const at = (pos: number) =>
    source.getLineAndCharacterOfPosition(pos).line + 1;
  const spans = new Map<number, { start: number; end: number }>();
  const supportImports = new Set<number>();
  function visit(node: ts.Node) {
    if (
      compiler.isExpressionStatement(node) &&
      compiler.isCallExpression(node.expression)
    ) {
      const span = { start: at(node.getStart(source)), end: at(node.end) };
      spans.set(span.start, span);
      // Vitest 5 locates each row at the second call in it.for(table)(...).
      // Bind only that exact call to the full registration, including the data.
      const callee = node.expression.expression;
      if (
        compiler.isCallExpression(callee) &&
        /^(?:it|test)\.(?:for|each)$/u.test(callee.expression.getText(source))
      ) {
        spans.set(at(callee.end), span);
      }
    }
    if (
      compiler.isImportDeclaration(node) &&
      /\/test-support\/prove["']$/u.test(node.moduleSpecifier.getText(source))
    ) {
      for (let n = at(node.getStart(source)); n <= at(node.end); n++)
        supportImports.add(n);
    }
    node.forEachChild(visit);
  }
  visit(source);
  if (replacements.size) {
    for (const c of cases) {
      const id = createHash("sha256")
        .update(file + " :: " + c.name)
        .digest("hex");
      if (!replacements.has(id)) continue;
      const line = c.line;
      const span = line && spans.get(line);
      if (
        !line ||
        !span ||
        !edits.some(([a, b]) => a <= b && a <= span.end && b >= span.start)
      )
        throw new Error(
          "Unedited retirement replacement in " + file + " :: " + c.name,
        );
    }
  }
  if (ambiguous) return new Set(cases);
  const selected = new Set<Case>();
  for (const [start, end] of edits) {
    for (let n = start; n <= Math.max(end, start); n++) {
      if (end >= start && supportImports.has(n)) continue;
      const hits = cases.filter((c) => {
        const span = c.line && spans.get(c.line);
        return (
          span && span.start <= n && span.end >= (end < start ? start + 1 : n)
        );
      });
      // Removed statements lie between start and start+1. An entire
      // removed registration is checked separately by its replacement.
      if (!hits.length) {
        if (end >= start && lines[n - 1]?.trim() === "") continue;
        return new Set(cases);
      }
      hits.forEach((c) => selected.add(c));
    }
  }
  return selected;
}

export function verifyControls(files: Map<string, Case[]>) {
  const data = plan();
  if (!data) return;
  const required = new Set(data.cases);
  const replacements = new Set(data.replacements);
  const missing: string[] = [];
  const seen = new Set<string>();
  const timings: number[] = [];
  let repeated = 0;
  for (const [file, cases] of files) {
    const path = relative(process.cwd(), file);
    const edits = data.files[path];
    if (!edits && !required.size) continue;
    const targets = edits
      ? affected(path, cases, edits, replacements)
      : new Set<Case>();
    for (const c of cases) {
      const id = path + " :: " + c.name;
      if (
        !targets.has(c) &&
        !required.has(createHash("sha256").update(id).digest("hex"))
      )
        continue;
      if (typeof c.control !== "string") {
        missing.push(id);
        continue;
      }
      const [failure, reason] = claim.parse(JSON.parse(c.control));
      if (failure === reason) missing.push(id);
      if (seen.has(c.control)) repeated++;
      seen.add(c.control);
      if (c.duration !== undefined) timings.push(c.duration);
    }
  }
  if (timings.length)
    console.error(
      `Changed tests: ${timings.length}, slowest ${Math.ceil(Math.max(...timings))} ms, ${repeated} repeated failure and layer descriptions to review.`,
    );
  if (missing.length)
    throw new Error(
      "Missing executed negative control. Use prove() in:\n" +
        missing.join("\n"),
    );
}

export default class BrowserControls implements Reporter {
  private suite?: Suite;
  onBegin(_config: unknown, suite: Suite) {
    this.suite = suite;
  }
  onEnd() {
    // Playwright logs thrown reporter errors without necessarily failing the job.
    try {
      if (!this.suite) throw new Error("Missing browser suite");
      const files = new Map<string, Case[]>();
      for (const test of this.suite.allTests()) {
        const result = test.results.at(-1);
        if (result?.status !== "passed") continue;
        const { file, line } = test.location;
        const cases = files.get(file) ?? [];
        // Root, project, file, then the describes and test title.
        const [, project, , ...titles] = test.titlePath();
        cases.push({
          name: project + " :: " + titles.join(" > "),
          line,
          duration: result.duration,
          control: result.annotations.find((a) => a.type === "keel-control")
            ?.description,
        });
        files.set(file, cases);
      }
      verifyControls(files);
      return Promise.resolve();
    } catch (error) {
      console.error(error);
      return Promise.resolve({ status: "failed" as const });
    }
  }
}

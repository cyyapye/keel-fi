import { readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { createRequire } from "node:module";
import type * as ts from "../packages/config/compiler";
import { groups } from "../e2e/ui-catalogue/catalogue-manifest";
import { steps } from "../e2e/ui-catalogue/journey-spec";
import { taskJourneys } from "../e2e/ui-catalogue/task-journey-spec";
import {
  journeyScope,
  monitoringScope,
} from "../e2e/ui-catalogue/journey-scope";
import {
  alderWatchRoute,
  evidenceProposalRoute,
} from "../e2e/ui-catalogue/journey-status";
import { valuationDestinations } from "../e2e/ui-catalogue/valuation-scenarios";
import type { JourneyComponentIndex } from "../e2e/ui-catalogue/component-references";

type Compiler = typeof ts;

const root = resolve(import.meta.dirname, "..");
const catalogue = join(root, "e2e/ui-catalogue");
const shared = new Set(Object.values(groups).flatMap((group) => group.names));

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return tsxFiles(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

const valuationGroups: Record<string, string[]> = {};
for (const { id, step, scenario } of valuationDestinations) {
  let group = "valuation-position";
  if (step === "holdings") group = "valuation-holdings";
  else if (step === "review" || step === "watch-review")
    group = scenario === "closing-price" ? "close-editor" : "gp-editor";
  else if (step.startsWith("watch")) group = "ipo-watch";
  (valuationGroups[group] ??= []).push(id);
}
const routes = new Set([
  ...steps.map((s) => s.id),
  ...taskJourneys.flatMap((j) => j.steps.map((s) => s.id)),
  "holdings-total",
  "holding-detail",
  "holdings-total-position",
  "holdings-total-valuation",
  evidenceProposalRoute,
  alderWatchRoute,
  alderWatchRoute + "/review",
  ...Object.values(valuationGroups).flat(),
]);

/** Mark the actual JSX expression for a product step or conditional state.
 * The TypeScript binder resolves local JSX variables and component calls. Stop
 * at the shared UI export so implementation details stay with its own entry. */
export function buildJourneyComponentIndex(): JourneyComponentIndex {
  // Preview serves the prebuilt index without loading the compiler.
  const ts = createRequire(import.meta.url)(
    "../packages/config/compiler.ts",
  ) as Compiler;
  const files = [
    ...tsxFiles(catalogue),
    ...tsxFiles(join(root, "apps/web/src")),
  ];
  using api = new ts.API();
  using program = api.createProgram(files, {
    jsx: ts.JsxEmit.ReactJSX,
    noResolve: true,
    noLib: true,
    types: [],
  });
  const checker = program.getProject().checker;
  // A symbol lookup crosses the native compiler boundary. Resolve the
  // identifiers in each reached file together and reuse them only for
  // this program. Traversal and prop bindings still belong to each state.
  const symbols = new Map<ts.Node, ts.Symbol | undefined>();
  function symbolAt(node: ts.Node) {
    const file = node.getSourceFile();
    if (!symbols.has(file)) {
      const nodes: ts.Node[] = [file];
      function collect(child: ts.Node) {
        if (ts.isIdentifier(child)) nodes.push(child);
        child.forEachChild(collect);
      }
      collect(file);
      const batch = checker.getSymbolAtLocation(nodes);
      if (batch.length !== nodes.length)
        throw new Error("Incomplete TypeScript symbol batch");
      nodes.forEach((entry, i) => symbols.set(entry, batch[i]));
    }
    if (!symbols.has(node))
      symbols.set(node, checker.getSymbolAtLocation(node));
    return symbols.get(node);
  }
  const marked = new Map<
    ts.Node,
    { ids: string[]; state: string; screen: boolean; subset?: string[] }
  >();
  const screenOwners = new Set<string>();
  for (const path of files.filter((f) => dirname(f) === catalogue)) {
    const file = program.getSourceFile(path)!;
    const starts = new Map<number, ts.Node>();
    function locate(node: ts.Node) {
      if (ts.isJsxText(node) && node.text.includes("@journey"))
        throw new Error("Journey marker is visible text in " + file.fileName);
      if (
        ts.isJsxElement(node) ||
        ts.isJsxSelfClosingElement(node) ||
        ts.isJsxFragment(node)
      )
        starts.set(node.getStart(file), node);
      node.forEachChild(locate);
    }
    locate(file);
    for (const m of file.text.matchAll(
      /\/\* @journey(-screen)? ([^|*]+?)\s*\|\s*([^*]*?)\s*\*\/\}?\s*/gu,
    )) {
      const node = starts.get(m.index + m[0].length);
      if (!node)
        throw new Error(
          "Journey reference must immediately precede its JSX in " +
            file.fileName +
            ": " +
            m[0],
        );
      const ids = m[2]!
        .trim()
        .split(/\s+/u)
        .flatMap((id) => valuationGroups[id] ?? [id]);
      const screen = Boolean(m[1]);
      if (screen) for (const id of ids) screenOwners.add(id.split("@")[0]!);
      const [state, subset] = m[3]!.split("|").map((s) => s.trim());
      marked.set(node, {
        ids,
        state: state!,
        screen,
        ...(subset && { subset: subset.split(/\s+/u) }),
      });
    }
  }

  function components(start: ts.Node) {
    const names = new Set<string>();
    const activeCalls = new Set<ts.Node>();
    type Context = { bindings: Map<ts.Symbol, boolean>; seen: Set<ts.Node> };
    type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
    function truth(
      node: ts.Node | undefined,
      ctx: Context,
    ): boolean | undefined {
      if (!node) return undefined;
      if (ts.isJsxExpression(node)) return truth(node.expression, ctx);
      if (ts.isStringLiteral(node)) return Boolean(node.text);
      if (
        node.kind === ts.SyntaxKind.NullKeyword ||
        node.kind === ts.SyntaxKind.FalseKeyword
      )
        return false;
      if (
        node.kind === ts.SyntaxKind.TrueKeyword ||
        ts.isObjectLiteralExpression(node) ||
        ts.isArrowFunction(node)
      )
        return true;
      if (ts.isIdentifier(node)) {
        if (node.text === "undefined") return false;
        const symbol = symbolAt(node);
        return symbol && ctx.bindings.get(symbol);
      }
      if (
        ts.isPrefixUnaryExpression(node) &&
        node.operator === ts.SyntaxKind.ExclamationToken
      ) {
        const value = truth(node.operand, ctx);
        return value === undefined ? undefined : !value;
      }
      return undefined;
    }
    function prop(
      open: Opening,
      name: string,
      ctx: Context,
      defaultValue?: ts.Expression,
    ) {
      const attributes = open.attributes.properties;
      for (let i = attributes.length - 1; i >= 0; i--) {
        const attr = attributes[i]!;
        if (ts.isJsxSpreadAttribute(attr)) return undefined;
        if (attr.name.getText() === name)
          return attr.initializer ? truth(attr.initializer, ctx) : true;
      }
      if (
        name === "children" &&
        ts.isJsxOpeningElement(open) &&
        ts.isJsxElement(open.parent) &&
        open.parent.children.length
      )
        return true;
      return defaultValue ? truth(defaultValue, ctx) : false;
    }
    function enter(owner: ts.Node, open: Opening | undefined, ctx: Context) {
      if (!open) {
        visit(owner, ctx);
        return;
      }
      if (activeCalls.has(owner)) return;
      const fn = ts.isVariableDeclaration(owner) ? owner.initializer : owner;
      if (
        !fn ||
        !(
          ts.isFunctionDeclaration(fn) ||
          ts.isArrowFunction(fn) ||
          ts.isFunctionExpression(fn)
        ) ||
        !fn.body
      )
        return;
      const next: Context = {
        bindings: new Map(ctx.bindings),
        seen: new Set(),
      };
      const parameter = fn.parameters[0]?.name;
      if (parameter && ts.isObjectBindingPattern(parameter)) {
        for (const field of parameter.elements) {
          if (field.dotDotDotToken) continue;
          if (!field.name) throw new Error("Missing destructured prop name");
          const key = symbolAt(field.name);
          const value = prop(
            open,
            (field.propertyName ?? field.name).getText(),
            ctx,
            field.initializer,
          );
          if (key && value !== undefined) next.bindings.set(key, value);
        }
      }
      activeCalls.add(owner);
      visit(fn.body, next);
      activeCalls.delete(owner);
    }
    function follow(id: ts.Identifier, ctx: Context, open?: Opening) {
      const symbol = symbolAt(id);
      const declaration = (
        symbol?.valueDeclaration ?? symbol?.declarations?.[0]
      )?.resolve();
      if (!declaration) return;
      if (
        ts.isFunctionDeclaration(declaration) ||
        ts.isVariableDeclaration(declaration)
      ) {
        enter(declaration, open, ctx);
        return;
      }
      if (!ts.isImportSpecifier(declaration)) return;
      const imported = declaration.propertyName?.text ?? declaration.name.text;
      const ownerImport = declaration.parent.parent.parent;
      if (!ts.isImportDeclaration(ownerImport))
        throw new Error("Missing import owner");
      const spec = ownerImport.moduleSpecifier;
      if (!ts.isStringLiteral(spec)) return;
      if (spec.text === "@keel/ui") {
        if (open && shared.has(imported)) {
          // SearchHighlight with a fixed empty query emits plain text.
          if (
            imported !== "SearchHighlight" ||
            prop(open, "query", ctx) !== false
          )
            names.add(imported);
        }
        return;
      }
      if (!spec.text.startsWith(".") || !open) return;
      const file = program.getSourceFile(
        resolve(
          dirname(declaration.getSourceFile().fileName),
          spec.text + ".tsx",
        ),
      );
      const module = file && symbolAt(file);
      const owner =
        module &&
        checker
          .getExportsOfModule(module)
          .find((s) => s.name === imported)
          ?.valueDeclaration?.resolve();
      if (owner) enter(owner, open, ctx);
    }
    function visit(node: ts.Node, ctx: Context) {
      if (ctx.seen.has(node) || (node !== start && marked.has(node))) return;
      ctx.seen.add(node);
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const open = ts.isJsxElement(node) ? node.openingElement : node;
        if (
          ["ScopeReference", "CaptureControls"].includes(open.tagName.getText())
        )
          return;
        if (
          open.attributes.properties.some(
            (a) =>
              ts.isJsxAttribute(a) &&
              a.name.getText() === "href" &&
              a.initializer &&
              ts.isStringLiteral(a.initializer) &&
              a.initializer.text === "#journeys",
          )
        )
          return;
        if (ts.isIdentifier(open.tagName)) follow(open.tagName, ctx, open);
        visit(open.attributes, ctx);
        if (ts.isJsxElement(node))
          for (const child of node.children) visit(child, ctx);
        return;
      }
      if (ts.isJsxAttribute(node) && /^on[A-Z]/u.test(node.name.getText()))
        return;
      if (ts.isConditionalExpression(node)) {
        const value = truth(node.condition, ctx);
        if (value !== undefined) {
          visit(value ? node.whenTrue : node.whenFalse, ctx);
          return;
        }
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
        truth(node.left, ctx) === false
      )
        return;
      if (ts.isIdentifier(node) && !ts.isTypeNode(node.parent))
        follow(node, ctx);
      node.forEachChild((child) => visit(child, ctx));
    }
    visit(start, { bindings: new Map(), seen: new Set() });
    return [...names].sort();
  }

  const result: JourneyComponentIndex = {};
  for (const [node, { ids, state, screen, subset }] of marked) {
    const file = node.getSourceFile();
    const owner = relative(root, file.fileName);
    // A single production renderer can also serve unrelated account types.
    // A fixture may narrow its branch to controls reachable in the source.
    const reachable = components(node);
    if (subset?.some((name) => !reachable.includes(name)))
      throw new Error("Unknown component in journey subset: " + state);
    const names = subset
      ? reachable.filter((name) => subset.includes(name))
      : reachable;
    for (const ownerId of ids) {
      const [id, variant] = ownerId.split("@") as [string, string?];
      if (variant && ownerId !== "observed-burn@overview")
        throw new Error("Unknown screen variant: " + ownerId);
      if (!routes.has(id) || !journeyScope(id))
        throw new Error("Unregistered journey screen: " + id);
      const part = {
        state,
        owner,
        components: names,
        ...(variant && { screen: monitoringScope.screen }),
      };
      const parts = (result[id] ??= []);
      if (screen) parts.unshift(part);
      else parts.push(part);
    }
  }
  for (const id of routes) {
    if (
      !screenOwners.has(id) ||
      !result[id]?.some((part) => part.components.length)
    )
      throw new Error(
        "Missing rendered screen owner or component usage: " + id,
      );
  }
  return result;
}

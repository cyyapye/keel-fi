import { buildJourneyComponentIndex } from "./journey-component-index";
import { resolveDevPorts } from "./dev-ports";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = resolve(import.meta.dirname, "..");
const fixture = join(repository, "e2e/ui-catalogue");
const webRequire = createRequire(join(repository, "apps/web/package.json"));

import thumbnailFiles from "../e2e/ui-catalogue/journey-thumbnails/routes.json";

export async function catalogueThumbnailAssets(): Promise<[string, Buffer][]> {
  return Promise.all(
    [...new Set(Object.values(thumbnailFiles))].map(
      async (file): Promise<[string, Buffer]> => [
        "/ui/journey-thumbnails/" + file,
        await readFile(join(fixture, "journey-thumbnails", file)),
      ],
    ),
  );
}
export function catalogueContentType(path: string) {
  if (path.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".webp")) return "image/webp";
  return path.endsWith(".json")
    ? "application/json; charset=utf-8"
    : "text/html; charset=utf-8";
}

export async function catalogueSourceAssets(): Promise<[string, string][]> {
  const files = [
    "cedar-robotics-s1.html",
    "cedar-robotics-first-close.html",
    "harbor-horizon-statement.html",
    "northstar-brokerage-a-statement.html",
  ];
  return Promise.all(
    files.map(async (file): Promise<[string, string]> => [
      "/ui/sources/" + file,
      await readFile(join(fixture, "sources", file), "utf8"),
    ]),
  );
}

/** Synthetic fixtures stay under e2e; the catalogue always bundles production UI. */
async function catalogueBundle(returnUrl: string) {
  const paths = [
    "packages/ui/src/styles.css",
    "apps/web/src/styles.css",
    "e2e/ui-catalogue/keel-ui-catalogue.css",
    "e2e/ui-catalogue/journey-discovery.css",
    "e2e/ui-catalogue/keel-ui-candidates.css",
  ];
  const styles = await Promise.all(
    paths.map((path) => readFile(join(repository, path), "utf8")),
  );
  const declarations = styles[0]?.match(/:root\s*\{([^}]+)\}/u)?.[1];
  if (!declarations) throw new Error("Shared UI tokens are missing.");
  const tokens: Record<string, string> = {};
  for (const [, name, value] of declarations.matchAll(
    /(--[\w-]+):\s*([^;]+);/gu,
  )) {
    if (name && value) tokens[name] = value.trim();
  }
  // Publish exactly the references compiled into this catalogue. Browser
  // projects can verify the rendered examples without rebinding the TSX graph.
  const index = buildJourneyComponentIndex();
  const components = new Set(
    Object.values(index).flatMap((parts) =>
      parts.flatMap((part) => part.components),
    ),
  );
  if (!components.size) throw new Error("Missing journey components.");
  const targets = encodeURIComponent([...components].sort().join(" "));
  const result = await build({
    absWorkingDir: fixture,
    entryPoints: [join(fixture, "keel-ui-catalogue.tsx")],
    bundle: true,
    write: false,
    outfile: "catalogue.js",
    minify: true,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    define: {
      "import.meta.env.VITE_KEEL_ACCEPTANCE_PROFILE": "undefined",
      "import.meta.env.DEV": "false",
      "process.env.NODE_ENV": '"production"',
      CATALOGUE_RETURN_URL: JSON.stringify(returnUrl),
      CATALOGUE_REVISION: JSON.stringify("local sources"),
      CATALOGUE_TOKENS: JSON.stringify(tokens),
      CATALOGUE_JOURNEY_COMPONENTS: JSON.stringify(index),
    },
    nodePaths: [join(repository, "apps/web/node_modules")],
    alias: {
      react: dirname(webRequire.resolve("react/package.json")),
      "react-dom": dirname(webRequire.resolve("react-dom/package.json")),
      recharts: dirname(webRequire.resolve("recharts/package.json")),
    },
  });
  const componentStyles = result.outputFiles.find((file) =>
    file.path.endsWith(".css"),
  );
  if (componentStyles) styles.splice(2, 0, componentStyles.text);
  const script = result.outputFiles.find((file) =>
    file.path.endsWith(".js"),
  )?.text;
  if (!script) throw new Error("Catalogue bundle is empty.");
  const shell = `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="journey-components" content="${targets}"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>Keel · Theme &amp; components</title><style>${styles.join("\n")}</style></head><body><div id="root"></div>`;
  return { shell, script };
}

// Keep single-file captures portable. The hosted catalogue uses the same
// bundle as a separate asset so it obeys the dashboard script policy.
export async function buildUiCatalogue(returnUrl = "/"): Promise<string> {
  const { shell, script } = await catalogueBundle(returnUrl);
  return `${shell}<script>${script.replaceAll("</script", "<\\/script")}</script></body></html>`;
}

export async function cataloguePageAssets(): Promise<[string, string][]> {
  const { shell, script } = await catalogueBundle("/");
  const source = "/ui/catalogue.js";
  return [
    [
      "/ui/index.html",
      `${shell}<script src="${source}"></script></body></html>`,
    ],
    [source, script],
  ];
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const html = await buildUiCatalogue(
    `http://127.0.0.1:${resolveDevPorts().webPort}/`,
  );
  const port = 18462;
  const sources = new Map<string, string | Buffer>([
    ...(await catalogueSourceAssets()),
    ...(await catalogueThumbnailAssets()),
  ]);
  createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const content =
      path.startsWith("/ui/sources/") ||
      path.startsWith("/ui/journey-thumbnails/")
        ? sources.get(path)
        : html;
    response.writeHead(content === undefined ? 404 : 200, {
      "Content-Type": catalogueContentType(path),
      "Cache-Control": "no-store",
    });
    response.end(content ?? "Source unavailable.");
  }).listen(port, "127.0.0.1", () => {
    console.log(
      `Keel UI catalogue: http://127.0.0.1:${port}/keel-ui-catalogue.html`,
    );
  });
}

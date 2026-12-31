// Render only pinned, standalone synthetic catalogue documents. Run from the repo.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { approvedCash, approvedDiscoveryWatch, canonical } from "./recipes.mjs";
import {
  performance,
  ownership,
  history,
  reconciliation,
  baseline,
  holdingDetail,
  obligations,
  runway,
  runwayPlanning,
  spending,
} from "./recipes.mjs";
import { queued } from "./queued-recipes.mjs";

const sha = (data) => createHash("sha256").update(data).digest("hex");
const documents = {
  runwayPlanning: [
    "d0287a0a3f766ce05c38de0c2cf46feb715225ae292000e68654d8697c2bf516",
  ],
  performance: [
    "5f4ab29b16ca1419712acd6247144d139acb65f5bcc9e3e3afe81da29ae0fd4f",
  ],
  obligations: [
    "5efd76e7113acbd5c3550d78ee0b2898af0d8b0833a5463b2a94b9ca2b4c9979",
  ],
  holdingDetail: [
    "f1714963d36bf7dc5cb8692cb742155510e10f234ff892a25fbafdacdd1d936e",
  ],
  scenarios: [
    "16f609854a3ea3907320a8848682b6002af41a6a56445762026b6e069fe52ab3",
  ],
  baseline: [
    "0bb1d3cb3774ddc1168205312b797d0e2b3f689b0bd92a6c3cb17e3af750ba57",
  ],
  reconciliation: [
    "4a48d5646e74670ac312c61d0696d139c2f590b9b346383e3247fed6055d2f8a",
  ],
  exposures: [
    "582d1bce69c2581083b7886526b8ba286f0ece5304716cdc3e16e42e6a263723",
  ],
  canonical: [
    "593b23f394451a259851e12d61a41fc4ad4749eb12f7e66a30153e1f1a26b291",
    "d54a6152a061e64cfb0bbb5788381821afdbce51758fb6193bd5af67fadfa761",
  ],
  history: [
    "feed0572567b92911672b245b3d94becbed526d300096659326cc8e7eb1e4946",
    "1dde16be2e4a641e03519d0d4b4ebd1977d618599c65e695196f1f9d70d60ef6",
  ],
  ownership: [
    "c313df108a86374a364c0d1409564f324a2ce0fadd07e184dc32b434d5882c37",
  ],
  queued: ["f712419534fa2496bf595b50193fc4ee850da8021377bb89363417913f286c74"],
};
const approved = {
  accounts: "bb91169209cdeddffe2197e73f38009d531bb018b1725e1e5b0cda4ae0e88763",
  recent: "db05aa344870f6c87a999e9c4b0e8c7855b98a27d00524cbf2d383cdfe642ee2",
  full: "846a67d37426a3605a6e03de6d056ca008bb30e8b58d0a6682a301bda7a02a3d",
  watch: "1f6c13b16c0b2aaffbaa7e58c4eee6f1cbba99b22e4fd29ee2f70abc23e23c22",
  review: "c3c5a6078305e22bd6af3ebf403d019f3883a668a07c4894031d5c940878e038",
};
const [lane, input, output, discoveryImages] = process.argv.slice(2);
assert(
  Object.hasOwn(documents, lane),
  "Choose a capture from " + Object.keys(documents).join(", "),
);
assert(input && output, "Supply a frozen HTML file and a new output directory");
const html = await readFile(input);
assert(documents[lane].includes(sha(html)), "Unrecognized synthetic document");
await mkdir(output, { recursive: true });
assert.equal(
  (await readdir(output)).length,
  0,
  "Output directory must be empty",
);
const browser = await chromium.launch();
const images = new Map();
const records = [];
const origin = "http://127.0.0.1/ui/";
const viewport = { width: 400, height: 960 };
async function store(route, bytes, table, info) {
  const digest = sha(bytes);
  const file = images.get(digest) ?? route.replaceAll("/", "--") + ".webp";
  if (!images.has(digest)) await writeFile(join(output, file), bytes);
  images.set(digest, file);
  table[route] = file;
  records.push({ route, file, sha256: digest, ...info });
}
async function encode(page, bytes, pad) {
  const result = await page.evaluate(
    async ({ png, pad }) => {
      const img = new globalThis.Image();
      img.src = "data:image/png;base64," + png;
      await img.decode();
      const canvas = globalThis.document.createElement("canvas");
      canvas.width = img.width + pad * 2;
      canvas.height = img.height + pad * 2;
      const ctx = canvas.getContext("2d");
      // Extend the source surface into the inset. Four corners protect rows
      // with a leading stripe or a trailing control.
      ctx.drawImage(img, 0, 0);
      const colors = new Map();
      for (const x of [0, img.width - 1]) {
        for (const y of [0, img.height - 1]) {
          const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
          const color = `rgb(${r},${g},${b})`;
          colors.set(color, (colors.get(color) ?? 0) + 1);
        }
      }
      ctx.fillStyle = [...colors].sort((a, b) => b[1] - a[1])[0][0];
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, pad, pad);
      return canvas.toDataURL("image/webp", 0.95).split(",")[1];
    },
    { png: bytes.toString("base64"), pad },
  );
  return Buffer.from(result, "base64");
}
async function render(id, recipe, encoder, table) {
  const page = await browser.newPage({
    viewport,
    deviceScaleFactor: 2,
    reducedMotion: "reduce",
    locale: "en-US",
    timezoneId: "America/Los_Angeles",
    serviceWorkers: "block",
  });
  const unexpected = [];
  try {
    await page.route("**/*", async (r) => {
      const req = r.request();
      if (
        req.url() === origin &&
        req.isNavigationRequest() &&
        req.method() === "GET"
      ) {
        await r.fulfill({
          body: html,
          contentType: "text/html; charset=utf-8",
        });
      } else {
        unexpected.push(req.url());
        await r.abort();
      }
    });
    await page.goto(origin + "#journeys/" + id);
    if (recipe.action) await page.locator(recipe.action).click();
    const first = page.locator(recipe.first).filter({ visible: true }).first();
    const last = recipe.last
      ? page.locator(recipe.last).filter({ visible: true }).first()
      : first;
    await last.waitFor({ timeout: 3500 });
    await first.waitFor({ timeout: 3500 });
    await page.evaluate(() => globalThis.document.fonts.ready);
    await first.evaluate((el) =>
      el.scrollIntoView({ block: "center", behavior: "instant" }),
    );
    const [a, z] = await Promise.all([first.boundingBox(), last.boundingBox()]);
    assert(a && z, id + " has an invisible target");
    const x = Math.max(0, Math.floor(Math.min(a.x, z.x)));
    const y = Math.floor(Math.min(a.y, z.y));
    const width =
      Math.min(
        viewport.width,
        Math.ceil(Math.max(a.x + a.width, z.x + z.width)),
      ) - x;
    const height = Math.ceil(Math.max(a.y + a.height, z.y + z.height)) - y;
    assert(
      y >= 0 && y + height <= viewport.height && width > 40 && height > 10,
      id + " crop is outside the viewport",
    );
    const bytes = await page.screenshot({
      clip: { x, y, width, height },
      animations: "disabled",
      caret: "hide",
    });
    assert.equal(new URL(page.url()).hash, "#journeys/" + id);
    assert.deepEqual(unexpected, [], id + " requested a non-fixture resource");
    await store(id, await encode(encoder, bytes, 18), table, {
      width,
      height,
      first: (await first.innerText()).trim(),
      last:
        (await last.getAttribute("aria-label")) ??
        (await last.innerText()).trim(),
    });
  } finally {
    await page.close();
  }
}
async function copyReviewed(encoder, ids, table) {
  assert(
    discoveryImages,
    "Supply the approved Discovery discovery-images directory",
  );
  for (const [route, name] of Object.entries(ids)) {
    const bytes = await readFile(join(discoveryImages, name + ".png"));
    assert.equal(
      sha(bytes),
      approved[name],
      name + " is not the approved crop",
    );
    await store(route, await encode(encoder, bytes, 18), table, {
      approvedCrop: name + ".png",
      inputSha256: approved[name],
    });
  }
}
async function json(name, value) {
  await writeFile(join(output, name), JSON.stringify(value, null, 2) + "\n");
}
try {
  const encoder = await browser.newPage();
  const routes = {};
  const exposures = Object.fromEntries(
    [
      "holdings-total",
      "closing-price",
      "gp-choice",
      "gp-refresh",
      "gp-separate",
      "gp-once",
    ].map((id) => [id, canonical[id]]),
  );
  let failures = 0;
  for (const [id, recipe] of Object.entries(
    {
      canonical,
      queued,
      performance,
      ownership,
      history,
      exposures,
      holdingDetail,
      obligations,
      reconciliation,
      baseline,
      runwayPlanning: {
        ...runwayPlanning,
        "evidence-scenario": canonical["evidence-scenario"],
      },
      scenarios: {
        ...runway,
        "planning-scenario": canonical["planning-scenario"],
        "planning-history": canonical["planning-history"],
        "observed-burn": spending,
        "evidence-scenario": canonical["evidence-scenario"],
      },
    }[lane],
  )) {
    try {
      await render(id, recipe, encoder, routes);
    } catch (e) {
      console.error(id + ": " + e.message);
      failures++;
    }
  }
  if (lane === "canonical") {
    await copyReviewed(encoder, approvedCash, routes);
    await copyReviewed(encoder, approvedDiscoveryWatch, routes);
  }
  assert.equal(failures, 0, "Incomplete capture; do not install");
  await json(
    lane === "canonical" ? "routes.json" : lane + "-routes.json",
    Object.fromEntries(
      Object.entries(routes).sort(([a], [b]) => (a < b ? -1 : 1)),
    ),
  );
  await json("capture-receipt.json", {
    lane,
    htmlSha256: sha(html),
    chromium: browser.version(),
    viewport,
    records,
  });
  console.log(
    Object.keys(routes).length +
      " routes; " +
      images.size +
      " distinct WebP files",
  );
} finally {
  await browser.close();
}

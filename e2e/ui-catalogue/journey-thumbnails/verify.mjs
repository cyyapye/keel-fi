// The expected IDs come from the consuming index, independently of the crop recipes.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const [directory, inventory] = process.argv.slice(2);
assert(
  directory && inventory,
  "Supply an asset directory and a JSON array of registered IDs",
);
const expected = JSON.parse(await readFile(inventory, "utf8"));
const routes = JSON.parse(
  await readFile(join(directory, "routes.json"), "utf8"),
);
assert.deepEqual(
  Object.keys(routes).sort(),
  [...new Set(expected)].sort(),
  "Index and thumbnail route sets differ",
);

const byFile = new Map();
for (const [route, file] of Object.entries(routes)) {
  assert.match(file, /^[a-z0-9_-]+\.webp$/u);
  const ids = byFile.get(file) ?? [];
  ids.push(route);
  byFile.set(file, ids);
}
const files = [...byFile.keys()].sort();
assert.deepEqual(
  (await readdir(directory)).filter((name) => name.endsWith(".webp")).sort(),
  files,
  "Missing or unused WebP",
);
let bytes = 0;
for (const file of files) {
  const data = await readFile(join(directory, file));
  assert.equal(data.toString("ascii", 0, 4), "RIFF", file);
  assert.equal(data.toString("ascii", 8, 12), "WEBP", file);
  assert.equal(data.readUInt32LE(4) + 8, data.length, file);
  bytes += data.length;
}
// Shared crops are allowed only for these identical rendered position/source states.
const aliases = [
  ["gp-choice-grove", "gp-once-grove", "gp-refresh-grove", "gp-separate-grove"],
  ["gp-choice-summit", "gp-separate-summit"],
  ["gp-once-review", "gp-refresh-review"],
];
for (const [file, ids] of byFile) {
  if (ids.length > 1)
    assert(
      aliases.some((group) => ids.every((id) => group.includes(id))),
      "Unrelated routes share " + file,
    );
}
console.log(
  `${Object.keys(routes).length} registered routes, ${files.length} WebP images, ${bytes} bytes. Every key and file accounted for.`,
);

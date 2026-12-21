import { execFileSync, spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

// Shared worktrees can be on older or unreviewed branches. Run a copy of
// the reviewed scanner even when the checkout changes or lacks the script.
const marker = "// Managed by Keel privacy hooks\n";
const scanner =
  marker +
  readFileSync(new URL("./check-public-data.mjs", import.meta.url), "utf8");
function hook(mode) {
  return (
    '#!/bin/sh\nexec node "$(dirname "$0")/keel-public-data.mjs" ' +
    mode +
    ' "$1"\n'
  );
}

function install() {
  const configured = spawnSync("git", ["config", "--get", "core.hooksPath"]);
  if (configured.status !== 1)
    throw new Error("Custom core.hooksPath detected");
  const directory = join(
    execFileSync("git", ["rev-parse", "--git-common-dir"], {
      encoding: "utf8",
    }).trim(),
    "hooks",
  );
  mkdirSync(directory, { recursive: true });
  if (!lstatSync(directory).isDirectory())
    throw new Error("Unexpected hooks directory");

  const pending = [];
  for (const [name, contents] of [
    ["keel-public-data.mjs", scanner],
    ["pre-commit", hook("--staged")],
    ["pre-push", hook("--pre-push")],
  ]) {
    const path = join(directory, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat) {
      if (!stat.isFile()) throw new Error("Unexpected hook type");
      const existing = readFileSync(path, "utf8");
      if (existing === contents && stat.mode & 0o100) continue;
      if (
        existing !== contents &&
        !(contents === scanner && existing.startsWith(marker))
      )
        throw new Error("Custom Git hook detected");
      if (process.argv.includes("--ensure"))
        throw new Error(
          "Installed privacy hooks differ. Review and run make privacy-hooks to refresh",
        );
    }
    pending.push({ path, contents });
  }

  for (const { path, contents } of pending) {
    const temporary = path + "." + process.pid;
    writeFileSync(temporary, contents, { flag: "wx", mode: 0o755 });
    renameSync(temporary, path);
  }
  console.log("Keel pre-commit and pre-push privacy checks installed.");
}

try {
  install();
} catch (error) {
  console.error("Privacy hook setup incomplete. " + error.message);
  console.error("See CONTRIBUTING.md before publishing changes.");
  if (!process.argv.includes("--ensure")) process.exitCode = 1;
}

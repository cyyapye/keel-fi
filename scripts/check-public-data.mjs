import { isUtf8 } from "node:buffer";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, extname } from "node:path";

const forbiddenExtensions = new Set([
  ".csv",
  ".dump",
  ".eml",
  ".har",
  ".key",
  ".msg",
  ".ofx",
  ".p12",
  ".pdf",
  ".pem",
  ".qfx",
  ".qif",
  ".xls",
  ".xlsx",
]);

function privatePath(path) {
  const name = basename(path).toLowerCase();
  if (
    name.startsWith(".dev.vars") ||
    (name.startsWith(".env") && path !== ".env.example") ||
    (/^wrangler\..+\.jsonc$/u.test(name) && !name.endsWith(".example.jsonc")) ||
    /^(?:auth|cookies|storage[-_]?state)\.json$|^cookies\.txt$/u.test(name) ||
    /(?:^|\/)(?:\.auth|\.wrangler|\.keel-local|\.tugling\/(?:local|checkouts)|backups|exports|uploads)\//iu.test(
      path,
    ) ||
    /\.(?:sqlite3?|db)(?:$|[-.])/u.test(name)
  )
    return true;
  return (
    /\.sql(?:$|\.)/u.test(name) &&
    !/^packages\/database\/migrations\/\d{4}_[a-z0-9_]+\.sql$/u.test(path) &&
    !/^packages\/database\/seed\/scenarios\/[a-z0-9_-]+\.sql$/u.test(path) &&
    path !== "packages/database/seed/synthetic.sql" &&
    path !== "scripts/test-support/synthetic-historical-foreign-key-indexes.sql"
  );
}

function visualFixture(path, bytes) {
  return (
    (/^e2e\/[^/]+\.spec\.ts-snapshots\/[^/]+\.png$/u.test(path) &&
      bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) ||
    (/^e2e\/ui-catalogue\/journey-thumbnails\/[^/]+\.webp$/u.test(path) &&
      bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
      bytes.subarray(8, 12).toString("latin1") === "WEBP")
  );
}

const secretPatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[opusr]_[A-Za-z0-9_]{30,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{60,}\b/,
  /\baccess-(?:production|development)-[a-z0-9-]{30,}\b/iu,
  /\bsk-[A-Za-z0-9]{32,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/,
  /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/,
];

function gitPaths(...args) {
  return execFileSync("git", args, {
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
}

function worktreePaths() {
  const deleted = new Set(gitPaths("ls-files", "-z", "--deleted"));
  return [
    ...new Set(
      gitPaths("ls-files", "-z", "--cached", "--others", "--exclude-standard"),
    ),
  ].filter((path) => !deleted.has(path));
}

const staged = process.argv.includes("--staged");
const paths = staged
  ? gitPaths(
      "diff",
      "--cached",
      "--no-renames",
      "--diff-filter=ACMT",
      "--name-only",
      "-z",
    )
  : worktreePaths();

const findings = [];

for (const path of paths) {
  if (
    forbiddenExtensions.has(extname(path).toLowerCase()) ||
    privatePath(path)
  ) {
    findings.push(`${path}: forbidden financial/source-document file type`);
    continue;
  }

  // The working copy can differ from the bytes about to be committed.
  const contents = staged
    ? execFileSync("git", ["cat-file", "blob", ":" + path], {
        maxBuffer: 16 * 1024 * 1024,
      })
    : readFileSync(path);
  if (
    contents.includes(0) ||
    !isUtf8(contents) ||
    /\.(?:png|webp)$/iu.test(path)
  ) {
    if (!visualFixture(path, contents))
      findings.push(path + ": unexpected binary or image");
    continue;
  }

  const text = contents.toString("utf8");
  if (
    path === ".env.example" &&
    text
      .split(/\r?\n/u)
      .some(
        (line) =>
          !/^(?:\s*|#.*|[A-Z0-9_]+=|PLAID_ENVIRONMENT=sandbox)$/u.test(line),
      )
  )
    findings.push(path + ": populated environment template");
  if (
    /\.json$/iu.test(path) &&
    /"cookies"\s*:\s*\[/u.test(text) &&
    /"origins"\s*:\s*\[/u.test(text)
  ) {
    findings.push(path + ": browser storage export");
  }
  if (
    /^-- (?:SQLite|PostgreSQL|MySQL) database dump|^PRAGMA foreign_keys=OFF;\r?\nBEGIN TRANSACTION;|^%PDF-/imu.test(
      text,
    )
  )
    findings.push(path + ": document or database export");
  for (const pattern of secretPatterns) {
    if (pattern.test(text)) {
      findings.push(`${path}: content resembles a secret or private key`);
      break;
    }
  }
}

if (findings.length > 0) {
  console.error("Public-data safety scan failed:");
  for (const finding of findings) {
    console.error(`- ${finding}`);
  }
  process.exitCode = 1;
} else {
  console.log(
    `Public-data safety scan passed for ${paths.length} repository files.`,
  );
}

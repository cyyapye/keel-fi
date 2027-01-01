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
  /keel_(?:agent_v1|key|access|refresh|code)_[A-Za-z0-9_-]{43}/u,
  /-----BEGIN (?:(?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/u,
  /\bAuthorization:[ \t]*Basic[ \t]+[A-Za-z0-9+/]{2,}={0,2}/iu,
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^\s/:@]*:[^\s/@]+@/iu,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[opusr]_[A-Za-z0-9_]{30,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{60,}\b/,
  /\baccess-(?:production|development)-[a-z0-9-]{30,}\b/iu,
  /\bsk-[A-Za-z0-9]{32,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/,
  /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/,
];

const findings = [];
const maxBytes = 32 * 1024 * 1024;
const gitWithInput = (input, ...args) =>
  execFileSync("git", ["--no-replace-objects", ...args], {
    input,
    maxBuffer: maxBytes,
    stdio: "pipe",
  });
const git = (...args) => gitWithInput(undefined, ...args);
function gitPaths(...args) {
  const bytes = git(...args);
  // A replacement character could otherwise select a different blob.
  if (!isUtf8(bytes)) throw new Error("Invalid path encoding");
  return bytes.toString().split("\0").filter(Boolean);
}

function worktreePaths() {
  const deleted = new Set(gitPaths("ls-files", "-z", "--deleted"));
  return [
    ...new Set(
      gitPaths("ls-files", "-z", "--cached", "--others", "--exclude-standard"),
    ),
  ].filter((path) => !deleted.has(path));
}

function allowedFile(path, label) {
  if (
    forbiddenExtensions.has(extname(path).toLowerCase()) ||
    privatePath(path)
  ) {
    findings.push(`${label}: forbidden financial/source-document file type`);
    return false;
  }
  return true;
}

function scanContents(path, label, contents) {
  if (
    contents.includes(0) ||
    !isUtf8(contents) ||
    /\.(?:png|webp)$/iu.test(path)
  ) {
    if (!visualFixture(path, contents))
      findings.push(label + ": unexpected binary or image");
    return;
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
    findings.push(label + ": populated environment template");
  if (
    /\.json$/iu.test(path) &&
    /"cookies"\s*:\s*\[/u.test(text) &&
    /"origins"\s*:\s*\[/u.test(text)
  ) {
    findings.push(label + ": browser storage export");
  }
  if (
    /^-- (?:SQLite|PostgreSQL|MySQL) database dump|^PRAGMA foreign_keys=OFF;\r?\nBEGIN TRANSACTION;|^%PDF-/imu.test(
      text,
    )
  )
    findings.push(label + ": document or database export");
  if (secretPatterns.some((pattern) => pattern.test(text)))
    findings.push(label + ": content resembles a secret or private key");
}

function scanHistoryFiles(commit, paths) {
  const label = commit.slice(0, 12);
  // Resolve exact paths (including newlines) in this commit. Size batches
  // before reading any bytes so a large tree cannot exhaust the output cap.
  const batch = (mode, entries) =>
    gitWithInput(entries.join("\0") + "\0", "cat-file", mode, "--buffer", "-Z");
  const readIndividually = () => {
    for (const path of paths)
      scanContents(path, label, git("cat-file", "blob", commit + ":" + path));
  };
  if (paths.length <= 2) return readIndividually();
  let inventory;
  try {
    inventory = batch(
      "--batch-check",
      paths.map((path) => commit + ":" + path),
    );
  } catch (error) {
    // Older Git versions reject -Z with a usage error. Preserve the same
    // exact per-file scan for those hooks, without logging Git diagnostics.
    if (error.status === 129) return readIndividually();
    throw error;
  }
  const headers = inventory.toString("latin1").split("\0");
  if (headers.pop() !== "" || headers.length !== paths.length)
    throw new Error("Incomplete blob inventory");
  const blobs = headers.map((header, i) => {
    const match = /^([a-f0-9]{40}) blob (0|[1-9]\d*)$/u.exec(header);
    if (!match || Number(match[2]) > maxBytes) throw new Error("Invalid blob");
    return {
      path: paths[i],
      id: match[1],
      header,
      length: header.length + Number(match[2]) + 2,
    };
  });
  for (let start = 0; start < blobs.length;) {
    let end = start;
    let bytes = 0;
    while (end < blobs.length && bytes + blobs[end].length <= maxBytes)
      bytes += blobs[end++].length;
    if (end === start) {
      // A single blob may fit the original cap only without batch framing.
      const { path, id } = blobs[start++];
      scanContents(path, label, git("cat-file", "blob", id));
      continue;
    }
    const group = blobs.slice(start, end);
    const data = batch(
      "--batch",
      group.map(({ id }) => id),
    );
    if (data.length !== bytes) throw new Error("Incomplete blob batch");
    let offset = 0;
    for (const { path, header, length } of group) {
      // Only the byte count frames binary payloads. Match the complete
      // object ID, type and length before associating any bytes with a path.
      const body = offset + header.length + 1;
      if (
        data.toString("latin1", offset, body) !== header + "\0" ||
        data[offset + length - 1] !== 0
      )
        throw new Error("Unexpected blob framing");
      scanContents(path, label, data.subarray(body, offset + length - 1));
      offset += length;
    }
    start = end;
  }
}

// Use Git's raw identities. A mailmap can hide the address stored in a commit.
const publicIdentity =
  /^(?:(?:\d+\+)?[a-z\d-]+(?:\[bot\])?@users\.noreply\.github\.com|noreply@(?:github|openai)\.com)$/iu;
const syntheticDomain =
  /@(?:example\.(?:com|org|net)|(?:[\w-]+\.)*(?:invalid|test|example))$/iu;
function personalText(text) {
  if (
    /(?:\/(?:Users|home)\/|[a-z]:[\\/]Users[\\/])(?!(?:synthetic|runner)[\\/])[\w.-]+[\\/]/iu.test(
      text,
    )
  )
    return true;
  if (!text.includes("@")) return false;
  for (const [email] of text.matchAll(
    /[\w.%+-]{1,64}(?:\[bot\])?@(?:[\w-]+\.)+[a-z]{2,}\b/giu,
  )) {
    if (!publicIdentity.test(email) && !syntheticDomain.test(email))
      return true;
  }
  return false;
}

function scanText(text, label) {
  if (personalText(text))
    findings.push(label + ": email or local home directory");
  if (secretPatterns.some((pattern) => pattern.test(text)))
    findings.push(label + ": possible secret");
}

function scanChange(commit) {
  const diff = commit
    ? [
        "diff-tree",
        "--root",
        "-r",
        // Parent commits are scanned independently. Only scan resolutions
        // here so merging published history cannot reintroduce old findings.
        "--diff-merges=combined",
        "--no-commit-id",
        commit,
      ]
    : ["diff", "--cached"];
  diff.push(
    "--no-renames",
    "--diff-filter=ACMT",
    "--no-ext-diff",
    "--no-textconv",
  );
  const paths = gitPaths(...diff, "--name-only", "-z");
  const history = [];
  for (const path of paths) {
    if (
      personalText(path) ||
      secretPatterns.some((pattern) => pattern.test(path))
    ) {
      findings.push("Sensitive filename");
      continue;
    }
    // Keep untrusted paths out of historical scan diagnostics and CI logs.
    if (!allowedFile(path, commit?.slice(0, 12) ?? path)) continue;
    if (commit) history.push(path);
    // The working copy can differ from the bytes about to be published.
    else scanContents(path, path, git("cat-file", "blob", ":" + path));
  }
  if (history.length) scanHistoryFiles(commit, history);
  // Existing synthetic fixtures can resemble contact details. Check only
  // introduced lines for these broader patterns, including intermediate edits.
  const patch = git(...diff, "--unified=0", "--no-color").toString();
  if (
    patch
      .split("\n")
      .some((line) => line.startsWith("+") && personalText(line.slice(1)))
  )
    findings.push(
      (commit?.slice(0, 12) ?? "Index") +
        ": added email or local home directory",
    );
  return paths.length;
}

function scanCommits(revisions) {
  if (git("rev-parse", "--is-shallow-repository").toString().trim() !== "false")
    throw new Error("Incomplete history");
  const commits = git("rev-list", ...revisions)
    .toString()
    .split("\n")
    .filter(Boolean);
  for (const commit of commits) {
    const label = commit.slice(0, 12);
    const [author, committer, names, message] = git(
      "show",
      "-s",
      "--no-notes",
      "--format=%ae%x00%ce%x00%an %cn%x00%B",
      commit,
    )
      .toString()
      .split("\0");
    if (!publicIdentity.test(author))
      findings.push(label + ": author needs a noreply address");
    if (!publicIdentity.test(committer))
      findings.push(label + ": committer needs a noreply address");
    for (const line of message.split(/\r?\n/u)) {
      if (
        /^\s*co-authored-by\s*:/iu.test(line) &&
        !publicIdentity.test(/<([^<>]+)>\s*$/u.exec(line)?.[1] ?? "")
      )
        findings.push(label + ": co-author needs a noreply address");
    }
    scanText(names + "\n" + message, label + " commit metadata");
    scanChange(commit);
  }
  return commits.length;
}

const oid = (value) => {
  if (!/^[0-9a-f]{40}$/u.test(value)) throw new Error("Invalid revision");
  return value;
};

function prePush(remote) {
  const tips = new Set();
  const previous = new Set();
  for (const update of readFileSync(0, "utf8").split("\n").filter(Boolean)) {
    const [, local, , old] = update.split(" ");
    if (/^0+$/u.test(oid(local))) continue; // deleting a ref
    tips.add(
      oid(
        git("rev-parse", "--verify", local + "^{commit}")
          .toString()
          .trim(),
      ),
    );
    if (!/^0+$/u.test(oid(old))) previous.add("^" + old);
  }
  if (!tips.size) return 0;
  // A new branch has no previous tip. Exclude history already on the
  // destination, never another remote's branches or all local branches.
  if (!remote || remote.includes("*")) throw new Error("Missing destination");
  return scanCommits([...tips, ...previous, "--not", "--remotes=" + remote]);
}

function ci() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const sha = oid(process.env.GITHUB_SHA);
  switch (process.env.GITHUB_EVENT_NAME) {
    case "pull_request": {
      const pr = event.pull_request;
      scanText(pr.title + "\n" + (pr.body ?? ""), "Pull request");
      return scanCommits([oid(pr.base.sha) + ".." + oid(pr.head.sha)]);
    }
    case "merge_group":
      return scanCommits([oid(event.merge_group.base_sha) + ".." + sha]);
    case "push":
      return scanCommits([oid(event.before) + ".." + sha]);
    case "workflow_dispatch":
      return scanCommits(["--max-count=1", sha]);
    default:
      throw new Error("Unexpected event");
  }
}

function run(mode, remote) {
  switch (mode) {
    case "--text":
      scanText(readFileSync(0, "utf8"), "Publication text");
      return "publication text";
    case "--ci":
      return ci() + " incoming commits";
    case "--pre-push":
      return prePush(remote) + " outgoing commits";
    case "--staged":
      return scanChange() + " staged files";
    case undefined: {
      const paths = worktreePaths();
      for (const path of paths)
        if (allowedFile(path, path))
          scanContents(path, path, readFileSync(path));
      return paths.length + " repository files";
    }
    default:
      throw new Error("Unknown mode");
  }
}

try {
  const summary = run(...process.argv.slice(2));
  if (findings.length) {
    console.error("Public-data safety scan failed:");
    for (const finding of findings) console.error("- " + finding);
    process.exitCode = 1;
  } else {
    console.log("Public-data safety scan passed for " + summary + ".");
  }
} catch (error) {
  // Git errors may contain untrusted arguments or captured private output.
  if (process.argv.length === 2) throw error;
  console.error(
    "Privacy scan incomplete. Check the input, fetch the destination history and retry.",
  );
  process.exitCode = 1;
}

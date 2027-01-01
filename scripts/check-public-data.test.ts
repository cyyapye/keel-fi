import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { prove } from "./test-support/prove";

const scannerPath = fileURLToPath(
  new URL("./check-public-data.mjs", import.meta.url),
);
const installerPath = fileURLToPath(
  new URL("./install-privacy-hooks.mjs", import.meta.url),
);
const machineEmail = ["synthetic", "workstation.local"].join("@");
const syntheticSecret = ["gh", "p_", "a".repeat(36)].join("");

function withRepository(
  run: (repository: {
    root: string;
    git: (...args: string[]) => void;
    write: (name: string, contents: string) => void;
    scan: (...args: string[]) => ReturnType<typeof spawnSync>;
  }) => void,
) {
  const root = mkdtempSync(path.join(tmpdir(), "keel-public-data-"));
  const git = (...args: string[]) => {
    execFileSync("git", args, { cwd: root, stdio: "pipe" });
  };
  try {
    git("init", "--quiet");
    git("config", "user.name", "Synthetic test");
    git("config", "user.email", "123+synthetic@users.noreply.github.com");
    git("config", "commit.gpgsign", "false");
    run({
      root,
      git,
      write: (name, contents) => writeFileSync(path.join(root, name), contents),
      scan: (...args) =>
        spawnSync(process.execPath, [scannerPath, ...args], {
          cwd: root,
          encoding: "utf8",
        }),
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("public-data safety scan", () => {
  it("blocks Keel and generic credentials without printing their values", ({
    task,
  }) => {
    const inputs = new Map([
      ["basic", "Authorization: Basic " + "a".repeat(24)],
      [
        "short",
        "Authorization:Basic " + Buffer.from("a:bc").toString("base64"),
      ],
      ["database", "postgresql://test:" + "a".repeat(16) + "@db.example.com"],
      ["encrypted", "-----BEGIN " + "ENCRYPTED PRIVATE KEY-----"],
      ["pgp", "-----BEGIN " + "PGP PRIVATE KEY BLOCK-----"],
    ]);
    for (const kind of ["agent_v1", "key", "access", "refresh", "code"]) {
      inputs.set(kind, ["keel", kind, "a".repeat(41) + "_-"].join("_"));
    }
    const leaked = [];
    for (const [kind, input] of inputs) {
      const result = spawnSync(process.execPath, [scannerPath, "--text"], {
        encoding: "utf8",
        input,
      });
      expect(result.stdout + result.stderr).not.toContain(input);
      if (result.status !== 1 || !result.stderr.includes("possible secret"))
        leaked.push(kind);
    }
    prove(
      { task },
      "An issued credential passes the publication check",
      "The scanner CLI reads the exact text used for commits and PRs",
      leaked,
      ["key"],
      (kinds) => {
        expect(kinds).toEqual([]);
      },
    );
  });

  it("refuses forced private files and checks the staged bytes even after a clean rewrite", () => {
    withRepository(({ root, git, write, scan }) => {
      copyFileSync(".gitignore", path.join(root, ".gitignore"));
      mkdirSync(path.join(root, "apps/api"), { recursive: true });
      const privateFiles = [
        "apps/api/.dev.vars.preview",
        "apps/api/wrangler.preview.jsonc",
        "apps/api/.env.local",
        "backup.sql",
        "state.sqlite",
        "state.sqlite3-wal",
        "state.db-shm",
        "storageState.json",
        "cookies.json",
        "session.har",
      ];
      for (const file of privateFiles) {
        write(file, "synthetic");
        git("check-ignore", "--", file);
      }
      write("notes.md", syntheticSecret);
      write(".env.example", "PLAID_SECRET=synthetic");
      write("browser.json", '{"cookies":[],"origins":[]}');
      write("unknown.bin", "binary\0synthetic");
      write("renamed.txt", "PRAGMA foreign_keys=OFF;\nBEGIN TRANSACTION;");
      git(
        "add",
        "-f",
        "--",
        ...privateFiles,
        ".env.example",
        "browser.json",
        "notes.md",
        "unknown.bin",
        "renamed.txt",
      );
      write("notes.md", "Clean working copy");
      const staged = scan("--staged");
      expect(staged.status).toBe(1);
      for (const file of [
        ...privateFiles,
        ".env.example",
        "browser.json",
        "notes.md",
        "unknown.bin",
        "renamed.txt",
      ]) {
        expect(staged.stderr).toContain(file + ":");
      }
      expect(staged.stderr).not.toContain(syntheticSecret);
      expect(scan().stderr).not.toContain("notes.md:");
    });
  });

  it("installs shared hooks that protect the index and every new commit without blocking published history", () => {
    withRepository(({ root, git, write }) => {
      const install = () =>
        execFileSync(process.execPath, [installerPath], { cwd: root });
      git("init", "--bare", "--quiet", ".git/destination.git");
      git("remote", "add", "origin", path.join(root, ".git/destination.git"));
      git(
        "-c",
        "user.email=" + machineEmail,
        "commit",
        "--allow-empty",
        "-qm",
        "Published history",
      );
      git("push", "-q", "origin", "HEAD:refs/heads/main");
      install();
      install();
      write("note", syntheticSecret);
      git("add", "note");
      write("note", "synthetic");
      expect(() => git("commit", "-qm", "Unsafe")).toThrow(
        /resembles a secret/u,
      );
      git("add", "note");
      git(
        "commit",
        "-qm",
        "Clean",
        "-m",
        "Co-authored-by: Bot <123+demo[bot]@users.noreply.github.com>",
      );
      git("push", "-q", "origin", "HEAD:refs/heads/clean");
      git(
        "commit",
        "--allow-empty",
        "-qm",
        "Hidden author",
        "--author",
        "Synthetic <" + machineEmail + ">",
      );
      git(
        "-c",
        "user.email=" + machineEmail,
        "commit",
        "--allow-empty",
        "-qm",
        "Hidden committer",
        "--author",
        "Synthetic <noreply@github.com>",
      );
      git(
        "commit",
        "--allow-empty",
        "-qm",
        "Hidden trailer",
        "-m",
        "cO-AuThOrEd-By: Synthetic <" + machineEmail + ">",
      );
      git("commit", "--allow-empty", "-qm", "Clean tip");
      const result = spawnSync(
        "git",
        ["push", "origin", "HEAD:refs/heads/topic", "HEAD:refs/tags/extra"],
        { cwd: root, encoding: "utf8" },
      );
      expect(result.status).not.toBe(0);
      for (const role of ["author", "committer", "co-author"])
        expect(result.stderr).toContain(": " + role + " needs a noreply");
      expect(result.stderr).not.toContain(machineEmail);
      git("push", "-q", "origin", ":refs/heads/clean");
    });
  });

  it("preserves custom hooks and refuses a partial installation", () => {
    withRepository(({ root, write }) => {
      mkdirSync(path.join(root, ".git/hooks"), { recursive: true });
      write(".git/hooks/pre-push", "custom");
      const result = spawnSync(process.execPath, [installerPath], {
        cwd: root,
      });
      expect(result.status).toBe(1);
      expect(readFileSync(path.join(root, ".git/hooks/pre-push"), "utf8")).toBe(
        "custom",
      );
      expect(existsSync(path.join(root, ".git/hooks/pre-commit"))).toBe(false);
    });
  });

  it("checks added contact details and redacts publication text before sharing", () => {
    withRepository(({ root, git, write, scan }) => {
      const home = ["/Users", "private-host", "repo"].join("/");
      write("note", machineEmail);
      git("add", "note");
      expect(scan("--staged").stderr).toContain("added email");
      const text = (input: string) =>
        spawnSync(process.execPath, [scannerPath, "--text"], {
          cwd: root,
          encoding: "utf8",
          input,
        });
      expect(text("$HOME/project synthetic@example.invalid").status).toBe(0);
      for (const input of [home, machineEmail, syntheticSecret]) {
        const result = text(input);
        expect(result.status).toBe(1);
        expect(result.stderr).not.toContain(input);
      }
    });
  });

  it("rejects reverted leaks and edited PR descriptions on the event range and fails closed on missing history", () => {
    withRepository(({ root, git, write }) => {
      const sha = () =>
        execFileSync("git", ["rev-parse", "HEAD"], {
          cwd: root,
          encoding: "utf8",
        }).trim();
      git(
        "-c",
        "user.email=" + machineEmail,
        "commit",
        "--allow-empty",
        "-qm",
        "Published history",
      );
      const base = sha();
      // Read the original blobs, even when an empty file and embedded
      // delimiters precede a secret whose filename contains a newline.
      const unusual = "private\nname with tabs\t.md";
      const files = ["empty", "framed", "note", unusual];
      write("empty", "");
      write("framed", "synthetic\0binary\n");
      write("note", machineEmail);
      write(unusual, syntheticSecret);
      git("add", "--", ...files);
      git("commit", "-qm", "Contact");
      const exposed = sha();
      git("rm", "-q", "--", ...files);
      git("commit", "-qm", "Removed");
      const head = sha();
      function ci(name: string, event: object) {
        write(".git/event.json", JSON.stringify(event));
        return spawnSync(process.execPath, [scannerPath, "--ci"], {
          cwd: root,
          encoding: "utf8",
          env: {
            ...process.env,
            GITHUB_EVENT_NAME: name,
            GITHUB_EVENT_PATH: path.join(root, ".git/event.json"),
            GITHUB_SHA: head,
          },
        });
      }
      const pr = (body: string) =>
        ci("pull_request", {
          pull_request: {
            base: { sha: exposed },
            head: { sha: head },
            title: "Synthetic",
            body,
          },
        });
      expect(pr("Safe").status).toBe(0);
      expect(pr(machineEmail).stderr).toContain("Pull request");
      expect(ci("workflow_dispatch", {}).status).toBe(0);
      for (const result of [
        ci("pull_request", {
          pull_request: {
            base: { sha: base },
            head: { sha: head },
            title: "Synthetic",
            body: null,
          },
        }),
        ci("push", { before: base }),
        ci("merge_group", { merge_group: { base_sha: base } }),
      ]) {
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(exposed.slice(0, 12));
        expect(result.stderr).toContain("added email");
        expect(result.stderr).toContain("unexpected binary");
        expect(result.stderr).toContain("content resembles a secret");
        expect(result.stderr).not.toContain("name with tabs");
        expect(result.stderr).not.toContain(syntheticSecret);
        expect(result.stderr).not.toContain(machineEmail);
        expect(result.stderr).not.toContain(base.slice(0, 12));
      }
      expect(ci("push", { before: "1".repeat(40) }).status).toBe(1);
    });
  });

  it("excludes an unstaged deleted asset and scans remaining tracked and untracked files", () => {
    withRepository(({ root, git, write, scan }) => {
      write("deleted.png", "synthetic asset");
      write("tracked.md", "Synthetic tracked content.\n");
      git("add", "--", "deleted.png", "tracked.md");
      unlinkSync(path.join(root, "deleted.png"));
      write("untracked.md", "Synthetic untracked content.\n");
      const result = scan();
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("passed for 2 repository files");
    });
  });

  it("excludes a staged deletion of a forbidden file type", () => {
    withRepository(({ git, write, scan }) => {
      write("deleted.pdf", "Synthetic source fixture.");
      write("retained.md", "Synthetic retained content.\n");
      git("add", "--", "deleted.pdf", "retained.md");
      git(
        "-c",
        "user.name=Synthetic test",
        "-c",
        "user.email=synthetic@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "--quiet",
        "-m",
        "Synthetic scanner fixture",
      );
      git("rm", "--quiet", "--", "deleted.pdf");
      const result = scan();
      expect(result.status).toBe(0);
      expect(result.stdout).toContain("passed for 1 repository files");
    });
  });

  it.for(
    [
      {
        tracked: true,
        name: "tracked-source.pdf",
        contents: "Synthetic source fixture.",
        finding: "forbidden financial/source-document file type",
      },
      {
        tracked: false,
        name: "untracked-source.xlsx",
        contents: "Synthetic source fixture.",
        finding: "forbidden financial/source-document file type",
      },
      {
        tracked: true,
        name: "tracked-secret.md",
        contents: syntheticSecret,
        finding: "content resembles a secret or private key",
      },
      {
        tracked: false,
        name: "untracked-secret.md",
        contents: syntheticSecret,
        finding: "content resembles a secret or private key",
      },
      {
        tracked: true,
        name: "tracked\nsource.pdf",
        contents: "Synthetic source fixture.",
        finding: "forbidden financial/source-document file type",
      },
      {
        tracked: false,
        name: "untracked\nsecret.md",
        contents: syntheticSecret,
        finding: "content resembles a secret or private key",
      },
    ].map((file) => ({ ...file, title: file.name.replaceAll("\n", "\\n") })),
  )(
    "rejects retained '$title'",
    ({ tracked, name, contents, finding }, { task }) => {
      withRepository(({ git, write, scan }) => {
        write(name, contents);
        if (tracked) git("add", "--", name);
        const result = scan();
        prove(
          { task },
          "The publication scan permits retained private files",
          "The real Git scan must reject both tracked and untracked paths",
          result.status,
          0,
          (status) => {
            expect(status).toBe(1);
          },
        );
        expect(result.stderr).toContain(`${name}: ${finding}`);
      });
    },
  );

  it("does not suppress read errors for retained tracked paths", () => {
    withRepository(({ root, git, scan }) => {
      symlinkSync(
        "missing-synthetic-target",
        path.join(root, "retained-link.md"),
      );
      git("add", "--", "retained-link.md");
      const result = scan();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("ENOENT");
      expect(result.stderr).toContain("retained-link.md");
      expect(result.stdout).not.toContain("Public-data safety scan passed");
    });
  });
});

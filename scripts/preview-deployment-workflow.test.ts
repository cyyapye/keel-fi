import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { prove } from "./test-support/prove";

async function checkScanGate(command: string, draft?: string) {
  const route = await mkdtemp(join(tmpdir(), "keel-scan-gate-"));
  try {
    const output = join(route, "output");
    const plan = "parallel=true\n";
    await Promise.all([
      writeFile(join(route, "ready"), "ok\n"),
      writeFile(join(route, "log"), ""),
      writeFile(join(route, "plan"), plan),
      // A timeout can fail after emitting a valid-looking status.
      writeFile(
        join(route, "timeout"),
        '#!/bin/bash\nshift\n"$@"\nexit "$WAIT_EXIT"\n',
        { mode: 0o700 },
      ),
    ]);
    for (const [scan, wait] of [
      ["success", "0"],
      ["success", "9"],
      ["failure", "0"],
      ["cancelled", "0"],
      ["skipped", "0"],
      ["", "0"],
    ] as const) {
      await writeFile(output, "");
      const result = spawnSync("bash", ["-euc", command], {
        env: {
          PATH: `${route}:${process.env.PATH}`,
          ROUTE: route,
          SCAN: scan,
          WAIT_EXIT: wait,
          GITHUB_OUTPUT: output,
        },
        encoding: "utf8",
        timeout: 5000,
      });
      const publish = scan === "success" && wait === "0";
      expect(result.error).toBeUndefined();
      expect(result.status).not.toBeNull();
      expect(result.status === 0).toBe(publish);
      expect(await readFile(output, "utf8")).toBe(publish ? plan : "");
    }
    if (!draft) return;
    // Replay a trusted stylesheet decision with and without a verified base.
    // A distributed route must keep its own workers even for a draft.
    const base = "a".repeat(40);
    const head = "b".repeat(40);
    const decision = JSON.stringify({
      schema_version: 1,
      profile: "layout",
      reason: "reviewed-layout-files",
      base,
      head,
      merge_base: base,
      test_files: [],
      changed_count: 1,
      changed_files: ["apps/web/src/styles.css"],
    });
    await writeFile(join(route, "git"), "#!/bin/bash\nexit 0\n", {
      mode: 0o700,
    });
    await writeFile(join(route, "python3"), '#!/bin/bash\necho "$DECISION"\n', {
      mode: 0o700,
    });
    for (const anchor of ["12/1", ""]) {
      await writeFile(output, "");
      const result = spawnSync("bash", ["-euc", draft], {
        env: {
          PATH: `${route}:${process.env.PATH}`,
          RUNNER_TEMP: route,
          ANCHOR: anchor,
          PARALLEL: "true",
          BASE_SHA: base,
          HEAD_SHA: head,
          GITHUB_SHA: "c".repeat(40),
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: join(route, "summary"),
          DECISION: decision,
        },
        encoding: "utf8",
        timeout: 5000,
      });
      expect(result.status, result.stderr).toBe(0);
      expect((await readFile(output, "utf8")).includes("selected=true")).toBe(
        !anchor,
      );
    }
  } finally {
    await rm(route, { recursive: true, force: true });
  }
}

function deploymentSteps(workflow: string) {
  return z
    .object({
      jobs: z.object({
        "deploy-preview": z.object({
          steps: z.array(
            z.looseObject({
              name: z.string().optional(),
              uses: z.string().optional(),
              run: z.string().optional(),
              env: z.record(z.string(), z.string()).optional(),
            }),
          ),
        }),
      }),
    })
    .parse(parse(workflow)).jobs["deploy-preview"].steps;
}

describe("post-merge preview deployment workflow", () => {
  it("requires both pinned tools and a frozen web build before private configuration", async ({
    task,
  }) => {
    const [workflow, native, pullRequest] = await Promise.all([
      readFile(".github/workflows/post-merge.yml", "utf8"),
      readFile(".github/workflows/native-verification.yml", "utf8"),
      readFile(".github/workflows/ci.yml", "utf8"),
    ]);
    const steps = deploymentSteps(workflow);
    const download = steps.find(
      (step) => step.name === "Start verified Linux toolchain downloads",
    )!.run!;
    const policy = steps.find(
      (step) =>
        step.name === "Verify tools and lockfile policy during store restore",
    )!.run!;
    const source = steps.find((step) => step.id === "public")!;
    expect(source.env).toEqual({ TARGET: ".", DEPTH: "1" });
    expect(source.if).toContain(
      "github.event.repository.visibility == 'public'",
    );
    expect(source.run).toContain(
      "git --no-replace-objects -c credential.helper= checkout",
    );
    expect(
      steps.find(
        (step) =>
          step.uses ===
          "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      ),
    ).toMatchObject({
      if: "steps.public.outputs.ready != 'true'",
      with: {
        ref: "${{ github.sha }}",
        "persist-credentials": false,
        "fetch-depth": 1,
      },
    });
    const install = steps.find(
      (step) =>
        step.name === "Verify both tools and install frozen dependencies",
    )!.run!;
    const build = steps.findIndex(
      (step) => step.run === "pnpm --filter @keel/web build",
    );
    expect(steps.findIndex((step) => step.run === download)).toBeLessThan(
      steps.indexOf(source),
    );
    const gate = steps.findIndex(
      (step) => step.name === "Confirm exact main SHA",
    );
    expect(gate).toBeGreaterThan(steps.indexOf(source));
    expect(gate).toBeLessThan(steps.findIndex((step) => step.run === policy));
    expect(build).toBeGreaterThan(
      steps.findIndex((step) => step.run === install),
    );
    expect(JSON.stringify(steps.slice(0, build + 1))).not.toMatch(
      /secrets\.|preview-deployment-config/u,
    );
    // The regular store writer stays on the success-only action, with no
    // additional paths or fallback keys in the protected job.
    const cache = steps.filter((step) =>
      step.uses?.startsWith("actions/cache"),
    );
    expect(steps.findIndex((step) => step.run === policy)).toBeLessThan(
      steps.indexOf(cache[0]!),
    );
    expect(steps.indexOf(cache[0]!)).toBeLessThan(
      steps.findIndex((step) => step.run === install),
    );
    const nativePin = native.match(
      /actions\/cache\/restore@([a-f0-9]{40})/u,
    )?.[1];
    expect(nativePin).toBeDefined();
    expect(cache.map(({ uses, with: inputs }) => ({ uses, inputs }))).toEqual([
      {
        uses: "actions/cache@" + nativePin,
        inputs: {
          key: "node-cache-Linux-x64-pnpm-${{ hashFiles('pnpm-lock.yaml') }}",
          path: "/home/runner/setup-pnpm/node_modules/.bin/store/v11",
        },
      },
    ]);
    // Changes to the reviewed archive origins or checksums must travel together.
    const pins = /fetch (?:node|pnpm) https:\/\/\S+ [a-f0-9]{64} &/gu;
    expect(download.match(pins)).toEqual(native.match(pins));
    expect(download.match(pins)).toEqual(pullRequest.match(pins));
    expect(download.match(pins)).toHaveLength(2);
    const root = await mkdtemp(join(tmpdir(), "keel-preview-setup-"));
    try {
      // Use synthetic archives and commands. A failed checksum must never
      // reach extraction, even when the other download has already succeeded.
      const commands = {
        curl: "exit 0",
        sha256sum:
          'read -r hash file; test "$*" = "--check --strict" && test "$file" != "$FAIL.tgz"',
        tar: [
          "for dir do :; done",
          'test "$dir" != "$FAIL" || touch "$RUNNER_TEMP/unsafe-extraction"',
          'mkdir "$dir/bin"',
          'case "$dir" in node) cp "$RUNNER_TEMP/fake-node" node/bin/node ;; pnpm) cp "$RUNNER_TEMP/fake-pnpm" pnpm/bin/pnpm.mjs ;; esac',
        ].join("\n"),
        "fake-node":
          'if test "$FAIL" = version; then echo v0; else echo v26.15.1; fi',
        "fake-pnpm": [
          'case "$*" in',
          "  --version) echo 11.9.0 ;;",
          '  "store path --silent") echo "$PNPM_HOME/store/v11" ;;',
          "  --dir*)",
          '    test "$2" = "$KEEL_TOOLS/lock-check"',
          '    test "$*" = "--dir $2 install --lockfile-only --frozen-lockfile --ignore-scripts --store-dir=$KEEL_TOOLS/lock-store"',
          '    test "$FAIL" != policy',
          '    if test "$FAIL" = rewrite; then echo changed > "$2/pnpm-lock.yaml"; fi',
          '    touch "$KEEL_TOOLS/policy-ran" ;;',
          '  "install --frozen-lockfile --config.prefer-symlinked-executables=true") test -f "$KEEL_TOOLS/policy-ran" && test "$FAIL" != install && echo installed ;;',
          "  *) exit 1 ;;",
          "esac",
        ].join("\n"),
        timeout: [
          'shift; "$@"',
          // A writer can deliver its token before a timed read fails.
          'case "$FAIL:$*" in',
          "  download-timeout:cat*/ready|check-timeout:cat*/checked) exit 124 ;;",
          "esac",
        ].join("\n"),
      };
      for (const [name, body] of Object.entries(commands))
        await writeFile(join(root, name), `#!/bin/sh\nset -eu\n${body}\n`, {
          mode: 0o700,
        });
      await writeFile(join(root, "pnpm-lock.yaml"), "synthetic\n");
      for (const args of [
        ["init", "-q"],
        ["add", "pnpm-lock.yaml"],
      ]) {
        expect(
          spawnSync("git", args, {
            cwd: root,
            env: { PATH: process.env.PATH, HOME: root },
          }).status,
        ).toBe(0);
      }
      for (const failure of [
        "node",
        "pnpm",
        "version",
        "download-timeout",
        "check-timeout",
        "policy",
        "rewrite",
        "install",
        "none",
      ]) {
        const result = spawnSync(
          "bash",
          [
            "-euc",
            `(\n${download}\n)\nset -a\nsource "$GITHUB_ENV"\nset +a\n${policy}\n${install}`,
          ],
          {
            cwd: root,
            env: {
              PATH: root + ":/usr/bin:/bin",
              GITHUB_ENV: join(root, failure + ".env"),
              GITHUB_PATH: join(root, failure + ".path"),
              RUNNER_TEMP: root,
              FAIL: failure,
            },
            encoding: "utf8",
            timeout: 5000,
          },
        );
        expect(result.error).toBeUndefined();
        const status =
          failure === "none" ? 0 : failure === "check-timeout" ? 124 : 1;
        expect(result.status, result.stderr).toBe(status);
        await expect(
          readFile(join(root, "unsafe-extraction")),
        ).rejects.toMatchObject({ code: "ENOENT" });
        if (failure === "version") {
          prove(
            { task },
            "A mismatched Node version reaches the frozen install",
            "The deployment shell must reject the shim before invoking install",
            result.stdout.includes("installed"),
            true,
            (installed) => {
              expect(installed).toBe(false);
            },
          );
        } else {
          expect(result.stdout.includes("installed")).toBe(failure === "none");
        }
        expect(await readFile(join(root, "pnpm-lock.yaml"), "utf8")).toBe(
          "synthetic\n",
        );
        if (failure !== "none")
          await expect(
            readFile(join(root, failure + ".path")),
          ).rejects.toMatchObject({ code: "ENOENT" });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps migration and deployment output private and stops on provider failure", async ({
    task,
  }) => {
    const workflow = await readFile(".github/workflows/post-merge.yml", "utf8");
    const steps = deploymentSteps(workflow);
    // Ordinary variables can leak partial identifiers in step headers before
    // any shell redirection. Bind each secret only to its actual consumers.
    prove(
      { task },
      "Runner headers expose unmasked Preview settings",
      "The workflow binds inputs before any shell command can mask them",
      workflow.match(
        /vars\.KEEL_PREVIEW_(?:URL|BACKUP_BUCKET|PLAID_CASH_USAGE_PLAN)\b|KEEL_PREVIEW_BACKUP_NAME|preview-d1-backup-/gu,
      ) ?? [],
      ["vars.KEEL_PREVIEW_PLAID_CASH_USAGE_PLAN"],
      (exposed) => {
        expect(exposed).toEqual([]);
      },
    );
    for (const [setting, consumers] of Object.entries({
      KEEL_PREVIEW_JOBS_SERVICE_SUBJECT: [
        "Validate preview environment and generate private configuration",
      ],
      KEEL_PREVIEW_JOBS_HOUSEHOLD_ID: [
        "Validate preview environment and generate private configuration",
      ],
      KEEL_PREVIEW_PLAID_CASH_USAGE_PLAN: [
        "Validate preview environment and generate private configuration",
      ],
      KEEL_PREVIEW_URL: [
        "Validate preview environment and generate private configuration",
        "Run protected post-deploy smokes",
        "Compare live Preview settings with the approved baseline",
      ],
      KEEL_PREVIEW_BACKUP_PASSPHRASE: [
        "Export and encrypt D1 before migration",
      ],
      KEEL_PREVIEW_BACKUP_BUCKET: [
        "Require the matching recovery evidence and release capacity",
        "Retain encrypted pre-migration D1 backup",
        "Record exact deployment evidence",
        "Retain preview release evidence",
      ],
    })) {
      for (const name of consumers) {
        expect(
          steps.find((step) => step.name === name)?.env?.[setting],
          name,
        ).toBe("${{ secrets." + setting + " }}");
      }
      for (const step of steps) {
        if (!consumers.includes(step.name ?? ""))
          expect(step.env?.[setting]).toBeUndefined();
      }
    }
    // These public step conclusions are the monitor's only read-back proof.
    for (const [name, phase] of [
      ["Retain encrypted pre-migration D1 backup", "backup"],
      ["Retain preview release evidence", "release"],
    ] as const) {
      const matching = steps.filter((step) => step.name === name);
      expect(matching).toHaveLength(1);
      expect(matching[0]!.run).toBe(
        `node --import tsx scripts/preview-deployment-storage.ts ${phase}`,
      );
      expect(matching[0]!["continue-on-error"]).toBeUndefined();
      expect(matching[0]!.if).toBe(
        phase === "backup"
          ? "steps.schema.outputs.action == 'apply'"
          : undefined,
      );
    }
    const directory = await mkdtemp(join(tmpdir(), "keel-private-deploy-"));
    try {
      const bin = join(directory, "node_modules/.bin");
      await mkdir(bin, { recursive: true });
      for (const program of ["node", "pnpm"]) {
        await writeFile(
          join(bin, program),
          '#!/bin/sh\ncase "$*" in *"$FAIL_COMMAND"*) exit 1 ;; esac\nexit 0\n',
          {
            mode: 0o700,
          },
        );
      }
      await writeFile(
        join(bin, "wrangler"),
        [
          "#!/bin/sh",
          "echo synthetic-private-identifier",
          "echo synthetic-private-identifier >&2",
          'if [ "$1" = deploy ]; then echo synthetic-receipt > "$WRANGLER_OUTPUT_FILE_PATH"; fi',
          'case "$*" in *"$FAIL_COMMAND"*) exit 7 ;; esac',
        ].join("\n"),
        { mode: 0o700 },
      );
      for (const [name, commands] of [
        [
          "Apply forward-only D1 migrations",
          ["migrations apply", "preview-deployment-migrations.ts verify"],
        ],
        ["Deploy private API Worker", ["deploy"]],
        ["Deploy web Worker", ["deploy"]],
      ] as const) {
        const run = steps.find((step) => step.name === name)?.run;
        expect(run).toBeDefined();
        for (const failure of ["never", ...commands]) {
          const receipt = join(directory, "private.jsonl");
          const result = spawnSync("bash", ["-euc", run!], {
            cwd: directory,
            env: {
              PATH: bin + ":/usr/bin:/bin",
              GITHUB_SHA: "e".repeat(40),
              RUNNER_TEMP: directory,
              KEEL_PREVIEW_D1_NAME: "synthetic-database",
              WRANGLER_OUTPUT_FILE_PATH: receipt,
              FAIL_COMMAND: failure,
            },
            encoding: "utf8",
            timeout: 5000,
          });
          expect(result.status, name).toBe(failure === "never" ? 0 : 1);
          expect(result.stdout + result.stderr).not.toContain(
            "synthetic-private-identifier",
          );
          if (failure === "never" && commands[0] === "deploy") {
            expect(await readFile(receipt, "utf8")).toContain(
              "synthetic-receipt",
            );
            await rm(receipt);
          }
        }
      }
      expect(workflow).not.toMatch(
        /steps\.versions\.outputs|KEEL_(?:API|WEB)_VERSION_ID:/u,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("withholds provider export output on success and failure without hiding failure", async () => {
    const workflow = await readFile(".github/workflows/post-merge.yml", "utf8");
    const exportScript = workflow.match(
      / {10}if ! pnpm exec wrangler d1 export[\s\S]+? {10}echo "D1 export completed\."/u,
    )?.[0];
    expect(exportScript).toBeDefined();
    const directory = await mkdtemp(join(tmpdir(), "keel-export-output-"));
    const sentinel =
      "https://synthetic.example.invalid/export?signature=private-sentinel";
    try {
      await writeFile(
        join(directory, "pnpm"),
        `#!/bin/sh\nprintf '%s\\n' '${sentinel}'\nprintf '%s\\n' '${sentinel}' >&2\nexit "$SYNTHETIC_EXPORT_STATUS"\n`,
        { mode: 0o700 },
      );
      for (const status of [0, 7]) {
        const result = spawnSync("bash", ["-euc", exportScript!], {
          env: {
            ...process.env,
            PATH: `${directory}:${process.env.PATH}`,
            SYNTHETIC_EXPORT_STATUS: String(status),
            KEEL_PREVIEW_D1_NAME: "synthetic-database",
            KEEL_PREVIEW_BACKUP_PLAINTEXT_PATH: join(directory, "export.sql"),
          },
          encoding: "utf8",
          timeout: 5000,
        });
        expect(result.error).toBeUndefined();
        expect(result.status).toBe(status === 0 ? 0 : 1);
        expect(result.stdout + result.stderr).not.toContain(sentinel);
        if (status === 0) {
          expect(result.stdout).toBe("D1 export completed.\n");
          expect(result.stderr).toBe("");
        } else {
          expect(result.stdout).toBe("");
          expect(result.stderr).toBe(
            "D1 export failed; provider output withheld.\n",
          );
        }
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("isolates the manual protected storage probe from D1 and Worker deployment", async () => {
    const workflow = await readFile(
      ".github/workflows/preview-backup-storage-check.yml",
      "utf8",
    );
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("if: github.ref == 'refs/heads/main'");
    expect(workflow).toContain("runs-on: ubuntu-24.04");
    expect(workflow).toContain("name: preview");
    expect(workflow).toContain("ref: ${{ github.sha }}");
    expect(workflow).toContain('test "$(git rev-parse HEAD)" = "$GITHUB_SHA"');
    expect(workflow).toContain("group: keel-preview-deployment");
    expect(workflow).toContain("cancel-in-progress: false");
    expect(workflow).toContain("timeout-minutes: 10");
    expect(workflow).toContain(
      "scripts/preview-deployment-storage.ts preflight",
    );
    expect(workflow.match(/secrets\.[A-Z0-9_]+/gu)?.sort()).toEqual([
      "secrets.CLOUDFLARE_ACCOUNT_ID",
      "secrets.CLOUDFLARE_API_TOKEN",
      "secrets.KEEL_PREVIEW_BACKUP_BUCKET",
      "secrets.KEEL_PREVIEW_R2_BUCKET",
    ]);
    expect(workflow).not.toMatch(
      /schedule:|push:|pull_request:|wrangler|artifact|D1_|PASSPHRASE|continue-on-error/u,
    );
  });

  it("rejects missing scan evidence and keeps checking independent scopes", async ({
    task,
  }) => {
    const { jobs } = z
      .object({
        jobs: z.record(
          z.string(),
          z.object({
            steps: z.array(z.object({ run: z.string().optional() })),
          }),
        ),
      })
      .parse(parse(await readFile(".github/workflows/security.yml", "utf8")));
    const directory = await mkdtemp(join(tmpdir(), "keel-daily-"));
    try {
      const executables = {
        timeout: 'shift; exec "$@"',
        git: "echo synthetic",
        pnpm: `if [[ "$1" == --version ]]; then echo 11.9.0; exit; fi
          echo "$*" >> "$RUNNER_TEMP/calls"
          if [[ "$MODE" == offline && "$*" == *--prod* ]]; then exit 2; fi
          if [[ "$MODE" == invalid ]]; then echo '{}'; exit; fi
          high=0
          if [[ "$MODE" == dev && "$*" != *--prod* ]]; then high=1; fi
          printf '{"advisories":{},"metadata":{"totalDependencies":2,"vulnerabilities":{"critical":0,"high":%s,"moderate":0,"low":0,"info":0}}}' "$high"`,
        docker: '[[ "$1" == build ]]',
        grype: `echo "$1" >> "$RUNNER_TEMP/calls"
          case "$MODE/$1" in
            offline/*probe) exit 2 ;;
            invalid/*) echo '{}' ;;
            urgent/*reader) echo '{"matches":[{"vulnerability":{"severity":"High","fix":{"state":"fixed"}}}]}' ;;
            *) echo '{"matches":[]}' ;;
          esac`,
      };
      for (const [name, source] of Object.entries(executables)) {
        await writeFile(
          join(directory, name),
          "#!/bin/bash\n" + source + "\n",
          { mode: 0o700 },
        );
      }
      const calls = join(directory, "calls");
      for (const [key, finding, expected] of [
        [
          "dependencies",
          "dev",
          [
            "audit --prod --json --config.fetch-retries=0",
            "audit --json --config.fetch-retries=0",
          ],
        ],
        [
          "containers",
          "urgent",
          ["reader", "probe", "scanner", "development"].map(
            (name) => "docker:keel-audit:" + name,
          ),
        ],
      ] as const) {
        const results = [];
        for (const mode of ["clean", "offline", "invalid", finding]) {
          await writeFile(calls, "");
          const result = spawnSync(
            "bash",
            ["-c", jobs[key]!.steps.at(-1)!.run!],
            {
              env: {
                PATH: directory + ":" + process.env.PATH,
                RUNNER_TEMP: directory,
                GITHUB_SHA: "synthetic",
                MODE: mode,
              },
              encoding: "utf8",
              timeout: 5000,
            },
          );
          expect(result.error).toBeUndefined();
          expect((await readFile(calls, "utf8")).trim().split("\n")).toEqual(
            expected,
          );
          results.push(result.status);
        }
        prove(
          { task },
          "An outage or outstanding finding is treated as a clean " +
            key +
            " scan",
          "Execute the scheduled shell with synthetic tools and no remote requests",
          results,
          [0, 0, 1, 1],
          (value) => {
            expect(value).toEqual([0, 1, 1, 1]);
          },
        );
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("routes every concrete workflow job to disposable workers and gates deployment separately", async ({
    task,
  }) => {
    const workflowNames = (await readdir(".github/workflows")).filter((name) =>
      /\.ya?ml$/u.test(name),
    );
    // Admit named repository checks and release operations. New hosted jobs
    // require an explicit placement review even when they use workflow_dispatch.
    const hostedJobs: Record<string, string[]> = {
      "ci.yml": [
        "native",
        "complete",
        "quality",
        "migrations",
        "browser",
        "secret-scan",
        "draft-checks",
        "draft-layout",
      ],
      "ci-review.yml": ["evidence"],
      "full-verification.yml": ["admission", "prune-pdf", "verify"],
      "linux-test-cleanup.yml": ["lifecycle"],
      "native-verification.yml": [
        "units",
        "checks",
        "activity",
        "upgrades",
        "replay",
        "scale",
        "gallery",
        "costs",
        "deadlines",
        "browsers",
        "positions",
        "development",
        "sources",
        "mocked",
        "simulated",
        "frontend",
        "quality",
        "pdf",
        "required",
      ],
      "post-merge.yml": [
        "verify",
        "secret-scan",
        "tugling-contract",
        "deploy-preview",
      ],
      "preview-backup-storage-check.yml": ["check"],
      "preview-daily-prices.yml": ["refresh"],
      "preview-security.yml": ["check"],
      "security.yml": ["dependencies", "code", "containers"],
      "tugling-pilot.yml": ["required"],
      "tugling.yml": ["pinned-contract", "stable-update-signal"],
    };
    expect(workflowNames.sort()).toEqual(Object.keys(hostedJobs).sort());
    const workflowSchema = z.object({
      on: z.union([
        z.string(),
        z.array(z.string()),
        z.record(z.string(), z.unknown()),
      ]),
      permissions: z.unknown(),
      concurrency: z.unknown().optional(),
      jobs: z.record(z.string(), z.unknown()),
    });
    for (const name of workflowNames) {
      const source = await readFile(`.github/workflows/${name}`, "utf8");
      const workflow = workflowSchema.parse(parse(source));
      expect(Object.keys(workflow.jobs).sort(), name).toEqual(
        hostedJobs[name]!.sort(),
      );
      if (name === "native-verification.yml") {
        for (const [key, job] of Object.entries(workflow.jobs)) {
          if (key === "required") continue;
          const pdfScope =
            key === "pdf"
              ? "inputs.application == 'documents' || inputs.application == 'documents-only'"
              : "inputs.application == 'watchdog' || inputs.application == 'watchdog-only'";
          const outsideWeb =
            "inputs.application != 'web-views' && inputs.application != 'web-client'";
          const condition =
            key === "pdf" || key === "deadlines"
              ? `inputs.parallel && (inputs.application == '' || ${pdfScope})`
              : key === "replay"
                ? "inputs.parallel && inputs.application == ''"
                : key === "upgrades"
                  ? `inputs.parallel && inputs.application != 'api' && inputs.application != 'api-only' && inputs.application != 'documents-only' && inputs.application != 'watchdog-only' && ${outsideWeb}`
                  : ["units", "scale"].includes(key)
                    ? `inputs.parallel && ${outsideWeb}`
                    : key === "activity"
                      ? "inputs.parallel && inputs.application != 'web-views'"
                      : ["gallery", "mocked", "simulated"].includes(key)
                        ? "inputs.parallel && inputs.application != 'api-only' && inputs.application != 'backend-only'"
                        : "inputs.parallel";
          expect(job, key).toMatchObject({ if: condition });
        }
      }
      if (name === "ci.yml") {
        const admissions = new Set<string>();
        expect(workflow.jobs.native).toMatchObject({
          needs: "secret-scan",
          if: "success() && needs.secret-scan.outputs.plan == '' && needs.secret-scan.outputs.focused == ''",
        });
        for (const [key, label] of Object.entries({
          complete: "Complete native pilot gate / Complete native gate",
          quality: "Quality",
          migrations: "D1 migration and synthetic seed",
          browser: "Critical browser flows",
        })) {
          // Resolve aliases so changing one consumer cannot bypass a check.
          const job = workflow.jobs[key];
          const { steps } = z
            .object({ steps: z.array(z.unknown()) })
            .parse(job);
          admissions.add(z.object({ run: z.string() }).parse(steps[0]).run);
          const uploads = steps.filter(
            (step) =>
              z
                .object({
                  uses: z.literal(
                    "./keel/.github/actions/upload-bounded-artifact",
                  ),
                })
                .safeParse(step).success,
          );
          expect(uploads).toMatchObject(
            key === "complete"
              ? [
                  {
                    if: "needs.secret-scan.outputs.parallel == 'true' && vars.KEEL_PAUSE_ARTIFACT_UPLOADS != 'true'",
                    with: {
                      kind: "receipt",
                      path: ".tugling/local/verification/required.json",
                    },
                  },
                ]
              : [],
          );
          expect(job).toMatchObject({
            name: label,
            needs: ["secret-scan", "native"],
            if: "!cancelled() && (needs.secret-scan.result != 'success' || needs.secret-scan.outputs.plan == '')",
          });
          expect(steps.slice(0, 5)).toMatchObject([
            {
              env: {
                SCAN_RESULT: "${{ needs.secret-scan.result }}",
                NATIVE_RESULT: "${{ needs.native.result }}",
                FOCUSED: "${{ needs.secret-scan.outputs.focused }}",
                DIRECT: "${{ needs.secret-scan.outputs.receipt }}",
                BASE: "${{ needs.secret-scan.outputs.baseline }}",
                PARALLEL: "${{ needs.secret-scan.outputs.parallel }}",
              },
            },
            {
              if: "needs.secret-scan.outputs.parallel == 'true'",
              env: {
                REVISION: JSON.parse(
                  await readFile(".tugling/project.json", "utf8"),
                ).tugling.revision,
              },
            },
            {
              id: "public",
              if: "github.repository == 'cyyapye/keel-fi' && github.event.repository.visibility == 'public'",
              env: {
                DEPTH:
                  "${{ (needs.secret-scan.outputs.focused != '' || needs.secret-scan.outputs.application != '' || startsWith(needs.native.outputs.receipt, 'impact-v1.')) && 'history' || '1' }}",
                TARGET: "keel",
              },
            },
            {
              uses: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
              if: "steps.public.outputs.ready != 'true'",
              with: { ref: "${{ github.sha }}", "persist-credentials": false },
            },
            {
              uses: "./keel/.github/actions/verify-native-receipt",
              with: {
                parallel: "${{ needs.secret-scan.outputs.parallel == 'true' }}",
                application: "${{ needs.secret-scan.outputs.application }}",
                anchor: "${{ needs.secret-scan.outputs.anchor }}",
                groups: "${{ needs.native.outputs.groups }}",
                receipt:
                  "${{ needs.secret-scan.outputs.receipt || needs.native.outputs.receipt }}",
                baseline:
                  "${{ needs.secret-scan.outputs.baseline || needs.native.outputs.baseline }}",
              },
            },
          ]);
        }
        // Each required check must refuse a missing producer or mixed proof.
        const native = {
          SCAN_RESULT: "success",
          NATIVE_RESULT: "success",
          PARALLEL: "true",
          FOCUSED: "",
          DIRECT: "",
          BASE: "",
        };
        const scoped = {
          ...native,
          NATIVE_RESULT: "skipped",
          PARALLEL: "false",
          FOCUSED: "tests",
          DIRECT: "impact-v1.proof",
          BASE: "12/1",
        };
        for (const command of admissions) {
          for (const [env, pass] of [
            [native, true],
            [scoped, true],
            [{ ...scoped, FOCUSED: "docs" }, true],
            [{ ...native, NATIVE_RESULT: "skipped" }, false],
            [{ ...native, DIRECT: scoped.DIRECT }, false],
            [{ ...scoped, SCAN_RESULT: "failure" }, false],
            [{ ...scoped, NATIVE_RESULT: "success" }, false],
            [{ ...scoped, PARALLEL: "true" }, false],
            [{ ...scoped, FOCUSED: "web" }, false],
            [{ ...scoped, BASE: "" }, false],
            [{ ...scoped, DIRECT: "" }, false],
          ] as const) {
            const result = spawnSync("bash", ["-euc", command], {
              env,
              timeout: 5000,
            });
            expect(result.error).toBeUndefined();
            expect(result.status).not.toBeNull();
            expect(result.status === 0, JSON.stringify(env)).toBe(pass);
          }
        }
      }
      if (name === "ci.yml" || name === "post-merge.yml") {
        const scanner = ".github/scan-incoming.py";
        const digest = createHash("sha256")
          .update(await readFile(scanner))
          .digest("hex");
        const { steps } = z
          .object({
            steps: z.array(
              z.looseObject({
                id: z.string().optional(),
                run: z.string().optional(),
                env: z.record(z.string(), z.string()).optional(),
              }),
            ),
          })
          .parse(workflow.jobs["secret-scan"]);
        const scan = steps.find((step) => step.id === "scan")!;
        const gate = steps.find((step) => step.id === "partition")!;
        expect(
          steps.some(
            (step) => step.run === "node scripts/check-public-data.mjs --ci",
          ),
        ).toBe(true);
        expect(steps.find((step) => step.id === "scanner")?.run).toContain(
          "https://github.com/gitleaks/gitleaks/releases/download/",
        );
        expect(scan).not.toHaveProperty("if");
        expect(scan).not.toHaveProperty("continue-on-error");
        expect(scan.env).toEqual({
          SCANNER: "${{ steps.scanner.outputs.root }}",
          HOME: "${{ runner.temp }}",
        });
        expect(scan.run).toMatch(
          /[0-9a-f]{64} +\$SCANNER\/archive.*sha256sum --check --strict/u,
        );
        expect(scan.run).toContain(
          `${digest}  ${scanner}" | sha256sum --check --strict`,
        );
        expect(scan.run?.trim().endsWith(`python3 -I ${scanner}`)).toBe(true);
        expect(steps.indexOf(scan)).toBeLessThan(steps.indexOf(gate));
        expect(gate.env).toMatchObject({ SCAN: "${{ steps.scan.outcome }}" });
        const draft = steps.find((step) => step.id === "draft");
        if (name === "ci.yml") {
          expect(draft?.env?.ANCHOR).toBe(
            "${{ steps.partition.outputs.anchor }}",
          );
          expect(draft?.run).toBeTruthy();
        }
        await checkScanGate(gate.run!, draft?.run);
      }
      const triggers =
        typeof workflow.on === "string"
          ? [workflow.on]
          : Array.isArray(workflow.on)
            ? workflow.on
            : Object.keys(workflow.on);
      const auditClock =
        "github.repository == 'cyyapye/keel-fi' && github.ref == 'refs/heads/main' && github.event.repository.visibility == 'public' && github.run_attempt == '1' && ((github.event_name == 'schedule' && vars.KEEL_AUDIT_CLOCK == '') || (github.event_name == 'workflow_dispatch' && inputs.scheduled_day != '' && vars.KEEL_AUDIT_CLOCK == 'enabled' && vars.KEEL_CLOCK_ACTOR_ID != '' && github.actor_id == vars.KEEL_CLOCK_ACTOR_ID && github.actor == 'cyyapye-keel-scheduler[bot]'))";
      const manualAudit =
        "github.event_name == 'workflow_dispatch' && inputs.scheduled_day == '' && github.actor_id != vars.KEEL_CLOCK_ACTOR_ID && github.actor != 'cyyapye-keel-scheduler[bot]'";
      const auditInput = {
        inputs: {
          scheduled_day: {
            description: "Reserved for the approved verification clock",
            type: "string",
            required: false,
          },
        },
      };
      const today = {
        name: "Require today's UTC dispatch",
        if: "inputs.scheduled_day != ''",
        env: { SLOT: "${{ inputs.scheduled_day }}" },
        run: 'test "$SLOT" = "$(date -u +%F)"',
      };
      if (name === "preview-security.yml") {
        expect(workflow.on).toEqual({
          workflow_dispatch: null,
          schedule: [{ cron: "23 16 * * 1" }, { cron: "37 3 * * *" }],
        });
        expect(workflow.permissions).toEqual({ contents: "read" });
        const check = workflow.jobs.check;
        expect(check).toMatchObject({
          if: "github.repository == 'cyyapye/keel-fi' && github.ref == 'refs/heads/main' && github.event.repository.visibility == 'public' && (github.event_name == 'workflow_dispatch' || github.event_name == 'schedule')",
          environment: { name: "preview", deployment: false },
          concurrency: { group: "keel-preview-security", queue: "max" },
          "timeout-minutes": 5,
        });
        expect(check).not.toHaveProperty("permissions");
        const { steps } = z
          .object({
            steps: z.array(
              z.object({
                run: z.string().optional(),
                if: z.string().optional(),
                env: z.record(z.string(), z.string()).optional(),
              }),
            ),
          })
          .parse(check);
        const privileged = steps.filter((step) => step.env);
        const runner =
          "node --import ./scripts/require-hybrid-tls.ts --import tsx scripts/preview-security.ts ";
        const compare = "github.event.schedule != '37 3 * * *'";
        const reader = "${{ secrets.KEEL_PREVIEW_SECURITY_READ_TOKEN }}";
        const account = "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}";
        const release = deploymentSteps(
          await readFile(".github/workflows/post-merge.yml", "utf8"),
        );
        const releaseChecks = release.filter((step) =>
          step.run?.includes("scripts/preview-security.ts"),
        );
        const receipt = release.findIndex(
          (step) => step.name === "Retain preview release evidence",
        );
        expect(receipt).toBeGreaterThan(-1);
        expect(release.slice(receipt + 1, receipt + 3)).toEqual(releaseChecks);
        expect(releaseChecks).toEqual(
          privileged.slice(0, 2).map((step) => ({
            name: step.run?.endsWith(" domains")
              ? "Read only the two Preview domain inventories"
              : "Compare live Preview settings with the approved baseline",
            "timeout-minutes": 1,
            env: {
              ...step.env,
              NODE_OPTIONS:
                "--import=${{ github.workspace }}/scripts/require-hybrid-tls.ts",
            },
            run: step.run?.replace(
              " --import ./scripts/require-hybrid-tls.ts",
              "",
            ),
          })),
        );
        expect(release.at(-1)?.run).toContain(
          '"$RUNNER_TEMP/preview-domains.json"',
        );
        expect(privileged).toEqual([
          {
            if: compare,
            run: runner + "domains",
            env: {
              KEEL_PREVIEW_ACCOUNT_ID: account,
              CLOUDFLARE_API_TOKEN: "${{ secrets.CLOUDFLARE_API_TOKEN }}",
            },
          },
          {
            if: compare,
            run: runner + "verify",
            env: {
              KEEL_PREVIEW_ACCOUNT_ID: account,
              KEEL_PREVIEW_ZONE_ID: "${{ secrets.KEEL_PREVIEW_ZONE_ID }}",
              KEEL_PREVIEW_ACCESS_APP_ID:
                "${{ secrets.KEEL_PREVIEW_ACCESS_APP_ID }}",
              KEEL_PREVIEW_ACCESS_AUD: "${{ secrets.KEEL_PREVIEW_ACCESS_AUD }}",
              KEEL_PREVIEW_ACCESS_POLICY_SHA256:
                "${{ secrets.KEEL_PREVIEW_ACCESS_POLICY_SHA256 }}",
              KEEL_PREVIEW_URL: "${{ secrets.KEEL_PREVIEW_URL }}",
              KEEL_PREVIEW_SECURITY_READ_TOKEN: reader,
            },
          },
          {
            if: "github.event.schedule == '37 3 * * *' || github.event_name == 'workflow_dispatch'",
            run: runner + "expiry",
            env: {
              KEEL_PREVIEW_ACCOUNT_ID: account,
              KEEL_PREVIEW_SECURITY_READ_TOKEN: reader,
            },
          },
        ]);
        expect(source).not.toMatch(
          /continue-on-error|secrets: inherit|SECURITY_WRITE_TOKEN|KEEL_PRODUCTION/u,
        );
        prove(
          { task },
          "A second step receives the Preview deployment credential",
          "The hosted workflow is the credential boundary",
          source.match(/secrets[.]CLOUDFLARE_API_TOKEN/gu) ?? [],
          ["secrets.CLOUDFLARE_API_TOKEN", "secrets.CLOUDFLARE_API_TOKEN"],
          (value) => {
            expect(value).toEqual(["secrets.CLOUDFLARE_API_TOKEN"]);
          },
        );
      } else if (name === "security.yml") {
        expect(workflow.on).toEqual({
          schedule: [{ cron: "17 2 * * *" }],
          workflow_dispatch: {
            inputs: {
              scheduled_day: {
                description: "Reserved for the approved verification clock",
                type: "string",
                required: false,
              },
            },
          },
        });
        expect(workflow.permissions).toEqual({ contents: "read" });
        expect(source).not.toMatch(
          /secrets\.|environment:|upload-artifact|actions\/cache|continue-on-error|write-all/u,
        );
        for (const [key, job] of Object.entries(workflow.jobs)) {
          expect(job).toMatchObject({
            if: "github.repository == 'cyyapye/keel-fi' && github.ref == 'refs/heads/main' && github.event.repository.visibility == 'public' && github.run_attempt == '1' && ((github.event_name == 'schedule' && vars.KEEL_CLOCK_ACTOR_ID == '') || (github.event_name == 'workflow_dispatch' && ((inputs.scheduled_day == '' && github.actor_id != vars.KEEL_CLOCK_ACTOR_ID) || (inputs.scheduled_day != '' && vars.KEEL_CLOCK_ACTOR_ID != '' && github.actor_id == vars.KEEL_CLOCK_ACTOR_ID))))",
            "timeout-minutes": { dependencies: 4, containers: 35, code: 20 }[
              key
            ],
            steps: expect.arrayContaining([
              expect.objectContaining({
                if: "inputs.scheduled_day != ''",
                env: { SLOT: "${{ inputs.scheduled_day }}" },
                run: 'test "$SLOT" = "$(date -u +%F)"',
              }),
              expect.objectContaining({
                with: {
                  ref: "${{ github.sha }}",
                  "persist-credentials": false,
                },
              }),
            ]),
          });
          if (key !== "code") expect(job).not.toHaveProperty("permissions");
        }
        expect(workflow.jobs.code).toMatchObject({
          permissions: { contents: "read", "security-events": "write" },
          strategy: {
            "fail-fast": false,
            matrix: {
              language: ["actions", "javascript-typescript", "python"],
            },
          },
        });
      } else if (name === "ci-review.yml") {
        prove(
          { task },
          "The timing collector starts on every pull request",
          "Parse actual triggers alongside all hosted job owners",
          triggers.sort(),
          ["pull_request", "schedule", "workflow_dispatch"],
          (value) => {
            expect(value).toEqual(["schedule", "workflow_dispatch"]);
          },
        );
        expect(workflow.on).toEqual({
          schedule: [{ cron: "23 0 * * *", timezone: "America/Los_Angeles" }],
          workflow_dispatch: {
            inputs: {
              scheduled_day: {
                description: "Reserved for the approved verification clock",
                type: "string",
                required: false,
              },
            },
          },
        });
        expect(workflow.permissions).toEqual({
          contents: "read",
          actions: "read",
          checks: "read",
          "pull-requests": "read",
        });
        expect(workflow.jobs.evidence).not.toHaveProperty("permissions");
        expect(workflow.jobs.evidence).toMatchObject({
          "timeout-minutes": 10,
          if: "github.repository == 'cyyapye/keel-fi' && github.ref == 'refs/heads/main' && github.event.repository.visibility == 'public' && github.run_attempt == '1' && ((github.event_name == 'schedule' && vars.KEEL_REVIEW_START_DATE != '' && vars.KEEL_CLOCK_ACTOR_ID == '') || (github.event_name == 'workflow_dispatch' && ((vars.KEEL_REVIEW_START_DATE == '' && vars.KEEL_CLOCK_ACTOR_ID == '' && inputs.scheduled_day == '') || (vars.KEEL_REVIEW_START_DATE != '' && inputs.scheduled_day != '' && vars.KEEL_CLOCK_ACTOR_ID != '' && github.actor_id == vars.KEEL_CLOCK_ACTOR_ID))))",
        });
        expect(source).not.toMatch(
          /secrets\.|\bwrite(?:-all)?\b|upload-artifact|actions\/cache|continue-on-error/u,
        );
      } else if (name === "full-verification.yml") {
        // A running manual suite, queued clock dispatch and late native
        // delivery must preserve the only claimed dispatch.
        prove(
          { task },
          "A new arrival replaces the pending authorized audit",
          "Check the parsed workflow queue and isolation of redundant native runs",
          workflow.concurrency,
          { group: "full-verification-main", "cancel-in-progress": false },
          (value) => {
            expect(value).toEqual({
              group:
                "full-verification-${{ github.event_name == 'schedule' && vars.KEEL_AUDIT_CLOCK != '' && 'inactive' || 'main' }}",
              queue: "max",
              "cancel-in-progress": false,
            });
          },
        );
        expect(workflow).toMatchObject({
          on: {
            schedule: [{ cron: "37 1 * * *" }],
            workflow_dispatch: auditInput,
          },
          jobs: {
            admission: {
              if: `(${auditClock}) || (github.repository == 'cyyapye/keel-fi' && github.ref == 'refs/heads/main' && ${manualAudit})`,
              "timeout-minutes": 2,
              steps: [
                today,
                expect.objectContaining({
                  with: {
                    ref: "${{ github.sha }}",
                    "persist-credentials": false,
                  },
                }),
                expect.objectContaining({
                  run: "python3 -I scripts/ci-impact.py audit",
                  env: {
                    GH_TOKEN: "${{ github.token }}",
                    SCHEDULED_DAY: "${{ inputs.scheduled_day }}",
                  },
                }),
              ],
            },
            verify: {
              needs: "admission",
              if: "needs.admission.outputs.run == 'true'",
              uses: "./.github/workflows/native-verification.yml",
              with: { parallel: true },
            },
          },
        });
        // No other job may inherit write access or run with the cleanup token.
        expect(workflow.permissions).toEqual({
          contents: "read",
          actions: "read",
        });
        expect(source).not.toMatch(/secrets[.]|deploy/u);
        for (const job of ["admission", "verify"]) {
          expect(workflow.jobs[job]).not.toHaveProperty("permissions");
        }
        expect(workflow.jobs["prune-pdf"]).toEqual({
          name: "Trim expired PDF caches",
          if: auditClock,
          permissions: { contents: "read", actions: "write" },
          "runs-on": "ubuntu-24.04",
          "timeout-minutes": 2,
          steps: [
            today,
            {
              uses: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
              with: {
                ref: "${{ github.sha }}",
                "persist-credentials": false,
                "sparse-checkout-cone-mode": false,
                "sparse-checkout": "/scripts/ci-prune-pdf.py",
              },
            },
            {
              name: "Delete only expired PDF archives by cache ID",
              env: {
                GH_TOKEN: "${{ github.token }}",
                KEEL_AUDIT_CLOCK: "${{ vars.KEEL_AUDIT_CLOCK }}",
                KEEL_CLOCK_ACTOR_ID: "${{ vars.KEEL_CLOCK_ACTOR_ID }}",
                SCHEDULED_DAY: "${{ inputs.scheduled_day }}",
              },
              run: "python3 -I scripts/ci-prune-pdf.py --apply",
            },
          ],
        });
      } else if (name === "tugling.yml") {
        const weekly = `(${auditClock}) || (${manualAudit})`;
        expect(workflow.on).toMatchObject({
          schedule: [{ cron: "17 15 * * 1" }],
          workflow_dispatch: auditInput,
        });
        expect(workflow.permissions).toEqual({ contents: "read" });
        for (const [job, condition] of Object.entries({
          "pinned-contract": `github.event_name == 'pull_request' || github.event_name == 'merge_group' || ${weekly}`,
          "stable-update-signal": weekly,
        })) {
          const actual = z
            .object({ if: z.string(), steps: z.array(z.unknown()) })
            .parse(workflow.jobs[job]);
          expect(actual.if).toBe(condition);
          expect(actual.steps[0]).toEqual({
            ...today,
            name: "Require today's UTC Monday dispatch",
            run: today.run + ' && test "$(date -u +%u)" = 1',
          });
          expect(workflow.jobs[job]).not.toHaveProperty("permissions");
        }
        // Main already runs this pin as a hard dependency in post-merge.
        expect(triggers.sort()).toEqual([
          "merge_group",
          "pull_request",
          "schedule",
          "workflow_dispatch",
        ]);
      } else expect(triggers).not.toContain("schedule");
      if (name === "preview-daily-prices.yml")
        expect(workflow).toMatchObject({
          on: "workflow_dispatch",
          jobs: { refresh: { if: "${{ false }}" } },
        });
      expect(source, name).not.toMatch(/self-hosted|pull_request_target:/u);
      const jobs = source.split("\njobs:\n")[1];
      expect(jobs, name).toBeDefined();
      for (const job of jobs!.split(/(?=^ {2}[\w-]+:\s*$)/mu).filter(Boolean)) {
        const runners = [...job.matchAll(/^ {4}runs-on: (.+)$/gmu)];
        if (runners.length === 0) {
          expect(job, name).toContain("uses: ./.github/workflows/");
        } else {
          expect(
            runners.map((match) => match[1]),
            name,
          ).toEqual(["ubuntu-24.04"]);
        }
      }
    }
    const [pullRequestWorkflow, postMergeWorkflow] = await Promise.all([
      readFile(".github/workflows/ci.yml", "utf8"),
      readFile(".github/workflows/post-merge.yml", "utf8"),
    ]);
    const deploymentStart = postMergeWorkflow.indexOf("  deploy-preview:");
    expect(deploymentStart).toBeGreaterThan(-1);
    const verification = postMergeWorkflow.slice(0, deploymentStart);
    const deployment = postMergeWorkflow.slice(deploymentStart);
    const pullRequestNativeStart = pullRequestWorkflow.indexOf("  native:");
    const pullRequestQualityStart = pullRequestWorkflow.indexOf("  quality:");
    const postMergeNativeStart = postMergeWorkflow.indexOf("  verify:");
    const postMergeSecretScanStart =
      postMergeWorkflow.indexOf("  secret-scan:");
    expect(pullRequestNativeStart).toBeGreaterThan(-1);
    expect(pullRequestQualityStart).toBeGreaterThan(pullRequestNativeStart);
    expect(postMergeNativeStart).toBeGreaterThan(-1);
    expect(postMergeSecretScanStart).toBeGreaterThan(postMergeNativeStart);
    const pullRequestNative = pullRequestWorkflow.slice(
      pullRequestNativeStart,
      pullRequestQualityStart,
    );
    const postMergeNative = postMergeWorkflow.slice(
      postMergeNativeStart,
      postMergeSecretScanStart,
    );

    expect(verification).toContain(
      "uses: ./.github/workflows/native-verification.yml",
    );
    expect(pullRequestNative).toContain("needs: secret-scan");
    expect(postMergeNative).toContain(
      "needs:\n      - secret-scan\n      - tugling-contract",
    );
    expect(deployment).toContain("runs-on: ubuntu-24.04");
    expect(pullRequestWorkflow).not.toContain("runs-on: ubuntu-latest");
    expect(postMergeWorkflow).not.toContain("runs-on: ubuntu-latest");
    expect(pullRequestWorkflow).not.toContain("playwright install --with-deps");
    expect(postMergeWorkflow).not.toContain("playwright install --with-deps");
  });

  it("preserves exact-SHA gates, safe ordering, and the no-seed boundary", async ({
    task,
  }) => {
    const workflow = await readFile(".github/workflows/post-merge.yml", "utf8");
    const deploymentStart = workflow.indexOf("  deploy-preview:");
    expect(deploymentStart).toBeGreaterThan(-1);
    const deployment = workflow.slice(deploymentStart);
    const stepsStart = deployment.indexOf("    steps:");
    expect(stepsStart).toBeGreaterThan(-1);
    const jobConfiguration = deployment.slice(0, stepsStart);

    expect(jobConfiguration).toContain("- verify");
    expect(jobConfiguration).toContain("- secret-scan");
    expect(jobConfiguration).toContain("- tugling-contract");
    expect(jobConfiguration).toContain("name: preview");
    expect(jobConfiguration).toContain("cancel-in-progress: false");
    expect(jobConfiguration).not.toContain("secrets.");
    expect(jobConfiguration).not.toContain("${{ runner.");
    expect(deployment).toContain(
      'echo "KEEL_API_WRANGLER_OUTPUT_PATH=$RUNNER_TEMP/keel-api-deploy.jsonl"',
    );
    expect(jobConfiguration.replace(/\s+/gu, " ")).toContain(
      "if: github.ref == 'refs/heads/main' && needs.verify.outputs.delivery != 'unchanged'",
    );
    expect(deployment.indexOf('test "$DELIVERY" = deploy')).toBeGreaterThan(0);
    expect(deployment.indexOf('test "$DELIVERY" = deploy')).toBeLessThan(
      deployment.indexOf("secrets."),
    );
    expect(deployment).not.toContain("KEEL_PAUSE_ARTIFACT_UPLOADS");
    expect(deployment).not.toContain("upload-bounded-artifact");
    expect(deployment).not.toMatch(/db:seed|seed:local|synthetic\.sql/);
    expect(deployment).not.toContain("environment:\n      name: production");
    expect(deployment).not.toContain("KEEL_PREVIEW_ANGELLIST_");
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).not.toContain("preview_database_action:");
    expect(workflow).not.toContain("wrangler d1 time-travel restore");

    const tuglingStart = workflow.indexOf("  tugling-contract:");
    expect(tuglingStart).toBeGreaterThan(-1);
    const tugling = workflow.slice(tuglingStart, deploymentStart);
    expect(tugling).toContain("ref: ${{ github.sha }}");
    expect(tugling).toContain("repository: cyyapye/tugling");
    expect(tugling).toContain("ref: 2c4f93263e4d99ad4b8a0cb32093161b45264be4");
    expect(tugling).toContain("persist-credentials: false");
    expect(tugling).toContain("project_contract.py");
    expect(tugling).toContain("--source-mode pinned");

    const accepted = JSON.parse(
      await readFile(".tugling/project.json", "utf8"),
    );
    const pilot = JSON.parse(await readFile(".tugling/pilot.json", "utf8"));
    expect(accepted.tugling).toMatchObject({
      channel: "pinned",
      revision: "2c4f93263e4d99ad4b8a0cb32093161b45264be4",
      version: "0.11.0",
    });
    expect(pilot.tugling).toEqual(accepted.tugling);
    for (const path of [
      ".github/workflows/tugling.yml",
      ".github/workflows/native-verification.yml",
      ".github/workflows/tugling-pilot.yml",
      ".github/actions/verify-native-receipt/action.yml",
    ]) {
      expect(await readFile(path, "utf8")).toContain(
        `ref: ${accepted.tugling.revision}`,
      );
    }

    const steps = deploymentSteps(workflow);
    const unprotected = steps
      .filter(
        (step) =>
          (step.env?.CLOUDFLARE_API_TOKEN ||
            step.env?.KEEL_PREVIEW_ACCESS_CLIENT_SECRET) &&
          step.env.NODE_OPTIONS !==
            "--import=${{ github.workspace }}/scripts/require-hybrid-tls.ts",
      )
      .map((step) => step.name);
    prove(
      { task },
      "A release downloads an export over classical TLS",
      "Check the actual environment of every private release network step including Wrangler child processes",
      unprotected,
      ["Export and encrypt D1 before migration"],
      (value) => {
        expect(value).toEqual([]);
      },
    );
    const guarded = [
      "Export and encrypt D1 before migration",
      "Retain encrypted pre-migration D1 backup",
      "Apply forward-only D1 migrations",
    ];
    for (const name of guarded) {
      expect(steps.find((step) => step.name === name)?.if).toBe(
        "steps.schema.outputs.action == 'apply'",
      );
    }
    const inspect = steps.find((step) => step.id === "schema");
    expect(inspect?.run).toContain("preview-deployment-migrations.ts plan");
    expect(inspect?.if).toBeUndefined();
    const authorize = steps.find((step) =>
      step.run?.includes("preview-deployment-storage.ts authorize"),
    );
    expect(authorize?.env?.KEEL_PREVIEW_MIGRATION_ACTION).toBe(
      "${{ steps.schema.outputs.action }}",
    );
    expect(authorize?.if).toBeUndefined();
    const backup = deployment.indexOf("wrangler d1 export");
    expect(
      deployment.indexOf("preview-deployment-migrations.ts plan"),
    ).toBeLessThan(backup);
    const exportCommand = deployment.slice(
      backup,
      deployment.indexOf('echo "D1 export completed."'),
    );
    expect(exportCommand).toContain("--skip-confirmation >/dev/null 2>&1");
    expect(exportCommand).toContain("exit 1");
    const backupVerification = deployment.indexOf("cmp --silent");
    const backupUpload = deployment.indexOf(
      "Retain encrypted pre-migration D1 backup",
    );
    const migrations = deployment.indexOf("wrangler d1 migrations apply");
    const apiDeploy = deployment.indexOf("Deploy private API Worker");
    const webDeploy = deployment.indexOf("Deploy web Worker");
    const smokes = deployment.indexOf("Run protected post-deploy smokes");
    const evidence = deployment.indexOf("Record exact deployment evidence");
    const evidenceUpload = deployment.indexOf(
      "Retain preview release evidence",
    );
    const cleanup = deployment.indexOf("Remove private runner files");

    expect(backup).toBeGreaterThan(-1);
    expect(backupVerification).toBeGreaterThan(backup);
    expect(backupUpload).toBeGreaterThan(backupVerification);
    expect(deployment.slice(backupUpload, migrations)).toContain(
      "scripts/preview-deployment-storage.ts backup",
    );
    expect(deployment.slice(evidenceUpload, cleanup)).toContain(
      "scripts/preview-deployment-storage.ts release",
    );
    expect(deployment).not.toContain("BACKUP_SECRET_ACCESS_KEY");
    expect(deployment).not.toContain("continue-on-error");
    const gate = deployment.indexOf("preview-deployment-storage.ts authorize");
    expect(gate).toBeGreaterThan(backupUpload);
    expect(migrations).toBeGreaterThan(gate);
    expect(apiDeploy).toBeGreaterThan(migrations);
    expect(webDeploy).toBeGreaterThan(apiDeploy);
    expect(smokes).toBeGreaterThan(webDeploy);
    expect(evidence).toBeGreaterThan(smokes);
    expect(evidenceUpload).toBeGreaterThan(evidence);
    expect(cleanup).toBeGreaterThan(evidenceUpload);

    const cleanupStep = deployment.slice(cleanup);
    expect(cleanupStep).toContain('"$KEEL_API_WRANGLER_OUTPUT_PATH"');
    expect(cleanupStep).toContain('"$KEEL_PREVIEW_MIGRATION_PLAN_PATH"');
    expect(cleanupStep).toContain('"$KEEL_PREVIEW_BACKUP_ENCRYPTED_PATH"');
    expect(cleanupStep).toContain('"$KEEL_PREVIEW_BACKUP_MANIFEST_PATH"');
    expect(cleanupStep).toContain(
      '"$KEEL_PREVIEW_BACKUP_STORAGE_RECEIPT_PATH"',
    );
    expect(cleanupStep).toContain('"$KEEL_PREVIEW_RELEASE_EVIDENCE_PATH"');
    expect(cleanupStep).toContain('"$KEEL_WEB_WRANGLER_OUTPUT_PATH"');
  });
});

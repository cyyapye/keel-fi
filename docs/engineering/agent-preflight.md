# Local agent preflight

Run `make agent-preflight TASK=ui` from the Keel root, or use
`python3 -I scripts/agent-preflight.py ui` directly. Choose the intended task
before editing. A missing or unknown task stops without starting anything.

| Task         | Local checks                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------ |
| `docs`       | Toolchain, installed lockfile and formatter                                                      |
| `mechanical` | Also check focused unit tools for a spelling or punctuation fix                                  |
| `migration`  | Check local migration tools including Wrangler, without opening or resetting D1                  |
| `ui`         | Validate the accepted Tugling checkout and project contract, then check full local prerequisites |
| `full`       | Check build and test tools, Chromium, PDF images, scanner freshness and bounded reader behavior  |
| `changed`    | Ask `make verify-plan` which browser and PDF probes apply to an existing diff                    |

The first three tasks never start Chromium, Tugling or Docker. Use `full` before
complete verification. Use `ui` for material UI even when a narrower
changed-file plan exists. The planner cannot determine design intent. An empty
diff or a full fallback stops `changed` and asks for explicit scope. To use a
different local base, set `BASE` in the environment before invoking Make.

## Reading a result

- Preflight uses the native override guard. Keep focused runs separate and
  resolve conflicting filters yourself. The command never clears a test filter.
- The toolchain check uses the worktree npm cache offline. Dependency checks
  compare pnpm's installed lockfile with the checkout and look for selected
  launchers and their package targets, including the workspace entry points for
  selected browser servers. They cannot prove a complete installation or a
  successful build. Review `make bootstrap-workspace-ci` if dependencies need
  repair. Preflight does not install workspace dependencies or browsers.
- For material UI, start with
  [the released setup](ui-design-workflow.md#released-project-native-handoff).
  Preflight validates the existing pin. Preparing an absent sibling with
  `make ui-evidence-source` is a separate action outside this worktree. Preserve
  dirty checkouts. Set `TUGLING_PILOT_SOURCE` to select another clean checkout.
- Chromium checks require a successful temporary headless launch. Full checks
  and provider sessions also require the full executable. A restricted shell can
  prevent launch. This does not establish canonical screenshot coverage.
- For document checks, only a completely absent default local binding can be
  repaired. The existing
  [PDF setup](../deployment/pdf-sandbox.md#development-worktree-bootstrap)
  validates the registered runtime, binds it locally and rechecks all three
  images. Existing files, partial configurations, explicit overrides and CI
  receive no automatic repair. A watchdog-only plan checks just the probe.
- The live scanner must accept a synthetic agreement. A matching receipt can
  help explain a failure but cannot turn one into success. An independent
  synthetic reader probe checks the bounded prefix of a long document. Leave
  daemon startup, image changes, registration, reconciliation and signature
  refresh to separately authorized maintenance.

A zero exit covers only the listed prerequisites at that moment. All required
checks still apply, including
[populated migration evidence](../deployment/d1-safety.md#populated-upgrade-evidence),
unfiltered verification, fresh UI receipts, independent review and release
gates. No preflight output is accepted as verification evidence.

## Local regression checks

These exercise the local command independently of the native case inventory.

```sh
python3 -I scripts/test_agent_preflight.py
node --import tsx --test scripts/test-agent-preflight.ts
```

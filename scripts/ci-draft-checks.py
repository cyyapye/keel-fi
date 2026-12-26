#!/usr/bin/env python3
"""Run partial checks for one trusted draft plan on its verified merge checkout."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile

PROFILES = ("docs", "test-files", "modules", "layout")


def unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("duplicate draft plan field")
    return fields


def checked_plan(stream, selector):
    raw = stream.read(4097)
    if len(raw) > 4096:
        raise ValueError("draft plan exceeds its size limit")
    supplied = json.loads(raw, object_pairs_hook=unique_fields)
    if not isinstance(supplied, dict) or supplied.get("profile") not in PROFILES:
        raise ValueError("only a selective draft plan can run partial checks")
    expected = selector(supplied.get("base"), supplied.get("head"))
    if json.dumps(supplied, sort_keys=True) != json.dumps(expected, sort_keys=True):
        raise ValueError("draft plan differs from the verified Git diff")
    return expected


def run_selected_tests(files, root, native, *, environment=None):
    registry = json.loads((root / ".tugling/pilot-cases.json").read_bytes())
    identities = [case for case in registry["vitest"] if case.partition(" :: ")[0] in files]
    if not files or len(set(files)) != len(files) or {case.partition(" :: ")[0] for case in identities} != set(files):
        raise ValueError("selected test file has no registered native cases")
    strict = set(native["STRICT_VITEST_FILES"])
    for serial in (True, False):
        phase = [path for path in files if (path in strict) == serial]
        if not phase:
            continue
        cases = [case for case in identities if case.partition(" :: ")[0] in phase]
        inventory = {"vitest": cases, "exclusions": [
            entry for entry in registry["exclusions"] if entry["runner"] == "vitest" and entry["id"] in cases
        ]}
        # A fresh phase owns its fixture and report. Never accept an ambient
        # seed or hand partially prepared data to an isolated test process.
        with tempfile.TemporaryDirectory(prefix="keel-draft-checks-") as temp:
            env = dict(os.environ if environment is None else environment)
            for key in ("KEEL_TEST_D1_SEED", "KEEL_TEST_SQLITE_SNAPSHOT_ROOT",
                        "KEEL_TEST_POPULATED_MIGRATION_FIXTURES", "KEEL_TEST_SCOPED_UPGRADES"):
                env.pop(key, None)
            env["KEEL_PDF_SANDBOX_CONFIG"] = str(Path(temp) / "pdf-runtime-unavailable.json")
            if len(phase) > 1:
                env["KEEL_TEST_SQLITE_SNAPSHOT_ROOT"] = temp
            if any(path.endswith("-cost.test.ts") or path in (
                    "scripts/keel-session-check.test.ts", "scripts/portfolio-watch-activity.test.ts")
                   for path in phase):
                subprocess.run(["node", "--import", "tsx", "scripts/prepare-d1-cost-seed.ts", temp],
                               check=True, cwd=root, env=env)
                env["KEEL_TEST_D1_SEED"] = temp
            report = Path(temp) / "draft-cases.json"
            native["prepare_report"](report)
            subprocess.run([
                "node", "node_modules/vitest/vitest.mjs", "run", "--config=vitest.config.ts",
                "--maxWorkers=1" if serial else "--maxWorkers=3", "--isolate",
                "--allowOnly=false", "--passWithNoTests=false", "--reporter=default", "--reporter=json",
                "--reporter=./scripts/pilot-vitest-reporter.ts", f"--outputFile={report}", *phase,
            ], check=True, cwd=root, env=env)
            result = json.loads(native["read_vitest_artifact"](report))
            native["validate_vitest_phase_report"](result, inventory)
    return identities


def checked_merge(plan):
    commit, *parents = subprocess.check_output([
        "git", "--no-replace-objects", "rev-list", "--parents", "-n1", "HEAD",
    ], text=True).split()
    if parents != [plan["base"], plan["head"]]:
        raise ValueError("draft checks require the verified base/head merge checkout")
    subprocess.run(["git", "--no-replace-objects", "diff", "--quiet", "--no-ext-diff", "HEAD", "--"], check=True)
    return commit


def select_merge(selector, base, head, merge):
    plan = selector["plan"](base, head)
    if plan["profile"] == "full":
        return plan
    if (plan["profile"] not in PROFILES or plan["schema_version"] != 1
            or (plan["base"], plan["head"]) != (base, head)):
        raise ValueError("unrecognized draft selection")
    if checked_merge(plan) != merge:
        raise ValueError("draft merge does not match the event SHA")
    # A cumulative topic diff and the tree about to run must both be eligible.
    effective = selector["plan"](base, merge)
    if any(effective.get(key) != plan.get(key) for key in ("profile", "changed_files", "test_files", "layout_files", "changed_count")):
        plan.pop("layout_files", None)
        return {**plan, "profile": "full", "reason": "effective-merge-differs", "test_files": []}
    return plan


def check_workspace(source, projects, files, root, native, *, environment=None, timeout=None):
    """Join all three owners. Keep the latency-sensitive phase off a busy host."""
    def units():
        return run_selected_tests(files, root, native, environment=environment)

    def check(*args):
        subprocess.run(args, cwd=root, check=True, timeout=timeout, env=environment)

    # Keep both complete compiler programs, with bounded V8 background work
    # while the isolated Vitest workers are running on a four-core host.
    node = ("node", "--v8-pool-size=1", "--max-old-space-size=4096", "--max-semi-space-size=48")
    def lint_sources():
        check(*node, "node_modules/eslint/bin/eslint.js", "--max-warnings=0", *source)
        check(*node, "scripts/oxlint.mjs", *source)

    isolated = files and set(files).intersection(native["STRICT_VITEST_FILES"])
    with ThreadPoolExecutor(max_workers=2) as workers:
        lint = workers.submit(lint_sources) if source else None
        tests = workers.submit(units) if files and not isolated else None
        for project in projects:
            check(*node, "node_modules/typescript/bin/tsc", "--noEmit", "-p", project)
        if lint:
            lint.result()
        if tests:
            return tests.result()
    return units() if files else []


def run_feedback(plan, root):
    changed = plan["changed_files"]
    source = [name for name in changed if name.endswith((".ts", ".tsx"))]
    quick = plan["profile"] == "feedback"
    projects = [] if quick else sorted({path.split("/src/")[0] + "/tsconfig.json" for path in source})
    print(f"Partial checks ({plan['profile']}). No merge or deployment receipt. "
          f"Selected files: {', '.join(changed)}", flush=True)
    if quick:
        print("Direct tests only. Run make verify for typecheck, indirect coverage, builds and browser checks.",
              "No direct tests for: " + json.dumps(plan["unmatched"]), sep="\n", flush=True)
    subprocess.run(["node", "scripts/check-public-data.mjs"], cwd=root, check=True)
    if changed:
        subprocess.run(["node_modules/.bin/prettier", "--check", *changed], cwd=root, check=True)
    if not quick and (bool(source) != bool(plan["test_files"]) or (not source and plan["profile"] != "docs")):
        raise ValueError("missing source owner for selected tests")
    native = runpy.run_path(str(root / "scripts/pilot_native.py")) if plan["test_files"] else None
    cases = check_workspace(source, projects, plan["test_files"], root, native)
    print("Keel partial checks " + json.dumps({
        "profile": plan["profile"], "projects": projects, "test_files": plan["test_files"], "cases": len(cases),
        "case_ids_sha256": hashlib.sha256(json.dumps(sorted(cases), separators=(",", ":")).encode()).hexdigest(),
    }, sort_keys=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--plan-stdin", action="store_true")
    mode.add_argument("--layout-plan-stdin", action="store_true")
    mode.add_argument("--route", nargs=3, metavar=("BASE", "HEAD", "MERGE"))
    mode.add_argument("--explain", action="store_true")
    mode.add_argument("--local", action="store_true")
    mode.add_argument("--feedback", action="store_true")
    args = parser.parse_args()
    root = Path.cwd()
    selector = runpy.run_path(str(Path(__file__).with_name("ci-draft-plan.py")))
    if args.feedback or args.local:
        controls = runpy.run_path(str(root / "scripts/test-effectiveness.py"))
        os.environ["KEEL_TEST_CHANGES"] = controls["plan"](os.environ.get("BASE", "origin/main"))[0]
    if args.feedback:
        run_feedback(selector["feedback_plan"](os.environ.get("BASE", "origin/main")), root)
        return
    if args.local or args.explain:
        base = os.environ.get("BASE", "origin/main")
        plan = selector["local_plan"](base)
        profile = plan["profile"]
        impact = runpy.run_path(str(root / "scripts/ci-impact.py"))
        distributed = impact["DISTRIBUTED"]
        current_only = profile in distributed and "upgrades" not in distributed[profile] and not (
            impact["needs_historical_upgrade"](profile, plan["changed_files"]))
        browser_specs = None
        if profile in ("api-only", "backend-only"):
            registry = impact["registered"](plan["merge_base"])
            browser_specs = impact["backend_browser_specs"](profile, registry)
        if args.explain:
            browsers = "all" if profile in ("full", "web", *distributed) else "none"
            stateful = browsers == "all"
            omitted = distributed.get(profile, set() if profile == "full" else {"pdf", "deadlines", "upgrades"})
            if profile in ("browser-tests", "catalogue", "feature"):
                registry = impact["registered"](plan["merge_base"])
                browser_specs = impact["scope_specs"](dict(profile=profile, changes=plan["changed_files"]))
            if browser_specs is not None:
                selection = impact["browser_selection"](browser_specs, registry)
                browsers = dict(lanes=list(selection), cases=len(impact["selected_cases"](selection, registry)))
                stateful = any(lane.startswith("stateful-") for lane in selection)
            seed = ("none" if not stateful else "cli" if profile == "full" or not impact["seed_reference"]()
                    else "verified-reference")
            print(json.dumps(dict(base=base, profile=profile, reason=plan.get("reason", "reviewed-dependencies"),
                                  live_pdf="pdf" not in omitted, live_watchdog="deadlines" not in omitted,
                                  compiler_fixtures=profile == "full" or
                                  "scripts/lint-typecheck.test.ts" in plan["changed_files"],
                                  migration_seed=seed,
                                  populated_upgrades="upgrades" not in omitted,
                                  historical_0089="upgrades" not in omitted and not current_only,
                                  browser_checks=browsers), indent=2))
            return
        if plan["profile"] == "full":
            print(f"Running make verify ({plan['reason']}).", flush=True)
            # BASE belongs only to selection. Do not propagate recursive Make
            # overrides into the unfiltered native suite.
            env = {k: v for k, v in os.environ.items() if k not in ("BASE", "MAKEFLAGS", "MFLAGS", "MAKEOVERRIDES")}
            os.execvpe("make", ["make", "verify"], env)
        for key in ("BASE", "MAKEFLAGS", "MFLAGS", "MAKEOVERRIDES"):
            os.environ.pop(key, None)
        if profile in distributed:
            print(f"Local {profile} verification. No release receipt.", flush=True)
            native = runpy.run_path(str(root / "scripts/pilot_native.py"))
            native["load_module"]("tugling-pilot").require_unfiltered_environment()
            unit_mode = ("local-api" if "upgrades" in distributed[profile] else
                         "local-current" if current_only else "local-application")
            with ThreadPoolExecutor(max_workers=1) as pool:
                source = pool.submit(subprocess.run, ["make", "local-source"], check=True)
                subprocess.run([sys.executable, "-I", "scripts/test_agent_context.py"], check=True)
                subprocess.run(["make", "pdf-sandbox-refresh-test", "ci-storage-test"], check=True)
                native["prepare_artifacts"]()
                with native["native_lease"]("vitest"):
                    native["run_vitest"](unit_mode,
                                         json.loads(native["INVENTORY"].read_bytes()))
                source.result()
            proof = profile.removesuffix("-only")
            if proof in ("documents", "watchdog"):
                if proof == "documents":
                    subprocess.run(["make", "pdf-sandbox-check"], check=True)
                    subprocess.run(["make", "provider-document-runtime-verify"], check=True)
                subprocess.run(["node", "--import", "tsx", "scripts/pdf-sandbox-verify.ts",
                                "--local-" + proof], check=True)
            impact["scoped_seed"]()
            if browser_specs is None:
                subprocess.run([sys.executable, "-I", "scripts/pilot_native.py", "playwright-prepared"], check=True)
            else:
                impact["run_selected_browsers"](browser_specs, registry, canonical=False)
        elif plan["profile"] in ("browser-tests", "catalogue", "feature", "web"):
            print("Local functional browser checks. Canonical screenshot comparisons require Linux CI.", flush=True)
            impact["execute"](dict(profile=plan["profile"], tests=plan["test_files"], changes=plan["changed_files"],
                                   revision=plan["merge_base"]), canonical=False)
        else:
            run_feedback(plan, root)
        if selector["local_plan"](base) != plan:
            raise ValueError("local inputs changed during verification")
        return
    if args.route:
        plan = select_merge(selector, *args.route)
        print(json.dumps(plan, sort_keys=True, separators=(",", ":")))
        return
    revision = os.environ["GITHUB_SHA"]
    plan = checked_plan(sys.stdin.buffer, lambda base, head: select_merge(selector, base, head, revision))
    if args.layout_plan_stdin:
        if plan["profile"] != "layout":
            raise ValueError("layout verification requires a reviewed stylesheet change")
        subprocess.run([sys.executable, "-I", "scripts/tugling-pilot.py", "layout-draft"], cwd=root, check=True)
        if checked_merge(plan) != revision:
            raise ValueError("draft checkout changed during layout verification")
        return
    if plan["profile"] == "layout":
        raise ValueError("layout changes require the native draft workflow")
    print(f"Selected draft merge {revision} (base {plan['base']}, head {plan['head']})", flush=True)
    run_feedback(plan, root)
    if checked_merge(plan) != revision:
        raise ValueError("draft checkout changed during verification")


if __name__ == "__main__":
    main()

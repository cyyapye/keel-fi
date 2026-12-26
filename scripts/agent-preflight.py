"""Local prerequisite diagnostics only. Never run a verification suite or issue evidence."""
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
from typing import NamedTuple

ROOT = Path(__file__).resolve().parents[1]
TASKS = ("docs", "mechanical", "migration", "ui", "full", "changed")
USAGE = "Choose TASK=" + "|".join(TASKS) + " explicitly. For material UI always use TASK=ui."


def check(command, failure, *, env=None):
    try:
        result = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True,
                                env=env, timeout=15, check=True)
    except (OSError, subprocess.SubprocessError):
        raise ValueError(failure) from None
    return result.stdout


class Scope(NamedTuple):
    name: str
    browser: str = ""
    server: bool = False
    database: bool = False
    pdf: str = ""


def changed_scope():
    # The planner owns all file classification. Never guess materiality from a path.
    failure = "Cannot establish changed-file scope. Inspect make verify-plan. " + USAGE
    raw = check(["make", "--no-print-directory", "verify-plan"], failure)
    try:
        draft = runpy.run_path(str(ROOT / "scripts/ci-draft-checks.py"))
        plan = json.loads(raw, object_pairs_hook=draft["unique_fields"])
    except ValueError:
        raise ValueError(failure) from None
    if not isinstance(plan, dict) or not isinstance(plan.get("profile"), str) or not plan["profile"]:
        raise ValueError(failure)
    if plan["profile"] == "full":
        if plan.get("reason") == "empty-diff":
            raise ValueError("No diff to plan. " + USAGE)
        raise ValueError("make verify-plan requires full verification. Choose TASK=full or TASK=ui.")
    impact = runpy.run_path(str(ROOT / "scripts/ci-impact.py"))
    if plan["profile"] not in (*draft["PROFILES"], *impact["SCOPES"], *impact["DISTRIBUTED"]):
        raise ValueError(failure)
    pdf, probe, browsers = (plan.get(key) for key in ("live_pdf", "live_watchdog", "browser_checks"))
    seed = plan.get("migration_seed")
    if type(pdf) is not bool or type(probe) is not bool or seed not in ("none", "cli", "verified-reference"):
        raise ValueError(failure)
    if plan["profile"] == "docs":
        if pdf or probe or browsers != "none" or seed != "none":
            raise ValueError(failure)
        return Scope("docs")
    mode, server = "", False
    if browsers == "all":
        mode, server = "browser", True
    elif isinstance(browsers, dict):
        lanes = browsers.get("lanes")
        owners = json.loads((ROOT / "scripts/browser-test-files.json").read_bytes())
        if not (isinstance(lanes, list) and lanes and all(isinstance(x, str) and x in owners for x in lanes)
                and len(set(lanes)) == len(lanes) and type(browsers.get("cases")) is int and browsers["cases"] > 0):
            raise ValueError(failure)
        # Reject inconsistent prerequisites instead of guessing which field won.
        if bool(set(lanes) - impact["MOCK_LANES"] - {"sessions"}) != (seed != "none"):
            raise ValueError(failure)
        setup = runpy.run_path(str(ROOT / "scripts/ci-disposable-linux.py"))
        mode = "shell" if setup["browser_shell_only"]("local", {"local": lanes}) else "browser"
        server = set(lanes) != {"sessions"}
    elif browsers != "none":
        raise ValueError(failure)
    if (not mode and seed != "none") or (browsers == "all" and seed == "none"):
        raise ValueError(failure)
    return Scope("changed", mode, server, seed != "none", "documents" if pdf else "probe" if probe else "")


def unfiltered(task, from_make):
    if from_make:
        # GNU make also exports each command-line assignment individually.
        # Check those first so the native guard names the actual filter.
        # Preserve any flags beyond our own exact TASK and optional plan base.
        flags = os.environ.pop("MAKEFLAGS", "")
        overrides = os.environ.pop("MAKEOVERRIDES", "")
        allowed = {f"TASK={task}"}
        if task == "changed" and "BASE" in os.environ:
            allowed.add("BASE=" + os.environ["BASE"])
        words = flags.strip().removeprefix("-- ").split()
        if flags and (not words or not set(words) <= allowed):
            os.environ["MAKEFLAGS"] = flags
        if overrides and overrides != "${-*-command-variables-*-}":
            os.environ["MAKEOVERRIDES"] = overrides
    runpy.run_path(str(ROOT / "scripts/tugling-pilot.py"))["require_unfiltered_environment"]()


def ui_source():
    # Force the existing validator's check-only path. Creating its sibling is
    # outside this worktree and belongs to the material UI setup command.
    path = os.environ.get("TUGLING_PILOT_SOURCE", str(ROOT.parent / "tugling-candidate"))
    if not path or not Path(path).is_dir():
        raise ValueError("Missing pinned Tugling checkout. Check TUGLING_PILOT_SOURCE or run "
                         "make ui-evidence-source separately to prepare the default sibling.")
    check(["make", "ui-evidence-source"],
          "Tugling validation failed. Check the pin and clean checkout with make ui-evidence-source. "
          "Preserve any local edits.", env={**os.environ, "TUGLING_PILOT_SOURCE": path})
    print("Tugling release and project contract validated.", flush=True)


def installed_tool(tool, modules=Path("node_modules")):
    # Local pnpm writes executable shell launchers. They can survive deletion
    # of their JS targets. Hosted installations may use direct symlinks.
    launcher = modules / ".bin" / tool
    if not launcher.is_file() or not os.access(launcher, os.X_OK):
        return False
    package = {"tsc": "typescript", "tsgolint": "oxlint-tsgolint", "playwright": "@playwright/test"}.get(tool, tool)
    directory = modules / package
    try:
        manifest = json.loads((directory / "package.json").read_bytes())
        if not isinstance(manifest, dict) or manifest.get("name") != package:
            return False
        entry = manifest.get("bin")
        if isinstance(entry, dict):
            entry = entry.get(tool)
        if not isinstance(entry, str) or not entry:
            return False
        target = (directory / entry).resolve(strict=True)
        return (target.is_relative_to(directory.resolve()) and target.is_file()
                and os.access(target, os.R_OK)
                and (not launcher.is_symlink() or launcher.samefile(target)))
    except (OSError, ValueError, RuntimeError):
        return False


def dependencies(scope):
    tools = ["prettier"]
    if scope.name != "docs":
        tools += ["vitest", "tsx"]
    if scope.name in ("full", "ui", "changed"):
        tools += ["tsc", "eslint", "oxlint", "tsgolint"]
    if scope.name == "migration" or scope.database:
        tools += ["wrangler"]
    if scope.browser:
        tools.append("playwright")
    if scope.server:
        tools.append("vite")
    for tool in tools:
        if not installed_tool(tool):
            raise ValueError(f"Missing or invalid {tool} launcher or package target. "
                             "Review make bootstrap-workspace-ci for dependency setup.")
    # Browser servers invoke these workspace entry points directly.
    for needed, entry in ((scope.server, "apps/web/node_modules/vite/bin/vite.js"),
                          (scope.database, "apps/api/node_modules/wrangler/bin/wrangler.js")):
        if needed and not (Path(entry).is_file() and os.access(entry, os.R_OK)):
            raise ValueError(f"Missing browser server entry {entry}. Review workspace dependencies.")
    installed = Path("node_modules/.pnpm/lock.yaml")
    if not installed.is_file() or installed.read_bytes() != Path("pnpm-lock.yaml").read_bytes():
        raise ValueError("Missing or stale installed lockfile. Review make bootstrap-workspace-ci for dependency setup.")
    # Use the existing pin and engine checks offline. Never invoke pnpm run
    # or exec here: their default dependency synchronization may install.
    cache = ROOT / ".npm-cache"
    if cache.is_symlink() or not cache.is_dir():
        raise ValueError("Missing or unsafe worktree npm cache. Review pinned pnpm setup.")
    check(["node", "scripts/check-toolchain.mjs"],
          "Toolchain unavailable. Check Node, npm and cached pinned pnpm with scripts/check-toolchain.mjs.",
          env={"PATH": os.environ.get("PATH", os.defpath), "HOME": str(Path.home()),
               "npm_config_cache": str(cache), "npm_config_offline": "true", "npm_config_logs_max": "0",
               "npm_config_userconfig": os.devnull, "npm_config_ignore_scripts": "true"})
    print("Node, npm, pinned pnpm, installed lockfile and selected executables checked.", flush=True)


def main(args):
    from_make = args == ["--from-make"]
    task = os.environ.get("TASK") if from_make else args[0] if len(args) == 1 else None
    if task not in TASKS:
        raise ValueError(USAGE)
    if Path.cwd() != ROOT:
        raise ValueError("Run from the Keel worktree root.")
    unfiltered(task, from_make)
    if task == "changed":
        scope = changed_scope()
    elif task in ("full", "ui"):
        scope = Scope(task, "browser", True, True, "documents")
    else:
        scope = Scope(task)
    if task == "ui":
        ui_source()
    dependencies(scope)
    if scope.browser or scope.pdf:
        command = ["node", "--import", "tsx", "scripts/agent-preflight-runtime.ts"]
        command.extend(filter(None, [scope.browser, scope.pdf]))
        if subprocess.run(command, stdin=subprocess.DEVNULL).returncode:
            raise ValueError("Runtime prerequisites incomplete. No maintenance attempted.")
    print(f"Local prerequisites checked ({scope.name}). No verification or handoff evidence.")
    if task == "migration":
        print("Populated OLD-schema proof, empty replay and full verification remain separate.")
    if task == "changed":
        print("For material work also use TASK=ui. Changed-file scope cannot establish UI readiness.")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except ValueError as exc:
        sys.exit(f"Blocked: {exc}")
    except OSError:
        sys.exit("Blocked: local inputs or prerequisite tools inaccessible.")

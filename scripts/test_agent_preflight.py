"""Run with python3 -I scripts/test_agent_preflight.py. No live runtimes."""
import contextlib
import io
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import patch

preflight = runpy.run_path(str(Path(__file__).with_name("agent-preflight.py")))
main = preflight["main"]


class LocalPreflight(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {}, clear=True))
        self.enterContext(contextlib.redirect_stdout(io.StringIO()))
        self.run_child = self.enterContext(patch("subprocess.run"))
        self.run_child.return_value = subprocess.CompletedProcess([], 0, stdout=b"")

    def commands(self):
        return [item.args[0] for item in self.run_child.call_args_list]

    def test_a_launcher_without_its_package_entry_cannot_pass(self):
        installed = preflight["installed_tool"]
        with tempfile.TemporaryDirectory() as root:
            modules = Path(root)
            launcher = modules / ".bin" / "tsc"
            launcher.parent.mkdir()
            launcher.write_text("#!/bin/sh\nexit 0\n")
            launcher.chmod(0o755)
            self.assertFalse(installed("tsc", modules))
            package = modules / "typescript"
            package.mkdir()
            (package / "package.json").write_text(json.dumps({
                "name": "typescript", "bin": {"tsc": "./compiler"},
            }))
            self.assertFalse(installed("tsc", modules))
            target = package / "compiler"
            target.write_text("#!/usr/bin/env node\n")
            target.chmod(0o755)
            self.assertTrue(installed("tsc", modules))
            launcher.unlink()
            launcher.symlink_to(target)
            self.assertTrue(installed("tsc", modules))
            target.unlink()
            self.assertFalse(installed("tsc", modules))
        self.run_child.assert_not_called()

    def test_early_tasks_do_not_bootstrap_or_launch_runtimes(self):
        for task in ["docs", "mechanical", "migration"]:
            with self.subTest(task=task):
                self.run_child.reset_mock()
                main([task])
                self.assertEqual(self.commands(), [["node", "scripts/check-toolchain.mjs"]])
                self.assertEqual(self.run_child.call_args.kwargs["env"]["npm_config_offline"], "true")

    def test_missing_or_ambiguous_intent_does_no_setup(self):
        for args in ([], ["unknown"], ["docs", "ui"]):
            with self.assertRaisesRegex(ValueError, "Choose TASK"):
                main(args)
        self.run_child.assert_not_called()

    def test_filters_are_not_consumed_by_make_wrapper(self):
        for key in ("TEST_ARGS", "E2E_ARGS", "KEEL_BROWSER_LANE", "PW_TEST_GREP", "NODE_OPTIONS", "PNPM"):
            with self.subTest(key=key), patch.dict(os.environ, {
                "TASK": "full", "MAKEFLAGS": "TASK=full", key: "synthetic-filter",
            }):
                with self.assertRaisesRegex(ValueError, key):
                    main(["--from-make"])
                self.assertEqual(os.environ[key], "synthetic-filter")
        with patch.dict(os.environ, {"TASK": "ui", "MAKEFLAGS": "s -- TASK=ui"}):
            with self.assertRaisesRegex(ValueError, "MAKEFLAGS"):
                main(["--from-make"])
        self.run_child.assert_not_called()

    def test_pin_is_checked_before_browser_and_failed_validation_stops_here(self):
        with tempfile.TemporaryDirectory() as root:
            os.environ["TUGLING_PILOT_SOURCE"] = str(Path(root) / "absent")
            with self.assertRaisesRegex(ValueError, "Missing pinned"):
                main(["ui"])
            self.run_child.assert_not_called()
            os.environ["TUGLING_PILOT_SOURCE"] = root
            self.run_child.side_effect = subprocess.CalledProcessError(1, "make")
            with self.assertRaisesRegex(ValueError, "Tugling validation"):
                main(["ui"])
            self.assertEqual(self.commands(), [["make", "ui-evidence-source"]])
            self.assertEqual(self.run_child.call_args.kwargs["env"]["TUGLING_PILOT_SOURCE"], root)

    def test_full_never_narrows_to_a_plan_or_treats_runtime_failure_as_ready(self):
        def run(command, **kwargs):
            return subprocess.CompletedProcess(command, int("documents" in command), stdout=b"")
        self.run_child.side_effect = run
        with self.assertRaisesRegex(ValueError, "Runtime prerequisites incomplete"):
            main(["full"])
        self.assertEqual(self.commands()[-1][-2:], ["browser", "documents"])
        self.assertNotIn("make", [cmd[0] for cmd in self.commands()])

    def test_changed_requires_a_usable_plan_without_fallback(self):
        for plan in ({"profile": "full", "reason": "empty-diff"},
                     {"profile": "full", "reason": "unverified-worktree"},
                     {"profile": "docs", "live_pdf": True, "live_watchdog": False, "browser_checks": "none"},
                     {"profile": "tests", "live_pdf": 0, "live_watchdog": False, "browser_checks": "none"},
                     {"profile": "tests", "live_pdf": False, "live_watchdog": False, "browser_checks": {}},
                     {"profile": "browser-tests", "live_pdf": False, "live_watchdog": False,
                      "browser_checks": {"lanes": ["stateful-a"], "cases": 2}},
                     {"profile": "unknown", "live_pdf": False, "live_watchdog": False, "browser_checks": "none"},
                     {}):
            with self.subTest(plan=plan):
                self.run_child.reset_mock()
                self.run_child.return_value.stdout = json.dumps({"migration_seed": "none", **plan}).encode()
                with self.assertRaises(ValueError):
                    main(["changed"])
                self.assertEqual([cmd[-1] for cmd in self.commands()], ["verify-plan"])

    def test_duplicate_fields_cannot_hide_a_full_plan(self):
        self.run_child.return_value.stdout = (
            b'{"profile":"full","profile":"docs","live_pdf":false,"live_watchdog":false,'
            b'"migration_seed":"none","browser_checks":"none"}'
        )
        with self.assertRaises(ValueError):
            main(["changed"])

    def test_plan_decides_browser_document_and_watchdog_prerequisites(self):
        for profile, browsers, pdf, watchdog, expected in (
            ("docs", "none", False, False, []),
            ("web", "all", False, False, ["browser"]),
            ("feature", {"lanes": ["mocked"], "cases": 2}, False, False, ["shell"]),
            ("catalogue", {"lanes": ["catalogue"], "cases": 2}, False, False, ["shell"]),
            ("browser-tests", {"lanes": ["sessions"], "cases": 2}, False, False, ["browser"]),
            ("browser-tests", {"lanes": ["stateful-a"], "cases": 2}, False, False, ["shell"]),
            ("watchdog", "all", False, True, ["browser", "probe"]),
            ("documents", "all", True, False, ["browser", "documents"]),
        ):
            with self.subTest(profile=profile):
                self.run_child.reset_mock()
                self.run_child.return_value.stdout = json.dumps(dict(
                    profile=profile, browser_checks=browsers, live_pdf=pdf, live_watchdog=watchdog,
                    migration_seed="cli" if browsers == "all" else (
                        "verified-reference" if isinstance(browsers, dict) and "stateful-a" in browsers["lanes"]
                        else "none"),
                )).encode()
                main(["changed"])
                self.assertEqual([cmd[4:] for cmd in self.commands() if "--import" in cmd],
                                 [expected] if expected else [])

    def test_only_stateful_browser_servers_require_the_api_workspace(self):
        self.run_child.return_value.stdout = json.dumps(dict(
            profile="catalogue", browser_checks=dict(lanes=["catalogue"], cases=2),
            live_pdf=False, live_watchdog=False, migration_seed="none",
        )).encode()
        real_file = Path.is_file
        for workspace in ("api", "web"):
            def present(path):
                return not str(path).startswith(f"apps/{workspace}/node_modules/") and real_file(path)
            with patch.object(Path, "is_file", present):
                with self.assertRaisesRegex(ValueError, "browser server entry"):
                    main(["full"])
                if workspace == "api":
                    main(["changed"])
                else:
                    with self.assertRaisesRegex(ValueError, "browser server entry"):
                        main(["changed"])


if __name__ == "__main__":
    unittest.main()

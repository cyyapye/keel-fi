"""Synthetic native-runner and pre-execution source boundary holdouts."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import errno
import importlib.util
import io
import json
import os
from pathlib import Path
import shlex
import select
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(filename))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


pilot = load("pilot", "tugling-pilot.py")
native = load("native", "pilot_native.py")
ui_source = load("ui_source", "ui-evidence.py")
ui_native = load("ui_native", "ui-native.py")


class SourceBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(dir=pilot.ROOT / ".tugling/local")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.helper = self.root / pilot.HELPER
        self.helper.parent.mkdir(parents=True)
        self.helper.write_text("import json\nprint(json.dumps({'isolated': True}))\n")
        (self.root / ".gitignore").write_text("ignored/\njson.py\n__pycache__/\n")
        self.git("init", "-q")
        self.git("add", ".")
        self.git("-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "-qm", "synthetic source")
        self.revision = self.git("rev-parse", "HEAD").decode().strip()

    def git(self, *args):
        return pilot.git(self.root, *args)

    def test_ui_checkout_pins_committed_helpers_without_replacing_local_work(self):
        design = self.root / ui_source.DESIGN
        design.parent.mkdir(parents=True)
        design.write_text("# reviewed")
        self.git("add", ".")
        self.git("-c", "user.name=Synthetic", "-c", "user.email=synthetic@example.invalid", "commit", "-qm", "reviewed")
        pin = self.git("rev-parse", "HEAD").decode().strip()
        design.write_text("# local edits")
        with tempfile.TemporaryDirectory() as parent:
            dest = Path(parent).resolve() / "candidate"
            ui_source.prepare(self.root, dest, pin)
            self.assertEqual((dest / ui_source.DESIGN).read_text(), "# reviewed")
            self.assertEqual(design.read_text(), "# local edits")
            with self.assertRaisesRegex(ValueError, "reviewed revision"):
                ui_source.prepare(self.root, dest, self.revision)
            (dest / ui_source.DESIGN).write_text("# preserve")
            with self.assertRaisesRegex(ValueError, "clean"):
                ui_source.prepare(self.root, dest, pin)
            self.assertEqual((dest / ui_source.DESIGN).read_text(), "# preserve")

    def test_rejects_nested_inherited_identity_before_execution(self):
        nested = self.root / "ignored"
        (nested / pilot.HELPER).parent.mkdir(parents=True)
        (nested / pilot.HELPER).write_text("raise RuntimeError('must not execute')")
        with self.assertRaisesRegex(ValueError, "actual Git root"):
            pilot.validate_source(nested, self.revision)

    def test_rejects_dirty_source_and_index_hiding_flags(self):
        self.helper.write_text("raise RuntimeError('must not execute')")
        with self.assertRaisesRegex(ValueError, "clean"):
            pilot.validate_source(self.root, self.revision)
        for flag in ("assume-unchanged", "skip-worktree"):
            self.git("update-index", "--" + flag, pilot.HELPER)
            with self.assertRaisesRegex(ValueError, "index"):
                pilot.validate_source(self.root, self.revision)
            self.git("update-index", "--no-" + flag, pilot.HELPER)

    def test_rejects_symlink_and_wrong_revision(self):
        with self.assertRaisesRegex(ValueError, "reviewed revision"):
            pilot.validate_source(self.root, "0" * 40)
        self.helper.unlink()
        self.helper.symlink_to(self.root / ".gitignore")
        with self.assertRaises(ValueError):
            pilot.validate_source(self.root, self.revision)

    def test_ignores_ambient_git_routing_and_replacement_objects(self):
        with patch.dict(os.environ, {"GIT_DIR": "/missing", "GIT_WORK_TREE": "/missing", "GIT_INDEX_FILE": "/missing"}):
            self.assertEqual(pilot.validate_source(self.root, self.revision), self.helper)
        original = self.git("rev-parse", f"HEAD:{pilot.HELPER}").decode().strip()
        alternate = self.root / "ignored" / "alternate"
        alternate.parent.mkdir()
        alternate.write_text("raise RuntimeError('substituted blob')")
        replacement = self.git("hash-object", "-w", str(alternate)).decode().strip()
        self.git("replace", original, replacement)
        self.helper.write_bytes(alternate.read_bytes())
        with self.assertRaises(ValueError):
            pilot.validate_source(self.root, self.revision)

    def test_isolates_adjacent_python_imports(self):
        marker = self.root / "ignored" / "executed"
        marker.parent.mkdir()
        (self.helper.parent / "json.py").write_text(f"from pathlib import Path\nPath({str(marker)!r}).touch()\nraise RuntimeError('shadow import')\n")
        helper = pilot.validate_source(self.root, self.revision)
        command = pilot.helper_command(helper, self.root, "validate")
        result = subprocess.run(command, env=pilot.git_environment(), text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {"isolated": True})
        self.assertFalse(marker.exists())


class NativeAccountingTests(unittest.TestCase):
    def test_ui_evidence_survives_a_nonblocking_child_pipe(self):
        payload = "verified case\n" * 32_768
        read_fd, write_fd = os.pipe()
        with os.fdopen(read_fd) as reader, ThreadPoolExecutor(max_workers=1) as pool:
            received = pool.submit(reader.read)
            with os.fdopen(write_fd, "w") as writer, patch("sys.stdout", writer):
                def verify(*args, **kwargs):
                    os.set_blocking(write_fd, False)

                with (patch.dict(os.environ, {}, clear=True),
                      patch.object(ui_native.subprocess, "run", side_effect=verify),
                      patch.object(ui_native, "account", side_effect=lambda *_: print(payload, end=""))):
                    ui_native.main()
            self.assertTrue(received.result().endswith(payload))

    def test_ui_handoff_requires_every_native_stage_and_expected_renderer(self):
        file = "scripts/shared-ui-usage.test.ts"
        inventory = {"vitest": [file + " :: usage"],
                     "playwright": ["e2e/a.ts :: desktop :: view"], "exclusions": []}
        unit = {"success": True, "testResults": [{"name": str(native.ROOT / file),
                "assertionResults": [{"ancestorTitles": [], "title": "usage", "status": "passed"}]}]}
        lanes = [{"id": lane, "config": {"metadata": {"screenshotMode": "functional"}}}
                 for lane in native.BROWSER_LANES]
        browser = {"kind": "keel-browser-lanes", "lanes": lanes, "errors": [],
                   "suites": [{"specs": [{"title": "view", "file": "a.ts", "tests": [
                       {"projectName": "desktop", "expectedStatus": "passed", "status": "expected",
                        "results": [{"status": "passed"}]}]}]}]}
        with tempfile.TemporaryDirectory() as tmp, patch("sys.stdout", new_callable=io.StringIO):
            root = Path(tmp).resolve()
            with patch.dict(os.environ, KEEL_UI_REPORTS=str(root)):
                native.export_ui_report("vitest", unit)
                native.export_ui_report("playwright", browser)
                with self.assertRaises(FileExistsError):
                    native.export_ui_report("vitest", unit)
                with self.assertRaises(ValueError):
                    native.export_ui_report("vitest-main", unit)
            with self.assertRaises(FileNotFoundError):
                ui_native.account(root, inventory, "functional")
            (root / "lint").write_text("passed\n")
            ui_native.account(root, inventory, "functional")
            with self.assertRaisesRegex(ValueError, "renderer"):
                ui_native.account(root, inventory, "canonical")
            for partial in (lanes[:-1], [*lanes[:-1], lanes[0]]):
                (root / "playwright.json").write_text(json.dumps(dict(browser, lanes=partial)))
                with self.assertRaisesRegex(ValueError, "browser lane"):
                    ui_native.account(root, inventory, "functional")
            mixed = [*lanes[:-1], dict(lanes[-1], config={"metadata": {"screenshotMode": "canonical"}})]
            (root / "playwright.json").write_text(json.dumps(dict(browser, lanes=mixed)))
            with self.assertRaisesRegex(ValueError, "renderer"):
                ui_native.account(root, inventory, "functional")
            (root / "playwright.json").write_text(json.dumps(browser))
            for data, runner, key in ((unit, "vitest", "testResults"), (browser, "playwright", "suites")):
                report = root / (runner + ".json")
                report.write_text(json.dumps({**data, key: []}))
                with self.assertRaisesRegex(ValueError, "missing"):
                    ui_native.account(root, inventory, "functional")
                report.write_text(json.dumps(data))
            (root / "playwright.json").write_text(json.dumps({**browser, "errors": ["teardown failed"]}))
            with self.assertRaisesRegex(ValueError, "runner reported errors"):
                ui_native.account(root, inventory, "functional")

    def test_partial_diagnostics_preserve_scope_and_reject_incomplete_or_failed_work(self):
        for mode in ("layout-draft", "unit-diagnostic"):
            with self.subTest(mode=mode):
                mapping = json.loads((pilot.ROOT / ".tugling/pilot-verification.json").read_text())
                original = json.loads(json.dumps(mapping))
                names = [flow["id"] for flow in mapping["flows"]]
                selected = names if mode == "layout-draft" else ["gate-and-artifact-integrity", "native-unit-and-cost"]
                contract = Mock()
                contract.clean_revision.return_value = "1" * 40
                contract.execution_context.return_value = {"github": {"GITHUB_RUN_ID": "321", "GITHUB_RUN_ATTEMPT": "1"}}
                contract.required_flow_ids.return_value = names
                contract.validate_project.return_value = {"verification": mapping, "verification_budget_seconds": 900}
                rows = [{"id": name, "exit_code": 0, "failure": None, "forced_cleanup": False, "duration_seconds": 0} for name in selected]
                contract.execute_flow_plan.return_value = rows
                contract.performance_summary.return_value = {"within_budget": True}
                with patch("sys.stdout", new_callable=io.StringIO) as output:
                    pilot.run_partial_native(contract, Path("/candidate"), mode)
                self.assertIn('"required_receipt": false', output.getvalue())
                contract.execute_flow_plan.assert_called_once_with(pilot.ROOT, mapping, selected, active_budget=900)
                contract.validate_execution_timing.assert_called_once()
                if mode == "layout-draft":
                    pdf = next(flow for flow in original["flows"] if flow["id"] == "pdf-isolation")
                    pdf["argv"] = ["node", "--import", "tsx", "scripts/pdf-sandbox-verify.ts", "--layout-draft"]
                    self.assertEqual(mapping, original)
                    with self.assertRaisesRegex(ValueError, "review the layout draft command"):
                        pilot.run_partial_native(contract, Path("/candidate"), mode)
                    pdf = next(flow for flow in mapping["flows"] if flow["id"] == "pdf-isolation")
                    pdf["argv"] = ["make", "pdf-sandbox-verify"]
                else:
                    self.assertEqual(mapping, original)
                    main = next(flow for flow in mapping["flows"] if flow["id"] == "native-unit-and-cost")
                    with patch.dict(main, {"depends_on": ["source-quality"]}):
                        with self.assertRaisesRegex(ValueError, "review the isolated unit commands"):
                            pilot.run_partial_native(contract, Path("/candidate"), mode)
                    for budget in (600, 901, 1500):
                        with self.subTest(budget=budget), patch.dict(contract.validate_project.return_value, {"verification_budget_seconds": budget}):
                            with self.assertRaisesRegex(ValueError, "900-second budget"):
                                pilot.run_partial_native(contract, Path("/candidate"), mode)
                for field, bad_value in (("failure", "timeout"), ("exit_code", 1), ("forced_cleanup", True)):
                    if mode == "layout-draft":
                        pdf["argv"] = ["make", "pdf-sandbox-verify"]
                    with self.subTest(field=field), patch.dict(rows[0], {field: bad_value}), patch("sys.stdout", new_callable=io.StringIO):
                        with self.assertRaisesRegex(ValueError, "verification failed"):
                            pilot.run_partial_native(contract, Path("/candidate"), mode)
                for bad_rows in (rows[:-1], [rows[0]] * len(rows)):
                    if mode == "layout-draft":
                        pdf["argv"] = ["make", "pdf-sandbox-verify"]
                    contract.execute_flow_plan.return_value = bad_rows
                    with patch("sys.stdout", new_callable=io.StringIO), self.assertRaisesRegex(ValueError, "verification failed"):
                        pilot.run_partial_native(contract, Path("/candidate"), mode)
                contract.execute_flow_plan.return_value = rows
                if mode == "layout-draft":
                    pdf["argv"] = ["make", "pdf-sandbox-verify"]
                preflight = next(row for row in rows if row["id"] == "gate-and-artifact-integrity")
                with patch.dict(preflight, {"duration_seconds": 121}), patch("sys.stdout", new_callable=io.StringIO):
                    with self.assertRaisesRegex(ValueError, "verification failed"):
                        pilot.run_partial_native(contract, Path("/candidate"), mode)
                for late, changed in ((True, False), (False, True)):
                    if mode == "layout-draft":
                        pdf["argv"] = ["make", "pdf-sandbox-verify"]
                    contract.performance_summary.return_value = {"within_budget": not late}
                    contract.clean_revision.side_effect = ["1" * 40, ("2" if changed else "1") * 40]
                    with patch("sys.stdout", new_callable=io.StringIO), self.assertRaisesRegex(ValueError, "verification failed"):
                        pilot.run_partial_native(contract, Path("/candidate"), mode)

    def test_rejects_selection_and_reporter_environment_overrides(self):
        for name in ("TEST_ARGS", "E2E_ARGS", "MAKE", "MAKE_COMMAND", "GNUMAKEFLAGS", "MAKEFLAGS", "PNPM", "NODE_OPTIONS", "VITEST_MAX_THREADS", "PW_TEST_GREP", "PLAYWRIGHT_JSON_OUTPUT_FILE", "KEEL_BROWSER_LANE", "KEEL_BROWSER_MOCK_PROJECTS", "KEEL_DISTRIBUTION_PEER", "KEEL_TEST_SCOPED_UPGRADES"):
            with self.subTest(name=name), patch.dict(os.environ, {name: "narrowed"}):
                with self.assertRaisesRegex(ValueError, name):
                    pilot.require_unfiltered_environment()

    def test_native_suite_leases_allow_independent_suites_but_reject_same_suite(self):
        with tempfile.TemporaryDirectory() as temporary, patch.object(native, "ARTIFACTS", Path(temporary)):
            self.assertEqual(native.native_lease_name("browser-fixture"), "playwright")
            self.assertEqual(native.native_lease_name("migration-seed"), "playwright")
            self.assertEqual(native.native_lease_name("local-verify"), "playwright")
            self.assertEqual(native.native_lease_name("playwright-prepared"), "playwright")
            self.assertEqual(native.native_lease_name("preflight"), "vitest")
            self.assertEqual(native.native_lease_name("vitest-main"), "vitest")
            with native.native_lease("vitest"), native.native_lease("playwright"):
                with self.assertRaises(BlockingIOError):
                    with native.native_lease("vitest"):
                        self.fail("a second writer acquired the same suite report")
                with self.assertRaises(BlockingIOError):
                    with native.native_lease(native.native_lease_name("browser-fixture")):
                        self.fail("browser fixture preparation overlapped Playwright")
                contender = subprocess.run([
                    sys.executable, "-I", "-c",
                    "import fcntl,sys; f=open(sys.argv[1], 'a'); "
                    "fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)",
                    str(Path(temporary) / ".vitest.lease"),
                ], capture_output=True, text=True)
                self.assertNotEqual(contender.returncode, 0)
                self.assertIn("BlockingIOError", contender.stderr)
            # Cleanup releases ownership and a later invocation can proceed.
            with native.native_lease("vitest"):
                pass

    def test_browser_lane_accounting_rejects_swapped_files_and_worker_counts(self):
        def report(file, workers):
            return {"config": {"workers": workers}, "suites": [{"specs": [{
                "file": file, "title": "required", "tests": [{
                    "projectName": "chromium", "status": "expected", "expectedStatus": "passed",
                    "results": [{"status": "passed"}],
                }],
            }]}]}
        inventory = {"playwright": [f"e2e/{lane}.spec.ts :: chromium :: required" for lane in native.BROWSER_LANES], "exclusions": []}
        execution = {lane: {"workers": 1} for lane in native.BROWSER_LANES}
        for lane in native.BROWSER_LANES:
            workers = execution[lane]["workers"]
            correct = report(f"{lane}.spec.ts", workers)
            native.check_browser_lane(lane, correct, [f"{lane}.spec.ts"], inventory, execution)
            with self.assertRaisesRegex(ValueError, "provisioning evidence"):
                native.check_browser_lane(lane, correct, [f"{lane}.spec.ts"], inventory, execution, hosted=True)
            correct["config"]["metadata"] = {"browserProvisioned": True}
            native.check_browser_lane(lane, correct, [f"{lane}.spec.ts"], inventory, execution, hosted=True)
            other = next(candidate for candidate in native.BROWSER_LANES if candidate != lane)
            for incorrect in (report(f"{other}.spec.ts", workers), report(f"{lane}.spec.ts", 3)):
                with self.assertRaises(ValueError):
                    native.check_browser_lane(lane, incorrect, [f"{lane}.spec.ts"], inventory, execution)

    def test_browser_lane_reports_preserve_errors_and_require_complete_union(self):
        def report(title, errors=None):
            return {"suites": [{"specs": [{"file": "fixture.ts", "title": title, "tests": [{
                "projectName": "chromium", "status": "expected", "expectedStatus": "passed",
                "results": [{"status": "passed"}],
            }]}]}], "errors": errors or [], "stats": {
                "startTime": "2026-09-21T00:00:00Z", "duration": 10,
                "expected": 1, "skipped": 0, "unexpected": 0, "flaky": 0,
            }}
        reports = {lane: report(lane) for lane in native.BROWSER_LANES}
        reports["mocked"] = report("mocked", [{"message": "worker teardown failed"}])
        inventory = {"playwright": [f"e2e/fixture.ts :: chromium :: {lane}" for lane in native.BROWSER_LANES], "exclusions": []}
        merged = native.merge_browser_reports(reports)
        native.compare_cases("playwright", native.playwright_cases(merged), inventory)
        self.assertEqual(merged["stats"]["expected"], len(native.BROWSER_LANES))
        self.assertEqual(merged["stats"]["duration"], 10)
        self.assertEqual(merged["totalWorkDuration"], 10 * len(native.BROWSER_LANES))
        self.assertEqual(merged["errors"], reports["mocked"]["errors"])
        for incomplete in (
            {"mocked": reports["mocked"]},
            {**reports, "unexpected": report("unexpected")},
        ):
            with self.assertRaises(ValueError):
                native.merge_browser_reports(incomplete)

    def test_browser_execution_rejects_oversubscription_and_unsafe_ports(self):
        lanes = {lane: [f"{lane}.spec.ts"] for lane in native.BROWSER_LANES}
        execution = {
            "sessions": {"server": "standalone", "frontend": "none", "workers": 1, "webPort": None, "apiPort": None},
            "catalogue": {"server": "mocked", "frontend": "production", "workers": 1, "webPort": 31038, "apiPort": None},
            "mocked": {"server": "mocked", "frontend": "production", "workers": 1, "webPort": 31031, "apiPort": None},
            "mocked-development": {"server": "mocked", "frontend": "production", "workers": 1, "webPort": 31034, "apiPort": None},
            "stateful-development": {"server": "stateful", "frontend": "development", "workers": 1, "webPort": 31035, "apiPort": 32035},
            "stateful-a": {"server": "stateful", "frontend": "production", "workers": 1, "webPort": 31032, "apiPort": 32032},
            "stateful-b": {"server": "stateful", "frontend": "production", "workers": 1, "webPort": 31033, "apiPort": 32033},
            "stateful-legal": {"server": "stateful", "frontend": "production", "workers": 1, "webPort": 31039, "apiPort": 32039},
            "stateful-source": {"server": "stateful", "frontend": "production", "workers": 1, "webPort": 31036, "apiPort": 32036},
            "stateful-carry": {"server": "stateful", "frontend": "production", "workers": 1, "webPort": 31037, "apiPort": 32037},
        }
        schedule = {
            "mocked": [],
            "mocked-development": ["stateful-development"],
            "stateful-carry": ["stateful-b", "stateful-source", "stateful-development"],
            "stateful-development": [],
            "stateful-a": ["mocked", "stateful-development"],
            "stateful-legal": ["catalogue"],
            "catalogue": [],
            "stateful-b": [],
            "stateful-source": ["stateful-b"],
            "sessions": ["mocked-development"],
        }
        self.assertEqual(
            native.validate_browser_execution(lanes, execution, schedule),
            [31031, 31034, 31035, 32035, 31032, 32032, 31033, 32033, 31039, 32039, 31036, 32036, 31037, 32037, 31038],
        )
        with (unittest.mock.patch.object(native, "browser_manifest",
                                         return_value=dict(lanes=lanes, execution=execution, schedule=schedule)),
              unittest.mock.patch.object(native, "assert_browser_ports_available") as probe,
              unittest.mock.patch.object(Path, "read_text", return_value="32768 60999") as bounds):
            native.check_host_browser_ports()
            probe.assert_called_once_with(native.validate_browser_execution(lanes, execution, schedule))
            for invalid in ("31031 32000", "32000 32037", "32768 1024", "missing"):
                bounds.return_value = invalid
                with self.assertRaises(ValueError):
                    native.check_host_browser_ports()
            probe.assert_called_once()
        # A shorter selection can spend spare workers only on blocked APIs.
        for selected, reserved in (
            (("catalogue",), 4), (("catalogue", "mocked-development"), 4),
            (("mocked",), 3), (("mocked", "mocked-development"), 4),
            (("catalogue", "mocked", "mocked-development"), 4),
            (("stateful-source", "catalogue"), 3), (("sessions", "mocked"), 2),
        ):
            scoped = native.scoped_browser_execution(selected, execution)
            self.assertEqual(sum(scoped[lane]["workers"] for lane in selected), reserved)
            if "catalogue" in selected:
                self.assertTrue(all(scoped[lane]["workers"] == 1 for lane in selected if lane != "catalogue"))
            for lane in selected:
                if execution[lane]["server"] != "mocked":
                    self.assertEqual(scoped[lane], execution[lane])
                self.assertEqual(execution[lane]["workers"], 1)
        with self.assertRaisesRegex(ValueError, "API isolation"):
            native.scoped_browser_execution(("catalogue",), {**execution, "catalogue": execution["stateful-a"]})
        for lane in ("mocked", "mocked-development"):
            projects = {lane: "chromium", "catalogue": "mobile-chromium"}
            dedicated = native.dedicated_mock_execution(projects, execution)
            self.assertEqual(dedicated[lane]["workers"], native.BROWSER_MAX_ACTIVE_WORKERS)
            self.assertEqual(execution[lane]["workers"], 1)
        for unsafe in ({"mocked": None, "catalogue": None}, {"mocked": "chromium"},
                       {"mocked": "chromium", "stateful-carry": "mobile-chromium"},
                       {"sessions": "chromium", "catalogue": "mobile-chromium"},
                       {"mocked": "chromium", "catalogue": "unknown"}):
            with self.assertRaisesRegex(ValueError, "dedicated browser host"):
                native.dedicated_mock_execution(unsafe, execution)
        recovery = {"stateful-development": None, "stateful-carry": "mobile-chromium"}
        hosted = native.hosted_browser_execution(recovery, execution, guard=True)
        peer = hosted["stateful-carry"]["peer"]
        self.assertNotIn(peer, recovery)
        self.assertEqual(hosted["stateful-carry"]["workers"], 2)
        self.assertEqual(execution["stateful-carry"]["workers"], 1)
        for unsafe in (recovery | {"stateful-a": "chromium"},
                       recovery | {"stateful-legal": "chromium"},
                       {"stateful-carry": None}, {"sessions": "chromium"}):
            with self.assertRaises(ValueError):
                native.hosted_browser_execution(unsafe, execution, guard=True)
        for lane, field, value in (
            ("mocked", "workers", 2),
            ("mocked-development", "workers", 4),
            ("mocked-development", "frontend", "development"),
            ("sessions", "webPort", 31039),
            ("sessions", "apiPort", 32039),
            ("stateful-a", "webPort", 40000),
            ("stateful-b", "apiPort", 32032),
            ("stateful-legal", "workers", 2),
            ("stateful-carry", "peer", "stateful-b"),
            ("stateful-source", "frontend", "development"),
        ):
            invalid = {name: dict(config) for name, config in execution.items()}
            invalid[lane][field] = value
            with self.subTest(lane=lane, field=field), self.assertRaises(ValueError):
                native.validate_browser_execution(lanes, invalid, schedule)

        invalid_schedules = (
            {**schedule, "mocked-development": ["unknown"]},
            {**schedule, "mocked-development": ["mocked-development"]},
            {**schedule, "mocked": ["mocked-development"]},
            {**schedule, "mocked-development": ["stateful-a"]},
        )
        for invalid in invalid_schedules:
            with self.subTest(schedule=invalid), self.assertRaises(ValueError):
                native.validate_browser_execution(lanes, execution, invalid)

        class Process:
            def __init__(self, running=True):
                self.running = running
                self.pid = os.getpid()

            def poll(self):
                return None if self.running else 0

            def wait(self, timeout):
                return 0

        started = set()
        completed = set()
        initial = native.ready_browser_lanes(started, completed, schedule)
        self.assertEqual(initial, ["mocked", "stateful-development", "stateful-b", "catalogue"])
        processes = {lane: Process() for lane in initial}
        self.assertEqual(native.active_browser_workers(processes, execution), 4)
        started.update(initial)
        self.assertEqual(native.ready_browser_lanes(started, completed, schedule), [])

        processes["catalogue"].running = False
        self.assertEqual(native.active_browser_workers(processes, execution), 3)
        self.assertEqual(native.ready_browser_lanes(started, completed, schedule), [])
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        previous_port = listener.getsockname()[1]
        teardown_execution = {
            "catalogue": {"webPort": previous_port, "apiPort": None}
        }
        try:
            with (
                patch.object(native, "browser_process_group_alive", return_value=False),
                self.assertRaisesRegex(ValueError, "did not release"),
            ):
                native.release_browser_lane(
                    "catalogue",
                    processes,
                    teardown_execution,
                    timeout_seconds=0.05,
                )
            self.assertIn("catalogue", processes)
            # A detached secondary web server or API must block the same
            # receipt even if the primary server and process have exited.
            for port in ("webPort", "apiPort"):
                pending = {"stateful-carry": Process(running=False)}
                owned = {lane: dict(hosted[lane], webPort=None, apiPort=None)
                         for lane in ("stateful-carry", peer)}
                owned[peer][port] = previous_port
                with (self.subTest(port=port),
                      patch.object(native, "browser_process_group_alive", return_value=False),
                      self.assertRaisesRegex(ValueError, "did not release")):
                    native.release_browser_lane("stateful-carry", pending, owned, timeout_seconds=0.05)
                self.assertIn("stateful-carry", pending)
                with (patch.object(native, "cleanup_browser_processes"),
                      patch.object(native.time, "monotonic", side_effect=[0, 3]),
                      patch.object(native, "remove_browser_profiles") as remove,
                      patch("sys.stderr", new_callable=io.StringIO) as diagnostic):
                    native.cleanup_browser_runtime(pending, owned, ValueError("bad report"))
                    remove.assert_not_called()
                    self.assertIn(f"port {previous_port} is unavailable", diagnostic.getvalue())
            self.assertEqual(
                native.ready_browser_lanes(started, completed, schedule), []
            )
        finally:
            listener.close()
        with patch.object(native, "browser_process_group_alive", return_value=False):
            native.release_browser_lane(
                "catalogue",
                processes,
                teardown_execution,
                timeout_seconds=0.05,
            )
        self.assertNotIn("catalogue", processes)
        completed.add("catalogue")
        handoff = native.ready_browser_lanes(started, completed, schedule)
        self.assertEqual(handoff, ["stateful-legal"])
        processes["stateful-legal"] = Process()
        started.add("stateful-legal")
        self.assertEqual(native.active_browser_workers(processes, execution), 4)
        processes["stateful-development"].running = False
        self.assertEqual(native.active_browser_workers(processes, execution), 3)
        completed.add("stateful-development")
        self.assertEqual(native.ready_browser_lanes(started, completed, schedule), ["mocked-development"])
        processes["mocked-development"] = Process()
        started.add("mocked-development")
        self.assertEqual(native.active_browser_workers(processes, execution), 4)
        processes["mocked"].running = False
        completed.add("mocked")
        self.assertEqual(native.ready_browser_lanes(started, completed, schedule), ["stateful-a"])
        processes["stateful-a"] = Process()
        started.add("stateful-a")
        self.assertEqual(native.active_browser_workers(processes, execution), 4)
        for previous, following in (("stateful-b", "stateful-source"), ("stateful-source", "stateful-carry")):
            processes[previous].running = False
            completed.add(previous)
            self.assertEqual(native.ready_browser_lanes(started, completed, schedule), [following])
            processes[following] = Process()
            started.add(following)
            self.assertEqual(native.active_browser_workers(processes, execution), 4)

    def test_browser_cleanup_targets_owned_process_groups(self):
        with tempfile.TemporaryDirectory(dir=pilot.ROOT / ".tugling/local") as temporary:
            root = Path(temporary)
            marker = root / "descendant-stopped"
            descendant = (
                "import signal,sys\n"
                "from pathlib import Path\n"
                "def stop(*_):\n"
                " Path(sys.argv[1]).write_text('stopped')\n"
                " raise SystemExit(0)\n"
                "signal.signal(signal.SIGINT, stop)\n"
                "print('ready', flush=True)\n"
                "signal.pause()\n"
            )
            leader = (
                "import signal,subprocess,sys\n"
                "child = None\n"
                "def stop(*_):\n"
                " child.wait(timeout=1)\n"
                " raise SystemExit(0)\n"
                "signal.signal(signal.SIGINT, stop)\n"
                "child = subprocess.Popen([sys.executable, '-c', sys.argv[2], sys.argv[1]])\n"
                "signal.pause()\n"
            )
            process = subprocess.Popen(
                [sys.executable, "-c", leader, str(marker), descendant],
                start_new_session=True,
                stdout=subprocess.PIPE,
                text=True,
            )
            self.assertEqual(process.stdout.readline(), "ready\n")
            native.cleanup_browser_processes([process])
            process.stdout.close()
            self.assertIsNotNone(process.poll())
            self.assertEqual(marker.read_text(), "stopped")

            class StuckProcess:
                pid = 999_999

                def poll(self):
                    return None

                def wait(self, timeout):
                    raise subprocess.TimeoutExpired("synthetic-browser", timeout)

            stuck = StuckProcess()
            with (
                patch.object(native.os, "killpg") as killpg,
                patch.object(native, "browser_process_group_alive", return_value=True),
                patch.object(native.time, "monotonic", side_effect=[0, 3]),
                self.assertRaisesRegex(ValueError, "could not prove"),
            ):
                native.cleanup_browser_processes([stuck])
            self.assertEqual(
                [call.args for call in killpg.call_args_list],
                [(stuck.pid, signal.SIGINT), (stuck.pid, signal.SIGKILL)],
            )

            original = RuntimeError("synthetic lane failure")

            def fail_then_cleanup():
                try:
                    raise original
                except BaseException as error:
                    native.cleanup_browser_runtime({"catalogue": stuck}, {}, error)
                    raise

            with (
                patch.object(
                    native,
                    "cleanup_browser_processes",
                    side_effect=ValueError("synthetic cleanup failure"),
                ),
                patch.object(native, "remove_browser_profiles") as remove_profiles,
                patch("sys.stderr") as stderr,
                self.assertRaisesRegex(RuntimeError, "synthetic lane failure"),
            ):
                fail_then_cleanup()
            remove_profiles.assert_not_called()
            self.assertIn("RuntimeError", "".join(call.args[0] for call in stderr.write.call_args_list))

            server_source = root / "detached-server.py"
            server_source.write_text(
                "import http.server,json,os,socketserver,sys\n"
                "from pathlib import Path\n"
                "class Handler(http.server.BaseHTTPRequestHandler):\n"
                " def do_GET(self):\n"
                "  self.send_response(204); self.end_headers()\n"
                " def log_message(self, *_): pass\n"
                "class Server(socketserver.TCPServer): allow_reuse_address=True\n"
                "with Server(('127.0.0.1', int(sys.argv[1])), Handler) as server:\n"
                " Path(sys.argv[2]).write_text(json.dumps({'pid':os.getpid(),'pgrp':os.getpgrp()}))\n"
                " server.serve_forever()\n"
            )
            fixture = root / "cancellation.spec.ts"
            fixture.write_text(
                "import {test} from '@playwright/test';\n"
                "import {writeFileSync} from 'node:fs';\n"
                "test('waits for owned cancellation',async()=>{"
                "if(process.env.KEEL_TEST_STARTED) writeFileSync(process.env.KEEL_TEST_STARTED,'started');"
                "await new Promise(resolve=>setTimeout(resolve,60000));});\n"
            )

            ephemeral_range = (49_152, 65_535)
            if sys.platform == "linux":
                ephemeral_range = tuple(
                    int(value)
                    for value in Path(
                        "/proc/sys/net/ipv4/ip_local_port_range"
                    ).read_text().split()
                )
            used_ports = set()

            def available_port():
                # Keep readiness connections from claiming a just-released
                # listening port through the kernel's ephemeral allocation.
                for port in range(20_000, 21_000):
                    if (
                        port in used_ports
                        or ephemeral_range[0] <= port <= ephemeral_range[1]
                    ):
                        continue
                    with socket.socket() as reservation:
                        try:
                            reservation.bind(("127.0.0.1", port))
                        except OSError:
                            continue
                    used_ports.add(port)
                    return port
                self.fail("No free non-ephemeral cleanup-probe port")

            def port_open(port):
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=0.1):
                        return True
                except OSError:
                    return False

            def wait_for(check, message, timeout=10):
                deadline = time.monotonic() + timeout
                while time.monotonic() < deadline:
                    if check():
                        return
                    time.sleep(0.05)
                self.fail(message)

            def read_owned_server_group(server_identity):
                if server_identity.parent != root or server_identity.is_symlink():
                    raise ValueError("webServer identity escaped its owned temporary root")
                native.validate_owned_browser_path(
                    server_identity, "webServer identity"
                )
                identity = json.loads(server_identity.read_text())
                if (
                    not isinstance(identity, dict)
                    or set(identity) != {"pid", "pgrp"}
                    or type(identity["pid"]) is not int
                    or type(identity["pgrp"]) is not int
                    or identity["pid"] <= 0
                    or identity["pgrp"] <= 0
                    or os.getpgid(identity["pid"]) != identity["pgrp"]
                ):
                    raise ValueError("webServer identity did not name its live process group")
                return identity["pgrp"]

            def start_playwright(name, *, port=None, fail_after_ready=False, gate=None):
                port = port or available_port()
                server_identity = root / f"{name}-server.json"
                command = " ".join(
                    shlex.quote(part)
                    for part in (
                        sys.executable,
                        str(server_source),
                        str(port),
                        str(server_identity),
                    )
                )
                config = root / f"{name}.config.cjs"
                environment = os.environ.copy()
                environment.pop("KEEL_BROWSER_PROVISION_FD", None)
                environment.pop("KEEL_TEST_STARTED", None)
                pass_fds = ()
                prefix = "module.exports="
                if gate:
                    reader, writer, grant = gate
                    pass_fds = (reader.fileno(),)
                    environment["KEEL_BROWSER_PROVISION_FD"] = str(reader.fileno())
                    environment["KEEL_TEST_STARTED"] = str(root / f"{name}-started")
                    config = root / f"{name}.config.ts"
                    source = json.dumps(str(pilot.ROOT / "playwright.config.ts"))
                    prefix = f"import keel from {source};\nexport default {{globalSetup:keel.globalSetup,..."
                config.write_text(
                    prefix
                    + json.dumps(
                        {
                            "captureGitInfo": {"commit": False, "diff": False},
                            "testDir": str(root),
                            "testMatch": fixture.name,
                            "timeout": 60_000,
                            "workers": 1,
                            "webServer": {
                                "command": command,
                                "timeout": 10_000,
                                "url": f"http://127.0.0.1:{port}/",
                            },
                        }
                    )
                    + ("};\n" if gate else ";\n")
                )
                playwright = subprocess.Popen(
                    [
                        "node",
                        str(pilot.ROOT / "node_modules/@playwright/test/cli.js"),
                        "test",
                        "--config",
                        str(config),
                        "--reporter=line",
                        f"--output={root / f'{name}-results'}",
                    ],
                    cwd=pilot.ROOT,
                    pass_fds=pass_fds,
                    env=environment,
                    start_new_session=True,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                )
                try:
                    wait_for(
                        lambda: server_identity.exists() and port_open(port),
                        f"Playwright {name} webServer did not become ready",
                    )
                    server_group = read_owned_server_group(server_identity)
                    self.assertNotEqual(playwright.pid, server_group)
                    if gate:
                        self.assertFalse((root / f"{name}-started").exists())
                        if grant:
                            writer.write(b"1")
                        writer.close()
                    if fail_after_ready:
                        raise RuntimeError("synthetic startup validation failure")
                    return playwright, port, server_group
                except BaseException as error:
                    if gate:
                        writer.close()
                    native.cleanup_browser_processes([playwright])
                    if server_identity.exists() and not server_identity.is_symlink():
                        try:
                            server_group = read_owned_server_group(server_identity)
                        except (
                            OSError,
                            ValueError,
                            TypeError,
                            KeyError,
                            json.JSONDecodeError,
                        ):
                            server_group = None
                        if server_group is not None:
                            try:
                                os.killpg(server_group, signal.SIGKILL)
                            except ProcessLookupError:
                                pass
                    try:
                        os.set_blocking(playwright.stdout.fileno(), False)
                        output = os.read(playwright.stdout.fileno(), 16_384)
                    except BlockingIOError:
                        output = b""
                    error.add_note(
                        f"Playwright {name} exit={playwright.returncode}, port={port}:\n"
                        + output.decode("utf-8", errors="replace")
                    )
                    playwright.stdout.close()
                    raise

            failed_start_port = available_port()
            with self.assertRaisesRegex(RuntimeError, "startup validation failure"):
                start_playwright(
                    "startup-failure",
                    port=failed_start_port,
                    fail_after_ready=True,
                )
            failed_identity = json.loads(
                (root / "startup-failure-server.json").read_text()
            )
            wait_for(
                lambda: not native.browser_process_group_alive(
                    failed_identity["pgrp"]
                ),
                "startup failure left its detached webServer group alive",
            )
            self.assertFalse(port_open(failed_start_port))

            # Run the real configured hook. The web server must be reachable
            # before admission, and EOF must tear it down without a test.
            def start_gated(name, grant):
                read_fd, write_fd = os.pipe()
                with os.fdopen(read_fd, "rb") as reader, os.fdopen(write_fd, "wb") as writer:
                    return start_playwright(name, gate=(reader, writer, grant))

            denied, denied_port, denied_group = start_gated("denied", False)
            try:
                output, _ = denied.communicate(timeout=10)
                self.assertNotEqual(denied.returncode, 0)
                self.assertIn("Browser provisioning did not complete", output)
                self.assertFalse((root / "denied-started").exists())
                wait_for(lambda: not native.browser_process_group_alive(denied_group),
                         "denied admission left the server running")
                self.assertFalse(port_open(denied_port))
            finally:
                if denied.poll() is None:
                    native.cleanup_browser_processes([denied])
                denied.stdout.close()

            playwright, port, server_group = start_gated("sigint", True)
            runtime = root / ".keel-local" / "e2e-lanes"
            (runtime / "stateful-a").mkdir(parents=True)
            remove_tree = native.shutil.rmtree

            def late_write(path):
                marker = path / "late.log"
                if not marker.exists():
                    marker.write_text("synthetic")
                    raise OSError(errno.ENOTEMPTY, "late server write")
                remove_tree(path)

            try:
                wait_for((root / "sigint-started").exists, "valid grant never reached the test")
                with (patch.object(native, "ROOT", root),
                      patch.object(native, "BROWSER_RUNTIME", runtime),
                      patch.object(native.shutil, "rmtree", side_effect=late_write)):
                    native.cleanup_browser_runtime(
                        {"stateful-a": playwright},
                        {"stateful-a": {"webPort": port, "apiPort": None}},
                        ValueError("bad report"),
                    )
                wait_for(
                    lambda: not native.browser_process_group_alive(server_group),
                    "Playwright left its detached webServer process group alive",
                )
                self.assertFalse(port_open(port))
            finally:
                if playwright.poll() is None:
                    os.killpg(playwright.pid, signal.SIGKILL)
                    playwright.wait(timeout=1)
                if native.browser_process_group_alive(server_group):
                    os.killpg(server_group, signal.SIGKILL)
                    wait_for(
                        lambda: not port_open(port),
                        "owned webServer cleanup did not release its port",
                    )
                playwright.stdout.close()
            self.assertFalse(runtime.exists())

    def test_browser_profiles_reject_symlinked_parent_and_unowned_entries(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            outside = root / "outside"
            outside.mkdir()
            linked = root / "linked"
            linked.symlink_to(outside, target_is_directory=True)
            with self.assertRaisesRegex(ValueError, "must not follow symlinks"):
                native.validate_owned_browser_path(linked, "synthetic browser profile")

            owned = root / "owned"
            owned.mkdir()
            (owned / "seed.sqlite").write_text("synthetic")
            with patch.object(native.os, "geteuid", return_value=os.geteuid() + 1):
                with self.assertRaisesRegex(ValueError, "only owned"):
                    native.validate_owned_browser_path(
                        owned, "synthetic browser profile", recursive=True
                    )

            repository = root / "repository"
            seed = repository / ".keel-local" / "e2e"
            seed.mkdir(parents=True)
            (seed / "seed.sqlite").write_text("synthetic")
            canonical = repository / ".keel-local" / "scenarios" / "default" / "v3" / "d1"
            canonical.mkdir(parents=True)
            (canonical / "seed.sqlite").write_text("canonical synthetic")
            prepared_seed = repository / ".keel-local" / "pilot-browser-seed"
            prepared_seal = repository / ".keel-local" / "pilot-browser-seed.json"
            runtime = repository / ".keel-local" / "e2e-lanes"
            execution = {
                "mocked": {"server": "mocked"},
                "mocked-development": {"server": "mocked"},
                "catalogue": {"server": "mocked"},
                "stateful-development": {"server": "stateful"},
                "stateful-a": {"server": "stateful"},
                "stateful-b": {"server": "stateful"},
                "stateful-legal": {"server": "stateful"},
                "stateful-source": {"server": "stateful"},
                "stateful-carry": {"server": "stateful"},
            }
            def export_base(command, **_options):
                if command[0] == "node":
                    target = seed / "v3/d1"
                    target.mkdir(parents=True)
                    (target / "seed.sqlite").write_text("base synthetic")

            with (
                patch.object(native, "ROOT", repository),
                patch.object(native, "BROWSER_RUNTIME", runtime),
                patch.object(native, "BROWSER_SEED", prepared_seed),
                patch.object(native, "BROWSER_SEED_SEAL", prepared_seal),
                patch.object(
                    native, "browser_seed_input_digest", return_value="a" * 64
                ) as input_digest,
                patch.object(native.subprocess, "run", side_effect=export_base) as run,
            ):
                native.prepare_browser_seed()
                self.assertEqual(run.call_args_list, [
                    unittest.mock.call(["node", "--import", "tsx", "scripts/local-seed-scenarios.ts", "verify-ci", "default"], cwd=repository, check=True),
                    unittest.mock.call(["make", "db-check-e2e", "E2E_PERSIST_TO=.keel-local/e2e"], cwd=repository, check=True),
                ])
                self.assertFalse(seed.exists())
                native.validate_browser_seed_seal()
                self.assertFalse((prepared_seed / "seed.sqlite").exists())
                self.assertEqual((canonical / "seed.sqlite").read_text(), "canonical synthetic")

                run.reset_mock()
                native.run_suite("browser-fixture")
                native.prepare_browser_profiles(execution, prepared=True)
                run.assert_not_called()
                self.assertFalse(prepared_seed.exists())
                self.assertFalse(prepared_seal.exists())
                with self.assertRaisesRegex(ValueError, "must exist"):
                    native.prepare_browser_profiles(execution, prepared=True)
                run.assert_not_called()
                for lane in ("mocked", "mocked-development", "catalogue"):
                    self.assertEqual(list((runtime / lane).iterdir()), [])
                for lane in ("stateful-development", "stateful-a", "stateful-b", "stateful-legal", "stateful-source", "stateful-carry"):
                    self.assertEqual(
                        (runtime / lane / "v3/d1/seed.sqlite").read_text(), "base synthetic"
                    )
                (runtime / "stateful-a/v3/d1/seed.sqlite").write_text("changed")
                self.assertEqual((canonical / "seed.sqlite").read_text(), "canonical synthetic")
                self.assertEqual((runtime / "stateful-b/v3/d1/seed.sqlite").read_text(), "base synthetic")
                self.assertEqual((runtime / "stateful-legal/v3/d1/seed.sqlite").read_text(), "base synthetic")

                native.copy_browser_profiles({"stateful-b": execution["stateful-b"]}, canonical)
                self.assertEqual(list(runtime.iterdir()), [runtime / "stateful-b"])
                (runtime / "stateful-b/seed.sqlite").write_text("changed")
                self.assertEqual((canonical / "seed.sqlite").read_text(), "canonical synthetic")

                prepared_seed.mkdir()
                (prepared_seed / "seed.sqlite").write_text("synthetic")
                native.write_browser_seed_seal()
                input_digest.return_value = "b" * 64
                with self.assertRaisesRegex(ValueError, "seal does not match"):
                    native.prepare_browser_profiles(execution, prepared=True)
                run.assert_not_called()
                input_digest.return_value = "a" * 64

                (prepared_seed / "seed.sqlite").write_text("tampered")
                with self.assertRaisesRegex(ValueError, "seal does not match"):
                    native.prepare_browser_profiles(execution, prepared=True)
                run.assert_not_called()
                self.assertTrue(prepared_seed.exists())

                (prepared_seed / "seed.sqlite").write_text("synthetic")
                native.write_browser_seed_seal()
                run.side_effect = subprocess.CalledProcessError(
                    1, ["make", "db-verify-e2e"]
                )
                with self.assertRaises(subprocess.CalledProcessError):
                    native.prepare_browser_seed()
                self.assertFalse(prepared_seed.exists())
                self.assertFalse(prepared_seal.exists())
                def fail_readback(command, **options):
                    if command[0] == "make":
                        raise subprocess.CalledProcessError(1, command)
                    export_base(command, **options)

                run.side_effect = fail_readback
                with self.assertRaises(subprocess.CalledProcessError):
                    native.prepare_browser_seed()
                self.assertFalse(prepared_seed.exists())
                self.assertFalse(prepared_seal.exists())
                # Even a successful fast replay and readback cannot admit a
                # fixture that differs from the independently reviewed CLI.
                run.side_effect = export_base
                with patch.object(native, "browser_database_digest", return_value="b" * 64):
                    with self.assertRaisesRegex(ValueError, "CLI reference"):
                        native.prepare_browser_seed(reference="a" * 64)
                    self.assertFalse(prepared_seed.exists())
                    self.assertFalse(prepared_seal.exists())
                    native.prepare_browser_seed(reference="b" * 64)
                    native.validate_browser_seed_seal()
                    native.remove_browser_seed()
                run.side_effect = None
                run.reset_mock()

                prepared_seed.mkdir()
                (prepared_seed / "seed.sqlite").write_text("synthetic")
                native.write_browser_seed_seal()
                prepared_seal.unlink()
                prepared_seal.symlink_to(outside / "seal.json")
                with self.assertRaisesRegex(ValueError, "must not follow symlinks"):
                    native.prepare_browser_profiles(execution, prepared=True)
                run.assert_not_called()

                prepared_seal.unlink()
                native.remove_browser_seed()
                seed.mkdir(exist_ok=True)
                (seed / "seed.sqlite").write_text("standalone")
                native.prepare_browser_profiles(execution)
                run.assert_called_once_with(
                    ["make", "db-verify-e2e"], cwd=repository, check=True
                )
                self.assertEqual(
                    (runtime / "stateful-a" / "seed.sqlite").read_text(),
                    "standalone",
                )

    def test_mocked_browser_guard_rejects_unknown_reads_and_unexpected_writes(self):
        with tempfile.TemporaryDirectory(dir=pilot.ROOT / ".tugling/local") as temporary:
            root = Path(temporary)
            fixture = root / "fixture.ts"
            config = root / "config.ts"
            source = json.dumps(str(pilot.ROOT / "playwright.config.ts"))
            config.write_text(f"import keel from {source};\n"
                              "export default {captureGitInfo:keel.captureGitInfo,testDir:'.',"
                              "testMatch:'fixture.ts',workers:1,use:{serviceWorkers:'allow'}};\n")
            # The report plugin must never fetch a PR base with --depth=1.
            # Audit the existing launch without permitting any Git transport.
            event, trace = root / "event.json", root / "git-trace"
            event.write_text(json.dumps({"pull_request": {"base": {"sha": "a" * 40}, "number": 1}}))
            imported = json.dumps(str(pilot.ROOT / "e2e/api-mocked-test.ts"))
            routes = (("legal-entities", "GET"), ("unknown", "GET"), ("legal-entities", "POST"))
            fixture.write_text(
                f"import {{test,expect}} from {imported};\n"
                f"for (const [path,method] of {json.dumps(routes)}) {{\n"
                "test(method+' '+path,async({page,serviceWorkers})=>{"
                "expect(serviceWorkers).toBe('block');"
                "await page.route('http://keel.test/',r=>r.fulfill({contentType:'text/html',body:'synthetic'}));"
                "await page.goto('http://keel.test/');"
                "const value=await page.evaluate(async({path,method})=>"
                "(await fetch('/api/'+path,{method})).json(),{path,method});"
                "expect(value.version).toBe(3);});}\n"
            )
            report = root / "report.json"
            result = subprocess.run([
                "node", str(pilot.ROOT / "node_modules/@playwright/test/cli.js"), "test",
                "--config", str(config), "--reporter=json", f"--output={root / 'results'}",
            ], cwd=pilot.ROOT, text=True, capture_output=True,
                env={**os.environ, "PLAYWRIGHT_JSON_OUTPUT_FILE": str(report),
                     "GITHUB_ACTIONS": "true", "GITHUB_EVENT_PATH": str(event),
                     "GIT_TRACE": str(trace), "GIT_ALLOW_PROTOCOL": ""})
            self.assertEqual(result.returncode, 1, result.stderr)
            data = json.loads(report.read_text())
            self.assertEqual(data["config"]["metadata"]["ci"]["prBaseHash"], "a" * 40)
            self.assertFalse("git fetch" in trace.read_text(), "Playwright fetched the PR base")
            cases = {spec["title"]: spec["tests"][0]["results"] for spec in data["suites"][0]["specs"]}
            self.assertEqual(set(cases), {f"{method} {path}" for path, method in routes})
            self.assertEqual([r["status"] for r in cases["GET legal-entities"]], ["passed"])
            for path, method in routes[1:]:
                with self.subTest(method=method, path=path):
                    actual = cases[f"{method} {path}"]
                    self.assertEqual([r["status"] for r in actual], ["failed"])
                    self.assertIn(f"Mocked browser test made an unhandled application API request: {method} /api/{path}",
                                  str(actual[0]["errors"]))

    def test_cost_seed_cleanup_on_success_failure_and_cancellation(self):
        with tempfile.TemporaryDirectory(dir=pilot.ROOT / ".tugling/local") as temporary:
            root = Path(temporary)
            sentinel = root / "unowned"
            sentinel.write_text("synthetic")
            with patch.object(native, "ARTIFACTS", root):
                with native.cost_seed_directory() as seed, native.cost_seed_directory(prefix="node-compile-") as cache:
                    self.assertTrue(Path(seed).is_dir())
                    self.assertTrue(Path(cache).is_dir())
                    self.assertFalse(Path(cache).is_relative_to(seed))
                    (Path(cache) / "synthetic-bytecode").write_text("synthetic")
                self.assertFalse(Path(seed).exists())
                self.assertFalse(Path(cache).exists())
                with self.assertRaises(ValueError):
                    with native.cost_seed_directory() as failed:
                        raise ValueError("synthetic failure")
                self.assertFalse(Path(failed).exists())
            with patch.object(native, "SHARED_MEMORY", root), patch.dict(os.environ, {"CI": "true"}):
                if sys.platform == "linux":
                    slot = root / f"keel-provider-days-{os.getuid()}"
                    with ExitStack() as replacement:
                        with native.provider_day_scratch() as first:
                            self.assertTrue(first)
                            (Path(first) / "original").write_text("first")
                            with native.provider_day_scratch() as competing:
                                self.assertEqual(competing, "")
                            displaced = root / "displaced"
                            slot.rename(displaced)
                            second = replacement.enter_context(native.provider_day_scratch())
                            self.assertTrue(second)
                            live = Path(second) / "other-run"
                            live.write_text("second")
                        self.assertEqual(live.read_text(), "second")
                        self.assertEqual(list(displaced.iterdir()), [])
                    self.assertEqual(list(slot.iterdir()), [])
                    slot.rmdir()
                    slot.symlink_to(sentinel)
                    with native.provider_day_scratch() as occupied:
                        self.assertEqual(occupied, "")
                    self.assertTrue(slot.is_symlink())
                else:
                    with native.provider_day_scratch() as scratch:
                        self.assertEqual(scratch, "")
            code = f"""import sys, time
from pathlib import Path
sys.path.insert(0, {str(pilot.ROOT / 'scripts')!r})
import pilot_native as native
native.ARTIFACTS = Path({str(root)!r})
with native.cost_seed_directory() as seed:
    print(seed, flush=True)
    time.sleep(30)
"""
            process = subprocess.Popen([sys.executable, "-I", "-c", code], stdout=subprocess.PIPE,
                                       stderr=subprocess.PIPE, text=True)
            try:
                cancelled = Path(process.stdout.readline().strip())
                self.assertTrue(cancelled.is_relative_to(root))
                self.assertTrue(cancelled.is_dir())
                process.terminate()
                process.communicate(timeout=5)
                self.assertEqual(process.returncode, 128 + signal.SIGTERM)
                self.assertFalse(cancelled.exists())
            finally:
                if process.poll() is None:
                    process.kill()
                process.communicate(timeout=5)
            self.assertEqual(sentinel.read_text(), "synthetic")

    def test_hosted_cache_preserves_late_writes_after_failure_or_cancellation(self):
        owner = load("cache_owner", "ci-disposable-linux.py")
        for outcome in ("failure", "cancellation"):
            with self.subTest(outcome=outcome), tempfile.TemporaryDirectory(dir=pilot.ROOT / ".tugling/local") as directory:
                root = Path(directory).resolve()
                artifacts = root / ".tugling/local/pilot"
                cache_root = owner.prepare_unit_compile_cache(artifacts)
                sentinel = root / "unowned"
                sentinel.write_text("synthetic")
                stores = set()
                writer = None
                phase = None
                inventory = {"vitest": ["fixture.test.ts :: required"], "exclusions": []}
                code = """
import { readFileSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
writeSync(1, 'ready\\n');
readFileSync(0);
writeFileSync(join(process.env.NODE_COMPILE_CACHE, 'late'), 'synthetic');
"""
                def execute(command, **options):
                    nonlocal writer, phase
                    env = options["env"]
                    stores.update(Path(env[key]) for key in (
                        "KEEL_TEST_SQLITE_SNAPSHOT_ROOT", "KEEL_TEST_POPULATED_MIGRATION_FIXTURES"))
                    if "--reporter=json" not in command:
                        return subprocess.CompletedProcess(command, 0)
                    phase = Path(env["NODE_COMPILE_CACHE"])
                    writer = subprocess.Popen(["node", "--input-type=module", "-e", code], env=env,
                                              stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                              stderr=subprocess.PIPE, text=True)
                    self.assertTrue(select.select([writer.stdout], [], [], 5)[0])
                    self.assertEqual(writer.stdout.readline(), "ready\n")
                    if outcome == "cancellation":
                        raise SystemExit(143)
                    (artifacts / "vitest.json").write_text(json.dumps({"success": False, "testResults": [{
                        "name": str(root / "fixture.test.ts"), "assertionResults": [{
                            "ancestorTitles": [], "title": "required", "status": "passed", "failureMessages": []
                        }]
                    }]}))
                    return subprocess.CompletedProcess(command, 7)
                try:
                    with (patch.object(native, "ROOT", root), patch.object(native, "ARTIFACTS", artifacts),
                          patch.object(native, "load_module", return_value=owner),
                          patch.object(owner, "require_hosted_vm"),
                          patch.dict(os.environ, {owner.NODE_CACHE_VARIABLE: str(cache_root)}),
                          patch.object(native.subprocess, "run", side_effect=execute)):
                        if outcome == "cancellation":
                            with self.assertRaises(SystemExit) as cancelled:
                                native.run_vitest("vitest", inventory)
                            self.assertEqual(cancelled.exception.code, 143)
                        else:
                            with self.assertRaisesRegex(ValueError, "vitest reported errors \\(exit 7\\)"):
                                native.run_vitest("vitest", inventory)
                    self.assertTrue(stores)
                    self.assertTrue(all(not path.exists() for path in stores))
                    self.assertFalse((artifacts / "vitest-preflight-proof.json").exists())
                    _, error = writer.communicate(input="flush\n", timeout=5)
                    self.assertEqual(writer.returncode, 0, error)
                    self.assertEqual((phase / "late").read_text(), "synthetic")
                    self.assertEqual(sentinel.read_text(), "synthetic")
                finally:
                    if writer is not None:
                        if writer.poll() is None:
                            writer.kill()
                        writer.communicate(timeout=5)

    def test_unit_pdf_boundary_is_absent_owned_and_independent_of_ambient_images(self):
        with tempfile.TemporaryDirectory(dir=pilot.ROOT / ".tugling/local") as temporary:
            root = Path(temporary)
            inventory = root / "inventory.json"
            inventory.write_text(json.dumps({"vitest": ["fixture.test.ts :: required"], "exclusions": []}))
            for provisioned in (False, True):
                seen = []
                seeds = []
                fixture_stores = []
                def execute(command, **options):
                    if "scripts/prepare-d1-cost-seed.ts" in command:
                        seed = Path(command[-1])
                        seeds.append(seed)
                        store = Path(options["env"]["KEEL_TEST_POPULATED_MIGRATION_FIXTURES"])
                        fixture_stores.append(store)
                        self.assertTrue(store.is_relative_to(root))
                        self.assertTrue(store.is_dir())
                        self.assertFalse(store.is_relative_to(seed))
                        if provisioned:
                            (seed / "pdf-runtime-unavailable.json").write_text("synthetic")
                    else:
                        seen.append(command)
                        config = Path(options["env"]["KEEL_PDF_SANDBOX_CONFIG"])
                        self.assertTrue(config.is_relative_to(Path(options["env"]["KEEL_TEST_D1_SEED"])))
                        self.assertFalse(config.exists())
                        (root / "vitest.json").write_text(json.dumps({"success": True, "testResults": [{
                            "name": str(root / "fixture.test.ts"), "assertionResults": [{
                                "ancestorTitles": [], "title": "required", "status": "passed", "failureMessages": []
                            }]
                        }]}))
                    return subprocess.CompletedProcess(command, 0)
                with (patch.object(native, "ROOT", root), patch.object(native, "ARTIFACTS", root),
                      patch.object(native, "INVENTORY", inventory), patch.object(native.subprocess, "run", side_effect=execute),
                      patch.dict(os.environ, {**{key: value for key, value in os.environ.items()
                                                 if key != "KEEL_CI_NODE_CACHE_ROOT"},
                                              "KEEL_PDF_SANDBOX_CONFIG": "/synthetic-ambient-config.json",
                                              "KEEL_TEST_POPULATED_MIGRATION_FIXTURES": "/synthetic-ambient-store"}, clear=True)):
                    if provisioned:
                        with self.assertRaisesRegex(ValueError, "must remain unprovisioned"):
                            native.run_suite("vitest")
                    else:
                        native.run_suite("vitest")
                self.assertEqual(len(seen), 0 if provisioned else 1)
                self.assertTrue(seeds)
                self.assertTrue(all(not seed.exists() for seed in seeds))
                self.assertTrue(fixture_stores)
                self.assertTrue(all(not store.exists() for store in fixture_stores))

    @staticmethod
    def accounting_cases(test):
        # One green native report carries both the complete control and the
        # faults. The filter keeps every control but omits the real filtered
        # test. "removed" is absent from the file altogether.
        return (
            f"{test}('kept',()=>expect(1).toBe(1));\n"
            f"{test}('removed control',()=>{{}});\n"
            f"{test}('skipped control',()=>{{}});\n"
            f"{test}('filtered control',()=>{{}});\n"
            f"{test}.skip('skipped',()=>{{}});\n"
            f"{test}('filtered',()=>expect(1).toBe(1));\n"
        )

    def test_native_vitest_removed_skipped_and_filtered_cases_fail_accounting(self):
        # Real native execution proves a green filtered/omitted run cannot pass
        # the reviewed inventory. The fixture is .ts, outside native discovery.
        with tempfile.TemporaryDirectory(dir=pilot.ROOT / ".tugling/local") as temporary:
            root = Path(temporary)
            fixture = root / "fixture.ts"
            config = root / "config.mjs"
            report = root / "report.json"
            config.write_text("export default {test:{include:['fixture.ts'],maxWorkers:1}}\n")
            prefix = fixture.relative_to(pilot.ROOT).as_posix() + " :: "
            args = ["node", str(pilot.ROOT / "node_modules/vitest/vitest.mjs"), "run", "--root", str(root),
                    "--config", str(config), "--reporter=json", f"--outputFile={report}",
                    "--reporter=" + str(pilot.ROOT / "scripts/pilot-vitest-reporter.ts")]
            setup = "import {it,expect} from 'vitest';\n"
            fixture.write_text(setup + self.accounting_cases("it"))
            subprocess.run([*args, "-t", "(kept|control|skipped)$"], cwd=pilot.ROOT,
                           capture_output=True, check=True)
            self.assert_rejected_cases("vitest", native.vitest_cases(json.loads(report.read_text())), prefix)

            for title, source in (
                ("expected failure", "it.fails('expected failure',()=>expect(2).toBe(3));"),
                ("retry success", "let tries=0;it('retry success',{retry:1},()=>expect(++tries).toBe(2));"),
            ):
                fixture.write_text(setup + source)
                result = subprocess.run(args, cwd=pilot.ROOT, text=True, capture_output=True)
                with self.subTest(title=title):
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("Required native cases cannot use", result.stderr)
                    self.assertIn(f"{fixture} :: {title}", result.stderr)

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            strict_ids = [f"{file} :: required" for file in native.STRICT_VITEST_FILES]
            main_id = "main.test.ts :: required"
            inventory = {"vitest": [*strict_ids, main_id], "exclusions": []}
            context = {"revision": "synthetic-revision", "source_sha256": "synthetic-source",
                       "github": {"GITHUB_RUN_ID": "1", "GITHUB_RUN_ATTEMPT": "1"},
                       "coordinator": {"pid": 1, "started": "synthetic-start"}}
            def report(identities, started=1000):
                result = {"success": True, "startTime": started, "testResults": [],
                          "snapshot": {"added": 0, "failure": False, "filesAdded": 0, "filesRemoved": 0,
                                       "filesRemovedList": [], "filesUnmatched": 0, "filesUpdated": 0,
                                       "matched": 0, "total": 0, "unchecked": 0, "uncheckedKeysByFile": [],
                                       "unmatched": 0, "updated": 0, "didUpdate": False}}
                for key in ("numTotalTestSuites", "numPassedTestSuites", "numTotalTests", "numPassedTests"):
                    result[key] = len(identities)
                for key in ("numFailedTestSuites", "numPendingTestSuites", "numFailedTests", "numPendingTests", "numTodoTests"):
                    result[key] = 0
                for identity in identities:
                    file, title = identity.split(" :: ", 1)
                    result["testResults"].append({"name": str(root / file), "assertionResults": [{
                        "ancestorTitles": [], "title": title, "status": "passed", "failureMessages": []
                    }]})
                return result
            snapshot = report([])["snapshot"]
            snapshot_faults = [("minimal", {"failure": False}), ("extra", {**snapshot, "extra": 0})]
            snapshot_faults.extend((f"missing-{key}", {name: value for name, value in snapshot.items() if name != key})
                                   for key in snapshot)
            for key in ("added", "filesAdded", "filesRemoved", "filesUnmatched", "filesUpdated",
                        "matched", "total", "unchecked", "unmatched", "updated"):
                snapshot_faults.extend((f"{key}-{value!r}", {**snapshot, key: value})
                                       for value in (True, -1, 1.5, "0", None, [], {}))
            for key in ("failure", "didUpdate"):
                snapshot_faults.extend((f"{key}-{value!r}", {**snapshot, key: value})
                                       for value in (0, 1, "false", None, [], {}))
            snapshot_faults.append(("failure-true", {**snapshot, "failure": True}))
            for key in ("filesRemovedList", "uncheckedKeysByFile"):
                snapshot_faults.extend((f"{key}-{value!r}", {**snapshot, key: value})
                                       for value in (None, "file", {}, [None], [1], [False], [[]], [{}]))
            snapshot_faults.extend((f"unchecked-entry-{value!r}", {**snapshot, "uncheckedKeysByFile": [value]})
                                   for value in ("file", {}, {"filePath": "file"}, {"keys": []},
                                                 {"filePath": "file", "keys": [], "extra": 0},
                                                 {"filePath": 1, "keys": []},
                                                 {"filePath": "file", "keys": "key"},
                                                 {"filePath": "file", "keys": None},
                                                 {"filePath": "file", "keys": {}},
                                                 {"filePath": "file", "keys": [None]},
                                                 {"filePath": "file", "keys": [1]},
                                                 {"filePath": "file", "keys": [False]},
                                                 {"filePath": "file", "keys": [{}]}))
            strict = report(strict_ids)
            main = report([main_id])
            config = root / ".tugling/pilot.json"
            config.parent.mkdir()
            config.write_text(json.dumps({"project": {"verification_budget_seconds": 900}}))
            output = root / "vitest-preflight.json"
            proof_path = root / "vitest-preflight-proof.json"
            def proof():
                return {"context": json.loads(json.dumps(context)), "started_at": 1000, "completed_at": 1500,
                        "report_sha256": native.hashlib.sha256(output.read_bytes()).hexdigest()}
            def reset(changed_report=None, change_proof=None):
                (root / "vitest-preflight-used.json").unlink(missing_ok=True)
                output.unlink(missing_ok=True)
                output.write_text(json.dumps(changed_report or strict))
                value = proof()
                if change_proof:
                    change_proof(value)
                proof_path.unlink(missing_ok=True)
                proof_path.write_text(json.dumps(value))
            with (patch.object(native, "ROOT", root), patch.object(native, "ARTIFACTS", root),
                  patch.object(native, "vitest_context", return_value=context), patch.object(native.time, "time", return_value=2)):
                for label, invalid_snapshot in snapshot_faults:
                    with self.subTest(snapshot=label), self.assertRaises(ValueError):
                        native.validate_vitest_phase_report({**strict, "snapshot": invalid_snapshot}, native.vitest_partition(inventory, True))
                reset({**strict, "snapshot": {"failure": False}})
                with self.assertRaises(ValueError):
                    native.strict_vitest_report(inventory, context)
                self.assertTrue(proof_path.is_file())
                self.assertEqual(native.vitest_partition(inventory, True)["vitest"], strict_ids)
                self.assertEqual(native.vitest_partition(inventory, False)["vitest"], [main_id])
                reset()
                self.assertEqual(native.strict_vitest_report(inventory, context)[0], strict)
                self.assertFalse(proof_path.exists())
                with self.assertRaises(FileNotFoundError):
                    native.strict_vitest_report(inventory, context)
                for label, change in (
                    ("source", lambda value: value["context"].update(source_sha256="other")),
                    ("revision", lambda value: value["context"].update(revision="other")),
                    ("attempt", lambda value: value["context"]["github"].update(GITHUB_RUN_ATTEMPT="2")),
                    ("coordinator", lambda value: value["context"]["coordinator"].update(pid=2)),
                    ("coordinator-start", lambda value: value["context"]["coordinator"].update(started="other")),
                    ("stale", lambda value: value.update(started_at=-901000, completed_at=-900000)),
                    ("future", lambda value: value.update(completed_at=3000)),
                    ("old-report", lambda value: value.update(started_at=1001)),
                    ("hash", lambda value: value.update(report_sha256="other")),
                ):
                    reset(change_proof=change)
                    with self.subTest(label=label), self.assertRaises(ValueError):
                        native.strict_vitest_report(inventory, context)
                for identities in (strict_ids[:-1], [*strict_ids, strict_ids[0]], [*strict_ids, main_id]):
                    reset(report(identities))
                    with self.subTest(identities=identities), self.assertRaises(ValueError):
                        native.strict_vitest_report(inventory, context)
                invalid = report(strict_ids)
                invalid["testResults"][0]["assertionResults"][0]["status"] = "pending"
                reset(invalid)
                with self.assertRaises(ValueError):
                    native.strict_vitest_report(inventory, context)
                invalid = report(strict_ids)
                invalid["success"] = False
                reset(invalid)
                with self.assertRaises(ValueError):
                    native.strict_vitest_report(inventory, context)
                reset()
                proof_path.unlink()
                proof_path.symlink_to(output)
                with self.assertRaises(ValueError):
                    native.strict_vitest_report(inventory, context)
                reset()
                extra_link = root / "linked-proof"
                os.link(proof_path, extra_link)
                with self.assertRaises(ValueError):
                    native.strict_vitest_report(inventory, context)
                extra_link.unlink()
                used = root / "vitest-preflight-used.json"
                reset()
                used.write_bytes(b"already claimed")
                with self.assertRaises(FileExistsError):
                    native.strict_vitest_report(inventory, context)
                self.assertEqual(used.read_bytes(), b"already claimed")

                node_cache_results = []
                execute_node = subprocess.run
                cache_probe = """
import { enableCompileCache, getCompileCacheDir, constants } from 'node:module';
import { spawnSync } from 'node:child_process';
const observe = () => ({
  disabled: enableCompileCache().status === constants.compileCacheStatus.DISABLED,
  directory: getCompileCacheDir() ?? null,
});
const direct = observe();
const child = spawnSync(process.execPath, ['--input-type=module', '-e',
  `import { enableCompileCache, getCompileCacheDir, constants } from 'node:module';
   console.log(JSON.stringify({
     disabled: enableCompileCache().status === constants.compileCacheStatus.DISABLED,
     directory: getCompileCacheDir() ?? null,
   }));`], { encoding: 'utf8' });
if (child.status !== 0 || child.stderr) process.exit(1);
console.log(JSON.stringify({ direct, child: JSON.parse(child.stdout) }));
"""
                for fault in ("none", "strict snapshot", "main timestamp", "main snapshot", "changed proof"):
                    def execute(command, **options):
                        if "env" in options:
                            seed = Path(options["env"]["KEEL_TEST_SQLITE_SNAPSHOT_ROOT"])
                            self.assertTrue(seed.is_dir())
                            if not node_cache_results:
                                probe = execute_node(["node", "--input-type=module", "-e", cache_probe],
                                                     env=options["env"], text=True, capture_output=True, timeout=5)
                                self.assertEqual(probe.returncode, 0, probe.stderr)
                                observed = json.loads(probe.stdout)
                                self.assertEqual(observed, {
                                    "direct": {"disabled": True, "directory": None},
                                    "child": {"disabled": True, "directory": None},
                                })
                                node_cache_results.append(observed)
                            self.assertNotIn("NODE_COMPILE_CACHE", options["env"])
                            fixture_store = options["env"].get("KEEL_TEST_POPULATED_MIGRATION_FIXTURES")
                            if fixture_store is not None:
                                fixture_root = Path(fixture_store)
                                self.assertTrue(fixture_root.is_dir())
                                self.assertFalse(fixture_root.is_relative_to(seed))
                        if "--reporter=json" in command:
                            path = Path(next(arg.split("=", 1)[1] for arg in command if arg.startswith("--outputFile=")))
                            first = path.name == "vitest-preflight.json"
                            value = report(strict_ids if first else [main_id], started=2000)
                            if fault == ("strict snapshot" if first else "main snapshot"):
                                value["snapshot"] = {"failure": False}
                            if not first and fault == "main timestamp":
                                value["startTime"] -= 1
                            if not first and fault == "changed proof":
                                used.write_bytes(used.read_bytes() + b" ")
                            path.write_text(json.dumps(value))
                        return subprocess.CompletedProcess(command, 0)
                    with (self.subTest(fault=fault),
                          patch.dict(os.environ, {**{key: value for key, value in os.environ.items()
                                                     if key != "KEEL_CI_NODE_CACHE_ROOT"},
                                                  "NODE_COMPILE_CACHE": str(root / "unowned-cache")}, clear=True),
                          patch.object(native.subprocess, "run", side_effect=execute)):
                        if fault == "strict snapshot":
                            with self.assertRaises(ValueError):
                                native.run_vitest("preflight", inventory)
                            self.assertEqual(proof_path.read_bytes(), b"")
                        else:
                            native.run_vitest("preflight", inventory)
                            if fault == "none":
                                native.run_vitest("vitest-main", inventory)
                                union = json.loads((root / "vitest.json").read_bytes())
                                native.validate_vitest_phase_report(union, inventory)
                                continue
                            with self.assertRaises(ValueError):
                                native.run_vitest("vitest-main", inventory)
                        self.assertEqual((root / "vitest.json").read_bytes(), b"")
                self.assertEqual(len(node_cache_results), 1)
                self.assertFalse((root / "unowned-cache").exists())
                merged = native.merge_vitest_reports(strict, main)
                native.compare_cases("vitest", native.vitest_cases(merged), inventory)
                self.assertEqual(merged["numPassedTests"], len(inventory["vitest"]))
                for identities in ([], [main_id, strict_ids[0]]):
                    with self.subTest(main=identities), self.assertRaises(ValueError):
                        native.compare_cases("vitest", native.vitest_cases(native.merge_vitest_reports(strict, report(identities))), inventory)
                for identities in ([main_id], [*strict_ids, main_id, main_id]):
                    with self.subTest(expected=identities), self.assertRaises(ValueError):
                        native.compare_cases("vitest", native.vitest_cases(merged), {**inventory, "vitest": identities})


    def test_native_playwright_removed_skipped_and_filtered_cases_fail_accounting(self):
        with tempfile.TemporaryDirectory(dir=pilot.ROOT / ".tugling/local") as temporary:
            root = Path(temporary)
            fixture = root / "fixture.ts"
            config = root / "config.cjs"
            report = root / "report.json"
            config.write_text("module.exports={captureGitInfo:{commit:false,diff:false},testDir:'.',"
                              "testMatch:'fixture.ts',workers:1,projects:[{name:'synthetic'}]};\n")
            prefix = "e2e/fixture.ts :: synthetic :: "
            args = ["node", str(pilot.ROOT / "node_modules/@playwright/test/cli.js"), "test", "--config", str(config),
                    "--reporter=json", f"--output={root / 'results'}"]
            env = {**os.environ, "PLAYWRIGHT_JSON_OUTPUT_FILE": str(report)}
            setup = "import {test,expect} from '@playwright/test';\n"
            fixture.write_text(setup + self.accounting_cases("test"))
            subprocess.run([*args, "--grep", "(kept|control|skipped)$"], cwd=pilot.ROOT,
                           capture_output=True, check=True, env=env)
            self.assert_rejected_cases("playwright", native.playwright_cases(json.loads(report.read_text())), prefix)

    def assert_rejected_cases(self, runner, observed, prefix):
        titles = ("removed", "skipped", "filtered")
        controls = [prefix + "kept", *(prefix + t + " control" for t in titles)]
        candidates = {prefix + t for t in titles}
        baseline = [case for case in observed if case[0] not in candidates]
        self.assertCountEqual(baseline, [(name, "passed") for name in controls])
        native.compare_cases(runner, baseline, {runner: controls, "exclusions": []})
        # Replace just one control at a time. Another missing or skipped
        # case must never mask a broken accounting check.
        for title in titles:
            identity = prefix + title
            fault = [case for case in observed if case[0] == identity]
            kept = [case for case in baseline if case[0] != identity + " control"]
            expected = [name for name in controls if name != identity + " control"]
            with self.subTest(title=title):
                if title == "removed":
                    self.assertEqual(fault, [])
                elif title == "skipped":
                    self.assertEqual(fault, [(identity, "skipped")])
                else:
                    self.assertIn(fault, ([], [(identity, "skipped")]))
                with self.assertRaises(ValueError):
                    native.compare_cases(runner, kept + fault, {runner: [*expected, identity], "exclusions": []})

    def test_parallel_python_cleanup_finishes_before_coordinator_exit(self):
        with tempfile.TemporaryDirectory() as root:
            scripts = Path(root) / "scripts"
            scripts.mkdir()
            runner = scripts / "pilot_native.py"
            runner.write_bytes(Path(native.__file__).read_bytes())
            for dependency in ("test-effectiveness.py", "ci-draft-plan.py"):
                (scripts / dependency).write_bytes(Path(native.__file__).with_name(dependency).read_bytes())
            for name in ("one", "two"):
                (scripts / f"{name}.py").write_text(
                    "import unittest\nclass Probe(unittest.TestCase):\n    def test_case(self): pass\n"
                )
            # The fixture has a new case unknown to the scheduler as well as
            # the filtered-run probes. All must run once, in separate processes.
            (scripts / "test_tugling_pilot.py").write_text(
                "import os, unittest\nfrom pathlib import Path\nclass NativeAccountingTests(unittest.TestCase):\n"
                "    def test_new(self): Path('main.pid').write_text(str(os.getpid()))\n"
                + "".join(f"    def {name}(self): Path('{name}.pid').write_text(str(os.getpid()))\n"
                          for name in sorted(native.PILOT_FAULT_PROBES | {native.PILOT_BROWSER_GUARD}))
            )
            probe = """
from pathlib import Path
import runpy
runner = runpy.run_path("scripts/pilot_native.py")
groups = [("one",), ("two",), ("test_tugling_pilot",)]
rows = runner["collect_python_observations"](groups)
faults = runner["PILOT_FAULT_PROBES"] | {runner["PILOT_BROWSER_GUARD"]}
expected = ["one.Probe.test_case", "two.Probe.test_case", "test_tugling_pilot.NativeAccountingTests.test_new",
            *("test_tugling_pilot.NativeAccountingTests." + name for name in sorted(faults))]
assert sorted((name, state) for name, state, _ in rows) == sorted((name, "passed") for name in expected)
assert len({Path(name + ".pid").read_text() for name in faults | {"main"}}) == 3
inventory = {"python": expected, "exclusions": []}
combined = []
for part in ("units", "browser"):
    cases = runner["collect_python_observations"](groups, part=part)
    observed = [(name, state) for name, state, _ in cases]
    runner["compare_cases"]("python", observed, runner["python_inventory"](inventory, part))
    combined.extend(observed)
runner["compare_cases"]("python", combined, inventory)
# A passing test in this private fixture must fail if explicitly selected
# for a control that never ran. Exercise the actual child result handler.
import hashlib, json, os
os.environ["KEEL_TEST_CHANGES"] = json.dumps({
    "sha": os.environ.get("GITHUB_SHA", "local"), "files": {},
    "cases": [hashlib.sha256(expected[0].encode()).hexdigest()],
})
try:
    runner["python_observations"](("one",))
except ValueError as error:
    assert str(error) == "Missing executed negative control in " + expected[0]
else:
    raise AssertionError("uncontrolled case accepted")
"""
            # Pipes would hide a lingering helper by waiting for its EOF.
            with tempfile.TemporaryFile() as output:
                process = subprocess.Popen([sys.executable, "-I", "-c", probe], cwd=root, start_new_session=True,
                                           stdout=output, stderr=output)
                try:
                    status = process.wait(timeout=10)
                    with self.assertRaises(ProcessLookupError):
                        os.killpg(process.pid, 0)
                    output.seek(0)
                    diagnostic = output.read().decode(errors="replace")
                    load("controls", "test-effectiveness.py").prove(
                        self, "A failed child is reported as successful",
                        "Real child execution checks partition accounting and process cleanup",
                        status, -signal.SIGTERM, lambda observed: self.assertEqual(observed, 0, diagnostic))
                finally:
                    if process.poll() is None or native.browser_process_group_alive(process.pid):
                        native.cleanup_browser_processes([process])

    def test_local_browsers_require_both_seed_and_checks_and_discard_failed_preparation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            prepared = root / ".keel-local" / "pilot-browser-seed"
            seal = prepared.with_suffix(".json")
            for failure in ("checks", "seed", "readback", None):
                launched = []

                def stage(command, *, start_new_session, cwd):
                    self.assertTrue(start_new_session)
                    self.assertEqual(cwd, root)
                    if command[1] == "-j3":
                        phase = "checks"
                        self.assertEqual(set(command[2:]), {"local-source", "local-pdf", "local-vitest", "local-guards"})
                        self.assertFalse(launched)
                    elif command[1] == "db-reset-e2e":
                        phase = "seed"
                        self.assertEqual(launched, ["checks"])
                        path = root / ".keel-local" / "e2e" / "v3" / "d1"
                        path.mkdir(parents=True)
                        (path / "store").write_bytes(b"synthetic")
                    else:
                        self.assertEqual(command[1], "db-check-e2e")
                        phase = "readback"
                    launched.append(phase)

                    def wait():
                        if phase == "checks":
                            native.validate_browser_seed_seal()
                        return int(failure == phase)

                    return Mock(args=command, wait=wait)

                with (self.subTest(failure=failure), patch.object(native, "ROOT", root),
                      patch.object(native, "BROWSER_SEED", prepared), patch.object(native, "BROWSER_SEED_SEAL", seal),
                      patch.object(native, "browser_seed_input_digest", return_value="b" * 64),
                      patch.object(native.subprocess, "Popen", side_effect=stage),
                      patch.object(native, "cleanup_browser_processes"),
                      patch.object(native, "run_suite") as run):
                    if failure:
                        with self.assertRaises(subprocess.CalledProcessError):
                            native.run_local_verification()
                        run.assert_not_called()
                    else:
                        run.side_effect = lambda _: native.validate_browser_seed_seal()
                        native.run_local_verification()
                        run.assert_called_once_with("playwright-prepared")
                    self.assertFalse(prepared.exists())
                    self.assertFalse(seal.exists())
                    self.assertFalse((root / ".keel-local/e2e").exists())

    def test_local_cancellation_stops_owned_groups_before_discarding_the_seed(self):
        # Use real process groups, a temporary makefile and a real sealed
        # fixture. Interrupt once during setup and once during the checks join.
        for stage, signum in (("setup", signal.SIGINT), ("join", signal.SIGTERM)):
            with self.subTest(stage=stage), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp).resolve()
                database = ".keel-local/e2e/v3/d1"
                seal = root / ".keel-local/pilot-browser-seed.json"
                seed = seal.with_suffix("")
                reset = ("echo $$$$ > reset; exec sleep 20" if stage == "setup"
                         else f"mkdir -p {database}; echo synthetic > {database}/store")
                (root / "Makefile").write_text(
                    "local-source:\n\t@echo $$$$ > worker; exec sleep 20\n"
                    "local-pdf local-vitest local-guards db-check-e2e:\n\t@true\n"
                    f"db-reset-e2e:\n\t@{reset}\n")
                code = f"""import sys
from pathlib import Path
sys.path.insert(0, {str(pilot.ROOT / 'scripts')!r})
import pilot_native as native
native.ROOT = native.ARTIFACTS = Path.cwd()
native.BROWSER_SEED = Path({str(seed)!r})
native.BROWSER_SEED_SEAL = Path({str(seal)!r})
native.browser_seed_input_digest = lambda: 'b' * 64
with native.native_lease('playwright'):
    native.run_local_verification()
"""
                with subprocess.Popen([sys.executable, "-I", "-c", code], cwd=root,
                                      stdout=subprocess.DEVNULL, stderr=subprocess.PIPE) as process:
                    try:
                        paths = [root / "worker", root / "reset" if stage == "setup" else seal]
                        deadline = time.monotonic() + 8
                        while not all(p.is_file() and p.stat().st_size for p in paths):
                            if process.poll() is not None or time.monotonic() >= deadline:
                                self.fail("local verification did not reach cancellation point")
                            time.sleep(0.02)
                        if stage == "join":
                            self.assertTrue(seed.is_dir())
                        workers = [int(p.read_text()) for p in paths if p != seal]
                        process.send_signal(signum)
                        _, stderr = process.communicate(timeout=8)
                        self.assertEqual(process.returncode, 128 + signum, stderr.decode())
                        for worker in workers:
                            with self.assertRaises(ProcessLookupError):
                                os.kill(worker, 0)
                        self.assertFalse(seed.exists())
                        self.assertFalse(seal.exists())
                        self.assertFalse((root / ".keel-local/e2e").exists())
                    finally:
                        if process.poll() is None:
                            process.kill()

    def test_browser_provisioning_releases_only_the_verified_wave(self):
        for failure in ("partial", "provision", None):
            with self.subTest(failure=failure), ExitStack() as cleanup:
                readers = {}
                def launch(fds):
                    descriptor, = fds
                    for lane in ("a", "b"):
                        readers[lane] = os.dup(descriptor)
                        cleanup.callback(os.close, readers[lane])
                        if failure == "partial":
                            return

                def verify():
                    self.assertEqual(set(readers), {"a", "b"})
                    self.assertFalse(select.select(list(readers.values()), [], [], 0)[0])
                    if failure:
                        raise ValueError("failed provision")

                provision = SimpleNamespace(result=verify)
                guard = Mock()
                with self.assertRaisesRegex(ValueError, "incomplete|failed provision") if failure else ExitStack():
                    native.launch_browser_hosts(launch, provision, ("a", "b"), readers, guard)
                if failure:
                    guard.assert_not_called()
                else:
                    guard.assert_called_once_with()
                for descriptor in readers.values():
                    os.set_blocking(descriptor, False)
                    self.assertEqual(os.read(descriptor, 1), b"" if failure else b"1")
                self.assertEqual(os.read(readers["a"], 1), b"")

    def test_live_guard_failure_blocks_browser_receipt(self):
        plan = native.load_module("ci-shards")
        inventory = json.loads(native.INVENTORY.read_text())
        guard, = native.python_inventory(inventory, "browser")["python"]
        for invalid in ([], [guard, guard]):
            with self.assertRaises(ValueError):
                native.python_inventory({"python": invalid, "exclusions": []}, "units")
        with self.assertRaises(ValueError):
            native.python_inventory({"python": [guard], "exclusions": [{"id": guard}]}, "browser")

        owner = plan.PYTHON_GUARD_HOST
        ready = threading.Event()
        def failed_probe(groups, *, part):
            self.assertTrue(ready.wait(5))
            return [(guard, "skipped", 0)]
        def completed_lanes(*args, **kwargs):
            kwargs["provision"].result()
            kwargs["start_guard"]()
            ready.set()
            return 0
        setup = SimpleNamespace(require_host_browser=Mock())
        # Even if the application lanes finish successfully first, a skipped
        # negative probe must fail the whole browser command.
        manifest = {"execution": {lane: {"workers": 1} for lane in plan.BROWSER_GROUPS[owner]}, "lanes": {}}
        with (tempfile.TemporaryDirectory() as temp,
              patch.object(native, "ARTIFACTS", Path(temp)),
              patch.object(native, "load_module", side_effect={
                  "ci-shards": plan, "ci-disposable-linux": setup,
              }.__getitem__),
              patch.object(native, "browser_manifest", return_value=manifest),
              patch.object(plan, "browser_shards", return_value={owner: {}}),
              patch.object(native, "collect_python_observations", side_effect=failed_probe),
              patch.object(native, "run_browser_lanes", side_effect=completed_lanes) as lanes):
            with self.assertRaisesRegex(ValueError, "unexpected_outcomes"):
                native.run_suite("playwright-prepared", shard=owner)
            self.assertTrue(ready.is_set())

            # The executor still joins the verifier on a failed launch.
            # A late success must never start a new live browser on teardown.
            aborted = threading.Event()
            def abort(*args, **kwargs):
                self.assertFalse(kwargs["provision"].done())
                aborted.set()
                raise RuntimeError("launch aborted")
            lanes.side_effect = abort
            setup.require_host_browser.side_effect = lambda group: self.assertTrue(aborted.wait(5))
            with patch.object(native, "run_python") as probe:
                with self.assertRaisesRegex(RuntimeError, "launch aborted"):
                    native.run_suite("playwright-prepared", shard=owner)
                probe.assert_not_called()

    def test_rejects_replacement_identity_duplicates_and_unexpected_success(self):
        inventory = {"python": ["accepted"], "exclusions": []}
        for observed in ([('replacement', 'passed')], [('accepted', 'passed')] * 2, [('accepted', 'skipped')]):
            with self.assertRaises(ValueError):
                native.compare_cases("python", observed, inventory)

        class BrokenCleanup(unittest.TestCase):
            def test_passes(self):
                pass

            @classmethod
            def tearDownClass(cls):
                raise RuntimeError("synthetic cleanup failure")

        with (patch.object(native, "load_module", return_value=SimpleNamespace(Case=BrokenCleanup)),
              patch("sys.stderr", new_callable=io.StringIO) as diagnostics):
            with self.assertRaisesRegex(ValueError, "native Python tests failed"):
                native.python_observations(("fixture",))
            self.assertIn("synthetic cleanup failure", diagnostics.getvalue())

        measured = unittest.FunctionTestCase(lambda: None)
        with patch.object(native.time, "monotonic_ns", side_effect=(1_000, 3_500)):
            result = unittest.TextTestRunner(stream=io.StringIO(), resultclass=native.AccountedResult).run(measured)
        self.assertEqual(result.observed, [(measured.id(), "passed")])
        self.assertEqual(result.durations_ms[measured.id()], 0.0025)

        decoder = load("case_timings", "ci-case-timings.py")
        identity = ("1" * 40, "321", "2")
        registry = {"python": ["fast", "slow", "excluded"], "exclusions": [
            {"runner": "python", "id": "excluded", "platforms": ["linux"]}]}
        records = [("slow", "passed", 2.5), ("fast", "passed", 0.0001), ("excluded", "skipped", None)]
        def encode(observed=records, source=registry):
            return native.timing_line("python", observed, source, *identity, "linux")
        def decode(lines, source=registry, revision=identity[0], attempt=identity[2]):
            return decoder.ranked_cases(lines, source, revision, identity[1], attempt, ("python",))
        line = encode()
        self.assertEqual(decode(["some native output", "2026-08-07T00:00:00Z " + line]),
                         [("python", "slow", "passed", 2500), ("python", "fast", "passed", 1),
                          ("python", "excluded", "excluded", None)])
        parts = [native.timing_line("python", part, registry, *identity, "linux", shard="split")
                 for part in [records[:1], records[1:]]]
        self.assertEqual(decode(parts), decode([line]))
        for incomplete in [parts[:1], parts + parts[:1], parts + [line]]:
            with self.assertRaises(ValueError):
                decode(incomplete)
        for invalid in ([("fast", "passed", 0)], [*records, records[0]],
                        [("slow", "passed", None), *records[1:]],
                        [("slow", "passed", float("nan")), *records[1:]],
                        [*records[:2], ("excluded", "passed", 0)]):
            with self.subTest(records=invalid), self.assertRaises(ValueError):
                encode(invalid)
        for lines in ([], [line, line], [line[:-1]], [line + "0"]):
            with self.subTest(lines=lines), self.assertRaises(ValueError):
                decode(lines)
        with self.assertRaises(ValueError):
            decode([line], revision="2" * 40)
        with self.assertRaises(ValueError):
            decode([line], attempt="3")
        with self.assertRaises(ValueError):
            decode([line], source={**registry, "python": list(reversed(registry["python"]))})

    def test_ci_selects_pr_head_and_keeps_privileged_actions_out(self):
        # Ordinary CI verifies the event merge candidate once; the manual probe
        # intentionally remains a separate exact-head experiment.
        workflow = (pilot.ROOT / ".github/workflows/native-verification.yml").read_text()
        ci = (pilot.ROOT / ".github/workflows/ci.yml").read_text()
        probe = (pilot.ROOT / ".github/workflows/tugling-pilot.yml").read_text()
        action = (pilot.ROOT / ".github/actions/verify-native-receipt/action.yml").read_text()
        post_merge = (pilot.ROOT / ".github/workflows/post-merge.yml").read_text()
        plan = json.loads((pilot.ROOT / ".tugling/pilot-verification.json").read_text())
        flows = {flow["id"]: flow for flow in plan["flows"]}
        self.assertIn("ref: ${{ github.sha }}", workflow)
        self.assertIn('test "$(git rev-parse HEAD)" = "$EXPECTED_SHA"', workflow)
        self.assertIn("runs-on: ubuntu-24.04", workflow)
        for entry in (workflow, probe):
            self.assertIn("run: python3 -I scripts/ci-disposable-linux.py", entry)
            self.assertLess(entry.index("run: python3 -I scripts/ci-disposable-linux.py"), entry.index("make pilot-verify"))
            self.assertNotIn("secrets.", entry)
            self.assertIn("persist-credentials: false", entry)
            self.assertIn("KEEL_SCREENSHOT_MODE: canonical", entry)
            self.assertIn("keel-gh-ubuntu24-x64-node26.15.1-pnpm11.9.0-parallel-v64", entry)
        environment = action.split("TUGLING_VERIFICATION_ENVIRONMENT: ", 1)[1].splitlines()[0]
        load("controls", "test-effectiveness.py").prove(
            self, "The receipt consumer accepts the previous Chromium environment",
            "The composite action supplies the environment to the receipt verifier",
            environment, "keel-gh-ubuntu24-x64-node26.15.1-pnpm11.9.0-parallel-v63",
            lambda value: self.assertEqual(value, "keel-gh-ubuntu24-x64-node26.15.1-pnpm11.9.0-parallel-v64"))
        self.assertEqual(workflow.count("make pilot-verify"), 1)
        isolated_browser = probe.split("      - name: Time the complete browser process\n", 1)[1].split("      - name:", 1)[0]
        self.assertIn("timeout-minutes: 5", isolated_browser)
        self.assertIn("if elapsed > 300:", isolated_browser)
        isolated_unit = probe.split("      - name: Diagnose the complete native unit inventory\n", 1)[1].split("      - name:", 1)[0]
        self.assertIn("if: ${{ inputs.isolated_unit }}", isolated_unit)
        self.assertIn("scripts/tugling-pilot.py unit-diagnostic", isolated_unit)
        complete_probe = " ".join(probe.split("      - name: Execute complete required gate on this revision\n", 1)[1].split("      - name: Prove", 1)[0].split())
        self.assertEqual(complete_probe.count("!inputs.regression_probe && !inputs.isolated_browser && !inputs.isolated_unit"), 2)
        self.assertIn("(inputs.isolated_browser && inputs.regression_probe) || (inputs.isolated_unit && (inputs.isolated_browser || inputs.regression_probe))", " ".join(probe.split()))
        self.assertIn("scripts/ci-verification.py publish", workflow)
        self.assertIn("forward_groups: true", ci)
        self.assertNotIn("forward_groups:", post_merge)
        self.assertIn("inputs.parallel && inputs.forward_groups && toJSON(jobs)", " ".join(workflow.split()))
        self.assertIn("!cancelled() && !(inputs.parallel && inputs.forward_groups)", workflow)
        self.assertIn("if: success() && needs.secret-scan.outputs.plan != ''", " ".join(ci.split()))
        self.assertIn("github.event_name == 'pull_request' && github.event.pull_request.draft", ci)
        self.assertIn("github.event.pull_request.base.ref == 'main'", ci)
        self.assertIn("github.event.pull_request.head.repo.full_name == github.repository", ci)
        self.assertIn("ready_for_review", ci)
        self.assertIn("converted_to_draft", ci)
        self.assertIn("uses: ./.github/workflows/native-verification.yml", post_merge)
        self.assertIn("NATIVE_RECEIPT: ${{ inputs.receipt }}", action)
        self.assertNotIn("download-artifact", action)
        self.assertIn("receipt: ${{ steps.receipt.outputs.receipt }}", workflow)
        self.assertNotIn("make pdf-sandbox-build", workflow)
        self.assertNotIn("make pdf-sandbox-build", probe)
        self.assertEqual(flows["pdf-sandbox-build"]["argv"], ["make", "pdf-sandbox-build"])
        self.assertEqual(flows["pdf-sandbox-build"]["timeout_seconds"], 1200)
        self.assertEqual(flows["pdf-sandbox-build"]["depends_on"], ["gate-and-artifact-integrity"])
        self.assertEqual(
            flows["pdf-isolation"]["depends_on"],
            ["gate-and-artifact-integrity", "pdf-sandbox-build", "provider-document-runtime", "source-quality"],
        )
        self.assertEqual(flows["provider-document-runtime"]["argv"], ["make", "provider-document-runtime-verify"])
        self.assertEqual(flows["provider-document-runtime"]["timeout_seconds"], 60)
        self.assertEqual(flows["provider-document-runtime"]["depends_on"], ["gate-and-artifact-integrity", "pdf-sandbox-build"])
        boundary = (pilot.ROOT / "scripts/provider-document-runtime-verify.ts").read_text()
        self.assertRegex(boundary, r"timeout: 50_000,\s+maxBuffer: 128 \* 1024")
        self.assertIn('resolve("scripts/test-support/provider-documents-runtime-smoke.ts")', boundary)
        self.assertEqual(
            flows["native-unit-and-cost"]["depends_on"],
            ["gate-and-artifact-integrity"],
        )
        flow_order = [flow["id"] for flow in plan["flows"]]
        self.assertLess(flow_order.index("compose-configuration"), flow_order.index("migration-and-seed"))
        self.assertLess(flow_order.index("native-unit-and-cost"), flow_order.index("pdf-sandbox-build"))
        self.assertLess(flow_order.index("native-unit-and-cost"), flow_order.index("migration-and-seed"))
        self.assertLess(flow_order.index("native-unit-and-cost"), flow_order.index("provider-document-runtime"))
        self.assertLess(flow_order.index("migration-and-seed"), flow_order.index("provider-document-runtime"))
        self.assertLess(flow_order.index("provider-document-runtime"), flow_order.index("pdf-isolation"))
        self.assertLess(flow_order.index("browser-workflows"), flow_order.index("pdf-isolation"))
        # Workspace builds consume source files, not lint/typecheck or D1 output.
        # Their prerequisites remain independently required for gate acceptance.
        self.assertEqual(flows["build-and-entry-budget"]["depends_on"], ["gate-and-artifact-integrity"])
        required = {flow for requirement in plan["requirements"] for flow in requirement["flows"]}
        self.assertTrue({"source-quality", "migration-and-seed", "build-and-entry-budget"} <= required)
        self.assertEqual(flows["migration-and-seed"]["argv"], ["python3", "-I", "scripts/pilot_native.py", "migration-seed"])
        self.assertEqual(flows["browser-fixture-preparation"]["depends_on"], ["migration-and-seed"])
        self.assertIn("provider-document-runtime", flows["browser-workflows"]["depends_on"])
        self.assertEqual(flows["browser-workflows"]["depends_on"],
                         ["browser-fixture-preparation", "build-and-entry-budget", "provider-document-runtime",
                          "source-quality", "native-unit-and-cost"])
        # The sole Chromium PDF integration finishes before UI workers start;
        # remaining PDF kernel/scanner probes cannot add a fifth browser worker.
        self.assertNotIn("pdf-isolation", flows["browser-workflows"]["depends_on"])
        self.assertEqual(flows["source-quality"]["depends_on"], ["gate-and-artifact-integrity"])
        self.assertEqual(flows["gate-and-artifact-integrity"]["argv"], ["python3", "-I", "scripts/pilot_native.py", "preflight"])
        self.assertEqual(flows["native-unit-and-cost"]["argv"], ["python3", "-I", "scripts/pilot_native.py", "vitest-main"])
        expected_commands = {
            'source-quality': (['make', '-j2', 'data-scan', 'format-check', 'lint-typecheck', 'd1-migration-check'], 600),
            'compose-configuration': (['docker', 'compose', 'config', '--quiet'], 30),
            'gate-and-artifact-integrity': (['python3', '-I', 'scripts/pilot_native.py', 'preflight'], 120),
            'native-unit-and-cost': (['python3', '-I', 'scripts/pilot_native.py', 'vitest-main'], 1500),
            'pdf-sandbox-build': (['make', 'pdf-sandbox-build'], 1200),
            'migration-and-seed': (['python3', '-I', 'scripts/pilot_native.py', 'migration-seed'], 300),
            'provider-document-runtime': (['make', 'provider-document-runtime-verify'], 60),
            'browser-fixture-preparation': (['python3', '-I', 'scripts/pilot_native.py', 'browser-fixture'], 300),
            'build-and-entry-budget': (['make', 'build'], 300),
            'browser-workflows': (['python3', '-I', 'scripts/pilot_native.py', 'playwright-prepared'], 300),
            'pdf-isolation': (['make', 'pdf-sandbox-verify'], 600),
        }
        self.assertEqual(flow_order, list(expected_commands))
        self.assertEqual({name: (flow["argv"], flow["timeout_seconds"]) for name, flow in flows.items()}, expected_commands)
        native.validate_preflight_dependencies(plan)
        for name in ("source-quality", "pdf-sandbox-build", "build-and-entry-budget"):
            invalid = json.loads(json.dumps(plan))
            next(flow for flow in invalid["flows"] if flow["id"] == name)["depends_on"] = []
            with self.subTest(ungated=name), self.assertRaises(ValueError):
                native.validate_preflight_dependencies(invalid)
        invalid = json.loads(json.dumps(plan))
        next(flow for flow in invalid["flows"] if flow["id"] == "pdf-isolation")["depends_on"].remove("source-quality")
        with self.assertRaisesRegex(ValueError, "source-quality"):
            native.validate_preflight_dependencies(invalid)
        for parent in ("source-quality", "native-unit-and-cost"):
            invalid = json.loads(json.dumps(plan))
            next(flow for flow in invalid["flows"] if flow["id"] == "browser-workflows")["depends_on"].remove(parent)
            with self.subTest(browser_overlap=parent), self.assertRaisesRegex(ValueError, parent):
                native.validate_preflight_dependencies(invalid)
        transitive = json.loads(json.dumps(plan))
        by_id = {flow["id"]: flow for flow in transitive["flows"]}
        by_id["compose-configuration"]["depends_on"] = ["source-quality"]
        by_id["pdf-isolation"]["depends_on"].remove("source-quality")
        by_id["pdf-isolation"]["depends_on"].append("compose-configuration")
        native.validate_preflight_dependencies(transitive)
        by_id["compose-configuration"]["depends_on"].append("compose-configuration")
        with self.assertRaisesRegex(ValueError, "cycle"):
            native.validate_preflight_dependencies(transitive)
        invalid_graphs = [None, {}, {"flows": []}, {"flows": [None]}, {"flows": [{"id": "x", "depends_on": [1]}]}]
        invalid = json.loads(json.dumps(plan)); invalid["flows"].append(invalid["flows"][0]); invalid_graphs.append(invalid)
        for parents in (["unknown"], ["gate-and-artifact-integrity"] * 2, ["source-quality"]):
            invalid = json.loads(json.dumps(plan)); invalid["flows"][0]["depends_on"] = parents; invalid_graphs.append(invalid)
        invalid = json.loads(json.dumps(plan))
        by_id = {flow["id"]: flow for flow in invalid["flows"]}
        by_id["compose-configuration"]["depends_on"] = ["build-and-entry-budget"]
        by_id["build-and-entry-budget"]["depends_on"] = ["compose-configuration"]
        invalid_graphs.append(invalid)
        for name in ("gate-and-artifact-integrity", "source-quality", "pdf-isolation", "native-unit-and-cost", "browser-workflows"):
            invalid = json.loads(json.dumps(plan)); invalid["flows"] = [flow for flow in invalid["flows"] if flow["id"] != name]; invalid_graphs.append(invalid)
        for index, invalid in enumerate(invalid_graphs):
            with self.subTest(graph=index), self.assertRaises(ValueError):
                native.validate_preflight_dependencies(invalid)
        self.assertEqual(plan["execution"]["max_parallel"], 3)
        config = json.loads((pilot.ROOT / ".tugling/pilot.json").read_text())
        self.assertEqual(config["project"]["verification_budget_seconds"], 900)
        self.assertLessEqual(
            sum(flow["timeout_seconds"] for flow in flows.values()), 7200
        )
        self.assertNotIn("pull_request:", probe)
        self.assertNotIn("merge_group:", probe)
        for duplicate in ("make check", "make e2e", "make db-verify", "make verify"):
            self.assertNotIn(duplicate, ci)
        for forbidden in ("sudo", "secrets.", "keel-deploy", "continue-on-error", "pull_request_target", "environment:"):
            self.assertNotIn(forbidden, workflow)




sampler = load("ci_sampler", "ci-resource-sampler.py")


class ResourceSamplerTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.proc = Path(self.temporary.name).resolve() / "proc"
        self.repo = Path(self.temporary.name).resolve() / "repo"
        self.source = Path(self.temporary.name).resolve() / "tugling"
        self.proc.mkdir()
        self.repo.mkdir()
        self.flows = {"unit": ["python3", "-I", "scripts/pilot_native.py", "vitest"],
                      "browser": ["make", "browser"]}
        self.coordinator = ["python3", "-I", str(self.source / "plugins/tugling/scripts/project_contract.py"),
                            "--repo", str(self.repo), "--config", ".tugling/pilot.json",
                            "--source-root", str(self.source), "--source-mode", "pinned", "--json", "--run-required"]
        (self.proc / "sys/kernel").mkdir(parents=True)
        (self.proc / "sys/kernel/sched_schedstats").write_text("1\n")
        self.process(10, 1, start=100)
        self.process(20, 10, start=110, argv=self.coordinator)
        self.process(30, 20, start=120, argv=self.flows["unit"], leader=True)

    def process(self, pid, parent, *, start=130, cpu=10, delay=100, argv=None, leader=False, cwd=None):
        directory = self.proc / str(pid)
        directory.mkdir(exist_ok=True)
        fields = ["S", str(parent), str(pid if leader else 30), str(pid if leader else 30)] + ["0"] * 20
        fields[11], fields[12], fields[19] = str(cpu), "0", str(start)
        # A comm may contain spaces and closing parentheses; fields follow the final ')'.
        (directory / "stat").write_text(f"{pid} (synthetic ) task) " + " ".join(fields))
        (directory / "cmdline").write_bytes(b"\0".join(x.encode() for x in (argv or ["worker"])) + b"\0")
        (directory / "schedstat").write_text(f"50 {delay} 3\n")
        (directory / "cwd").unlink(missing_ok=True)
        (directory / "cwd").symlink_to(cwd or self.repo)

    def observer(self, **kwargs):
        return sampler.FlowSampler(self.repo, self.source, self.flows, proc=self.proc,
                                   scope_pid=10, ticks_per_second=100, **kwargs)

    def test_main_emits_flow_diagnostics_without_changing_host_fields(self):
        import io
        from contextlib import redirect_stdout
        output = io.StringIO()
        host = {"time": 1, "cpu": [0] * 8, "memory_available_mib": 123}
        with patch.object(sampler, "sample", return_value=host), patch.object(sampler.time, "sleep", side_effect=StopIteration), redirect_stdout(output):
            with self.assertRaises(StopIteration):
                sampler.main()
        record = json.loads(output.getvalue().splitlines()[0])
        self.assertEqual(record["memory_available_mib"], 123)
        self.assertIn("flow_resources", record)
        self.assertEqual(sampler.INTERVAL_SECONDS, 5)
        self.assertEqual(sampler.MAX_DURATION_SECONDS, 1800)

    def test_attributes_only_owned_flow_ancestry_and_deltas(self):
        self.process(31, 30)
        self.process(32, 31, leader=True)  # A descendant may create a new session.
        self.process(40, 20, argv=self.flows["browser"], leader=True)
        self.process(41, 40)
        self.process(50, 1, argv=self.flows["unit"], leader=True)  # Unrelated invocation.
        self.process(70, 1, argv=self.coordinator)
        self.process(71, 70, argv=self.flows["unit"], leader=True)
        self.process(60, 20, argv=self.flows["unit"], leader=True, cwd=self.source)
        self.process(61, 31, argv=self.flows["browser"], leader=True)  # Same argv within unit stays unit.
        observer = self.observer()
        first = observer.collect()
        self.assertIsNone(first["flows"]["unit"]["cpu_delta_ns"])
        for pid, parent in ((30, 20), (31, 30), (32, 31), (40, 20), (41, 40), (61, 31)):
            self.process(pid, parent, start=120 if pid == 30 else 130, cpu=20, delay=150,
                         argv=self.flows["unit"] if pid == 30 else self.flows["browser"] if pid in (40, 61) else None,
                         leader=pid in (30, 32, 40, 61))
        result = observer.collect()["flows"]
        self.assertEqual(result["unit"]["observed_processes"], 4)
        self.assertEqual(result["unit"]["cpu_delta_ns"], 400_000_000)
        self.assertEqual(result["unit"]["main_thread_runqueue_delta_ns"], 200)
        self.assertEqual(result["browser"]["cpu_delta_ns"], 200_000_000)
        self.assertNotIn("synthetic", json.dumps(result))
        self.assertNotIn(str(self.repo), json.dumps(result))

    def test_pid_reuse_scope_reuse_and_counter_decreases_never_become_activity(self):
        self.process(31, 30)
        observer = self.observer()
        observer.collect()
        self.process(31, 30, start=999, cpu=1000, delay=1000)
        self.process(30, 20, start=120, cpu=1, delay=1, argv=self.flows["unit"], leader=True)
        result = observer.collect()["flows"]["unit"]
        self.assertIsNone(result["cpu_delta_ns"])
        self.assertIsNone(result["main_thread_runqueue_delta_ns"])
        self.assertEqual(result["new_processes"], 1)
        self.assertEqual(result["lost_processes"], 1)
        self.assertEqual(result["counter_resets"], 2)
        self.process(10, 1, start=9999)
        result = observer.collect()
        self.assertEqual(result["status"], "scope-unavailable")
        self.assertIsNone(result["flows"]["unit"]["cpu_delta_ns"])

    def test_missing_inaccessible_and_disabled_counters_are_not_zero(self):
        self.process(31, 30)
        observer = self.observer()
        observer.collect()
        (self.proc / "31/stat").unlink()
        original = sampler.read_bytes
        def denied(path, limit):
            if Path(path) == self.proc / "30/schedstat":
                raise PermissionError("synthetic denial")
            return original(path, limit)
        with patch.object(sampler, "read_bytes", side_effect=denied):
            result = observer.collect()
        self.assertGreaterEqual(result["read_errors"], 2)
        self.assertEqual(result["flows"]["unit"]["lost_processes"], 1)
        self.assertEqual(result["flows"]["unit"]["cpu_delta_ns"], 0)
        self.assertIsNone(result["flows"]["unit"]["main_thread_runqueue_delta_ns"])
        (self.proc / "sys/kernel/sched_schedstats").write_text("0\n")
        result = observer.collect()
        self.assertFalse(result["schedstats_enabled"])
        self.assertIsNone(result["flows"]["unit"]["main_thread_runqueue_delta_ns"])
        (self.proc / "sys/kernel/sched_schedstats").unlink()
        self.assertIsNone(observer.collect()["schedstats_enabled"])

    def test_rejects_identity_change_during_counter_read(self):
        observer = self.observer()
        original = sampler.read_bytes
        def reused(path, limit):
            data = original(path, limit)
            if Path(path) == self.proc / "30/schedstat":
                self.process(30, 20, start=999, cpu=999, argv=self.flows["unit"], leader=True)
            return data
        with patch.object(sampler, "read_bytes", side_effect=reused):
            result = observer.collect()
        self.assertEqual(result["flows"]["unit"]["observed_processes"], 0)
        self.assertGreater(result["read_errors"], 0)

    def test_120_process_scale_and_explicit_discovery_tracking_and_byte_bounds(self):
        for pid in range(100, 220):
            self.process(pid, 30)
        observer = self.observer()
        original = sampler.read_bytes
        with patch.object(sampler, "read_bytes", wraps=original) as reads:
            first = observer.collect()
        self.assertEqual(first["flows"]["unit"]["observed_processes"], 121)
        self.assertLessEqual(reads.call_count, 385)
        self.assertLessEqual(len(json.dumps(first)), 4096)
        second = observer.collect()
        self.assertEqual(second["flows"]["unit"]["cpu_delta_processes"], 121)
        self.assertEqual(second["flows"]["unit"]["cpu_delta_ns"], 0)
        with patch.object(sampler, "MAX_TRACKED", 100):
            capped = self.observer().collect()
        self.assertTrue(capped["tracking_limited"])
        self.assertEqual(capped["flows"]["unit"]["observed_processes"], 100)
        with patch.object(sampler, "MAX_PIDS", 50):
            capped = self.observer().collect()
        self.assertTrue(capped["discovery_limited"])
        self.assertLessEqual(capped["pids_examined"], 50)
        with patch.object(sampler, "MAX_ENTRIES", 5):
            self.assertTrue(self.observer().collect()["discovery_limited"])
        (self.proc / "30/cmdline").write_bytes(b"x" * (sampler.MAX_CMD_BYTES + 1))
        self.assertEqual(self.observer().collect()["flows"]["unit"]["observed_processes"], 0)

    def test_wrong_coordinator_cycles_depth_and_parent_start_order_are_excluded(self):
        self.process(20, 10, start=110, argv=["python3", "other.py"])
        self.assertEqual(self.observer().collect()["flows"]["unit"]["observed_processes"], 0)
        self.process(20, 10, start=110, argv=self.coordinator)
        self.process(31, 32)
        self.process(32, 31)
        self.process(33, 30, start=50)  # Child predates the observed parent: PID reuse.
        result = self.observer().collect()
        self.assertEqual(result["flows"]["unit"]["observed_processes"], 1)
        with patch.object(sampler, "MAX_DEPTH", 1):
            result = self.observer().collect()
        self.assertEqual(result["flows"]["unit"]["observed_processes"], 0)
        self.assertGreater(result["ancestry_incomplete"], 0)

    def test_shared_ownership_rechecks_remain_bounded_and_invalidate_all_flows(self):
        self.process(40, 20, argv=self.flows["browser"], leader=True)
        observer = self.observer()
        original = sampler.read_stat
        counts = {}
        def inspect(proc, pid):
            counts[pid] = counts.get(pid, 0) + 1
            result = original(proc, pid)
            if pid == 20 and counts[pid] == 2:
                result["start"] += 1  # Shared coordinator reused at final validation.
            return result
        with patch.object(sampler, "read_stat", side_effect=inspect):
            result = observer.collect()
        self.assertEqual(counts[20], 2)  # Initial discovery, one shared final read.
        self.assertEqual(counts[10], 2)
        self.assertEqual(result["flows"]["unit"]["observed_processes"], 0)
        self.assertEqual(result["flows"]["browser"]["observed_processes"], 0)
        self.assertGreater(result["read_errors"], 0)

    def test_bounded_direct_reads_complete_short_reads_and_always_close(self):
        # Procfs reads can be short; the byte cap and close apply on every outcome.
        path = self.proc / "bounded-read"
        path.write_bytes(b"1 2")
        with patch.object(sampler.os, "open", return_value=42) as opened, patch.object(sampler.os, "read", side_effect=[b"1", b" 2", b""]) as reads, patch.object(sampler.os, "close") as closed:
            self.assertEqual(sampler.read_bytes(path, 8), b"1 2")
            opened.assert_called_once()
            self.assertEqual([call.args[1] for call in reads.call_args_list], [9, 8, 6])
            closed.assert_called_once_with(42)
        with patch.object(sampler.os, "open", return_value=43), patch.object(sampler.os, "read", return_value=b"1234"), patch.object(sampler.os, "close") as closed:
            with self.assertRaisesRegex(ValueError, "byte bound"):
                sampler.read_bytes(path, 3)
            closed.assert_called_once_with(43)
        with patch.object(sampler.os, "open", return_value=44), patch.object(sampler.os, "read", side_effect=PermissionError("synthetic")), patch.object(sampler.os, "close") as closed:
            with self.assertRaises(PermissionError):
                sampler.read_bytes(path, 8)
            closed.assert_called_once_with(44)
        with patch.object(sampler.os, "open", side_effect=PermissionError("synthetic")), patch.object(sampler.os, "close") as closed:
            with self.assertRaises(PermissionError):
                sampler.read_bytes(path, 8)
            closed.assert_not_called()

    def test_flow_map_validation_and_unobserved_flow_are_explicit(self):
        for invalid in ({}, {"bad/name": ["make"]}, {"unit": []}, {"unit": [1]},
                        {"unit": ["x" * 8193]}, {str(n): ["make"] for n in range(33)}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                sampler.FlowSampler(self.repo, self.source, invalid, proc=self.proc, scope_pid=10)
        result = self.observer().collect()["flows"]["browser"]
        self.assertEqual(result["observed_processes"], 0)
        self.assertIsNone(result["cpu_delta_ns"])
        self.assertIsNone(result["main_thread_runqueue_delta_ns"])


if __name__ == "__main__":
    unittest.main()

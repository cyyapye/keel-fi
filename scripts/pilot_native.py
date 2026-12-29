#!/usr/bin/env python3
"""Run Keel's native suites with complete, reviewed case accounting."""

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, ExitStack, nullcontext
from datetime import datetime
import errno
import fcntl
import hashlib
import importlib.util
import json
import math
import os
import re
import runpy
from pathlib import Path
import signal
import shutil
import socket
import sqlite3
import stat
import subprocess
import sys
import time
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent.parent
INVENTORY = ROOT / ".tugling/pilot-cases.json"
ARTIFACTS = ROOT / ".tugling/local/pilot"
SHARED_MEMORY = Path("/dev/shm")
PYTHON_GROUPS = (
    ("test_tugling_pilot",),
    ("test_agent_context", "test_linux_test_run", "test_ci_diagnostics", "test_ci_verification", "test_effectiveness",
     "test_security_review", "test_security_images", "test_security_release"),
    ("test_pdf_sandbox_owner", "pdf-sandbox-refresh.test", "pdf-sandbox-publication-lock.test"),
)
# These runner fault probes use private temporary projects and reports.
# The Chromium guard also owns a private checkout. Its browser must never
# share the process that exercises cancellation and process-group cleanup.
PILOT_BROWSER_GUARD = "test_mocked_browser_guard_rejects_unknown_reads_and_unexpected_writes"
PILOT_FAULT_PROBES = frozenset({
    "test_native_vitest_removed_skipped_and_filtered_cases_fail_accounting",
    "test_native_playwright_removed_skipped_and_filtered_cases_fail_accounting",
})
BROWSER_LANES = ("mocked", "mocked-development", "stateful-development", "stateful-a", "stateful-b",
                 "stateful-legal", "stateful-source", "stateful-carry", "catalogue", "sessions")
BROWSER_MAX_ACTIVE_WORKERS = 4
BROWSER_RUNTIME = ROOT / ".keel-local/e2e-lanes"
BROWSER_SEED = ROOT / ".keel-local/pilot-browser-seed"
BROWSER_SEED_SEAL = ROOT / ".keel-local/pilot-browser-seed.json"
STRICT_VITEST_FILES = (
    "scripts/runtime-work-inventory.test.ts",
    "packages/database/src/cash-accounts.test.ts",
    "apps/api/src/position-routes.test.ts",
    "scripts/provider-agent-usage.test.ts",
    "packages/database/src/exposures.test.ts",
    "packages/database/src/manual-holdings-migration.test.ts",
    "scripts/seed-scenarios.test.ts",
    "packages/database/src/price-proxies.test.ts",
    "scripts/public-company-worker-runtime.test.ts",
    "packages/database/src/provider-portfolio-agent.test.ts",
    # The real catalogue bundle has a five-second deadline. Keep its TS
    # graph walk and esbuild off the host running Wrangler and builds.
    "scripts/ui-guide.test.ts",
)


@contextmanager
def native_lease(runner):
    # Suites have disjoint reports/runtime roots. Serialize the same suite,
    # while allowing the reviewed dependency scheduler to overlap other suites.
    path = ARTIFACTS / f".{runner}.lease"
    with os.fdopen(os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600), "a") as lease:
        info = os.fstat(lease.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1:
            raise ValueError("native suite lease must be an owned regular file")
        fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        current = path.stat(follow_symlinks=False)
        if (current.st_dev, current.st_ino) != (info.st_dev, info.st_ino):
            raise ValueError("native suite lease changed during acquisition")
        yield


def native_lease_name(runner):
    if runner in ("migration-seed", "browser-fixture", "playwright", "playwright-prepared", "local-verify"):
        return "playwright"
    if runner in ("preflight", "vitest-main"):
        return "vitest"
    return runner


def prepare_report(path):
    if path.is_symlink():
        raise ValueError("native reports must not follow symlinks")
    path.unlink(missing_ok=True)
    os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600))


def merge_browser_reports(reports, required=BROWSER_LANES):
    if set(reports) != set(required):
        raise ValueError("browser reports must contain every required lane exactly once")
    ordered = [reports[lane] for lane in required]
    starts = [datetime.fromisoformat(report["stats"]["startTime"].replace("Z", "+00:00"))
              for report in ordered]
    start = min(starts)
    duration = max(
        (started - start).total_seconds() * 1_000 + report["stats"]["duration"]
        for started, report in zip(starts, ordered)
    )
    return {
        "kind": "keel-browser-lanes",
        "lanes": [{"id": lane, "config": reports[lane].get("config"), "stats": reports[lane]["stats"]}
                  for lane in required],
        "suites": [suite for report in ordered for suite in report["suites"]],
        "errors": [error for report in ordered for error in report["errors"]],
        "stats": {
            "startTime": min(report["stats"]["startTime"] for report in ordered),
            "duration": duration,
            **{key: sum(report["stats"][key] for report in ordered)
               for key in ("expected", "skipped", "unexpected", "flaky")},
        },
        "totalWorkDuration": sum(report["stats"]["duration"] for report in ordered),
    }


def check_browser_lane(lane, report, files, inventory, execution, *, hosted=False):
    if hosted and report["config"].get("metadata", {}).get("browserProvisioned") is not True:
        raise ValueError("missing browser provisioning evidence")
    expected_workers = execution[lane]["workers"]
    if report["config"]["workers"] != expected_workers:
        raise ValueError(f"{lane} browser lane used an unexpected worker count")
    prefixes = {f"e2e/{file}" for file in files}
    subset = [identity for identity in inventory["playwright"]
              if identity.split(" :: ", 1)[0] in prefixes]
    compare_cases("playwright", playwright_cases(report),
                  {"playwright": subset, "exclusions": [entry for entry in inventory["exclusions"]
                                                         if entry["id"] in subset]})


def validate_browser_execution(lanes, execution, schedule):
    if (set(lanes) != set(BROWSER_LANES) or set(execution) != set(BROWSER_LANES)
            or set(schedule) != set(BROWSER_LANES)):
        raise ValueError("browser lane manifest differs from the required execution plan")
    for lane, dependencies in schedule.items():
        if not isinstance(dependencies, list):
            raise ValueError(f"{lane} browser dependencies must be a list")
        if lane in dependencies:
            raise ValueError(f"{lane} browser lane cannot depend on itself")
        if any(dependency not in schedule for dependency in dependencies):
            raise ValueError(f"{lane} browser lane has an unknown dependency")

    visiting = set()
    visited = set()
    def visit(lane):
        if lane in visiting:
            raise ValueError("browser lane schedule must be acyclic")
        if lane in visited:
            return
        visiting.add(lane)
        for dependency in schedule[lane]:
            visit(dependency)
        visiting.remove(lane)
        visited.add(lane)
    for lane in BROWSER_LANES:
        visit(lane)

    expected_schedule = {
        "mocked": [],
        "mocked-development": ["stateful-development"],
        "stateful-development": [],
        "stateful-a": ["mocked", "stateful-development"],
        "stateful-legal": ["catalogue"],
        "catalogue": [],
        "stateful-b": [],
        "stateful-source": ["stateful-b"],
        "sessions": ["mocked-development"],
        "stateful-carry": ["stateful-b", "stateful-source", "stateful-development"],
    }
    if schedule != expected_schedule:
        raise ValueError("browser lane dependencies differ from the reviewed four-slot schedule")
    ports = []
    expected = {
        "mocked": ("mocked", "production"),
        "catalogue": ("mocked", "production"),
        "sessions": ("standalone", "none"),
        "mocked-development": ("mocked", "production"),
        "stateful-development": ("stateful", "development"),
        "stateful-a": ("stateful", "production"),
        "stateful-b": ("stateful", "production"),
        "stateful-legal": ("stateful", "production"),
        "stateful-source": ("stateful", "production"),
        "stateful-carry": ("stateful", "production"),
    }
    for lane in BROWSER_LANES:
        config = execution[lane]
        if "peer" in config:
            raise ValueError("only the hosted scheduler can assign a browser peer")
        expected_server, expected_frontend = expected[lane]
        if (config["server"], config["frontend"], config["workers"]) != (
                expected_server, expected_frontend, 1):
            raise ValueError(f"{lane} browser lane exceeds its reviewed resource budget")
        if expected_server == "standalone":
            if config["webPort"] is not None or config["apiPort"] is not None:
                raise ValueError("standalone browser probes must not allocate servers")
            continue
        lane_ports = [config["webPort"]]
        if expected_server == "stateful":
            lane_ports.append(config["apiPort"])
        elif config["apiPort"] is not None:
            raise ValueError("mocked browser lane must not allocate an API server")
        if any(not isinstance(port, int) or port < 31_000 or port >= 32_768 for port in lane_ports):
            raise ValueError(f"{lane} browser lane uses an unsafe port")
        ports.extend(lane_ports)
    if len(ports) != len(set(ports)):
        raise ValueError("browser lanes must use distinct runtime ports")
    initial_workers = sum(execution[lane]["workers"] for lane in BROWSER_LANES
                          if not schedule[lane])
    if initial_workers > BROWSER_MAX_ACTIVE_WORKERS:
        raise ValueError("browser lane schedule exceeds four active workers")
    return ports


def ready_browser_lanes(started, completed, schedule):
    return [lane for lane in BROWSER_LANES
            if lane not in started and set(schedule[lane]).issubset(completed)]


def active_browser_workers(processes, execution):
    return sum(execution[lane]["workers"] for lane, process in processes.items()
               if process.poll() is None)


def check_host_browser_ports():
    ports = validate_browser_execution(**browser_manifest())
    low, high = map(int, Path("/proc/sys/net/ipv4/ip_local_port_range").read_text().split())
    if not 0 < low <= high <= 65535 or any(low <= port <= high for port in ports):
        raise ValueError("invalid or overlapping ephemeral port range")
    assert_browser_ports_available(ports)
    print(f"Checked {len(ports)} browser ports outside ephemeral range {low}-{high}")


def assert_browser_ports_available(ports):
    sockets = []
    try:
        for port in ports:
            listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            sockets.append(listener)
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            listener.bind(("127.0.0.1", port))
            listener.listen(1)
    except OSError as error:
        raise ValueError(f"browser runtime port {port} is unavailable") from error
    finally:
        for listener in sockets:
            listener.close()


def validate_owned_browser_path(path, label, *, recursive=False, allow_missing=False):
    if path.resolve() != path:
        raise ValueError(f"{label} must not follow symlinks")
    if not path.exists():
        if allow_missing:
            return
        raise ValueError(f"{label} must exist")
    candidates = [path, *path.rglob("*")] if recursive else [path]
    for candidate in candidates:
        info = candidate.lstat()
        regular = stat.S_ISREG(info.st_mode) and info.st_nlink == 1
        if info.st_uid != os.geteuid() or not (stat.S_ISDIR(info.st_mode) or regular):
            raise ValueError(f"{label} must contain only owned directories and single-link regular files")


def remove_browser_profiles():
    local = ROOT / ".keel-local"
    validate_owned_browser_path(local, "browser profile parent", allow_missing=True)
    validate_owned_browser_path(BROWSER_RUNTIME, "browser runtime profiles",
                                recursive=True, allow_missing=True)
    if BROWSER_RUNTIME.exists():
        shutil.rmtree(BROWSER_RUNTIME)


def browser_seed_input_digest():
    files = [
        ROOT / "Makefile",
        ROOT / "package.json",
        ROOT / "pnpm-lock.yaml",
        ROOT / "pnpm-workspace.yaml",
        ROOT / "tsconfig.json",
        ROOT / "tsconfig.base.json",
        ROOT / "apps/api/package.json",
        ROOT / "apps/api/tsconfig.json",
        ROOT / "apps/api/wrangler.jsonc",
        ROOT / "scripts/check-toolchain.mjs",
        ROOT / "scripts/pilot_native.py",
        ROOT / "scripts/ci-parallel.py",
        ROOT / "scripts/ci-shards.py",
        ROOT / "scripts/ci-disposable-linux.py",
        ROOT / "scripts/ci-web-build.py",
        ROOT / "scripts/ci-pdf-images.py",
        ROOT / ".github/workflows/native-verification.yml",
        ROOT / ".github/actions/prepare-scoped-workspace/action.yml",
        ROOT / ".github/actions/setup-verification-tools/action.yml",
        ROOT / "scripts/reset-e2e-state.mjs",
        ROOT / "scripts/local-seed-scenarios.ts",
        ROOT / "scripts/ci-browser-seed.ts",
        ROOT / "packages/database/seed/synthetic.sql",
        ROOT / "packages/database/seed/scenarios/default.sql",
        *sorted((ROOT / "packages/database/migrations").glob("*.sql")),
    ]
    digest = hashlib.sha256()
    for path in files:
        if path.resolve() != path or not path.is_file() or path.is_symlink():
            raise ValueError("browser seed inputs must be regular repository files")
        digest.update(path.relative_to(ROOT).as_posix().encode())
        digest.update(b"\0")
        digest.update(path.read_bytes())
        digest.update(b"\0")
    return digest.hexdigest()


def browser_seed_tree_digest(path):
    digest = hashlib.sha256()
    files = sorted(candidate for candidate in path.rglob("*") if candidate.is_file())
    for candidate in files:
        digest.update(candidate.relative_to(path).as_posix().encode())
        digest.update(b"\0")
        digest.update(candidate.read_bytes())
        digest.update(b"\0")
    return digest.hexdigest(), len(files)


def remove_browser_seed():
    local = ROOT / ".keel-local"
    validate_owned_browser_path(local, "browser seed parent", allow_missing=True)
    validate_owned_browser_path(BROWSER_SEED, "prepared browser seed",
                                recursive=True, allow_missing=True)
    validate_owned_browser_path(BROWSER_SEED_SEAL, "browser seed seal",
                                allow_missing=True)
    if BROWSER_SEED.exists():
        shutil.rmtree(BROWSER_SEED)
    BROWSER_SEED_SEAL.unlink(missing_ok=True)


def write_browser_seed_seal():
    seed_digest, file_count = browser_seed_tree_digest(BROWSER_SEED)
    seal = {
        "schemaVersion": 1,
        "seedPath": BROWSER_SEED.relative_to(ROOT).as_posix(),
        "inputSha256": browser_seed_input_digest(),
        "seedSha256": seed_digest,
        "fileCount": file_count,
    }
    if BROWSER_SEED_SEAL.resolve() != BROWSER_SEED_SEAL or BROWSER_SEED_SEAL.is_symlink():
        raise ValueError("browser seed seal must not follow symlinks")
    BROWSER_SEED_SEAL.unlink(missing_ok=True)
    descriptor = os.open(
        BROWSER_SEED_SEAL,
        os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
        0o600,
    )
    with os.fdopen(descriptor, "w") as output:
        json.dump(seal, output, sort_keys=True)
        output.write("\n")


def validate_browser_seed_seal():
    validate_owned_browser_path(BROWSER_SEED, "prepared browser seed", recursive=True)
    validate_owned_browser_path(BROWSER_SEED_SEAL, "browser seed seal")
    try:
        seal = json.loads(BROWSER_SEED_SEAL.read_text())
    except json.JSONDecodeError as error:
        raise ValueError("browser seed seal is invalid") from error
    seed_digest, file_count = browser_seed_tree_digest(BROWSER_SEED)
    expected = {
        "schemaVersion": 1,
        "seedPath": BROWSER_SEED.relative_to(ROOT).as_posix(),
        "inputSha256": browser_seed_input_digest(),
        "seedSha256": seed_digest,
        "fileCount": file_count,
    }
    if seal != expected:
        raise ValueError("browser seed seal does not match the verified fixture")


def browser_database_digest(base):
    # Compare the actual closed D1 databases across hosts. Ignore only the
    # migration clock and whitespace in the CLI's bookkeeping DDL. Application
    # schema, storage classes, source rows, sequences and migration order count.
    files = [p for p in (base / "v3/d1").glob("*/*.sqlite") if p.name != "metadata.sqlite"]
    if len(files) != 1 or not re.fullmatch(r"[a-f0-9]{64}\.sqlite", files[0].name):
        raise ValueError("expected one local browser D1 database")
    db = sqlite3.connect(files[0].as_uri() + "?mode=ro", uri=True)
    digest = hashlib.sha256()
    try:
        catalog = db.execute("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").fetchall()
        if not any(name == "d1_migrations" for _, name, _, _ in catalog):
            raise ValueError("browser D1 missing migration history")
        for kind, name, table, sql in catalog:
            if name == "d1_migrations" and kind == "table":
                sql = "".join(sql.split())
            digest.update(repr((kind, name, table, sql)).encode() + b"\n")
            if kind == "table":
                columns = "id, name" if name == "d1_migrations" else "*"
                quoted = name.replace('"', '""')
                for row in db.execute(f'SELECT {columns} FROM "{quoted}"'):
                    digest.update(repr(row).encode() + b"\n")
        return digest.hexdigest()
    finally:
        db.close()


def prepare_browser_seed(shard=None, *, reference=None, local_run=None):
    local = ROOT / ".keel-local"
    base = local / "e2e"
    validate_owned_browser_path(local, "browser profile parent", allow_missing=True)
    validate_owned_browser_path(base, "verified browser seed", recursive=True, allow_missing=True)
    remove_browser_seed()
    if base.exists():
        shutil.rmtree(base)
    base.mkdir(parents=True, mode=0o700)
    # Replay every migration and the canonical synthetic readback once. Wrangler
    # has exited before copying; browser lanes receive independent mutable state.
    if reference is not None and shard is not None:
        raise ValueError("a scoped reference cannot replace a native shard")
    if local_run is not None:
        # Run the existing Wrangler migrations and seed only against the
        # isolated E2E directory. Never reset the developer's scenario.
        local_run(["make", "db-reset-e2e"])
    elif reference is not None or (shard is not None and shard in load_module("ci-shards").FAST_SEED):
        subprocess.run(["node", "--import", "tsx", "scripts/ci-browser-seed.ts", str(base)], cwd=ROOT, check=True)
    else:
        subprocess.run(["node", "--import", "tsx", "scripts/local-seed-scenarios.ts", "verify-ci", "default"], cwd=ROOT, check=True)
    validate_owned_browser_path(local, "browser profile parent")
    validate_owned_browser_path(base / "v3" / "d1", "verified base D1 state", recursive=True)
    # Keep the independent browser binding/readback check, without replaying the
    # same migrations a second time. Explicit persistence cannot inherit an override.
    readback = ["make", "db-check-e2e", "E2E_PERSIST_TO=.keel-local/e2e"]
    if local_run is not None:
        local_run(readback)
    else:
        subprocess.run(readback, cwd=ROOT, check=True)
    validate_owned_browser_path(base, "verified browser seed", recursive=True)
    if reference is not None and browser_database_digest(base) != reference:
        raise ValueError("fresh browser fixture differs from the verified CLI reference")
    if shard is not None:
        with (ARTIFACTS / "browser-db.sha256").open("x") as output:
            output.write(browser_database_digest(base))
    base.rename(BROWSER_SEED)
    write_browser_seed_seal()
    validate_browser_seed_seal()


def copy_browser_profiles(execution, base):
    validate_owned_browser_path(base, "verified browser seed", recursive=True)
    remove_browser_profiles()
    BROWSER_RUNTIME.mkdir(mode=0o700)
    for lane in BROWSER_LANES:
        if lane not in execution:
            continue
        if execution[lane]["server"] == "stateful":
            shutil.copytree(base, BROWSER_RUNTIME / lane)
        else:
            (BROWSER_RUNTIME / lane).mkdir(mode=0o700)


def prepare_browser_profiles(execution, *, prepared=False):
    if prepared:
        validate_browser_seed_seal()
        copy_browser_profiles(execution, BROWSER_SEED)
        remove_browser_seed()
        return
    local = ROOT / ".keel-local"
    base = local / "e2e"
    validate_owned_browser_path(local, "browser profile parent", allow_missing=True)
    validate_owned_browser_path(base, "verified browser seed",
                                recursive=True, allow_missing=True)
    remove_browser_profiles()
    subprocess.run(["make", "db-verify-e2e"], cwd=ROOT, check=True)
    validate_owned_browser_path(local, "browser profile parent")
    validate_owned_browser_path(base, "verified browser seed", recursive=True)
    copy_browser_profiles(execution, base)


def browser_process_group_alive(pid):
    try:
        os.killpg(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def cleanup_browser_processes(processes):
    processes = tuple(processes)
    permission_errors = []
    for process in processes:
        try:
            # Playwright handles SIGINT by running task teardown, which owns its
            # detached webServer process group. SIGTERM skips that teardown.
            os.killpg(process.pid, signal.SIGINT)
        except ProcessLookupError:
            pass
        except PermissionError as error:
            permission_errors.append(error)
    # Complete before Tugling's outer three-second process-group deadline.
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        # Reap exited leaders so Darwin does not retain a zombie process group
        # that reports EPERM even after Playwright finished its owned teardown.
        for process in processes:
            process.poll()
        if not any(browser_process_group_alive(process.pid) for process in processes):
            break
        time.sleep(0.05)
    for process in processes:
        process.poll()
        if browser_process_group_alive(process.pid):
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            except PermissionError as error:
                permission_errors.append(error)
        try:
            process.wait(timeout=1)
        except subprocess.TimeoutExpired:
            pass
        process.poll()
    remaining = sorted({
        process.pid for process in processes
        if browser_process_group_alive(process.pid)
    })
    if remaining or permission_errors:
        message = (
            "browser process cleanup could not prove every owned group stopped"
            + (f": {remaining}" if remaining else "")
        )
        if permission_errors:
            raise ValueError(message) from permission_errors[0]
        raise ValueError(message)


def owned_browser_profiles(lane, execution):
    # The second server belongs to the same Playwright process. Reserve its
    # profile and check both of its ports before accepting that process's exit.
    peer = execution[lane].get("peer")
    return (lane, peer) if peer else (lane,)


def browser_lane_ports(lane, execution):
    return [execution[profile][key] for profile in owned_browser_profiles(lane, execution)
            for key in ("webPort", "apiPort") if execution[profile][key] is not None]


def wait_for_browser_lane_teardown(lane, process, execution, timeout_seconds=5):
    process.wait(timeout=1)
    ports = browser_lane_ports(lane, execution)
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        if not browser_process_group_alive(process.pid):
            try:
                assert_browser_ports_available(ports)
                return
            except ValueError:
                pass
        time.sleep(0.05)
    raise ValueError(f"{lane} browser lane did not release its owned runtime")


def release_browser_lane(lane, processes, execution, timeout_seconds=5):
    wait_for_browser_lane_teardown(
        lane, processes[lane], execution, timeout_seconds=timeout_seconds
    )
    # The process group and ports are proven gone. Remove the stale numeric PGID
    # before a later lane gives the operating system time to recycle it.
    del processes[lane]


def cleanup_browser_runtime(processes, execution, original_failure):
    # A failed report can interrupt release_browser_lane. Detached servers
    # can still hold their ports or finish writing a profile after SIGINT.
    deadline = time.monotonic() + 2.5
    try:
        cleanup_browser_processes(processes.values())
        ports = [port for lane in processes for port in browser_lane_ports(lane, execution)]
        while True:
            try:
                assert_browser_ports_available(ports)
            except ValueError:
                if time.monotonic() >= deadline:
                    raise
            else:
                try:
                    # Recheck ownership and links before every removal.
                    remove_browser_profiles()
                    return
                except OSError as error:
                    if (original_failure is None or error.errno != errno.ENOTEMPTY
                            or time.monotonic() >= deadline):
                        raise
            time.sleep(0.05)
    except BaseException as cleanup_error:
        if original_failure is None:
            raise
        print(
            f"Browser cleanup also failed after {type(original_failure).__name__}: "
            f"{cleanup_error}",
            file=sys.stderr,
        )


def browser_manifest():
    return json.loads(subprocess.check_output([
        "node", "--import", "tsx", "--input-type=module", "--eval",
        "import { BROWSER_TEST_EXECUTION, BROWSER_TEST_LANES, BROWSER_TEST_SCHEDULE } from './scripts/browser-test-lanes.ts';"
        "console.log(JSON.stringify({execution:BROWSER_TEST_EXECUTION,lanes:BROWSER_TEST_LANES,schedule:BROWSER_TEST_SCHEDULE}));",
    ], cwd=ROOT, text=True))


def dedicated_mock_execution(projects, execution):
    # All selected files share one production server, never a browser context.
    # File membership is validated by Playwright and again against the registry.
    if len(projects) != 2 or any(execution[lane]["server"] != "mocked"
                                 or project not in ("chromium", "mobile-chromium")
                                 for lane, project in projects.items()):
        raise ValueError("dedicated browser host requires two API-isolated projects")
    server = next(iter(projects))
    return {**execution, server: dict(execution[server], workers=BROWSER_MAX_ACTIVE_WORKERS)}


def scoped_browser_execution(required, execution):
    # The catalogue is much larger than its pricing companion. Let it fill
    # unused slots only for API-blocked selections. Mixed selections retain
    # the original catalogue pair and one writer per local database.
    mocks = {"catalogue", "mocked", "mocked-development"}.intersection(required)
    if any(execution[lane]["server"] != "mocked" for lane in mocks):
        raise ValueError("parallel mocks require API isolation")
    isolated = mocks == set(required)
    if "catalogue" in mocks:
        workers = BROWSER_MAX_ACTIVE_WORKERS - (len(mocks) - 1) if isolated else 2
        return {**execution, "catalogue": dict(execution["catalogue"], workers=workers)}
    if mocks and isolated:
        # A fourth worker in small pools mostly adds browser startup cost.
        workers = min(3, BROWSER_MAX_ACTIVE_WORKERS // len(mocks))
        return {**execution, **{lane: dict(execution[lane], workers=workers) for lane in mocks}}
    return execution


def hosted_browser_execution(projects, execution, *, guard=False):
    # Each restart chain owns its Chrome profile. Each distribution imports
    # a unique position. Reserve an otherwise idle production server and a
    # second sealed D1 copy for that lane's second Playwright worker.
    extra = set(projects) & {"sessions", "stateful-carry"}
    peer = None
    if "sessions" in extra and (projects["sessions"] is not None
                                or execution["sessions"]["server"] != "standalone"):
        raise ValueError("session probes require isolated Chrome profiles")
    if "stateful-carry" in extra:
        peer = "stateful-a"
        if (peer in projects or projects["stateful-carry"] not in ("chromium", "mobile-chromium")
                or any((execution[lane]["server"], execution[lane]["frontend"]) != ("stateful", "production")
                       for lane in (peer, "stateful-carry"))):
            raise ValueError("distribution workers require a spare production profile")
    execution = {**execution, **{lane: dict(execution[lane], workers=2) for lane in extra}}
    if sum(execution[lane]["workers"] for lane in projects) + int(guard) > BROWSER_MAX_ACTIVE_WORKERS:
        raise ValueError("not enough isolated browser worker slots")
    if peer:
        execution["stateful-carry"]["peer"] = peer
    return execution


def launch_browser_hosts(launch, provision, required, processes, start_guard=None):
    # Distributed hosts fit in one wave. Each Playwright process inherits
    # only the read end. Its global setup runs after server readiness but
    # before any test worker can launch Chromium. No grant survives a job.
    reader, writer = os.pipe()
    try:
        launch((reader,))
        if set(processes) != set(required) or not processes:
            raise ValueError("incomplete browser host launch")
        provision.result()
        if os.write(writer, b"1" * len(processes)) != len(processes):
            raise ValueError("incomplete browser host admission")
        if start_guard:
            start_guard()
    finally:
        os.close(writer)
        os.close(reader)


def run_browser_lanes(output, *, prepared=False, manifest=None, shard=None, selection=None,
                      provision=None, start_guard=None):
    if (shard is None) != (provision is None):
        raise ValueError("distributed browser hosts require dedicated provisioning")
    if manifest is None:
        manifest = browser_manifest()
    lanes, execution, schedule = manifest["lanes"], manifest["execution"], manifest["schedule"]
    ports = validate_browser_execution(lanes, execution, schedule)
    assert_browser_ports_available(ports)
    inventory = json.loads(INVENTORY.read_text())
    projects = dict.fromkeys(BROWSER_LANES)
    mock_host = False
    if shard:
        plan = load_module("ci-shards")
        projects = plan.BROWSER_GROUPS[shard]
        mock_host = shard in plan.MOCK_HOSTS
        inventory = plan.browser_shards(inventory, lanes)[shard]
    if selection is not None:
        if shard or not selection or not set(selection) <= set(lanes):
            raise ValueError("invalid scoped browser lanes")
        projects = dict.fromkeys(selection)
        for lane, files in selection.items():
            if not files or not set(files) <= set(lanes[lane]):
                raise ValueError("invalid scoped browser files")
            if execution[lane]["server"] != "mocked" and files != lanes[lane]:
                raise ValueError("partial stateful browser lane")
        lanes = selection
    required = tuple(projects)
    if "catalogue" in required and (shard or selection) and lanes["catalogue"] != ["ui-catalogue.visual.spec.ts"]:
        raise ValueError("unexpected catalogue ownership")
    pool = None
    if mock_host:
        execution = dedicated_mock_execution(projects, execution)
        pool = projects
        server = next(iter(pool))
        required = (server,)
        lanes = {server: [file for lane in pool for file in lanes[lane]]}
        projects = {server: None}
    elif shard:
        execution = hosted_browser_execution(projects, execution, guard=shard == plan.PYTHON_GUARD_HOST)
    elif selection:
        execution = scoped_browser_execution(required, execution)
    if shard:
        # The local worker dependency only reserves slots on the same host.
        schedule = {lane: [] for lane in schedule}
    # External dependencies only reserve worker slots on a single VM.
    external = set(BROWSER_LANES) - set(required)
    results = ARTIFACTS / "browser-results"
    if results.is_symlink():
        raise ValueError("browser results must not follow symlinks")
    if results.exists():
        shutil.rmtree(results)
    for lane in BROWSER_LANES:
        prepare_report(ARTIFACTS / f"playwright-{lane}.json")
    processes = {}
    reports = {}
    handled_signals = {signal.SIGINT, signal.SIGTERM}
    previous_handlers = {name: signal.getsignal(name) for name in handled_signals}
    signal_state = {"registering": False, "pending": None}

    def interrupt(signum, _frame):
        if signal_state["registering"]:
            signal_state["pending"] = signum
            return
        raise SystemExit(128 + signum)

    for name in handled_signals:
        signal.signal(name, interrupt)
    original_failure = None
    try:
        if mock_host or (selection and all(
                execution[lane]["server"] in ("mocked", "standalone") for lane in required)):
            remove_browser_profiles()
            BROWSER_RUNTIME.mkdir(mode=0o700, parents=True)
            for lane in required:
                (BROWSER_RUNTIME / lane).mkdir(mode=0o700)
        else:
            profiles = [profile for lane in required for profile in owned_browser_profiles(lane, execution)]
            prepare_browser_profiles({lane: execution[lane] for lane in profiles}, prepared=prepared)
        started = set(external)
        completed = set(external)

        def start_lane(lane, pass_fds):
            if active_browser_workers(processes, execution) + execution[lane]["workers"] > BROWSER_MAX_ACTIVE_WORKERS:
                raise ValueError("browser lane scheduler exceeded four active workers")
            lane_output = ARTIFACTS / f"playwright-{lane}.json"
            env = {**os.environ, "KEEL_E2E_ISOLATED": "1", "KEEL_BROWSER_LANE": lane,
                   "PLAYWRIGHT_JSON_OUTPUT_FILE": str(lane_output)}
            env.pop("KEEL_BROWSER_MOCK_PROJECTS", None)
            env.pop("KEEL_DISTRIBUTION_PEER", None)
            env.pop("KEEL_BROWSER_PROVISION_FD", None)
            if pass_fds:
                env["KEEL_BROWSER_PROVISION_FD"] = str(pass_fds[0])
            if pool:
                env["KEEL_BROWSER_MOCK_PROJECTS"] = json.dumps(pool)
            if "peer" in execution[lane]:
                env["KEEL_DISTRIBUTION_PEER"] = execution[lane]["peer"]
            if execution[lane]["server"] == "stateful":
                env["KEEL_LOCAL_PERSIST_TO"] = str(BROWSER_RUNTIME / lane)
            command = ["node", "node_modules/@playwright/test/cli.js", "test", "--config=playwright.config.ts",
                       "--forbid-only", "--update-snapshots=none", "--reporter=list,json,./scripts/test-effectiveness.ts",
                       f"--output={results / lane}"]
            if execution[lane]["workers"] > 1:
                command.append("--workers=" + str(execution[lane]["workers"]))
            if selection and lanes[lane] != manifest["lanes"][lane]:
                command.extend("/e2e/" + re.escape(file) + "$" for file in lanes[lane])
            if pool:
                command.extend("--project=" + project for project in sorted(set(pool.values())))
            elif projects[lane]:
                command.append("--project=" + projects[lane])
            signal_state["registering"] = True
            try:
                process = subprocess.Popen(command, cwd=ROOT, env=env, start_new_session=True, pass_fds=pass_fds)
                processes[lane] = process
            finally:
                signal_state["registering"] = False
            if signal_state["pending"] is not None:
                raise SystemExit(128 + signal_state["pending"])
            started.add(lane)

        def launch_ready(pass_fds=()):
            # Omitting intermediate lanes can make both ends of a worker
            # chain ready together. Count reserved slots until cleanup ends.
            available = BROWSER_MAX_ACTIVE_WORKERS - sum(execution[lane]["workers"] for lane in processes)
            for lane in ready_browser_lanes(started, completed, schedule):
                if execution[lane]["workers"] <= available:
                    start_lane(lane, pass_fds)
                    available -= execution[lane]["workers"]

        if provision is not None:
            launch_browser_hosts(launch_ready, provision, required, processes, start_guard)
        else:
            launch_ready()
        while len(completed) < len(BROWSER_LANES):
            finished = []
            for lane in BROWSER_LANES:
                if lane not in started or lane in completed:
                    continue
                returncode = processes[lane].poll()
                if returncode is None:
                    continue
                finished.append((lane, returncode))
            for lane, returncode in finished:
                try:
                    report = json.loads((ARTIFACTS / f"playwright-{lane}.json").read_text())
                    check_browser_lane(lane, report, lanes[lane], inventory, execution, hosted=shard is not None)
                except (ValueError, OSError, json.JSONDecodeError) as error:
                    raise ValueError(f"{lane} browser lane produced invalid evidence: {error}") from error
                if returncode or report["errors"]:
                    raise ValueError(f"{lane} browser lane reported errors (exit {returncode})")
                release_browser_lane(lane, processes, execution)
                reports[lane] = report
                completed.add(lane)
            launch_ready()
            # A process can exit after the poll above. It still owns its slot
            # until its report and teardown have been checked on the next pass.
            if not processes and len(completed) < len(BROWSER_LANES):
                raise ValueError("browser lane schedule cannot make progress")
            if len(completed) < len(BROWSER_LANES):
                time.sleep(0.1)
        output.write_text(json.dumps(merge_browser_reports(reports, required)))
        return 0
    except BaseException as error:
        original_failure = error
        raise
    finally:
        try:
            cleanup_browser_runtime(processes, execution, original_failure)
        finally:
            for name, handler in previous_handlers.items():
                signal.signal(name, handler)


def load_module(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def compare_cases(runner, observed, inventory, platform=sys.platform):
    expected = inventory[runner]
    counts = Counter(identity for identity, _ in observed)
    missing = sorted(set(expected) - counts.keys())
    extra = sorted(counts.keys() - set(expected))
    repeated = sorted(identity for identity, count in counts.items() if count != 1)
    exclusions = {
        entry["id"] for entry in inventory["exclusions"]
        if entry["runner"] == runner and platform in entry["platforms"]
    }
    bad = [(identity, status) for identity, status in observed
           if status != ("skipped" if identity in exclusions else "passed")]
    if not expected or len(expected) != len(set(expected)) or missing or extra or repeated or bad:
        raise ValueError(json.dumps({"runner": runner, "missing": missing, "extra": extra,
                                     "duplicates": repeated, "unexpected_outcomes": bad}, indent=2))
    print(f"{runner}: all {len(expected)} reviewed cases accounted for; {len(exclusions)} explicit exclusions")


def vitest_observations(report):
    return (
        (f"{Path(suite['name']).relative_to(ROOT).as_posix()} :: " +
         " > ".join([*case["ancestorTitles"], case["title"]]),
         "invalid" if case.get("failureMessages") else
         "skipped" if case["status"] == "pending" else case["status"], case.get("duration"))
        for suite in report["testResults"] for case in suite["assertionResults"]
    )


def vitest_cases(report):
    return [(identity, status) for identity, status, _ in vitest_observations(report)]


def playwright_observations(report):
    observed = []
    def visit(suite, ancestors):
        for spec in suite.get("specs", []):
            for case in spec["tests"]:
                identity = f"e2e/{spec['file']} :: {case['projectName']} :: " + " > ".join([*ancestors, spec["title"]])
                results = case["results"]
                # Expected failures, interruptions and flaky successes cannot
                # satisfy a required case. Keep the native retry configuration.
                status = "invalid"
                if results and case["status"] == "expected" and case["expectedStatus"] == "passed" and all(r["status"] == "passed" for r in results):
                    status = "passed"
                elif results and all(r["status"] == "skipped" for r in results):
                    status = "skipped"
                duration = results[0].get("duration") if len(results) == 1 else None
                observed.append((identity, status, duration))
        for child in suite.get("suites", []):
            visit(child, [*ancestors, child["title"]])
    for suite in report["suites"]:
        visit(suite, [])
    return observed


def playwright_cases(report):
    return [(identity, status) for identity, status, _ in playwright_observations(report)]


TIMING_PREFIX = "KEEL_CASE_TIMINGS_V1 "
TIMING_LINE_LIMIT = 16 * 1024


def timing_registry_hash(inventory):
    data = json.dumps(inventory, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(data).hexdigest()


def timing_line(runner, observations, inventory, revision, run, attempt, platform, *, shard=None):
    # Units are microseconds rounded up. Null belongs exclusively to reviewed skips.
    if (runner not in ("python", "vitest", "playwright") or not re.fullmatch(r"[0-9a-f]{40}", revision)
            or not all(re.fullmatch(r"[1-9][0-9]{0,19}", value) for value in (run, attempt))):
        raise ValueError("incomplete timing source")
    names = inventory[runner]
    excluded = {entry["id"] for entry in inventory["exclusions"]
                if entry["runner"] == runner and platform in entry["platforms"]}
    durations = {}
    for identity, state, milliseconds in observations:
        if identity in durations:
            raise ValueError("duplicate case timing")
        if state == "skipped" and identity in excluded:
            durations[identity] = None
        elif (state == "passed" and identity not in excluded and type(milliseconds) in (int, float)
              and 0 <= milliseconds <= 86_400_000):
            durations[identity] = math.ceil(milliseconds * 1000)
        else:
            raise ValueError("missing duration or unexpected outcome")
    extra = {}
    if shard:
        # Compact consecutive registry offsets for cross-VM log decoding.
        spans = []
        for i, name in enumerate(names):
            if name not in durations:
                continue
            if spans and spans[-1][1] == i:
                spans[-1][1] += 1
            else:
                spans.append([i, i + 1])
        extra = {"spans": spans}
        names = [name for name in names if name in durations]
    if not names or len(names) != len(set(names)) or durations.keys() != set(names):
        raise ValueError("incomplete case timings")
    content = json.dumps({"suite": runner, "revision": revision, "run": run, "attempt": attempt,
                          "platform": platform, "registry": timing_registry_hash(inventory),
                          **extra, "us": [durations[name] for name in names]}, separators=(",", ":"))
    line = TIMING_PREFIX + hashlib.sha256(content.encode()).hexdigest() + " " + content
    if len(line) + 1 > TIMING_LINE_LIMIT:
        raise ValueError("case timing line exceeds log budget")
    return line


def log_timings(runner, observations, inventory, *, shard=None):
    # Timings are optional diagnostics emitted after native accounting succeeds.
    try:
        line = timing_line(runner, observations, inventory, os.environ["GITHUB_SHA"],
                           os.environ["GITHUB_RUN_ID"], os.environ["GITHUB_RUN_ATTEMPT"], sys.platform, shard=shard)
    except (KeyError, TypeError, ValueError, OverflowError):
        line = f"Case timing diagnostics unavailable for {runner}."
    print(line, file=sys.stderr, flush=True)


class AccountedResult(unittest.TextTestResult):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.observed = []
        self.durations_ms = {}

    def startTest(self, test):
        super().startTest(test)
        self.started_ns = time.monotonic_ns()

    def stopTest(self, test):
        self.durations_ms[test.id()] = (time.monotonic_ns() - self.started_ns) / 1_000_000
        super().stopTest(test)

    def addSuccess(self, test):
        super().addSuccess(test)
        self.observed.append((test.id(), "passed"))

    def addSkip(self, test, reason):
        super().addSkip(test, reason)
        self.observed.append((test.id(), "skipped"))


@contextmanager
def cost_seed_directory(prefix="d1-seed-"):
    def interrupted(signum, _frame):
        raise SystemExit(128 + signum)
    previous = {name: signal.signal(name, interrupted) for name in (signal.SIGINT, signal.SIGTERM)}
    try:
        with tempfile.TemporaryDirectory(prefix=prefix, dir=ARTIFACTS) as seed:
            yield seed
    finally:
        for name, handler in previous.items():
            signal.signal(name, handler)

@contextmanager
def provider_day_scratch():
    if sys.platform != "linux" or os.environ.get("CI") != "true":
        yield ""
        return
    slot = SHARED_MEMORY / f"keel-provider-days-{os.getuid()}"
    scratch = ""
    with ExitStack() as cleanup:
        try:
            slot.mkdir(mode=0o700, exist_ok=True)
            descriptor = os.open(slot, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            cleanup.callback(os.close, descriptor)
            info = os.fstat(descriptor)
            if info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700:
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
                if not os.listdir(descriptor):
                    # Keep both the child and cleanup on our directory if the fixed name is replaced.
                    parent = f"/proc/{os.getpid()}/fd/{descriptor}"
                    scratch = cleanup.enter_context(tempfile.TemporaryDirectory(dir=parent))
        except OSError:
            pass
        yield scratch



def vitest_partition(inventory, strict):
    selected = [identity for identity in inventory["vitest"]
                if (identity.split(" :: ", 1)[0] in STRICT_VITEST_FILES) is strict]
    if not selected or (strict and {identity.split(" :: ", 1)[0] for identity in selected}
                        != set(STRICT_VITEST_FILES)):
        raise ValueError("Vitest partition is empty or omits a strict workload file")
    return {"vitest": selected, "exclusions": [entry for entry in inventory["exclusions"]
                                               if entry["id"] in selected]}


def validate_preflight_dependencies(mapping):
    flows = mapping.get("flows") if isinstance(mapping, dict) else None
    if not isinstance(flows, list) or not flows:
        raise ValueError("Native dependencies need a nonempty flow list")
    by_id = {}
    for flow in flows:
        if (not isinstance(flow, dict) or not isinstance(flow.get("id"), str) or not flow["id"]
                or not isinstance(flow.get("depends_on"), list)
                or any(not isinstance(parent, str) or not parent for parent in flow["depends_on"])):
            raise ValueError("Native dependencies need named flows and parent lists")
        if flow["id"] in by_id or len(flow["depends_on"]) != len(set(flow["depends_on"])):
            raise ValueError("Native dependencies contain duplicate flows or parents")
        by_id[flow["id"]] = flow["depends_on"]
    if any(parent not in by_id for parents in by_id.values() for parent in parents):
        raise ValueError("Native dependencies contain an unknown parent")
    ancestors, visiting = {}, set()
    def upstream(name):
        if name in visiting:
            raise ValueError("Native preflight dependencies contain a cycle")
        if name not in ancestors:
            visiting.add(name)
            parents = set()
            for parent in by_id[name]:
                parents.add(parent)
                parents.update(upstream(parent))
            visiting.remove(name)
            ancestors[name] = parents
        return ancestors[name]
    for name in by_id:
        upstream(name)
    gate = "gate-and-artifact-integrity"
    if (by_id.get(gate) != []
            or any(gate not in ancestors[name] for name in by_id if name != gate)):
        raise ValueError("Every native flow must follow the isolated preflight")
    for name in ("native-unit-and-cost", "browser-workflows", "pdf-isolation", "source-quality"):
        if name not in by_id:
            raise ValueError(f"Missing required native flow {name}")
    if "source-quality" not in ancestors["pdf-isolation"]:
        raise ValueError("PDF isolation must follow source-quality")
    for parent in ("source-quality", "native-unit-and-cost"):
        if parent not in ancestors["browser-workflows"]:
            raise ValueError(f"Browser verification must follow {parent}")


def vitest_context():
    pilot = load_module("tugling-pilot")
    source = hashlib.sha256()
    for raw in filter(None, pilot.git(ROOT, "ls-files", "--stage", "-z").split(b"\0")):
        metadata, name = raw.split(b"\t", 1)
        mode, _blob, stage = metadata.split()
        if stage != b"0":
            raise ValueError("Vitest evidence cannot bind an unmerged source")
        path = ROOT / os.fsdecode(name)
        content = os.fsencode(os.readlink(path)) if mode == b"120000" else path.read_bytes()
        source.update(metadata + b"\0" + name + b"\0" + hashlib.sha256(content).digest())
    github = {key: os.environ.get(key) for key in (
        "GITHUB_ACTIONS", "GITHUB_REPOSITORY", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT", "GITHUB_SHA",
    )}
    if github["GITHUB_ACTIONS"] == "true" and not all(github.values()):
        raise ValueError("Vitest evidence needs the complete GitHub attempt identity")
    coordinator = os.getppid()
    started = subprocess.check_output(["ps", "-p", str(coordinator), "-o", "lstart="],
                                      text=True, timeout=5).strip()
    if not started:
        raise ValueError("Vitest evidence needs a live coordinator identity")
    return {"revision": pilot.git(ROOT, "rev-parse", "HEAD").decode().strip(),
            "source_sha256": source.hexdigest(), "github": github,
            "coordinator": {"pid": coordinator, "started": started},
            "root": str(ROOT)}


def read_vitest_artifact(path):
    info = path.lstat()
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1
            or info.st_size > 4 * 1024 * 1024):
        raise ValueError("Vitest evidence must be a bounded owned regular file")
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(descriptor, "rb") as stream:
        current = os.fstat(stream.fileno())
        if (current.st_dev, current.st_ino) != (info.st_dev, info.st_ino):
            raise ValueError("Vitest evidence changed during acquisition")
        data = stream.read(4 * 1024 * 1024 + 1)
        if len(data) > 4 * 1024 * 1024:
            raise ValueError("Vitest evidence exceeds its byte bound")
        return data



def write_vitest_artifact(path, value):
    descriptor = os.open(path, os.O_WRONLY | os.O_NOFOLLOW)
    with os.fdopen(descriptor, "w") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1:
            raise ValueError("Vitest evidence writes require an owned regular file")
        os.ftruncate(stream.fileno(), 0)
        json.dump(value, stream, allow_nan=False)
        stream.write("\n")


def validate_vitest_phase_report(report, inventory):
    if not isinstance(report, dict):
        raise ValueError("Vitest phase report must be an object")
    try:
        observed = vitest_cases(report)
    except (KeyError, TypeError) as error:
        raise ValueError("Vitest phase report has malformed case records") from error
    compare_cases("vitest", observed, inventory)
    counters = ("numTotalTestSuites", "numPassedTestSuites", "numFailedTestSuites", "numPendingTestSuites",
                "numTotalTests", "numPassedTests", "numFailedTests", "numPendingTests", "numTodoTests")
    snapshot = report.get("snapshot")
    snapshot_counters = ("added", "filesAdded", "filesRemoved", "filesUnmatched", "filesUpdated",
                         "matched", "total", "unchecked", "unmatched", "updated")
    if (report.get("success") is not True
            or any(type(report.get(key)) is not int or report[key] < 0 for key in counters)
            or report["numTotalTests"] != len(observed)
            or report["numPassedTests"] != sum(status == "passed" for _, status in observed)
            or report["numPendingTests"] != sum(status == "skipped" for _, status in observed)
            or report["numTotalTestSuites"] != sum(report[key] for key in (
                "numPassedTestSuites", "numFailedTestSuites", "numPendingTestSuites"))
            or any(report[key] for key in ("numFailedTestSuites", "numFailedTests", "numTodoTests"))
            or not isinstance(snapshot, dict)
            or set(snapshot) != {*snapshot_counters, "failure", "didUpdate", "filesRemovedList", "uncheckedKeysByFile"}
            or snapshot["failure"] is not False or type(snapshot["didUpdate"]) is not bool
            or any(type(snapshot[key]) is not int or snapshot[key] < 0 for key in snapshot_counters)
            or not isinstance(snapshot["filesRemovedList"], list)
            or any(type(value) is not str for value in snapshot["filesRemovedList"])
            or not isinstance(snapshot["uncheckedKeysByFile"], list)
            or any(not isinstance(value, dict) or set(value) != {"filePath", "keys"}
                   or type(value["filePath"]) is not str or not isinstance(value["keys"], list)
                   or any(type(key) is not str for key in value["keys"])
                   for value in snapshot["uncheckedKeysByFile"])):
        raise ValueError("Vitest phase reported errors or inconsistent counters")


def read_strict_vitest_evidence(inventory, context, *, used):
    proof_path = ARTIFACTS / ("vitest-preflight-used.json" if used else "vitest-preflight-proof.json")
    proof_bytes = read_vitest_artifact(proof_path)
    proof = json.loads(proof_bytes)
    budget = json.loads((ROOT / ".tugling/pilot.json").read_text())["project"]["verification_budget_seconds"]
    if (not isinstance(proof, dict) or set(proof) != {"context", "started_at", "completed_at", "report_sha256"}
            or proof["context"] != context
            or type(proof["started_at"]) is not int or type(proof["completed_at"]) is not int
            or not proof["started_at"] <= proof["completed_at"]
            or not 0 <= time.time() * 1000 - proof["completed_at"] <= budget * 1000):
        raise ValueError("Vitest preflight evidence is stale or from another source or attempt")
    raw = read_vitest_artifact(ARTIFACTS / "vitest-preflight.json")
    if hashlib.sha256(raw).hexdigest() != proof["report_sha256"]:
        raise ValueError("Vitest preflight report differs from its completed proof")
    report = json.loads(raw)
    if (type(report.get("startTime")) is not int
            or not proof["started_at"] <= report["startTime"] <= proof["completed_at"]):
        raise ValueError("Vitest report predates its preflight execution")
    validate_vitest_phase_report(report, vitest_partition(inventory, True))
    return report, hashlib.sha256(proof_bytes).hexdigest()


def strict_vitest_report(inventory, context):
    evidence = read_strict_vitest_evidence(inventory, context, used=False)
    proof = ARTIFACTS / "vitest-preflight-proof.json"
    claimed = ARTIFACTS / "vitest-preflight-used.json"
    os.link(proof, claimed, follow_symlinks=False)
    proof.unlink()
    if read_strict_vitest_evidence(inventory, context, used=True) != evidence:
        raise ValueError("Vitest preflight evidence changed during its claim")
    return evidence


def remove_vitest_artifact(path):
    try:
        read_vitest_artifact(path)
    except FileNotFoundError:
        return
    path.unlink()


def merge_vitest_reports(strict, main):
    merged = {**main, "success": strict["success"] and main["success"],
              "startTime": min(strict["startTime"], main["startTime"]),
              "testResults": [*strict["testResults"], *main["testResults"]]}
    for key in ("numTotalTestSuites", "numPassedTestSuites", "numFailedTestSuites", "numPendingTestSuites",
                "numTotalTests", "numPassedTests", "numFailedTests", "numPendingTests", "numTodoTests"):
        merged[key] = strict[key] + main[key]
    merged["snapshot"] = {
        key: (strict["snapshot"][key] or value) if type(value) is bool
        else [*strict["snapshot"][key], *value] if isinstance(value, list)
        else strict["snapshot"][key] + value
        for key, value in main["snapshot"].items()
    }
    return merged


def verify_browser_inventory(inventory):
    # Inventory all projects without filters so a newly introduced
    # project or case cannot disappear behind a hosted --project flag.
    discovery = json.loads(subprocess.check_output([
        "node", "node_modules/@playwright/test/cli.js", "test", "--config=playwright.config.ts",
        "--forbid-only", "--list", "--reporter=json",
    ], cwd=ROOT, timeout=60))
    if (discovery["errors"] or sorted(case for case, _ in playwright_cases(discovery))
            != sorted(inventory["playwright"])):
        raise ValueError("unfiltered browser discovery differs from the reviewed registry")


# These two identities are the only optional cases inside an upgrade shard.
# The short, real-D1 foreign key check remains in every upgrade inventory.
COMPACT_FK = (
    "scripts/populated-migration-d1-cost.test.ts :: populated OLD-schema D1 migration safety > "
    "detects foreign-key scans during a populated parent rebuild on D1"
)
HISTORICAL_0089 = frozenset(
    "scripts/populated-migration-d1-cost.test.ts :: populated OLD-schema D1 migration safety > "
    f"measures the historical foreign-key amplification and indexed correction at {history} captures"
    for history in (12, 24)
)


def current_upgrades(inventory):
    required = HISTORICAL_0089 | {COMPACT_FK}
    if (not required <= set(inventory["vitest"])
            or any(e["id"] in required for e in inventory["exclusions"])):
        raise ValueError("missing or excluded historical upgrade case")
    return dict(inventory, vitest=[c for c in inventory["vitest"] if c not in HISTORICAL_0089])


def historical_results(report):
    cases = list(vitest_cases(report))
    if [state for name, state in cases if name == COMPACT_FK] != ["passed"]:
        raise ValueError("missing or invalid populated foreign key check")
    results = [(name, state) for name, state in cases if name in HISTORICAL_0089]
    if results and (len(results) != len(HISTORICAL_0089)
                    or {name for name, state in results if state == "passed"} != HISTORICAL_0089):
        raise ValueError("incomplete historical verification")
    return bool(results)


COMPILER_HARNESS = "scripts/lint-typecheck.test.ts"


def compiler_cases(inventory):
    cases = {c for c in inventory["vitest"] if c.startswith(COMPILER_HARNESS + " :: ")}
    if not cases or any(e["id"] in cases for e in inventory["exclusions"]):
        raise ValueError("missing or excluded compiler fixture")
    return cases


def compiler_results(report):
    expected = compiler_cases(json.loads(INVENTORY.read_bytes()))
    observed = [(name, state) for name, state in vitest_cases(report)
                if name.startswith(COMPILER_HARNESS + " :: ")]
    if observed and sorted(observed) != sorted((name, "passed") for name in expected):
        raise ValueError("incomplete compiler fixture verification")
    return bool(observed)


def run_vitest(runner, inventory, *, shard=None):
    original = inventory
    # This internal mode has no CLI flag and cannot emit a native report.
    # Discover the entire tree except the exact same reviewed upgrade files.
    excluded = set()
    if runner == "local-api":
        if shard or os.environ.get("GITHUB_ACTIONS") == "true":
            raise ValueError("local API feedback cannot replace hosted verification")
        upgrades = load_module("ci-shards").unit_shards(original, STRICT_VITEST_FILES)["upgrades"]
        skipped = set(upgrades["vitest"])
        excluded = {case.partition(" :: ")[0] for case in skipped}
        inventory = {"vitest": [c for c in original["vitest"] if c not in skipped],
                     "exclusions": [e for e in original["exclusions"] if e["id"] not in skipped]}
    web = False
    if shard:
        profile = os.environ.get("APPLICATION")
        impact = load_module("ci-impact")
        web = profile in impact.WEB_PROFILES
        if web:
            inventory = impact.web_unit_shards(profile, original, STRICT_VITEST_FILES)[shard]
        else:
            inventory = load_module("ci-shards").unit_shards(original, STRICT_VITEST_FILES)[shard]
    local_scope = runner in ("local-current", "local-api", "local-application")
    if local_scope and (shard or os.environ.get("GITHUB_ACTIONS") == "true"):
        raise ValueError("local feedback cannot replace hosted verification")
    # Only the temporary compiler failure workspaces are independent. Both
    # source-quality jobs still exercise the actual workspace on every change.
    if local_scope or (shard == "scale" and os.environ.get("APPLICATION")):
        fixtures = compiler_cases(inventory)
        inventory = dict(inventory, vitest=[c for c in inventory["vitest"] if c not in fixtures])
        if local_scope:
            excluded.add(COMPILER_HARNESS)
    scoped = runner == "local-current"
    if shard == "upgrades" and os.environ.get("APPLICATION"):
        scope, _ = load_module("ci-parallel").application_scope(os.environ)
        scoped = not scope["historical_0089"]
    if scoped:
        inventory = current_upgrades(inventory)
        print("Scoped D1 checks omit only the two historical 0089 comparisons.", flush=True)
    partitioned = runner in ("preflight", "vitest-main")
    strict = runner == "preflight"
    subset = vitest_partition(inventory, strict) if partitioned else inventory
    context = vitest_context() if partitioned or shard else None
    earlier = strict_vitest_report(inventory, context) if runner == "vitest-main" else None
    output = ARTIFACTS / ("vitest-local-current.json" if runner == "local-current" else
                          "vitest-local-application.json" if runner == "local-application" else
                          "vitest-local-api.json" if excluded else
                          "vitest-preflight.json" if strict else "vitest-main.json"
                          if partitioned else "vitest.json")
    if strict:
        for name in ("vitest-preflight-used.json", "vitest-main.json"):
            remove_vitest_artifact(ARTIFACTS / name)
    prepare_report(output)
    if partitioned:
        prepare_report(ARTIFACTS / "vitest.json")
    proof = ARTIFACTS / "vitest-preflight-proof.json"
    if strict:
        prepare_report(proof)
    command = ["node", "node_modules/vitest/vitest.mjs", "run", "--config=vitest.config.ts",
               "--allowOnly=false", "--passWithNoTests=false", "--reporter=default", "--reporter=json",
               "--reporter=./scripts/pilot-vitest-reporter.ts", f"--outputFile={output}"]
    started_at = int(time.time() * 1000)
    cache_owner = None
    with (cost_seed_directory() as seed,
          cost_seed_directory(prefix="migration-fixtures-") as migration_fixtures):
        env = {**os.environ, "KEEL_TEST_SQLITE_SNAPSHOT_ROOT": seed,
               "NODE_DISABLE_COMPILE_CACHE": "1"}
        if web:
            for key in ("GITHUB_OUTPUT", "GITHUB_ENV", "GITHUB_PATH"):
                env.pop(key, None)
        env.pop("NODE_COMPILE_CACHE", None)
        if "KEEL_CI_NODE_CACHE_ROOT" in env:
            cache_owner = load_module("ci-disposable-linux")
            env["NODE_COMPILE_CACHE"] = str(cache_owner.start_unit_compile_cache(ARTIFACTS, runner, env))
            env.pop("NODE_DISABLE_COMPILE_CACHE")
            env["NODE_OPTIONS"] = "--v8-pool-size=1"
        env.pop("KEEL_TEST_POPULATED_MIGRATION_FIXTURES", None)
        env.pop("KEEL_TEST_SCOPED_UPGRADES", None)
        if scoped:
            env["KEEL_TEST_SCOPED_UPGRADES"] = "current"
        if strict or (web and shard == "costs"):
            # Keep strict files serial and in fresh isolates. A single worker
            # thread avoids starting a new Node process for each file.
            files = STRICT_VITEST_FILES
            if web:
                selected = {case.partition(" :: ")[0] for case in subset["vitest"]}
                files = [file for file in files if file in selected]
            command.extend(["--maxWorkers=1", "--pool=threads", "--isolate", *files])
            returncode = subprocess.run(command, cwd=ROOT, check=False, env=env).returncode
        else:
            if excluded:
                command.extend(f"--exclude={file}" for file in sorted(excluded))
            if runner != "local-api" and shard in (None, "upgrades"):
                env["KEEL_TEST_POPULATED_MIGRATION_FIXTURES"] = migration_fixtures
            if shard:
                # Keep a fresh Vitest isolate per file. Use threads only on the
                # two hosts with many small suites, outside the strict preflight.
                if shard in ("checks", "units"):
                    command.extend(["--pool=threads", "--isolate"])
                files = {case.partition(" :: ")[0] for case in subset["vitest"]}
                if shard == "checks":
                    # Leave native discovery enabled here. An extra unregistered
                    # test anywhere in the tree must still fail accounting.
                    others = {case.partition(" :: ")[0] for case in original["vitest"]} - files
                    command.extend(f"--exclude={file}" for file in sorted(others))
                else:
                    command.extend(str(ROOT / file) for file in sorted(files))
            elif partitioned:
                command.extend(f"--exclude={file}" for file in STRICT_VITEST_FILES)
            with provider_day_scratch() as provider_scratch:
                prepare = ["node", "--import", "tsx", "scripts/prepare-d1-cost-seed.ts", seed]
                if shard == "upgrades":
                    # Both suites start from their own OLD frontiers. Leave
                    # KEEL_TEST_D1_SEED pointing at an unsealed directory so
                    # any new steady-state consumer fails instead of rebuilding.
                    env.pop("KEEL_TEST_SQLITE_SNAPSHOT_ROOT")
                    prepare.append("--upgrades")
                # Workspace cases use the SQLite snapshot, not a workerd
                # cost fixture. Leave the seed path unsealed so an unexpected
                # cost consumer fails admission instead of silently rebuilding.
                if web and shard == "checks":
                    # Only the activity host needs a workerd cost fixture.
                    # Keep browser discovery and reject unregistered cases.
                    verify_browser_inventory(original)
                elif shard == "checks":
                    # Discovery reads only source files. Join both prerequisites
                    # before Vitest starts or can issue any case results.
                    with ThreadPoolExecutor(max_workers=1) as pool:
                        discovery = pool.submit(verify_browser_inventory, original)
                        subprocess.run(prepare, cwd=ROOT, check=True, env=env)
                        discovery.result()
                elif shard != "units":
                    subprocess.run(prepare, cwd=ROOT, check=True, env=env)
                unavailable_pdf = Path(seed) / "pdf-runtime-unavailable.json"
                if unavailable_pdf.exists() or unavailable_pdf.is_symlink():
                    raise ValueError("Unit PDF boundary must remain unprovisioned")
                returncode = subprocess.run(command, cwd=ROOT, check=False,
                                            env={**env, "KEEL_TEST_D1_SEED": seed,
                                                 "KEEL_PROVIDER_DAY_SCRATCH": provider_scratch,
                                                 "KEEL_PDF_SANDBOX_CONFIG": str(unavailable_pdf)}).returncode
    completed_at = int(time.time() * 1000)
    raw = read_vitest_artifact(output) if partitioned or shard else output.read_bytes()
    report = json.loads(raw)
    if partitioned or shard:
        if (not isinstance(report, dict) or type(report.get("startTime")) is not int
                or not started_at <= report["startTime"] <= completed_at):
            raise ValueError("Vitest report predates its phase execution")
        validate_vitest_phase_report(report, subset)
    else:
        compare_cases("vitest", vitest_cases(report), subset)
    if returncode or report["success"] is not True:
        raise ValueError(f"vitest reported errors (exit {returncode})")
    if (partitioned or shard) and context != vitest_context():
        raise ValueError("Vitest source changed during its partition execution")
    if cache_owner is not None:
        cache_owner.admit_unit_compile_cache(ARTIFACTS / "node-compile")
    if strict:
        write_vitest_artifact(proof, {"context": context, "started_at": started_at,
                                     "completed_at": completed_at,
                                     "report_sha256": hashlib.sha256(raw).hexdigest()})
    elif partitioned:
        if read_strict_vitest_evidence(inventory, context, used=True) != earlier:
            raise ValueError("Vitest preflight evidence changed during the remaining unit phase")
        merged = merge_vitest_reports(earlier[0], report)
        validate_vitest_phase_report(merged, inventory)
        write_vitest_artifact(ARTIFACTS / "vitest.json", merged)
        return merged
    elif not strict:
        return report


def export_ui_report(runner, report):
    # Export the validated value under the suite lease. Never retrieve a shared
    # report later, when an unrelated verification may already have replaced it.
    destination = os.environ.get("KEEL_UI_REPORTS")
    if not destination:
        return
    directory = Path(destination)
    if (runner not in ("vitest", "playwright") or not directory.is_absolute()
            or directory.resolve() != directory or directory.stat().st_uid != os.geteuid()
            or stat.S_IMODE(directory.stat().st_mode) != 0o700):
        raise ValueError("UI reports require a private, owned directory")
    with (directory / (runner + ".json")).open("x", encoding="utf-8") as output:
        json.dump(report, output)


def python_observations(modules, part="all"):
    # Each partition discovers the real module. New cases default to the main
    # group, and the parent still verifies the entire registry exactly once.
    if part not in ("all", "faults", "browser", "main") or (part != "all" and tuple(modules) != ("test_tugling_pilot",)):
        raise ValueError("unexpected Python test partition")

    class Loader(unittest.TestLoader):
        def getTestCaseNames(self, testCaseClass):
            names = super().getTestCaseNames(testCaseClass)
            if part == "all":
                return names
            def owner(name):
                if name == PILOT_BROWSER_GUARD:
                    return "browser"
                return "faults" if name in PILOT_FAULT_PROBES else "main"
            return [name for name in names if owner(name) == part]

    loader = Loader()
    controls = runpy.run_path(str(Path(__file__).with_name("test-effectiveness.py")))
    required = controls["required_python"](os.environ)

    class CheckedResult(AccountedResult):
        def addSuccess(self, test):
            if controls["code"](test.id()) in required and not getattr(test, "_keel_control", None):
                raise ValueError("Missing executed negative control in " + test.id())
            super().addSuccess(test)

    suite = unittest.TestSuite(loader.loadTestsFromModule(load_module(name)) for name in modules)
    result = unittest.TextTestRunner(verbosity=2, resultclass=CheckedResult).run(suite)
    # A module or class teardown can fail even when every case passed.
    if not result.wasSuccessful():
        raise ValueError("native Python tests failed")
    return [(name, state, result.durations_ms.get(name)) for name, state in result.observed]


def run_python_group(modules, part):
    # The spawn pool's resource tracker can outlive its parent. Use a direct,
    # waited child in the existing process group so cancellation and immediate
    # teardown checks still cover it. Keep reports separate from test output.
    worker = """
import json, os, runpy, sys
observe = runpy.run_path(sys.argv[1])["python_observations"]
with os.fdopen(int(sys.argv[2]), "w") as report:
    os.set_inheritable(report.fileno(), False)
    json.dump(observe(sys.argv[4:], sys.argv[3]), report)
"""
    with tempfile.TemporaryFile() as report:
        fd = report.fileno()
        subprocess.run([sys.executable, "-I", "-c", worker, str(Path(__file__).resolve()), str(fd), part, *modules],
                       cwd=ROOT, check=True, pass_fds=(fd,))
        report.seek(0)
        return json.load(report)


def collect_python_observations(groups, *, part="all"):
    if part == "browser":
        return run_python_group(("test_tugling_pilot",), "browser")
    if part not in ("all", "units"):
        raise ValueError("unknown Python partition")
    pilot = ("faults", "browser", "main") if part == "all" else ("faults", "main")
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = [pool.submit(run_python_group, modules, selection)
                for modules in groups
                for selection in (pilot if modules == ("test_tugling_pilot",) else ("all",))]
        return [case for job in jobs for case in job.result()]


def python_inventory(inventory, part):
    if part == "all":
        return inventory
    guard = "test_tugling_pilot.NativeAccountingTests." + PILOT_BROWSER_GUARD
    if (part not in ("browser", "units") or inventory["python"].count(guard) != 1
            or any(entry["id"] == guard for entry in inventory["exclusions"])):
        raise ValueError("missing, duplicated or excluded live Python guard")
    cases = [name for name in inventory["python"] if (name == guard) == (part == "browser")]
    return {"python": cases, "exclusions": [entry for entry in inventory["exclusions"]
                                          if entry["runner"] == "python" and entry["id"] in cases]}


def run_python(inventory, part, record_timings):
    # The live API guard launches its own Playwright process with a private
    # fixture and no application server. A failure or unexpected pass of
    # either negative probe must fail its owner before a receipt is possible.
    expected = python_inventory(inventory, part)
    observations = collect_python_observations(PYTHON_GROUPS, part=part)
    compare_cases("python", [(name, state) for name, state, _ in observations], expected)
    if record_timings:
        log_timings("python", observations, inventory, shard=None if part == "all" else part)


def run_local_verification():
    # Keep the Playwright lease through child teardown and seed removal.
    # Register each process group before acting on a pending cancellation.
    active = set()
    pending = None
    defer = True

    def interrupt(signum, _frame):
        nonlocal pending
        pending = signum
        if not defer:
            raise SystemExit(128 + signum)

    def start(command):
        nonlocal defer
        defer = True
        process = subprocess.Popen(command, cwd=ROOT, start_new_session=True)
        active.add(process)
        defer = False
        if pending:
            raise SystemExit(128 + pending)
        return process

    def join(process):
        status = process.wait()
        if status:
            raise subprocess.CalledProcessError(status, process.args)
        active.remove(process)

    preparing = False

    def run_seed_stage(command):
        nonlocal preparing
        # prepare_browser_seed already validated and created our private
        # directory. Wrangler may have replaced it before being interrupted.
        preparing = True
        join(start(command))

    def stop_children():
        cleanup_browser_processes(active)
        if preparing:
            scratch = ROOT / ".keel-local" / "e2e"
            validate_owned_browser_path(scratch, "incomplete browser seed", recursive=True, allow_missing=True)
            if scratch.exists():
                shutil.rmtree(scratch)

    with ExitStack() as cleanup:
        for name in (signal.SIGINT, signal.SIGTERM):
            previous = signal.signal(name, interrupt)
            cleanup.callback(signal.signal, name, previous)
        cleanup.callback(remove_browser_seed)
        cleanup.callback(stop_children)
        try:
            # Join the private Wrangler fixture and all build and test targets
            # before starting any browser on their outputs.
            checks = start(["make", "-j3", "local-source", "local-pdf", "local-vitest", "local-guards"])
            prepare_browser_seed(local_run=run_seed_stage)
            preparing = False
            join(checks)
            run_suite("playwright-prepared")
        finally:
            defer = True
    if pending:
        raise SystemExit(128 + pending)


def run_suite(runner, *, record_timings=False, shard=None):
    if runner == "local-verify":
        return run_local_verification()
    if runner == "migration-seed":
        prepare_browser_seed(shard)
        return
    if runner == "browser-ports":
        check_host_browser_ports()
        return
    if runner == "browser-fixture":
        validate_browser_seed_seal()
        return
    inventory = json.loads(INVENTORY.read_text())
    if runner == "python":
        run_python(inventory, "all", record_timings)
        return
    if runner in ("vitest", "vitest-main", "preflight"):
        if runner == "preflight":
            validate_preflight_dependencies(json.loads((ROOT / ".tugling/pilot-verification.json").read_text()))
        if runner == "vitest" and not shard and os.environ.get("KEEL_UI_REPORTS"):
            verify_browser_inventory(inventory)
        report = run_vitest(runner, inventory, shard=shard) if shard else run_vitest(runner, inventory)
        if runner == "vitest" and not shard:
            export_ui_report("vitest", report)
        if record_timings and report is not None:
            log_timings("vitest", vitest_observations(report), inventory, shard=shard)
        if runner == "preflight":
            if shard:
                # Keep the post-install service and socket check even though
                # this VM no longer runs an apt transaction.
                load_module("ci-disposable-linux").assert_rootful_docker_disabled()
            with native_lease("python"):
                run_python(inventory, "units" if shard else "all", record_timings)
        return
    output = ARTIFACTS / "playwright.json"
    prepare_report(output)
    expected = inventory
    if shard:
        plan = load_module("ci-shards")
        manifest = browser_manifest()
        expected = plan.browser_shards(inventory, manifest["lanes"])[shard]
        guard_host = shard == plan.PYTHON_GUARD_HOST
        if guard_host:
            workers = sum(manifest["execution"][lane]["workers"] for lane in plan.BROWSER_GROUPS[shard])
            if shard not in plan.FAST_SEED or workers + 1 > BROWSER_MAX_ACTIVE_WORKERS:
                raise ValueError("no dedicated worker slot for the live Python guard")
        # Only the isolated servers can warm up before provisioning succeeds.
        # The Python probe also launches a browser, outside Playwright.
        lease = native_lease("python") if guard_host else nullcontext()
        with lease, ThreadPoolExecutor(max_workers=2) as pool:
            provision = pool.submit(load_module("ci-disposable-linux").require_host_browser, shard)

            guard = None

            def start_guard():
                nonlocal guard
                guard = pool.submit(run_python, inventory, "browser", record_timings)

            returncode = run_browser_lanes(output, prepared=True, manifest=manifest, shard=shard,
                                           provision=provision, start_guard=start_guard if guard_host else None)
            provision.result()
            if guard_host:
                if guard is None:
                    raise ValueError("live browser guard was not started")
                guard.result()
    else:
        returncode = run_browser_lanes(output, prepared=runner == "playwright-prepared")
    report = json.loads(output.read_text())
    if shard and not all(lane["config"]["metadata"]["screenshotMode"] == "canonical" for lane in report["lanes"]):
        raise ValueError("hosted browser reports require canonical screenshots")
    compare_cases("playwright", playwright_cases(report), expected)
    if returncode or report["errors"]:
        raise ValueError(f"playwright reported errors (exit {returncode})")
    if not shard:
        export_ui_report("playwright", report)
    if record_timings:
        log_timings("playwright", playwright_observations(report), inventory, shard=shard)


def prepare_artifacts():
    load_module("tugling-pilot").require_unfiltered_environment()
    ARTIFACTS.mkdir(parents=True, exist_ok=True, mode=0o700)
    if ARTIFACTS.resolve() != ARTIFACTS or any((ARTIFACTS / name).is_symlink() for name in (".lease", "browser-results", "vitest.json", "vitest-main.json", "vitest-preflight.json",
                                                                                   "vitest-preflight-proof.json", "vitest-preflight-used.json", "playwright.json")):
        raise ValueError("native artifact ownership must not follow symlinks")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "runner",
        choices=("local-verify", "migration-seed", "browser-fixture", "browser-ports", "vitest", "vitest-main", "preflight", "playwright", "playwright-prepared", "python"),
    )
    parser.add_argument("--shard")
    args = parser.parse_args()
    if args.shard is not None:
        plan = load_module("ci-shards")
        expected = ("playwright-prepared" if args.shard in plan.BROWSER_GROUPS else
                    "vitest-main" if args.shard == "units" else "vitest" if args.shard in plan.UNIT_GROUPS else None)
        seed = args.runner == "migration-seed" and args.shard in (*plan.FAST_SEED, plan.CLI_SEED)
        preflight = args.runner == "preflight" and args.shard == "units"
        if ((args.runner != expected and not seed and not preflight) or os.environ.get("GROUP") != args.shard
                or os.environ.get("GITHUB_ACTIONS") != "true" or sys.platform != "linux"
                or os.environ.get("KEEL_SCREENSHOT_MODE") != "canonical"):
            raise ValueError("invalid hosted shard invocation")
    prepare_artifacts()
    # One report slot per runner, scoped to this checkout; never replace a
    # report still owned by another active verification process.
    with native_lease(native_lease_name(args.runner)):
        run_suite(args.runner, shard=args.shard, record_timings=os.environ.get("GITHUB_ACTIONS") == "true" and sys.platform == "linux")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(f"Required native verification: {error}")

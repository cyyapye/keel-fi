"""Manual disposable VM timing probe. Never creates verification evidence."""
import collections
import json
import os
from pathlib import Path
import platform
import re
import runpy
import subprocess
import sys
import threading
import time
import tempfile


def classify(name):
    # Only fixed labels leave this observer. Never print paths, IDs,
    # arguments, environment variables, or service logs.
    if name in {
        "apt-get", "apt-config", "apt-check", "apt-extracttemp", "apt-key",
        "gpgv", "gpg", "http", "https", "mirror", "store", "xz", "gzip",
        "dpkg", "dpkg-deb", "dpkg-query", "debconf", "debconf-apt-pro",
        "update-alternat", "update-ca-certi", "fc-cache", "ldconfig",
        "needrestart", "mandb", "systemctl", "systemd-tmpfile", "systemd-sysuser",
        "perl", "find", "cat", "python3", "dbus-send", "udevadm", "locale-gen",
    }:
        return name
    if name.startswith(("sh", "dash", "bash")):
        return "shell"
    return "other"


def observe(unit, done, samples):
    if not re.fullmatch(r"keel-index-[0-9a-f]{64}\.service", unit):
        raise ValueError("Unexpected package unit")
    group = Path("/sys/fs/cgroup/system.slice") / unit
    for _ in range(3000):
        if done.wait(0.05):
            break
        try:
            pids = (group / "cgroup.procs").read_text().split()
        except OSError:
            continue
        active = collections.Counter()
        for pid in pids[:100]:
            if not pid.isdecimal():
                continue
            try:
                raw = (Path("/proc") / pid / "stat").read_text()
            except (UnicodeDecodeError, OSError):
                continue
            prefix, _, state = raw.rpartition(") ")
            if not state:
                continue
            kind = classify(prefix.partition("(")[2])
            status = {"R": "running", "D": "blocked"}.get(state[0], "other")
            active[kind, status] += 1
        if active:
            samples.append((time.monotonic(), active))


def summarize(samples, markers):
    totals = {}
    for stamp, activity in samples:
        phase = next((name for name in reversed(markers) if markers[name] <= stamp), "early")
        rows = totals.setdefault(phase, {})
        present = set()
        for (kind, status), count in activity.items():
            row = rows.setdefault(kind, [0, 0, 0])
            row[0] += int(kind not in present)
            present.add(kind)
            if status != "other":
                row[1 if status == "running" else 2] += count
    return totals


def prove_preconfiguration(packages):
    # This archive is never installed. Extract both files through the real
    # preconfiguration helper with and without the service configuration.
    candidate = dict(os.environ, APT_CONFIG="/run/keel-install.conf")
    with tempfile.TemporaryDirectory() as work:
        root = Path(work).resolve()
        source = root / "sample"
        meta = source / "DEBIAN"
        meta.mkdir(parents=True)
        template = "Template: keel-sample/timing\nType: boolean\nDefault: false\nDescription: Synthetic option\n"
        config = "#!/bin/sh\nexit 0\n"
        (meta / "control").write_text(
            "Package: keel-sample\nVersion: 1\nArchitecture: all\nMaintainer: Synthetic <test@example.invalid>\n"
            "Depends: debconf (>= 1.0)\nDescription: Synthetic preconfiguration check\n")
        (meta / "templates").write_text(template)
        (meta / "config").write_text(config)
        (meta / "config").chmod(0o755)
        archive = root / "sample.deb"
        subprocess.run(["dpkg-deb", "--build", "--root-owner-group", source, archive],
                       check=True, capture_output=True, timeout=10)

        def check(env):
            def invoke(*args):
                return subprocess.run(args, env=env, check=True, capture_output=True, timeout=15).stdout
            hooks = [s for s in invoke("apt-config", "dump").splitlines()
                     if s.lower().startswith((b"dpkg::pre-install-pkgs", b"dpkg::post-invoke"))]
            if not any(b"dpkg-preconfigure" in s for s in hooks):
                raise ValueError("No preconfiguration hook")
            fields = invoke("apt-extracttemplates", "-t", root, archive).decode().split()
            if len(fields) != 3 or fields[0] != "keel-sample":
                raise ValueError("No synthetic templates")
            for file, expected in zip(fields[1:], (template, config), strict=True):
                if Path(file).resolve().parent != root or Path(file).read_text() != expected:
                    raise ValueError("Different synthetic content")
            return hooks

        if check(candidate) != check(dict(os.environ)):
            raise ValueError("Hook selection differs")
    durations = []
    for env in (candidate, dict(os.environ)):
        start = time.monotonic()
        status = subprocess.run(["apt-get", "install", "-s", "--no-install-recommends", *packages],
                                check=True, env=env, capture_output=True, timeout=15)
        if any(line.startswith((b"Inst ", b"Remv ")) for line in status.stdout.splitlines()):
            raise ValueError("Unresolved package change")
        durations.append(round(time.monotonic() - start, 3))
    return durations


def main():
    if (len(sys.argv) != 2 or sys.argv[1] not in ("browser", "pdf", "deadlines")
            or os.environ["SAMPLE"] not in ("2","4")
            or os.environ["GITHUB_EVENT_NAME"] != "workflow_dispatch"
            or os.environ["GITHUB_REF"] != "refs/heads/codex/measure-apt-dependency-inputs"
            or os.environ["GITHUB_REPOSITORY"] != "cyyapye/keel-fi"):
        raise ValueError("Only this manual benchmark may time installation")
    setup = runpy.run_path("scripts/ci-disposable-linux.py")
    setup["require_hosted_vm"](os.environ, platform.system(), platform.machine(),
                               platform.freedesktop_os_release(), os.getuid())
    role = sys.argv[1]
    os.environ["GROUP"] = role if role != "browser" else "positions"
    params = dict(rootless=role != "browser", browser=role != "deadlines")
    original = setup["UPDATE_NOTIFIER"].read_bytes()
    if not setup["login_notice"]():
        raise ValueError("Unexpected login hook")
    stamp = Path("/var/lib/update-notifier/dpkg-run-stamp")
    started_ns = time.time_ns()
    start = time.monotonic()
    extras = setup["start_package_index"](**params)
    os.environ["KEEL_CI_INSTALL_EXTRAS"] = "1" if extras else "0"
    version, _, _, packages, _, _, unit = setup["package_plan"](**params, prepare=False, early_index=True)
    if not re.fullmatch(r"keel-index-[0-9a-f]{64}\.service", unit):
        raise ValueError("Unexpected package unit")
    done = threading.Event()
    samples = []
    observer = threading.Thread(target=observe, args=(unit, done, samples), daemon=True)
    observer.start()
    try:
        setup["advise_setup_files"](params["rootless"], parallel=True)
        setup["require_package_index"](unit)
    finally:
        done.set()
        observer.join(2)
    if observer.is_alive() or not samples:
        raise ValueError("No complete timing series")
    elapsed = time.monotonic() - start
    if (setup["UPDATE_NOTIFIER"].read_bytes() != original
            or stamp.stat().st_mtime_ns < started_ns - 1_000_000_000):
        raise ValueError("Missing change stamp or modified host configuration")
    if any("apt-check" == key[0] for _, observed in samples for key in observed):
        raise ValueError("Unexpected login notification")
    events = subprocess.check_output([
        "sudo", "-n", "journalctl", "--quiet", "--no-pager", "--boot", "--unit", unit, "--output=json",
        "--output-fields=MESSAGE", "--grep=^(keel-apt-(update|install|dpkg|done)|Processing triggers for (libc-bin|man-db|fontconfig) .*)$",
        "--reverse", "--lines=32",
    ], timeout=5)
    markers = {}
    for entry in reversed(events.splitlines()):
        obj = json.loads(entry)
        match = re.fullmatch(r"keel-apt-(update|install|dpkg|done)|Processing triggers for (libc-bin|man-db|fontconfig) .*", obj["MESSAGE"])
        if match:
            if match[1] in markers:
                raise ValueError("Duplicate phase marker")
            markers[match[1] or match[2]] = int(obj["__MONOTONIC_TIMESTAMP"]) / 1e6
    if ([name for name in markers if name in ("update", "install", "dpkg", "done")]
            != ["update", "install", "dpkg", "done"] or list(markers.values()) != sorted(markers.values())):
        raise ValueError("Incomplete package journal")
    for package in packages:
        status = subprocess.check_output(["dpkg-query", "-W", "-f=${db:Status-Status}", package.split("=")[0]], timeout=3)
        if status != b"installed":
            raise ValueError("A dependency is absent")
    if version:
        for name in ("docker-ce", "docker-ce-rootless-extras"):
            if setup["run"]("dpkg-query", "-W", "-f=${Version}", name, capture=True) != version:
                raise ValueError("Rootless extras mismatch")
    simulations = prove_preconfiguration(packages)
    print(json.dumps({"packageSample": {
        "role": role, "inherit": os.environ["SAMPLE"] in ("2", "4", "6"), "total": round(elapsed, 3), "samples": len(samples),
        "markers": {name: round(stamp - markers["update"], 3) for name, stamp in markers.items()},
        "activity": summarize(samples, markers), "simulations": simulations,
    }}, sort_keys=True))


if __name__ == "__main__":
    main()

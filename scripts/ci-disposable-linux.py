from concurrent.futures import ThreadPoolExecutor
import argparse
import base64
import errno
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import runpy
import shlex
import shutil
import socket
import stat
import subprocess
import tempfile
import time


NODE_CACHE_VARIABLE = "KEEL_CI_NODE_CACHE_ROOT"
NODE_CACHE_PHASES = {"preflight", "vitest-main", "vitest"}


def owned_cache_root(artifacts):
    root = artifacts / "node-compile"
    if root.resolve() != root:
        raise ValueError("Node cache must use its canonical owned path")
    for path in (root, artifacts, *artifacts.parents):
        info = path.lstat()
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid not in (os.getuid(), 0)
                or info.st_mode & 0o022):
            raise ValueError("Node cache ancestors must be owned directories")
        if path == root and (info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700):
            raise ValueError("Node cache root must be exclusively owned")
        if path == artifacts.parent.parent.parent:
            break
    return root


def prepare_unit_compile_cache(artifacts):
    artifacts.mkdir(parents=True, exist_ok=True, mode=0o700)
    root = artifacts / "node-compile"
    if artifacts.resolve() != artifacts:
        raise ValueError("Node cache artifacts must not follow symlinks")
    root.mkdir(mode=0o700)
    return owned_cache_root(artifacts)


def admit_unit_compile_cache(root):
    owned_cache_root(root.parent)
    phases = []
    with os.scandir(root) as children:
        for child in children:
            phases.append(Path(child.path))
            if len(phases) > 2:
                raise ValueError("Unexpected Node cache phase layout")
    names = {path.name for path in phases}
    if (len(phases) > 2 or not names.issubset(NODE_CACHE_PHASES)
            or ("vitest" in names and len(names) != 1)):
        raise ValueError("Unexpected Node cache phase layout")
    pending = [(path, 0) for path in phases]
    entries = logical_bytes = allocated_bytes = 0
    while pending:
        path, depth = pending.pop()
        info = path.lstat()
        if depth == 0 and not stat.S_ISDIR(info.st_mode):
            raise ValueError("Node cache phase must be a directory")
        entries += 1
        logical_bytes += info.st_size if stat.S_ISREG(info.st_mode) else 0
        allocated_bytes += info.st_blocks * 512
        if (entries > 8192 or logical_bytes > 64 * 1024**2 or allocated_bytes > 64 * 1024**2
                or depth > 2 or info.st_uid != os.getuid() or info.st_mode & 0o022):
            raise ValueError("Node cache exceeds owned storage admission")
        if stat.S_ISDIR(info.st_mode):
            with os.scandir(path) as children:
                for child in children:
                    if len(pending) + entries >= 8192:
                        raise ValueError("Node cache exceeds entry admission")
                    pending.append((Path(child.path), depth + 1))
        elif not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError("Node cache contains an unsafe entry")


def start_unit_compile_cache(artifacts, runner, environment):
    release = platform.freedesktop_os_release() if platform.system() == "Linux" else {}
    require_hosted_vm(environment, platform.system(), platform.machine(), release, os.getuid())
    root = artifacts / "node-compile"
    if environment[NODE_CACHE_VARIABLE] != str(root):
        raise ValueError("Node cache capability differs from the current artifacts")
    admit_unit_compile_cache(root)
    existing = {path.name for path in root.iterdir()}
    if (runner not in NODE_CACHE_PHASES or runner in existing
            or (runner == "vitest-main" and existing != {"preflight"})
            or (runner != "vitest-main" and existing)):
        raise ValueError("Node cache phase cannot be repeated or mixed")
    phase = root / runner
    phase.mkdir(mode=0o700)
    return phase


def require_hosted_vm(environment, system, machine, release, uid):
    expected = {
        "GITHUB_ACTIONS": "true",
        "RUNNER_ENVIRONMENT": "github-hosted",
        "RUNNER_OS": "Linux",
        "RUNNER_ARCH": "X64",
        "ImageOS": "ubuntu24",
    }
    if (any(environment.get(key) != value for key, value in expected.items())
            or system != "Linux" or machine != "x86_64" or uid == 0
            or release.get("ID") != "ubuntu" or release.get("VERSION_ID") != "24.04"):
        raise ValueError("Native setup requires a disposable GitHub-hosted Ubuntu 24.04 x64 VM")


def subordinate_options(user, uid, subuid, subgid):
    occupied = []
    missing = []
    for flag, text in (("--add-subuids", subuid), ("--add-subgids", subgid)):
        owned = []
        ranges = []
        for line in text.splitlines():
            if not line.strip() or line.startswith("#"):
                continue
            owner, start, size = line.split(":")
            start, size = int(start), int(size)
            if start < 1 or size < 1 or start + size > 2**32 - 1:
                raise ValueError("Invalid subordinate ID range")
            ranges.append((start, start + size))
            if owner in (user, str(uid)):
                owned.append((start, start + size))
        ordered = sorted(ranges)
        if any(right[0] < left[1] for left, right in zip(ordered, ordered[1:])):
            raise ValueError("Overlapping subordinate ID ranges")
        if owned and not any(end - start >= 65536 for start, end in owned):
            raise ValueError("Existing subordinate range is too small")
        if not owned:
            missing.append(flag)
        occupied.extend(ranges)
    start = 100000
    for low, high in sorted(occupied):
        if start + 65536 <= low:
            break
        if start < high:
            start = high
    if start + 65536 > 2**32 - 1:
        raise ValueError("No available subordinate ID range")
    return [part for flag in missing for part in (flag, f"{start}-{start + 65535}")]


def run(*argv, contents=None, capture=False, env=None):
    result = subprocess.run(argv, input=contents, text=True, check=True, timeout=600, env=env,
                            stdout=subprocess.PIPE if capture else None)
    return result.stdout.strip() if capture else None


def write_system_file(path, contents):
    run("sudo", "tee", path, contents=contents, capture=True)


def assert_worker_outside_manager(proc_root, pid, uid):
    seen = set()
    while pid:
        if pid in seen or len(seen) >= 100:
            raise ValueError("Cannot establish the Actions worker's process ancestry")
        seen.add(pid)
        process = Path(proc_root) / str(pid)
        if f"/user@{uid}.service" in (process / "cgroup").read_text():
            raise ValueError("Refusing to restart the Actions worker's own user manager")
        parent = [line.split()[1] for line in (process / "status").read_text().splitlines()
                  if line.startswith("PPid:")]
        if len(parent) != 1:
            raise ValueError("Cannot establish the Actions worker's parent")
        pid = int(parent[0])


def closed_rootful_socket(path, owner_uid):
    try:
        metadata = Path(path).lstat()
    except FileNotFoundError:
        return False
    if not stat.S_ISSOCK(metadata.st_mode) or metadata.st_uid != owner_uid:
        raise ValueError("Unexpected rootful Docker socket type or owner")
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
        connection.settimeout(1)
        try:
            connection.connect(str(path))
        except OSError as error:
            if error.errno == errno.ENOENT:
                return False
            if error.errno == errno.ECONNREFUSED:
                return True
            raise
    raise ValueError("Rootful Docker socket is still accepting connections")


# Ubuntu 24.04 x64 Chromium + tools from the locked Playwright. Keep this
# fixed list out of workspace command output passed to sudo. Playwright checks
# the completed install against its own dependency set before any test runs.
CHROMIUM_PACKAGES = (
    "xvfb", "fonts-noto-color-emoji", "fonts-unifont", "libfontconfig1", "libfreetype6",
    "xfonts-cyrillic", "xfonts-scalable", "fonts-liberation", "fonts-ipafont-gothic",
    "fonts-wqy-zenhei", "fonts-tlwg-loma-otf", "fonts-freefont-ttf",
    "libasound2t64", "libatk-bridge2.0-0t64", "libatk1.0-0t64", "libatspi2.0-0t64",
    "libcairo2", "libcups2t64", "libdbus-1-3", "libdrm2", "libgbm1", "libglib2.0-0t64",
    "libnspr4", "libnss3", "libpango-1.0-0", "libx11-6", "libxcb1", "libxcomposite1",
    "libxdamage1", "libxext6", "libxfixes3", "libxkbcommon0", "libxrandr2",
)
ROOTLESS_PACKAGES = ("uidmap", "dbus-user-session", "slirp4netns", "apparmor")
# The dedicated capture reads an ASCII agreement table in headless Chromium.
# It never compares pixels. Keep every library, X tool and the Latin fonts.
CAPTURE_UNUSED_FONTS = frozenset((
    "fonts-noto-color-emoji", "fonts-unifont", "fonts-ipafont-gothic",
    "fonts-wqy-zenhei", "fonts-tlwg-loma-otf", "xfonts-cyrillic",
))


def rootless_extras(version):
    # Prepare the package source before refreshing indexes. Resolve extras
    # against the preinstalled engine, never against the repository's latest.
    extras = subprocess.run(["dpkg-query", "-W", "-f=${Version}", "docker-ce-rootless-extras"],
                            text=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10)
    if (extras.returncode != 0 or extras.stdout.strip() != version
            or not all(shutil.which(tool) for tool in ("dockerd-rootless-setuptool.sh", "rootlesskit"))):
        run("sudo", "install", "-m", "0755", "-d", "/etc/apt/keyrings")
        run("sudo", "curl", "--fail", "--silent", "--show-error", "--location",
            "https://download.docker.com/linux/ubuntu/gpg", "-o", "/etc/apt/keyrings/keel-docker.asc")
        run("sudo", "chmod", "0644", "/etc/apt/keyrings/keel-docker.asc")
        write_system_file("/etc/apt/sources.list.d/keel-docker.sources",
                          "Types: deb\nURIs: https://download.docker.com/linux/ubuntu\n"
                          "Suites: noble\nComponents: stable\nArchitectures: amd64\n"
                          "Signed-By: /etc/apt/keyrings/keel-docker.asc\n")
        return (f"docker-ce-rootless-extras={version}",)
    return ()


UBUNTU_SOURCE = Path("/etc/apt/sources.list.d/ubuntu.sources")
DOCKER_PARTS = "/etc/apt/keel-ci.list.d"
INSTALL_CONFIG = Path("/run/keel-install.conf")


def apt_sources(*, docker, prepare=True):
    # GitHub images include unrelated tool repositories. Preserve the entire
    # signed Ubuntu source (including security updates) and, when necessary,
    # the signed Docker source. Leave other indexes untouched for the runner.
    if not UBUNTU_SOURCE.is_file():
        return ()  # Older images use the default sources.list.
    parts = "-"
    if docker:
        parts = DOCKER_PARTS
        if prepare:
            run("sudo", "install", "-d", "-m", "0755", parts)
            run("sudo", "install", "-m", "0644", "/etc/apt/sources.list.d/keel-docker.sources", parts)
    return ("-o", f"Dir::Etc::SourceList={UBUNTU_SOURCE}", "-o", f"Dir::Etc::SourceParts={parts}",
            "-o", "APT::Get::List-Cleanup=false")


# Recover idle connections inside the single 120s package transaction.
# Never retry the service, reuse a failed refresh, or relax signature checks.
TRANSPORT_OPTIONS = (
    "-o", "Acquire::http::Timeout=10", "-o", "Acquire::https::Timeout=10",
    "-o", "Acquire::Retries=2",
)
# Headless runners need the signed package and security indexes. Desktop
# AppStream metadata and command-not-found suggestions serve no apt install.
INDEX_TARGETS = (
    ("Acquire::Languages", "none"),
    ("Acquire::IndexTargets::deb::DEP-11::DefaultEnabled", "false"),
    ("Acquire::IndexTargets::deb::CNF::DefaultEnabled", "false"),
)
INDEX_OPTIONS = TRANSPORT_OPTIONS + tuple(arg for key, value in INDEX_TARGETS for arg in ("-o", f"{key}={value}"))
# Prefer cheaper decompression for signed package indexes on busy VMs. APT
# retains its other supported formats and verifies the selected index against
# the same Release metadata. This does not change package archive selection.
UPDATE_OPTIONS = (*INDEX_OPTIONS, "-qq", "-o", "APT::Update::Error-Mode=any",
                  "-o", "Acquire::CompressionTypes::Order::=gz")
INSTALL_OPTIONS = (*INDEX_OPTIONS, "-y", "--no-install-recommends", "-o", "Dpkg::Use-Pty=0")
# Disposable VMs never render manual pages. Scope dpkg's path filters to
# this one signed install, keeping copyright notices, fonts and locale data.
CI_DOCUMENT_FILTERS = (
    "-o", "Dpkg::Options::=--path-exclude=/usr/share/man/*",
    "-o", "Dpkg::Options::=--path-exclude=/usr/share/doc/*",
    "-o", "Dpkg::Options::=--path-include=/usr/share/doc/*/copyright",
)


# Azure archive downloads can keep a connection open at a trickle until the
# service deadline. Reorder only the runner image's exact three-mirror lists.
# Never pass runner-selected URLs, keys or apt options to a privileged writer.
APT_MIRRORS = Path("/etc/apt/apt-mirrors.txt")
ARCHIVE_FIRST = "/run/keel-apt-mirrors.txt"
UPDATE_NOTIFIER = Path("/etc/apt/apt.conf.d/99update-notifier")
STAMP_ONLY = "/run/keel-update-notifier.conf"
DPKG_STAMP = "if [ -d /var/lib/update-notifier ]; then touch /var/lib/update-notifier/dpkg-run-stamp; fi"


def login_notice():
    # Noble's two optional login banner refreshes scan the whole package
    # database on a VM with no login. Retain the dpkg change stamp. An
    # unfamiliar hook must run unmodified, including any additional commands.
    banner = "/usr/lib/update-notifier/update-motd-updates-available 2>/dev/null || true"
    expected = (f'DPkg::Post-Invoke {{"{DPKG_STAMP}; {banner}";}};\n'
                f'APT::Update::Post-Invoke-Success {{"{banner}";}};\n').encode()
    try:
        info = UPDATE_NOTIFIER.lstat()
        if (stat.S_ISREG(info.st_mode) and info.st_size == len(expected)
                and UPDATE_NOTIFIER.read_bytes() == expected):
            return f'DPkg::Post-Invoke {{"{DPKG_STAMP}";}};\n'
    except OSError:
        pass
    return None


def package_mirrors():
    azure = "http://azure.archive.ubuntu.com/ubuntu/"
    archive = "https://archive.ubuntu.com/ubuntu/"
    security = "https://security.ubuntu.com/ubuntu/"
    # APT queues by host. Keep a suite's signed release and package lists
    # together while the large base archive downloads on a separate queue.
    updates = f"{security}\tpriority:1 release:noble-updates release:noble-security"

    def ordered(*urls, start=1):
        return "".join(f"{url}\tpriority:{i}\n" for i, url in enumerate(urls, start))

    if not APT_MIRRORS.is_file() or APT_MIRRORS.is_symlink():
        return None
    original = APT_MIRRORS.read_bytes()
    if original == ordered(azure, archive, security).encode():
        return updates + "\n" + ordered(archive, azure, security, start=2)
    for region in ("us-east-2", "us-east-1", "us-west-2"):
        aws = f"http://{region}.ec2.archive.ubuntu.com/ubuntu/"
        if original == ordered(aws, archive, security).encode():
            # Retain regional package downloads and all three fallbacks.
            return (f"{updates} type:index\n"
                    f"{archive}\tpriority:2 type:index\n"
                    f"{aws}\tpriority:3\n"
                    f"{archive}\tpriority:4 type:deb\n"
                    f"{security}\tpriority:5\n")
    return None


def package_plan(rootless, *, browser, prepare, early_index=False):
    version = run("dpkg-query", "-W", "-f=${Version}", "docker-ce", capture=True) if rootless else None
    if rootless and not re.fullmatch(r"[a-zA-Z0-9.+:~-]+", version):
        raise ValueError("Unexpected Docker engine version")
    extras = ()
    if rootless and prepare:
        extras = rootless_extras(version)
    elif rootless:
        # The install may already have supplied missing tools. Reconstruct the
        # original transaction, then verify both installed versions below.
        requested = os.environ.get("KEEL_CI_INSTALL_EXTRAS")
        if requested not in ("0", "1"):
            raise ValueError("Missing Docker extras selection")
        if requested == "1":
            extras = (f"docker-ce-rootless-extras={version}",)
    sources = apt_sources(docker=bool(extras), prepare=prepare)
    chromium = CHROMIUM_PACKAGES if browser else ()
    if early_index and rootless and browser and os.environ.get("GROUP") == "pdf":
        chromium = tuple(name for name in chromium if name not in CAPTURE_UNUSED_FONTS)
    packages = chromium + (ROOTLESS_PACKAGES if rootless else ()) + extras
    mirrors = package_mirrors()
    notice = login_notice()
    selection = hashlib.sha256(json.dumps([version, sources, packages, mirrors, notice]).encode()).hexdigest()
    return version, bool(extras), sources, packages, mirrors, notice, f"keel-index-{selection}.service"


def advise_setup_files(rootless, *, parallel=False):
    # Fresh VMs can block on first access to the preinstalled engine,
    # base indexes and dpkg file lists. Never run a tool or treat
    # page-cache residency as installation or verification evidence.
    started = time.monotonic()
    mib = 1024 * 1024
    deadline = started + (2.5 if parallel else 0.25)
    advised = 0

    def advise(path, limit):
        nonlocal advised
        if advised >= limit or time.monotonic() >= deadline:
            return
        try:
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            try:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
                    return
                size = min(info.st_size, limit - advised)
                for offset in range(0, size, mib):
                    if time.monotonic() >= deadline:
                        break
                    length = min(mib, size - offset)
                    os.posix_fadvise(fd, offset, length, os.POSIX_FADV_WILLNEED)
                    advised += length
            finally:
                os.close(fd)
        except OSError:
            pass  # An unavailable hint changes no required check.

    def directory(path, pattern, limit, *, per_file=None):
        if advised >= limit or time.monotonic() >= deadline:
            return
        try:
            with os.scandir(path) as entries:
                for index, entry in enumerate(entries):
                    if index >= 16384 or advised >= limit or time.monotonic() >= deadline:
                        break
                    if pattern.fullmatch(entry.name):
                        advise(entry.path, min(limit, advised + per_file) if per_file else limit)
        except OSError:
            pass

    if parallel:
        # APT can retain the original release indexes across updates.
        # Do not touch downloaded partials or mutable security indexes.
        directory("/var/lib/apt/lists", re.compile(
            r".+_dists_noble_(?:main|universe|restricted|multiverse)_binary-amd64_Packages(?:\.lz4)?"),
            96 * mib)
    indexes = advised
    if rootless:
        for path in ("/usr/bin/docker", "/usr/bin/dockerd", "/usr/bin/containerd",
                     "/usr/bin/runc", "/usr/bin/docker-init", "/usr/bin/containerd-shim-runc-v2",
                     "/usr/libexec/docker/cli-plugins/docker-buildx", "/usr/libexec/docker/cli-plugins/docker-compose"):
            advise(path, indexes + 384 * mib)
    engines = advised - indexes
    limit = advised + 32 * mib
    advise("/var/lib/dpkg/status", limit)
    directory("/var/lib/dpkg/info", re.compile(r".+\.list"), limit)
    if parallel:
        # The libc-bin trigger inspects shared library headers. Use only
        # what remains of the dpkg budget, even for large versioned files.
        directory("/usr/lib/x86_64-linux-gnu", re.compile(r"lib.+\.so(?:\.\d+)*"), limit, per_file=4096)
    print(json.dumps({"readAhead": {"indexBytes": indexes, "dockerBytes": engines,
                                    "packageBytes": advised - engines - indexes,
                                    "seconds": round(time.monotonic() - started, 3)}}), flush=True)


def package_helper_config(docker):
    # apt-extracttemplates and Playwright's apt simulation start their own
    # APT clients. Match the install's signed sources so those clients can
    # reuse its indexes. APT still checks validity and reads dpkg status.
    options = (("Dir::Etc::SourceList", UBUNTU_SOURCE),
               ("Dir::Etc::SourceParts", DOCKER_PARTS if docker else "-"), *INDEX_TARGETS)
    return "".join(f'{key} "{value}";\n' for key, value in options)


def start_package_index(*, rootless=False, browser=True):
    _, extras, sources, packages, mirrors, notice, unit = package_plan(
        rootless, browser=browser, prepare=True, early_index=True)
    paths = []
    if mirrors:
        # A private, read-only bind keeps the system mirror list and the
        # identity of the signed indexes unchanged for other commands.
        write_system_file(ARCHIVE_FIRST, mirrors)
        paths.append(f"{ARCHIVE_FIRST}:{APT_MIRRORS}")
    if notice:
        write_system_file(STAMP_ONLY, notice)
        paths.append(f"{STAMP_ONLY}:{UPDATE_NOTIFIER}")
    bindings = ("--property=BindReadOnlyPaths=" + " ".join(paths),) if paths else ()
    mode = ("runner-default" if not mirrors else
            "split-index" if "type:index" in mirrors else "split-suites")
    print(json.dumps({"ubuntuMirror": mode}), flush=True)
    print(json.dumps({"loginBanner": "stamp-only" if notice else "runner-default"}), flush=True)
    # Keep refreshed indexes compressed on disposable hosts. APT still
    # authenticates them before installation and selects the same archives.
    command = ("/usr/bin/apt-get", "update", *sources, *UPDATE_OPTIONS,
               "-o", "Acquire::GzipIndexes=true")
    # The transient service has no terminal. Feed debconf its unattended
    # defaults and distinguish package retrieval from unpacking and hooks.
    config = ()
    if sources:
        write_system_file(str(INSTALL_CONFIG), package_helper_config(extras))
        config = (f"APT_CONFIG={INSTALL_CONFIG}",)
    install = (*config, "/usr/bin/apt-get", "install", *sources, *INSTALL_OPTIONS, *CI_DOCUMENT_FILTERS,
               "-o", "DPkg::Pre-Invoke::=echo keel-apt-dpkg >&2", *packages)
    command = ("/bin/sh", "-ec", "echo keel-apt-update >&2 && " + shlex.join(command)
               + " && echo keel-apt-install >&2 && DEBIAN_FRONTEND=noninteractive "
               + shlex.join(install) + " && echo keel-apt-done >&2")
    run("sudo", "systemd-run", "--quiet", "--no-block", f"--unit={unit}",
        "--property=Type=oneshot", "--property=RemainAfterExit=yes", "--property=TimeoutStartSec=120",
        *bindings, *command)
    return extras


def last_package_phase(unit):
    # Never print package logs or let missing diagnostics mask a setup failure.
    try:
        result = subprocess.run(
            ["sudo", "-n", "journalctl", "--quiet", "--no-pager", "--boot", "--unit", unit,
             "--output=cat", "--grep=^keel-apt-(update|install|dpkg)$", "--lines=1"],
            capture_output=True, check=True, timeout=5)
        return {b"keel-apt-update": "update", b"keel-apt-install": "install", b"keel-apt-dpkg": "dpkg"}.get(
            result.stdout.strip(), "unknown")
    except (OSError, subprocess.SubprocessError):
        return "unknown"


def package_seconds(unit):
    # Limit this boot's journal lookup to phase markers and known dpkg
    # triggers. Only return elapsed times and fixed names, never log text.
    try:
        result = subprocess.run([
            "sudo", "-n", "journalctl", "--quiet", "--no-pager", "--boot", "--unit", unit,
            "--output=json", "--output-fields=MESSAGE",
            "--grep=^(keel-apt-(update|install|dpkg|done)|Processing triggers for (man-db|libc-bin|fontconfig|dbus) .*)$",
            "--reverse", "--lines=12",
        ], capture_output=True, check=True, timeout=2)
        markers = []
        triggers = []
        for line in reversed(result.stdout.splitlines()):
            event = json.loads(line)
            trigger = re.match(r"Processing triggers for (man-db|libc-bin|fontconfig|dbus) ", event["MESSAGE"])
            if trigger:
                triggers.append((trigger[1], int(event["__MONOTONIC_TIMESTAMP"])))
            else:
                markers.append(event)
        steps = [m["MESSAGE"] for m in markers]
        # A runner with every dependency already installed can skip dpkg.
        if steps not in (["keel-apt-update", "keel-apt-install", "keel-apt-done"],
                         ["keel-apt-update", "keel-apt-install", "keel-apt-dpkg", "keel-apt-done"]):
            return None
        begin, install, *dpkg, end = (int(m["__MONOTONIC_TIMESTAMP"]) for m in markers)
        if 0 <= begin <= install <= end <= begin + 120_000_000:
            times = {"update": round((install - begin) / 1e6, 3), "install": round((end - install) / 1e6, 3)}
            if dpkg:
                if not install <= dpkg[0] <= end:
                    return None
                times["beforeDpkg"] = round((dpkg[0] - install) / 1e6, 3)
                times["dpkgAndHooks"] = round((end - dpkg[0]) / 1e6, 3)
                if triggers and all(dpkg[0] <= at <= end for _, at in triggers):
                    times["triggerStartsAfterDpkg"] = [[name, round((at - dpkg[0]) / 1e6, 3)] for name, at in triggers]
            return times
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError):
        pass
    return None


def require_package_index(unit):
    # After orders the check behind a pending refresh without starting it
    # again. Only a successful oneshot remains active. Missing, failing and
    # timed-out jobs all fail closed, even if apt has old lists on disk.
    try:
        run("sudo", "systemd-run", "--quiet", "--wait", "--collect", f"--property=After={unit}",
            "/usr/bin/systemctl", "is-active", "--quiet", unit)
    except subprocess.CalledProcessError:
        print(f"Signed package service failed. Last phase was {last_package_phase(unit)}.", flush=True)
        raise
    seconds = package_seconds(unit)
    run("sudo", "systemctl", "stop", unit)
    print(json.dumps({"signedPackageSeconds": seconds}), flush=True)


def stage_user_delegation(uid):
    delegation = f"/etc/systemd/system/user@{uid}.service.d"
    run("sudo", "install", "-d", "-m", "0755", delegation)
    write_system_file(delegation + "/keel-ci.conf", "[Service]\nDelegate=cpu cpuset io memory pids\n")
    run("sudo", "systemctl", "daemon-reload")


def install_system_packages(*, rootless, browser, early_index):
    if rootless or browser:
        version, extras, sources, packages, _, _, unit = package_plan(
            rootless, browser=browser, prepare=not early_index, early_index=early_index)
        if early_index:
            # Overlap the drop-in with the signed install and workspace.
            # Restart and engine admission still require both to succeed.
            if rootless:
                stage_user_delegation(os.getuid())
            started = time.monotonic()
            require_package_index(unit)
            print(json.dumps({"signedPackageWait": round(time.monotonic() - started, 3)}), flush=True)
        else:
            run("sudo", "apt-get", "update", *sources, *UPDATE_OPTIONS)
            run("sudo", "apt-get", "install", *sources, *INSTALL_OPTIONS, *packages)
        if rootless:
            for package in ("docker-ce", "docker-ce-rootless-extras"):
                if run("dpkg-query", "-W", "-f=${Version}", package, capture=True) != version:
                    raise ValueError("Docker and rootless extras must match the original engine version")
        if early_index and sources and browser:
            expected = package_helper_config(extras).encode()
            info = INSTALL_CONFIG.lstat()
            if (not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022
                    or info.st_size != len(expected) or INSTALL_CONFIG.read_bytes() != expected):
                raise ValueError("Unexpected APT helper configuration")
            return {"APT_CONFIG": str(INSTALL_CONFIG)}
    return {}


def bootstrap_dependencies(*, shell_only=False, rootless=False, browser=True, early_index=False):
    # One apt transaction overlaps the frozen install and browser download.
    # No Docker service changes until both branches have completed.
    if early_index and not (rootless or browser):
        raise ValueError("No package refresh for workspace-only setup")
    target = ("bootstrap-shell-ci" if shell_only else "bootstrap-ci") if browser else "bootstrap-workspace-ci"
    with ThreadPoolExecutor(max_workers=1) as worker:
        tools = worker.submit(run, "make", target)
        config = install_system_packages(rootless=rootless, browser=browser, early_index=early_index)
        tools.result()
    if browser:
        run("node", "node_modules/@playwright/test/cli.js", "install-deps", "chromium", "--dry-run",
            env={**os.environ, **config})


ROOTFUL_SERVICES = ("docker.service", "docker.socket", "containerd.service")


def disable_rootful_docker():
    run("sudo", "systemctl", "mask", "--now", *ROOTFUL_SERVICES)
    assert_rootful_docker_disabled()


def assert_rootful_docker_disabled():
    # One systemctl invocation. Bind both properties to each unit's identity
    # and reject duplicates, missing units and incomplete output.
    report = run("systemctl", "show", "--property=Id,ActiveState,UnitFileState", *ROOTFUL_SERVICES, capture=True)
    actual = sorted(sorted(block.splitlines()) for block in report.split("\n\n"))
    expected = sorted(["ActiveState=inactive", f"Id={service}", "UnitFileState=masked"] for service in ROOTFUL_SERVICES)
    if actual != expected:
        raise ValueError("Every rootful container service must be inactive and masked")
    if closed_rootful_socket("/run/docker.sock", 0):
        run("sudo", "rm", "--", "/run/docker.sock")
    if os.path.lexists("/run/docker.sock"):
        raise ValueError("Rootful Docker socket remains available")


def start_pdf_engine(runtime, uid, *, secondary):
    # Use systemd's readiness notification instead of installing a persistent
    # user service and Docker CLI context on a disposable runner. The build
    # engine needs network access for the signed refresh. The second daemon
    # imports only local images by digest and never needs a bridge.
    name = "keel-proof" if secondary else "keel-pdf"
    state = runtime / name
    data = Path.home() / ".local/share" / name
    state.mkdir(mode=0o700)
    data.mkdir(mode=0o700, parents=True)
    endpoint = (state if secondary else runtime) / "docker.sock"
    if os.path.lexists(endpoint):
        raise ValueError("PDF Docker socket must be fresh")
    isolation = ("--bridge=none", "--iptables=false", "--ip-masq=false", "--ip-forward=false")
    run("systemd-run", "--user", f"--unit={name}.service",
        "--property=Type=notify", "--property=NotifyAccess=all", "--property=Delegate=yes",
        "--property=TimeoutStartSec=30", "--property=RuntimeMaxSec=420",
        f"--setenv=DOCKERD_ROOTLESS_ROOTLESSKIT_STATE_DIR={state}/rootlesskit",
        "/usr/bin/dockerd-rootless.sh", f"--host=unix://{endpoint}", f"--data-root={data}",
        f"--exec-root={state}/exec", f"--pidfile={state}/docker.pid",
        *(isolation if secondary else ()))
    info = endpoint.lstat()
    if not stat.S_ISSOCK(info.st_mode) or info.st_uid != uid:
        raise ValueError("Invalid PDF Docker socket")
    return endpoint


def start_pdf_engines(runtime, uid):
    # Both hosted groups require two attested engines, each with its own
    # cgroups, data root and one-container admission lock.
    with ThreadPoolExecutor(max_workers=1) as pool:
        second = pool.submit(start_pdf_engine, runtime, uid, secondary=True)
        primary = start_pdf_engine(runtime, uid, secondary=False)
        second.result()
        return primary


def prepare_rootless_engine(user, uid, *, parallel=False):
    started = time.monotonic()
    if Path(shutil.which("rootlesskit") or "").resolve() != Path("/usr/bin/rootlesskit"):
        raise ValueError("Use the package-installed rootlesskit AppArmor path")
    apparmor = json.loads(run("sudo", "aa-status", "--json", capture=True))
    if not any(name in apparmor.get("profiles", {}) for name in ("rootlesskit", "/usr/bin/rootlesskit")):
        raise ValueError("The packaged rootlesskit AppArmor allowance is not loaded")
    options = subordinate_options(user, uid, Path("/etc/subuid").read_text(), Path("/etc/subgid").read_text())
    if options:
        run("sudo", "usermod", *options, user)
    assert_worker_outside_manager("/proc", os.getpid(), uid)
    if not parallel:
        stage_user_delegation(uid)
    run("sudo", "loginctl", "enable-linger", user)
    run("sudo", "systemctl", "restart", f"user@{uid}.service")
    runtime = Path(f"/run/user/{uid}")
    if runtime.stat().st_uid != uid or not (runtime / "bus").is_socket():
        raise ValueError("A real user systemd session is required")
    os.environ["XDG_RUNTIME_DIR"] = str(runtime)
    os.environ["DBUS_SESSION_BUS_ADDRESS"] = f"unix:path={runtime}/bus"
    run("systemctl", "--user", "start", "dbus.service")
    control_group = run("systemctl", "show", f"user@{uid}.service", "-p", "ControlGroup", "--value", capture=True)
    controllers = (Path("/sys/fs/cgroup") / control_group.lstrip("/") / "cgroup.controllers").read_text().split()
    if not {"cpu", "memory", "pids"}.issubset(controllers):
        raise ValueError("Required user cgroup controllers are not delegated")
    disable_rootful_docker()
    run("dockerd-rootless-setuptool.sh", "check")
    if parallel:
        prepared = time.monotonic()
        endpoint = start_pdf_engines(runtime, uid)
        print(json.dumps({"rootlessPreparation": round(prepared - started, 3),
                          "rootlessStart": round(time.monotonic() - prepared, 3)}), flush=True)
        return runtime, controllers, endpoint
    run("dockerd-rootless-setuptool.sh", "install")
    run("systemctl", "--user", "start", "docker.service")
    socket = runtime / "docker.sock"
    if not socket.is_socket() or socket.stat().st_uid != uid:
        raise ValueError("Rootless Docker socket is missing or has the wrong owner")
    return runtime, controllers, socket


def check_chromium_dependencies(env, *, capture=False):
    if capture and env.get("GROUP") != "pdf":
        raise ValueError("Unexpected PDF capture host")
    try:
        run("node", "node_modules/@playwright/test/cli.js", "install-deps", "chromium", "--dry-run",
            env=env, capture=capture)
    except subprocess.CalledProcessError as error:
        # The pinned Playwright CLI exits 1 for an apt simulation that would
        # install any package. Accept only its complete, exact font inventory.
        if not capture or error.returncode != 1 or not isinstance(error.stdout, str):
            raise
        lines = error.stdout.splitlines()
        items = lines[1:]
        if (not items or lines[0] != f"Missing system dependencies ({len(items)}):"
                or len(items) != len(set(items))
                or not set(items) <= {"  " + name for name in CAPTURE_UNUSED_FONTS}):
            raise
        print(f"Headless PDF capture needs no additional language fonts ({len(items)} omitted)", flush=True)


def prepare_browser(packages, env, shell_only=True, *, capture=False):
    # The download only needs the frozen workspace. Playwright's dry-run also
    # needs the final Ubuntu package set. Keep Docker's environment separate.
    flags = ("--only-shell",) if shell_only else ()
    start = time.monotonic()
    run("node", "node_modules/@playwright/test/cli.js", "install", *flags, "chromium", env=env)
    downloaded = time.monotonic()
    config = packages.result()
    ready = time.monotonic()
    check_chromium_dependencies({**env, **config}, capture=capture)
    print(json.dumps({"browserInstall": round(downloaded-start, 3),
                      "packageWait": round(ready-downloaded, 3),
                      "dependencyCheck": round(time.monotonic()-ready, 3)}), flush=True)


# Same standalone installer as the frozen workspace. Only the downloaded
# browser files survive on this VM. The workspace CLI still verifies the
# installation and OS dependencies before admitting a browser.
CORE_VERSION = "1.66.1"
CORE_INTEGRITY = "lP5efAl+gYWinAxY57w9Nmrx84KG5xTxwNkMp+wygEFVXHLLjSIoVqRqW0DgJlLcTdr4qOKjyiyMb3tLHxJBAg=="


def stage_browser(*, shell_only):
    pin = f"  playwright-core@{CORE_VERSION}:\n    resolution: {{integrity: sha512-{CORE_INTEGRITY}}}"
    if "\n" + pin + "\n" not in Path("pnpm-lock.yaml").read_text():
        raise ValueError("Review the pinned browser installer against the lockfile")
    start = time.monotonic()
    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / "core.tgz"
        run("curl", "--proto", "=https", "--proto-redir", "=https", "-fsSL", "--max-time", "45",
            "--max-filesize", "16777216",
            f"https://registry.npmjs.org/playwright-core/-/playwright-core-{CORE_VERSION}.tgz",
            "-o", str(archive))
        with archive.open("rb") as stream:
            if hashlib.file_digest(stream, "sha512").digest() != base64.b64decode(CORE_INTEGRITY, validate=True):
                raise ValueError("Browser installer integrity mismatch")
        run("tar", "--extract", "--gzip", "--no-same-owner", "--strip-components=1",
            "-f", str(archive), "-C", tmp)
        flags = ("--only-shell",) if shell_only else ()
        run("node", str(Path(tmp) / "cli.js"), "install", *flags, "chromium")
    print(json.dumps({"stageBrowser": round(time.monotonic()-start, 3)}), flush=True)


def join_staged_browser(root):
    try:
        result = subprocess.check_output(["cat", str(root / "browser")], timeout=120)
    finally:
        print((root / "browser.log").read_text(), end="", flush=True)
    if result != b"ok\n":
        raise ValueError("Early browser installation failed")


def install_browser_workspace(*, shell_only):
    # The independently pinned installer never reads node_modules. Both jobs
    # must finish before the workspace CLI can recheck its own browser.
    with ThreadPoolExecutor(max_workers=1) as pool:
        tools = os.environ.get("KEEL_TOOLS")
        browser = (pool.submit(join_staged_browser, Path(tools)) if tools else
                   pool.submit(stage_browser, shell_only=shell_only))
        run("make", "bootstrap-workspace-ci")
        browser.result()


def prepare_capture_runtime(user, uid):
    # Only the dedicated PDF capture VM needs both Chromium and a daemon.
    # Start Docker after both installs and the engine version checks. Join the
    # browser before publishing any socket, environment or verification input.
    with ThreadPoolExecutor(max_workers=2) as pool:
        packages = pool.submit(install_system_packages, rootless=True, browser=True, early_index=True)
        install_browser_workspace(shell_only=True)
        browser = pool.submit(prepare_browser, packages, os.environ.copy(), capture=True)
        packages.result()
        engine = prepare_rootless_engine(user, uid, parallel=True)
        browser.result()
        return engine


def attest_pdf_engine(endpoint):
    # Use the same socket-bound, isolated Docker client as the live proofs.
    # A default CLI context must never attest a different engine.
    started = time.monotonic()
    with tempfile.TemporaryDirectory() as config:
        run("node", "--import", "tsx", "--input-type=module", "-e", """
            import { assertSandboxEngine, dockerCommand } from "./scripts/pdf-sandbox.ts";
            const started = performance.now();
            const command = dockerCommand(process.argv[1], process.argv[2]);
            const info = await command(["info", "--format", "{{json .}}"]);
            if (info.code !== 0) throw new Error("Cannot inspect PDF engine");
            assertSandboxEngine(JSON.parse(info.output));
            console.log(JSON.stringify({engineInfoMs: Math.round(performance.now() - started)}));
        """, str(endpoint), config)
    print(json.dumps({"engineCheck": round(time.monotonic() - started, 3)}), flush=True)


def browser_build(group):
    # One writer per build directory. The locked workspace and pinned
    # Chromium download are already complete. Leave the signed service
    # running while Playwright warms the isolated application servers.
    key = os.environ.get("KEEL_WEB_BUILD_KEY")
    if key:
        web = runpy.run_path(str(Path(__file__).with_name("ci-web-build.py")))
        if group == web["BUILDER"]:
            raise ValueError("Clean build owner must not restore assets")
        day = web["CACHE"]["today"]()
        base = web["restore_prefix"](key, day, web["prefix"](day))
        if base:
            web["restore"](web["ARCHIVE"], web["DIST"], key, base)
            run("node", "scripts/check-web-entry-budget.mjs")
            print("Verified cached production assets and entry budget", flush=True)
        else:
            key = None  # The archive may age out while the job starts.
    if not key:
        run("pnpm", "--filter", "@keel/web", "build")
    assert_rootful_docker_disabled()
    return bool(key)


SCOPED_BROWSERS = ("catalogue", "browser-tests", "feature")


def require_host_browser(group, *, selection=None):
    if selection is not None:
        if group not in SCOPED_BROWSERS or group != os.environ.get("PROFILE") or not selection:
            raise ValueError("browser setup scope differs from event")
        # Use the exact lane plan resolved by the foreground selector. Do
        # not fork Git with a pre-exec hook from a provisioning thread.
        shell_only = "sessions" not in selection
    else:
        hosts = runpy.run_path(str(Path(__file__).with_name("ci-shards.py")))["BROWSER_GROUPS"]
        if group not in hosts or group != os.environ.get("GROUP"):
            raise ValueError("Unexpected browser verification host")
        shell_only = browser_shell_only(group, hosts)
    require_hosted_vm(os.environ, platform.system(), platform.machine(),
                      platform.freedesktop_os_release(), os.getuid())
    with ThreadPoolExecutor(max_workers=1) as pool:
        packages = pool.submit(install_system_packages, rootless=False, browser=True, early_index=True)
        prepare_browser(packages, os.environ.copy(), shell_only)
    assert_rootful_docker_disabled()


def browser_shell_only(group, hosts):
    # Provider restarts use chromium.executablePath(). Keep the full browser
    # on their host through both staging and the locked workspace recheck.
    return "sessions" not in hosts[group] if group in hosts else group == "pdf"


def main(*, tests_only=False, start_index=False, parallel=False, build_browser=None, prefetch=False,
         read_ahead=False):
    release = platform.freedesktop_os_release() if platform.system() == "Linux" else {}
    uid = os.getuid()
    require_hosted_vm(os.environ, platform.system(), platform.machine(), release, uid)
    if read_ahead:
        group = os.environ.get("GROUP")
        hosts = runpy.run_path(str(Path(__file__).with_name("ci-shards.py")))["BROWSER_GROUPS"]
        if (group not in (*hosts, "pdf", "deadlines") or tests_only or start_index or parallel
                or build_browser is not None or prefetch):
            raise ValueError("Unexpected read-ahead host or mode")
        advise_setup_files(group in ("pdf", "deadlines"), parallel=True)
        return
    if run("stat", "-fc", "%T", "/sys/fs/cgroup", capture=True) != "cgroup2fs":
        raise ValueError("Native setup requires cgroup v2")
    user = run("id", "-un", capture=True)
    if prefetch:
        group = os.environ.get("GROUP")
        hosts = runpy.run_path(str(Path(__file__).with_name("ci-shards.py")))["BROWSER_GROUPS"]
        if (group not in (*hosts, "pdf") or tests_only or start_index or parallel or build_browser):
            raise ValueError("Unexpected browser staging host")
        stage_browser(shell_only=browser_shell_only(group, hosts))
        return
    environment_file = Path(os.environ["GITHUB_ENV"]).resolve(strict=True)
    if not environment_file.is_relative_to(Path(os.environ["RUNNER_TEMP"]).resolve(strict=True)):
        raise ValueError("Unexpected GitHub environment output path")
    if build_browser is not None:
        groups = runpy.run_path(str(Path(__file__).with_name("ci-shards.py")))["BROWSER_GROUPS"]
        if (build_browser not in groups or build_browser != os.environ.get("GROUP")
                or tests_only or start_index or parallel):
            raise ValueError("Unexpected browser build host")
        restored = browser_build(build_browser)
        web = runpy.run_path(str(Path(__file__).with_name("ci-web-build.py")))
        with Path(".tugling/local/web-build.json").open("x") as output:
            json.dump(dict(web=web["fingerprint"](web["DIST"]), restored=restored), output)
        return
    if start_index:
        group = os.environ.get("GROUP")
        rootless = group in ("pdf", "deadlines")
        if not rootless and group not in ("browsers", "positions", "sources", "development", "mocked", "simulated", "gallery",
                                           "web", *SCOPED_BROWSERS):
            raise ValueError("Unexpected host for package refresh")
        if not rootless:
            disable_rootful_docker()
        extras = start_package_index(rootless=rootless, browser=group != "deadlines")
        if group in ("web", *SCOPED_BROWSERS):
            advise_setup_files(False)
        if rootless:
            with environment_file.open("a") as handle:
                print(f"KEEL_CI_INSTALL_EXTRAS={int(extras)}", file=handle)
        return
    if tests_only:
        plan = runpy.run_path(str(Path(__file__).with_name("ci-shards.py")))
        group = os.environ.get("GROUP")
        if parallel and group in SCOPED_BROWSERS:
            # Signed packages are already installing. The scoped executor
            # joins that transaction and checks Chromium before launch.
            assert_rootful_docker_disabled()
            run("make", "bootstrap-workspace-ci")
            return
        browser_hosts = (*plan["BROWSER_GROUPS"], "web")
        if group not in (*plan["UNIT_GROUPS"], *browser_hosts, *plan["SOURCE_GROUPS"], plan["CLI_SEED"]):
            raise ValueError("unexpected test host")
        if parallel and group in plan["BROWSER_GROUPS"]:
            assert_rootful_docker_disabled()
            install_browser_workspace(shell_only=browser_shell_only(group, plan["BROWSER_GROUPS"]))
            return
        early_browser = parallel and group in browser_hosts
        if not early_browser:
            disable_rootful_docker()
        bootstrap_dependencies(
            browser=group in browser_hosts,
            early_index=early_browser,
            shell_only=browser_shell_only(group, plan["BROWSER_GROUPS"]))
        if early_browser:
            assert_rootful_docker_disabled()
        if group in plan["UNIT_GROUPS"]:
            cache = prepare_unit_compile_cache(Path(__file__).resolve().parent.parent / ".tugling/local/pilot")
            with environment_file.open("a") as handle:
                print(f"{NODE_CACHE_VARIABLE}={cache}", file=handle)
        return
    deadlines = os.environ.get("GROUP") == "deadlines"
    if parallel and os.environ.get("GROUP") == "pdf":
        runtime, controllers, socket = prepare_capture_runtime(user, uid)
    else:
        bootstrap_dependencies(shell_only=os.environ.get("GROUP") == "pdf", rootless=True, browser=not deadlines,
                               early_index=parallel)
        runtime, controllers, socket = prepare_rootless_engine(user, uid, parallel=parallel)
    if deadlines and not parallel:
        start_pdf_engine(runtime, uid, secondary=True)
    attest_pdf_engine(socket)
    os.environ["KEEL_PDF_SANDBOX_SOCKET"] = str(socket)
    os.environ["DOCKER_HOST"] = f"unix://{socket}"
    os.environ[NODE_CACHE_VARIABLE] = str(prepare_unit_compile_cache(
        Path(__file__).resolve().parent.parent / ".tugling/local/pilot"))
    with environment_file.open("a") as handle:
        for key in ("XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "KEEL_PDF_SANDBOX_SOCKET", "DOCKER_HOST", NODE_CACHE_VARIABLE):
            handle.write(f"{key}={os.environ[key]}\n")
    print(json.dumps({"runtime": "github-hosted-ubuntu24-x64", "docker": "rootless",
                      "controllers": sorted(controllers), "cpus": os.cpu_count(),
                      "imageVersion": os.environ.get("ImageVersion")}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--build-browser")
    parser.add_argument("--stage-browser", dest="prefetch", action="store_true")
    parser.add_argument("--read-ahead", action="store_true")
    parser.add_argument("--tests-only", action="store_true")
    parser.add_argument("--start-index", action="store_true")
    parser.add_argument("--parallel", action="store_true")
    main(**vars(parser.parse_args()))

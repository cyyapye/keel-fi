"""Bounded private image scan/reproduction on an explicitly admitted Linux x64 runner.

No uploader or cloud credentials. Output must be an existing private directory
outside the checkout. The private storage transport and CI activation are separate
owner decisions; this command never publishes a raw report or starts a VM.
"""
import argparse
from datetime import date, datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import uuid

TARGETS = ("reader", "probe", "scanner", "development")
GRYPE_VERSION = "0.124.0"
GRYPE_ARCHIVE_SHA = "eac3d7bfde660dcf286c32da3e470e1dd957fe5fe31bf4b32967587b35fb28fe"
REPORT_LIMIT = 12 * 1024 * 1024
DATABASE_LIMIT = 512 * 1024 * 1024
SHA = re.compile(r"[a-f0-9]{40}")
HASH = re.compile(r"[a-f0-9]{64}")
RUN_ROOT = Path("/private/tmp/keel-test-runs") / str(os.getuid())


class ResourceLimit(ValueError):
    """Abort the entire managed job; never continue beside an expired child."""


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(block)
    return value.hexdigest()


def regular(path, limit):
    require(path.resolve() == path.absolute() and path.is_file(), "redirected evidence input")
    info = path.stat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and 0 < info.st_size <= limit,
            "invalid evidence input size or links")
    return path


def private_directory(path):
    require(path.is_absolute() and path.resolve() == path and path.is_dir(), "missing private directory")
    info = path.stat()
    require(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700,
            "private directory must be owned and mode 0700")
    return path


def inventory(sbom):
    require(sbom["bomFormat"] == "CycloneDX", "missing complete SBOM")
    artifacts = sbom["components"]
    require(isinstance(artifacts, list) and 0 < len(artifacts) <= 10000, "missing package inventory")
    packages = []
    for package in artifacts:
        values = [package["name"], package.get("version", ""), package["type"],
                  package.get("group", ""), package.get("purl", "")]
        require(all(isinstance(v, str) and len(v) <= 2048 for v in values) and values[0] and values[2], "invalid package")
        require(not package.get("components"), "unsupported nested SBOM")
        packages.append(values)
    return sorted(packages)


def counts(report):
    matches = report["matches"]
    require(isinstance(matches, list) and len(matches) <= 100000, "invalid findings")
    result = dict(total=len(matches), high=0, critical=0, urgent=0)
    for item in matches:
        vuln = item["vulnerability"]
        severity, state = vuln["severity"], vuln["fix"]["state"]
        require(severity in ("Negligible", "Low", "Medium", "High", "Critical", "Unknown")
                and state in ("fixed", "not-fixed", "unknown", "wont-fix", ""), "unknown vulnerability classification")
        if severity in ("High", "Critical"):
            result[severity.lower()] += 1
            result["urgent"] += state == "fixed"
            # The pinned scanner also emits an empty fix state. Retain the
            # evidence without treating a missing decision as a cleared risk.
            if state in ("", "unknown"):
                result["unknown_fix"] = result.get("unknown_fix", 0) + 1
    return result


def compare(original, rebuilt):
    """Exact scanner/database/source identity precedes any drift comparison."""
    for key in ("source_sha", "build_date", "platform", "grype_version", "grype_archive_sha256", "database_sha256", "driver_sha256"):
        require(original[key] == rebuilt[key], "reproduction input mismatch")
    require(set(original["images"]) == set(rebuilt["images"]), "missing reproduced target")
    return {target: {"image_changed": original["images"][target]["image"] != rebuilt["images"][target]["image"],
                     "packages_changed": original["images"][target]["packages_sha256"] != rebuilt["images"][target]["packages_sha256"],
                     "findings_changed": original["images"][target]["findings_sha256"] != rebuilt["images"][target]["findings_sha256"]}
            for target in original["images"]}


def load_capture(receipt_path):
    """Read back every retained report; a manifest alone is not private proof."""
    regular(receipt_path, 64 * 1024)
    private_directory(receipt_path.parent)
    receipt = json.loads(receipt_path.read_bytes())
    require(receipt["schema"] == 1 and receipt["complete"] is True and receipt["failures"] == []
            and set(receipt["images"]) == set(TARGETS) and receipt["platform"] == "linux/amd64"
            and receipt["grype_version"] == GRYPE_VERSION and receipt["grype_archive_sha256"] == GRYPE_ARCHIVE_SHA,
            "incomplete private capture")
    require(re.fullmatch(r"scan-[a-f0-9]{32}", receipt["capture_id"])
            and receipt["capture_id"] == receipt_path.parent.name, "copied capture identity")
    require(SHA.fullmatch(receipt["source_sha"]) and HASH.fullmatch(receipt["database_sha256"])
            and HASH.fullmatch(receipt["driver_sha256"]), "invalid private provenance")
    for target, item in receipt["images"].items():
        path = regular(receipt_path.parent / (target + ".json"), REPORT_LIMIT)
        require(digest(path) == item["report_sha256"], "private report changed")
        report = json.loads(path.read_bytes())
        sbom_path = regular(receipt_path.parent / (target + "-sbom.json"), REPORT_LIMIT)
        require(digest(sbom_path) == item["sbom_sha256"], "private SBOM changed")
        packages = inventory(json.loads(sbom_path.read_bytes()))
        report_identity(report, item["image"], receipt["database_status"], date.fromisoformat(receipt["build_date"]))
        require(canonical_hash(packages) == item["packages_sha256"]
                and counts(report) == item["counts"]
                and canonical_hash(finding_inventory(report)) == item["findings_sha256"], "private evidence changed")
    require(sum(p.stat().st_size for p in receipt_path.parent.iterdir()) <= REPORT_LIMIT,
            "private capture exceeds budget")
    return receipt


def database_identity(status, day):
    require(status["valid"] is True and not status.get("error")
            and re.fullmatch(r"v?6\.[0-9]+\.[0-9]+", status["schemaVersion"]), "invalid scanner database")
    built = datetime.fromisoformat(status["built"].replace("Z", "+00:00"))
    require(built.tzinfo is not None and 0 <= (day - built.astimezone(timezone.utc).date()).days <= 5,
            "stale or future scanner database")
    return {key: status[key] for key in ("schemaVersion", "built")}


def report_identity(report, image, status, day):
    descriptor = report["descriptor"]
    require(re.fullmatch(r"sha256:[a-f0-9]{64}", image)
            and report["source"]["target"]["imageID"] == image, "wrong scanned image")
    require(descriptor["name"] == "grype" and descriptor["version"].removeprefix("v") == GRYPE_VERSION
            and report["source"]["type"] == "image",
            "wrong scanned image or scanner")
    require(database_identity(descriptor["db"]["status"], day) == database_identity(status, day),
            "scanner database changed")
    require(not report.get("ignoredMatches"), "suppressed private findings")


def canonical_hash(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def finding_inventory(report):
    rows = []
    for match in report["matches"]:
        vuln, package = match["vulnerability"], match["artifact"]
        row = [vuln["id"], vuln["namespace"], vuln["severity"], vuln["fix"]["state"],
               package["name"], package["version"], package["type"]]
        require(all(isinstance(v, str) and len(v) <= 2048 for v in row), "invalid matched package")
        versions = vuln["fix"].get("versions", [])
        require(isinstance(versions, list) and all(isinstance(v, str) for v in versions), "invalid fixed versions")
        rows.append(row + [sorted(versions)])
    return sorted(rows)


class Commands:
    """Keep children in the managed runner's cancellable process group."""
    def __init__(self, directory, cwd=None):
        self.directory = directory
        self.cwd = cwd
        self.deadline = time.monotonic() + 35 * 60
        self.sequence = 0

    def run(self, args, seconds, *, env=None, limit=REPORT_LIMIT, extra=(), producer=None):
        if time.monotonic() >= self.deadline:
            raise ResourceLimit("image job deadline exhausted")
        self.sequence += 1
        output = self.directory / f"command-{self.sequence}.out"
        errors = self.directory / f"command-{self.sequence}.err"
        end = min(self.deadline, time.monotonic() + seconds)
        def output_size():
            return sum(p.stat().st_size for p in (output, errors, *extra) if p.exists())
        with output.open("xb") as out, errors.open("xb") as err:
            source = child = None
            try:
                if producer:
                    source = subprocess.Popen(producer, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                              stderr=err, env=env, cwd=self.cwd)
                child = subprocess.Popen(args, stdin=source.stdout if source else subprocess.DEVNULL,
                                         stdout=out, stderr=err, env=env, cwd=self.cwd)
                if source:
                    source.stdout.close()
                while child.poll() is None or (source and source.poll() is None):
                    if time.monotonic() >= end:
                        raise ResourceLimit("image command deadline exhausted")
                    if output_size() > limit:
                        raise ResourceLimit("image command output exhausted")
                    time.sleep(0.05)
                if output_size() > limit:
                    raise ResourceLimit("image command output exhausted")
                require(child.returncode == 0 and (not source or source.returncode == 0), "image command failed")
                return output
            finally:
                for process in (child, source):
                    if process:
                        process.kill()
                        process.wait()


def image_config(commands, tag):
    inspect = ["docker", "image", "inspect", "--platform", "linux/amd64", tag]
    rows = json.loads(commands.run(inspect, 15).read_bytes())
    require(len(rows) == 1 and re.fullmatch(r"sha256:[a-f0-9]{64}", rows[0]["Id"]), "invalid image identity")
    item = rows[0]
    if "Descriptor" not in item:
        return item["Id"]  # Classic image store identifies the configuration directly.

    # Containerd identifies the platform manifest. Grype may convert its media
    # type, so use Docker's original bytes to bind the inspected ID to the config.
    require(item["Descriptor"]["digest"] == item["Id"]
            and 0 < item["Size"] <= 2 * 1024**3, "invalid platform image")
    blob = "blobs/sha256/" + item["Id"].split(":")[1]
    export = ["docker", "image", "save", "--platform", "linux/amd64", tag]
    manifest = commands.run(["tar", "-xOf", "-", "--", blob], 45, limit=64 * 1024, producer=export)
    require("sha256:" + digest(manifest) == item["Id"], "wrong image manifest")
    config = json.loads(manifest.read_bytes())["config"]["digest"]
    require(re.fullmatch(r"sha256:[a-f0-9]{64}", config), "invalid image configuration")
    return config


def build_args(target, tag, day):
    require(target in TARGETS, "unknown image target")
    args = ["docker", "build", "--quiet", "--platform", "linux/amd64", "--tag", tag]
    if target == "development":
        return args + ["-f", "Dockerfile.dev", "."]
    return args + ["--target", target, "--build-arg", "SECURITY_REFRESH_DATE=" + str(day), "scripts/pdf-sandbox"]


def verify_source(source, revision):
    require(SHA.fullmatch(revision) and source.is_absolute() and source.resolve() == source, "invalid source revision")
    def git(*args):
        return subprocess.check_output(["git", "--no-replace-objects", "-C", str(source), *args],
                                       stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
    require(git("rev-parse", "HEAD").decode().strip() == revision, "source revision changed")
    require(git("status", "--porcelain", "--untracked-files=no") == b"", "uncommitted tracked source")
    return git("ls-files", "-z").split(b"\0")


def verify_snapshot(source, revision, checkout):
    verify_source(source, revision)
    tree = subprocess.check_output(["git", "--no-replace-objects", "-C", str(source), "ls-tree", "-rz", revision],
                                   stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
    expected = set()
    for raw in filter(None, tree.split(b"\0")):
        metadata, name = raw.split(b"\t", 1)
        mode, kind, object_id = metadata.decode().split()
        relative = Path(os.fsdecode(name))
        require(not relative.is_absolute() and ".." not in relative.parts, "invalid tracked source")
        if any(part.startswith(".env") for part in relative.parts) or mode == "120000":
            continue
        require(kind == "blob" and mode in ("100644", "100755"), "unsupported source object")
        copied = checkout / relative
        require(copied.resolve() == copied and copied.is_file(), "redirected source copy")
        info = copied.stat()
        blob = hashlib.sha1(("blob " + str(info.st_size) + "\0").encode())
        with copied.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                blob.update(block)
        require(blob.hexdigest() == object_id and bool(info.st_mode & 0o111) == (mode == "100755"),
                "managed source copy differs from Git revision")
        expected.add(relative)
    actual = {p.relative_to(checkout) for p in checkout.rglob("*") if p.is_file() or p.is_symlink()}
    require(actual == expected, "untracked data in managed source")


def managed_worker(checkout):
    require(checkout == checkout.resolve() and checkout.name == "checkout"
            and checkout.parent.parent == RUN_ROOT and checkout.parent.name.startswith("run-")
            and os.getpid() == os.getpgrp(), "worker requires managed process group")
    marker = regular(checkout.parent / ".owner.json", 1024)
    require(json.loads(marker.read_bytes())["owner"] == "keel-linux-test-v1", "unowned managed checkout")
    lease_path = checkout.parent / ".lease"
    require(lease_path.resolve() == lease_path and lease_path.is_file(), "missing managed lease")
    with lease_path.open("r") as lease:
        try:
            fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        fcntl.flock(lease, fcntl.LOCK_UN)
        raise ValueError("inactive managed lease")


def unpack_scanner(archive, work):
    regular(archive, 128 * 1024 * 1024)
    require(digest(archive) == GRYPE_ARCHIVE_SHA, "unverified Grype release")
    with tarfile.open(archive) as contents:
        entries = contents.getmembers()
        binaries = [entry for entry in entries if entry.name == "grype"]
        require(len(entries) <= 20 and len(binaries) == 1 and binaries[0].isfile()
                and binaries[0].size <= 256 * 1024 * 1024, "invalid Grype archive")
        target = work / "grype"
        with contents.extractfile(binaries[0]) as src, target.open("xb") as dst:
            shutil.copyfileobj(src, dst)
        target.chmod(0o700)
    return target


def scan(checkout, output, source_sha, day, grype_archive, database_archive, database_sha, targets=TARGETS):
    require(platform.system() == "Linux" and platform.machine() == "x86_64", "requires Linux x64")
    require(SHA.fullmatch(source_sha) and HASH.fullmatch(database_sha), "invalid scan identity")
    require(targets and len(set(targets)) == len(targets) and set(targets) <= set(TARGETS), "invalid target set")
    private_directory(output)
    require(not output.is_relative_to(checkout.resolve())
            and not output.is_relative_to(Path(__file__).resolve().parents[1]), "reports must stay outside checkout")
    regular(database_archive, DATABASE_LIMIT)
    require(digest(database_archive) == database_sha, "wrong vulnerability database")
    destination = output / ("scan-" + uuid.uuid4().hex)
    destination.mkdir(mode=0o700)
    receipt = dict(schema=1, capture_id=destination.name, source_sha=source_sha, build_date=str(day), platform="linux/amd64",
                   grype_version=GRYPE_VERSION, grype_archive_sha256=GRYPE_ARCHIVE_SHA,
                   database_sha256=database_sha, driver_sha256=digest(Path(__file__).resolve()),
                   images={}, failures=[], complete=False)
    (destination / "receipt.json").write_text(json.dumps(receipt) + "\n")
    owned = []
    with tempfile.TemporaryDirectory(prefix="keel-security-engine-") as temporary:
        work = Path(temporary).resolve()
        commands = Commands(work, checkout)
        started = time.monotonic()
        commands.deadline = started + 34 * 60  # Reserve one minute for four owned-tag removals.
        scanner = unpack_scanner(grype_archive, work)
        config = work / "grype.json"
        config.write_text(json.dumps({"check-for-app-update": False, "db": {
            "auto-update": False, "cache-dir": str(work / "database"), "validate-age": True}}))
        # Ignore user Grype configuration and environment overrides, retain the
        # explicit runner Docker endpoint without exposing its credentials.
        env = {k: v for k, v in os.environ.items() if not k.startswith("GRYPE_")}
        env.update(GRYPE_DB_AUTO_UPDATE="false", GRYPE_CHECK_FOR_APP_UPDATE="false")
        prefix = [str(scanner), "--config", str(config)]
        try:
            version = json.loads(commands.run(prefix + ["version", "-o", "json"], 10, env=env).read_bytes())
            require(version["version"].removeprefix("v") == GRYPE_VERSION, "wrong scanner version")
            commands.run(prefix + ["db", "import", str(database_archive)], 180, env=env)
            status = json.loads(commands.run(prefix + ["db", "status", "-o", "json"], 10, env=env).read_bytes())
            database_identity(status, day)
            receipt["database_status"] = status
            for target in targets:
                tag = "keel-private-security:" + uuid.uuid4().hex + "-" + target
                owned.append(tag)
                try:
                    commands.run(build_args(target, tag, day), 300)
                    image = image_config(commands, tag)
                    raw, sbom = work / (target + "-grype.json"), work / (target + "-sbom.json")
                    commands.run(prefix + ["docker:" + tag, "-o", "json=" + str(raw),
                                           "-o", "cyclonedx-json=" + str(sbom)], 120, env=env, extra=(raw, sbom))
                    regular(raw, REPORT_LIMIT)
                    regular(sbom, REPORT_LIMIT)
                    report = json.loads(raw.read_bytes())
                    report_identity(report, image, status, day)
                    packages = inventory(json.loads(sbom.read_bytes()))
                    summary = counts(report)
                    findings = finding_inventory(report)
                    size = sum(f.stat().st_size for f in destination.iterdir())
                    require(size + raw.stat().st_size + sbom.stat().st_size + 64 * 1024 <= REPORT_LIMIT,
                            "private report budget exhausted")
                    shutil.copyfile(raw, destination / (target + ".json"))
                    shutil.copyfile(sbom, destination / (target + "-sbom.json"))
                    receipt["images"][target] = dict(image=image, counts=summary,
                        report_sha256=digest(destination / (target + ".json")),
                        sbom_sha256=digest(destination / (target + "-sbom.json")),
                        packages_sha256=canonical_hash(packages), findings_sha256=canonical_hash(findings),
                        build_args=build_args(target, "<owned-image>", day),
                        base_references=re.findall(r"^FROM ([^\s]+@sha256:[a-f0-9]{64})", (
                            checkout / ("Dockerfile.dev" if target == "development" else "scripts/pdf-sandbox/Dockerfile")
                        ).read_text(), re.MULTILINE))
                except ResourceLimit:
                    receipt["failures"].append("resource-limit")
                    raise
                except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError, json.JSONDecodeError):
                    receipt["failures"].append(target)
        finally:
            commands.deadline = min(started + 35 * 60, time.monotonic() + 60)
            for tag in owned:
                try:
                    commands.run(["docker", "image", "rm", "--force", tag], 15)
                except (ValueError, OSError, subprocess.SubprocessError):
                    receipt["failures"].append("cleanup")
            receipt["complete"] = not receipt["failures"] and set(receipt["images"]) == set(targets)
            (destination / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
    return destination, receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--source-sha", required=True)
    parser.add_argument("--build-date", type=date.fromisoformat, required=True)
    parser.add_argument("--grype-archive", type=Path, required=True)
    parser.add_argument("--database-archive", type=Path, required=True)
    parser.add_argument("--database-sha256", required=True)
    parser.add_argument("--private-output", type=Path, required=True)
    parser.add_argument("--original-receipt", type=Path)
    parser.add_argument("--worker", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    require(os.environ.get("KEEL_SECURITY_PRIVATE_CAPTURE") == "1", "private capture not activated")
    require(platform.system() == "Linux" and platform.machine() == "x86_64", "requires Linux x64")
    private_directory(args.private_output)
    require(not args.private_output.is_relative_to(args.source.resolve()), "reports must stay outside source")
    original = None
    if args.original_receipt:
        original = load_capture(args.original_receipt)
        require(original["complete"] is True and original["source_sha"] == args.source_sha
                and original["build_date"] == str(args.build_date) and original["database_sha256"] == args.database_sha256,
                "wrong reproduction source")
    if not args.worker:
        verify_source(args.source, args.source_sha)
        # Reuse the managed checkout/process/cache lifecycle; never copy .env,
        # ignored local data or credentials into the synthetic build context.
        # The trusted current driver must also reproduce older source revisions
        # that predate this helper. Never execute a driver from the scanned tree.
        command = [sys.executable, str(Path(__file__).with_name("linux-test-run.py").resolve()),
                   "--source", str(args.source), "--",
                   sys.executable, str(Path(__file__).resolve()), *sys.argv[1:], "--worker"]
        return subprocess.run(command, stdin=subprocess.DEVNULL, check=False).returncode
    managed_worker(Path.cwd())
    verify_snapshot(args.source, args.source_sha, Path.cwd())
    destination, receipt = scan(Path.cwd(), args.private_output, args.source_sha, args.build_date,
                                args.grype_archive, args.database_archive, args.database_sha256)
    if original and receipt["complete"]:
        (destination / "drift.json").write_text(json.dumps(compare(original, receipt), indent=2) + "\n")
    unknown = sum(i["counts"].get("unknown_fix", 0) for i in receipt["images"].values())
    urgent = sum(i["counts"]["urgent"] for i in receipt["images"].values())
    print(json.dumps({"complete": receipt["complete"], "targets": len(receipt["images"]),
                      "private_report": "written", "reproduction": original is not None,
                      "urgent": urgent, "unknown_fix": unknown}))
    return 0 if receipt["complete"] and not (urgent or unknown) else 1


if __name__ == "__main__":
    os.umask(0o077)
    try:
        sys.exit(main())
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError, tarfile.TarError):
        sys.exit("Private image evidence incomplete; no release admission.")

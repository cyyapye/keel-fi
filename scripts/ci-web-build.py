"""Transport only static browser inputs. Each run still builds and compares the full tree."""
from datetime import date, timedelta
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import stat
import subprocess
import sys
import tempfile
import zipfile

CACHE = runpy.run_path(str(Path(__file__).with_name("ci-pdf-images.py")))
DIST = Path("apps/web/dist")
ARCHIVE = Path(".keel-local/web-build.zip")
NAMESPACE = "keel-web-v1-"
PLATFORM = NAMESPACE + "ubuntu24-x64-"
CACHE_DAYS = 7
MIB = 1024 * 1024
LIMIT = 24 * MIB
OVERHEAD = 2 * MIB
RESERVE = LIMIT + OVERHEAD
# This host survives every distributed selection, including server-only scopes.
BUILDER = "sources"
JOB = "Sources, distributions and legal profiles"
STEP = "Save verified web build"


# Playwright consumes the build. Its specs and baselines are distinct from the
# catalogue, which does import sibling TS fixtures. Only browser specs import
# the named test harnesses. Keep fixtures, the guide, Vite plugins, TSX
# source (including tests) and unrecognized files in the key.
NON_BUILD_INPUT = re.compile(
    rb"e2e/[\w.-]+\.spec\.ts(?:-snapshots/[\w.-]+\.png)?"
    rb"|e2e/(?:api-mocked-test|stable-capture|stateful-view|synthetic-chrome|ui-catalogue-controls)\.ts"
    rb"|docs/(?:deployment/backup-and-recovery|engineering/(?:ci-performance|github-storage-budget|recurring-work-budgets))\.md"
    rb"|scripts/(?:ci-(?:shards|disposable-linux|parallel|impact|prune-pdf)|pilot_native|test_ci_verification|test_tugling_pilot)\.py"
    rb"|scripts/ci-(?:draft-checks|draft-plan|run-timing)\.py"
    rb"|scripts/(?:check-public-data|install-privacy-hooks)\.mjs"
    rb"|scripts/(?:check-public-data|ci-artifact-budget|lint-typecheck)\.test\.ts"
    rb"|scripts/__snapshots__/runtime-work-inventory\.test\.ts\.snap"
    rb"|scripts/(?:preview-deployment-(?:config|evidence|migrations|smoke|storage|workflow)|browser-test-lanes)(?:\.test)?\.ts"
    rb"|scripts/browser-test-files\.json"
    # Browser provisioning runs outside Vite. Keep the readiness plugin in the key.
    rb"|scripts/(?:ci-browser-seed|browser-test-provision)\.ts"
    # Reviewed D1-only proofs and helpers. Do not exempt the entire support
    # directory or a suffix that could match a future catalogue input.
    rb"|scripts/(?:populated-migration|public-source-reviews)-d1-cost\.test\.ts"
    rb"|scripts/test-support/(?:populated-migration|public-inventory-cost-worker)\.ts"
)


def prefix(day):
    # The mandatory current-run clean build still verifies every restored byte.
    digest = CACHE["build_inputs"](
        "apps/web", "packages", "scripts", "docs", "e2e", "tsconfig.json", "tsconfig.base.json",
        ignore=NON_BUILD_INPUT.fullmatch,
    )
    return f"{PLATFORM}{day}-{digest}-"


def match(key, base):
    return re.fullmatch(re.escape(base) + r"([1-9][0-9]{0,19})-([1-9][0-9]{0,5})-([0-9a-f]{64})", key)


def recent_prefixes(day, base):
    # Vary only the producer day. Keep the platform and current Git input
    # digest fixed, even when a consumer starts on a different UTC day.
    today = date.fromisoformat(day)
    current = f"{PLATFORM}{day}-"
    digest = base.removeprefix(current)
    if not base.startswith(current) or not re.fullmatch(r"[0-9a-f]{64}-", digest):
        raise ValueError("Invalid static build prefix")
    for age in range(CACHE_DAYS):
        stamp = (today - timedelta(days=age)).isoformat()
        yield stamp, f"{PLATFORM}{stamp}-{digest}"


def restore_prefix(key, day, base):
    return next((candidate for _, candidate in recent_prefixes(day, base) if match(key, candidate)), None)


def choose(entries, ref, day, base):
    # One bounded provenance lookup across the entire window. If the newest
    # matching day lacks a verified producer, a fresh build is mandatory.
    for stamp, candidate in recent_prefixes(day, base):
        if any(row["ref"] in (CACHE["MAIN"], ref) and row["created_at"][:10] == stamp
               and 0 < row["size_in_bytes"] <= RESERVE and match(row["key"], candidate) for row in entries):
            return CACHE["choose"](entries, ref, stamp, candidate, match_key=match, reserve=RESERVE,
                                   job_name=JOB, step_name=STEP)
    return ""


def archive_budget(entries, day, ref):
    web = [row for row in entries if row["key"].startswith(NAMESPACE)]
    oldest = (date.fromisoformat(day) - timedelta(days=CACHE_DAYS)).isoformat()
    if ref != CACHE["MAIN"] or any(not oldest < row["created_at"][:10] <= day for row in web):
        return 0
    # Charge all refs. Leave space for a concurrent PDF export and web transport.
    web_free = 256 * MIB - sum(row["size_in_bytes"] for row in web)
    repo_free = 7 * 1024 * MIB - sum(row["size_in_bytes"] for row in entries) - CACHE["RESERVE"]
    return max(0, min(LIMIT, min(web_free, repo_free) - OVERHEAD))


def files(root):
    if root.resolve() != root.absolute() or not root.is_dir():
        raise ValueError("Missing or linked production build")
    for path in sorted(root.rglob("*")):
        if path.is_symlink():
            raise ValueError("Linked production asset")
        if not path.is_dir():
            if not path.is_file():
                raise ValueError("Unexpected production file")
            yield path.relative_to(root).as_posix(), path


def fingerprint(root):
    digest = hashlib.sha256()
    for name, path in files(root):
        digest.update(name.encode() + b"\0")
        with path.open("rb") as stream:
            digest.update(hashlib.file_digest(stream, "sha256").digest())
    return digest.hexdigest()


def static_name(name):
    return (len(name) <= 256 and all(part not in (".", "..") and re.fullmatch(r"[\w.-]+", part, re.ASCII)
                                     for part in name.split("/"))
            and (name in ("index.html", ".vite/manifest.json") or name.startswith(("assets/", "ui/")))
            and name.endswith((".html", ".js", ".css", ".json", ".webp", ".map")))


def pack(root, archive, verified, budget):
    if type(budget) is not int or not 0 < budget <= LIMIT:
        raise ValueError("Invalid web build budget")
    # The Actions cache already compresses its input. A stored-only inner ZIP
    # permits bounded, file-by-file reconstruction without archive extraction.
    archive.parent.mkdir(parents=True, exist_ok=True)
    if archive.parent.resolve() != archive.parent.absolute():
        raise ValueError("Unsafe archive parent")
    total = 0
    digest = hashlib.sha256()
    with zipfile.ZipFile(archive, "x") as bundle:
        for count, (name, path) in enumerate(files(root), 1):
            total += path.stat().st_size
            if count > 512 or total > budget or not static_name(name):
                raise ValueError("Uncacheable web build")
            data = path.read_bytes()
            digest.update(name.encode() + b"\0" + hashlib.sha256(data).digest())
            bundle.writestr(zipfile.ZipInfo(name), data)
    if digest.hexdigest() != verified:
        raise ValueError("Static assets changed since verification")
    with archive.open("rb") as stream:
        payload = stream.read(budget + 1)
    if len(payload) > budget:
        raise ValueError("Oversized web build")
    return hashlib.sha256(payload).hexdigest()


def restore(archive, root, key, base):
    found = match(key, base)
    info = archive.lstat()
    if (not found or archive.resolve() != archive.absolute() or not stat.S_ISREG(info.st_mode)
            or info.st_uid != os.getuid() or not 0 < info.st_size <= LIMIT):
        raise ValueError("Invalid web archive or key")
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != found[3]:
            raise ValueError("Web archive checksum mismatch")
        if root.parent.resolve() != root.parent.absolute() or os.path.lexists(root):
            raise ValueError("Web build needs a fresh destination")
        with tempfile.TemporaryDirectory(dir=root.parent) as tmp, zipfile.ZipFile(stream) as bundle:
            if not 0 < len(bundle.filelist) <= 512:
                raise ValueError("Unexpected web file count")
            total = 0
            for entry in bundle.infolist():
                total += entry.file_size
                if (entry.orig_filename != entry.filename or entry.extra
                        or not static_name(entry.filename) or total > LIMIT
                        or entry.compress_type != zipfile.ZIP_STORED or entry.file_size != entry.compress_size):
                    raise ValueError("Unsafe static asset")
                target = Path(tmp, entry.filename)
                target.parent.mkdir(parents=True, exist_ok=True)
                with target.open("xb") as output:
                    output.write(bundle.read(entry))
            Path(tmp).rename(root)


def main(mode):
    env = os.environ
    ref = env["GITHUB_REF"]
    if (env["GITHUB_REPOSITORY"] != CACHE["REPO"] or env["RUNNER_ENVIRONMENT"] != "github-hosted"
            or env["ImageOS"] != "ubuntu24" or env["RUNNER_ARCH"] != "X64"):
        return
    if ref != CACHE["MAIN"] or env["GITHUB_EVENT_NAME"] not in ("push", "schedule"):
        # PR archives cannot serve main or other branches. Only readers
        # need an inventory lookup on a PR. The clean host always builds.
        if (mode != "select" or env["GROUP"] == BUILDER or env["GITHUB_EVENT_NAME"] != "pull_request"
                or not re.fullmatch(r"refs/pull/[1-9]\d*/merge", ref)
                or json.loads(Path(env["GITHUB_EVENT_PATH"]).read_bytes())["pull_request"]["head"]["repo"]["full_name"]
                != CACHE["REPO"]):
            return
    day = CACHE["today"]()
    base = prefix(day)
    entries = CACHE["inventory"]()
    if mode == "select":
        CACHE["output"]("key", choose(entries, ref, day, base))
    elif mode == "save" and env["GROUP"] == BUILDER:
        budget = archive_budget(entries, day, ref)
        if not budget or choose(entries, ref, day, base):
            return
        sha = pack(DIST, ARCHIVE, env["VERIFIED_WEB"], budget)
        key = f"{base}{env['GITHUB_RUN_ID']}-{env['GITHUB_RUN_ATTEMPT']}-{sha}"
        if match(key, base) and day == CACHE["today"]():
            CACHE["output"]("binding", CACHE["binding"](key))
            CACHE["output"]("key", key)


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as error:
        print(f"::warning::Web cache unavailable ({type(error).__name__}). Clean verification remains required.")

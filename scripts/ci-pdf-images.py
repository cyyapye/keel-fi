"""Bounded, same-day Docker image transport for isolated GitHub runners only."""
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile

REPO = "cyyapye/keel-fi"
MAIN = "refs/heads/main"
NAMESPACE = "keel-pdf-"
ARCHIVE = Path(".keel-local/ci-pdf-images.tar")
MIB = 1024 * 1024
# The two clean raw exports measured 417 MiB each. Larger images must
# still pass live verification, but cannot expand the cache reservation.
MAX_BYTES = 448 * MIB
RESERVE = MAX_BYTES + 8 * MIB
HEX = r"[a-f0-9]{64}"
TARGETS = ("reader", "probe", "scanner")


def today():
    return datetime.now(timezone.utc).date().isoformat()


def build_inputs(*paths, ignore=()):
    # Keep scheduling and host package downloads outside the build identity.
    # Bind the actual tool archives, including their checksums, independently
    # of job labels, host assignments and the receipt environment version.
    workflow = subprocess.check_output([
        "git", "--no-replace-objects", "show", "HEAD:.github/workflows/native-verification.yml",
    ])
    pins = [line.strip() for line in workflow.splitlines()
            if line.strip().startswith((b"fetch node ", b"fetch pnpm "))]
    if len(pins) != 2 or not all(re.fullmatch(rb"fetch " + name + rb" https://\S+ [0-9a-f]{64} &", line)
                                for name, line in zip((b"node", b"pnpm"), pins)):
        raise ValueError("Unrecognized native build tools")
    tree = subprocess.check_output([
        "git", "--no-replace-objects", "ls-tree", "-rz", "HEAD", "--",
        "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".nvmrc", "scripts/check-toolchain.mjs", *paths,
    ])
    if ignore:
        tree = b"\0".join(entry for entry in tree.split(b"\0")
                          if entry.partition(b"\t")[2] not in ignore)
    return hashlib.sha256(b"\0".join([*pins, tree])).hexdigest()


def prefix(day):
    # Include every mode and blob sent to Docker, the commands that build
    # and load targets, and the checks that approve their publication.
    digest = build_inputs("scripts/pdf-sandbox", "scripts/pdf-sandbox.ts",
                          "scripts/pdf-sandbox-build.ts", "scripts/pdf-sandbox-verify.ts",
                          "scripts/ci-pdf-images.py", "scripts/test-support/ci-pdf-images.ts",
                          "scripts/provider-document-runtime-verify.ts", "scripts/ci-pdf-capture.py")
    return f"{NAMESPACE}ubuntu24-x64-v2-{day}-{digest}-"


def api(endpoint):
    return json.loads(subprocess.check_output(
        ["gh", "api", f"repos/{REPO}/actions/{endpoint}"], timeout=8))


def inventory():
    listing = api("caches?per_page=100")
    entries = listing["actions_caches"]
    if listing["total_count"] != len(entries) or any(
            type(row["size_in_bytes"]) is not int or row["size_in_bytes"] < 0 for row in entries):
        raise ValueError("Incomplete cache inventory")
    return entries


def can_save(entries, day, ref):
    # Sum the complete Actions cache inventory. The workflow's read-only
    # token cannot read administrative storage settings. Fixed limits stay
    # below included capacity even if the configured ceiling increases.
    total = sum(row["size_in_bytes"] for row in entries)
    pdf = [row for row in entries if row["key"].startswith(NAMESPACE)]
    # A PR-scoped cache is invisible to other PRs and main. Keep half of
    # the existing PDF allowance available for reusable main images.
    if ref != MAIN:
        private = sum(row["size_in_bytes"] for row in pdf if row["ref"] != MAIN)
        if private + RESERVE > 2 * 1024 * MIB:
            return False
    oldest = (datetime.fromisoformat(day) - timedelta(days=7)).date().isoformat()
    return (total + RESERVE <= 7 * 1024 * MIB
            and sum(row["size_in_bytes"] for row in pdf) + RESERVE <= 4 * 1024 * MIB
            and all(oldest < row["created_at"][:10] <= day for row in pdf))


def match(key, base):
    # Independently anchor the three immutable image IDs and archive checksum in
    # the exact Actions key. No manifest or commands are read from the archive.
    found = re.fullmatch(re.escape(base) + r"([1-9][0-9]{0,19})-([1-9][0-9]{0,5})" + (f"-({HEX})" * 4), key)
    if found and len({found[3], found[4], found[5]}) == len(TARGETS):
        return found
    return None


def producer(run, ref, day):
    if (run["conclusion"] != "success" or run["head_repository"]["full_name"] != REPO
            or run["run_started_at"][:10] != day):
        return False
    if ref == MAIN:
        return run.get("head_branch") == "main" and (run["event"], run["path"]) in {
            ("push", ".github/workflows/post-merge.yml"),
            ("schedule", ".github/workflows/full-verification.yml"),
        }
    return (run["event"] == "pull_request" and run["path"] == ".github/workflows/ci.yml"
            and any(f"refs/pull/{pr['number']}/merge" == ref for pr in run["pull_requests"]))


def binding(key):
    return hashlib.sha256(key.encode("ascii")).hexdigest()


def recorded(attempt, key, job_name, step_name):
    # A cache entry cannot attest its own provenance. Require the independent
    # Actions job record of the exact key emitted after this run's live proof.
    jobs = api(f"{attempt}/jobs?per_page=100")["jobs"]
    return any(job["name"].endswith(" / " + job_name)
               and job["conclusion"] == "success"
               and any(step["name"] == step_name + " " + binding(key)
                       and step["conclusion"] == "success" for step in job["steps"])
               for job in jobs)


def choose(entries, ref, day, base, *, match_key=match, reserve=RESERVE,
           job_name="Compose and live PDF isolation", step_name="Save daily PDF images"):
    # A failed downstream job can leave an unusable cache ahead of a
    # successful producer. Try each allowed ref once before a second
    # candidate, within the original four metadata requests per lookup.
    candidates = {MAIN: {}, ref: {}}
    for row in entries:
        if (row["ref"] not in (MAIN, ref) or row["created_at"][:10] != day
                or not 0 < row["size_in_bytes"] <= reserve):
            continue
        found = match_key(row["key"], base)
        if found:
            candidates[row["ref"]][row["key"]] = f"runs/{found[1]}/attempts/{found[2]}"
    budget = 4
    for index in range(2):
        for scope, matches in candidates.items():
            if len(matches) <= index or budget < 2:
                continue
            key, attempt = list(matches.items())[index]
            budget -= 1
            if producer(api(attempt), scope, day):
                budget -= 1
                if recorded(attempt, key, job_name, step_name):
                    return key
    return ""


def digest(path):
    info = path.lstat()
    if (path.resolve() != path.absolute() or not stat.S_ISREG(info.st_mode)
            or info.st_uid != os.getuid() or not 0 < info.st_size <= MAX_BYTES):
        raise ValueError("Unsafe or oversized PDF archive")
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify(path, key, base, day):
    found = match(key, base)
    if not found or digest(path) != found[6]:
        raise ValueError("PDF archive does not match the selected cache key")
    return dict(day=day, **{name: "sha256:" + found[i] for i, name in enumerate(TARGETS, 3)})


def export_images():
    # Only images from the directory promoted by the successful capture. Keep
    # credentials, configurations, documents and test results off the transport.
    socket = f"/run/user/{os.getuid()}/docker.sock"
    ids = []
    for target in TARGETS:
        suffix = "" if target == "reader" else "." + target
        path = Path(".keel-local/ci-pdf-verified/pdf-sandbox.json" + suffix)
        config = json.loads(path.read_bytes())
        if (config["version"] != 1 or config["socket"] != socket
                or not re.fullmatch("sha256:" + HEX, config["image"])):
            raise ValueError("Invalid verified PDF image")
        ids.append(config["image"])
    with tempfile.TemporaryDirectory() as directory, ARCHIVE.open("xb") as archive:
        # Stream with a hard cap, even if a future Docker layer grows unexpectedly.
        with subprocess.Popen(["docker", "--config", directory, "--host", f"unix://{socket}",
                               "image", "save", *ids], cwd=directory, stdout=subprocess.PIPE,
                              env={"PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8"}) as child:
            while chunk := child.stdout.read(MIB):
                if archive.tell() + len(chunk) > MAX_BYTES:
                    child.kill()
                    raise ValueError("PDF archive exceeds budget")
                archive.write(chunk)
            if child.wait() != 0:
                raise ValueError("PDF image export failed")
    return "-".join([*(image[7:] for image in ids), digest(ARCHIVE)])


def output(name, value):
    with open(os.environ["GITHUB_OUTPUT"], "a") as stream:
        print(f"{name}={value}", file=stream)


def main(mode):
    env = os.environ
    ref, day = env["GITHUB_REF"], today()
    if (env["GITHUB_REPOSITORY"] != REPO or env["RUNNER_ENVIRONMENT"] != "github-hosted"
            or env["ImageOS"] != "ubuntu24" or env["RUNNER_ARCH"] != "X64"
            or env["GROUP"] not in ("pdf", "deadlines")):
        return
    if ref != MAIN or env["GITHUB_EVENT_NAME"] not in ("push", "schedule"):
        if (env["GITHUB_EVENT_NAME"] != "pull_request" or not re.fullmatch(r"refs/pull/[1-9]\d*/merge", ref)
                or json.loads(Path(env["GITHUB_EVENT_PATH"]).read_bytes())["pull_request"]["head"]["repo"]["full_name"] != REPO):
            return
    base = prefix(day)
    if mode == "select":
        key = choose(inventory(), ref, day, base)
        output("key", key)
        output("day", day)
        print("Selected exact daily PDF cache" if key else "Building fresh PDF images")
    elif mode == "verify":
        if env["BUILD_DAY"] != day:
            return
        images = verify(ARCHIVE, env["IMAGE_KEY"], base, day)
        if day != today():
            return  # Verification crossed midnight. Build fresh targets.
        with open(env["GITHUB_ENV"], "a") as stream:
            print("KEEL_CI_PDF_IMAGES=" + json.dumps(images), file=stream)
    elif mode == "save" and env["GROUP"] == "pdf" and env["BUILD_DAY"] == day:
        if not can_save(inventory(), day, ref):
            print("Skipping PDF cache save due to storage limits")
            return
        payload = export_images()
        print(f"Prepared {ARCHIVE.stat().st_size} bytes of verified PDF images")
        key = f"{base}{env['GITHUB_RUN_ID']}-{env['GITHUB_RUN_ATTEMPT']}-{payload}"
        if match(key, base) and day == today():
            output("binding", binding(key))
            output("key", key)


if __name__ == "__main__":
    try:
        main(sys.argv[1])
    except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError) as error:
        if sys.argv[1] == "verify":
            raise
        print(f"::warning::PDF cache unavailable ({type(error).__name__}). Live verification remains required.")

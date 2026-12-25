"""Require observable negative controls without replaying expensive fixtures in CI."""
import argparse
import ast
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
SELECTOR = runpy.run_path(str(ROOT / "scripts/ci-draft-plan.py"))
REGISTRY = ".tugling/pilot-cases.json"
SUITES = ("vitest", "playwright", "python")
TEST_PATH = re.compile(r"[\w./-]+\.(?:test|spec)\.tsx?|scripts/(?:test_[\w-]+|[\w.-]+\.test)\.py", re.ASCII)
KEY = "KEEL_TEST_CHANGES"
LIMIT = 48 * 1024


def owner(suite, name):
    if suite == "python":
        return "scripts/" + name.rsplit(".", 2)[0] + ".py"
    return name.partition(" :: ")[0]


def inventory(data):
    result = {}
    for suite in SUITES:
        for name in data[suite]:
            path = owner(suite, name)
            if not TEST_PATH.fullmatch(path) or ".." in Path(path).parts or name in result:
                raise ValueError("invalid or duplicate test owner")
            result[name] = path
    return result


def code(name):
    return hashlib.sha256(name.encode()).hexdigest()


def changed_lines(patch):
    # A pure deletion lies between the surviving lines. Preserve this boundary
    # so removing the last assertion cannot fall through a zero-length hunk.
    changes = {}
    path = None
    for line in patch.split(b"\n"):
        if line.startswith(b"diff --git "):
            path = None
        elif line.startswith(b"+++ b/") and path is None:
            path = line[6:].decode()
            if not TEST_PATH.fullmatch(path):
                raise ValueError("unreviewed test path")
            changes[path] = []
        elif path and line.startswith(b"@@ "):
            match = re.match(rb"@@ -[0-9,]+ \+([0-9]+)(?:,([0-9]+))? @@", line)
            if not match:
                raise ValueError("invalid test diff")
            start, count = int(match[1]), int(match[2] or b"1")
            changes[path].append([start, start + count - 1])
    return changes


def impacted(spans, edits):
    """Select intersecting cases. Shared edits conservatively challenge all siblings."""
    selected = set()
    for first, last in edits:
        hits = {key for key, (left, right) in spans.items() if left <= last and first <= right}
        if not hits or first < min(spans[k][0] for k in hits) or last > max(spans[k][1] for k in hits):
            return set(spans)
        selected.update(hits)
    return selected


def python_cases(path, source, edits, registered, replacements=()):
    spans = {}
    for cls in ast.parse(source).body:
        if isinstance(cls, ast.ClassDef):
            for fn in cls.body:
                if isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)) and fn.name.startswith("test"):
                    name = f"{Path(path).stem}.{cls.name}.{fn.name}"
                    spans[name] = (min([fn.lineno, *(d.lineno for d in fn.decorator_list)]), fn.end_lineno)
    for name in replacements:
        if name not in spans or not any(first <= last and first <= spans[name][1] and last >= spans[name][0]
                                       for first, last in edits):
            raise ValueError("unedited retirement replacement")
    if not edits or spans.keys() != registered:
        return registered
    return impacted(spans, edits)


def plan(base, revision=None):
    deadline = time.monotonic() + 5

    def read(*args, limit=2**20):
        return SELECTOR["read_git"](*args, deadline=min(deadline, time.monotonic()+3), limit=limit)

    if revision:
        if not all(SELECTOR["OID"].fullmatch(v) for v in (base, revision)):
            raise ValueError("expected exact event revisions")
        if read("rev-parse", "HEAD").decode().strip() != revision:
            raise ValueError("test plan requires the checked out revision")
    else:
        base = SELECTOR["local_ancestor"](read, base)
    target = [revision] if revision else []
    before = json.loads(read("show", base + ":" + REGISTRY))
    after = json.loads(read("show", revision + ":" + REGISTRY) if revision else (ROOT / REGISTRY).read_bytes())
    old, new = inventory(before), inventory(after)
    paths = set(new.values())
    patch = read("diff", "--no-color", "--text", "--no-renames", "--no-ext-diff", "--no-textconv",
                 "--src-prefix=a/", "--dst-prefix=b/", "--unified=0", base, *target, "--",
                 "*.test.ts", "*.test.tsx", "*.spec.ts", "*.spec.tsx", "scripts/test_*.py",
                 "scripts/*.test.py", limit=8 * 1024**2)
    changes = changed_lines(patch)
    if revision:
        # Git can omit patches for opaque inputs. Require a readable text
        # range for every edited (including renamed) registered file.
        names = read("diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--name-only",
                     "-z", base, revision, "--").decode().split("\0")
        if set(names) & paths != changes.keys():
            raise ValueError("incomplete changed test ranges")
    if changes.keys() - paths:
        raise ValueError("changed test file lacks a registered owner")
    for path in changes:
        if (ROOT / path).resolve() != ROOT / path or not (ROOT / path).is_file():
            raise ValueError("invalid test file")
    required = new.keys() - old.keys()
    retired = old.keys() - new.keys()
    replacements = set()
    if retired:
        # A name disappearing from both the file and inventory must not be
        # confused with a verified removal. Bind it to an executing replacement.
        notes = (ROOT / "docs/engineering/test-performance-coverage.md").read_text()
        links = re.findall(r"^<!-- retain ([0-9a-f]{64}) via ([0-9a-f]{64}) -->$", notes, re.M)
        retained = {code(name): name for name in new}
        for name in retired:
            targets = [b for a, b in links if a == code(name) and b in retained]
            if len(targets) != 1 or new[retained[targets[0]]] not in changes:
                raise ValueError("retirement needs one edited replacement for " + code(name))
            required.add(retained[targets[0]])
            replacements.add(retained[targets[0]])
    for path in list(changes):
        if path.endswith(".py"):
            required.update(python_cases(path, (ROOT / path).read_bytes(), changes.pop(path),
                                         {name for name in new if new[name] == path},
                                         {name for name in replacements if new[name] == path}))
    for path in {new[name] for name in required} - changes.keys():
        if (ROOT / path).resolve() != ROOT / path or not (ROOT / path).is_file():
            raise ValueError("missing or redirected test file")
    result = dict(sha=revision or "local", files=changes, cases=sorted(map(code, required)))
    if replacements:
        result["replacements"] = sorted(code(name) for name in replacements if new[name] in changes)
    raw = json.dumps(result, separators=(",", ":"))
    if len(raw) > LIMIT:
        raise ValueError("test change plan too large, split the change")
    return raw, before, after


def prove(test, failure, reason, observed, broken, check):
    """Apply one synchronous assertion to the real observation and to its counterexample."""
    if not all(isinstance(x, str) and len(x.strip()) >= 12 for x in (failure, reason)):
        raise ValueError("name the failure and why this layer is needed")
    if observed == broken or failure.strip() == reason.strip():
        raise ValueError("identical control")
    if check(observed) is not None:
        raise ValueError("expected a synchronous assertion")
    try:
        check(broken)
    except AssertionError as error:
        # Only a unittest comparison on the supplied observation qualifies.
        # Exceptions in setup and assertions on other values stay failures.
        frame = error.__traceback__
        while frame:
            args = frame.tb_frame.f_locals
            if args.get("self") is test and args.get("first", object()) is broken:
                test._keel_control = failure
                return
            frame = frame.tb_next
        raise
    raise AssertionError("surviving counterexample: " + failure)


def required_python(env):
    raw = env.get(KEY)
    if not raw:
        if env.get("GITHUB_ACTIONS") == "true" and env.get("GITHUB_EVENT_NAME") in ("pull_request", "merge_group", "push"):
            raise ValueError("missing test change plan")
        return set()
    data = json.loads(raw)
    if (set(data) - {"replacements"} != {"sha", "cases", "files"} or data["sha"] != env.get("GITHUB_SHA", "local")
            or not isinstance(data["cases"], list) or not isinstance(data["files"], dict)
            or not isinstance(data.get("replacements", []), list)
            or not set(data.get("replacements", [])).issubset(data["cases"])
            or not all(re.fullmatch("[a-f0-9]{64}", item) for item in data["cases"])):
        raise ValueError("wrong test change plan")
    return set(data["cases"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", default="origin/main")
    parser.add_argument("--ci", action="store_true")
    args = parser.parse_args()
    raw, before, after = plan(args.base, os.environ["GITHUB_SHA"] if args.ci else None)
    if not args.ci:
        print(raw)
        return
    for destination, name in [("GITHUB_ENV", KEY), ("GITHUB_OUTPUT", "changes")]:
        with open(os.environ[destination], "a") as output:
            print(f"{name}={raw}", file=output)
    performance = runpy.run_path(str(ROOT / "scripts/ci-performance.py"))
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as output:
        print(performance["growth_summary"](before, after), file=output)
        print("Changed test bodies require an executed negative control in the native run.", file=output)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError) as error:
        sys.exit(f"Test effectiveness check failed: {error}")

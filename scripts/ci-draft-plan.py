#!/usr/bin/env python3
"""Classify an exact draft PR diff. Only an explicit, verified owner can narrow it."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import resource
import runpy
import subprocess
import tempfile
import time


# Historical human-readable documents. The source-quality check also covers
# ci-performance.md. UI contracts read by the catalogue are deliberately absent.
DOCS = frozenset({
    "docs/deployment/multi-source-holdings.md",
    "docs/engineering/ci-performance.md",
    "docs/engineering/test-performance-coverage.md",
    *(f"docs/product/holdings-ux-proposal-v{version}.md" for version in (2, 3, 5, 6, 7, 8, 9)),
    "docs/product/holdings-concept-map.md",
    "docs/product/holdings-ux-pilot.md",
    "docs/product/holdings-ux-proposal-v10.md",
    "docs/product/legal-entities-inventory-polish.md",
    "docs/product/portfolio-performance.md",
    "docs/product/roadmap.md",
    "docs/product/ui-components.md",
    "docs/product/ui-refactor-targets.md",
})
# Only listed modules with a registered sibling test. A module change
# selects the entire owning unit suite, including tests reached via barrels.
# No inferred ownership of new files, entry points, routes or shared config.
MODULES = frozenset(
    f"{directory}/{name}.ts"
    for directory, names in {
        "apps/web/src": (
            "cash-holdings-model", "collection-search", "format", "holding-distributions",
            "holding-history-summary", "investment-review-progress", "legal-entity-navigation",
            "portfolio-watch-format", "position-capital-summary", "position-performance-valuation",
        ),
        # The PDF runtime also loads domain exports through the index barrel.
        # ci-owners.test.ts checks the entire list against those imports.
        "packages/domain/src": (
            "cash-balance-history", "exposure-read-model", "investment-history",
            "investment-holdings-view", "plan-actual-monitoring", "portfolio-dashboard", "purchase-notice",
        ),
        "packages/ui/src/lib": ("money", "text-search"),
    }.items() for name in names
)
# A matching name is only a candidate. The unchanged native inventory must
# also contain every selected file. Tooling and integration harnesses outside
# these workspace roots always take the complete path.
TEST_PATH = re.compile(
    r"(?:apps/(?:api|web)|packages/(?:connectors|database|domain|evidence|ui))"
    r"/src/(?:[a-zA-Z0-9_-]+/)*[a-zA-Z0-9_-]+(?:\.integration)?\.test\.tsx?"
)
# These stylesheets are consumed by the web entry points. Keep the entire
# native suite for layout changes, including browser, PDF build and extraction.
LAYOUT_FILES = frozenset({
    "apps/web/src/startup.css",
    "apps/web/src/styles.css",
    "packages/ui/src/styles.css",
})
OVERVIEW_SPEC = "e2e/overview-links.visual.spec.ts"
OVERVIEW_REFERENCES = frozenset(
    f"{OVERVIEW_SPEC}-snapshots/overview-goal-overview-{variant}-{platform}.png"
    for variant in ("chromium", "mobile-chromium", "swiped-mobile-chromium")
    for platform in ("darwin", "linux")
)
LAYOUT_COMPANIONS = {OVERVIEW_SPEC} | OVERVIEW_REFERENCES
REVIEWED_FILES = DOCS | MODULES | LAYOUT_FILES | LAYOUT_COMPANIONS
OID = re.compile(r"[0-9a-f]{40}\Z")
MODIFIED = re.compile(rb":100644 100644 ([0-9a-f]{40}) ([0-9a-f]{40}) M\Z")
DIFF_LIMIT = 128 * 1024
BLOB_LIMIT = 1024 * 1024
PNG_LIMIT = 256 * 1024
PNG_HEADER = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
PNG_END = b"\x00\x00\x00\x00IEND\xaeB`\x82"


def read_git(*args, deadline, limit=DIFF_LIMIT):
    """Bound both Git's run time and the size of the output it can produce."""
    def bound_output():
        resource.setrlimit(resource.RLIMIT_FSIZE, (limit + 1, limit + 1))

    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise ValueError("time limit")
    with tempfile.TemporaryFile() as output:
        subprocess.run(
            ["git", "--no-replace-objects", *args], stdin=subprocess.DEVNULL,
            stdout=output, stderr=subprocess.DEVNULL, check=True, timeout=remaining,
            env={**os.environ, "GIT_NO_LAZY_FETCH": "1", "GIT_TERMINAL_PROMPT": "0"},
            preexec_fn=bound_output,
        )
        output.seek(0)
        data = output.read(limit + 1)
        if len(data) > limit:
            raise ValueError("output limit")
        return data


def reviewed_changes(raw, *, local=False, local_owners=frozenset()):
    """Return the complete count and regular files owned by this policy."""
    if not raw:
        return 0, {}, "empty-diff"
    fields = raw.split(b"\0")
    if fields.pop() or len(fields) % 2:
        return None, {}, "unverified-diff"
    count = len(fields) // 2
    if count > 64:
        return count, {}, "outside-reviewed-owners"
    files = {}
    for status, path in zip(fields[::2], fields[1::2]):
        match = MODIFIED.fullmatch(status)
        if not match:
            # Rename folding is off, so any move includes a deletion.
            return count, {}, "unsupported-change"
        name = path.decode("utf-8")
        browser_input = local and re.fullmatch(
            r"(?:e2e/(?:[\w.-]+\.spec\.ts|ui-catalogue/[\w-]+\.(?:tsx|css))"
            r"|(?:apps/(?:api|web)|packages/(?:database|ui))/src/[\w./-]+\.(?:tsx?|css))", name, re.ASCII)
        if name in files or (not browser_input and name not in REVIEWED_FILES
                             and not (local and name in local_owners) and not TEST_PATH.fullmatch(name)):
            return count, {}, "outside-reviewed-owners"
        files[name] = match.groups()
    if ((files.keys() & MODULES and files.keys() & LAYOUT_FILES)
            or (files.keys() & LAYOUT_COMPANIONS and not files.keys() & LAYOUT_FILES)
            or (files.keys() & OVERVIEW_REFERENCES and OVERVIEW_SPEC not in files)):
        return count, {}, "outside-reviewed-owners"
    return count, files, None


def select_files(files, registry_bytes):
    modules = files.keys() & MODULES
    tests = {path for path in files if TEST_PATH.fullmatch(path)}
    if tests or modules:
        registry = json.loads(registry_bytes())
        ids = registry["vitest"]
        if (type(registry.get("schema_version")) is not int or registry["schema_version"] != 1
                or not isinstance(ids, list) or not all(isinstance(i, str) and " :: " in i for i in ids)
                or len(set(ids)) != len(ids)):
            raise ValueError("invalid native inventory")
        registered = {i.partition(" :: ")[0] for i in ids}
        required = tests | {path[:-3] + ".test.ts" for path in modules}
        if not required <= registered:
            raise ValueError("missing native owner")
        for module in modules:
            prefix = module.split("/src/")[0] + "/src/"
            tests.update(path for path in registered if path.startswith(prefix))
        if not all(TEST_PATH.fullmatch(name) for name in tests):
            raise ValueError("unsupported test path")
    selection = {"changed_files": sorted(files), "test_files": sorted(tests)}
    layout = sorted(files.keys() & (LAYOUT_FILES | LAYOUT_COMPANIONS))
    if layout:
        return dict(selection, profile="layout", reason="reviewed-layout-files", layout_files=layout)
    profile = "modules" if modules else "test-files" if tests else "docs"
    return dict(selection, profile=profile, reason="reviewed-" + profile)


def plan(base, head):
    base = base if isinstance(base, str) and OID.fullmatch(base) else None
    head = head if isinstance(head, str) and OID.fullmatch(head) else None
    result = dict(schema_version=1, profile="full", base=base, head=head,
                  merge_base=None, changed_count=None, reason="invalid-revision", test_files=[])
    if base is None or head is None:
        return result
    deadline = time.monotonic() + 8

    def git(*args, limit=DIFF_LIMIT):
        return read_git(*args, deadline=deadline, limit=limit)

    try:
        result["reason"] = "unverified-history"
        if git("rev-parse", "--show-prefix") != b"\n":
            return result
        for rev in (base, head):
            if git("cat-file", "-t", rev) != b"commit\n":
                return result
        if git("rev-parse", "--is-shallow-repository") != b"false\n":
            return result
        # Multiple best ancestors do not define one unambiguous PR diff.
        ancestor = git("merge-base", "--all", base, head).decode("ascii").strip()
        if not OID.fullmatch(ancestor):
            return result
        result["merge_base"] = ancestor
        result["reason"] = "unverified-diff"
        raw = git("diff", "--raw", "--abbrev=40", "-z", "--no-ext-diff", "--no-textconv",
                  "--no-renames", "--no-relative", "--ignore-submodules=none", ancestor, head, "--")
        count, files, reason = reviewed_changes(raw)
        result["changed_count"] = count
        if reason:
            return {**result, "reason": reason}
        result["reason"] = "unverified-content"
        inputs = {(name in OVERVIEW_REFERENCES, oid) for name, pair in files.items() for oid in pair}
        for reference, oid in sorted(inputs):
            content = git("cat-file", "blob", oid.decode("ascii"), limit=PNG_LIMIT if reference else BLOB_LIMIT)
            if reference:
                if not content.startswith(PNG_HEADER) or not content.endswith(PNG_END):
                    return result
            else:
                if not content or b"\0" in content:
                    return result
                content.decode("utf-8")
        selection = select_files(files, lambda: git(
            "cat-file", "blob", head + ":.tugling/pilot-cases.json", limit=BLOB_LIMIT))
        return {**result, **selection}
    except (OSError, ValueError, TypeError, KeyError, RecursionError, subprocess.SubprocessError):
        return result


def local_ancestor(git, base):
    tip = git("rev-parse", "--verify", "--end-of-options", base + "^{commit}").decode().strip()
    ancestor = git("merge-base", "--all", tip, "HEAD").decode().strip()
    if not OID.fullmatch(ancestor):
        raise ValueError("ambiguous ancestry")
    return ancestor


def feedback_plan(base):
    """Local hints for mixed edits. This profile can never be a CI selection."""
    deadline = time.monotonic() + 8

    def git(*args):
        return read_git(*args, deadline=deadline)

    if git("rev-parse", "--show-prefix") != b"\n":
        raise ValueError("run feedback at the repository root")
    ancestor = local_ancestor(git, base)
    paths = git("diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv",
                ancestor, "--") + git("ls-files", "-z", "--others", "--exclude-standard")
    changed = sorted({name.decode() for name in paths.split(b"\0") if name})
    if not changed:
        raise ValueError("no edits to check against the selected base")
    files, tests, unmatched = [], set(), []
    for name in changed:
        path = Path(name)
        if (not re.fullmatch(r"[.a-zA-Z0-9_][.a-zA-Z0-9_/-]*", name)
                or not path.is_file() or path.is_symlink()
                or path.suffix not in (".ts", ".tsx", ".css", ".md", ".json", ".yml", ".mjs")):
            unmatched.append(name)
            continue
        files.append(name)
        if name.endswith((".test.ts", ".test.tsx")):
            tests.add(name)
        elif path.suffix in (".ts", ".tsx", ".mjs"):
            siblings = [path.with_suffix(extension) for extension in (".test.ts", ".test.tsx")]
            owners = [str(p) for p in siblings if p.is_file() and not p.is_symlink()]
            tests.update(owners)
            if not owners:
                unmatched.append(name)
        else:
            unmatched.append(name)
    return dict(profile="feedback", changed_files=files, test_files=sorted(tests), unmatched=unmatched)


def local_plan(base):
    """Include the branch, index and working tree. Never mint release evidence."""
    deadline = time.monotonic() + 8

    def git(*args):
        return read_git(*args, deadline=deadline)

    try:
        if (git("rev-parse", "--show-prefix") != b"\n"
                or git("rev-parse", "--is-shallow-repository") != b"false\n"
                or git("ls-files", "-z", "--others", "--exclude-standard")
                or any(not row.startswith(b"H ") for row in git("ls-files", "-v", "-z").split(b"\0") if row)):
            return dict(profile="full", reason="unverified-worktree")
        ancestor = local_ancestor(git, base)
        diff = ("diff", "--raw", "--abbrev=40", "-z", "--no-ext-diff", "--no-textconv",
                "--no-renames", "--no-relative", "--ignore-submodules=none")
        impact = runpy.run_path(str(Path(__file__).with_name("ci-impact.py")))
        def reviewed(*args):
            return reviewed_changes(git(*diff, *args, ancestor, "--"), local=True,
                                    local_owners=impact["PDF_REVIEWED"] | {impact["MCP_TEST"]})
        _, files, reason = reviewed()
        if reason or files.keys() & OVERVIEW_REFERENCES:
            return dict(profile="full", reason=reason or "layout")
        # An unstaged revert can hide an unrelated staged change in the net
        # worktree diff. Never describe checks of different bytes as staged proof.
        _, staged, reason = reviewed("--cached")
        if reason not in (None, "empty-diff") or staged.keys() - files.keys():
            return dict(profile="full", reason="unverified-index")
        digest = hashlib.sha256()
        for name in sorted(files):
            path = Path(name)
            if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= BLOB_LIMIT:
                raise ValueError("unsupported local input")
            data = path.read_bytes()
            if "\0" in data.decode("utf-8"):
                raise ValueError("binary input")
            digest.update(hashlib.sha256(data).digest())
        if files.keys() & LAYOUT_FILES or any(
                (name not in REVIEWED_FILES and not TEST_PATH.fullmatch(name)) or name.startswith("e2e/")
                for name in files):
            # Existing files only. The index and worktree checks above
            # exclude changes to the registry, harness and shared code.
            profile, tests = impact["classify"](dict.fromkeys(files, "M"), ancestor, ancestor)
            if profile not in ("browser-tests", "catalogue", "feature", "web", *impact["DISTRIBUTED"]):
                return dict(profile="full", reason="unreviewed-browser-owners")
            return dict(profile=profile, changed_files=sorted(files), test_files=tests,
                        merge_base=ancestor, input_digest=digest.hexdigest())
        return dict(select_files(files, Path(".tugling/pilot-cases.json").read_bytes),
                    merge_base=ancestor, input_digest=digest.hexdigest())
    except (OSError, ValueError, TypeError, KeyError, RecursionError, subprocess.SubprocessError):
        return dict(profile="full", reason="unverified-local-changes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    parser.add_argument("--head", required=True)
    args = parser.parse_args()
    print(json.dumps(plan(args.base, args.head), sort_keys=True))

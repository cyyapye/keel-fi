#!/usr/bin/env python3
"""Select, execute and verify exact-revision checks on an already verified base."""

import argparse
from concurrent.futures import ThreadPoolExecutor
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
SCRIPTS = ROOT / "scripts"
DRAFT = runpy.run_path(str(SCRIPTS / "ci-draft-plan.py"))
TRANSPORT = runpy.run_path(str(SCRIPTS / "ci-verification.py"))
OID = DRAFT["OID"]
REGISTRY = ".tugling/pilot-cases.json"
ENVIRONMENT = "keel-gh-ubuntu24-x64-node26.15.1-pnpm11.9.0-parallel-v63"
SCOPES = ("docs", "tests", "web", "browser-tests", "catalogue", "feature")
WEB_PROFILES = ("web-views", "web-client")
# These profiles have their own distributed evidence, never an impact-v1 or full receipt.
DISTRIBUTED = {
    "web-views": {"pdf", "deadlines", "upgrades", "replay", "scale", "units", "activity"},
    "web-client": {"pdf", "deadlines", "upgrades", "replay", "scale", "units"},
    "api": {"pdf", "deadlines", "upgrades", "replay"},
    "application": {"pdf", "deadlines", "replay"},
    "api-only": {"pdf", "deadlines", "upgrades", "replay", "gallery", "mocked", "simulated"},
    "backend-only": {"pdf", "deadlines", "replay", "gallery", "mocked", "simulated"},
    "documents": {"deadlines", "replay"},
    "documents-only": {"deadlines", "upgrades", "replay"},
    "watchdog": {"pdf", "replay"},
    "watchdog-only": {"pdf", "upgrades", "replay"},
}
NO_DEPLOY = {"docs", "tests", "browser-tests"}
OWNERS = json.loads((SCRIPTS / "ci-owners.json").read_bytes())
API = {"apps/api/src/" + item + ".ts" for item in OWNERS["api"]}
# This integration test runs on the D1 activity host, never as an isolated
# workspace test. The import audit covers both sides of the boundary.
MCP = "apps/api/src/app-access/mcp.ts"
MCP_TEST = "scripts/app-access.test.ts"
# Contributor policy edits still take the full route. Neither text file is a
# runtime importer, migration input or browser consumer on subsequent PRs.
CONTRIBUTOR_TEXT = {"AGENTS.md", "CONTRIBUTING.md"}
DATABASE = {"packages/database/src/" + item + ".ts" for item in OWNERS["database"]}
DOMAIN = {p for p in DRAFT["MODULES"] if p.startswith("packages/domain/src/")}
BACKEND = API | DATABASE | DOMAIN
DOCUMENTS = set(OWNERS["pdfDocuments"])
DEADLINES = set(OWNERS["pdfDeadlines"])
PDF_REVIEWED = DOCUMENTS | DEADLINES | set(OWNERS["pdfIndependent"])
# The same explicit exclusions are audited against the migration workers and
# used by migrationSourceDigest. Unlisted helpers and unit files stay pinned.
UPGRADE_INDEPENDENT = (API | set(OWNERS["upgradeIndependent"]) |
                       {p for p in PDF_REVIEWED if not p.startswith("scripts/test-support/")})
UPGRADE_PARTITION = "2c9c6dca345ad845d4394cedeb80c4749f31b416425f2651c5ae659f6acefa3a"
PDF_PARTITION = "350ca9ccf01f6d5c516f1f9e6c5a4e1926981781d0a11a49a30781b1a2f2dc2b"
FEATURES = [({"apps/web/src/" + item + ".tsx" for item in feature["components"]},
             ["e2e/" + name + ".spec.ts" for name in feature["specs"]]) for feature in OWNERS["features"]]
# The hash pins every unreviewed importer and the code which defines these scopes.
# New graph edges require review. See the dependency audit in the workflow tests.
APP_PARTITION = "f9bbea4e5d2915db22840ad3dab9414f2db480997395fbdfa9be82e8c9098311"
SERVER_PARTITION = "6e58efa363d78e8ff0ca1387849b99c0e7d509c08c77cfff11e9ddafce96ed50"
MOCK_PARTITION = "8c24fdbbded8403a0a04d0a09f293153450f1e0e2ceb5301202beb15bdca0f33"
FEATURE_PARTITIONS = [
    "0429b04d203467e0d2b8bbe84fcfbd8973a20da8855caa29b4813c49bce1ee5e",
    "d4336c34ad613b5d294f3b0db3a36a4f93707fea22320576a91b29d604bb9080",
    "a33a935343fe604e3a59638823903fe056bf622ec1e00559c10402c4743db87e",
    "167f24371124f0bf39f27af65fe8b749eccc0eff069aeaed42a2c0bc1a6f1b48",
]
# The old five-base walk could use ten push requests, one audit listing
# and two exact audit attempts per base. Spend that same worst-case budget
# on evidence, without forcing full verification at a fixed commit count.
MAX_BASE_READS = 21
CATALOGUE_VIEW = re.compile(r"e2e/ui-catalogue/[\w-]+\.(?:tsx|css)", re.ASCII)
CATALOGUE_SPECS = ["e2e/ui-catalogue.visual.spec.ts", "e2e/ui-catalogue-pricing.visual.spec.ts"]
CATALOGUE_CHECKS = sorted(f"scripts/{name}.test.ts" for name in (
    "browser-test-lanes", "ci-owners", "oxlint-keel-ui", "journey-spec", "lint-ui-css",
    "shared-ui-usage", "test-layering", "ui-guide"))
BROWSER_SPEC = re.compile(r"e2e/([\w.-]+\.spec\.ts)(?:-snapshots/[\w.-]+\.png)?", re.ASCII)
BROWSER_CHECKS = ["scripts/browser-test-lanes.test.ts", "scripts/test-layering.test.ts"]
MOCK_LANES = {"mocked", "mocked-development", "catalogue"}
WEB_DOCS = {"docs/engineering/ui-style-debt.md", "docs/product/ui-library.md",
            "docs/product/ui-and-copy.md"}
WEB_PATH = re.compile(
    r"(?:(?:apps/web/src|packages/ui/src)/[\w./-]+\.(?:tsx?|css)"
    r"|e2e/(?:[\w.-]+\.ts|[\w.-]+\.spec\.ts-snapshots/[\w.-]+\.png"
    r"|ui-catalogue/[\w./-]+\.(?:tsx?|css|webp|json|mjs|md))"
    r"|scripts/journey-spec\.test\.ts)", re.ASCII)
# These probes exercise the real browser client, read models, proxy and polling code.
# ci-owners.test.ts verifies their runtime graph, including workerd bundles.
WEB_D1_SUITES = {
    *(f"packages/database/src/{name}.test.ts" for name in (
        "cash-accounts", "gp-reported-totals", "position-links", "price-proxies")),
    *(f"scripts/{name}.test.ts" for name in (
        "automatic-investment-review-d1-cost", "cash-request-d1-cost", "keel-session-check",
        "portfolio-watch-activity", "preview-jobs", "provider-agent-d1-cost", "provider-agent-usage")),
}
# New or changed non-UI owners invalidate the reviewed partition.
WEB_CONSUMERS = {
    *WEB_D1_SUITES,
    "apps/api/src/legal-entity-export.test.ts",
    *(f"scripts/{name}.test.ts" for name in (
        "browser-test-lanes", "ci-owners", "oxlint-keel-ui", "journey-spec", "lint-ui-css",
        "position-link-suggestion", "preview-deployment-smoke", "runtime-work-inventory",
        "shared-ui-usage", "test-layering", "ui-guide")),
}
WEB_ROOTS = ("apps/web/src/", "packages/ui/src/")
PARTITION = "cd3a9189f315e22bbec8f6309e0b1ee0ae64043c99ec3135fb01bec91ad1a135"


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def digest(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


# Reviewed together from a clean CLI replay. A full gate always rebuilds the
# reference and must confirm this pair while its inputs match. A scoped path
# can use it only with unchanged inputs and a verified full main ancestor.
SEED_INPUT = "72dab2573cbd55d1701851532e2fb7c5c2a33c719dbdb2569d2e70da924ac39f"
SEED_DATABASE = "76607bedcd2d8cc24b1ea1aa8ff5029589e409b5273f94ef6513009a2051ca50"


def seed_reference():
    native = runpy.run_path(str(SCRIPTS / "pilot_native.py"))
    if native["browser_seed_input_digest"]() == SEED_INPUT:
        return SEED_DATABASE
    return None


def git(*args):
    return DRAFT["read_git"](*args, limit=2**20, deadline=time.monotonic() + 8)


def value(*args):
    return git(*args).decode().strip()


def checked_inputs(base, revision, topic=None):
    require(all(OID.fullmatch(s) for s in (base, revision)) and base != revision, "invalid revisions")
    require(value("rev-parse", "--is-shallow-repository") == "false", "shallow checkout")
    parents = value("show", "-s", "--format=%P", revision).split()
    # A merge on main must pass the same ancestry and tree checks as a PR.
    if topic is None and len(parents) == 2:
        topic = parents[1]
    if topic is None:
        require(parents == [base], "not a single fast-forward push")
    else:
        require(OID.fullmatch(topic) and parents == [base, topic], "unexpected PR parents")
        require(value("merge-base", "--all", base, topic) == base, "update branch against main")
        require(value("rev-parse", topic + "^{tree}") == value("rev-parse", revision + "^{tree}"),
                "effective merge differs from topic")
    raw = git("diff", "--raw", "--no-renames", "--no-ext-diff", "--no-textconv",
              "--no-relative", "--ignore-submodules=none", "--abbrev=40", "-z", base, revision, "--")
    fields = raw.split(b"\0")
    require(fields.pop() == b"" and 0 < len(fields) <= 512 and len(fields) % 2 == 0, "invalid diff size")
    changes = {}
    for meta, path in zip(fields[::2], fields[1::2]):
        old, new, _, _, status = meta.decode().split()
        name = path.decode()
        require((old, new, status) in {(":100644", "100644", "M"), (":000000", "100644", "A")}
                and name not in changes, "nonregular, removed or duplicate path")
        changes[name] = status
    return changes


def partition(revision, owners=frozenset()):
    # Pin the code outside the browser boundary, including test support and
    # toolchain configuration. No path-only guess for indirect dependencies.
    tree = git("ls-tree", "-r", "-z", revision).decode().split("\0")
    outside = CONTRIBUTOR_TEXT | {REGISTRY, "scripts/ci-impact.py", "scripts/journey-spec.test.ts",
                                  MCP, MCP_TEST}
    return digest([entry for entry in tree if entry and
                   entry.split("\t", 1)[1] not in owners and
                   not (owners and DRAFT["TEST_PATH"].fullmatch(entry.split("\t", 1)[1]) and
                        (owners not in (API, UPGRADE_INDEPENDENT)
                         or not entry.split("\t", 1)[1].startswith(MIGRATION_INPUTS))) and
                   not entry.split("\t", 1)[1].startswith((*WEB_ROOTS, "e2e/", "docs/")) and
                   entry.split("\t", 1)[1] not in outside])


# The separate /ui/ asset is built by ui-catalogue-plugin.ts. Pin all
# potential runtime importers and browser consumers outside those views.
# Shared TS fixture data (cash, watch and burn) are deliberately not views.
CATALOGUE_PARTITION = "d388b71b3b6962b3ff0fbbfc064b5aef0731e337572e43148e35fd0df2692f1f"


def catalogue_partition(revision):
    data = git("ls-tree", "-r", "-z", revision, "--", "apps/web/src", "packages/ui/src", "e2e")
    return digest([entry for entry in data.decode().split("\0")
                   if entry and not CATALOGUE_VIEW.fullmatch(entry.split("\t", 1)[1])])


def with_unit_tests(modules):
    return modules | {p.removesuffix(".ts") + ".test.ts" for p in modules} | (
        {MCP_TEST} if MCP in modules else set())


def mock_partition(revision):
    # The blocked-API hosts still execute the web app, catalogue, browser
    # harness and provider scripts. Bind every possible importer and shared
    # input outside the audited server modules, including the owner lists.
    ignored = with_unit_tests(API | DATABASE) | DRAFT["DOCS"] | CONTRIBUTOR_TEXT | {"scripts/ci-impact.py"}
    tree = git("ls-tree", "-r", "-z", revision).decode().split("\0")
    return digest([entry for entry in tree if entry and entry.split("\t", 1)[1] not in ignored])


def registered(revision):
    inventory = json.loads(git("show", revision + ":" + REGISTRY))
    require(isinstance(inventory, dict) and type(inventory.get("schema_version")) is int
            and inventory["schema_version"] == 1, "unreviewed inventory")
    for key in ("vitest", "playwright"):
        ids = inventory[key]
        require(isinstance(ids, list) and ids and all(isinstance(i, str) and " :: " in i for i in ids)
                and len(ids) == len(set(ids)), "invalid inventory")
    return inventory


def checked_inventory(base, revision, paths):
    current = registered(revision)
    old = registered(base)
    for key in ("playwright", "vitest"):
        before, after = set(old[key]), set(current[key])
        ending = (".test.ts", ".test.tsx") if key == "vitest" else (".spec.ts",)
        added = {case.split(" :: ")[0] for case in after - before}
        require(before <= after and added <= paths and all(p.endswith(ending) for p in added),
                "removed or unrelated case")
    def metadata(inventory):
        return digest({k: v for k, v in inventory.items() if k not in ("playwright", "vitest")})

    require(metadata(current) == metadata(old), "changed exceptions or harness")
    return {case.split(" :: ")[0] for case in current["vitest"]}


def browser_selection(paths, registry):
    # A stateful server can observe earlier writes from other files or
    # projects. Limit isolated selection to the two mock servers and the
    # separately guarded catalogue, which also blocks unhandled API traffic.
    owners = json.loads((SCRIPTS / "browser-test-files.json").read_bytes())
    files = [file for lane in owners.values() for file in lane]
    registered_files = {case.partition(" :: ")[0] for case in registry["playwright"]}
    require(len(set(files)) == len(files) and {"e2e/" + f for f in files} == registered_files,
            "unregistered or duplicate browser owner")
    changed = set()
    for path in paths:
        match = BROWSER_SPEC.fullmatch(path)
        require(match and match[1] in files, "unowned browser input")
        changed.add(match[1])
    require(changed, "empty browser scope")
    result = {}
    for lane, names in owners.items():
        affected = [file for file in names if file in changed]
        if affected:
            isolated = lane in MOCK_LANES
            result[lane] = affected if isolated else names
    return result


def selected_cases(selection, registry):
    files = {"e2e/" + name for names in selection.values() for name in names}
    return [case for case in registry["playwright"] if case.partition(" :: ")[0] in files]


def backend_browser_specs(profile, registry):
    # The local run combines both projects on one machine. Require exactly
    # the same cases as the union of all retained hosted browser groups.
    plan = runpy.run_path(str(SCRIPTS / "ci-shards.py"))
    owners = json.loads((SCRIPTS / "browser-test-files.json").read_bytes())
    groups = plan["browser_shards"](registry, owners)
    skipped = DISTRIBUTED[profile] & groups.keys()
    require(skipped == plan["MOCK_HOSTS"], "unreviewed backend browser omissions")
    expected = {case for name, group in groups.items() if name not in skipped for case in group["playwright"]}
    paths = sorted({case.partition(" :: ")[0] for case in expected})
    selection = browser_selection(paths, registry)
    require(set(selection) == owners.keys() - MOCK_LANES and set(selected_cases(selection, registry)) == expected,
            "backend browser scopes disagree")
    return paths


def feature_partition(revision, components):
    tree = git("ls-tree", "-r", "-z", revision, "--", "apps/web/src", "packages/ui/src", "e2e")
    return digest([entry for entry in tree.decode().split("\0")
                   if entry and entry.split("\t", 1)[1] not in components])


def feature_specs(paths):
    for components, specs in FEATURES:
        if paths and set(paths) <= components:
            return specs
    raise ValueError("unreviewed component changes")


def scope_specs(plan):
    paths = [p for p in plan["changes"] if p not in DRAFT["DOCS"] and p != REGISTRY]
    if plan["profile"] == "feature":
        return feature_specs(paths)
    return CATALOGUE_SPECS if plan["profile"] == "catalogue" else paths


# The migration source digest also reads tests under these trees.
MIGRATION_INPUTS = ("packages/database/src/", "packages/domain/src/", "packages/connectors/src/",
                    "scripts/test-support/")


def needs_upgrades(paths, revision, *, pdf=False):
    # Local selection has a base tree and a separate working diff. Require
    # both to stay inside the reviewed migration boundary.
    if any(p.startswith(MIGRATION_INPUTS) and p not in UPGRADE_INDEPENDENT for p in paths):
        return True
    if pdf or any(p in UPGRADE_INDEPENDENT and p not in API for p in paths):
        return partition(revision, UPGRADE_INDEPENDENT) != UPGRADE_PARTITION
    return partition(revision, API) != SERVER_PARTITION


def needs_historical_upgrade(profile, paths):
    # Only called after classify has verified the application or PDF partition.
    # Keep 0088 -> 0089 on every full run, including unknown and manual runs.
    # The import audit covers the reviewed paths and actual fixture workers.
    return not (profile in ("application", "backend-only", "documents", "watchdog") and paths
                and all(p in UPGRADE_INDEPENDENT or p in DRAFT["DOCS"] or p in WEB_DOCS
                        or WEB_PATH.fullmatch(p) for p in paths))


def backend_profile(paths, revision):
    # Check paths as well as the tree pin. Local plans use the merge base's
    # tree while a worktree edit may already touch a migration input.
    # checked_inventory requires registered companions. Changing the registry
    # itself, an unrelated test, a shared domain module or a UI file keeps all
    # browser lanes even when the server module is an audited owner.
    modules = paths & (API | DATABASE)
    isolated = paths <= with_unit_tests(modules) and mock_partition(revision) == MOCK_PARTITION
    if not needs_upgrades(paths, revision):
        return "api-only" if isolated else "api"
    require(partition(revision, BACKEND) == APP_PARTITION, "server dependency review has changed")
    return "backend-only" if isolated else "application"


def web_files(files):
    require(WEB_CONSUMERS <= files, "missing consumer")
    return WEB_CONSUMERS | {p for p in files if p.startswith(WEB_ROOTS)}


def web_unit_shards(profile, inventory, strict):
    # Reconstruct the two possible selections from the checked-out registry.
    # The independent consumers also compare their union with the actual diff.
    require(profile in WEB_PROFILES, "unexpected web profile")
    selected = web_files({case.partition(" :: ")[0] for case in inventory["vitest"]})
    if profile == "web-views":
        selected -= WEB_D1_SUITES
    owners = {path: "costs" if path in strict else "activity" if path in WEB_D1_SUITES else "checks"
              for path in selected}
    cases = [case for case in inventory["vitest"] if case.partition(" :: ")[0] in selected]
    shards = runpy.run_path(str(SCRIPTS / "ci-shards.py"))
    return shards["partition"](dict(inventory, vitest=cases), "vitest", owners,
                               set(shards["UNIT_GROUPS"]) - DISTRIBUTED[profile])


def classify(changes, base, revision):
    paths = set(changes)
    require(paths, "empty diff")
    # The complete diff still binds the receipt, data scan and formatting.
    # Only modifications to the same reviewed, inert prose can be composed
    # with a narrower code or browser plan.
    paths -= {p for p in paths if changes[p] == "M" and p in DRAFT["DOCS"]}
    if not paths:
        return "docs", []
    tests = {p for p in paths if DRAFT["TEST_PATH"].fullmatch(p)}
    # The catalogue binder and shared usage checks also read TSX test files.
    if (tests and not any(p.endswith(".tsx") for p in tests)
            and paths <= tests | {REGISTRY}):
        files = checked_inventory(base, revision, paths)
        require(tests <= files, "unregistered test")
        if REGISTRY in paths:
            tests.add("scripts/test-layering.test.ts")
        return "tests", sorted(tests)
    reviewed = paths & PDF_REVIEWED
    owned = paths & (BACKEND | PDF_REVIEWED)
    if MCP in owned and MCP_TEST in paths:
        require(changes[MCP_TEST] == "M", "new integration test owner")
        tests.add(MCP_TEST)
    require(all(WEB_PATH.fullmatch(p) or p in WEB_DOCS or p == REGISTRY or p in owned
                or (owned and p in tests) for p in paths)
            and (owned or any(WEB_PATH.fullmatch(p) for p in paths)), "unowned files")
    require(not paths & {"apps/web/src/worker.ts", "e2e/ui-catalogue/tsconfig.json"}
            and not any(p.endswith(".d.ts") for p in paths), "worker or declarations changed")
    if owned:
        require(all(changes[p] == "M" for p in owned), "new backend owner")
        require("scripts/lint-typecheck.test.ts" not in paths, "changed compiler harness")
        # Newly registered test cases are checked by the same pinned unit hosts.
        files = checked_inventory(base, revision, paths)
        require(tests <= files, "unregistered mixed unit suite")
        if MCP in owned:
            require(MCP_TEST in files, "missing MCP integration coverage")
        if reviewed:
            # Pin all shared inputs independently of the upgrade decision,
            # including the probe, engine, supervisor and verification harness.
            require(partition(revision, BACKEND | PDF_REVIEWED) == PDF_PARTITION,
                    "PDF dependency review has changed")
            require({p for p in reviewed if p.endswith(".test.ts")} <= files,
                    "unregistered PDF tests")
            require(not (reviewed & DOCUMENTS and reviewed & DEADLINES),
                    "both PDF hosts required")
            upgrade = needs_upgrades(paths, revision, pdf=True)
            if reviewed & DEADLINES:
                return ("watchdog" if upgrade else "watchdog-only"), []
            if reviewed & DOCUMENTS:
                return ("documents" if upgrade else "documents-only"), []
            return ("application" if upgrade else "api"), []
        return backend_profile(paths, revision), []
    if partition(revision) != PARTITION:
        # A previously reviewed server change can introduce new consumers of
        # the web modules. Preserve the complete application suite in that case.
        require(tests <= checked_inventory(base, revision, paths), "unregistered mixed unit suite")
        return backend_profile(paths, revision), []
    files = checked_inventory(base, revision, paths)
    for (components, specs), expected in zip(FEATURES, FEATURE_PARTITIONS, strict=True):
        if (paths <= components and all(changes[p] == "M" for p in paths)
                and feature_partition(revision, components) == expected):
            browser_selection(specs, registered(revision))
            require(set(CATALOGUE_CHECKS) <= files, "missing feature checks")
            return "feature", sorted(set(CATALOGUE_CHECKS) | {p for p in files if p.startswith(WEB_ROOTS)})
    browser_paths = paths - {REGISTRY}
    if browser_paths and all(changes[p] == "M" and BROWSER_SPEC.fullmatch(p) for p in browser_paths):
        current = registered(revision)
        # checked_inventory already binds additions to edited spec files.
        # Ignore the registry as an execution path only when stripping those
        # additions reproduces every prior entry, in order, and all metadata.
        eligible = REGISTRY not in paths
        if not eligible:
            old = registered(base)
            added = set(current["playwright"]) - set(old["playwright"])
            kept = [case for case in current["playwright"] if case not in added]
            eligible = bool(added) and dict(current, playwright=kept) == old
        if eligible:
            browser_selection(browser_paths, current)
            require(set(BROWSER_CHECKS) <= files, "missing browser checks")
            return "browser-tests", BROWSER_CHECKS
    if (all(changes[p] == "M" and CATALOGUE_VIEW.fullmatch(p) for p in paths)
            and catalogue_partition(revision) == CATALOGUE_PARTITION):
        browser_selection(CATALOGUE_SPECS, registered(revision))
        require(set(CATALOGUE_CHECKS) <= files, "missing catalogue checks")
        return "catalogue", CATALOGUE_CHECKS
    selected = web_files(files)
    # Pair existing views with their registered browser edits. Every browser
    # case still runs. New files, client logic and inventory edits keep costs.
    specs = {p for p in paths if BROWSER_SPEC.fullmatch(p)}
    views = paths - specs
    if (views and all(changes[p] == "M" for p in paths)
            and all(p.startswith(WEB_ROOTS) and p.endswith((".tsx", ".css")) for p in views)):
        if specs:
            browser_selection(specs, registered(revision))
        selected -= WEB_D1_SUITES
    require(all(p in selected for p in paths if p.endswith((".test.ts", ".test.tsx"))),
            "unregistered unit suite")
    return "web", sorted(selected)


def hosted_selection(changes, base, revision):
    profile, tests = classify(changes, base, revision)
    if profile == "web":
        profile = "web-client" if WEB_D1_SUITES.intersection(tests) else "web-views"
    return profile, tests


# Replay representative edits against one real tree. These observations
# cannot authorize a selection, prove ancestry or supply a receipt.
PROBES = {
    "api-only": ("apps/api/src/agent-api/outlook.ts",),
    "backend-only": ("packages/database/src/holding-imports.ts",),
    "browser-tests": ("e2e/obligations.visual.spec.ts",),
    "feature": ("apps/web/src/Obligations.tsx",),
    "web-views": ("apps/web/src/Obligations.tsx", "apps/web/src/styles.css"),
    "web-client": ("apps/web/src/api-request.ts",),
    "documents-only": ("scripts/pdf-sandbox/reader.py",),
    "watchdog-only": ("scripts/test-support/watchdog-removal.ts",),
}


def route_health(revision):
    results = {}
    for expected, paths in PROBES.items():
        try:
            results[expected] = hosted_selection(dict.fromkeys(paths, "M"), revision, revision)[0]
        except ValueError:
            results[expected] = "full"
    return results


def report_boundaries(revision):
    pins = {"web": (partition(revision), PARTITION),
            "server": (partition(revision, API), SERVER_PARTITION),
            "application": (partition(revision, BACKEND), APP_PARTITION),
            "upgrades": (partition(revision, UPGRADE_INDEPENDENT), UPGRADE_PARTITION),
            "pdf": (partition(revision, BACKEND | PDF_REVIEWED), PDF_PARTITION),
            "mock": (mock_partition(revision), MOCK_PARTITION),
            "catalogue": (catalogue_partition(revision), CATALOGUE_PARTITION)}
    for (components, _), expected in zip(FEATURES, FEATURE_PARTITIONS, strict=True):
        pins[sorted(components)[0]] = (feature_partition(revision, components), expected)
    stale = [name for name, (current, expected) in pins.items() if current != expected]
    if not seed_reference():
        stale.append("CLI seed")
    if stale:
        print("::warning::Broader checks required. Review CI boundaries for " + ", ".join(stale))
    return stale


def context(env):
    require(env["GITHUB_ACTIONS"] == "true" and env["GITHUB_REPOSITORY"] == "cyyapye/keel-fi"
            and env["TUGLING_VERIFICATION_ENVIRONMENT"] == ENVIRONMENT, "wrong repository or environment")
    event = json.loads(Path(env["GITHUB_EVENT_PATH"]).read_bytes())
    revision = env["GITHUB_SHA"]
    topic = None
    if env["GITHUB_EVENT_NAME"] == "pull_request":
        pr = event["pull_request"]
        require(type(pr["draft"]) is bool and pr["base"]["ref"] == "main"
                and pr["head"]["repo"]["full_name"] == pr["base"]["repo"]["full_name"] == env["GITHUB_REPOSITORY"],
                "not a same-repository PR")
        base, topic = pr["base"]["sha"], pr["head"]["sha"]
    elif env["GITHUB_EVENT_NAME"] == "merge_group":
        group = event["merge_group"]
        require(event["action"] == "checks_requested" and group["base_ref"] == "refs/heads/main"
                and env["GITHUB_REF"] == group["head_ref"]
                and group["head_ref"].startswith("refs/heads/gh-readonly-queue/main/")
                and group["head_sha"] == revision, "unverified merge group")
        base = group["base_sha"]
    else:
        require(env["GITHUB_EVENT_NAME"] == "push" and env["GITHUB_REF"] == "refs/heads/main"
                and event["after"] == revision and event["forced"] is False, "not a normal main push")
        base = event["before"]
    require(value("rev-parse", "HEAD") == revision and not git("diff", "--name-only", "HEAD", "--"),
            "checkout differs from event")
    changes = checked_inputs(base, revision, topic)
    profile, tests = hosted_selection(changes, base, revision)
    run, attempt = env["GITHUB_RUN_ID"], env["GITHUB_RUN_ATTEMPT"]
    require(all(re.fullmatch("[1-9][0-9]{0,19}", s) for s in (run, attempt)), "missing attempt identity")
    return dict(profile=profile, revision=revision, tree=value("rev-parse", "HEAD^{tree}"),
                base=base, topic=topic, run=run, attempt=attempt, environment=ENVIRONMENT,
                changes=sorted(changes), tests=tests)


def api(path, *, timeout=8):
    result = subprocess.run(["gh", "api", "repos/cyyapye/keel-fi/actions/" + path],
                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            check=True, timeout=timeout)
    return json.loads(result.stdout)


def main_jobs(run, base, workflow, events, *, read=None):
    run_id, attempt = run["id"], run["run_attempt"]
    require(type(run_id) is int and type(attempt) is int and run_id > 0 and attempt > 0
            and run["head_sha"] == base and run["head_branch"] == "main" and run["event"] in events
            and run["path"] == f".github/workflows/{workflow}.yml" and run["conclusion"] == "success",
            "base did not pass")
    result = (read or api)(f"runs/{run_id}/attempts/{attempt}/jobs")
    jobs = result["jobs"]
    require(type(result["total_count"]) is int and result["total_count"] == len(jobs)
            and len({j["name"] for j in jobs}) == len(jobs)
            and all(j["head_sha"] == base and j["run_attempt"] == attempt and j["run_id"] == run_id
                    for j in jobs), "ambiguous base attempt")
    return {j["name"]: j for j in jobs}


def passed_step(jobs, job, step):
    owner = jobs.get(job)
    return bool(owner and owner["conclusion"] == "success" and any(
        s["name"] == step and s["conclusion"] == "success" for s in owner["steps"]))


def complete_attempt(jobs, prefix):
    return (passed_step(jobs, prefix + " / Complete native gate", "Validate and publish the complete receipt")
            and passed_step(jobs, prefix + " / Canonical migration replay", "Execute the pinned native group"))


def audits(base="", *, read=None):
    query = "workflows/full-verification.yml/runs?branch=main&per_page=30"
    return (read or api)(query + ("&head_sha=" + base if base else ""))["workflow_runs"]


def audited(base, runs, *, read=None):
    matches = sorted((run for run in runs if run["head_sha"] == base), key=lambda row: row["id"])
    if not matches:
        return False
    # A successful scheduled no-op is never evidence. Consider the first
    # successful audit and the latest attempt, bounding the job lookups.
    latest = matches[-1]
    if latest["conclusion"] != "success":
        return False
    first = next(run for run in matches if run["conclusion"] == "success")
    for run in [first] if first == latest else [first, latest]:
        jobs = main_jobs(run, base, "full-verification", ("schedule", "workflow_dispatch"), read=read)
        if complete_attempt(jobs, "Full main audit"):
            return True
    return False


def audit_required(env):
    base = env["GITHUB_SHA"]
    require(env["GITHUB_REPOSITORY"] == "cyyapye/keel-fi" and env["GITHUB_REF"] == "refs/heads/main"
            and env["GITHUB_EVENT_NAME"] in ("schedule", "workflow_dispatch")
            and OID.fullmatch(base) and value("rev-parse", "HEAD") == base, "unexpected audit target")
    push = api("workflows/post-merge.yml/runs?branch=main&event=push&per_page=1&head_sha=" + base)
    jobs = main_jobs(push["workflow_runs"][0], base, "post-merge", ("push",))
    require(jobs["Secret scan"]["conclusion"] == "success", "main secret scan missing")
    # Only a human dispatch forces a fresh suite. The workflow validates the
    # reserved clock input, actor and UTC date before this step.
    if env["GITHUB_EVENT_NAME"] == "workflow_dispatch" and not env.get("SCHEDULED_DAY"):
        return True
    # While the clock owns this workflow a native arrival on the same
    # revision cannot enter either job. Never hide a failed audit, a queued
    # dispatch or a native delivery during native ownership.
    def inactive(run):
        if run["event"] != "schedule":
            return False
        return run["conclusion"] == "skipped" or (
            env["GITHUB_EVENT_NAME"] == "workflow_dispatch" and run["conclusion"] is None
            and run["head_sha"] == base and run["head_branch"] == "main" and run["run_attempt"] == 1
            and run["path"] == ".github/workflows/full-verification.yml"
            and run.get("status") in {"requested", "queued", "pending", "waiting", "in_progress"})

    previous = [run for run in audits(base) if run["id"] != int(env["GITHUB_RUN_ID"])
                and not inactive(run)]
    if previous and previous[0]["conclusion"] != "success":
        return True
    return not (complete_attempt(jobs, "Exact merged commit") or audited(base, previous))


def verified_base(base, *, require_cli=False):
    # Walk first parents only. A green scoped run is usable only with its
    # exact diff, successful delivery decision and a complete deployed anchor.
    immediate = None
    audit_runs = None
    deadline = time.monotonic() + 24
    remaining = MAX_BASE_READS

    def read(path):
        nonlocal remaining
        seconds = deadline - time.monotonic()
        require(remaining > 0 and seconds > 0, "base lookup budget exceeded")
        remaining -= 1
        result = api(path, timeout=min(8, seconds))
        require(time.monotonic() < deadline, "base lookup budget exceeded")
        return result

    # One index, never a success-filtered search. Repeated pushes of the
    # same SHA, missing parents or a truncated chain are not evidence.
    pushes = read("workflows/post-merge.yml/runs?branch=main&event=push&per_page=30")["workflow_runs"]
    require(len(pushes) <= 30, "unexpected push listing")
    for _ in pushes:
        matches = [run for run in pushes if run["head_sha"] == base]
        require(len(matches) == 1, "missing or ambiguous main push")
        run = matches[0]
        run_id, attempt = run["id"], run["run_attempt"]
        by_name = main_jobs(run, base, "post-merge", ("push",), read=read)
        require(by_name["Secret scan"]["conclusion"] == "success", "base secret scan missing")
        immediate = immediate or f"{run_id}/{attempt}"
        native = by_name["Exact merged commit / Complete native gate"]
        deploy = by_name["Deploy exact SHA to preview"]["conclusion"]
        require(native["conclusion"] == "success", "native verification failed")
        steps = {s["name"] for s in native["steps"] if s["conclusion"] == "success"}
        if audit_runs is None:
            audit_runs = audits(read=read)
        matching = [r for r in audit_runs if r["head_sha"] == base and r["conclusion"] != "skipped"]
        require(not matching or matching[0]["conclusion"] == "success", "unresolved main audit")
        require(time.monotonic() < deadline, "base lookup budget exceeded")
        if "Validate and publish the complete receipt" in steps:
            require(deploy == "success", "full base was not deployed")
            if require_cli:
                # A single-host fallback cannot certify the reference used by
                # the distributed gate. Require the actual full CLI owner.
                replay = by_name["Exact merged commit / Canonical migration replay"]
                require(replay["conclusion"] == "success" and any(
                    s["name"] == "Execute the pinned native group" and s["conclusion"] == "success"
                    for s in replay["steps"]), "no successful CLI replay in the anchor")
            return immediate
        require("Require the matching receipt before deciding delivery" in steps,
                "no complete deployed anchor")
        parent = value("rev-parse", base + "^1")
        profile, _ = hosted_selection(checked_inputs(parent, base), parent, base)
        verified = ("Validate the application scope and publish its receipt" if profile in DISTRIBUTED
                    else "Verify the selected scope and record exact coverage")
        require(verified in steps and deploy == ("skipped" if profile in NO_DEPLOY else "success"),
                "incorrect scoped verification or missing deployment")
        if matching and deploy == "success" and audited(base, matching, read=read):
            require(time.monotonic() < deadline, "base lookup budget exceeded")
            return immediate
        base = parent
    raise ValueError("no complete deployed anchor")


def scope_anchor(plan, baseline):
    require(plan["profile"] in SCOPES and re.fullmatch(r"[1-9][0-9]{0,19}/[1-9][0-9]{0,19}", baseline),
            "invalid scoped base attempt")
    return baseline + "." + digest([plan, baseline])


def checked_anchor(plan, anchor):
    # Only the scan job can supply this output. Bind it to the entire plan,
    # including the exact base, merge tree, workflow run and current attempt.
    baseline = anchor.partition(".")[0]
    require(scope_anchor(plan, baseline) == anchor, "scheduled scope differs from the event")
    return baseline


def select(env, *, schedule=False):
    phase = "event or changed files"
    try:
        plan = context(env)
        if plan["profile"] in DISTRIBUTED:
            phase = "CLI seed reference"
            require(seed_reference(), "missing reviewed CLI seed")
        phase = "verified main history"
        baseline = verified_base(plan["base"], require_cli=plan["profile"] not in ("docs", "tests"))
        if schedule and plan["profile"] in SCOPES:
            return plan["profile"], scope_anchor(plan, baseline)
    except (OSError, ValueError, KeyError, TypeError, IndexError, AttributeError,
            RecursionError, subprocess.SubprocessError):
        if phase != "event or changed files":
            print(f"::warning title=Scoped CI unavailable::{plan['profile']} requires full verification. Check {phase}.")
        else:
            print("Full verification required by " + phase)
        return "full", ""
    return plan["profile"], baseline


def coverage(plan):
    registry = registered(plan["revision"])
    selected = set(plan["tests"])
    units = [i for i in registry["vitest"] if i.split(" :: ")[0] in selected]
    browsers = registry["playwright"] if plan["profile"] == "web" else []
    if plan["profile"] in ("browser-tests", "catalogue", "feature"):
        paths = scope_specs(plan)
        browsers = selected_cases(browser_selection(paths, registry), registry)
    return units, browsers


def manifest(plan, baseline):
    require(re.fullmatch(r"[1-9][0-9]{0,19}/[1-9][0-9]{0,19}", baseline), "missing base proof")
    units, browsers = coverage(plan)
    return dict(kind="keel-impact-v1", **plan, baseline=baseline,
                unit_count=len(units), unit_ids=digest(units),
                browser_count=len(browsers), browser_ids=digest(browsers))


def validate(evidence, plan, baseline):
    require(plan["profile"] in SCOPES, "unexpected verification profile")
    expected = manifest(plan, baseline)
    elapsed = evidence["elapsed_ms"]
    require(type(elapsed) is int and 0 < elapsed <= 900_000, "verification deadline")
    browser = evidence["browser_ms"]
    require(type(browser) is int and (0 < browser <= min(300_000, elapsed)
            if plan["profile"] in ("web", "browser-tests", "catalogue", "feature") else browser == 0), "browser deadline")
    require(digest(evidence) == digest(dict(expected, elapsed_ms=elapsed, browser_ms=browser)),
            "scope, revision, attempt or coverage mismatch")


def command(*args, timeout=300):
    subprocess.run(args, cwd=ROOT, check=True, timeout=timeout)


def scoped_seed():
    # A stale input pin falls back to the real CLI. A computed mismatch fails
    # the check rather than silently replacing a bad fast fixture.
    native = runpy.run_path(str(SCRIPTS / "pilot_native.py"))
    native["prepare_artifacts"]()
    with native["native_lease"]("playwright"):
        native["prepare_browser_seed"](reference=seed_reference())


def scoped_browsers(paths):
    # This process produces only a report. It cannot issue a full receipt.
    native = runpy.run_path(str(SCRIPTS / "pilot_native.py"))
    native["prepare_artifacts"]()
    registry = json.loads((ROOT / REGISTRY).read_bytes())
    selection = browser_selection(paths, registry)
    with native["native_lease"]("playwright"):
        output = native["ARTIFACTS"] / "playwright.json"
        native["prepare_report"](output)
        native["run_browser_lanes"](output, prepared=True, selection=selection)


def browser_gate(paths=None, *, canonical=True):
    started = time.monotonic()
    # Allow the native signal handler to tear down its process groups.
    args = (["scripts/ci-impact.py", "browsers", *paths] if paths is not None
            else ["scripts/pilot_native.py", "playwright-prepared"])
    process = subprocess.Popen([sys.executable, "-I", *args], cwd=ROOT)
    try:
        require(process.wait(timeout=300) == 0, "browser failure")
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=5)
    elapsed = int((time.monotonic() - started) * 1000) + 1
    require(elapsed <= 300_000, "browser deadline")
    report = json.loads((ROOT / ".tugling/local/pilot/playwright.json").read_bytes())
    require(report["lanes"] and not report["errors"], "missing or failed browser report")
    if canonical:
        require(all(lane["config"]["metadata"]["screenshotMode"] == "canonical"
                    for lane in report["lanes"]), "noncanonical browser result")
    return elapsed


def check_browser_setup(profile, selection):
    setup = runpy.run_path(str(SCRIPTS / "ci-disposable-linux.py"))
    setup["require_host_browser"](profile, selection=selection)


def verify_browser_edits(paths, registry, *, canonical, profile="browser-tests"):
    selection = browser_selection(paths, registry)
    native = runpy.run_path(str(SCRIPTS / "pilot_native.py"))
    native["load_module"]("tugling-pilot").require_unfiltered_environment()
    sources = [p for p in paths if p.endswith(".ts")]

    stateful = any(lane.startswith("stateful-") for lane in selection)

    def prepare():
        if stateful:
            command(sys.executable, "-I", "scripts/ci-impact.py", "scoped-seed")
        if not set(selection) - {"stateful-development", "sessions"}:
            return
        # Match Makefile's local pin, including machines without global pnpm.
        pnpm = ["pnpm"] if os.environ.get("GITHUB_ACTIONS") == "true" else ["npx", "--yes", "pnpm@11.9.0"]
        command(*pnpm, "--filter", "@keel/web", "build")

    with ThreadPoolExecutor(max_workers=3) as pool:
        # D1 still precedes Vite. Join the signed install, the locked
        # browser and all source checks before releasing a browser.
        dependencies = pool.submit(check_browser_setup, profile, selection) if canonical else None
        ready = pool.submit(prepare)
        if profile in ("catalogue", "feature"):
            isolated = set(selection) <= MOCK_LANES
            command("make", "lint-typecheck", f"KEEL_BROWSER_TYPECHECK={int(isolated)}", timeout=600)
        elif sources:
            # Match make lint-typecheck's V8 settings while sharing the host
            # with Vite. Keep the entire root typecheck and zero-warning lint.
            node = ("node", "--v8-pool-size=1", "--max-old-space-size=4096", "--max-semi-space-size=48")
            lint = pool.submit(command, *node, "scripts/oxlint.mjs", *sources)
            command(*node, "node_modules/typescript/bin/tsc", "--noEmit", "-p", "tsconfig.json")
            lint.result()
        ready.result()
        if dependencies is not None:
            dependencies.result()
        if stateful:
            command(sys.executable, "-I", "scripts/pilot_native.py", "browser-fixture")
    return run_selected_browsers(paths, registry, canonical=canonical)


def run_selected_browsers(paths, registry, *, canonical):
    selection = browser_selection(paths, registry)
    expected = selected_cases(selection, registry)
    native = runpy.run_path(str(SCRIPTS / "pilot_native.py"))
    elapsed = browser_gate(paths, canonical=canonical)
    report = json.loads((native["ARTIFACTS"] / "playwright.json").read_bytes())
    require([lane["id"] for lane in report["lanes"]] == list(selection), "wrong browser lanes")
    native["compare_cases"]("playwright", native["playwright_cases"](report), {
        "playwright": expected, "exclusions": [e for e in registry["exclusions"] if e["id"] in expected]})
    print(f"Verified {len(expected)} registered browser cases in {elapsed} ms across {', '.join(selection)}")
    return elapsed


def execute(plan, *, canonical=True):
    native = runpy.run_path(str(SCRIPTS / "pilot_native.py"))
    checks = runpy.run_path(str(SCRIPTS / "ci-draft-checks.py"))
    native["load_module"]("tugling-pilot").require_unfiltered_environment()
    command("node", "scripts/check-public-data.mjs")
    formatted = [p for p in plan["changes"] if not p.endswith((".webp", ".png"))]
    if formatted:
        command("node_modules/.bin/prettier", "--check", *formatted)
    if plan["profile"] == "docs":
        return 0

    def workspace_env(scratch=""):
        env = {**os.environ, "KEEL_PROVIDER_DAY_SCRATCH": scratch}
        for key in ("GITHUB_OUTPUT", "GITHUB_ENV", "GITHUB_PATH"):
            env.pop(key, None)
        return env

    def test(files, scratch=""):
        if not files:
            return []
        return checks["run_selected_tests"](files, ROOT, native, environment=workspace_env(scratch))

    tests = plan["tests"]
    expected, _ = coverage(plan)
    if plan["profile"] == "tests":
        projects = sorted({name.split("/src/")[0] + "/tsconfig.json" for name in tests if "/src/" in name})
        observed = checks["check_workspace"](tests, projects, tests, ROOT, native,
                                             environment=workspace_env(), timeout=300)
        require(observed == expected, "wrong test inventory")
        return 0

    if plan["profile"] in ("browser-tests", "catalogue", "feature"):
        require(test(tests) == expected, "wrong browser checks")
        return verify_browser_edits(scope_specs(plan), registered(plan["revision"]), canonical=canonical,
                                    profile=plan["profile"])

    require(plan["profile"] == "web", "unknown verification profile")
    strict = set(native["STRICT_VITEST_FILES"])
    observed = test([file for file in tests if file in strict])
    # Keep latency-sensitive cases alone. All browser workers wait for both
    # unit work and the compiler to release memory, as in full verification.
    with native["provider_day_scratch"]() as scratch, ThreadPoolExecutor(max_workers=1) as pool:
        source = pool.submit(command, "make", "lint-typecheck", timeout=600)
        observed.extend(test([file for file in tests if file not in strict], scratch))
        require(sorted(observed) == sorted(expected), "incomplete web unit inventory")
        source.result()
    with ThreadPoolExecutor(max_workers=1) as pool:
        seed = pool.submit(command, sys.executable, "-I", "scripts/ci-impact.py", "scoped-seed")
        command("make", "build")
        seed.result()
    command(sys.executable, "-I", "scripts/pilot_native.py", "browser-fixture")
    return browser_gate(canonical=canonical)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("partition", "select", "run", "check", "browsers", "scoped-seed", "audit", "health"))
    parser.add_argument("paths", nargs="*")
    args = parser.parse_args()
    if args.mode == "browsers":
        scoped_browsers(args.paths)
        return
    require(not args.paths, "unexpected path arguments")
    if args.mode == "health":
        revision = value("write-tree")
        routes = route_health(revision)
        print("Staged selector probes", json.dumps(routes, sort_keys=True))
        if report_boundaries(revision) or any(route != actual for route, actual in routes.items()):
            raise SystemExit(1)
        return
    if args.mode == "audit":
        run = audit_required(os.environ)
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print("run=" + str(run).lower(), file=output)
        print("Full main verification required" if run else "Exact main revision already verified")
        return
    if args.mode == "scoped-seed":
        scoped_seed()
        return
    if args.mode == "partition":
        profile, baseline = select(os.environ, schedule=True)
        parallel = profile == "full" or profile in DISTRIBUTED
        omitted = sorted(DISTRIBUTED.get(profile, set()))
        print(f"Verification route {profile}. Omitted parallel groups {omitted}.")
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print("parallel=" + str(parallel).lower(), file=output)
            if profile in DISTRIBUTED:
                print(f"application={profile}", file=output)
            # The checked-out scan runner can own single-host scopes after
            # successful scanning. Drafts and main keep their own gates.
            if (profile in ("docs", "tests", "browser-tests", "catalogue", "feature")
                    and os.environ["GITHUB_EVENT_NAME"] == "pull_request"
                    and json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_bytes())["pull_request"]["draft"] is False):
                print(f"focused={profile}", file=output)
            if profile != "full":
                print(f"anchor={baseline}", file=output)
        return
    if args.mode == "select":
        plan = context(os.environ)
        profile = plan["profile"]
        baseline = checked_anchor(plan, os.environ["ANCHOR"])
        require(profile not in DISTRIBUTED, "missing distributed verification")
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print(f"profile={profile}\nbaseline={baseline}", file=output)
        print("Verification scope:", profile)
        return
    plan = context(os.environ)
    if args.mode == "run":
        require(plan["profile"] == os.environ["PROFILE"], "selection changed")
        require(os.environ["KEEL_SCREENSHOT_MODE"] == "canonical" and sys.platform == "linux"
                and os.uname().machine == "x86_64", "wrong native environment")
        evidence = manifest(plan, os.environ["BASELINE"])
        start = time.monotonic()
        evidence["browser_ms"] = execute(plan)
        evidence["elapsed_ms"] = int((time.monotonic() - start) * 1000) + 1
        require(plan == context(os.environ), "checkout changed during verification")
        validate(evidence, plan, os.environ["BASELINE"])
        if os.environ.get("GITHUB_EVENT_NAME") == "pull_request" and evidence["elapsed_ms"] >= 60_000:
            print(f"::notice title=CI timing observation::{plan['profile']} verification alone reached the 60s PR target.")
        encoded = TRANSPORT["encode_receipt"](evidence)
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print("receipt=impact-v1." + encoded, file=output)
    else:
        require(checked_anchor(plan, os.environ["ANCHOR"]) == os.environ["BASELINE"],
                "inconsistent scope and receipt baselines")
        evidence = TRANSPORT["decode_receipt"](os.environ["NATIVE_RECEIPT"].removeprefix("impact-v1."))
        validate(evidence, plan, os.environ["BASELINE"])
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as output:
        print(f"## Verified {plan['profile']} changes at `{plan['revision']}`\n\n"
              f"Base `{plan['base']}` has a verified deployment chain via {evidence['baseline']}. "
              f"Checked {len(plan['changes'])} files, {evidence['unit_count']} unit cases "
              f"and {evidence['browser_count']} browser cases in {evidence['elapsed_ms']} ms. "
              "This is a scoped result.\n", file=output)


if __name__ == "__main__":
    main()

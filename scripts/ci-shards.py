"""Deterministic owners for disposable hosted jobs. No test result cache."""

UNIT_GROUPS = ("units", "checks", "upgrades", "costs", "scale", "activity")
# Each app lane owns one server and (when stateful) a private mutable D1 copy.
# Split production lanes only between independent desktop and mobile projects.
DESKTOP = "chromium"
MOBILE = "mobile-chromium"
BROWSER_GROUPS = {
    # The standalone Chrome sessions own their profiles and have no D1 writer.
    # Reserve two independent workers for cold restarts next to two D1 writers.
    "browsers": {"stateful-a": DESKTOP, "stateful-b": DESKTOP, "sessions": None},
    "positions": {"stateful-b": MOBILE, "stateful-a": MOBILE,
                  "stateful-legal": MOBILE, "stateful-source": MOBILE},
    # Each carry case imports its own position. Give each platform its own
    # production server and D1 copy, alongside a different single writer.
    "development": {"stateful-development": None, "stateful-carry": MOBILE},
    # Mobile Sources seeds its own previous brokerage. Keep each platform's
    # six scenarios ordered on a separate single-writer profile. Reconnect
    # checks use this same real proxy and a synthetic loopback gateway.
    "sources": {"stateful-source": DESKTOP, "stateful-carry": DESKTOP, "stateful-legal": DESKTOP},
    # One four-worker pool per API-blocked host. Pair the two most expensive
    # projects with lighter ones so all workers can draw from both suites.
    "gallery": {"catalogue": DESKTOP, "mocked-development": MOBILE},
    "mocked": {"mocked": DESKTOP, "mocked-development": DESKTOP},
    "simulated": {"mocked": MOBILE, "catalogue": MOBILE},
}
FAST_SEED = ("browsers", "positions", "sources", "development")
# The one live Python mock API probe needs a browser on every distributed
# profile, including the backend profiles that omit the mock-only hosts.
PYTHON_GUARD_HOST = "development"
MOCK_HOSTS = frozenset(BROWSER_GROUPS) - set(FAST_SEED)
CLI_SEED = "replay"
SOURCE_GROUPS = {
    "quality": ("lint-typecheck", "data-scan", "format-check", "d1-migration-check"),
    "frontend": ("lint-typecheck-projects",),
}
GROUP_NAMES = (*UNIT_GROUPS, *BROWSER_GROUPS, CLI_SEED, *SOURCE_GROUPS, "pdf", "deadlines")

# Separate the longest independent workerd fixtures. Never divide one
# scenario, history pair or budget between workers.
SCALE_FILES = {
    "scripts/provider-agent-d1-cost.test.ts",
    "scripts/automatic-investment-review-d1-cost.test.ts",
    "scripts/price-proxy-d1-cost.test.ts",
}

# Keep these independent workerd suites off the host also building TypeScript
# packages. Each owns a separate D1 instance, including the full polling day.
ACTIVITY_FILES = {
    "scripts/portfolio-watch-activity.test.ts",
    "scripts/d1-read-budgets.test.ts",
    "scripts/investment-history.test.ts",
    "scripts/investment-history-sync.test.ts",
    "scripts/keel-session-check.test.ts",
    "scripts/app-access.test.ts",
    "scripts/purchase-details-d1-cost.test.ts",
    "scripts/manual-holdings-d1-cost.test.ts",
    # Run the independent API suites beside the corresponding history
    # fixtures. They do not need to wait behind the integrity preflight.
    "apps/api/src/portfolio-watch.test.ts",
    "apps/api/src/portfolio-watch-plaid-queue.test.ts",
    "apps/api/src/portfolio-watch-plaid-recovery.integration.test.ts",
    "apps/api/src/portfolio-watch-schedule.test.ts",
    "apps/api/src/provider-legal-documents.test.ts",
}


# These SQLite suites have private databases and no browser or CLI dependency.
# Use spare capacity on the real-D1 hosts instead of serializing them behind
# both strict preflight and Python. Keep each suite intact and isolated.
DATABASE_SUITES = {
    "activity": ("portfolio-watch", "multi-source-holdings-contract", "market-close",
                 "provider-legal-documents", "company-identity", "renamed-investments",
                 "position-links", "gp-reported-totals"),
    "scale": ("holding-imports", "manual-holdings", "position-valuation"),
    "costs": ("investment-review", "position-purchases", "position-read-model",
              "legal-entities", "automatic-investment-review", "investment-connections"),
}
DATABASE_OWNERS = {f"packages/database/src/{name}.test.ts": group
                   for group, names in DATABASE_SUITES.items() for name in names}


def unit_owner(path, strict):
    if path in strict:
        return "units"
    if path in ACTIVITY_FILES:
        return "activity"
    if not path.startswith("scripts/"):
        return DATABASE_OWNERS.get(path, "units")
    # These isolated fixture compilers do not consume the preflight proof or
    # a browser. Keep them off the serial Python + workspace critical path
    # and away from the real compilers on the source and tooling hosts.
    if path == "scripts/lint-typecheck.test.ts":
        return "scale"
    # Share both sealed history bundles between their only two consumers.
    if path in ("scripts/populated-migration-d1-cost.test.ts", "scripts/public-source-reviews-d1-cost.test.ts"):
        return "upgrades"
    if path in SCALE_FILES:
        return "scale"
    return "costs" if path.endswith("-cost.test.ts") else "checks"


def partition(inventory, suite, owners, groups):
    cases = inventory[suite]
    if len(cases) != len(set(cases)) or set(owners.values()) != set(groups):
        raise ValueError("duplicate cases or empty hosted shard")
    result = {group: [] for group in groups}
    for name in cases:
        path, sep, title = name.partition(" :: ")
        key = (path, title.partition(" :: ")[0]) if suite == "playwright" else path
        if key not in owners or not sep or not title:
            raise ValueError(f"unowned {suite} case: {name}")
        result[owners[key]].append(name)
    return {group: {suite: names, "exclusions": [e for e in inventory["exclusions"]
                                                if e["runner"] == suite and e["id"] in names]}
            for group, names in result.items()}


def unit_shards(inventory, strict):
    paths = {case.partition(" :: ")[0] for case in inventory["vitest"]}
    if not set(strict) <= paths:
        raise ValueError("missing preflight owner")
    return partition(inventory, "vitest", {p: unit_owner(p, strict) for p in paths}, UNIT_GROUPS)


def browser_shards(inventory, lanes):
    assigned = {}
    for group, selected in BROWSER_GROUPS.items():
        for lane, project in selected.items():
            for platform in [project] if project else [DESKTOP, MOBILE]:
                if (lane, platform) in assigned:
                    raise ValueError("repeated browser lane and project")
                assigned[lane, platform] = group
    if set(assigned) != {(lane, project) for lane in lanes for project in (DESKTOP, MOBILE)}:
        raise ValueError("omitted or unrecognized browser lane and project")
    owners = {}
    for lane, files in lanes.items():
        for file in files:
            for platform in (DESKTOP, MOBILE):
                key = ("e2e/" + file, platform)
                if key in owners:
                    raise ValueError("repeated browser file")
                owners[key] = assigned[lane, platform]
    if {path for path, _ in owners} != {case.partition(" :: ")[0] for case in inventory["playwright"]}:
        raise ValueError("browser file without registered cases or missing owner")
    return partition(inventory, "playwright", owners, BROWSER_GROUPS)

"""Print a local discovery brief for one Keel scope, without running checks.

Use --sources for line-level evidence and --task with a synthetic description
for tentative matches. Resolve an unclear scope before acting. Exit 1 means
stale evidence, 2 means no unique route.
"""

import argparse
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UI = ".codex/skills/keel-ui-quality/"
D1 = ".codex/skills/keel-d1-safety/"
POLICY = "docs/architecture/source-update-policy.md"
WEB = "apps/web/src/"
DB = "packages/database/src/"

# Source symbols and contract anchors, never stored line numbers or policy text.
OWNERS = {
    "holdings": {
        WEB + "InvestmentHoldings.tsx": ("export function InvestmentHoldings(",),
        WEB + "App.tsx": (
            "function HoldingDetailWorkspace(",
            "return holding.purchaseContext ?",
            "<SpvHoldingDetail",
            "<LegacyHoldingDetailWorkspace",
            "<BrokerageSummary",
            "<PositionPerformanceSummary",
        ),
        WEB + "SpvHoldingDetail.tsx": ("<HoldingPositionSummary>",),
        WEB + "HoldingPositionFrame.tsx": ("export function HoldingPositionSummary(",),
    },
    "migration": {
        "scripts/d1-migration-safety.ts": (
            "export function readMigrationSafetyRegistry(",
            "export function assertMigrationSafety(",
        ),
        ".tugling/d1-migrations.json": ('"baseline":',),
    },
    "provider-ingestion": {
        DB + "holding-imports.ts": (
            "export class D1HoldingImportRepository",
            "public async stageHoldingImport(",
            "public async autoAdjudicatePrivateHoldingImport(",
            "public async applyHoldingImport(",
            "const PRIVATE_HOLDINGS_POLICY_VERSION",
        ),
    },
}
TESTS = {
    "holdings": (
        "e2e/holdings-detail.visual.spec.ts",
        'test("leads with the investment',
        "const mobile = testInfo.project.name",
        '"holding-detail-summary.png"',
    ),
    "migration": (
        "scripts/populated-migration-d1-cost.test.ts",
        'describe("populated OLD-schema',
        "test(`certifies ${review.id}",
        "it(`certifies the unchanged applied-schema baseline",
    ),
    "provider-ingestion": (
        DB + "holding-imports.test.ts",
        'describe("AngelList holding import',
        'it("automatically accepts a clear private import',
        'it("applies clear rows',
        'it("keeps automatic adjudication',
    ),
}
# Short passages from the tracked contracts. The endpoints must be unique.
MIGRATION = D1 + "references/migration.md"
WORKFLOW = "docs/engineering/ui-design-workflow.md"
CONTRACTS = {
    "holdings": {
        "apps/web/AGENTS.md": ("For user-visible work",),
        UI + "SKILL.md": (
            "- **Mechanical",
            "- **Diagnosis",
            "- **Material",
            "## Material evidence",
        ),
        "docs/product/ui-and-copy.md": (
            "For a holding, make supported",
            "Lead the SPV summary",
        ),
        WORKFLOW: (
            "## Released project-native handoff",
            "Iterate with focused checks",
            "Before a user-facing material proposal",
        ),
    },
    "migration": {
        D1 + "SKILL.md": ("- **Migration SQL", "## Handoff evidence"),
        MIGRATION: ("## Before changing SQL", "## Prove the populated upgrade"),
        "docs/deployment/d1-safety.md": ("## Populated upgrade evidence",),
        ".github/workflows/README.md": (
            "`post-merge.yml` runs",
            "The preview deployment is serialized",
        ),
    },
    "provider-ingestion": {
        POLICY: (
            "## Holdings",
            "## Planning baseline",
            "### Investment amount corrections",
        ),
    },
}
PASSAGES = {
    UI + "SKILL.md": [
        ("Inspect the running", "before coding."),
        ("New concepts or", "before product implementation."),
        ("Inspect changed screenshots", "without update mode."),
        ("Require actual receipts", "completing the task."),
    ],
    WORKFLOW: [
        ("After edits settle", "`KEEL_BROWSER_LANE`."),
        ("Between preparation", "session record."),
        ("Missing/stale evidence", "verified handoff."),
    ],
    D1 + "SKILL.md": [("Require the exact OLD-schema", "Empty replay is separate.")],
    MIGRATION: [
        ("Preserve already applied", "migration bytes."),
        ("Inspect inbound foreign", "implicit DELETE for DROP."),
        ("Attach actual D1", "index maintenance."),
        ("Check all prior", "baseline and evidence chains."),
    ],
    "docs/deployment/d1-safety.md": [("Fixtures have", "manual submission.")],
    ".github/workflows/README.md": [
        (
            "The preview deployment is serialized",
            "before applying forward-only migrations.",
        )
    ],
    POLICY: [
        ("Importing still records", "never a GET."),
        ("AngelList, Tokenfolio", "new legal positions."),
        ("Duplicate keys, invalid", "identity replacements remain exceptions."),
        ("Missing private positions", "never a sale."),
        ("Older dated observations", "projection failure."),
        ("AngelList's personal investment", "source deal metadata."),
    ],
}
ROOT_PASSAGES = {
    "holdings": [("Before completion or showing", "independent review.")],
    "provider-ingestion": [
        ("Acceptance requires", "human approval."),
        ("Preserve recorded policies", "planning exceptions."),
    ],
}
# Additional context for direct citation. Keep the compact brief unchanged.
SOURCE_PASSAGES = {
    "AGENTS.md": [
        ("PRs and releases require", "workflows/README.md)."),
        ("Require unfiltered", "migration publication."),
    ],
    WORKFLOW: [
        ("Start material work", "make ui-evidence-source`."),
        ("The first command runs", "unfiltered `make verify`."),
    ],
    MIGRATION: [
        ("Register new SQL", "preservation assertions."),
        ("Keep necessary index", "making indexes permanent."),
    ],
    POLICY: [
        ("A reviewed amount correction", "unrelated review decisions preserve it."),
    ],
}
CONDITIONAL = {
    UI + "SKILL.md": [("Require actual receipts", "completing the task.")],
    D1 + "SKILL.md": PASSAGES[D1 + "SKILL.md"],
    POLICY: [("Importing still records", "deterministic decision.")],
}
GATES = {
    "holdings": (
        "Material UI only",
        [
            "ui-evidence-source",
            "ui-evidence-checks",
            "ui-evidence-prepare",
            "ui-evidence-check",
            "ui-handoff",
        ],
    ),
    "migration": ("Populated upgrade", ["d1-migration-check"]),
    "provider-ingestion": ("", []),
}


def candidates(task):
    """Suggest scopes conservatively. A holdings import alone does not imply a UI change."""
    words = set(re.findall("[a-z0-9]+", task.lower()))
    if words & {"markdown", "documentation"} and not words & {
        "schema",
        "ingestion",
        "implementation",
    }:
        return
    holding = words & {"holding", "holdings"}
    private = words & {"angellist", "tokenfolio", "wefunder", "sydecar"}
    ingestion = words & {"ingestion", "import", "imports", "importing", "ingest"}
    migration = words & {"migration", "migrations", "schema", "migrate", "migrating"}
    ui = words & {
        "ui",
        "screen",
        "detail",
        "visual",
        "react",
        "layout",
        "mobile",
        "desktop",
        "heading",
    }
    if holding and (
        ui or (migration and not words & {"d1", "database", "sql", "schema"})
    ):
        yield "holdings"
    if migration and (holding or words & {"d1", "database", "sql", "sqlite"}):
        yield "migration"
    if (ingestion or (migration and "provider" in words)) and (
        private
        or (
            holding
            and words & {"private", "provider"}
            and not words & {"public", "brokerage", "plaid"}
        )
    ):
        yield "provider-ingestion"


class Sources:
    def __init__(self, root, scopes, limited_ui, source_lines):
        self.root = root
        self.source_lines = source_lines
        self.passages = (
            dict(CONDITIONAL)
            if len(scopes) > 1
            else {**PASSAGES, "AGENTS.md": ROOT_PASSAGES.get(scopes[0], [])}
        )
        if limited_ui:
            self.passages = {
                **self.passages,
                "AGENTS.md": [],
                UI + "SKILL.md": [
                    ("- **Mechanical spelling", "visual-verification.md)."),
                    ("- **Diagnosis or review", "authorized changes."),
                ],
                WORKFLOW: [],
            }
        self.limited_ui = limited_ui
        if source_lines:
            for path, extra in SOURCE_PASSAGES.items():
                if path == "AGENTS.md" or (len(scopes) == 1 and not limited_ui):
                    self.passages[path] = [*self.passages.get(path, []), *extra]
        self.tracked = set(
            subprocess.check_output(
                ["git", "ls-files", "-z"], cwd=root, text=True
            ).split("\0")
        )
        self.errors = []
        self.output = []

    def read(self, path):
        file = self.root / path
        try:
            if (
                path not in self.tracked
                or file.resolve() != file
                or not file.is_file()
                or not file.stat().st_size
            ):
                raise ValueError
            return file.read_text(encoding="utf-8").splitlines()
        except (OSError, ValueError, RuntimeError):
            self.errors.append(f"missing, untracked or unreadable: {path}")
            return []

    def cite(self, path, *anchors, show_matches=False):
        lines = self.read(path)
        if not lines:
            return ""
        locations = []
        for anchor in anchors:
            hits = [
                i
                for i, line in enumerate(lines, 1)
                if (
                    line == anchor
                    if path == "Makefile"
                    else line.lstrip().startswith(anchor)
                )
            ]
            if len(hits) != 1:
                self.errors.append(f"{path}: {len(hits)} matches for {anchor!r}")
            else:
                locations.append(hits[0])
        if self.source_lines and show_matches:
            for n in sorted(locations):
                self.output.append(f"{path}:{n}  {lines[n - 1].strip()}")
            return "\n".join(lines)
        quotes = []
        if path in self.passages:
            numbered = "\n".join(line.strip() for line in lines)
            flat = numbered.replace("\n", " ")
            for first, last in self.passages[path]:
                start = flat.find(first)
                end = flat.find(last)
                if (
                    flat.count(first) != 1
                    or flat.count(last) != 1
                    or end <= start
                    or end - start > 350
                ):
                    self.errors.append(f"{path}: check passage {first!r} to {last!r}")
                    continue
                line = numbered.count("\n", 0, start) + 1
                locations.append(line)
                stop = end + len(last)
                prefix = ""
                if self.source_lines:
                    final = numbered.count("\n", 0, stop) + 1
                    span = str(line) if line == final else f"{line}-{final}"
                    prefix = f"  {span}  "
                quotes.append((start, prefix + flat[start:stop]))
        self.output.append(path + ":" + ",".join(map(str, sorted(set(locations)))))
        self.output.extend(quote for _, quote in sorted(quotes))
        return "\n".join(lines)

    def scope(self, topic):
        self.output.append("")
        self.output.append(
            {
                "holdings": "Holdings UI (collection, detail router, SPV, shared frame)",
                "migration": "D1 migration",
                "provider-ingestion": "Private holding imports (staging, adjudication, application)",
            }[topic]
        )
        for path, anchors in OWNERS[topic].items():
            self.cite(path, *anchors, show_matches=True)
        test, *anchors = TESTS[topic]
        self.cite(test, *anchors, show_matches=True)
        contracts = "\n".join(
            self.cite(path, *spans) for path, spans in CONTRACTS[topic].items()
        )
        target, arg = (
            ("e2e", "E2E_ARGS") if topic == "holdings" else ("test", "TEST_ARGS")
        )
        label, gates = GATES[topic]
        makefile = self.cite(
            "Makefile",
            *(name + ":" for name in [target, *gates, "verify"]),
            show_matches=not self.limited_ui,
        )
        recipe = makefile.partition("\n" + target + ":\n")[2].split("\n\n")[0]
        if (
            f"$({arg})" not in recipe
            or f"make {target} {arg}=<" not in self.instructions
        ):
            self.errors.append(
                f"check focused argument {arg} in AGENTS.md and Makefile"
            )
        for gate in gates:
            if not re.search(rf"make {re.escape(gate)}(?![\w-])", contracts):
                self.errors.append(f"check contract for make {gate}")
        if topic == "holdings" and self.limited_ui:
            self.output.append(
                "Check scope in the UI skill before selecting material gates."
            )
            return
        self.output.append(f"Focused: make {target} {arg}={test}")
        if gates:
            self.output.append(
                label + ": " + " → ".join("make " + name for name in gates)
            )


def discover(
    topic, root=ROOT, *, task=False, description="", unrelated=False, source_lines=False
):
    words = topic.split()
    scopes = (
        list(dict.fromkeys(words))
        if all(word in OWNERS for word in words)
        else list(candidates(topic))
    )
    # A model may suggest a scope, but cannot discard alternatives found locally.
    if description:
        scopes = list(dict.fromkeys([*scopes, *candidates(description)]))
    if unrelated:
        if not scopes:
            print("Unrelated to Keel. No repository discovery or checks required.")
            return 0
        print(
            "The suggested unrelated label conflicts with local routes. Clarify scope before acting."
        )
    if not scopes or (not task and topic not in OWNERS):
        print("Possible topics:", ", ".join(scopes) or "none")
        print(
            "No exact route. Choose holdings (UI), migration (D1), provider-ingestion (private holding imports) or consult AGENTS.md."
        )
        return 2
    try:
        request = (description or topic).lower()
        limited_ui = (
            scopes == ["holdings"]
            and re.match(
                r"^(?:(?:fix|correct) (?:a |the )?(?:typo|spelling|punctuation)|diagnose|diagnosis)\b",
                request,
            )
            and not re.search(
                r"\b(and|also|then|meaning|behavior|redesign|change|implement|update)\b|[,;+]",
                request,
            )
        )
        src = Sources(root, scopes, limited_ui, source_lines)
    except (OSError, subprocess.CalledProcessError, UnicodeError):
        print("STALE: cannot verify tracked paths")
        return 1
    src.instructions = src.cite(
        "AGENTS.md",
        "- External observations",
        "## Runtime ownership",
        "## Read-path",
        "## Apply guidance",
        "- User-visible diagnosis",
        "- For ingestion",
        "- Before changing polling",
        "- PRs and releases",
        "## Codex and local",
        "- Require unfiltered `make verify`",
    )
    for scope in scopes:
        src.scope(scope)
    if src.errors:
        for error in src.errors:
            print("STALE:", error)
        return 1
    print(
        "Discovery only."
        + (" Material UI guidance is conditional." if "holdings" in scopes else "")
    )
    if topic not in OWNERS:
        print("Possible topics:", ", ".join(scopes) or "none")
    if len(scopes) > 1:
        print("Which scope and destination are intended? Conditional pointers follow.")
    print("\n".join(src.output))
    print(
        "Runtime/migration publication requires make verify (unfiltered) and exact-revision CI."
    )
    return 2 if unrelated or len(scopes) > 1 else 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, epilog=", ".join(OWNERS))
    parser.add_argument(
        "--sources", action="store_true", help="show matching lines and passage ranges"
    )
    parser.add_argument(
        "--task", action="store_true", help="suggest scopes and include live excerpts"
    )
    parser.add_argument("topic", nargs="+", help="exact topic or synthetic task")
    args = parser.parse_args()
    raise SystemExit(
        discover(" ".join(args.topic), task=args.task, source_lines=args.sources)
    )

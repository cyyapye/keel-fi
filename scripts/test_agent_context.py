"""Run python3 -I scripts/test_agent_context.py. No application or network access."""

import contextlib
import io
import json
import runpy
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

discover = runpy.run_path(str(Path(__file__).with_name("agent-context.py")))["discover"]


class Discovery(unittest.TestCase):
    def lookup(self, topic, expected=0, *, task=False, source_lines=False):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            status = discover(topic, task=task, source_lines=source_lines)
        self.assertEqual(status, expected, output.getvalue())
        return output.getvalue()

    def test_material_and_mechanical_routes(self):
        result = self.lookup("holdings")
        for reference in (
            "apps/web/AGENTS.md:",
            "apps/web/src/SpvHoldingDetail.tsx:",
            "apps/web/src/App.tsx:",
            "current immutable packet",
            "independent first-look",
            "canonical Linux baselines without update mode",
            "keel-ui-quality/SKILL.md:",
            "ui-design-workflow.md:",
            "make e2e E2E_ARGS=e2e/holdings-detail",
            "Material UI only:",
            "make ui-handoff",
            "make verify (unfiltered)",
        ):
            self.assertIn(reference, result)
        detailed = self.lookup("holdings", source_lines=True)
        self.assertIn("Start material work with `make ui-evidence-source`", detailed)
        self.assertIn("`make verify` through `make ui-evidence-checks`", detailed)
        self.assertNotIn("The first command runs", detailed)

    def test_spelling_only_keeps_snapshot_check_without_material_gates(self):
        for detailed in (False, True):
            result = self.lookup(
                "Fix a typo in a Holdings heading", task=True, source_lines=detailed
            )
            self.assertIn("inspect and replay", result)
            self.assertNotIn("ui-handoff", result)
            self.assertNotIn("ui-evidence-source", result)

    def test_material_edits_survive_a_mechanical_or_diagnostic_clause(self):
        for task in (
            "Diagnose and fix the holdings detail mobile layout",
            "Fix a typo on the holdings screen and change the label meaning",
        ):
            with self.subTest(task=task):
                self.assertIn("make ui-handoff", self.lookup(task, task=True))

    def test_populated_upgrade(self):
        result = self.lookup(
            "Rebuild a populated D1 parent table by migration", task=True
        )
        self.assertNotIn("Holdings UI", self.lookup("D1 holdings migration", task=True))
        for reference in (
            "keel-d1-safety/SKILL.md:",
            "references/migration.md:",
            "make d1-migration-check",
            "exact OLD-schema frontier",
            "leading child-key indexes",
            "`rows_read` and `rows_written`",
            "append-only guards",
            "populated-migration-d1-cost.test.ts",
        ):
            self.assertIn(reference, result)

    def test_import_scope(self):
        result = self.lookup("Ingest AngelList private holdings", task=True)
        self.assertIn("original evidence first", result)
        self.assertIn("recorded human or deterministic", result)
        self.assertIn("identity replacements remain exceptions", result)
        self.assertIn("absence is never a sale", result)
        self.assertIn("source-update-policy.md:", result)
        self.assertIn(
            "make test TEST_ARGS=packages/database/src/holding-imports.test.ts", result
        )
        self.assertNotIn("ui-handoff", result)

    def test_no_implicit_selection(self):
        for query, choices in [
            ("holdings migration", "holdings, migration"),
            ("newsletter", "none"),
        ]:
            result = self.lookup(query, 2)
            self.assertIn("Possible topics: " + choices, result)
            self.assertNotIn("Focused", result)

    def test_ambiguous_description_keeps_both_owners_conditional(self):
        for detailed in (False, True):
            result = self.lookup(
                "Investigate the holdings migration",
                2,
                task=True,
                source_lines=detailed,
            )
            self.assertIn("Which scope", result)
            self.assertIn("InvestmentHoldings.tsx:", result)
            self.assertIn("d1-migration-safety.ts:", result)

    def test_unsupported_descriptions_do_not_prescribe_checks(self):
        for task in (
            "Fix a Markdown link to the Holdings screen",
            "Update public brokerage holdings ingestion",
            "Change provider reconnect polling",
            "Optimize the holdings read model",
        ):
            with self.subTest(task=task):
                self.assertNotIn("make ", self.lookup(task, 2, task=True))

    def test_line_numbers_and_text_follow_contract_edits(self):
        read = Path.read_text

        def edited(path, **kwargs):
            content = read(path, **kwargs)
            if path.name == "source-update-policy.md":
                return "\n" + content.replace(
                    "original evidence first", "original synthetic evidence first"
                )
            return content

        with patch.object(Path, "read_text", edited):
            result = self.lookup("provider-ingestion")
            detailed = self.lookup("provider-ingestion", source_lines=True)
        self.assertIn("original synthetic evidence first", result)
        path = Path("docs/architecture/source-update-policy.md")
        offset = edited(path).index("Importing still records")
        self.assertIn(f"{path}:{edited(path)[:offset].count(chr(10)) + 1},", result)
        start = edited(path)[:offset].count("\n") + 1
        end = edited(path).split("never a GET.")[0].count("\n") + 1
        self.assertIn(f"{start}-{end}  Importing still records", detailed)
        self.assertIn("original synthetic evidence first", detailed)

    def test_source_lines_match_current_code_tests_and_targets(self):
        read = Path.read_text

        def edited(path, **kwargs):
            text = read(path, **kwargs)
            if path.name == "holding-imports.test.ts":
                return "\n" + text.replace(
                    "AngelList holding import persistence",
                    "AngelList holding import retry",
                )
            return text

        with patch.object(Path, "read_text", edited):
            result = self.lookup("provider-ingestion", source_lines=True)
        for name, symbol in (
            (
                "packages/database/src/holding-imports.ts",
                "export class D1HoldingImportRepository",
            ),
            (
                "packages/database/src/holding-imports.test.ts",
                'describe("AngelList holding import retry',
            ),
            ("Makefile", "test:"),
        ):
            lines = edited(Path(name)).splitlines()
            n, line = next(
                (n, s) for n, s in enumerate(lines, 1) if s.lstrip().startswith(symbol)
            )
            self.assertIn(f"{name}:{n}  {line.strip()}", result)
        self.assertIn("recorded human or deterministic", result)

    def test_stale_source_excerpt_withholds_even_valid_commands(self):
        read = Path.read_text

        def duplicate(path, **kwargs):
            text = read(path, **kwargs)
            if path.name == "source-update-policy.md":
                return text + "\nA reviewed amount correction"
            return text

        with patch.object(Path, "read_text", duplicate):
            result = self.lookup("provider-ingestion", 1, source_lines=True)
        self.assertIn("STALE:", result)
        self.assertNotIn("Focused:", result)
        self.assertNotIn("D1HoldingImportRepository", result)

    def test_missing_focused_argument_blocks_misleading_command(self):
        read = Path.read_text

        def unfiltered(path, **kwargs):
            text = read(path, **kwargs)
            return text.replace("$(TEST_ARGS)", "") if path.name == "Makefile" else text

        with patch.object(Path, "read_text", unfiltered):
            result = self.lookup("migration", 1)
        self.assertIn("TEST_ARGS", result)
        self.assertNotIn("make test", result)

    def test_stale_contract_blocks_commands(self):
        original = Path.read_text
        for replacement in (None, "## Holdings\n## Holdings"):

            def read(path, replacement=replacement, **kwargs):
                if path.name == "source-update-policy.md":
                    if replacement is None:
                        raise FileNotFoundError
                    return replacement
                return original(path, **kwargs)

            with patch.object(Path, "read_text", read):
                result = self.lookup("provider-ingestion", 1)
                self.assertIn("STALE:", result)
                self.assertNotIn("Focused", result)


class AssistedDiscovery(unittest.TestCase):
    client = runpy.run_path(str(Path(__file__).with_name("astra-discovery.py")))

    def test_model_cannot_invent_commands_or_resolve_ambiguity(self):
        renderer = Mock(return_value=0)
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(self.client["render"]("make verify", "task", renderer), 2)
            renderer.assert_not_called()
            self.assertEqual(
                self.client["render"]("A", "holdings migration", renderer), 2
            )
            renderer.assert_called_once_with("holdings migration", task=True)

    def test_single_label_cannot_override_local_ambiguity(self):
        for route in ("M", "N"):
            with self.subTest(route=route):
                output = io.StringIO()
                with contextlib.redirect_stdout(output):
                    code = self.client["render"](route, "holdings migration", discover)
                self.assertEqual(code, 2)
                self.assertIn("Which scope", output.getvalue())
                self.assertIn("InvestmentHoldings.tsx:", output.getvalue())
                self.assertIn("d1-migration-safety.ts:", output.getvalue())
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(
                self.client["render"]("N", "Picnic newsletter", discover), 0
            )

    def test_classifier_requires_a_fresh_read_only_thread(self):
        for changes in (
            {"sandbox": {"type": "workspaceWrite"}},
            {"thread": {"ephemeral": True, "turns": [{}]}},
        ):
            server = Mock(
                stdin=io.StringIO(),
                stdout=io.StringIO(
                    json.dumps(
                        {
                            "id": 1,
                            "result": {
                                "model": self.client["MODEL"],
                                "sandbox": {"type": "readOnly"},
                                "reasoningEffort": "xhigh",
                                **changes,
                            },
                        }
                    )
                ),
            )
            with self.assertRaises(RuntimeError):
                self.client["classify"](server, "synthetic task")
            self.assertNotIn("turn/start", server.stdin.getvalue())


if __name__ == "__main__":
    unittest.main()

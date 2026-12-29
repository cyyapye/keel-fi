"""Synthetic, native probes for changed-test admission and audit rotation."""
import json
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

control = runpy.run_path(str(Path(__file__).with_name("test-effectiveness.py")))
audit = runpy.run_path(str(Path(__file__).with_name("test-audit.py")))
prove = control["prove"]
code = control["code"]


class Controls(unittest.TestCase):
    def test_same_title_deletion_and_shared_edits(self):
        patch_bytes = (b"diff --git a/scripts/test_demo.py b/scripts/test_demo.py\n"
                       b"--- a/scripts/test_demo.py\n+++ b/scripts/test_demo.py\n"
                       b"@@ -4 +3,0 @@\n-        self.assertTrue(value)\n")
        path = "scripts/test_demo.py"
        source = """class Checks:
    def test_first(self):
        observed = 1
        self.assertEqual(observed, 1)

    def test_second(self):
        pass
"""
        first, second = "test_demo.Checks.test_first", "test_demo.Checks.test_second"
        def selected(edits):
            return control["python_cases"](path, source, edits, {first, second})
        edits = control["changed_lines"](patch_bytes)[path]
        prove(self, "An assertion disappears under the same test name",
              "Git hunk coordinates must match the executing Python method",
              selected(edits), set(), lambda observed: self.assertEqual(observed, {first}))
        self.assertEqual(selected([[1, 1]]), {first, second})
        self.assertEqual(selected([[7, 7]]), {second})
        with self.assertRaisesRegex(ValueError, "unedited retirement"):
            control["python_cases"](path, source, [[7, 7]], {first, second}, {first})

    def test_native_success_needs_a_real_rejection_and_the_correct_revision(self):
        args = (self, "A constant or unrelated check looks successful",
                "Native metadata must follow a synchronous assertion", 1, 2)
        with self.assertRaisesRegex(AssertionError, "surviving"):
            prove(*args, lambda value: None)
        with self.assertRaises(TimeoutError):
            prove(*args, lambda value: None if value == 1 else self.fail_timeout())
        with self.assertRaises(AssertionError):
            prove(*args, lambda value: self.assertEqual(value, 2))
        self.assertFalse(hasattr(self, "_keel_control"))
        env = {"GITHUB_ACTIONS":"true", "GITHUB_EVENT_NAME":"pull_request", "GITHUB_SHA":"a"*40}
        with self.assertRaises(ValueError):
            control["required_python"](env)
        env[control["KEY"]] = json.dumps(dict(sha="b"*40, cases=[code("new")], files={}))
        with self.assertRaises(ValueError):
            control["required_python"](env)
        env["GITHUB_SHA"] = "b"*40
        prove(self, "A shard loses a required Python identity", "Check the exact transported change plan",
              control["required_python"](env), set(), lambda value: self.assertEqual(value, {code("new")}))

    @staticmethod
    def fail_timeout():
        raise TimeoutError()

    def test_growth_retirement_and_tampered_ranges(self):
        old = "a.test.ts :: retired"
        new = "a.test.ts :: added"
        before = dict(vitest=[old], playwright=[], python=[])
        after = dict(before, vitest=[new])
        sha = "a" * 40
        plan = control["plan"]
        def verify(notes, changes=b"a.test.ts\0"):
            import tempfile
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp).resolve()
                (root / "a.test.ts").touch()
                doc = root / "docs/engineering/test-performance-coverage.md"
                doc.parent.mkdir(parents=True)
                doc.write_text(notes)
                output = [sha.encode(), json.dumps(before).encode(), json.dumps(after).encode(),
                          b"+++ b/a.test.ts\n@@ -1 +1 @@\n", changes]
                with (patch.dict(plan.__globals__, ROOT=root),
                      patch.dict(control["SELECTOR"], read_git=lambda *args, **kw: output.pop(0))):
                    return json.loads(plan("b"*40, sha)[0])
        valid = f"<!-- retain {code(old)} via {code(new)} -->"
        prove(self, "A rename hides the removal of a guarded case", "The verified inventory must bind the new owner",
              verify(valid)["cases"], [], lambda ids: self.assertEqual(ids, [code(new)]))
        self.assertEqual(verify(valid)["replacements"], [code(new)])
        for notes in ("", valid+"\n"+valid, valid.replace(code(new), code("unrelated"))):
            with self.assertRaisesRegex(ValueError, "retirement"):
                verify(notes)
        with self.assertRaisesRegex(ValueError, "incomplete"):
            verify(valid, b"")

    def test_cloud_handoff_and_single_pacific_date(self):
        from datetime import datetime
        review = runpy.run_path(str(Path(__file__).with_name("ci-review.py")))
        env = dict(GITHUB_REF="refs/heads/main", GITHUB_EVENT_NAME="schedule", GITHUB_RUN_ATTEMPT="1",
                   GITHUB_RUN_ID="3", GITHUB_REPOSITORY="cyyapye/keel-fi", FIRST_DATE="2026-03-07",
                   GITHUB_SHA="b"*40)
        def event(n, stamp):
            return dict(id=n, run_number=n, path=".github/workflows/ci-review.yml", created_at=stamp,
                        head_branch="main", head_sha="b"*40, event="schedule", run_attempt=1,
                        status="completed", conclusion="success", repository=dict(full_name="cyyapye/keel-fi"))
        # On time, a six-hour delivery delay across spring forward, then Monday.
        saturday = event(1, "2026-03-07T08:23:00Z")
        sunday = event(3, "2026-03-08T14:23:00Z")
        monday = event(4, "2026-03-09T15:23:00Z")
        job = dict(name="Collect CI review evidence", id=5, run_id=1, head_sha="b"*40, run_attempt=1,
                   conclusion="success", steps=[dict(name="Collect bounded timing evidence", conclusion="success")])
        messages = []
        calls = []
        history = [saturday]
        def read(path):
            calls.append(path)
            if "workflows/" in path:
                return dict(total_count=len(history), workflow_runs=history)
            if "/attempts/1/jobs" in path:
                return dict(total_count=1, jobs=[job])
            if "check-runs/5/annotations" in path:
                return messages
            self.fail(path)

        def run(current, started=None, **overrides):
            now = datetime.fromisoformat(started or current["created_at"]).astimezone(review["PACIFIC"])
            return review["produce"](read, now, dict(env, GITHUB_RUN_ID=str(current["id"])) | overrides, "c"*40)

        def collect(api, weekly, since):
            if since and not weekly:
                return [], {}
            rows = [dict(pr=n, route="scoped", run=n, attempt=1, elapsed=50, compute=65)
                    for n in range(1, 101 if weekly else 11)]
            return rows, dict(head="a"*40)
        with patch.dict(review["CI"], collect=collect):
            self.assertIsNone(run(saturday, FIRST_DATE="2026-03-08"))
            self.assertEqual(calls, [])
            for stamp, start in (("2026-03-07T08:22:59Z", "2026-03-07T08:23:01Z"),
                                 ("2026-03-07T08:23:00Z", "2026-03-07T08:53:00Z"),
                                 ("2026-03-07T16:49:00Z", "2026-03-07T16:50:00Z"),
                                 ("2026-03-07T16:49:00Z", "2026-03-07T16:48:00Z"),
                                 ("2026-03-07T16:23:00Z", "2026-03-08T08:23:00Z"),
                                 ("2026-11-01T08:23:00Z", "2026-11-01T09:23:00Z")):
                history[:] = [event(1, stamp)]
                with self.assertRaisesRegex(ValueError, "stale"):
                    run(history[0], started=start)
            history[:] = [saturday]
            data = run(saturday)
            self.assertEqual(len(data["prs"]), 10)
            def publish(sample):
                return [dict(message=m, title=review["TITLE"], annotation_level="notice")
                        for m in review["notices"](sample)]
            messages.extend(publish(data))
            history.append(sunday)
            calls.clear()
            idle = run(sunday)
            prove(self, "A delayed same-day schedule loses the prior sample before review",
                  "Drive the authenticated collector through the Pacific clock change",
                  [idle["date"], idle["sample_date"]], ["2026-03-08", None],
                  lambda actual: self.assertEqual(actual, ["2026-03-08", "2026-03-07"]))
            self.assertEqual(len(calls), 3)
            self.assertTrue(idle["unchanged"])
            self.assertEqual(idle["head"], "a"*40)
            self.assertEqual(idle["prs"], data["prs"])
            saturday_date = datetime.fromisoformat(data["date"]).date()
            delivery = review["delivery"]
            self.assertEqual(delivery(read, "schedule", saturday_date, None), saturday)
            for stamp, window in (
                ("2026-03-08T14:23:00Z", "2026-03-08T08:00:00Z..2026-03-09T06:59:59Z"),
                ("2026-11-01T15:23:00Z", "2026-11-01T07:00:00Z..2026-11-02T07:59:59Z"),
            ):
                day = datetime.fromisoformat(stamp).date()
                listing = dict(workflow_runs=[event(7, stamp)], total_count=1)
                def by_day(path):
                    self.assertIn("&created=" + window, path)
                    return listing
                self.assertEqual(delivery(by_day, "schedule", day, None)["id"], 7)
                listing["total_count"] = 11
                with self.assertRaisesRegex(ValueError, "incomplete review date"):
                    delivery(by_day, "schedule", day, None)
            with self.assertRaisesRegex(ValueError, "found 0"):
                delivery(read, "schedule", datetime.fromisoformat(monday["created_at"]).date(), None)
            history.append(dict(saturday, id=8))
            with self.assertRaisesRegex(ValueError, "found 2"):
                delivery(read, "schedule", saturday_date, None)
            history.pop()
            # Clock dispatches have a different trust root than setup probes.
            actor = dict(id=42)
            first = dict(saturday, event="workflow_dispatch", actor=actor)
            history[:] = [dict(first, id=9, actor=dict(id=13)), first]
            options = dict(GITHUB_EVENT_NAME="workflow_dispatch", KEEL_CLOCK_ACTOR_ID="42",
                           GITHUB_ACTOR_ID="42", SCHEDULED_DAY="2026-03-07")
            cloud = run(first, **options)
            messages[:] = publish(cloud)
            elapsed = 0
            delays = iter([12, 4, 3])
            def fetch(argv, *, stdin, timeout):
                nonlocal elapsed
                cost = next(delays)
                limit = float(argv[argv.index("--max-time") + 1])
                self.assertTrue(cost < limit <= 30 - elapsed)
                self.assertEqual(timeout, limit)
                elapsed += cost
                return json.dumps(read(argv[-1])).encode()

            with patch("subprocess.check_output", side_effect=fetch) as api:
                bounded = review["public_reader"](lambda: elapsed)
                chosen = delivery(bounded, "workflow_dispatch", saturday_date, None, "42")
                received = review["receipt"](bounded, chosen, saturday_date, "workflow_dispatch", "42")
                prove(self, "A slow first response loses a valid same-day sample",
                      "Spend twelve seconds on discovery and retain the remaining receipt budget",
                      [received["run"], elapsed, api.call_count], [None, 10, 1],
                      lambda actual: self.assertEqual(actual, [1, 19, 3]))
                elapsed = 30
                with self.assertRaises(TimeoutError):
                    bounded("expired")
                self.assertEqual(api.call_count, 3)
            prove(self, "A clock delivery uses an operator rehearsal or a different actor",
                  "Validate the collector and receiver against an actual synthetic receipt",
                  [chosen["id"], received["weekly"], len(received["prs"])], [9, True, 100],
                  lambda actual: self.assertEqual(actual, [1, False, 10]))
            for invalid in (dict(GITHUB_ACTOR_ID="13"), dict(SCHEDULED_DAY="2026-03-06"),
                            dict(GITHUB_EVENT_NAME="schedule"), dict(FIRST_DATE="")):
                with self.assertRaisesRegex(ValueError, "inactive"):
                    run(first, **(options | invalid))
            with self.assertRaisesRegex(ValueError, "wrong clock actor"):
                review["receipt"](read, history[0], saturday_date, "workflow_dispatch", "42")
            with self.assertRaisesRegex(ValueError, "missing review step"):
                review["receipt"](read, first, saturday_date, "workflow_dispatch")
            history[:] = [saturday, sunday]
            messages[:] = publish(data)
            self.assertFalse(review["pending"](idle, saturday_date, "a"*40))
            self.assertTrue(review["pending"](idle, saturday_date, "d"*40))
            with self.assertRaisesRegex(ValueError, "cursor"):
                review["pending"](idle, datetime.fromisoformat(idle["date"]).date(), "a"*40)
            messages.append(messages[0])
            with self.assertRaises(ValueError):
                run(sunday)
            messages.pop()
            job["conclusion"] = "failure"
            with self.assertRaisesRegex(ValueError, "evidence job"):
                run(sunday)
            history.append(monday)
            full = run(monday)
            prove(self, "Monday skips the deep review when main has not changed",
                  "Drive Pacific admission and report generation across a clock change",
                  [full["weekly"], len(full["prs"])], [False, 0],
                  lambda actual: self.assertEqual(actual, [True, 100]))
            # Model the actual runner cutoff with realistic identifier widths.
            sample = dict(full, prs=[[n, 51000000000+n, 1, "full", 0.0, 111.0, 1150.0]
                                    for n in range(1, 101)])
            self.assertGreater(len(json.dumps(sample, separators=(",", ":"))), 4096)
            wire = publish(sample)
            observed = [dict(a, message=a["message"][:4096]) for a in reversed(wire)]
            prove(self, "The hosted notice limit silently drops the last weekly PRs",
                  "Round-trip the real wire format with a simulated runner cutoff",
                  review["assemble"](observed)["prs"], sample["prs"][:60],
                  lambda actual: self.assertEqual(actual, sample["prs"]))
            for broken in (wire[:-1], [wire[0], *wire[:-1]],
                           [dict(wire[0], message=wire[0]["message"][:-4]), *wire[1:]],
                           [publish(dict(sample, head="f"*40))[0], *wire[1:]]):
                with self.assertRaises(ValueError):
                    review["assemble"](broken)
            messages[:] = publish(full)
            job.update(run_id=4, conclusion="success")
            history.append(event(6, "2026-03-10T15:23:00Z"))
            recovered = run(history[-1])
            self.assertTrue(review["pending"](recovered, saturday_date, "a"*40))
            self.assertEqual(recovered["prs"], full["prs"])
            self.assertFalse(recovered["weekly"])
            history.append(event(5, monday["created_at"]))
            with self.assertRaisesRegex(ValueError, "duplicate"):
                run(history[-1])
            for changes in (dict(GITHUB_RUN_ATTEMPT="2"), dict(FIRST_DATE=""),
                            dict(GITHUB_EVENT_NAME="pull_request"), dict(GITHUB_EVENT_NAME="workflow_dispatch")):
                with self.assertRaisesRegex(ValueError, "inactive"):
                    run(monday, **changes)

    def test_rotation_preserves_unseen_and_blocked_cases(self):
        data = {"vitest":["x.test.ts :: auth", "x.test.ts :: small"],
                "python":["test_demo.Example.test_one"], "playwright":["e2e/a.spec.ts :: chromium :: b"]}
        batch = audit["batch"]
        entries = batch(data, [], 1)["batch"]
        self.assertEqual(entries[0]["name"], data["vitest"][0])
        history = [dict(case=entries[0]["case"], revision="b"*40, decision="blocked",
                        fault="wrong role", evidence="missing platform")]
        next_up = batch(data, history, 1)
        prove(self, "A blocked observation is counted as a clean review",
              "Exercise selection across all three registered runners",
              next_up["latest"], {"keep":1,"unseen":3},
              lambda counts:self.assertEqual(counts, {"blocked":1,"unseen":3}))
        self.assertNotEqual(next_up["batch"], entries)
        with self.assertRaises(ValueError):
            batch(data, history, 13)
        with self.assertRaises(ValueError):
            batch(data, [dict(history[0], evidence="")])


if __name__ == "__main__":
    unittest.main()

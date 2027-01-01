"""Synthetic admission, complete evidence and changed-base regression proofs."""
from copy import deepcopy
from datetime import date, datetime, timezone
import io
import json
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

security = runpy.run_path(str(Path(__file__).with_name("security-review.py")))
prove = runpy.run_path(str(Path(__file__).with_name("test-effectiveness.py")))["prove"]
DAY = date(2027, 1, 12)
NOW = datetime(2027, 1, 12, 11, tzinfo=timezone.utc)
SHA, NEW, HEAD = "a" * 40, "b" * 40, "c" * 40


def fixture():
    repo = dict(full_name=security["REPO"], visibility="public", private=False, default_branch="main")
    actor = dict(id=73, login="cyyapye-keel-scheduler[bot]")
    run = dict(id=5, repository=repo, path=security["WORKFLOW"], head_branch="main", head_sha=SHA,
               event="workflow_dispatch", actor=actor, triggering_actor=actor, run_attempt=1,
               created_at="2027-01-12T02:17:20Z", updated_at="2027-01-12T02:20:00Z",
               status="completed", conclusion="success")
    gate = dict(name=security["DAY_STEP"], conclusion="success", started_at="2027-01-12T02:17:30Z",
                completed_at="2027-01-12T02:17:31Z")
    jobs = [dict(id=i, run_id=5, head_sha=SHA, run_attempt=1, status="completed", conclusion="success",
                 name=name, steps=[deepcopy(gate)]) for i, name in enumerate(security["JOBS"], 1)]
    analyses = [dict(id=index, commit_sha=SHA, analysis_key=security["WORKFLOW"] + ":code", ref="refs/heads/main",
                     created_at="2027-01-12T02:19:00Z", category="/language:" + lang,
                     error="", tool=dict(name="CodeQL")) for index, lang in enumerate(security["LANGUAGES"], 1)]
    return dict(repository=repo, current_sha=SHA, variables=dict(total_count=1, variables=[
        dict(name="KEEL_CLOCK_ACTOR_ID", value="73")]), runs=dict(total_count=1, workflow_runs=[run]),
        jobs={"5": dict(total_count=5, jobs=jobs)}, analyses=analyses, updater=dict(enabled=True, paused=False),
        dependabot_open=[], dependabot_auto_dismissed=[], codeql_open=[])


def archive(**changes):
    bodies = {j: "  SLOT: 2027-01-12\n" for j in security["JOBS"]}
    bodies[security["JOBS"][0]] += security["PNPM_CHECKSUM"] + "\npnpm.tgz: OK\n"
    for scope in ("production", "full"):
        bodies[security["JOBS"][0]] += "Audit scope " + scope + "\n" + json.dumps(
            dict(critical=0, high=0, moderate=0, low=0, info=0), indent=2) + "\n"
    bodies[security["JOBS"][-1]] += security["GRYPE_CHECKSUM"] + "\ngrype.tgz: OK\n"
    for target in security["TARGETS"]:
        bodies[security["JOBS"][-1]] += "Scanning " + target + "\nsha256:" + "d" * 64 + "\n" + json.dumps(
            dict(total=2 if target == "reader" else 0, high=0, critical=0, urgent=0), indent=2) + "\ntrue\n"
    bodies.update(changes)
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as handle:
        for index, (name, text) in enumerate(bodies.items()):
            handle.writestr(f"{index}_{name}.txt", text)
    return output.getvalue()


class SecurityReview(unittest.TestCase):
    def test_failed_audit_retains_diagnostics_without_admitting_the_revision(self):
        data = fixture()
        run = data["runs"]["workflow_runs"][0]
        run["conclusion"] = "failure"
        job = data["jobs"]["5"]["jobs"][0]
        job["conclusion"] = "failure"
        with self.assertRaises(ValueError):
            security["daily"](data, DAY, "73", NOW)

        class Clock(datetime):
            @classmethod
            def now(cls, tz):
                return NOW

        def invoke(raw):
            with tempfile.TemporaryDirectory() as tmp:
                directory = Path(tmp).resolve() / "evidence"
                argv = ["review", "--day", str(DAY), "--clock-actor", "73", "--private-output", str(directory)]
                requests = []

                def transport(command, limit, seconds):
                    requests.append(command[-1])
                    return raw

                with patch.dict(security["main"].__globals__, bounded=transport, datetime=Clock,
                                collect=lambda read, day: data), patch.object(sys, "argv", argv):
                    with self.assertRaises(SystemExit) as stopped:
                        security["main"]()
                self.assertTrue(stopped.exception.code)
                self.assertFalse((directory / "summary.json").exists())
                self.assertEqual(json.loads((directory / "snapshot.json").read_text()), data)
                error = (directory / "failure.json").read_text()
                self.assertNotIn("synthetic-untrusted-detail", error + str(stopped.exception))
                if requests:
                    self.assertEqual(requests, [security["ROOT"] + "/actions/runs/5/attempts/1/logs"])
                    self.assertEqual((directory / "logs.zip").read_bytes(), raw)
                return json.loads(error)

        report = invoke(archive())
        prove(self, "A failed scan loses its evidence or looks clean when counters are zero",
              "The CLI must deny coverage and retain a separate private failure record",
              (report["daily_status"], report["failed_jobs"], report["findings_clear"],
               report["current_revision_covered"], report["shipment"], report["requests"]),
              ("passed", [], True, True, "not_evaluated", 1),
              lambda value: self.assertEqual(value, ("failed", [job["name"]], False, False, "not_evaluated", 1)))
        body = security["logs"](archive())[job["name"]]
        production, full = body.split("Audit scope full")
        report = invoke(archive(**{job["name"]: production + "Audit scope full" + full.replace('"high": 0', '"high": 4')}))
        self.assertEqual(report["audits"]["full"]["high"], 4)
        self.assertEqual(report["audits"]["production"]["high"], 0)
        incomplete = invoke(b"invalid")
        self.assertEqual((incomplete["failed_jobs"], incomplete["stage"]), ([job["name"]], "findings"))
        run["conclusion"] = "success"
        self.assertEqual(invoke(b"")["requests"], 0)
        run["conclusion"] = "failure"
        job["steps"][0]["conclusion"] = "failure"
        self.assertEqual(invoke(b"")["requests"], 0)
        run["created_at"] = "synthetic-untrusted-detail"
        invalid = invoke(b"")
        self.assertEqual((invalid["daily_status"], invalid["requests"]), ("unverified", 0))

    def test_daily_snapshot_survives_later_main_without_claiming_release_coverage(self):
        data = fixture()
        data["current_sha"] = NEW
        result = security["daily"](data, DAY, "73", NOW)
        prove(self, "Later merges incorrectly invalidate a successful scheduled slot",
              "The reader distinguishes event admission from current revision coverage",
              (result["daily_status"], result["current_revision_covered"]), ("failed", False),
              lambda value: self.assertEqual(value, ("passed", False)))
        data["current_sha"] = SHA
        self.assertTrue(security["daily"](data, DAY, "73", NOW)["current_revision_covered"])

    def test_dispatch_actor_day_attempt_and_each_job_fail_closed(self):
        mutations = [lambda d: d["runs"]["workflow_runs"][0].update(event="schedule"),
                     lambda d: d["runs"]["workflow_runs"][0].update(run_attempt=2),
                     lambda d: d["runs"]["workflow_runs"][0].update(head_branch="other"),
                     lambda d: d["runs"]["workflow_runs"][0]["actor"].update(id=74),
                     lambda d: d["runs"]["workflow_runs"][0].update(created_at="2027-01-12T03:17:00Z"),
                     lambda d: d["variables"]["variables"][0].update(value="74"),
                     lambda d: d["jobs"]["5"]["jobs"][0]["steps"][0].update(conclusion="skipped"),
                     lambda d: d["jobs"]["5"]["jobs"][0]["steps"][0].update(completed_at="2027-01-13T00:00:00Z"),
                     lambda d: d["jobs"]["5"]["jobs"][0].update(head_sha=NEW),
                     lambda d: d["jobs"]["5"].update(total_count=6)]
        rejected = []
        for mutate in mutations:
            data = fixture()
            mutate(data)
            with self.assertRaises(ValueError):
                security["daily"](data, DAY, "73", NOW)
            rejected.append(True)
        prove(self, "Wrong actor or missing job evidence receives daily admission",
              "Synthetic GitHub responses exercise every external admission boundary",
              all(rejected), False, lambda value: self.assertEqual(value, True))

        # Before cutover even a configured actor cannot replace the schedule.
        historical = fixture()
        old_day = date(2026, 1, 12)
        historical["runs"]["workflow_runs"][0].update(
            created_at="2026-01-12T02:17:20Z", updated_at="2026-01-12T02:20:00Z")
        with self.assertRaisesRegex(ValueError, "unexpected dispatch"):
            security["daily"](historical, old_day, "73", NOW)
        historical["runs"]["workflow_runs"][0]["event"] = "schedule"
        for job in historical["jobs"]["5"]["jobs"]:
            job["steps"][0]["conclusion"] = "skipped"
        self.assertEqual(security["daily"](historical, old_day, "73", NOW)["dispatched"], False)

    def test_dispatch_window_tolerates_jitter_without_admitting_other_slots(self):
        accepted = []
        for clock in ("02:16:59", "02:17:00", "02:18:00", "02:26:59", "02:27:00"):
            data = fixture()
            data["runs"]["workflow_runs"][0].update(
                created_at=f"{DAY}T{clock}Z", updated_at=f"{DAY}T02:31:00Z")
            for job in data["jobs"]["5"]["jobs"]:
                job["steps"][0].update(started_at=f"{DAY}T02:27:01Z", completed_at=f"{DAY}T02:27:02Z")
            try:
                accepted.append(security["daily"](data, DAY, "73", NOW)["daily_status"] == "passed")
            except ValueError as exc:
                self.assertIn("security slot", str(exc))
                accepted.append(False)
        prove(self, "Legitimate scheduler jitter is rejected or an out-of-slot dispatch is admitted",
              "The receiver must accept the ten-minute UTC interval with both boundaries exercised",
              accepted, [False, True, False, False, False],
              lambda value: self.assertEqual(value, [False, True, True, True, False]))

    def test_only_fully_skipped_native_runs_are_ignored_and_duplicates_block(self):
        data = fixture()
        native = deepcopy(data["runs"]["workflow_runs"][0])
        native.update(id=6, event="schedule", conclusion="skipped")
        data["runs"]["workflow_runs"].append(native)
        data["runs"]["total_count"] = 2
        data["jobs"]["6"] = dict(total_count=3, jobs=[dict(run_id=6, head_sha=SHA, run_attempt=1,
            name=name, status="completed", conclusion="skipped", steps=[]) for name in security["SKIPPED_JOBS"]])
        result = security["daily"](data, DAY, "73", NOW)
        prove(self, "An intentionally skipped native slot hides the admitted bot run",
              "The reader verifies all skipped job evidence before excluding that run",
              result["run"], 6, lambda value: self.assertEqual(value, 5))
        data["jobs"]["6"]["jobs"][0]["conclusion"] = "success"
        with self.assertRaises(ValueError):
            security["daily"](data, DAY, "73", NOW)
        data = fixture()
        data["runs"]["workflow_runs"].append(deepcopy(data["runs"]["workflow_runs"][0]))
        data["runs"]["total_count"] = 2
        with self.assertRaisesRegex(ValueError, "duplicate"):
            security["daily"](data, DAY, "73", NOW)

    def test_scopes_analyses_and_private_image_gaps_are_independent(self):
        data = fixture()
        daily = security["daily"](data, DAY, "73", NOW)
        result = security["findings"](data, archive(), daily)
        prove(self, "Zero urgent findings falsely claims private image reproduction",
              "Actual aggregate log parsing must retain lower severity reproduction gaps",
              (result["findings_clear"], result["image_reproduction_required"], result["shipment"]),
              (True, False, "approved"), lambda value: self.assertEqual(value, (True, True, "not_evaluated")))
        for key in ("codeql_open", "dependabot_open", "dependabot_auto_dismissed"):
            changed = deepcopy(data)
            changed[key] = [{"number": 1, "state": "open", "rule": {"security_severity_level": "high"}}]
            self.assertFalse(security["findings"](changed, archive(), daily)["findings_clear"])
        for mutate in (lambda d: d["analyses"].pop(),
                       lambda d: d["analyses"][0].update(commit_sha=NEW),
                       lambda d: d["updater"].update(paused=True)):
            changed = deepcopy(data)
            mutate(changed)
            with self.assertRaises(ValueError):
                security["findings"](changed, archive(), daily)
        with self.assertRaises(ValueError):
            security["findings"](data, archive(**{security["JOBS"][0]: "unavailable"}), daily)

    def test_release_requires_separate_candidate_and_merged_evidence_on_unchanged_base(self):
        candidate = dict(purpose="candidate", sha=HEAD, base=SHA, candidate=HEAD, attempt=1, run=7,
                         complete=True, findings_clear=True, private_images_verified=True)
        merged = dict(candidate, purpose="merged", sha=NEW, run=8)
        args = dict(head=HEAD, base=SHA, current_base=SHA, merge_sha=NEW, merge_parent=SHA)
        actual = security["release_binding"](candidate, merged, **args)
        prove(self, "A daily snapshot substitutes for exact release evidence",
              "Candidate base and merged SHA are distinct immutable release bindings",
              actual, dict(actual, merge=HEAD),
              lambda value: self.assertEqual(value, dict(head=HEAD, base=SHA, merge=NEW, binding="passed")))
        for key in ("current_base", "merge_parent"):
            with self.assertRaisesRegex(ValueError, "base moved"):
                security["release_binding"](candidate, merged, **(args | {key: HEAD}))
        for change in (dict(purpose="daily"), dict(run=7), dict(sha=HEAD), dict(attempt=2),
                       dict(attempt=True), dict(run=False), dict(private_images_verified=False),
                       dict(complete=False), dict(findings_clear=False)):
            with self.assertRaises(ValueError):
                security["release_binding"](candidate, merged | change, **args)

    def test_discovery_and_logs_are_bounded_without_pagination(self):
        rejected = []
        for ids in (["unexpected/path"], [5, 5]):
            responses = iter([{}, {}, {"object": {"sha": SHA}},
                              {"total_count": len(ids), "workflow_runs": [{"id": value} for value in ids]}])
            with self.assertRaisesRegex(ValueError, "run ID"):
                security["collect"](lambda endpoint: next(responses), DAY)
        for listing in (dict(total_count=101, jobs=[]), dict(total_count=100, jobs=[{}] * 100)):
            with self.assertRaisesRegex(ValueError, "incomplete"):
                security["page"](listing, "jobs")
            rejected.append(True)
        data = fixture()
        run = data["runs"]["workflow_runs"][0]
        data["analyses"] += [dict(data["analyses"][0], id=index, created_at="2027-01-11T02:19:00Z") for index in range(4, 101)]
        report = security["daily"](data, DAY, "73", NOW)
        self.assertEqual(security["findings"](data, archive(), report)["findings_clear"], True)
        for timestamp in (run["created_at"], "2027-01-12T02:19:00Z", "2027-01-13T02:19:00Z"):
            changed = deepcopy(data)
            changed["analyses"][-1] = dict(changed["analyses"][-1], created_at=timestamp)
            with self.assertRaises(ValueError):
                security["findings"](changed, archive(), report)
        # Full-page boundaries must be strictly earlier, even when still sorted.
        for timestamp in (run["created_at"], "2027-01-12T02:19:00Z"):
            rows = [dict(data["analyses"][0], id=index, created_at=timestamp) for index in range(1, 101)]
            with self.assertRaisesRegex(ValueError, "incomplete analysis"):
                security["analysis_window"](rows, run["created_at"])
        with self.assertRaisesRegex(ValueError, "duplicate"):
            security["analysis_window"]([data["analyses"][0]] * 2, run["created_at"])
        reader = security["GitHub"]()
        reader.remaining = 0
        with self.assertRaisesRegex(ValueError, "budget"):
            reader(security["ROOT"])
        prove(self, "Truncated inventory is accepted as complete discovery",
              "Bounded source admission prevents incomplete absence claims",
              rejected, [False, False], lambda value: self.assertEqual(value, [True, True]))
        with self.assertRaisesRegex(ValueError, "missing job"):
            security["logs"](archive(**{security["JOBS"][0]: ""}).replace(b"Audit production", b"Other production"))

    def test_api_stream_terminates_on_size_deadline_and_nonzero_exit(self):
        for command, limit, deadline, reason in (
            ([sys.executable, "-c", "import os; os.write(1,b'x'*8192)"], 1024, 2, "oversize"),
            ([sys.executable, "-c", "import time; time.sleep(10)"], 1024, 0.05, "deadline"),
            ([sys.executable, "-c", "raise SystemExit(3)"], 1024, 2, "unavailable"),
        ):
            with self.assertRaisesRegex(ValueError, reason):
                security["bounded"](command, limit, deadline)
        actual = security["bounded"]([sys.executable, "-c", "print('{}')"], 1024, 2)
        prove(self, "An oversized API stream is only checked after unbounded buffering",
              "Real child streams exercise transport limits independently of JSON validation",
              actual, b"", lambda value: self.assertEqual(value, b"{}\n"))


if __name__ == "__main__":
    unittest.main()

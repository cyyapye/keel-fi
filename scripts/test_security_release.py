"""Exercise the disabled release adapter with authenticated-read fixtures and real private files."""
from copy import deepcopy
from datetime import datetime, timezone
import json
from pathlib import Path
import runpy
import shutil
import tempfile
import unittest

release = runpy.run_path(str(Path(__file__).with_name("security-release.py")))
review_cases = runpy.run_path(str(Path(__file__).with_name("test_security_review.py")))
image_cases = runpy.run_path(str(Path(__file__).with_name("test_security_images.py")))
prove = image_cases["prove"]
images = release["IMAGES"]
BASE, HEAD, MERGE = "a" * 40, "b" * 40, "c" * 40
NOW = datetime(2027, 1, 12, 3, tzinfo=timezone.utc)


def context(purpose, run):
    return dict(run=run, attempt=1, purpose=purpose, sha=HEAD if purpose == "candidate" else MERGE,
                base=BASE, candidate=HEAD, workflow=release["WORKFLOW"], workflow_sha=BASE,
                ref="refs/pull/17/head" if purpose == "candidate" else "refs/heads/main", job="containers")


def capture(parent, ctx, *, number=None, matches=False, unknown_fix=False):
    path = parent / ("scan-" + f'{number or ctx["run"]:032x}')
    path.mkdir(mode=0o700)
    report = image_cases["report"]()
    if unknown_fix:
        report["matches"][0]["vulnerability"].update(severity="High", fix={"state": "", "versions": []})
    elif not matches:
        report["matches"] = []
    sbom = image_cases["sbom"]()
    receipt = dict(schema=1, capture_id=path.name, complete=True, failures=[], source_sha=ctx["sha"], platform="linux/amd64",
                   build_date="2027-01-12", grype_version="0.124.0", grype_archive_sha256=images["GRYPE_ARCHIVE_SHA"],
                   database_sha256="d" * 64, driver_sha256="e" * 64, database_status=image_cases["db_status"](), images={})
    for target in images["TARGETS"]:
        raw, bom = path / (target + ".json"), path / (target + "-sbom.json")
        raw.write_text(json.dumps(report))
        bom.write_text(json.dumps(sbom))
        receipt["images"][target] = dict(image="sha256:" + "a" * 64, counts=images["counts"](report),
            report_sha256=images["digest"](raw), sbom_sha256=images["digest"](bom),
            packages_sha256=images["canonical_hash"](images["inventory"](sbom)),
            findings_sha256=images["canonical_hash"](images["finding_inventory"](report)))
    result = path / "receipt.json"
    result.write_text(json.dumps(receipt))
    release["seal_private"](result, ctx)
    return result


def commitment(path, ctx, job_id, runner_id):
    return dict(run=ctx["run"], attempt=1, job_id=job_id, runner_id=runner_id, job=ctx["job"],
                sha=ctx["sha"], capture_id=path.parent.name, receipt_sha256=images["digest"](path))


def reader(contexts, *, changed_main=False, alert=False):
    calls = []
    def read(endpoint, binary=False):
        calls.append(endpoint)
        if endpoint.endswith("/git/ref/heads/main"):
            return dict(object=dict(sha=HEAD if changed_main and len(calls) > 1 else MERGE))
        if "/commits/" in endpoint:
            return dict(sha=endpoint.rsplit("/", 1)[1], parents=[dict(sha=BASE)], commit=dict(tree=dict(sha="f" * 40)))
        if "/contents/" in endpoint:
            return dict(type="file", sha="f" * 40)
        if "/actions/runs/" in endpoint:
            run_id = int(endpoint.split("/actions/runs/")[1].split("/")[0])
            ctx = contexts[run_id]
            data = review_cases["fixture"]()
            if endpoint.endswith("/logs"):
                # Zero-match images in these retained captures. The separate
                # reproduction case owns lower-severity evidence and drift.
                raw = review_cases["archive"]()
                import io, zipfile
                output = io.BytesIO()
                with zipfile.ZipFile(io.BytesIO(raw)) as source, zipfile.ZipFile(output, "w") as dest:
                    for name in source.namelist():
                        dest.writestr(name, source.read(name).replace(b'"total": 2', b'"total": 0'))
                return output.getvalue()
            if "/jobs?" in endpoint:
                jobs = data["jobs"]["5"]
                for job in jobs["jobs"]:
                    job.update(run_id=run_id, head_sha=ctx["sha"], runner_id=job["id"])
                    job["steps"][0]["name"] = release["GATE"]
                return jobs
            run = data["runs"]["workflow_runs"][0]
            run.update(id=run_id, head_sha=ctx["sha"], path=release["WORKFLOW"],
                       event="pull_request" if ctx["purpose"] == "candidate" else "push")
            return run
        if "/code-scanning/analyses?" in endpoint:
            return [dict(id=ctx["run"] * 10 + index, commit_sha=ctx["sha"], analysis_key=release["WORKFLOW"] + ":code",
                ref="refs/pull/17/merge" if ctx["purpose"] == "candidate" else "refs/heads/main",
                created_at="2027-01-12T02:19:00Z", category="/language:" + language,
                error="", tool=dict(name="CodeQL")) for ctx in contexts.values() for index, language in enumerate(release["REVIEW"]["LANGUAGES"], 1)]
        if "/code-scanning/alerts?" in endpoint and alert and f"ref={alert}&" in endpoint:
            return [dict(state="open", rule=dict(security_severity_level="high"))]
        if endpoint.endswith("automated-security-fixes"):
            return dict(enabled=True, paused=False)
        if "/alerts?" in endpoint:
            return []
        raise AssertionError("Unexpected synthetic GitHub read")
    return read, calls


class SecurityRelease(unittest.TestCase):
    def test_unactivated_consumer_performs_no_reads_and_complete_chain_binds_exact_trees(self):
        left, right = context("candidate", 7), context("merged", 8)
        read, calls = reader({7: left, 8: right})
        with self.assertRaisesRegex(ValueError, "not activated"):
            release["consume"](read, lambda _: None, left, right, NOW)
        self.assertEqual(calls, [])
        with tempfile.TemporaryDirectory() as temporary:
            parent = Path(temporary).resolve()
            files = {7: capture(parent, left), 8: capture(parent, right)}
            bundles = {run: dict(capture_path=path, attestations=[commitment(path, ctx, 5, 5)])
                       for (run, path), ctx in zip(files.items(), (left, right))}
            result = release["consume"](read, bundles.__getitem__, left, right, NOW, activated=True)
            prove(self, "Release admission reuses a candidate result for a different merged tree",
                  "The producer private readback and authenticated reviewer compose before the consumer returns",
                  result, dict(result, merge=HEAD), lambda value: self.assertEqual(value,
                      dict(head=HEAD, base=BASE, merge=MERGE, binding="passed")))
            self.assertLessEqual(len(calls), 40)
            for kwargs in (dict(changed_main=True), dict(alert="refs/pull/17/merge"), dict(alert="refs/heads/main")):
                changed, _ = reader({7: left, 8: right}, **kwargs)
                with self.assertRaises(ValueError):
                    release["consume"](changed, bundles.__getitem__, left, right, NOW, activated=True)
            with self.assertRaisesRegex(ValueError, "stale"):
                release["consume"](read, bundles.__getitem__, left, right, NOW.replace(hour=7), activated=True)

    def test_producer_binds_actual_pull_request_head_and_single_main_push(self):
        env = dict(GITHUB_ACTIONS="true", GITHUB_REPOSITORY="cyyapye/keel-fi", GITHUB_RUN_ATTEMPT="1",
                   GITHUB_RUN_ID="7", GITHUB_SHA="f" * 40, GITHUB_EVENT_NAME="pull_request",
                   GITHUB_WORKFLOW_REF="cyyapye/keel-fi/" + release["WORKFLOW"] + "@refs/heads/main",
                   GITHUB_WORKFLOW_SHA=BASE, GITHUB_REF="refs/pull/17/merge", GITHUB_JOB="containers")
        repo = dict(full_name="cyyapye/keel-fi")
        event = dict(number=17, pull_request=dict(head=dict(sha=HEAD, repo=repo), base=dict(sha=BASE, ref="main", repo=repo)))
        actual = release["producer"](env, event, HEAD, BASE, HEAD, "candidate")
        prove(self, "The GitHub synthetic merge ref is mistaken for the candidate head",
              "Producer binds event base and head while preserving native workflow provenance",
              actual, dict(actual, sha="f" * 40), lambda value: self.assertEqual(value, context("candidate", 7)))
        changed = deepcopy(event)
        changed["pull_request"]["head"]["repo"] = dict(full_name="synthetic/fork")
        with self.assertRaises(ValueError):
            release["producer"](env, changed, HEAD, BASE, HEAD, "candidate")
        other_base = deepcopy(event)
        other_base["pull_request"]["base"]["ref"] = "other"
        with self.assertRaises(ValueError):
            release["producer"](env, other_base, HEAD, BASE, HEAD, "candidate")
        env.update(GITHUB_RUN_ID="8", GITHUB_SHA=MERGE, GITHUB_EVENT_NAME="push", GITHUB_REF="refs/heads/main")
        self.assertEqual(release["producer"](env, dict(before=BASE, after=MERGE), MERGE, BASE, HEAD, "merged"),
                         context("merged", 8))

    def test_private_reproduction_requires_separate_unchanged_capture_and_readback(self):
        ctx = context("candidate", 7)
        with tempfile.TemporaryDirectory() as temporary:
            parent = Path(temporary).resolve()
            original = capture(parent, ctx, matches=True)
            with self.assertRaises((OSError, ValueError)):
                release["private_result"](original, ctx)
            copied = parent / ("scan-" + "f" * 32)
            shutil.copytree(original.parent, copied)
            with self.assertRaisesRegex(ValueError, "copied capture"):
                release["seal_reproduction"](original, copied / "receipt.json")
            reproduced = capture(parent, ctx | {"job": "reproduction"}, number=9, matches=True)
            producer = original.parent / "producer.json"
            saved = producer.read_bytes()
            producer.write_bytes(saved.ljust(4097))
            with self.assertRaisesRegex(ValueError, "input size"):
                release["seal_reproduction"](original, reproduced)
            producer.write_bytes(saved)
            with self.assertRaisesRegex(ValueError, "pair"):
                release["seal_reproduction"](original, original)
            drift = release["seal_reproduction"](original, reproduced)
            def job(name, runner):
                return dict(id=runner, name=name, runner_id=runner, run_id=7, head_sha=HEAD, run_attempt=1,
                            status="completed", conclusion="success", labels=["ubuntu-24.04"], runner_group_name="GitHub Actions",
                            steps=[dict(name=release["GATE"], conclusion="success")])
            jobs = dict(scan_job=job("Scan development and PDF images", 1),
                        reproduction_job=job("Reproduce private image findings", 2))
            attestations = [commitment(original, ctx, 1, 1), commitment(reproduced, ctx | {"job": "reproduction"}, 2, 2)]
            uncertain = capture(original.parent.parent, ctx, number=101, unknown_fix=True)
            with self.assertRaisesRegex(ValueError, "unknown fix"):
                release["private_result"](uncertain, ctx, attestations=[commitment(uncertain, ctx, 1, 1)], **jobs)
            with self.assertRaisesRegex(ValueError, "authenticated private"):
                release["private_result"](original, ctx, **jobs)
            failed = deepcopy(jobs)
            failed["reproduction_job"]["steps"][0]["conclusion"] = "skipped"
            with self.assertRaisesRegex(ValueError, "admission"):
                release["private_result"](original, ctx, attestations=attestations, **failed)
            bad = deepcopy(attestations)
            bad[1]["receipt_sha256"] = bad[0]["receipt_sha256"]
            with self.assertRaisesRegex(ValueError, "authenticated private"):
                release["private_result"](original, ctx, attestations=bad, **jobs)
            result = release["private_result"](original, ctx, attestations=attestations, **jobs)
            prove(self, "A scan with findings claims reproduction by rereading itself",
                  "Separate retained capture and independent drift recomputation own reproduction proof",
                  (result["complete"], any(any(v.values()) for v in drift.values())), (True, True),
                  lambda value: self.assertEqual(value, (True, False)))
            # Local relabeling/resealing cannot mint the transport's commitment.
            copied_receipt = copied / "receipt.json"
            replacement = json.loads(copied_receipt.read_bytes())
            replacement["capture_id"] = copied.name
            copied_receipt.write_text(json.dumps(replacement))
            (copied / "producer.json").unlink()
            release["seal_private"](copied_receipt, ctx | {"job": "reproduction"})
            for name in ("drift.json", "reproduction-source.json"):
                (original.parent / name).unlink()
            release["seal_reproduction"](original, copied_receipt)
            with self.assertRaisesRegex(ValueError, "authenticated private"):
                release["private_result"](original, ctx, attestations=attestations, **jobs)
            for name in ("drift.json", "reproduction-source.json"):
                (original.parent / name).unlink()
            release["seal_reproduction"](original, reproduced)
            saved = reproduced.read_bytes()
            reproduced.write_bytes(saved.ljust(65537))
            with self.assertRaisesRegex(ValueError, "input size"):
                release["private_result"](original, ctx, attestations=attestations, **jobs)
            with self.assertRaisesRegex(ValueError, "input size"):
                release["sealed_capture"](reproduced, ctx | {"job": "reproduction"})
            reproduced.write_bytes(saved)
            (reproduced.parent / "reader.json").write_text("{}")
            with self.assertRaises(ValueError):
                release["private_result"](original, ctx, attestations=attestations, **jobs)


if __name__ == "__main__":
    unittest.main()

"""Read-only daily security admission and exact-revision release evidence.

Snapshots are private diagnostic inputs, never executable instructions. A local
receipt does not authorize a push, merge, deployment or a missing scheduled run.
"""
import argparse
from datetime import date, datetime, timezone
import io
import json
import os
from pathlib import Path
import re
import selectors
import signal
import subprocess
import sys
import time
import zipfile

REPO = "cyyapye/keel-fi"
ROOT = "repos/" + REPO
WORKFLOW = ".github/workflows/security.yml"
SHA = re.compile(r"[a-f0-9]{40}")
JOBS = ("Audit production and full lockfile", "CodeQL (actions)",
        "CodeQL (javascript-typescript)", "CodeQL (python)", "Scan development and PDF images")
TARGETS = ("reader", "probe", "scanner", "development")
LANGUAGES = ("actions", "javascript-typescript", "python")
DAY_STEP = "Require today's UTC dispatch"
SKIPPED_JOBS = {JOBS[0], JOBS[-1], "CodeQL (${{ matrix.language }})"}
PNPM_CHECKSUM = "2b567aa66026238078ac2e0a33bec3febd60e962987aac697456f3180819b287"
GRYPE_CHECKSUM = "eac3d7bfde660dcf286c32da3e470e1dd957fe5fe31bf4b32967587b35fb28fe"


class EvidenceError(ValueError):
    """Only fixed, locally defined reasons can be reported outside the snapshot."""


def require(ok, reason):
    if not ok:
        raise EvidenceError(reason)


def stamp(value):
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    require(parsed.tzinfo is not None, "missing UTC timestamp")
    return parsed.astimezone(timezone.utc)


def page(value, key):
    rows = value[key]
    require(isinstance(rows, list) and type(value["total_count"]) is int
            and value["total_count"] == len(rows) < 100, "incomplete discovery")
    return rows


def array(value):
    require(isinstance(value, list) and len(value) < 100, "incomplete discovery")
    return value


def analysis_window(value, started):
    """The API orders analyses newest-first; prove the entire run window fits."""
    require(isinstance(value, list) and len(value) <= 100, "invalid analysis page")
    require(all(type(row["id"]) is int and row["id"] > 0 for row in value)
            and len({row["id"] for row in value}) == len(value), "duplicate or invalid analysis")
    times = [stamp(row["created_at"]) for row in value]
    require(all(left >= right for left, right in zip(times, times[1:])), "unordered analysis page")
    require(len(value) < 100 or times[-1] < stamp(started), "incomplete analysis window")
    return value


def clock_actor(variables):
    rows = page(variables, "variables")
    require(len({r["name"] for r in rows}) == len(rows), "duplicate variable")
    actor = next((r["value"] for r in rows if r["name"] == "KEEL_CLOCK_ACTOR_ID"), "")
    require(actor == "" or re.fullmatch(r"[1-9][0-9]{0,18}", actor), "invalid clock actor")
    return actor


def valid_jobs(run, listing, day, dispatched):
    jobs = page(listing, "jobs")
    require(len(jobs) == len(JOBS) and {j["name"] for j in jobs} == set(JOBS), "missing security jobs")
    for job in jobs:
        require(job["run_id"] == run["id"] and job["head_sha"] == run["head_sha"]
                and type(job["run_attempt"]) is int and job["run_attempt"] == 1 and job["status"] == "completed"
                and job["conclusion"] in ("success", "failure"), "incomplete or substituted job")
        gates = [s for s in job["steps"] if s["name"] == DAY_STEP]
        require(len(gates) == 1, "missing day gate")
        gate, = gates
        require(gate["conclusion"] == ("success" if dispatched else "skipped"), "failed UTC day gate")
        if dispatched:
            started, ended = stamp(gate["started_at"]), stamp(gate["completed_at"])
            require(started.date() == ended.date() == day and
                    stamp(run["created_at"]) <= started <= ended <= stamp(run["updated_at"]), "invalid UTC job interval")
    return jobs


def daily(snapshot, day, expected_actor, now, *, diagnose=False):
    """Later main changes affect coverage, not the completed slot's health."""
    require(day <= now.date() and SHA.fullmatch(snapshot["current_sha"]), "invalid review date or main")
    repo = snapshot["repository"]
    require(repo["full_name"] == REPO and repo["visibility"] == "public"
            and repo["default_branch"] == "main", "wrong repository")
    actor = clock_actor(snapshot["variables"])
    require(actor == expected_actor, "unexpected clock configuration")
    dispatched = bool(actor) and day >= date(2026, 12, 28)
    runs = page(snapshot["runs"], "workflow_runs")
    require(all(stamp(r["created_at"]).date() == day for r in runs), "wrong run-list date")
    admitted = []
    for run in runs:
        require(run["repository"]["full_name"] == REPO and run["repository"]["private"] is False
                and run["path"] == WORKFLOW and run["head_branch"] == "main"
                and type(run["run_attempt"]) is int and run["run_attempt"] == 1
                and type(run["id"]) is int and run["id"] > 0 and SHA.fullmatch(run["head_sha"]), "wrong security run")
        if dispatched and run["event"] == "schedule":
            jobs = page(snapshot["jobs"][str(run["id"])], "jobs")
            require(run["status"] == "completed" and run["conclusion"] == "skipped"
                    and len(jobs) == 3 and {j["name"] for j in jobs} == SKIPPED_JOBS
                    and all(j["run_id"] == run["id"] and j["head_sha"] == run["head_sha"]
                            and j["run_attempt"] == 1 and j["status"] == "completed" and j["conclusion"] == "skipped"
                            and j["steps"] == [] for j in jobs), "native run not fully skipped")
            continue
        require(run["event"] == ("workflow_dispatch" if dispatched else "schedule"), "unexpected dispatch")
        if dispatched:
            require(str(run["actor"]["id"]) == actor == str(run["triggering_actor"]["id"])
                    and run["actor"]["login"] == run["triggering_actor"]["login"]
                    == "cyyapye-keel-scheduler[bot]", "wrong clock actor")
            created = stamp(run["created_at"])
            due = datetime(day.year, day.month, day.day, 2, 17, tzinfo=timezone.utc)
            require(0 <= (created - due).total_seconds() < 600, "early or late security slot")
        admitted.append(run)
    require(len(admitted) == 1, "missing or duplicate daily slot")
    run, = admitted
    require(run["status"] == "completed" and run["conclusion"] in ("success", "failure")
            and stamp(run["created_at"]) <= stamp(run["updated_at"]) <= now, "incomplete or future daily run")
    jobs = valid_jobs(run, snapshot["jobs"][str(run["id"])], day, dispatched)
    failed = [job["name"] for job in jobs if job["conclusion"] == "failure"]
    require(bool(failed) == (run["conclusion"] == "failure"), "run and job conclusions disagree")
    require(not failed or diagnose, "daily security scan failed")
    return {"daily_status": "failed" if failed else "passed", "failed_jobs": failed,
            "run": run["id"], "date": str(day), "dispatched": dispatched,
            "scanned_sha": run["head_sha"], "current_sha": snapshot["current_sha"],
            "current_revision_covered": not failed and run["head_sha"] == snapshot["current_sha"]}


def logs(raw):
    require(len(raw) <= 16 * 1024 * 1024, "oversize log archive")
    result = {}
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        entries = archive.infolist()
        require(len(entries) <= 150 and sum(e.file_size for e in entries) <= 64 * 1024 * 1024,
                "oversize expanded logs")
        for entry in entries:
            match = re.fullmatch(r"[0-9]+_(.+)\.txt", entry.filename)
            if not match or match[1] not in JOBS:
                continue
            require(match[1] not in result, "duplicate job log")
            lines = archive.read(entry).decode("utf-8").splitlines()
            result[match[1]] = "\n".join(re.sub(r"^\d{4}-\d\d-\d\dT\S+ ", "", s) for s in lines)
    require(result.keys() == set(JOBS), "missing job logs")
    return result


def counters(text, label, keys):
    match = re.findall(r"^" + re.escape(label) + r"\n(\{\n[^{}]*\n\})", text, re.MULTILINE)
    require(len(match) == 1, "missing or duplicate scan result")
    result = json.loads(match[0])
    require(result.keys() == set(keys) and all(type(v) is int and v >= 0 for v in result.values()),
            "invalid scan counters")
    return result


def findings(snapshot, output, report):
    """Do not equate CodeQL upload success with absence of open findings."""
    run = report["run"]
    body = logs(output)
    if report.get("purpose", "daily") == "daily" and report.get("dispatched") is True:
        require(all(re.findall(r"^  SLOT: (\d{4}-\d\d-\d\d)$", body[j], re.MULTILINE)
                    == [report["date"]] for j in JOBS), "wrong logged dispatch day")
    audits = body[JOBS[0]]
    require("pnpm.tgz: OK" in audits and PNPM_CHECKSUM in audits, "unverified pnpm")
    scopes = {scope: counters(audits, "Audit scope " + scope,
                              ("critical", "high", "moderate", "low", "info"))
              for scope in ("production", "full")}
    images = body[JOBS[-1]]
    require("grype.tgz: OK" in images and GRYPE_CHECKSUM in images, "unverified scanner")
    counts = {}
    for target in TARGETS:
        start = re.findall(r"^Scanning " + target + r"\n(.*?)(?=^Scanning |\Z)", images,
                           re.MULTILINE | re.DOTALL)
        require(len(start) == 1, "missing or duplicate image")
        block = re.findall(r"^\{\n[^{}]*\n\}", start[0], re.MULTILINE)
        require(len(block) == 1, "missing image result")
        counts[target] = counters("result\n" + block[0], "result", ("total", "high", "critical", "urgent"))
        require(counts[target]["high"] + counts[target]["critical"] <= counts[target]["total"]
                and counts[target]["urgent"] <= counts[target]["high"] + counts[target]["critical"],
                "inconsistent image counters")
    selected_run, = [r for r in snapshot["runs"]["workflow_runs"] if r["id"] == run]
    analyses = analysis_window(snapshot["analyses"], selected_run["created_at"])
    relevant = [a for a in analyses if a["commit_sha"] == report["scanned_sha"]
                and a["analysis_key"] == report.get("workflow", WORKFLOW) + ":code"
                and a["ref"] == report.get("analysis_ref", "refs/heads/main")
                and stamp(selected_run["created_at"]) <= stamp(a["created_at"]) <= stamp(selected_run["updated_at"])]
    require(len(relevant) == 3 and {a["category"] for a in relevant} == {"/language:" + l for l in LANGUAGES}
            and all(a["error"] == "" and a["tool"]["name"] == "CodeQL"
                    and a["analysis_key"] == report.get("workflow", WORKFLOW) + ":code" for a in relevant), "incomplete CodeQL evidence")
    require(snapshot["updater"] == {"enabled": True, "paused": False}, "updater disabled or paused")
    opened = array(snapshot["dependabot_open"])
    dismissed = array(snapshot["dependabot_auto_dismissed"])
    code = array(snapshot["codeql_open"])
    require(all(a["state"] == "open" and a["rule"]["security_severity_level"]
                in (None, "low", "medium", "high", "critical") for a in code), "invalid CodeQL alerts")
    return dict(report, audits=scopes, images=counts, codeql_open=len(code),
                codeql_critical=sum(a["rule"]["security_severity_level"] == "critical" for a in code),
                codeql_high=sum(a["rule"]["security_severity_level"] == "high" for a in code),
                dependabot_open=len(opened), dependabot_auto_dismissed=len(dismissed),
                findings_clear=not (report.get("daily_status") == "failed" or opened or dismissed or code
                                    or any(sum(v.values()) for v in scopes.values())
                                    or any(v["urgent"] for v in counts.values())),
                image_reproduction_required=any(v["total"] for v in counts.values()),
                shipment="not_evaluated")


def release_binding(candidate, merged, *, head, base, current_base, merge_sha, merge_parent):
    """A reviewed caller supplies authenticated scan evidence and GitHub PR/commit SHAs.

    These bindings are an additional gate, never a replacement for protected
    checks, unresolved-review checks, exact-head merge or private image proof.
    """
    require(all(isinstance(s, str) and SHA.fullmatch(s) for s in
                (head, base, current_base, merge_sha, merge_parent)), "invalid release revision")
    require(base == current_base == merge_parent, "verified base moved")
    for receipt, purpose, sha in ((candidate, "candidate", head), (merged, "merged", merge_sha)):
        require(receipt["purpose"] == purpose and receipt["sha"] == sha and receipt["base"] == base
                and receipt["candidate"] == head and type(receipt["attempt"]) is int and receipt["attempt"] == 1
                and type(receipt["run"]) is int and receipt["run"] > 0
                and receipt["complete"] is True and receipt["findings_clear"] is True
                and receipt["private_images_verified"] is True, "incomplete or mismatched release evidence")
    require(candidate["run"] != merged["run"], "reused candidate scan")
    return {"head": head, "base": base, "merge": merge_sha, "binding": "passed"}


def bounded(command, limit, seconds):
    """Never buffer an unbounded API response, including a compromised redirect."""
    deadline = time.monotonic() + seconds
    child = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, start_new_session=True)
    data = bytearray()
    try:
        with selectors.DefaultSelector() as ready:
            ready.register(child.stdout, selectors.EVENT_READ)
            while True:
                left = deadline - time.monotonic()
                require(left > 0, "API deadline exhausted")
                require(ready.select(left), "API deadline exhausted")
                block = os.read(child.stdout.fileno(), min(65536, limit - len(data) + 1))
                if not block:
                    break
                data.extend(block)
                require(len(data) <= limit, "oversize API response")
        require(child.wait(timeout=max(0.01, deadline - time.monotonic())) == 0, "API unavailable")
        return bytes(data)
    finally:
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        child.wait()
        child.stdout.close()


class GitHub:
    def __init__(self, budget=32):
        require(type(budget) is int and 1 <= budget <= 64, "invalid read budget")
        self.remaining = budget
        self.requests = 0
        self.deadline = time.monotonic() + 300

    def __call__(self, endpoint, binary=False):
        require(self.remaining > 0 and time.monotonic() < self.deadline, "review budget exhausted")
        require(endpoint == ROOT or endpoint.startswith(ROOT + "/"), "foreign API")
        self.remaining -= 1
        self.requests += 1
        data = bounded(["gh", "api", endpoint], 16 * 1024 * 1024 if binary else 8 * 1024 * 1024,
                       min(30, self.deadline - time.monotonic()))
        return data if binary else json.loads(data)


def collect(read, day):
    snapshot = {"repository": read(ROOT), "variables": read(ROOT + "/actions/variables?per_page=100"),
                "current_sha": read(ROOT + "/git/ref/heads/main")["object"]["sha"],
                "runs": read(ROOT + "/actions/workflows/security.yml/runs?created=" + str(day) + "&per_page=100")}
    runs = page(snapshot["runs"], "workflow_runs")
    require(len(runs) <= 4, "unexpected security run volume")
    require(all(type(r["id"]) is int and r["id"] > 0 for r in runs)
            and len({r["id"] for r in runs}) == len(runs), "invalid or duplicate run ID")
    snapshot["jobs"] = {str(r["id"]): read(ROOT + f'/actions/runs/{r["id"]}/attempts/1/jobs?per_page=100') for r in runs}
    for name, endpoint in (("analyses", "code-scanning/analyses?ref=refs/heads/main&per_page=100"),
                           ("codeql_open", "code-scanning/alerts?state=open&ref=refs/heads/main&per_page=100"),
                           ("dependabot_open", "dependabot/alerts?state=open&per_page=100"),
                           ("dependabot_auto_dismissed", "dependabot/alerts?state=auto_dismissed&per_page=100"),
                           ("updater", "automated-security-fixes")):
        snapshot[name] = read(ROOT + "/" + endpoint)
    return snapshot


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--day", required=True, type=date.fromisoformat)
    parser.add_argument("--clock-actor", default="")
    parser.add_argument("--private-output", required=True, type=Path)
    args = parser.parse_args()
    # Never put private logs under the public checkout or overwrite prior evidence.
    directory = args.private_output.absolute()
    require(not directory.is_relative_to(Path(__file__).resolve().parents[1])
            and directory.parent.resolve() == directory.parent, "private output must be outside checkout")
    directory.mkdir(mode=0o700)
    read = GitHub()
    stage, failed = "discovery", {}
    try:
        snapshot = collect(read, args.day)
        (directory / "snapshot.json").write_text(json.dumps(snapshot))
        stage = "slot"
        report = daily(snapshot, args.day, args.clock_actor, datetime.now(timezone.utc), diagnose=True)
        if report["daily_status"] == "failed":
            failed = report
        stage = "archive"
        raw = read(ROOT + f'/actions/runs/{report["run"]}/attempts/1/logs', binary=True)
        (directory / "logs.zip").write_bytes(raw)
        stage = "findings"
        result = findings(snapshot, raw, report)
        if failed:
            stage, failed = "jobs", result
            raise EvidenceError("daily security scan failed")
    except Exception as error:
        # Untrusted decoder and transport errors can include response bytes.
        reason = str(error) if isinstance(error, EvidenceError) else "unavailable or malformed evidence"
        failure = {"daily_status": "unverified", **failed, "stage": stage, "reason": reason,
                   "requests": read.requests, "current_revision_covered": False,
                   "findings_clear": False, "shipment": "not_evaluated"}
        (directory / "failure.json").write_text(json.dumps(failure, indent=2) + "\n")
        sys.exit(f"Security review blocked at {stage} after {read.requests} reads ({reason}).")
    (directory / "summary.json").write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps(result))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError, zipfile.BadZipFile):
        sys.exit("Security evidence unavailable or invalid; no release admission.")

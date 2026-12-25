#!/usr/bin/env python3
"""Measure a completed Actions attempt, including setup, final checks and failed jobs."""

import argparse
from datetime import datetime
import json
import math
import subprocess

REPO = "cyyapye/keel-fi"


def seconds(start, end):
    a, b = (datetime.fromisoformat(t.replace("Z", "+00:00")) for t in (start, end))
    if a.tzinfo is None or b.tzinfo is None or a > b:
        raise ValueError("invalid time interval")
    return (b - a).total_seconds()


def native_phases(job):
    # GitHub assigns one runner per job. Measure the actual step boundaries
    # instead of adding overlapping tasks inside the native command.
    steps = [s for s in job.get("steps", []) if s["name"] == "Execute the pinned native group"
             and s["conclusion"] != "skipped"]
    if not steps:
        return {}
    if len(steps) != 1:
        raise ValueError("ambiguous native execution step")
    step = steps[0]
    return dict(setup_seconds=seconds(job["started_at"], step["started_at"]),
                verification_seconds=seconds(step["started_at"], step["completed_at"]),
                cleanup_seconds=seconds(step["completed_at"], job["completed_at"]))


def summarize(run, listing):
    jobs = listing["jobs"]
    if (run["status"] != "completed" or not jobs or listing["total_count"] != len(jobs)
            or len({j["id"] for j in jobs}) != len(jobs)):
        raise ValueError("incomplete or duplicate job list")
    active = []
    for job in jobs:
        if (job["run_id"] != run["id"] or job["run_attempt"] != run["run_attempt"]
                or job["head_sha"] != run["head_sha"] or job["status"] != "completed"):
            raise ValueError("wrong or pending job attempt")
        # GitHub can finish a cancelled workflow before creating its downstream
        # job records. Count zero only for explicit unassigned, step-free jobs.
        if job["conclusion"] == "skipped" or (
                job["conclusion"] == "cancelled" and job.get("runner_id", 0) is None
                and job.get("runner_name", "") is None and job.get("steps") == []):
            continue
        elapsed = seconds(job["started_at"], job["completed_at"])
        phases = native_phases(job)
        active.append(dict(name=job["name"], seconds=elapsed, conclusion=job["conclusion"], **phases))
    if not active:
        raise ValueError("no timed jobs")
    elapsed = seconds(run["run_started_at"], run["updated_at"])
    occupied = sum(j["seconds"] for j in active)
    native = [j for j in active if "verification_seconds" in j]
    phases = {key: sum(j[key] for j in native)
              for key in ("setup_seconds", "verification_seconds", "cleanup_seconds")}
    pr = run.get("event") == "pull_request" and run["conclusion"] == "success"
    steps = {step["name"] for job in jobs if job["conclusion"] == "success"
             for step in job.get("steps", []) if step["conclusion"] == "success"}
    replay = "Native execution / Canonical migration replay"
    hosts = {j["name"] for j in native}
    # Before replay had its own host it also ran on distributed scoped
    # checks. Only the full path kept both independent PDF groups.
    combined = hosts.intersection({
        "Native execution / Tooling and canonical migration replay",
        "Native execution / Source quality and canonical migration replay",
    })
    historical_full = combined and {
        "Native execution / Compose and live PDF isolation",
        "Native execution / PDF timeout and orphan watchdog",
    } <= hosts
    full = pr and (replay in hosts or historical_full
                   or "Validate and publish the complete receipt" in steps)
    # Distributed PRs forward receipts directly to all four independent
    # consumers. Only their scoped path explicitly skips canonical replay.
    scoped = pr and not full and (
        "Verify the selected scope and record exact coverage" in steps or
        (native and any(j["name"] == replay and j["conclusion"] == "skipped" for j in jobs)
         and "Run ./keel/.github/actions/verify-native-receipt" in steps))
    return dict(run=run["id"], attempt=run["run_attempt"], head=run["head_sha"],
                conclusion=run["conclusion"], elapsed_seconds=elapsed, runner_seconds=occupied,
                native=dict(hosts=len(native), **phases),
                below_full_pr_targets=dict(elapsed=elapsed < 120, compute=occupied < 1000) if full else None,
                below_scoped_pr_target=elapsed < 60 if scoped else None,
                rounded_job_minutes=sum(math.ceil(j["seconds"] / 60) for j in active),
                jobs=sorted(active, key=lambda j: -j["seconds"]))


def measure(run_id, attempt=None):
    def api(suffix):
        return json.loads(subprocess.check_output(
            ["gh", "api", f"repos/{REPO}/actions/runs/{run_id}{suffix}"], timeout=20,
            stdin=subprocess.DEVNULL))
    if attempt is not None and (type(attempt) is not int or attempt < 1):
        raise ValueError("expected a positive attempt number")
    run = api("" if attempt is None else f"/attempts/{attempt}")
    if (run["id"] != run_id or run["run_attempt"] < 1
            or (attempt is not None and run["run_attempt"] != attempt)):
        raise ValueError("wrong run or attempt")
    return summarize(run, api(f'/attempts/{run["run_attempt"]}/jobs?per_page=100'))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=int, nargs="+", help="numeric workflow run ID")
    parser.add_argument("--attempt", type=int, help="attempt number for each run (default: latest)")
    args = parser.parse_args()
    try:
        print(json.dumps([measure(run, args.attempt) for run in args.run], indent=2))
    except (OSError, KeyError, TypeError, ValueError, AttributeError, subprocess.SubprocessError) as error:
        parser.exit(1, f"Missing or invalid Actions timing data. {error}\n")

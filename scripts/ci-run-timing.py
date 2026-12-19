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
        active.append(dict(name=job["name"], seconds=elapsed, conclusion=job["conclusion"]))
    if not active:
        raise ValueError("no timed jobs")
    return dict(run=run["id"], attempt=run["run_attempt"], head=run["head_sha"],
                conclusion=run["conclusion"], elapsed_seconds=seconds(run["run_started_at"], run["updated_at"]),
                runner_seconds=sum(j["seconds"] for j in active),
                rounded_job_minutes=sum(math.ceil(j["seconds"] / 60) for j in active),
                jobs=sorted(active, key=lambda j: -j["seconds"]))


def measure(run_id):
    def api(suffix):
        return json.loads(subprocess.check_output(
            ["gh", "api", f"repos/{REPO}/actions/runs/{run_id}{suffix}"], timeout=20,
            stdin=subprocess.DEVNULL))
    run = api("")
    if run["id"] != run_id or run["run_attempt"] < 1:
        raise ValueError("wrong run")
    return summarize(run, api(f'/attempts/{run["run_attempt"]}/jobs?per_page=100'))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=int, nargs="+", help="numeric workflow run ID")
    args = parser.parse_args()
    try:
        print(json.dumps([measure(run) for run in args.run], indent=2))
    except (OSError, KeyError, TypeError, ValueError, AttributeError, subprocess.SubprocessError) as error:
        parser.exit(1, f"Missing or invalid Actions timing data. {error}\n")

#!/usr/bin/env python3
"""Review completed Keel PR checks. This report cannot authorize verification or delivery."""

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
import math
import os
from pathlib import Path
import re
import runpy
from statistics import median
import subprocess
import threading
import time

TIMING = runpy.run_path(str(Path(__file__).with_name("ci-run-timing.py")))
REPO = TIMING["REPO"]
# Fixed medians from the 22 full checks among PRs 477–501. Never learn
# thresholds from the window being assessed. See docs/engineering/ci-performance.md.
FULL_SECONDS = 108.5
SETUP_SECONDS = 243
GROUPS = {
    "units": ("Integrity, Python and workspace units", 50),
    "checks": ("Tooling and non-web builds", 39.5),
    "activity": ("Watch and investment history", 37),
    "replay": ("Canonical migration replay", 47.5),
    "scale": ("Provider and investment D1 scale", 41.5),
    "gallery": ("Desktop catalogue and mobile provider mocks", 53),
    "upgrades": ("Populated D1 upgrades", 55),
    "costs": ("D1 cost and scale", 43),
    "deadlines": ("PDF timeout and orphan watchdog", 40),
    "browsers": ("Desktop browsers and provider sessions", 48),
    "positions": ("Mobile stateful browsers", 55),
    "development": ("Recovery and mobile distributions", 49),
    "sources": ("Sources, distributions and legal profiles", 45.5),
    "mocked": ("Isolated mock browsers", 50.5),
    "simulated": ("Mobile catalogue and holdings mocks", 52),
    "frontend": ("Web and contract quality", 43.5),
    "quality": ("Source quality", 45.5),
    "pdf": ("Compose and live PDF isolation", 39),
}
SUITES = {name: seconds for name, seconds in GROUPS.values()}
SAMPLE = 5


def growth(base, revision):
    """Report new identities even if the PR also removes or renames tests."""
    def inventory(commit):
        if not re.fullmatch("[0-9a-f]{40}", commit):
            raise ValueError("invalid revision")
        data = subprocess.check_output(
            ["git", "--no-replace-objects", "show", commit + ":.tugling/pilot-cases.json"],
            env=dict(os.environ, GIT_NO_LAZY_FETCH="1"), timeout=3)
        return json.loads(data)

    return growth_summary(inventory(base), inventory(revision))


def growth_summary(before, after):
    counts, removed = [], []
    for suite in ("vitest", "python", "playwright"):
        retired = len(set(before[suite]) - set(after[suite]))
        if retired:
            removed.append(f"{retired} {suite}")
        added = len(set(after[suite]) - set(before[suite]))
        if added:
            counts.append(f"{added} {suite}")
    summary = "New test identities: " + ", ".join(counts) + "." if counts else "No new test identities."
    if removed:
        summary += " Retired identities: " + ", ".join(removed) + "."
    if counts or removed:
        summary += " Review distinct failure coverage, the cheapest faithful layer and the owning job's timing."
    return summary


def native_signals(groups, elapsed, scoped):
    """Receipt windows are lower bounds on the GitHub step and workflow clocks."""
    if scoped:
        return ["Scoped native work alone reached 60s. Inspect the slowest flows."] if elapsed >= 60 else []
    signals = []
    if elapsed * 100 > FULL_SECONDS * 105:
        signals.append((elapsed - FULL_SECONDS, f"Native work alone took {elapsed:.1f}s "
                        f"against a {FULL_SECONDS:g}s full PR baseline."))
    for key, evidence in groups.items():
        name, baseline = GROUPS[key]
        duration = TIMING["seconds"](evidence["started_at"], evidence["finished_at"])
        if duration * 100 > baseline * 110:
            signals.append((duration - baseline, f"{name} took at least {duration:.1f}s "
                            f"against a {baseline:g}s step baseline."))
    return [text for _, text in sorted(signals, reverse=True)[:3]]


class GitHub:
    """Bound the entire read-only review, including pagination and reruns."""

    def __init__(self, weekly):
        self.remaining = 220 if weekly else 32
        self.deadline = time.monotonic() + (300 if weekly else 90)
        self.lock = threading.Lock()

    def __call__(self, endpoint, *args):
        with self.lock:
            left = self.deadline - time.monotonic()
            if self.remaining <= 0 or left <= 0:
                raise ValueError("review request or time budget exhausted")
            self.remaining -= 1
        try:
            return json.loads(subprocess.check_output(
                ["gh", "api", endpoint, *args], stdin=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL, timeout=min(10, left)))
        except (subprocess.SubprocessError, OSError, ValueError):
            with self.lock:
                self.remaining = 0
            raise ValueError("GitHub timing read failed") from None


def merged(api, size):
    # UPDATED_AT is an upper bound on merge time. Include another page when
    # older PRs with recent activity could displace a final head.
    query = """query($cursor:String) { repository(owner:"cyyapye",name:"keel-fi") {
      pullRequests(first:100,after:$cursor,states:MERGED,baseRefName:"main",
        orderBy:{field:UPDATED_AT,direction:DESC}) {
          nodes {number headRefOid mergedAt updatedAt}
          pageInfo {endCursor hasNextPage}
      } } }"""
    prs, cursor = [], []
    for _ in range(2):
        page = api("graphql", "-f", "query=" + query, *cursor)["data"]["repository"]["pullRequests"]
        prs.extend(page["nodes"])
        prs.sort(key=lambda p: p["mergedAt"], reverse=True)
        if not page["pageInfo"]["hasNextPage"] or (
                len(prs) >= size and prs[size-1]["mergedAt"] >= page["nodes"][-1]["updatedAt"]):
            break
        cursor = ["-f", "cursor=" + page["pageInfo"]["endCursor"]]
    else:
        raise ValueError("cannot establish the latest merged PRs within two pages")
    if not prs or len({p["number"] for p in prs}) != len(prs):
        raise ValueError("empty or duplicate PR list")
    return prs[:size]


def attempts(api, prs, workflow):
    """Find the last pre-merge success, recovering a superseded attempt if needed."""
    heads = {p["headRefOid"]: p for p in prs}
    if len(heads) != len(prs):
        raise ValueError("ambiguous shared PR head")
    chosen, seen, extras = {}, set(), Counter()
    for page in range(1, 5):
        rows = api(f"repos/{REPO}/actions/workflows/{workflow}.yml/runs"
                   f"?event=pull_request&per_page=100&page={page}")["workflow_runs"]
        for run in rows:
            pr = heads.get(run["head_sha"])
            if not pr or run["created_at"] > pr["mergedAt"]:
                continue
            if (run["event"] != "pull_request" or run["path"] != f".github/workflows/{workflow}.yml"
                    or (run.get("pull_requests") and [p["number"] for p in run["pull_requests"]] != [pr["number"]])):
                raise ValueError("wrong workflow or PR")
            if run["id"] in seen:
                raise ValueError("duplicate workflow run")
            seen.add(run["id"])
            head = run["head_sha"]
            run = at_merge(api, run, pr["mergedAt"])
            extras["earlier attempts"] += run["run_attempt"] - 1
            if run["status"] != "completed" or run["updated_at"] > pr["mergedAt"]:
                extras["unfinished at merge"] += 1
            elif run["conclusion"] != "success":
                extras[run["conclusion"]] += 1
            else:
                if head in chosen:
                    extras["other successes"] += 1
                chosen[head] = max(run, chosen.get(head, run), key=lambda r: (r["updated_at"], r["id"]))
        if len(rows) < 100 or len(chosen) == len(heads):
            break
    return chosen, extras


def at_merge(api, run, cutoff):
    while run["updated_at"] > cutoff and run["run_attempt"] > 1:
        previous = run["run_attempt"] - 1
        prior = api(f'repos/{REPO}/actions/runs/{run["id"]}/attempts/{previous}')
        if (prior["id"], prior["run_attempt"], prior["head_sha"]) != (run["id"], previous, run["head_sha"]):
            raise ValueError("wrong historical attempt")
        run = prior
    return run


def measure(api, run):
    if run is None:
        return None
    listing = api(f'repos/{REPO}/actions/runs/{run["id"]}/attempts/{run["run_attempt"]}/jobs?per_page=100')
    return TIMING["summarize"](run, listing)


def observation(pr, run, checks, tugling):
    row = dict(pr=pr["number"], route="unknown", compute=None)
    if checks is None:
        return row
    row.update(run=checks["run"], attempt=checks["attempt"], elapsed=checks["elapsed_seconds"])
    if run["run_attempt"] == 1:
        row["queue"] = TIMING["seconds"](run["created_at"], run["run_started_at"])
    if tugling is not None:
        if tugling["head"] != checks["head"] or checks["head"] != pr["headRefOid"]:
            raise ValueError("wrong PR head")
        row["compute"] = checks["runner_seconds"] + tugling["runner_seconds"]
    if checks["below_scoped_pr_target"] is not None:
        row["route"] = "scoped"
    elif checks["below_full_pr_targets"] is not None:
        row["route"] = "full"
        hosts = [j for j in checks["jobs"] if "verification_seconds" in j]
        suites = {j["name"].removeprefix("Native execution / "): j["verification_seconds"] for j in hosts}
        if len(hosts) == len(SUITES) and suites.keys() == SUITES.keys():
            row.update(suites=suites, setup=checks["native"]["setup_seconds"])
    return row


def collect(api, weekly, since=None):
    prs = merged(api, 100 if weekly else 10)
    if not weekly and since == prs[0]["headRefOid"]:
        return [], {}
    checks, extra = attempts(api, prs, "ci")
    tugling, other = attempts(api, prs, "tugling")

    def read(pr):
        head = pr["headRefOid"]
        run = checks.get(head)
        return observation(pr, run, measure(api, run), measure(api, tugling.get(head)))

    with ThreadPoolExecutor(max_workers=3) as pool:
        rows = list(pool.map(read, prs))
    return rows, dict(head=prs[0]["headRefOid"], checks=extra, tugling=other)


def assess(rows):
    full = [r for r in rows if r["route"] == "full"]
    scoped = [r for r in rows if r["route"] == "scoped"]
    fast = sum(r["elapsed"] < 60 for r in scoped)
    times = sorted(r["elapsed"] for r in rows if "elapsed" in r)
    queues = [r["queue"] for r in rows if "queue" in r]
    gaps = [r["pr"] for r in rows if r["route"] == "unknown" or r["compute"] is None]
    lines = [f'{len(rows)} merged PRs. {len(full)} full, {len(scoped)} scoped, {fast} scoped under 60s '
             f'({fast / len(rows):.0%} confirmed).',
             f'Full checks at or above 120s: {sum(r["elapsed"] >= 120 for r in full)}.',
             f'Missing route or paired compute: {gaps or "none"}.']
    if queues:
        lines.append(f"First-attempt median queue delay {median(queues):g}s ({len(queues)} PRs).")
    if len(times) == 100:
        lines.append(f"Historical p99 {times[math.ceil(len(times)*.99)-1]:g}s across all 100 final heads.")
    alerts = []
    if len(full) >= SAMPLE:
        sample = full[:SAMPLE]
        elapsed = median(r["elapsed"] for r in sample)
        lines.append(f"Latest {SAMPLE} full PRs median {elapsed:g}s (baseline {FULL_SECONDS:g}s).")
        if elapsed * 100 > FULL_SECONDS * 105:
            alerts.append("Full PR median grew by more than 5%.")
        if all(r["compute"] is not None for r in sample):
            compute = median(r["compute"] for r in sample)
            lines.append(f"Combined median {compute:g} runner-seconds (target under 1000).")
            if compute >= 1000:
                alerts.append("Sustained compute overrun. Inspect setup and duplicate work across hosts.")
        if all("suites" in r for r in sample):
            setup = median(r["setup"] for r in sample)
            lines.append(f"Median aggregate setup {setup:g} runner-seconds.")
            if setup * 100 > SETUP_SECONDS * 110:
                alerts.append("Aggregate setup grew by more than 10%.")
            medians = {name: median(r["suites"][name] for r in sample) for name in SUITES}
            for name, seconds in sorted(medians.items(), key=lambda item: -item[1]):
                if seconds * 100 > SUITES[name] * 110:
                    alerts.append(f"{name} median {seconds:g}s grew over 10% from {SUITES[name]:g}s.")
            lines.append("Slowest median steps: " + ", ".join(
                f"{name} {medians[name]:g}s" for name in sorted(medians, key=medians.get, reverse=True)[:3]))
        else:
            alerts.append("Full host set changed. Review comparability before assessing suites.")
    else:
        lines.append("Fewer than five full PRs. No sustained full-run assessment.")
    if len(scoped) >= SAMPLE and median(r["elapsed"] for r in scoped[:SAMPLE]) >= 60:
        alerts.append("Scoped PR median reached 60s. Review the affected profiles separately.")
    if len(rows) == 100 and fast < 99 and not any(r["route"] == "unknown" for r in rows):
        alerts.append("Below 99 scoped successes under 60s. Review full selections and scoped overruns.")
    return lines, alerts, gaps


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--growth", nargs=2, metavar=("BASE", "REVISION"), help="report test additions locally")
    parser.add_argument("--weekly", action="store_true", help="review 100 merged PRs instead of 10")
    parser.add_argument("--since", help="skip a daily review if the latest merged PR head is unchanged")
    parser.add_argument("--check", action="store_true", help="exit 2 on sustained budget alerts")
    args = parser.parse_args()
    try:
        if args.growth:
            print(growth(*args.growth))
            return
        rows, meta = collect(GitHub(args.weekly), args.weekly, args.since)
        if not rows:
            print("No newly merged PRs.")
            return
        lines, alerts, gaps = assess(rows)
        print("Latest merged head", meta["head"])
        print(*lines, sep="\n")
        print("Additional runs and attempts in the examined pages", dict(meta["checks"]), dict(meta["tugling"]))
        for alert in alerts:
            print("Investigate:", alert)
        for r in rows:
            cost = r["compute"] if r["compute"] is not None else "?"
            print(f'#{r["pr"]} {r["route"]} {r.get("elapsed", "?")}s {cost} runner-s '
                  f'run {r.get("run", "?")}/{r.get("attempt", "?")}')
        if gaps:
            parser.exit(1, "Incomplete CI timing coverage.\n")
        if args.check and alerts:
            parser.exit(2)
    except (OSError, KeyError, TypeError, ValueError, AttributeError, subprocess.SubprocessError) as error:
        parser.exit(1, f"CI performance data unavailable. {error}\n")


if __name__ == "__main__":
    main()

"""Exchange bounded, public CI timings between Actions and the private reviewer."""
import argparse
import base64
import hashlib
from datetime import date, datetime, time, timedelta, timezone
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
from time import monotonic
from zoneinfo import ZoneInfo

CI = runpy.run_path(str(Path(__file__).with_name("ci-performance.py")))
ROOT = "repos/" + CI["REPO"]
WORKFLOW = "ci-review.yml"
PACIFIC = ZoneInfo("America/Los_Angeles")
TITLE = "Keel CI evidence v2"
# Runner notices truncate at 4096 characters. Leave room for the part header
# and keep the whole sample within six notices in one step.
PART = 2850
LIMIT = 16000
SHA = re.compile("[0-9a-f]{40}")
PROBE = "workflow_dispatch"


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def created(run):
    stamp = datetime.fromisoformat(run["created_at"].replace("Z", "+00:00"))
    require(stamp.tzinfo is not None, "missing time zone")
    return stamp.astimezone(PACIFIC)


def runs(read, event, actor=None, day=None):
    path = f"{ROOT}/actions/workflows/{WORKFLOW}/runs?branch=main&event={event}&per_page=10"
    if day is not None:
        # Date ranges are inclusive. Convert both local midnights separately.
        start = datetime.combine(day, time.min, PACIFIC)
        first = start.astimezone(timezone.utc)
        last = (start + timedelta(days=1)).astimezone(timezone.utc) - timedelta(seconds=1)
        path += f"&created={first:%Y-%m-%dT%H:%M:%SZ}..{last:%Y-%m-%dT%H:%M:%SZ}"
    listing = read(path)
    records = listing["workflow_runs"]
    if day is not None:
        require(listing["total_count"] == len(records) <= 10, "incomplete review date listing")
    if actor is None:
        return records
    require(event == PROBE and re.fullmatch("[1-9][0-9]{0,18}", actor), "invalid clock actor")
    return [r for r in records if str(r["actor"]["id"]) == actor]


def in_window(stamp):
    # Leave the full ten-minute job allowance before the private 09:00 review.
    return time(0, 23) <= stamp.time() < time(8, 50)


def delivery(read, event, day, probe_id, actor=None):
    matches = [r for r in runs(read, event, actor, day) if created(r).date() == day
               and (probe_id is None or r["id"] == probe_id)]
    require(len(matches) == 1, f"Expected one {event} delivery for {day} Pacific, found {len(matches)}")
    return matches[0]


def notices(data):
    raw = json.dumps(data, separators=(",", ":"), allow_nan=False).encode()
    require(len(raw) < LIMIT, "oversize report")
    digest = hashlib.sha256(raw).hexdigest()
    parts = [raw[i:i+PART] for i in range(0, len(raw), PART)]
    return [f"{i}/{len(parts)} {digest} " + base64.b64encode(part).decode("ascii")
            for i, part in enumerate(parts, 1)]


def assemble(annotations):
    messages = [a["message"] for a in annotations if a["title"] == TITLE and a["annotation_level"] == "notice"]
    require(1 <= len(messages) <= (LIMIT + PART - 1) // PART, "missing or too many notices")
    parts = {}
    digests = set()
    for message in messages:
        match = re.fullmatch(r"([1-6])/([1-6]) ([0-9a-f]{64}) ([a-zA-Z0-9+/=]{4,3800})", message)
        require(match is not None, "malformed review notice")
        index, count, digest, body = match.groups()
        require(int(index) <= len(messages) == int(count) and int(index) not in parts,
                "incomplete or duplicate review notices")
        digests.add(digest)
        parts[int(index)] = base64.b64decode(body, validate=True)
    raw = b"".join(parts[i] for i in sorted(parts))
    require(len(raw) < LIMIT and digests == {hashlib.sha256(raw).hexdigest()},
            "inconsistent review notices")
    return json.loads(raw)


def receipt(read, run, day, event, actor=None):
    probe = event == PROBE and actor is None
    if actor is not None:
        require(event == PROBE and str(run["actor"]["id"]) == actor, "wrong clock actor")
    require(run["event"] == event and run["path"] == ".github/workflows/" + WORKFLOW
            and run["head_branch"] == "main" and run["repository"]["full_name"] == CI["REPO"]
            and created(run).date() == day and (probe or in_window(created(run)))
            and run["run_attempt"] == 1 and SHA.fullmatch(run["head_sha"])
            and run["status"] == "completed" and run["conclusion"] == "success", "wrong review run")
    listing = read(f'{ROOT}/actions/runs/{int(run["id"])}/attempts/1/jobs?per_page=100')
    require(listing["total_count"] == 1, "ambiguous evidence jobs")
    job, = listing["jobs"]
    require(job["name"] == "Collect CI review evidence" and job["run_id"] == run["id"]
            and job["head_sha"] == run["head_sha"] and job["run_attempt"] == 1
            and job["conclusion"] == "success", "wrong evidence job")
    steps = {s["name"] for s in job["steps"] if s["conclusion"] == "success"}
    require("Collect bounded timing evidence" in steps and ("Exercise browser guard" in steps) == probe,
            "missing review step")
    annotations = read(f'{ROOT}/check-runs/{int(job["id"])}/annotations?per_page=100')
    require(len(annotations) < 100, "incomplete annotation listing")
    data = assemble(annotations)
    weekly = probe or day.weekday() == 0
    sample = date.fromisoformat(data["sample_date"])
    require(0 <= (day - sample).days <= day.weekday() and (not weekly or day == sample)
            and data["unchanged"] is (sample != day), "invalid sample date")
    require(data["run"] == run["id"] and data["sha"] == run["head_sha"] and data["date"] == str(day)
            and data["event"] == event and data["weekly"] is weekly and SHA.fullmatch(data["head"])
            and SHA.fullmatch(data["tree"]) and len(data["prs"]) == (100 if probe or sample.weekday() == 0 else 10), "mismatched review evidence")
    return data


def pending(data, last_date, last_head):
    """Collection does not mean a reviewer received or processed the sample."""
    sample = date.fromisoformat(data["sample_date"])
    require(last_date < date.fromisoformat(data["date"]) and SHA.fullmatch(last_head), "invalid review cursor")
    return sample > last_date or data["head"] != last_head


def produce(read, now, env, tree):
    event = env["GITHUB_EVENT_NAME"]
    day = now.date()
    actor = env.get("KEEL_CLOCK_ACTOR_ID") or None
    slot = env.get("SCHEDULED_DAY")
    probe = event == PROBE and actor is None and not slot
    scheduled = event == "schedule" and actor is None and not slot
    dispatched = (event == PROBE and actor is not None and actor == env.get("GITHUB_ACTOR_ID")
                  and slot == day.isoformat())
    require(env["GITHUB_RUN_ATTEMPT"] == "1" and env["GITHUB_REF"] == "refs/heads/main"
            and env["GITHUB_REPOSITORY"] == CI["REPO"] and SHA.fullmatch(env["GITHUB_SHA"])
            and (probe and not env["FIRST_DATE"] or (scheduled or dispatched) and env["FIRST_DATE"]),
            "inactive trigger")
    if not probe and day < date.fromisoformat(env["FIRST_DATE"]):
        return None
    history = runs(read, event, actor)
    run_id = int(env["GITHUB_RUN_ID"])
    current, = [r for r in history if r["id"] == run_id]
    stamp = created(current)
    # GitHub can deliver the schedule hours late. Bound the actual queue wait
    # separately in elapsed seconds, including across daylight-saving changes.
    fresh = in_window(stamp) and in_window(now) and 0 <= now.timestamp() - stamp.timestamp() < 30 * 60
    require(stamp.date() == day and current["head_sha"] == env["GITHUB_SHA"]
            and current["run_attempt"] == 1 and (probe or fresh), "stale event")
    # The concurrency group serializes producers. Only the first scheduled
    # run number can collect, even when a previous delivery failed.
    weekly = probe or day.weekday() == 0
    prior = None
    if not probe:
        first = min(r["run_number"] for r in history if created(r).date() == day)
        require(first == current["run_number"], "duplicate review date")
        previous = [r for r in history if created(r).date() == day - timedelta(days=1)]
        if (not weekly and day > date.fromisoformat(env["FIRST_DATE"]) and len(previous) == 1
                and previous[0]["conclusion"] == "success"):
            prior = receipt(read, previous[0], day - timedelta(days=1), event, actor)
    since = prior["head"] if prior else None
    rows, meta = CI["collect"](CI["GitHub"](weekly), weekly, since)
    if not rows and prior:
        # Preserve missed alerts through the next successful review, even on
        # an unchanged Tuesday after a missed Monday.
        return dict(prior, run=run_id, date=str(day), sha=env["GITHUB_SHA"], tree=tree, weekly=False, unchanged=True)
    lines, alerts, gaps = CI["assess"](rows)
    require(not gaps and len(rows) == (100 if weekly else 10),
            "incomplete timing evidence")
    # Only trusted labels and public numbers. No logs, PR text, or audit state.
    return dict(run=run_id, sha=env["GITHUB_SHA"], tree=tree, date=str(day), event=event,
                head=meta["head"], sample_date=str(day), weekly=weekly, unchanged=False,
                summary=lines, alerts=alerts, extra=meta,
                prs=[[r["pr"], r["run"], r["attempt"], r["route"], r.get("queue"),
                      r["elapsed"], r["compute"]] for r in rows])


def public_reader(now=monotonic):
    # Share the same total allowance across the listing, job and annotations.
    deadline = now() + 30

    def read(path):
        milliseconds = int((deadline - now()) * 1000)
        if milliseconds <= 0:  # curl interprets a zero timeout as unlimited.
            raise TimeoutError("public evidence deadline exhausted")
        raw = subprocess.check_output([
            "curl", "-qfsS", "--max-time", f"{milliseconds / 1000:.3f}",
            "--max-filesize", "2097152", "https://api.github.com/" + path
        ], stdin=subprocess.DEVNULL, timeout=milliseconds / 1000)
        require(now() < deadline, "late public evidence response")
        return json.loads(raw)

    return read


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--produce", action="store_true")
    mode.add_argument("--receive", action="store_true")
    parser.add_argument("--probe", type=int, help="only accept this dispatch instead of today's schedule")
    parser.add_argument("--clock-actor", help="require the approved dispatch actor instead of GitHub cron")
    parser.add_argument("--history", type=Path, help="include a batch from the private JSONL ledger")
    parser.add_argument("--cursor", nargs=2, metavar=("DATE", "HEAD"), help="last private completed review")
    args = parser.parse_args()
    now = datetime.now(PACIFIC)
    if args.produce:
        require(args.probe is None and args.clock_actor is None and args.history is None and args.cursor is None,
                "unexpected producer override")
        tree = subprocess.check_output(["git", "rev-parse", "HEAD^{tree}"], text=True).strip()
        result = produce(CI["GitHub"](False), now, os.environ, tree)
        if result is not None:
            for message in notices(result):
                print(f"::notice title={TITLE}::" + message)
    else:
        require(args.clock_actor is None or args.probe is None, "ambiguous source")
        event = PROBE if args.probe is not None or args.clock_actor is not None else "schedule"
        public_read = public_reader()
        run = delivery(public_read, event, now.date(), args.probe, args.clock_actor)
        result = receipt(public_read, run, now.date(), event, args.clock_actor)
        require(result["tree"] == subprocess.check_output(["git", "write-tree"], text=True).strip(),
                "source tree differs from the reviewed revision")
        if args.probe is None:
            require(args.cursor, "missing private review cursor")
            result["pending"] = pending(result, date.fromisoformat(args.cursor[0]), args.cursor[1])
            if not result["pending"]:
                result.update(prs=[], alerts=[], summary=["No newly merged PRs."], extra={})
        if args.history:
            audit = runpy.run_path(str(Path(__file__).with_name("test-audit.py")))
            registry = json.loads(subprocess.check_output(["git", "show", ":.tugling/pilot-cases.json"]))
            entries = [json.loads(line) for line in args.history.read_text().splitlines()]
            if args.probe is None:
                require(not any(row.get("date") == result["date"] for row in entries), "already examined today")
            result["audit"] = audit["batch"](registry, entries, 11)
        print(json.dumps(result, allow_nan=False))


if __name__ == "__main__":
    main()

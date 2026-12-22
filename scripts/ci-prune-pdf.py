"""Preview expired PDF caches. Only the daily public main job can apply the plan."""
from datetime import date, datetime, timezone
import json
import os
import re
import subprocess
import sys

REPO = "cyyapye/keel-fi"
ENDPOINT = f"repos/{REPO}/actions/caches"
MAIN = "refs/heads/main"
GIB = 1024 ** 3
HASH = r"[a-f0-9]{64}"
KEY = re.compile(
    r"keel-pdf-ubuntu24-x64-v[12]-([0-9]{4}-[0-9]{2}-[0-9]{2})-"
    + HASH + r"-[1-9][0-9]{0,19}-[1-9][0-9]{0,5}" + (f"-({HASH})" * 4)
)


def plan(listing, today):
    rows = listing["actions_caches"]
    if (not isinstance(rows, list) or type(listing["total_count"]) is not int
            or listing["total_count"] != len(rows) or len(rows) > 100):
        raise ValueError("Incomplete cache inventory")
    seen, expired = set(), {}
    for row in rows:
        identifier, size = row["id"], row["size_in_bytes"]
        if (type(identifier) is not int or identifier <= 0 or identifier in seen
                or type(size) is not int or size < 0):
            raise ValueError("Ambiguous cache inventory")
        seen.add(identifier)
        match = KEY.fullmatch(row["key"])
        if not match or len(set(match.groups()[1:4])) != 3:
            continue
        if row["ref"] != MAIN and not re.fullmatch(r"refs/pull/[1-9][0-9]*/merge", row["ref"]):
            continue
        # Never delete a new entry merely because its key claims an old day.
        if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?Z", row["created_at"]):
            continue
        created = datetime.fromisoformat(row["created_at"][:-1])
        if (date.fromisoformat(match[1]) == created.date() < today
                and 0 < size <= 456 * 1024 ** 2):
            expired[identifier] = size
    return dict(sorted(expired.items())[:20])


def prune(apply, env, today):
    if apply and not (
        env.get("GITHUB_REPOSITORY") == REPO and env.get("GITHUB_REF") == MAIN
        and env.get("GITHUB_EVENT_NAME") == "schedule" and env.get("GITHUB_RUN_ATTEMPT") == "1"
        and env.get("GITHUB_WORKFLOW_REF") == f"{REPO}/.github/workflows/full-verification.yml@{MAIN}"
    ):
        raise ValueError("Only the first scheduled main attempt may prune")
    listing = json.loads(subprocess.check_output(["gh", "api", ENDPOINT + "?per_page=100"], timeout=8))
    batch = plan(listing, today)
    if sum(batch.values()) > 4 * GIB:
        raise ValueError("PDF cleanup exceeds the storage budget")
    print(f"Expired PDF batch before {today} UTC: {len(batch)} entries, {sum(batch.values())} bytes", flush=True)
    if apply:
        for identifier in batch:
            subprocess.run(["gh", "api", "--method", "DELETE", f"{ENDPOINT}/{identifier}"],
                           check=True, timeout=4)
        print(f"Deleted {len(batch)} expired PDF caches")


if __name__ == "__main__":
    if sys.argv[1:] not in ([], ["--apply"]):
        raise SystemExit("Usage: ci-prune-pdf.py [--apply]")
    prune(bool(sys.argv[1:]), os.environ, datetime.now(timezone.utc).date())

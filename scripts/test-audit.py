"""Choose a bounded, reproducible review batch from Keel's native registry."""
import argparse
from collections import Counter
import json
from pathlib import Path
import re
import runpy
import time

HERE = Path(__file__).resolve().parent
CONTROL = runpy.run_path(str(HERE / "test-effectiveness.py"))
code = CONTROL["code"]
DECISIONS = ("keep", "strengthen", "consolidate", "move", "remove", "blocked")
RISK = re.compile("auth|permission|access|ownership|money|valuation|carry|receipt|acceptance|migration|cost|isolation", re.I)


def batch(registry, history, limit=12):
    owners = CONTROL["inventory"](registry)
    if not 1 <= limit <= 12:
        raise ValueError("expected one to twelve cases")
    last = {}
    for position, entry in enumerate(history):
        if (entry["decision"] not in DECISIONS or not re.fullmatch("[a-f0-9]{40}", entry["revision"])
                or not re.fullmatch("[a-f0-9]{64}", entry["case"])
                or not all(isinstance(entry[k], str) and entry[k].strip() for k in ("fault", "evidence"))):
            raise ValueError("invalid audit history")
        last[entry["case"]] = (position, entry["decision"])
    # Reserve at most one slot for an older blocked case while any remain unseen.
    def priority(name):
        i, verdict = last.get(code(name), (-1, None))
        return (verdict is not None, i, not RISK.search(name), owners[name], name)

    names = sorted(owners, key=priority)
    if limit > 1:
        retry = next((name for name in names if code(name) in last and last[code(name)][1] == "blocked"
                      and last[code(name)][0] < len(history) - limit - 1), None)
        if retry and retry not in names[:limit]:
            names.remove(retry)
            names.insert(limit - 1, retry)
    status = Counter(last.get(code(name), (0, "unseen"))[1] for name in names)
    return {"total":len(names), "latest":dict(status),
            "batch":[{"case":code(name), "owner":owners[name], "name":name} for name in names[:limit]]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--history", type=Path, required=True)
    parser.add_argument("--limit", type=int, default=12)
    parser.add_argument("--revision", default="origin/main")
    args = parser.parse_args()
    def git(*parts):
        return CONTROL["SELECTOR"]["read_git"](*parts, deadline=time.monotonic()+3, limit=2**20)
    revision = git("rev-parse", "--verify", "--end-of-options", args.revision + "^{commit}").decode().strip()
    data = json.loads(git("show", revision + ":" + CONTROL["REGISTRY"]))
    with args.history.open() as stream:
        print(json.dumps(dict(revision=revision, **batch(data, [json.loads(line) for line in stream], args.limit)),
                         indent=2))


if __name__ == "__main__":
    main()

"""Check the exact GitHub event with the pinned Gitleaks CLI and no upload."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


def revision(value):
    if not isinstance(value, str) or not re.fullmatch("[0-9a-f]{40}", value):
        raise ValueError("Invalid event revision")
    return value


def git(*args):
    return subprocess.check_output(["git", "--no-replace-objects", *args], text=True,
                                   stderr=subprocess.DEVNULL).strip()


def log_options(kind, event, tip):
    revision(tip)
    if git("rev-parse", "HEAD") != tip or git("rev-parse", "--is-shallow-repository") != "false":
        raise ValueError("Incomplete event checkout")
    # Show merge patches relative to the first parent while walking ALL parents.
    options = ["--diff-merges=first-parent"]
    if kind == "workflow_dispatch":
        return [*options, "--full-history", "--all", tip]
    if kind == "pull_request":
        pr = event["pull_request"]
        base, head = revision(pr["base"]["sha"]), revision(pr["head"]["sha"])
        if git("rev-list", "-1", "--parents", tip).split() != [tip, base, head]:
            raise ValueError("Wrong PR merge parents")
    elif kind == "merge_group":
        group = event["merge_group"]
        base = revision(group["base_sha"])
        if revision(group["head_sha"]) != tip:
            raise ValueError("Wrong merge group head")
    elif kind == "push":
        base = revision(event["before"])
    else:
        raise ValueError("Unknown event")
    if base == tip:
        raise ValueError("Empty event range")
    git("merge-base", "--is-ancestor", base, tip)
    return [*options, f"{base}..{tip}"]


def monitored_git(directory):
    # Gitleaks 8.24.3 waits for Git but discards its wait status. Record
    # exactly the log arguments only after the real producer succeeds.
    git_binary = shutil.which("git")
    if not git_binary or not Path(git_binary).is_absolute():
        raise ValueError("Missing Git")
    wrapper = directory / "git"
    wrapper.write_text(r"""#!/bin/bash
set -euo pipefail
if [[ "${1-}" == -C && "${3-}" == log ]]; then
  "$KEEL_SCAN_GIT" "$@"
  printf '%s\0' "$@" >> "$KEEL_SCAN_LOG"
else
  exec "$KEEL_SCAN_GIT" "$@"
fi
""")
    wrapper.chmod(0o700)
    return {**os.environ, "GIT_NO_REPLACE_OBJECTS": "1", "KEEL_SCAN_GIT": git_binary,
            "KEEL_SCAN_LOG": str(directory / "complete"), "PATH": f"{directory}:{os.environ['PATH']}"}


def finding_location(finding):
    # Link to the changed line without exposing a path, diff or matched value.
    commit = revision(finding["Commit"])
    anchor = hashlib.sha256(finding["File"].encode()).hexdigest()
    line = finding["StartLine"]
    rule = finding["RuleID"]
    if type(line) is not int or line < 1 or not re.fullmatch(r"[a-zA-Z0-9_.-]{1,80}", rule):
        raise ValueError("Invalid scanner location")
    return (f"- `{rule}` in [`{commit[:12]}` line {line}]"
            f"(https://github.com/cyyapye/keel-fi/commit/{commit}#diff-{anchor}R{line})")


def scan(executable, directory, options):
    report = directory / "findings.json"
    result = subprocess.run(
        [executable, "detect", "--redact", "--exit-code=2", "--no-banner",
         "--report-format=json", f"--report-path={report}", "--log-opts=" + " ".join(options)],
        env=monitored_git(directory),
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=480,
    )
    expected = ["-C", ".", "log", "-p", "-U0", *options]
    if (directory / "complete").read_bytes().split(b"\0") != [arg.encode() for arg in [*expected, ""]]:
        raise ValueError("Incomplete scanner history")
    if report.stat().st_size > 8 * 1024 * 1024:
        raise ValueError("Oversized scanner report")
    findings = json.loads(report.read_bytes())
    if not isinstance(findings, list) or result.returncode != (2 if findings else 0):
        raise ValueError("Incomplete scanner report")
    return findings


def main():
    summary = "### Gitleaks verification failed\n\nNo complete scan could be verified."
    try:
        options = log_options(os.environ["GITHUB_EVENT_NAME"],
                              json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_bytes()),
                              os.environ["GITHUB_SHA"])
        root = Path(os.environ["SCANNER"])
        with tempfile.TemporaryDirectory(dir=root) as tmp:
            findings = scan(root / "gitleaks", Path(tmp), options)
        if findings:
            summary = "\n".join([f"### Gitleaks blocked {len(findings)} findings",
                                 "Showing up to 20 redacted locations.", "",
                                 *(finding_location(item) for item in findings[:20])])
            return 2
        summary = "### Gitleaks passed\n\nThe complete Git scan found no leaks."
        return 0
    except (OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError):
        return 1
    finally:
        print(summary)
        with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a") as out:
            print(summary, file=out)


if __name__ == "__main__":
    raise SystemExit(main())

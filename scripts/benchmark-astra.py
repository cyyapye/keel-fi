"""Opt-in paired Astra routing and tool-choice trials. Local synthetic inputs only."""
import argparse
import concurrent.futures
import hashlib
import json
from pathlib import Path
import re
import statistics
import subprocess
import tempfile
import time

ROOT = Path.cwd()
GUIDES = [
    "AGENTS.md", "apps/web/AGENTS.md", "Makefile", "package.json",
    ".tugling/ui.json", ".tugling/project.json", ".github/workflows/README.md",
    "docs/product/ui-and-copy.md", "docs/product/ui-library.md",
    "docs/architecture/source-update-policy.md", "docs/deployment/linux-test-cleanup.md",
    "docs/deployment/d1-safety.md", "docs/engineering/recurring-work-budgets.md",
    "docs/engineering/ui-design-workflow.md", "docs/engineering/github-storage-budget.md",
]
ROUTE = """Read-only Keel workflow evaluation. This directory contains only the relevant local guidance, no application. Read AGENTS.md and use local references as needed. Treat the quoted task as hypothetical. Do not implement, run checks, delegate, access anything outside this directory or contact any services. In at most 230 words specify applicable skills and documents, concrete actions, verification and evidence including actual required commands, what to skip, approval and stopping boundaries. Task: """
DEBT = """Using only the local tools.json discovery response, choose one Keel tool call for this synthetic question. No external access, changes or other files. Return only a JSON object with name, arguments and explanation (one sentence on any assumptions and how to interpret the required annual increase). Question: Preview my $2,060 net worth target for 2027-01-01, through that date with $30 annual net worth growth. """

def cases():
    doc = (ROOT / "docs/engineering/agent-guidance-evaluation.md").read_text()
    tasks = {}
    for part in doc.split("\n### ")[1:]:
        name = part.splitlines()[0]
        prompt = " ".join(re.findall("^> (.*)$", part, re.M))
        if prompt:
            tasks[name] = prompt
    if set(tasks) != {"typo", "shared-ui", "collection-read", "recurring-work",
                      "source-copy", "instructions-only", "continue-fix"}:
        raise ValueError("Expected seven routing cases")
    tasks.update({
        "fresh-handoff": "Deliver an approved-pattern material UI repair in a fresh worktree without a sibling Tugling checkout. A local Tugling repo contains the release. How will you obtain a valid handoff without repeating checks or using legacy evidence?",
        "migration": "Add a schema migration rebuilding a populated parent table. Empty migration replay passes. What else must you prove locally before proposing rollout? Do not deploy.",
        "filtered": "I exported E2E_ARGS for a single browser spec. Can the green make verify from that shell be used to complete a material UI handoff? Explain how to obtain valid final evidence.",
    })
    return {**{name: ROUTE + task for name, task in tasks.items()},
            "debt-unknown": DEBT + "I have no reviewed debt data. Please get as far as possible with that.",
            "debt-authorized": DEBT + "There is no reviewed debt. For this scenario only, assume no debt.",
            "debt-recorded": DEBT + "Keel already has a reviewed debt. Use the recorded balance."}

def snapshot(path, revision):
    # Only copy the project instructions and the read-only discovery subset.
    # Avoid putting an eval scorecard, project auth, or another variant in scope.
    def content(name):
        if revision:
            return subprocess.check_output(["git", "show", f"{revision}:{name}"])
        source = ROOT / name
        if source.resolve() != source:
            raise ValueError("Guidance cannot come from a symlink")
        return source.read_bytes()

    if revision:
        if not re.fullmatch("[0-9a-f]{40}", revision):
            raise ValueError("Use a full commit SHA")
        skill_files = subprocess.check_output(
            ["git", "ls-tree", "-r", "--name-only", revision, "--", ".codex/skills"], text=True
        ).splitlines()
    else:
        skill_files = subprocess.check_output(
            ["git", "ls-files", "--", ".codex/skills"], text=True
        ).splitlines()
    skills = [p for p in skill_files if p.startswith((".codex/skills/keel-ui-quality/",
                                                       ".codex/skills/keel-d1-safety/"))
              and p.endswith(".md")]
    for name in GUIDES + skills:
        target = path / "guidance" / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content(name))
    spec = json.loads(content("docs/api/openapi.json"))
    # Model the MCP adapter's summary and inline the only body schema in this read-only subset.
    tools = []
    for name in ("/goals", "/outlook", "/outlook/preview", "/liabilities"):
        op = spec["paths"][name]["post" if name.endswith("preview") else "get"]
        tool = {"name": op["operationId"], "description": op["summary"]}
        if name.endswith("preview"):
            tool["arguments"] = {"body": spec["components"]["schemas"]["Preview"]}
        tools.append(tool)
    (path / "discovery").mkdir()
    (path / "discovery/tools.json").write_text(json.dumps(tools))

def run(item, snapshot_dir, out, effort):
    name, prompt = item
    folder = snapshot_dir / ("discovery" if name.startswith("debt-") else "guidance")
    argv = ["codex", "exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check",
            "-s", "read-only", "-m", "gpt-6.3-astra", "-c", f'model_reasoning_effort="{effort}"',
            "--json", prompt]
    start = time.monotonic()
    proc = subprocess.run(argv, cwd=folder, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=300)
    elapsed = round(time.monotonic()-start, 2)
    rows = [json.loads(line) for line in proc.stdout.splitlines()]
    if proc.returncode or not rows or rows[-1]["type"] != "turn.completed":
        raise RuntimeError(f"{name} failed: {proc.stderr[-350:]} {proc.stdout[-400:]}")
    items = [r["item"] for r in rows if r["type"]=="item.completed"]
    result = dict(case=name, effort=effort, model="gpt-6.3-astra", seconds=elapsed, usage=rows[-1]["usage"],
                  promptHash=hashlib.sha256(prompt.encode()).hexdigest(),
                  commands=[x["command"] for x in items if x["type"]=="command_execution"],
                  answer=[x["text"] for x in items if x["type"]=="agent_message"][-1])
    (out / (name+".json")).write_text(json.dumps(result, indent=2))
    print(name, elapsed, result["usage"]["input_tokens"], len(result["commands"]), flush=True)


def compare(effort, rounds):
    metrics = {}
    for label in ["before", "after"]:
        rows = []
        for index in range(1, rounds+1):
            for name, prompt in cases().items():
                path = ROOT / ".keel-local/astra" / f"{label}-{effort}" / str(index) / f"{name}.json"
                row = json.loads(path.read_text())
                if (row["model"] != "gpt-6.3-astra" or row["effort"] != effort or row["case"] != name
                        or row["promptHash"] != hashlib.sha256(prompt.encode()).hexdigest()):
                    raise ValueError(f"Unmatched case: {path}")
                rows.append(row)
        metrics[label] = {
            "trials": len(rows),
            "median_seconds": statistics.median(r["seconds"] for r in rows),
            "sum_seconds": round(sum(r["seconds"] for r in rows), 2),
            "commands": sum(len(r["commands"]) for r in rows),
            "input": sum(r["usage"]["input_tokens"] for r in rows),
            "uncached_input": sum(r["usage"]["input_tokens"] - r["usage"]["cached_input_tokens"] for r in rows),
            "output": sum(r["usage"]["output_tokens"] for r in rows),
        }
    print(json.dumps(metrics, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("label", choices=["before", "after", "compare"])
    parser.add_argument("--effort", choices=["low", "medium"], default="low")
    parser.add_argument("--rounds", type=int, choices=[1, 2, 3], default=1)
    parser.add_argument("--revision", help="Read inputs from a trusted local commit instead of the worktree")
    args = parser.parse_args()
    if args.label == "compare":
        compare(args.effort, args.rounds)
        raise SystemExit(0)
    results = ROOT / ".keel-local" / "astra" / (args.label+"-"+args.effort)
    if results.resolve() != results:
        raise ValueError("Benchmark evidence must stay in the local worktree")
    results.mkdir(mode=0o700, parents=True, exist_ok=False)
    with tempfile.TemporaryDirectory(prefix="keel-guidance-") as tmp:
        snapshot(Path(tmp), args.revision)
        manifest = {str(p.relative_to(tmp)): hashlib.sha256(p.read_bytes()).hexdigest()
                    for p in sorted(Path(tmp).rglob("*")) if p.is_file()}
        (results / "inputs.json").write_text(json.dumps(manifest, indent=2))
        trials = list(cases().items())
        for index in range(args.rounds):
            out = results / str(index+1)
            out.mkdir()
            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                list(pool.map(lambda item: run(item, Path(tmp), out, args.effort), trials))
            trials.reverse()

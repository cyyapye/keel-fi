#!/usr/bin/env python3
"""Run and independently verify disjoint required Tugling groups on separate VMs."""

import argparse
from datetime import datetime
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
PILOT = runpy.run_path(str(ROOT / "scripts/tugling-pilot.py"))
TRANSPORT = runpy.run_path(str(ROOT / "scripts/ci-verification.py"))
GROUPS = {
    "units": ("gate-and-artifact-integrity", "native-unit-and-cost"),
    "quality": ("source-quality", "compose-configuration", "pdf-sandbox-build",
                "provider-document-runtime", "pdf-isolation"),
    "browsers": ("migration-and-seed", "browser-fixture-preparation",
                 "build-and-entry-budget", "browser-workflows"),
}
# These edges bound contention on a single VM. Keep every data dependency,
# including the one-use Vitest proof, inside one pinned scheduler.
PREFLIGHT = "gate-and-artifact-integrity"
RESOURCE_EDGES = {(name, PREFLIGHT) for group in ("quality", "browsers") for name in GROUPS[group]} | {
    ("browser-workflows", name) for name in ("source-quality", "native-unit-and-cost", "provider-document-runtime")
}
PREFIX = "parallel-v1."


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def config_path(group):
    return Path(f".tugling/ci/{group}.json")


def projection(config, mapping, group):
    master = config["project"]["verification"]
    path = f".tugling/ci/{group}-flows.json"
    project = dict(config["project"], verification=path)
    ids = GROUPS[group]
    flows = []
    for flow in mapping["flows"]:
        name = flow["id"]
        if name not in ids:
            continue
        local = [p for p in flow["depends_on"] if p in ids]
        for parent in flow["depends_on"]:
            require(parent in ids or (name, parent) in RESOURCE_EDGES, "new cross-VM dependency")
        # The original inventory, sources and requirements are validated again
        # from the master map on both producers and consumers.
        flows.append(dict(flow, sources=[master, "scripts/ci-parallel.py"], depends_on=local))
    require([f["id"] for f in flows] == list(ids), "missing or reordered native flow")
    rule = dict(id=group, description="Run every assigned native flow for the complete gate.",
                sources=[master], flows=list(ids))
    return {config_path(group): dict(config, project=project),
            Path(path): dict(schema_version=1, flows=flows, requirements=[rule], execution=mapping["execution"])}


def check_maps(sync=False):
    config = json.loads((ROOT / PILOT["CONFIG"]).read_bytes())
    mapping = json.loads((ROOT / config["project"]["verification"]).read_bytes())
    assigned = [name for ids in GROUPS.values() for name in ids]
    require(len(set(assigned)) == len(assigned) == len(mapping["flows"])
            and set(assigned) == {f["id"] for f in mapping["flows"]}, "incomplete native partition")
    for group in GROUPS:
        for path, data in projection(config, mapping, group).items():
            actual = ROOT / path
            if sync:
                actual.parent.mkdir(exist_ok=True)
                actual.write_text(json.dumps(data, indent=2) + "\n")
            require(json.dumps(json.loads(actual.read_bytes()), sort_keys=True) == json.dumps(data, sort_keys=True),
                    f"stale native plan {path}")
    return config


def contract(config):
    PILOT["require_unfiltered_environment"]()
    env = PILOT["git_environment"]()
    os.environ.clear()
    os.environ.update(env)
    source = Path(os.environ["TUGLING_PILOT_SOURCE"]).resolve(strict=True)
    require(ROOT != source and ROOT not in source.parents and source not in ROOT.parents,
            "separate pinned checkout required")
    helper = PILOT["validate_source"](source, config["tugling"]["revision"])
    pinned = runpy.run_path(str(helper))
    master = pinned["validate_project"](root=ROOT, config_path=Path(PILOT["CONFIG"]),
                                        source_root=source, source_mode="pinned")
    require(master["status"] == "PASS" and master["project_revision"] == os.environ["GITHUB_SHA"]
            and master["verification_budget_seconds"] == 900
            and set(pinned["required_flow_ids"](master["verification"])) ==
            {name for ids in GROUPS.values() for name in ids}, "incomplete master contract")
    return helper, source, master


def command(helper, source, group, mode, receipt=None):
    args = PILOT["helper_command"](helper, source, mode, receipt)
    args[args.index("--config") + 1] = str(config_path(group))
    return args


def check_group(helper, source, group, evidence):
    # Always re-run the original pinned required checker on the recipient VM.
    TRANSPORT["write_receipt"](evidence)
    args = command(helper, source, group, "evidence", TRANSPORT["RECEIPT"])
    report = json.loads(subprocess.check_output(args, cwd=ROOT))
    proof = report["flow_verification"]
    require(report["status"] == "PASS" and proof["state"] == "REQUIRED_PASS"
            and proof["evidence"] == evidence, "invalid required group receipt")


def verify_window(groups, master):
    require(set(groups) == set(GROUPS), "missing required group")
    limits = {f["id"]: f["timeout_seconds"] for f in master["verification"]["flows"]}
    for name, evidence in groups.items():
        require(evidence["requested_flows"] == list(GROUPS[name])
                and [row["id"] for row in evidence["results"]] == list(GROUPS[name])
                and all(row["duration_seconds"] <= limits[row["id"]] for row in evidence["results"]),
                "wrong flow membership or command deadline exceeded")
    start = min(datetime.fromisoformat(e["started_at"]) for e in groups.values())
    end = max(datetime.fromisoformat(e["finished_at"]) for e in groups.values())
    elapsed = (end - start).total_seconds()
    require(0 < elapsed <= master["verification_budget_seconds"], "combined native deadline exceeded")
    return elapsed


def run(group, helper, source):
    local = ROOT / ".tugling/local"
    local.mkdir(parents=True, exist_ok=True)
    require(local.resolve() == local, "invalid output directory")
    report = local / "pilot-required.json"
    with report.open("x") as output:
        subprocess.run(command(helper, source, group, "required"), cwd=ROOT, check=True, stdout=output)
    evidence = json.loads(report.read_bytes())["flow_verification"]["evidence"]
    check_group(helper, source, group, evidence)
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        print("receipt=" + TRANSPORT["encode_receipt"](evidence), file=output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("sync", "validate", "publish", "check", *GROUPS))
    mode = parser.parse_args().mode
    config = check_maps(mode == "sync")
    if mode == "sync":
        return
    helper, source, master = contract(config)
    if mode == "validate":
        return
    require(os.environ.get("GITHUB_ACTIONS") == "true" and sys.platform == "linux"
            and os.uname().machine == "x86_64", "native Linux required")
    if mode in GROUPS:
        require(os.environ["KEEL_SCREENSHOT_MODE"] == "canonical", "canonical renderer required")
        run(mode, helper, source)
        return
    if mode == "publish":
        groups = {g: TRANSPORT["decode_receipt"](os.environ[g.upper() + "_RECEIPT"]) for g in GROUPS}
    else:
        receipt = os.environ["NATIVE_RECEIPT"]
        require(receipt.startswith(PREFIX), "wrong receipt kind")
        groups = TRANSPORT["decode_receipt"](receipt[len(PREFIX):])
    for name in GROUPS:
        check_group(helper, source, name, groups[name])
    elapsed = verify_window(groups, master)
    if mode == "publish":
        TRANSPORT["write_receipt"](groups)
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print("receipt=" + PREFIX + TRANSPORT["encode_receipt"](groups), file=output)
    lines = [f"## All native checks passed at `{master['project_revision']}` in {elapsed:.1f}s",
             "", "| Runner | Flow | Seconds |", "| --- | --- | ---: |"]
    for group, evidence in groups.items():
        lines.extend(f"| {group} | {r['id']} | {r['duration_seconds']:.1f} |" for r in evidence["results"])
    print("\n".join(lines))
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as output:
        print("\n".join(lines), file=output)


if __name__ == "__main__":
    main()

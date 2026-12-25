#!/usr/bin/env python3
"""Run and independently verify disjoint required Tugling groups on separate VMs."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
PILOT = runpy.run_path(str(ROOT / "scripts/tugling-pilot.py"))
TRANSPORT = runpy.run_path(str(ROOT / "scripts/ci-verification.py"))
SHARDS = runpy.run_path(str(ROOT / "scripts/ci-shards.py"))
UNIT_GROUPS = SHARDS["UNIT_GROUPS"]
WEB_UNITS = {"checks", "costs", "activity"}
BROWSER_GROUPS = SHARDS["BROWSER_GROUPS"]
WEB = runpy.run_path(str(ROOT / "scripts/ci-web-build.py"))
PREFLIGHT = "gate-and-artifact-integrity"
UNIT = "native-unit-and-cost"
BROWSER = "browser-workflows"
BROWSER_SETUP = ("migration-and-seed", "browser-fixture-preparation", "build-and-entry-budget")
GROUPS = {
    "units": (PREFLIGHT, UNIT),
    "checks": (UNIT, "build-and-entry-budget"),
    **{name: (UNIT,) for name in UNIT_GROUPS if name not in ("units", "checks")},
    **{name: (("build-and-entry-budget", BROWSER) if name in SHARDS["MOCK_HOSTS"]
              else (*BROWSER_SETUP, BROWSER)) for name in BROWSER_GROUPS},
    SHARDS["CLI_SEED"]: ("migration-and-seed",),
    **{name: ("source-quality",) for name in SHARDS["SOURCE_GROUPS"]},
    "pdf": ("compose-configuration", "pdf-sandbox-build", "provider-document-runtime", "pdf-isolation"),
    "deadlines": ("pdf-isolation",),
}
# Only resource barriers can cross VMs. The strict cases and their one-use
# proof remain together. Every other unit shard has independent seed setup.
RESOURCE_EDGES = {(name, PREFLIGHT) for name in (
    "source-quality", "compose-configuration", "pdf-sandbox-build", "provider-document-runtime",
    "pdf-isolation", "migration-and-seed", "build-and-entry-budget", UNIT
)} | {(BROWSER, name) for name in ("source-quality", UNIT, "provider-document-runtime")} | {
    ("pdf-isolation", "source-quality")
}
PREFIX = "parallel-v2."
PDF_GROUP_LIMIT = 300


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def config_path(group):
    return Path(f".tugling/ci/{group}.json")


def projection(config, mapping, group):
    master = config["project"]["verification"]
    path = f".tugling/ci/{group}-flows.json"
    project = dict(config["project"], verification=path)
    if group in ("pdf", "deadlines"):
        # Pinned coordinator terminates the flow process groups before the
        # Actions step and runner deadlines. Rechecked on every consumer.
        project["verification_budget_seconds"] = PDF_GROUP_LIMIT
    ids = GROUPS[group]
    flows = []
    for flow in mapping["flows"]:
        name = flow["id"]
        if name not in ids:
            continue
        local = [p for p in flow["depends_on"] if p in ids]
        for parent in flow["depends_on"]:
            # Mock servers reject D1 paths,
            # and the deadline proof builds the kernel probe on its own VM.
            standalone = {*((BROWSER, "browser-fixture-preparation", g) for g in SHARDS["MOCK_HOSTS"]),
                          ("pdf-isolation", "pdf-sandbox-build", "deadlines"),
                          ("pdf-isolation", "provider-document-runtime", "deadlines")}
            require(parent in ids or (name, parent) in RESOURCE_EDGES or (name, parent, group) in standalone,
                    "new cross-VM dependency")
        # The original inventory, sources and requirements are validated again
        # from the master map on both producers and consumers.
        data = dict(flow, sources=[master, "scripts/ci-parallel.py", "scripts/ci-shards.py"], depends_on=local)
        if name == "source-quality":
            tasks = SHARDS["SOURCE_GROUPS"]
            require(flow["argv"][:2] == ["make", "-j2"] and
                    sorted(flow["argv"][2:]) == sorted(tasks["quality"])
                    and len(set(flow["argv"][2:])) == len(flow["argv"]) - 2,
                    "missing or repeated source quality task")
            require(set(tasks) == {"quality", "frontend"} and "lint-typecheck" in tasks["quality"]
                    and tasks.get("frontend") == ("lint-typecheck-projects",), "missing typed quality owner")
            data["argv"] = [*flow["argv"][:2], *tasks[group], "KEEL_CI_QUALITY_PART=" + group]
            data["description"] = "Run the assigned source checks: " + ", ".join(tasks[group]) + "."
        if name == "migration-and-seed":
            require(flow["argv"] == ["python3", "-I", "scripts/pilot_native.py", "migration-seed"],
                    "review the canonical migration command")
            data["argv"] = [*flow["argv"], "--shard", group]
            data["sources"].extend(["scripts/pilot_native.py", "scripts/ci-browser-seed.ts"])
            if group in SHARDS["FAST_SEED"]:
                data["description"] = "Replay each local D1 migration and the synthetic browser seed on one binding."
                data["runtime"] = dict(flow["runtime"],
                    launch="Run each ordered SQL batch on a fresh local Wrangler binding, close it and verify readback.",
                    health="Require a sealed seed and matching schema and rows from the separate full CLI replay.")
        if name == "build-and-entry-budget":
            require(flow["argv"] == ["make", "build"], "review the complete build command")
            if group == "checks":
                # A negative filter also includes the workspace root, whose
                # build would recurse over every package a second time.
                require(json.loads((ROOT / "package.json").read_bytes())["name"] == "keel"
                        and json.loads((ROOT / "apps/web/package.json").read_bytes())["name"] == "@keel/web",
                        "review workspace build ownership")
                data["argv"] = ["pnpm", "-r", "--filter", "!keel", "--filter", "!@keel/web", "build"]
                data["description"] = "Build every non-web workspace, including the API deployment dry run."
            else:
                require(group in BROWSER_GROUPS, "unexpected web build owner")
                data["argv"] = ["python3", "-I", "scripts/ci-disposable-linux.py", "--build-browser", group]
                data["sources"].extend(["scripts/ci-disposable-linux.py", "scripts/ci-web-build.py",
                                        "scripts/ci-pdf-images.py", "scripts/check-web-entry-budget.mjs"])
                data["description"] = "Verify production assets against a clean build and check the entry budget."
        if name == PREFLIGHT:
            require(flow["argv"] == ["python3", "-I", "scripts/pilot_native.py", "preflight"],
                    "review changes to preflight ownership")
            data["argv"] = [*flow["argv"], "--shard", group]
            data["description"] = "Run the strict cases and every Python probe except the live Chromium guard."
        if name in (UNIT, BROWSER):
            original = "vitest-main" if name == UNIT else "playwright-prepared"
            require(flow["argv"] == ["python3", "-I", "scripts/pilot_native.py", original],
                    "review changes to the partitioned runner")
            runner = "vitest" if name == UNIT and group != "units" else original
            data["argv"] = [*flow["argv"][:-1], runner, "--shard", group]
            data["description"] = f"Run and account for the {group} partition of {name}."
            if name == BROWSER:
                data["sources"].extend(["scripts/ci-disposable-linux.py", "scripts/pilot_native.py",
                                        "playwright.config.ts", "scripts/browser-test-provision.ts"])
                data["description"] = "Verify Chromium before starting test workers. " + data["description"]
                if group == SHARDS["PYTHON_GUARD_HOST"]:
                    data["description"] += " Also require the isolated live Python mock API guard."
            data["runtime"] = dict(flow["runtime"],
                launch="Run the committed shard with its own disposable runtime and isolated synthetic state.",
                health="Match every assigned case to the registry and reviewed platform exclusions.")
        if name in ("pdf-sandbox-build", "provider-document-runtime", "pdf-isolation"):
            data["sources"].extend(["scripts/test-support/ci-pdf-images.ts", "scripts/ci-pdf-images.py"])
        if name == "pdf-sandbox-build":
            require(flow["argv"] == ["make", "pdf-sandbox-build"], "review the PDF build command")
            data["argv"] = ["python3", "-I", "scripts/ci-pdf-capture.py", "--stage"]
            data["sources"].append("scripts/ci-pdf-capture.py")
            data["description"] = "Stage the daily reader, probe and scanner for the required live clean preflight."
            data["runtime"] = dict(flow["runtime"],
                launch="Build fresh images or load the exact same-day archive on the attested rootless engine.",
                health="Stage private candidate digests exclusively for the following Chromium capture.",
                cleanup="Remove temporary files, wait for staging helpers to exit and leave candidate configs only on this disposable runner.")
        if name == "provider-document-runtime":
            require(flow["argv"] == ["make", "provider-document-runtime-verify"] and
                    local == ["pdf-sandbox-build"], "capture requires the staged sandbox")
            data["argv"] = ["python3", "-I", "scripts/ci-pdf-capture.py"]
            data["description"] = "Prove real Chromium capture, clean scan and exact extraction of the 512-stream PDF."
            data["sources"].extend(["scripts/ci-pdf-capture.py", "scripts/provider-document-runtime-verify.ts",
                                    "scripts/test-support/scanner-documents.ts"])
            data["runtime"] = dict(flow["runtime"], cleanup=(
                "Wait for Node and any adopted descendants in the original process group. "
                "The native verifier independently checks group cleanup before isolation."))
        if name == "pdf-isolation":
            require(flow["argv"] == ["make", "pdf-sandbox-verify"], "review the PDF proof command")
            if group == "pdf":
                require(local == ["pdf-sandbox-build", "provider-document-runtime"],
                        "document probes require a staged sandbox and its 512-stream clean capture")
            flag = "--ci-deadlines" if group == "deadlines" else "--ci-documents"
            data["argv"] = ["node", "--import", "tsx", "scripts/pdf-sandbox-verify.ts", flag]
            data["sources"].append("scripts/pdf-sandbox-verify.ts")
            if group == "deadlines":
                data["description"] = "Run the real timeout and orphan watchdog on independent rootless engines."
                data["runtime"] = dict(flow["runtime"],
                    launch="Build or load the daily probe and verify its exact image on two isolated rootless sockets.",
                    health="Require the production timeout, independent watchdog, kernel attestation and cleanup.")
            else:
                data["description"] = "Exercise caller death, scanner, extraction and kernel boundaries."
        flows.append(data)
    require([f["id"] for f in flows] == list(ids), "missing or reordered native flow")
    rule = dict(id=group, description="Run every assigned native flow for the complete gate.",
                sources=[master], flows=list(ids))
    return {config_path(group): dict(config, project=project),
            Path(path): dict(schema_version=1, flows=flows, requirements=[rule], execution=mapping["execution"])}


def check_maps(sync=False):
    config = json.loads((ROOT / PILOT["CONFIG"]).read_bytes())
    mapping = json.loads((ROOT / config["project"]["verification"]).read_bytes())
    require(SHARDS["PYTHON_GUARD_HOST"] in SHARDS["FAST_SEED"]
            and BROWSER in GROUPS[SHARDS["PYTHON_GUARD_HOST"]], "missing mandatory live Python guard owner")
    assigned = [name for ids in GROUPS.values() for name in ids]
    expected = [f["id"] for f in mapping["flows"]]
    require(tuple(GROUPS) == SHARDS["GROUP_NAMES"] and len(expected) == len(set(expected))
            and set(assigned) == set(expected) and all(
                assigned.count(name) == (len(UNIT_GROUPS) if name == UNIT else
                                         len(BROWSER_GROUPS) if name == BROWSER else
                                         len(SHARDS["FAST_SEED"]) + 1 if name == "migration-and-seed" else
                                         len(BROWSER_GROUPS) + 1 if name == "build-and-entry-budget" else
                                         len(SHARDS["FAST_SEED"]) if name in BROWSER_SETUP else
                                         len(SHARDS["SOURCE_GROUPS"]) if name == "source-quality" else
                                         2 if name == "pdf-isolation" else 1)
                for name in expected), "incomplete native partition")
    for group in GROUPS:
        for path, data in projection(config, mapping, group).items():
            actual = ROOT / path
            if sync:
                actual.parent.mkdir(exist_ok=True)
                actual.write_text(json.dumps(data, indent=2) + "\n")
            require(json.dumps(json.loads(actual.read_bytes()), sort_keys=True) == json.dumps(data, sort_keys=True),
                    f"stale native plan {path}")
    return config


def load_pinned_helper(config):
    PILOT["require_unfiltered_environment"]()
    env = PILOT["git_environment"]()
    os.environ.clear()
    os.environ.update(env)
    source = Path(os.environ["TUGLING_PILOT_SOURCE"]).resolve(strict=True)
    require(ROOT != source and ROOT not in source.parents and source not in ROOT.parents,
            "separate pinned checkout required")
    helper = PILOT["validate_source"](source, config["tugling"]["revision"])
    return helper, source, runpy.run_path(str(helper))


def check_master(pinned, source, revision):
    master = pinned["validate_project"](root=ROOT, config_path=Path(PILOT["CONFIG"]),
                                        source_root=source, source_mode="pinned")
    require(master["status"] == "PASS" and master["project_revision"] == revision
            and master["verification_budget_seconds"] == 900
            and set(pinned["required_flow_ids"](master["verification"])) ==
            {name for ids in GROUPS.values() for name in ids}, "incomplete master contract")
    return master


def command(helper, source, group):
    args = PILOT["helper_command"](helper, source, "required")
    args[args.index("--config") + 1] = str(config_path(group))
    return args


def check_group(validate, source, group, evidence, directory=None):
    # Reuse only the already authenticated helper module. Every call reads
    # its own receipt and revalidates the project, pin and required evidence.
    if directory is None:
        TRANSPORT["write_receipt"](evidence)
        relative = TRANSPORT["RECEIPT"]
    else:
        path = directory / f"{group}.json"
        with path.open("x") as stream:
            json.dump(evidence, stream, allow_nan=False)
        relative = path.relative_to(ROOT).as_posix()
    report = validate(root=ROOT, config_path=config_path(group), source_root=source,
                      source_mode="pinned", check_required_evidence=relative)
    proof = report["flow_verification"]
    require(report["status"] == "PASS" and proof["state"] == "REQUIRED_PASS"
            and proof["evidence"] == evidence, "invalid required group receipt")


def check_groups(pinned, source, groups, revision):
    # Join every checker before removing its private input, including on failure.
    parent = (ROOT / TRANSPORT["RECEIPT"]).parent
    require(parent.resolve() == parent, "unsafe receipt directory")
    parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.TemporaryDirectory(dir=parent, prefix="checks-") as directory:
        with ThreadPoolExecutor(max_workers=3) as pool:
            # The master reads the complete source inventory independently of
            # the group receipts. It shares their worker limit and must pass.
            master = pool.submit(check_master, pinned, source, revision)
            pending = [pool.submit(check_group, pinned["validate_project"], source, g,
                                   groups[g], Path(directory)) for g in groups]
            for task in pending:
                task.result()
            return master.result()


def native_runner_seconds(groups):
    # Concurrent flows on a single host occupy that host just once.
    return sum((datetime.fromisoformat(e["finished_at"]) - datetime.fromisoformat(e["started_at"])).total_seconds()
               for e in groups.values())


def verify_window(groups, master, *, omitted=frozenset(), scoped=False):
    require(set(groups) == set(GROUPS) - omitted, "missing required group")
    require((SHARDS["CLI_SEED"] in omitted) == scoped, "wrong CLI replay scope")
    limits = {f["id"]: f["timeout_seconds"] for f in master["verification"]["flows"]}
    for name, evidence in groups.items():
        if name in ("pdf", "deadlines"):
            duration = (datetime.fromisoformat(evidence["finished_at"]) -
                        datetime.fromisoformat(evidence["started_at"])).total_seconds()
            require(0 < duration <= PDF_GROUP_LIMIT, "PDF group deadline exceeded")
        expected = list(GROUPS[name])
        require(evidence["requested_flows"] == expected
                and [row["id"] for row in evidence["results"]] == expected
                and all(row["duration_seconds"] <= limits[row["id"]] for row in evidence["results"]),
                "wrong flow membership or command deadline exceeded")
    # Include skew between VMs in the original browser wall-clock budget.
    windows = []
    require(not omitted.intersection(BROWSER_GROUPS) or
            (scoped and omitted.intersection(BROWSER_GROUPS) == SHARDS["MOCK_HOSTS"]),
            "invalid browser omissions")
    for group in BROWSER_GROUPS:
        if group in omitted:
            continue
        evidence = groups[group]
        row = next(r for r in evidence["results"] if r["id"] == BROWSER)
        origin = datetime.fromisoformat(evidence["started_at"])
        windows.append((origin + timedelta(seconds=row["started_offset_seconds"]),
                        origin + timedelta(seconds=row["finished_offset_seconds"])))
    span = (max(end for _, end in windows) - min(start for start, _ in windows)).total_seconds()
    require(0 < span <= limits[BROWSER], "combined browser deadline exceeded")
    start = min(datetime.fromisoformat(e["started_at"]) for e in groups.values())
    end = max(datetime.fromisoformat(e["finished_at"]) for e in groups.values())
    elapsed = (end - start).total_seconds()
    require(0 < elapsed <= master["verification_budget_seconds"], "combined native deadline exceeded")
    return elapsed


def verify_databases(receipts, *, scoped=False, reference=None):
    canonical = SHARDS["CLI_SEED"]
    seeds = {canonical, *SHARDS["FAST_SEED"]}
    require(canonical == "replay" and set(SHARDS["FAST_SEED"]) == set(BROWSER_GROUPS) - SHARDS["MOCK_HOSTS"] and seeds == {
        group for group, flows in GROUPS.items() if "migration-and-seed" in flows
    }, "missing canonical migration owner")
    if scoped:
        require(canonical not in receipts, "unexpected CLI result in scoped verification")
        seeds.remove(canonical)
    else:
        actual = receipts.get(canonical, {}).get("database")
        require(reference is None or actual == reference, "canonical CLI reference changed")
        reference = actual
    require(isinstance(reference, str) and re.fullmatch(r"[0-9a-f]{64}", reference)
            and all(receipts[group].get("database") == reference for group in seeds),
            "browser databases disagree with the canonical CLI replay")


def verify_web_builds(receipts):
    hosts = set(receipts).intersection(BROWSER_GROUPS)
    owner = WEB["BUILDER"]
    expected = receipts.get(owner, {}).get("web")
    require(isinstance(expected, str) and re.fullmatch(r"[0-9a-f]{64}", expected)
            and receipts[owner].get("restored") is False, "missing clean web build")
    for name in hosts:
        require(receipts[name].get("web") == expected and type(receipts[name].get("restored")) is bool,
                "browser assets differ from the clean production build")


def run(group, helper, source, validate):
    local = ROOT / ".tugling/local"
    local.mkdir(parents=True, exist_ok=True)
    require(local.resolve() == local, "invalid output directory")
    report = local / "pilot-required.json"
    with report.open("x") as output:
        subprocess.run(command(helper, source, group), cwd=ROOT, check=True, stdout=output)
    evidence = json.loads(report.read_bytes())["flow_verification"]["evidence"]
    check_group(validate, source, group, evidence)
    receipt = {"evidence": evidence}
    if group in BROWSER_GROUPS:
        before = json.loads((local / "web-build.json").read_bytes())
        require(before["web"] == WEB["fingerprint"](WEB["DIST"]), "production assets changed during browser checks")
        receipt.update(web=before["web"], restored=before["restored"])
        if group == WEB["BUILDER"]:
            require(before["restored"] is False, "clean web build required before export")
            WEB["CACHE"]["output"]("web", before["web"])
        print(f"Production web build {receipt['web']} restored={receipt['restored']}", flush=True)
    if group in WEB_UNITS or group in ("upgrades", "scale"):
        # Derive the flag from the actual validated cases, never from job inputs.
        native = runpy.run_path(str(ROOT / "scripts/pilot_native.py"))
        raw = native["read_vitest_artifact"](native["ARTIFACTS"] / "vitest.json")
        if group == "upgrades":
            receipt["historical_0089"] = native["historical_results"](json.loads(raw))
        elif group == "scale":
            receipt["compiler_fixtures"] = native["compiler_results"](json.loads(raw))
        else:
            # A web subset must never be accepted in place of a normal
            # shard. Bind both paths to the identities in the actual report.
            impact = runpy.run_path(str(ROOT / "scripts/ci-impact.py"))
            receipt["unit_ids"] = impact["digest"](sorted(
                case for case, _ in native["vitest_cases"](json.loads(raw))))
    if "migration-and-seed" in GROUPS[group]:
        receipt["database"] = (local / "pilot/browser-db.sha256").read_text()
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        print("receipt=" + TRANSPORT["encode_receipt"](receipt), file=output)


def group_receipts(jobs, *, forwarded, omitted=frozenset()):
    # A reusable workflow exposes its jobs context, including the skipped
    # single-host coordinator. The release coordinator sees only its needs.
    if forwarded and "required" in jobs:
        require(jobs["required"]["result"] == "skipped", "unexpected coordinator result")
        jobs = {key: job for key, job in jobs.items() if key != "required"}
    require(set(jobs) == set(GROUPS) and all(
        job["result"] == ("skipped" if name in omitted else "success")
        and (name not in omitted or not job.get("outputs", {}).get("receipt"))
        for name, job in jobs.items()), "unexpected runner result or skipped group")
    return {g: TRANSPORT["decode_receipt"](jobs[g]["outputs"]["receipt"]) for g in GROUPS if g not in omitted}


def application_scope(env):
    impact = runpy.run_path(str(ROOT / "scripts/ci-impact.py"))
    plan = impact["context"](env)
    profile = env["APPLICATION"]
    require(profile in impact["DISTRIBUTED"] and profile == plan["profile"]
            and re.fullmatch(r"[1-9][0-9]{0,19}/[1-9][0-9]{0,19}", env["ANCHOR"]),
            "unverified application scope")
    omitted = impact["DISTRIBUTED"][profile]
    if "upgrades" not in omitted:
        plan["historical_0089"] = impact["needs_historical_upgrade"](profile, plan["changes"])
    return dict(plan, baseline=env["ANCHOR"], omitted=sorted(omitted)), omitted


def verify_upgrade_coverage(receipts, scope):
    if scope and "upgrades" in scope["omitted"]:
        require("upgrades" not in receipts, "unexpected upgrade receipt")
        return
    expected = scope["historical_0089"] if scope else True
    require(receipts["upgrades"].get("historical_0089") is expected,
            "missing or mismatched historical upgrade coverage")


def verify_unit_coverage(receipts, scope):
    native = runpy.run_path(str(ROOT / "scripts/pilot_native.py"))
    impact = runpy.run_path(str(ROOT / "scripts/ci-impact.py"))
    inventory = json.loads(native["INVENTORY"].read_bytes())
    strict = native["STRICT_VITEST_FILES"]
    if scope and scope["profile"] in impact["WEB_PROFILES"]:
        require("scale" not in receipts and "units" not in receipts, "unexpected web unit host")
        shards = impact["web_unit_shards"](scope["profile"], inventory, strict)
        files = {case.partition(" :: ")[0] for shard in shards.values() for case in shard["vitest"]}
        require(sorted(files) == scope["tests"],
                "web coverage differs from verified selection")
    else:
        require(receipts["scale"].get("compiler_fixtures") is (scope is None),
                "missing or mismatched compiler fixture coverage")
        shards = SHARDS["unit_shards"](inventory, strict)
    require(WEB_UNITS.intersection(receipts) == WEB_UNITS.intersection(shards) and all(
        receipts[name].get("unit_ids") == impact["digest"](sorted(shards[name]["vitest"]))
        for name in WEB_UNITS.intersection(shards)), "missing or mismatched unit coverage")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("sync", "validate", "publish", "publish-pr", "check", *GROUPS))
    mode = parser.parse_args().mode
    config = check_maps(mode == "sync")
    if mode == "sync":
        return
    helper, source, pinned = load_pinned_helper(config)
    revision = os.environ["GITHUB_SHA"]
    if mode == "validate" or mode in GROUPS:
        # Producers still validate the master before executing any command.
        check_master(pinned, source, revision)
    if mode == "validate":
        return
    require(os.environ.get("GITHUB_ACTIONS") == "true" and sys.platform == "linux"
            and os.uname().machine == "x86_64", "native Linux required")
    if mode in GROUPS:
        require(os.environ["KEEL_SCREENSHOT_MODE"] == "canonical", "canonical renderer required")
        run(mode, helper, source, pinned["validate_project"])
        return
    publishing = mode in ("publish", "publish-pr")
    scope = None
    omitted = frozenset()
    if publishing:
        if os.environ.get("APPLICATION"):
            scope, omitted = application_scope(os.environ)
        else:
            require(not os.environ.get("ANCHOR"), "unexpected scoped baseline")
        receipts = group_receipts(json.loads(os.environ["NATIVE_JOBS"]), forwarded=mode == "publish-pr",
                                  omitted=omitted)
    else:
        receipt = os.environ["NATIVE_RECEIPT"]
        require(receipt.startswith(PREFIX), "wrong receipt kind")
        receipts = TRANSPORT["decode_receipt"](receipt[len(PREFIX):])
    verify_upgrade_coverage(receipts, scope)
    verify_unit_coverage(receipts, scope)
    groups = {name: data["evidence"] for name, data in receipts.items()}
    reference = runpy.run_path(str(ROOT / "scripts/ci-impact.py"))["seed_reference"]()
    verify_databases(receipts, scoped=bool(scope), reference=reference)
    verify_web_builds(receipts)
    master = check_groups(pinned, source, groups, revision)
    elapsed = verify_window(groups, master, omitted=omitted, scoped=bool(scope))
    if scope:
        scope["seed_reference"] = reference
    if publishing:
        packet = dict(scope=scope, receipts=receipts) if scope else receipts
        prefix = "application-v1." if scope else PREFIX
        TRANSPORT["write_receipt"](packet)
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print("receipt=" + prefix + TRANSPORT["encode_receipt"](packet), file=output)
    title = f"Scoped {scope['profile']} checks (omitted {', '.join(sorted(omitted))})" if scope else "All native checks"
    lines = [f"## {title} passed at `{master['project_revision']}` in {elapsed:.1f}s",
             "", f"Native execution occupied {native_runner_seconds(groups):.1f} runner-seconds "
             f"across {len(groups)} hosts, excluding setup and teardown.",
             "", "| Runner | Flow | Seconds |", "| --- | --- | ---: |"]
    for group, evidence in groups.items():
        lines.extend(f"| {group} | {r['id']} | {r['duration_seconds']:.1f} |" for r in evidence["results"])
    if scope and scope.get("historical_0089") is False:
        lines += ["", "Historical 0089 comparison omitted. Compact D1 regression and registered upgrades required."]
    if (mode == "publish-pr" and os.environ.get("GITHUB_JOB") == "complete"
            and os.environ.get("GITHUB_EVENT_NAME") == "pull_request"):
        # All four consumers still independently verify the receipt. Only
        # one reports diagnostics, with no GitHub reads on the critical path.
        try:
            performance = runpy.run_path(str(ROOT / "scripts/ci-performance.py"))
            signals = performance["native_signals"](groups, elapsed, scope is not None)
        except (OSError, KeyError, ValueError, TypeError):
            signals = []
            print("::warning::CI timing observations unavailable.")
        if signals:
            lines += ["", "### Timing observations", "",
                      "Single-run lower bounds. Confirm against completed PRs before changing coverage.",
                      *[f"- {signal}" for signal in signals]]
            print("::notice title=CI timing observation::" + signals[0])
    if not scope:
        # Lower bounds only. The completed run also includes provisioning,
        # cleanup, orchestration and independent consumers.
        occupied = native_runner_seconds(groups)
        if elapsed >= 120 or occupied >= 1000:
            lines += ["", "Native work alone reaches the full PR limits of 120 seconds or "
                      "1,000 runner-seconds. Inspect the slowest flows before adding runners."]
    print("\n".join(lines))
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as output:
        print("\n".join(lines), file=output)


if __name__ == "__main__":
    main()

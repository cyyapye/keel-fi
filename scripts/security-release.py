"""Unactivated producer/reviewer/consumer adapter for exact security release scans.

The authenticated GitHub reader and private evidence reader are injected by the
trusted caller. No CLI, workflow caller, uploader or deployment capability is
installed. Missing activation, provenance, private bytes or current-base proof
fails before a result is returned. Existing publication gates remain separate.
"""
from datetime import datetime, timezone
import json
from pathlib import Path
import runpy

REVIEW = runpy.run_path(str(Path(__file__).with_name("security-review.py")))
IMAGES = runpy.run_path(str(Path(__file__).with_name("security-images.py")))
require = REVIEW["require"]
WORKFLOW = ".github/workflows/security-release.yml"
GATE = "Require admitted security revision"


def validate_context(context):
    require(set(context) == {"run", "attempt", "purpose", "sha", "base", "candidate", "workflow", "workflow_sha", "ref", "job"}
            and type(context["run"]) is int and context["run"] > 0
            and type(context["attempt"]) is int and context["attempt"] == 1
            and context["purpose"] in ("candidate", "merged") and context["workflow"] == WORKFLOW
            and context["job"] in ("containers", "reproduction")
            and all(isinstance(context[k], str) and REVIEW["SHA"].fullmatch(context[k])
                    for k in ("sha", "base", "candidate", "workflow_sha")), "invalid release context")
    require((context["purpose"] == "candidate" and context["candidate"] == context["sha"]
             and REVIEW["re"].fullmatch(r"refs/pull/[1-9][0-9]*/head", context["ref"]))
            or (context["purpose"] == "merged" and context["ref"] == "refs/heads/main"), "wrong release ref")


def producer(env, event, source_sha, base, candidate, purpose):
    """Record only GitHub's execution context, never PR text or a supplied actor."""
    require(purpose in ("candidate", "merged") and all(REVIEW["SHA"].fullmatch(s) for s in
                (source_sha, base, candidate, env["GITHUB_WORKFLOW_SHA"])), "invalid producer revision")
    require(env["GITHUB_ACTIONS"] == "true" and env["GITHUB_REPOSITORY"] == REVIEW["REPO"]
            and env["GITHUB_RUN_ATTEMPT"] == "1"
            and env["GITHUB_EVENT_NAME"] == ("pull_request" if purpose == "candidate" else "push")
            and env["GITHUB_WORKFLOW_REF"].startswith(REVIEW["REPO"] + "/" + WORKFLOW + "@"),
            "unadmitted release producer")
    run = int(env["GITHUB_RUN_ID"])
    require(run > 0 and str(run) == env["GITHUB_RUN_ID"], "invalid producer run")
    if purpose == "merged":
        require(env["GITHUB_REF"] == "refs/heads/main" and env["GITHUB_SHA"] == source_sha
                and event["before"] == base and event["after"] == source_sha, "merged producer must be exact main push")
        ref = env["GITHUB_REF"]
    else:
        pr = event["pull_request"]
        require(type(event["number"]) is int and event["number"] > 0 and source_sha == candidate == pr["head"]["sha"]
                and pr["base"]["sha"] == base and pr["head"]["repo"]["full_name"] == REVIEW["REPO"]
                and pr["base"]["repo"]["full_name"] == REVIEW["REPO"] and pr["base"]["ref"] == "main"
                and env["GITHUB_REF"] == f'refs/pull/{event["number"]}/merge', "candidate producer must scan same-repo PR head")
        ref = f'refs/pull/{event["number"]}/head'
    context = dict(run=run, attempt=1, purpose=purpose, sha=source_sha, base=base, candidate=candidate,
                   workflow=WORKFLOW, workflow_sha=env["GITHUB_WORKFLOW_SHA"], ref=ref, job=env["GITHUB_JOB"])
    validate_context(context)
    return context


def seal_private(capture_path, context):
    """Producer seals a complete capture locally; transport must retain these bytes."""
    validate_context(context)
    capture = IMAGES["load_capture"](capture_path)
    require(capture["source_sha"] == context["sha"], "capture source differs from producer")
    payload = dict(schema=1, producer=context, capture_id=capture["capture_id"], capture_sha256=IMAGES["digest"](capture_path))
    target = capture_path.parent / "producer.json"
    with target.open("x") as output:
        json.dump(payload, output, sort_keys=True)
        output.write("\n")
    return payload


def seal_reproduction(original_path, reproduced_path):
    require(original_path.parent.parent == reproduced_path.parent.parent
            and original_path.parent != reproduced_path.parent
            and REVIEW["re"].fullmatch(r"scan-[a-f0-9]{32}", reproduced_path.parent.name), "invalid reproduction pair")
    original, reproduced = IMAGES["load_capture"](original_path), IMAGES["load_capture"](reproduced_path)
    producer_file = IMAGES["regular"](original_path.parent / "producer.json", 4096)
    context = json.loads(producer_file.read_bytes())["producer"]
    require(context["job"] == "containers" and original["capture_id"] != reproduced["capture_id"], "reused capture")
    sealed_capture(original_path, context)
    sealed_capture(reproduced_path, context | {"job": "reproduction"})
    drift = IMAGES["compare"](original, reproduced)
    reference = dict(original_receipt_sha256=IMAGES["digest"](original_path),
                     reproduction_receipt_sha256=IMAGES["digest"](reproduced_path),
                     reproduction_directory=reproduced_path.parent.name)
    for name, value in (("drift.json", drift), ("reproduction-source.json", reference)):
        with (original_path.parent / name).open("x") as output:
            json.dump(value, output, sort_keys=True)
            output.write("\n")
    return drift


def sealed_capture(capture_path, expected):
    capture_path = IMAGES["regular"](Path(capture_path), 64 * 1024)
    validate_context(expected)
    seal = IMAGES["regular"](capture_path.parent / "producer.json", 4096)
    payload = json.loads(seal.read_bytes())
    require(payload["schema"] == 1 and payload["producer"] == expected
            and payload["capture_sha256"] == IMAGES["digest"](capture_path), "private producer mismatch")
    capture = IMAGES["load_capture"](capture_path)
    require(capture["source_sha"] == expected["sha"] and payload["capture_id"] == capture["capture_id"], "wrong private source or invocation")
    return capture


def reproduction_jobs(original, reproduced, expected):
    for job, name in ((original, "Scan development and PDF images"), (reproduced, "Reproduce private image findings")):
        require(isinstance(job, dict) and job["name"] == name and job["run_id"] == expected["run"]
                and job["head_sha"] == expected["sha"] and type(job["run_attempt"]) is int and job["run_attempt"] == 1
                and job["status"] == "completed" and job["conclusion"] == "success"
                and type(job["runner_id"]) is int and job["runner_id"] > 0
                and job["labels"] == ["ubuntu-24.04"] and job["runner_group_name"] == "GitHub Actions",
                "missing isolated reproduction job")
        gates = [step for step in job["steps"] if step["name"] == GATE]
        require(len(gates) == 1 and gates[0]["conclusion"] == "success", "failed reproduction admission")
    require(original["id"] != reproduced["id"] and original["runner_id"] != reproduced["runner_id"],
            "reproduction reused scan runner")


def authenticated_capture(path, expected, job, attestations):
    """Attestations come only from the trusted private reader, never bundle files.

    The uninstalled transport must authenticate job-scoped producer identity and
    retain this digest at upload time. Local producer.json is not that proof.
    """
    require(isinstance(job, dict) and type(job["id"]) is int and job["id"] > 0
            and type(job["runner_id"]) is int and job["runner_id"] > 0,
            "missing authenticated capture job")
    capture = sealed_capture(path, expected)
    required = dict(run=expected["run"], attempt=1, job_id=job["id"], runner_id=job["runner_id"],
                    job=expected["job"], sha=expected["sha"], capture_id=capture["capture_id"],
                    receipt_sha256=IMAGES["digest"](path))
    require(isinstance(attestations, list) and attestations.count(required) == 1
            and len(attestations) <= 2, "missing authenticated private capture commitment")
    return capture


def private_result(capture_path, expected, *, attestations=None, scan_job=None, reproduction_job=None):
    """The caller must retrieve these bytes through its authenticated private transport."""
    capture_path = Path(capture_path)
    capture = authenticated_capture(capture_path, expected, scan_job, attestations)
    require(not any(item["counts"]["urgent"] for item in capture["images"].values()), "urgent image finding")
    require(not any(item["counts"].get("unknown_fix") for item in capture["images"].values()),
            "severe image finding with unknown fix status")
    # A complete scan with lower-severity findings is not a completed reproduction.
    if any(item["counts"]["total"] for item in capture["images"].values()):
        reproduction_jobs(scan_job, reproduction_job, expected)
        original_path = capture_path.parent / "reproduction-source.json"
        drift_path = IMAGES["regular"](capture_path.parent / "drift.json", 4096)
        reference = json.loads(IMAGES["regular"](original_path, 4096).read_bytes())
        require(reference["original_receipt_sha256"] == IMAGES["digest"](capture_path), "wrong reproduction reference")
        drift = json.loads(drift_path.read_bytes())
        require(set(drift) == set(IMAGES["TARGETS"]) and all(
            set(item) == {"image_changed", "packages_changed", "findings_changed"}
            and all(value is False for value in item.values()) for item in drift.values()), "unresolved image drift")
        # Independently read back the retained reproduction rather than trusting
        # the drift file's booleans. The transport supplies a sibling directory.
        name = reference["reproduction_directory"]
        require(REVIEW["re"].fullmatch(r"scan-[a-f0-9]{32}", name) and name != capture_path.parent.name,
                "unsafe or reused reproduction path")
        path = capture_path.parent.parent / name / "receipt.json"
        reproduced = authenticated_capture(path, expected | {"job": "reproduction"}, reproduction_job, attestations)
        require(IMAGES["digest"](path) == reference["reproduction_receipt_sha256"], "reproduction receipt changed")
        require(reproduced["capture_id"] != capture["capture_id"], "replayed capture invocation")
        require(IMAGES["compare"](capture, reproduced) == drift, "substituted reproduction")
    return capture


def verify_scan(read, read_private, expected, now):
    """Consume fresh authenticated public evidence and corresponding private bytes."""
    validate_context(expected)
    require(expected["job"] == "containers", "release must consume original scan")
    run = read(REVIEW["ROOT"] + f'/actions/runs/{expected["run"]}')
    require(type(run["id"]) is int and run["id"] == expected["run"]
            and type(run["run_attempt"]) is int and run["run_attempt"] == 1
            and run["repository"]["full_name"] == REVIEW["REPO"] and run["repository"]["private"] is False
            and run["path"] == WORKFLOW and run["head_sha"] == expected["sha"]
            and run["event"] == ("pull_request" if expected["purpose"] == "candidate" else "push")
            and run["status"] == "completed" and run["conclusion"] == "success", "wrong release scan")
    require(0 <= (now - REVIEW["stamp"](run["created_at"])).total_seconds() <= 2 * 60 * 60
            and REVIEW["stamp"](run["created_at"]) <= REVIEW["stamp"](run["updated_at"]) <= now,
            "stale release scan")
    if expected["purpose"] == "merged":
        require(run["head_branch"] == "main", "wrong merged branch")
    jobs = read(REVIEW["ROOT"] + f'/actions/runs/{expected["run"]}/attempts/1/jobs?per_page=100')
    rows = REVIEW["page"](jobs, "jobs")
    scan_rows = [j for j in rows if j["name"] in REVIEW["JOBS"]]
    reproduced = [j for j in rows if j["name"] == "Reproduce private image findings"]
    require(len(scan_rows) == 5 and {j["name"] for j in scan_rows} == set(REVIEW["JOBS"])
            and len(reproduced) <= 1 and len(scan_rows) + len(reproduced) == len(rows), "incomplete release jobs")
    for job in scan_rows:
        gates = [s for s in job["steps"] if s["name"] == GATE]
        require(job["run_id"] == run["id"] and job["head_sha"] == expected["sha"]
                and type(job["run_attempt"]) is int and job["run_attempt"] == 1
                and job["status"] == "completed" and job["conclusion"] == "success"
                and len(gates) == 1 and gates[0]["conclusion"] == "success",
                "failed release job admission")
    # Workflow content is obtained by immutable object SHA, separately from PR text.
    workflow = read(REVIEW["ROOT"] + "/contents/" + WORKFLOW + "?ref=" + expected["workflow_sha"])
    actual = read(REVIEW["ROOT"] + "/contents/" + WORKFLOW + "?ref=" + expected["sha"])
    base_workflow = read(REVIEW["ROOT"] + "/contents/" + WORKFLOW + "?ref=" + expected["base"])
    require(workflow["type"] == actual["type"] == "file" and REVIEW["SHA"].fullmatch(workflow["sha"])
            and base_workflow["type"] == "file" and workflow["sha"] == actual["sha"] == base_workflow["sha"],
            "release workflow changed")
    snapshot = dict(runs=dict(total_count=1, workflow_runs=[run]), variables=dict(total_count=0, variables=[]))
    # GitHub's code scanning REST API uses the PR merge ref for lookup.
    # The analysis must still have the exact scanned candidate commit.
    analysis_ref = expected["ref"].removesuffix("/head") + "/merge" if expected["purpose"] == "candidate" else expected["ref"]
    for name, endpoint in (("analyses", f"code-scanning/analyses?ref={analysis_ref}&per_page=100"),
                           ("codeql_open", f"code-scanning/alerts?state=open&ref={analysis_ref}&per_page=100"),
                           ("dependabot_open", "dependabot/alerts?state=open&per_page=100"),
                           ("dependabot_auto_dismissed", "dependabot/alerts?state=auto_dismissed&per_page=100"),
                           ("updater", "automated-security-fixes")):
        snapshot[name] = read(REVIEW["ROOT"] + "/" + endpoint)
    raw = read(REVIEW["ROOT"] + f'/actions/runs/{run["id"]}/attempts/1/logs', binary=True)
    result = REVIEW["findings"](snapshot, raw, dict(run=run["id"], date=str(now.date()), scanned_sha=expected["sha"],
        purpose=expected["purpose"], workflow=WORKFLOW, analysis_ref=analysis_ref))
    require(result["findings_clear"] is True, "release findings remain")
    bundle = read_private(expected["run"])
    capture = private_result(bundle["capture_path"], expected, attestations=bundle["attestations"],
                             scan_job=next(j for j in scan_rows if j["name"] == "Scan development and PDF images"),
                             reproduction_job=reproduced[0] if reproduced else None)
    require(capture["build_date"] == str(REVIEW["stamp"](run["created_at"]).date())
            and {target: item["counts"] for target, item in capture["images"].items()} == result["images"],
            "private capture differs from workflow results")
    return dict(expected, complete=True, findings_clear=True, private_images_verified=True)


def consume(read, read_private, candidate, merged, now, *, activated=False):
    """No installed caller activates this adapter or uses it to deploy."""
    require(activated is True, "security release integration is not activated")
    require(now.tzinfo is not None and candidate["purpose"] == "candidate" and merged["purpose"] == "merged",
            "invalid release contexts")
    now = now.astimezone(timezone.utc)
    validate_context(candidate)
    validate_context(merged)
    current = read(REVIEW["ROOT"] + "/git/ref/heads/main")["object"]["sha"]
    commit = read(REVIEW["ROOT"] + "/commits/" + merged["sha"])
    require(current == merged["sha"] and commit["sha"] == merged["sha"] and len(commit["parents"]) == 1,
            "merged revision is not current single-parent main")
    candidate_commit = read(REVIEW["ROOT"] + "/commits/" + candidate["sha"])
    require(candidate_commit["sha"] == candidate["sha"]
            and candidate_commit["commit"]["tree"]["sha"] == commit["commit"]["tree"]["sha"],
            "merged tree differs from verified candidate")
    left = verify_scan(read, read_private, candidate, now)
    right = verify_scan(read, read_private, merged, now)
    result = REVIEW["release_binding"](left, right, head=candidate["sha"], base=candidate["base"],
        current_base=commit["parents"][0]["sha"], merge_sha=merged["sha"], merge_parent=commit["parents"][0]["sha"])
    require(read(REVIEW["ROOT"] + "/git/ref/heads/main")["object"]["sha"] == current, "main advanced during verification")
    return result

"""Collect material UI evidence from one unfiltered make verify."""
import hashlib
import json
import os
from pathlib import Path
import resource
import runpy
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
native = runpy.run_path(str(ROOT / "scripts/pilot_native.py"))
pilot = runpy.run_path(str(ROOT / "scripts/tugling-pilot.py"))


def account(directory, inventory, mode):
    if (directory / "lint").read_text() != "passed\n":
        raise ValueError("missing successful lint stage")
    unit = json.loads((directory / "vitest.json").read_bytes())
    browser = json.loads((directory / "playwright.json").read_bytes())
    if unit["success"] is not True or browser["errors"]:
        raise ValueError("native runner reported errors")
    if (browser.get("kind") != "keel-browser-lanes" or
            [lane["id"] for lane in browser["lanes"]] != list(native["BROWSER_LANES"])):
        raise ValueError("missing or duplicate native browser lane")
    if mode not in {"canonical", "functional"} or any(
        lane["config"]["metadata"]["screenshotMode"] != mode for lane in browser["lanes"]
    ):
        raise ValueError("unexpected renderer")
    for runner, report in (("vitest", unit), ("playwright", browser)):
        observed = native[runner + "_cases"](report)
        native["compare_cases"](runner, observed, inventory)
        if runner == "vitest" and not any(
            name.startswith("scripts/shared-ui-usage.test.ts :: ") and status == "passed"
            for name, status in observed
        ):
            raise ValueError("shared component usage was not verified")
        # The pinned helper hashes the complete command log. Include every
        # executed identity and outcome in it, not machine-specific raw traces.
        print(json.dumps({"runner": runner, "results": observed}, separators=(",", ":")))
    print(f"lint passed, shared usage covered, renderer={mode}, make verify passed")


def main():
    pilot["require_unfiltered_environment"]()
    if os.environ.get("KEEL_UI_REPORTS"):
        raise ValueError("native evidence must use a fresh report directory")
    inventory = native["INVENTORY"].read_bytes()
    print("Reviewed inventory SHA256:", hashlib.sha256(inventory).hexdigest(), flush=True)
    mode = os.environ.get("KEEL_SCREENSHOT_MODE", "canonical" if os.environ.get("CI") else "functional")
    with tempfile.TemporaryDirectory(prefix="keel-ui-checks-") as work:
        start = time.monotonic()
        before = resource.getrusage(resource.RUSAGE_CHILDREN)
        try:
            subprocess.run(["make", "verify"], check=True, cwd=ROOT,
                           env={**os.environ, "KEEL_UI_REPORTS": str(Path(work).resolve())})
        finally:
            # Children share the helper's pipe flags. A nonblocking pipe can
            # truncate a complete case inventory once it exceeds the buffer.
            for stream in (sys.stdout, sys.stderr):
                os.set_blocking(stream.fileno(), True)
        after = resource.getrusage(resource.RUSAGE_CHILDREN)
        print(f"make verify elapsed seconds={time.monotonic() - start:.2f}, "
              f"child CPU seconds={after.ru_utime - before.ru_utime + after.ru_stime - before.ru_stime:.2f}")
        account(Path(work), json.loads(inventory), mode)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as exc:
        sys.exit(f"UI native checks: {exc}")

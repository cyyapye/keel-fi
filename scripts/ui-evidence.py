"""Prepare and validate Keel's local UI reviewer before executing either helper."""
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
git = PILOT["git"]
DESIGN = "plugins/tugling/skills/poteto-mode/scripts/design_evidence.py"


def validate(path, revision):
    contract = PILOT["validate_source"](path, revision)
    design = path / DESIGN
    if (design.resolve() != design or not design.is_file()
            or design.read_bytes() != git(path, "cat-file", "blob", f"{revision}:{DESIGN}")):
        raise ValueError("UI helper differs from the reviewed Git blob")
    return contract


def prepare(source, destination, revision):
    # Fetch only committed objects from a local Git repository. Never touch its
    # working tree, replace an existing checkout, or import the user's cache.
    if not re.fullmatch("[0-9a-f]{40}", revision):
        raise ValueError("expected a pinned Git commit")
    if destination.exists() or destination.is_symlink():
        return validate(destination, revision)
    if not source.is_dir():
        raise ValueError("set TUGLING_LOCAL_REPOSITORY to a local Tugling repository containing the pin")
    with tempfile.TemporaryDirectory(dir=destination.parent, prefix=".keel-ui-") as tmp:
        stage = Path(tmp) / "checkout"
        stage.mkdir()
        git(stage, "init", "-q", "--template=")
        git(stage, "-c", "protocol.allow=never", "-c", "protocol.file.allow=always",
            "fetch", "-q", "--no-tags", "--depth=1", str(source.resolve()), revision)
        git(stage, "checkout", "-q", "--detach", revision)
        validate(stage, revision)
        if destination.exists() or destination.is_symlink():
            raise ValueError("checkout appeared during setup, retry validation")
        stage.rename(destination)
    return validate(destination, revision)


def main():
    configured = os.environ.get("TUGLING_PILOT_SOURCE")
    path = Path(configured or ROOT.parent / "tugling-candidate").absolute()
    if path.is_symlink():
        raise ValueError("use the actual checkout path")
    path = path.resolve()
    if path == ROOT or ROOT in path.parents or path in ROOT.parents:
        raise ValueError("Tugling must be a separate checkout outside Keel")
    pin = json.loads((ROOT / ".tugling/project.json").read_text())["tugling"]["revision"]
    if not configured and not path.exists():
        common = Path(os.fsdecode(git(ROOT, "rev-parse", "--path-format=absolute", "--git-common-dir")).strip())
        source = Path(os.environ.get("TUGLING_LOCAL_REPOSITORY", common.parent.parent / "tugling"))
        contract = prepare(source, path, pin)
    else:
        contract = validate(path, pin)
    env = PILOT["git_environment"]()
    subprocess.run([sys.executable, "-I", contract, "--repo", ROOT, "--source-root", path,
                    "--source-mode", "pinned"], cwd=ROOT, env=env, check=True)
    if len(sys.argv) > 1:
        if sys.argv[1] == "run-checks":
            PILOT["require_unfiltered_environment"]()
        os.execve(sys.executable, [sys.executable, "-I", str(path / DESIGN), "--repo", str(ROOT),
                                   *sys.argv[1:]], env)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        sys.exit(f"UI evidence: {exc}")

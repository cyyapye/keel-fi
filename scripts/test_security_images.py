"""Synthetic process, provenance, resource and private-output tests; no Docker or network."""
from copy import deepcopy
from datetime import date
import hashlib
import io
import json
import os
import fcntl
from pathlib import Path
import runpy
import sys
import signal
import subprocess
import tarfile
import tempfile
import unittest
import time
from unittest.mock import patch

images = runpy.run_path(str(Path(__file__).with_name("security-images.py")))
prove = runpy.run_path(str(Path(__file__).with_name("test-effectiveness.py")))["prove"]


def report():
    package = dict(name="synthetic-package", version="1.0", type="deb")
    return dict(source=dict(type="image", target=dict(imageID="sha256:" + "a" * 64)),
                descriptor=dict(name="grype", version="0.124.0", db=dict(status=db_status(), providers={})),
                matches=[dict(artifact=package, vulnerability=dict(
        id="SYNTHETIC-1", namespace="synthetic", severity="Medium", fix=dict(state="not-fixed", versions=[])))])


def db_status():
    return dict(valid=True, built="2027-01-12T00:00:00Z", schemaVersion="v6.1.3")


def sbom():
    return dict(bomFormat="CycloneDX", components=[dict(name="synthetic-package", version="1.0", type="library",
                                                      purl="pkg:deb/synthetic-package@1.0")])


class SecurityImages(unittest.TestCase):
    def test_reproduction_requires_same_inputs_and_reports_package_database_and_image_drift(self):
        original = dict(source_sha="a" * 40, build_date="2027-01-12", platform="linux/amd64",
                        grype_version="0.124.0", grype_archive_sha256="b" * 64, database_sha256="c" * 64,
                        driver_sha256="d" * 64,
                        images={"reader": dict(image="sha256:" + "d" * 64, packages_sha256="e" * 64,
                                               findings_sha256="f" * 64)})
        rebuilt = deepcopy(original)
        rebuilt["images"]["reader"]["packages_sha256"] = "0" * 64
        rebuilt["images"]["reader"]["image"] = "sha256:" + "1" * 64
        actual = images["compare"](original, rebuilt)
        prove(self, "A rebuild silently treats a changed package set as reproduction",
              "Independent package image and advisory identities distinguish mutable input drift",
              actual, {"reader": dict(image_changed=False, packages_changed=False, findings_changed=False)},
              lambda value: self.assertEqual(value, {"reader": dict(image_changed=True, packages_changed=True,
                                                                    findings_changed=False)}))
        for field in ("source_sha", "build_date", "platform", "grype_archive_sha256", "database_sha256"):
            changed = deepcopy(rebuilt)
            changed[field] = "different"
            with self.assertRaisesRegex(ValueError, "input mismatch"):
                images["compare"](original, changed)

    def test_scan_preserves_private_reports_and_cleans_only_owned_images_after_target_failure(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            checkout, output, tools = (root / name for name in ("checkout", "output", "tools"))
            for directory in (checkout, output, tools):
                directory.mkdir(mode=0o700)
            (checkout / "scripts/pdf-sandbox").mkdir(parents=True)
            dockerfile = "FROM example.invalid/synthetic@sha256:" + "a" * 64 + "\n"
            (checkout / "scripts/pdf-sandbox/Dockerfile").write_text(dockerfile)
            (checkout / "Dockerfile.dev").write_text(dockerfile)
            calls = root / "calls.jsonl"
            docker = tools / "docker"
            docker.write_text(f'''#!{sys.executable}
import json,os,sys
with open(os.environ['SYNTHETIC_CALLS'],'a') as f: f.write(json.dumps(sys.argv[1:])+'\\n')
if sys.argv[1:3] in (['image','inspect'], ['image','save']):
 import hashlib,io,tarfile
 config='sha256:'+'a'*64
 raw=json.dumps({{'config':{{'digest':config}}}}).encode()
 sha=hashlib.sha256(raw).hexdigest()
 manifest='sha256:'+sha
 if sys.argv[2]=='inspect':
  if '--platform' not in sys.argv: sys.exit(1)
  if sys.argv[-1].endswith('-development'): print(json.dumps([{{'Id':config}}]))
  else: print(json.dumps([{{'Id':manifest,'Descriptor':{{'digest':manifest}},'Size':1024}}]))
 else:
  with tarfile.open(fileobj=sys.stdout.buffer,mode='w|') as archive:
   info=tarfile.TarInfo('blobs/sha256/'+sha)
   info.size=len(raw)
   archive.addfile(info,io.BytesIO(raw))
if sys.argv[1] == 'build' and sys.argv[-1] == 'scripts/pdf-sandbox' and 'probe' in sys.argv: sys.exit(2)
''')
            docker.chmod(0o700)
            scanner = tools / "grype"
            scanner.write_text(f'''#!{sys.executable}
import json,sys
args=sys.argv[3:]
if args[0]=='version': print(json.dumps({{'version':'0.124.0'}}))
elif args[:2]==['db','status']: print({json.dumps(json.dumps(db_status()))})
elif args[0].startswith('docker:'):
 for value in args:
  if value.startswith('json='):
   with open(value.split('=',1)[1],'w') as f: f.write({json.dumps(json.dumps(report()))})
  if value.startswith('cyclonedx-json='):
   with open(value.split('=',1)[1],'w') as f: f.write({json.dumps(json.dumps(sbom()))})
''')
            scanner.chmod(0o700)
            database = root / "database"
            database.write_bytes(b"synthetic database")
            fn = images["scan"]
            with (patch.dict(fn.__globals__, unpack_scanner=lambda *args: scanner),
                  patch.object(images["platform"], "system", return_value="Linux"),
                  patch.object(images["platform"], "machine", return_value="x86_64"),
                  patch.dict(os.environ, PATH=str(tools) + os.pathsep + os.environ["PATH"], SYNTHETIC_CALLS=str(calls))):
                destination, receipt = fn(checkout, output, "a" * 40, date(2027, 1, 12), root / "unused",
                                          database, images["digest"](database))
            self.assertEqual(receipt["failures"], ["probe"])
            self.assertFalse(receipt["complete"])
            saved = json.loads((destination / "reader.json").read_text())
            operations = [json.loads(line) for line in calls.read_text().splitlines()]
            builds = [line for line in operations if line[0] == "build"]
            removed = [line[-1] for line in operations if line[:2] == ["image", "rm"]]
            owned = [line[line.index("--tag") + 1] for line in builds]
            prove(self, "A failed image discards original reports or cleans unrelated images",
                  "Real child processes exercise private capture continuation and owned cleanup",
                  (saved, len(builds), removed), (saved, 1, ["unrelated-image"]),
                  lambda value: self.assertEqual(value, (report(), 4, owned)))
            self.assertEqual(receipt["images"]["reader"]["counts"]["total"], 1)
            # Valid config with a substituted manifest must never establish provenance.
            manifest = root / "substituted"
            manifest.write_text(json.dumps({"config": {"digest": "sha256:" + "a" * 64}}))
            identity = "sha256:" + "c" * 64
            inspected = root / "inspected"
            inspected.write_text(json.dumps([{"Id": identity, "Descriptor": {"digest": identity}, "Size": 1024}]))
            with patch.object(images["Commands"], "run", side_effect=[inspected, manifest]):
                with self.assertRaisesRegex(ValueError, "wrong image manifest"):
                    images["image_config"](images["Commands"](root), "synthetic")
            self.assertEqual(len(receipt["images"]["reader"]["base_references"]), 1)
            self.assertTrue(all("--platform" in command and "linux/amd64" in command for command in builds))

    def test_private_paths_corrupt_scanner_and_unknown_findings_fail_before_use(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            root.chmod(0o700)
            self.assertEqual(images["private_directory"](root), root)
            data = root / "grype.tgz"
            data.write_bytes(b"corrupt archive")
            with self.assertRaisesRegex(ValueError, "unverified"):
                images["unpack_scanner"](data, root)
            link = root / "link"
            link.symlink_to(data)
            with self.assertRaises(ValueError):
                images["regular"](link, 1024)
            root.chmod(0o755)
            with self.assertRaisesRegex(ValueError, "0700"):
                images["private_directory"](root)
        high = report()
        high["matches"][0]["vulnerability"].update(severity="High", fix=dict(state="fixed", versions=["2.0"]))
        prove(self, "A fixable high finding is treated as a clean scan",
              "Validated vulnerability enums and fixed state own urgent admission",
              images["counts"](high), dict(total=1, high=0, critical=0, urgent=0),
              lambda value: self.assertEqual(value, dict(total=1, high=1, critical=0, urgent=1)))
        for state in ("", "unknown"):
            high["matches"][0]["vulnerability"]["fix"] = dict(state=state, versions=[])
            self.assertEqual(images["counts"](high), dict(total=1, high=1, critical=0, urgent=0, unknown_fix=1))
        high["matches"][0]["vulnerability"]["fix"]["state"] = "unexpected"
        with self.assertRaises(ValueError):
            images["counts"](high)
        high["matches"][0]["vulnerability"].update(severity="unexpected", fix=dict(state="fixed"))
        with self.assertRaises(ValueError):
            images["counts"](high)

    def test_command_timeout_and_output_limits_stop_the_process_group(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            runner = images["Commands"](root)
            with self.assertRaisesRegex(ValueError, "output exhausted"):
                runner.run([sys.executable, "-c", "print('x'*4096)"], 2, limit=100)
            with self.assertRaisesRegex(ValueError, "deadline"):
                runner.run([sys.executable, "-c", "import time; time.sleep(10)"], 0.1)
            drain = [sys.executable, "-c", "import sys; sys.stdin.read()"]
            with self.assertRaisesRegex(ValueError, "image command failed"):
                runner.run(drain, 2, producer=[sys.executable, "-c", "raise SystemExit(1)"])
            with self.assertRaisesRegex(ValueError, "deadline"):
                runner.run(drain, 0.2, producer=[sys.executable, "-c", "import time; time.sleep(10)"])
            actual = runner.run([sys.executable, "-c", "print('synthetic')"], 2).read_text()
            prove(self, "A stopped child poisons the next bounded command",
                  "Real processes prove cleanup and continued isolated command execution",
                  actual, "", lambda value: self.assertEqual(value, "synthetic\n"))

    def test_source_and_build_date_are_bound_without_copying_local_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            import subprocess
            def git(*args):
                return subprocess.check_output(["git", "-C", str(root), *args], stderr=subprocess.DEVNULL).decode().strip()
            git("init", "-q")
            git("config", "user.name", "Synthetic")
            git("config", "user.email", "123+synthetic@users.noreply.github.com")
            (root / "tracked").write_text("synthetic")
            git("add", "tracked")
            git("commit", "-qm", "Synthetic source")
            sha = git("rev-parse", "HEAD")
            (root / ".env").write_text("synthetic local configuration")
            tracked = images["verify_source"](root, sha)
            copied = root / "copy"
            copied.mkdir()
            (copied / "tracked").write_text("synthetic")
            images["verify_snapshot"](root, sha, copied)
            (copied / "tracked").write_text("substituted")
            with self.assertRaisesRegex(ValueError, "Git revision"):
                images["verify_snapshot"](root, sha, copied)
            args = images["build_args"]("reader", "synthetic", date(2027, 1, 12))
            prove(self, "A rebuild uses today's refresh date instead of the scanned date",
                  "Build arguments carry the original date independently of wall time",
                  args[args.index("--build-arg") + 1], "SECURITY_REFRESH_DATE=2027-01-13",
                  lambda value: self.assertEqual(value, "SECURITY_REFRESH_DATE=2027-01-12"))
            self.assertEqual(list(filter(None, tracked)), [b"tracked"])
            (root / "tracked").write_text("changed")
            with self.assertRaisesRegex(ValueError, "uncommitted"):
                images["verify_source"](root, sha)
            with self.assertRaisesRegex(ValueError, "revision"):
                images["verify_source"](root, "f" * 40)

    def test_managed_cancellation_reaches_scanner_children_and_grandchildren(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            pids = root / "pids"
            child_script = root / "child.py"
            child_script.write_text("import subprocess,sys,os,time\n"
                "child=subprocess.Popen([sys.executable,'-c','import time; time.sleep(30)'])\n"
                "open(sys.argv[1],'w').write(str(os.getpid())+' '+str(child.pid))\n"
                "time.sleep(30)\n")
            worker = root / "worker.py"
            worker.write_text("import runpy,sys\nfrom pathlib import Path\n"
                f"m=runpy.run_path({str(Path(__file__).with_name('security-images.py'))!r})\n"
                f"m['Commands'](Path({str(root)!r})).run([sys.executable,{str(child_script)!r},{str(pids)!r}],30)\n")
            # This is the managed runner's actual child-group boundary, with a
            # synthetic command so the host does not need Docker or Linux.
            process = subprocess.Popen([sys.executable, str(worker)], start_new_session=True,
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            children = []
            try:
                deadline = time.monotonic() + 5
                while not pids.exists() and time.monotonic() < deadline:
                    time.sleep(0.01)
                children = [int(value) for value in pids.read_text().split()]
                def running(pid):
                    result = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True)
                    if result.stderr or result.returncode not in (0, 1) or (result.returncode == 0 and not result.stdout.strip()):
                        raise ValueError("Owned process inspection unavailable")
                    return bool(result.stdout.strip()) and not result.stdout.strip().startswith("Z")
                self.assertEqual([running(pid) for pid in children], [True, True])
                os.killpg(process.pid, signal.SIGKILL)
                process.wait(timeout=5)
                while any(running(pid) for pid in children) and time.monotonic() < deadline:
                    time.sleep(0.01)
                actual = [running(pid) for pid in children]
                self.assertEqual(actual, [False, False])
                prove(self, "Scanner descendants escape the managed worker cancellation group",
                      "Real process groups must terminate both child and grandchild on cancellation",
                      actual, [True, True], lambda value: self.assertEqual(value, [False, False]))
            finally:
                if process.poll() is None:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait()
                for pid in children:
                    try:
                        os.kill(pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass

    def test_private_readback_binds_reports_sboms_and_database_to_the_image(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve() / ("scan-" + "1" * 32)
            root.mkdir(mode=0o700)
            receipt = dict(schema=1, capture_id=root.name, complete=True, failures=[], platform="linux/amd64",
                           source_sha="a" * 40, build_date="2027-01-12", database_sha256="b" * 64, driver_sha256="d" * 64,
                           grype_version="0.124.0", grype_archive_sha256=images["GRYPE_ARCHIVE_SHA"],
                           database_status=db_status(), images={})
            for target in images["TARGETS"]:
                raw, bom = root / (target + ".json"), root / (target + "-sbom.json")
                raw.write_text(json.dumps(report()))
                bom.write_text(json.dumps(sbom()))
                receipt["images"][target] = dict(image="sha256:" + "a" * 64,
                    report_sha256=images["digest"](raw), sbom_sha256=images["digest"](bom),
                    packages_sha256=images["canonical_hash"](images["inventory"](sbom())),
                    counts=images["counts"](report()), findings_sha256=images["canonical_hash"](images["finding_inventory"](report())))
            path = root / "receipt.json"
            path.write_text(json.dumps(receipt))
            actual = images["load_capture"](path)
            prove(self, "A private manifest substitutes for absent or changed reports",
                  "Filesystem readback binds retained package inventory and findings to the scanned image",
                  actual["complete"], False, lambda value: self.assertEqual(value, True))
            (root / "reader.json").write_text("{}")
            with self.assertRaisesRegex(ValueError, "report changed"):
                images["load_capture"](path)
            for change in (dict(valid=False), dict(built="2025-01-12T00:00:00Z"),
                           dict(schemaVersion="v5.0.0"), dict(schemaVersion="vv6.1.3")):
                with self.assertRaises(ValueError):
                    images["database_identity"](db_status() | change, date(2027, 1, 12))
            with self.assertRaisesRegex(ValueError, "database changed"):
                images["report_identity"](report(), "sha256:" + "a" * 64,
                                          db_status() | dict(schemaVersion="v6.1.4"), date(2027, 1, 12))
            with self.assertRaisesRegex(ValueError, "image"):
                images["report_identity"](report(), "sha256:" + "b" * 64, db_status(), date(2027, 1, 12))

    def test_worker_entry_requires_owned_group_and_live_lease(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            run = root / "run-synthetic"
            checkout = run / "checkout"
            checkout.mkdir(parents=True)
            (run / ".owner.json").write_text(json.dumps(dict(owner="keel-linux-test-v1")))
            fn = images["managed_worker"]
            with ((run / ".lease").open("w") as lease, patch.dict(fn.__globals__, RUN_ROOT=root),
                  patch.object(images["os"], "getpgrp", return_value=os.getpid())):
                with self.assertRaisesRegex(ValueError, "inactive"):
                    fn(checkout)
                fcntl.flock(lease, fcntl.LOCK_EX)
                actual = fn(checkout)
                prove(self, "A standalone worker runs without managed cleanup ownership",
                      "A real advisory lease distinguishes active managed execution from a stale directory",
                      actual, "unowned", lambda value: self.assertEqual(value, None))
            with self.assertRaises(ValueError):
                fn(checkout)


if __name__ == "__main__":
    unittest.main()

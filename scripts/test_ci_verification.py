"""Exercise receipt transport without weakening the existing native verifier."""
import base64
import fnmatch
import importlib.util
import io
import json
import os
import runpy
import socket
import sqlite3
from pathlib import Path
import subprocess
import sys
import tempfile
import textwrap
import threading
import unittest
import zlib
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("ci_verification", Path(__file__).with_name("ci-verification.py"))
ci = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ci)

setup_spec = importlib.util.spec_from_file_location("ci_disposable", Path(__file__).with_name("ci-disposable-linux.py"))
setup = importlib.util.module_from_spec(setup_spec)
setup_spec.loader.exec_module(setup)

impact_spec = importlib.util.spec_from_file_location("ci_impact", Path(__file__).with_name("ci-impact.py"))
impact = importlib.util.module_from_spec(impact_spec)
impact_spec.loader.exec_module(impact)


images_spec = importlib.util.spec_from_file_location("ci_images", Path(__file__).with_name("ci-pdf-images.py"))
images = importlib.util.module_from_spec(images_spec)
images_spec.loader.exec_module(images)


prune_spec = importlib.util.spec_from_file_location("ci_prune", Path(__file__).with_name("ci-prune-pdf.py"))
prune = importlib.util.module_from_spec(prune_spec)
prune_spec.loader.exec_module(prune)


class SecretScanTests(unittest.TestCase):
    scanner = runpy.run_path(str(ci.ROOT / ".github/scan-incoming.py"))

    def test_long_pr_and_merged_push_walk_all_parents_and_the_merge_patch(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            def git(*args):
                return subprocess.check_output(
                    ["git", "-c", "user.name=Synthetic", "-c", "user.email=123+synthetic@users.noreply.github.com",
                     *args], cwd=root, input="", text=True).strip()
            git("init", "-q")
            tree = git("mktree")
            def commit(label, *parents):
                return git("commit-tree", tree, "-m", label, *(x for p in parents for x in ("-p", p)))
            base = commit("base")
            branch = [commit("topic", base)]
            for i in range(40):  # Beyond the default API page and the initial shallow checkout.
                branch.append(commit(f"topic {i}", branch[-1]))
            parent = commit("new base", base)
            tip = commit("combined", parent, branch[-1])
            git("update-ref", "HEAD", tip)
            options = self.scanner["log_options"]
            with patch.dict(options.__globals__, git=git):
                for kind, event in (
                    ("pull_request", {"pull_request": {"base": {"sha": parent}, "head": {"sha": branch[-1]}}}),
                    ("merge_group", {"merge_group": {"base_sha": parent, "head_sha": tip}}),
                    ("push", {"before": parent}),
                ):
                    with self.subTest(kind=kind):
                        opts = options(kind, event, tip)
                        self.assertIn("--diff-merges=first-parent", opts)
                        self.assertEqual(set(git("log", "--format=%H", *opts).splitlines()), {tip, *branch})
                with self.assertRaises(ValueError):
                    options("pull_request", {"pull_request": {"base": {"sha": parent},
                                                             "head": {"sha": branch[0]}}}, tip)
                self.assertIn(base, git("log", "--format=%H", *options("workflow_dispatch", {}, tip)))

    def test_clean_scanner_result_cannot_hide_partial_git_output_or_a_different_range(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            git = root / "git"
            git.write_text('#!/bin/bash\necho partial\nexit "$SYNTHETIC_GIT_EXIT"\n')
            git.chmod(0o700)
            scanner = root / "scanner"
            # Model the CLI consuming partial output and ignoring the producer's wait status.
            scanner.write_text("""#!/bin/bash
for arg in "$@"; do
  case "$arg" in --report-path=*) echo '[]' > "${arg#*=}" ;; esac
done
git -C . log -p -U0 --diff-merges=first-parent "$SYNTHETIC_RANGE" || :
""")
            scanner.chmod(0o700)
            def check(code, actual):
                with (tempfile.TemporaryDirectory(dir=root) as slot,
                      patch.dict(os.environ, PATH=f"{root}:{os.environ['PATH']}",
                                 SYNTHETIC_GIT_EXIT=str(code), SYNTHETIC_RANGE=actual)):
                    return self.scanner["scan"](scanner, Path(slot), ["--diff-merges=first-parent", "base..tip"])
            self.assertEqual(check(0, "base..tip"), [])
            with self.assertRaises((OSError, ValueError)):
                check(9, "base..tip")
            with self.assertRaises(ValueError):
                check(0, "base..other")
            location = self.scanner["finding_location"]({
                "Commit": "a"*40, "StartLine": 27, "File": "private-path", "RuleID": "synthetic", "Secret": "hidden"})
            self.assertIn("synthetic", location)
            self.assertIn("R27", location)
            self.assertNotIn("private-path", location)
            self.assertNotIn("hidden", location)


class PdfCleanupTests(unittest.TestCase):
    day = prune.date(2026, 1, 10)
    env = dict(GITHUB_REPOSITORY=prune.REPO, GITHUB_REF=prune.MAIN, GITHUB_EVENT_NAME="schedule",
               GITHUB_RUN_ATTEMPT="1", GITHUB_WORKFLOW_REF=f"{prune.REPO}/.github/workflows/full-verification.yml@{prune.MAIN}")
    key = "keel-pdf-ubuntu24-x64-v2-2026-01-09-" + "a"*64 + "-17-2" + "".join("-" + c*64 for c in "bcde")
    old = dict(key=key, ref=prune.MAIN, size_in_bytes=123, created_at="2026-01-09T23:59:59.999Z")

    def listing(self, *changes):
        return dict(total_count=len(changes), actions_caches=[
            dict(self.old, id=i, **change) for i, change in enumerate(changes, 1)])

    def test_pdf_cleanup_keeps_unrelated_and_current_archives(self):
        listing = self.listing(
            {}, dict(key=self.key.replace("-v2-", "-v1-"), ref="refs/pull/42/merge"),
            dict(key="keel-web-build"), dict(key=self.key + "-extra"), dict(ref="refs/heads/topic"),
            dict(key=self.key.replace("-v2-", "-v3-")), dict(key=self.key.replace("b"*64, "c"*64)),
            dict(created_at="2026-01-10T00:00:00Z"), dict(key=self.key.replace("01-09", "01-10")),
            dict(size_in_bytes=0), dict(size_in_bytes=images.RESERVE + 1))
        self.assertFalse(prune.plan(listing, self.day.replace(day=9)))
        self.assertEqual(prune.plan(listing, self.day), {1: 123, 2: 123})

    def test_pdf_cleanup_refuses_ambiguous_or_oversized_batches(self):
        duplicate = self.listing({}, {})
        duplicate["actions_caches"][1]["id"] = 1
        with (patch.object(prune.subprocess, "check_output") as read, patch.object(prune.subprocess, "run") as delete):
            for invalid in (duplicate, dict(self.listing({}), total_count=2), self.listing({}, dict(size_in_bytes=-1)),
                            self.listing(*[{}]*101), self.listing(*[dict(size_in_bytes=images.RESERVE)]*10)):
                read.return_value = json.dumps(invalid)
                with self.assertRaises(ValueError):
                    prune.prune(True, self.env, self.day)
            first = dict(self.listing(*[dict(key="other")]*100), total_count=101)
            last = dict(total_count=101, actions_caches=[dict(self.old, id=101)])
            repeated = dict(last, actions_caches=[dict(self.old, id=1)])
            replaced = dict(last, actions_caches=[dict(self.old, id=102)])
            for pages in ([dict(first, total_count=501)], [first, dict(last, total_count=102)],
                          [first, dict(last, actions_caches=[])], [first, repeated, first, repeated],
                          [first, last, first, replaced]):
                read.side_effect = list(map(json.dumps, pages))
                with self.assertRaises(ValueError):
                    prune.prune(True, self.env, self.day)
            read.side_effect = [json.dumps(first)]
            with patch.object(prune.time, "monotonic", side_effect=[0, 1, 9]), self.assertRaises(TimeoutError):
                prune.prune(True, self.env, self.day)
            delete.assert_not_called()
            read.reset_mock()
            read.side_effect = [json.dumps(first), json.dumps(last)] * 2
            prune.prune(True, self.env, self.day)
            self.assertEqual([call.args[0][-1].split("&page=")[-1] for call in read.call_args_list],
                             ["1", "2", "1", "2"])
            runpy.run_path(str(ci.ROOT / "scripts/test-effectiveness.py"))["prove"](
                self, "Cleanup misses the only expired archive on the final page",
                "The scheduled command must plan from all pages before issuing a deletion",
                [call.args[0] for call in delete.call_args_list], [],
                lambda value: self.assertEqual(value, [
                    ["gh", "api", "--method", "DELETE", "repos/cyyapye/keel-fi/actions/caches/101"]]))

    def test_pdf_cleanup_limits_deletes_to_scheduled_main_ids(self):
        listing = self.listing(*[{}]*21)
        with (patch.object(prune.subprocess, "check_output", return_value=json.dumps(listing)) as read,
              patch.object(prune.subprocess, "run") as delete):
            for key in self.env:
                with self.assertRaises(ValueError):
                    prune.prune(True, dict(self.env, **{key: "other"}), self.day)
            read.assert_not_called()
            prune.prune(False, {}, self.day)
            delete.assert_not_called()
            clock = dict(self.env, GITHUB_EVENT_NAME="workflow_dispatch", GITHUB_ACTOR_ID="123",
                         KEEL_CLOCK_ACTOR_ID="123", KEEL_AUDIT_CLOCK="enabled", SCHEDULED_DAY=str(self.day))
            read.reset_mock()
            for wrong in [dict(GITHUB_ACTOR_ID="456"), dict(SCHEDULED_DAY=""), dict(KEEL_CLOCK_ACTOR_ID=""),
                          dict(SCHEDULED_DAY="2026-01-09"), dict(GITHUB_RUN_ATTEMPT="2"),
                          dict(GITHUB_EVENT_NAME="schedule"), dict(KEEL_AUDIT_CLOCK="")]:
                with self.assertRaises(ValueError):
                    prune.prune(True, clock | wrong, self.day)
            read.assert_not_called()
            prune.prune(True, clock, self.day)
            runpy.run_path(str(ci.ROOT / "scripts/test-effectiveness.py"))["prove"](
                self, "A clock delivery exceeds the daily deletion cap",
                "Observe the real deletion command boundary with a synthetic cache inventory",
                delete.call_count, 21, lambda count: self.assertEqual(count, 20))
            delete.reset_mock()
            prune.prune(True, self.env, self.day)
            self.assertEqual([call.args[0] for call in delete.call_args_list], [
                ["gh", "api", "--method", "DELETE", f"repos/cyyapye/keel-fi/actions/caches/{i}"] for i in range(1, 21)])
            delete.reset_mock()
            delete.side_effect = subprocess.TimeoutExpired("gh", 4)
            with self.assertRaises(subprocess.TimeoutExpired):
                prune.prune(True, self.env, self.day)
            delete.assert_called_once()


class DisposableSetupTests(unittest.TestCase):
    def test_background_selectors_keep_the_launch_event(self):
        # The runner rewrites event.json at the next step. Force that
        # transition after launch but before the selector opens its input.
        route = "Prepare the verified base route during secret scanning"
        lookup = "Look up verified builds during the pnpm store restore"
        shims = """
            git() { echo "$BASE_SHA"; }
            timeout() {
              : > "$RUNNER_TEMP/event.json"
              cat "$GITHUB_EVENT_PATH" > "$RUNNER_TEMP/observed"
            }
        """
        for workflow, name, group in (("ci", route, ""), ("post-merge", route, ""),
                                      ("native-verification", lookup, "deadlines"),
                                      ("native-verification", lookup, "sources")):
            for corrupt in (False, True):
                with self.subTest(workflow=workflow, group=group, corrupt=corrupt), tempfile.TemporaryDirectory() as temp:
                    root = Path(temp)
                    source = (ci.ROOT / f".github/workflows/{workflow}.yml").read_text()
                    step = source.split("      - name: " + name, 1)[1].split("run: |\n", 1)[1]
                    launch = textwrap.dedent(step.split("\n      - ", 1)[0])
                    payload = {"synthetic": "quoted '\" $(exit 7)\n" + ("x" * 150_000 if group else "")}
                    event = json.dumps(payload).encode() + b"\n"
                    if corrupt:
                        event = event.replace(b"quoted", b"quo\0ted")
                    (root / "event.json").write_bytes(event)
                    env = dict(os.environ, KEEL_TOOLS=temp, RUNNER_TEMP=temp, GITHUB_OUTPUT=str(root / "out"),
                               GITHUB_EVENT_PATH=str(root / "event.json"), BASE_SHA="e" * 40, GROUP=group)
                    signal = '"$KEEL_TOOLS/selection"' if group else '"$dir/ready"'
                    result = subprocess.run(["bash", "-euc", shims + launch + f"\ncat {signal}\nwait\n"],
                                            cwd=ci.ROOT, env=env, timeout=5, capture_output=True, text=True, check=True)
                    self.assertEqual((root / "event.json").read_bytes(), b"")
                    self.assertFalse(list(root.glob("keel-event.*")))
                    self.assertTrue((root / "observed").read_bytes() == event, "selector received altered event bytes")
                    self.assertNotIn("quoted", result.stdout + result.stderr)

    def test_capture_waits_for_its_own_descendants_without_masking_errors(self):
        script = Path(__file__).with_name("ci-pdf-capture.py")
        capture = runpy.run_path(str(script))
        run_flow = capture["run"]
        # Only the two fixed commands may start, after installing the subreaper.
        with (patch.object(sys, "platform", "linux"), patch.object(os, "getpgrp", return_value=os.getpid()),
              patch.object(capture["ctypes"], "CDLL") as library, patch.object(subprocess, "run") as run,
              patch("builtins.print"),
              patch.object(capture["signal"], "signal"), patch.object(capture["signal"], "alarm") as alarm,
              patch.object(os, "waitpid", side_effect=[(11, 0), (12, 0), ChildProcessError()]) as wait):
            library.return_value.prctl.return_value = -1
            with self.assertRaises(OSError):
                run_flow([])
            with self.assertRaises(ValueError):
                run_flow(["--stage", "unexpected"])
            run.assert_not_called()
            library.return_value.prctl.return_value = 0
            run_flow([])
            run.assert_called_once_with(("node", "--import", "tsx", "scripts/provider-document-runtime-verify.ts",
                                         "--streams"), check=True)
            self.assertEqual([call.args for call in wait.call_args_list], [(-1, 0)] * 3)
            self.assertEqual([call.args for call in alarm.call_args_list], [(2,), (0,)])
            wait.side_effect = [(13, 0), ChildProcessError()]
            run_flow(["--stage"])
            run.assert_called_with(("node", "--import", "tsx", "scripts/test-support/ci-pdf-images.ts",
                                    "--ci-candidate"), check=True)
            wait.side_effect = [(14, 7 << 8)]
            with self.assertRaisesRegex(RuntimeError, "staging helper failed"):
                run_flow(["--stage"])
            wait.side_effect = TimeoutError("still alive")
            with self.assertRaises(TimeoutError):
                run_flow([])
            alarm.assert_called_with(0)
            run.side_effect = subprocess.CalledProcessError(7, "capture")
            with self.assertRaises(subprocess.CalledProcessError):
                run_flow([])
        if sys.platform == "linux":
            # Use a separate process so the test runner never adopts children.
            # The synthetic parent exits without waiting for its child.
            wrapper = textwrap.dedent("""
                import runpy, sys
                capture = runpy.run_path(sys.argv[1])["run"]
                capture.__globals__["CAPTURE"] = (sys.executable, "-I", "-c", sys.argv[2])
                capture([])
            """)
            fork = "import os, time\nif os.fork() == 0:\n    time.sleep(0.05)\nos._exit(0)"
            result = subprocess.run([sys.executable, "-I", "-c", wrapper, str(script), fork],
                                    start_new_session=True, text=True, capture_output=True, timeout=8, check=True)
            self.assertIn("no remaining children (1 adopted)", result.stdout)

    def test_locked_setup_join_rejects_partial_environment(self):
        workflow = (ci.ROOT / ".github/workflows/native-verification.yml").read_text()

        def step(name):
            body = workflow.split("      - name: " + name, 1)[1].split("run: |\n", 1)[1]
            return textwrap.dedent(body.split("\n      - ", 1)[0])

        # A timed read may emit the whole token and still fail. A required
        # read must block the next step. An optional lookup must discard its key.
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for log in ("selection.log", "fetch.log", "check.log", "verifier-fetch.log"):
                (root / log).touch()
            os.mkfifo(root / "selection")
            (root / "selected").write_text("key=synthetic\n")
            (root / "node/bin").mkdir(parents=True)
            env = dict(os.environ, KEEL_TOOLS=temp, RUNNER_TEMP=temp, GITHUB_PATH=str(root / "path"),
                       GITHUB_ENV=str(root / "environment"), GITHUB_OUTPUT=str(root / "output"), GITHUB_SHA="e" * 40,
                       PARALLEL="true", BASELINE="", NATIVE_RECEIPT="")
            shims = """
                timeout() { echo ok; [[ "${3##*/}" != "$FAIL_READ" ]] || return 124; }
                git() { echo "$GITHUB_SHA"; }
                python3() { echo "publish $*"; }
                node() { echo v26.15.1; }
                pnpm() { echo 11.9.0; }
            """
            receipt = (ci.ROOT / ".github/actions/verify-native-receipt/action.yml").read_text()
            consumer = textwrap.dedent(receipt.split("run: |\n", 1)[1])
            setup = (ci.ROOT / ".github/actions/prepare-scoped-workspace/action.yml").read_text()
            scoped_tools = textwrap.dedent(setup.split("run: |\n", 1)[1].split("\n    - ", 1)[0])
            for script, inputs in ((step("Require both verified tools"), ("checked", "verifier-ready")),
                                   (scoped_tools, ("ready",)),
                                   (step("Require the pinned verifier"), ("verifier-ready",)),
                                   (consumer, ("verifier-ready",)),
                                   (step("Collect the optional build selection"), ("selection",))):
                for failure in (*inputs, ""):
                    (root / "output").write_text("")
                    (root / "path").write_text("")
                    result = subprocess.run(["bash", "-euc", shims + script], cwd=root, timeout=5,
                                            env=dict(env, FAIL_READ=failure), capture_output=True, text=True)
                    optional = "selection" in inputs
                    self.assertEqual(result.returncode == 0, optional or not failure, result.stderr)
                    self.assertEqual((root / "output").read_text(), "key=synthetic\n" if optional and not failure else "")
                    if failure:
                        self.assertEqual((root / "path").read_text(), "")
                        self.assertNotIn("publish", result.stdout)
                    elif "ready" in inputs:
                        self.assertEqual((root / "path").read_text().strip(), str(root / "node/bin"))

            # Exercise the actual routing boundary. Mixed proofs must stop
            # before calling any verifier, even if the payload looks valid.
            single = dict(PARALLEL="false", NATIVE_JOBS="", APPLICATION="", ANCHOR="", NATIVE_RECEIPT="full")
            scoped = dict(single, NATIVE_RECEIPT="impact-v1.body", ANCHOR="77/2.proof", BASELINE="77/2")
            for inputs, expected in (
                ({}, "ci-parallel.py publish-pr"), (single, "ci-verification.py check"),
                (scoped, "ci-impact.py check"), (dict(BASELINE="77/2"), None),
                (dict(NATIVE_RECEIPT="full"), None), (dict(single, ANCHOR="77/2"), None),
                (dict(scoped, ANCHOR=""), None), (dict(scoped, APPLICATION="api"), None),
                (dict(scoped, NATIVE_JOBS="{}"), None),
            ):
                result = subprocess.run(["bash", "-euc", shims + consumer], cwd=root, timeout=5,
                                        env={**env, **inputs, "FAIL_READ": ""}, capture_output=True, text=True)
                self.assertEqual(result.returncode == 0, bool(expected), inputs)
                self.assertEqual(result.stdout.strip(), f"publish -I scripts/{expected}" if expected else "")

        # Exercise the real tools barrier. A policy failure or an unexpectedly
        # rewritten lock must not release the normal workspace installation.
        tools = step("Start tool checks and the locked browser installer")
        for mode in ("pass", "hint-error", "reject", "rewrite"):
            with self.subTest(policy=mode), tempfile.TemporaryDirectory() as temp:
                root = Path(temp)
                source = root / "checkout"
                source.mkdir()
                # An optional I/O error must neither fail setup nor release
                # the tools before the frozen policy and lock checks pass.
                (source / "scripts").mkdir()
                (source / "scripts/ci-disposable-linux.py").write_text(
                    'import sys\nfrom pathlib import Path\n'
                    'if sys.argv[1:] == ["--read-ahead"]: Path("hinted").touch()\n'
                    'sys.exit(1)\n')
                group = "units" if mode == "pass" else "deadlines"
                lock = source / "pnpm-lock.yaml"
                lock.write_text("synthetic")
                subprocess.run(["git", "init", "-q"], cwd=source, check=True, timeout=5)
                subprocess.run(["git", "add", "pnpm-lock.yaml"], cwd=source, check=True, timeout=5)
                binary = root / "node/bin"
                binary.mkdir(parents=True)
                (root / "pnpm/bin").mkdir(parents=True)
                (root / "ready").write_text("ok\n")
                node = binary / "node"
                node.write_text("#!/bin/sh\necho v26.15.1\n")
                pnpm = root / "pnpm/bin/pnpm.mjs"
                pnpm.write_text(textwrap.dedent("""\
                    #!/bin/sh
                    case "$1" in
                      --version) echo 11.9.0 ;;
                      store) echo "$PNPM_HOME/store/v11" ;;
                      --dir)
                        test "$2" != "$PWD" || exit 9
                        case " $* " in *" --store-dir=$KEEL_TOOLS/lock-store "*) ;; *) exit 10 ;; esac
                        for flag in --frozen-lockfile --lockfile-only --ignore-scripts; do
                          case " $* " in *" $flag "*) ;; *) exit 11 ;; esac
                        done
                        case "$MODE" in
                          reject) exit 1 ;;
                          rewrite) echo modified > "$2/pnpm-lock.yaml" ;;
                        esac ;;
                      *) exit 12 ;;
                    esac
                """))
                for file in (node, pnpm):
                    file.chmod(0o700)
                observed = subprocess.check_output(
                    ["bash", "-c", tools + '\ncat "$KEEL_TOOLS/checked"'], cwd=source, timeout=10,
                    env=dict(os.environ, KEEL_TOOLS=temp, GROUP=group, GITHUB_ENV=str(root / "env"), MODE=mode),
                    text=True,
                )
                if mode == "reject":
                    runpy.run_path(str(ci.ROOT / "scripts/test-effectiveness.py"))["prove"](
                        self, "Rejected lockfile policy releases the workspace",
                        "The actual setup script controls the install barrier",
                        observed.strip(), "ok", lambda value: self.assertEqual(value, "failed"))
                else:
                    self.assertEqual(observed.strip(), "ok" if mode in ("pass", "hint-error") else "failed")
                self.assertEqual((source / "hinted").is_file(), group == "deadlines")
                self.assertEqual(lock.read_text(), "synthetic")

        start = step("Start locked setup while restoring static assets")
        join = step("Require successful locked setup before using the environment")
        for group, restoring in (("positions", True), ("mocked", True), ("browsers", False),
                                 ("pdf", True), ("deadlines", True)):
            for fail in (False, True):
                with self.subTest(group=group, fail=fail), tempfile.TemporaryDirectory() as temp:
                    root = Path(temp)
                    (root / "scripts").mkdir()
                    (root / "scripts/ci-disposable-linux.py").write_text(textwrap.dedent("""
                        import os, sys
                        from pathlib import Path
                        with Path(os.environ["GITHUB_ENV"]).open("a") as output:
                            print("INSTALLED=yes", file=output)
                        Path("args").write_text(" ".join(sys.argv[1:]))
                        sys.exit(int(os.environ["FAIL"]))
                    """))
                    if restoring:
                        os.mkfifo(root / "selection")
                    output = root / "env"
                    output.touch()
                    args = dict(cwd=root, timeout=10, env=dict(os.environ, KEEL_TOOLS=temp, GROUP=group,
                                GITHUB_ENV=str(output), FAIL=str(int(fail))))
                    subprocess.run(["bash", "-c", start], check=True, **args)
                    self.assertEqual(output.read_text(), "")
                    foreground = group in ("pdf", "deadlines") or not restoring
                    if foreground:
                        self.assertFalse((root / "provisioned").exists())
                    result = subprocess.run(["bash", "-c", join], **args)
                    self.assertEqual(result.returncode == 0, not fail)
                    self.assertEqual((root / "args").read_text(), "--parallel" if group in ("pdf", "deadlines")
                                     else "--tests-only --parallel")
                    if not fail or not foreground:
                        self.assertEqual(output.read_text(), "" if fail else "INSTALLED=yes\n")

    def test_parallel_pdf_engines_require_both_owned_sockets(self):
        for failure in (None, "primary", "probe", "symlink", "wrong-owner", "existing"):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                main = root / "docker.sock"
                probe = root / "keel-proof/docker.sock"
                started = threading.Barrier(2, timeout=5)
                if failure == "existing":
                    main.touch()
                def launch(*args):
                    first = f"--host=unix://{main}" in args
                    path = main if first else probe
                    self.assertIn(f"--host=unix://{path}", args)
                    self.assertEqual("--bridge=none" in args, not first)
                    self.assertIn("--property=Type=notify", args)
                    self.assertIn("--property=Delegate=yes", args)
                    if failure != "existing":
                        started.wait()
                    if failure == ("primary" if first else "probe"):
                        raise RuntimeError("daemon failed")
                    if failure == "symlink" and first:
                        main.symlink_to(probe)
                    else:
                        with socket.socket(socket.AF_UNIX) as listener:
                            listener.bind(str(path))
                with patch.object(setup, "run", side_effect=launch), patch.object(Path, "home", return_value=root):
                    uid = os.getuid() + int(failure == "wrong-owner")
                    if failure:
                        with self.assertRaises((ValueError, RuntimeError)):
                            setup.start_pdf_engines(root, uid)
                    else:
                        self.assertEqual(setup.start_pdf_engines(root, uid), main)
                        self.assertTrue(main.is_socket() and probe.is_socket())

    def test_pdf_cache_requires_matching_day_inputs_scope_producer_and_bytes(self):
        day, ref = "2026-01-01", "refs/pull/5/merge"
        base = "keel-pdf-" + day + "-" + "0" * 64 + "-"
        run = dict(event="pull_request", conclusion="success", head_repository={"full_name": images.REPO},
                   pull_requests=[{"number": 5}], path=".github/workflows/ci.yml", run_started_at=day)
        scheduled = dict(run, event="schedule", path=".github/workflows/full-verification.yml", head_branch="main")
        self.assertTrue(images.producer(scheduled, images.MAIN, day))
        for wrong in (dict(event="workflow_dispatch"), dict(head_branch="topic"), dict(event="push"),
                      dict(path=".github/workflows/ci.yml"), dict(conclusion="failure")):
            self.assertFalse(images.producer(scheduled | wrong, images.MAIN, day))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory).resolve() / "synthetic"
            path.write_bytes(b"synthetic archive")
            key = base + "41-1-" + "-".join(["1" * 64, "2" * 64, "3" * 64, images.digest(path)])
            row = dict(ref=ref, key=key, size_in_bytes=1024, created_at=day)
            step = dict(name="Save daily PDF images " + images.binding(key), conclusion="success")
            run["jobs"] = [dict(name="Native execution / Compose and live PDF isolation",
                                conclusion="success", steps=[step])]
            with patch.object(images, "api", return_value=run):
                self.assertEqual(images.choose([row], ref, day, base), key)
                forged = dict(row, key=key[:-64] + "b" * 64)
                self.assertFalse(images.choose([forged], ref, day, base))
                with patch.object(images, "api", return_value=run) as api:
                    self.assertEqual(images.choose([forged, row], ref, day, base), key)
                    self.assertEqual(api.call_count, 4)
                failed = dict(row, key=key.replace("41-1-", "42-1-"))
                with patch.object(images, "api", side_effect=[dict(run, conclusion="failure"), run, run]):
                    self.assertEqual(images.choose([failed, row], ref, day, base), key)
                with patch.object(images, "api", return_value=run) as api:
                    self.assertFalse(images.choose([forged, failed, row], ref, day, base))
                    self.assertEqual(api.call_count, 4)
                for other in [images.MAIN, "refs/pull/4/merge"]:
                    self.assertFalse(images.choose([row], other, day, base))
                self.assertFalse(images.choose([row], ref, "2026-01-02", base))
                self.assertFalse(images.choose([row], ref, day, base + "1"))
                self.assertFalse(images.choose([dict(row, ref=images.MAIN)], ref, day, base))
                for change in [dict(conclusion="failure"), dict(head_repository={"full_name": "other/repo"}),
                               dict(pull_requests=[{"number": 6}]), dict(path="other.yml")]:
                    with patch.object(images, "api", return_value=run | change):
                        self.assertFalse(images.choose([row], ref, day, base))
            self.assertEqual(images.verify(path, key, base, day)["scanner"], "sha256:" + "3" * 64)
            with self.assertRaises(ValueError):
                images.verify(path, key.replace("2" * 64, "1" * 64), base, day)
            environment = path.with_name("env")
            env = dict(GITHUB_REF=images.MAIN, GITHUB_REPOSITORY=images.REPO,
                       RUNNER_ENVIRONMENT="github-hosted", ImageOS="ubuntu24", RUNNER_ARCH="X64",
                       GROUP="pdf", GITHUB_EVENT_NAME="push", IMAGE_KEY=key, BUILD_DAY=day,
                       GITHUB_ENV=str(environment))
            with (patch.dict(os.environ, env), patch.object(images, "prefix", return_value=base),
                  patch.object(images, "ARCHIVE", path), patch.object(images, "today", side_effect=[
                      day, "2026-01-02", day, day])):
                images.main("verify")
                self.assertFalse(environment.exists(), "stale image IDs crossed midnight")
                images.main("verify")
                self.assertIn("KEEL_CI_PDF_IMAGES=", environment.read_text())
            path.write_bytes(b"substitution")
            with self.assertRaises(ValueError):
                images.verify(path, key, base, day)
            link = path.with_name("link")
            link.symlink_to(path)
            with self.assertRaises(ValueError):
                images.digest(link)

    def test_pdf_transport_joins_both_clients_and_rechecks_warm_bytes(self):
        # Use real subprocess pipes, replacing only the isolated Docker endpoints.
        popen = subprocess.Popen
        image = "sha256:" + "1"*64
        stream = b"synthetic"
        broken = ""
        calls = []

        def engine(argv, **options):
            self.assertEqual(set(options["env"]), {"PATH", "LANG"})
            if "save" in argv:
                self.assertEqual(argv[-1], image)
                action = "save"
                code = f"import sys; sys.stdout.buffer.write({stream!r})"
            else:
                self.assertIn("load", argv)
                action = "load"
                if "-i" in argv:
                    self.assertEqual(argv[-1], str(images.ARCHIVE))
                    code = "import sys"
                else:
                    code = f"import sys; assert sys.stdin.buffer.read() == {stream!r}"
            calls.append(action)
            return popen([sys.executable, "-I", "-c", code + f"; sys.exit({int(action == broken)})"], **options)

        with (tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, {}, clear=True),
              patch.object(images, "ARCHIVE", Path(tmp).resolve() / "images"),
              patch.object(images, "PENDING", Path(tmp).resolve() / "pending"),
              patch.object(images.subprocess, "Popen", side_effect=engine)):
            images.transfer(image, "pdf")
            os.environ["KEEL_CI_PDF_EXPORT_DAY"] = images.today()
            images.transfer(image, "deadlines")
            self.assertFalse(images.ARCHIVE.exists())
            for broken in ("save", "load"):
                with self.assertRaisesRegex(ValueError, "transfer failed"):
                    images.transfer(image, "deadlines")
            broken = ""
            images.ARCHIVE.write_bytes(stream)
            os.environ["KEEL_CI_PDF_IMAGES"] = json.dumps(dict(
                day=images.today(), scanner=image, checksum=images.digest(images.ARCHIVE)))
            calls.clear()
            images.transfer(image, "pdf")
            self.assertEqual(calls, ["load"])
            images.ARCHIVE.write_bytes(b"substitution")
            with self.assertRaisesRegex(ValueError, "verified selection"):
                images.transfer(image, "pdf")
            self.assertEqual(calls, ["load"])

    def test_pdf_transport_binds_staged_export_to_promoted_capture_and_storage(self):
        import io
        day = "2026-01-02"
        with (tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, dict(
                GITHUB_REF=images.MAIN, GITHUB_REPOSITORY=images.REPO, RUNNER_ENVIRONMENT="github-hosted",
                ImageOS="ubuntu24", RUNNER_ARCH="X64", GROUP="pdf", GITHUB_EVENT_NAME="push", BUILD_DAY=day,
                GITHUB_RUN_ID="41", GITHUB_RUN_ATTEMPT="1"), clear=True),
              patch.object(images, "today", return_value=day), patch.object(images, "prefix", return_value="base-"),
              patch.object(images, "PENDING", Path(tmp).resolve() / "pending"),
              patch.object(images, "VERIFIED", Path(tmp).resolve() / "verified"),
              patch.object(images, "ARCHIVE", Path(tmp).resolve() / "archive"),
              patch.object(images, "inventory", return_value=[]) as listing,
              patch.object(images, "output") as output, patch.object(images.subprocess, "Popen") as pipe):
            images.main("select")
            output.assert_any_call("pdf_export_day", day)
            os.environ["KEEL_CI_PDF_EXPORT_DAY"] = day
            ids = ["sha256:" + digit*64 for digit in "123"]
            images.PENDING.mkdir()
            for suffix, image in zip(("", ".probe", ".scanner"), ids):
                (images.PENDING / ("pdf-sandbox.json" + suffix)).write_text(json.dumps(dict(
                    socket=f"/run/user/{os.getuid()}/docker.sock", image=image, version=1)))
            engine = pipe.return_value.__enter__.return_value
            engine.wait.return_value = 0
            stream = b"synthetic archive"
            engine.stdout = io.BytesIO(stream)
            with patch.object(images, "MAX_BYTES", len(stream)-1):
                images.transfer(ids[-1], "pdf")
            engine.stdin.write.assert_called_with(stream)
            self.assertFalse((images.PENDING / "images.binding").exists())
            (images.PENDING / "images.tar").unlink()
            engine.stdout = io.BytesIO(stream)
            images.transfer(ids[-1], "pdf")
            self.assertEqual(pipe.call_args_list[-2].args[0][-3:], ids)
            images.main("save")
            self.assertFalse(images.ARCHIVE.exists(), "unpromoted capture")
            images.PENDING.rename(images.VERIFIED)
            listing.return_value = [dict(key="other", size_in_bytes=7*1024*images.MIB)]
            images.main("save")
            self.assertFalse(images.ARCHIVE.exists(), "storage no longer available")
            listing.return_value = []
            for file in ("images.tar", "pdf-sandbox.json.probe"):
                candidate = images.VERIFIED / file
                original = candidate.read_bytes()
                candidate.write_bytes(b"changed" if file == "images.tar" else original.replace(b"2"*64, b"4"*64))
                with self.assertRaisesRegex(ValueError, "promoted candidate"):
                    images.main("save")
                candidate.write_bytes(original)
            images.main("save")
            self.assertEqual(images.ARCHIVE.read_bytes(), stream)
            key = output.call_args.args[1]
            self.assertEqual(images.verify(images.ARCHIVE, key, "base-", day)["scanner"], ids[-1])

    def test_pdf_cache_reserves_aggregate_headroom_and_refuses_incomplete_accounting(self):
        day = "2026-01-10"
        ref = "refs/pull/5/merge"
        entries = [{"key": "keel-pdf-previous", "size_in_bytes": 1024 * images.MIB, "created_at": day, "ref": ref}]
        self.assertTrue(images.can_save(entries, day, ref))
        private = dict(entries[0], size_in_bytes=2 * 1024 * images.MIB - images.RESERVE)
        self.assertTrue(images.can_save([private], day, ref))
        one_more = dict(private, size_in_bytes=private["size_in_bytes"] + 1, ref="refs/pull/6/merge")
        self.assertFalse(images.can_save([one_more], day, ref))
        self.assertTrue(images.can_save([one_more], day, images.MAIN))
        self.assertTrue(images.can_save([dict(one_more, ref=images.MAIN)], day, ref))
        at_limit = dict(entries[0], size_in_bytes=4 * 1024 * images.MIB - images.RESERVE)
        self.assertTrue(images.can_save([at_limit], day, images.MAIN))
        self.assertFalse(images.can_save([dict(at_limit, size_in_bytes=at_limit["size_in_bytes"] + 1)], day, images.MAIN))
        self.assertFalse(images.can_save(entries * 4, day, images.MAIN))
        other = {"key": "other-cache", "size_in_bytes": 6 * 1024 * images.MIB}
        self.assertFalse(images.can_save([*entries, other], day, images.MAIN))
        self.assertFalse(images.can_save(entries, "2026-01-17", images.MAIN))
        with patch.object(images, "api", return_value={"total_count": 2, "actions_caches": entries}):
            with self.assertRaises(ValueError):
                images.inventory()


    def test_build_caches_track_material_inputs_independently_of_scheduling(self):
        web = runpy.run_path(str(Path(__file__).with_name("ci-web-build.py")))
        workflow = ".github/workflows/native-verification.yml"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            def git(*args):
                subprocess.run(["git", "-c", "user.name=Synthetic", "-c", "commit.gpgsign=false",
                                "-c", "user.email=123+test@users.noreply.github.com", *args],
                               check=True, cwd=root, capture_output=True, timeout=5)

            git("init", "-q")
            source = (ci.ROOT / workflow).read_bytes()
            fixed = {"cwd": tmp}
            real = subprocess.check_output

            def update(data, *files):
                for name in files:
                    path = root / name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(data)
                git("add", "--", *files)
                git("commit", "-qm", "synthetic")
                with patch.object(subprocess, "check_output", side_effect=lambda args: real(args, **fixed)):
                    return images.prefix("2026-01-01"), web["prefix"]("2026-01-01")

            initial = update(source, workflow)
            self.assertEqual(update(source + b"\n# new scheduling\n", workflow), initial)
            # One synthetic commit covers all inert edits. Any extra input
            # changes the digest. Probe material inputs one at a time below.
            self.assertEqual(update(
                b"verification only", "scripts/ci-shards.py", "scripts/ci-disposable-linux.py",
                "scripts/ci-draft-checks.py", "scripts/ci-draft-plan.py", "scripts/ci-run-timing.py",
                "scripts/ci-performance.py",
                "scripts/ci-browser-seed.ts", "scripts/browser-test-provision.ts",
                "scripts/check-public-data.mjs", "scripts/install-privacy-hooks.mjs",
                "scripts/check-public-data.test.ts", "scripts/ci-artifact-budget.test.ts",
                "scripts/lint-typecheck.test.ts", "scripts/__snapshots__/runtime-work-inventory.test.ts.snap",
                "e2e/position.spec.ts", "e2e/position.spec.ts-snapshots/image.png", "e2e/stateful-view.ts",
                "e2e/api-mocked-test.ts", "e2e/stable-capture.ts", "e2e/synthetic-chrome.ts",
                "e2e/ui-catalogue-controls.ts", "scripts/pilot_native.py", "scripts/browser-test-files.json",
                "scripts/populated-migration-d1-cost.test.ts", "scripts/public-source-reviews-d1-cost.test.ts",
                "scripts/test-support/populated-migration.ts", "scripts/test-support/public-inventory-cost-worker.ts",
                "scripts/preview-deployment-migrations.ts", "docs/engineering/ci-performance.md",
                "scripts/app-access.test.ts", "scripts/owner-api-eval.test.ts", "scripts/replay-astra.ts",
                "docs/api/README.md", "docs/api/owner-evals.md"), initial)
            previous = initial
            for file, pdf, assets in [
                    ("scripts/pdf-sandbox/Dockerfile", True, True),
                    ("scripts/pdf-sandbox/reader.py", True, True),
                    ("scripts/test-support/ci-pdf-images.ts", True, True),
                    ("scripts/ci-pdf-images.py", True, True),
                    ("apps/web/src/App.tsx", False, True),
                    ("e2e/fixture.ts", False, True),
                    ("e2e/investment-holdings-fixtures.ts", False, True),
                    ("e2e/ui-catalogue/stateful-view.ts", False, True),
                    ("e2e/ui-catalogue/demo.tsx", False, True),
                    ("apps/web/src/fixture.test.tsx", False, True),
                    ("docs/product/ui-library.md", False, True),
                    ("scripts/browser-test-readiness.ts", False, True),
                    ("scripts/test-support/new-helper.ts", False, True),
                    ("scripts/new-d1-cost.test.ts", False, True),
                    ("scripts/ui-catalogue-plugin.ts", False, True),
                    ("pnpm-lock.yaml", True, True)]:
                current = update(b"changed", file)
                self.assertEqual(tuple(x != y for x, y in zip(previous, current)), (pdf, assets), file)
                previous = current
            tools = source.replace(b"fetch node https://", b"fetch node https://example.invalid/")
            self.assertTrue(all(x != y for x, y in zip(previous, update(tools, workflow))))
            with self.assertRaisesRegex(ValueError, "build tools"):
                update(b"missing pins", workflow)

    def test_web_reuse_requires_verified_scope_and_bounded_storage(self):
        web = runpy.run_path(str(Path(__file__).with_name("ci-web-build.py")))
        day, ref = "2026-01-01", "refs/pull/5/merge"
        base = web["PLATFORM"] + day + "-" + "b" * 64 + "-"
        key = base + "41-1-" + "a" * 64
        row = dict(ref=ref, key=key, size_in_bytes=4096, created_at=day)
        step = dict(name=web["STEP"] + " " + images.binding(key), conclusion="success")
        job = dict(name="Native execution / " + web["JOB"], conclusion="success", steps=[step])
        run = dict(event="pull_request", conclusion="success", head_repository={"full_name": images.REPO},
                   pull_requests=[{"number": 5}], path=".github/workflows/ci.yml", run_started_at=day, jobs=[job])
        with patch.dict(web["CACHE"]["choose"].__globals__, api=lambda _: run):
            self.assertEqual(web["choose"]([row], ref, day, base), key)
            for bad in (dict(ref=images.MAIN), dict(created_at="2025-12-31"), dict(key=key + "0"),
                        dict(ref="refs/pull/6/merge"), dict(size_in_bytes=web["RESERVE"] + 1)):
                self.assertFalse(web["choose"]([row | bad], ref, day, base))
            self.assertFalse(web["choose"]([row], ref, day, base.replace("b" * 64, "c" * 64)))
            self.assertFalse(web["choose"]([row], images.MAIN, day, base))
            # The day in the key still belongs to the successful producer.
            # A midnight rollover alone cannot invalidate identical assets.
            for today, expected in (("2026-01-02", key), ("2025-12-31", ""),
                                    ("2026-01-07", key), ("2026-01-08", "")):
                current = base.replace(day, today)
                self.assertEqual(web["choose"]([row], ref, today, current), expected)
                self.assertEqual(web["restore_prefix"](key, today, current), base if expected else None)
            tomorrow = "2026-01-02"
            current = base.replace(day, tomorrow)
            run["run_started_at"] = tomorrow
            self.assertFalse(web["choose"]([row], ref, tomorrow, current))
            run["run_started_at"] = day
            self.assertFalse(web["choose"]([row | dict(created_at=tomorrow)], ref, tomorrow, current))
            self.assertFalse(web["choose"]([row], images.MAIN, tomorrow, current))
            self.assertFalse(web["choose"]([row], ref, tomorrow, current.replace("b" * 64, "d" * 64)))
            with self.assertRaises(ValueError):
                web["restore_prefix"](key, tomorrow, base)
            # A newer matching entry with no successful provenance cannot
            # cause a separate round of requests for each older UTC day.
            new = row | dict(created_at=tomorrow, key=key.replace(day, tomorrow))
            self.assertFalse(web["choose"]([row, new], ref, tomorrow, current))
            step["conclusion"] = "skipped"
            self.assertFalse(web["choose"]([row], ref, day, base))
            self.assertFalse(web["choose"]([row], ref, tomorrow, current))
        mib = web["MIB"]
        budget = web["archive_budget"]
        self.assertEqual(budget([], day, ref), 0)
        self.assertEqual(budget([row], day, images.MAIN), 24 * mib)
        self.assertEqual(budget([dict(row, created_at="2025-12-25")], day, images.MAIN), 0)
        # A previous PR still counts against the web cap. Reserve 2 MiB for transport.
        previous = dict(row, size_in_bytes=240 * mib)
        self.assertEqual(budget([previous], day, images.MAIN), 14 * mib)
        other = dict(row, key="other", size_in_bytes=(7 * 1024 - 256) * mib - images.RESERVE + 1)
        self.assertEqual(budget([previous, other], day, images.MAIN), 14 * mib - 1)
        self.assertEqual(budget([dict(previous, size_in_bytes=255 * mib)], day, images.MAIN), 0)
        self.assertEqual(budget([dict(previous, key="keel-web-v1-old")], day, images.MAIN), 14 * mib)
        self.assertEqual(budget([row] * 99, day, images.MAIN), 0)

    def test_web_deduplication_requires_both_successful_main_producers_and_the_original_bytes(self):
        web = runpy.run_path(str(Path(__file__).with_name("ci-web-build.py")))
        day, today = "2026-01-01", "2026-01-03"
        old = web["PLATFORM"] + day + "-" + "a" * 64 + "-"
        new = web["PLATFORM"] + today + "-" + "b" * 64 + "-"
        sha = "c" * 64
        target = old + "41-1-" + sha
        obj = dict(ref=images.MAIN, key=target, size_in_bytes=4096, created_at=day)
        def metadata(key, stamp):
            step = dict(name=web["STEP"] + " " + images.binding(key), conclusion="success")
            job = dict(name="Exact merged commit / " + web["JOB"], conclusion="success", steps=[step])
            return dict(event="push", conclusion="success", head_repository={"full_name": images.REPO},
                        head_branch="main", path=".github/workflows/post-merge.yml", run_started_at=stamp, jobs=[job])
        source = metadata(target, day)
        def publish(entries, checksum=sha, budget=512):
            return web["publication"](entries, today, new, "52-2", checksum, 4096, budget)
        with patch.dict(web["CACHE"]["choose"].__globals__, api=lambda _: source):
            link = publish([obj])
            self.assertEqual(web["archive_key"](link, new), target)
            self.assertFalse(publish([obj], "d" * 64))
            self.assertFalse(publish([obj], budget=len(target)-1))
            self.assertFalse(publish([dict(obj, ref="refs/pull/12/merge")]))
            self.assertFalse(web["publication"]([obj], day, old, "42-1", sha, 4096, 4096))
            self.assertEqual(publish([], budget=4096), new + "52-2-" + sha)
            self.assertFalse(publish([], budget=4095))
        row = dict(obj, key=link, size_in_bytes=len(target), created_at=today)
        proof = metadata(link, today)
        calls = []
        def read(path):
            calls.append(path)
            return proof if path.startswith("runs/52/attempts/2") else source
        def select(items):
            calls.clear()
            result = web["choose"](items, "refs/pull/13/merge", today, new)
            self.assertLessEqual(len(calls), 4)
            return result
        with patch.dict(web["CACHE"]["choose"].__globals__, api=read):
            self.assertEqual(select([obj, row]), link)
            for producer in (source, proof):
                with patch.dict(producer, conclusion="failure"):
                    self.assertFalse(select([obj, row]))
                with patch.dict(producer["jobs"][0], steps=[]):
                    self.assertFalse(select([obj, row]))
            for invalid in ([row], [row, row], [obj, dict(row, ref="refs/pull/13/merge")],
                            [obj, dict(row, key=link.replace(sha, "d" * 64))],
                            [row, dict(obj, created_at=today)], [row, dict(obj, ref="refs/pull/13/merge")]):
                self.assertFalse(select(invalid))
        late = "2026-01-08"
        self.assertIsNone(web["restore_prefix"](link, late, new.replace(today, late)))

    def test_web_reuse_rejects_unsafe_assets_and_requires_a_fresh_matching_build(self):
        import hashlib
        import zipfile
        web = runpy.run_path(str(Path(__file__).with_name("ci-web-build.py")))
        verify = runpy.run_path(str(Path(__file__).with_name("ci-parallel.py")))["verify_web_builds"]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            src, dest, archive = root / "production", root / "copy", root / "cache"
            (src / "assets").mkdir(parents=True)
            (src / "index.html").write_bytes(b"synthetic")
            asset = src / "assets/app.js"
            asset.write_bytes(b"initial")
            fresh = dict(web=web["fingerprint"](src), restored=False)
            base = web["PLATFORM"] + "test-"
            checksum = web["pack"](src, archive, fresh["web"], web["LIMIT"])
            # Include the ZIP directory in the limit, even when every asset fits.
            packed = archive.stat().st_size
            self.assertEqual(web["pack"](src, root / "exact", fresh["web"], packed), checksum)
            with self.assertRaisesRegex(ValueError, "Oversized web build"):
                web["pack"](src, root / "over", fresh["web"], packed - 1)
            key = base + "41-1-" + checksum
            web["restore"](archive, dest, key, base)
            hit = dict(web=web["fingerprint"](dest), restored=True)
            # A successful lookup on the producer may only suppress a save.
            # A leaked restore key must fail before the archive can be read.
            with patch.dict(os.environ, KEEL_WEB_BUILD_KEY=key), patch.object(setup, "run") as build:
                with self.assertRaisesRegex(ValueError, "Clean build owner"):
                    setup.browser_build("sources")
                build.assert_not_called()
            verify(dict(sources=fresh, mocked=hit, gallery=fresh))
            verify(dict(sources=fresh, browsers=hit, positions=hit, development=hit))
            for wrong in (dict(mocked=fresh), dict(browsers=fresh, sources=hit), dict(sources=fresh, gallery={})):
                with self.assertRaises(ValueError):
                    verify(wrong)
            asset.write_bytes(b"changed")
            with self.assertRaises(ValueError):
                verify(dict(sources=dict(fresh, web=web["fingerprint"](src)), gallery=hit))
            with self.assertRaises(ValueError):
                web["pack"](src, root / "changed", fresh["web"], web["LIMIT"])
            archive.write_bytes(b"tampered")
            with self.assertRaisesRegex(ValueError, "checksum"):
                web["restore"](archive, root / "untrusted", key, base)
            with zipfile.ZipFile(archive, "w") as bundle:
                bundle.writestr("assets/../../escape.js", b"unsafe")
            unsafe = zlib.compress(archive.read_bytes())
            for payload in (unsafe, unsafe[:-1], unsafe + unsafe, zlib.compress(bytes(web["LIMIT"] + 1))):
                archive.write_bytes(payload)
                with self.assertRaises(ValueError):
                    web["restore"](archive, root / "untrusted", key[:-64] + hashlib.sha256(payload).hexdigest(), base)
            self.assertFalse((root / "escape.js").exists())
            self.assertFalse((root / "untrusted").exists())
            (src / "assets/link.js").symlink_to(asset)
            with self.assertRaises(ValueError):
                web["fingerprint"](src)

    def test_hosted_cache_owns_distinct_bounded_phases_without_local_opt_in(self):
        environment = {"GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "github-hosted",
                       "RUNNER_OS": "Linux", "RUNNER_ARCH": "X64", "ImageOS": "ubuntu24"}
        with tempfile.TemporaryDirectory() as directory:
            artifacts = Path(directory).resolve() / ".tugling/local/pilot"
            root = setup.prepare_unit_compile_cache(artifacts)
            self.assertEqual(root.stat().st_mode & 0o777, 0o700)
            with self.assertRaises(FileExistsError):
                setup.prepare_unit_compile_cache(artifacts)
            environment[setup.NODE_CACHE_VARIABLE] = str(root)
            with self.assertRaises(ValueError):
                setup.start_unit_compile_cache(artifacts, "preflight", {})
            with (patch.object(setup.platform, "system", return_value="Linux"),
                  patch.object(setup.platform, "machine", return_value="x86_64"),
                  patch.object(setup.platform, "freedesktop_os_release", return_value={"ID": "ubuntu", "VERSION_ID": "24.04"})):
                with self.assertRaises(ValueError):
                    setup.start_unit_compile_cache(artifacts, "vitest-main", environment)
                with self.assertRaises(ValueError):
                    setup.start_unit_compile_cache(artifacts, "preflight", {**environment, setup.NODE_CACHE_VARIABLE: str(root / "foreign")})
                poisoned = root / "preflight"
                poisoned.write_text("synthetic file in a directory slot")
                with self.assertRaisesRegex(ValueError, "phase must be a directory"):
                    setup.admit_unit_compile_cache(root)
                poisoned.unlink()
                strict = setup.start_unit_compile_cache(artifacts, "preflight", environment)
                for phase in ("preflight", "vitest"):
                    with self.assertRaises(ValueError):
                        setup.start_unit_compile_cache(artifacts, phase, environment)
                main = setup.start_unit_compile_cache(artifacts, "vitest-main", environment)
                self.assertNotEqual(strict, main)
                cache_env = {key: value for key, value in os.environ.items()
                             if key not in ("NODE_DISABLE_COMPILE_CACHE", "NODE_COMPILE_CACHE")}
                cache_env["NODE_COMPILE_CACHE"] = str(main)
                probe = """
import { enableCompileCache, getCompileCacheDir, constants } from 'node:module';
import { spawnSync } from 'node:child_process';
const child = spawnSync(process.execPath, ['--input-type=module', '-e',
  `import { getCompileCacheDir } from 'node:module';
   console.log(getCompileCacheDir());`], { encoding: 'utf8' });
if (child.status !== 0 || child.stderr) process.exit(1);
console.log(JSON.stringify({ enabled: enableCompileCache().status === constants.compileCacheStatus.ALREADY_ENABLED,
  direct: getCompileCacheDir(), child: child.stdout.trim() }));
"""
                result = subprocess.run(["node", "--input-type=module", "-e", probe], env=cache_env,
                                        text=True, capture_output=True, check=True, timeout=5)
                observed = json.loads(result.stdout)
                self.assertTrue(observed["enabled"])
                self.assertEqual(observed["direct"], observed["child"])
                self.assertTrue(Path(observed["direct"]).is_relative_to(main))
                setup.admit_unit_compile_cache(root)
                sentinel = artifacts / "unowned"
                sentinel.write_text("synthetic")
                alias = main / "foreign"
                alias.symlink_to(sentinel)
                with self.assertRaises(ValueError):
                    setup.admit_unit_compile_cache(root)
                alias.unlink()
                alias.write_text("synthetic")
                alias.chmod(0o666)
                with self.assertRaises(ValueError):
                    setup.admit_unit_compile_cache(root)
                alias.chmod(0o600)
                with alias.open("r+b") as oversized:
                    oversized.truncate(64 * 1024**2 + 1)
                with self.assertRaises(ValueError):
                    setup.admit_unit_compile_cache(root)
                alias.unlink()
                (root / "unexpected").mkdir()
                with self.assertRaises(ValueError):
                    setup.admit_unit_compile_cache(root)
                self.assertEqual(sentinel.read_text(), "synthetic")

    def test_distinguishes_closed_rootful_socket_from_live_or_unsafe_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "docker.sock"
            self.assertFalse(setup.closed_rootful_socket(path, os.getuid()))
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
                listener.bind(str(path))
                listener.listen(1)
                with self.assertRaisesRegex(ValueError, "accepting connections"):
                    setup.closed_rootful_socket(path, os.getuid())
            self.assertTrue(setup.closed_rootful_socket(path, os.getuid()))
            with self.assertRaisesRegex(ValueError, "owner"):
                setup.closed_rootful_socket(path, os.getuid() + 1)
            alias = Path(directory) / "alias.sock"
            alias.symlink_to(path)
            with self.assertRaisesRegex(ValueError, "type"):
                setup.closed_rootful_socket(alias, os.getuid())
            regular = Path(directory) / "regular.sock"
            regular.write_text("not a socket")
            with self.assertRaisesRegex(ValueError, "type"):
                setup.closed_rootful_socket(regular, os.getuid())

    def test_rootful_service_check_rejects_missing_duplicate_or_unsafe_units(self):
        units = ("docker.service", "docker.socket", "containerd.service")
        records = [f"UnitFileState=masked\nId={unit}\nActiveState=inactive" for unit in units]
        good = "\n\n".join(reversed(records))
        with (patch.object(setup, "run", return_value=good) as show,
              patch.object(setup, "closed_rootful_socket", return_value=False) as socket_check,
              patch.object(os.path, "lexists", return_value=False)):
            setup.assert_rootful_docker_disabled()
            self.assertEqual(show.call_count, 1)
            self.assertTrue(set(units) <= set(show.call_args.args))
            socket_check.assert_called_once_with("/run/docker.sock", 0)
            socket_check.reset_mock()
            for report in ("", records[0], good.replace(units[1], units[0]),
                           good.replace("inactive", "active", 1), good.replace("masked", "enabled", 1),
                           good.replace("Id=", "ActiveState=active\nId=", 1),
                           good.replace("UnitFileState=masked\n", "", 1)):
                show.return_value = report
                with self.subTest(report=report), self.assertRaises(ValueError):
                    setup.assert_rootful_docker_disabled()
            socket_check.assert_not_called()

    def test_only_pdf_capture_can_omit_reviewed_font_packs(self):
        with (patch.dict(os.environ, GROUP="pdf", KEEL_CI_INSTALL_EXTRAS="0"),
              patch.object(setup, "run", return_value="5:28.0")):
            capture = setup.package_plan(True, browser=True, prepare=False, early_index=True)
            manual = setup.package_plan(True, browser=True, prepare=False)
            os.environ["GROUP"] = "gallery"
            visual = setup.package_plan(False, browser=True, prepare=False, early_index=True)
            full = setup.package_plan(True, browser=True, prepare=False, early_index=True)
        self.assertNotEqual(capture[-1], full[-1])
        self.assertEqual(full, manual)
        self.assertEqual(set(visual[3]), set(setup.CHROMIUM_PACKAGES))
        self.assertEqual(set(full[3]) - set(capture[3]), setup.CAPTURE_UNUSED_FONTS)
        self.assertTrue({"fonts-liberation", "libnss3", "libgbm1", "xvfb", "uidmap"} <= set(capture[3]))
        self.assertTrue(all(name.startswith(("fonts-", "xfonts-")) for name in setup.CAPTURE_UNUSED_FONTS))

        missing = "Missing system dependencies (1):\n  fonts-noto-color-emoji\n"
        with patch.object(setup, "run") as command:
            command.side_effect = subprocess.CalledProcessError(1, "install-deps", output=missing)
            setup.check_chromium_dependencies({"GROUP": "pdf"}, capture=True)
            with self.assertRaises(ValueError):
                setup.check_chromium_dependencies({"GROUP": "gallery"}, capture=True)
            with self.assertRaises(subprocess.CalledProcessError):
                setup.check_chromium_dependencies({"GROUP": "gallery"})
            for code, output in ((2, missing), (1, None), (1, ""), (1, missing.replace("(1)", "(2)")),
                                 (1, missing.replace("fonts-noto-color-emoji", "libgbm1")),
                                 (1, missing.replace("(1)", "(2)") + "  fonts-noto-color-emoji\n"),
                                 (1, missing + "unexpected\n")):
                command.side_effect = subprocess.CalledProcessError(code, "install-deps", output=output)
                with self.subTest(code=code, output=output), self.assertRaises(subprocess.CalledProcessError):
                    setup.check_chromium_dependencies({"GROUP": "pdf"}, capture=True)

    def test_read_ahead_bounds_io_and_never_trusts_writable_files(self):
        from contextlib import nullcontext
        from types import SimpleNamespace

        mib = 1024 * 1024
        with (patch.object(setup.time, "monotonic", return_value=0) as clock,
              patch.object(os, "open", return_value=99) as opened,
              patch.object(os, "scandir", side_effect=PermissionError) as scan,
              patch.object(os, "close") as closed, patch.object(os, "fstat") as info,
              patch.object(os, "POSIX_FADV_WILLNEED", 3, create=True),
              patch.object(os, "posix_fadvise", create=True) as hint, patch("builtins.print")):
            def file(uid=0, mode=0o100644):
                return SimpleNamespace(st_uid=uid, st_mode=mode, st_size=1024 * mib)

            info.return_value = file()
            setup.advise_setup_files(False)
            opened.assert_called_once_with("/var/lib/dpkg/status", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            self.assertEqual(sum(call.args[2] for call in hint.call_args_list), 32 * mib)
            hint.reset_mock()
            setup.advise_setup_files(True)
            self.assertEqual(sum(call.args[2] for call in hint.call_args_list), (384 + 32) * mib)
            self.assertEqual(closed.call_count, opened.call_count)
            opened.reset_mock()
            closed.reset_mock()
            hint.reset_mock()
            base = "archive_dists_noble_universe_binary-amd64_Packages"
            names = (base.replace("noble", "noble-security"), base + ".partial", base + ".lz4", base)
            scan.side_effect = [nullcontext([SimpleNamespace(name=name, path=name) for name in names]), PermissionError]
            setup.advise_setup_files(False, parallel=True)
            self.assertEqual([c.args[0] for c in opened.call_args_list], [base + ".lz4", "/var/lib/dpkg/status"])
            self.assertEqual(sum(call.args[2] for call in hint.call_args_list), (96 + 32) * mib)
            # Only library headers may use space left by dpkg. A large
            # library or an unsafe file must not consume the remainder.
            opened.reset_mock()
            closed.reset_mock()
            hint.reset_mock()
            names = ("libexample.a", "libexample.so.1.2", "libunsafe.so", "libnext.so", "libextra.so")
            scan.side_effect = [PermissionError, PermissionError,
                                nullcontext([SimpleNamespace(name=n, path=n) for n in names])]
            info.side_effect = [SimpleNamespace(st_uid=0, st_mode=0o100644, st_size=32 * mib - 4500),
                                file(), file(mode=0o100666), file()]
            setup.advise_setup_files(False, parallel=True)
            self.assertEqual([c.args[0] for c in opened.call_args_list][1:], list(names[1:4]))
            self.assertEqual([c.args[1:3] for c in hint.call_args_list[-2:]], [(0, 4096), (0, 404)])
            self.assertEqual(sum(c.args[2] for c in hint.call_args_list), 32 * mib)
            self.assertEqual(closed.call_count, opened.call_count)
            info.side_effect = None
            scan.side_effect = PermissionError
            hint.reset_mock()
            for unsafe in (file(uid=1001), file(mode=0o100664), file(mode=0o10644)):
                info.return_value = unsafe
                setup.advise_setup_files(True)
            hint.assert_not_called()
            info.return_value = file()
            hint.side_effect = OSError
            setup.advise_setup_files(True)
            self.assertEqual(closed.call_count, opened.call_count)
            opened.reset_mock()
            clock.side_effect = iter([0, *([0.25] * 12)])
            setup.advise_setup_files(True)
            opened.assert_not_called()

    def test_apt_helpers_match_the_signed_install_and_refuse_changed_inputs(self):
        from types import SimpleNamespace

        for docker in (False, True):
            with (self.subTest(docker=docker), patch.object(setup, "package_mirrors", return_value=None),
                  patch.object(setup, "login_notice", return_value=None), patch.object(Path, "is_file", return_value=True),
                  patch.object(setup, "run", return_value="5:28.0") as run,
                  patch.object(setup, "rootless_extras", return_value=("docker-ce-rootless-extras=5:28.0",)),
                  patch.dict(os.environ, KEEL_CI_INSTALL_EXTRAS=str(int(docker))),
                  patch.object(setup, "require_package_index"), patch.object(setup, "stage_user_delegation")):
                setup.start_package_index(rootless=docker)
                config, service = run.call_args_list[-2:]
                self.assertEqual(config.args, ("sudo", "tee", str(setup.INSTALL_CONFIG)))
                contents = config.kwargs["contents"]
                update, install = service.args[-1].split("echo keel-apt-install")
                self.assertNotIn("APT_CONFIG", update)
                self.assertIn(f"APT_CONFIG={setup.INSTALL_CONFIG} /usr/bin/apt-get install", install)
                parts = "/etc/apt/keel-ci.list.d" if docker else "-"
                self.assertIn(f'Dir::Etc::SourceParts "{parts}";', contents)
                self.assertIn('Dir::Etc::SourceList "/etc/apt/sources.list.d/ubuntu.sources";', contents)
                for line in contents.splitlines():
                    key, value = line.removesuffix('";').split(' "')
                    self.assertTrue(key.startswith(("Dir::Etc::Source", "Acquire::")))
                    for command in (update, install):
                        self.assertIn(f" -o {key}={value} ", command)

                def join():
                    return setup.install_system_packages(rootless=docker, browser=True, early_index=True)

                info = SimpleNamespace(st_mode=0o100644, st_uid=0, st_size=len(contents))
                with (patch.object(Path, "lstat", return_value=info),
                      patch.object(Path, "read_bytes", return_value=contents.encode()) as read):
                    self.assertEqual(join(), {"APT_CONFIG": str(setup.INSTALL_CONFIG)})
                    for mode, owner, data in ((0o120777, 0, contents), (0o100664, 0, contents),
                                              (0o100600, 1001, contents), (0o100644, 0, contents.swapcase())):
                        info.st_mode, info.st_uid = mode, owner
                        read.return_value = data.encode()
                        with self.assertRaisesRegex(ValueError, "helper configuration"):
                            join()

    def test_package_service_keeps_non_banner_hooks_and_rejects_plan_drift(self):
        with (tempfile.TemporaryDirectory() as tmp, patch.object(setup, "run") as install,
              patch.object(setup, "APT_MIRRORS", Path(tmp) / "mirrors"),
              patch.object(setup, "UPDATE_NOTIFIER", Path(tmp) / "notifier"),
              patch.object(setup, "apt_sources", return_value=())):
            stamp = "if [ -d /var/lib/update-notifier ]; then touch /var/lib/update-notifier/dpkg-run-stamp; fi"
            notice = "/usr/lib/update-notifier/update-motd-updates-available 2>/dev/null || true"
            standard = (f'DPkg::Post-Invoke {{"{stamp}; {notice}";}};\n'
                        f'APT::Update::Post-Invoke-Success {{"{notice}";}};\n')
            hook = setup.UPDATE_NOTIFIER
            hook.write_text(standard)
            setup.start_package_index()
            written, service = install.call_args_list
            self.assertEqual(written.args, ("sudo", "tee", setup.STAMP_ONLY))
            self.assertEqual(written.kwargs["contents"], f'DPkg::Post-Invoke {{"{stamp}";}};\n')
            self.assertIn(f"--property=BindReadOnlyPaths={setup.STAMP_ONLY}:{hook}", service.args)
            self.assertEqual(hook.read_text(), standard)
            unit = next(arg for arg in service.args if arg.startswith("--unit="))
            self.assertEqual(unit, "--unit=" + setup.package_plan(False, browser=True, prepare=False,
                                                                   early_index=True)[-1])
            # A new operation, even one the same length, must survive.
            target = Path(tmp) / "target"
            target.write_text(standard)
            for altered in (None, standard + 'DPkg::Post-Invoke {"true";};\n',
                            standard.replace("touch", "other"), "symlink"):
                hook.unlink(missing_ok=True)
                if altered == "symlink":
                    hook.symlink_to(target)
                elif altered is not None:
                    hook.write_text(altered)
                install.reset_mock()
                setup.start_package_index()
                fallback, = install.call_args_list
                self.assertNotIn(unit, fallback.args)
                self.assertNotIn("BindReadOnlyPaths", " ".join(fallback.args))
                self.assertEqual(fallback.args[-1], service.args[-1])

    @patch.object(setup, "UBUNTU_SOURCE", Path("/nonexistent/keel/ubuntu.sources"))
    def test_requires_hosted_ubuntu_before_any_provisioning(self):
        environment = {"GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "github-hosted",
                       "RUNNER_OS": "Linux", "RUNNER_ARCH": "X64", "ImageOS": "ubuntu24"}
        release = {"ID": "ubuntu", "VERSION_ID": "24.04"}
        setup.require_hosted_vm(environment, "Linux", "x86_64", release, 1001)
        for key in environment:
            with self.subTest(key=key), self.assertRaises(ValueError):
                setup.require_hosted_vm({**environment, key: "unsupported"}, "Linux", "x86_64", release, 1001)
        for system, machine, version, uid in [("Darwin", "x86_64", "24.04", 1001),
                                               ("Linux", "aarch64", "24.04", 1001),
                                               ("Linux", "x86_64", "22.04", 1001),
                                               ("Linux", "x86_64", "24.04", 0)]:
            with self.subTest(system=system, machine=machine, version=version, uid=uid), self.assertRaises(ValueError):
                setup.require_hosted_vm(environment, system, machine, {**release, "VERSION_ID": version}, uid)
        with patch.dict(os.environ, {}, clear=True), patch.object(setup, "run") as provision:
            for tests_only in (False, True):
                with self.assertRaises(ValueError):
                    setup.main(tests_only=tests_only)
            with self.assertRaises(ValueError):
                setup.main(read_ahead=True)
            provision.assert_not_called()
        # Optional read-ahead can never stand in for a required setup mode.
        with (patch.object(setup, "require_hosted_vm"), patch.dict(os.environ, {"GROUP": "pdf"}),
              patch.object(setup, "advise_setup_files") as hints, patch.object(setup, "run") as provision):
            for other in ("start_index", "parallel", "tests_only", "build_browser", "prefetch"):
                with self.assertRaises(ValueError):
                    setup.main(read_ahead=True, **{other: True})
            os.environ["GROUP"] = "units"
            with self.assertRaises(ValueError):
                setup.main(read_ahead=True)
            hints.assert_not_called()
            provision.assert_not_called()
        # A successful package-index refresh cannot hide a failed browser
        # download, and a successful workspace install cannot hide stale apt.
        for failing in ("make", "sudo", "node"):
            def fail_one(command, *args, **kwargs):
                if command == failing:
                    raise subprocess.CalledProcessError(1, command)

            with self.subTest(failing=failing), patch.object(setup, "run", side_effect=fail_one):
                with self.assertRaises(subprocess.CalledProcessError):
                    setup.bootstrap_dependencies()

        # Unverified code must never be extracted or executed, even if the
        # workspace install would have supplied its own working browser.
        with patch.object(setup, "run") as install:
            def corrupt(*args):
                self.assertEqual(args[0], "curl")
                Path(args[-1]).write_bytes(b"corrupt browser installer")
            install.side_effect = corrupt
            with self.assertRaisesRegex(ValueError, "integrity mismatch"):
                setup.stage_browser(shell_only=True)
            with patch.object(setup, "CORE_VERSION", "unreviewed"):
                with self.assertRaisesRegex(ValueError, "lockfile"):
                    setup.stage_browser(shell_only=False)

        # No successful build can mask browser provisioning failure or vice versa.
        for group in ("positions", "development", "browsers"):
            with (self.subTest(group=group), tempfile.TemporaryDirectory() as temp,
                  patch.dict(os.environ, GROUP=group, GITHUB_ENV=str(Path(temp, "env")), RUNNER_TEMP=temp),
                  patch.object(setup, "require_hosted_vm"),
                  patch.object(setup, "run", return_value="cgroup2fs"),
                  patch.object(setup, "assert_rootful_docker_disabled"),
                  patch.object(setup, "stage_browser") as stage,
                  patch.object(setup, "install_browser_workspace") as workspace):
                Path(temp, "env").touch()
                setup.main(prefetch=True)
                setup.main(tests_only=True, parallel=True)
                stage.assert_called_once_with(shell_only=group != "browsers")
                workspace.assert_called_once_with(shell_only=group != "browsers")
                with self.assertRaisesRegex(ValueError, "verification host"):
                    setup.require_host_browser("sources")
            for failure in ("packages", "build", "install", "install-deps", "docker-before", "docker-after", None):
                completed = set()
                def event(name):
                    if name == failure:
                        raise subprocess.CalledProcessError(1, name)
                    if name == "install-deps":
                        self.assertTrue({"packages", "install"} <= completed)
                    if name == "docker-before":
                        self.assertIn("build", completed)
                    if name == "docker-after":
                        self.assertTrue({"docker-before", "install-deps"} <= completed)
                    completed.add(name)
                    return {"APT_CONFIG": "/run/synthetic-install.conf"} if name == "packages" else None

                def command(*args, **kwargs):
                    if args[0] == "pnpm":
                        self.assertEqual(args[1:], ("--filter", "@keel/web", "build"))
                        event("build")
                    else:
                        if args[2] == "install":
                            self.assertEqual("--only-shell" in args, group != "browsers")
                            self.assertNotEqual(kwargs["env"].get("APT_CONFIG"), "/run/synthetic-install.conf")
                        elif args[2] == "install-deps":
                            self.assertEqual(kwargs["env"]["APT_CONFIG"], "/run/synthetic-install.conf")
                        event(args[2])

                def verify():
                    setup.browser_build(group)
                    setup.require_host_browser(group)

                with (self.subTest(group=group, failure=failure),
                      patch.dict(os.environ, GROUP=group, KEEL_WEB_BUILD_KEY=""),
                      patch.object(setup, "require_hosted_vm"),
                      patch.object(setup.platform, "freedesktop_os_release", return_value={}),
                      patch.object(setup, "run", side_effect=command),
                      patch.object(setup, "install_system_packages", side_effect=lambda **kw: event("packages")),
                      patch.object(setup, "assert_rootful_docker_disabled", side_effect=lambda:
                                   event("docker-after" if "docker-before" in completed else "docker-before"))):
                    if failure:
                        with self.assertRaises(subprocess.CalledProcessError):
                            verify()
                    else:
                        verify()
                        self.assertIn("docker-after", completed)

        for browser, rootless, shell, target in (
            (True, True, True, "bootstrap-shell-ci"),
            (False, True, False, "bootstrap-workspace-ci"),
            (True, False, False, "bootstrap-ci"),
            (False, False, False, "bootstrap-workspace-ci"),
        ):
            with (self.subTest(target=target, rootless=rootless),
                  patch.object(setup, "run", return_value="5:28.0") as install,
                  patch.object(setup.subprocess, "run", return_value=subprocess.CompletedProcess([], 1, ""))):
                setup.bootstrap_dependencies(browser=browser, rootless=rootless, shell_only=shell)
                install.assert_any_call("make", target)
                commands = [call.args for call in install.call_args_list]
                apt = [cmd for cmd in commands if cmd[:2] == ("sudo", "apt-get")]
                self.assertEqual([cmd[2] for cmd in apt], ["update", "install"] if browser or rootless else [])
                if apt:
                    self.assertEqual("fonts-liberation" in apt[-1], browser)
                    self.assertEqual("uidmap" in apt[-1], rootless)
                    self.assertEqual("docker-ce-rootless-extras=5:28.0" in apt[-1], rootless)
                if browser:
                    self.assertEqual(commands[-1], ("node", "node_modules/@playwright/test/cli.js", "install-deps", "chromium", "--dry-run"))
                else:
                    self.assertFalse(any("playwright" in arg for cmd in commands for arg in cmd))

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "browser.log").write_text("")
            for result in ("failed", "", "ok\\nok", "ok"):
                (root / "browser").write_text(result + "\n")
                with patch.dict(os.environ, KEEL_TOOLS=directory), patch.object(setup, "run") as install:
                    if result == "ok":
                        setup.install_browser_workspace(shell_only=True)
                    else:
                        with self.assertRaises(ValueError):
                            setup.install_browser_workspace(shell_only=True)
                    install.assert_called_once_with("make", "bootstrap-workspace-ci")

        # Neither the browser nor the daemon can admit capture by itself.
        # A failed package install must keep Docker off.
        for failure in ("workspace", "stage", "packages", "download", "dependencies", "engine", None):
            started = threading.Event()
            ready = set()

            def complete(step):
                if failure == step:
                    raise RuntimeError(step)
                ready.add(step)
                return {}

            def install_tools(*args, env=None, capture=False):
                if args[0] == "make":
                    complete("workspace")
                elif "install-deps" in args:
                    self.assertTrue(capture)
                    self.assertTrue({"download", "packages"} <= ready)
                    complete("dependencies")
                else:
                    self.assertTrue({"stage", "workspace"} <= ready)
                    if failure != "packages":
                        self.assertTrue(started.wait(5))
                    complete("download")

            def engine(*args, parallel):
                self.assertTrue(parallel)
                self.assertTrue({"packages", "workspace"} <= ready)
                started.set()
                complete("engine")
                return "verified"

            with (self.subTest(failure=failure), patch.dict(os.environ, KEEL_TOOLS="", GROUP="pdf"),
                  patch.object(setup, "run", side_effect=install_tools),
                  patch.object(setup, "stage_browser", side_effect=lambda **kwargs: complete("stage")),
                  patch.object(setup, "install_system_packages", side_effect=lambda **kwargs: complete("packages")),
                  patch.object(setup, "prepare_rootless_engine", side_effect=engine)):
                if failure:
                    with self.assertRaisesRegex(RuntimeError, failure):
                        setup.prepare_capture_runtime("synthetic", 1001)
                    if failure in ("workspace", "stage", "packages"):
                        self.assertFalse(started.is_set())
                else:
                    self.assertEqual(setup.prepare_capture_runtime("synthetic", 1001), "verified")
                    self.assertIn("dependencies", ready)

        for changed in ("docker-ce", "docker-ce-rootless-extras"):
            with (self.subTest(changed=changed), patch.object(setup, "rootless_extras", return_value=()),
                  patch.object(setup, "run") as install):
                versions = iter(["original", "new" if changed == "docker-ce" else "original", "new"])
                install.side_effect = lambda *args, **kw: next(versions) if args[0] == "dpkg-query" else None
                with self.assertRaisesRegex(ValueError, "engine version"):
                    setup.bootstrap_dependencies(rootless=True)

        # A failed background refresh may have left old indexes on disk.
        # Installation must neither consume them nor start a second refresh.
        with (patch.object(setup, "run") as install,
              patch.object(setup.subprocess, "run", side_effect=subprocess.TimeoutExpired("journalctl", 5))):
            def reject_index(*args, **kwargs):
                if args[:2] == ("sudo", "systemd-run") and "--wait" in args:
                    raise subprocess.CalledProcessError(1, args)
            install.side_effect = reject_index
            setup.start_package_index()
            with self.assertRaises(subprocess.CalledProcessError):
                setup.bootstrap_dependencies(early_index=True)
            self.assertFalse(any("install" in call.args or call.args[:2] == ("sudo", "apt-get")
                                 for call in install.call_args_list))
            with self.assertRaisesRegex(ValueError, "workspace-only"):
                setup.bootstrap_dependencies(browser=False, early_index=True)

        # The hosted integrity VM has no browser consumer. It still has to
        # disable rootful Docker, install the locked workspace and set up the
        # isolated compile cache. Reject an accidental Chromium or apt launch.
        with (tempfile.TemporaryDirectory() as temp,
              patch.dict(os.environ, GROUP="units", GITHUB_ENV=str(Path(temp, "env")), RUNNER_TEMP=temp),
              patch.object(setup, "require_hosted_vm"),
              patch.object(setup, "run", return_value="cgroup2fs") as commands,
              patch.object(setup, "disable_rootful_docker") as disable,
              patch.object(setup, "prepare_unit_compile_cache", return_value=temp)):
            Path(temp, "env").touch()
            with self.assertRaisesRegex(ValueError, "package refresh"):
                setup.main(start_index=True)
            with self.assertRaisesRegex(ValueError, "staging host"):
                setup.main(prefetch=True)
            setup.main(tests_only=True, parallel=True)
            disable.assert_called_once()
            self.assertIn(("make", "bootstrap-workspace-ci"), [call.args for call in commands.call_args_list])
            self.assertFalse(any("apt-get" in arg or "playwright" in arg
                                 for call in commands.call_args_list for arg in call.args))
            self.assertIn(setup.NODE_CACHE_VARIABLE + "=" + temp, Path(temp, "env").read_text())

        # A rootful service returning during strict tests must still prevent
        # all subsequent Python work, even without any package refresh.
        suite = runpy.run_path(str(Path(__file__).with_name("pilot_native.py")))["run_suite"]
        with (patch.object(setup, "assert_rootful_docker_disabled", side_effect=ValueError("unsafe service")),
              patch.dict(suite.__globals__, load_module=lambda name: setup,
                         run_vitest=lambda *args, **kw: None, run_python=lambda *args: self.fail("ran Python"))):
            with self.assertRaisesRegex(ValueError, "unsafe service"):
                suite("preflight", shard="units")

        # Keep the runner's file unchanged and the oneshot bound to its own plan.
        with (tempfile.TemporaryDirectory() as tmp, patch.object(setup, "run") as install,
              patch.object(setup, "APT_MIRRORS", Path(tmp) / "mirrors"),
              patch.object(setup, "UPDATE_NOTIFIER", Path(tmp) / "notifier")):
            original = ("http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\n"
                        "https://archive.ubuntu.com/ubuntu/\tpriority:2\n"
                        "https://security.ubuntu.com/ubuntu/\tpriority:3\n")
            setup.APT_MIRRORS.write_text(original)
            setup.start_package_index()
            written, service = install.call_args_list
            self.assertEqual(written.args, ("sudo", "tee", setup.ARCHIVE_FIRST))
            updates = "https://security.ubuntu.com/ubuntu/\tpriority:1 release:noble-updates release:noble-security"
            self.assertEqual(written.kwargs["contents"],
                             f"{updates}\n"
                             "https://archive.ubuntu.com/ubuntu/\tpriority:2\n"
                             "http://azure.archive.ubuntu.com/ubuntu/\tpriority:3\n"
                             "https://security.ubuntu.com/ubuntu/\tpriority:4\n")
            self.assertIn(f"--property=BindReadOnlyPaths={setup.ARCHIVE_FIRST}:{setup.APT_MIRRORS}", service.args)
            self.assertEqual(setup.APT_MIRRORS.read_text(), original)
            aws = original.replace("azure", "us-east-2.ec2")
            units = {next(arg for arg in service.args if arg.startswith("--unit="))}
            for region in ("us-east-1", "us-east-2", "us-west-2"):
                original_aws = aws.replace("us-east-2", region)
                setup.APT_MIRRORS.write_text(original_aws)
                install.reset_mock()
                setup.start_package_index()
                written, aws_service = install.call_args_list
                self.assertEqual(written.args, ("sudo", "tee", setup.ARCHIVE_FIRST))
                self.assertEqual(written.kwargs["contents"],
                                 f"{updates} type:index\n"
                                 "https://archive.ubuntu.com/ubuntu/\tpriority:2 type:index\n"
                                 f"http://{region}.ec2.archive.ubuntu.com/ubuntu/\tpriority:3\n"
                                 "https://archive.ubuntu.com/ubuntu/\tpriority:4 type:deb\n"
                                 "https://security.ubuntu.com/ubuntu/\tpriority:5\n")
                self.assertEqual(setup.APT_MIRRORS.read_text(), original_aws)
                unit = next(arg for arg in aws_service.args if arg.startswith("--unit="))
                self.assertNotIn(unit, units)
                units.add(unit)
            for changed in (None, original + "https://other.invalid/\n", original.replace("azure", "alternate"),
                            aws.replace("east-2", "west-1"), aws + "https://other.invalid/\n"):
                setup.APT_MIRRORS.unlink(missing_ok=True)
                if changed is not None:
                    setup.APT_MIRRORS.write_text(changed)
                install.reset_mock()
                setup.start_package_index()
                install.assert_called_once()
                self.assertNotIn("BindReadOnlyPaths", " ".join(install.call_args.args))
                self.assertNotEqual(next(arg for arg in install.call_args.args if arg.startswith("--unit=")),
                                    next(arg for arg in service.args if arg.startswith("--unit=")))

        # Execute the actual chained command against an unprivileged stand-in.
        # A stale index must never lead to install, and install errors must
        # reach the service manager even if Node setup succeeded.
        with tempfile.TemporaryDirectory() as cwd, patch.object(setup, "run") as install:
            apt = Path(cwd) / "apt-get"
            apt.write_text(
                '#!/bin/sh\necho "$1"\n'
                'for bound in Acquire::http::Timeout=10 Acquire::https::Timeout=10 Acquire::Retries=2 '
                'Acquire::Languages=none Acquire::IndexTargets::deb::DEP-11::DefaultEnabled=false '
                'Acquire::IndexTargets::deb::CNF::DefaultEnabled=false; do\n'
                '  case " $* " in *" -o $bound "*) ;; *) exit 19 ;; esac\n'
                'done\n'
                'if [ "$1" = update ]; then\n'
                '  for bound in APT::Update::Error-Mode=any Acquire::CompressionTypes::Order::=gz '
                'Acquire::GzipIndexes=true; do\n'
                '    case " $* " in *" -o $bound "*) ;; *) exit 20 ;; esac\n'
                '  done\n'
                'fi\n'
                'if [ "$1" = install ]; then\n'
                '  test "$DEBIAN_FRONTEND" = noninteractive || exit 21\n'
                '  printf "%s\\n" "$@" > install.args\n'
                '  if [ "$FAIL" != install ]; then\n'
                '    for arg do case "$arg" in DPkg::Pre-Invoke::=*) /bin/sh -ec "${arg#*=}" ;; esac; done\n'
                '    if [ "$FAIL" = dpkg ]; then exit 17; fi\n'
                '  fi\n'
                'fi\n'
                'if [ "$1" = "$FAIL" ]; then exit 17; fi\n')
            apt.chmod(0o700)
            setup.start_package_index()
            command = install.call_args.args[-1].replace("/usr/bin/apt-get", "./apt-get")
            for fail, expected in (("update", ["update"]), ("install", ["update", "install"]),
                                   ("dpkg", ["update", "install"]), ("", ["update", "install"])):
                probe = subprocess.run(["/bin/sh", "-ec", command], cwd=cwd, env={"FAIL": fail},
                                       text=True, capture_output=True, timeout=5)
                self.assertEqual((probe.returncode, probe.stdout.splitlines()), (17 if fail else 0, expected))
                markers = probe.stderr.splitlines()
                self.assertEqual("keel-apt-done" in markers, not fail)
                if not fail:
                    rows = [dict(MESSAGE=name, __MONOTONIC_TIMESTAMP=str(i * 1_500_000))
                            for i, name in enumerate(markers)]
                    self.assertEqual(markers, ["keel-apt-update", "keel-apt-install", "keel-apt-dpkg", "keel-apt-done"])
                    complete = {"update": 1.5, "install": 3, "beforeDpkg": 1.5, "dpkgAndHooks": 1.5}
                    trigger = dict(MESSAGE="Processing triggers for fontconfig (synthetic version) ...",
                                   __MONOTONIC_TIMESTAMP="3375000")
                    for sample, timings in ((rows, complete), (rows[:2] + rows[3:], {"update": 1.5, "install": 3}),
                                            (rows[:3] + [trigger, rows[3]],
                                             dict(complete, triggerStartsAfterDpkg=[["fontconfig", 0.375]])),
                                            (rows[1:], None), (rows[::-1], None), ([{}], None)):
                        def journal(args, **kwargs):
                            entries = reversed(sample) if "--reverse" in args else sample
                            output = "\n".join(map(json.dumps, entries)).encode()
                            return subprocess.CompletedProcess(args, 0, output)
                        with patch.object(setup.subprocess, "run", side_effect=journal):
                            self.assertEqual(setup.package_seconds("synthetic.service"), timings)
                marker = markers[-1 if fail else -2].encode()
                with patch.object(setup.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, marker)):
                    self.assertEqual(setup.last_package_phase("synthetic.service"), fail or "dpkg")
            # Exercise the shell-expanded filters. Never lose browser fonts,
            # security files or licence notices to a documentation wildcard.
            args = (Path(cwd) / "install.args").read_text().splitlines()
            filters = [arg.split("=", 2)[1:] for arg in args if arg.startswith("Dpkg::Options::=--path-")]
            for name, keep in (("man/man1/tool.1.gz", False), ("doc/tool/README", False),
                               ("doc/tool/copyright", True), ("fonts/truetype/test.ttf", True),
                               ("keyrings/archive.gpg", True)):
                included = True
                for flag, glob in filters:
                    if fnmatch.fnmatchcase("/usr/share/" + name, glob):
                        included = flag == "--path-include"
                self.assertEqual(included, keep, name)
            with patch.object(setup.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, b"private")):
                self.assertEqual(setup.last_package_phase("synthetic.service"), "unknown")

        # A completed install changes the local extras discovery result.
        # Consume only the original transaction for this engine and host.
        with (patch.object(setup, "run", return_value="5:28.0") as install,
              patch.object(setup.subprocess, "run", return_value=subprocess.CompletedProcess([], 1, "")),
              patch.dict(os.environ, {}, clear=True)):
            requested = setup.start_package_index(rootless=True, browser=False)
            self.assertTrue(requested)
            with self.assertRaisesRegex(ValueError, "extras selection"):
                setup.bootstrap_dependencies(rootless=True, browser=False, early_index=True)
            os.environ["KEEL_CI_INSTALL_EXTRAS"] = str(int(requested))
            # The signed install cannot compensate for failed user-manager
            # preparation. Both must finish before any engine can be started.
            with (patch.object(setup, "stage_user_delegation", side_effect=RuntimeError("delegation")),
                  self.assertRaisesRegex(RuntimeError, "delegation")):
                setup.bootstrap_dependencies(rootless=True, browser=False, early_index=True)
            setup.bootstrap_dependencies(rootless=True, browser=False, early_index=True)
            commands = [call.args for call in install.call_args_list]
            started, = [cmd for cmd in commands if "--no-block" in cmd]
            waited, = [cmd for cmd in commands if "--wait" in cmd]
            self.assertIn("--unit=" + waited[-1], started)
            self.assertEqual(sum(cmd[:2] == ("sudo", "curl") for cmd in commands), 1)
            self.assertFalse(any(cmd[:2] == ("sudo", "apt-get") for cmd in commands))
            self.assertIn("docker-ce-rootless-extras=5:28.0", started[-1])
            self.assertIn("uidmap", started[-1])
            self.assertNotIn("xvfb", started[-1])
            self.assertNotEqual(setup.package_plan(True, browser=True, prepare=False)[-1], waited[-1])
            os.environ["KEEL_CI_INSTALL_EXTRAS"] = "0"
            self.assertNotEqual(setup.package_plan(True, browser=False, prepare=False)[-1], waited[-1])
            os.environ["KEEL_CI_INSTALL_EXTRAS"] = "1"
            install.return_value = "5:28.1"
            self.assertNotEqual(setup.package_plan(True, browser=False, prepare=False)[-1], waited[-1])
            install.return_value = "5:28.0; false"
            with self.assertRaisesRegex(ValueError, "engine version"):
                setup.start_package_index(rootless=True)
        with (patch.object(setup, "run", return_value="5:28.0") as install,
              patch.object(setup, "rootless_extras", return_value=()),
              patch.dict(os.environ, {"KEEL_CI_INSTALL_EXTRAS": "0"})):
            self.assertFalse(setup.start_package_index(rootless=True))
            started = install.call_args.args
            self.assertIn("xvfb", started[-1])
            self.assertIn("uidmap", started[-1])
            self.assertNotIn("docker-ce-rootless-extras=", started[-1])
            setup.bootstrap_dependencies(rootless=True, early_index=True)
            waited, = [call.args for call in install.call_args_list if "--wait" in call.args]
            self.assertIn("--unit=" + waited[-1], started)

    def test_preserves_subordinate_ranges_and_allocates_only_unused_ids(self):
        self.assertEqual(setup.subordinate_options("runner", 1001, "runner:100000:65536\n", "1001:200000:65536\n"), [])
        self.assertEqual(setup.subordinate_options("runner", 1001, "other:100000:65536\n", "other:165536:65536\n"),
                         ["--add-subuids", "231072-296607", "--add-subgids", "231072-296607"])
        self.assertEqual(setup.subordinate_options("runner", 1001, "runner:100000:65536\n", ""),
                         ["--add-subgids", "165536-231071"])

    def test_rejects_ambiguous_or_unsafe_subordinate_ranges(self):
        for contents in ["runner:100000:65535\n", "runner:100000:65536\nother:100001:65536\n",
                         "runner:-1:65536\n", "runner:100000:0\n", "runner:4294967290:65536\n",
                         "runner:not-a-number:65536\n", "malformed"]:
            for subuid, subgid in [(contents, ""), ("", contents)]:
                with self.subTest(contents=contents), self.assertRaises(ValueError):
                    setup.subordinate_options("runner", 1001, subuid, subgid)

    def test_restart_rejects_a_worker_ancestor_owned_by_the_user_manager(self):
        with tempfile.TemporaryDirectory() as directory:
            proc = Path(directory)
            for pid, parent, group in [(10, 9, "/system.slice/job"), (9, 1, "/system.slice/runner"), (1, 0, "/")]:
                process = proc / str(pid)
                process.mkdir()
                (process / "cgroup").write_text(f"0::{group}\n")
                (process / "status").write_text(f"PPid:\t{parent}\n")
            setup.assert_worker_outside_manager(proc, 10, 1001)
            (proc / "9/cgroup").write_text("0::/user.slice/user-1001.slice/user@1001.service/app.slice/runner\n")
            with self.assertRaisesRegex(ValueError, "Refusing to restart"):
                setup.assert_worker_outside_manager(proc, 10, 1001)
            (proc / "9/cgroup").write_text("0::/system.slice/runner\n")
            (proc / "9/status").write_text("PPid:\t10\n")
            with self.assertRaisesRegex(ValueError, "ancestry"):
                setup.assert_worker_outside_manager(proc, 10, 1001)


class ImpactTests(unittest.TestCase):
    def test_real_selector_keeps_reviewed_routes_available_without_bypassing_unknown_inputs(self):
        # Exercise the actual Git tree and registry. A mocked matching
        # partition cannot catch the loss of every scoped application route.
        rev = impact.value("write-tree")
        stale = impact.report_boundaries(rev)
        diagnostics = "Review dependency changes before updating CI pins: " + ", ".join(stale)
        self.assertNotIn("CLI seed", stale, diagnostics)
        # Only the specific boundary that went stale may widen a route.
        # A blanket fallback to the application suite must still fail.
        database = "application" if "mock" in stale else "backend-only"
        api = database if "server" in stale else ("api" if "mock" in stale else "api-only")
        web = "application" if "server" in stale else "api"
        feature = "web-views" if "apps/web/src/Obligations.tsx" in stale else "feature"
        expected = {
            "api-only": api,
            "backend-only": database,
            "browser-tests": web if "web" in stale else "browser-tests",
            "feature": web if "web" in stale else feature,
            "web-views": web if "web" in stale else "web-views",
            "web-client": web if "web" in stale else "web-client",
        }
        for route in ("documents", "watchdog"):
            expected[route + "-only"] = ("full" if "pdf" in stale else
                                          route if "upgrades" in stale else route + "-only")
        self.assertEqual(impact.route_health(rev), expected, diagnostics)
        # A policy edit requires full verification even though its prose
        # cannot change future application dependency fingerprints.
        for name in ("AGENTS.md", "CONTRIBUTING.md"):
            with self.assertRaises(ValueError):
                impact.hosted_selection({name: "M", impact.MCP: "M"}, rev, rev)
        for name in ("AGENTS.md", "CONTRIBUTING.md", impact.MCP, impact.MCP_TEST,
                     "scripts/test-support/new-worker.ts", "apps/api/src/auth.ts", "pnpm-lock.yaml"):
            def signatures(blob):
                with patch.object(impact, "git", return_value=f"100644 blob {blob}\t{name}\0".encode()):
                    return [impact.partition("tree", owners) for owners in (
                        set(), impact.API, impact.BACKEND, impact.UPGRADE_INDEPENDENT,
                        impact.BACKEND | impact.PDF_REVIEWED)] + [impact.mock_partition("tree")]
            inert = name in ("AGENTS.md", "CONTRIBUTING.md", impact.MCP, impact.MCP_TEST)
            for before, after in zip(signatures("old"), signatures("new"), strict=True):
                self.assertEqual(before == after, inert, name)

    def test_secret_scan_requires_complete_pr_range_before_filtering_history(self):
        workflow = (ci.ROOT / ".github/workflows/ci.yml").read_text()
        script = textwrap.dedent(workflow.split("python3 -I - <<'PYTHON'\n", 1)[1].split("\n          PYTHON", 1)[0])
        with tempfile.TemporaryDirectory() as temp:
            source = Path(temp, "source")
            source.mkdir()

            def git(*args):
                return subprocess.check_output([
                    "git", "-c", "user.name=Synthetic", "-c", "user.email=test@example.invalid",
                    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", *args,
                ], cwd=source, text=True).strip()

            git("init", "-q", "-b", "main")
            test = "apps/web/src/synthetic.test.ts"
            inventory = dict(schema_version=1, vitest=[test + " :: existing"],
                             playwright=["e2e/example.spec.ts :: existing"])
            for file in (test, impact.REGISTRY):
                (source / file).parent.mkdir(parents=True, exist_ok=True)
            (source / test).write_text("existing\n")
            (source / impact.REGISTRY).write_text(json.dumps(inventory))
            git("add", test, impact.REGISTRY)
            for name in ("start", "older", "parent", "base"):
                git("commit", "-qm", name, "--allow-empty")
            base = git("rev-parse", "HEAD")
            git("switch", "-qc", "topic")
            (source / "temporary").write_text("synthetic\n")
            git("add", "temporary")
            git("commit", "-qm", "add")
            git("rm", "-q", "temporary")
            inventory["vitest"].append(test + " :: added")
            (source / test).write_text("existing\nadded\n")
            (source / impact.REGISTRY).write_text(json.dumps(inventory))
            git("add", test, impact.REGISTRY)
            git("commit", "-qm", "remove")
            head = git("rev-parse", "HEAD")
            git("switch", "-q", "main")
            git("merge", "-q", "--no-ff", "topic", "-m", "candidate")
            merge = git("rev-parse", "HEAD")

            def eligible(depth, commits="2", expected=head):
                clone = Path(temp, "clone-" + depth + commits + expected)
                git("clone", "-q", "--no-local", "--depth", depth, ".", str(clone))
                output = clone / "output"
                output.touch()
                subprocess.run(["python3", "-I", "-"], cwd=clone, input=script, text=True, check=True,
                               env=dict(os.environ, BASE=base, HEAD_SHA=expected, COMMITS=commits,
                                        GITHUB_SHA=merge, GITHUB_OUTPUT=str(output)))
                return output.read_text().strip() == "complete=true"

            self.assertTrue(eligible("4"))
            self.assertFalse(eligible("3"))
            self.assertFalse(eligible("4", commits="1"))
            self.assertFalse(eligible("4", expected=base))

            post = (ci.ROOT / ".github/workflows/post-merge.yml").read_text()
            proof = post.split("id: history", 1)[1].split("run: |\n", 1)[1].split("\n      - name:", 1)[0]

            def main_push(before, forced="false"):
                output = Path(temp, "main-output")
                output.write_text("")
                subprocess.run(["bash", "-c", textwrap.dedent(proof)], cwd=source, check=True,
                               env=dict(os.environ, BASE_SHA=before, FORCED=forced,
                                        GITHUB_SHA=git("rev-parse", "HEAD"), GITHUB_OUTPUT=str(output)))
                return output.read_text().strip() == "complete=true"

            self.assertFalse(main_push(base))  # two parents
            git("switch", "-q", "topic")
            parent = git("rev-parse", "HEAD^")
            self.assertTrue(main_push(parent))
            self.assertFalse(main_push(parent, "true"))
            self.assertFalse(main_push(base))  # more than one change

            # Exercise the actual credential-free checkout before relying on
            # depth proofs. All public entry points use the same fetch body.
            native = (ci.ROOT / ".github/workflows/native-verification.yml").read_text()
            checkout = textwrap.dedent(workflow.split("run: &public-fetch |\n", 1)[1].split("\n      - ", 1)[0])
            for event, anchor in ((post, "&public-fetch "), (native, "")):
                script = event.split("id: public\n", 1)[1].split(f"run: {anchor}|\n", 1)[1].split("\n      - ", 1)[0]
                self.assertEqual(textwrap.dedent(script), checkout)
            origin = "https://github.com/cyyapye/keel-fi.git"
            self.assertIn(origin, checkout)
            for i, (tip, depth, target) in enumerate(((merge, "1", "keel"), (head, "1", "."),
                                                     (head, "2", "."), ("f" * 40, "8", "."))):
                directory = Path(temp, f"exact-{i}")
                directory.mkdir()
                output = Path(temp, f"result-{i}")
                output.touch()
                subprocess.run(["bash", "-c", checkout.replace(origin, source.as_uri())],
                               cwd=directory, check=True, timeout=10, capture_output=True,
                               env=dict(os.environ, GITHUB_SHA=tip, DEPTH=depth,
                                        TARGET=target, GITHUB_OUTPUT=str(output)))
                if tip == "f" * 40:
                    self.assertEqual(output.read_text(), "")
                    continue
                self.assertEqual(output.read_text(), "ready=true\n")
                self.assertEqual(git("-C", str(directory / target), "rev-parse", "HEAD"), tip)
                self.assertEqual(git("-C", str(directory / target), "rev-list", "--count", "HEAD"), depth)
                self.assertEqual(git("-C", str(directory / target), "status", "--porcelain"), "")

            # Exercise both public checkout paths against a filtered remote.
            # Unrelated refs stay out, but even a deleted PR blob must be local.
            git("config", "uploadpack.allowFilter", "true")
            git("branch", "other", base)
            # A receipt reader needs the actual two parents and the whole
            # first-parent chain. It must not download unrelated refs or
            # materialize deleted files to classify the merge.
            checkout_root = Path(temp, "receipt")
            checkout_root.mkdir()
            output = checkout_root / "ready"
            subprocess.run(["bash", "-c", checkout.replace(origin, source.as_uri())],
                           cwd=checkout_root, check=True, timeout=10, capture_output=True,
                           env=dict(os.environ, GITHUB_SHA=merge, DEPTH="history",
                                    TARGET="keel", GITHUB_OUTPUT=str(output)))
            self.assertEqual(output.read_text(), "ready=true\n")
            repo = ("-C", str(checkout_root / "keel"))
            self.assertEqual(git(*repo, "rev-parse", "--is-shallow-repository"), "false")
            self.assertEqual(git(*repo, "rev-list", "--parents", "HEAD"), git("rev-list", "--parents", merge))
            self.assertEqual(git(*repo, "for-each-ref"), "")
            blob = git("rev-parse", head + "^:temporary")
            self.assertIn("?" + blob, git(*repo, "rev-list", "--objects", "--missing=print", "HEAD").splitlines())
            # Receipt verification disables lazy fetching. The prior inventory
            # must be present even when the PR changes it, without downloads.
            git(*repo, "remote", "remove", "origin")
            previous = Path.cwd()
            try:
                os.chdir(checkout_root / "keel")
                changes = impact.checked_inputs(base, merge, head)
                self.assertEqual(impact.classify(changes, base, merge), ("tests", [test, "scripts/test-layering.test.ts"]))
            finally:
                os.chdir(previous)
            for event, depth, expected in ((workflow, "4", merge), (post, "2", head)):
                finish = event.split("id: ancestry", 1)[1].split("run: |\n", 1)[1].split("\n      - name:", 1)[0]
                clone = Path(temp, "fetch-" + depth)
                git("clone", "-q", "--no-local", "--depth", depth, "--branch",
                    "main" if expected == merge else "topic", ".", str(clone))
                output = clone / "output"

                def fetch(sha):
                    output.write_text("")
                    subprocess.run(["bash", "-c", textwrap.dedent(finish)], cwd=clone, check=True,
                                   capture_output=True, timeout=10,
                                   env=dict(os.environ, GITHUB_SHA=sha, GITHUB_OUTPUT=str(output)))
                    return output.read_text().strip()

                self.assertEqual(fetch("f" * 40), "")
                self.assertEqual(git("-C", str(clone), "rev-parse", "--is-shallow-repository"), "true")
                self.assertEqual(fetch(expected), "complete=true")
                self.assertEqual(fetch(base), "")
                self.assertEqual(git("-C", str(clone), "rev-parse", "--is-shallow-repository"), "false")
                self.assertEqual(git("-C", str(clone), "branch", "-r", "--list", "origin/other"), "")
                git("-C", str(clone), "remote", "remove", "origin")
                self.assertEqual(git("-C", str(clone), "show", parent + ":temporary"), "synthetic")

    def test_web_accepts_functional_results_only_for_local_checks(self):
        plan = dict(profile="web", tests=[], changes=["apps/web/src/App.tsx"])
        with (tempfile.TemporaryDirectory() as work, patch.dict(os.environ, {}, clear=True),
              patch.object(impact, "ROOT", Path(work)), patch.object(impact, "command"),
              patch.object(impact, "coverage", return_value=([], [])),
              patch.object(impact.subprocess, "Popen") as launch):
            report = Path(work) / ".tugling/local/pilot/playwright.json"
            report.parent.mkdir(parents=True)
            launch.return_value.wait.return_value = 0
            launch.return_value.poll.return_value = 0
            def result(mode):
                lane = {"config": {"metadata": {"screenshotMode": mode}}}
                report.write_text(json.dumps(dict(lanes=[lane], errors=[])))

            result("functional")
            self.assertGreater(impact.execute(plan, canonical=False), 0)
            with self.assertRaisesRegex(ValueError, "noncanonical"):
                impact.execute(plan)
            result("canonical")
            self.assertGreater(impact.execute(plan), 0)

    def test_timing_counts_parallel_jobs_once_and_rejects_incomplete_attempts(self):
        timing = runpy.run_path(str(Path(__file__).with_name("ci-run-timing.py")))
        report = timing["summarize"]
        run = dict(id=3, run_attempt=2, head_sha="1" * 40, status="completed", conclusion="failure",
                   run_started_at="2026-01-01T00:00:00Z", updated_at="2026-01-01T00:01:10Z")
        job = dict(run_id=3, run_attempt=2, head_sha=run["head_sha"], status="completed", conclusion="success",
                   started_at="2026-01-01T00:00:05Z", completed_at="2026-01-01T00:01:06Z")
        jobs = [dict(job, id=1, name="a"), dict(job, id=2, name="b", conclusion="failure"),
                dict(job, id=3, name="c", conclusion="skipped", started_at=None)]
        result = report(run, dict(total_count=3, jobs=jobs))
        self.assertEqual((result["elapsed_seconds"], result["runner_seconds"], result["rounded_job_minutes"]),
                         (70, 122, 4))
        self.assertIsNone(result["below_full_pr_targets"])
        # A later rerun must not replace either side of a historical measurement.
        for attempt, path in [(None, "/runs/3"), (2, "/runs/3/attempts/2")]:
            replies = [json.dumps(run), json.dumps(dict(total_count=3, jobs=jobs))]
            with patch.object(subprocess, "check_output", side_effect=replies) as api:
                self.assertEqual(timing["measure"](3, attempt), result)
                self.assertTrue(api.call_args_list[0].args[0][-1].endswith(path))
                self.assertTrue(api.call_args_list[1].args[0][-1].endswith("/runs/3/attempts/2/jobs?per_page=100"))
        with patch.object(subprocess, "check_output", return_value=json.dumps(run)):
            for wrong in (0, 1):
                with self.assertRaises(ValueError):
                    timing["measure"](3, wrong)
        step = dict(name="Execute the pinned native group", conclusion="success",
                    started_at="2026-01-01T00:00:15Z", completed_at="2026-01-01T00:01:00Z")
        full = dict(run, event="pull_request", conclusion="success")
        native = dict(jobs[0], name="Native execution / Canonical migration replay", steps=[step])
        measured = report(full, dict(total_count=1, jobs=[native]))
        self.assertEqual(measured["native"], dict(hosts=1, setup_seconds=10, verification_seconds=45, cleanup_seconds=6))
        self.assertEqual(measured["below_full_pr_targets"], dict(elapsed=True, compute=True))
        self.assertIsNone(measured["below_scoped_pr_target"])
        limit = dict(full, updated_at="2026-01-01T00:02:00Z")
        self.assertFalse(report(limit, dict(total_count=1, jobs=[native]))["below_full_pr_targets"]["elapsed"])
        selected = dict(jobs[0], name="Native execution / Complete native gate",
                        completed_at="2026-01-01T00:00:58Z",
                        steps=[dict(step, name="Verify the selected scope and record exact coverage",
                                    completed_at="2026-01-01T00:00:57Z")])
        for finish, passed in (("00:00:59", True), ("00:01:00", False)):
            scoped = report(dict(full, updated_at=f"2026-01-01T{finish}Z"), dict(total_count=1, jobs=[selected]))
            self.assertIsNone(scoped["below_full_pr_targets"])
            self.assertIs(scoped["below_scoped_pr_target"], passed)
        for steps in [[step, step], [dict(step, started_at=run["run_started_at"])]]:
            with self.assertRaises(ValueError):
                report(full, dict(total_count=1, jobs=[dict(native, steps=steps)]))
        cancelled = dict(job, id=4, name="pending", conclusion="cancelled", runner_id=None,
                         runner_name=None, steps=[], started_at="2026-01-01T00:01:07Z")
        assigned = dict(job, id=5, name="running", conclusion="cancelled", runner_id=1, runner_name="runner")
        partial = report(run, dict(total_count=2, jobs=[assigned, cancelled]))
        self.assertEqual(partial["runner_seconds"], 61)
        for invalid in (dict(cancelled, runner_id=1), dict(cancelled, steps=[{"name": "checkout"}])):
            with self.assertRaises(ValueError):
                report(run, dict(total_count=2, jobs=[assigned, invalid]))
        for invalid in (jobs[:-1], [*jobs[:2], jobs[0]], [*jobs[:2], dict(jobs[2], run_attempt=1)]):
            with self.assertRaises(ValueError):
                report(run, dict(total_count=3, jobs=invalid))

    def test_parallel_consumer_requires_both_master_and_independent_group_checks(self):
        parallel = runpy.run_path(str(Path(__file__).with_name("ci-parallel.py")))
        groups = {name: {"group": name} for name in parallel["GROUPS"]}
        flows = {flow for ids in parallel["GROUPS"].values() for flow in ids}
        revision = "a" * 40
        for failure in (None, "revision", "budget", "coverage", "quality"):
            with self.subTest(failure=failure):
                seen = {}
                overlap = threading.Barrier(2, timeout=5)
                master = dict(status="PASS", project_revision="b" * 40 if failure == "revision" else revision,
                              verification_budget_seconds=901 if failure == "budget" else 900,
                              verification=flows - {"pdf-isolation"} if failure == "coverage" else flows)

                def inspect(*, root, config_path, source_root, source_mode, check_required_evidence=None):
                    self.assertEqual((root, source_root, source_mode), (ci.ROOT, "source", "pinned"))
                    if check_required_evidence is None:
                        self.assertEqual(config_path, Path(parallel["PILOT"]["CONFIG"]))
                        overlap.wait()
                        return master
                    name = config_path.stem
                    path = root / check_required_evidence
                    seen[name] = path
                    if name == "units":
                        overlap.wait()
                    data = json.loads(path.read_bytes())
                    self.assertEqual(data, groups[name])
                    return {"status": "PASS", "flow_verification": {
                        "state": "REQUIRED_FAIL" if failure == name else "REQUIRED_PASS", "evidence": data,
                    }}

                pinned = {"validate_project": inspect, "required_flow_ids": list}
                if failure:
                    reason = "invalid required group" if failure == "quality" else "incomplete master contract"
                    with self.assertRaisesRegex(ValueError, reason):
                        parallel["check_groups"](pinned, "source", groups, revision)
                else:
                    self.assertEqual(parallel["check_groups"](pinned, "source", groups, revision), master)
                self.assertEqual(set(seen), set(groups))
                self.assertEqual(len(set(seen.values())), len(groups))
                self.assertFalse(any(path.exists() for path in seen.values()))

    def test_parallel_gate_rejects_omissions_new_dependencies_and_combined_overruns(self):
        parallel = runpy.run_path(str(Path(__file__).with_name("ci-parallel.py")))
        config = parallel["check_maps"]()
        mapping = json.loads((ci.ROOT / config["project"]["verification"]).read_bytes())
        master = dict(verification=mapping, verification_budget_seconds=900)
        groups = {name: dict(requested_flows=list(ids),
                             results=[dict(id=f, duration_seconds=10, started_offset_seconds=0,
                                           finished_offset_seconds=10) for f in ids],
                             started_at="2026-02-01T00:00:00+00:00", finished_at="2026-02-01T00:01:00+00:00")
                  for name, ids in parallel["GROUPS"].items()}
        # All PR consumers receive the same untrusted workflow-call context.
        # A skipped coordinator is only valid on this route, never on release.
        decode = parallel["group_receipts"]
        jobs = {k: dict(result="success", outputs={"receipt": ci.encode_receipt(v)})
                for k, v in groups.items()}
        forwarded = dict(jobs, required=dict(result="skipped"))
        self.assertEqual(decode(jobs, forwarded=False), groups)
        self.assertEqual(decode(forwarded, forwarded=True), groups)
        with self.assertRaises(ValueError):
            decode(forwarded, forwarded=False)
        for invalid in ({k: v for k, v in forwarded.items() if k != "pdf"},
                        dict(forwarded, required=dict(result="success")),
                        dict(forwarded, extra=jobs["pdf"]),
                        dict(forwarded, pdf=dict(jobs["pdf"], result="skipped")),
                        dict(forwarded, pdf=dict(jobs["pdf"], result="failure")),
                        dict(forwarded, pdf=dict(result="success", outputs={"receipt": ""}))):
            with self.assertRaises(ValueError):
                decode(invalid, forwarded=True)
        check = parallel["verify_window"]
        self.assertEqual(check(groups, master), 60)
        for name in parallel["SHARDS"]["SOURCE_GROUPS"]:
            broken = json.loads(json.dumps(mapping))
            source = next(f for f in broken["flows"] if f["id"] == "source-quality")
            source["argv"].append("unassigned-check")
            with self.assertRaisesRegex(ValueError, "source quality"):
                parallel["projection"](config, broken, name)
        # A scoped tooling receipt can never establish a fresh CLI replay.
        fast = {k: v for k, v in groups.items() if k != "replay"}
        self.assertEqual(check(fast, master, omitted={"replay"}, scoped=True), 60)
        skipped = impact.DISTRIBUTED["backend-only"]
        retained = {k: v for k, v in groups.items() if k not in skipped}
        self.assertEqual(check(retained, master, omitted=skipped, scoped=True), 60)
        for omitted in (skipped | {"positions"}, skipped - {"gallery"}, skipped - {"replay"}):
            incomplete = {k: v for k, v in groups.items() if k not in omitted}
            with self.assertRaisesRegex(ValueError, "invalid browser omissions"):
                check(incomplete, master, omitted=omitted, scoped="replay" in omitted)
        with self.assertRaises(ValueError):
            check(fast, master)
        with self.assertRaises(ValueError):
            check(groups, master, scoped=True)
        self.assertEqual(parallel["native_runner_seconds"](groups), 60 * len(groups))
        for name in ("pdf", "deadlines"):
            late = dict(groups[name], finished_at="2026-02-01T00:05:01+00:00")
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, "PDF group deadline"):
                check({**groups, name: late}, master)
            omitted = {"pdf", "deadlines"} - {name}
            selected = {k: v for k, v in groups.items() if k not in omitted}
            self.assertEqual(check(selected, master, omitted=omitted), 60)
            with self.assertRaisesRegex(ValueError, "PDF group deadline"):
                check({**selected, name: late}, master, omitted=omitted)
            with self.assertRaisesRegex(ValueError, "missing required group"):
                check(selected, master, omitted={name})
        # Browser builds cannot stand in for the API dry run and package
        # builds. The document group also needs both clean-scan owners.
        for host, flow in (("checks", "build-and-entry-budget"),
                           ("pdf", "provider-document-runtime"), ("pdf", "pdf-sandbox-build")):
            missing = [r for r in groups[host]["results"] if r["id"] != flow]
            with self.subTest(missing=flow), self.assertRaisesRegex(ValueError, "flow membership"):
                check({**groups, host: dict(groups[host], results=missing)}, master)
        for owner in ("pdf-sandbox-build", "provider-document-runtime"):
            broken = json.loads(json.dumps(mapping))
            isolation = next(f for f in broken["flows"] if f["id"] == "pdf-isolation")
            isolation["depends_on"].remove(owner)
            with self.assertRaisesRegex(ValueError, "document probes"):
                parallel["projection"](config, broken, "pdf")
        for field, value in (("finished_at", "2026-02-01T00:15:01+00:00"),
                             ("results", groups["browsers"]["results"][:-1]),
                             ("requested_flows", groups["units"]["requested_flows"])):
            with self.subTest(field=field), self.assertRaises(ValueError):
                check({**groups, "browsers": {**groups["browsers"], field: value}}, master)
        with self.assertRaisesRegex(ValueError, "missing"):
            check({"units": groups["units"]}, master)
        # Two individually fast jobs can still overrun the browser deadline.
        with self.assertRaisesRegex(ValueError, "combined browser"):
            check({**groups, "positions": {**groups["positions"],
                   "started_at": "2026-02-01T00:05:00+00:00",
                   "finished_at": "2026-02-01T00:06:00+00:00"}}, master)
        groups["browsers"]["results"][-1]["duration_seconds"] = 300.1
        with self.assertRaisesRegex(ValueError, "deadline"):
            check(groups, master)
        next(f for f in mapping["flows"] if f["id"] == "browser-workflows")["depends_on"].append("pdf-isolation")
        with self.assertRaisesRegex(ValueError, "cross-VM"):
            parallel["projection"](config, mapping, "browsers")
        diagnostics = runpy.run_path(str(Path(__file__).with_name("ci-diagnostics.py")))
        for status, limit in diagnostics["LIMITS"].items():
            limits = [diagnostics["diagnostic_limit"](status, g) for g in groups]
            if status != "success":
                self.assertTrue(all(n > 0 for n in limits))
            else:
                self.assertEqual({g for g in groups if diagnostics["diagnostic_limit"](status, g)},
                                 diagnostics["SUCCESS_UPLOADS"])
            self.assertLessEqual(sum(limits) + (sum(n > 0 for n in limits) - 1) * 65536, limit)

        native = runpy.run_path(str(ci.ROOT / "scripts/pilot_native.py"))
        plan = parallel["SHARDS"]
        # A successful replay with different synthetic data must still block
        # the combined receipt. Only Wrangler's migration wall clock may vary.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            db = root / "v3/d1/fixture" / ("a" * 64 + ".sqlite")
            db.parent.mkdir(parents=True)
            connection = sqlite3.connect(db)
            try:
                connection.executescript("""
                    CREATE TABLE d1_migrations(id INTEGER, name TEXT, applied_at TEXT);
                    INSERT INTO d1_migrations VALUES(1, 'base.sql', 'first');
                    CREATE TABLE sample(state TEXT);
                    INSERT INTO sample VALUES('original');
                """)
                digest = native["browser_database_digest"]
                receipts = {name: {"database": digest(root)} for name in (*plan["FAST_SEED"], plan["CLI_SEED"])}
                connection.executescript("UPDATE d1_migrations SET applied_at = 'later';")
                receipts["browsers"]["database"] = digest(root)
                parallel["verify_databases"](receipts)
                reference = digest(root)
                scoped = {key: value for key, value in receipts.items() if key != plan["CLI_SEED"]}
                verify = parallel["verify_databases"]
                verify(scoped, scoped=True, reference=reference)
                # Agreement among the fast hosts cannot replace independent
                # evidence, and neither proof can stand in for the other.
                for packet, narrow, expected in (
                    (scoped, True, None), (scoped, True, "0" * 64), (receipts, True, reference),
                    (receipts, False, "0" * 64), (scoped, False, reference),
                    ({**scoped, "positions": {"database": "0" * 64}}, True, reference),
                ):
                    with self.assertRaises(ValueError):
                        verify(packet, scoped=narrow, reference=expected)
                with self.assertRaisesRegex(ValueError, "canonical"):
                    parallel["verify_databases"]({**receipts, plan["CLI_SEED"]: {}})
                for sql in ("UPDATE sample SET state = 'changed';",
                            "UPDATE sample SET state = 'original'; CREATE INDEX lookup ON sample(state);"):
                    connection.executescript(sql)
                    receipts["browsers"]["database"] = digest(root)
                    with self.assertRaisesRegex(ValueError, "canonical"):
                        parallel["verify_databases"](receipts)
                receipts["browsers"].clear()
                with self.assertRaisesRegex(ValueError, "canonical"):
                    parallel["verify_databases"](receipts)
            finally:
                connection.close()
        registry = json.loads(native["INVENTORY"].read_bytes())
        units = plan["unit_shards"](registry, native["STRICT_VITEST_FILES"])
        lanes = {lane: [lane + ".spec.ts"] for lane in native["BROWSER_LANES"]}
        cases = [f"e2e/{names[0]} :: {project} :: test" for names in lanes.values()
                 for project in ("chromium", "mobile-chromium")]
        fixture = dict(playwright=cases, exclusions=[])
        browsers = plan["browser_shards"](fixture, lanes)
        for suite, split, expected in [("vitest", units, registry["vitest"]), ("playwright", browsers, cases)]:
            self.assertCountEqual([case for entry in split.values() for case in entry[suite]], expected)
            for group in split:
                projected = json.loads((ci.ROOT / f".tugling/ci/{group}-flows.json").read_bytes())
                commands = {f["id"]: f["argv"] for f in projected["flows"]}
                owner = parallel["UNIT" if suite == "vitest" else "BROWSER"]
                self.assertEqual(commands[owner][-2:], ["--shard", group])
                if group == "checks":
                    self.assertEqual(commands["build-and-entry-budget"],
                                     ["pnpm", "-r", "--filter", "!keel", "--filter", "!@keel/web", "build"])
                elif suite == "playwright":
                    self.assertEqual(commands["build-and-entry-budget"],
                                     ["python3", "-I", "scripts/ci-disposable-linux.py", "--build-browser", group])
                    flow = next(f for f in projected["flows"] if f["id"] == owner)
                    self.assertIn("build-and-entry-budget", flow["depends_on"])
        def project_owners(lane):
            return {group for group, shard in browsers.items()
                    if any(case.startswith(f"e2e/{lane}.spec.ts :: ") for case in shard["playwright"])}
        self.assertEqual(len(project_owners("stateful-carry")), 2)
        self.assertEqual(project_owners("stateful-legal"), {"sources", "positions"})
        # Each platform needs a fresh writable profile. Sharing one hides
        # dependencies on an earlier platform's synthetic brokerage history.
        self.assertEqual(project_owners("stateful-source"), {"sources", "positions"})
        for host, platform in (("sources", "chromium"), ("positions", "mobile-chromium")):
            self.assertIn(f"e2e/stateful-source.spec.ts :: {platform} :: test", browsers[host]["playwright"])
        self.assertEqual(project_owners("catalogue"), {"gallery", "simulated"})
        with self.assertRaisesRegex(ValueError, "unowned"):
            plan["browser_shards"](dict(fixture, playwright=[*cases, cases[0].replace("chromium", "new")]), lanes)
        with self.assertRaisesRegex(ValueError, "repeated browser file"):
            plan["browser_shards"](fixture, {**lanes, "stateful-b": lanes["stateful-a"]})
        with self.assertRaisesRegex(ValueError, "missing owner"):
            plan["browser_shards"](dict(fixture, playwright=cases[:-2]), lanes)
        with self.assertRaisesRegex(ValueError, "omitted"):
            plan["browser_shards"](fixture, dict(list(lanes.items())[:-1]))

    def test_eligibility_requires_a_successful_full_base_and_exact_diff(self):
        def check_selection(expected, warning=None):
            # Actions interprets even synthetic fallback messages as live annotations.
            with patch.object(sys, "stdout", new_callable=io.StringIO) as output:
                profile, anchor = impact.select({}, schedule=True)
            self.assertEqual(profile, expected)
            warnings = [line for line in output.getvalue().splitlines() if line.startswith("::warning")]
            if warning is None:
                self.assertEqual(warnings, [])
            else:
                self.assertEqual(len(warnings), 1)
                self.assertIn(warning, warnings[0])
            return anchor

        base = "a" * 40
        run = dict(id=77, run_attempt=2, head_sha=base, head_branch="main", event="push",
                   path=".github/workflows/post-merge.yml", conclusion="success")
        step = dict(name="Validate and publish the complete receipt", conclusion="success")
        job = dict(run_id=77, run_attempt=2, head_sha=base, conclusion="success")
        native = dict(job, name="Exact merged commit / Complete native gate", steps=[step])
        deploy = dict(job, name="Deploy exact SHA to preview")
        scan = dict(job, name="Secret scan")
        for expected, jobs in (
            ("docs", [native, deploy]),
            ("full", [native, dict(deploy, conclusion="skipped")]),
            ("full", [dict(native, steps=[dict(step, conclusion="skipped")]), deploy]),
            ("full", [dict(native, run_attempt=1), deploy]),
            ("full", [dict(native, head_sha="b" * 40), deploy]),
            ("full", []),
        ):
            listing = dict(total_count=len(jobs) + 1, jobs=[scan, *jobs])
            plan = dict(profile="docs", base=base, run="900", attempt="1", changes=["docs/product/roadmap.md"])
            with (patch.object(impact, "api", side_effect=[{"workflow_runs": [run]}, listing, {"workflow_runs": []}]),
                  patch.object(impact, "context", return_value=plan)):
                anchor = check_selection(expected, "verified main history" if expected == "full" else None)
                if expected == "docs":
                    self.assertEqual(impact.checked_anchor(plan, anchor), "77/2")
                    for changed in (dict(plan, attempt="2"), dict(plan, changes=[]), dict(plan, profile="tests")):
                        with self.assertRaises(ValueError):
                            impact.checked_anchor(changed, anchor)
                    with self.assertRaises(ValueError):
                        impact.checked_anchor(plan, anchor.replace("77/2", "77/3"))
                else:
                    self.assertEqual(anchor, "")
        for pin, status, profile, warning in (
            (None, "success", "full", "CLI seed reference"),
            ("a" * 64, "skipped", "full", "verified main history"),
            ("a" * 64, "success", "api", None),
        ):
            replay = dict(job, name="Exact merged commit / Canonical migration replay",
                          steps=[dict(name="Execute the pinned native group", conclusion=status)])
            jobs = [scan, native, deploy, replay]
            with (patch.object(impact, "api", side_effect=[{"workflow_runs": [run]}, dict(jobs=jobs, total_count=len(jobs)),
                                                         {"workflow_runs": []}]),
                  patch.object(impact, "context", return_value=dict(profile="api", base=base)),
                  patch.object(impact, "seed_reference", return_value=pin)):
                check_selection(profile, warning)
        doc = "docs/engineering/ci-performance.md"
        test = "packages/domain/src/position-value.test.ts"
        original = dict(vitest=[test + " :: values"], playwright=[], exclusions=[])
        with patch.object(impact, "registered", return_value=original):
            self.assertEqual(impact.classify({doc: "M"}, base, "other")[0], "docs")
            self.assertEqual(impact.classify({doc: "M", test: "M"}, base, "other"), ("tests", [test]))
            for path in ("packages/database/migrations/0102_change.sql", "apps/api/src/auth.ts",
                         "scripts/ci-impact.py", "packages/domain/src/position-value.ts", "pnpm-lock.yaml",
                         "packages/domain/src/unregistered.test.ts"):
                with self.subTest(path=path), self.assertRaises(ValueError):
                    impact.classify({test: "M", path: "M"}, base, "other")

        # A reviewed selection alone does not authorize reusing the scan host.
        with tempfile.TemporaryDirectory() as temp:
            event, output = Path(temp, "event"), Path(temp, "output")
            for scope, kind, draft, expected in (
                    ("docs", "pull_request", False, "docs"), ("tests", "pull_request", False, "tests"),
                    ("browser-tests", "pull_request", False, "browser-tests"),
                    ("catalogue", "pull_request", False, "catalogue"), ("feature", "pull_request", False, "feature"),
                    ("browser-tests", "pull_request", True, None), ("catalogue", "push", False, None),
                    ("docs", "pull_request", True, None), ("tests", "push", False, None),
                    ("docs", "merge_group", False, None), ("web", "pull_request", False, None),
                    ("full", "pull_request", False, None)):
                event.write_text(json.dumps({"pull_request": {"draft": draft}}))
                output.write_text("")
                with (patch.object(impact, "select", return_value=(scope, "77/2.proof")),
                      patch.object(sys, "argv", ["ci-impact.py", "partition"]),
                      patch.dict(os.environ, GITHUB_EVENT_NAME=kind, GITHUB_EVENT_PATH=str(event),
                                 GITHUB_OUTPUT=str(output))):
                    impact.main()
                result = dict(line.split("=", 1) for line in output.read_text().splitlines())
                self.assertEqual(result.get("focused"), expected)
                self.assertEqual(result["parallel"], str(scope == "full").lower())

    # Model a clean invocation, even when this test runs under recursive make.
    @patch.dict(os.environ, {}, clear=True)
    def test_browser_edits_require_the_build_and_every_source_check_before_launch(self):
        registry = json.loads((impact.ROOT / impact.REGISTRY).read_bytes())
        for catalogue, failed in ((True, "build"), (True, "lint-typecheck"), (False, "build"),
                                  (False, "scripts/oxlint.mjs"),
                                  (False, "node_modules/typescript/bin/tsc")):
            def command(*args, **kwargs):
                if failed in args:
                    raise subprocess.CalledProcessError(1, args)

            with (self.subTest(catalogue=catalogue, failed=failed),
                  patch.object(impact, "check_browser_setup"),
                  patch.object(impact, "command", side_effect=command),
                  patch.object(impact, "run_selected_browsers") as launch):
                with self.assertRaises(subprocess.CalledProcessError):
                    impact.verify_browser_edits(impact.CATALOGUE_SPECS, registry,
                                                canonical=True, profile="catalogue" if catalogue else "browser-tests")
                launch.assert_not_called()
                if failed == "scripts/oxlint.mjs":
                    runpy.run_path(str(ci.ROOT / "scripts/test-effectiveness.py"))["prove"](
                        self, "Browser verification launches after a typed lint failure",
                        "The scoped verifier decides whether Chromium may start",
                        launch.call_count, 1, lambda count: self.assertEqual(count, 0))

        # A late provisioning failure still blocks Chromium after a clean
        # build. Local verification needs no hosted setup.
        built = threading.Event()

        def fail_setup(profile, selection):
            self.assertTrue(built.wait(5))
            raise ValueError("package verification failed")

        with (patch.object(impact, "command", side_effect=lambda *a, **kw: built.set() if "build" in a else None),
              patch.object(impact, "check_browser_setup", side_effect=fail_setup) as setup_browser,
              patch.object(impact, "run_selected_browsers") as launch):
            with self.assertRaisesRegex(ValueError, "package verification failed"):
                impact.verify_browser_edits(impact.CATALOGUE_SPECS, registry, canonical=True, profile="catalogue")
            launch.assert_not_called()
            impact.verify_browser_edits(impact.CATALOGUE_SPECS, registry, canonical=False, profile="catalogue")
            setup_browser.assert_called_once()
            launch.assert_called_once()

        # A failed D1 replay blocks the production build as well as the
        # browser. A failed build or seal must never release a real writer.
        for failed in ("scoped-seed", "build", "browser-fixture"):
            def prepare(*args, **kwargs):
                if failed in args:
                    raise subprocess.CalledProcessError(1, args)

            with (self.subTest(failed=failed), patch.object(impact, "command", side_effect=prepare) as run,
                  patch.object(impact, "check_browser_setup"),
                  patch.object(impact, "run_selected_browsers") as launch):
                with self.assertRaises(subprocess.CalledProcessError):
                    impact.verify_browser_edits(["e2e/public-source-updates.spec.ts"], registry, canonical=True)
                launch.assert_not_called()
                if failed == "scoped-seed":
                    self.assertFalse(any("build" in call.args for call in run.call_args_list))

    def test_browser_edits_bind_real_history_and_isolated_mocks_to_exact_cases(self):
        registry = json.loads((impact.ROOT / impact.REGISTRY).read_bytes())
        isolated = "e2e/company-names.visual.spec.ts"
        source = "e2e/public-source-updates.spec.ts"
        image = source + "-snapshots/public-source-automatic-chromium-linux.png"
        for version in (True, 1.0):
            malformed = dict(registry, schema_version=version)
            with (self.subTest(version=version),
                  patch.object(impact, "git", return_value=json.dumps(malformed).encode()),
                  self.assertRaisesRegex(ValueError, "unreviewed inventory")):
                impact.registered("head")
        with (patch.object(impact, "registered", return_value=registry),
              patch.object(impact, "partition", return_value=impact.PARTITION)):
            profile, tests = impact.classify({isolated: "M", image: "M"}, "base", "head")
            self.assertEqual(profile, "browser-tests")
            selection = impact.browser_selection([isolated, image], registry)
            self.assertEqual(selection["mocked"], [isolated.removeprefix("e2e/")])
            self.assertEqual(set(selection), {"mocked", "stateful-source"})
            # Both files use the real app proxy. Select the entire single-writer
            # history even for an edit to one screenshot in the other file.
            reconnect = "e2e/provider-reconnect-access.spec.ts"
            shared = [path.removeprefix("e2e/") for path in (reconnect, source)]
            self.assertEqual(selection["stateful-source"], shared)
            self.assertEqual(impact.browser_selection([reconnect], registry), {"stateful-source": shared})
            blocked = ["e2e/agreement-security.visual.spec.ts", "e2e/purchase-details.visual.spec.ts"]
            for path in blocked:
                self.assertEqual(impact.browser_selection([path], registry), {"mocked": [path.removeprefix("e2e/")]})
            stateful = impact.browser_selection(["e2e/portfolio-dashboard.visual.spec.ts"], registry)
            self.assertIn("provider-legal-documents.spec.ts", stateful["stateful-b"])
            self.assertNotIn("purchase-details.visual.spec.ts", stateful["stateful-b"])
            names = "e2e/legal-name-resolution.visual.spec.ts"
            entities = "e2e/legal-entities.visual.spec.ts"
            isolated_names = impact.browser_selection([names], registry)
            self.assertEqual(impact.selected_cases(isolated_names, registry),
                             [case for case in registry["playwright"] if case.startswith(names + " :: ")])
            self.assertTrue(set(isolated_names) <= impact.MOCK_LANES)
            provider = "e2e/provider-portfolio-mac-agent.spec.ts"
            renewal = "e2e/sydecar-session-renewal.spec.ts"
            for files, shell in (([provider], True), ([source], True), ([provider, renewal], False),
                                 (["e2e/provider-session.spec.ts"], False)):
                selection = impact.browser_selection(files, registry)
                with (patch.dict(os.environ, PROFILE="browser-tests"),
                      patch.object(setup, "require_hosted_vm"),
                      patch.object(setup.platform, "freedesktop_os_release", return_value={}),
                      patch.object(setup, "install_system_packages"), patch.object(setup, "prepare_browser") as install,
                      patch.object(setup, "assert_rootful_docker_disabled"),
                      patch.object(setup.runpy, "run_path", side_effect=AssertionError("repeated selection"))):
                    setup.require_host_browser("browser-tests", selection=selection)
                    self.assertEqual(install.call_args.args[2], shell)
                    with self.assertRaisesRegex(ValueError, "differs from event"):
                        setup.require_host_browser("feature", selection=selection)
            providers = impact.browser_selection([provider, renewal], registry)
            self.assertEqual(providers["mocked-development"], [provider.removeprefix("e2e/")])
            self.assertEqual(set(providers), {"mocked-development", "sessions"})
            self.assertEqual(providers["sessions"], ["provider-session.spec.ts", renewal.removeprefix("e2e/")])
            for backend in ("api-only", "backend-only"):
                paths = impact.backend_browser_specs(backend, registry)
                retained = impact.browser_selection(paths, registry)
                self.assertEqual(set(retained), {"stateful-a", "stateful-b", "stateful-legal", "stateful-development",
                                                 "stateful-carry", "stateful-source", "sessions"})
                self.assertIn(source, paths)
                self.assertIn(renewal, paths)
                self.assertIn(entities, paths)
                self.assertNotIn(names, paths)
                self.assertNotIn(provider, paths)
                self.assertNotIn(isolated, paths)
                self.assertFalse(set(blocked).intersection(paths))
            with patch.dict(impact.DISTRIBUTED, {"api-only": {"positions"}}), self.assertRaises(ValueError):
                impact.backend_browser_specs("api-only", registry)
            recovery = impact.browser_selection(["e2e/navigation.visual.spec.ts"], registry)
            self.assertIn("portfolio-watch.visual.spec.ts", recovery["stateful-development"])
            prose = "docs/engineering/ci-performance.md"
            mixed = {isolated: "M", image: "M", prose: "M"}
            self.assertEqual(impact.classify(mixed, "base", "head"), (profile, tests))
            with self.assertRaises(ValueError):
                impact.classify(mixed | {prose: "A"}, "base", "head")
            plan = dict(profile=profile, changes=list(mixed), tests=tests, revision="head")
            self.assertEqual(impact.scope_specs(plan), [isolated, image])
            _, cases = impact.coverage(plan)
            self.assertEqual({case.split(" :: ")[1] for case in cases}, {"mobile-chromium", "chromium"})
            receipt = dict(impact.manifest(plan, "77/2"), elapsed_ms=2000, browser_ms=1500)
            impact.validate(receipt, plan, "77/2")
            with self.assertRaises(ValueError):
                impact.validate(receipt, dict(plan, changes=[image]), "77/2")
            with self.assertRaises(ValueError):
                impact.validate(receipt, dict(plan, changes=[isolated, image]), "77/2")
            for path in ("e2e/api-mocked-test.ts", "apps/web/src/App.tsx", impact.REGISTRY):
                self.assertEqual(impact.classify({isolated: "M", path: "M"}, "base", "head")[0], "web")
            change = {isolated: "M", impact.REGISTRY: "M"}
            case = isolated + " :: chromium :: synthetic additional check"
            expanded = dict(registry, playwright=[*registry["playwright"], case])
            with patch.object(impact, "registered", side_effect=lambda rev: registry if rev == "base" else expanded):
                self.assertEqual(impact.classify(change, "base", "head"), ("browser-tests", impact.BROWSER_CHECKS))
                updated = dict(plan, changes=list(change))
                proof = dict(impact.manifest(updated, "77/2"), elapsed_ms=2000, browser_ms=1500)
                self.assertEqual(impact.scope_specs(updated), [isolated])
                self.assertIn(case, impact.coverage(updated)[1])
                removed = expanded["playwright"].pop()
                with self.assertRaises(ValueError):
                    impact.validate(proof, updated, "77/2")
                expanded["playwright"].append(removed.replace(isolated, source))
                with self.assertRaisesRegex(ValueError, "unrelated case"):
                    impact.classify(change, "base", "head")
                expanded["playwright"] = [case, *reversed(registry["playwright"])]
                self.assertEqual(impact.classify(change, "base", "head")[0], "web")
                expanded["playwright"].pop()
                with self.assertRaisesRegex(ValueError, "removed"):
                    impact.classify(change, "base", "head")
            view = {"e2e/ui-catalogue/journey-discovery.tsx": "M"}
            with patch.object(impact, "catalogue_partition", return_value=impact.CATALOGUE_PARTITION):
                profile, tests = impact.classify(view, "base", "head")
                self.assertEqual(profile, "catalogue")
                _, cases = impact.coverage(dict(profile=profile, tests=tests, changes=list(view), revision="head"))
                self.assertEqual({c.partition(" :: ")[0] for c in cases}, set(impact.CATALOGUE_SPECS))
                shared = {"e2e/ui-catalogue/watch-evidence-reports.ts": "M"}
                self.assertEqual(impact.classify(shared, "base", "head")[0], "web")
            with patch.object(impact, "catalogue_partition", return_value="dependency drift"):
                self.assertEqual(impact.classify(view, "base", "head")[0], "web")
            comparison = "apps/web/src/ClosingPriceComparison.tsx"
            with patch.object(impact, "feature_partition", return_value=impact.FEATURE_PARTITIONS[-1]):
                profile, tests = impact.classify({comparison: "M"}, "base", "head")
                self.assertEqual(profile, "feature")
                _, cases = impact.coverage(dict(profile=profile, tests=tests, changes=[comparison], revision="head"))
                covered = {c.partition(" :: ")[0] for c in cases}
                self.assertTrue(set(impact.CATALOGUE_SPECS) <= covered)
                self.assertIn("e2e/investment-holdings.visual.spec.ts", covered)
                self.assertIn("e2e/portfolio-watch.visual.spec.ts", covered)
                self.assertIn("e2e/navigation.visual.spec.ts", covered)
                self.assertNotIn(provider, covered)
                self.assertNotIn(isolated, covered)
                mixed = {comparison: "M", "apps/web/src/MarketCloseReview.tsx": "M"}
                self.assertEqual(impact.classify(mixed, "base", "head")[0], "web")
            with patch.object(impact, "feature_partition", return_value="new importer"):
                self.assertEqual(impact.classify({comparison: "M"}, "base", "head")[0], "web")
            with self.assertRaises(ValueError):
                impact.classify({"e2e/unassigned.spec.ts": "M"}, "base", "head")
            with self.assertRaises(ValueError):
                impact.browser_selection([isolated], dict(registry, playwright=[
                    c for c in registry["playwright"] if not c.startswith(isolated)]))

    def test_historical_coverage_cannot_disappear_from_a_full_or_sensitive_run(self):
        native = runpy.run_path(str(impact.ROOT / "scripts/pilot_native.py"))
        parallel = runpy.run_path(str(impact.ROOT / "scripts/ci-parallel.py"))
        registry = json.loads((impact.ROOT / impact.REGISTRY).read_bytes())
        needs = impact.needs_historical_upgrade
        cash = "packages/database/src/cash-accounts.ts"
        watchdog = "scripts/test-support/watchdog-removal.ts"
        self.assertFalse(needs("application", [cash, "apps/web/src/Obligations.tsx"]))
        self.assertFalse(needs("watchdog", [watchdog]))
        self.assertFalse(needs("backend-only", [cash, "packages/database/src/cash-accounts.test.ts"]))
        self.assertFalse(needs("documents", ["scripts/test-support/pdf-sandbox-caller.ts"]))
        self.assertTrue(needs("full", [cash]))
        for changed in ("packages/database/src/holding-imports.ts", "scripts/test-support/legal-documents.ts",
                        "packages/database/migrations/0089_manual_holdings.sql", "pnpm-lock.yaml",
                        "scripts/test-support/populated-migration.ts", "scripts/unknown.ts",
                        "packages/database/src/new-unit.test.ts"):
            self.assertTrue(needs("watchdog", [watchdog, changed]))
            self.assertTrue(needs("backend-only", [cash, changed]))
        full = native["load_module"]("ci-shards").unit_shards(registry, native["STRICT_VITEST_FILES"])["upgrades"]
        selected = native["current_upgrades"](full)
        old = sorted(native["HISTORICAL_0089"])
        probe = native["COMPACT_FK"]
        self.assertEqual(set(full["vitest"]) - set(selected["vitest"]), set(old))
        with self.assertRaises(ValueError):
            native["current_upgrades"](selected)
        for expected, missing in ((full, old[0]), (selected, probe)):
            with self.assertRaises(ValueError):
                native["compare_cases"]("vitest", [(c, "passed") for c in expected["vitest"] if c != missing], expected)
        def report(rows):
            return dict(testResults=[dict(name=str(impact.ROOT / c.split(" :: ")[0]),
                        assertionResults=[dict(title=c.split(" :: ")[1], ancestorTitles=[], status=s)]) for c,s in rows])
        fixtures = [(c, "passed") for c in native["compiler_cases"](registry)]
        compiler = native["compiler_results"]
        self.assertTrue(compiler(report(fixtures)))
        self.assertFalse(compiler(report([])))
        for partial in (fixtures[1:], fixtures + fixtures, [*fixtures[1:], (fixtures[0][0], "pending")]):
            with self.assertRaises(ValueError):
                compiler(report(partial))
        observed = native["historical_results"]
        for bad in ([], [(probe, "pending")], [(probe, "passed")] * 2):
            with self.assertRaises(ValueError):
                observed(report(bad))
        self.assertTrue(observed(report([(c, "passed") for c in [probe, *old]])))
        self.assertFalse(observed(report([(probe, "passed")])))
        for bad in ([], [(old[1], "pending")], [(old[0], "passed")]):
            with self.assertRaises(ValueError):
                observed(report([(probe, "passed"), (old[0], "passed"), *bad]))
        check = parallel["verify_upgrade_coverage"]
        for scope, expected in ((None, True), (dict(omitted=[], historical_0089=False), False),
                                (dict(omitted=[], historical_0089=True), True)):
            check({"upgrades": {"historical_0089": expected}}, scope)
            for invalid in ({}, {"historical_0089": not expected}, {"historical_0089": int(expected)}):
                with self.assertRaises(ValueError):
                    check({"upgrades": invalid}, scope)
        with self.assertRaises(ValueError):
            check({"upgrades": {"historical_0089": True}}, dict(omitted=["upgrades"]))

    def test_only_reviewed_consumers_can_omit_pdf_or_upgrade_proofs(self):
        registry = json.loads((impact.ROOT / impact.REGISTRY).read_bytes())
        api = "apps/api/src/public-company-search.ts"
        database = "packages/database/src/cash-accounts.ts"
        migration = "packages/database/src/holding-imports.ts"
        view = "apps/web/src/Obligations.tsx"
        doc = "docs/engineering/ci-performance.md"
        parallel = runpy.run_path(str(Path(__file__).with_name("ci-parallel.py")))
        def classify(*paths):
            return impact.classify(dict.fromkeys(paths, "M"), "base", "head")[0]
        approved_upgrade_tree = impact.UPGRADE_PARTITION
        def fingerprint(_, owners=None):
            if owners == impact.BACKEND | impact.PDF_REVIEWED:
                return impact.PDF_PARTITION
            if owners == impact.UPGRADE_INDEPENDENT:
                return approved_upgrade_tree
            return (impact.SERVER_PARTITION if owners == impact.API else
                    impact.APP_PARTITION if owners == impact.BACKEND else impact.PARTITION)
        def mock_tree(path, blob):
            with patch.object(impact, "git", return_value=f"100644 blob {blob}\t{path}\0".encode()):
                return impact.mock_partition("head")
        for path in (api, database, migration, "packages/database/src/cash-accounts.test.ts", doc):
            self.assertEqual(mock_tree(path, "old"), mock_tree(path, "new"))
        for path in (view, "packages/domain/src/purchase-notice.ts", "scripts/ci-owners.json",
                     "scripts/provider-portfolio-mac-agent.ts", "e2e/api-mocked-test.ts",
                     "apps/web/vite.config.ts", impact.REGISTRY, "playwright.config.ts"):
            self.assertNotEqual(mock_tree(path, "old"), mock_tree(path, "new"))
        with (patch.object(impact, "registered", return_value=registry),
              patch.object(impact, "partition", side_effect=fingerprint),
              patch.object(impact, "mock_partition", return_value=impact.MOCK_PARTITION),
              patch.object(impact, "feature_partition", return_value=impact.FEATURE_PARTITIONS[0])):
            self.assertEqual(classify(api), "api-only")
            self.assertEqual(classify(impact.MCP, impact.MCP_TEST), "api-only")
            self.assertEqual(classify(impact.MCP), "api-only")
            for unrelated in ((api, impact.MCP_TEST), (impact.MCP_TEST,), (impact.MCP, "apps/api/src/auth.ts")):
                with self.assertRaises(ValueError):
                    classify(*unrelated)
            with patch.object(impact, "checked_inventory", return_value=set()):
                with self.assertRaisesRegex(ValueError, "missing MCP integration coverage"):
                    classify(impact.MCP)
            self.assertEqual(classify(api, database), "api-only")
            self.assertEqual(classify(api, migration), "backend-only")
            self.assertEqual(classify(api, "apps/api/src/public-company-search.test.ts"), "api-only")
            self.assertEqual(classify(database, "packages/database/src/cash-accounts.test.ts"), "api-only")
            self.assertEqual(classify(migration, "packages/database/src/holding-imports.test.ts"), "backend-only")
            self.assertEqual(classify(api, "apps/api/src/public-company-search.test.ts", impact.REGISTRY), "api")
            with patch.object(impact, "mock_partition", return_value="new importer"):
                self.assertEqual(classify(api), "api")
                self.assertEqual(classify(migration), "application")
            self.assertEqual(classify("packages/domain/src/purchase-notice.ts"), "api")
            self.assertNotIn("packages/domain/src/position-value.ts", impact.DRAFT["MODULES"])
            self.assertEqual(classify(api, "packages/database/src/cash-accounts.test.ts"), "api")
            self.assertEqual(classify(api, "packages/database/src/holding-imports.test.ts"), "application")
            self.assertEqual(classify(api, database, view), "api")
            self.assertEqual(classify(api, migration, view), "application")
            self.assertEqual(classify(view), "feature")
            self.assertEqual(classify(view, doc), "feature")
            self.assertEqual(classify(api, doc), "api-only")
            self.assertEqual(impact.scope_specs(dict(profile="feature", changes=[view, doc])),
                             impact.feature_specs([view]))
            self.assertEqual(classify(view, "apps/web/src/App.tsx"), "web")
            coverage = impact.coverage(dict(profile="feature", revision="head", changes=[view], tests=[]))[1]
            self.assertIn("e2e/obligations.visual.spec.ts", {c.split(" :: ")[0] for c in coverage})
            self.assertFalse(any("company-names.visual.spec.ts" in c for c in coverage))
            with patch.object(impact, "feature_partition", return_value="new importer"):
                self.assertEqual(classify(view), "web")
            document = "scripts/pdf-sandbox/reader.py"
            watchdog = "scripts/test-support/watchdog-removal.ts"
            for path in (document, "scripts/provider-legal-document-capture.ts", "scripts/pdf-sandbox/scanner.py",
                         "scripts/legal-document-extraction.ts", "scripts/test-support/scanner-documents.ts",
                         "scripts/test-support/pdf-sandbox-caller.ts",
                         "scripts/test-support/provider-documents-runtime-smoke.ts"):
                self.assertEqual(classify(api, path, view), "documents-only")
                self.assertEqual(classify(database, path), "documents-only")
                self.assertEqual(classify(migration, path), "documents")
            self.assertEqual(classify("scripts/test-support/legal-documents.ts"), "documents")
            self.assertEqual(classify(watchdog), "watchdog-only")
            self.assertEqual(classify(database, watchdog, "scripts/watchdog-removal.test.ts"), "watchdog-only")
            self.assertEqual(classify(migration, watchdog), "watchdog")
            with patch.object(impact, "UPGRADE_PARTITION", "new importer"):
                self.assertEqual(classify(watchdog), "watchdog")
                self.assertEqual(classify(document), "documents")
            self.assertEqual(classify("scripts/ci-run-timing.py"), "api")
            self.assertEqual(classify("scripts/subscription-issuer.ts",
                                      "scripts/legal-document-extraction.test.ts"), "api")
            self.assertEqual(classify(database, "scripts/ci-run-timing.py"), "api")
            self.assertEqual(classify(migration, "scripts/ci-run-timing.py"), "application")
            with self.assertRaises(ValueError):
                classify(document, watchdog)
            with self.assertRaises(ValueError):
                impact.classify({document: "A"}, "base", "head")
            for path in ("scripts/pdf-sandbox/probe.py", "scripts/pdf-sandbox-owner.py",
                         "scripts/pdf-sandbox.ts", "scripts/pdf-sandbox/boundary.py",
                         "scripts/test-support/pdf-orphan-client.ts", "scripts/ci-disposable-linux.py",
                         "scripts/pdf-sandbox/Dockerfile", "scripts/pdf-sandbox-verify.ts",
                         "packages/domain/src/agreement-economics.ts", "packages/database/src/schema.ts",
                         "apps/api/src/auth.ts", "apps/api/src/provider-legal-documents.ts",
                         "apps/api/src/index.ts", "packages/database/migrations/0102_new.sql",
                         "scripts/ci-owners.json", "apps/api/src/unknown.ts", "pnpm-lock.yaml"):
                for mix in ((api, path), (api, path, document)):
                    with self.subTest(paths=mix), self.assertRaises(ValueError):
                        classify(*mix)
            with patch.object(impact, "partition", return_value="drift"), self.assertRaises(ValueError):
                classify(api)
            with patch.object(impact, "partition", return_value="drift"), self.assertRaises(ValueError):
                classify(watchdog)
        for profile, omitted in (("api", {"pdf", "deadlines", "upgrades"}),
                                 ("web-views", {"pdf", "deadlines", "upgrades", "scale", "units", "activity"}),
                                 ("web-client", {"pdf", "deadlines", "upgrades", "scale", "units"}),
                                 ("application", {"pdf", "deadlines"}),
                                 ("api-only", {"pdf", "deadlines", "upgrades", "gallery", "mocked", "simulated"}),
                                 ("backend-only", {"pdf", "deadlines", "gallery", "mocked", "simulated"}),
                                 ("documents-only", {"deadlines", "upgrades"}),
                                 ("watchdog-only", {"pdf", "upgrades"}),
                                 ("documents", {"deadlines"}), ("watchdog", {"pdf"})):
            omitted.add("replay")
            self.assertEqual(impact.DISTRIBUTED[profile], omitted)
            jobs = {name: dict(result="skipped", outputs={}) if name in omitted else
                    dict(result="success", outputs={"receipt": ci.encode_receipt({"group": name})})
                    for name in parallel["GROUPS"]}
            verify = parallel["group_receipts"]
            self.assertEqual(set(verify(jobs, forwarded=False, omitted=omitted)), set(jobs) - omitted)
            self.assertEqual(set(verify(jobs, forwarded=True, omitted=omitted)), set(jobs) - omitted)
            for excluded in omitted:
                stale = dict(jobs, **{excluded: dict(result="skipped", outputs={"receipt": "stale"})})
                with self.assertRaises(ValueError):
                    verify(stale, forwarded=True, omitted=omitted)
            with self.assertRaises(ValueError):
                verify(jobs, forwarded=False)
            for key in jobs:
                broken = dict(jobs, **{key: dict(jobs[key], result="failure" if key in omitted else "skipped")})
                with self.subTest(profile=profile, group=key), self.assertRaises(ValueError):
                    verify(broken, forwarded=True, omitted=omitted)

    def test_main_audit_requires_secret_scan_full_receipt_and_cli_on_the_exact_attempt(self):
        base = "a" * 40
        env = dict(GITHUB_REPOSITORY="cyyapye/keel-fi", GITHUB_REF="refs/heads/main",
                   GITHUB_SHA=base, GITHUB_EVENT_NAME="schedule", GITHUB_RUN_ID="99")
        push = dict(id=17, run_attempt=2, head_sha=base, head_branch="main", event="push",
                    path=".github/workflows/post-merge.yml", conclusion="success")
        audit = dict(push, id=44, event="schedule", path=".github/workflows/full-verification.yml")
        job = dict(run_id=17, run_attempt=2, head_sha=base, conclusion="success")
        scan = dict(job, name="Secret scan")
        def full(identifier, prefix):
            return [dict(job, run_id=identifier, name=prefix + " / " + name,
                         steps=[dict(name=step, conclusion="success")]) for name, step in (
                         ("Complete native gate", "Validate and publish the complete receipt"),
                         ("Canonical migration replay", "Execute the pinned native group"))]
        previous = full(44, "Full main audit")
        complete = [scan, *full(17, "Exact merged commit")]
        def required(jobs, runs=(), proof=previous, event="schedule", slot=""):
            responses = [dict(workflow_runs=[push]), dict(jobs=jobs, total_count=len(jobs)),
                         dict(workflow_runs=list(runs)), dict(jobs=proof, total_count=len(proof))]
            with patch.object(impact, "value", return_value=base), patch.object(impact, "api", side_effect=responses):
                return impact.audit_required(dict(env, GITHUB_EVENT_NAME=event, SCHEDULED_DAY=slot))
        self.assertTrue(required([scan]))
        self.assertFalse(required(complete))
        self.assertTrue(required(complete, event="workflow_dispatch"))
        scheduled = dict(event="workflow_dispatch", slot="2026-03-09")
        ignored = dict(audit, conclusion="skipped", id=46)
        waiting = dict(ignored, conclusion=None, status="queued", run_attempt=1)
        failed = dict(audit, conclusion="failure")
        decisions = [required(complete, **scheduled), required([scan], **scheduled),
                     required(complete, [ignored, failed], **scheduled),
                     required([scan], [ignored, audit], **scheduled),
                     required(complete, [waiting], **scheduled),
                     required(complete, [waiting, failed], **scheduled),
                     required(complete, [waiting]),
                     required(complete, [dict(waiting, event="workflow_dispatch")], **scheduled)]
        runpy.run_path(str(ci.ROOT / "scripts/test-effectiveness.py"))["prove"](
            self, "A pending or skipped native run masks a failed audit or forces a duplicate suite",
            "Exercise admission against ordered exact-revision job and run receipts",
            decisions, [False, True, False, False, True, True, True, True],
            lambda value: self.assertEqual(value, [False, True, True, False, False, True, True, True]))
        self.assertTrue(required(complete, [dict(audit, conclusion="failure")]))
        self.assertFalse(required([scan], [audit]))
        self.assertFalse(required([scan], [dict(audit, event="workflow_dispatch")]))
        for incomplete in ([], previous[:1], [previous[0], dict(previous[1], conclusion="skipped")],
                           [dict(previous[0], steps=[]), previous[1]]):
            self.assertTrue(required([scan], [audit], incomplete))
        self.assertTrue(required([scan], [dict(audit, id=99)]))
        self.assertTrue(required([scan], [dict(audit, head_sha="b" * 40)]))
        for wrong in (dict(audit, event="pull_request"), dict(audit, path=".github/workflows/ci.yml"),
                      dict(audit, run_attempt=3), dict(audit, head_branch="feature")):
            with self.assertRaises(ValueError):
                required([scan], [wrong])
        with self.assertRaises(ValueError):
            required([dict(scan, conclusion="skipped")])

    def test_scoped_bases_require_unbroken_ancestry_and_successful_delivery(self):
        head, previous, anchor = ("a" * 40, "b" * 40, "c" * 40)
        def evidence(rev, ident, step, deployment):
            run = dict(id=ident, run_attempt=1, head_sha=rev, head_branch="main", event="push",
                       path=".github/workflows/post-merge.yml", conclusion="success")
            job = dict(run_id=ident, run_attempt=1, head_sha=rev)
            native = dict(job, name="Exact merged commit / Complete native gate", conclusion="success",
                          steps=[dict(name=step, conclusion="success"),
                                 dict(name="Require the matching receipt before deciding delivery", conclusion="success")])
            deploy = dict(job, name="Deploy exact SHA to preview", conclusion=deployment)
            scan = dict(job, name="Secret scan", conclusion="success")
            return run, dict(jobs=[native, deploy, scan], total_count=3)
        full = evidence(anchor, 71, "Validate and publish the complete receipt", "success")
        docs = evidence(head, 73, "Verify the selected scope and record exact coverage", "skipped")
        api = evidence(previous, 72, "Validate the application scope and publish its receipt", "success")
        def verify(*entries, audits=(), extra=()):
            pushes, attempts = zip(*entries, strict=True)
            # GitHub may also return the current main run or unrelated SHAs.
            # Only actual first parents and their exact attempts count.
            index = dict(workflow_runs=[*reversed(pushes), *extra])
            replies = [index, attempts[0], dict(workflow_runs=audits), *attempts[1:]]
            parents = [previous, *[r["head_sha"] for r in pushes[2:-1]], anchor]
            with (patch.object(impact, "api", side_effect=replies) as read,
                  patch.object(impact, "value", side_effect=parents),
                  patch.object(impact, "checked_inputs", return_value={}),
                  patch.object(impact, "classify", side_effect=[("docs", []), ("api", [])] +
                               [("docs", [])] * len(entries))):
                result = impact.verified_base(head)
                self.assertEqual(read.call_count, 2 + len(entries))
                return result
        self.assertEqual(verify(docs, api, full), "73/1")
        siblings = [evidence(f"{n:040x}", n, "Verify the selected scope and record exact coverage", "skipped")
                    for n in range(65, 70)]
        self.assertEqual(verify(docs, api, *siblings, full), "73/1")
        for invalid in [(api, full), (docs, full),
                        (docs, evidence(previous, 72, "Validate the application scope and publish its receipt", "skipped")),
                        (docs, evidence(previous, 72, "Verify the selected scope and record exact coverage", "success")),
                        (docs, api, evidence(anchor, 71, "Validate and publish the complete receipt", "failure")),
                        (docs, (dict(api[0], conclusion="failure"), api[1]), full),
                        (docs, (api[0], dict(api[1], total_count=4)), full),
                        (docs, (api[0], dict(api[1], jobs=[*api[1]["jobs"][:2],
                                                         dict(api[1]["jobs"][2], conclusion="skipped")])), full)]:
            with self.assertRaises(ValueError):
                verify(*invalid)
        with self.assertRaisesRegex(ValueError, "ambiguous"):
            verify(docs, api, full, extra=[dict(api[0], id=74)])
        with self.assertRaisesRegex(ValueError, "unresolved"):
            verify(docs, api, full, audits=[dict(head_sha=previous, conclusion="failure")])
        with patch.object(impact, "MAX_BASE_READS", 4), self.assertRaisesRegex(ValueError, "budget"):
            verify(docs, api, full)
        with patch.object(impact.time, "monotonic", side_effect=[0, 0, 25]), self.assertRaisesRegex(ValueError, "budget"):
            verify(docs, api, full)

    def test_scoped_workspace_joins_every_check_before_success(self):
        checks = runpy.run_path(str(ci.ROOT / "scripts/ci-draft-checks.py"))
        path = "apps/api/src/example.test.ts"
        projects = ["apps/api/tsconfig.json", "packages/domain/tsconfig.json"]
        owners = {"oxlint", *projects}
        for failure in (*owners, "tests", None):
            done = set()

            def complete(name):
                if name == failure:
                    raise subprocess.CalledProcessError(1, name)
                done.add(name)

            def run(args, **options):
                self.assertTrue(options["check"])
                if "scripts/oxlint.mjs" in args:
                    self.assertIn(path, args)
                    complete("oxlint")
                else:
                    self.assertIn("--noEmit", args)
                    complete(args[args.index("-p") + 1])

            def test(*args, **options):
                if failure is None:
                    runpy.run_path(str(ci.ROOT / "scripts/test-effectiveness.py"))["prove"](
                        self, "An isolated workspace test starts before typed lint succeeds",
                        "Only the workspace scheduler joins all compiler and lint processes",
                        done.copy(), done - {"oxlint"}, lambda value: self.assertEqual(value, owners))
                complete("tests")
                return [path]

            execute = checks["check_workspace"]
            native = {"STRICT_VITEST_FILES": [path] if failure is None else []}
            with (patch.dict(execute.__globals__, run_selected_tests=test),
                  patch.object(subprocess, "run", side_effect=run)):
                if failure:
                    with self.assertRaises(subprocess.CalledProcessError) as error:
                        execute([path], projects, [path], ci.ROOT, native)
                    self.assertEqual(error.exception.cmd, failure)
                else:
                    self.assertEqual(execute([path], projects, [path], ci.ROOT, native), [path])

    def test_web_receipts_reject_partial_or_substituted_unit_shards(self):
        parallel = runpy.run_path(str(ci.ROOT / "scripts/ci-parallel.py"))
        verify = parallel["verify_unit_coverage"]
        native = runpy.run_path(str(ci.ROOT / "scripts/pilot_native.py"))
        inventory = json.loads(native["INVENTORY"].read_bytes())
        strict = native["STRICT_VITEST_FILES"]
        full = parallel["SHARDS"]["unit_shards"](inventory, strict)

        def receipts(groups):
            return {name: dict(unit_ids=impact.digest(sorted(group["vitest"])))
                    for name, group in groups.items()}

        complete = dict(receipts(full), scale=dict(compiler_fixtures=True))
        verify(complete, None)
        for path, expected in (("App.tsx", "web-views"), ("api.ts", "web-client")):
            with (patch.object(impact, "partition", return_value=impact.PARTITION),
                  patch.object(impact, "registered", return_value=inventory)):
                profile, files = impact.hosted_selection({"apps/web/src/" + path: "M"}, "base", "head")
            self.assertEqual(profile, expected)
            scope = dict(profile=profile, tests=files)
            groups = impact.web_unit_shards(profile, inventory, strict)
            ids = [case for group in groups.values() for case in group["vitest"]]
            self.assertCountEqual(ids, [case for case in inventory["vitest"] if case.partition(" :: ")[0] in files])
            self.assertEqual({case.partition(" :: ")[0] for case in groups["costs"]["vitest"]}, set(strict) & set(files))
            actual = receipts(groups)
            verify(actual, scope)
            with self.assertRaises(ValueError):
                verify(actual, dict(scope, tests=files[:-1]))
            with self.assertRaises(ValueError):
                verify(dict(actual, checks=actual["costs"]), scope)
            with self.assertRaises(ValueError):
                verify(dict(complete, checks=actual["checks"]), None)
            for name in actual:
                partial = dict(actual, **{name: dict(unit_ids=impact.digest(sorted(groups[name]["vitest"][1:])))})
                with self.subTest(profile=profile, group=name), self.assertRaises(ValueError):
                    verify(partial, scope)

    def test_scope_cannot_hide_a_missing_case_or_reuse_a_receipt(self):
        spec = "e2e/overview-links.visual.spec.ts"
        case = spec + " :: chromium :: overview"
        old = dict(vitest=[f + " :: synthetic" for f in impact.WEB_CONSUMERS],
                   playwright=[case], exclusions=[])
        added = dict(old, playwright=[case, spec + " :: chromium :: new"])
        changes = {"apps/web/src/App.tsx": "M", spec: "M", impact.REGISTRY: "M"}
        with patch.object(impact, "partition", return_value=impact.PARTITION):
            with patch.object(impact, "registered", return_value=old):
                views = {"apps/web/src/App.tsx": "M", "packages/ui/src/styles.css": "M"}
                profile, selected = impact.classify(views, "base", "head")
                self.assertEqual(profile, "web")
                self.assertIn("scripts/ci-owners.test.ts", selected)
                self.assertEqual(impact.WEB_CONSUMERS - set(selected), impact.WEB_D1_SUITES)
                for path, status in (("apps/web/src/api.ts", "M"), ("apps/web/src/bounded-polling.ts", "M"),
                                     ("apps/web/src/Another.tsx", "A"), (spec, "A"),
                                     ("e2e/ui-catalogue/helper.ts", "M")):
                    _, selected = impact.classify({**views, path: status}, "base", "head")
                    self.assertTrue(impact.WEB_D1_SUITES <= set(selected))
                with self.assertRaises(ValueError):
                    impact.classify({**views, "apps/web/src/worker.ts": "M"}, "base", "head")
            live = json.loads((impact.ROOT / impact.REGISTRY).read_bytes())
            with patch.object(impact, "registered", return_value=live):
                for companion in (spec, spec + "-snapshots/overview-chromium-linux.png"):
                    profile, paired = impact.classify({**views, companion: "M"}, "base", "head")
                    self.assertEqual(profile, "web")
                    self.assertEqual(impact.WEB_CONSUMERS - set(paired), impact.WEB_D1_SUITES)
                with self.assertRaises(ValueError):
                    impact.classify({**views, "e2e/unknown.spec.ts": "M"}, "base", "head")
            for bad in [dict(old, playwright=[]), dict(old, exclusions=[case]),
                        dict(old, vitest=old["vitest"] + ["other.ts :: extra"])]:
                with patch.object(impact, "registered", side_effect=[bad, old]), self.assertRaises(ValueError):
                    impact.classify(changes, "base", "head")
            with patch.object(impact, "registered", side_effect=[added, old]):
                profile, files = impact.classify(changes, "base", "head")
        self.assertEqual(profile, "web")
        self.assertIn("scripts/cash-request-d1-cost.test.ts", files)
        plan = dict(profile=profile, tests=files, revision="b" * 40, attempt="2", run="81")
        with patch.object(impact, "registered", return_value=added):
            receipt = dict(impact.manifest(plan, "77/2"), elapsed_ms=400000, browser_ms=300000)
            impact.validate(receipt, plan, "77/2")
            for field, changed in (("browser_ms", 300001), ("elapsed_ms", 900001), ("attempt", "1"),
                                   ("revision", "a" * 40), ("baseline", "77/1"), ("tests", []), ("browser_ids", "omitted"),
                                   ("profile", "docs"), ("unit_count", 0)):
                with self.subTest(field=field), self.assertRaises(ValueError):
                    impact.validate({**receipt, field: changed}, plan, "77/2")


class PerformanceTests(unittest.TestCase):
    perf = runpy.run_path(str(Path(__file__).with_name("ci-performance.py")))

    def test_reviews_only_successful_premerge_attempts_and_includes_tugling_once(self):
        pr = dict(number=42, headRefOid="a"*40, mergedAt="2026-01-02T00:00:00Z")
        run = dict(id=7, head_sha=pr["headRefOid"], run_attempt=1, event="pull_request",
                   path=".github/workflows/ci.yml", status="completed", conclusion="success",
                   created_at="2026-01-01T00:00:00Z", run_started_at="2026-01-01T00:00:05Z",
                   updated_at="2026-01-01T00:01:04Z")
        step = dict(name="Verify the selected scope and record exact coverage", conclusion="success")
        job = dict(id=1, head_sha=run["head_sha"], run_id=7, run_attempt=1, status="completed",
                   name="Secret scan", conclusion="success", started_at=run["run_started_at"],
                   completed_at="2026-01-01T00:00:55Z", steps=[step])
        rerun = dict(run, run_attempt=2, updated_at="2026-01-03T00:00:00Z")
        tugling = dict(run, id=8, path=".github/workflows/tugling.yml")
        pages = {
            "graphql": dict(data=dict(repository=dict(pullRequests=dict(nodes=[pr], pageInfo=dict(hasNextPage=False))))),
            "workflows/ci.yml/runs": dict(workflow_runs=[rerun, dict(run, id=9, conclusion="failure"),
                                                         dict(run, id=10, updated_at="2026-01-01T00:01:03Z")]),
            "workflows/tugling.yml/runs": dict(workflow_runs=[tugling]),
            "runs/7/attempts/1": run,
            "runs/7/attempts/1/jobs": dict(total_count=1, jobs=[job]),
            "runs/8/attempts/1/jobs": dict(total_count=1, jobs=[dict(job, run_id=8, steps=[])]),
        }

        def api(url, *args):
            return pages[url.split("/actions/")[-1].split("?")[0]]
        (row,), meta = self.perf["collect"](api, False)
        self.assertEqual((row["route"], row["elapsed"], row["compute"], row["queue"]), ("scoped", 59, 100, 5))
        self.assertEqual(meta["checks"]["failure"], 1)
        self.assertEqual(meta["checks"]["other successes"], 1)
        pages["workflows/tugling.yml/runs"] = dict(workflow_runs=[])
        rows, _ = self.perf["collect"](api, False)
        self.assertEqual(self.perf["assess"](rows)[2], [42])
        pages["runs/7/attempts/1"] = rerun
        with self.assertRaisesRegex(ValueError, "wrong historical attempt"):
            self.perf["collect"](api, False)
        # Old combined replay jobs ran in scoped workflows too.
        report = self.perf["TIMING"]["summarize"]
        native = dict(job, steps=[dict(step, name="Execute the pinned native group",
                                      started_at=job["started_at"], completed_at=job["completed_at"])])
        jobs = [dict(native, id=i, name="Native execution / " + name) for i, name in enumerate((
            "Tooling and canonical migration replay", "Compose and live PDF isolation",
            "PDF timeout and orphan watchdog"))]
        self.assertIsNone(report(run, dict(total_count=2, jobs=jobs[:2]))["below_full_pr_targets"])
        self.assertTrue(report(run, dict(total_count=3, jobs=jobs))["below_full_pr_targets"]["elapsed"])

    def test_distinguishes_single_spikes_from_sustained_drift_and_route_misses(self):
        assess = self.perf["assess"]
        host = "Integrity, Python and workspace units"
        normal = dict(pr=1, route="full", elapsed=113, compute=999, suites=dict(self.perf["SUITES"]), setup=243)
        normal["suites"][host] = 55
        slow = dict(normal, elapsed=114, compute=1000, setup=268, suites={**normal["suites"], host: 56})
        scoped = dict(pr=2, route="scoped", elapsed=59, compute=100)
        self.assertEqual(assess([slow]*2 + [scoped]*3 + [normal]*3)[1], [])
        _, alerts, _ = assess([slow]*3 + [normal]*2)
        for reason in ("5%", "compute", host, "setup"):
            self.assertTrue(any(reason in alert for alert in alerts), reason)
        self.assertFalse(assess([slow]*4)[1])
        lines, alerts, _ = assess([scoped]*98 + [dict(scoped, elapsed=60), dict(normal, elapsed=103)])
        self.assertIn("p99 60s", "\n".join(lines))
        self.assertIn("99 scoped", alerts[0])
        self.assertFalse(assess([scoped]*99 + [dict(normal, elapsed=45)])[1])
        self.assertTrue(assess([dict(scoped, elapsed=60)]*5)[1])

    def test_bounds_idle_outage_and_busy_reviews_without_retries(self):
        client = self.perf["GitHub"]
        pr = dict(number=1, headRefOid="a"*40, mergedAt="2026-01-02T00:00:00Z")
        page = dict(nodes=[pr], pageInfo=dict(hasNextPage=False))
        with patch.object(subprocess, "check_output", return_value=json.dumps(
                dict(data=dict(repository=dict(pullRequests=page))))) as read:
            self.assertEqual(self.perf["collect"](client(False), False, pr["headRefOid"]), ([], {}))
            read.assert_called_once()
        with patch.object(subprocess, "check_output", side_effect=subprocess.TimeoutExpired("gh", 10)) as read:
            api = client(True)
            for _ in range(2):
                with self.assertRaises(ValueError):
                    api("graphql")
            read.assert_called_once()
        with patch("time.monotonic", return_value=0) as clock, patch.object(
                subprocess, "check_output", return_value=b"{}") as read:
            for weekly, maximum, deadline in ((False, 32, 90), (True, 220, 300)):
                clock.return_value = 0
                read.reset_mock()
                api = client(weekly)
                for _ in range(maximum):
                    api("graphql")
                with self.assertRaises(ValueError):
                    api("graphql")
                self.assertEqual(read.call_count, maximum)
                api = client(weekly)
                clock.return_value = deadline - 1
                api("graphql")
                self.assertEqual(read.call_args.kwargs["timeout"], 1)
                clock.return_value = deadline
                with self.assertRaises(ValueError):
                    api("graphql")

    def test_early_observations_cover_real_hosts_and_detect_replaced_cases(self):
        workflow = (ci.ROOT / ".github/workflows/native-verification.yml").read_text()
        self.assertEqual(set(self.perf["GROUPS"]), set(runpy.run_path(str(ci.ROOT / "scripts/ci-parallel.py"))["GROUPS"]))
        for group, (name, _) in self.perf["GROUPS"].items():
            self.assertIn(f"  {group}:\n    name: {name}\n", workflow)
        signal = self.perf["native_signals"]
        group = dict(started_at="2026-01-01T00:00:00Z", finished_at="2026-01-01T00:00:55Z")
        self.assertEqual(signal({"units": group}, 55, False), [])
        group["finished_at"] = "2026-01-01T00:00:56Z"
        self.assertIn("Integrity", signal({"units": group}, 56, False)[0])
        self.assertEqual(signal({"units": group}, 56, True), [])
        self.assertIn("60s", signal({"units": group}, 60, True)[0])
        old = dict(vitest=["old"], python=[], playwright=[])
        new = dict(old, vitest=["new"])
        with patch.object(subprocess, "check_output", side_effect=[json.dumps(old), json.dumps(new)]):
            self.assertIn("1 vitest", self.perf["growth"]("a"*40, "b"*40))

    def test_slow_scoped_pr_still_publishes_a_valid_receipt(self):
        plan = dict(profile="docs", revision="a"*40, base="b"*40, tests=[], changes=["docs/product/roadmap.md"])
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp, "output")
            with (patch.dict(os.environ, GITHUB_EVENT_NAME="pull_request", PROFILE="docs", BASELINE="12/1",
                             KEEL_SCREENSHOT_MODE="canonical", GITHUB_OUTPUT=str(output),
                             GITHUB_STEP_SUMMARY=str(Path(tmp, "summary"))),
                  patch.object(sys, "argv", ["ci-impact.py", "run"]), patch.object(sys, "platform", "linux"),
                  patch.object(os, "uname", **{"return_value.machine": "x86_64"}),
                  patch.object(impact, "context", return_value=plan),
                  patch.object(impact, "registered", return_value={"vitest": []}),
                  patch.object(impact, "execute", return_value=0),
                  patch.object(impact.time, "monotonic", side_effect=[0, 59.9995]),
                  patch.object(sys, "stdout", new_callable=io.StringIO) as messages):
                impact.main()
                self.assertIn("::notice title=CI timing observation::docs", messages.getvalue())
                receipt = ci.decode_receipt(output.read_text().strip().removeprefix("receipt=impact-v1."))
                self.assertEqual(receipt["elapsed_ms"], 60_000)
                impact.validate(receipt, plan, "12/1")


class ReceiptTransportTests(unittest.TestCase):
    def test_round_trip_preserves_every_field_and_has_no_output_delimiters(self):
        receipt = {"project_revision": "a" * 40, "results": [{"id": "synthetic-α", "log": "one\ntwo"}],
                   "attempt": "2", "status": "REQUIRED_PASS"}
        encoded = ci.encode_receipt(receipt)
        self.assertNotIn("\n", encoded)
        self.assertEqual(ci.decode_receipt(encoded), receipt)

    def test_missing_malformed_tampered_and_oversized_outputs_fail(self):
        valid = ci.encode_receipt({"synthetic": True})
        for value in ["", "bad", "0" * 64 + valid[64:], valid + "!", "x" * 100000]:
            with self.subTest(value=value[:10]), self.assertRaises((ValueError, TypeError)):
                ci.decode_receipt(value)
        with self.assertRaisesRegex(ValueError, "limit"):
            ci.encode_receipt({"too_large": "x" * ci.MAX_RECEIPT_BYTES})

    def test_received_receipt_still_runs_original_gate_and_failure_propagates(self):
        # Correct checksum and claimed success must not bypass actual evidence validation.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.object(ci, "ROOT", root), patch.dict(os.environ, {
                "NATIVE_RECEIPT": ci.encode_receipt({"status": "REQUIRED_PASS", "project_revision": "wrong"})
            }), patch("sys.argv", ["ci-verification.py", "check"]), patch.object(
                ci, "check", side_effect=ValueError("revision/attempt/coverage rejected")
            ) as verifier:
                with self.assertRaisesRegex(ValueError, "revision/attempt/coverage"):
                    ci.main()
                verifier.assert_called_once_with(ci.RECEIPT)
                self.assertEqual(json.loads((root / ci.RECEIPT).read_text())["project_revision"], "wrong")

    def test_empty_output_cannot_reuse_previous_run_receipt(self):
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(ci, "ROOT", Path(directory)), patch.dict(os.environ, {"NATIVE_RECEIPT": ""}), \
                 patch("sys.argv", ["ci-verification.py", "check"]), patch.object(ci, "check") as verifier:
                ci.write_receipt({"status": "REQUIRED_PASS", "old": True})
                with self.assertRaisesRegex(ValueError, "Missing"):
                    ci.main()
                verifier.assert_not_called()

    def test_browser_budget_rejects_a_late_success_after_original_verification(self):
        for limit in (300, 420):
            for duration in (limit - 0.001, limit, limit + 0.001, limit + 38.356):
                evidence = {"results": [{"id": "browser-workflows", "duration_seconds": duration,
                                         "exit_code": 0, "failure": None}]}
                report = {"status": "PASS", "verification": {"flows": [
                    {"id": "browser-workflows", "timeout_seconds": limit}]},
                    "flow_verification": {"state": "REQUIRED_PASS", "evidence": evidence}}
                response = subprocess.CompletedProcess([], 0, stdout=json.dumps(report))
                with self.subTest(limit=limit, duration=duration), patch.object(ci.subprocess, "run", return_value=response) as verifier:
                    if duration <= limit:
                        self.assertEqual(ci.check("synthetic.json"), evidence)
                    else:
                        with self.assertRaisesRegex(ValueError, f"{limit}-second budget"):
                            ci.check("synthetic.json")
                    self.assertEqual(verifier.call_args.args[0][-2:], ["evidence", "synthetic.json"])
                    self.assertTrue(verifier.call_args.kwargs["check"])


class DraftSelectionTests(unittest.TestCase):
    def test_requires_complete_git_history_and_reviewed_file_ownership(self):
        checks = runpy.run_path(str(Path(__file__).with_name("ci-draft-checks.py")))
        selector_spec = importlib.util.spec_from_file_location(
            "ci_draft_plan", Path(__file__).with_name("ci-draft-plan.py"))
        selector = importlib.util.module_from_spec(selector_spec)
        selector_spec.loader.exec_module(selector)
        owner = "packages/database/src/exposures.test.ts"
        module = "packages/domain/src/purchase-notice.ts"
        sibling = "packages/domain/src/purchase-notice.test.ts"
        consumer = "packages/domain/src/position-economics.test.ts"
        doc = "docs/engineering/ci-performance.md"
        stylesheet = "apps/web/src/startup.css"
        shared_stylesheet = "packages/ui/src/styles.css"
        for reviewed_file in selector.OVERVIEW_REFERENCES:
            self.assertTrue((Path(__file__).resolve().parents[1] / reviewed_file).is_file(), reviewed_file)
        reference, alternate, *_ = sorted(selector.OVERVIEW_REFERENCES)
        # Two distinct, synthetic one-pixel references keep the simulated Git edit deterministic.
        original_png = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==")
        updated_png = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==")

        with tempfile.TemporaryDirectory() as workspace:
            root = Path(workspace)
            def git(*args):
                return subprocess.check_output(
                    ["git", "-c", "user.name=Synthetic Contributor", "-c", "user.email=unit@example.invalid",
                     "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", *args],
                    cwd=root, text=True, stderr=subprocess.DEVNULL).strip()

            def change(path, text):
                target = root / path
                target.parent.mkdir(exist_ok=True, parents=True)
                target.write_text(text)

            def commit():
                git("add", "-A")
                git("commit", "-qm", "synthetic change")
                return git("rev-parse", "HEAD")

            git("init", "-q", "-b", "base")
            change(owner, "original synthetic case")
            change(module, "original implementation")
            change(sibling, "original sibling")
            change(consumer, "original consumer")
            change(doc, "original synthetic notes")
            change(stylesheet, "html { color: black; }")
            change(shared_stylesheet, ".button { color: black; }")
            change(selector.OVERVIEW_SPEC, "original browser assertions")
            for name in (reference, alternate):
                target = root / name
                target.parent.mkdir(exist_ok=True, parents=True)
                target.write_bytes(original_png)
            change(".tugling/pilot-cases.json", json.dumps({
                "schema_version": 1, "vitest": [p + " :: synthetic" for p in (owner, sibling, consumer)],
            }))
            initial = commit()
            git("switch", "-qc", "topic")
            change(doc, "updated notes")
            docs_head = commit()
            change(owner, "updated case")
            test_head = commit()
            change(stylesheet, "html { color: navy; }")
            layout_head = commit()
            change(selector.OVERVIEW_SPEC, "updated browser assertions")
            (root / reference).write_bytes(updated_png)
            visual_head = commit()
            (root / reference).write_bytes(b"not a PNG")
            bad_png = commit()
            change(stylesheet, "html { color: purple; }")
            change(selector.OVERVIEW_SPEC, "updated geometry check")
            (root / reference).write_bytes(original_png)
            repaired = commit()
            git("switch", "-q", "base")
            change("packages/database/migrations/new.sql", "base-only input")
            base = commit()

            # The planner reads git objects from the repository, not working-tree contents.
            previous = os.getcwd()
            try:
                os.chdir(root)
                # Staged test and unstaged implementation changes need their union.
                change(sibling, "edited sibling")
                git("add", sibling)
                self.assertEqual(selector.local_plan(base)["test_files"], [sibling])
                change(module, "edited implementation")
                local = selector.local_plan(base)
                self.assertEqual((local["profile"], local["test_files"]), ("modules", [consumer, sibling]))
                change(sibling, "original sibling")
                self.assertEqual(selector.local_plan(base)["profile"], "full")
                change(sibling, "edited sibling")
                change(module, "edited again")
                self.assertNotEqual(local["input_digest"], selector.local_plan(base)["input_digest"])
                change("unregistered.ts", "new dependency")
                self.assertEqual(selector.local_plan(base)["profile"], "full")
                feedback = selector.feedback_plan(base)
                self.assertEqual(feedback["test_files"], [sibling])
                self.assertEqual(feedback["unmatched"], ["unregistered.ts"])
                self.assertNotIn(feedback["profile"], checks["PROFILES"])
                (root / "unregistered.ts").unlink()
                git("restore", "--source=HEAD", "--staged", "--worktree", sibling, module)
                change(module, "changed on a branch")
                module_head = commit()
                self.assertEqual(impact.checked_inputs(base, module_head), {module: "M"})
                self.assertEqual(impact.checked_inputs(initial, docs_head), {doc: "M"})
                with self.assertRaisesRegex(ValueError, "single fast-forward"):
                    impact.checked_inputs(initial, test_head)
                clean_merge = git("commit-tree", git("write-tree"), "-p", base, "-p", module_head,
                                  "-m", "synthetic PR merge")
                self.assertEqual(impact.checked_inputs(base, clean_merge, module_head), {module: "M"})
                self.assertEqual(impact.checked_inputs(base, clean_merge), {module: "M"})
                different = git("commit-tree", git("rev-parse", base + "^{tree}"),
                                "-p", base, "-p", module_head, "-m", "substituted tree")
                with self.assertRaisesRegex(ValueError, "effective merge"):
                    impact.checked_inputs(base, different, module_head)
                with self.assertRaisesRegex(ValueError, "effective merge"):
                    impact.checked_inputs(base, different)
                self.assertEqual(selector.plan(base, module_head)["test_files"], [consumer, sibling])
                self.assertEqual(selector.local_plan(base)["profile"], "modules")
                change(".tugling/pilot-cases.json", json.dumps({"schema_version": 1, "vitest": []}))
                without_owner = commit()
                self.assertEqual(selector.plan(base, without_owner)["profile"], "full")
                change(module, "no test owner")
                self.assertEqual(selector.plan(without_owner, commit())["profile"], "full")
                change(sibling, "unregistered test")
                self.assertEqual(selector.local_plan("HEAD")["profile"], "full")
                git("restore", "--", sibling)
                git("switch", "-q", "--detach", base)
                result = selector.plan(base, test_head)
                self.assertEqual((result["profile"], result["merge_base"], result["changed_count"],
                                  result["test_files"]), ("test-files", initial, 2, [owner]))
                self.assertEqual(selector.plan(base, docs_head)["profile"], "docs")
                layout = selector.plan(base, layout_head)
                self.assertEqual((layout["profile"], layout["test_files"], layout["layout_files"]),
                                 ("layout", [owner], [stylesheet]))
                visual = selector.plan(base, visual_head)
                self.assertEqual((visual["profile"], visual["layout_files"]),
                                 ("layout", sorted([stylesheet, selector.OVERVIEW_SPEC, reference])))
                for start, end in ((base, bad_png), (bad_png, repaired)):
                    self.assertEqual(selector.plan(start, end)["reason"], "unverified-content")

                self.assertEqual(selector.plan("HEAD", test_head)["profile"], "full")
                self.assertEqual(selector.plan(base, "f" * 40)["profile"], "full")
                self.assertEqual(selector.plan(initial, base)["profile"], "full")

                header = b":100644 100644 " + b"a" * 40 + b" " + b"b" * 40 + b" M\0"
                regular = header + doc.encode() + b"\0"
                for diff in [regular + header + b".github/workflows/ci.yml\0",
                             regular + header + b"pnpm-lock.yaml\0", regular + header + b"-odd\nfile\0",
                             regular.replace(b" M\0", b" D\0"), regular.replace(b"100644", b"120000"),
                             regular + header + b"docs/new", regular * 351]:
                    with self.subTest(diff=diff[-70:]):
                        _, files, reason = selector.reviewed_changes(diff)
                        self.assertEqual(files, {})
                        self.assertIsNotNone(reason)
                ref = header + reference.encode() + b"\0"
                spec = header + selector.OVERVIEW_SPEC.encode() + b"\0"
                css = header + stylesheet.encode() + b"\0"
                for diff in (ref, spec + ref, css + ref, css + spec + ref.replace(b"-snapshots/", b"-snapshots/nested/"),
                             css + spec + ref.replace(b"-linux.", b"-linux-extra.").replace(b"-darwin.", b"-darwin-extra.")):
                    self.assertEqual(selector.reviewed_changes(diff)[2], "outside-reviewed-owners")
                # The PR's cumulative diff is eligible, including when main has advanced.
                git("merge", "--no-ff", "--no-edit", test_head)
                merge = git("rev-parse", "HEAD")
                self.assertEqual(checks["select_merge"](vars(selector), base, test_head, merge), result)
                with self.assertRaisesRegex(ValueError, "event SHA"):
                    checks["select_merge"](vars(selector), base, test_head, test_head)
                # A merge tree with the correct parents but extra runtime changes requires FULL.
                change("runtime.ts", "unexpected effective change")
                git("add", "runtime.ts")
                invalid = git("commit-tree", git("write-tree"), "-p", base, "-p", test_head, "-m", "untrusted tree")
                git("switch", "-q", "--detach", invalid)
                effective = checks["select_merge"](vars(selector), base, test_head, invalid)
                self.assertEqual((effective["profile"], effective["reason"]), ("full", "effective-merge-differs"))
                # The same number of eligible CSS files can still name the wrong edited stylesheet.
                git("switch", "-q", "--detach", merge)
                change(shared_stylesheet, ".button { color: navy; }")
                git("add", shared_stylesheet)
                wrong_css = git("commit-tree", git("write-tree"), "-p", base, "-p", layout_head, "-m", "swapped CSS")
                git("switch", "-q", "--detach", wrong_css)
                swapped = checks["select_merge"](vars(selector), base, layout_head, wrong_css)
                self.assertEqual((swapped["profile"], swapped["reason"]), ("full", "effective-merge-differs"))
                self.assertNotIn("layout_files", swapped)
                for path in ("scripts/pdf-sandbox-verify.ts", "scripts/pdf-sandbox/probe.py",
                             "apps/web/src/ManualHoldingEditor.tsx", "apps/web/src/unknown.css"):
                    with self.subTest(unreviewed=path):
                        self.assertEqual(selector.reviewed_changes(
                            header + stylesheet.encode() + b"\0" + header + path.encode() + b"\0"
                        )[2], "outside-reviewed-owners")
            finally:
                os.chdir(previous)


if __name__ == "__main__":
    unittest.main()

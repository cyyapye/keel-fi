#!/usr/bin/env python3
"""Reap helpers before each hosted PDF staging or capture flow reports success."""
import ctypes
import os
import signal
import subprocess
import sys

PR_SET_CHILD_SUBREAPER = 36
CAPTURE = ("node", "--import", "tsx", "scripts/provider-document-runtime-verify.ts", "--streams")
STAGE = ("node", "--import", "tsx", "scripts/test-support/ci-pdf-images.ts", "--ci-candidate")


def expired(signum, frame):
    raise TimeoutError("PDF helpers did not exit after Node finished")


def run(args):
    if args == ["--stage"]:
        phase, command = "staging", STAGE
    elif not args:
        phase, command = "capture", CAPTURE
    else:
        raise ValueError("Unexpected PDF flow arguments")

    # Only the native flow leader adopts grandchildren. Keep the original
    # session and process group so Tugling can still cancel and inspect it.
    if sys.platform != "linux" or os.getpgrp() != os.getpid():
        raise RuntimeError("PDF verification needs its own Linux process group")
    libc = ctypes.CDLL(None, use_errno=True)
    libc.prctl.argtypes = [ctypes.c_int, *([ctypes.c_ulong] * 4)]
    if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "Could not own the PDF helpers")
    subprocess.run(command, check=True)

    # A helper can still be exiting after Node closes its pipes. Wait for
    # actual exit, never signal a process to obtain a successful result.
    # This bound is inside the current flow's existing native deadline.
    adopted = 0
    signal.signal(signal.SIGALRM, expired)
    signal.alarm(2)
    try:
        while True:
            try:
                _, status = os.waitpid(-1, 0)
            except ChildProcessError:
                break
            adopted += 1
            if phase == "staging" and status != 0:
                raise RuntimeError("PDF staging helper failed")
    finally:
        signal.alarm(0)
    print(f"PDF {phase} finished with no remaining children ({adopted} adopted)", flush=True)


if __name__ == "__main__":
    run(sys.argv[1:])

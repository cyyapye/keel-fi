#!/usr/bin/env python3
"""Wait for the hosted PDF capture and its exiting helpers in the native process group."""
import ctypes
import os
import signal
import subprocess
import sys

PR_SET_CHILD_SUBREAPER = 36
CAPTURE = ("node", "--import", "tsx", "scripts/provider-document-runtime-verify.ts", "--streams")


def expired(signum, frame):
    raise TimeoutError("PDF capture descendants did not exit after capture")


def capture():
    # Only the native flow leader adopts grandchildren. Keep the original
    # session and process group so Tugling can still cancel and inspect it.
    if sys.platform != "linux" or os.getpgrp() != os.getpid():
        raise RuntimeError("PDF capture needs its own Linux process group")
    libc = ctypes.CDLL(None, use_errno=True)
    libc.prctl.argtypes = [ctypes.c_int, *([ctypes.c_ulong] * 4)]
    if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "Could not own the PDF capture descendants")
    subprocess.run(CAPTURE, check=True)

    # A helper can still be exiting after Node closes its pipes. Wait for
    # actual exit, never signal a process to obtain a successful result.
    # This bound is inside the existing 60-second native deadline.
    adopted = 0
    signal.signal(signal.SIGALRM, expired)
    signal.alarm(2)
    try:
        while True:
            try:
                os.waitpid(-1, 0)
            except ChildProcessError:
                break
            adopted += 1
    finally:
        signal.alarm(0)
    print(f"PDF capture finished with no remaining children ({adopted} adopted)", flush=True)


if __name__ == "__main__":
    if len(sys.argv) != 1:
        raise ValueError("PDF capture does not accept arguments")
    capture()

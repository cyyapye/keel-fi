"""Queue synthetic clients of the real per-user macOS publication lock."""
import fcntl
import os
from pathlib import Path
import signal
import stat
import subprocess
import sys


# Match the production lock's machine/user scope even across worktrees
# with different temporary directories. Never lock the production inode.
LEASE = Path("/tmp") / f"keel-pdf-publication-test-{os.getuid()}.lock"


def coordinate(case):
    if sys.platform != "darwin":
        return
    fd = os.open(LEASE, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    case.addClassCleanup(os.close, fd)
    subprocess.run([sys.executable, "-I", __file__, str(fd)], pass_fds=(fd,), check=True, timeout=10)


def validate(fd):
    info = os.fstat(fd)
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077
            or info.st_nlink != 1 or not os.path.samestat(info, LEASE.lstat())):
        raise ValueError("Unsafe publication fixture lock")


if __name__ == "__main__":
    # Bound even an orphaned waiter. The parent retains the open description
    # after helper exit. Its last close releases the lock on interruption.
    signal.alarm(10)
    fd = int(sys.argv[1])
    validate(fd)
    fcntl.flock(fd, fcntl.LOCK_EX)
    validate(fd)

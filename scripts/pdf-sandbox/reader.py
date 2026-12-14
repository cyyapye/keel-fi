"""Bytes on stdin, bounded untrusted text on stdout. No URLs or credentials."""
import importlib.util
import re
import resource
import signal
import subprocess
import sys
import tempfile

MAX_PAGES = 150
MAX_TEXT = 1024 * 1024

spec = importlib.util.spec_from_file_location("boundary", "/opt/keel/boundary.py")
boundary = importlib.util.module_from_spec(spec)
spec.loader.exec_module(boundary)


def main():
    boundary.ready()
    pdf = sys.stdin.buffer.read(8 * 1024 * 1024 + 1)
    if len(pdf) > 8 * 1024 * 1024:
        boundary.respond("limit_reached")
        return
    if not pdf.startswith(b"%PDF-"):
        boundary.respond("unreadable")
        return

    # Bound Poppler output before buffering or decoding it. This unnamed file
    # lives only on the isolated reader's tmpfs. One extra byte signals overflow.
    resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_TEXT + 1, MAX_TEXT + 1))

    def poppler(command, args):
        with tempfile.TemporaryFile(dir="/tmp") as output:
            result = subprocess.run(
                ["/usr/bin/" + command, *args], input=pdf, stdout=output,
                stderr=subprocess.DEVNULL, timeout=15,
                env={"PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8"},
            )
            output.seek(0)
            data = output.read(MAX_TEXT + 1)
            if result.returncode != -signal.SIGXFSZ or len(data) <= MAX_TEXT:
                result.check_returncode()
            return data

    try:
        raw_info = poppler("pdfinfo", ["-"])
        if len(raw_info) > MAX_TEXT:
            boundary.respond("limit_reached")
            return
        info = raw_info.decode("utf-8", errors="strict")
        counts = re.findall(r"^Pages:([^\r\n]*)", info, re.MULTILINE)
        pages = int(counts[0]) if len(counts) == 1 and counts[0].strip().isdecimal() else 0
        if pages < 1 or re.search(r"^Encrypted:\s+yes\b", info, re.MULTILINE):
            boundary.respond("unreadable")
            return
        requested = min(pages, MAX_PAGES)
        data = poppler("pdftotext", [
            "-f", "1", "-l", str(requested), "-layout", "-enc", "UTF-8", "-", "-"
        ])
        overflow = len(data) > MAX_TEXT
        if overflow:
            # Discard the whole interrupted page, including any cut-off name.
            data = data[:data.rfind(b"\f", 0, MAX_TEXT) + 1]
        retained = data.count(b"\f")
        if (overflow and retained >= requested) or (
            not overflow and (retained != requested or not data.endswith(b"\f"))
        ):
            boundary.respond("unreadable")
            return
        boundary.respond(
            problem="limit_reached" if retained < pages else None,
            page_count=retained, text=data.decode("utf-8", errors="strict"),
        )
    except (subprocess.SubprocessError, UnicodeError, ValueError):
        boundary.respond("unreadable")


if __name__ == "__main__":
    main()

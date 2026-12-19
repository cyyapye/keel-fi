"""Opt-in Astra discovery client. Usage from the Keel root:

python3 -I scripts/astra-discovery.py --synthetic 'D1 migration' 'AngelList holdings ingestion'

Each argument is a separate synthetic description sent to the signed-in Codex
CLI and consumes model quota. For offline discovery use scripts/agent-context.py.
"""

import argparse
import json
import runpy
import subprocess
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODEL = "gpt-6.3-astra"
ROUTE = "Classify only. Return one letter for local rendering. A ambiguous or overlapping scopes, H investment holdings UI, M D1 schema migration, P private holdings ingestion, N unrelated, X unsupported. No tools or prose."
PROCESS = [
    "codex",
    "--disable",
    "apps",
    "--disable",
    "plugins",
    "--disable",
    "shell_tool",
    "--disable",
    "unified_exec",
    "--disable",
    "shell_snapshot",
    "--disable",
    "sleep_tool",
    "app-server",
    "--stdio",
    "-c",
    'web_search="disabled"',
    "-c",
    'model_reasoning_effort="xhigh"',
    "-c",
    'sandbox_mode="read-only"',
]


def classify(server, task, on_usage=None):
    def send(value):
        server.stdin.write(json.dumps(value) + "\n")
        server.stdin.flush()

    def receive():
        msg = json.loads(server.stdout.readline())
        if ("method" in msg and "id" in msg) or "error" in msg:
            raise RuntimeError("Unexpected server request or error")
        return msg

    def request(method, params):
        send({"id": 1, "method": method, "params": params})
        while True:
            msg = receive()
            if msg.get("id") == 1:
                return msg["result"]

    if task is None:
        request(
            "initialize", {"clientInfo": {"name": "keel_discovery", "version": "1"}}
        )
        send({"method": "initialized"})
        return
    reply = request(
        "thread/start",
        {
            "model": MODEL,
            "ephemeral": True,
            "cwd": str(ROOT),
            "approvalPolicy": "never",
            "sandbox": "read-only",
            "config": {"model_reasoning_effort": "xhigh"},
        },
    )
    if (
        reply["model"] != MODEL
        or reply["sandbox"]["type"] != "readOnly"
        or reply["reasoningEffort"] != "xhigh"
        or not reply["thread"]["ephemeral"]
        or reply["thread"].get("turns")
    ):
        raise RuntimeError("A fresh read-only xhigh Astra thread was unavailable")
    tid = reply["thread"]["id"]
    send(
        {
            "id": 2,
            "method": "turn/start",
            "params": {
                "threadId": tid,
                "effort": "xhigh",
                "input": [{"type": "text", "text": ROUTE + "\n" + task}],
            },
        }
    )
    answer = None
    while True:
        msg = receive()
        payload = msg.get("params", {})
        if payload.get("threadId") != tid:
            continue
        if msg.get("method") == "thread/tokenUsage/updated" and on_usage:
            on_usage(tid, payload["tokenUsage"]["total"])
        if msg.get("method") == "item/completed":
            item = payload["item"]
            if item["type"] == "agentMessage":
                answer = item["text"].strip()
            elif item["type"] not in ("reasoning", "userMessage"):
                raise RuntimeError("Unexpected tool use")
        if msg.get("method") == "turn/completed":
            if payload["turn"]["status"] != "completed" or not answer:
                raise RuntimeError("No completed answer")
            return answer


def render(route, task, discover):
    if route == "N":
        print("Unrelated to Keel. No repository discovery or checks required.")
        return 0
    if route == "A":
        print(
            "Ambiguous or overlapping scopes. Clarify the intended change before choosing."
        )
        return discover(task, task=True) or 2
    if route not in ("H", "P", "M"):
        print(
            "Unsupported or uncertain. Consult AGENTS.md and inspect the task directly."
        )
        return 2
    return discover(
        {"H": "holdings", "P": "provider-ingestion", "M": "migration"}[route],
        description=task,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--synthetic",
        required=True,
        nargs="+",
        help="Only synthetic requests. Uses signed-in Codex quota.",
    )
    tasks = parser.parse_args().synthetic
    discover = runpy.run_path(str(ROOT / "scripts/agent-context.py"))["discover"]
    status = 0
    with subprocess.Popen(
        PROCESS,
        cwd=ROOT,
        text=True,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    ) as server:
        try:
            for i, task in enumerate([None, *tasks]):
                timer = threading.Timer(60, server.kill)
                timer.start()
                try:
                    answer = classify(server, task)
                finally:
                    timer.cancel()
                if task is not None:
                    print(f"\n[{i}]")
                    code = render(answer, task, discover)
                    if code == 1:
                        return 1
                    status = max(status, code)
        finally:
            server.stdin.close()
            try:
                server.wait(timeout=3)
            except subprocess.TimeoutExpired:
                server.kill()
    return status


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
        print(
            "Astra discovery failed ("
            + type(error).__name__
            + "). Use scripts/agent-context.py offline.",
            file=sys.stderr,
        )
        raise SystemExit(1) from None

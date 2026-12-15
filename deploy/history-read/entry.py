#!/usr/bin/python3 -I
"""Login shell for the single-purpose key. No command interpreter."""
import json
import os
import re
import socket
import signal
import sys


def main():
    if (sys.argv[1:] != ["-c", "read-history-v1"]
            or os.environ.get("SSH_ORIGINAL_COMMAND") != "read-history-v1"):
        return 2
    signal.alarm(7)
    raw = sys.stdin.buffer.read(16385)
    if len(raw) > 16384:
        return 2
    request = json.loads(raw)
    if (type(request) is not dict or (set(request) != {"viewerId", "slots"} and
            not (set(request) == {"viewerId", "slots", "format"} and request["format"] == "SCORECARD_V1"))
            or not re.fullmatch(r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}", request["viewerId"])
            or type(request["slots"]) is not list or not 1 <= len(request["slots"]) <= 50
            or any(type(slot) is not dict or set(slot) != {"start", "end", "venue", "key"}
                   for slot in request["slots"])):
        return 2
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(6)
        sock.connect("/run/ph-history-read.sock")
        sock.sendall(raw)
        sock.shutdown(socket.SHUT_WR)
        with sock.makefile("rb") as stream:
            result = stream.read(65537)
    if not result or len(result) > 65536:
        return 3
    sys.stdout.buffer.write(result)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(3)

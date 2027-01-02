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
    if type(request) is not dict or type(request.get("viewerId")) is not str or not re.fullmatch(
            r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}", request["viewerId"]):
        return 2
    if request.get("format") == "LEVEL_CHANGES_V1":
        if set(request) != {"viewerId", "format", "after"}:
            return 2
        pos = request["after"]
        if pos is not None and (type(pos) is not dict or set(pos) != {"at", "id", "binding"}
                or any(type(v) is not str for v in pos.values())
                or not re.fullmatch(r"[0-9a-f]{32}", pos["binding"])
                or not re.fullmatch(r"[0-9A-Za-z._:~-]{1,256}", pos["id"])
                or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z", pos["at"])):
            return 2
    elif ((set(request) != {"viewerId", "slots"} and
            not (set(request) == {"viewerId", "slots", "format"} and
                 request["format"] in ("SCORECARD_V1", "SCORECARD_V2")))
            or type(request["slots"]) is not list or not 1 <= len(request["slots"]) <= 50
            or any(type(slot) is not dict or set(slot) != (
                       {"start", "end", "venue", "key", "booking"} if request.get("format") == "SCORECARD_V2"
                       else {"start", "end", "venue", "key"})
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

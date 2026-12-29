#!/usr/bin/python3 -I
"""Login shell for the single-purpose key. No command interpreter."""
import json
import os
import re
import socket
import signal
import sys


def main():
    if (sys.argv[1:] != ["-c", "read-level-v1"]
            or os.environ.get("SSH_ORIGINAL_COMMAND") != "read-level-v1"):
        return 2
    signal.alarm(22)
    raw = sys.stdin.buffer.read(8193)
    if len(raw) > 8192:
        return 2
    ids = json.loads(raw)
    if (type(ids) is not list or not 1 <= len(ids) <= 100
            or any(type(i) is not str or not re.fullmatch(
                r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}", i) for i in ids)
            or len(set(i.lower() for i in ids)) != len(ids)):
        return 2
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(15)
        sock.connect("/run/ph-level-read.sock")
        sock.sendall(json.dumps(ids).encode())
        sock.shutdown(socket.SHUT_WR)
        with sock.makefile("rb") as stream:
            result = stream.read(131073)
    if not result or len(result) > 131072:
        return 3
    sys.stdout.buffer.write(result)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(3)

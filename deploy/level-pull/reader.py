#!/usr/bin/python3 -I
"""Acquire the live CUP connection in memory, then drop privileges before reading input."""
import os
from pathlib import Path
import pwd
import subprocess
import sys


def start():
    account = pwd.getpwnam("ph-level-reader")
    if account.pw_uid == 0 or account.pw_gid == 0 or account.pw_shell != "/usr/sbin/nologin":
        return 1
    pid = int(subprocess.check_output(
        ["/usr/bin/systemctl", "show", "phab-api-cup206", "-p", "MainPID", "--value"],
        stdin=subprocess.DEVNULL, timeout=3))
    proc = Path("/proc") / str(pid)
    if pid <= 1 or (proc / "cwd").resolve() != Path.cwd():
        return 1
    settings = dict(item.split(b"=", 1) for item in
                    (proc / "environ").read_bytes().split(b"\x00") if b"=" in item)
    if (settings.get(b"PADLHUB_PLAYER_LEVEL_PROJECTION_ENABLED", b"false") != b"false"
            or settings.get(b"PLAYER_RATINGS_MONGODB_DB",
                            settings.get(b"GAMES_MONGODB_DB", b"games")) != b"games"):
        return 1
    uri = settings.get(b"PLAYER_RATINGS_MONGODB_URI", settings.get(b"MONGODB_URI"))
    if not uri:
        return 1
    os.setgroups([])
    os.setresgid(account.pw_gid, account.pw_gid, account.pw_gid)
    os.setresuid(account.pw_uid, account.pw_uid, account.pw_uid)
    node = "/usr/local/bin/node"
    code = Path("/opt/ph-level/read.js").read_text()
    os.execve(node, [node, "--input-type=commonjs", "-e", code],
              {b"LEVEL_DB": uri, b"NODE_ENV": b"production"})


if __name__ == "__main__":
    try:
        sys.exit(start())
    except Exception:
        sys.exit(1)

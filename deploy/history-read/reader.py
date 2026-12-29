"""Load only the local database setting and permanently drop privileges before parsing stdin."""
import os
from pathlib import Path
import pwd
import sys


def main():
    user = pwd.getpwnam("ph-history-reader")
    if not user.pw_uid or not user.pw_gid or user.pw_shell != "/usr/sbin/nologin":
        return 1
    settings = dict(line.split(b"=", 1) for line in
                    Path("/etc/padlhub/partner-game-membership/service.env").read_bytes().splitlines()
                    if line.startswith(b"LK_PARTNER_GAME_API_MONGO_") and b"=" in line)
    if settings.get(b"LK_PARTNER_GAME_API_MONGO_DB") != b"games":
        return 1
    uri = settings[b"LK_PARTNER_GAME_API_MONGO_URI"]
    os.setgroups([])
    os.setresgid(user.pw_gid, user.pw_gid, user.pw_gid)
    os.setresuid(user.pw_uid, user.pw_uid, user.pw_uid)
    node = "/usr/local/bin/node"
    code = Path("/opt/ph-history/read.js").read_text()
    os.execve(node, [node, "--input-type=module", "-e", code],
              {b"HISTORY_DB": uri, b"NODE_ENV": b"production"})


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(1)

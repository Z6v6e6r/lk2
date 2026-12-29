"""Timeweb. Only the API socket user can request a bounded private lookup."""
import os
import signal
import socket
import struct
import subprocess
import sys


def main():
    signal.alarm(7)
    with socket.fromfd(0, socket.AF_UNIX, socket.SOCK_STREAM) as peer:
        _, uid, _ = struct.unpack("3i", peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    if uid != 1001:
        return 2
    raw = sys.stdin.buffer.read(16385)
    if not 0 < len(raw) <= 16384:
        return 2
    command = ["/usr/bin/ssh", "-F", "/dev/null", "-T", "-a", "-x",
               "-oBatchMode=yes", "-oIdentitiesOnly=yes", "-oStrictHostKeyChecking=yes",
               "-oUpdateHostKeys=no", "-oHostKeyAlgorithms=ssh-ed25519", "-oConnectTimeout=3",
               "-oUserKnownHostsFile=/etc/ph-history/known_hosts", "-oGlobalKnownHostsFile=/dev/null",
               "-i", "/etc/ph-history/reader", "ph-history@147.45.103.3", "read-history-v1"]
    result = subprocess.run(command, input=raw, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, env={}, check=True, timeout=6)
    if not 0 < len(result.stdout) <= 65536:
        return 3
    sys.stdout.buffer.write(result.stdout)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(3)

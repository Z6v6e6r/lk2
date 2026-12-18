#!/usr/bin/python3 -I
"""Run on the LK2 host. Keep all identifiers in pipes, log only counters."""
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import time

ROOT = Path("/opt/ph-level")
CONF = Path("/etc/ph-level")
DOCKER = "/usr/bin/docker"
SSH = ["/usr/bin/ssh", "-4", "-F", "/dev/null", "-T",
       "-i", str(CONF / "reader"), "-oIdentitiesOnly=yes", "-oIdentityAgent=none",
       "-oStrictHostKeyChecking=yes", "-oGlobalKnownHostsFile=/dev/null",
       "-oUserKnownHostsFile=" + str(CONF / "known_hosts"),
       "-oUpdateHostKeys=no", "-oHostKeyAlgorithms=ssh-ed25519",
       "-oClearAllForwardings=yes", "-oBatchMode=yes", "-oConnectTimeout=6",
       "-oLogLevel=ERROR"]


def require(value):
    if not value:
        raise RuntimeError("guard")


def invoke(args, data, timeout):
    result = subprocess.run(args, input=json.dumps(data).encode(), timeout=timeout,
                            env={"PATH": "/usr/bin:/bin", "HOME": "/nonexistent"},
                            capture_output=True, check=True)
    return json.loads(result.stdout)


def target():
    for name in ("standard/active", ".lease.json"):
        require(not os.path.lexists(Path("/opt/phub/timeweb-beta") / name))
    api = invoke([DOCKER, "inspect", "phub-api"], None, 5)[0]
    require(api["State"]["Health"]["Status"] == "healthy" and
            api["Image"] == (CONF / "api-image").read_text().strip() and
            api["HostConfig"]["NetworkMode"] == "phub-timeweb-beta")
    return api["Id"]


def sync(mode):
    require(mode in ("dry", "apply"))
    stats = dict(confirmed=0, missing=0, invalid=0, unchanged=0, refused=0, planned=0, applied=0)
    stage = "target"
    try:
        end = time.monotonic() + 225
        api_id = target()
        code = (ROOT / "plan.js").read_text() + "\n" + (ROOT / "receive.js").read_text()
        worker = [DOCKER, "exec", "-i", api_id, "node", "--input-type=module", "-e", code]
        stage = "confirmed"
        rows = invoke(worker, {"mode": "list"}, 15)
        stats["confirmed"] = len(rows)
        require(len(set(row["client"].lower() for row in rows)) == len(rows))
        for i in range(0, len(rows), 100):
            require(time.monotonic() < end - 18 and target() == api_id)
            batch = rows[i:i + 100]
            stage = "source"
            data = invoke(SSH + [(CONF / "peer").read_text().strip(), "read-level-v1"],
                          [item["client"] for item in batch], 22)
            require(type(data) is list and len(data) == len(batch))
            pending = []
            for item, event in zip(batch, data):
                if event is None:
                    stats["missing"] += 1
                elif event is False:
                    stats["invalid"] += 1
                else:
                    require(event["player"]["externalClientId"] == item["client"])
                    pending.append(dict(id=item["id"], before=item["before"], event=event))
            if pending:
                stage = "projection"
                require(target() == api_id)
                budget = min(45, end - time.monotonic())
                require(budget > 5)
                deadline = int((time.time() + budget) * 1000)
                result = invoke(worker, {"mode": mode, "items": pending, "deadline": deadline}, budget + 8)
                require(sum(result.values()) == len(pending))
                for name in ("applied", "planned", "unchanged", "refused"):
                    stats[name] += result[name]
        stage = "complete"
        require(not stats["refused"] and not stats["invalid"])
        return 0
    except Exception:
        print("level sync stopped at " + stage, file=sys.stderr)
        return 1
    finally:
        print(mode, json.dumps(stats, sort_keys=True))


if __name__ == "__main__":
    with open(__file__, "rb") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        sys.exit(sync(sys.argv[1]))

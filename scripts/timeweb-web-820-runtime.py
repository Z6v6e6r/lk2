"""Offline materialization and pre-exec verification for the two retained Web profiles."""
import base64
import hashlib
import io
import json
import os
import platform
from pathlib import Path
import re
import stat
import subprocess
import sys
import tarfile

ROOT = Path("/opt/phub/timeweb-beta")
SOURCE = ROOT / "standard/source"
MODULES = SOURCE / "node_modules"
NODE = MODULES / ".web-820-node"
ENROLLMENT = ROOT / "operator/web-820-after-828-runtime.json"
INCOMING = ROOT / "standard/web-820-after-828-incoming"
DIST = "node-v22.24.0-linux-x64"
ARCHIVE_HASH = "d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2"
NODE_HASH = "72e21d4997cdf1d1b4046a02d2d8556a5efae6d1d734d077674bc6b1e83a117e"
MODULE_HASH = "bb64f28d33a0272c8a5df1c547190a3523767231cae13b86b208a944d85a6c5f"
PACKAGES = ("typescript", "postcss", "yaml", "picocolors", "source-map-js", "nanoid")


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def regular(path, privileged):
    s = path.lstat()
    require(stat.S_ISREG(s.st_mode) and s.st_nlink == 1, "regular file")
    if privileged:
        require(s.st_uid == s.st_gid == 0 and not s.st_mode & 0o7022, "file custody")


def directory(path, privileged):
    s = path.lstat()
    require(stat.S_ISDIR(s.st_mode), "real directory")
    if privileged:
        require(s.st_uid == s.st_gid == 0 and not s.st_mode & 0o7022, "directory custody")


def inventory(root, privileged=False):
    rows = []
    def visit(folder):
        directory(folder, privileged)
        if privileged:
            require(stat.S_IMODE(folder.lstat().st_mode) == 0o700, "directory mode")
        for path in sorted(folder.iterdir()):
            if stat.S_ISDIR(path.lstat().st_mode):
                visit(path)
            else:
                regular(path, privileged)
                mode = 0o700 if path == root / NODE.name else 0o600
                if privileged:
                    require(stat.S_IMODE(path.lstat().st_mode) == mode, "payload mode")
                if path == root / NODE.name:
                    require(digest(path.read_bytes()) == NODE_HASH, "Node executable")
                else:
                    rows.append([path.relative_to(root).as_posix(), digest(path.read_bytes())])
    visit(root)
    return digest(json.dumps(rows, separators=(",", ":")).encode())


def unpack_package(data, dest):
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        for member in archive:
            parts = member.name.split("/")
            require(member.isfile() and parts[0] == "package" and len(parts) > 1
                    and all(p not in ("", ".", "..") and "\\" not in p for p in parts),
                    "unsafe package entry")
            path = dest.joinpath(*parts[1:])
            path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with path.open("xb") as target:
                target.write(archive.extractfile(member).read())


def assemble(inputs, out):
    # Workstation only. Never invoke npm, run hooks or extract arbitrary tar paths.
    require(os.geteuid() != 0, "use an unprivileged builder")
    os.umask(0o077)
    packages = json.loads((Path(__file__).resolve().parents[1] / "package-lock.json").read_bytes())["packages"]
    data = (inputs / (DIST + ".tar.xz")).read_bytes()
    require(digest(data) == ARCHIVE_HASH, "Node archive")
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:xz") as archive:
        node = archive.extractfile(DIST + "/bin/node").read()
    require(digest(node) == NODE_HASH, "Node executable")
    out.mkdir(mode=0o700)
    binary = out / NODE.name
    with binary.open("xb") as target:
        target.write(node)
    binary.chmod(0o700)
    modules = out
    for name in PACKAGES:
        pkg = packages["node_modules/" + name]
        filename = name + "-" + pkg["version"] + ".tgz"
        require(pkg["resolved"] == f"https://registry.npmjs.org/{name}/-/{filename}", "registry")
        data = (inputs / filename).read_bytes()
        require("sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode() == pkg["integrity"],
                "package integrity")
        unpack_package(data, modules / name)
    require(inventory(modules) == MODULE_HASH, "module tree")


def enrollment(raw, profile="820"):
    record = json.loads(raw)
    require(profile in ("820", "770", "831", "821") and isinstance(record, dict) and set(record) == {
        "schema", "controllerSha", "controllerTree", "nodeSha256", "modulesSha256"
    } and record["schema"] == ("PHUB_STATION_API_821_RUNTIME_V1" if profile == "821" else f"PHUB_WEB_{profile}_RUNTIME_V1")
        and record["nodeSha256"] == NODE_HASH and record["modulesSha256"] == MODULE_HASH
        and all(re.fullmatch("[0-9a-f]{40}", record[k]) for k in ("controllerSha", "controllerTree")),
        "runtime receipt")
    require(raw == (json.dumps(record, sort_keys=True, separators=(",", ":")) + "\n").encode(),
            "canonical runtime receipt")
    return record


def verify_tree(root, listing, privileged=True):
    # Recompute blob IDs even if a stale Git index would have hidden changes.
    checked = set()
    for entry in listing.rstrip(b"\0").split(b"\0"):
        meta, name = entry.split(b"\t", 1)
        mode, kind, expected = meta.split()
        require(kind == b"blob" and mode in (b"100644", b"100755"), "unexpected tree mode")
        parts = os.fsdecode(name).split("/")
        require(all(p not in ("", ".", "..") for p in parts), "source path")
        parent = root
        for part in parts[:-1]:
            parent = parent / part
            if parent not in checked:
                directory(parent, privileged)
                checked.add(parent)
        path = parent / parts[-1]
        regular(path, privileged)
        data = path.read_bytes()
        header = b"blob %d\0" % len(data)
        require(hashlib.sha1(header + data).hexdigest().encode() == expected, "source blob")


def verify_checkout(record, env):
    for path in (SOURCE, *SOURCE.parents, SOURCE / ".git", ENROLLMENT.parent):
        directory(path, True)
    for path in (SOURCE / ".git").rglob("*"):
        if stat.S_ISDIR(path.lstat().st_mode):
            directory(path, True)
        else:
            regular(path, True)
    for name in ("objects/info/alternates", "objects/info/http-alternates", "info/grafts",
                 "refs/replace", "shallow", "commondir"):
        require(not os.path.lexists(SOURCE / ".git" / name), "unsupported git metadata")
    sha = record["controllerSha"].encode()
    require((SOURCE / ".git/HEAD").read_bytes() == sha + b"\n", "detached checkout")

    def git(*args):
        return subprocess.check_output(["/usr/bin/git", "-c", "core.fsmonitor=false",
            "-c", "core.hooksPath=/dev/null", "-c", "protocol.allow=never", *args],
            cwd=SOURCE, env=env, timeout=60)

    require(git("rev-parse", "HEAD^{tree}").strip() == record["controllerTree"].encode()
            and not git("status", "--porcelain", "--untracked-files=all"), "checkout")
    verify_tree(SOURCE, git("ls-tree", "-r", "-z", "HEAD"))
    for path in (SOURCE / "scripts/node_modules", SOURCE / "scripts/package.json"):
        require(not os.path.lexists(path), "module shadow")


def verify_payload(path):
    regular(path / NODE.name, True)
    require(inventory(path, True) == MODULE_HASH, "module tree")


def sync(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def install():
    require(not any(os.path.lexists(p) for p in (ROOT / "standard/active", ROOT / ".lease.json")),
            "active transaction")
    if os.path.lexists(MODULES):
        require(not os.path.lexists(INCOMING), "ambiguous incoming tree")
        verify_payload(MODULES)
        sync(SOURCE)
        sync(INCOMING.parent)
        return
    verify_payload(INCOMING)
    for folder, _, files in os.walk(INCOMING, topdown=False):
        for name in files:
            sync(Path(folder) / name)
        sync(Path(folder))
    sync(INCOMING.parent)
    # Root-owned non-writable parents, exclusive host lock. No copy fallback across devices.
    require(not os.path.lexists(MODULES), "destination exists")
    os.rename(INCOMING, MODULES)
    sync(SOURCE)
    sync(INCOMING.parent)
    verify_payload(MODULES)


def launch(mode):
    global ENROLLMENT, INCOMING
    profile, operation = "820", "web-820-after-828"
    if mode.startswith(("770-", "831-", "821-")):
        profile, mode = mode[:3], mode[4:]
        operation = {"831": "web-831-over-770", "770": "web-770-over-820",
                     "821": "station-api-821-after-832"}[profile]
        ENROLLMENT = ROOT / f"operator/{operation}-runtime.json"
        INCOMING = ROOT / f"standard/{operation}-incoming"
    require(mode in ("install", "deploy", "recover", "reconcile"), "invocation")
    require(os.geteuid() == 0 and sys.flags.isolated and sys.flags.no_site and
            sys.dont_write_bytecode and Path(__file__) == SOURCE / "scripts/timeweb-web-820-runtime.py"
            and sys.executable == "/usr/bin/python3" and platform.system() == "Linux"
            and platform.machine() == "x86_64" and platform.node() == "msk-1-vm-319v", "launcher")
    for executable in (Path(sys.executable), Path("/usr/bin/git")):
        require(executable.lstat().st_uid == executable.lstat().st_gid == 0, "system tool")
        resolved = executable.resolve(strict=True)
        regular(resolved, True)
        for path in (*executable.parents, *resolved.parents):
            directory(path, True)
    env = {"PATH": "/usr/bin:/bin", "HOME": "/root", "LANG": "C", "GIT_CONFIG_NOSYSTEM": "1",
           "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_NO_REPLACE_OBJECTS": "1", "GIT_NO_LAZY_FETCH": "1",
           "GIT_OPTIONAL_LOCKS": "0"}
    lock = Path("/run/lock/phub-level-p0-backup.lock")
    regular(lock, True)
    require(stat.S_IMODE(lock.lstat().st_mode) == 0o600 and os.path.samestat(lock.lstat(), os.fstat(9))
            and re.search(r"lock:.*FLOCK\s+ADVISORY\s+WRITE", Path("/proc/self/fdinfo/9").read_text()),
            "host lock")
    for path in ENROLLMENT.parents:
        directory(path, True)
    regular(ENROLLMENT, True)
    require(stat.S_IMODE(ENROLLMENT.lstat().st_mode) == 0o600, "receipt mode")
    verify_checkout(enrollment(ENROLLMENT.read_bytes(), profile), env)
    if mode == "install":
        install()
        return
    verify_payload(MODULES)
    os.set_inheritable(9, True)
    option = "--critical-station-api" if profile == "821" else "--critical-web"
    option += ("" if mode == "deploy" else "-" + mode)
    os.chdir(SOURCE)
    os.execve(NODE, [str(NODE), "--no-global-search-paths",
        str(SOURCE / "scripts/run-timeweb-standard-delivery.js"), option,
        str(ROOT / "operator" / f"{operation}.json")], env)


if __name__ == "__main__":
    require(len(sys.argv) >= 2, "mode")
    if sys.argv[1] == "assemble":
        require(len(sys.argv) == 4, "assemble INPUTS OUTPUT")
        assemble(Path(sys.argv[2]), Path(sys.argv[3]))
    else:
        require(len(sys.argv) == 2, "install|deploy|recover|reconcile")
        launch(sys.argv[1])

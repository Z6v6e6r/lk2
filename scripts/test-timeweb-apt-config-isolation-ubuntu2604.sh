#!/bin/sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
image='ubuntu:26.04@sha256:2260313b31c8c011cd2eebe728008efac1b3982be73eb71348ea2648d2c0e09b'

# The minimal Ubuntu image may not have a CA bundle before its first update.
ca_bundle=/etc/ssl/certs/ca-certificates.crt
if [ ! -r "$ca_bundle" ]; then
  ca_bundle=/etc/ssl/cert.pem
fi
test -s "$ca_bundle"

docker run --rm --platform linux/amd64 \
  --volume "$repository_root:/workspace:ro" \
  --mount "type=bind,source=$ca_bundle,target=/run/phub-ci-ca.crt,readonly" \
  "$image" /bin/bash -ceu '
export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=l
# Install fixture dependencies through a redundant HTTPS transport. Keep the
# stock source list intact for the controller tests below.
stock_sources=/etc/apt/sources.list.d/ubuntu.sources
ci_sources=/tmp/phub-ci-ubuntu.sources
ci_mirrors=/tmp/phub-ci-ubuntu.mirrors
grep -q "^URIs: http://archive\.ubuntu\.com/ubuntu" "$stock_sources"
grep -q "^URIs: http://security\.ubuntu\.com/ubuntu" "$stock_sources"
printf "%s\t%s\n" \
  https://azure.archive.ubuntu.com/ubuntu/ priority:1 \
  https://mirrors.edge.kernel.org/ubuntu/ priority:2 \
  https://mirrors.mit.edu/ubuntu/ priority:3 > "$ci_mirrors"
sed -e "s|^URIs: http://archive\.ubuntu\.com/ubuntu.*$|URIs: mirror+file:$ci_mirrors|" \
    -e "s|^URIs: http://security\.ubuntu\.com/ubuntu.*$|URIs: mirror+file:$ci_mirrors|" \
    "$stock_sources" > "$ci_sources"
ci_transport=(
  -o "Dir::Etc::sourcelist=$ci_sources"
  -o "Dir::Etc::sourceparts=-"
  -o "Acquire::https::CAInfo=/run/phub-ci-ca.crt"
  -o "Acquire::https::Timeout=8"
  -o "Acquire::Retries=1"
  -o "APT::Update::Error-Mode=any"
)
apt-get "${ci_transport[@]}" update
# Match the already-installed system dependency baseline from the observed host
# without installing any package from the frozen Node bootstrap closure.
apt-get "${ci_transport[@]}" install --yes --no-install-recommends \
  gpg \
  libicu78 \
  libuv1t64 \
  packagekit \
  needrestart \
  update-notifier-common \
  python3

for hook in \
  /etc/apt/apt.conf.d/20packagekit \
  /etc/apt/apt.conf.d/99needrestart \
  /etc/apt/apt.conf.d/99update-notifier
do
  test -f "$hook"
  dpkg-query -S "$hook"
done

baseline_config=$(apt-config dump)
printf "%s\n" "$baseline_config" | grep -Eq "^(DPkg|APT)(::[^:[:space:]]+)*::(Pre-Invoke|Post-Invoke|Post-Invoke-Success)(::|[[:space:]]|$)"

install -d -o root -g root -m 0755 /opt/phub/test/source/scripts /opt/phub/test/source/deploy/timeweb
install -o root -g root -m 0755 /workspace/scripts/control-timeweb-operator-node-bootstrap.py /opt/phub/test/source/scripts/
install -o root -g root -m 0644 /workspace/deploy/timeweb/operator-node-bootstrap.apt.conf /opt/phub/test/source/deploy/timeweb/
install -o root -g root -m 0644 /workspace/deploy/timeweb/operator-node-bootstrap.v1.json /opt/phub/test/source/deploy/timeweb/

cat >/etc/apt/apt.conf.d/99phub-isolation-sentinel <<"EOF"
DPkg::Post-Invoke { "/usr/bin/touch /tmp/phub-apt-hook-executed"; };
APT::Post-Invoke { "/usr/bin/touch /tmp/phub-apt-hook-executed"; };
EOF
rm -f /tmp/phub-apt-hook-executed

install -d -o root -g root -m 0700 /tmp/phub-lists /tmp/phub-lists/partial
install -d -o root -g root -m 0700 /tmp/phub-archives /tmp/phub-archives/partial
default_lists_before=$(find /var/lib/apt/lists -type f -exec sha256sum {} + | sort | sha256sum)

# Retain the canonical index filenames and package origins expected by the
# real plan. Only this disposable container uses the HTTPS mirror proxy.
proxy_port_file=$(mktemp)
/usr/bin/python3 -I -S -B /workspace/scripts/test-timeweb-ubuntu-apt-mirror-proxy.py \
  "$proxy_port_file" "$ci_mirrors" /run/phub-ci-ca.crt &
proxy_pid=$!
trap "kill $proxy_pid 2>/dev/null || true" EXIT
for _ in {1..50}; do
  if [ -s "$proxy_port_file" ]; then break; fi
  kill -0 "$proxy_pid"
  sleep 0.1
done
test -s "$proxy_port_file"
proxy_url="http://127.0.0.1:$(cat "$proxy_port_file")"

/usr/bin/python3 -I -S -B - /opt/phub/test/source/scripts/control-timeweb-operator-node-bootstrap.py \
  /opt/phub/test/source/deploy/timeweb/operator-node-bootstrap.v1.json "$proxy_url" <<"PY"
import importlib.util
import pathlib
import sys

spec = importlib.util.spec_from_file_location("controller", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
contract = module.validate_contract(module.read_json(pathlib.Path(sys.argv[2]), "contract"))

baseline = module.run([contract["apt"]["configBinary"], "dump"])
try:
    module.validate_no_apt_lifecycle_hooks(baseline)
except module.Stop as error:
    if str(error) != "apt_lifecycle_hook":
        raise
else:
    raise AssertionError("stock Ubuntu lifecycle hooks did not fail closed")

options = module.apt_options(
    contract,
    pathlib.Path("/tmp/phub-archives"),
    pathlib.Path("/tmp/phub-lists"),
)
isolated = module.run_apt(contract, [contract["apt"]["configBinary"], *options, "dump"])
module.validate_no_apt_lifecycle_hooks(isolated)
if "Dir::Etc::parts \"-\";" not in isolated or "Dir::Etc::main \"/dev/null\";" not in isolated:
    raise AssertionError("early APT configuration isolation is not effective")

options.extend(["-o", f"Acquire::http::Proxy={sys.argv[3]}", "-o", "APT::Update::Error-Mode=any"])
module.run_apt(contract, [contract["apt"]["binary"], *options, "--yes", "update"])
if pathlib.Path("/tmp/phub-apt-hook-executed").exists():
    raise AssertionError("APT update executed a host lifecycle hook")
module.run_apt(contract, [contract["apt"]["binary"], *options, "--simulate", "install", "hello"])
if pathlib.Path("/tmp/phub-apt-hook-executed").exists():
    raise AssertionError("APT simulation executed a host lifecycle hook")
module.run_apt(
    contract,
    [contract["apt"]["binary"], *options, "--yes", "--download-only", "install", "hello"],
)
if pathlib.Path("/tmp/phub-apt-hook-executed").exists():
    raise AssertionError("APT download executed a host lifecycle hook")
PY

/usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin HOME=/root LC_ALL=C \
  /usr/bin/python3 -I -S -B \
  /workspace/scripts/test-timeweb-operator-node-bootstrap-apt-lists.py \
  /opt/phub/test/source/scripts/control-timeweb-operator-node-bootstrap.py \
  /opt/phub/test/source/deploy/timeweb/operator-node-bootstrap.v1.json \
  /tmp/phub-lists \
  /tmp/phub-archives/partial "$proxy_url"

test -n "$(find /tmp/phub-lists -type f -print -quit)"
test -n "$(find /tmp/phub-archives -maxdepth 1 -type f -name "hello_*.deb" -print -quit)"
test -z "$(find /var/cache/apt/archives -maxdepth 1 -type f -name "hello_*.deb" -print -quit)"
default_lists_after=$(find /var/lib/apt/lists -type f -exec sha256sum {} + | sort | sha256sum)
test "$default_lists_before" = "$default_lists_after"
test ! -e /tmp/phub-apt-hook-executed
printf "%s\n" "TIMEWEB_NODE_BOOTSTRAP_APT_ISOLATION status=PASS os=ubuntu-26.04 lifecycle=stock update=isolated simulation=isolated download=isolated"
'

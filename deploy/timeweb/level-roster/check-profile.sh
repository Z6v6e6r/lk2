#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$root"
profile=deploy/timeweb/level-roster
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
chmod 700 "$work"
umask 077
export TIMEWEB_RUNTIME_ENV_ROOT="$work"
export PHUB_RELEASE_ID=synthetic-level-profile
export WEB_IMAGE_DIGEST=sha256:0000000000000000000000000000000000000000000000000000000000000000
export API_IMAGE_DIGEST="$WEB_IMAGE_DIGEST" REALTIME_IMAGE_DIGEST="$WEB_IMAGE_DIGEST"
export WORKER_IMAGE_DIGEST="$WEB_IMAGE_DIGEST" MIGRATOR_IMAGE_DIGEST="$WEB_IMAGE_DIGEST"
printf 'GAMES_COMMANDS_ENABLED=false\n' >"$work/api.env"
touch "$work/realtime.env" "$work/worker.env" "$work/migrator.env"
compose=(docker compose --env-file "$profile/profile.example.env" --profile background -f deploy/timeweb/compose.beta.yaml)
"${compose[@]}" config --format json >"$work/base.json"
"${compose[@]}" -f "$profile/compose.overlay.yaml" config --format json >"$work/overlay.json"
node scripts/verify-timeweb-level-roster-profile.mjs "$work/base.json" "$work/overlay.json"
LEVEL_ROSTER_TRANSPORT_ENABLED=true LEVEL_ROSTER_CONTINUATION_ENABLED=true \
  "${compose[@]}" -f "$profile/compose.overlay.yaml" config --format json >"$work/overlay.json"
node scripts/verify-timeweb-level-roster-profile.mjs "$work/base.json" "$work/overlay.json"

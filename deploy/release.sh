#!/usr/bin/env bash
# Existing host, with Bun, systemd unit and environment configured as in README.
set -euo pipefail
host=${1:?Usage: bash deploy/release.sh user@server}
release=/opt/atomsdev/releases/$(date -u +%Y%m%d%H%M%S)
npm run bundle
ssh "$host" "mkdir -p /opt/atomsdev/releases && mkdir '$release'"
scp -rq dist .local/server.mjs "$host:$release/"
ssh "$host" bash -s -- "$release" <<'REMOTE'
set -eu
cd /opt/atomsdev
old=$(readlink current || true)
link() {
  ln -sfn "$1" staging
  mv -Tf staging current
}
link "$1"
if systemctl restart atomsdev && curl --silent --fail --retry 5 --retry-connrefused --retry-delay 1 http://127.0.0.1:17843/api/config; then
  printf '\nDeployed %s\n' "$1"
else
  if [ -n "$old" ]; then
    link "$old"
    systemctl restart atomsdev
  fi
  exit 1
fi
REMOTE

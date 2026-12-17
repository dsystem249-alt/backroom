#!/bin/bash
# Puts in a new version. Copies the data first, and goes back by itself if the new version doesn't start.
set -euo pipefail; . "$(dirname "$0")/lib.sh"
docker info >/dev/null 2>&1 || die "Run it with: sudo ./update.sh"
[ -d ../.git ] && git -C .. remote get-url origin >/dev/null 2>&1 && { say "Getting the new version"; sudo -u "${SUDO_USER:-$(id -un)}" git -C .. pull --ff-only; }
say "Building it while the old one keeps running"
for s in backroom browser; do docker tag "backroom-$s:latest" "backroom-$s:previous" 2>/dev/null || true; done
docker compose build --pull
say "Copying the data, then switching over"
docker compose stop; COPY="backups/before-update-$(date +%Y-%m-%d_%H-%M-%S).tar.gz"; tar czf "$COPY" data; docker compose up -d
if wait_up; then ls -1t backups/before-update-*.tar.gz | tail -n +6 | xargs -r rm --; say "Updated"; else
  say "The new version didn't start, so the old one is going back in"; docker compose logs --tail 40 backroom || true; docker compose stop
  mv data "data-failed-$(date +%s)"; tar xzf "$COPY"; for s in backroom browser; do docker tag "backroom-$s:previous" "backroom-$s:latest"; done; docker compose up -d --no-build; wait_up && die "The old version is running again. Nothing was lost." || die "Neither version started. Your data is safe in $COPY"
fi

#!/bin/bash
# Try the whole thing on a Mac or PC that has Docker Desktop. Nothing is exposed to your network.
set -euo pipefail; . "$(dirname "$0")/lib.sh"
docker info >/dev/null 2>&1 || die "Start Docker Desktop first, then run this again."
prepare; set_env TZ "$(readlink /etc/localtime | sed 's#.*/zoneinfo/##')"
set_env BACKROOM_SCREEN_URL "http://127.0.0.1:6080/vnc.html?autoconnect=1&resize=scale#password=$(get_env SCREEN_PASSWORD)"
say "Building. The first time takes a few minutes."; docker compose up -d --build
wait_up || die "It didn't start. See what happened with: docker compose logs"
say "Ready"; echo "Backroom:            http://localhost:4780"; echo "The server's browser: $(get_env BACKROOM_SCREEN_URL)"; echo; echo "Stop it with: docker compose down"

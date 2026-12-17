#!/bin/bash
# Sets up a home server on Ubuntu or Debian: Docker, Tailscale, Backroom and its browser. Safe to run again.
set -euo pipefail; . "$(dirname "$0")/lib.sh"
[ "$(uname -s)" = Linux ] || die "This is for a Linux server. On a Mac, use ./try.sh"
[ "$(id -u)" = 0 ] || die "Run it with: sudo ./install.sh"
command -v apt-get >/dev/null || die "This script supports Ubuntu and Debian."
ask() { local a; read -r -p "$1 [Y/n] " a; [[ ! "$a" =~ ^[Nn] ]]; }
apt-get update -qq; apt-get install -y -qq curl jq >/dev/null

if ! command -v docker >/dev/null; then say "Installing Docker, which runs each part in its own box"; curl -fsSL https://get.docker.com -o /tmp/get-docker.sh; sh /tmp/get-docker.sh >/dev/null; fi
systemctl enable --now docker >/dev/null 2>&1 || true   # start by itself after a power cut

if ! command -v tailscale >/dev/null; then say "Installing Tailscale, the private connection to your phones"; curl -fsSL https://tailscale.com/install.sh -o /tmp/get-tailscale.sh; sh /tmp/get-tailscale.sh >/dev/null; fi
tailscale status >/dev/null 2>&1 || { say "Sign this server in to Tailscale with the link below"; tailscale up --hostname=backroom; }
NAME=$(tailscale status --json | jq -r '.Self.DNSName' | sed 's/\.$//'); [ -n "$NAME" ] && [ "$NAME" != null ] || die "Tailscale has no name for this server yet. In its admin page, turn on MagicDNS, then run this again."

prepare; set_env TZ "$(cat /etc/timezone 2>/dev/null || timedatectl show -p Timezone --value)"
set_env BACKROOM_SCREEN_URL "https://$NAME:8443/vnc.html?autoconnect=1&resize=scale#password=$(get_env SCREEN_PASSWORD)"
if [ -z "$(get_env BACKUP_DIR)" ]; then read -r -p "Folder on another drive for backups (leave blank to use this one): " B; if [ -n "$B" ]; then mkdir -p "$B"; chown 1000:1000 "$B"; set_env BACKUP_DIR "$B"; else set_env BACKUP_DIR ./backups; fi; fi

say "Building Backroom. The first time takes a few minutes."; docker compose up -d --build
wait_up || die "Backroom didn't start. See what happened with: docker compose logs"

say "Opening the private addresses"
# "serve" reaches only devices signed in to your Tailscale. It is not "funnel", which would be public.
tailscale serve --bg --https=443 http://127.0.0.1:4780 >/dev/null || die "Turn on HTTPS certificates in Tailscale's admin page under DNS, then run this again."
tailscale serve --bg --https=8443 http://127.0.0.1:6080 >/dev/null

if compgen -G "/proc/acpi/button/lid/*" >/dev/null && ask "This looks like a laptop. Keep it running with the lid closed?"; then mkdir -p /etc/systemd/logind.conf.d; printf '[Login]\nHandleLidSwitch=ignore\nHandleLidSwitchExternalPower=ignore\n' > /etc/systemd/logind.conf.d/backroom.conf; echo "Takes effect after the next restart."; fi
if ask "Stop this computer from going to sleep?"; then systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target >/dev/null 2>&1; fi
if ask "Install Linux security updates by itself?"; then apt-get install -y -qq unattended-upgrades >/dev/null; printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /etc/apt/apt.conf.d/20auto-upgrades; fi

say "Done"; echo "Open this on any phone or computer signed in to your Tailscale:"; echo; echo "   https://$NAME"; echo; echo "Create your own login first. You'll be the admin. Then follow docs/SERVER.md."

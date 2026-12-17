# Shared by the scripts in this folder.
cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { printf '\n%s\n' "$*" >&2; exit 1; }
set_env() { touch .env; chmod 600 .env; grep -v "^$1=" .env > .env.tmp || true; printf '%s=%s\n' "$1" "$2" >> .env.tmp; mv .env.tmp .env; chmod 600 .env; }
get_env() { [ -f .env ] && sed -n "s/^$1=//p" .env | tail -1; return 0; }
prepare() {
  mkdir -p data backups; [ "$(id -u)" = 0 ] && chown 1000:1000 data backups
  [ -n "$(get_env SCREEN_PASSWORD)" ] || set_env SCREEN_PASSWORD "$(LC_ALL=C tr -dc 'a-hj-km-np-z2-9' < /dev/urandom | head -c 8)"   # VNC allows 8 characters
}
wait_up() { for _ in $(seq 90); do curl -fsS -m 3 http://127.0.0.1:4780/api/status >/dev/null 2>&1 && return 0; sleep 2; done; return 1; }

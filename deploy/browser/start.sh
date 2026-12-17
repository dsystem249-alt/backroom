#!/bin/bash
# Starts the in-memory screen, the page that shows it, and Chromium. If Chromium closes, it comes back.
set -u
SHARED=${SHARED:-/shared} PROFILE=${PROFILE:-/profile} EXT_SRC=${EXT_SRC:-/opt/extension} HERE=$(cd "$(dirname "$0")" && pwd)
NOVNC=${NOVNC:-/usr/share/novnc} CHROMIUM=${CHROMIUM:-chromium} RUN=${RUN:-$HOME/run} N=${SCREEN_NUMBER:-1} WEB=${SCREEN_PORT:-6080} SIZE=${SCREEN_SIZE:-1280x900}
mkdir -p "$RUN"; export DISPLAY=:$N
[ -n "${SCREEN_PASSWORD:-}" ] || { echo "SCREEN_PASSWORD is missing. Run the installer again."; exit 1; }

echo "Waiting for Backroom..."
until [ -s "$SHARED/device.json" ]; do sleep 2; done

# A private copy of the extension that already knows which Backroom it belongs to.
rm -rf "$RUN/extension"; cp -r "$EXT_SRC" "$RUN/extension"; cp "$SHARED/device.json" "$RUN/extension/device.json"; chmod 600 "$RUN/extension/device.json"

# Left behind when the power goes out; Chromium refuses to start while they exist.
rm -f "$PROFILE"/Singleton* "/tmp/.X$N-lock" "/tmp/.X11-unix/X$N"

(umask 077; printf '%s\n' "$SCREEN_PASSWORD" | vncpasswd -f > "$RUN/pass")
Xtigervnc ":$N" -geometry "$SIZE" -depth 24 -rfbport $((5900 + N)) -localhost -SecurityTypes VncAuth -PasswordFile "$RUN/pass" -AlwaysShared -desktop Backroom >"$RUN/screen.log" 2>&1 &
SCREEN=$!
for _ in $(seq 50); do [ -e "/tmp/.X11-unix/X$N" ] && break; sleep .2; done
openbox >/dev/null 2>&1 &
websockify --web "$NOVNC" "0.0.0.0:$WEB" "127.0.0.1:$((5900 + N))" >"$RUN/web.log" 2>&1 &
WEBPID=$!

# Chromium's own sandbox needs user namespaces. Without them the container is the only wall, so say so.
SAFE=(); unshare -Ur true 2>/dev/null || { SAFE=(--no-sandbox); echo "Note: this system blocks Chromium's inner sandbox. The container still isolates it."; }
trap 'kill -TERM ${CH:-} 2>/dev/null; for _ in $(seq 40); do kill -0 ${CH:-0} 2>/dev/null || break; sleep .2; done; kill $SCREEN $WEBPID 2>/dev/null; exit 0' TERM INT

while kill -0 $SCREEN 2>/dev/null && kill -0 $WEBPID 2>/dev/null; do
  # After a crash, don't show the "restore pages" bubble.
  [ -f "$PROFILE/Default/Preferences" ] && sed -i 's/"exit_type":"Crashed"/"exit_type":"Normal"/' "$PROFILE/Default/Preferences"
  "$CHROMIUM" "${SAFE[@]}" --user-data-dir="$PROFILE" --load-extension="$RUN/extension" --disable-extensions-except="$RUN/extension" --disable-features=DisableLoadExtensionCommandLineSwitch,TranslateUI \
    --password-store=basic --no-first-run --no-default-browser-check --disable-dev-shm-usage --start-maximized ${CHROMIUM_FLAGS:-} "file://$HERE/start.html" >"$RUN/chromium.log" 2>&1 &
  CH=$!; echo "Browser started."; wait $CH; echo "Browser closed. Starting it again."; sleep 3
done
echo "The screen stopped."; exit 1   # Docker starts everything again

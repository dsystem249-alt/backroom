# A real Chromium with the Backroom extension, on a screen that exists only in memory.
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium tigervnc-standalone-server tigervnc-tools novnc websockify openbox tini ca-certificates curl procps fonts-liberation fonts-noto-color-emoji dbus-x11 && rm -rf /var/lib/apt/lists/*
RUN useradd -m -u 1000 browser && mkdir -p /profile /shared && chown browser:browser /profile /shared
COPY extension /opt/extension
COPY deploy/browser/start.sh deploy/browser/start.html /opt/
RUN chmod 755 /opt/start.sh
USER browser
HEALTHCHECK --interval=60s --timeout=8s --start-period=60s CMD curl -fsS http://127.0.0.1:6080/vnc.html >/dev/null && pgrep -f user-data-dir >/dev/null
ENTRYPOINT ["tini", "-g", "--", "/opt/start.sh"]

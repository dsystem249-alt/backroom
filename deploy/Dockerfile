# The Backroom server. It has no npm packages to install.
FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY web/dist ./web/dist
ENV BACKROOM_DATA=/data BACKROOM_HOST=0.0.0.0 BACKROOM_REMOTE_SETUP=1 BACKROOM_NO_OPEN=1 BACKROOM_SHARED=/shared
RUN mkdir -p /data /shared /backups && chown node:node /data /shared /backups
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:4780/api/status').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "server/index.js"]

# The everyday reader image (bill-analysis security-design.md section 2; Code Generation Q2 A):
# Node only, with pdf.js for text layers and tesseract.js for OCR, every program and model file
# pinned in reader/reader-image.lock.json and checked by the reader at start-up (TS-8).
# Build from the repository root:   docker build -f reader/Dockerfile -t hbc-reader .
# Run it only as the pool does:     docker run --rm -i --network none --read-only \
#                                     --tmpfs /tmp:rw,noexec,nosuid,size=256m --cap-drop ALL \
#                                     --security-opt no-new-privileges hbc-reader
# Network mode "none", a read-only program folder and a memory-backed /tmp are what keep the
# reader isolated (NFR7.5); the image itself never publishes anything.
# Base image pinned by digest: node 24.19.0-bookworm-slim (see reader-image.lock.json).
FROM docker.io/library/node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false
COPY reader/package.json reader/package-lock.json ./
# Installed from the committed lockfile only; install scripts are not run.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY reader/src ./src
COPY reader/reader-image.lock.json ./reader-image.lock.json

FROM docker.io/library/node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df
ENV NODE_ENV=production READER_TMP=/tmp NEXT_TELEMETRY_DISABLED=1
# The program folder belongs to root and is read-only for the unprivileged `node` user.
COPY --from=build --chown=root:root /app /app
RUN chmod -R a-w /app
USER node
WORKDIR /app
ENTRYPOINT ["node", "/app/src/main.ts"]

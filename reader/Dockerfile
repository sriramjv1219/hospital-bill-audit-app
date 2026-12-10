# The everyday reader image (bill-analysis security-design.md section 2; Code Generation Q2 A):
# Node only, with pdf.js for text layers and tesseract.js for OCR, every program and model file
# pinned in reader/reader-image.lock.json and checked by the reader at start-up (TS-8).
# Build from the repository root:   docker build -f reader/Dockerfile -t hbc-reader .
# Run it only as the pool does:     docker run --rm -i --network none --read-only \
#                                     --tmpfs /tmp:rw,noexec,nosuid,size=256m --cap-drop ALL \
#                                     --security-opt no-new-privileges hbc-reader
# Network mode "none", a read-only program folder and a memory-backed /tmp are what keep the
# reader isolated (NFR7.5); the image itself never publishes anything.
# Base images pinned by digest (see reader-image.lock.json): the build stage uses
# node 24.19.0-bookworm-slim and is never shipped; the final image is Google's distroless Node 24
# (Debian 13, nonroot), which has no shell, package manager, perl, PAM or npm, so the image scan
# has almost nothing to find and a compromised reader has no tools to use.
FROM docker.io/library/node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false
COPY reader/package.json reader/package-lock.json ./
# Installed from the committed lockfile only; install scripts are not run.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY reader/src ./src
COPY reader/reader-image.lock.json ./reader-image.lock.json
# The program folder is made read-only here: the distroless image has no shell to run chmod.
RUN chmod -R a-w /app

FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:5fdb66b60fd1637afb585b529db7d4a3c58df77d6deecae93e6fb918844497fe
ENV NODE_ENV=production READER_TMP=/tmp NEXT_TELEMETRY_DISABLED=1
# The program folder belongs to root and stays read-only for the unprivileged nonroot user
# (uid 65532), which the image runs as by default.
COPY --from=build --chown=root:root /app /app
USER nonroot
WORKDIR /app
ENTRYPOINT ["/nodejs/bin/node", "/app/src/main.ts"]

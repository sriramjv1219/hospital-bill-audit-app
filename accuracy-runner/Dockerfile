# The offline accuracy runner's image (accuracy-runner plan Step 14; infrastructure-design
# cicd-pipeline.md section 4; security-design.md section 1). Built by the launcher from the
# repository root:
#   docker build -f accuracy-runner/Dockerfile --build-arg CODE_COMMIT=<commit> \
#     -t accuracy-runner:<commit> .
# and run only with the isolation arguments in units/accuracy-runner/launcher/isolation.ts
# (no network, read-only root, /test-set and /snapshot.json read-only, /out writable,
# /reader-tmp in memory). Synthetic bills only: this image never reads a real bill (NFR9.1).
# Every base is the reader image's own, pinned by digest (reader/Dockerfile, TS-8); the build
# stages run Node 24.19.0, the version in .nvmrc, which the launcher checks before building.

# 1. The reader, installed exactly as reader/Dockerfile installs it.
FROM docker.io/library/node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df AS reader-build
WORKDIR /reader
ENV NEXT_TELEMETRY_DISABLED=1 NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false
COPY reader/package.json reader/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY reader/src ./src
COPY reader/reader-image.lock.json ./reader-image.lock.json
RUN chmod -R a-w /reader

# 2. The runner and the generator, bundled with esbuild from the root lockfile, and the build
#    information: the commit, the check-logic digest and the generator version (NFR7.6, NFR16.1).
FROM docker.io/library/node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df AS runner-build
ARG CODE_COMMIT
WORKDIR /src
ENV NEXT_TELEMETRY_DISABLED=1 NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts && npm cache clean --force
COPY tsconfig.json ./tsconfig.json
COPY contracts ./contracts
COPY units ./units
COPY scripts ./scripts
COPY text ./text
RUN node scripts/check-logic-digest.mjs \
  && node scripts/accuracy/bundle.mjs --out /app --commit "${CODE_COMMIT}" \
  && chmod -R a-w /app

# 3. The final image: distroless Node 24, nonroot, with root-owned read-only /app and /reader.
FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:675c532423b908f9e56f9d60a4e62309b63cd2a3175acb90a46b96f7ee68e121
ENV NODE_ENV=production \
  TMPDIR=/reader-tmp/tmp \
  READER_TMP=/reader-tmp \
  HOME=/reader-tmp/home \
  XDG_CACHE_HOME=/reader-tmp/cache \
  npm_config_cache=/reader-tmp/cache/npm \
  NEXT_TELEMETRY_DISABLED=1
COPY --from=reader-build --chown=root:root /reader /reader
COPY --from=runner-build --chown=root:root /app /app
USER nonroot
WORKDIR /app
ENTRYPOINT ["/nodejs/bin/node", "/app/runner.mjs"]

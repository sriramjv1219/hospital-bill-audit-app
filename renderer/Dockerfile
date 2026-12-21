# The renderer image (test-set-quality infrastructure-specification "The renderer", Q4 A; document-
# intake code-generation Step 15): Node with pdf.js, @napi-rs/canvas, and the WebAssembly builds of
# qpdf (@neslinesli93/qpdf-wasm) and libheif (libheif-js, with its LGPL notices), holding the one
# bundle renderer-checks tested. qpdf.wasm and libheif.wasm are installed from the renderer's own
# lockfile into /app/node_modules, inside the read-only program folder. Build from the
# repository root, after `npm run renderer:build`:
#   docker build -f renderer/Dockerfile -t hbc-renderer .
# Run it only as the renderer pool's container form does:
#   docker run --rm -i --network none --memory 1g --memory-swap 1g --read-only --cap-drop ALL \
#     --pids-limit 64 --security-opt no-new-privileges hbc-renderer
# No network, a 1 GiB memory limit with swap off, a read-only program folder, no capabilities and at
# most 64 processes are what keep it isolated; the image itself publishes nothing and logs nothing.
# Base images pinned by digest (renderer/renderer.lock.json, the same as the bill reader's).
FROM docker.io/library/node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false
# The tested bundle: dist/renderer.mjs, package.json and package-lock.json (ADD unpacks it).
ADD renderer-bundle.tgz /app/
# Installed from the renderer's own lockfile only; install scripts are not run.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
# The program folder is made read-only here: the distroless image has no shell to run chmod.
RUN chmod -R a-w /app

FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:5fdb66b60fd1637afb585b529db7d4a3c58df77d6deecae93e6fb918844497fe
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=root:root /app /app
USER nonroot
WORKDIR /app
# Node's permission model inside the container too: read the program only, no writes, no child
# processes; the canvas add-on is the one native module allowed.
ENTRYPOINT ["/nodejs/bin/node", "--permission", "--allow-fs-read=/app", "--allow-addons", "--max-old-space-size=512", "/app/dist/renderer.mjs"]

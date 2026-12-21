#!/bin/sh
# Installs the renderer launcher (test-set-quality code-generation Q4 A; document-intake
# code-generation Step 15): the tested bundle under /opt/hbc-renderer (root-owned, read-only), its
# locked dependencies, the renderer user, the client group, and the systemd units. Install order:
# the shared slice and both launchers first; the intake permit rows (migration 0001) second. Prints
# the SHA-256 of the bundle and of every unit, which renderer-checks records in
# renderer-tested.json. Run as root on a Linux host with systemd:
#   sudo renderer/launcher/install.sh renderer-bundle.tgz [app-user]
set -eu
BUNDLE="${1:-renderer-bundle.tgz}"
APP_USER="${2:-${SUDO_USER:-}}"
HERE="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" -eq 0 ] || { echo "install.sh: run as root" >&2; exit 1; }
command -v systemctl >/dev/null || { echo "install.sh: systemd is needed" >&2; exit 1; }
[ -f "$BUNDLE" ] || { echo "install.sh: bundle not found" >&2; exit 1; }
getent group hbc-render-clients >/dev/null || groupadd --system hbc-render-clients
id hbc-render >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin hbc-render
[ -n "$APP_USER" ] && usermod -a -G hbc-render-clients "$APP_USER"
rm -rf /opt/hbc-renderer
mkdir -p /opt/hbc-renderer
tar -xzf "$BUNDLE" -C /opt/hbc-renderer
(cd /opt/hbc-renderer && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >/dev/null)
chown -R root:root /opt/hbc-renderer
chmod -R a-w /opt/hbc-renderer
install -m 0644 "$HERE/hbc-renderer.slice" /etc/systemd/system/hbc-renderer.slice
install -m 0644 "$HERE/hbc-renderer.socket" /etc/systemd/system/hbc-renderer.socket
install -m 0644 "$HERE/hbc-renderer@.service" "/etc/systemd/system/hbc-renderer@.service"
install -m 0644 "$HERE/hbc-renderer-intake.socket" /etc/systemd/system/hbc-renderer-intake.socket
install -m 0644 "$HERE/hbc-renderer-intake@.service" "/etc/systemd/system/hbc-renderer-intake@.service"
systemctl daemon-reload
systemctl enable --now hbc-renderer.socket
systemctl enable --now hbc-renderer-intake.socket
echo "bundle $(sha256sum "$BUNDLE" | cut -d' ' -f1)"
echo "socket $(sha256sum "$HERE/hbc-renderer.socket" | cut -d' ' -f1)"
echo "service $(sha256sum "$HERE/hbc-renderer@.service" | cut -d' ' -f1)"
echo "slice $(sha256sum "$HERE/hbc-renderer.slice" | cut -d' ' -f1)"
echo "intake-socket $(sha256sum "$HERE/hbc-renderer-intake.socket" | cut -d' ' -f1)"
echo "intake-service $(sha256sum "$HERE/hbc-renderer-intake@.service" | cut -d' ' -f1)"

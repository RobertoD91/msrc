#!/bin/sh
# Regenerates js/version.js from git, so the web app version matches the
# firmware / MSRC Link (Qt) version (both use `git describe --tags`).
# Run from msrc_gui_web/ before deploying.
set -e
cd "$(dirname "$0")"

VERSION=$(git describe --tags --always --dirty 2>/dev/null | sed 's/^v//')
if [ -z "$VERSION" ]; then
    echo "git describe failed, aborting" >&2
    exit 1
fi

cat > js/version.js << EOF
/**
 * version.js — Single source of truth for the web app version.
 *
 * Bump this on EVERY deploy: the Service Worker cache name and all asset
 * URLs are derived from it, so changing it forces every client (and any
 * CDN/proxy cache in between, e.g. Cloudflare) to fetch fresh files.
 *
 * Keep it aligned with the firmware / MSRC Link (Qt) release tag, which is
 * derived from \`git describe --tags\`. Run ./update_version.sh to regenerate
 * this file from git automatically.
 */
const APP_VERSION = '$VERSION';
EOF

echo "js/version.js -> APP_VERSION = '$VERSION'"

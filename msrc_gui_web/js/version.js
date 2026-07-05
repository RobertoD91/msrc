/**
 * version.js — Single source of truth for the web app version.
 *
 * Bump this on EVERY deploy: the Service Worker cache name and all asset
 * URLs are derived from it, so changing it forces every client (and any
 * CDN/proxy cache in between, e.g. Cloudflare) to fetch fresh files.
 *
 * Keep it aligned with the firmware / MSRC Link (Qt) release tag, which is
 * derived from `git describe --tags`. Run ./update_version.sh to regenerate
 * this file from git automatically.
 */
const APP_VERSION = '1.1.0';

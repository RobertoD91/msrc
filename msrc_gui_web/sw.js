/**
 * sw.js — Service Worker for offline PWA support and forced updates.
 *
 * The SW is registered as `sw.js?v=<APP_VERSION>` (see app.js). The version
 * query is propagated to version.js and to every pre-cached asset, so each
 * new APP_VERSION produces URLs never seen before by intermediate caches
 * (browser HTTP cache, Cloudflare, etc.) and the fresh files are fetched
 * from origin. Assets are stored in the cache under their plain URL and
 * served with ignoreSearch, so the app itself keeps using unversioned paths.
 */

/* Propagate the registration query (?v=x.y.z) to version.js so a stale
   CDN copy can never be served for it. */
importScripts('./js/version.js' + self.location.search);

const CACHE_NAME = 'msrc-link-' + APP_VERSION;

const ASSETS = [
    './',
    './index.html',
    './css/style.css',
    './js/version.js',
    './js/config_struct.js',
    './js/serial.js',
    './js/circuit.js',
    './js/ui.js',
    './js/app.js',
    './manifest.json',
    './res/msrc.png',
    './res/msrc-192.png',
    './res/msrc-512.png',
    './res/rp2040_zero.png',
    './res/current_rp2040_zero.png',
    './res/voltage_rp2040_zero.png',
    './res/ntc_rp2040_zero.png',
    './res/airspeed_rp2040_zero.png',
    './res/gps_rp2040_zero.png',
    './res/esc_rp2040_zero.png',
    './res/pwm_rp2040_zero.png',
    './res/castle_rp2040_zero.png',
    './res/smart_esc.png',
    './res/vario_rp2040_zero.png',
    './res/fuel_pressure.png',
    './res/fuel_meter.png',
    './res/receiver_frsky_d_rp2040_zero.png',
    './res/receiver_xbus_rp2040_zero.png',
    './res/receiver_hitec_rp2040_zero.png',
    './res/receiver_serial_rp2040_zero.png',
    './res/clock_stretch_xbus_rp2040_zero.png'
];

self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(CACHE_NAME).then(cache =>
            Promise.all(ASSETS.map(async url => {
                /* Version query defeats CDN/browser caches; store under the
                   plain URL so fetch() can match with ignoreSearch. */
                const busted = url + (url.includes('?') ? '&' : '?') + 'v=' + APP_VERSION;
                const resp = await fetch(busted, { cache: 'no-cache' });
                if (!resp.ok) throw new Error('Failed to fetch ' + url + ': ' + resp.status);
                await cache.put(url, resp);
            }))
        )
    );
});

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys().then(keys =>
            Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', event => {
    event.respondWith(
        caches.match(event.request, { ignoreSearch: true }).then(cached => {
            if (cached) return cached;
            if (event.request.mode === 'navigate') {
                return caches.match('./').then(root => root || fetch(event.request));
            }
            return fetch(event.request);
        })
    );
});

/* app.js posts SKIP_WAITING when the user accepts an update */
self.addEventListener('message', event => {
    if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

/**
 * app.js — Main application entry point.
 *          Orchestrates serial communication, UI mapping, circuit diagram, and PWA.
 */

const serial = createConnection();
let currentConfig = null;
let debugAutoScroll = true;
/* Set when the connected board reports a config version whose layout this
   app does not know: the firmware silently rejects writes with a mismatched
   version, so Update stays disabled until a compatible config is received.
   Older versions with a known layout stay writable — the config is encoded
   in the board's own format (see configEncode). */
let configVersionMismatch = false;
let boardConfigVersion = null;

document.addEventListener('DOMContentLoaded', async () => {
    /* Show version and theme toggle in every browser */
    $('appVersion').textContent = 'v' + APP_VERSION;
    initTheme();
    initModal();

    /* Check for any supported transport */
    if (!serial) {
        $('unsupportedBanner').style.display = 'block';
        $('btConnect').disabled = true;
        return;
    }

    const transport = serial instanceof SerialConnection ? 'Web Serial' : 'WebUSB';
    console.log('MSRC Link v' + APP_VERSION + ' — ' + transport);

    /* Preload circuit images */
    await preloadCircuitImages();

    /* Bind UI events */
    bindUIEvents();
    initCircuit();

    /* Set initial visibility */
    updateVisibility();
    updateEscOptions();
    updateCurrentSensorUI();
    updateToggleables();
    generateCircuit();

    /* ── Connection ────────────────────────────────── */

    $('btConnect').addEventListener('click', async () => {
        if (serial.connected) {
            await serial.disconnect();
            setDisconnected();
            return;
        }
        try {
            await serial.requestPort();
            await serial.connect();
            setConnected();

            /* Disable debug first, wait, then request config — same as Qt GUI */
            await serial.disableDebug();
            setStatus('Requesting config...');
            setTimeout(async () => {
                try { await serial.requestConfig(); }
                catch (e) { setStatus('Error requesting config: ' + e.message); }
            }, 2000);
        } catch (e) {
            setStatus('Connection failed: ' + e.message);
        }
    });

    serial.onConfigReceived = (bytes) => {
        try {
            currentConfig = configDecode(bytes);
            boardConfigVersion = currentConfig.version;
            configVersionMismatch = currentConfig.version !== CONFIG_VERSION &&
                                    !getLayout(currentConfig.version);
            if (currentConfig.version > CONFIG_VERSION) {
                showModal('Incompatible config version',
                    'Firmware config version is ' + currentConfig.version +
                    ', this web app supports version ' + CONFIG_VERSION + ' (older).\n\n' +
                    'Writing is disabled: the firmware would silently reject the config. ' +
                    'Use an up-to-date web app or the latest MSRC Link desktop app.');
                setStatus('Config version mismatch — Board: ' + currentConfig.version +
                          ', App: ' + CONFIG_VERSION + '. Update disabled.');
            } else if (currentConfig.version < CONFIG_VERSION) {
                if (configVersionMismatch) {
                    showModal('Unsupported config version',
                        'Firmware config version is ' + currentConfig.version +
                        ', too old for this web app (version ' + CONFIG_VERSION + ').\n\n' +
                        'Writing is disabled: the firmware would silently reject the config. ' +
                        'Update the MSRC firmware first, then reconnect. ' +
                        'Save your current config to a .cfg file now in case you need it.');
                    setStatus('Config version mismatch — Board: ' + currentConfig.version +
                              ', App: ' + CONFIG_VERSION + '. Update disabled.');
                } else {
                    showModal('Older firmware detected',
                        'Firmware config version is ' + currentConfig.version +
                        ', this web app uses version ' + CONFIG_VERSION + '.\n\n' +
                        'You can keep configuring: the config will be written in the ' +
                        'board\'s own format. Settings introduced in newer firmware are ' +
                        'not transmitted. Update the MSRC firmware to use them.');
                    setStatus('Board config v' + currentConfig.version +
                              ' (older) — writing in compatibility mode.');
                }
            }
            $('btUpdate').disabled = configVersionMismatch;
            setUiFromConfig(currentConfig);
            if (boardConfigVersion === CONFIG_VERSION)
                setStatus('Config loaded (v' + currentConfig.version + ', ' + bytes.length + ' bytes)');
        } catch (e) {
            setStatus('Error decoding config: ' + e.message);
        }
    };

    serial.onDebugData = (text) => {
        const el = $('ptDebug');
        el.textContent += text;
        if (debugAutoScroll) el.scrollTop = el.scrollHeight;
    };

    serial.onDisconnect = () => setDisconnected();

    /* ── Update (write config) ─────────────────────── */

    $('btUpdate').addEventListener('click', async () => {
        if (!serial.connected) return;
        if (configVersionMismatch) {
            showModal('Update disabled',
                'The board reported config version ' + boardConfigVersion +
                ' but this web app uses version ' + CONFIG_VERSION + '. ' +
                'The firmware would silently reject the write.');
            return;
        }
        try {
            const cfg = getConfigFromUi();
            /* Write in the board's own (older) format when needed, so the
               firmware accepts it without requiring a firmware update. */
            const targetVersion = (boardConfigVersion && getLayout(boardConfigVersion))
                ? boardConfigVersion : CONFIG_VERSION;
            const bytes = configEncode(cfg, targetVersion);
            await serial.writeConfig(bytes);
            setStatus('Config written (v' + targetVersion + '). Reset RP2040 to apply.');
        } catch (e) {
            setStatus('Error writing config: ' + e.message);
        }
    });

    /* ── Default Config ────────────────────────────── */

    $('btDefaultConfig').addEventListener('click', async () => {
        if (!serial.connected) return;
        if (!confirm('Write default config to flash? This will overwrite current settings.')) return;
        try {
            await serial.writeDefaultConfig();
            setStatus('Default config written. Reset RP2040.');
        } catch (e) {
            setStatus('Error: ' + e.message);
        }
    });

    /* ── Tabs ──────────────────────────────────────── */

    document.querySelectorAll('.tab').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('.tab-content').forEach(s => s.classList.remove('active'));
            btn.classList.add('active');
            $('tab-' + btn.dataset.tab).classList.add('active');
            if (btn.dataset.tab === 'circuit') generateCircuit();
        });
    });

    /* ── Debug ─────────────────────────────────────── */

    $('btDebug').addEventListener('click', async () => {
        if (!serial.connected) return;
        if (serial.debugMode) {
            await serial.disableDebug();
            $('btDebug').textContent = 'Enable Log';
            setStatus('Debug disabled');
        } else {
            await serial.enableDebug();
            $('btDebug').textContent = 'Disable Log';
            setStatus('Debug enabled');
        }
    });

    $('btClearDebug').addEventListener('click', () => {
        $('ptDebug').textContent = '';
    });

    $('btScroll').addEventListener('click', () => {
        debugAutoScroll = !debugAutoScroll;
        $('btScroll').textContent = debugAutoScroll ? 'No scroll' : 'Auto scroll';
    });

    /* ── File Open/Save ────────────────────────────── */

    $('btOpenConfig').addEventListener('click', async () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.cfg';
        input.onchange = async () => {
            const file = input.files[0];
            if (!file) return;
            const buf = await file.arrayBuffer();
            const bytes = new Uint8Array(buf);
            if (bytes.length >= CONFIG_SIZE) {
                try {
                    currentConfig = configDecode(bytes);
                    if (currentConfig.version > CONFIG_VERSION) {
                        showModal('Incompatible config file',
                            'The file has config version ' + currentConfig.version +
                            ', this web app supports version ' + CONFIG_VERSION + ' (older). ' +
                            'Fields unknown to this app may be lost.');
                    } else if (currentConfig.version < CONFIG_VERSION) {
                        showModal('Older config file',
                            'The file has config version ' + currentConfig.version +
                            ', converting to version ' + CONFIG_VERSION + '. ' +
                            'New fields get default values.');
                        currentConfig.version = CONFIG_VERSION;
                    }
                    setUiFromConfig(currentConfig);
                    setStatus('Config loaded from file: ' + file.name);
                } catch (e) {
                    setStatus('Error reading file: ' + e.message);
                }
            } else {
                setStatus('File too small (' + bytes.length + ' bytes, need ' + CONFIG_SIZE + ')');
            }
        };
        input.click();
    });

    $('btSaveConfig').addEventListener('click', () => {
        const cfg = getConfigFromUi();
        const bytes = configEncode(cfg);
        const blob = new Blob([bytes], { type: 'application/octet-stream' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'msrc_config.cfg';
        a.click();
        URL.revokeObjectURL(a.href);
        setStatus('Config saved to msrc_config.cfg');
    });

    /* ── Service Worker + update check ─────────────── */
    initPwa();
});

/* ── Theme ───────────────────────────────────────────── */

function initTheme() {
    const applyTheme = (theme) => {
        document.documentElement.dataset.theme = theme;
        localStorage.setItem('msrc_theme', theme);
        $('btTheme').textContent = theme === 'dark' ? '☀️' : '🌙';
        $('btTheme').title = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.content = theme === 'dark' ? '#1a1a2e' : '#f2f3f7';
    };
    applyTheme(localStorage.getItem('msrc_theme') || 'dark');
    $('btTheme').addEventListener('click', () => {
        applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    });
}

/* ── PWA: versioned Service Worker + forced updates ──── */

const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
let reloadingForUpdate = false;

async function initPwa() {
    if (!('serviceWorker' in navigator)) return;

    /* The version query makes the SW (and everything it pre-caches) a
       never-seen-before URL for CDN caches, so updates reach clients. */
    try {
        await navigator.serviceWorker.register('sw.js?v=' + APP_VERSION, { updateViaCache: 'none' });
    } catch (e) {
        console.warn('SW registration failed:', e);
        return;
    }

    /* Reload when a NEW worker takes control (update applied). The first
       claim on a fresh visit also fires controllerchange — skip it. */
    let hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController) { hadController = true; return; }
        if (reloadingForUpdate) return;
        reloadingForUpdate = true;
        location.reload();
    });

    checkForUpdate();
    setInterval(checkForUpdate, UPDATE_CHECK_INTERVAL_MS);
}

async function checkForUpdate() {
    let remoteVersion;
    try {
        /* Unique query + no-store: bypasses SW, browser cache and CDN */
        const resp = await fetch('js/version.js?nocache=' + Date.now(), { cache: 'no-store' });
        if (!resp.ok) return;
        remoteVersion = (await resp.text()).match(/APP_VERSION\s*=\s*'([^']+)'/)?.[1];
    } catch (e) {
        return; /* offline — keep serving from cache */
    }
    if (!remoteVersion || remoteVersion === APP_VERSION) return;

    $('updateVersion').textContent = 'v' + remoteVersion;
    $('updateBanner').style.display = '';
    $('btReload').onclick = () => applyUpdate(remoteVersion);
}

async function applyUpdate(remoteVersion) {
    $('btReload').disabled = true;
    $('btReload').textContent = 'Updating...';
    try {
        /* Registering the new versioned URL installs the new SW, which
           re-downloads every asset fresh. When it takes control,
           controllerchange fires and the page reloads. */
        const reg = await navigator.serviceWorker.register('sw.js?v=' + remoteVersion, { updateViaCache: 'none' });
        const activate = (sw) => sw && sw.postMessage({ type: 'SKIP_WAITING' });
        if (reg.waiting) {
            activate(reg.waiting);
        } else if (reg.installing) {
            reg.installing.addEventListener('statechange', function () {
                if (this.state === 'installed') activate(this);
            });
        }
        /* Fallback if controllerchange never fires (e.g. first install) */
        setTimeout(() => { if (!reloadingForUpdate) location.reload(); }, 8000);
    } catch (e) {
        console.warn('Update failed:', e);
        location.reload();
    }
}

/* ── UI state helpers ────────────────────────────────── */

function setConnected() {
    $('btConnect').textContent = 'Disconnect';
    $('btConnect').classList.add('btn-danger');
    $('btConnect').classList.remove('btn-primary');
    $('btUpdate').disabled = false;
    $('btDefaultConfig').disabled = false;
    $('btDebug').disabled = false;
    setStatus('Connected');
}

function setDisconnected() {
    configVersionMismatch = false;
    boardConfigVersion = null;
    $('btConnect').textContent = 'Connect';
    $('btConnect').classList.remove('btn-danger');
    $('btConnect').classList.add('btn-primary');
    $('btUpdate').disabled = true;
    $('btDefaultConfig').disabled = true;
    $('btDebug').disabled = true;
    if (serial.debugMode) {
        serial.debugMode = false;
        $('btDebug').textContent = 'Enable Log';
    }
    setStatus('Disconnected');
}

function setStatus(msg) {
    $('statusBar').textContent = msg;
}

/* ── Modal dialog ────────────────────────────────────── */

function showModal(title, message) {
    $('modalTitle').textContent = title;
    $('modalMessage').textContent = message;
    $('modalOverlay').style.display = '';
    $('modalOk').focus();
}

function initModal() {
    $('modalOk').addEventListener('click', () => { $('modalOverlay').style.display = 'none'; });
    $('modalOverlay').addEventListener('click', (e) => {
        if (e.target === $('modalOverlay')) $('modalOverlay').style.display = 'none';
    });
}

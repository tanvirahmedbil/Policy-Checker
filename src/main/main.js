'use strict';
const { app, BrowserWindow, ipcMain, Notification, Tray, Menu, shell, dialog, safeStorage, nativeImage, session } = require('electron');
const fs = require('fs');
const path = require('path');
const { JsonStore } = require('./store');
const { analyze, mergeReports } = require('./analyzer');
const { aiReview } = require('./aiAnalyzer');
const { PolicyMonitor, fetchRemoteJson, isNewerVersion } = require('./policyMonitor');
const { detectSource } = require('./scanner/detect');
const { runScan, fetchViaApi } = require('./scanner');
const { importFromLink } = require('./scanner/linkImport');
const { makeImageNormalizer } = require('./imageUtil');
const { BrowserScanner, ScanCancelled, LoginRequiredError, downloadImage, PARTITION } = require('./scanner/browserScan');
const { markNewPosts, isDue, nextDueAt } = require('./scanner/watchlist');
const normalizeImage = makeImageNormalizer(nativeImage);

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const REMOTE_BASE = 'https://raw.githubusercontent.com/tanvirahmedbil/policy-checker/main/data';
const HOUR = 60 * 60 * 1000;

let mainWindow = null;
let tray = null;
let store;
let historyStore;
let scansStore;
let watchStore;
let activeScan = null;
let monitor;
let scheduleTimer = null;
let quitting = false;

const DEFAULT_SETTINGS = {
  region: 'UK',
  defaultPlatform: 'both',
  aiEnabled: false,
  aiModel: 'claude-opus-5-5',
  aiEffort: 'medium',
  aiIncludePolicyText: true,
  checkIntervalHours: 24,
  autoUpdateRules: true,
  rulesUrl: `${REMOTE_BASE}/rules.json`,
  sourcesUrl: `${REMOTE_BASE}/policy-sources.json`,
  runInBackground: true,
  openAtLogin: false,
  customSources: null, // null = use the shipped / downloaded list
  scanMaxPosts: 25,
  scanMethod: 'auto', // auto | browser | api
  scanUseAi: false,
  graphVersion: 'v23.0',
};

// ---------- rules & sources (bundled file, replaced by a newer downloaded copy) ----------
function userDataFile(name) { return path.join(app.getPath('userData'), name); }

function loadJsonPreferNewer(name) {
  const bundled = JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
  try {
    const downloaded = JSON.parse(fs.readFileSync(userDataFile(name), 'utf8'));
    if (isNewerVersion(downloaded.version, bundled.version)) return { ...downloaded, origin: 'downloaded' };
  } catch { /* no downloaded copy yet */ }
  return { ...bundled, origin: 'built-in' };
}

let ruleset = null;
let sourceList = null;
function reloadData() {
  ruleset = loadJsonPreferNewer('rules.json');
  sourceList = loadJsonPreferNewer('policy-sources.json');
}
function getSources() {
  const settings = store.get('settings');
  return settings.customSources && settings.customSources.length ? settings.customSources : sourceList.sources;
}

async function updateSharedData() {
  const settings = store.get('settings');
  const out = {};
  for (const [name, url, current] of [['rules.json', settings.rulesUrl, ruleset], ['policy-sources.json', settings.sourcesUrl, sourceList]]) {
    try {
      const remote = await fetchRemoteJson(url);
      const valid = name === 'rules.json' ? Array.isArray(remote.rules) : Array.isArray(remote.sources);
      if (!valid) throw new Error('Downloaded file is not in the expected format');
      if (isNewerVersion(remote.version, current.version)) {
        fs.writeFileSync(userDataFile(name), JSON.stringify(remote, null, 2));
        out[name] = { updated: true, version: remote.version };
      } else {
        out[name] = { updated: false, version: current.version };
      }
    } catch (err) {
      out[name] = { updated: false, error: err.message };
    }
  }
  reloadData();
  if (out['rules.json'].updated) notify('Policy rules updated', `New rule set ${out['rules.json'].version} installed.`);
  store.set('lastRulesCheck', { at: new Date().toISOString(), result: out });
  return out;
}

// ---------- secrets (encrypted with the OS keychain via safeStorage) ----------
const SECRET_FIELDS = { anthropic: 'apiKeyEnc', meta: 'metaTokenEnc', youtube: 'youtubeKeyEnc' };
function saveSecret(name, value) {
  const field = SECRET_FIELDS[name];
  if (!field) throw new Error('Unknown secret');
  if (!value) { store.set(field, null); return; }
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is not available on this computer, so the key cannot be saved safely.');
  store.set(field, safeStorage.encryptString(value).toString('base64'));
}
function readSecret(name) {
  const enc = store.get(SECRET_FIELDS[name]);
  if (!enc) return name === 'anthropic' ? process.env.ANTHROPIC_API_KEY || null : null;
  try { return safeStorage.decryptString(Buffer.from(enc, 'base64')); } catch { return null; }
}
const readApiKey = () => readSecret('anthropic');

// ---------- notifications, scheduling, tray ----------
function notify(title, body) {
  if (Notification.isSupported()) {
    const n = new Notification({ title, body });
    n.on('click', () => showWindow());
    n.show();
  }
}

async function runScheduledChecks() {
  const settings = store.get('settings');
  if (settings.autoUpdateRules) await updateSharedData();
  sendToRenderer('policy-check-started');
  const res = await monitor.checkAll((p) => sendToRenderer('policy-check-progress', p));
  sendToRenderer('policy-check-finished', res);
  return res;
}

function scheduleChecks() {
  if (scheduleTimer) clearInterval(scheduleTimer);
  // Wake every 15 minutes and run when the interval has passed, so sleep/hibernate doesn't skip a check.
  const tick = async () => {
    await maybeRunDueCheck();
    await maybeRunDueScans().catch((e) => console.error('Scheduled page scan failed', e));
  };
  scheduleTimer = setInterval(tick, 15 * 60 * 1000);
  setTimeout(tick, 20 * 1000);
}
function maybeRunDueCheck() {
  const hours = Number(store.get('settings').checkIntervalHours) || 24;
  const last = store.get('lastPolicyCheck');
  const since = last ? Date.now() - new Date(last).getTime() : Infinity;
  // If every page failed last time (e.g. offline), retry after an hour instead of a full interval.
  const due = since >= hours * HOUR || (store.get('lastPolicyCheckAllFailed') && since >= HOUR);
  if (due) {
    return runScheduledChecks().catch((e) => console.error('Scheduled check failed', e));
  }
  return null;
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, '..', 'renderer', 'icon.png'));
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon.resize({ width: 16, height: 16 }));
  tray.setToolTip('Clinic Policy Checker');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open', click: showWindow },
    { label: 'Check policy updates now', click: () => runScheduledChecks() },
    { label: 'Run due page scans now', click: () => maybeRunDueScans() },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', showWindow);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    title: 'Clinic Policy Checker',
    backgroundColor: '#f6f5f2',
    icon: path.join(__dirname, '..', 'renderer', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  mainWindow.removeMenu();
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // Open policy links in the user's browser, never inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.on('close', (e) => {
    if (!quitting && store.get('settings').runInBackground) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
}

// ---------- page scans (shared by manual and scheduled scans) ----------
async function performScan(url, options, { background = false, watch = null } = {}) {
  if (activeScan) throw new Error('A scan is already running.');
  const source = detectSource(url || '');
  if (source.kind === 'invalid') throw new Error('That link does not look like a page that can be scanned.');
  if (['drive-file', 'google-doc', 'drive-folder'].includes(source.kind)) throw new Error('Google Drive and Docs links are loaded on the Check content page: paste the link in "Load from link".');
  const settings = store.get('settings');
  const apiKey = readApiKey();
  const emit = (ev) => sendToRenderer('scan-event', { ...ev, background, watchId: watch && watch.id });
  const scanner = new BrowserScanner({ BrowserWindow, parent: null, background, onEvent: emit });
  activeScan = { scanner, cancelled: false, background };
  sendToRenderer('scan-state', { running: true, background, label: source.label });
  const socialSession = session.fromPartition(PARTITION);
  try {
    const result = await runScan(source, {
      region: options.region,
      method: options.method,
      maxPosts: options.maxPosts,
      contentType: options.contentType,
      useAi: Boolean(options.useAi && apiKey),
      aiSettings: { apiKey, model: settings.aiModel, effort: settings.aiEffort },
      policySnapshots: settings.aiIncludePolicyText ? monitor.getSnapshots() : [],
    }, {
      metaToken: readSecret('meta'),
      youtubeKey: readSecret('youtube'),
      graphVersion: settings.graphVersion,
    }, {
      ruleset,
      browserScan: (src, max) => scanner.scan(src, max),
      aiReview,
      getImage: (imgUrl) => downloadImage(socialSession, imgUrl, { normalize: normalizeImage }),
      onEvent: emit,
      isCancelled: () => activeScan && activeScan.cancelled,
    });
    let posts = result.posts.map(({ error, ...p }) => (error ? { ...p, readError: error } : p));
    let newInfo = null;
    if (watch) {
      newInfo = markNewPosts(posts, watch.seenKeys, { byContent: source.kind === 'website' });
      posts = newInfo.posts;
    }
    const entry = {
      id: `scan-${Date.now()}`,
      createdAt: new Date().toISOString(),
      url: source.url,
      label: source.label,
      kind: source.kind,
      region: options.region,
      usedAi: Boolean(options.useAi && apiKey),
      aiMissingKey: Boolean(options.useAi && !apiKey),
      stopped: Boolean(activeScan && activeScan.cancelled),
      rulesVersion: ruleset.version,
      scheduled: background,
      watchId: watch ? watch.id : null,
      newRisky: newInfo ? newInfo.newRisky : 0,
      newTotal: newInfo ? newInfo.newTotal : 0,
      ...result,
      posts,
    };
    const scans = scansStore.get('items');
    scans.unshift(entry);
    scansStore.set('items', scans.slice(0, 100));
    return { entry, seenKeys: newInfo ? newInfo.seenKeys : null };
  } catch (err) {
    if (err instanceof ScanCancelled) throw new Error('Scan stopped before any posts were read.');
    throw err;
  } finally {
    scanner.close();
    activeScan = null;
    sendToRenderer('scan-state', { running: false });
  }
}

function watchesWithNextDue() {
  return watchStore.get('items').map(({ seenKeys, ...w }) => ({ ...w, seenCount: (seenKeys || []).length, nextDueAt: nextDueAt(w) }));
}

function updateWatch(id, patch) {
  watchStore.set('items', watchStore.get('items').map((w) => (w.id === id ? { ...w, ...patch } : w)));
}

async function runWatch(watch, { background }) {
  const options = { region: watch.region, method: watch.method, maxPosts: watch.maxPosts, contentType: watch.contentType, useAi: watch.useAi };
  try {
    const { entry, seenKeys } = await performScan(watch.url, options, { background, watch });
    const current = watchStore.get('items').find((w) => w.id === watch.id) || watch;
    updateWatch(watch.id, {
      lastScanAt: entry.createdAt,
      lastScanId: entry.id,
      lastSummary: entry.summary,
      lastError: entry.summary.total === 0 ? 'No posts could be read from the page.' : null,
      seenKeys: entry.summary.total ? seenKeys : current.seenKeys, // keep the baseline if nothing was read
      newRiskyTotal: (current.newRiskyTotal || 0) + entry.newRisky,
    });
    if (entry.newRisky > 0) {
      notify('New risky post found', `${watch.label}: ${entry.newRisky} new post${entry.newRisky === 1 ? '' : 's'} may break policy. Open the app to review.`);
    } else if (!background && entry.summary.violating) {
      notify('Page scan finished', `${watch.label}: ${entry.summary.violating} of ${entry.summary.total} posts need attention.`);
    }
    sendToRenderer('watches-changed');
    return entry;
  } catch (err) {
    updateWatch(watch.id, { lastScanAt: new Date().toISOString(), lastError: err.message });
    if (err instanceof LoginRequiredError) notify('Login needed for a scheduled scan', `${watch.label}: open the app and press "Scan now" once to log in.`);
    sendToRenderer('watches-changed');
    if (!background) throw err;
    return null;
  }
}

let watchRunInProgress = false;
async function maybeRunDueScans() {
  if (watchRunInProgress || activeScan || monitor.running) return;
  const due = watchStore.get('items').filter((w) => isDue(w));
  if (!due.length) return;
  watchRunInProgress = true;
  try {
    for (const w of due) {
      if (activeScan) break; // the user started a scan by hand; try again on the next tick
      await runWatch(w, { background: true });
    }
  } finally {
    watchRunInProgress = false;
  }
}

// ---------- IPC ----------
function registerIpc() {
  ipcMain.handle('get-state', () => {
    const settings = store.get('settings');
    return {
      settings,
      hasApiKey: Boolean(readApiKey()),
      hasMetaToken: Boolean(readSecret('meta')),
      hasYoutubeKey: Boolean(readSecret('youtube')),
      scanRunning: Boolean(activeScan),
      rules: { version: ruleset.version, origin: ruleset.origin, count: ruleset.rules.length, notice: ruleset.notice, imageChecks: ruleset.imageChecks },
      sources: getSources(),
      sourceState: store.get('sourceState') || {},
      policyChanges: store.get('policyChanges') || [],
      lastPolicyCheck: store.get('lastPolicyCheck'),
      lastRulesCheck: store.get('lastRulesCheck'),
      appVersion: app.getVersion(),
    };
  });

  ipcMain.handle('save-settings', (_e, patch) => {
    const settings = { ...store.get('settings'), ...patch };
    store.set('settings', settings);
    app.setLoginItemSettings({ openAtLogin: Boolean(settings.openAtLogin), openAsHidden: true, args: ['--hidden'] });
    return settings;
  });

  ipcMain.handle('save-secret', (_e, { name, value }) => { saveSecret(name, (value || '').trim()); return Boolean(readSecret(name)); });

  ipcMain.handle('pick-images', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }],
    });
    if (res.canceled) return [];
    return res.filePaths.slice(0, 10).map((p) => {
      const ext = path.extname(p).slice(1).toLowerCase();
      const mediaType = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
      if (fs.statSync(p).size > 40 * 1024 * 1024) return { name: path.basename(p), error: 'Image is over 40 MB.' };
      const img = normalizeImage(fs.readFileSync(p), mediaType);
      if (!img) return { name: path.basename(p), error: 'Image is too large to send; please resize it below 4.5 MB.' };
      return { name: path.basename(p), ...img };
    });
  });

  ipcMain.handle('import-from-link', async (_e, url) => {
    const socialSession = session.fromPartition(PARTITION);
    const readOnce = async (source, background) => {
      const scanner = new BrowserScanner({ BrowserWindow, parent: null, background, onEvent: (ev) => sendToRenderer('import-event', ev) });
      const posts = await scanner.scan(source, 1);
      return (posts || [])[0] || null;
    };
    try {
      const result = await importFromLink(url, {
        // Try quietly in a hidden window first; only show the window if the site asks to log in.
        browserRead: async (source) => {
          try { return await readOnce(source, true); } catch (err) {
            if (err instanceof LoginRequiredError) return readOnce(source, false);
            throw err;
          }
        },
        apiRead: async (source) => {
          const youtubeKey = readSecret('youtube');
          if (source.kind !== 'youtube-video' || !youtubeKey) return null;
          return (await fetchViaApi(source, 1, { youtubeKey }, fetch))[0] || null;
        },
        getImage: (imgUrl) => downloadImage(socialSession, imgUrl, { normalize: normalizeImage }),
        fetchText: async (textUrl) => {
          const res = await socialSession.fetch(textUrl);
          return { ok: res.ok, status: res.status, type: res.headers.get('content-type') || '', text: res.ok ? await res.text() : '' };
        },
      });
      return { ok: true, ...result };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  // Opens a login page inside the scan browser, so private posts and Drive files can be read.
  const LOGIN_PAGES = {
    google: 'https://accounts.google.com/ServiceLogin?continue=https://drive.google.com/',
    facebook: 'https://www.facebook.com/login/',
    instagram: 'https://www.instagram.com/accounts/login/',
  };
  ipcMain.handle('open-login', (_e, site) => {
    const target = LOGIN_PAGES[site];
    if (!target) return false;
    const win = new BrowserWindow({ width: 1000, height: 800, title: 'Log in — close this window when done', webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    win.removeMenu();
    win.loadURL(target);
    return true;
  });

  ipcMain.handle('check-content', async (_e, input) => {
    const settings = store.get('settings');
    const ruleReport = analyze(input, ruleset);
    let report = ruleReport;
    let aiError = null;
    let aiModel = null;
    const apiKey = readApiKey();
    if (input.useAi && apiKey) {
      try {
        const ai = await aiReview({
          apiKey,
          model: settings.aiModel,
          effort: settings.aiEffort,
          input,
          ruleset,
          policySnapshots: settings.aiIncludePolicyText ? monitor.getSnapshots() : [],
          images: (input.images || []).filter((i) => i.data),
        });
        aiModel = ai.model;
        report = mergeReports(ruleReport, ai);
      } catch (err) {
        aiError = err.message || String(err);
      }
    } else if (input.useAi && !apiKey) {
      aiError = 'AI review is on but no API key is saved. Add one in Settings.';
    }
    const entry = {
      id: `chk-${Date.now()}`,
      createdAt: new Date().toISOString(),
      input: { ...input, images: (input.images || []).map((i) => ({ name: i.name })) },
      report,
      aiError,
      aiModel,
      rulesVersion: ruleset.version,
    };
    const history = historyStore.get('items');
    history.unshift(entry);
    historyStore.set('items', history.slice(0, 500));
    return entry;
  });

  ipcMain.handle('get-history', () => historyStore.get('items'));
  ipcMain.handle('delete-history-item', (_e, id) => {
    historyStore.set('items', historyStore.get('items').filter((h) => h.id !== id));
    return true;
  });

  // ---------- page scanning ----------
  ipcMain.handle('detect-link', (_e, url) => detectSource(url || ''));

  ipcMain.handle('start-scan', async (_e, { url, options }) => (await performScan(url, options, {})).entry);

  // ---------- watched pages ----------
  ipcMain.handle('get-watches', () => watchesWithNextDue());
  ipcMain.handle('add-watch', (_e, w) => {
    const source = detectSource(w.url || '');
    if (source.kind === 'invalid') throw new Error('That link does not look like a page that can be scanned.');
  if (['drive-file', 'google-doc', 'drive-folder'].includes(source.kind)) throw new Error('Google Drive and Docs links are loaded on the Check content page: paste the link in "Load from link".');
    const watches = watchStore.get('items');
    if (watches.some((x) => x.url === source.url)) throw new Error('This page is already on the watch list.');
    // Use the posts from the scan the user just ran as the baseline, so the next scan only reports new posts.
    const baseline = w.fromScanId ? (scansStore.get('items').find((x) => x.id === w.fromScanId) || null) : null;
    watches.push({
      id: `watch-${Date.now()}`,
      url: source.url,
      label: source.label,
      region: w.region || store.get('settings').region,
      intervalHours: Number(w.intervalHours) || 168,
      maxPosts: Number(w.maxPosts) || 25,
      method: w.method || 'auto',
      contentType: w.contentType,
      useAi: Boolean(w.useAi),
      paused: false,
      createdAt: new Date().toISOString(),
      lastScanAt: baseline ? baseline.createdAt : null,
      lastScanId: baseline ? baseline.id : null,
      lastSummary: baseline ? baseline.summary : null,
      seenKeys: baseline ? markNewPosts(baseline.posts, [], { byContent: source.kind === 'website' }).seenKeys : [],
      lastError: null,
      newRiskyTotal: 0,
    });
    watchStore.set('items', watches);
    return watchesWithNextDue();
  });
  ipcMain.handle('update-watch', (_e, { id, patch }) => {
    const allowed = ['intervalHours', 'maxPosts', 'region', 'useAi', 'paused', 'method'];
    const clean = Object.fromEntries(Object.entries(patch).filter(([k]) => allowed.includes(k)));
    watchStore.set('items', watchStore.get('items').map((w) => (w.id === id ? { ...w, ...clean } : w)));
    return watchesWithNextDue();
  });
  ipcMain.handle('remove-watch', (_e, id) => {
    watchStore.set('items', watchStore.get('items').filter((w) => w.id !== id));
    return watchesWithNextDue();
  });
  ipcMain.handle('acknowledge-watch', (_e, id) => {
    watchStore.set('items', watchStore.get('items').map((w) => (w.id === id ? { ...w, newRiskyTotal: 0 } : w)));
    return watchesWithNextDue();
  });
  ipcMain.handle('scan-watch-now', (_e, id) => {
    const w = watchStore.get('items').find((x) => x.id === id);
    if (!w) throw new Error('Watched page not found.');
    return runWatch(w, { background: false });
  });

  ipcMain.handle('stop-scan', () => {
    if (activeScan) { activeScan.cancelled = true; activeScan.scanner.cancel(); }
    return true;
  });
  ipcMain.handle('get-scans', () => scansStore.get('items'));
  ipcMain.handle('delete-scan', (_e, id) => { scansStore.set('items', scansStore.get('items').filter((s) => s.id !== id)); return true; });
  ipcMain.handle('clear-social-login', async () => {
    await session.fromPartition(PARTITION).clearStorageData();
    return true;
  });

  ipcMain.handle('run-policy-check', () => runScheduledChecks());
  ipcMain.handle('update-rules', () => updateSharedData());
  ipcMain.handle('mark-change-reviewed', (_e, id) => {
    const changes = (store.get('policyChanges') || []).map((c) => (c.id === id ? { ...c, reviewed: true } : c));
    store.set('policyChanges', changes);
    return changes;
  });
  ipcMain.handle('open-external', (_e, url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); });

  ipcMain.handle('export-pdf', async (_e, { html, suggestedName }) => {
    const res = await dialog.showSaveDialog(mainWindow, { defaultPath: suggestedName || 'policy-report.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (res.canceled || !res.filePath) return null;
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
    try {
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      const pdf = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { marginType: 'default' } });
      fs.writeFileSync(res.filePath, pdf);
      return res.filePath;
    } finally {
      win.destroy();
    }
  });
}

// ---------- app lifecycle ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.whenReady().then(() => {
    const dir = app.getPath('userData');
    store = new JsonStore(dir, 'settings', { settings: DEFAULT_SETTINGS, apiKeyEnc: null, metaTokenEnc: null, youtubeKeyEnc: null, sourceState: {}, policyChanges: [], lastPolicyCheck: null, lastRulesCheck: null });
    store.set('settings', { ...DEFAULT_SETTINGS, ...store.get('settings') });
    historyStore = new JsonStore(dir, 'history', { items: [] });
    scansStore = new JsonStore(dir, 'scans', { items: [] });
    watchStore = new JsonStore(dir, 'watches', { items: [] });
    reloadData();
    monitor = new PolicyMonitor({
      BrowserWindow,
      store,
      snapshotDir: path.join(dir, 'policy-snapshots'),
      getSources,
      onChange: (change) => {
        notify('Policy page changed', `${change.name}: ${change.addedCount} lines added, ${change.removedCount} removed. Open the app to review.`);
        sendToRenderer('policy-changed', change);
      },
    });
    registerIpc();
    createTray();
    if (!process.argv.includes('--hidden')) createWindow();
    scheduleChecks();
  });
  app.on('before-quit', () => { quitting = true; });
  app.on('activate', showWindow);
  app.on('window-all-closed', () => {
    if (!store || !store.get('settings').runInBackground) app.quit();
  });
}

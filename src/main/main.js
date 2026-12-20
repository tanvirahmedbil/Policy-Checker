'use strict';
const { app, BrowserWindow, ipcMain, Notification, Tray, Menu, shell, dialog, safeStorage, nativeImage, session } = require('electron');
const fs = require('fs');
const path = require('path');
const { JsonStore } = require('./store');
const { analyze, mergeReports } = require('./analyzer');
const { aiReview } = require('./aiAnalyzer');
const { PolicyMonitor, fetchRemoteJson, isNewerVersion } = require('./policyMonitor');
const { detectSource } = require('./scanner/detect');
const { runScan } = require('./scanner');
const { BrowserScanner, ScanCancelled, downloadImage, PARTITION } = require('./scanner/browserScan');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const REMOTE_BASE = 'https://raw.githubusercontent.com/tanvirahmedbil/policy-checker/main/data';
const HOUR = 60 * 60 * 1000;

let mainWindow = null;
let tray = null;
let store;
let historyStore;
let scansStore;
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
  scheduleTimer = setInterval(maybeRunDueCheck, 15 * 60 * 1000);
  setTimeout(maybeRunDueCheck, 20 * 1000);
}
function maybeRunDueCheck() {
  const hours = Number(store.get('settings').checkIntervalHours) || 24;
  const last = store.get('lastPolicyCheck');
  const since = last ? Date.now() - new Date(last).getTime() : Infinity;
  // If every page failed last time (e.g. offline), retry after an hour instead of a full interval.
  const due = since >= hours * HOUR || (store.get('lastPolicyCheckAllFailed') && since >= HOUR);
  if (due) {
    runScheduledChecks().catch((e) => console.error('Scheduled check failed', e));
  }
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
      const size = fs.statSync(p).size;
      if (size > 5 * 1024 * 1024) return { name: path.basename(p), error: 'Image is over 5 MB; please resize it.' };
      return { name: path.basename(p), mediaType, data: fs.readFileSync(p).toString('base64') };
    });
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

  ipcMain.handle('start-scan', async (_e, { url, options }) => {
    if (activeScan) throw new Error('A scan is already running.');
    const source = detectSource(url || '');
    if (source.kind === 'invalid') throw new Error('That link does not look like a page that can be scanned.');
    const settings = store.get('settings');
    const apiKey = readApiKey();
    const scanner = new BrowserScanner({ BrowserWindow, parent: null, onEvent: (ev) => sendToRenderer('scan-event', ev) });
    activeScan = { scanner, cancelled: false };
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
        getImage: (imgUrl) => downloadImage(socialSession, imgUrl),
        onEvent: (ev) => sendToRenderer('scan-event', ev),
        isCancelled: () => activeScan && activeScan.cancelled,
      });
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
        ...result,
        posts: result.posts.map(({ error, ...p }) => (error ? { ...p, readError: error } : p)),
      };
      const scans = scansStore.get('items');
      scans.unshift(entry);
      scansStore.set('items', scans.slice(0, 50));
      if (entry.summary.violating) notify('Page scan finished', `${source.label}: ${entry.summary.violating} of ${entry.summary.total} posts need attention.`);
      return entry;
    } catch (err) {
      if (err instanceof ScanCancelled) throw new Error('Scan stopped before any posts were read.');
      throw err;
    } finally {
      scanner.close();
      activeScan = null;
    }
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

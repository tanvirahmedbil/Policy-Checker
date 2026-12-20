'use strict';
// Watches the official policy pages and the shared rule set for changes.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_SNAPSHOT_CHARS = 60000;

function normalizeText(text) {
  return String(text || '')
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0)
    // drop lines that change on every visit and are not policy content
    .filter((l) => !/^(cookie|accept all|reject all|sign in|log in|skip to|©|copyright)/i.test(l))
    .join('\n');
}

function hash(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

// Line-level diff: lines added and removed (order-insensitive, good enough to show what changed).
function lineDiff(oldText, newText, limit = 25) {
  const oldSet = new Set(oldText.split('\n'));
  const newSet = new Set(newText.split('\n'));
  const added = [...newSet].filter((l) => !oldSet.has(l));
  const removed = [...oldSet].filter((l) => !newSet.has(l));
  return {
    addedCount: added.length,
    removedCount: removed.length,
    added: added.slice(0, limit),
    removed: removed.slice(0, limit),
  };
}

// Loads a page in a hidden Chromium window so JavaScript-rendered pages (Meta) work.
async function fetchRenderedText(BrowserWindow, url, timeoutMs = 45000) {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { offscreen: true, javascript: true, sandbox: true, contextIsolation: true, partition: 'policy-fetch' },
  });
  try {
    await Promise.race([
      win.loadURL(url, { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36' }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out loading the page')), timeoutMs)),
    ]);
    await new Promise((r) => setTimeout(r, 2500)); // let client-side rendering finish
    const result = await win.webContents.executeJavaScript(
      `({ title: document.title, text: (document.querySelector('main') || document.body).innerText, finalUrl: location.href })`
    );
    return result;
  } finally {
    win.destroy();
  }
}

class PolicyMonitor {
  /**
   * @param {object} deps { BrowserWindow, store, snapshotDir, getSources, onChange, fetchImpl }
   */
  constructor(deps) {
    Object.assign(this, deps);
    fs.mkdirSync(this.snapshotDir, { recursive: true });
    this.running = false;
  }

  snapshotPath(id) { return path.join(this.snapshotDir, `${id.replace(/[^a-z0-9-_]/gi, '_')}.txt`); }

  readSnapshot(id) {
    try { return fs.readFileSync(this.snapshotPath(id), 'utf8'); } catch { return null; }
  }

  // Latest text of every page, for the AI reviewer.
  getSnapshots(maxCharsEach = 30000) {
    const state = this.store.get('sourceState') || {};
    return this.getSources()
      .map((s) => ({ ...s, text: this.readSnapshot(s.id), fetchedAt: state[s.id] && state[s.id].lastSuccess }))
      .filter((s) => s.text)
      .map((s) => ({ ...s, text: s.text.slice(0, maxCharsEach) }));
  }

  async checkAll(progress = () => {}) {
    if (this.running) return { skipped: true };
    this.running = true;
    const results = [];
    const state = this.store.get('sourceState') || {};
    const changes = this.store.get('policyChanges') || [];
    try {
      const sources = this.getSources();
      for (let i = 0; i < sources.length; i++) {
        const src = sources[i];
        progress({ index: i + 1, total: sources.length, name: src.name });
        const now = new Date().toISOString();
        const st = state[src.id] || {};
        try {
          const page = await fetchRenderedText(this.BrowserWindow, src.url);
          const text = normalizeText(page.text).slice(0, MAX_SNAPSHOT_CHARS);
          if (text.length < 300) throw new Error('Page loaded but had almost no readable text (it may have moved or need a login)');
          const h = hash(text);
          const previous = this.readSnapshot(src.id);
          if (st.hash && st.hash !== h && previous) {
            const diff = lineDiff(previous, text);
            if (diff.addedCount + diff.removedCount > 0) {
              const change = { id: `${src.id}-${Date.now()}`, sourceId: src.id, name: src.name, platform: src.platform, url: src.url, detectedAt: now, ...diff, reviewed: false };
              changes.unshift(change);
              this.onChange && this.onChange(change);
            }
          }
          fs.writeFileSync(this.snapshotPath(src.id), text);
          state[src.id] = { ...st, hash: h, lastChecked: now, lastSuccess: now, title: page.title, finalUrl: page.finalUrl, error: null, firstSeen: st.firstSeen || now };
          results.push({ id: src.id, ok: true });
        } catch (err) {
          state[src.id] = { ...st, lastChecked: now, error: err.message };
          results.push({ id: src.id, ok: false, error: err.message });
        }
      }
      this.store.set('sourceState', state);
      this.store.set('policyChanges', changes.slice(0, 200));
      this.store.set('lastPolicyCheck', new Date().toISOString());
      this.store.set('lastPolicyCheckAllFailed', results.length > 0 && results.every((r) => !r.ok));
      return { results };
    } finally {
      this.running = false;
    }
  }
}

// Downloads newer rules / source lists published in the project repository.
async function fetchRemoteJson(url, fetchImpl = fetch) {
  const res = await fetchImpl(url, { headers: { 'Cache-Control': 'no-cache' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// Versions look like "2026.12.20" (optionally more parts); compare numerically, part by part.
function isNewerVersion(remote, local) {
  const a = String(remote || '0').split('.').map((n) => parseInt(n, 10) || 0);
  const b = String(local || '0').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return false;
}

module.exports = { PolicyMonitor, normalizeText, lineDiff, hash, fetchRemoteJson, isNewerVersion };

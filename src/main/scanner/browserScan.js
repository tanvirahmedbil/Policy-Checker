'use strict';
// Reads posts from a page in a visible browser window, using the user's own login.
const X = require('./extractors');

const PARTITION = 'persist:social'; // keeps the user's social logins between scans
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const humanDelay = () => sleep(1500 + Math.random() * 1500); // gentle pace; avoids hammering the site

class ScanCancelled extends Error {}
class LoginRequiredError extends Error {}

class BrowserScanner {
  constructor({ BrowserWindow, parent, onEvent, background = false }) {
    this.BrowserWindow = BrowserWindow;
    this.background = background; // scheduled scans run in a hidden window
    this.parent = parent;
    this.onEvent = onEvent || (() => {});
    this.cancelled = false;
    this.win = null;
  }

  cancel() { this.cancelled = true; }
  check() { if (this.cancelled) throw new ScanCancelled('Scan stopped'); }

  open() {
    this.win = new this.BrowserWindow({
      show: !this.background,
      width: 1100,
      height: 900,
      title: 'Scan window — log in here if asked',
      parent: this.parent || undefined,
      webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    this.win.removeMenu();
    this.win.on('closed', () => { this.win = null; this.cancelled = true; });
  }

  close() { if (this.win && !this.win.isDestroyed()) this.win.destroy(); this.win = null; }

  async run(js) {
    this.check();
    if (!this.win) throw new ScanCancelled('Scan window was closed');
    return this.win.webContents.executeJavaScript(js, true);
  }

  async load(url) {
    this.check();
    try {
      await this.win.loadURL(url);
    } catch (err) {
      // Single-page apps often abort the first navigation while redirecting; that is fine.
      if (!/ERR_ABORTED/.test(String(err))) throw err;
    }
    await sleep(2500);
    await this.waitForLogin();
  }

  async waitForLogin() {
    if (!(await this.run(X.LOGIN_WALL))) return;
    // A background scan must not pop up a login window unexpectedly; ask the user to scan once by hand.
    if (this.background) throw new LoginRequiredError('Login needed. Open the app and press "Scan now" on this page once to log in.');
    this.onEvent({ type: 'login-required' });
    this.win.show();
    this.win.focus();
    const deadline = Date.now() + 5 * 60 * 1000;
    while (Date.now() < deadline) {
      await sleep(2000);
      if (!(await this.run(X.LOGIN_WALL))) {
        this.onEvent({ type: 'login-done' });
        await sleep(3000);
        return;
      }
    }
    throw new Error('Login was not completed within 5 minutes.');
  }

  // Scrolls and repeatedly reads the page until enough items are found or nothing new appears.
  async scrollCollect(extractJs, keyOf, max, beforeExtractJs) {
    const items = new Map();
    let stale = 0;
    for (let round = 0; round < 80 && items.size < max && stale < 4; round++) {
      let found;
      try {
        if (beforeExtractJs) { await this.run(beforeExtractJs); await sleep(700); }
        found = (await this.run(extractJs)) || [];
      } catch (err) {
        if (err instanceof ScanCancelled && items.size) break; // keep what we have
        throw err;
      }
      const before = items.size;
      for (const it of found) {
        const k = keyOf(it);
        if (k && !items.has(k)) items.set(k, it);
        else if (k && typeof it === 'object' && it.caption && (items.get(k).caption || '').length < it.caption.length) items.set(k, it);
      }
      stale = items.size === before ? stale + 1 : 0;
      this.onEvent({ type: 'progress', stage: 'collect', found: Math.min(items.size, max), max });
      if (items.size >= max || this.cancelled) break;
      await this.run('window.scrollBy(0, Math.round(window.innerHeight * 1.6))').catch(() => {});
      await humanDelay();
    }
    return [...items.values()].slice(0, max);
  }

  async visitEach(urls, extractJs) {
    const posts = [];
    for (let i = 0; i < urls.length; i++) {
      this.onEvent({ type: 'progress', stage: 'read', index: i + 1, total: urls.length });
      try {
        await this.load(urls[i]);
        const data = await this.run(extractJs);
        posts.push({ url: urls[i], ...data });
      } catch (err) {
        if (err instanceof ScanCancelled) break; // return the posts read so far
        posts.push({ url: urls[i], caption: '', imageUrl: '', error: err.message });
      }
      await humanDelay();
    }
    return posts;
  }

  /** @returns {Promise<Array<{url, caption, imageUrl, date, error?}>>} */
  async scan(source, max) {
    this.open();
    try {
      await this.load(source.url);
      // Every branch must `return await` so the window stays open until reading finishes.
      switch (source.kind) {
        case 'facebook-page':
        case 'facebook-post': {
          const key = (p) => p.url || p.caption.slice(0, 120);
          return await this.scrollCollect(X.FB_EXTRACT, key, source.kind === 'facebook-post' ? 1 : max, X.FB_EXPAND);
        }
        case 'instagram-profile': {
          const links = await this.scrollCollect(X.IG_COLLECT_LINKS, (u) => u, max);
          return await this.visitEach(links, X.IG_POST);
        }
        case 'instagram-post':
          return [{ url: source.url, ...(await this.run(X.IG_POST)) }];
        case 'youtube-channel': {
          const links = await this.scrollCollect(X.YT_COLLECT_LINKS, (u) => u, max);
          return await this.visitEach(links, X.YT_VIDEO);
        }
        case 'youtube-video':
          return [{ url: source.url, ...(await this.run(X.YT_VIDEO)) }];
        case 'meta-ad-library':
          return await this.scrollCollect(X.AD_LIBRARY_EXTRACT, (p) => p.url, max);
        default:
          return await this.run(X.WEBSITE_EXTRACT);
      }
    } finally {
      this.close();
    }
  }
}

// Downloads an image through the same logged-in session so the AI can look at it.
// `normalize(buf, type)` (optional) shrinks big images; without it images over 5 MB are skipped.
async function downloadImage(session, url, { normalize = null, maxRawBytes = 25 * 1024 * 1024 } = {}) {
  if (!url || !/^https?:/.test(url)) return null;
  const res = await session.fetch(url);
  if (!res.ok) return null;
  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(type)) return null;
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > maxRawBytes) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (normalize) return normalize(buf, type);
  if (buf.length > 5 * 1024 * 1024) return null;
  return { mediaType: type, data: buf.toString('base64') };
}

module.exports = { BrowserScanner, ScanCancelled, LoginRequiredError, downloadImage, PARTITION };

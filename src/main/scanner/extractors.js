'use strict';
// Scripts run inside the scan browser window to read posts from the page as the user sees it.
// Social sites change their page structure often; each script tries several ways to find content.

const FB_EXPAND = `(() => {
  let n = 0;
  document.querySelectorAll('[role="article"] div[role="button"], [role="article"] span[role="button"]').forEach((b) => {
    const t = (b.innerText || '').trim();
    if (/^(see more|ver más|voir plus|mehr ansehen|vedi altro|ver mais|عرض المزيد)$/i.test(t)) { b.click(); n++; }
  });
  return n;
})()`;

const FB_EXTRACT = `(() => {
  const UI = /^(like|comment|share|send|follow|reply|most relevant|all reactions:?|write a comment.*|see translation|\\d+[kKmM]?|\\d+ (comments?|shares?)|·)$/i;
  const out = [];
  document.querySelectorAll('[role="article"]').forEach((a) => {
    if (a.parentElement && a.parentElement.closest('[role="article"]')) return; // comments are nested articles
    const msg = a.querySelector('[data-ad-preview="message"], [data-ad-comet-preview="message"], [data-testid="post_message"]');
    let text = msg ? msg.innerText : '';
    if (!text) {
      text = (a.innerText || '').split('\\n').map((l) => l.trim()).filter((l) => l && !UI.test(l)).slice(2).join('\\n');
    }
    const hrefs = [...a.querySelectorAll('a[href]')].map((x) => x.href);
    let link = hrefs.find((h) => /\\/(posts|videos|reel|photos|permalink)\\/|story_fbid=|[?&]fbid=/.test(h)) || '';
    link = link.replace(/([?&])(__cft__|__tn__|comment_id|notif_id|ref)[^&]*/g, '$1').replace(/[?&]+$/, '');
    const img = [...a.querySelectorAll('img')].find((i) => i.naturalWidth >= 200 && i.naturalHeight >= 150);
    const timeEl = a.querySelector('a[href*="/posts/"] span, abbr[data-utime]');
    out.push({ url: link, caption: text.trim(), imageUrl: img ? img.src : '', date: timeEl ? timeEl.innerText : '' });
  });
  return out.filter((p) => p.caption || p.imageUrl);
})()`;

const IG_COLLECT_LINKS = `(() => [...new Set([...document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')]
  .map((a) => { const m = a.href.match(/instagram\\.com\\/(?:[^/]+\\/)?(p|reel)\\/([^/?#]+)/); return m ? 'https://www.instagram.com/' + m[1] + '/' + m[2] + '/' : null; })
  .filter(Boolean))])()`;

const IG_POST = `(() => {
  const meta = (n) => (document.querySelector('meta[property="' + n + '"]') || document.querySelector('meta[name="' + n + '"]') || {}).content || '';
  const desc = meta('og:description') || meta('description');
  let caption = '';
  const m = desc.match(/:\\s*["\\u201c]([\\s\\S]*)["\\u201d]\\s*\\.?\\s*$/);
  if (m) caption = m[1];
  if (!caption) { const h1 = document.querySelector('article h1, h1'); caption = h1 ? h1.innerText : ''; }
  if (!caption) caption = desc;
  const t = document.querySelector('time[datetime]');
  return { caption: caption.trim(), imageUrl: meta('og:image'), date: t ? t.getAttribute('datetime') : '' };
})()`;

const YT_COLLECT_LINKS = `(() => [...new Set([...document.querySelectorAll('a#video-title-link, a#video-title, a#thumbnail, ytd-rich-grid-media a[href*="watch"], a[href*="/shorts/"]')]
  .map((a) => a.href).filter((h) => /watch\\?v=|\\/shorts\\//.test(h)).map((h) => h.split('&')[0]))])()`;

const YT_VIDEO = `(async () => {
  const pr = window.ytInitialPlayerResponse || {};
  const d = pr.videoDetails || {};
  const meta = (n) => (document.querySelector('meta[property="' + n + '"]') || document.querySelector('meta[name="' + n + '"]') || {}).content || '';
  const title = d.title || meta('og:title') || document.title;
  const description = d.shortDescription || meta('og:description') || meta('description');
  const micro = pr.microformat && pr.microformat.playerMicroformatRenderer;
  // Spoken words: read the video's caption track (uploaded captions first, then auto-generated). Best effort.
  let transcript = '';
  try {
    const tracks = (((pr.captions || {}).playerCaptionsTracklistRenderer || {}).captionTracks) || [];
    const track = tracks.find((t) => t.kind !== 'asr') || tracks[0];
    if (track && track.baseUrl) {
      const res = await fetch(track.baseUrl + '&fmt=json3', { credentials: 'include' });
      const json = await res.json();
      transcript = (json.events || []).map((e) => (e.segs || []).map((x) => x.utf8).join('')).join(' ').replace(/\\s+/g, ' ').trim().slice(0, 15000);
    }
  } catch (e) { /* no captions available */ }
  let caption = (title + '\\n\\n' + description).trim();
  if (transcript) caption += '\\n\\nSpoken in the video (captions):\\n' + transcript;
  return { caption, imageUrl: meta('og:image'), date: micro ? micro.publishDate || '' : '', hasTranscript: Boolean(transcript) };
})()`;

// Meta Ad Library: each ad card shows "Library ID: …". Climb from that label to the card.
const AD_LIBRARY_EXTRACT = `(() => {
  const out = [];
  const seen = new Set();
  const labels = [...document.querySelectorAll('span, div')].filter((e) => e.childElementCount === 0 && /^Library ID:?\\s*\\d+/.test((e.innerText || '').trim()));
  for (const label of labels) {
    const id = (label.innerText.match(/\\d+/) || [''])[0];
    if (!id || seen.has(id)) continue;
    let card = label;
    for (let i = 0; i < 12 && card.parentElement; i++) {
      card = card.parentElement;
      if ((card.innerText || '').includes('Sponsored') && card.querySelector('img')) break;
    }
    seen.add(id);
    const text = card.innerText || '';
    const idx = text.indexOf('Sponsored');
    const body = (idx >= 0 ? text.slice(idx + 9) : text).split('\\n').map((l) => l.trim()).filter((l) => l && !/^(see ad details|see summary details|learn more|book now|sign up|send message|contact us|shop now|0:00 \\/)/i.test(l)).join('\\n');
    const img = [...card.querySelectorAll('img')].find((i) => i.naturalWidth >= 200);
    out.push({ url: 'https://www.facebook.com/ads/library/?id=' + id, caption: body.trim(), imageUrl: img ? img.src : '', date: ((text.match(/Started running on ([^\\n]+)/) || [])[1] || '') });
  }
  return out;
})()`;

const WEBSITE_EXTRACT = `(() => {
  const main = document.querySelector('main') || document.body;
  const meta = (n) => (document.querySelector('meta[property="' + n + '"]') || document.querySelector('meta[name="' + n + '"]') || {}).content || '';
  return [{ url: location.href, caption: (document.title + '\\n' + meta('description') + '\\n\\n' + main.innerText).slice(0, 20000).trim(), imageUrl: meta('og:image'), date: '' }];
})()`;

const LOGIN_WALL = `(() => /\\/login|\\/accounts\\/login|checkpoint/.test(location.pathname) || !!document.querySelector('input[name="pass"], input[name="password"]'))()`;

module.exports = { FB_EXPAND, FB_EXTRACT, IG_COLLECT_LINKS, IG_POST, YT_COLLECT_LINKS, YT_VIDEO, AD_LIBRARY_EXTRACT, WEBSITE_EXTRACT, LOGIN_WALL };

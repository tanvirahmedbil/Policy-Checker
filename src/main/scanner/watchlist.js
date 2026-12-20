'use strict';
// Watched pages: when each is due, and which scanned posts are new since the last scan.
const crypto = require('crypto');

const HOUR = 60 * 60 * 1000;
const MAX_SEEN = 3000;

// Stable identity for a post: its link, or a hash of its caption when there is no link.
// byContent: for web pages (one "post" per URL), a changed page counts as a new post.
function postKey(post, byContent = false) {
  if (post.url && !byContent) return 'u:' + post.url.replace(/[?#].*$/, (q) => (/story_fbid|fbid|[?&]v=|[?&]id=/.test(q) ? q : '')).replace(/\/$/, '');
  return 'c:' + crypto.createHash('sha1').update((post.url || '') + '|' + (post.caption || '').trim().slice(0, byContent ? 20000 : 500)).digest('hex');
}

/**
 * Flags posts not seen before. On the first scan of a page (no baseline) nothing is "new".
 * @returns {{ posts, newRisky: number, newTotal: number, seenKeys: string[] }}
 */
function markNewPosts(posts, seenKeys, { byContent = false } = {}) {
  const hasBaseline = Array.isArray(seenKeys) && seenKeys.length > 0;
  const seen = new Set(seenKeys || []);
  let newRisky = 0;
  let newTotal = 0;
  const marked = posts.map((p) => {
    const key = postKey(p, byContent);
    const isNew = hasBaseline && !seen.has(key);
    if (isNew) {
      newTotal++;
      if (p.report && p.report.overall !== 'none') newRisky++;
    }
    return { ...p, key, isNew };
  });
  const keys = [...marked.map((p) => p.key), ...(seenKeys || [])];
  return { posts: marked, newRisky, newTotal, seenKeys: [...new Set(keys)].slice(0, MAX_SEEN) };
}

function isDue(watch, now = Date.now()) {
  if (watch.paused) return false;
  const interval = (Number(watch.intervalHours) || 168) * HOUR;
  if (!watch.lastScanAt) return true;
  const since = now - new Date(watch.lastScanAt).getTime();
  // After a failure, retry sooner (in 2 hours) rather than waiting a full interval.
  if (watch.lastError) return since >= Math.min(interval, 2 * HOUR);
  return since >= interval;
}

function nextDueAt(watch) {
  if (watch.paused) return null;
  if (!watch.lastScanAt) return new Date().toISOString();
  const interval = (Number(watch.intervalHours) || 168) * HOUR;
  const wait = watch.lastError ? Math.min(interval, 2 * HOUR) : interval;
  return new Date(new Date(watch.lastScanAt).getTime() + wait).toISOString();
}

module.exports = { postKey, markNewPosts, isDue, nextDueAt };

'use strict';
// Runs a page scan: gets the posts (API or browser), then checks each caption (and image, with AI).
const { analyze, mergeReports, summarize, severityRank, maxSeverity } = require('../analyzer');
const apis = require('./apis');

function chooseMethod(source, requested, creds) {
  if (requested === 'browser') return 'browser';
  const apiPossible = {
    'facebook-page': Boolean(creds.metaToken),
    'instagram-profile': Boolean(creds.metaToken),
    'youtube-channel': Boolean(creds.youtubeKey),
    'youtube-video': Boolean(creds.youtubeKey),
  }[source.kind];
  if (requested === 'api') {
    if (!apiPossible) throw new Error(apiHelp(source));
    return 'api';
  }
  return apiPossible ? 'api' : 'browser';
}

function apiHelp(source) {
  if (/youtube/.test(source.kind)) return 'API scan for YouTube needs a YouTube Data API key (Settings > Page scanning).';
  if (/facebook-page|instagram-profile/.test(source.kind)) return 'API scan for Facebook / Instagram needs a Meta access token (Settings > Page scanning).';
  return 'This kind of link can only be scanned with the browser method.';
}

async function fetchViaApi(source, max, creds, fetchImpl) {
  const version = creds.graphVersion || 'v23.0';
  switch (source.kind) {
    case 'facebook-page': return apis.fetchFacebookPagePosts({ pageRef: source.pageRef, token: creds.metaToken, version, max, fetchImpl });
    case 'instagram-profile': return apis.fetchInstagramPosts({ username: source.username, token: creds.metaToken, version, max, fetchImpl });
    case 'youtube-channel': return apis.fetchYouTubeVideos({ channel: source.channel, apiKey: creds.youtubeKey, max, fetchImpl });
    case 'youtube-video': return apis.fetchYouTubeVideo({ videoId: source.videoId, apiKey: creds.youtubeKey, fetchImpl });
    default: throw new Error(apiHelp(source));
  }
}

function summarizeScan(posts) {
  const counts = { none: 0, low: 0, medium: 0, high: 0, danger: 0 };
  for (const p of posts) counts[p.report ? p.report.overall : 'none']++;
  const violating = posts.filter((p) => p.report && p.report.overall !== 'none').length;
  return { total: posts.length, violating, counts, overall: maxSeverity(posts.map((p) => (p.report ? p.report.overall : 'none'))) };
}

/**
 * deps: { ruleset, browserScan(source, max) -> posts, fetchImpl, aiReview, getImage(url) -> {mediaType,data}|null, onEvent, isCancelled }
 * options: { region, method, maxPosts, useAi, contentType, aiSettings, policySnapshots }
 */
async function runScan(source, options, creds, deps) {
  const max = Math.max(1, Math.min(100, Number(options.maxPosts) || 25));
  const method = chooseMethod(source, options.method || 'auto', creds);
  const emit = deps.onEvent || (() => {});
  emit({ type: 'progress', stage: 'start', method });

  let raw = method === 'api' ? await fetchViaApi(source, max, creds, deps.fetchImpl || fetch) : await deps.browserScan(source, max);
  raw = (raw || []).filter((p) => p && (p.caption || p.imageUrl || p.error));

  const contentType = options.contentType || source.contentType || 'post';
  const platform = source.platform || 'both';
  const posts = [];
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    const cancelled = Boolean(deps.isCancelled && deps.isCancelled()); // after Stop: still run the instant rule checks, skip AI
    emit({ type: 'progress', stage: 'check', index: i + 1, total: raw.length });
    const input = { text: p.caption || '', platform, contentType, region: options.region, imageFlags: [], adSettings: null };
    let report = analyze(input, deps.ruleset);
    let aiError = null;
    if (options.useAi && !cancelled && deps.aiReview && (p.caption || p.imageUrl)) {
      try {
        const img = p.imageUrl && deps.getImage ? await deps.getImage(p.imageUrl).catch(() => null) : null;
        const ai = await deps.aiReview({ ...options.aiSettings, input, ruleset: deps.ruleset, policySnapshots: options.policySnapshots || [], images: img ? [img] : [] });
        report = mergeReports(report, ai);
      } catch (err) {
        aiError = err.message || String(err);
      }
    }
    posts.push({ ...p, index: i + 1, report, aiError });
  }

  posts.sort((a, b) => severityRank(b.report.overall) - severityRank(a.report.overall) || b.report.score - a.report.score);
  return { method, contentType, platform, posts, summary: summarizeScan(posts) };
}

module.exports = { runScan, chooseMethod, summarizeScan, summarize, fetchViaApi };

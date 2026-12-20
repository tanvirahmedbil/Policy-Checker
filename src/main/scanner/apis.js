'use strict';
// Official API readers. More reliable than browser scanning and within each platform's terms.

class ApiError extends Error {}

async function getJson(url, fetchImpl) {
  const res = await fetchImpl(url);
  let body;
  try { body = await res.json(); } catch { body = {}; }
  if (!res.ok || body.error) {
    const msg = (body.error && (body.error.message || body.error.status)) || `HTTP ${res.status}`;
    throw new ApiError(msg);
  }
  return body;
}

// ---------- Meta Graph API ----------
// Token: a Facebook user or Page access token from a Meta developer app with
// pages_read_engagement / pages_show_list (Facebook) and instagram_basic (Instagram).
function graphUrl(version, path, params) {
  const u = new URL(`https://graph.facebook.com/${version}/${path.replace(/^\//, '')}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

async function listMetaAccounts({ token, version, fetchImpl }) {
  try {
    const res = await getJson(graphUrl(version, 'me/accounts', {
      fields: 'id,name,username,access_token,instagram_business_account{id,username}', limit: '100', access_token: token,
    }), fetchImpl);
    return res.data || [];
  } catch (err) {
    if (/(nonexisting field|accounts).*page/i.test(err.message)) return []; // token is a Page token, not a user token
    throw err;
  }
}

async function collectPages(firstUrl, max, fetchImpl, pick) {
  const out = [];
  let next = firstUrl;
  while (next && out.length < max) {
    const res = await getJson(next, fetchImpl);
    const container = pick ? pick(res) : res;
    out.push(...((container && container.data) || []));
    next = container && container.paging && container.paging.next;
  }
  return out.slice(0, max);
}

async function fetchFacebookPagePosts({ pageRef, token, version = 'v23.0', max = 50, fetchImpl = fetch }) {
  const accounts = await listMetaAccounts({ token, version, fetchImpl });
  const ref = String(pageRef).toLowerCase();
  const managed = accounts.find((a) => a.id === pageRef || (a.username || '').toLowerCase() === ref || (a.name || '').toLowerCase() === ref);
  const pageToken = managed ? managed.access_token : token;
  const pageId = managed ? managed.id : (await getJson(graphUrl(version, pageRef, { fields: 'id,name', access_token: pageToken }), fetchImpl)).id;
  const posts = await collectPages(graphUrl(version, `${pageId}/posts`, {
    fields: 'id,message,created_time,permalink_url,full_picture', limit: String(Math.min(100, max)), access_token: pageToken,
  }), max, fetchImpl);
  return posts.map((p) => ({ url: p.permalink_url || `https://www.facebook.com/${p.id}`, caption: p.message || '', imageUrl: p.full_picture || '', date: p.created_time || '' }));
}

const IG_FIELDS = 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp';

async function fetchInstagramPosts({ username, token, version = 'v23.0', max = 50, fetchImpl = fetch }) {
  const accounts = await listMetaAccounts({ token, version, fetchImpl });
  const igAccounts = accounts.filter((a) => a.instagram_business_account).map((a) => ({ ...a.instagram_business_account, pageToken: a.access_token }));
  const own = igAccounts.find((a) => (a.username || '').toLowerCase() === username.toLowerCase());
  const mapMedia = (m) => ({ url: m.permalink, caption: m.caption || '', imageUrl: m.media_type === 'VIDEO' ? (m.thumbnail_url || '') : (m.media_url || ''), date: m.timestamp || '' });
  if (own) {
    const media = await collectPages(graphUrl(version, `${own.id}/media`, { fields: IG_FIELDS, limit: String(Math.min(100, max)), access_token: token }), max, fetchImpl);
    return media.map(mapMedia);
  }
  if (!igAccounts.length) throw new ApiError('No Instagram business account is connected to this token, so other accounts cannot be looked up.');
  // Business Discovery: read another business/creator account's public posts.
  const via = igAccounts[0];
  const res = await getJson(graphUrl(version, via.id, {
    fields: `business_discovery.username(${username}){username,media.limit(${Math.min(100, max)}){caption,media_type,media_url,thumbnail_url,permalink,timestamp}}`,
    access_token: token,
  }), fetchImpl);
  const media = (res.business_discovery && res.business_discovery.media && res.business_discovery.media.data) || [];
  return media.slice(0, max).map(mapMedia);
}

// ---------- YouTube Data API v3 ----------
async function fetchYouTubeVideos({ channel, apiKey, max = 50, fetchImpl = fetch }) {
  const base = 'https://www.googleapis.com/youtube/v3';
  const q = (path, params) => `${base}/${path}?${new URLSearchParams({ ...params, key: apiKey })}`;
  const params = { part: 'contentDetails' };
  if (channel.id) params.id = channel.id;
  else if (channel.handle) params.forHandle = channel.handle;
  else params.forUsername = channel.legacy;
  const ch = await getJson(q('channels', params), fetchImpl);
  const uploads = ch.items && ch.items[0] && ch.items[0].contentDetails.relatedPlaylists.uploads;
  if (!uploads) throw new ApiError('Channel not found.');
  const out = [];
  let pageToken = '';
  while (out.length < max) {
    const res = await getJson(q('playlistItems', { part: 'snippet', playlistId: uploads, maxResults: String(Math.min(50, max - out.length)), ...(pageToken ? { pageToken } : {}) }), fetchImpl);
    for (const it of res.items || []) {
      const s = it.snippet;
      const thumbs = s.thumbnails || {};
      out.push({
        url: `https://www.youtube.com/watch?v=${s.resourceId.videoId}`,
        caption: `${s.title}\n\n${s.description || ''}`.trim(),
        imageUrl: (thumbs.high || thumbs.medium || thumbs.default || {}).url || '',
        date: s.publishedAt || '',
      });
    }
    pageToken = res.nextPageToken;
    if (!pageToken) break;
  }
  return out.slice(0, max);
}

async function fetchYouTubeVideo({ videoId, apiKey, fetchImpl = fetch }) {
  const res = await getJson(`https://www.googleapis.com/youtube/v3/videos?${new URLSearchParams({ part: 'snippet', id: videoId, key: apiKey })}`, fetchImpl);
  const s = res.items && res.items[0] && res.items[0].snippet;
  if (!s) throw new ApiError('Video not found.');
  return [{ url: `https://www.youtube.com/watch?v=${videoId}`, caption: `${s.title}\n\n${s.description || ''}`.trim(), imageUrl: ((s.thumbnails || {}).high || {}).url || '', date: s.publishedAt || '' }];
}

module.exports = { fetchFacebookPagePosts, fetchInstagramPosts, fetchYouTubeVideos, fetchYouTubeVideo, listMetaAccounts, ApiError };

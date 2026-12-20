'use strict';
const test = require('node:test');
const assert = require('node:assert');
const ruleset = require('../data/rules.json');
const { detectSource } = require('../src/main/scanner/detect');
const { runScan, chooseMethod } = require('../src/main/scanner');
const apis = require('../src/main/scanner/apis');

test('detects Facebook, Instagram, YouTube, Ad Library and websites', () => {
  assert.equal(detectSource('https://www.facebook.com/GlowClinicLondon').kind, 'facebook-page');
  assert.equal(detectSource('facebook.com/GlowClinicLondon/').pageRef, 'GlowClinicLondon');
  assert.equal(detectSource('https://www.facebook.com/profile.php?id=1000123').pageRef, '1000123');
  assert.equal(detectSource('https://www.facebook.com/GlowClinic/posts/pfbid0abc').kind, 'facebook-post');
  assert.equal(detectSource('https://www.facebook.com/ads/library/?view_all_page_id=123').kind, 'meta-ad-library');
  assert.equal(detectSource('https://www.facebook.com/ads/library/?view_all_page_id=123').contentType, 'ad');
  const ig = detectSource('https://instagram.com/GlowClinic?igsh=xyz');
  assert.deepEqual([ig.kind, ig.username, ig.url], ['instagram-profile', 'glowclinic', 'https://www.instagram.com/GlowClinic/']);
  assert.equal(detectSource('https://www.instagram.com/reels/C123abc/').url, 'https://www.instagram.com/reel/C123abc/');
  assert.equal(detectSource('https://www.youtube.com/@glowclinic').url, 'https://www.youtube.com/@glowclinic/videos');
  assert.deepEqual(detectSource('https://www.youtube.com/@glowclinic/shorts').channel, { handle: '@glowclinic' });
  assert.equal(detectSource('https://youtu.be/abc123').videoId, 'abc123');
  assert.equal(detectSource('https://www.youtube.com/channel/UCxyz').channel.id, 'UCxyz');
  assert.equal(detectSource('https://glowclinic.co.uk/botox').kind, 'website');
  assert.equal(detectSource('not a url at all ::').kind, 'invalid');
});

test('chooseMethod prefers the API only when credentials exist', () => {
  const fb = detectSource('https://facebook.com/x');
  assert.equal(chooseMethod(fb, 'auto', {}), 'browser');
  assert.equal(chooseMethod(fb, 'auto', { metaToken: 't' }), 'api');
  assert.equal(chooseMethod(fb, 'browser', { metaToken: 't' }), 'browser');
  assert.throws(() => chooseMethod(fb, 'api', {}), /Meta access token/);
  assert.throws(() => chooseMethod(detectSource('https://facebook.com/ads/library/?id=1'), 'api', { metaToken: 't' }), /browser method/);
});

test('browser scan results are rule-checked and sorted worst first', async () => {
  const source = detectSource('https://www.instagram.com/glowclinic/');
  const result = await runScan(source, { region: 'UK', maxPosts: 10 }, {}, {
    ruleset,
    browserScan: async () => [
      { url: 'u1', caption: 'Our new clinic opening hours are 9-5.' },
      { url: 'u2', caption: 'Botox 50% off today only! #botox' },
      { url: 'u3', caption: 'Amazing before and after of lip filler' },
      { url: 'u4', caption: '', imageUrl: '' }, // empty -> dropped
    ],
  });
  assert.equal(result.method, 'browser');
  assert.equal(result.posts.length, 3);
  assert.equal(result.posts[0].url, 'u2');
  assert.equal(result.posts[0].report.overall, 'danger'); // POM named in UK
  assert.equal(result.posts[2].report.overall, 'none');
  assert.deepEqual([result.summary.total, result.summary.violating], [3, 2]);
});

test('AI review runs per post when enabled and failures are recorded, not thrown', async () => {
  let calls = 0;
  const result = await runScan(detectSource('https://facebook.com/x'), { maxPosts: 5, useAi: true, aiSettings: { apiKey: 'k' } }, {}, {
    ruleset,
    browserScan: async () => [{ url: 'a', caption: 'hello', imageUrl: 'https://img/1.jpg' }, { url: 'b', caption: 'world' }],
    getImage: async () => ({ mediaType: 'image/jpeg', data: 'AAAA' }),
    aiReview: async (opts) => {
      calls++;
      if (opts.input.text === 'world') throw new Error('rate limited');
      assert.equal(opts.images.length, 1);
      return { overall: 'medium', summary: 'Image shows a zoomed body part', notes: [], findings: [{ source: 'ai', id: 'ai-0', title: 'Body close-up', platform: 'meta', severity: 'medium', evidence: ['image'] }] };
    },
  });
  assert.equal(calls, 2);
  const a = result.posts.find((p) => p.url === 'a');
  const b = result.posts.find((p) => p.url === 'b');
  assert.equal(a.report.overall, 'medium');
  assert.equal(b.aiError, 'rate limited');
});

// ---------- API readers with a fake fetch ----------
function fakeFetch(routes) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    const u = new URL(url);
    const key = Object.keys(routes).find((k) => u.pathname.endsWith(k));
    const body = key ? routes[key](u) : { error: { message: 'not found: ' + u.pathname } };
    return { ok: !body.error, status: body.error ? 400 : 200, json: async () => body };
  };
  impl.calls = calls;
  return impl;
}

test('Facebook API: uses the managed Page token and follows paging', async () => {
  const fetchImpl = fakeFetch({
    '/me/accounts': () => ({ data: [{ id: '42', name: 'Glow Clinic', username: 'glowclinic', access_token: 'PAGE_TOKEN' }] }),
    '/42/posts': (u) => (u.searchParams.get('after')
      ? { data: [{ id: '42_2', message: 'Second', permalink_url: 'p2' }] }
      : { data: [{ id: '42_1', message: 'Botox offer', permalink_url: 'p1', full_picture: 'img1' }], paging: { next: 'https://graph.facebook.com/v23.0/42/posts?after=x&access_token=PAGE_TOKEN' } }),
  });
  const posts = await apis.fetchFacebookPagePosts({ pageRef: 'GlowClinic', token: 'USER', max: 10, fetchImpl });
  assert.deepEqual(posts.map((p) => p.caption), ['Botox offer', 'Second']);
  assert.equal(posts[0].imageUrl, 'img1');
  assert.ok(fetchImpl.calls[1].includes('access_token=PAGE_TOKEN'));
});

test('Instagram API: own account uses /media, other accounts use Business Discovery', async () => {
  const routes = {
    '/me/accounts': () => ({ data: [{ id: '42', access_token: 'PT', instagram_business_account: { id: '1784', username: 'glowclinic' } }] }),
    '/1784/media': () => ({ data: [{ caption: 'Lip filler results', media_type: 'IMAGE', media_url: 'm1', permalink: 'ig1', timestamp: 't' }] }),
    '/1784': (u) => {
      assert.match(u.searchParams.get('fields'), /business_discovery\.username\(otherclinic\)/);
      return { business_discovery: { media: { data: [{ caption: 'Skinny jabs', media_type: 'VIDEO', thumbnail_url: 'th', permalink: 'ig2' }] } } };
    },
  };
  const own = await apis.fetchInstagramPosts({ username: 'GlowClinic', token: 'U', fetchImpl: fakeFetch(routes) });
  assert.deepEqual([own[0].caption, own[0].imageUrl], ['Lip filler results', 'm1']);
  const other = await apis.fetchInstagramPosts({ username: 'otherclinic', token: 'U', fetchImpl: fakeFetch(routes) });
  assert.deepEqual([other[0].caption, other[0].imageUrl], ['Skinny jabs', 'th']);
});

test('YouTube API: resolves handle to uploads playlist', async () => {
  const fetchImpl = fakeFetch({
    '/channels': (u) => { assert.equal(u.searchParams.get('forHandle'), '@glow'); return { items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU1' } } }] }; },
    '/playlistItems': () => ({ items: [{ snippet: { title: 'Botox explained', description: 'Book now', resourceId: { videoId: 'v1' }, thumbnails: { high: { url: 'th1' } }, publishedAt: 'd' } }] }),
  });
  const vids = await apis.fetchYouTubeVideos({ channel: { handle: '@glow' }, apiKey: 'K', max: 5, fetchImpl });
  assert.deepEqual([vids[0].url, vids[0].caption], ['https://www.youtube.com/watch?v=v1', 'Botox explained\n\nBook now']);
});

test('API errors surface the platform message', async () => {
  const fetchImpl = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'Invalid OAuth access token.' } }) });
  await assert.rejects(apis.fetchYouTubeVideos({ channel: { id: 'x' }, apiKey: 'bad', fetchImpl }), /Invalid OAuth/);
});

// ---------- watch list ----------
const { postKey, markNewPosts, isDue, nextDueAt } = require('../src/main/scanner/watchlist');

test('postKey ignores tracking params but keeps identifying ones', () => {
  assert.equal(postKey({ url: 'https://www.instagram.com/p/ABC/?igsh=1' }), postKey({ url: 'https://www.instagram.com/p/ABC/' }));
  assert.notEqual(postKey({ url: 'https://www.facebook.com/permalink.php?story_fbid=1' }), postKey({ url: 'https://www.facebook.com/permalink.php?story_fbid=2' }));
  assert.equal(postKey({ caption: 'Hello' }), postKey({ caption: ' Hello ' }));
});

test('first scan sets a baseline; later scans flag only new posts', () => {
  const risky = { overall: 'high' };
  const clean = { overall: 'none' };
  const first = markNewPosts([{ url: 'a', report: risky }, { url: 'b', report: clean }], []);
  assert.equal(first.newRisky, 0);
  assert.ok(first.posts.every((p) => !p.isNew));
  const second = markNewPosts([{ url: 'c', report: risky }, { url: 'd', report: clean }, { url: 'a', report: risky }], first.seenKeys);
  assert.deepEqual([second.newTotal, second.newRisky], [2, 1]);
  assert.deepEqual(second.posts.filter((p) => p.isNew).map((p) => p.url), ['c', 'd']);
  assert.equal(second.seenKeys.length, 4);
});

test('isDue respects interval, pause and quicker retry after errors', () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const h = (n) => new Date(now - n * 3600e3).toISOString();
  assert.ok(isDue({ intervalHours: 24 }, now));
  assert.ok(!isDue({ intervalHours: 24, lastScanAt: h(5) }, now));
  assert.ok(isDue({ intervalHours: 24, lastScanAt: h(25) }, now));
  assert.ok(!isDue({ intervalHours: 24, lastScanAt: h(25), paused: true }, now));
  assert.ok(isDue({ intervalHours: 168, lastScanAt: h(3), lastError: 'offline' }, now));
  assert.equal(nextDueAt({ intervalHours: 24, lastScanAt: h(5) }), new Date(now + 19 * 3600e3).toISOString());
});

test('web pages: a changed page counts as new, an unchanged one does not', () => {
  const r = { overall: 'high' };
  const base = markNewPosts([{ url: 'https://clinic.com/', caption: 'v1', report: r }], [], { byContent: true });
  const same = markNewPosts([{ url: 'https://clinic.com/', caption: 'v1', report: r }], base.seenKeys, { byContent: true });
  const changed = markNewPosts([{ url: 'https://clinic.com/', caption: 'v2 Botox', report: r }], base.seenKeys, { byContent: true });
  assert.equal(same.newRisky, 0);
  assert.equal(changed.newRisky, 1);
});

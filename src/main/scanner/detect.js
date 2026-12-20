'use strict';
// Works out what kind of page a link points to.

function detectSource(rawUrl) {
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`);
  } catch {
    return { kind: 'invalid' };
  }
  const host = url.hostname.replace(/^(www|m|mobile|web)\./, '').toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);
  const href = url.toString();

  if (host === 'facebook.com' || host === 'fb.com') {
    if (parts[0] === 'ads' && parts[1] === 'library') return { kind: 'meta-ad-library', platform: 'meta', contentType: 'ad', url: href, label: 'Meta Ad Library' };
    const isSinglePost = /\/(posts|videos|reel|photos|permalink)\//.test(url.pathname) || url.searchParams.has('story_fbid') || url.searchParams.has('fbid');
    if (isSinglePost) return { kind: 'facebook-post', platform: 'meta', contentType: 'post', url: href, label: 'Facebook post' };
    const pageRef = parts[0] === 'profile.php' ? url.searchParams.get('id') : parts[0] === 'people' ? parts[2] : parts[0];
    if (!pageRef) return { kind: 'invalid' };
    return { kind: 'facebook-page', platform: 'meta', contentType: 'post', url: href, pageRef, label: `Facebook page: ${pageRef}` };
  }
  if (host === 'instagram.com') {
    if (['p', 'reel', 'reels', 'tv'].includes(parts[0]) && parts[1]) {
      return { kind: 'instagram-post', platform: 'meta', contentType: 'post', url: `https://www.instagram.com/${parts[0] === 'reels' ? 'reel' : parts[0]}/${parts[1]}/`, label: 'Instagram post' };
    }
    if (!parts[0]) return { kind: 'invalid' };
    return { kind: 'instagram-profile', platform: 'meta', contentType: 'post', url: `https://www.instagram.com/${parts[0]}/`, username: parts[0].toLowerCase(), label: `Instagram: @${parts[0]}` };
  }
  if (host === 'youtube.com' || host === 'youtu.be') {
    if (host === 'youtu.be' && parts[0]) return { kind: 'youtube-video', platform: 'google', contentType: 'post', url: `https://www.youtube.com/watch?v=${parts[0]}`, videoId: parts[0], label: 'YouTube video' };
    if (parts[0] === 'watch' && url.searchParams.get('v')) return { kind: 'youtube-video', platform: 'google', contentType: 'post', url: href, videoId: url.searchParams.get('v'), label: 'YouTube video' };
    if (parts[0] === 'shorts' && parts[1]) return { kind: 'youtube-video', platform: 'google', contentType: 'post', url: `https://www.youtube.com/shorts/${parts[1]}`, videoId: parts[1], label: 'YouTube Short' };
    let channel = null;
    if (parts[0] && parts[0].startsWith('@')) channel = { handle: parts[0] };
    else if (parts[0] === 'channel' && parts[1]) channel = { id: parts[1] };
    else if ((parts[0] === 'c' || parts[0] === 'user') && parts[1]) channel = { legacy: parts[1] };
    if (!channel) return { kind: 'invalid' };
    const base = `https://www.youtube.com/${parts.slice(0, parts[0].startsWith('@') ? 1 : 2).join('/')}`;
    return { kind: 'youtube-channel', platform: 'google', contentType: 'post', url: `${base}/videos`, channel, label: `YouTube: ${parts[0].startsWith('@') ? parts[0] : parts[1]}` };
  }
  if (host === 'drive.google.com' || host === 'docs.google.com') {
    const id = (parts[0] === 'file' || parts[0] === 'document' || parts[0] === 'presentation' || parts[0] === 'spreadsheets') && parts[1] === 'd' ? parts[2] : url.searchParams.get('id');
    if (parts[0] === 'drive' && parts.includes('folders')) return { kind: 'drive-folder', platform: 'both', contentType: 'post', url: href, label: 'Google Drive folder' };
    if (host === 'docs.google.com' && parts[0] === 'document' && id) return { kind: 'google-doc', platform: 'both', contentType: 'post', url: href, fileId: id, label: 'Google Doc' };
    if (host === 'drive.google.com' && id) return { kind: 'drive-file', platform: 'both', contentType: 'post', url: href, fileId: id, label: 'Google Drive file' };
    return { kind: 'invalid' };
  }
  return { kind: 'website', platform: 'both', contentType: 'ad', url: href, label: `Web page: ${host}` };
}

module.exports = { detectSource };

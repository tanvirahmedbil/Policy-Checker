'use strict';
// "Load from link" on the Check page: turns one post / video / Drive file link into caption text and an image.
const { detectSource } = require('./detect');

const SINGLE_POST = ['youtube-video', 'facebook-post', 'instagram-post'];
const SHARE_HELP = 'Share the file as "Anyone with the link can view", or press "Log in to Google" and try again.';

class ImportError extends Error {}

/**
 * deps: {
 *   browserRead(source) -> {caption, imageUrl, date, hasTranscript} | null   (reads one post in the scan browser)
 *   apiRead(source) -> same, or null when no API key                          (fallback for YouTube)
 *   getImage(url) -> {mediaType, data} | null                                 (image through the logged-in session)
 *   fetchText(url) -> {ok, status, type, text}
 * }
 */
async function importFromLink(rawUrl, deps) {
  const source = detectSource(rawUrl || '');
  const base = { kind: source.kind, label: source.label, url: source.url, platform: source.platform, notes: [] };

  if (source.kind === 'invalid') throw new ImportError('That link was not recognised. Paste a YouTube video, Facebook post, Instagram post, Google Drive file or Google Doc link.');
  if (source.kind === 'drive-folder') throw new ImportError('Drive folders are not supported yet. Open the folder and copy the link of one file (right-click the file > Share > Copy link).');
  if (['facebook-page', 'instagram-profile', 'youtube-channel', 'meta-ad-library'].includes(source.kind)) {
    throw new ImportError(`This is a whole page (${source.label}). Use "Scan a page" for that, or paste the link of a single post or video here.`);
  }
  if (source.kind === 'website') throw new ImportError('Only YouTube, Facebook, Instagram and Google Drive / Docs links can be loaded here. Use "Scan a page" for websites and landing pages.');

  if (SINGLE_POST.includes(source.kind)) {
    let post = null;
    let browserError = null;
    try { post = await deps.browserRead(source); } catch (err) { browserError = err; }
    if ((!post || (!post.caption && !post.imageUrl)) && deps.apiRead) {
      post = (await deps.apiRead(source).catch(() => null)) || post;
    }
    if (!post || (!post.caption && !post.imageUrl)) {
      throw new ImportError(browserError ? `Could not read the post: ${browserError.message}` : 'Could not read any caption or image from that post. It may be private or removed.');
    }
    const image = post.imageUrl ? await deps.getImage(post.imageUrl).catch(() => null) : null;
    if (source.kind === 'youtube-video') base.notes.push(post.hasTranscript ? 'Included the spoken words from the video captions.' : 'This video has no captions, so only the title and description were loaded.');
    if (post.imageUrl && !image) base.notes.push('The post image could not be downloaded.');
    return { ...base, caption: (post.caption || '').trim(), image: image ? { name: `${source.label} image`, ...image } : null, date: post.date || '' };
  }

  if (source.kind === 'drive-file') {
    const id = encodeURIComponent(source.fileId);
    // The thumbnail works for images and for videos (a frame of the video); the full download is the fallback for images.
    let image = await deps.getImage(`https://drive.google.com/thumbnail?id=${id}&sz=w1600`).catch(() => null);
    if (!image) image = await deps.getImage(`https://drive.google.com/uc?export=download&id=${id}`).catch(() => null);
    if (!image) throw new ImportError(`Could not open that Drive file. ${SHARE_HELP} Only images and videos can be loaded (a video is checked by its preview picture).`);
    base.notes.push('Drive files have no caption. Paste the caption you plan to use into the text box.');
    return { ...base, caption: '', image: { name: 'Google Drive file', ...image } };
  }

  if (source.kind === 'google-doc') {
    const res = await deps.fetchText(`https://docs.google.com/document/d/${encodeURIComponent(source.fileId)}/export?format=txt`);
    if (!res.ok || /html/i.test(res.type || '')) throw new ImportError(`Could not open that Google Doc. ${SHARE_HELP}`);
    const caption = (res.text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
    if (!caption) throw new ImportError('That Google Doc is empty.');
    return { ...base, caption: caption.slice(0, 20000), image: null };
  }

  throw new ImportError('That link cannot be loaded here.');
}

module.exports = { importFromLink, ImportError };

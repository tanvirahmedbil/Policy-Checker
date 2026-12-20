'use strict';
// Shrinks large images so they can be sent to the AI review (it accepts up to about 5 MB, ~1568 px works best).
const MAX_SIDE = 1568;
const MAX_BYTES = 4.5 * 1024 * 1024;
const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

/** nativeImage is Electron's; passed in so this file can be tested without Electron. */
function makeImageNormalizer(nativeImage) {
  return function normalizeImage(buf, mediaType) {
    if (!ACCEPTED.includes(mediaType)) return null;
    const canDecode = mediaType === 'image/jpeg' || mediaType === 'image/png';
    if (!canDecode) return buf.length <= MAX_BYTES ? { mediaType, data: buf.toString('base64') } : null;
    const img = nativeImage.createFromBuffer(buf);
    if (img.isEmpty()) return buf.length <= MAX_BYTES ? { mediaType, data: buf.toString('base64') } : null;
    const { width, height } = img.getSize();
    if (buf.length <= MAX_BYTES && Math.max(width, height) <= MAX_SIDE) return { mediaType, data: buf.toString('base64') };
    const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
    const out = img.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' }).toJPEG(85);
    return out.length <= MAX_BYTES ? { mediaType: 'image/jpeg', data: out.toString('base64'), resized: true } : null;
  };
}

module.exports = { makeImageNormalizer, ACCEPTED, MAX_SIDE, MAX_BYTES };

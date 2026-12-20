'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { importFromLink } = require('../src/main/scanner/linkImport');
const { detectSource } = require('../src/main/scanner/detect');
const { makeImageNormalizer } = require('../src/main/imageUtil');

const IMG = { mediaType: 'image/jpeg', data: 'AAAA' };
const deps = (over = {}) => ({
  browserRead: async () => ({ caption: 'Botox offer\n\nSpoken in the video (captions):\nguaranteed results', imageUrl: 'https://i.ytimg.com/x.jpg', hasTranscript: true }),
  apiRead: async () => null,
  getImage: async () => IMG,
  fetchText: async () => ({ ok: true, type: 'text/plain', text: '\uFEFFবোটক্স অফার' }),
  ...over,
});

test('detects Drive files, Docs and folders', () => {
  assert.equal(detectSource('https://drive.google.com/file/d/abc123/view?usp=sharing').fileId, 'abc123');
  assert.equal(detectSource('drive.google.com/open?id=XYZ').kind, 'drive-file');
  assert.equal(detectSource('https://docs.google.com/document/d/DOC1/edit').kind, 'google-doc');
  assert.equal(detectSource('https://drive.google.com/drive/u/0/folders/F1').kind, 'drive-folder');
});

test('YouTube link loads caption with transcript, image and Google platform', async () => {
  const r = await importFromLink('https://youtu.be/abc', deps());
  assert.equal(r.platform, 'google');
  assert.match(r.caption, /guaranteed results/);
  assert.deepEqual(r.image, { name: 'YouTube video image', ...IMG });
  assert.match(r.notes.join(' '), /spoken words/);
});

test('falls back to the API when the browser read fails', async () => {
  const r = await importFromLink('https://www.youtube.com/watch?v=abc', deps({
    browserRead: async () => { throw new Error('blocked'); },
    apiRead: async () => ({ caption: 'From API', imageUrl: '' }),
  }));
  assert.equal(r.caption, 'From API');
  assert.equal(r.image, null);
});

test('Instagram post sets Meta platform', async () => {
  const r = await importFromLink('https://www.instagram.com/p/XYZ/', deps());
  assert.equal(r.platform, 'meta');
});

test('page links point to Scan a page', async () => {
  await assert.rejects(importFromLink('https://www.facebook.com/someclinic', deps()), /Scan a page/);
  await assert.rejects(importFromLink('https://www.youtube.com/@clinic', deps()), /Scan a page/);
});

test('Drive file uses the thumbnail, then the download link', async () => {
  const asked = [];
  const r = await importFromLink('https://drive.google.com/file/d/F1/view', deps({ getImage: async (u) => { asked.push(u); return asked.length === 2 ? IMG : null; } }));
  assert.match(asked[0], /thumbnail\?id=F1/);
  assert.match(asked[1], /uc\?export=download&id=F1/);
  assert.equal(r.image.mediaType, 'image/jpeg');
});

test('private Drive file explains how to share it', async () => {
  await assert.rejects(importFromLink('https://drive.google.com/file/d/F1/view', deps({ getImage: async () => null })), /Anyone with the link/);
});

test('Google Doc text becomes the caption; a login page is an error', async () => {
  const r = await importFromLink('https://docs.google.com/document/d/D1/edit', deps());
  assert.equal(r.caption, 'বোটক্স অফার');
  await assert.rejects(importFromLink('https://docs.google.com/document/d/D1/edit', deps({ fetchText: async () => ({ ok: true, type: 'text/html', text: '<html>' }) })), /Anyone with the link/);
});

test('Drive folders are refused with a hint', async () => {
  await assert.rejects(importFromLink('https://drive.google.com/drive/folders/F1', deps()), /folders are not supported/);
});

test('image normalizer keeps small images and shrinks big ones', () => {
  const fake = (w, h) => ({
    createFromBuffer: () => ({
      isEmpty: () => false,
      getSize: () => ({ width: w, height: h }),
      resize: ({ width, height }) => ({ toJPEG: () => Buffer.alloc(1000, width + height) }),
    }),
  });
  const small = makeImageNormalizer(fake(800, 600))(Buffer.alloc(100), 'image/png');
  assert.equal(small.mediaType, 'image/png');
  const big = makeImageNormalizer(fake(4000, 3000))(Buffer.alloc(100), 'image/png');
  assert.equal(big.mediaType, 'image/jpeg');
  assert.ok(big.resized);
  assert.equal(makeImageNormalizer(fake(1, 1))(Buffer.alloc(10), 'application/pdf'), null);
});

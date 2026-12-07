'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { buildWelcomePanel, buildInfoReply } = require('../bot/panel-content.cjs');
const { buildBugReportPanel, BUG_REPORT_BANNER_URL } = require('../bot/bug-report-content.cjs');

const ASSET_ROOT = 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-v2/';
const BANNER_URL = 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-v1/banner.webp';
const INFO_TOPICS = ['rules', 'levels', 'boosters', 'creator', 'links', 'codes', 'giveaways'];
const ASSET_DIRECTORY = path.resolve(__dirname, '../assets/panels/community-v2');
const BANNER_FILE = path.resolve(__dirname, '../assets/panels/community-v1/banner.webp');
const BUG_BANNER_FILE = path.resolve(__dirname, '../assets/panels/bug-reports-v1/banner.webp');

function mediaUrls(payload) {
  const found = [];
  function visit(component) {
    if (component.media?.url) found.push(component.media.url);
    for (const item of component.items || []) if (item.media?.url) found.push(item.media.url);
    for (const child of component.components || []) visit(child);
    if (component.accessory) visit(component.accessory);
  }
  for (const component of payload.components || []) visit(component);
  return found;
}

function webpCanvas(bytes) {
  assert.ok(bytes.length >= 30, 'The image must have a complete WebP header.');
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
  assert.equal(bytes.readUInt32LE(4) + 8, bytes.length, 'The RIFF length must cover the entire image.');
  let canvas;
  let codec;
  let offset = 12;
  while (offset < bytes.length) {
    assert.ok(offset + 8 <= bytes.length, 'A complete chunk header is required.');
    const type = bytes.toString('ascii', offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + length;
    assert.ok(end <= bytes.length, 'Chunk bytes must not run beyond the image.');
    if (type === 'VP8X') {
      assert.equal(length, 10);
      assert.equal(bytes[start] & 2, 0, 'These community headers are static images.');
      canvas = { width: 1 + bytes.readUIntLE(start + 4, 3), height: 1 + bytes.readUIntLE(start + 7, 3) };
    } else if (type === 'VP8 ') {
      assert.ok(length >= 10);
      assert.equal(bytes.toString('hex', start + 3, start + 6), '9d012a');
      codec = { width: bytes.readUInt16LE(start + 6) & 0x3fff, height: bytes.readUInt16LE(start + 8) & 0x3fff };
    } else if (type === 'VP8L') {
      assert.ok(length >= 5);
      assert.equal(bytes[start], 0x2f);
      const packed = bytes.readUInt32LE(start + 1);
      codec = { width: 1 + (packed & 0x3fff), height: 1 + ((packed >>> 14) & 0x3fff) };
    } else {
      assert.notEqual(type, 'ANIM');
      assert.notEqual(type, 'ANMF');
    }
    offset = end + (length % 2);
  }
  assert.equal(offset, bytes.length);
  assert.ok(codec, 'A WebP image bitstream must be present.');
  if (canvas) assert.deepEqual(codec, canvas, 'The encoded image and advertised canvas must agree.');
  return canvas || codec;
}

test('the welcome panel uses the original banner and information cards retain their matching v2 assets', () => {
  assert.deepEqual(mediaUrls(buildWelcomePanel()), [BANNER_URL]);
  for (const topic of INFO_TOPICS) {
    assert.deepEqual(mediaUrls(buildInfoReply(topic)), [ASSET_ROOT + topic + '.webp']);
  }
  assert.deepEqual(mediaUrls(buildInfoReply('visit_game')), []);
  assert.deepEqual(mediaUrls(buildBugReportPanel()), [BUG_REPORT_BANNER_URL]);
  assert.equal(BUG_REPORT_BANNER_URL, 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/bug-reports-v1/banner.webp');
});

test('all nine referenced headers exist as distinct compact and structurally valid WebP banners', async () => {
  const digests = new Set();
  for (const name of ['banner', ...INFO_TOPICS, 'bugs']) {
    const filename = name === 'banner' ? BANNER_FILE : name === 'bugs' ? BUG_BANNER_FILE : path.join(ASSET_DIRECTORY, name + '.webp');
    const bytes = await fs.readFile(filename);
    assert.ok(bytes.length <= 512 * 1024, name + ' should stay compact for a Discord information panel.');
    const { width, height } = webpCanvas(bytes);
    assert.ok(width >= 600 && width <= 4096, name + ' should be readable at normal Discord width.');
    assert.ok(height >= 150 && height <= 1600, name + ' must have a usable banner height.');
    assert.ok(width / height >= 2 && width / height <= 6, name + ' must retain a wide banner composition.');
    if (name === 'bugs') {
      assert.deepEqual({ width, height }, { width: 1200, height: 400 });
      assert.equal(bytes.toString('ascii', 12, 16), 'VP8X');
      assert.notEqual(bytes[20] & 0x10, 0, 'The Bugs banner must retain its alpha channel.');
    }
    digests.add(crypto.createHash('sha256').update(bytes).digest('hex'));
  }
  assert.equal(digests.size, 9, 'The category headers should not accidentally be copies of one file.');
});

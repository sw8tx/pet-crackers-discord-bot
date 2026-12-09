'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { VERSION, SHA256, BYTES, ASSET_URL } = require('../bot/verified-refresh.cjs');
const legacy = require('../bot/emoji-manifest.json');
const expansion = require('../bot/emoji-expansion-manifest.json');

test('new Verified artwork has validated independent immutable bytes', () => {
  const img = fs.readFileSync(path.join(__dirname, '../assets/emotes/pet-crackers-verified-1/pc_verified.webp'));
  assert.equal(VERSION, 'pet-crackers-verified-refresh-1');
  assert.equal(BYTES, img.length);
  assert.equal(img.toString('ascii', 0, 4), 'RIFF');
  assert.equal(img.toString('ascii', 8, 12), 'WEBP');
  assert.equal(img.readUInt32LE(4) + 8, BYTES);
  assert.equal(crypto.createHash('sha256').update(img).digest('hex'), SHA256);
  assert.match(ASSET_URL, /\/assets\/emotes\/pet-crackers-verified-1\/pc_verified\.webp$/);
});
test('original 25 and nine other expanded emoji names remain intact', () => {
  assert.equal(legacy.emojis.length, 25);
  assert.equal(expansion.emojis.length, 10);
  assert.equal(new Set([...legacy.emojis, ...expansion.emojis].map(x => x.name)).size, 35);
  assert.equal(expansion.emojis.filter(x => x.name === 'pc_verified').length, 1);
});

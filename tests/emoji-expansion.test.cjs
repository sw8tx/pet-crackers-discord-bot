'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { validateManifest, EXTRA_PACK_VERSION, EXTRA_ASSET_ROOT } = require('../bot/emoji-import.cjs');
const oldManifest = require('../bot/emoji-manifest.json');
const extraManifest = require('../bot/emoji-expansion-manifest.json');
test('new emoji pack extends but never overwrites the original 25', () => {
  assert.equal(validateManifest(oldManifest), oldManifest);
  assert.equal(validateManifest(extraManifest, EXTRA_PACK_VERSION), extraManifest);
  assert.equal(oldManifest.emojis.length, 25);
  assert.equal(extraManifest.emojis.length, 10);
  assert.equal(EXTRA_ASSET_ROOT.endsWith('/pet-crackers-icons-2/'), true);
  const oldNames = new Set(oldManifest.emojis.map(emoji => emoji.name));
  for (const spec of extraManifest.emojis) {
    assert.equal(oldNames.has(spec.name), false);
    const bytes = fs.readFileSync(path.join(__dirname, '../assets/emotes/pet-crackers-icons-2', spec.file));
    assert.equal(bytes.length, spec.bytes);
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
    assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
    assert.equal(bytes.readUInt32LE(4) + 8, bytes.length);
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), spec.sha256);
  }
  assert.deepEqual(extraManifest.emojis.map(emoji => emoji.name), [
    'pc_verified','pc_roblox_plus','pc_code','pc_yes','pc_no','pc_maybe',
    'pc_gold_signet','pc_crown_band','pc_idle_pet','pc_dev_console',
  ]);
});
test('new pack manifest cannot masquerade as original pack', () => {
  assert.throws(() => validateManifest(extraManifest), { code: 'MANIFEST_INVALID' });
  assert.throws(() => validateManifest(oldManifest, EXTRA_PACK_VERSION), { code: 'MANIFEST_INVALID' });
});

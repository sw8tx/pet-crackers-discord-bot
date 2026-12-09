'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { validateManifest, PRESENCE_PACK_VERSION, PRESENCE_ASSET_ROOT } = require('../bot/emoji-import.cjs');
const original = require('../bot/emoji-manifest.json');
const expansion = require('../bot/emoji-expansion-manifest.json');
const presence = require('../bot/emoji-presence-manifest.json');

test('one additional fluffy Discord invite emoji preserves every old pack', () => {
  assert.equal(validateManifest(original).emojis.length, 25);
  assert.equal(validateManifest(expansion, expansion.version).emojis.length, 10);
  assert.equal(PRESENCE_PACK_VERSION, 'pet-crackers-status-1');
  assert.equal(validateManifest(presence, PRESENCE_PACK_VERSION), presence);
  assert.equal(presence.emojis.length, 1);
  assert.equal(presence.emojis[0].name, 'pc_discord_invite');
  assert.equal(PRESENCE_ASSET_ROOT.endsWith('/pet-crackers-status-1/'), true);
  const names = [...original.emojis, ...expansion.emojis, ...presence.emojis].map(x => x.name);
  assert.equal(new Set(names).size, 36);
  const spec = presence.emojis[0];
  const file = fs.readFileSync(path.join(__dirname, '../assets/emotes/pet-crackers-status-1', spec.file));
  assert.equal(file.length, spec.bytes);
  assert.equal(file.toString('ascii', 0, 4), 'RIFF');
  assert.equal(file.toString('ascii', 8, 12), 'WEBP');
  assert.equal(file.readUInt32LE(4) + 8, file.length);
  assert.equal(crypto.createHash('sha256').update(file).digest('hex'), spec.sha256);
});

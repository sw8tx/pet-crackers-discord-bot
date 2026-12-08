'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { brandedBanner } = require('../bot/community-theme.cjs');
const { buildInfoReply, buildWelcomePanel, TOPICS } = require('../bot/panel-content.cjs');
const { buildBugReportPanel } = require('../bot/bug-report-content.cjs');
const { buildGuardHelp } = require('../bot/guard-content.cjs');
const { buildIconGuide } = require('../bot/member-hub-content.cjs');

const names = ['welcome','rules','warning','links','creator','codes','giveaways',
  'levels','boosters','member-hub','support','applications','suggestions',
  'game-status','server-health','server-safety','bug-reports','announcements',
  'profile','leaderboard','playtest','icon-pack','general','media','updates'];
const root = 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-red-2/';

function galleryUrls(payload) {
  const values = [];
  function walk(value) {
    if (!value || typeof value !== 'object') return;
    if (value.type === 12 && Array.isArray(value.items)) {
      for (const item of value.items) if (item.media?.url) values.push(item.media.url);
    }
    for (const child of value.components || []) walk(child);
    if (value.accessory) walk(value.accessory);
  }
  for (const component of payload.components || []) walk(component);
  return values;
}

test('25 individual red/white banners are real nonempty WebP files with unique contents', async () => {
  const hashes = new Set();
  for (const name of names) {
    const data = await fs.readFile(path.join(__dirname, '../assets/panels/community-red-2', name + '.webp'));
    assert.ok(data.length > 3000 && data.length < 150000, name);
    assert.equal(data.toString('ascii', 0, 4), 'RIFF');
    assert.equal(data.toString('ascii', 8, 12), 'WEBP');
    assert.equal(data.readUInt32LE(4) + 8, data.length);
    hashes.add(crypto.createHash('sha256').update(data).digest('hex'));
    assert.equal(brandedBanner(name).toJSON().items[0].media.url, root + name + '.webp');
  }
  assert.equal(hashes.size, names.length, 'Every banner must be a separate illustrated asset.');
});

test('each of seven information embeds shows its own red/white Pet Crackers header', () => {
  const topics = TOPICS.filter(name => name !== 'visit_game');
  assert.equal(topics.length, 7);
  for (const topic of topics) {
    const reply = buildInfoReply(topic);
    assert.deepEqual(galleryUrls(reply), [root + topic + '.webp'], topic);
  }
  assert.deepEqual(galleryUrls(buildWelcomePanel()), [root + 'welcome.webp']);
});

test('feature guidance uses distinct bug, warning and icon pack images', () => {
  assert.deepEqual(galleryUrls(buildBugReportPanel()), [root + 'bug-reports.webp']);
  assert.deepEqual(galleryUrls(buildGuardHelp()), [root + 'warning.webp']);
  assert.deepEqual(galleryUrls(buildIconGuide()), [root + 'icon-pack.webp']);
});

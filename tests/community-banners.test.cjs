'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { ComponentType, MessageFlags, createComponentBuilder } = require('../bot/node_modules/discord.js');
const { buildMemberHub, buildMemberProfile, buildServerGuide, buildMemberStatus, HUB_IDS } = require('../bot/member-hub-content.cjs');
const { buildApplicationPanel, APPLICATION_IDS } = require('../bot/application-content.cjs');
const { buildSupportPanel, SUPPORT_IDS } = require('../bot/support-content.cjs');
const { buildSuggestionPanel, SUGGESTION_IDS } = require('../bot/suggestion-content.cjs');
const { buildGiveawayPanel, GIVEAWAY_IDS } = require('../bot/giveaway-content.cjs');
const { buildGameCodePanel, CODE_IDS } = require('../bot/game-code-content.cjs');
const { buildGameStatsPanel, GAME_STATS_IDS } = require('../bot/game-stats-content.cjs');
const { buildGuardPanel, GUARD_IDS } = require('../bot/guard-content.cjs');
const { buildHealthDashboard, HEALTH_PREFIX, HEALTH_PERMISSIONS_PREFIX, HEALTH_SETUP_PREFIX,
  HEALTH_OVERVIEW_PREFIX } = require('../bot/server-health-content.cjs');

const ROOT = 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/';
const NONCE = 'a'.repeat(24);
const NOW = '2026-12-08T11:11:52.000Z';
const snapshot = {
  connected: true, uptime: 240000, ping: 70, buildVersion: '2026.12.08.8', checkedAt: NOW,
  runner: { version: '2026.12.08.8', state: 'online', updatedAt: NOW },
  features: ['Channel layout', 'Custom emoji pack', 'Level roles', 'Rules & information', 'Bug reports',
    'Applications', 'Support Desk', 'Member hub & opt-in roles', 'XP & ranks', 'Suggestions', 'Giveaways',
    'Roblox live statistics', 'Honeypot & security', 'Game Codes'].map(label => ({ label, phase: 'ready', checkedAt: NOW })),
};
const cases = [
  { name: 'Member Hub', build: buildMemberHub, asset: 'community-red-1/member-hub.webp',
    ids: [HUB_IDS.roles, HUB_IDS.profile, HUB_IDS.guide, HUB_IDS.rules, HUB_IDS.icons], text: /Community Member/ },
  { name: 'Applications', build: buildApplicationPanel, asset: 'community-red-1/applications.webp',
    ids: [APPLICATION_IDS.tester, APPLICATION_IDS.creator, APPLICATION_IDS.mine], text: /private application channel/ },
  { name: 'Support Desk', build: buildSupportPanel, asset: 'community-red-1/support.webp',
    ids: [SUPPORT_IDS.select, SUPPORT_IDS.mine, SUPPORT_IDS.help], text: /private support channel/ },
  { name: 'Suggestions', build: buildSuggestionPanel, asset: 'community-red-1/suggestions.webp',
    ids: [SUGGESTION_IDS.submit, SUGGESTION_IDS.mine, SUGGESTION_IDS.help], text: /Submissions and your name are public/ },
  { name: 'Giveaways', build: buildGiveawayPanel, asset: 'community-red-1/giveaways.webp',
    ids: [GIVEAWAY_IDS.active, GIVEAWAY_IDS.help, GIVEAWAY_IDS.create], text: /one entry per person/ },
  { name: 'Game Codes', build: buildGameCodePanel, asset: 'community-red-1/codes.webp',
    ids: [CODE_IDS.active, CODE_IDS.help, CODE_IDS.add], text: /No codes published yet/ },
  { name: 'Game Status', build: buildGameStatsPanel, asset: 'community-red-1/game-status.webp',
    ids: [GAME_STATS_IDS.visit, GAME_STATS_IDS.refresh, GAME_STATS_IDS.about, GAME_STATS_IDS.connect], text: /Coming Soon/ },
  { name: 'Server Safety', build: buildGuardPanel, asset: 'community-red-1/server-safety.webp',
    ids: [GUARD_IDS.about], text: /Please do not post in this channel/ },
  { name: 'Server Health', build: () => buildHealthDashboard({ snapshot, nonce: NONCE }), asset: 'community-red-1/server-health.webp',
    ids: [HEALTH_PREFIX, HEALTH_PERMISSIONS_PREFIX, HEALTH_SETUP_PREFIX].map(prefix => prefix + NONCE), text: /Running release/ },
];

function inspect(payload) {
  assert.ok(Number(payload.flags) & MessageFlags.IsComponentsV2);
  assert.equal(payload.content, undefined);
  assert.equal(payload.embeds, undefined);
  assert.deepEqual(payload.allowedMentions.parse, []);
  let count = 0;
  let content = '';
  const ids = [], galleries = [];
  function walk(component) {
    count++;
    assert.notEqual(component.type, ComponentType.Container, 'These panels retain their flat native layout.');
    if (component.content) content += component.content + '\n';
    if (component.custom_id) ids.push(component.custom_id);
    if (component.type === ComponentType.MediaGallery) galleries.push(component);
    for (const child of component.components || []) walk(child);
    if (component.accessory) walk(component.accessory);
  }
  for (const component of payload.components) {
    assert.deepEqual(createComponentBuilder(component).toJSON(), component);
    walk(component);
  }
  assert.ok(count <= 40, 'Components remain within Discord’s message limit.');
  assert.ok(content.length <= 4000, 'Native message text remains within Discord’s limit.');
  return { ids, galleries, content };
}

test('native banner panels preserve every existing control and remain usable without decorative media', async t => {
  for (const item of cases) await t.test(item.name, () => {
    const payload = item.build();
    const result = inspect(payload);
    assert.deepEqual(result.ids, item.ids);
    assert.match(result.content, item.text);
    assert.equal(result.galleries.length, 1);
    assert.equal(result.galleries[0].items.length, 1);
    assert.equal(result.galleries[0].items[0].media.url, ROOT + 'assets/panels/' + item.asset);
    assert.match(result.galleries[0].items[0].description, /^Pet Crackers /);
    const withoutMedia = inspect({ ...payload, components: payload.components.filter(component => component.type !== ComponentType.MediaGallery) });
    assert.deepEqual(withoutMedia.ids, result.ids);
    assert.equal(withoutMedia.content, result.content, 'A remote image is not the only copy of any instruction.');
  });
});

test('native health navigation retains its exact view controls and safe status text with banners', () => {
  for (const page of ['permissions', 'setup']) {
    const result = inspect(buildHealthDashboard({ snapshot, nonce: NONCE, page }));
    assert.equal(result.galleries.length, 1);
    assert.equal(result.galleries[0].items[0].media.url, ROOT + 'assets/panels/community-red-1/server-health.webp');
    assert.deepEqual(result.ids, [HEALTH_PREFIX, HEALTH_OVERVIEW_PREFIX,
      page === 'permissions' ? HEALTH_SETUP_PREFIX : HEALTH_PERMISSIONS_PREFIX].map(prefix => prefix + NONCE));
    assert.match(result.content, /Administrator view/);
  }
  const unconnected = inspect(buildGameStatsPanel());
  assert.match(unconnected.content, /Game will be available soon/);
  assert.doesNotMatch(unconnected.content, /\*\*Playing now\*\*/);
});

test('native private profile and guide retain their readable content while brief notices stay compact', () => {
  for (const [payload, banner] of [
    [buildMemberProfile({ userId: '300000000000000002' }), 'profile'],
    [buildServerGuide(), 'member-hub'],
  ]) {
    const result = inspect(payload);
    assert.ok(Number(payload.flags) & MessageFlags.Ephemeral);
    assert.equal(result.galleries.length, 1);
    assert.equal(result.galleries[0].items[0].media.url, ROOT + 'assets/panels/community-red-1/' + banner + '.webp');
    assert.match(result.content, /Community/);
  }
  assert.match(inspect(buildMemberProfile({ userId: '300000000000000002' })).content, /saved progress is unavailable/);
  assert.equal(inspect(buildMemberStatus('Your preferences are saved.')).galleries.length, 0);
});

test('published community banner URLs resolve to compact versioned WebP assets in the release tree', async () => {
  const assets = [...new Set(cases.map(item => item.asset))];
  for (const asset of assets) {
    const filename = path.resolve(__dirname, '../assets/panels', asset);
    const bytes = await fs.readFile(filename);
    assert.ok(bytes.length > 30 && bytes.length <= 512 * 1024, asset + ' must be a compact real image.');
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
    assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
    assert.equal(bytes.readUInt32LE(4) + 8, bytes.length);
  }
});

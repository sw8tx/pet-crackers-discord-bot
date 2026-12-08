'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Client, Collection, ComponentType, createComponentBuilder } = require('../bot/node_modules/discord.js');
const { readEmojiIds, icon, emoji, brandedHeader, brandedBanner, brandedPanelHeader } = require('../bot/community-theme.cjs');
const manifest = require('../bot/emoji-manifest.json');
const GUILD_ID = '100000000000000001';
const EMOJI_ID = '600000000000000001';

async function environment(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pet-crackers-theme-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const spec = manifest.emojis.find(item => item.name === 'pc_paw');
  const state = { schema: 1, version: manifest.version, guildId: GUILD_ID,
    items: { pc_paw: { id: EMOJI_ID, sha256: spec.sha256 } } };
  const current = { id: EMOJI_ID, name: 'pc_paw', available: true, animated: false,
    managed: false, guild: { id: GUILD_ID }, roles: { cache: new Collection() } };
  const guild = { id: GUILD_ID, emojis: { cache: new Collection([[EMOJI_ID, current]]) } };
  const write = value => fs.writeFile(path.join(dataDir, 'emoji-import.json'), JSON.stringify(value));
  await write(state);
  return { dataDir, guild, state, current, write };
}

test('shared theme uses only the manifest-bound imported artwork in its actual guild', async t => {
  const env = await environment(t);
  const ids = await readEmojiIds(env.dataDir, env.guild);
  assert.deepEqual(ids, { pc_paw: EMOJI_ID });
  assert.equal(icon(ids, 'pc_paw', '🐾'), '<:pc_paw:' + EMOJI_ID + '>');
  assert.deepEqual(emoji(ids, 'pc_paw', '🐾'), { id: EMOJI_ID, name: 'pc_paw', animated: false });
  assert.equal(icon({ unrelated: EMOJI_ID }, 'unrelated', '🐾'), '🐾');
});

test('removed, renamed, restricted, foreign or unavailable artwork falls back without blocking panels', async t => {
  const cases = [
    current => { current.name = 'renamed'; },
    current => { current.available = false; },
    current => { current.animated = true; },
    current => { current.managed = true; },
    current => { current.guild.id = '100000000000000002'; },
    current => { current.roles.cache.set('700000000000000001', {}); },
    (_current, guild) => { guild.emojis.cache.clear(); },
  ];
  for (const change of cases) {
    const env = await environment(t);
    change(env.current, env.guild);
    const ids = await readEmojiIds(env.dataDir, env.guild);
    assert.deepEqual(ids, {});
    assert.equal(icon(ids, 'pc_paw', '🐾'), '🐾');
    assert.deepEqual(emoji(ids, 'pc_paw', '🐾'), { name: '🐾' });
  }
});

test('real SDK emoji restrictions with uncached role IDs use Unicode without another API request', async t => {
  const env = await environment(t);
  const client = new Client({ intents: [] });
  t.after(() => client.destroy());
  const guild = client.guilds._add({ id: GUILD_ID, name: 'Private server name', unavailable: false,
    roles: [{ id: GUILD_ID, name: '@everyone', permissions: '0', position: 0 }], emojis: [] });
  const current = guild.emojis._add({ id: EMOJI_ID, name: 'pc_paw', available: true, animated: false,
    managed: false, roles: ['700000000000000001'] });
  assert.equal(current.roles.cache.size, 0, 'Uncached roles disappear from the SDK manager cache.');
  client.rest.get = () => assert.fail('Optional UI icons must not add API requests.');
  let ids = await readEmojiIds(env.dataDir, guild);
  assert.deepEqual(ids, {});
  assert.equal(icon(ids, 'pc_paw', '🐾'), '🐾');
  current._patch({ roles: [] });
  ids = await readEmojiIds(env.dataDir, guild);
  assert.deepEqual(ids, { pc_paw: EMOJI_ID }, 'A later unrestricted gateway update can restore the icon.');
});

test('invalid, oversized or mismatched import state cannot substitute another icon', async t => {
  const env = await environment(t);
  for (const value of [
    null,
    { ...env.state, schema: 2 },
    { ...env.state, version: 'different-pack' },
    { ...env.state, guildId: '100000000000000002' },
    { ...env.state, items: { pc_paw: { id: EMOJI_ID, sha256: '0'.repeat(64) } } },
    { ...env.state, padding: 'x'.repeat(33000) },
  ]) {
    await env.write(value);
    assert.deepEqual(await readEmojiIds(env.dataDir, env.guild), {});
  }
  await fs.writeFile(path.join(env.dataDir, 'emoji-import.json'), '{broken');
  assert.deepEqual(await readEmojiIds(env.dataDir, env.guild), {});
  await fs.rm(path.join(env.dataDir, 'emoji-import.json'));
  assert.deepEqual(await readEmojiIds(env.dataDir, env.guild), {});
});

test('branded headers serialize with the immutable transparent icon and reject arbitrary asset paths', () => {
  const header = brandedHeader('## Support', 'Choose a support area.', 'pc_ticket').toJSON();
  assert.equal(header.type, ComponentType.Section);
  assert.equal(header.accessory.type, ComponentType.Thumbnail);
  assert.equal(header.accessory.media.url,
    'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/emotes/pet-crackers-icons-1/pc_ticket.webp');
  assert.deepEqual(createComponentBuilder(header).toJSON(), header);
  assert.throws(() => brandedHeader('## Support', 'Choose an area.', '../other'), /Unknown/);
});

test('archived banner assets remain validated; current headers contain only native instructions', () => {
  const header = brandedPanelHeader('## Support', 'Choose a support area.', 'support').map(item => item.toJSON());
  assert.equal(header.length, 2);
  const [heading, description] = header;
  const banner = brandedBanner('support').toJSON();
  assert.equal(heading.type, ComponentType.TextDisplay);
  assert.equal(heading.content, '## Support');
  assert.equal(description.type, ComponentType.TextDisplay);
  assert.equal(description.content, 'Choose a support area.');
  assert.equal(banner.type, ComponentType.MediaGallery);
  assert.equal(banner.items.length, 1);
  assert.deepEqual(banner.items[0].media, { url: 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-red-2/support.webp' });
  assert.equal(banner.items[0].description, 'Pet Crackers Support Desk');
  assert.deepEqual(createComponentBuilder(banner).toJSON(), banner);
  assert.equal(brandedBanner('levels').toJSON().items[0].media.url,
    'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-red-2/levels.webp');
  for (const invalid of ['../support', 'https://example.com/image.webp', '__proto__', 'constructor', null, { toString: () => 'support' }]) {
    assert.throws(() => brandedBanner(invalid), /Unknown Pet Crackers banner/);
  }
});

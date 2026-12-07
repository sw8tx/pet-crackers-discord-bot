'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  Client, Collection, ChannelType, ComponentType, ButtonStyle, MessageFlags,
  MessageFlagsBitField, PermissionsBitField, PermissionFlagsBits: P,
  MessagePayload, createComponentBuilder,
} = require('../bot/node_modules/discord.js');
const { LAYOUT_VERSION } = require('../bot/server-layout.cjs');
const {
  PANEL_VERSION, CUSTOM_ID_PREFIX, TOPICS, buildWelcomePanel, buildInfoReply,
} = require('../bot/panel-content.cjs');
const { provisionCommunityPanel, handlePanelInteraction } = require('../bot/community-panel.cjs');
const emojiManifest = require('../bot/emoji-manifest.json');

const GUILD_ID = '100000000000000001';
const OTHER_GUILD_ID = '100000000000000002';
const BOT_ID = '300000000000000001';
const OTHER_USER_ID = '300000000000000002';
const CHANNELS = {
  rules: '200000000000000001', general: '200000000000000002',
  codes: '200000000000000003', giveaways: '200000000000000004',
  support: '200000000000000005', updates: '200000000000000006',
  announcements: '200000000000000007', media: '200000000000000008',
  hangout: '200000000000000009', suggestions: '200000000000000010',
  'bug-reports': '200000000000000011', welcome: '200000000000000012',
};
const EXPECTED_TOPICS = ['visit_game', 'rules', 'levels', 'boosters', 'creator', 'links', 'codes', 'giveaways'];
const EXPECTED_BANNER = 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-v1/banner.webp';
const clone = value => JSON.parse(JSON.stringify(value));

function componentsOf(payload) {
  const found = [];
  function visit(component) {
    const data = typeof component.toJSON === 'function' ? component.toJSON() : component;
    found.push(data);
    for (const child of data.components || []) visit(child);
    if (data.accessory) visit(data.accessory);
  }
  for (const component of payload.components || []) visit(component);
  return found;
}
function textOf(payload) {
  return [payload.content || '', ...componentsOf(payload).filter(x => x.type === ComponentType.TextDisplay).map(x => x.content)].join('\n');
}
function validateV2(payload) {
  assert.ok(Number(payload.flags) & MessageFlags.IsComponentsV2);
  assert.equal(payload.content, undefined);
  assert.equal(payload.embeds, undefined);
  assert.equal(payload.poll, undefined);
  const components = componentsOf(payload);
  assert.ok(components.length > 0 && components.length <= 40);
  for (const component of payload.components) createComponentBuilder(component).toJSON();
  for (const row of components.filter(x => x.type === ComponentType.ActionRow)) {
    assert.ok(row.components.length >= 1 && row.components.length <= 5);
  }
  const ids = components.filter(x => x.custom_id).map(x => x.custom_id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every(id => id.length <= 100));
  assert.ok(components.filter(x => x.type === ComponentType.TextDisplay).reduce((total, x) => total + x.content.length, 0) <= 4000,
    'Discord counts all TextDisplay content toward one 4000-character message limit.');
  assert.deepEqual(payload.allowedMentions?.parse, []);
  return components;
}

function makeClient(guilds) {
  const client = {
    user: { id: BOT_ID },
    guilds: { cache: new Collection(guilds.map(guild => [guild.id, guild])) },
  };
  for (const guild of guilds) guild.client = client;
  return client;
}

function makeGuild(id = GUILD_ID) {
  const me = { id: BOT_ID, permissions: new PermissionsBitField([P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.EmbedLinks]) };
  const everyone = { id, permissions: new PermissionsBitField([P.ViewChannel, P.ReadMessageHistory]) };
  const guild = {
    id, available: true, roles: { everyone },
    members: { me, fetchMe: async () => me },
    emojis: { cache: new Collection() },
    channels: { cache: new Collection() },
    mutations: [],
  };
  let nextMessageId = 400000000000000000n;
  function addChannel(channelId, name) {
    const messages = new Collection();
    const channel = {
      id: channelId, guild, guildId: id, name, type: ChannelType.GuildText,
      viewable: true, flags: { bitfield: 0n },
      public: true,
      isTextBased: () => true,
      isSendable: () => true,
      permissionsFor(subject) {
        if ((subject?.id ?? subject) === BOT_ID) return me.permissions;
        return new PermissionsBitField(channel.public ? [P.ViewChannel, P.ReadMessageHistory] : []);
      },
      messages: { cache: messages },
    };
    channel.addMessage = (payload, options = {}) => {
      const message = {
        id: options.id || (++nextMessageId).toString(), channelId, guildId: id,
        channel, guild, author: { id: options.authorId || BOT_ID, bot: true },
        webhookId: options.webhookId || null,
        createdTimestamp: options.createdTimestamp ?? Date.now(),
        nonce: options.nonce ?? payload.nonce,
        flags: new MessageFlagsBitField(payload.flags || 0),
        components: clone(payload.components || []),
        content: payload.content || '',
        async edit(newPayload) {
          assert.equal(message.author.id, BOT_ID, 'Never edit someone else\'s message.');
          await guild.beforeMutation?.();
          validateV2(newPayload);
          guild.mutations.push({ method: 'edit', channelId, messageId: message.id, payload: clone(newPayload) });
          message.components = clone(newPayload.components);
          message.flags = new MessageFlagsBitField(newPayload.flags);
          return message;
        },
        delete() { throw new Error('The panel must not delete existing messages.'); },
      };
      messages.set(message.id, message);
      return message;
    };
    channel.messages.fetch = async options => {
      if (channel.fetchError) throw channel.fetchError;
      const messageId = typeof options === 'string' ? options : options?.message;
      if (messageId) {
        if (channel.returnNullForSaved) return null;
        if (!messages.has(messageId)) throw Object.assign(new Error('Unknown Message'), { code: 10008, status: 404 });
        return messages.get(messageId);
      }
      if (channel.historyError) throw channel.historyError;
      if (channel.malformedHistory) return { values: () => [null].values() };
      const rows = [...messages.values()].filter(message => !options?.before || BigInt(message.id) < BigInt(options.before));
      rows.sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1);
      return new Collection(rows.slice(0, options?.limit || 50).map(message => [message.id, message]));
    };
    channel.send = async payload => {
      await guild.beforeMutation?.();
      validateV2(payload);
      assert.equal(payload.enforceNonce, true, 'Discord must deduplicate repeated sends with the stable nonce.');
      assert.equal(typeof payload.nonce, 'string');
      assert.ok(payload.nonce.length > 0 && payload.nonce.length <= 25);
      guild.mutations.push({ method: 'send', channelId, payload: clone(payload) });
      const message = channel.addMessage(payload);
      if (channel.loseResponseOnce) {
        channel.loseResponseOnce = false;
        throw Object.assign(new Error('Lost response after successful send'), { code: 'ECONNRESET' });
      }
      return message;
    };
    guild.channels.cache.set(channelId, channel);
    return channel;
  }
  for (const [name, channelId] of Object.entries(CHANNELS)) addChannel(channelId, name);
  guild.channels.fetch = async channelId => channelId ? guild.channels.cache.get(channelId) || null : new Collection(guild.channels.cache);
  return guild;
}

async function environment(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pet-crackers-panel-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const guild = makeGuild();
  const env = { dataDir, guild, rules: guild.channels.cache.get(CHANNELS.rules), client: makeClient([guild]) };
  await writeLayout(env);
  return env;
}
async function writeLayout(env, changes = {}) {
  await fs.writeFile(path.join(env.dataDir, 'server-layout.json'), JSON.stringify({
    schema: 1, guildId: GUILD_ID, categoryIds: {}, channelIds: CHANNELS, completedVersion: LAYOUT_VERSION, ...changes,
  }));
}
const run = env => provisionCommunityPanel(env.client, { dataDir: env.dataDir });
const readState = env => fs.readFile(path.join(env.dataDir, 'community-panel.json'), 'utf8').then(JSON.parse);
async function saveImportedEmojis(env, emojiIds) {
  await fs.writeFile(path.join(env.dataDir, 'emoji-import.json'), JSON.stringify({
    schema: 1, guildId: GUILD_ID, version: emojiManifest.version, completedVersion: null,
    items: Object.fromEntries(Object.entries(emojiIds).map(([name, id]) => [name, {
      id, sha256: emojiManifest.emojis.find(item => item.name === name).sha256,
    }])),
  }));
}

async function makeLegacyState(env) {
  assert.equal((await run(env)).status, 'complete');
  const state = await readState(env);
  state.version = 'pet-crackers-panel-2';
  state.repostRevision = 'pet-crackers-panel-2';
  await fs.writeFile(path.join(env.dataDir, 'community-panel.json'), JSON.stringify(state));
  return state;
}

function makeInteraction(env, topic, changes = {}) {
  const message = env.rules.messages.cache.first();
  const calls = [];
  return {
    client: env.client, guildId: GUILD_ID, channelId: CHANNELS.rules,
    guild: env.guild, channel: env.rules, message,
    customId: CUSTOM_ID_PREFIX + topic, isButton: () => true,
    deferred: false, replied: false, calls,
    async deferReply(payload) {
      assert.equal(this.deferred || this.replied, false);
      assert.ok(Number(payload.flags) & MessageFlags.Ephemeral, 'Each visitor should receive a private response.');
      this.deferred = true;
      calls.push({ method: 'defer', payload: clone(payload) });
    },
    async editReply(payload) {
      assert.equal(this.deferred, true, 'Acknowledge the interaction before preparing the response.');
      assert.equal(Number(payload.flags || 0) & MessageFlags.Ephemeral, 0, 'Ephemeral is set by defer, not by an edit.');
      calls.push({ method: 'edit', payload: clone(payload) });
      this.replied = true;
      return {};
    },
    async reply(payload) { calls.push({ method: 'reply', payload: clone(payload) }); this.replied = true; },
    ...changes,
  };
}

test('welcome panel serializes as real Components V2 with the banner, top-right game button and seven information buttons', () => {
  const payload = buildWelcomePanel({ channels: CHANNELS });
  const components = validateV2(payload);
  assert.ok(payload.components.every(component => component.type !== ComponentType.Container), 'The welcome message must have no card background or accent line.');
  assert.equal(Number(payload.flags) & MessageFlags.Ephemeral, 0);
  const buttons = components.filter(x => x.type === ComponentType.Button);
  assert.deepEqual(buttons.map(x => x.custom_id).sort(), EXPECTED_TOPICS.map(x => CUSTOM_ID_PREFIX + x).sort());
  const section = components.find(x => x.type === ComponentType.Section);
  assert.equal(section.accessory.custom_id, CUSTOM_ID_PREFIX + 'visit_game');
  assert.equal(section.accessory.label, 'Visit Game');
  assert.notEqual(section.accessory.style, ButtonStyle.Link);
  assert.equal(section.accessory.url, undefined);
  assert.deepEqual(components.filter(x => x.type === ComponentType.ActionRow).map(x => x.components.length), [3, 4]);
  const gallery = components.find(x => x.type === ComponentType.MediaGallery);
  assert.equal(gallery.items[0].media.url, EXPECTED_BANNER);
  assert.match(textOf(payload), /Welcome to Pet Crackers/);
  assert.match(textOf(payload), new RegExp('<#' + CHANNELS.general + '>'));
  const sdkClient = new Client({ intents: [] });
  const serialized = MessagePayload.create({ client: sdkClient }, clone(payload)).resolveBody().body;
  assert.equal(serialized.flags, MessageFlags.IsComponentsV2);
  assert.equal(serialized.content, undefined);
  assert.equal(serialized.embeds, undefined);
  assert.deepEqual(serialized.components, payload.components);
});

test('all eight information routes respond privately, route applications to support and keep game rewards forthcoming', () => {
  assert.deepEqual([...TOPICS].sort(), [...EXPECTED_TOPICS].sort());
  for (const topic of EXPECTED_TOPICS) {
    const payload = buildInfoReply(topic, { channels: CHANNELS });
    assert.ok(Number(payload.flags) & MessageFlags.Ephemeral);
    if (topic === 'visit_game') assert.equal(payload.content, 'Game will be available soon.');
    else {
      validateV2(payload);
      assert.equal(payload.components.length, 1);
      assert.equal(payload.components[0].type, ComponentType.Container, 'Information replies retain their card design.');
    }
    assert.equal(payload.allowedMentions.parse.length, 0);
  }
  const links = textOf(buildInfoReply('links')).replaceAll('*', '');
  assert.match(links, /TikTok:\s*Placeholder/);
  assert.match(links, /YouTube:\s*Placeholder/);
  assert.match(links, /Roblox Group:\s*Placeholder/);
  assert.doesNotMatch(links, /https?:\/\//);
  assert.match(textOf(buildInfoReply('levels')), /planned|coming soon|not active|not live|future/i);
  assert.match(textOf(buildInfoReply('boosters')), /launch|planned|coming soon|future/i);
  assert.match(textOf(buildInfoReply('creator')), /ticket/i);
  assert.match(textOf(buildInfoReply('creator', { channels: CHANNELS })), new RegExp('<#' + CHANNELS.support + '>'));
  assert.match(textOf(buildInfoReply('creator')), /Apply as Creator/);
  assert.doesNotMatch(textOf(buildInfoReply('creator')), /When applications open|Applications open with the ticket system/i);
  assert.match(textOf(buildInfoReply('codes', { channels: CHANNELS })), new RegExp('<#' + CHANNELS.codes + '>'));
  assert.match(textOf(buildInfoReply('giveaways', { channels: CHANNELS })), new RegExp('<#' + CHANNELS.giveaways + '>'));
});

test('Level Perks names all seven roles and describes active XP while keeping game rewards planned', () => {
  const payload = buildInfoReply('levels');
  validateV2(payload);
  const content = textOf(payload);
  const listedLevels = [...content.matchAll(/\bLevel (\d+)\b/g)].map(match => Number(match[1]));
  assert.deepEqual(listedLevels, [1, 5, 10, 25, 50, 75, 100]);
  assert.match(content, /XP|level tracking|automatic leveling/i);
  assert.match(content, /15 XP/);
  assert.match(content, /60 seconds/);
  assert.match(content, /\/rank/);
  assert.match(content, /\/leaderboard/);
  assert.match(content, /role is assigned automatically/);
  assert.match(content, /In-game rewards remain planned/);
});

test('the panel uses imported custom emoji IDs and still builds correctly without them', () => {
  const emojiIds = { pc_paw: '500000000000000001', pc_book: '500000000000000002', pc_gift: '500000000000000003' };
  const custom = buildWelcomePanel({ channels: CHANNELS, emojiIds });
  validateV2(custom);
  assert.ok(JSON.stringify(custom).includes(emojiIds.pc_paw));
  assert.ok(JSON.stringify(custom).includes(emojiIds.pc_book) || JSON.stringify(custom).includes(emojiIds.pc_gift));
  validateV2(buildWelcomePanel({ channels: CHANNELS }));
});

test('publishes exactly one panel in the saved rules channel with the binding persisted before sending', async t => {
  const env = await environment(t);
  const other = makeGuild(OTHER_GUILD_ID);
  env.client = makeClient([other, env.guild]);
  let bindingChecks = 0;
  env.guild.beforeMutation = async () => {
    const state = await readState(env);
    assert.equal(state.guildId, GUILD_ID);
    assert.equal(state.channelId, CHANNELS.rules);
    assert.equal(state.sendAttempted, true);
    bindingChecks++;
  };
  assert.equal((await run(env)).status, 'complete');
  assert.equal(bindingChecks, 1);
  assert.deepEqual(env.guild.mutations.map(x => [x.method, x.channelId]), [['send', CHANNELS.rules]]);
  assert.equal(other.mutations.length, 0);
  const state = await readState(env);
  assert.equal(state.messageId, env.rules.messages.cache.first().id);
  assert.equal(state.version, PANEL_VERSION);
});

test('later starts reuse the saved message without posting or editing an unchanged panel', async t => {
  const env = await environment(t);
  assert.equal((await run(env)).status, 'complete');
  const id = (await readState(env)).messageId;
  env.client = makeClient([env.guild]);
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.rules.messages.cache.size, 1);
  assert.equal(env.guild.mutations.length, 1);
  assert.equal((await readState(env)).messageId, id);
});

test('a lost send response is recovered from the bot-owned panel before another send', async t => {
  const env = await environment(t);
  env.rules.loseResponseOnce = true;
  assert.equal((await run(env)).status, 'pending');
  assert.equal(env.rules.messages.cache.size, 1);
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.mutations.filter(x => x.method === 'send').length, 1);
  assert.equal((await readState(env)).messageId, env.rules.messages.cache.first().id);
});

test('new imported emoji IDs update only the saved owned panel and preserve unrelated messages', async t => {
  const env = await environment(t);
  const foreign = env.rules.addMessage(buildWelcomePanel({ channels: CHANNELS }), { authorId: OTHER_USER_ID });
  assert.equal((await run(env)).status, 'complete');
  const ownedId = (await readState(env)).messageId;
  const emojiId = '500000000000000001';
  env.guild.emojis.cache.set(emojiId, { id: emojiId, name: 'pc_paw', available: true, animated: false });
  await saveImportedEmojis(env, { pc_paw: emojiId });
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.mutations.filter(x => x.method === 'send').length, 1);
  const edits = env.guild.mutations.filter(x => x.method === 'edit');
  assert.equal(edits.length, 1);
  assert.equal(edits[0].messageId, ownedId);
  assert.equal(env.rules.messages.cache.get(foreign.id), foreign);
});

test('deleted, renamed and unavailable custom emojis fall back cleanly without creating a second panel', async t => {
  const env = await environment(t);
  const emojiIds = { pc_paw: '500000000000000001', pc_book: '500000000000000002', pc_gift: '500000000000000003' };
  for (const [name, id] of Object.entries(emojiIds)) env.guild.emojis.cache.set(id, { id, name, available: true, animated: false, managed: false });
  await saveImportedEmojis(env, emojiIds);
  assert.equal((await run(env)).status, 'complete');
  const ownedId = (await readState(env)).messageId;
  for (const id of Object.values(emojiIds)) assert.ok(JSON.stringify(env.rules.messages.cache.get(ownedId).components).includes(id));
  env.guild.emojis.cache.delete(emojiIds.pc_paw);
  env.guild.emojis.cache.get(emojiIds.pc_book).name = 'renamed_book';
  env.guild.emojis.cache.get(emojiIds.pc_gift).available = false;
  assert.equal((await run(env)).status, 'complete');
  const current = env.rules.messages.cache.get(ownedId);
  for (const id of Object.values(emojiIds)) assert.equal(JSON.stringify(current.components).includes(id), false);
  assert.equal(env.guild.mutations.filter(x => x.method === 'send').length, 1);
  const interaction = makeInteraction(env, 'rules');
  assert.equal(await handlePanelInteraction(interaction, { dataDir: env.dataDir }), true);
  validateV2(interaction.calls.at(-1).payload);
  for (const id of Object.values(emojiIds)) assert.equal(JSON.stringify(interaction.calls.at(-1).payload).includes(id), false);
});

test('newly role-restricted icons fall back on the saved flat panel and private rules without reposting', async t => {
  const env = await environment(t);
  const emojiIds = { pc_paw: '500000000000000001', pc_book: '500000000000000002' };
  for (const [name, id] of Object.entries(emojiIds)) env.guild.emojis.cache.set(id, {
    id, name, available: true, animated: false, managed: false, guild: env.guild,
    roles: { cache: new Collection() },
  });
  await saveImportedEmojis(env, emojiIds);
  assert.equal((await run(env)).status, 'complete');
  const ownedId = (await readState(env)).messageId;
  for (const id of Object.values(emojiIds)) {
    assert.ok(JSON.stringify(env.rules.messages.cache.get(ownedId).components).includes(id));
    env.guild.emojis.cache.get(id).roles.cache.set('600000000000000001', { id: '600000000000000001' });
  }
  assert.equal((await run(env)).status, 'complete');
  const panel = env.rules.messages.cache.get(ownedId);
  for (const id of Object.values(emojiIds)) assert.equal(JSON.stringify(panel.components).includes(id), false);
  assert.equal(env.guild.mutations.filter(x => x.method === 'send').length, 1);
  assert.equal(env.guild.mutations.filter(x => x.method === 'edit').length, 1);
  const panelPayload = env.guild.mutations.at(-1).payload;
  assert.ok(panelPayload.components.every(component => component.type !== ComponentType.Container));
  assert.equal(componentsOf(panelPayload).find(x => x.type === ComponentType.MediaGallery).items[0].media.url, EXPECTED_BANNER);
  const interaction = makeInteraction(env, 'rules');
  assert.equal(await handlePanelInteraction(interaction, { dataDir: env.dataDir }), true);
  validateV2(interaction.calls.at(-1).payload);
  for (const id of Object.values(emojiIds)) assert.equal(JSON.stringify(interaction.calls.at(-1).payload).includes(id), false);
});

test('mismatched imported icon provenance stays optional and cannot enter the rules UI', async t => {
  const env = await environment(t);
  const id = '500000000000000001';
  env.guild.emojis.cache.set(id, { id, name: 'pc_book', available: true, animated: false, guild: env.guild });
  await saveImportedEmojis(env, { pc_book: id });
  const filename = path.join(env.dataDir, 'emoji-import.json');
  const imported = JSON.parse(await fs.readFile(filename, 'utf8'));
  imported.items.pc_book.sha256 = 'a'.repeat(64);
  await fs.writeFile(filename, JSON.stringify(imported));
  assert.equal((await run(env)).status, 'complete');
  assert.equal(JSON.stringify(env.rules.messages.cache.first().components).includes(id), false);
  const interaction = makeInteraction(env, 'rules');
  assert.equal(await handlePanelInteraction(interaction, { dataDir: env.dataDir }), true);
  assert.equal(JSON.stringify(interaction.calls.at(-1).payload).includes(id), false);
  assert.match(textOf(interaction.calls.at(-1).payload), /Server Rules/);
});

test('a saved public rules channel is usable while unrelated channel setup remains incomplete', async t => {
  const env = await environment(t);
  await writeLayout(env, { completedVersion: null, channelIds: { rules: CHANNELS.rules } });
  assert.equal((await run(env)).status, 'complete');
  assert.deepEqual(env.guild.mutations.map(x => [x.method, x.channelId]), [['send', CHANNELS.rules]]);
  const interaction = makeInteraction(env, 'rules');
  assert.equal(await handlePanelInteraction(interaction, { dataDir: env.dataDir }), true);
  assert.deepEqual(interaction.calls.map(x => x.method), ['defer', 'edit']);
});

test('a missing rules binding, missing permission and a private rules channel cause no message mutations', async t => {
  const env = await environment(t);
  await writeLayout(env, { completedVersion: null, channelIds: {} });
  assert.equal((await run(env)).status, 'pending');
  await writeLayout(env);
  env.guild.members.me.permissions = new PermissionsBitField([P.ViewChannel, P.ReadMessageHistory]);
  assert.equal((await run(env)).status, 'pending');
  env.guild.members.me.permissions.add(P.SendMessages);
  env.rules.public = false;
  assert.equal((await run(env)).status, 'pending');
  assert.equal(env.guild.mutations.length, 0);
});

test('invalid panel state and conflicting saved guild bindings are never reset to make a post', async t => {
  const env = await environment(t);
  const filename = path.join(env.dataDir, 'community-panel.json');
  for (const invalid of ['null', '{broken']) {
    await fs.writeFile(filename, invalid);
    assert.equal((await run(env)).status, 'pending');
    assert.equal(await fs.readFile(filename, 'utf8'), invalid);
  }
  await fs.rm(filename);
  env.rules.loseResponseOnce = true;
  assert.equal((await run(env)).status, 'pending');
  const state = await readState(env);
  state.guildId = OTHER_GUILD_ID;
  await fs.writeFile(filename, JSON.stringify(state));
  const before = await fs.readFile(filename, 'utf8');
  const mutations = env.guild.mutations.length;
  assert.equal((await run(env)).status, 'pending');
  assert.equal(await fs.readFile(filename, 'utf8'), before);
  assert.equal(env.guild.mutations.length, mutations);
});

test('a deleted current-revision panel or failed history lookup is not blindly reposted', async t => {
  const env = await environment(t);
  assert.equal((await run(env)).status, 'complete');
  env.rules.messages.cache.clear();
  assert.equal((await run(env)).status, 'pending');
  assert.equal(env.guild.mutations.length, 1);
  const fresh = await environment(t);
  fresh.rules.fetchError = Object.assign(new Error('Permission denied'), { status: 403, code: 50013 });
  assert.equal((await run(fresh)).status, 'pending');
  assert.equal(fresh.guild.mutations.length, 0);
});

test('the explicit redelivery restores a deleted v2 panel with its prior allowance consumed and never loops after later deletion', async t => {
  const env = await environment(t);
  const legacy = await makeLegacyState(env);
  env.rules.messages.cache.delete(legacy.messageId);
  env.guild.beforeMutation = async () => {
    const saved = await readState(env);
    assert.equal(saved.repostRevision, PANEL_VERSION, 'The single recreation allowance is consumed before sending.');
    assert.notEqual(saved.nonce, legacy.nonce, 'The deliberately new message uses a fresh nonce.');
  };
  const result = await run(env);
  assert.equal(result.status, 'complete');
  const replacement = await readState(env);
  assert.notEqual(replacement.messageId, legacy.messageId);
  assert.equal(replacement.repostRevision, PANEL_VERSION);
  assert.equal(env.rules.messages.cache.size, 1);
  assert.equal(env.guild.mutations.filter(x => x.method === 'send').length, 2);
  assert.equal((await run(env)).status, 'complete');
  env.rules.messages.cache.clear();
  assert.equal((await run(env)).code, 'PANEL_MESSAGE_UNAVAILABLE');
  assert.equal(env.guild.mutations.filter(x => x.method === 'send').length, 2);
});

test('a lost response during the one-time legacy recreation is recovered without another send', async t => {
  const env = await environment(t);
  const legacy = await makeLegacyState(env);
  env.rules.messages.cache.delete(legacy.messageId);
  env.rules.loseResponseOnce = true;
  assert.equal((await run(env)).status, 'pending');
  const attempted = await readState(env);
  assert.equal(attempted.messageId, null);
  assert.equal(attempted.repostRevision, PANEL_VERSION);
  assert.notEqual(attempted.nonce, legacy.nonce);
  assert.equal(env.rules.messages.cache.size, 1);
  env.client = makeClient([env.guild]);
  assert.equal((await run(env)).status, 'complete');
  const restored = await readState(env);
  assert.equal(restored.messageId, env.rules.messages.cache.first().id);
  assert.equal(restored.nonce, attempted.nonce);
  assert.equal(env.guild.mutations.filter(x => x.method === 'send').length, 2);
});

test('a recoverable existing panel is adopted before considering a replacement for a deleted legacy ID', async t => {
  const env = await environment(t);
  const legacy = await makeLegacyState(env);
  env.rules.messages.cache.delete(legacy.messageId);
  const recovered = env.rules.addMessage(buildWelcomePanel({ channels: CHANNELS }));
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await readState(env)).messageId, recovered.id);
  assert.equal((await readState(env)).repostRevision, PANEL_VERSION);
  assert.equal(env.guild.mutations.filter(x => x.method === 'send').length, 1);
});

test('permission errors, contradictory deletion responses, timeouts, and a null saved-message response do not authorize legacy recreation', async t => {
  for (const kind of ['forbidden', 'contradictory', 'timeout', 'null']) {
    const env = await environment(t);
    await makeLegacyState(env);
    const filename = path.join(env.dataDir, 'community-panel.json');
    const saved = await fs.readFile(filename, 'utf8');
    if (kind === 'forbidden') env.rules.fetchError = Object.assign(new Error('Forbidden'), { status: 403, code: 50013 });
    if (kind === 'contradictory') env.rules.fetchError = Object.assign(new Error('Uncertain response'), { status: 403, code: 10008 });
    if (kind === 'timeout') env.rules.fetchError = Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT' });
    if (kind === 'null') env.rules.returnNullForSaved = true;
    assert.equal((await run(env)).status, 'pending');
    assert.equal(env.guild.mutations.length, 1);
    assert.equal(await fs.readFile(filename, 'utf8'), saved, 'Uncertain reads must not reset or consume the saved state.');
  }
});

test('failed or malformed history after an unknown legacy message never causes a replacement', async t => {
  for (const kind of ['forbidden', 'malformed']) {
    const env = await environment(t);
    const legacy = await makeLegacyState(env);
    env.rules.messages.cache.delete(legacy.messageId);
    const filename = path.join(env.dataDir, 'community-panel.json');
    const saved = await fs.readFile(filename, 'utf8');
    if (kind === 'forbidden') env.rules.historyError = Object.assign(new Error('Forbidden'), { status: 403, code: 50013 });
    if (kind === 'malformed') env.rules.malformedHistory = true;
    assert.equal((await run(env)).status, 'pending');
    assert.equal(env.guild.mutations.length, 1);
    assert.equal(await fs.readFile(filename, 'utf8'), saved);
  }
});

test('two recoverable owned panels are ambiguous and cannot trigger another post or edit', async t => {
  const env = await environment(t);
  env.rules.addMessage(buildWelcomePanel({ channels: CHANNELS }));
  env.rules.addMessage(buildWelcomePanel({ channels: CHANNELS }));
  assert.equal((await run(env)).status, 'pending');
  assert.equal(env.guild.mutations.length, 0);
});

test('all eight buttons continue to respond after a restart without public reply spam', async t => {
  const env = await environment(t);
  assert.equal((await run(env)).status, 'complete');
  env.client = makeClient([env.guild]);
  for (const topic of EXPECTED_TOPICS) {
    const interaction = makeInteraction(env, topic);
    assert.equal(await handlePanelInteraction(interaction, { dataDir: env.dataDir }), true);
    assert.deepEqual(interaction.calls.map(x => x.method), ['defer', 'edit']);
    const reply = interaction.calls[1].payload;
    if (topic === 'visit_game') assert.equal(reply.content, 'Game will be available soon.');
    else validateV2(reply);
  }
  assert.equal(env.guild.mutations.filter(x => x.method === 'send').length, 1);
});

test('a verified game binding updates the original panel in place and powers private Visit Game and Links', async t => {
  const env = await environment(t);
  assert.equal((await run(env)).status, 'complete');
  const original = await readState(env);
  const timestamp = Date.now();
  const state = { schema: 1, version: 'pet-crackers-game-stats-1', guildId: GUILD_ID,
    channelId: CHANNELS.updates, botId: BOT_ID, configRevision: 1,
    config: { placeId: '45678', universeId: '12345', rootPlaceId: '45678', connectedBy: OTHER_USER_ID, connectedAt: timestamp },
    snapshot: null, lastAttemptAt: timestamp, nextFetchAt: timestamp + 120000, failures: 0, lastError: null };
  await fs.writeFile(path.join(env.dataDir, 'game-stats.json'), JSON.stringify(state));
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await readState(env)).messageId, original.messageId);
  assert.equal((await readState(env)).repostRevision, original.repostRevision);
  const updated = env.rules.messages.cache.get(original.messageId);
  assert.match(textOf(updated), /Roblox page connected/);
  assert.equal(componentsOf(updated).find(x => x.type === ComponentType.MediaGallery).items[0].media.url, EXPECTED_BANNER);
  for (const topic of ['visit_game', 'links']) {
    const interaction = makeInteraction(env, topic);
    assert.equal(await handlePanelInteraction(interaction, { dataDir: env.dataDir }), true);
    const reply = interaction.calls.at(-1).payload;
    validateV2(reply);
    assert.equal(Number(reply.flags) & MessageFlags.Ephemeral, 0);
    assert.match(JSON.stringify(reply), /https:\/\/www\.roblox\.com\/games\/45678/);
    assert.doesNotMatch(textOf(reply), /Game will be available soon/);
  }
  assert.equal(env.guild.mutations.filter(x => x.method === 'send').length, 1);

  // An unrelated saved guild cannot replace the original placeholder with a link.
  state.guildId = OTHER_GUILD_ID;
  await fs.writeFile(path.join(env.dataDir, 'game-stats.json'), JSON.stringify(state));
  const foreign = makeInteraction(env, 'visit_game');
  assert.equal(await handlePanelInteraction(foreign, { dataDir: env.dataDir }), true);
  assert.equal(foreign.calls.at(-1).payload.content, 'Game will be available soon.');
});

test('foreign messages, guilds, channels and unknown button IDs receive no response', async t => {
  const env = await environment(t);
  assert.equal((await run(env)).status, 'complete');
  const ownMessage = env.rules.messages.cache.first();
  const cases = [
    { customId: 'unrelated:rules' }, { customId: CUSTOM_ID_PREFIX + 'unknown' },
    { guildId: OTHER_GUILD_ID }, { channelId: CHANNELS.general },
    { message: { ...ownMessage, author: { id: OTHER_USER_ID } } },
    { message: { ...ownMessage, id: '400000000000000099' } },
    { message: { ...ownMessage, webhookId: '600000000000000001' } },
    { message: { ...ownMessage, components: [{}] } },
    { client: { ...env.client, user: null } },
    { isButton: () => false },
  ];
  for (const change of cases) {
    const interaction = makeInteraction(env, 'rules', change);
    assert.equal(await handlePanelInteraction(interaction, { dataDir: env.dataDir }), false);
    assert.equal(interaction.calls.length, 0);
  }
});

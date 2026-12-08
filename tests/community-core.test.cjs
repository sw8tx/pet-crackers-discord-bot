'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { PermissionFlagsBits: P, PermissionsBitField, ChannelType, Collection, MessageFlags, Client, Message } = require('../bot/node_modules/discord.js');
const core = require('../bot/community-core.cjs');

const GUILD = '100000000000000001';
const CHANNEL = '200000000000000001';
const BOT = '300000000000000001';
const IDS = ['pc:test:open', 'pc:test:mine'];
const payload = text => ({
  flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] },
  components: [
    { type: 10, content: text },
    { type: 1, components: IDS.map(custom_id => ({ type: 2, custom_id, label: custom_id, style: 2 })) },
  ],
});

async function environment(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-community-core-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const messages = new Collection();
  const me = { id: BOT, permissions: new PermissionsBitField([P.ViewChannel, P.SendMessages, P.ReadMessageHistory]) };
  const guild = { id: GUILD, available: true, roles: { everyone: { id: GUILD } }, members: { me } };
  const env = { dataDir, guild, sends: 0, edits: 0, sequence: 400000000000000000n };
  const channel = {
    id: CHANNEL, guildId: GUILD, type: ChannelType.GuildText, viewable: true, flags: { bitfield: 0n },
    permissionsFor(subject) { return subject.id === BOT ? me.permissions : new PermissionsBitField(env.private ? [] : [P.ViewChannel]); },
    messages: { cache: messages },
    async send(data) {
      assert.equal(data.enforceNonce, true);
      const state = await core.readJson(path.join(dataDir, 'test-panel.json'));
      assert.equal(state.sendAttempted, true);
      assert.equal(state.nonce, data.nonce);
      env.sends++;
      if (env.rejectOnce) { env.rejectOnce = false; throw Object.assign(new Error('Rejected'), { status: 403, code: 50013 }); }
      const message = env.add(data);
      if (env.loseOnce) { env.loseOnce = false; throw Object.assign(new Error('Lost response'), { code: 'ECONNRESET' }); }
      return message;
    },
  };
  env.add = data => {
    const message = { id: (++env.sequence).toString(), author: { id: BOT }, components: structuredClone(data.components),
      async edit(next) { env.edits++; message.components = structuredClone(next.components); return message; } };
    messages.set(message.id, message);
    return message;
  };
  channel.messages.fetch = async options => {
    if (env.fetchError) throw env.fetchError;
    if (options.message) {
      if (!messages.has(options.message)) throw Object.assign(new Error('Unknown'), { code: 10008, status: 404 });
      return messages.get(options.message);
    }
    if (env.historyOverride) return env.historyOverride;
    return new Collection([...messages].filter(([id]) => !options.before || BigInt(id) < BigInt(options.before))
      .sort(([a], [b]) => BigInt(a) > BigInt(b) ? -1 : 1).slice(0, options.limit));
  };
  guild.channels = { fetch: async id => id === CHANNEL ? channel : null };
  env.channel = channel;
  env.client = { user: { id: BOT }, guilds: { cache: new Collection([[GUILD, guild]]) } };
  await core.writeJson(path.join(dataDir, 'server-layout.json'), {
    schema: 1, guildId: GUILD, categoryIds: {}, channelIds: { support: CHANNEL }, completedVersion: null,
  });
  env.run = (extra = {}) => core.ensurePublicPanel(env.client, {
    dataDir, feature: 'test-panel', channelKey: 'support', version: 'test-panel-1',
    payload: payload('Applications'), expectedIds: IDS, ...extra,
  });
  return env;
}

test('all shared consumers reject corrupt root layout bindings before public setup', async t => {
  for (const corrupt of [
    state => { state.channelIds.rules = state.channelIds.support; },
    state => { state.categoryIds.start = state.channelIds.support; },
    state => { state.channelIds.unrecognized = '200000000000000009'; },
    state => { state.completedVersion = 'unknown-layout'; },
    state => { state.completedVersion = 'pet-crackers-layout-1'; },
    state => { state.pendingCreate = { kind: 'channel', key: 'rules', parentId: '200000000000000009' }; },
  ]) {
    const env = await environment(t);
    const filename = path.join(env.dataDir, 'server-layout.json');
    const state = await core.readJson(filename); corrupt(state);
    await core.writeJson(filename, state);
    const before = await fs.readFile(filename, 'utf8');
    await assert.rejects(env.run(), { code: 'STATE_INVALID' });
    assert.equal(env.sends, 0); assert.equal(env.edits, 0);
    assert.equal(await core.readJson(path.join(env.dataDir, 'test-panel.json')), null);
    assert.equal(await fs.readFile(filename, 'utf8'), before);
  }
});

test('shared panel saves binding before sending and concurrent starts edit only the same owned message', async t => {
  const env = await environment(t);
  const results = await Promise.all([env.run(), env.run(), env.run()]);
  assert.equal(env.sends, 1);
  assert.equal(env.edits, 0);
  assert.equal(new Set(results.map(r => r.messageId)).size, 1);
  const updated = await env.run({ version: 'test-panel-2', payload: payload('Updated applications') });
  assert.equal(updated.updated, true);
  assert.equal(updated.messageId, results[0].messageId);
  assert.equal(env.sends, 1);
  assert.equal(env.edits, 1);
});

test('shared panel reconciles a lost successful send from authoritative history without reposting', async t => {
  const env = await environment(t);
  env.loseOnce = true;
  await assert.rejects(env.run(), { code: 'ECONNRESET' });
  assert.equal((await env.run()).status, 'complete');
  assert.equal(env.sends, 1);
  assert.equal(env.channel.messages.cache.size, 1);
});

test('an uncertain send with no visible result stays blocked while explicit HTTP rejection is retryable', async t => {
  const env = await environment(t);
  env.rejectOnce = true;
  await assert.rejects(env.run(), { status: 403 });
  const file = path.join(env.dataDir, 'test-panel.json');
  let state = await core.readJson(file);
  assert.equal(state.sendAttempted, false);
  state.sendAttempted = true;
  await core.writeJson(file, state);
  await assert.rejects(env.run(), { code: 'MESSAGE_CREATE_UNCERTAIN' });
  assert.equal(env.sends, 1);
  state.sendAttempted = false;
  await core.writeJson(file, state);
  assert.equal((await env.run()).created, true);
  assert.equal(env.sends, 2);
});

test('shared panels respect deleted completed messages and never take over foreign messages', async t => {
  const env = await environment(t);
  const saved = await env.run();
  const message = env.channel.messages.cache.get(saved.messageId);
  message.author.id = '300000000000000002';
  await assert.rejects(env.run(), { code: 'MESSAGE_CONFLICT' });
  env.channel.messages.cache.delete(saved.messageId);
  await assert.rejects(env.run(), { code: 'MESSAGE_UNAVAILABLE' });
  assert.equal(env.sends, 1);
  assert.equal(env.edits, 0);
});

test('public panel refuses private destinations, ambiguous history and mismatched persisted bindings', async t => {
  const env = await environment(t);
  env.private = true;
  await assert.rejects(env.run(), { code: 'PRIVATE_CHANNEL_CONFLICT' });
  assert.equal(await core.readJson(path.join(env.dataDir, 'test-panel.json')), null);
  env.private = false;
  env.add(payload('First'));
  env.add(payload('Second'));
  await assert.rejects(env.run(), { code: 'AMBIGUOUS_EXISTING_MESSAGE' });
  const state = await core.readJson(path.join(env.dataDir, 'test-panel.json'));
  state.guildId = '100000000000000002';
  await core.writeJson(path.join(env.dataDir, 'test-panel.json'), state);
  await assert.rejects(env.run(), { code: 'GUILD_BINDING_CONFLICT' });
  assert.equal(env.sends, 0);
  assert.equal(env.edits, 0);
});

test('public panel rechecks the destination after history reads and an unsent attempt stays retryable', async t => {
  for (const change of ['privacy', 'permissions', 'deleted', 'binding']) {
    const env = await environment(t);
    const fetch = env.channel.messages.fetch;
    const channels = env.guild.channels.fetch;
    env.channel.messages.fetch = async options => {
      const result = await fetch(options);
      if (change === 'privacy') env.private = true;
      if (change === 'permissions') env.guild.members.me.permissions = new PermissionsBitField([P.ViewChannel]);
      if (change === 'deleted') env.guild.channels.fetch = async () => null;
      if (change === 'binding') {
        const layoutFile = path.join(env.dataDir, 'server-layout.json');
        const layout = await core.readJson(layoutFile);
        layout.channelIds.support = '200000000000000002';
        await core.writeJson(layoutFile, layout);
        env.guild.channels.fetch = async () => ({ ...env.channel, id: layout.channelIds.support });
      }
      return result;
    };
    await assert.rejects(env.run());
    assert.equal(env.sends, 0, change);
    assert.equal(env.edits, 0, change);
    const state = await core.readJson(path.join(env.dataDir, 'test-panel.json'));
    assert.equal(state.sendAttempted, false, change);
    assert.equal(state.messageId, null, change);
    env.channel.messages.fetch = fetch;
    env.guild.channels.fetch = channels;
    env.private = false;
    env.guild.members.me.permissions = new PermissionsBitField([P.ViewChannel, P.SendMessages, P.ReadMessageHistory]);
    if (change !== 'binding') assert.equal((await env.run()).created, true, change);
  }
});

test('a private destination discovered after the exact message read cannot be edited or reported complete', async t => {
  for (const changedPayload of [false, true]) {
    const env = await environment(t);
    const initial = await env.run();
    const original = await fs.readFile(path.join(env.dataDir, 'test-panel.json'), 'utf8');
    const fetch = env.channel.messages.fetch;
    env.channel.messages.fetch = async options => {
      const result = await fetch(options);
      env.private = true;
      return result;
    };
    await assert.rejects(env.run(changedPayload ? { payload: payload('New text') } : {}), { code: 'PRIVATE_CHANNEL_CONFLICT' });
    assert.equal(env.edits, 0);
    assert.equal(env.sends, 1);
    assert.equal(await fs.readFile(path.join(env.dataDir, 'test-panel.json'), 'utf8'), original);
    assert.equal(env.channel.messages.cache.get(initial.messageId).components[0].content, 'Applications');
  }
});

test('privacy is checked after the send marker is durable and a failed marker retirement never authorizes another POST', async t => {
  for (const retirementFails of [false, true]) {
    const env = await environment(t);
    const stateFile = path.join(env.dataDir, 'test-panel.json');
    const rename = fs.rename;
    let attempted = false;
    fs.rename = async (from, to) => {
      if (to === stateFile) {
        const state = JSON.parse(await fs.readFile(from, 'utf8'));
        if (state.sendAttempted) {
          await rename(from, to);
          attempted = true;
          env.private = true;
          return;
        }
        if (attempted && retirementFails) throw Object.assign(new Error('Synthetic disk failure'), { code: 'EIO' });
      }
      return rename(from, to);
    };
    try { await assert.rejects(env.run(), { code: retirementFails ? 'STATE_WRITE_FAILED' : 'PRIVATE_CHANNEL_CONFLICT' }); }
    finally { fs.rename = rename; }
    assert.equal(env.sends, 0);
    assert.equal((await core.readJson(stateFile)).sendAttempted, retirementFails);
    env.private = false;
    if (retirementFails) {
      await assert.rejects(env.run(), { code: 'MESSAGE_CREATE_UNCERTAIN' });
      assert.equal(env.sends, 0);
    } else assert.equal((await env.run()).created, true);
  }
});

test('ownership walks section accessories and rejects duplicate custom IDs and webhooks', () => {
  const message = { id: '400000000000000001', author: { id: BOT }, components: [
    { type: 9, components: [{ type: 10, content: 'Test' }], accessory: { type: 2, custom_id: IDS[0] } },
    { type: 1, components: [{ type: 2, custom_id: IDS[1] }] },
  ] };
  assert.equal(core.isOwnedMessage(message, BOT, new Set(IDS)), true);
  message.webhookId = '500000000000000001';
  assert.equal(core.isOwnedMessage(message, BOT, IDS), false);
  delete message.webhookId;
  message.components[1].components.push({ type: 2, custom_id: IDS[1] });
  assert.equal(core.isOwnedMessage(message, BOT, IDS), false);
});

test('real SDK application-webhook replies are accepted only by the private interaction validator', () => {
  const client = new Client({ intents: [] });
  const reply = new Message(client, {
    id: '400000000000000001', guild_id: GUILD, channel_id: CHANNEL, type: 0,
    author: { id: BOT, bot: true, username: 'Pet Crackers', discriminator: '0', avatar: null },
    webhook_id: BOT, application_id: BOT,
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    components: payload('Private browser').components,
    interaction_metadata: { id: '500000000000000001', type: 3,
      user: { id: '600000000000000001', username: 'Member', discriminator: '0', avatar: null },
      authorizing_integration_owners: { 0: GUILD }, interacted_message_id: '700000000000000001' },
  });
  assert.equal(reply.webhookId, BOT); assert.equal(reply.applicationId, BOT);
  assert.equal(core.isOwnedMessage(reply, BOT, IDS), false, 'Public ownership remains strict.');
  assert.equal(core.isOwnedInteractionReply(reply, BOT, IDS), true);
  assert.equal(reply.interactionMetadata.interactedMessageId, '700000000000000001');
});

test('private interaction ownership rejects foreign webhooks, conflicting aliases and non-private messages', () => {
  const original = { id: '400000000000000001', author: { id: BOT }, webhookId: BOT, applicationId: BOT,
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, components: payload('Private').components };
  for (const changes of [{ webhookId: '500000000000000001' }, { applicationId: '500000000000000001' },
    { webhook_id: '500000000000000001' }, { application_id: '500000000000000001' },
    { author: { id: '500000000000000001' } }, { flags: MessageFlags.IsComponentsV2 }, { flags: NaN },
    { id: 'not-a-message' }]) {
    assert.equal(core.isOwnedInteractionReply({ ...original, ...changes }, BOT, IDS), false);
  }
  assert.equal(core.isOwnedInteractionReply({ ...original, webhookId: null, applicationId: null }, BOT, IDS), true);
  assert.equal(core.isOwnedInteractionReply(original, BOT, ['pc:unissued']), false);
  const duplicate = structuredClone(original); duplicate.components[1].components.push(duplicate.components[1].components[0]);
  assert.equal(core.isOwnedInteractionReply(duplicate, BOT, IDS), false);
});

test('bounded state reads preserve corrupt files and unknown errors never expose their messages', async t => {
  const env = await environment(t);
  const file = path.join(env.dataDir, 'test-panel.json');
  await fs.writeFile(file, '{broken');
  await assert.rejects(env.run(), { code: 'STATE_INVALID' });
  assert.equal(await fs.readFile(file, 'utf8'), '{broken');
  await assert.rejects(core.readJson(file, 2), { code: 'STATE_INVALID' });
  assert.equal(core.safeCode(new Error('Private application details')), 'COMMUNITY_RETRY_PENDING');
  assert.equal(core.safeCode({ code: 'APPLICATION_LIMIT' }, new Set(['APPLICATION_LIMIT'])), 'APPLICATION_LIMIT');
  assert.throws(() => core.now({ now: () => Infinity }), { code: 'STATE_INVALID' });
  assert.equal(env.sends, 0);
});

test('an incomplete history cannot prove that a new public panel is absent', async t => {
  const env = await environment(t);
  env.historyOverride = new Collection(Array.from({ length: 100 }, (_, i) => {
    const id = (500000000000000000n + BigInt(i)).toString();
    return [id, { id, author: { id: '300000000000000002' }, components: [] }];
  }));
  await assert.rejects(env.run(), { code: 'HISTORY_UNCERTAIN' });
  assert.equal(env.sends, 0);
});

test('only a definitive Discord deletion is reported as an unavailable saved message', async t => {
  const env = await environment(t);
  const saved = await env.run();
  const originalFetch = env.channel.messages.fetch;
  env.channel.messages.fetch = async options => options.message ? null : originalFetch(options);
  await assert.rejects(env.run(), { code: 'HISTORY_UNCERTAIN' });
  assert.equal(env.sends, 1);
  env.channel.messages.fetch = originalFetch;
  env.channel.messages.cache.delete(saved.messageId);
  await assert.rejects(env.run(), { code: 'MESSAGE_UNAVAILABLE' });
});

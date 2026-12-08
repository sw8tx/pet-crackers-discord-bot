'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const SDK = require('../bot/node_modules/discord.js');
const { createMigrationHandler } = require('../bot/migration-mode.cjs');

const BOT = '300000000000000001';
const APP = '300000000000000002';
const GUILD = '100000000000000001';
const USER = '200000000000000001';
const PREFIXES = ['panel', 'bugs', 'apply', 'suggest', 'member', 'stats', 'giveaway', 'guard', 'support', 'codes', 'health'];
const COMMANDS = ['rank', 'leaderboard', 'server-status'];
function client(overrides = {}) { return { user: { id: BOT }, application: { id: APP }, ...overrides }; }
function interaction(overrides = {}) {
  const replies = [];
  const value = {
    id: '400000000000000001', guildId: GUILD, applicationId: APP,
    user: { id: USER, bot: false }, customId: 'pc:panel:rules',
    message: { author: { id: BOT }, applicationId: APP },
    isMessageComponent: () => true, isModalSubmit: () => false, isChatInputCommand: () => false,
    reply: async payload => { replies.push(payload); },
    ...overrides,
  };
  for (const name of ['deferReply', 'editReply', 'deferUpdate', 'update', 'followUp', 'showModal', 'deleteReply']) {
    value[name] = () => assert.fail('Only the first private reply is permitted: ' + name);
  }
  return { value, replies };
}
function checkNotice(payload) {
  assert.deepEqual(Object.keys(payload).sort(), ['allowedMentions', 'content', 'flags']);
  assert.equal(payload.flags, SDK.MessageFlags.Ephemeral);
  assert.deepEqual(Array.from(payload.allowedMentions.parse), []);
  assert.match(payload.content, /temporarily paused|pending/i);
  assert.match(payload.content, /not processed/i);
  assert.match(payload.content, /transfer|migration/i);
  for (const hidden of [BOT, APP, GUILD, USER, 'private-form-text', 'private-token', 'C:\\', '/data/']) {
    assert.equal(payload.content.includes(hidden), false, hidden);
  }
}

test('all existing component prefixes and slash commands get the same honest private pending notice', async () => {
  const handle = createMigrationHandler(client());
  const notices = [];
  let number = 0;
  for (const prefix of PREFIXES) {
    const item = interaction({ id: String(400000000000000100n + BigInt(number++)), customId: 'pc:' + prefix + ':existing-action' });
    assert.equal(await handle(item.value), true, prefix);
    assert.equal(item.replies.length, 1, prefix);
    checkNotice(item.replies[0]); notices.push(item.replies[0].content);
  }
  for (const commandName of COMMANDS) {
    const item = interaction({ id: String(400000000000000100n + BigInt(number++)), customId: undefined, message: undefined,
      isMessageComponent: () => false, isChatInputCommand: () => true, commandName });
    assert.equal(await handle(item.value), true, commandName);
    assert.equal(item.replies.length, 1, commandName);
    checkNotice(item.replies[0]); notices.push(item.replies[0].content);
  }
  assert.equal(new Set(notices).size, 1, 'No private status, privileges, inputs or per-feature details are disclosed.');
});

test('old submitted modals are acknowledged without reading form fields, uploads, state or permission claims', async () => {
  const subject = client();
  for (const name of ['guilds', 'channels', 'rest']) Object.defineProperty(subject, name, { get() { assert.fail('Migration must not access ' + name); } });
  const handle = createMigrationHandler(subject);
  let number = 0;
  for (const prefix of PREFIXES) {
    const item = interaction({ id: String(400000000000000200n + BigInt(number++)), customId: 'pc:' + prefix + ':saved-form',
      message: undefined, isMessageComponent: () => false, isModalSubmit: () => true });
    for (const name of ['fields', 'components', 'options', 'attachments', 'member', 'memberPermissions', 'token']) {
      Object.defineProperty(item.value, name, { get() { assert.fail('Submitted private input must not be accessed: ' + name); } });
    }
    assert.equal(await handle(item.value), true, prefix);
    assert.equal(item.replies.length, 1, prefix);
    checkNotice(item.replies[0]);
  }
});

test('foreign applications, actors, source messages and unrelated interaction types receive no reply', async () => {
  const cases = [
    { applicationId: '300000000000000099' },
    { user: { id: USER, bot: true } },
    { message: { author: { id: USER }, applicationId: APP } },
    { message: { author: { id: BOT }, applicationId: '300000000000000099' } },
    { message: undefined },
    { customId: 'pc:unknown:button' },
    { customId: 'pc:bugs' },
    { customId: 'other:pc:bugs:report' },
    { customId: 'pc:bugs:' + 'x'.repeat(100) },
    { isMessageComponent: () => false },
    { isMessageComponent: () => 'true' },
    { isMessageComponent: () => false, isChatInputCommand: () => true, commandName: 'unrelated' },
    { isMessageComponent: () => false, isModalSubmit: () => true, message: { author: { id: USER } } },
    { isMessageComponent: () => false, isModalSubmit: () => true, message: { author: { id: BOT }, applicationId: '300000000000000099' } },
  ];
  for (const change of cases) {
    const item = interaction(change);
    assert.equal(await createMigrationHandler(client())(item.value), false);
    assert.equal(item.replies.length, 0);
  }
});

test('missing and malformed snowflakes fail closed; an absent application object uses the real bot identity', async () => {
  for (const field of ['id', 'guildId', 'applicationId']) for (const value of [undefined, null, '', 'not-an-id', '1', 400000000000000001, '123456789012345678901']) {
    const item = interaction({ [field]: value });
    assert.equal(await createMigrationHandler(client())(item.value), false, field + ':' + String(value));
    assert.equal(item.replies.length, 0);
  }
  for (const subject of [client({ user: null }), client({ user: { id: 300000000000000001 } }), client({ application: { id: 'bad' } })]) {
    const item = interaction();
    assert.equal(await createMigrationHandler(subject)(item.value), false);
    assert.equal(item.replies.length, 0);
  }
  const item = interaction({ applicationId: BOT, message: { author: { id: BOT }, applicationId: BOT } });
  assert.equal(await createMigrationHandler(client({ application: null }))(item.value), true);
  checkNotice(item.replies[0]);
});

test('already acknowledged interactions are left alone and concurrent duplicate events reserve only one reply', async () => {
  for (const state of ['deferred', 'replied']) {
    const item = interaction({ [state]: true });
    assert.equal(await createMigrationHandler(client())(item.value), true);
    assert.equal(item.replies.length, 0);
  }
  let resolve; const pending = new Promise(done => { resolve = done; });
  let replies = 0;
  const item = interaction({ reply: async () => { replies++; await pending; } });
  const handle = createMigrationHandler(client());
  const first = handle(item.value);
  assert.equal(replies, 1);
  assert.equal(await handle({ ...item.value }), true);
  assert.equal(replies, 1);
  resolve();
  assert.equal(await first, true);
});

test('a lost or rejected first reply is not sent again for the same interaction ID', async () => {
  const problem = new Error('private-request-network-detail');
  let replies = 0;
  const item = interaction({ reply: async () => { replies++; throw problem; } });
  const handle = createMigrationHandler(client());
  await assert.rejects(() => handle(item.value), error => error === problem);
  assert.equal(await handle({ ...item.value }), true);
  assert.equal(replies, 1, 'The same unknown POST must not be retried.');
});

test('deduplication keeps only the last 2048 IDs while retaining the newest completed reply', async () => {
  const handle = createMigrationHandler(client());
  let replies = 0;
  for (let number = 0; number <= 2048; number++) {
    const item = interaction({ id: String(400000000000010000n + BigInt(number)), reply: async () => { replies++; } });
    assert.equal(await handle(item.value), true);
  }
  assert.equal(replies, 2049);
  const recent = interaction({ id: String(400000000000010000n + 2048n), reply: async () => { replies++; } });
  assert.equal(await handle(recent.value), true);
  assert.equal(replies, 2049);
  const oldest = interaction({ id: '400000000000010000', reply: async () => { replies++; } });
  assert.equal(await handle(oldest.value), true);
  assert.equal(replies, 2050, 'Bounded migration metadata evicts the oldest ID.');
});

test('the helper has no filesystem or feature dependencies at import, creation or modal handling', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../bot/migration-mode.cjs'), 'utf8');
  const imported = [];
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, require(id) {
    imported.push(id);
    assert.equal(id, 'discord.js', 'No migration helper may import feature code or read/write saved data.');
    return { MessageFlags: SDK.MessageFlags };
  } }, { filename: 'migration-mode.cjs', timeout: 1000 });
  const item = interaction({ message: undefined, isMessageComponent: () => false, isModalSubmit: () => true });
  assert.equal(await module.exports.createMigrationHandler(client())(item.value), true);
  assert.deepEqual(imported, ['discord.js']);
  checkNotice(item.replies[0]);
});

test('real SDK buttons, select menus, modals and commands serialize only an ephemeral message acknowledgement', async t => {
  const nativeClient = new SDK.Client({ intents: [SDK.GatewayIntentBits.Guilds] });
  t.after(() => nativeClient.destroy());
  nativeClient.user = nativeClient.users._add({ id: BOT, username: 'Pet Crackers', discriminator: '0', avatar: null, bot: true });
  nativeClient.application = { id: APP };
  const writes = [];
  nativeClient.rest.post = async (route, options) => { writes.push({ route, options }); return {}; };
  const handle = createMigrationHandler(nativeClient);
  const base = {
    application_id: APP, guild_id: GUILD, channel: { id: '500000000000000001', type: SDK.ChannelType.GuildText },
    token: 'private-token', version: 1, app_permissions: '0', entitlements: [],
    authorizing_integration_owners: {}, locale: 'en-US',
    user: { id: USER, username: 'Applicant', discriminator: '0', avatar: null, bot: false },
  };
  const message = {
    id: '600000000000000001', channel_id: base.channel.id, guild_id: GUILD,
    application_id: APP, author: { id: BOT, username: 'Pet Crackers', discriminator: '0', avatar: null, bot: true },
    content: '', timestamp: '2026-12-08T10:00:00.000Z', type: SDK.MessageType.Default,
    mentions: [], mention_roles: [], attachments: [], embeds: [], components: [], flags: SDK.MessageFlags.IsComponentsV2,
  };
  const cases = [
    new SDK.ButtonInteraction(nativeClient, { ...base, id: '400000000000000501', type: SDK.InteractionType.MessageComponent,
      message, data: { custom_id: 'pc:panel:rules', component_type: SDK.ComponentType.Button } }),
    new SDK.StringSelectMenuInteraction(nativeClient, { ...base, id: '400000000000000502', type: SDK.InteractionType.MessageComponent,
      message: { ...message, webhook_id: APP }, data: { custom_id: 'pc:support:area', component_type: SDK.ComponentType.StringSelect, values: ['private-form-text'] } }),
    new SDK.ModalSubmitInteraction(nativeClient, { ...base, id: '400000000000000503', type: SDK.InteractionType.ModalSubmit,
      data: { custom_id: 'pc:apply:submit:existing-form', components: [] } }),
    new SDK.ChatInputCommandInteraction(nativeClient, { ...base, id: '400000000000000504', type: SDK.InteractionType.ApplicationCommand,
      data: { id: '700000000000000001', name: 'server-status', type: SDK.ApplicationCommandType.ChatInput } }),
  ];
  for (const item of cases) {
    assert.equal(await handle(item), true);
    assert.equal(item.replied, true);
    assert.equal(item.ephemeral, true);
    const payload = writes.at(-1).options.body;
    assert.equal(payload.type, SDK.InteractionResponseType.ChannelMessageWithSource);
    assert.equal(payload.data.flags, SDK.MessageFlags.Ephemeral);
    assert.deepEqual(payload.data.allowed_mentions.parse, []);
    assert.match(payload.data.content, /not processed/i);
    assert.equal(payload.data.content.includes('private-form-text'), false);
    assert.equal(payload.data.content.includes('private-token'), false);
  }
  assert.equal(writes.length, cases.length);
});

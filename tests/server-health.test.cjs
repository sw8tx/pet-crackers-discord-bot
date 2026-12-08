'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  ApplicationCommand, ApplicationCommandManager, ChannelType, Client, Collection, ComponentType, Message, MessageFlags, MessageFlagsBitField,
  PermissionsBitField, PermissionFlagsBits: P, Status, createComponentBuilder,
} = require('../bot/node_modules/discord.js');
const { provisionServerHealth, handleServerHealthInteraction, readHealthSnapshot, COMMAND, STATUS_FILES } = require('../bot/server-health.cjs');
const { HEALTH_PREFIX: PREFIX, HEALTH_PERMISSIONS_PREFIX: PERMISSIONS_PREFIX,
  HEALTH_OVERVIEW_PREFIX: OVERVIEW_PREFIX, HEALTH_SETUP_PREFIX: SETUP_PREFIX, buildHealthDashboard } = require('../bot/server-health-content.cjs');
const { SETUP_ISSUE_TEXT } = require('../bot/setup-diagnostics.cjs');
const { readReleaseVersion } = require('../bot/release-info.cjs');

const GUILD = '100000000000000001';
const OTHER_GUILD = '100000000000000002';
const CHANNEL = '200000000000000001';
const BOT = '300000000000000001';
const ADMIN = '400000000000000001';
const OTHER = '400000000000000002';
const TIME = Date.parse('2026-12-07T22:00:00.000Z');
const clone = value => JSON.parse(JSON.stringify(value));
const opts = env => ({ dataDir: env.dir, now: () => env.time });
const run = env => provisionServerHealth(env.client, opts(env));
const handle = (env, event) => handleServerHealthInteraction(event, opts(env));
const readState = env => fs.readFile(path.join(env.dir, 'server-health.json'), 'utf8').then(JSON.parse);
const readView = (env, user = ADMIN) => fs.readFile(path.join(env.dir, 'server-health', 'views', user + '.json'), 'utf8').then(JSON.parse);
function payloadText(payload) { return payload.components.map(component => component.content || '').join('\n'); }
function responseText(event) { return event.calls.filter(call => call.payload?.components).map(call => payloadText(call.payload)).join('\n'); }
function validateV2(payload) {
  assert.ok(Number(payload.flags) & MessageFlags.IsComponentsV2);
  assert.equal(payload.content, undefined);
  assert.equal(payload.embeds, undefined);
  assert.deepEqual(payload.allowedMentions.parse, []);
  assert.ok(payloadText(payload).length <= 4000);
  assert.ok(payload.components.length <= 40);
  for (const component of payload.components) {
    assert.notEqual(component.type, ComponentType.Container);
    createComponentBuilder(component).toJSON();
  }
}
async function environment(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-server-health-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const guild = { id: GUILD, ownerId: ADMIN, available: true, emojis: { cache: new Collection() } };
  const client = { user: { id: BOT }, application: { id: BOT }, guilds: { cache: new Collection([[GUILD, guild]]) },
    isReady: () => true, ws: { ping: 38.25, shards: new Collection([[0, { id: 0, status: Status.Ready }]]) }, uptime: 90061000 };
  guild.client = client;
  const commands = new Collection();
  const env = { dir, guild, client, commands, time: TIME, mutations: [], messages: new Collection(), nextInteraction: 500000000000000000n, nextMessage: 600000000000000000n };
  env.currentAdmin = true;
  env.authorityReads = [];
  const authorityRead = async stage => { env.authorityReads.push(stage); await env.authorityGuard?.(stage); };
  const everyone = { id: GUILD, guild, permissions: new PermissionsBitField() };
  guild.fetch = async () => { await authorityRead('guild'); return guild; };
  guild.roles = { everyone, fetch: async () => {
    await authorityRead('roles');
    return new Collection([[GUILD, everyone]]);
  } };
  guild.members = { fetch: async options => {
    assert.deepEqual(options, { user: ADMIN, force: true, cache: false });
    await authorityRead('member');
    if (env.authorityError) throw env.authorityError;
    return { id: ADMIN, guild, user: { id: ADMIN, bot: false },
      permissions: new PermissionsBitField(env.currentAdmin ? P.Administrator : 0n) };
  } };
  let nextCommand = 700000000000000000n;
  env.addCommand = (data, id = (++nextCommand).toString()) => {
    const raw = ApplicationCommandManager.transformCommand(data);
    const command = new ApplicationCommand(client, {
      ...clone(raw), id, application_id: BOT, guild_id: GUILD,
      name_localizations: null, description_localizations: null,
    }, guild);
    commands.set(id, command);
    return command;
  };
  guild.commands = {
    fetch: async () => { env.ioGuard?.(); if (env.fetchError) throw env.fetchError; return new Collection(commands); },
    create: async data => {
      env.ioGuard?.(); env.mutations.push({ action: 'create', data });
      const command = env.addCommand(data);
      if (env.loseCommandResponse) { env.loseCommandResponse = false; throw Object.assign(new Error('Lost command response'), { code: 'ECONNRESET' }); }
      return command;
    },
    edit: async (id, data) => { env.ioGuard?.(); env.mutations.push({ action: 'edit', id, data }); return env.addCommand(data, id); },
    set: () => assert.fail('Never bulk-register commands.'),
    delete: () => assert.fail('Never delete existing commands.'),
  };
  await fs.writeFile(path.join(dir, 'server-layout.json'), JSON.stringify({ schema: 1, guildId: GUILD,
    categoryIds: {}, channelIds: { general: CHANNEL }, completedVersion: null }));
  return env;
}
async function prepared(t) { const env = await environment(t); assert.equal((await run(env)).status, 'complete'); return env; }
function interaction(env, changes = {}) {
  const calls = [];
  const event = {
    id: (++env.nextInteraction).toString(), client: env.client, guildId: GUILD, guild: env.guild, channelId: CHANNEL,
    user: { id: ADMIN, bot: false }, memberPermissions: new PermissionsBitField(P.Administrator),
    commandName: 'server-status', commandId: env.commands.find(command => command.name === 'server-status')?.id,
    isChatInputCommand: () => true, isButton: () => false, deferred: false, replied: false, calls,
    async deferReply(payload) { assert.ok(payload.flags & MessageFlags.Ephemeral); this.deferred = true; calls.push({ action: 'defer', payload }); },
    async deferUpdate() { this.deferred = true; calls.push({ action: 'update-defer' }); },
    async editReply(payload) {
      assert.equal(this.deferred, true);
      assert.equal(Number(payload.flags) & MessageFlags.Ephemeral, 0);
      validateV2(payload);
      let message = this.message || { id: (++env.nextMessage).toString(), author: { id: BOT }, webhookId: null };
      if (env.sdkReplyClient) message = new Message(env.sdkReplyClient, {
        id: message.id, guild_id: GUILD, channel_id: CHANNEL, type: 0,
        author: { id: BOT, bot: true, username: 'Pet Crackers', discriminator: '0', avatar: null },
        webhook_id: BOT, application_id: BOT, flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        components: clone(payload.components),
      });
      else {
        message.components = clone(payload.components);
        message.flags = new MessageFlagsBitField(MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral);
      }
      env.messages.set(message.id, message);
      this.replyMessage = message;
      this.replied = true;
      calls.push({ action: 'edit', payload });
      if (env.loseEditResponse) { env.loseEditResponse = false; throw new Error('Uncertain edit'); }
      return message;
    },
    async followUp(payload) { assert.ok(payload.flags & MessageFlags.Ephemeral); calls.push({ action: 'followup', payload }); this.replied = true; },
    async reply(payload) { assert.ok(payload.flags & MessageFlags.Ephemeral); calls.push({ action: 'reply', payload }); this.replied = true; },
    ...changes,
  };
  return event;
}
async function dashboard(env, changes = {}) { const event = interaction(env, changes); await handle(env, event); return event; }
function refresh(env, view, changes = {}) {
  return interaction(env, { isChatInputCommand: () => false, isButton: () => true, customId: PREFIX + view.nonce,
    message: env.messages.get(view.messageId), ...changes });
}
async function writeStatuses(env, changes = {}) {
  await Promise.all(STATUS_FILES.map(([filename]) => fs.writeFile(path.join(env.dir, filename), JSON.stringify({
    status: 'complete', guildId: GUILD, updatedAt: new Date(env.time).toISOString(), ...changes,
  }))));
}
async function permissionEnvironment(t) {
  const env = await prepared(t);
  await writeStatuses(env);
  env.permissionReads = [];
  env.rolePermissions = new PermissionsBitField(PermissionsBitField.All & ~P.Administrator);
  env.publicPermissions = new PermissionsBitField([P.ViewChannel, P.SendMessages, P.ReadMessageHistory]);
  const everyone = { id: GUILD, guild: env.guild, permissions: new PermissionsBitField(P.ViewChannel) };
  const botRole = { id: '800000000000000001', guild: env.guild, permissions: env.rolePermissions, name: 'SECRET_ROLE_NAME' };
  env.freshRoles = new Collection([[everyone.id, everyone], [botRole.id, botRole]]);
  const me = { id: BOT, guild: env.guild, get permissions() { return env.rolePermissions; } };
  env.guild.roles = { everyone, cache: new Collection(), fetch: async (...args) => {
    assert.deepEqual(args, []);
    env.permissionReads.push('roles');
    await env.permissionGuard?.('roles');
    if (env.rolesError) throw env.rolesError;
    // The pinned SDK refreshes fetched definitions in its cache; authority
    // must not be tested against an impossible empty-cache success response.
    for (const [id, role] of env.freshRoles) env.guild.roles.cache.set(id, role);
    return env.freshRoles;
  } };
  env.guild.members = { ...env.guild.members, me: { id: BOT, permissions: new PermissionsBitField() }, fetchMe: async options => {
    assert.deepEqual(options, { force: true });
    env.permissionReads.push('member');
    await env.permissionGuard?.('member');
    return env.memberOverride || me;
  } };
  env.sources = new Map();
  env.layout = { schema: 1, guildId: GUILD, categoryIds: {}, channelIds: {}, completedVersion: null };
  for (const [index, key] of ['rules', 'bug-reports', 'support', 'welcome', 'suggestions', 'giveaways', 'updates', 'codes'].entries()) {
    const id = (200000000000000010n + BigInt(index)).toString();
    env.layout.channelIds[key] = id;
    env.sources.set(id, { id, guildId: GUILD, type: ChannelType.GuildText, name: 'SECRET_CHANNEL_NAME',
      permissionsFor: subject => subject.id === GUILD ? new PermissionsBitField(P.ViewChannel) : env.publicPermissions });
  }
  env.guild.channels = { fetch: async (id, options) => {
    assert.deepEqual(options, { force: true });
    assert.ok([...Object.values(env.layout.channelIds)].includes(id), 'Only exact saved public sources may be read.');
    env.permissionReads.push(id);
    await env.permissionGuard?.(id);
    if (env.channelError) throw env.channelError;
    return env.sources.get(id) || null;
  } };
  await fs.writeFile(path.join(env.dir, 'server-layout.json'), JSON.stringify(env.layout));
  return env;
}
async function permissionFailure(env, filename, changes = {}) {
  await fs.writeFile(path.join(env.dir, filename), JSON.stringify({ status: 'pending', code: 'MISSING_PERMISSIONS',
    guildId: GUILD, updatedAt: new Date(env.time).toISOString(), ...changes }));
}
function prepareSetupReads(env) {
  env.setupReads = [];
  const everyone = { id: GUILD, guild: env.guild, name: '@everyone', managed: false, rawPosition: 0,
    permissions: new PermissionsBitField(P.ViewChannel) };
  env.guild.roles.everyone = everyone;
  env.guild.roles.cache = new Collection([[GUILD, everyone]]);
  env.guild.roles.fetch = async () => {
    env.setupReads.push('roles');
    await env.setupGuard?.('roles');
    return new Collection(env.guild.roles.cache);
  };
  env.guild.channels = { fetch: async (...args) => {
    assert.deepEqual(args, []);
    env.setupReads.push('channels');
    await env.setupGuard?.('channels');
    return new Collection();
  } };
}
function permissionSnapshot(env, changes = {}) {
  return readHealthSnapshot(env.client, env.dir, { guild: env.guild, layout: env.layout, botId: BOT },
    { ...opts(env), includePermissions: true, ...changes });
}

test('registers only its guild-scoped administrator command and preserves unrelated definitions', async t => {
  const env = await environment(t);
  const unrelated = env.addCommand({ name: 'other-command', type: 1, description: 'Unrelated command', options: [] });
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.mutations.length, 1);
  assert.equal(env.mutations[0].data.name, 'server-status');
  assert.equal(env.mutations[0].data.defaultMemberPermissions, P.Administrator);
  assert.equal(env.commands.get(unrelated.id), unrelated);
});

test('lost command registration recovers exact SDK configuration without duplicates', async t => {
  const env = await environment(t);
  env.loseCommandResponse = true;
  assert.equal((await run(env)).status, 'pending');
  assert.equal((await readState(env)).commandId, null);
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.mutations.length, 1);
  assert.equal(env.commands.size, 1);
});

test('conflicting or manually deleted commands are not overwritten or recreated', async t => {
  for (const kind of ['description', 'permissions', 'foreign', 'deleted']) {
    const env = await environment(t);
    if (kind === 'deleted') {
      await run(env);
      env.commands.clear();
      assert.equal((await run(env)).code, 'SAVED_COMMAND_UNAVAILABLE');
      assert.equal(env.mutations.length, 1);
    } else {
      const command = env.addCommand({ ...COMMAND, ...(kind === 'description' ? { description: 'Different purpose' } : {}),
        ...(kind === 'permissions' ? { defaultMemberPermissions: null } : {}) });
      if (kind === 'foreign') command.applicationId = OTHER;
      assert.equal((await run(env)).code, 'COMMAND_NAME_CONFLICT', kind);
      assert.equal(env.mutations.length, 0, kind);
    }
  }
});

test('source-bound registration state cannot reset into a different server or bot', async t => {
  const env = await prepared(t);
  const file = path.join(env.dir, 'server-health.json');
  const state = await readState(env);
  await fs.writeFile(file, JSON.stringify({ ...state, guildId: OTHER_GUILD }));
  assert.equal((await run(env)).code, 'GUILD_BINDING_CONFLICT');
  await fs.writeFile(file, JSON.stringify({ ...state, botId: OTHER }));
  assert.equal((await run(env)).code, 'BOT_BINDING_CONFLICT');
  await fs.writeFile(file, '{broken');
  assert.equal((await run(env)).code, 'STATE_INVALID');
  assert.equal(await fs.readFile(file, 'utf8'), '{broken');
  assert.equal(env.mutations.length, 1);
});

test('runtime authorization rejects nonadministrators before opening any status or control files', async t => {
  const env = await prepared(t);
  const originalRead = fs.readFile;
  const readPaths = [];
  fs.readFile = async (...args) => { readPaths.push(String(args[0])); return originalRead(...args); };
  try {
    const event = await dashboard(env, { user: { id: OTHER, bot: false }, memberPermissions: new PermissionsBitField() });
    assert.match(responseText(event), /Only server administrators/);
    assert.equal(event.calls[0].action, 'defer');
    assert.deepEqual(readPaths, []);
  } finally { fs.readFile = originalRead; }
});

test('private dashboard acknowledges before local I/O and uses real SDK V2 components', async t => {
  const env = await prepared(t);
  await writeStatuses(env);
  const event = interaction(env);
  const originalRead = fs.readFile;
  fs.readFile = async (...args) => { assert.equal(event.deferred, true); return originalRead(...args); };
  try { await handle(env, event); }
  finally { fs.readFile = originalRead; }
  validateV2(event.calls.find(call => call.action === 'edit').payload);
  assert.equal(event.calls[0].action, 'defer');
  assert.match(responseText(event), /Connected/);
  assert.match(responseText(event), /1d 1h 1m/);
  assert.match(responseText(event), /38 ms/);
  assert.match(responseText(event), /2026-12-07 22:00:00 UTC/);
  const view = await readView(env);
  assert.equal(view.messageId, event.replyMessage.id);
  assert.equal(view.userId, ADMIN);
});

test('a queued dashboard checks current authority instead of the old interaction permission snapshot', async t => {
  const env = await prepared(t);
  await writeStatuses(env);
  const event = interaction(env);
  env.guild.ownerId = OTHER;
  env.currentAdmin = false;
  env.authorityGuard = async () => assert.equal(event.deferred, true);
  await handle(env, event);
  assert.match(responseText(event), /Only server administrators/);
  assert.doesNotMatch(responseText(event), /Connected|XP & ranks/);
  await assert.rejects(readView(env), { code: 'ENOENT' });
  assert.deepEqual(env.authorityReads, ['guild', 'roles', 'member']);
});

test('administrator revocation during a permission probe withholds the new page and preserves the saved view', async t => {
  const env = await permissionEnvironment(t);
  await permissionFailure(env, 'support-desk-status.json');
  await dashboard(env);
  const before = await readView(env);
  const messageBefore = clone(env.messages.get(before.messageId).components);
  const event = refresh(env, before, { customId: PERMISSIONS_PREFIX + before.nonce });
  env.permissionGuard = async stage => {
    if (stage === env.layout.channelIds.support) {
      env.guild.ownerId = OTHER;
      env.currentAdmin = false;
    }
  };
  await handle(env, event);
  assert.match(responseText(event), /Only server administrators/);
  assert.equal(event.calls.some(call => call.action === 'edit'), false);
  assert.deepEqual(await readView(env), before);
  assert.deepEqual(env.messages.get(before.messageId).components, messageBefore);
});

test('unavailable current administrator evidence exposes no dashboard, raw error or new view state', async t => {
  const env = await prepared(t);
  env.authorityError = new Error('PRIVATE_DISCORD_ERROR');
  const event = await dashboard(env);
  assert.match(responseText(event), /administrator access could not be verified/i);
  assert.doesNotMatch(responseText(event), /PRIVATE_DISCORD_ERROR|Connected|XP & ranks/);
  await assert.rejects(readView(env), { code: 'ENOENT' });
});

test('a saved health binding keeps root-layout failures diagnosable without repairing setup', async t => {
  for (const kind of ['missing', 'invalid-json', 'duplicate-id', 'unknown-key']) {
    const env = await prepared(t);
    await writeStatuses(env);
    const file = path.join(env.dir, 'server-layout.json');
    let bytes;
    if (kind === 'missing') await fs.unlink(file);
    else {
      const state = JSON.parse(await fs.readFile(file, 'utf8'));
      if (kind === 'duplicate-id') state.channelIds.rules = CHANNEL;
      if (kind === 'unknown-key') state.channelIds.secret = '200000000000000099';
      bytes = kind === 'invalid-json' ? '{broken-private-detail' : JSON.stringify(state);
      await fs.writeFile(file, bytes);
    }
    const event = await dashboard(env);
    assert.match(responseText(event), /Server Health/, kind);
    assert.match(responseText(event), kind === 'missing' ? /saved channel setup is missing/i : /saved channel setup is invalid/i, kind);
    assert.match(responseText(event), /XP & ranks/, kind);
    assert.doesNotMatch(responseText(event), /broken-private-detail|200000000000000099/);
    assert.equal(env.mutations.length, 1, 'Only the initial command registration is allowed.');
    if (kind === 'missing') await assert.rejects(fs.readFile(file), { code: 'ENOENT' });
    else assert.equal(await fs.readFile(file, 'utf8'), bytes);
    const view = await readView(env);
    const repeated = refresh(env, view); await handle(env, repeated);
    assert.match(responseText(repeated), /Server Health/);
  }
});

test('layout-independent diagnosis still requires the exact saved command, server, bot and current administrator', async t => {
  for (const kind of ['missing-health', 'invalid-health', 'wrong-bot', 'wrong-command', 'wrong-server', 'revoked']) {
    const env = await prepared(t);
    await fs.unlink(path.join(env.dir, 'server-layout.json'));
    const health = path.join(env.dir, 'server-health.json');
    if (kind === 'missing-health') await fs.unlink(health);
    if (['invalid-health', 'wrong-bot', 'wrong-server'].includes(kind)) {
      const state = await readState(env);
      if (kind === 'wrong-bot') state.botId = OTHER;
      if (kind === 'wrong-server') state.guildId = OTHER_GUILD;
      await fs.writeFile(health, kind === 'invalid-health' ? '[]' : JSON.stringify(state));
    }
    if (kind === 'revoked') { env.guild.ownerId = OTHER; env.currentAdmin = false; }
    const event = await dashboard(env, kind === 'wrong-command' ? { commandId: '700000000000000099' } : {});
    assert.doesNotMatch(responseText(event), /XP & ranks|Running release/, kind);
    await assert.rejects(readView(env), { code: 'ENOENT' });
    assert.equal(env.mutations.length, 1);
  }
});

test('uncertain initial health acknowledgements never trigger another response or change the saved private view', async t => {
  const env = await prepared(t);
  const initial = interaction(env, {
    async deferReply() { this.calls.push({ action: 'defer-attempt' }); throw new Error('Response lost'); },
  });
  await handle(env, initial);
  assert.deepEqual(initial.calls.map(call => call.action), ['defer-attempt']);
  await assert.rejects(readView(env), { code: 'ENOENT' });

  await dashboard(env);
  const view = await readView(env);
  const refreshEvent = refresh(env, view, {
    async deferUpdate() { this.calls.push({ action: 'update-defer-attempt' }); throw new Error('Response lost'); },
  });
  await handle(env, refreshEvent);
  assert.deepEqual(refreshEvent.calls.map(call => call.action), ['update-defer-attempt']);
  assert.deepEqual(await readView(env), view);
});

test('real SDK application-webhook health replies remain bound and refreshable while foreign application replies are rejected', async t => {
  const env = await prepared(t);
  env.sdkReplyClient = new Client({ intents: [] });
  t.after(() => env.sdkReplyClient.destroy());
  const initial = await dashboard(env);
  assert.ok(initial.replyMessage instanceof Message);
  assert.equal(initial.replyMessage.webhookId, BOT);
  assert.equal(initial.replyMessage.applicationId, BOT);
  const view = await readView(env);
  assert.equal(view.messageId, initial.replyMessage.id);
  const checks = refresh(env, view, { customId: PERMISSIONS_PREFIX + view.nonce });
  await handle(env, checks);
  assert.equal(checks.replyMessage.id, view.messageId);
  assert.match(responseText(checks), /No permission failures are currently reported/);
  for (const changes of [{ webhookId: OTHER }, { applicationId: OTHER }]) {
    const saved = await readView(env);
    const foreign = refresh(env, saved, { message: { ...checks.replyMessage, ...changes } });
    assert.equal(await handle(env, foreign), false);
    assert.deepEqual(foreign.calls, []);
  }
});

test('status projection reads only the explicit allowlist and omits secrets, records, PIDs and arbitrary error strings', async t => {
  const env = await prepared(t);
  await writeStatuses(env, { status: 'pending', code: 'PRIVATE_TOKEN_STRING', fields: { password: 'FORM_PRIVATE' }, token: 'SECRET_TOKEN',
    path: '/private/location', message: 'SECRET_RAW_ERROR', pid: 987654 });
  await fs.writeFile(path.join(env.dir, 'support-desk-status.json'), JSON.stringify({ status: 'pending', guildId: GUILD,
    code: 'SUPPORT_CHANNEL_CONFLICT', updatedAt: new Date(env.time).toISOString(),
    ticket: { details: 'SECRET_SUPPORT_DETAILS' }, channelPath: '/private/support' }));
  await fs.writeFile(path.join(env.dir, 'runner-status.json'), JSON.stringify({ schema: 1, botPid: process.pid, pid: process.ppid,
    state: 'online', version: '2026.12.07.13', updatedAt: new Date(env.time).toISOString(), lastError: 'SECRET_LAUNCHER_ERROR',
    token: 'SECRET_RUNNER_TOKEN', directory: '/private/launcher' }));
  await fs.writeFile(path.join(env.dir, 'applications.json'), JSON.stringify({ forms: { secret: 'SECRET_APPLICATION' } }));
  const originalRead = fs.readFile;
  const reads = [];
  fs.readFile = async (...args) => { reads.push(path.basename(String(args[0]))); return originalRead(...args); };
  let snapshot;
  try { snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env)); }
  finally { fs.readFile = originalRead; }
  assert.deepEqual(new Set(reads), new Set([...STATUS_FILES.map(([filename]) => filename), 'runner-status.json']));
  const serialized = JSON.stringify(snapshot);
  for (const marker of ['SECRET', 'PRIVATE_TOKEN_STRING', 'FORM_PRIVATE', '/private/', '987654', 'botPid', 'lastError']) assert.equal(serialized.includes(marker), false, marker);
  assert.deepEqual(Object.keys(snapshot.runner).sort(), ['state', 'updatedAt', 'version']);
  assert.equal(snapshot.runner.version, '2026.12.07.13');
  assert.equal(snapshot.buildVersion, readReleaseVersion(), 'The current code directory supplies its own build identity.');
  assert.deepEqual(snapshot.features.find(row => row.label === 'Support Desk'), {
    label: 'Support Desk', phase: 'attention', checkedAt: new Date(env.time).toISOString(),
    help: 'Review Support Desk channel privacy and the saved setup.',
  });
  const payload = buildHealthDashboard({ snapshot, nonce: 'a'.repeat(24) });
  validateV2(payload);
  assert.match(payloadText(payload), /\*\*Support Desk\*\*/);
  assert.ok(payloadText(payload).length < 4000);
});

test('Game Codes is the fourteenth allowlisted health row and exposes only fixed safe status hints', async t => {
  const env = await prepared(t);
  await writeStatuses(env);
  assert.equal(STATUS_FILES.length, 14);
  assert.deepEqual(STATUS_FILES.at(-1), ['game-codes-status.json', 'Game Codes']);
  await fs.writeFile(path.join(env.dir, 'game-codes.json'), JSON.stringify({
    code: 'PRIVATE_UNPUBLISHED_CODE', reward: 'PRIVATE_REWARD_DESCRIPTION', host: ADMIN,
  }));
  const expected = new Map([
    ['CODE_DUPLICATE', 'This game code already exists; choose a different code.'],
    ['CODE_LIMIT', 'The active code limit has been reached; close an existing code before adding another.'],
    ['CODE_CAPACITY', 'Code storage is full; existing entries are preserved.'],
    ['CODE_CLOSED', 'This code has already expired or been closed.'],
  ]);
  for (const [code, help] of expected) {
    await fs.writeFile(path.join(env.dir, 'game-codes-status.json'), JSON.stringify({ status: 'pending',
      guildId: GUILD, code, updatedAt: new Date(env.time).toISOString(),
      gameCode: 'PRIVATE_UNPUBLISHED_CODE', reward: 'PRIVATE_REWARD_DESCRIPTION', host: ADMIN,
    }));
    const originalRead = fs.readFile;
    const reads = [];
    fs.readFile = async (...args) => { reads.push(path.basename(String(args[0]))); return originalRead(...args); };
    let snapshot;
    try { snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env)); }
    finally { fs.readFile = originalRead; }
    assert.equal(reads.includes('game-codes.json'), false);
    assert.deepEqual(snapshot.features.at(-1), { label: 'Game Codes', phase: 'attention',
      checkedAt: new Date(env.time).toISOString(), help });
    const payload = buildHealthDashboard({ snapshot, nonce: 'a'.repeat(24) });
    validateV2(payload);
    assert.match(payloadText(payload), /\*\*Game Codes\*\*/);
    assert.equal(payloadText(payload).includes(help), true);
    assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE_UNPUBLISHED_CODE|PRIVATE_REWARD_DESCRIPTION/);
  }
});

test('missing, corrupt, oversize and cross-server status reports are isolated from the connected bot status', async t => {
  const env = await prepared(t);
  await writeStatuses(env);
  await fs.unlink(path.join(env.dir, STATUS_FILES[0][0]));
  await fs.writeFile(path.join(env.dir, STATUS_FILES[1][0]), '{broken');
  await fs.writeFile(path.join(env.dir, STATUS_FILES[2][0]), JSON.stringify({ oversized: 'x'.repeat(128 * 1024) }));
  await fs.writeFile(path.join(env.dir, STATUS_FILES[3][0]), JSON.stringify({ status: 'complete', guildId: OTHER_GUILD, updatedAt: new Date(env.time).toISOString() }));
  const snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env));
  assert.equal(snapshot.connected, true);
  assert.deepEqual(snapshot.features.slice(0, 4).map(row => row.phase), ['waiting', 'unavailable', 'unavailable', 'unavailable']);
  assert.equal(snapshot.features[4].phase, 'ready');
});

test('old and future feature reports never claim current readiness while keeping the last useful diagnosis', async t => {
  const env = await prepared(t);
  await writeStatuses(env);
  const filename = path.join(env.dir, 'support-desk-status.json');
  for (const [offset, phase, freshness] of [
    [-5 * 60_000, 'ready', undefined], [-5 * 60_000 - 1, 'stale', 'overdue'],
    [60_000, 'ready', undefined], [60_001, 'stale', 'future'],
  ]) {
    await fs.writeFile(filename, JSON.stringify({ status: 'complete', guildId: GUILD,
      updatedAt: new Date(env.time + offset).toISOString() }));
    const snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env));
    const row = snapshot.features.find(feature => feature.label === 'Support Desk');
    assert.equal(row.phase, phase, String(offset));
    assert.equal(row.freshness, freshness, String(offset));
    assert.equal(snapshot.connected, true);
  }
  await fs.writeFile(filename, JSON.stringify({ status: 'pending', guildId: GUILD,
    code: 'PRIVATE_CHANNEL_CONFLICT', updatedAt: new Date(env.time - 6 * 60_000).toISOString() }));
  let snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env));
  let row = snapshot.features.find(feature => feature.label === 'Support Desk');
  assert.equal(row.phase, 'stale');
  assert.match(row.help, /privacy changed/);
  let payload = buildHealthDashboard({ snapshot, nonce: 'a'.repeat(24) });
  validateV2(payload);
  assert.match(payloadText(payload), /Check overdue/);
  assert.match(payloadText(payload), /earlier check/);
  await fs.writeFile(filename, JSON.stringify({ status: 'complete', guildId: GUILD,
    updatedAt: new Date(env.time + 60_001).toISOString() }));
  snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env));
  payload = buildHealthDashboard({ snapshot, nonce: 'a'.repeat(24) });
  assert.match(payloadText(payload), /Clock mismatch/);
  assert.match(payloadText(payload), /computer.*clock/);
  await writeStatuses(env);
  snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env));
  assert.equal(snapshot.features.find(feature => feature.label === 'Support Desk').phase, 'ready');
});

test('impossible calendar dates are unavailable rather than normalized into a plausible status time', async t => {
  const env = await prepared(t);
  await writeStatuses(env);
  await fs.writeFile(path.join(env.dir, 'support-desk-status.json'), JSON.stringify({
    status: 'complete', guildId: GUILD, updatedAt: '2026-02-30T10:00:00.000Z',
  }));
  const snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env));
  const row = snapshot.features.find(feature => feature.label === 'Support Desk');
  assert.equal(row.phase, 'unavailable');
  assert.equal(row.checkedAt, null);
});

test('successful one-time setup reports stay historical configuration evidence while pending setup still becomes overdue', async t => {
  const env = await prepared(t);
  await writeStatuses(env);
  const oneTime = STATUS_FILES.slice(0, 3);
  for (const [filename] of oneTime) await fs.writeFile(path.join(env.dir, filename), JSON.stringify({
    status: 'complete', guildId: GUILD, updatedAt: new Date(env.time - 30 * 86400_000).toISOString(),
  }));
  let snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env));
  assert.deepEqual(snapshot.features.slice(0, 3).map(row => row.phase), ['configured', 'configured', 'configured']);
  let payload = buildHealthDashboard({ snapshot, nonce: 'a'.repeat(24) });
  validateV2(payload);
  assert.equal((payloadText(payload).match(/Setup completed/g) || []).length, 3);
  assert.equal((payloadText(payload).match(/Recorded:/g) || []).length, 3);
  assert.doesNotMatch(payloadText(payload), /Check overdue|automatic checks continue/);
  await fs.writeFile(path.join(env.dir, oneTime[0][0]), JSON.stringify({ status: 'pending', guildId: GUILD,
    code: 'MISSING_PERMISSIONS', updatedAt: new Date(env.time - 6 * 60_000).toISOString() }));
  await fs.writeFile(path.join(env.dir, oneTime[1][0]), JSON.stringify({ status: 'complete', guildId: GUILD,
    updatedAt: new Date(env.time + 60_001).toISOString() }));
  snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env));
  assert.deepEqual(snapshot.features.slice(0, 3).map(row => row.phase), ['stale', 'stale', 'configured']);
  assert.equal(snapshot.features[0].freshness, 'overdue');
  assert.equal(snapshot.features[1].freshness, 'future');
});

test('bounded community integrity progress uses only safe counters and never hides setup errors behind Coming Soon', async t => {
  const env = await prepared(t);
  await writeStatuses(env);
  for (const [filename, label] of [['giveaways-status.json', 'Giveaways'], ['game-codes-status.json', 'Game Codes']]) {
    for (const remaining of [0, 1, 1000, -1, 1001, 'PRIVATE_RECORD_NAME']) {
      await fs.writeFile(path.join(env.dir, filename), JSON.stringify({ status: 'pending', guildId: GUILD,
        code: 'INTEGRITY_CHECK_PENDING', integrityRemaining: remaining, updatedAt: new Date(env.time).toISOString(),
        records: ['PRIVATE_RECORD_NAME'], reason: 'PRIVATE_REASON' }));
      const snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env));
      const row = snapshot.features.find(feature => feature.label === label);
      assert.equal(row.phase, 'attention');
      assert.match(row.help, /saved entries/);
      if (Number.isSafeInteger(remaining) && remaining >= 0 && remaining <= 1000) assert.match(row.help, new RegExp(remaining + ' remaining'));
      assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE_RECORD_NAME|PRIVATE_REASON/);
    }
  }
  await fs.writeFile(path.join(env.dir, 'game-stats-status.json'), JSON.stringify({ status: 'pending', guildId: GUILD,
    code: 'STATE_INVALID', connected: false, updatedAt: new Date(env.time).toISOString() }));
  const snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env));
  const row = snapshot.features.find(feature => feature.label === 'Roblox live statistics');
  assert.equal(row.phase, 'attention');
  assert.match(row.help, /not been reset/);
});

test('all fourteen overdue diagnoses remain within real V2 limits with clock guidance and full custom emoji IDs', async t => {
  const env = await prepared(t);
  await writeStatuses(env, { status: 'pending', code: 'ROLE_ACCESS_CONFLICT', updatedAt: new Date(env.time - 6 * 60_000).toISOString() });
  await fs.writeFile(path.join(env.dir, 'server-guard-status.json'), JSON.stringify({ status: 'pending', guildId: GUILD,
    code: 'PRIVATE_CHANNEL_CONFLICT', mentionProtection: 'pending', mentionProtectionCode: 'MISSING_PERMISSIONS',
    updatedAt: new Date(env.time + 60_001).toISOString() }));
  const snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env));
  const payload = buildHealthDashboard({ snapshot, nonce: 'f'.repeat(24),
    emojiIds: { pc_shield: '9999999999999999999999', pc_refresh: '9999999999999999999998', pc_key: '9999999999999999999997' } });
  validateV2(payload);
  assert.equal(snapshot.features.filter(row => row.phase === 'stale').length, 14);
  assert.doesNotMatch(payloadText(payload), /✅ Ready/);
  assert.match(payloadText(payload), /earlier check/);
  assert.match(payloadText(payload), /computer.*clock/);
});

test('only the current launcher process can report a running version; invalid runtime metrics stay unavailable', async t => {
  const env = await prepared(t);
  const filename = path.join(env.dir, 'runner-status.json');
  const valid = { schema: 1, botPid: process.pid, pid: process.ppid, state: 'online', version: '2026.12.07.13', updatedAt: new Date(env.time).toISOString() };
  for (const changes of [{ botPid: process.pid + 1 }, { pid: process.ppid + 1 }, { version: '<@everyone>' },
    { targetVersion: '<@everyone>' }, { targetVersion: 123 }, { updatedAt: 'garbage' }]) {
    await fs.writeFile(filename, JSON.stringify({ ...valid, ...changes }));
    assert.equal((await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env))).runner, null);
  }
  await fs.writeFile(filename, JSON.stringify(valid));
  env.client.ws.ping = Infinity;
  env.client.uptime = -1;
  const snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env));
  assert.equal(snapshot.runner.version, '2026.12.07.13');
  assert.equal(snapshot.ping, null);
  assert.equal(snapshot.uptime, null);
});

test('actual SDK initialized status cannot make a reconnecting gateway appear connected in health', async t => {
  const env = await prepared(t);
  const client = new Client({ intents: [] });
  t.after(() => client.destroy());
  client.ws.status = Status.Ready;
  client.ws.shards.set(0, { id: 0, status: Status.Connecting, ping: 25 });
  assert.equal(client.isReady(), true, 'isReady describes initialization in the pinned SDK, not each current shard connection.');
  assert.equal((await readHealthSnapshot(client, env.dir, { guild: env.guild }, opts(env))).connected, false);
  client.ws.shards.get(0).status = Status.Ready;
  assert.equal((await readHealthSnapshot(client, env.dir, { guild: env.guild }, opts(env))).connected, true);
  client.ws.shards.set(1, { id: 1, status: Status.Resuming, ping: 35 });
  assert.equal((await readHealthSnapshot(client, env.dir, { guild: env.guild }, opts(env))).connected, false);
  client.ws.shards.clear();
  assert.equal((await readHealthSnapshot(client, env.dir, { guild: env.guild }, opts(env))).connected, false);
});

test('a matching child PID during update startup never labels the previous release as running', async t => {
  const env = await prepared(t);
  const filename = path.join(env.dir, 'runner-status.json');
  const transition = { schema: 1, botPid: process.pid, pid: process.ppid, state: 'starting',
    version: '2026.12.07.12', targetVersion: '2026.12.07.13', updatedAt: new Date(env.time).toISOString() };
  await fs.writeFile(filename, JSON.stringify(transition));
  const snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env));
  assert.deepEqual(snapshot.runner, { version: null, state: 'starting', updatedAt: transition.updatedAt });
  const payload = buildHealthDashboard({ snapshot: { ...snapshot, buildVersion: null }, nonce: 'a'.repeat(24) });
  validateV2(payload);
  assert.match(payloadText(payload), /\*\*Running release:\*\* Not reported for this instance/);
  assert.match(payloadText(payload), /\*\*Launcher:\*\* Starting/);
  assert.doesNotMatch(payloadText(payload), /2026\.12\.07\.12/);
  for (const changes of [{ version: null }, { version: transition.targetVersion, targetVersion: null },
    { version: transition.targetVersion }]) {
    await fs.writeFile(filename, JSON.stringify({ ...transition, ...changes }));
    const runner = (await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env))).runner;
    assert.equal(runner.version, changes.version);
    assert.equal(runner.state, 'starting');
  }
});

test('the installed package identifies the running release even while launcher metadata is absent or transitioning', () => {
  for (const runner of [null, { state: 'starting', version: null }, { state: 'online', version: '2026.12.08.older' },
    { state: 'rollback', version: '2026.12.08.current' }]) {
    const snapshot = { features: [], buildVersion: '2026.12.08.current', runner, checkedAt: new Date(TIME).toISOString() };
    const payload = buildHealthDashboard({ snapshot, nonce: 'a'.repeat(24) });
    validateV2(payload);
    assert.match(payloadText(payload), /\*\*Running release:\*\* `2026\.12\.08\.current`/);
    assert.match(payloadText(payload), /Version from this bot package/);
    assert.doesNotMatch(payloadText(payload), /2026\.12\.08\.older/);
    if (runner?.version === '2026.12.08.older') assert.match(payloadText(payload), /launcher reports a different release/);
    if (runner?.state === 'rollback') assert.match(payloadText(payload), /Restoring the previous release/);
  }
});

test('absent or malformed build identity retains a verified legacy launcher fallback without rendering arbitrary metadata', () => {
  for (const buildVersion of [null, undefined, {}, '<@everyone>', 'x'.repeat(65)]) {
    const snapshot = { features: [], buildVersion, runner: { state: 'online', version: '2026.12.08.legacy' } };
    const payload = buildHealthDashboard({ snapshot, nonce: 'a'.repeat(24) });
    validateV2(payload);
    assert.match(payloadText(payload), /\*\*Running release:\*\* `2026\.12\.08\.legacy`/);
    assert.match(payloadText(payload), /Version from the matching launcher report/);
    assert.doesNotMatch(payloadText(payload), /@everyone|\[object Object\]|xxxxx/);
  }
});

test('known issues give fixed actionable explanations, and unconfigured Roblox is never shown as live', async t => {
  const env = await prepared(t);
  await writeStatuses(env, { status: 'pending', code: 'ROLE_HIERARCHY' });
  await fs.writeFile(path.join(env.dir, 'game-stats-status.json'), JSON.stringify({ status: 'complete', connected: false,
    guildId: GUILD, updatedAt: new Date(env.time).toISOString() }));
  await fs.writeFile(path.join(env.dir, 'server-guard-status.json'), JSON.stringify({ status: 'complete', mentionProtection: 'pending',
    mentionProtectionCode: 'MISSING_PERMISSIONS', guildId: GUILD, updatedAt: new Date(env.time).toISOString() }));
  const snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env));
  assert.match(snapshot.features[0].help, /bot’s role above/);
  assert.equal(snapshot.features.find(row => row.label === 'Roblox live statistics').phase, 'disconnected');
  assert.match(snapshot.features.find(row => row.label === 'Honeypot & security').help, /Mention protection/);
  validateV2(buildHealthDashboard({ snapshot, nonce: 'a'.repeat(24) }));
});

test('honeypot status preserves privacy failures and distinguishes optional or staff-controlled AutoMod', async t => {
  const env = await prepared(t);
  for (const [mentionProtection, status, code, phase, expected] of [
    ['permission_required', 'complete', undefined, 'attention', /Manage Server/],
    ['existing_rule_disabled', 'complete', undefined, 'ready', /disabled.*staff settings are preserved/],
    ['removed_by_staff', 'complete', undefined, 'ready', /removed.*not been recreated/],
    ['pending', 'pending', 'PRIVATE_CHANNEL_CONFLICT', 'attention', /privacy changed.*Mention protection/],
  ]) {
    await fs.writeFile(path.join(env.dir, 'server-guard-status.json'), JSON.stringify({ status, code, mentionProtection,
      mentionProtectionCode: 'MISSING_PERMISSIONS', guildId: GUILD, updatedAt: new Date(env.time).toISOString() }));
    const snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env));
    const guard = snapshot.features.find(row => row.label === 'Honeypot & security');
    assert.equal(guard.phase, phase);
    assert.match(guard.help, expected);
    validateV2(buildHealthDashboard({ snapshot, nonce: 'a'.repeat(24) }));
  }
});

test('Refresh updates only the same private message and rechecks current administrator access', async t => {
  const env = await prepared(t);
  await writeStatuses(env);
  const event = await dashboard(env);
  const view = await readView(env);
  env.time += 1000;
  env.client.ws.ping = 77;
  const refreshEvent = refresh(env, view);
  await handle(env, refreshEvent);
  assert.equal(refreshEvent.calls[0].action, 'update-defer');
  assert.equal(refreshEvent.replyMessage.id, event.replyMessage.id);
  assert.match(responseText(refreshEvent), /77 ms/);
  assert.equal(env.messages.size, 1);
  env.guild.ownerId = OTHER;
  const forbidden = refresh(env, await readView(env), { memberPermissions: new PermissionsBitField() });
  await handle(env, forbidden);
  assert.equal(forbidden.calls.some(call => call.action === 'edit'), false);
  assert.match(responseText(forbidden), /Only server administrators/);
});

test('refresh rejects another actor, source, guild, channel, expired or superseded view without editing a message', async t => {
  for (const kind of ['actor', 'message', 'guild', 'channel', 'expired', 'superseded', 'public']) {
    const env = await prepared(t);
    await dashboard(env);
    const view = await readView(env);
    const event = refresh(env, view);
    if (kind === 'actor') event.user = { id: OTHER, bot: false };
    if (kind === 'message') event.message = { ...event.message, id: '600000000000000099' };
    if (kind === 'guild') event.guildId = OTHER_GUILD;
    if (kind === 'channel') event.channelId = '200000000000000099';
    if (kind === 'expired') env.time += 16 * 60000;
    if (kind === 'superseded') await dashboard(env);
    if (kind === 'public') event.message = { ...event.message, flags: new MessageFlagsBitField(MessageFlags.IsComponentsV2) };
    await handle(env, event);
    assert.equal(event.calls.some(call => call.action === 'edit'), false, kind);
  }
});

test('a replaced command identity cannot open a dashboard and unknown interaction prefixes are ignored', async t => {
  const env = await prepared(t);
  const event = await dashboard(env, { commandId: '700000000000000099' });
  assert.match(responseText(event), /could not be loaded/);
  await assert.rejects(readView(env), { code: 'ENOENT' });
  const unknown = interaction(env, { commandName: 'unrelated' });
  assert.equal(await handle(env, unknown), false);
  assert.deepEqual(unknown.calls, []);
});

test('permission checks are explicit; Overview only reads current administrator authority and never probes bot permissions', async t => {
  const env = await permissionEnvironment(t);
  await permissionFailure(env, 'support-desk-status.json');
  env.rolePermissions = new PermissionsBitField(PermissionsBitField.All & ~P.Administrator & ~P.ManageRoles);
  env.publicPermissions = new PermissionsBitField([P.ViewChannel, P.ReadMessageHistory]);
  const original = await dashboard(env);
  assert.deepEqual(env.permissionReads, ['roles'], 'Overview still verifies the caller, without probing the bot or channels.');
  env.permissionReads.length = 0;
  const view = await readView(env);
  const checks = refresh(env, view, { customId: PERMISSIONS_PREFIX + view.nonce });
  env.permissionGuard = async () => assert.equal(checks.deferred, true);
  await handle(env, checks);
  assert.equal(checks.calls[0].action, 'update-defer');
  assert.equal(checks.replyMessage.id, original.replyMessage.id);
  assert.equal((await readView(env)).page, 'permissions');
  assert.deepEqual(env.permissionReads, ['roles', 'member', env.layout.channelIds.support, 'roles']);
  assert.match(responseText(checks), /Missing:\*\* Manage Roles/);
  assert.match(responseText(checks), /Missing: Send Messages/);
  assert.doesNotMatch(responseText(checks), /SECRET|Administrator access/);
  validateV2(checks.calls.find(call => call.action === 'edit').payload);
  env.permissionGuard = null;
  const back = refresh(env, await readView(env), { customId: OVERVIEW_PREFIX + view.nonce });
  await handle(env, back);
  assert.equal(back.replyMessage.id, original.replyMessage.id);
  assert.equal((await readView(env)).page, 'overview');
  assert.equal(env.messages.size, 1);
  assert.equal(env.permissionReads.length, 5, 'Returning to Overview rechecks the caller but runs no bot permission probe.');
});

test('permission diagnostics deduplicate shared sources, share a bounded cache and never read private records', async t => {
  const env = await permissionEnvironment(t);
  await permissionFailure(env, 'applications-status.json');
  await permissionFailure(env, 'support-desk-status.json');
  await permissionFailure(env, 'game-stats-status.json');
  await fs.writeFile(path.join(env.dir, 'applications.json'), JSON.stringify({ token: 'SECRET_APPLICATION' }));
  await fs.writeFile(path.join(env.dir, 'runner-status.json'), JSON.stringify({ schema: 1, botPid: process.pid, pid: process.ppid,
    state: 'online', version: '2026.12.07.14', updatedAt: new Date(env.time).toISOString(), token: 'SECRET_RUNNER' }));
  const originalRead = fs.readFile;
  const reads = [];
  fs.readFile = async (...args) => { reads.push(path.basename(String(args[0]))); return originalRead(...args); };
  let first, second;
  try { [first, second] = await Promise.all([permissionSnapshot(env), permissionSnapshot(env)]); }
  finally { fs.readFile = originalRead; }
  assert.deepEqual(new Set(reads), new Set([...STATUS_FILES.map(([filename]) => filename), 'runner-status.json']));
  assert.deepEqual(env.permissionReads, ['roles', 'member', env.layout.channelIds.support, env.layout.channelIds.updates]);
  assert.equal(first.permissions.cached || second.permissions.cached, true);
  assert.deepEqual(first.permissions.channels.map(row => row.label), ['Support', 'Updates']);
  for (const row of first.permissions.channels) assert.deepEqual(row.missing, []);
  const serialized = JSON.stringify(first.permissions);
  for (const privateValue of ['SECRET', GUILD, BOT, ADMIN, ...Object.values(env.layout.channelIds)]) assert.equal(serialized.includes(privateValue), false);
  env.time += 30000;
  await permissionSnapshot(env);
  assert.equal(env.permissionReads.length, 8);
  env.time -= 1000;
  await permissionSnapshot(env);
  assert.equal(env.permissionReads.length, 12, 'A backward clock change cannot extend the diagnostic cache.');
});

test('permission diagnostics inspect only known failing features and show a useful empty page when none need checking', async t => {
  const env = await permissionEnvironment(t);
  await permissionFailure(env, 'applications-status.json', { code: 'SECRET_ARBITRARY_ERROR' });
  const snapshot = await permissionSnapshot(env);
  assert.equal(snapshot.permissions.state, 'not_needed');
  assert.deepEqual(env.permissionReads, []);
  const payload = buildHealthDashboard({ snapshot, nonce: 'a'.repeat(24), page: 'permissions' });
  validateV2(payload);
  assert.match(payloadText(payload), /No permission failures are currently reported/);
  assert.doesNotMatch(payloadText(payload), /SECRET/);
});

test('guard permission scope distinguishes setup from moderation while legacy or unknown scope stays explicitly partial', async t => {
  for (const scope of ['setup', 'moderation', undefined, 'SECRET_SCOPE']) {
    const env = await permissionEnvironment(t);
    await permissionFailure(env, 'server-guard-status.json', { permissionScope: scope });
    env.rolePermissions = new PermissionsBitField();
    const snapshot = await permissionSnapshot(env);
    const checks = snapshot.permissions;
    if (scope === 'moderation') {
      assert.deepEqual(checks.guild.missing, ['Moderate Members']);
      assert.equal(checks.incompleteScope, false);
    } else {
      assert.equal(checks.guild.missing.includes('Manage Channels'), true);
      assert.equal(checks.guild.missing.includes('Moderate Members'), false);
      assert.equal(checks.incompleteScope, scope !== 'setup');
    }
    assert.deepEqual(checks.channels, []);
    const payload = buildHealthDashboard({ snapshot, nonce: 'a'.repeat(24), page: 'permissions' });
    validateV2(payload);
    assert.equal(payloadText(payload).includes('Guard check is partial'), checks.incompleteScope);
    assert.doesNotMatch(payloadText(payload), /SECRET_SCOPE/);
  }
});

test('permission diagnostics fail inconclusively for unavailable, private or mismatched sources instead of guessing missing rights', async t => {
  for (const kind of ['member', 'role', 'missing', 'private', 'foreign', 'error']) {
    const env = await permissionEnvironment(t);
    await permissionFailure(env, 'game-stats-status.json');
    const source = env.sources.get(env.layout.channelIds.updates);
    if (kind === 'member') env.memberOverride = { id: OTHER, guild: env.guild };
    if (kind === 'role') env.freshRoles.set('800000000000000002', { id: '800000000000000002', guild: { id: OTHER_GUILD }, permissions: new PermissionsBitField() });
    if (kind === 'missing') env.sources.delete(source.id);
    if (kind === 'private') source.permissionsFor = () => new PermissionsBitField();
    if (kind === 'foreign') source.guildId = OTHER_GUILD;
    if (kind === 'error') env.channelError = new Error('SECRET_RAW_DISCORD_ERROR');
    const snapshot = await permissionSnapshot(env);
    assert.equal(snapshot.permissions.channels[0].state, 'unavailable', kind);
    assert.deepEqual(snapshot.permissions.channels[0].missing, [], kind);
    const payload = buildHealthDashboard({ snapshot, nonce: 'a'.repeat(24), page: 'permissions' });
    validateV2(payload);
    assert.match(payloadText(payload), /Unable to verify/, kind);
    assert.doesNotMatch(payloadText(payload), /Missing:|SECRET/, kind);
  }
});

test('permission read deadline stops later requests and preserves a bounded unavailable result', async t => {
  const env = await permissionEnvironment(t);
  await permissionFailure(env, 'support-desk-status.json');
  let release;
  env.permissionGuard = async stage => {
    if (stage === 'roles') await new Promise(resolve => { release = resolve; });
  };
  const keepAlive = setInterval(() => {}, 20);
  let snapshot;
  try { snapshot = await permissionSnapshot(env, { permissionTimeoutMs: 15 }); }
  finally { clearInterval(keepAlive); }
  assert.equal(snapshot.permissions.state, 'unavailable');
  assert.deepEqual(env.permissionReads, ['roles']);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(env.permissionReads, ['roles'], 'A late roles response must not start more reads after the deadline.');
  const retry = await permissionSnapshot(env);
  assert.equal(retry.permissions.cached, true);
  assert.deepEqual(env.permissionReads, ['roles']);
});

test('permission page authorization and source checks run before fresh permission reads', async t => {
  for (const kind of ['actor', 'message', 'expired', 'revoked']) {
    const env = await permissionEnvironment(t);
    await permissionFailure(env, 'support-desk-status.json');
    await dashboard(env);
    env.permissionReads.length = 0;
    const view = await readView(env);
    const event = refresh(env, view, { customId: PERMISSIONS_PREFIX + view.nonce });
    if (kind === 'actor') event.user = { id: OTHER, bot: false };
    if (kind === 'message') event.message = { ...event.message, id: '600000000000000099' };
    if (kind === 'expired') env.time += 16 * 60000;
    if (kind === 'revoked') { env.guild.ownerId = OTHER; event.memberPermissions = new PermissionsBitField(); }
    await handle(env, event);
    assert.deepEqual(env.permissionReads, [], kind);
    assert.equal(event.calls.some(call => call.action === 'edit'), false, kind);
  }
});

test('old refresh-only private views upgrade within their original binding and permission details fit worst-case SDK limits', async t => {
  const env = await permissionEnvironment(t);
  await writeStatuses(env, { status: 'pending', code: 'MISSING_PERMISSIONS' });
  await dashboard(env);
  const view = await readView(env);
  delete view.page;
  await fs.writeFile(path.join(env.dir, 'server-health', 'views', ADMIN + '.json'), JSON.stringify(view));
  const oldMessage = env.messages.get(view.messageId);
  for (const component of oldMessage.components) if (component.type === ComponentType.ActionRow) component.components = component.components.slice(0, 1);
  const migrated = refresh(env, view);
  await handle(env, migrated);
  assert.equal(migrated.replyMessage.id, oldMessage.id);
  assert.equal((await readView(env)).page, 'overview');
  assert.deepEqual(env.permissionReads, ['roles', 'roles']);
  env.permissionReads.length = 0;
  env.rolePermissions = new PermissionsBitField();
  env.publicPermissions = new PermissionsBitField();
  const snapshot = await permissionSnapshot(env);
  assert.equal(snapshot.permissions.features.length, STATUS_FILES.length);
  assert.equal(snapshot.permissions.channels.length, 8);
  assert.equal(env.permissionReads.length, 10, 'At most one roles read, one bot member read and eight deduplicated public sources.');
  const payload = buildHealthDashboard({ snapshot, nonce: view.nonce, page: 'permissions' });
  validateV2(payload);
  assert.ok(payloadText(payload).length < 3000);
});

test('Setup Checks is an explicit private page and current authority surrounds its resource reads', async t => {
  const env = await prepared(t); prepareSetupReads(env);
  await writeStatuses(env);
  await dashboard(env);
  assert.equal(env.setupReads.includes('channels'), false, 'Overview must not enumerate channels.');
  const view = await readView(env);
  const event = refresh(env, view, { customId: SETUP_PREFIX + view.nonce });
  env.setupReads.length = 0;
  env.setupGuard = async () => assert.equal(event.deferred, true);
  const layoutBytes = await fs.readFile(path.join(env.dir, 'server-layout.json'), 'utf8');
  await handle(env, event);
  assert.equal((await readView(env)).page, 'setup');
  assert.deepEqual(env.setupReads, ['roles', 'roles', 'channels', 'roles']);
  assert.match(responseText(event), /Setup Checks|Channels & categories|Level roles|Custom emoji pack/);
  assert.match(responseText(event), /No saved setup binding/);
  assert.doesNotMatch(responseText(event), new RegExp([GUILD, CHANNEL, BOT].join('|')));
  assert.equal(env.mutations.length, 1);
  assert.equal(await fs.readFile(path.join(env.dir, 'server-layout.json'), 'utf8'), layoutBytes);
  const cachedView = await readView(env);
  const cached = refresh(env, cachedView); await handle(env, cached);
  assert.match(responseText(cached), /Shared result from the last 30 seconds/);
  assert.equal(env.setupReads.filter(stage => stage === 'channels').length, 1);
  const back = refresh(env, await readView(env), { customId: OVERVIEW_PREFIX + view.nonce });
  await handle(env, back);
  assert.equal((await readView(env)).page, 'overview');
  assert.equal(env.setupReads.filter(stage => stage === 'channels').length, 1);
});

test('concurrent Setup Checks share their bounded cache and clock changes cannot extend it', async t => {
  const env = await prepared(t); prepareSetupReads(env);
  const context = { guild: env.guild, botId: BOT };
  const read = () => readHealthSnapshot(env.client, env.dir, context, { ...opts(env), includeSetup: true });
  const [first, second] = await Promise.all([read(), read()]);
  assert.equal([first, second].filter(item => item.setup.cached).length, 1);
  assert.deepEqual(env.setupReads, ['roles', 'channels']);
  first.setup.layout.issues.push({ code: 'SECRET_MUTATED_PROJECTION' });
  const third = await read();
  assert.doesNotMatch(JSON.stringify(third), /SECRET_MUTATED_PROJECTION/);
  env.time += 30_000; await read();
  assert.equal(env.setupReads.length, 4);
  env.time -= 31_000; await read();
  assert.equal(env.setupReads.length, 6);
});

test('administrator revocation during Setup Checks withholds the result and preserves the existing view', async t => {
  const env = await prepared(t); prepareSetupReads(env);
  await dashboard(env);
  const view = await readView(env);
  env.setupGuard = async stage => {
    if (stage === 'channels') { env.guild.ownerId = OTHER; env.currentAdmin = false; }
  };
  const event = refresh(env, view, { customId: SETUP_PREFIX + view.nonce });
  await handle(env, event);
  assert.match(responseText(event), /Only server administrators/);
  assert.doesNotMatch(responseText(event), /Channels & categories|Saved resources|Checks passed/);
  assert.deepEqual(await readView(env), view);
  assert.equal(event.calls.some(call => call.action === 'edit'), false);
});

test('untrusted Setup Checks sources cannot enumerate resources or consume an existing view', async t => {
  for (const kind of ['expired', 'other-user', 'foreign-message', 'not-admin', 'revoked']) {
    const env = await prepared(t); prepareSetupReads(env);
    await dashboard(env);
    const view = await readView(env);
    env.setupReads.length = 0;
    const event = refresh(env, view, { customId: SETUP_PREFIX + view.nonce });
    if (kind === 'expired') env.time += 15 * 60_000;
    if (kind === 'other-user') event.user = { id: OTHER, bot: false };
    if (kind === 'foreign-message') event.message = { ...event.message, id: '600000000000000099' };
    if (kind === 'not-admin') { env.guild.ownerId = OTHER; event.memberPermissions = new PermissionsBitField(); }
    if (kind === 'revoked') { env.guild.ownerId = OTHER; env.currentAdmin = false; }
    await handle(env, event);
    assert.equal(env.setupReads.includes('channels'), false, kind);
    assert.deepEqual(await readView(env), view);
    assert.equal(event.calls.some(call => call.action === 'edit'), false, kind);
  }
});

test('Setup Checks uses safe empty states for damaged root bindings and bounded fixed-text rendering', async t => {
  const env = await prepared(t); prepareSetupReads(env);
  await dashboard(env);
  const view = await readView(env);
  await fs.writeFile(path.join(env.dir, 'server-layout.json'), '{PRIVATE_RAW_STATE');
  const event = refresh(env, view, { customId: SETUP_PREFIX + view.nonce });
  await handle(env, event);
  assert.match(responseText(event), /Saved setup data could not be validated/);
  assert.doesNotMatch(responseText(event), /PRIVATE_RAW_STATE/);
  assert.equal(env.setupReads.includes('channels'), false);
  const invalid = { state: 'attention', saved: -4, present: 'PRIVATE_COUNT', ready: 100000,
    issues: [{ code: 'PRIVATE_RAW_ERROR' }, ...Object.keys(SETUP_ISSUE_TEXT).map(code => ({ code, count: 100000 }))] };
  const payload = buildHealthDashboard({ snapshot: { features: [], setup: { checkedAt: new Date(TIME).toISOString(),
    layout: invalid, roles: invalid, emojis: invalid } }, nonce: view.nonce, page: 'setup' });
  validateV2(payload);
  assert.doesNotMatch(payloadText(payload), /PRIVATE_|100000|-4/);
  assert.ok(payloadText(payload).length < 4000);
  assert.match(payloadText(payload), /further checks need attention/);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  ApplicationCommand, ApplicationCommandManager, Collection, ComponentType, MessageFlags, MessageFlagsBitField,
  PermissionsBitField, PermissionFlagsBits: P, createComponentBuilder,
} = require('../bot/node_modules/discord.js');
const { provisionServerHealth, handleServerHealthInteraction, readHealthSnapshot, COMMAND, STATUS_FILES } = require('../bot/server-health.cjs');
const { HEALTH_PREFIX: PREFIX, buildHealthDashboard } = require('../bot/server-health-content.cjs');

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
    isReady: () => true, ws: { ping: 38.25 }, uptime: 90061000 };
  guild.client = client;
  const commands = new Collection();
  const env = { dir, guild, client, commands, time: TIME, mutations: [], messages: new Collection(), nextInteraction: 500000000000000000n, nextMessage: 600000000000000000n };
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
      const message = this.message || { id: (++env.nextMessage).toString(), author: { id: BOT }, webhookId: null };
      message.components = clone(payload.components);
      message.flags = new MessageFlagsBitField(MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral);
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

test('a matching child PID during update startup never labels the previous release as running', async t => {
  const env = await prepared(t);
  const filename = path.join(env.dir, 'runner-status.json');
  const transition = { schema: 1, botPid: process.pid, pid: process.ppid, state: 'starting',
    version: '2026.12.07.12', targetVersion: '2026.12.07.13', updatedAt: new Date(env.time).toISOString() };
  await fs.writeFile(filename, JSON.stringify(transition));
  const snapshot = await readHealthSnapshot(env.client, env.dir, { guild: env.guild }, opts(env));
  assert.deepEqual(snapshot.runner, { version: null, state: 'starting', updatedAt: transition.updatedAt });
  const payload = buildHealthDashboard({ snapshot, nonce: 'a'.repeat(24) });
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

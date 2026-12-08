'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { AutoModerationRule, Collection, ChannelType, PermissionsBitField, PermissionFlagsBits: P, MessageFlags, MessageType, createComponentBuilder } = require('../bot/node_modules/discord.js');
const { provisionServerGuard, handleGuardMessage, handleGuardInteraction } = require('../bot/server-guard.cjs');
const { GUARD_IDS: IDS, buildGuardPanel, buildGuardHelp, buildGuardCase } = require('../bot/guard-content.cjs');

const GUILD = '100000000000000001';
const GENERAL = '200000000000000001';
const BOT = '300000000000000001';
const USER = '400000000000000001';
const USER2 = '400000000000000002';
const ADMIN = '400000000000000003';
const OWNER = '400000000000000004';
const TIME = Date.parse('2026-12-07T22:00:00Z');
const clone = value => JSON.parse(JSON.stringify(value));
const opt = env => ({ dataDir: env.dataDir, now: () => env.clock });
const read = env => fs.readFile(path.join(env.dataDir, 'server-guard.json'), 'utf8').then(JSON.parse);
const run = env => provisionServerGuard(env.client, opt(env));
function validateV2(payload) {
  assert.ok(Number(payload.flags) & MessageFlags.IsComponentsV2);
  assert.equal(payload.content, undefined);
  assert.equal(payload.embeds, undefined);
  assert.deepEqual(payload.allowedMentions.parse, []);
  let total = 0;
  for (const component of payload.components) {
    createComponentBuilder(component).toJSON();
    assert.notEqual(component.type, 17, 'Safety panels must remain flat.');
    if (component.type === 10) total += component.content.length;
  }
  assert.ok(total <= 4000);
}
async function environment(t, setup = true) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-guard-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const env = { dataDir, clock: TIME, nextId: 500000000000000000n, mutations: [], timeouts: new Map(),
    members: new Map([[USER, { permissions: 0n, position: 1 }], [USER2, { permissions: 0n, position: 1 }],
      [ADMIN, { permissions: P.Administrator, position: 10 }], [OWNER, { permissions: 0n, position: 20 }]]) };
  const guild = { id: GUILD, ownerId: OWNER, available: true,
    async fetch() { env.beforeIo?.(); await env.beforeGuildFetch?.(); return this; } };
  const me = { id: BOT, permissions: new PermissionsBitField(PermissionsBitField.All),
    roles: { highest: { comparePositionTo: role => 100 - role.position } } };
  guild.roles = { everyone: { id: GUILD, name: '@everyone', guild, permissions: new PermissionsBitField(0n) },
    async fetch() { env.beforeIo?.(); await env.beforeRolesFetch?.(); return new Collection([[GUILD, this.everyone]]); } };
  guild.members = {
    me, fetchMe: async () => { env.beforeIo?.(); return me; },
    async fetch(options) {
      env.beforeIo?.();
      assert.equal(options.force, true); assert.equal(options.cache, false);
      const state = env.members.get(options.user);
      if (!state) throw Object.assign(new Error('Unknown member'), { code: 10007, status: 404 });
      return { id: options.user, guild, user: { id: options.user, bot: !!state.bot },
        permissions: new PermissionsBitField(state.permissions), roles: { highest: { position: state.position } },
        moderatable: state.moderatable ?? true,
        communicationDisabledUntilTimestamp: env.timeouts.get(options.user) ?? null,
        async disableCommunicationUntil(until) {
          env.beforeIo?.();
          const saved = await read(env);
          const record = Object.values(saved.cases).find(item => item.userId === options.user && item.action);
          assert.ok(record?.action.attempted, 'The moderation intent must be durable before PATCH.');
          await env.beforeTimeout?.(until);
          env.mutations.push({ kind: 'timeout', userId: options.user, until });
          if (env.rejectTimeoutOnce) { const error = env.rejectTimeoutOnce; env.rejectTimeoutOnce = null; throw error; }
          if (env.timeoutAbsentOnce) { env.timeoutAbsentOnce = false; throw Object.assign(new Error('Unknown response'), { code: 'ECONNRESET' }); }
          if (until === null) env.timeouts.delete(options.user); else env.timeouts.set(options.user, until);
          if (env.loseTimeoutOnce) { env.loseTimeoutOnce = false; throw Object.assign(new Error('Lost timeout response'), { code: 'ECONNRESET' }); }
        },
      };
    },
  };
  const channels = new Collection();
  env.addChannel = options => {
    const channel = { id: options.id || (++env.nextId).toString(), guildId: GUILD, guild,
      name: options.name, type: options.type ?? ChannelType.GuildText, parentId: options.parent || null,
      topic: options.topic ?? null, viewable: true, flags: { bitfield: 0n },
      permissionOverwrites: { cache: new Collection((options.permissionOverwrites || []).map(x => [x.id, {
        id: x.id, type: x.type, allow: new PermissionsBitField(x.allow), deny: new PermissionsBitField(x.deny),
      }])) },
    };
    channel.permissionsFor = subject => {
      if (subject?.id === BOT) return me.permissions;
      const overwrite = channel.permissionOverwrites.cache.get(GUILD);
      if (!overwrite) return new PermissionsBitField([P.ViewChannel, P.ReadMessageHistory, P.SendMessages]);
      return new PermissionsBitField(((P.ViewChannel | P.ReadMessageHistory | P.SendMessages) & ~overwrite.deny.bitfield) | overwrite.allow.bitfield);
    };
    const messages = new Collection();
    channel.addMessage = payload => {
      const message = { id: (++env.nextId).toString(), author: { id: BOT }, components: clone(payload.components),
        async edit(data) {
          env.beforeIo?.(); validateV2(data); env.mutations.push({ kind: 'edit', channelId: channel.id });
          message.components = clone(data.components);
          if (env.loseEditOnce) { env.loseEditOnce = false; throw Object.assign(new Error('Lost message edit'), { code: 'ECONNRESET' }); }
          return message;
        } };
      messages.set(message.id, message); return message;
    };
    channel.messages = { cache: messages, async fetch(options) {
      env.beforeIo?.();
      if (options.message) {
        if (env.nullMessageOnce) { env.nullMessageOnce = false; return null; }
        const found = messages.get(options.message);
        if (!found) throw Object.assign(new Error('Unknown Message'), { code: 10008, status: 404 });
        return found;
      }
      const rows = [...messages].filter(([id]) => !options.before || BigInt(id) < BigInt(options.before))
        .sort(([a], [b]) => BigInt(a) > BigInt(b) ? -1 : 1).slice(0, options.limit);
      return new Collection(rows);
    } };
    channel.send = async payload => {
      env.beforeIo?.(); validateV2(payload);
      assert.equal(payload.enforceNonce, true); assert.match(payload.nonce, /^[a-f0-9]{24}$/);
      env.mutations.push({ kind: 'send', channelId: channel.id });
      if (env.absentSendOnce) { env.absentSendOnce = false; throw Object.assign(new Error('Lost response'), { code: 'ECONNRESET' }); }
      const message = channel.addMessage(payload);
      if (env.loseSendOnce) { env.loseSendOnce = false; throw Object.assign(new Error('Lost response'), { code: 'ECONNRESET' }); }
      return message;
    };
    channels.set(channel.id, channel); return channel;
  };
  env.addChannel({ id: GENERAL, name: 'general' });
  guild.channels = { cache: channels,
    async fetch(id) { env.beforeIo?.(); return id ? channels.get(id) || null : new Collection(channels); },
    async create(options) {
      env.beforeIo?.();
      const saved = await read(env);
      const kind = options.type === ChannelType.GuildCategory ? 'category' : options.name === 'security-log' ? 'log' : 'trap';
      assert.equal(saved.attempted[kind], true);
      env.mutations.push({ kind: 'create', channelKind: kind, options });
      if (env.absentCreateOnce === kind) { env.absentCreateOnce = null; throw Object.assign(new Error('Unknown creation'), { code: 'ECONNRESET' }); }
      const channel = env.addChannel(options);
      if (env.loseCreateOnce === kind) { env.loseCreateOnce = null; throw Object.assign(new Error('Lost create response'), { code: 'ECONNRESET' }); }
      return channel;
    },
  };
  env.client = { user: { id: BOT }, guilds: { cache: new Collection([[GUILD, guild]]) } };
  env.guild = guild;
  await fs.writeFile(path.join(dataDir, 'server-layout.json'), JSON.stringify({ schema: 1, guildId: GUILD,
    categoryIds: {}, channelIds: { general: GENERAL }, completedVersion: null }));
  if (setup) assert.equal((await run(env)).status, 'complete');
  return env;
}
async function post(env, changes = {}) {
  const state = await read(env);
  const message = { id: (++env.nextId).toString(), client: env.client, guildId: GUILD, channelId: state.channels.trap,
    author: { id: USER, bot: false }, type: MessageType.Default, createdTimestamp: env.clock, ...changes };
  Object.defineProperty(message, 'content', { get() { assert.fail('Message content must never be read.'); } });
  return { message, result: await handleGuardMessage(message, opt(env)) };
}
async function caseRecord(env) { return Object.values((await read(env)).cases).at(-1); }
async function interaction(env, action, changes = {}) {
  const state = await read(env);
  const record = Object.values(state.cases).at(-1);
  const channelId = action === 'about' ? state.channels.trap : state.channels.log;
  const messageId = action === 'about' ? state.panel.messageId : record.messageId;
  return {
    id: (++env.nextId).toString(), client: env.client, guildId: GUILD, channelId,
    customId: action === 'about' ? IDS.about : IDS[action] + record.nonce,
    message: env.guild.channels.cache.get(channelId).messages.cache.get(messageId),
    user: { id: ADMIN, bot: false }, memberPermissions: new PermissionsBitField(P.Administrator),
    isButton: () => true, deferred: false, replied: false, responses: [],
    async deferReply(payload) { assert.equal(Number(payload.flags), MessageFlags.Ephemeral); this.deferred = true; },
    async editReply(payload) { assert.equal(this.deferred, true); assert.equal(Number(payload.flags) & MessageFlags.Ephemeral, 0); validateV2(payload); this.responses.push(payload); },
    async reply(payload) { this.replied = true; this.responses.push(payload); }, ...changes,
  };
}
const act = (env, action) => handleGuardInteraction(action, opt(env));

test('a case log made public during its exact message read receives no saved update', async t => {
  const env = await environment(t); await post(env);
  const state = await read(env); const log = env.guild.channels.cache.get(state.channels.log);
  const overwrite = log.permissionOverwrites.cache.get(GUILD);
  const original = overwrite.deny.bitfield;
  const fetch = log.messages.fetch;
  log.messages.fetch = async options => {
    const result = await fetch(options);
    if (options.message) overwrite.deny = new PermissionsBitField(0n);
    return result;
  };
  const before = env.mutations.length;
  const { result } = await post(env);
  assert.equal(result.logged, false); assert.equal(result.code, 'GUARD_CHANNEL_CONFLICT');
  assert.equal(env.mutations.length, before);
  assert.equal((await caseRecord(env)).count, 2, 'Accepted hit metadata stays durable for later safe recovery.');
  overwrite.deny = new PermissionsBitField(original); log.messages.fetch = fetch;
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await caseRecord(env)).renderedRevision, (await caseRecord(env)).revision);
  assert.equal(log.messages.cache.size, 1);
});

test('a log made public while the first-send marker is saved cannot receive case metadata', async t => {
  const env = await environment(t);
  const state = await read(env); const log = env.guild.channels.cache.get(state.channels.log);
  const overwrite = log.permissionOverwrites.cache.get(GUILD);
  const original = overwrite.deny.bitfield;
  const rename = fs.rename; let changed = false;
  const hook = t.mock.method(fs, 'rename', async (source, destination) => {
    const result = await rename(source, destination);
    if (!changed && destination === path.join(env.dataDir, 'server-guard.json') &&
        Object.values((await read(env)).cases).some(record => record.messageAttempted && !record.messageId)) {
      changed = true; overwrite.deny = new PermissionsBitField(0n);
    }
    return result;
  });
  const before = env.mutations.length;
  const { result } = await post(env);
  assert.equal(changed, true); assert.equal(result.logged, false);
  assert.equal(result.code, 'GUARD_CHANNEL_CONFLICT'); assert.equal(env.mutations.length, before);
  const saved = await caseRecord(env);
  assert.equal(saved.messageId, null); assert.equal(saved.messageAttempted, false);
  hook.mock.restore(); overwrite.deny = new PermissionsBitField(original);
  assert.equal((await run(env)).status, 'complete'); assert.equal(log.messages.cache.size, 1);
});

test('a new review decision cannot commit when privacy changes during its final summary read', async t => {
  const env = await environment(t); await post(env);
  const state = await read(env); const log = env.guild.channels.cache.get(state.channels.log);
  const fetch = log.messages.fetch; let reads = 0;
  log.messages.fetch = async options => {
    const result = await fetch(options);
    if (options.message && ++reads === 2) log.permissionOverwrites.cache.get(GUILD).deny = new PermissionsBitField(0n);
    return result;
  };
  const before = env.mutations.length;
  await act(env, await interaction(env, 'dismiss'));
  assert.equal((await caseRecord(env)).stage, 'review');
  assert.equal(env.mutations.length, before);
});

const caseText = record => buildGuardCase(record).components.filter(component => component.type === 10).map(component => component.content).join('\n');
async function savePendingAction(env, kind = 'timeout', attempted = false) {
  const state = await read(env);
  const record = Object.values(state.cases).at(-1);
  record.timeoutAttempted = true;
  record.action = { kind, actorId: ADMIN, interactionId: (++env.nextId).toString(), at: TIME,
    until: TIME + 600000, attempted };
  record.lastActorId = ADMIN; record.lastInteractionId = record.action.interactionId;
  record.revision++;
  if (kind === 'clear') {
    record.stage = 'timed_out'; record.timeoutUntil = record.action.until; record.timeoutActorId = ADMIN;
    env.timeouts.set(USER, record.timeoutUntil);
  }
  await fs.writeFile(path.join(env.dataDir, 'server-guard.json'), JSON.stringify(state));
  return record;
}
function nativeRules(env) {
  const rules = new Collection();
  env.guild.roles.cache = new Collection([[GUILD, env.guild.roles.everyone]]);
  const add = (data, creatorId = BOT) => {
    const rule = new AutoModerationRule(env.client, { id: (++env.nextId).toString(), creator_id: creatorId,
      name: data.name, event_type: data.eventType ?? 1, trigger_type: data.triggerType ?? 5,
      trigger_metadata: { mention_total_limit: data.triggerMetadata?.mentionTotalLimit ?? 8,
        mention_raid_protection_enabled: data.triggerMetadata?.mentionRaidProtectionEnabled ?? false },
      actions: (data.actions || [{ type: 1, metadata: { customMessage: 'Existing protection' } }]).map(action => ({
        type: action.type, metadata: { custom_message: action.metadata?.customMessage },
      })), enabled: data.enabled ?? true, exempt_roles: data.exemptRoles || [], exempt_channels: data.exemptChannels || [],
    }, env.guild);
    rules.set(rule.id, rule); return rule;
  };
  env.guild.autoModerationRules = {
    async fetch() { env.beforeIo?.(); return new Collection(rules); },
    async create(data) {
      env.beforeIo?.(); assert.equal((await read(env)).mentionRule.attempted, true);
      env.mutations.push({ kind: 'automod.create', data });
      if (env.rejectRuleOnce) { const error = env.rejectRuleOnce; env.rejectRuleOnce = null; throw error; }
      if (env.absentRuleOnce) { env.absentRuleOnce = false; throw Object.assign(new Error('Unknown rule result'), { code: 'ECONNRESET' }); }
      const rule = add(data);
      if (env.loseRuleOnce) { env.loseRuleOnce = false; throw Object.assign(new Error('Lost rule response'), { code: 'ECONNRESET' }); }
      return rule;
    },
    edit() { assert.fail('Manual AutoMod settings must never be overwritten.'); },
    delete() { assert.fail('AutoMod rules must never be deleted.'); },
  };
  return { rules, add };
}

test('real SDK guard panels and cases are flat, bounded, English and use safe private mention settings', () => {
  validateV2(buildGuardPanel({ generalId: GENERAL, emojiIds: { pc_shield: '600000000000000001' } }));
  validateV2(buildGuardHelp());
  validateV2(buildGuardCase({ nonce: 'a'.repeat(24), guildId: GUILD, trapId: GENERAL, userId: USER,
    firstMessageId: '500000000000000001', createdAt: TIME, count: 1000000, stage: 'review',
    action: null, notice: null, timeoutUntil: null, lastActorId: null, timeoutAttempted: false }));
  assert.match(JSON.stringify(buildGuardPanel()), /temporary ban prevents rejoining for 10 minutes/);
});

test('creates only three bound safety channels, with a writable honeypot and genuinely private log', async t => {
  const env = await environment(t);
  const state = await read(env);
  assert.equal(env.mutations.filter(x => x.kind === 'create').length, 3);
  const trap = env.guild.channels.cache.get(state.channels.trap);
  const log = env.guild.channels.cache.get(state.channels.log);
  assert.equal(trap.permissionsFor(env.guild.roles.everyone).has(P.ViewChannel | P.SendMessages), true);
  assert.equal(log.permissionsFor(env.guild.roles.everyone).has(P.ViewChannel), false);
  assert.equal(log.permissionOverwrites.cache.size, 2);
  const before = env.mutations.length;
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.mutations.length, before);
});

test('conflicting channel names and missing permissions fail before creating or modifying channels', async t => {
  for (const kind of ['name', 'permission']) {
    const env = await environment(t, false);
    if (kind === 'name') env.addChannel({ name: 'security-log' });
    else env.guild.members.me.permissions = new PermissionsBitField([P.ViewChannel]);
    assert.equal((await run(env)).status, 'pending');
    assert.equal(env.mutations.length, 0);
  }
});

test('lost channel and warning-message responses recover without duplicate creations or posts', async t => {
  for (const kind of ['category', 'trap', 'log', 'panel']) {
    const env = await environment(t, false);
    if (kind === 'panel') env.loseSendOnce = true; else env.loseCreateOnce = kind;
    assert.equal((await run(env)).status, 'pending');
    assert.equal((await run(env)).status, 'complete');
    assert.equal(env.mutations.filter(x => x.kind === 'create').length, 3, kind);
    assert.equal(env.mutations.filter(x => x.kind === 'send').length, 1, kind);
  }
});

test('uncertain absent channel creation and manual channel or warning deletion are never repeated', async t => {
  const uncertain = await environment(t, false);
  uncertain.absentCreateOnce = 'trap';
  await run(uncertain);
  const before = uncertain.mutations.length;
  assert.equal((await run(uncertain)).code, 'GUARD_CHANNEL_CREATE_UNCERTAIN');
  assert.equal(uncertain.mutations.length, before);
  for (const target of ['channel', 'panel']) {
    const env = await environment(t); const state = await read(env);
    if (target === 'channel') env.guild.channels.cache.delete(state.channels.log);
    else env.guild.channels.cache.get(state.channels.trap).messages.cache.delete(state.panel.messageId);
    const old = env.mutations.length;
    assert.equal((await run(env)).status, 'pending');
    assert.equal(env.mutations.length, old);
  }
});

test('detects only fresh human honeypot messages and never copies message content or attachments', async t => {
  const env = await environment(t);
  for (const changes of [{ channelId: GENERAL }, { author: { id: BOT, bot: true } }, { author: { id: ADMIN, bot: false } },
    { author: { id: OWNER, bot: false } }, { webhookId: BOT }, { system: true }, { createdTimestamp: env.clock - 120001 }, { guildId: '100000000000000002' }]) {
    await post(env, changes);
  }
  assert.equal(Object.keys((await read(env)).cases).length, 0);
  const value = await post(env);
  assert.equal(value.result.logged, true);
  const record = await caseRecord(env);
  assert.equal(record.userId, USER); assert.equal(record.count, 1);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
  assert.equal((await read(env)).members[USER].lastMessageId, value.message.id);
  assert.equal('content' in record, false); assert.equal('attachments' in record, false);
});

test('coalesces repeated posts for sixty seconds, rejects replay and keeps per-member cases separate', async t => {
  const env = await environment(t);
  const first = await post(env);
  await handleGuardMessage(first.message, opt(env));
  await post(env);
  assert.equal(Object.keys((await read(env)).cases).length, 1);
  assert.equal((await caseRecord(env)).count, 2);
  await post(env, { author: { id: USER2, bot: false } });
  assert.equal(Object.keys((await read(env)).cases).length, 2);
  env.clock += 60001;
  await post(env);
  assert.equal(Object.keys((await read(env)).cases).length, 3);
});

test('case posts recover lost responses; an uncertain absent send cannot flood the log', async t => {
  for (const absent of [false, true]) {
    const env = await environment(t);
    if (absent) env.absentSendOnce = true; else env.loseSendOnce = true;
    await post(env);
    const before = env.mutations.filter(x => x.kind === 'send').length;
    const result = await run(env);
    assert.equal(env.mutations.filter(x => x.kind === 'send').length, before);
    assert.equal(result.status, absent ? 'pending' : 'complete');
    if (!absent) assert.ok((await caseRecord(env)).messageId);
  }
});

test('admin actions acknowledge before I/O, bind exact sources, and deny ordinary users and private-log tampering', async t => {
  const env = await environment(t); await post(env);
  const forbidden = await interaction(env, 'timeout', { user: { id: USER }, memberPermissions: new PermissionsBitField(0n) });
  await act(env, forbidden);
  assert.equal((await caseRecord(env)).stage, 'review');
  const forged = await interaction(env, 'timeout'); forged.message = { ...forged.message, author: { id: USER } };
  await act(env, forged);
  const click = await interaction(env, 'timeout');
  env.beforeIo = () => assert.equal(click.deferred, true);
  const log = env.guild.channels.cache.get((await read(env)).channels.log);
  log.permissionOverwrites.cache.set(USER2, { id: USER2, type: 1, allow: new PermissionsBitField(P.ViewChannel), deny: new PermissionsBitField(0n) });
  await act(env, click);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
});

test('administrator timeout uses an absolute ten-minute expiry and clearing only that timeout is confirmed', async t => {
  const env = await environment(t); await post(env);
  await act(env, await interaction(env, 'timeout'));
  const record = await caseRecord(env);
  assert.equal(record.stage, 'timed_out'); assert.equal(record.timeoutUntil, TIME + 600000); assert.equal(record.timeoutActorId, ADMIN);
  assert.equal(env.timeouts.get(USER), TIME + 600000);
  env.clock += 20000;
  await run(env);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 1);
  await act(env, await interaction(env, 'clear'));
  assert.equal((await caseRecord(env)).stage, 'cleared'); assert.equal(env.timeouts.has(USER), false);
  await act(env, await interaction(env, 'timeout'));
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 2, 'The same case cannot apply another timeout.');
});

test('lost successful timeout and clear responses reconcile without repeating or extending the PATCH', async t => {
  const env = await environment(t); await post(env);
  env.loseTimeoutOnce = true;
  await act(env, await interaction(env, 'timeout'));
  assert.equal((await caseRecord(env)).action.kind, 'timeout');
  env.clock += 20000;
  await run(env);
  assert.equal((await caseRecord(env)).stage, 'timed_out');
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 1);
  assert.equal(env.timeouts.get(USER), TIME + 600000);
  env.loseTimeoutOnce = true;
  await act(env, await interaction(env, 'clear'));
  await run(env);
  assert.equal((await caseRecord(env)).stage, 'cleared');
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 2);
});

test('a matching staff timeout appearing before the first PATCH is never claimed or cleared by the case', async t => {
  const env = await environment(t); await post(env);
  const fetchMember = env.guild.members.fetch;
  let memberReads = 0;
  env.guild.members.fetch = async options => {
    // The initial review preflight sees no timeout. A separate staff action
    // lands before resumeAction performs its fresh member read.
    if (options.user === USER && ++memberReads === 2) env.timeouts.set(USER, TIME + 600000);
    return fetchMember(options);
  };
  const click = await interaction(env, 'timeout');
  await act(env, click);
  const record = await caseRecord(env);
  assert.equal(record.stage, 'review');
  assert.equal(record.action, null);
  assert.equal(record.notice, 'existing_timeout');
  assert.equal(record.timeoutUntil, null);
  assert.equal(record.timeoutActorId, null);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
  assert.equal(env.timeouts.get(USER), TIME + 600000);
  env.guild.members.fetch = fetchMember;
  await act(env, await interaction(env, 'clear'));
  await run(env);
  assert.equal(env.timeouts.get(USER), TIME + 600000);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
  assert.equal((await caseRecord(env)).stage, 'review');
});

test('ambiguous absent timeout is never resent and ends as unconfirmed at its original deadline', async t => {
  const env = await environment(t); await post(env);
  env.timeoutAbsentOnce = true;
  await act(env, await interaction(env, 'timeout'));
  env.clock += 60000;
  assert.equal((await run(env)).code, 'GUARD_TIMEOUT_UNCERTAIN');
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 1);
  env.clock = TIME + 600001;
  await run(env);
  const ended = await caseRecord(env);
  assert.equal(ended.stage, 'unconfirmed'); assert.equal(ended.notice, 'uncertain_expired');
  assert.equal(ended.timeoutUntil, null); assert.equal(ended.timeoutActorId, null);
  assert.equal(ended.requestUntil, TIME + 600000);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 1);
  assert.match(caseText(ended), /Outcome unconfirmed/);
  assert.match(caseText(ended), /Requested timeout end/);
  assert.doesNotMatch(caseText(ended), /Recorded timeout end|Timeout expired|Timeout window ended/);
  validateV2(buildGuardCase(ended));
  await run(env);
  await act(env, await interaction(env, 'timeout'));
  await act(env, await interaction(env, 'clear'));
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 1);
});

test('a failed target read preserves an unattempted request and expiry never invents timeout ownership', async t => {
  const env = await environment(t); await post(env);
  const fetchMember = env.guild.members.fetch; let targetReads = 0;
  env.guild.members.fetch = async options => {
    if (options.user === USER && ++targetReads === 2) throw Object.assign(new Error('Read unavailable'), { code: 'ECONNRESET' });
    return fetchMember(options);
  };
  await act(env, await interaction(env, 'timeout'));
  assert.equal((await caseRecord(env)).action.attempted, false);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
  env.guild.members.fetch = fetchMember; env.clock = TIME + 600001;
  await run(env);
  const expired = await caseRecord(env);
  assert.equal(expired.stage, 'review'); assert.equal(expired.action, null);
  assert.equal(expired.notice, 'request_expired'); assert.equal(expired.timeoutAttempted, false);
  assert.equal(expired.timeoutUntil, null); assert.equal(expired.timeoutActorId, null);
  assert.match(caseText(expired), /No timeout was sent/);
  assert.doesNotMatch(caseText(expired), /Recorded timeout end|Requested timeout end|Outcome unconfirmed/);
  const controls = buildGuardCase(expired).components.find(component => component.type === 1).components;
  assert.equal(controls[0].disabled, false); assert.equal(controls[1].disabled, false); assert.equal(controls[2].disabled, true);
  await run(env);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0, 'Expiry does not itself retry the timeout.');
  await act(env, await interaction(env, 'timeout'));
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 1, 'Only a new explicit review can start a new request.');
  assert.equal((await caseRecord(env)).timeoutUntil, TIME + 1200000);
});

test('deadline crossing during target, reviewer or source reads retires only an unattempted request', async t => {
  for (const phase of ['target-preflight', 'reviewer', 'source', 'target-final']) {
    const env = await environment(t); await post(env); await savePendingAction(env);
    env.clock = TIME + 599999;
    const fetchMember = env.guild.members.fetch; let targetReads = 0;
    env.guild.members.fetch = async options => {
      if (options.user === USER) {
        targetReads++;
        if ((phase === 'target-preflight' && targetReads === 1) || (phase === 'target-final' && targetReads === 2)) env.clock = TIME + 600001;
      } else if (options.user === ADMIN && phase === 'reviewer') env.clock = TIME + 600001;
      return fetchMember(options);
    };
    if (phase === 'source') {
      const { channels } = await read(env);
      const messages = env.guild.channels.cache.get(channels.log).messages;
      const fetchMessage = messages.fetch; let sourceReads = 0;
      messages.fetch = async options => {
        if (options.message && ++sourceReads === 2) env.clock = TIME + 600001;
        return fetchMessage(options);
      };
    }
    await run(env);
    const record = await caseRecord(env);
    assert.equal(record.stage, 'review', phase); assert.equal(record.notice, 'request_expired', phase);
    assert.equal(record.timeoutAttempted, false, phase); assert.equal(record.timeoutUntil, null, phase);
    assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0, phase);
    await run(env);
    assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0, phase + ' restart');
  }
});

test('deadline crossing while persisting the attempt marker never sends a late timeout or clear', async t => {
  const rename = fs.rename;
  let observed = null;
  t.mock.method(fs, 'rename', async (source, destination) => {
    const result = await rename(source, destination);
    if (observed && destination === path.join(observed.dataDir, 'server-guard.json')) {
      const record = await caseRecord(observed);
      if (record.action?.attempted) observed.clock = TIME + 600001;
    }
    return result;
  });
  for (const kind of ['timeout', 'clear']) {
    const env = await environment(t); await post(env); await savePendingAction(env, kind);
    env.clock = TIME + 599999; observed = env;
    await run(env); observed = null;
    const after = await caseRecord(env);
    assert.equal(after.action, null, kind);
    assert.equal(after.stage, kind === 'timeout' ? 'review' : 'expired', kind);
    assert.equal(after.notice, kind === 'timeout' ? 'request_expired' : 'clear_expired', kind);
    assert.equal(after.timeoutUntil, kind === 'timeout' ? null : TIME + 600000, kind);
    assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0, kind);
    await run(env);
    assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0, kind + ' restart');
  }
});

test('a lost retirement write remains conservative after the durable attempt marker', async t => {
  const env = await environment(t); await post(env); await savePendingAction(env);
  env.clock = TIME + 599999;
  const rename = fs.rename; let markerSaved = false;
  const replacement = t.mock.method(fs, 'rename', async (source, destination) => {
    if (destination === path.join(env.dataDir, 'server-guard.json') && markerSaved) throw Object.assign(new Error('Disk unavailable'), { code: 'EIO' });
    const result = await rename(source, destination);
    if (destination === path.join(env.dataDir, 'server-guard.json') && (await caseRecord(env)).action?.attempted) {
      markerSaved = true; env.clock = TIME + 600001;
    }
    return result;
  });
  assert.equal((await run(env)).status, 'pending');
  assert.equal((await caseRecord(env)).action.attempted, true);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
  replacement.mock.restore();
  await run(env);
  const after = await caseRecord(env);
  assert.equal(after.stage, 'unconfirmed'); assert.equal(after.timeoutUntil, null);
  assert.equal(after.timeoutActorId, null); assert.equal(after.timeoutAttempted, true);
  await run(env);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0, 'A restart cannot infer that the saved attempted write was never sent.');
});

test('timeout expiry responses describe the saved outcome instead of claiming active moderation', async t => {
  for (const phase of ['before-start', 'confirmation']) {
    const env = await environment(t); await post(env);
    const fetchMember = env.guild.members.fetch; let targetReads = 0;
    env.guild.members.fetch = async options => {
      if (options.user === USER && ++targetReads === (phase === 'before-start' ? 2 : 4)) env.clock = TIME + 600001;
      return fetchMember(options);
    };
    const click = await interaction(env, 'timeout'); await act(env, click);
    const response = JSON.stringify(click.responses);
    if (phase === 'before-start') {
      assert.match(response, /expired before it could start/); assert.doesNotMatch(response, /has been confirmed/);
      assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
    } else {
      assert.match(response, /original timeout window has ended/); assert.doesNotMatch(response, /has been confirmed/);
      const record = await caseRecord(env);
      assert.equal(record.stage, 'expired'); assert.equal(record.timeoutUntil, TIME + 600000); assert.equal(record.timeoutActorId, ADMIN);
      assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 1);
    }
  }
});

test('expired clear requests preserve confirmed ownership and never touch a later manual timeout', async t => {
  for (const attempted of [false, true]) {
    const env = await environment(t); await post(env);
    await savePendingAction(env, 'clear', attempted);
    env.clock = TIME + 600001; env.timeouts.set(USER, TIME + 1200000);
    await run(env);
    const after = await caseRecord(env);
    assert.equal(after.stage, 'expired'); assert.equal(after.action, null);
    assert.equal(after.timeoutUntil, TIME + 600000); assert.equal(after.timeoutActorId, ADMIN);
    assert.equal(after.notice, attempted ? 'clear_unconfirmed' : 'clear_expired');
    assert.match(caseText(after), attempted ? /result was not confirmed/ : /No clear request was sent/);
    await run(env);
    assert.equal(env.timeouts.get(USER), TIME + 1200000);
    assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
  }
});

test('an already inactive owned timeout is reported honestly without an unnecessary clear', async t => {
  const env = await environment(t); await post(env);
  await act(env, await interaction(env, 'timeout'));
  const fetchMember = env.guild.members.fetch; let targetReads = 0;
  env.guild.members.fetch = async options => {
    if (options.user === USER && ++targetReads === 2) env.timeouts.delete(USER);
    return fetchMember(options);
  };
  const click = await interaction(env, 'clear'); await act(env, click);
  const after = await caseRecord(env);
  assert.equal(after.stage, 'cleared'); assert.equal(after.notice, 'already_cleared');
  assert.match(JSON.stringify(click.responses), /No clear request was needed or sent/);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 1);
});

test('unrelated active timeouts, permission loss and hierarchy/admin changes prevent moderation', async t => {
  for (const kind of ['existing', 'hierarchy', 'admin', 'permission']) {
    const env = await environment(t); await post(env);
    if (kind === 'existing') env.timeouts.set(USER, TIME + 999999);
    if (kind === 'hierarchy') env.members.get(USER).position = 200;
    if (kind === 'admin') env.members.get(USER).permissions = P.Administrator;
    if (kind === 'permission') env.guild.members.me.permissions.remove(P.ModerateMembers | P.Administrator);
    await act(env, await interaction(env, 'timeout'));
    assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0, kind);
  }
  const env = await environment(t); await post(env);
  await act(env, await interaction(env, 'timeout'));
  env.timeouts.set(USER, TIME + 800000);
  await act(env, await interaction(env, 'clear'));
  assert.equal(env.timeouts.get(USER), TIME + 800000);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 1);
});

test('dismissal is durable and never punishes; corrupt state and deleted case messages are preserved', async t => {
  const env = await environment(t); await post(env);
  const click = await interaction(env, 'dismiss'); await act(env, click); await act(env, click);
  assert.equal((await caseRecord(env)).stage, 'dismissed');
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
  const state = await read(env); const record = await caseRecord(env);
  env.guild.channels.cache.get(state.channels.log).messages.cache.delete(record.messageId);
  await act(env, await interaction(env, 'timeout', { message: click.message }));
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
  await fs.writeFile(path.join(env.dataDir, 'server-guard.json'), '{broken');
  const before = env.mutations.length;
  assert.equal((await run(env)).code, 'STATE_INVALID');
  assert.equal(env.mutations.length, before);
  assert.equal(await fs.readFile(path.join(env.dataDir, 'server-guard.json'), 'utf8'), '{broken');
});

test('public explanation replies privately and a null saved-message response never authorizes recreation', async t => {
  const env = await environment(t);
  const about = await interaction(env, 'about', { user: { id: USER }, memberPermissions: new PermissionsBitField(0n) });
  await act(env, about); assert.equal(about.responses.length, 1); assert.equal(about.deferred, true);
  const before = env.mutations.length;
  env.nullMessageOnce = true;
  assert.equal((await run(env)).code, 'HISTORY_UNCERTAIN');
  assert.equal(env.mutations.length, before);
});

test('uncertain initial guard acknowledgement never sends another reply or changes the review', async t => {
  const env = await environment(t); await post(env);
  const before = await read(env); const beforeMutations = env.mutations.length;
  let attempts = 0;
  const click = await interaction(env, 'timeout', {
    async deferReply() { attempts++; throw Object.assign(new Error('Lost initial response'), { code: 'ECONNRESET' }); },
  });
  await act(env, click);
  assert.equal(attempts, 1); assert.equal(click.responses.length, 0);
  assert.deepEqual(await read(env), before); assert.equal(env.mutations.length, beforeMutations);
});

test('guard ignores bot and already acknowledged interactions before any new response', async t => {
  const env = await environment(t); await post(env);
  for (const changes of [{ user: { id: ADMIN, bot: true } }, { deferred: true }, { replied: true }]) {
    const click = await interaction(env, 'timeout', { ...changes,
      async deferReply() { assert.fail('This interaction must not be acknowledged again.'); } });
    assert.equal(await act(env, click), false);
  }
  assert.equal((await caseRecord(env)).stage, 'review');
});

test('fresh reviewer membership, roles and ownership override a stale administrator interaction', async t => {
  for (const kind of ['revoked', 'left', 'roles-changed', 'owner-changed']) {
    const env = await environment(t); await post(env);
    const click = await interaction(env, 'timeout');
    if (kind === 'revoked') env.members.get(ADMIN).permissions = 0n;
    if (kind === 'left') env.members.delete(ADMIN);
    if (kind === 'roles-changed') env.beforeRolesFetch = () => { env.members.get(ADMIN).permissions = 0n; };
    if (kind === 'owner-changed') {
      click.user = { id: OWNER, bot: false }; click.memberPermissions = new PermissionsBitField(0n);
      env.beforeGuildFetch = () => { env.guild.ownerId = USER2; };
    }
    await act(env, click);
    assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0, kind);
    assert.equal((await caseRecord(env)).stage, 'review', kind);
  }
});

test('restart cancels an unattempted moderation intent when the original reviewer lost authorization', async t => {
  const env = await environment(t); await post(env);
  const state = await read(env); const record = Object.values(state.cases)[0];
  record.timeoutAttempted = true;
  record.action = { kind: 'timeout', actorId: ADMIN, interactionId: (++env.nextId).toString(), at: TIME,
    until: TIME + 600000, attempted: false };
  record.lastActorId = ADMIN; record.lastInteractionId = record.action.interactionId;
  await fs.writeFile(path.join(env.dataDir, 'server-guard.json'), JSON.stringify(state));
  env.members.get(ADMIN).permissions = 0n;
  await run(env);
  const after = await caseRecord(env);
  assert.equal(after.action, null); assert.equal(after.stage, 'review');
  assert.equal(after.notice, 'reviewer_changed'); assert.equal(after.timeoutAttempted, false);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
  env.members.get(ADMIN).permissions = P.Administrator;
  await run(env);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0, 'Re-granting rights does not resume a cancelled action.');
});

test('revocation during the target preflight cancels unattempted timeout and clear intents before PATCH', async t => {
  for (const kind of ['timeout', 'clear']) {
    for (const revoked of ['permissions', 'departed']) {
      const env = await environment(t); await post(env); await savePendingAction(env, kind);
      const fetchMember = env.guild.members.fetch; let revokedOnce = false;
      env.guild.members.fetch = async options => {
        if (options.user === USER && !revokedOnce) {
          revokedOnce = true;
          if (revoked === 'permissions') env.members.get(ADMIN).permissions = 0n;
          else env.members.delete(ADMIN);
        }
        return fetchMember(options);
      };
      await run(env);
      const after = await caseRecord(env);
      assert.equal(after.action, null); assert.equal(after.notice, 'reviewer_changed');
      assert.equal(after.stage, kind === 'timeout' ? 'review' : 'timed_out');
      assert.equal(after.timeoutUntil, kind === 'timeout' ? null : TIME + 600000);
      assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
      if (kind === 'clear') assert.equal(env.timeouts.get(USER), TIME + 600000);
      env.members.set(ADMIN, { permissions: P.Administrator, position: 10 });
      await run(env);
      assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0, 'A later administrator grant cannot revive the cancelled request.');
    }
  }
});

test('uncertain reviewer reads preserve an unattempted action but cannot authorize a timeout', async t => {
  const env = await environment(t); await post(env); await savePendingAction(env);
  env.beforeRolesFetch = () => { throw Object.assign(new Error('Uncertain role response'), { code: 'ECONNRESET' }); };
  assert.equal((await run(env)).code, 'GUARD_MEMBER_UNAVAILABLE');
  assert.equal((await caseRecord(env)).action.attempted, false);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
  env.clock = TIME + 600001;
  await run(env);
  assert.equal((await caseRecord(env)).notice, 'request_expired');
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
});

test('the final target read protects manual timeouts appearing during fresh reviewer checks', async t => {
  for (const kind of ['timeout', 'clear']) {
    const env = await environment(t); await post(env); await savePendingAction(env, kind);
    const manualUntil = kind === 'timeout' ? TIME + 600000 : TIME + 1200000;
    env.beforeGuildFetch = () => { env.timeouts.set(USER, manualUntil); };
    await run(env);
    const after = await caseRecord(env);
    assert.equal(after.action, null); assert.equal(after.notice, 'existing_timeout');
    assert.equal(after.timeoutUntil, kind === 'timeout' ? null : TIME + 600000);
    assert.equal(after.timeoutActorId, kind === 'timeout' ? null : ADMIN);
    assert.equal(env.timeouts.get(USER), manualUntil);
    assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
    await run(env);
    assert.equal(env.timeouts.get(USER), manualUntil);
    assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
  }
});

test('source privacy and deletion changes during reviewer reads prevent a new moderation write', async t => {
  for (const change of ['public', 'deleted']) {
    const env = await environment(t); await post(env); const before = await savePendingAction(env);
    const state = await read(env); const log = env.guild.channels.cache.get(state.channels.log);
    const fetchMember = env.guild.members.fetch;
    env.guild.members.fetch = async options => {
      if (options.user === ADMIN) {
        if (change === 'public') log.permissionOverwrites.cache.get(GUILD).deny.remove(P.ViewChannel);
        else log.messages.cache.delete(before.messageId);
      }
      return fetchMember(options);
    };
    const beforeEdits = env.mutations.filter(x => x.kind === 'edit' && x.channelId === log.id).length;
    await run(env);
    assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0, change);
    assert.equal(env.mutations.filter(x => x.kind === 'edit' && x.channelId === log.id).length, beforeEdits, change);
    assert.equal((await caseRecord(env)).action.attempted, false, change);
    assert.equal((await caseRecord(env)).unavailable, change === 'deleted', change);
    await run(env);
    assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0, change + ' retry');
  }
});

test('legacy completed cases keep their recorded decisions and confirmed timeouts expire without another PATCH', async t => {
  for (const stage of ['review', 'dismissed', 'cleared', 'expired']) {
    const env = await environment(t); await post(env);
    const state = await read(env); const record = Object.values(state.cases)[0];
    record.stage = stage;
    if (['cleared', 'expired'].includes(stage)) {
      record.timeoutAttempted = true; record.timeoutUntil = TIME + 600000; record.timeoutActorId = ADMIN;
    }
    await fs.writeFile(path.join(env.dataDir, 'server-guard.json'), JSON.stringify(state));
    env.clock = TIME + 600001;
    await run(env);
    assert.deepEqual(await caseRecord(env), record, stage);
    assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0, stage);
  }
  const env = await environment(t); await post(env); await act(env, await interaction(env, 'timeout'));
  env.clock = TIME + 600001;
  await run(env);
  const expired = await caseRecord(env);
  assert.equal(expired.stage, 'expired'); assert.equal(expired.notice, null);
  assert.equal(expired.timeoutUntil, TIME + 600000); assert.equal(expired.timeoutActorId, ADMIN);
  assert.equal(expired.requestUntil, undefined);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 1);
});

test('an unconfirmed record cannot also claim confirmed timeout ownership', async t => {
  const env = await environment(t); await post(env); await savePendingAction(env, 'timeout', true);
  env.clock = TIME + 600001; await run(env);
  const state = await read(env); const record = Object.values(state.cases)[0];
  assert.equal(record.stage, 'unconfirmed');
  record.timeoutUntil = TIME + 600000; record.timeoutActorId = ADMIN;
  const corrupt = JSON.stringify(state);
  await fs.writeFile(path.join(env.dataDir, 'server-guard.json'), corrupt);
  const before = env.mutations.length;
  assert.equal((await run(env)).code, 'STATE_INVALID');
  assert.equal(env.mutations.length, before);
  assert.equal(await fs.readFile(path.join(env.dataDir, 'server-guard.json'), 'utf8'), corrupt);
});

test('a damaged ownership marker cannot turn an unrelated timeout into a clearable guard decision', async t => {
  const env = await environment(t); await post(env);
  const manualUntil = TIME + 900000;
  env.timeouts.set(USER, manualUntil);
  const state = await read(env); const record = Object.values(state.cases)[0];
  record.stage = 'timed_out'; record.timeoutUntil = manualUntil; record.timeoutActorId = ADMIN;
  assert.equal(record.timeoutAttempted, false);
  const bytes = JSON.stringify(state);
  await fs.writeFile(path.join(env.dataDir, 'server-guard.json'), bytes);
  const before = env.mutations.length;
  const event = await interaction(env, 'clear'); await act(env, event);
  assert.equal(env.timeouts.get(USER), manualUntil, 'No timeout ever attempted by this case can become its owned timeout.');
  assert.equal(env.mutations.length, before);
  assert.match(JSON.stringify(event.responses), /STATE_INVALID/);
  assert.equal((await run(env)).code, 'STATE_INVALID');
  assert.equal(await fs.readFile(path.join(env.dataDir, 'server-guard.json'), 'utf8'), bytes);
});

test('review and dismissed records cannot carry a contradictory confirmed timeout', async t => {
  for (const stage of ['review', 'dismissed']) {
    const env = await environment(t); await post(env);
    const state = await read(env); const record = Object.values(state.cases)[0];
    record.stage = stage; record.timeoutUntil = TIME + 600000; record.timeoutActorId = ADMIN;
    const bytes = JSON.stringify(state); await fs.writeFile(path.join(env.dataDir, 'server-guard.json'), bytes);
    const before = env.mutations.length;
    assert.equal((await run(env)).code, 'STATE_INVALID', stage);
    assert.equal(env.mutations.length, before);
    assert.equal(await fs.readFile(path.join(env.dataDir, 'server-guard.json'), 'utf8'), bytes);
  }
});

test('damaged pending moderation intent cannot change its original deadline, decision or ownership', async t => {
  const cases = [
    { name: 'extended timeout', kind: 'timeout', damage: record => { record.action.until += 600000; } },
    { name: 'clear deadline differs from owned timeout', kind: 'clear', damage: record => { record.action.until += 600000; } },
    { name: 'dismissed decision with pending timeout', kind: 'timeout', damage: record => { record.stage = 'dismissed'; } },
    { name: 'unconfirmed ownership for clear', kind: 'clear', damage: record => { record.stage = 'review'; } },
    { name: 'changed reviewer binding', kind: 'timeout', damage: record => { record.lastActorId = USER2; } },
    { name: 'changed interaction binding', kind: 'timeout', damage: (record, env) => { record.lastInteractionId = (++env.nextId).toString(); } },
  ];
  for (const scenario of cases) {
    const env = await environment(t); await post(env); await savePendingAction(env, scenario.kind);
    const saved = await read(env); const record = Object.values(saved.cases).at(-1);
    scenario.damage(record, env);
    const bytes = JSON.stringify(saved);
    await fs.writeFile(path.join(env.dataDir, 'server-guard.json'), bytes);
    const before = env.mutations.length;
    assert.equal((await run(env)).code, 'STATE_INVALID', scenario.name);
    assert.equal(env.mutations.length, before, scenario.name);
    assert.equal(await fs.readFile(path.join(env.dataDir, 'server-guard.json'), 'utf8'), bytes, scenario.name);
  }
});

test('lost successful moderation is still reconciled after its reviewer leaves, with no second write', async t => {
  const env = await environment(t); await post(env);
  env.loseTimeoutOnce = true;
  await act(env, await interaction(env, 'timeout'));
  env.members.delete(ADMIN);
  await run(env);
  assert.equal((await caseRecord(env)).stage, 'timed_out');
  assert.equal((await caseRecord(env)).timeoutActorId, ADMIN);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 1);
});

test('safe status distinguishes setup permission failures from a pending moderation permission failure', async t => {
  const setup = await environment(t, false);
  setup.guild.members.me.permissions.remove(P.ManageChannels | P.Administrator);
  assert.equal((await run(setup)).permissionScope, 'setup');

  const env = await environment(t); await post(env);
  const state = await read(env); const record = Object.values(state.cases)[0];
  record.timeoutAttempted = true;
  record.action = { kind: 'timeout', actorId: ADMIN, interactionId: (++env.nextId).toString(), at: TIME,
    until: TIME + 600000, attempted: false };
  record.lastActorId = ADMIN; record.lastInteractionId = record.action.interactionId;
  await fs.writeFile(path.join(env.dataDir, 'server-guard.json'), JSON.stringify(state));
  env.guild.members.me.permissions.remove(P.ModerateMembers | P.Administrator);
  const result = await run(env);
  assert.equal(result.code, 'MISSING_PERMISSIONS'); assert.equal(result.permissionScope, 'moderation');
  const status = JSON.parse(await fs.readFile(path.join(env.dataDir, 'server-guard-status.json'), 'utf8'));
  assert.equal(status.permissionScope, 'moderation');
  assert.equal('cases' in status, false); assert.equal('action' in status, false); assert.equal('actorId' in status, false);
  assert.equal(env.mutations.filter(x => x.kind === 'timeout').length, 0);
});

test('native mention protection uses the real SDK, blocks only messages over eight unique mentions and creates once', async t => {
  const env = await environment(t); nativeRules(env);
  assert.equal((await run(env)).mentionProtection, 'active');
  const action = env.mutations.find(x => x.kind === 'automod.create');
  assert.equal(action.data.triggerType, 5);
  assert.equal(action.data.triggerMetadata.mentionTotalLimit, 8);
  assert.equal(action.data.triggerMetadata.mentionRaidProtectionEnabled, false);
  assert.deepEqual(action.data.actions.map(x => x.type), [1]);
  assert.equal((await read(env)).mentionRule.mode, 'owned');
  await run(env);
  assert.equal(env.mutations.filter(x => x.kind === 'automod.create').length, 1);
});

test('native mention protection preserves a pre-existing rule, even if it is later disabled or removed', async t => {
  const env = await environment(t); const fixture = nativeRules(env);
  const rule = fixture.add({ name: 'Existing team rule', triggerMetadata: { mentionTotalLimit: 5 } }, ADMIN);
  assert.equal((await run(env)).mentionProtection, 'existing_rule_preserved');
  assert.equal((await read(env)).mentionRule.mode, 'external');
  rule.enabled = false;
  assert.equal((await run(env)).mentionProtection, 'existing_rule_disabled');
  fixture.rules.delete(rule.id);
  assert.equal((await run(env)).mentionProtection, 'external_rule_removed');
  assert.equal(env.mutations.filter(x => x.kind === 'automod.create').length, 0);
});

test('a saved native rule is never restored, re-enabled or retuned after staff changes', async t => {
  const env = await environment(t); const fixture = nativeRules(env);
  await run(env);
  const rule = fixture.rules.first();
  rule.name = 'Staff renamed it'; rule.enabled = false; rule.triggerMetadata.mentionTotalLimit = 12;
  assert.equal((await run(env)).mentionProtection, 'changed_by_staff');
  fixture.rules.delete(rule.id);
  assert.equal((await run(env)).mentionProtection, 'removed_by_staff');
  assert.equal(env.mutations.filter(x => x.kind === 'automod.create').length, 1);
});

test('lost native rule creation is recovered by exact ownership/configuration and unknown absent creation never repeats', async t => {
  for (const absent of [false, true]) {
    const env = await environment(t); nativeRules(env);
    if (absent) env.absentRuleOnce = true; else env.loseRuleOnce = true;
    assert.equal((await run(env)).mentionProtection, 'pending');
    assert.equal((await run(env)).mentionProtection, absent ? 'pending' : 'active');
    assert.equal(env.mutations.filter(x => x.kind === 'automod.create').length, 1);
  }
});

test('missing native-rule permissions do not block honeypot review and explicit rule rejection remains retryable', async t => {
  const env = await environment(t); nativeRules(env);
  env.guild.members.me.permissions.remove(P.ManageGuild | P.Administrator);
  assert.equal((await run(env)).mentionProtection, 'permission_required');
  assert.equal((await post(env)).result.logged, true);
  assert.equal(env.mutations.filter(x => x.kind === 'automod.create').length, 0);
  env.guild.members.me.permissions.add(P.ManageGuild);
  env.rejectRuleOnce = Object.assign(new Error('Forbidden'), { status: 403, code: 50013 });
  assert.equal((await run(env)).mentionProtection, 'pending');
  assert.equal((await read(env)).mentionRule.attempted, false);
  assert.equal((await run(env)).mentionProtection, 'active');
  assert.equal(env.mutations.filter(x => x.kind === 'automod.create').length, 2);
});


test('automatic honeypot uses durable state, private audit, DM and exact owned temporary ban; purge registers without overwriting existing commands', async t => {
  const { provisionModeration, TEN_MINUTES } = require('../bot/moderation.cjs');
  const env = await environment(t);
  const guard = await read(env);
  const log = env.guild.channels.cache.get(guard.channels.log);
  const actions = [], bans = new Map(), commands = new Collection();
  env.guild.commands = {
    async fetch() { return new Collection(commands); },
    async create(spec) {
      const command = { ...spec, id: (++env.nextId).toString(), applicationId: BOT, guildId: GUILD,
        defaultMemberPermissions: new PermissionsBitField(spec.defaultMemberPermissions) };
      commands.set(command.id, command); return command;
    },
  };
  const oldFetch = env.guild.members.fetch;
  env.guild.members.fetch = async options => {
    const member = await oldFetch(options);
    member.bannable = true;
    member.send = async payload => { assert.match(payload.content,/10 minutes/); actions.push('dm'); };
    return member;
  };
  env.guild.bans = {
    async fetch({user}) {
      if(!bans.has(user))throw Object.assign(Error('Unknown ban'),{code:10026,status:404});
      return bans.get(user);
    },
    async create(user,options) {
      const saved = JSON.parse(await fs.readFile(path.join(env.dataDir,'moderation-state.json'),'utf8'));
      assert.equal(saved.cases[user].stage,'attempted');
      assert.equal(options.deleteMessageSeconds,0);
      assert.equal(saved.cases[user].until,env.clock+TEN_MINUTES);
      assert.equal(log.messages.cache.size,1,'Private audit intent must precede ban.');
      bans.set(user,{user:{id:user},reason:options.reason});
      actions.push('ban');
    },
    async remove(user) { bans.delete(user); actions.push('unban'); },
  };
  log.send = async payload => {
    assert.equal(payload.enforceNonce,true);
    assert.deepEqual(payload.allowedMentions.parse,[]);
    const message = { id:(++env.nextId).toString(), author:{id:BOT}, guildId:GUILD, channelId:log.id,
      content:payload.content, async edit(next){this.content=next.content;return this;} };
    log.messages.cache.set(message.id,message);return message;
  };
  assert.equal((await provisionModeration(env.client,opt(env))).status,'complete');
  assert.equal(commands.size,1);
  assert.equal([...commands.values()][0].name,'purge');
  const message = {id:(++env.nextId).toString(),client:env.client,guildId:GUILD,channelId:guard.channels.trap,
    author:{id:USER,bot:false},type:MessageType.Default,createdTimestamp:env.clock};
  Object.defineProperty(message,'content',{get(){assert.fail('Private message content must not be copied');}});
  assert.equal((await handleGuardMessage(message,{...opt(env),autoModeration:true})).logged,true);
  assert.deepEqual(actions,['dm','ban']);
  assert.ok(bans.has(USER));
  assert.match([...log.messages.cache.values()][0].content,/temporary ban confirmed/);
  await handleGuardMessage(message,{...opt(env),autoModeration:true});
  assert.deepEqual(actions,['dm','ban'],'A replay must not repeat the DM or ban.');
  env.clock+=TEN_MINUTES;
  assert.equal((await provisionModeration(env.client,opt(env))).status,'complete');
  assert.deepEqual(actions,['dm','ban','unban']);
  assert.equal(bans.has(USER),false);
  assert.match([...log.messages.cache.values()][0].content,/rejoin permitted/);
  assert.equal(log.messages.cache.size,1);
  assert.equal(commands.size,1);
});
